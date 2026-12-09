import { useState } from 'react'
import { formatDurationMs } from '../../lib/format'
import { perfClockTime } from '../../lib/har/sapTime'
import ActionsWaterfall from './ActionsWaterfall'
import './ActionsTab.css'

/**
 * ActionsTab — client-side performance per user event, from the perfLog
 * response. A waterfall chart over an expandable table: one parent row per
 * event, expanding to one child row per widget (Timestamp / Duration / Offset /
 * Rendering / Backend / Network).
 */
function ActionsTab({ events }) {
  const [expanded, setExpanded] = useState(() => new Set())

  const toggle = (key) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  if (!events || events.length === 0) {
    return <div className="nw-empty">No action telemetry (userFriendlyPerfLog) in this HAR.</div>
  }

  return (
    <div className="nw-actions">
      <ActionsWaterfall events={events} />

      <table className="nw-actions-table">
        <thead>
          <tr>
            <th className="nw-ac-name">Event / Widget</th>
            <th>Timestamp</th>
            <th className="nw-num">Duration</th>
            <th className="nw-num">Offset</th>
            <th className="nw-num">Rendering</th>
            <th className="nw-num">Backend</th>
            <th className="nw-num">Network</th>
          </tr>
        </thead>
        <tbody>
          {events.map((ev) => {
            const open = expanded.has(ev.key)
            return (
              <FragmentRows
                key={ev.key}
                ev={ev}
                open={open}
                onToggle={() => toggle(ev.key)}
              />
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function FragmentRows({ ev, open, onToggle }) {
  return (
    <>
      <tr className="nw-ac-event" onClick={onToggle}>
        <td className="nw-ac-name">
          <span className="nw-ac-caret">{ev.widgets.length ? (open ? '▾' : '▸') : ''}</span>
          {ev.userAction}<span className="nw-ac-sub"> · {ev.userActionDetails}</span>
        </td>
        <td>{perfClockTime(ev.actionTstamp)}</td>
        <td className="nw-num">{formatDurationMs(ev.durationMs || 0)}</td>
        <td className="nw-num">—</td>
        <td className="nw-num">—</td>
        <td className="nw-num">—</td>
        <td className="nw-num">—</td>
      </tr>
      {open
        ? ev.widgets.map((w, i) => (
            <tr key={w.widgetId || i} className="nw-ac-widget">
              <td className="nw-ac-name nw-ac-indent">{w.widgetName}<span className="nw-ac-sub"> · {w.widgetType}</span></td>
              <td>{perfClockTime(w.timestamp)}</td>
              <td className="nw-num">{fmt(w.durationMs)}</td>
              <td className="nw-num">{fmt(w.offsetMs)}</td>
              <td className="nw-num">{fmt(w.renderingMs)}</td>
              <td className="nw-num">{fmt(w.backendMs)}</td>
              <td className="nw-num">{fmt(w.networkMs)}</td>
            </tr>
          ))
        : null}
    </>
  )
}

function fmt(ms) {
  return typeof ms === 'number' ? formatDurationMs(ms) : '—'
}

export default ActionsTab
