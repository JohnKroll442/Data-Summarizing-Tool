/**
 * buildHarPayload — serialize the parsed SAC HAR into a compact, JSON-safe
 * payload for the HAR AI backend (POST /api/har/summary and /api/har/session).
 *
 * The raw HAR is huge; this payload is the SLIM view the LLM sees. Everything is
 * computed deterministically here (cache rates, slowest calls, dominant phase per
 * action) so the model narrates numbers it is given rather than deriving them.
 *
 * Inputs come straight from useHarData():
 *   model          { fileName, fileSize, pageStart, ... }  (parseHar.buildModel)
 *   rows           MDS table rows                           (parseHar.buildRows)
 *   perfLogEvents  client-side action telemetry             (harPerfLog)
 *
 * Row timing fields are already attached by buildRows()/extractPerformance():
 *   e2eMs, backendMs, cpuMs, memoryBytes, cacheHit, widget, storyName, messages.
 * perfLog widgets carry per-phase ms: offsetMs, renderingMs, backendMs, networkMs.
 */

const TOP_N = 15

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

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function round(v) {
  const n = num(v)
  return n == null ? null : Math.round(n)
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

function buildMdsSummary(rows) {
  const leaves = leafCalls(rows)
  const parents = (rows || []).filter((r) => r.isBatchParent)

  const withCache = leaves.filter((c) => c.cacheHit === true || c.cacheHit === false)
  const hits = withCache.filter((c) => c.cacheHit === true).length
  const misses = withCache.filter((c) => c.cacheHit === false).length
  const cacheKnown = withCache.length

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
      memory_bytes: num(c.memoryBytes),
    }))

  const cacheMisses = leaves
    .filter((c) => c.cacheHit === false)
    .sort((a, b) => (num(b.e2eMs) ?? 0) - (num(a.e2eMs) ?? 0))
    .slice(0, TOP_N)
    .map((c) => ({
      type: c.type || '',
      widget: c.widget || '',
      story: c.storyName || '',
      e2e_ms: round(c.e2eMs),
      backend_ms: round(c.backendMs),
    }))

  const topBackend = [...leaves]
    .filter((c) => num(c.backendMs) != null)
    .sort((a, b) => (num(b.backendMs) ?? 0) - (num(a.backendMs) ?? 0))
    .slice(0, TOP_N)
    .map((c) => ({
      type: c.type || '',
      widget: c.widget || '',
      story: c.storyName || '',
      backend_ms: round(c.backendMs),
      cpu_ms: round(c.cpuMs),
      cache_hit: c.cacheHit,
    }))

  const childCounts = parents.map((p) => (p.children || []).length)
  const avgChildren = childCounts.length
    ? Math.round((childCounts.reduce((s, n) => s + n, 0) / childCounts.length) * 10) / 10
    : 0

  return {
    total_leaf_calls: leaves.length,
    batch_parents: parents.length,
    avg_batch_children: avgChildren,
    cache: {
      known: cacheKnown,
      hits,
      misses,
      hit_rate_pct: cacheKnown ? Math.round((hits / cacheKnown) * 1000) / 10 : null,
    },
    slowest_calls: slowest,
    cache_misses: cacheMisses,
    top_backend_calls: topBackend,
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
      }
    })

  return {
    total_actions: events.length,
    slowest_actions: slowest,
  }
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

  return {
    schema_version: '1.0',
    meta: {
      file_name: fileName || model?.fileName || 'unknown',
      generated_at: new Date().toISOString(),
      total_mds_rows: safeRows.length,
      total_actions: safeEvents.length,
    },
    mds_summary: buildMdsSummary(safeRows),
    action_summary: buildActionSummary(safeEvents),
  }
}
