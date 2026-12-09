/**
 * Layout/metadata extraction for the Details → Summary tab, ported from
 * parser.js. Reads the request-side Analytics Definition.
 */
import { unwrapAnalytics, asObject } from './harClassify'

/** Story name from ClientInfo.Context (request body or batch-item). */
export function extractStoryName(node) {
  return node?.ClientInfo?.Context?.StoryName || ''
}

/**
 * Dimensions split by axis -> { rows: [...], columns: [...] }, each
 * { name, readMode, hierarchy, leaves }. From Analytics.Definition.Dimensions.
 */
export function extractDimensions(node) {
  const a = unwrapAnalytics(node)
  const dims = a?.Definition?.Dimensions
  const out = { rows: [], columns: [] }
  if (!Array.isArray(dims)) return out
  const leafSet = extractLeafDimensions(node)
  for (const d of dims) {
    const entry = {
      name: d.Name || '',
      readMode: d.ReadMode || d.Hierarchy?.ReadMode || '',
      hierarchy: hierarchyLabel(d),
      leaves: leafSet.has(d.Name),
    }
    const axis = String(d.Axis || '').toLowerCase()
    if (axis === 'columns') out.columns.push(entry)
    else out.rows.push(entry)
  }
  return out
}

function hierarchyLabel(d) {
  const h = d.Hierarchy
  if (!h) return ''
  if (h.ExpandBottomUp) return `${h.Name || 'H'} ↑`
  return h.Name || 'H1'
}

/**
 * Dynamic filters from Analytics.Definition.DynamicFilter.Selection — a
 * recursive operator tree. We descend nested Operator.SubSelections so filters
 * wrapped under Operator[And] are included. Each -> { dimension, values: [...] }.
 */
export function extractDynamicFilters(node) {
  const a = unwrapAnalytics(node)
  const sel = a?.Definition?.DynamicFilter?.Selection
  if (!sel) return []
  const operands = collectSetOperands(sel)
  const byDim = new Map()
  for (const op of operands) {
    const dim = dimOf(op.FieldName)
    if (!dim) continue
    if (!byDim.has(dim)) byDim.set(dim, [])
    byDim.get(dim).push({ comparison: op.Comparison, low: op.Low, high: op.High })
  }
  return [...byDim.entries()].map(([dimension, values]) => ({ dimension, values }))
}

function collectSetOperands(sel, acc = []) {
  if (!sel || typeof sel !== 'object') return acc
  if (sel.FieldName && (sel.Low !== undefined || sel.Comparison !== undefined)) acc.push(sel)
  const op = sel.Operator
  if (op?.SubSelections) for (const s of op.SubSelections) collectSetOperands(s, acc)
  if (Array.isArray(sel.SubSelections)) for (const s of sel.SubSelections) collectSetOperands(s, acc)
  if (Array.isArray(sel.Operands)) for (const s of sel.Operands) collectSetOperands(s, acc)
  return acc
}

function dimOf(fieldName) {
  if (typeof fieldName !== 'string') return ''
  // "[DIM].key" -> DIM
  const m = fieldName.match(/^\[?([^\].]+)/)
  return m ? m[1] : fieldName
}

/**
 * Dimensions in "Show Only Leaves" mode — detected by a filter operand marked
 * (MDS-all) + LowNavigations Leaves. Returns a Set of dimension names.
 */
export function extractLeafDimensions(node) {
  const a = unwrapAnalytics(node)
  const sel = a?.Definition?.DynamicFilter?.Selection
  const set = new Set()
  if (!sel) return set
  const operands = collectSetOperands(sel)
  for (const op of operands) {
    const nav = asObject(op.LowNavigations) || op.LowNavigations
    const isLeaves = op.Low === '(MDS-all)' && (op.LowNavigations === 'Leaves' || nav?.Type === 'Leaves')
    if (isLeaves) {
      const dim = dimOf(op.FieldName)
      if (dim) set.add(dim)
    }
  }
  return set
}
