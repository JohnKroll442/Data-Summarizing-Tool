/**
 * buildHarPayload — serialize the parsed SAC HAR into a compact, JSON-safe
 * payload for the HAR AI backend (POST /api/har/summary and /api/har/session).
 *
 * The raw HAR is huge; this payload is the SLIM view the LLM sees. Everything is
 * computed deterministically here (cache rates, slowest calls, dominant phase per
 * action, per-widget/story/type rollups) so the model narrates numbers it is
 * given rather than deriving them.
 *
 * GetResponse focus: every MDS row IS an INA GetResponse call. The mds_summary
 * block is therefore a deep profile of those calls — timing distribution, cache
 * cost, per-type / per-widget / per-story load, biggest payloads, duplicate
 * (redundant) queries, backend warnings/errors, and failed calls.
 *
 * Inputs come straight from useHarData():
 *   model          { fileName, fileSize, pageStart, ... }  (parseHar.buildModel)
 *   rows           MDS table rows                           (parseHar.buildRows)
 *   perfLogEvents  client-side action telemetry             (harPerfLog)
 *
 * Row timing fields are already attached by buildRows()/extractPerformance():
 *   e2eMs, backendMs, cpuMs, memoryBytes, cacheHit, widget, storyName, subType,
 *   objectId, messages, entry (slim entry → sizeBytes, status, statusText).
 * perfLog widgets carry per-phase ms: offsetMs, renderingMs, backendMs, networkMs.
 */

import { extractDimensions, extractDynamicFilters } from './harLayout'
import { extractCellSizes, extractExecutionSteps, extractMeasurements } from './harPerformance'

const TOP_N = 15

// Upper bound on the uncapped instance corpus sent to the backend for on-demand
// retrieval. Far above the 200-row narration cap; only guards a pathologically
// large capture from bloating the one-time session-create upload.
const MAX_INSTANCES = 20000

/** Flatten MDS rows to LEAF calls: batch children + non-batch flat rows.
 *  Batch PARENTS carry no cache/backend/cpu of their own (those live on the
 *  children), so they are excluded from per-call timing stats. */
function leafCalls(rows) {
  const leaves = []
  for (const r of rows || []) {
    if (r.isBatchParent) {
      for (const c of r.children || []) leaves.push(c)
    } else {
      leaves.push(r)
    }
  }
  return leaves
}

/** One entry per NETWORK response (flat rows + batch parents). Batch children
 *  share their parent's response, so byte sizes are attributed here, not to the
 *  individual child queries. */
function responseUnits(rows) {
  return (rows || []).map((r) => ({
    row: r,
    bytes: num(r.entry?.sizeBytes) ?? 0,
    isBatch: !!r.isBatchParent,
  }))
}

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function round(v) {
  const n = num(v)
  return n == null ? null : Math.round(n)
}

function sum(arr, pick) {
  let t = 0
  for (const x of arr) t += num(pick(x)) ?? 0
  return Math.round(t)
}

/** p-th percentile (0..100) of a numeric array; null when empty. */
function percentile(values, p) {
  const v = values.filter((x) => num(x) != null).sort((a, b) => a - b)
  if (!v.length) return null
  const idx = Math.min(v.length - 1, Math.floor((p / 100) * v.length))
  return Math.round(v[idx])
}

/** Dominant phase for an action: the largest of summed network/backend/render
 *  across its widgets. Returns { dominant, network_ms, backend_ms, render_ms }. */
function actionPhases(event) {
  let network = 0
  let backend = 0
  let render = 0
  for (const w of event.widgets || []) {
    network += num(w.networkMs) ?? 0
    backend += num(w.backendMs) ?? 0
    render += num(w.renderingMs) ?? 0
  }
  const phases = [
    ['network', network],
    ['backend', backend],
    ['render', render],
  ]
  phases.sort((a, b) => b[1] - a[1])
  const dominant = phases[0][1] > 0 ? phases[0][0] : null
  return {
    dominant,
    network_ms: Math.round(network),
    backend_ms: Math.round(backend),
    render_ms: Math.round(render),
  }
}

/** The single slowest widget (by durationMs) within an action. */
function topWidget(event) {
  let best = null
  for (const w of event.widgets || []) {
    const d = num(w.durationMs) ?? 0
    if (!best || d > (num(best.durationMs) ?? 0)) best = w
  }
  if (!best) return null
  return {
    widget_name: best.widgetName || best.widgetId || '',
    widget_type: best.widgetType || '',
    duration_ms: round(best.durationMs),
    network_ms: round(best.networkMs),
    backend_ms: round(best.backendMs),
    render_ms: round(best.renderingMs),
  }
}

/** Every widget WITHIN an action, with its own client-side phase split
 *  (network / backend / render) from the perfLog. Sorted by duration, capped so
 *  a huge action can't bloat the payload. This is what lets a follow-up answer
 *  "which of THIS action's widgets was slowest / had the most backend" — data
 *  that is NOT in the global by_widget MDS rollup. */
function actionWidgets(event, limit = 25) {
  return (event.widgets || [])
    .map((w) => ({
      widget_name: w.widgetName || w.widgetId || '',
      widget_type: w.widgetType || '',
      duration_ms: round(w.durationMs),
      network_ms: round(w.networkMs),
      backend_ms: round(w.backendMs),
      render_ms: round(w.renderingMs),
    }))
    .sort((a, b) => (b.duration_ms ?? 0) - (a.duration_ms ?? 0))
    .slice(0, limit)
}

/* ─── GetResponse (MDS) profiling helpers ─────────────────────────────────── */

/** Group leaf calls by a key function → sorted array of rollup objects. */
function rollup(leaves, keyFn, labelKey) {
  const map = new Map()
  for (const c of leaves) {
    const key = keyFn(c)
    if (key == null || key === '') continue
    if (!map.has(key)) {
      map.set(key, { [labelKey]: key, calls: 0, total_backend_ms: 0, total_e2e_ms: 0, cache_hits: 0, cache_misses: 0 })
    }
    const s = map.get(key)
    s.calls += 1
    s.total_backend_ms += num(c.backendMs) ?? 0
    s.total_e2e_ms += num(c.e2eMs) ?? 0
    if (c.cacheHit === true) s.cache_hits += 1
    if (c.cacheHit === false) s.cache_misses += 1
  }
  return [...map.values()].map((s) => ({
    ...s,
    total_backend_ms: Math.round(s.total_backend_ms),
    total_e2e_ms: Math.round(s.total_e2e_ms),
    avg_backend_ms: s.calls ? Math.round(s.total_backend_ms / s.calls) : 0,
  }))
}

/** Backend warnings / errors surfaced in GetResponse response bodies.
 *
 * SAC repeats the SAME validation message across many widget responses, so we
 * GROUP by (type, text) and report DISTINCT messages with an occurrence count.
 * Reporting raw occurrences made one benign, repeated notice look like hundreds
 * of separate errors — which the LLM then crowned "the biggest problem". The
 * grouped view lets it see "one message, repeated N times" instead. */
function collectMessages(leaves) {
  let errorOccurrences = 0
  let warningOccurrences = 0
  const groups = new Map()
  for (const c of leaves) {
    for (const m of c.messages || []) {
      const type = String(m.type || '').toLowerCase()
      const isError = type.includes('error')
      const isWarning = type.includes('warn')
      if (!isError && !isWarning) continue
      if (isError) errorOccurrences += 1
      else warningOccurrences += 1
      const text = String(m.text || '').trim()
      const key = `${type}|${text}`
      if (!groups.has(key)) {
        groups.set(key, {
          type: m.type || '',
          number: m.number ?? null,
          text: text.slice(0, 300),
          count: 0,
          example_widget: c.widget || '',
        })
      }
      groups.get(key).count += 1
    }
  }
  const distinct = [...groups.values()].sort((a, b) => b.count - a.count).slice(0, TOP_N)
  return {
    distinct_count: groups.size,
    error_occurrences: errorOccurrences,
    warning_occurrences: warningOccurrences,
    // Each entry is ONE distinct message with how many calls emitted it.
    messages: distinct,
  }
}

/** Repeated identical queries (same type/subType/widget/object) — redundant
 *  fetches that cost backend time more than once. Returns the FULL sorted list
 *  (the caller slices for display and derives the totals from all of it). */
function duplicateQueries(leaves) {
  const map = new Map()
  for (const c of leaves) {
    const key = [c.type || '', c.subType || '', c.widget || '', c.objectId || ''].join('|')
    if (!map.has(key)) {
      map.set(key, {
        type: c.type || '', sub_type: c.subType || null,
        widget: c.widget || '', story: c.storyName || '',
        count: 0, total_backend_ms: 0, total_cpu_ms: 0, cache_misses: 0,
      })
    }
    const s = map.get(key)
    s.count += 1
    s.total_backend_ms += num(c.backendMs) ?? 0
    s.total_cpu_ms += num(c.cpuMs) ?? 0
    if (c.cacheHit === false) s.cache_misses += 1
  }
  return [...map.values()]
    .filter((s) => s.count > 1 && (s.widget || s.type))
    .map((s) => ({
      ...s,
      total_backend_ms: Math.round(s.total_backend_ms),
      total_cpu_ms: Math.round(s.total_cpu_ms),
      // Reclaimable cost = the REPEAT executions only (total minus one kept
      // run). If the first result were cached/reused, the other count-1 runs are
      // the waste. This is the number to cite for "wasted/redundant backend" —
      // total_backend_ms still includes the one execution you'd keep.
      wasted_backend_ms: Math.round(s.total_backend_ms * (s.count - 1) / s.count),
      wasted_cpu_ms: Math.round(s.total_cpu_ms * (s.count - 1) / s.count),
    }))
    .sort((a, b) => b.wasted_backend_ms - a.wasted_backend_ms || b.count - a.count)
}

/** Precomputed totals across ALL duplicate groups (not just the top-N shown in
 *  duplicate_queries), so the narrator cites ONE authoritative reclaimable
 *  figure instead of hand-summing rows — which drifts and undercounts when the
 *  list is capped. */
function duplicateSummary(dups) {
  return {
    total_duplicate_queries: dups.length,
    total_duplicate_executions: dups.reduce((n, d) => n + d.count, 0),
    total_wasted_backend_ms: dups.reduce((n, d) => n + d.wasted_backend_ms, 0),
    total_wasted_cpu_ms: dups.reduce((n, d) => n + d.wasted_cpu_ms, 0),
  }
}

function buildMdsSummary(rows) {
  const leaves = leafCalls(rows)
  const parents = (rows || []).filter((r) => r.isBatchParent)
  const units = responseUnits(rows)
  const dups = duplicateQueries(leaves)

  // ── cache ────────────────────────────────────────────────────────────────
  const withCache = leaves.filter((c) => c.cacheHit === true || c.cacheHit === false)
  const hits = withCache.filter((c) => c.cacheHit === true)
  const misses = withCache.filter((c) => c.cacheHit === false)
  const cacheKnown = withCache.length

  // ── timing distribution across all GetResponse calls ──────────────────────
  const e2eValues = leaves.map((c) => num(c.e2eMs)).filter((v) => v != null)
  const timing = {
    total_backend_ms: sum(leaves, (c) => c.backendMs),
    total_cpu_ms: sum(leaves, (c) => c.cpuMs),
    total_e2e_ms: sum(leaves, (c) => c.e2eMs),
    e2e_p50_ms: percentile(e2eValues, 50),
    e2e_p90_ms: percentile(e2eValues, 90),
    e2e_max_ms: e2eValues.length ? Math.max(...e2eValues) : null,
    total_response_bytes: sum(units, (u) => u.bytes),
  }

  // ── slowest calls (by e2e) ─────────────────────────────────────────────────
  const slowest = [...leaves]
    .filter((c) => num(c.e2eMs) != null)
    .sort((a, b) => (num(b.e2eMs) ?? 0) - (num(a.e2eMs) ?? 0))
    .slice(0, TOP_N)
    .map((c) => ({
      type: c.type || '',
      sub_type: c.subType || null,
      widget: c.widget || '',
      story: c.storyName || '',
      cache_hit: c.cacheHit,
      e2e_ms: round(c.e2eMs),
      backend_ms: round(c.backendMs),
      cpu_ms: round(c.cpuMs),
      // Backend PEAK MEMORY estimate for this query — NOT payload/response size.
      peak_memory_bytes: num(c.memoryBytes),
      status: num(c.entry?.status),
    }))

  const cacheMisses = [...misses]
    .sort((a, b) => (num(b.backendMs) ?? 0) - (num(a.backendMs) ?? 0))
    .slice(0, TOP_N)
    .map((c) => ({
      type: c.type || '',
      sub_type: c.subType || null,
      widget: c.widget || '',
      story: c.storyName || '',
      e2e_ms: round(c.e2eMs),
      backend_ms: round(c.backendMs),
      cpu_ms: round(c.cpuMs),
    }))

  // ── biggest responses (payload volume) ─────────────────────────────────────
  const biggest = [...units]
    .filter((u) => u.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, TOP_N)
    .map((u) => ({
      label: u.isBatch ? `Batch (${(u.row.children || []).length} queries)` : (u.row.widget || u.row.type || ''),
      type: u.row.type || '',
      story: u.row.storyName || '',
      response_bytes: u.bytes,
    }))

  const childCounts = parents.map((p) => (p.children || []).length)
  const totalChildren = childCounts.reduce((s, n) => s + n, 0)
  const avgChildren = childCounts.length
    ? Math.round((totalChildren / childCounts.length) * 10) / 10
    : 0

  const failed = leaves
    .filter((c) => { const s = num(c.entry?.status); return s != null && s >= 400 })
    .slice(0, TOP_N)
    .map((c) => ({
      type: c.type || '', widget: c.widget || '', story: c.storyName || '',
      status: num(c.entry?.status), status_text: c.entry?.statusText || '',
    }))

  return {
    total_getresponse_calls: leaves.length,
    batch_parents: parents.length,
    total_batch_children: totalChildren,
    avg_batch_children: avgChildren,
    timing,
    cache: {
      known: cacheKnown,
      hits: hits.length,
      misses: misses.length,
      hit_rate_pct: cacheKnown ? Math.round((hits.length / cacheKnown) * 1000) / 10 : null,
      // Cost framing: backend time spent in missed vs hit calls. A miss means a
      // "Plan execution" — the backend rebuilt and ran the query plan.
      miss_backend_ms: sum(misses, (c) => c.backendMs),
      hit_backend_ms: sum(hits, (c) => c.backendMs),
      // Exhaustive list of WHICH leaf calls were cache hits, so the hit location
      // never has to be inferred (there are typically only a handful).
      hit_calls: hits.map((c) => ({
        type: c.type || '',
        sub_type: c.subType || null,
        widget: c.widget || '',
        story: c.storyName || '',
        backend_ms: round(c.backendMs),
      })),
    },
    by_type: rollup(leaves, (c) => `${c.type || ''}${c.subType ? ' / ' + c.subType : ''}`, 'type')
      .sort((a, b) => b.total_backend_ms - a.total_backend_ms),
    by_widget: rollup(leaves, (c) => c.widget, 'widget')
      .sort((a, b) => b.total_backend_ms - a.total_backend_ms)
      .slice(0, TOP_N),
    by_story: rollup(leaves, (c) => c.storyName, 'story')
      .sort((a, b) => b.total_backend_ms - a.total_backend_ms)
      .slice(0, 10),
    slowest_calls: slowest,
    cache_misses: cacheMisses,
    biggest_responses: biggest,
    duplicate_queries: dups.slice(0, TOP_N),
    duplicate_summary: duplicateSummary(dups),
    response_messages: collectMessages(leaves),
    failed_calls: failed,
    // Per-instance drill-down list (one row per INA call / InstanceId).
    instances: buildInstances(leaves),
  }
}

/** Bounded copy of an execution-step tree: description + time_ms (+ nested
 *  children), depth- and node-capped so a deep "Plan execution" tree can't bloat
 *  the per-instance payload. HAR step times are SECONDS; emitted here as ms
 *  (withDisplayFields adds the `_fmt` sibling at every depth). */
function slimSteps(steps, budget = { n: 40 }, depth = 0) {
  if (!Array.isArray(steps) || depth > 3 || budget.n <= 0) return []
  const out = []
  for (const s of steps) {
    if (budget.n <= 0) break
    budget.n -= 1
    const node = {
      description: s.description || '',
      time_ms: typeof s.time === 'number' ? Math.round(s.time * 1000) : null,
    }
    const kids = slimSteps(s.children, budget, depth + 1)
    if (kids.length) node.children = kids
    out.push(node)
  }
  return out
}

/** One leaf call → one instance row. Shared by the capped narration list
 *  (buildInstances) and the uncapped retrieval corpus (buildHarInstances) so the
 *  two can never drift in shape. */
function instanceRow(c) {
  // "Parallel Factor" exactly as the Details pane derives it: CPU time ÷ backend
  // time (a value > 1 means the backend used multiple cores/threads). Null when
  // backend time is 0/absent so we never divide by zero.
  const parallelFactor =
    c.cpuMs != null && c.backendMs ? Math.round((c.cpuMs / c.backendMs) * 100) / 100 : null
  // Request / response nodes for this instance, resolved exactly as the Details
  // pane does (NetworkDetailsPane): batch children carry request/responseSlice;
  // flat rows carry entry.req / entry.res.
  const reqNode = c.isBatchChild ? c.requestSlice : c.entry?.req ?? null
  const resNode = c.isBatchChild ? c.responseSlice : c.entry?.res ?? null
  // Query dimensions (rows vs columns axes), same source as the Details pane's
  // LAYOUT section. Names only — bounded — so "which dimensions are on the rows /
  // columns of this instance" is answerable without the raw Analytics definition.
  const dims = extractDimensions(reqNode)
  const rowDims = dims.rows.map((d) => d.name).filter(Boolean).slice(0, 50)
  const colDims = dims.columns.map((d) => d.name).filter(Boolean).slice(0, 50)
  // Dynamic filters on the query (Details pane LAYOUT → Filters): each dimension
  // with its selected value ranges {comparison, low, high}. Answers "what is
  // instance X filtered on / which dimensions are filtered". Bounded.
  const filters = extractDynamicFilters(reqNode)
    .slice(0, 50)
    .map((f) => ({
      dimension: f.dimension || '',
      values: (f.values || []).slice(0, 25).map((v) => ({
        comparison: v.comparison ?? null,
        low: v.low ?? null,
        high: v.high ?? null,
      })),
    }))
  // Returned grid size(s) — one {rows, columns} per grid in the response, same
  // source as the Details pane's RESPONSE "N rows × M cols". Most instances have
  // a single grid; cap for the rare multi-grid response.
  const grids = extractCellSizes(resNode)
    .slice(0, 10)
    .map((g) => ({ rows: num(g.rows), columns: num(g.columns) }))
  // Full PerformanceData measurements table (Details pane RESPONSE → Performance),
  // beyond the three summarized above — each with its Calls count. time in ms.
  const measurements = extractMeasurements(resNode)
    .slice(0, 40)
    .map((m) => ({
      description: m.description || '',
      time_ms: m.time != null ? Math.round(m.time * 1000) : null,
      value: m.value,
      calls: m.calls,
    }))
  // Hierarchical execution-step timing tree (RESPONSE → Performance → Execution
  // Steps), bounded. Answers "which step was slowest / what steps ran".
  const executionSteps = slimSteps(extractExecutionSteps(resNode))
  return {
    instance_id: c.instanceId || '',
    type: c.type || '',
    sub_type: c.subType || null,
    widget: c.widget || '',
    object: c.objectId || '',
    story: c.storyName || '',
    cache_hit: c.cacheHit,
    e2e_ms: round(c.e2eMs),
    backend_ms: round(c.backendMs),
    cpu_ms: round(c.cpuMs),
    peak_memory_bytes: num(c.memoryBytes),
    parallel_factor: parallelFactor,
    // Dimensions on the query's rows / columns axes (dimension names).
    row_dimensions: rowDims,
    column_dimensions: colDims,
    // Dynamic filters applied to the query (dimension + selected value ranges).
    filters,
    // Returned data grid shape(s). `returned_rows` / `returned_cols` mirror the
    // first (usually only) grid for single-value answers; `returned_grids` keeps
    // the full per-grid list.
    returned_rows: grids.length ? grids[0].rows : null,
    returned_cols: grids.length ? grids[0].columns : null,
    returned_grids: grids,
    // Full measurements table (each {description, time_ms, value, calls}).
    measurements,
    // Bounded execution-step timing tree (each {description, time_ms, children?}).
    execution_steps: executionSteps,
    // Per-instance response messages — the SAME list the Details pane's
    // MESSAGES section shows (info/notice/warning/error), so instance-level
    // "what are its messages" questions can be answered. Capped and truncated to
    // bound payload size on captures with very chatty responses.
    messages: (c.messages || []).slice(0, 25).map((m) => ({
      type: m.type ?? '',
      number: m.number ?? null,
      text: String(m.text || '').trim().slice(0, 300),
    })),
  }
}

/** Full per-call (per-instance) drill-down list. Each leaf call is one INA
 *  instance (an InstanceId in the table). Unlike the top-N rollups, this lets a
 *  question enumerate a widget's instances or find one by timing/object/cache.
 *  Sorted by e2e so a very large capture keeps its most relevant calls; capped
 *  to bound payload size (truncation is reported in the `note`). */
function buildInstances(leaves, cap = 200) {
  const sorted = [...leaves].sort((a, b) => (num(b.e2eMs) ?? 0) - (num(a.e2eMs) ?? 0))
  const capped = sorted.slice(0, cap)
  const truncated = leaves.length > capped.length
  return {
    total: leaves.length,
    returned: capped.length,
    truncated,
    note: truncated
      ? `Only the ${capped.length} slowest of ${leaves.length} instances are listed (by end-to-end time); some widgets may be partially represented.`
      : 'Every instance in the capture is listed.',
    rows: capped.map(instanceRow),
  }
}

function buildActionSummary(perfLogEvents) {
  const events = perfLogEvents || []
  const slowest = [...events]
    .sort((a, b) => (num(b.durationMs) ?? 0) - (num(a.durationMs) ?? 0))
    .slice(0, TOP_N)
    .map((ev) => {
      const phases = actionPhases(ev)
      return {
        action: ev.userAction || '',
        details: ev.userActionDetails || '',
        story: ev.storyName || '',
        duration_ms: round(ev.durationMs),
        widget_count: (ev.widgets || []).length,
        dominant_phase: phases.dominant,
        network_ms: phases.network_ms,
        backend_ms: phases.backend_ms,
        render_ms: phases.render_ms,
        top_widget: topWidget(ev),
        // Full per-widget phase breakdown for THIS action (perfLog). Lets a
        // follow-up answer "which of this action's widgets was slowest / had the
        // most backend" — distinct from the global by_widget MDS rollup.
        widgets: actionWidgets(ev),
      }
    })

  return {
    total_actions: events.length,
    slowest_actions: slowest,
  }
}

/* ─── display formatting (mirror src/lib/format.js so answers match the views) ─ */

/** Milliseconds → the exact string the views show (formatDurationMs). */
function fmtMs(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  const sign = n < 0 ? '-' : ''
  const a = Math.abs(n)
  if (a < 1) return `${sign}${a.toFixed(2)} ms`
  if (a < 1000) return `${sign}${Math.round(a)} ms`
  if (a < 60000) return `${sign}${(a / 1000).toFixed(1)} s`
  const totalSec = Math.round(a / 1000)
  return `${sign}${Math.floor(totalSec / 60)}m ${totalSec % 60}s`
}

/** Bytes → the exact string the views show (formatFileSize, 1024-based). */
function fmtBytes(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  if (n < 1024) return `${n} B`
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`
  return `${(n / 1073741824).toFixed(1)} GB`
}

/** Recursively attach a ready-to-print sibling for every *_ms / *_bytes number
 *  (e.g. backend_ms: 2103 → backend_ms_fmt: "2.1 s"). The narrator prints the
 *  _fmt string verbatim so durations/sizes always match the on-screen views;
 *  the raw number stays for ranking and arithmetic. */
function withDisplayFields(value) {
  if (Array.isArray(value)) return value.map(withDisplayFields)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = withDisplayFields(v)
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (k.endsWith('_ms')) {
          const f = fmtMs(v)
          if (f != null) out[`${k}_fmt`] = f
        } else if (k.endsWith('_bytes')) {
          const f = fmtBytes(v)
          if (f != null) out[`${k}_fmt`] = f
        }
      }
    }
    return out
  }
  return value
}

/**
 * Build the FULL, uncapped per-instance corpus for server-side on-demand
 * retrieval. Sent once on HAR chat session create and stored on the session; the
 * backend filters it per question and injects only the matching rows. Kept
 * SEPARATE from the compact payload (whose `mds_summary.instances` stays capped
 * at 200 for narration) so the LLM context stays small while drill-downs can
 * reach every call. Rows carry `_fmt` siblings like every other payload number.
 *
 * @param {object}   params
 * @param {object[]} params.rows   buildRows() output (MDS table rows)
 * @returns {object[]} uncapped instance rows (same shape as instanceRow)
 */
export function buildHarInstances({ rows } = {}) {
  const safeRows = Array.isArray(rows) ? rows : []
  const leaves = leafCalls(safeRows)
  // Safeguard: bound the one-time upload far above the 200 narration cap.
  const capped = leaves.length > MAX_INSTANCES ? leaves.slice(0, MAX_INSTANCES) : leaves
  return withDisplayFields(capped.map(instanceRow))
}

/**
 * Build the full HAR agent payload.
 *
 * @param {object}   params
 * @param {object}   params.model          buildModel() output
 * @param {object[]} params.rows           buildRows() output (MDS table rows)
 * @param {object[]} params.perfLogEvents  parsed perfLog action events
 * @param {string}   params.fileName       loaded HAR file name
 * @returns {object} JSON-safe payload
 */
export function buildHarPayload({ model, rows, perfLogEvents, fileName } = {}) {
  const safeRows = Array.isArray(rows) ? rows : []
  const safeEvents = Array.isArray(perfLogEvents) ? perfLogEvents : []

  return withDisplayFields({
    schema_version: '1.1',
    meta: {
      file_name: fileName || model?.fileName || 'unknown',
      generated_at: new Date().toISOString(),
      total_mds_rows: safeRows.length,
      total_actions: safeEvents.length,
    },
    mds_summary: buildMdsSummary(safeRows),
    action_summary: buildActionSummary(safeEvents),
  })
}
