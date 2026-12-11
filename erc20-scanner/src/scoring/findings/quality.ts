import type { AddFinding, FindingInputs } from './types.js';

export function addQualityFindings(inputs: FindingInputs, add: AddFinding): void {
  const { holders, simulation } = inputs;
  // --------------------------------------------------------------- data quality
  if (simulation.status !== 'COMPLETED') {
    add({
      id: 'SIMULATION_UNAVAILABLE',
      category: 'DATA_QUALITY',
      severity: 'INFO',
      confidence: 'HIGH',
      title: 'Trade simulation is incomplete',
      description:
        'The engine could not run a full buy and sell cycle. Honeypot and tax findings are therefore based on static evidence only.',
      evidence: simulation.errors.slice(0, 3),
      recommendation: 'Run the scan with an archive RPC or with an Anvil fork for a live trade test.',
    });
  }

  if (holders.coverage === 'partial') {
    add({
      id: 'HOLDER_DATA_PARTIAL',
      category: 'DATA_QUALITY',
      severity: 'INFO',
      confidence: 'HIGH',
      title: 'Holder data is partial',
      description: 'The holder list or the transfer-log scan did not cover the full history.',
      evidence: holders.limitations.slice(0, 3),
      recommendation: 'Use an indexer with full history before you trust the concentration numbers.',
    });
  }

}
