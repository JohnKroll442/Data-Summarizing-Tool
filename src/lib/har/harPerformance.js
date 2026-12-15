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

/** Per-grid row×column sizes for the Overview "Returned Data" section. */
export function extractCellSizes(node) {
  if (!Array.isArray(node?.Grids)) return []
  const resultSet = node?.PerformanceAnalysis?.ResultSet
  return node.Grids.map((g) => gridSize(g, resultSet))
}

/**
 * Per-grid data for the Response → Data Grid view. One entry per grid in Grids[]:
 *   { rows, columns,
 *     cells:       string[][] | null,    // row-major formatted values
 *     rowHeaders:  { dims: string[], labels: string[][] } | null,  // left headers
 *     colHeaders:  { dims: string[], labels: string[][] } | null } // top headers
 *
 * `rowHeaders.labels[r]` is one member label per row dimension; `colHeaders`
 * likewise per column. INA often returns only the grid shape (empty Cells), so
 * `cells` / headers are null in that common case and the view degrades to a
 * size/dimensions summary.
 */
export function extractGridCells(node) {
  if (!Array.isArray(node?.Grids)) return []
  const resultSet = node?.PerformanceAnalysis?.ResultSet
  return node.Grids.map((g) => {
    const { rows, columns } = gridSize(g, resultSet)
    return {
      rows,
      columns,
      cells: gridCells(g, columns),
      rowHeaders: axisHeaders(g, 'Rows'),
      colHeaders: axisHeaders(g, 'Columns'),
    }
  })
}

/**
 * { rows, columns } for a grid, in order of preference: Axes[] tuple counts
 * (the actual returned shape), the CellArraySizes [rowCount, colCount] number
 * tuple, then the response-level ResultSet counts. Any still-unknown side → null.
 */
function gridSize(grid, resultSet) {
  let rows = axisTupleCount(grid, 'Rows')
  let columns = axisTupleCount(grid, 'Columns')

  const sizes = grid?.CellArraySizes
  if (Array.isArray(sizes) && typeof sizes[0] === 'number') {
    if (rows == null) rows = sizes[0]
    if (columns == null) columns = sizes[1] ?? null
  }

  if (rows == null && typeof resultSet?.NumberOfRows === 'number') rows = resultSet.NumberOfRows
  if (columns == null && typeof resultSet?.NumberOfColumns === 'number') columns = resultSet.NumberOfColumns

  return { rows: rows ?? null, columns: columns ?? null }
}

/** TupleCount of the grid's Rows/Columns axis, or null when absent. */
function axisTupleCount(grid, type) {
  const ax = Array.isArray(grid?.Axes) ? grid.Axes.find((a) => a?.Type === type) : null
  return typeof ax?.TupleCount === 'number' ? ax.TupleCount : null
}

/**
 * Inline cell values as a string[][], or null when nothing renderable. Prefers
 * the already-formatted Cells.ValuesFormatted.Values; when those are absent it
 * falls back to the raw Cells.Values.Values, rounding each number so the table
 * shows "667,911,245.11" rather than "667911245.1075988". Row-major, chunked
 * into `columns`-wide rows.
 */
function gridCells(grid, columns) {
  const cells = grid?.Cells
  if (!cells || typeof columns !== 'number' || columns <= 0) return null

  const formatted = cells.ValuesFormatted?.Values
  const useFormatted = Array.isArray(formatted) && formatted.length > 0
  const raw = cells.Values?.Values
  const values = useFormatted ? formatted : raw
  if (!Array.isArray(values) || values.length === 0) return null

  const toCell = useFormatted ? tidyFormatted : roundRaw
  const matrix = []
  for (let i = 0; i < values.length; i += columns) {
    matrix.push(values.slice(i, i + columns).map(toCell))
  }
  return matrix
}

function cellToString(v) {
  if (v == null) return ''
  if (typeof v === 'object') {
    // SAC cells are sometimes { Value, FormattedValue } — prefer the formatted text.
    if ('FormattedValue' in v) return String(v.FormattedValue ?? '')
    if ('Value' in v) return String(v.Value ?? '')
    return ''
  }
  return String(v)
}

/**
 * Tidy a server-"formatted" cell. For calculated measures the INA "formatted"
 * string is still a long decimal (e.g. "64,657,109.3252483", "0.5359657"), so
 * round anything that is purely numeric (optionally with grouping / sign);
 * leave genuine text (member names, blanks, units) untouched.
 */
function tidyFormatted(v) {
  const s = cellToString(v)
  if (!/^-?[\d,]*\.?\d+$/.test(s.trim())) return s
  return roundRaw(s.replace(/,/g, ''))
}

/** Round a raw numeric cell to a readable string (grouping + ≤2 trimmed decimals). */
function roundRaw(v) {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return cellToString(v)
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

/**
 * Reconstruct an axis's member headers → { dims, labels } where `dims` are the
 * dimension display names and `labels[k]` is one member label per dimension for
 * tuple index k. INA lays this out as ONE Tuple per dimension whose
 * MemberIndexes.Values (length = TupleCount) index into that dimension's chosen
 * label attribute Values. Returns null when the axis carries no dimensions.
 */
function axisHeaders(grid, type) {
  const ax = Array.isArray(grid?.Axes) ? grid.Axes.find((a) => a?.Type === type) : null
  const dims = ax?.Dimensions
  const tuples = ax?.Tuples
  if (!Array.isArray(dims) || dims.length === 0 || !Array.isArray(tuples)) return null

  const count = typeof ax.TupleCount === 'number' ? ax.TupleCount : null
  const perDim = dims.map((d, di) => {
    const attr = labelAttr(d)
    const vals = Array.isArray(attr?.Values) ? attr.Values : []
    const idx = tuples[di]?.MemberIndexes?.Values
    return { vals, idx: Array.isArray(idx) ? idx : [] }
  })

  const len = count ?? Math.max(0, ...perDim.map((p) => p.idx.length))
  if (len === 0) return null

  const labels = []
  for (let k = 0; k < len; k++) {
    labels.push(perDim.map((p) => String(p.vals[p.idx[k]] ?? '')))
  }
  return { dims: dims.map((d) => d.Description || d.Name || ''), labels }
}

/** Pick a dimension's member-label attribute: Text → HierarchyText → last. */
function labelAttr(dim) {
  const attrs = Array.isArray(dim?.Attributes) ? dim.Attributes : []
  if (attrs.length === 0) return null
  return (
    attrs.find((a) => a.PresentationType === 'Text') ||
    attrs.find((a) => a.PresentationType === 'HierarchyText') ||
    attrs[attrs.length - 1]
  )
}
