import type { Finding, ScannerFacts } from '../../types.js';

export type FindingInputs = ScannerFacts;
export type AddFinding = (finding: Finding) => void;
