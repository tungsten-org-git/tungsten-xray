import { parse } from '@solidity-parser/parser';
import type { ContractDefinition, FunctionDefinition } from '@solidity-parser/parser/dist/src/ast-types.js';
import type { SourceDanger, SourceFacts, SourceGuard, SourceWrite } from '../types.js';

interface AnyNode {
  type: string;
  [key: string]: unknown;
}

interface ParsedContract {
  contract: ContractDefinition;
  path: string;
}

interface FunctionAnalysis {
  name: string;
  visibility: string;
  stateMutability: string | null;
  modifiers: string[];
  modifierArguments: string[];
  writes: Set<string>;
  guardIdentifiers: Set<string>;
  calls: Set<string>;
  boundLiterals: number[];
  hasMsgSenderCheck: boolean;
  hasLowLevelCall: boolean;
  hasDelegatecall: boolean;
  hasSelfdestruct: boolean;
  hasAssembly: boolean;
  usesBlockNumber: boolean;
  usesTimestamp: boolean;
  usesTxOrigin: boolean;
  isConstructor: boolean;
}

const SENSITIVE_VARIABLE =
  /(owner|admin|tax|fee|blacklist|blocklist|bot|limit|max(tx|transaction|wallet|buy|sell)|cooldown|trading|launch|pair|router|balance|supply|mint|treasury|wallet|exclude|paused|pausable)/i;

const GUARD_MODIFIER =
  /(^only|^requires?|auth|restricted|initializer|reinitializer|onlyproxy|notdelegated)/i;

/** Functions that move a caller's own tokens are public by design. Balance
 * writes in them are not privileged, even though "balance" is sensitive. */
const SELF_SERVICE_FUNCTION =
  /^(transfer|transferfrom|burn|burnfrom|_transfer|_update|_beforetokentransfer|_aftertokentransfer|send|move|approve|increaseallowance|decreaseallowance|deposit)$/i;

const ASSIGNMENT_OPERATORS = new Set([
  '=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '|=',
  '&=',
  '^=',
  '<<=',
  '>>=',
]);

/** One-time initializers are guarded by the `initializer`/`reinitializer`
 * modifiers or by a state flag, not by msg.sender. They are not live
 * privileges, so they must not be reported as publicly callable mutators. */
const INITIALIZER_NAME = /^(initialize|reinitialize|init$|init_)/i;

const TRANSFER_FUNCTION = /(transfer|_update|_beforetokentransfer|_aftertokentransfer|move|send)/i;

const OWNER_VARIABLE = /(^|_)owner$/i;
const FEE_VARIABLE = /(tax|fee)/i;
const BLACKLIST_VARIABLE = /(blacklist|blocklist|denylist|bot)/i;
const COOLDOWN_VARIABLE = /(cooldown|lastsell|lastbuy|lasttrade|lasttransfer)/i;
const MAX_VARIABLE = /(max(tx|transaction|buy|sell)|maxwallet|walletlimit|limits?)/i;
const TRADING_VARIABLE = /(trading|launch|open)/i;

export interface SourceInput {
  sources: Record<string, string>;
  contractName: string | null;
  compilerVersion?: string | null;
}

export function analyzeSource(input: SourceInput): SourceFacts {
  const parsedContracts: ParsedContract[] = [];
  const errors: string[] = [];

  for (const [path, content] of Object.entries(input.sources)) {
    try {
      const ast = parse(content, { loc: true, range: true });
      for (const node of ast.children) {
        if (isNode(node) && node.type === 'ContractDefinition') {
          parsedContracts.push({ contract: node as unknown as ContractDefinition, path });
        }
      }
    } catch (error) {
      errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (parsedContracts.length === 0) {
    return emptySourceFacts(errors);
  }

  const byName = new Map<string, ParsedContract[]>();
  for (const entry of parsedContracts) {
    const list = byName.get(entry.contract.name) ?? [];
    list.push(entry);
    byName.set(entry.contract.name, list);
  }

  const selected = selectContracts(parsedContracts, byName, input.contractName);
  const stateVariables = new Map<string, string>();
  const functions: FunctionAnalysis[] = [];
  const modifierBodies = new Map<string, Set<string>>();
  const accessControlledModifiers = new Set<string>();
  const inherited = new Set<string>();

  for (const entry of selected) {
    for (const base of entry.contract.baseContracts) {
      const name = base.baseName.namePath.split('.').pop() ?? base.baseName.namePath;
      inherited.add(name);
    }
    for (const node of entry.contract.subNodes) {
      if (!isNode(node)) continue;
      if (node.type === 'StateVariableDeclaration') {
        const variables = node.variables;
        if (!Array.isArray(variables)) continue;
        for (const variable of variables) {
          if (isNode(variable) && typeof variable.name === 'string') {
            stateVariables.set(variable.name, entry.path);
          }
        }
      } else if (node.type === 'FunctionDefinition') {
        functions.push(analyzeFunction(node as unknown as FunctionDefinition));
      } else if (node.type === 'ModifierDefinition' && typeof node.name === 'string') {
        const identifiers = modifierBodies.get(node.name) ?? new Set<string>();
        for (const identifier of identifiersIn(node.body)) identifiers.add(identifier);
        modifierBodies.set(node.name, identifiers);
        if (containsMsgSender(node.body)) accessControlledModifiers.add(node.name);
      }
    }
  }

  const sensitiveVariables = [...stateVariables.keys()].filter((name) =>
    SENSITIVE_VARIABLE.test(normalizeIdentifier(name)),
  );

  const writesByVariable = new Map<string, Set<string>>();
  for (const fn of functions) {
    for (const variable of fn.writes) {
      if (!stateVariables.has(variable)) continue;
      const set = writesByVariable.get(variable) ?? new Set<string>();
      set.add(fn.name);
      writesByVariable.set(variable, set);
    }
  }

  const writes: SourceWrite[] = [...writesByVariable.entries()]
    .map(([variable, functionSet]) => ({ variable, functions: [...functionSet].sort() }))
    .sort((a, b) => a.variable.localeCompare(b.variable));

  const externalMutators = functions.filter(
    (fn) => !fn.isConstructor && (fn.visibility === 'public' || fn.visibility === 'external') && !isView(fn),
  );

  const unguardedPrivilegedFunctions = externalMutators
    .filter((fn) => !SELF_SERVICE_FUNCTION.test(fn.name))
    .filter(
      (fn) =>
        !isGuarded(fn, accessControlledModifiers) &&
        [...fn.writes].some((variable) => sensitiveVariables.includes(variable)),
    )
    .map((fn) => fn.name)
    .sort();

  const ownerWriteFunctions = externalMutators
    .filter((fn) => [...fn.writes].some((variable) => OWNER_VARIABLE.test(normalizeIdentifier(variable))))
    .map((fn) => fn.name)
    .sort();

  // A restore path guarded by onlyOwner cannot be used after owner() is zero.
  // Initializers are one-time paths, not a live restore route.
  const ownerRestoreFunctions = externalMutators
    .filter((fn) => [...fn.writes].some((variable) => OWNER_VARIABLE.test(normalizeIdentifier(variable))))
    .filter((fn) => /(restore|recover|claim|rescue|backdoor|secret|force|emergency)/i.test(fn.name))
    .filter((fn) => !INITIALIZER_NAME.test(fn.name))
    .filter((fn) => !fn.modifiers.some((modifier) => /onlyowner|onlyowneror|owneronly/i.test(modifier)))
    .map((fn) => fn.name)
    .sort();

  const mintFunctions = externalMutators
    .filter((fn) => !/(burn|destroy|initialize|init)/i.test(fn.name))
    .filter(
      (fn) =>
        /mint|issue|generate/i.test(fn.name) ||
        fn.calls.has('_mint') ||
        [...fn.writes].some((variable) => /total_?supply/i.test(variable)),
    )
    .map((fn) => fn.name)
    .sort();

  const taxFunctions = externalMutators
    .filter((fn) => !INITIALIZER_NAME.test(fn.name))
    .filter(
      (fn) =>
        [...fn.writes].some((variable) => FEE_VARIABLE.test(normalizeIdentifier(variable))) ||
        /(tax|fee)/i.test(fn.name),
    );
  const taxMutations = taxFunctions.map((fn) => fn.name).sort();
  const feeLiterals = taxFunctions.flatMap((fn) => fn.boundLiterals).filter((value) => value > 0 && value <= 10_000);
  const maxFeeLiteralBps = feeLiterals.length > 0 ? Math.max(...feeLiterals) : null;

  const dangerousCalls: SourceDanger[] = [];
  for (const fn of functions) {
    if (fn.hasSelfdestruct) dangerousCalls.push({ kind: 'SELFDESTRUCT', function: fn.name, detail: 'selfdestruct() reached from function' });
    if (fn.hasDelegatecall) dangerousCalls.push({ kind: 'DELEGATECALL', function: fn.name, detail: 'delegatecall in function body' });
    if (fn.hasLowLevelCall) dangerousCalls.push({ kind: 'LOW_LEVEL_CALL', function: fn.name, detail: 'low-level call() in function body' });
    if (fn.hasAssembly) dangerousCalls.push({ kind: 'ASSEMBLY', function: fn.name, detail: 'inline assembly block' });
    if (fn.usesTxOrigin) dangerousCalls.push({ kind: 'TX_ORIGIN', function: fn.name, detail: 'tx.origin is read' });
  }

  const transferGuards = collectTransferGuards(functions, modifierBodies);
  // A state variable alone does not enforce anything. Only a check that the
  // transfer path (or one of its modifiers) actually reads counts as a guard.
  const hasBlacklistLogic = transferGuards.some((guard) => guard.kind === 'BLACKLIST');
  const hasCooldownLogic = transferGuards.some((guard) => guard.kind === 'COOLDOWN');
  const hasTradingGate = transferGuards.some((guard) => guard.kind === 'TRADING_DISABLED');

  return {
    parsed: true,
    contractNames: [...new Set(parsedContracts.map((entry) => entry.contract.name))],
    inheritedContracts: [...inherited].sort(),
    fileCount: Object.keys(input.sources).length,
    compilerVersion: input.compilerVersion ?? null,
    stateVariables: [...stateVariables.keys()].sort(),
    sensitiveVariables,
    writes,
    unguardedPrivilegedFunctions,
    ownerWriteFunctions,
    ownerRestoreFunctions,
    mintFunctions,
    dangerousCalls: dedupeDangers(dangerousCalls),
    transferGuards,
    taxMutations,
    maxFeeLiteralBps,
    hasBlacklistLogic,
    hasCooldownLogic,
    hasTradingGate,
    notes: errors.length > 0 ? errors.slice(0, 5) : [],
  };
}

function selectContracts(
  parsedContracts: ParsedContract[],
  byName: Map<string, ParsedContract[]>,
  contractName: string | null,
): ParsedContract[] {
  const main = contractName ? byName.get(contractName)?.[0] : undefined;
  if (!main) {
    return parsedContracts.filter(
      (entry) => entry.contract.kind !== 'interface' && entry.contract.kind !== 'library',
    );
  }

  const selected: ParsedContract[] = [];
  const seen = new Set<string>();
  const queue: ParsedContract[] = [main];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || seen.has(current.contract.name)) continue;
    seen.add(current.contract.name);
    selected.push(current);
    for (const base of current.contract.baseContracts) {
      const baseName = base.baseName.namePath.split('.').pop() ?? base.baseName.namePath;
      const candidates = byName.get(baseName);
      if (candidates?.[0]) queue.push(candidates[0]);
    }
  }
  return selected;
}

function analyzeFunction(fn: FunctionDefinition): FunctionAnalysis {
  const analysis: FunctionAnalysis = {
    name: fn.name ?? (fn.isConstructor ? 'constructor' : fn.isFallback ? 'fallback' : fn.isReceiveEther ? 'receive' : 'unknown'),
    visibility: fn.visibility,
    stateMutability: fn.stateMutability,
    modifiers: fn.modifiers.map((modifier) => modifier.name),
    modifierArguments: fn.modifiers.flatMap((modifier) =>
      Array.isArray(modifier.arguments)
        ? modifier.arguments.flatMap((argument) => identifiersIn(argument))
        : [],
    ),
    writes: new Set<string>(),
    guardIdentifiers: new Set<string>(),
    calls: new Set<string>(),
    boundLiterals: [],
    hasMsgSenderCheck: false,
    hasLowLevelCall: false,
    hasDelegatecall: false,
    hasSelfdestruct: false,
    hasAssembly: false,
    usesBlockNumber: false,
    usesTimestamp: false,
    usesTxOrigin: false,
    isConstructor: fn.isConstructor,
  };

  if (!fn.body) return analysis;

  for (const identifier of analysis.modifierArguments) analysis.guardIdentifiers.add(identifier);

  walk(fn.body, (node) => {
    switch (node.type) {
      case 'BinaryOperation': {
        // @solidity-parser/parser emits every `a = b`, `a += b` and
        // `mapping[k] = v` as BinaryOperation, not as Assignment.
        if (typeof node.operator === 'string' && ASSIGNMENT_OPERATORS.has(node.operator)) {
          for (const identifier of identifiersIn(node.left)) analysis.writes.add(identifier);
        }
        break;
      }
      case 'Assignment': {
        for (const identifier of identifiersIn(node.left)) analysis.writes.add(identifier);
        break;
      }
      case 'UnaryOperation': {
        if (node.operator === 'delete' || node.operator === '++' || node.operator === '--') {
          for (const identifier of identifiersIn(node.subExpression)) analysis.writes.add(identifier);
        }
        break;
      }
      case 'FunctionCall': {
        const expression = node.expression;
        if (isNode(expression)) {
          if (expression.type === 'Identifier' && typeof expression.name === 'string') {
            analysis.calls.add(expression.name);
          }
          if (expression.type === 'MemberAccess' && typeof expression.memberName === 'string') {
            analysis.calls.add(expression.memberName);
            if (expression.memberName === 'call') analysis.hasLowLevelCall = true;
            if (expression.memberName === 'delegatecall') analysis.hasDelegatecall = true;
            if (expression.memberName === 'callcode') analysis.hasDelegatecall = true;
            if (expression.memberName === 'selfdestruct') analysis.hasSelfdestruct = true;
          }
        }
        break;
      }
      case 'InlineAssemblyStatement': {
        analysis.hasAssembly = true;
        // Inspect the Yul call names, not the serialized AST. Node type names
        // such as "AssemblyCall" contain the word "call" and would otherwise
        // mark every assembly block, including chainid(), as an external call.
        walk(node.body, (current) => {
          if (current.type !== 'AssemblyCall' || typeof current.functionName !== 'string') return;
          const name = current.functionName.toLowerCase();
          if (name === 'call' || name === 'staticcall') analysis.hasLowLevelCall = true;
          if (name === 'delegatecall' || name === 'callcode') analysis.hasDelegatecall = true;
          if (name === 'selfdestruct') analysis.hasSelfdestruct = true;
        });
        break;
      }
      case 'MemberAccess': {
        const expression = node.expression;
        if (isNode(expression) && expression.type === 'Identifier') {
          if (expression.name === 'tx' && node.memberName === 'origin') analysis.usesTxOrigin = true;
          if (expression.name === 'block' && node.memberName === 'number') analysis.usesBlockNumber = true;
          if (expression.name === 'block' && node.memberName === 'timestamp') analysis.usesTimestamp = true;
        }
        break;
      }
      case 'IfStatement': {
        for (const identifier of identifiersIn(node.condition)) analysis.guardIdentifiers.add(identifier);
        if (containsMsgSender(node.condition)) analysis.hasMsgSenderCheck = true;
        break;
      }
      default:
        break;
    }

    if (node.type === 'FunctionCall') {
      const expression = node.expression;
      if (isNode(expression) && expression.type === 'Identifier' && expression.name === 'require') {
        const args = node.arguments;
        if (Array.isArray(args)) {
          for (const arg of args) {
            for (const identifier of identifiersIn(arg)) analysis.guardIdentifiers.add(identifier);
            if (containsMsgSender(arg)) analysis.hasMsgSenderCheck = true;
          }
          // Only a comparison in a require() is a hard bound. A literal such as
          // the 10_000 basis-point denominator in `amount * tax / 10_000` is not.
          if (args[0]) collectBoundLiteral(args[0], analysis.boundLiterals);
        }
      }
    }
  });

  return analysis;
}

function collectTransferGuards(
  functions: FunctionAnalysis[],
  modifierBodies: Map<string, Set<string>>,
): SourceGuard[] {
  const guards: SourceGuard[] = [];
  const seen = new Set<string>();
  const add = (guard: SourceGuard): void => {
    const key = `${guard.kind}:${guard.function ?? ''}:${guard.detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    guards.push(guard);
  };
  const classify = (fn: FunctionAnalysis, identifier: string, origin: string): void => {
    const normalized = normalizeIdentifier(identifier);
    if (BLACKLIST_VARIABLE.test(normalized)) {
      add({ kind: 'BLACKLIST', function: fn.name, detail: `${origin} reads ${identifier}` });
    }
    if (COOLDOWN_VARIABLE.test(normalized) || /cooldown/i.test(normalized)) {
      add({ kind: 'COOLDOWN', function: fn.name, detail: `${origin} reads ${identifier}` });
    }
    if (MAX_VARIABLE.test(normalized)) {
      const kind = /wallet/i.test(identifier) ? 'MAX_WALLET' : 'MAX_TRANSACTION';
      add({ kind, function: fn.name, detail: `${origin} reads ${identifier}` });
    }
    if (TRADING_VARIABLE.test(normalized)) {
      add({ kind: 'TRADING_DISABLED', function: fn.name, detail: `${origin} reads ${identifier}` });
    }
  };

  for (const fn of functions) {
    if (!TRANSFER_FUNCTION.test(fn.name)) continue;
    for (const identifier of fn.guardIdentifiers) {
      classify(fn, identifier, 'transfer path');
    }
    // Modifiers carry most real-world transfer checks (notBlacklisted,
    // maxTxAmount, tradingOpen). Match the modifier name and read the
    // identifiers in its body, since the check is not in the function.
    for (const modifier of fn.modifiers) {
      const normalizedModifier = normalizeIdentifier(modifier);
      if (BLACKLIST_VARIABLE.test(normalizedModifier)) {
        add({ kind: 'BLACKLIST', function: fn.name, detail: `transfer path uses ${modifier}` });
      }
      if (COOLDOWN_VARIABLE.test(normalizedModifier) || /cooldown/i.test(normalizedModifier)) {
        add({ kind: 'COOLDOWN', function: fn.name, detail: `transfer path uses ${modifier}` });
      }
      if (MAX_VARIABLE.test(normalizedModifier)) {
        const kind = /wallet/i.test(modifier) ? 'MAX_WALLET' : 'MAX_TRANSACTION';
        add({ kind, function: fn.name, detail: `transfer path uses ${modifier}` });
      }
      if (TRADING_VARIABLE.test(normalizedModifier)) {
        add({ kind: 'TRADING_DISABLED', function: fn.name, detail: `transfer path uses ${modifier}` });
      }
      const bodyIdentifiers = modifierBodies.get(modifier);
      if (!bodyIdentifiers) continue;
      for (const identifier of bodyIdentifiers) {
        classify(fn, identifier, `modifier ${modifier}`);
      }
    }
    if (fn.usesBlockNumber) {
      add({ kind: 'BLOCK_NUMBER', function: fn.name, detail: 'block.number affects a transfer path' });
    }
    if (fn.usesTimestamp) {
      add({ kind: 'TIMESTAMP', function: fn.name, detail: 'block.timestamp affects a transfer path' });
    }
    if (fn.usesTxOrigin) {
      add({ kind: 'TX_ORIGIN', function: fn.name, detail: 'tx.origin is read in a transfer path' });
    }
  }
  return guards;
}

function dedupeDangers(dangers: SourceDanger[]): SourceDanger[] {
  const seen = new Set<string>();
  const out: SourceDanger[] = [];
  for (const danger of dangers) {
    const key = `${danger.kind}:${danger.function ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(danger);
    if (out.length >= 50) break;
  }
  return out;
}

function isGuarded(fn: FunctionAnalysis, accessControlledModifiers: Set<string>): boolean {
  if (INITIALIZER_NAME.test(fn.name)) return true;
  if (fn.hasMsgSenderCheck) return true;
  return fn.modifiers.some(
    (modifier) => GUARD_MODIFIER.test(modifier) || accessControlledModifiers.has(modifier),
  );
}

function isView(fn: FunctionAnalysis): boolean {
  return fn.stateMutability === 'view' || fn.stateMutability === 'pure' || fn.stateMutability === 'constant';
}

function containsMsgSender(node: unknown): boolean {
  let found = false;
  walk(node, (current) => {
    if (current.type !== 'MemberAccess') return;
    const expression = current.expression;
    if (isNode(expression) && expression.type === 'Identifier' && expression.name === 'msg' && current.memberName === 'sender') {
      found = true;
    }
  });
  return found;
}

function identifiersIn(node: unknown): string[] {
  const identifiers: string[] = [];
  walk(node, (current) => {
    if (current.type === 'Identifier' && typeof current.name === 'string') {
      identifiers.push(current.name);
    }
  });
  return identifiers;
}

function walk(node: unknown, visit: (node: AnyNode) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const record = node as AnyNode;
  if (typeof record.type === 'string') visit(record);
  for (const [key, value] of Object.entries(record)) {
    if (key === 'loc' || key === 'range' || key === 'comments') continue;
    walk(value, visit);
  }
}

function isNode(value: unknown): value is AnyNode {
  return Boolean(value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string');
}

function normalizeIdentifier(name: string): string {
  return name.toLowerCase().replace(/^_+/, '').replace(/[^a-z0-9]/g, '');
}

/** Records a numeric comparand when a require() bounds a tax/fee variable. */
function collectBoundLiteral(node: unknown, out: number[]): void {
  walk(node, (current) => {
    if (current.type !== 'BinaryOperation' || typeof current.operator !== 'string') return;
    if (!['<=', '<', '>=', '>'].includes(current.operator)) return;
    const leftVariables = identifiersIn(current.left).map(normalizeIdentifier);
    const rightVariables = identifiersIn(current.right).map(normalizeIdentifier);
    if (leftVariables.some((name) => /(tax|fee|bps)/i.test(name))) {
      const bound = numberIn(current.right);
      if (bound !== null) out.push(bound);
    }
    if (rightVariables.some((name) => /(tax|fee|bps)/i.test(name))) {
      const bound = numberIn(current.left);
      if (bound !== null) out.push(bound);
    }
  });
}

function numberIn(node: unknown): number | null {
  if (!isNode(node) || node.type !== 'NumberLiteral') return null;
  return parseNumber(String(node.number ?? ''));
}

function parseNumber(raw: string): number | null {
  const clean = raw.replace(/_/g, '');
  try {
    if (/^0x[0-9a-f]+$/i.test(clean)) {
      const value = Number(BigInt(clean));
      return Number.isSafeInteger(value) ? value : null;
    }
    if (/^\d+$/.test(clean)) {
      const value = Number(clean);
      return Number.isSafeInteger(value) ? value : null;
    }
  } catch {
    return null;
  }
  return null;
}

function emptySourceFacts(notes: string[]): SourceFacts {
  return {
    parsed: false,
    contractNames: [],
    inheritedContracts: [],
    fileCount: 0,
    compilerVersion: null,
    stateVariables: [],
    sensitiveVariables: [],
    writes: [],
    unguardedPrivilegedFunctions: [],
    ownerWriteFunctions: [],
    ownerRestoreFunctions: [],
    mintFunctions: [],
    dangerousCalls: [],
    transferGuards: [],
    taxMutations: [],
    maxFeeLiteralBps: null,
    hasBlacklistLogic: false,
    hasCooldownLogic: false,
    hasTradingGate: false,
    notes,
  };
}
