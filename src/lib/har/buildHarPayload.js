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
 *  fetches that cost backend time more than once. */
function duplicateQueries(leaves) {
  const map = new Map()
  for (const c of leaves) {
    const key = [c.type || '', c.subType || '', c.widget || '', c.objectId || ''].join('|')
    if (!map.has(key)) {
      map.set(key, {
        type: c.type || '', sub_type: c.subType || null,
        widget: c.widget || '', story: c.storyName || '',
        count: 0, total_backend_ms: 0, cache_misses: 0,
      })
    }
    const s = map.get(key)
    s.count += 1
    s.total_backend_ms += num(c.backendMs) ?? 0
    if (c.cacheHit === false) s.cache_misses += 1
  }
  return [...map.values()]
    .filter((s) => s.count > 1 && (s.widget || s.type))
    .map((s) => ({ ...s, total_backend_ms: Math.round(s.total_backend_ms) }))
    .sort((a, b) => b.total_backend_ms - a.total_backend_ms || b.count - a.count)
    .slice(0, TOP_N)
}

function buildMdsSummary(rows) {
  const leaves = leafCalls(rows)
  const parents = (rows || []).filter((r) => r.isBatchParent)
  const units = responseUnits(rows)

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
    duplicate_queries: duplicateQueries(leaves),
    response_messages: collectMessages(leaves),
    failed_calls: failed,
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
    schema_version: '1.1',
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
