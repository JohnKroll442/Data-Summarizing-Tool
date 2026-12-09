/**
 * perfLog (Actions) parsing, ported from parser.js. Sourced from the response
 * body of SAC's /userFriendlyPerfLog call. Groups client-side timings per user
 * event (Log On, Open Story, …), each event expanding to its widgets.
 *
 * perfLog times are already MILLISECONDS (unlike MDS PerformanceData seconds).
 */
import { parseSapTstamp } from './sapTime'

export function isPerfLogEntry(slim) {
  if (!/userFriendlyPerfLog/.test(slim?.url || '')) return false
  const body = slim.res
  return body != null && Array.isArray(body.fact)
}

export function selectPerfLogEntries(entries) {
  return entries.filter(isPerfLogEntry)
}

const eventKey = (f) => `${f.userAction}|${f.userActionDetails}|${f.actionTstamp}`

/**
 * Parse one perfLog response into event objects:
 *   { key, userAction, userActionDetails, actionTstamp, storyName, durationMs,
 *     widgets: [{ widgetId, widgetName, widgetType, timestamp, durationMs,
 *                 offsetMs, renderingMs, backendMs, networkMs }] }
 *
 * fact[] holds two record kinds correlated by widgetId:
 *  - render fact (no `type`): event fields + render timestamps.
 *  - backend fact (type:"xhr"): perfDataRuntime (backend ms) + ttfb (ms).
 */
export function parsePerfLog(responseBody) {
  const facts = responseBody?.fact
  if (!Array.isArray(facts)) return []

  const renderFacts = facts.filter((f) => f && f.type !== 'xhr' && f.userAction != null)
  const backendByWidget = new Map()
  for (const f of facts) {
    if (f?.type === 'xhr' && f.widgetId != null && !backendByWidget.has(f.widgetId)) {
      backendByWidget.set(f.widgetId, f)
    }
  }

  const events = new Map()
  for (const f of renderFacts) {
    const key = eventKey(f)
    if (!events.has(key)) {
      events.set(key, {
        key,
        userAction: f.userAction,
        userActionDetails: f.userActionDetails,
        actionTstamp: f.actionTstamp,
        storyName: f.storyName || '',
        widgets: [],
      })
    }
    const actionStart = parseSapTstamp(f.actionTstamp)
    const renderStart = parseSapTstamp(f.widgetRenderTstampStart)
    const renderEnd = parseSapTstamp(f.widgetRenderTstamp)
    const durationMs = safeDiff(renderEnd, renderStart)
    const offsetMs = safeDiff(renderStart, actionStart)
    const backend = backendByWidget.get(f.widgetId)
    const ttfb = typeof backend?.ttfb === 'number' ? backend.ttfb : null
    const backendMs = typeof backend?.perfDataRuntime === 'number' ? backend.perfDataRuntime : null
    const isData = ttfb != null
    const renderingMs = isData && durationMs != null ? Math.max(0, durationMs - ttfb) : durationMs
    const networkMs = isData && backendMs != null ? Math.max(0, ttfb - backendMs) : null

    events.get(key).widgets.push({
      widgetId: f.widgetId,
      widgetName: f.widgetName || f.widgetId,
      widgetType: f.widgetType || '',
      timestamp: f.widgetRenderTstampStart,
      durationMs,
      offsetMs,
      renderingMs,
      backendMs,
      networkMs,
    })
  }

  return [...events.values()].map(finalizeEvent)
}

function finalizeEvent(ev) {
  ev.widgets.sort((a, b) => sortTs(a.timestamp, b.timestamp))
  ev.durationMs = ev.widgets.reduce((mx, w) => {
    const end = (w.offsetMs ?? 0) + (w.durationMs ?? 0)
    return end > mx ? end : mx
  }, 0)
  return ev
}

/**
 * Merge events parsed from MULTIPLE perfLog responses: SAC can flush one logical
 * event's telemetry across several responses. Collapse by key, concat widgets
 * (dedup by widgetId, first wins), recompute duration.
 */
export function mergePerfLogEvents(eventLists) {
  const byKey = new Map()
  for (const list of eventLists) {
    for (const ev of list) {
      if (!byKey.has(ev.key)) {
        byKey.set(ev.key, { ...ev, widgets: [...ev.widgets] })
      } else {
        const merged = byKey.get(ev.key)
        const seen = new Set(merged.widgets.map((w) => w.widgetId))
        for (const w of ev.widgets) if (!seen.has(w.widgetId)) merged.widgets.push(w)
      }
    }
  }
  return [...byKey.values()].map(finalizeEvent)
}

function safeDiff(a, b) {
  if (Number.isNaN(a) || Number.isNaN(b)) return null
  return Math.max(0, a - b)
}

function sortTs(a, b) {
  const pa = parseSapTstamp(a)
  const pb = parseSapTstamp(b)
  if (Number.isNaN(pa)) return 1
  if (Number.isNaN(pb)) return -1
  return pa - pb
}
