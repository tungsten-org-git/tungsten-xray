import type { Finding, ScannerFacts } from '../../types.js';

export type FindingInputs = ScannerFacts;
/** Findings are created without an area; the builder assigns the risk axis. */
export type AddFinding = (finding: Omit<Finding, 'area'>) => void;
