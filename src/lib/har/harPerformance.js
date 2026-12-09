/**
 * Performance extraction from an MDS response body (or a batch Batch[] slice),
 * ported from parser.js. SAC PerformanceData times are in SECONDS; callers
 * scale to ms with formatDurationMs(sec * 1000).
 */

const BACKEND_DESC = 'Overall runtime' // strict ===: "EPM: Overall runtime" is a different measure
const CPU_DESC = 'CPU Time'
const MEM_DESC = 'Peak memory usage estimate'
const PLAN_EXEC_DESC = 'Plan execution' // present ONLY on a cache miss

function measurements(node) {
  const m = node?.PerformanceData?.Measurements
  return Array.isArray(m) ? m : null
}

/**
 * { backend, cpu, memoryBytes, cacheHit } from a response node.
 * backend/cpu in SECONDS; memoryBytes in bytes; cacheHit true|false|null.
 */
export function extractPerformance(node) {
  const m = measurements(node)
  if (!m) return { backend: null, cpu: null, memoryBytes: null, cacheHit: null }
  let backend = null
  let cpu = null
  let memoryBytes = null
  let planExec = false
  for (const meas of m) {
    if (meas.Description === BACKEND_DESC && typeof meas.Time === 'number') backend = meas.Time
    else if (meas.Description === CPU_DESC && typeof meas.Time === 'number') cpu = meas.Time
    else if (meas.Description === MEM_DESC && typeof meas.Value === 'number') memoryBytes = meas.Value
    else if (meas.Description === PLAN_EXEC_DESC) planExec = true
  }
  return { backend, cpu, memoryBytes, cacheHit: !planExec }
}

/** Normalize every measurement to { description, time, value, calls } (seconds). */
export function extractMeasurements(node) {
  const m = measurements(node)
  if (!m) return []
  return m.map((x) => ({
    description: x.Description ?? '',
    time: typeof x.Time === 'number' ? x.Time : null,
    value: typeof x.Value === 'number' ? x.Value : null,
    calls: typeof x.Calls === 'number' ? x.Calls : null,
  }))
}

/**
 * Hierarchical timing tree from PerformanceData.ExecutionSteps (the
 * PerformanceDataV2 contract). Returns [] when absent. time/timestamp seconds.
 */
export function extractExecutionSteps(node) {
  const steps = node?.PerformanceData?.ExecutionSteps
  if (!Array.isArray(steps)) return []
  const walk = (s) => ({
    description: s.Description ?? '',
    time: typeof s.Time === 'number' ? s.Time : null,
    timestamp: typeof s.Timestamp === 'number' ? s.Timestamp : null,
    values: s.UnsignedValues || null,
    children: Array.isArray(s.Children) ? s.Children.map(walk) : [],
  })
  return steps.map(walk)
}

/**
 * Response messages merged from PerformanceAnalysis.Messages[] and every
 * Grids[].Messages[]. Each -> { type, number, text, details? }.
 */
export function extractMessages(node) {
  const out = []
  const push = (arr) => {
    if (!Array.isArray(arr)) return
    for (const m of arr) out.push({ type: m.Type ?? '', number: m.Number ?? null, text: m.Text ?? '', details: m.Details })
  }
  push(node?.PerformanceAnalysis?.Messages)
  if (Array.isArray(node?.Grids)) for (const g of node.Grids) push(g.Messages)
  return out
}

/** Per-grid row×column sizes from Grids[].CellArraySizes. */
export function extractCellSizes(node) {
  if (!Array.isArray(node?.Grids)) return []
  const out = []
  for (const g of node.Grids) {
    const sizes = g.CellArraySizes
    if (Array.isArray(sizes)) for (const s of sizes) out.push({ rows: s.Rows ?? null, columns: s.Columns ?? null })
  }
  return out
}
