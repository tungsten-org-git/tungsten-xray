/**
 * Mutable state for the current decode. Keeping it in one module makes stale
 * response checks explicit and keeps the decoders' return values pure.
 */
export const state = {
  generation: 0,
  live: null,
  fetchedRawHex: null,
  lastRender: null,
  summaryRows: [],
  activeTab: 'tx',
  tabValues: {},
  tokenMeta: {},
  solTransaction: null
};

/** Start a new decode and invalidate every request that is already in flight. */
export function beginDecode() {
  state.generation += 1;
  state.live = null;
  state.fetchedRawHex = null;
  return state.generation;
}

/** Invalidate in-flight work without starting a new decode. */
export function cancelPending() {
  state.generation += 1;
  state.live = null;
  state.fetchedRawHex = null;
  state.lastRender = null;
  state.summaryRows = [];
}

export function isStale(generation) {
  return generation != null && generation !== state.generation;
}
