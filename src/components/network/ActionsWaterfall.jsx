import { useMemo, useState } from 'react'
import { formatDurationMs } from '../../lib/format'
import { parseSapTstamp, perfClockTime } from '../../lib/har/sapTime'
import './ActionsWaterfall.css'

/**
 * ActionsWaterfall — dependency-free div-bar waterfall, ported from the
 * extension. Two views toggled by `chartActionKey`:
 *  - overview: one bar per event on a shared wall-clock timeline.
 *  - drill-down: one bar per widget, positioned at its offset, segmented
 *    Network → Backend → Rendering.
 */
function ActionsWaterfall({ events }) {
  const [actionKey, setActionKey] = useState(null)

  const overview = useMemo(() => {
    const items = events
      .map((ev) => ({ ev, start: parseSapTstamp(ev.actionTstamp), dur: ev.durationMs || 0 }))
      .filter((x) => !Number.isNaN(x.start))
      .sort((a, b) => a.start - b.start)
    if (!items.length) return null
    const t0 = Math.min(...items.map((x) => x.start))
    const t1 = Math.max(...items.map((x) => x.start + x.dur))
    return { items, t0, span: Math.max(1, t1 - t0) }
  }, [events])

  if (!overview) return <div className="nw-empty">No action telemetry in this HAR.</div>

  const drillEvent = actionKey != null ? events.find((e) => e.key === actionKey) : null

  if (drillEvent) return <WidgetDrill event={drillEvent} onBack={() => setActionKey(null)} />

  return (
    <div className="nw-wf">
      <div className="nw-wf-head">
        <span className="nw-wf-title">All actions</span>
        <span className="nw-wf-hint">click a bar to drill into its widgets</span>
      </div>
      {overview.items.map(({ ev, start, dur }) => {
        const startPct = (start - overview.t0) / overview.span
        const widthPct = dur / overview.span
        return (
          <div key={ev.key} className="nw-wf-row" onClick={() => setActionKey(ev.key)}>
            <div className="nw-wf-label" title={`${ev.userAction} · ${ev.userActionDetails}`}>
              {ev.userAction}<span className="nw-wf-sub"> · {ev.userActionDetails}</span>
            </div>
            <div className="nw-wf-track">
              <div className="nw-wf-bar nw-wf-seg-action" style={{ left: `${startPct * 100}%`, width: `${Math.max(widthPct * 100, 0.4)}%` }}>
                <span className="nw-wf-dur">{formatDurationMs(dur)}</span>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function WidgetDrill({ event, onBack }) {
  const widgets = event.widgets || []
  const span = Math.max(1, widgets.reduce((mx, w) => Math.max(mx, (w.offsetMs ?? 0) + (w.durationMs ?? 0)), 0))

  return (
    <div className="nw-wf">
      <div className="nw-wf-head">
        <button type="button" className="nw-wf-back" onClick={onBack}>← All actions</button>
        <span className="nw-wf-title">{event.userAction} · {event.userActionDetails}</span>
        <span className="nw-wf-legend">
          <i className="nw-wf-seg-net" /> Network
          <i className="nw-wf-seg-backend" /> Backend
          <i className="nw-wf-seg-render" /> Rendering
        </span>
      </div>
      {widgets.map((w, i) => {
        const offset = w.offsetMs ?? 0
        const net = w.networkMs ?? 0
        const backend = w.backendMs ?? 0
        const render = w.renderingMs ?? (w.durationMs ?? 0)
        const pct = (ms) => (ms / span) * 100
        return (
          <div key={w.widgetId || i} className="nw-wf-row">
            <div className="nw-wf-label" title={w.widgetName}>
              {w.widgetName}<span className="nw-wf-sub"> · {w.widgetType}</span>
            </div>
            <div className="nw-wf-track">
              <div className="nw-wf-bar nw-wf-composite" style={{ left: `${pct(offset)}%`, width: `${Math.max(pct(net + backend + render), 0.4)}%` }}>
                {net > 0 ? <span className="nw-wf-seg nw-wf-seg-net" style={{ width: `${(net / (net + backend + render)) * 100}%` }} /> : null}
                {backend > 0 ? <span className="nw-wf-seg nw-wf-seg-backend" style={{ width: `${(backend / (net + backend + render)) * 100}%` }} /> : null}
                {render > 0 ? <span className="nw-wf-seg nw-wf-seg-render" style={{ width: `${(render / (net + backend + render)) * 100}%` }} /> : null}
                <span className="nw-wf-dur">{formatDurationMs(w.durationMs ?? 0)}</span>
              </div>
            </div>
          </div>
        )
      })}
      <div className="nw-wf-foot">Action start: {perfClockTime(event.actionTstamp)}</div>
    </div>
  )
}

export default ActionsWaterfall
