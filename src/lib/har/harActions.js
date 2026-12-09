/**
 * Correlate an MDS call to a perfLog Action event, ported from parser.js.
 *
 * Match by widget-id overlap (format-insensitive: perfLog emits bare 32-hex
 * ids, MDS bodies use dashed UUIDs). The action time window is only a
 * tiebreaker — perfLog timestamps are local while HAR starts are UTC, so a hard
 * time gate would reject real matches; when no window contains the entry start,
 * the widget-overlapping event with the latest actionTstamp wins.
 */
import { normalizeWidgetId } from './harClassify'
import { parseSapTstamp } from './sapTime'

export function matchActionForCall(row, events) {
  if (!Array.isArray(events) || events.length === 0) return null
  const callWidgets = new Set((row.widgetIds || []).map(normalizeWidgetId).filter(Boolean))
  if (callWidgets.size === 0) return null

  const overlapping = events.filter((ev) =>
    ev.widgets.some((w) => callWidgets.has(normalizeWidgetId(w.widgetId))),
  )
  if (overlapping.length === 0) return null

  const entryStart = Date.parse(row.entry?.startedDateTime || '')
  if (!Number.isNaN(entryStart)) {
    const within = overlapping.filter((ev) => {
      const start = parseSapTstamp(ev.actionTstamp)
      const end = start + (ev.durationMs || 0)
      return !Number.isNaN(start) && entryStart >= start && entryStart <= end
    })
    if (within.length) {
      return within.sort((a, b) => parseSapTstamp(b.actionTstamp) - parseSapTstamp(a.actionTstamp))[0]
    }
  }
  // Fallback: latest actionTstamp among widget-overlapping events.
  return overlapping.sort((a, b) => parseSapTstamp(b.actionTstamp) - parseSapTstamp(a.actionTstamp))[0]
}
