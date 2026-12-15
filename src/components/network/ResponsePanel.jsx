import { useMemo, useState } from 'react'
import { formatDurationMs, formatFileSize, formatCount } from '../../lib/format'
import ActionViewSwitcher from '../ActionViewSwitcher'
import CacheBadge from './CacheBadge'
import NetworkJsonTree from './NetworkJsonTree'
import NetworkPerfTree from './NetworkPerfTree'
import { Section, Row } from './DetailPrimitives'
import { messageSeverity } from './responseHelpers'
import {
  extractMeasurements,
  extractExecutionSteps,
  extractCellSizes,
  extractMessages,
} from '../../lib/har/harPerformance'
import './ResponsePanel.css'

/**
 * ResponsePanel — the Response tab's own sub-tab group, replacing the former
 * raw-JSON-only Response tab. Three sub-tabs present the response cleanly:
 *
 *   Overview   — cache / object / result size / messages at a glance
 *   Performance— backend/cpu/memory + the measurements table + Perf Tree
 *   Raw        — the existing JSON tree (developer escape hatch)
 *
 * All data is already parsed onto row / responseObj; this panel is pure
 * presentation over the existing extractors.
 */
function ResponsePanel({ row, responseObj }) {
  const [tab, setTab] = useState('overview')

  const isParent = !!row?.isBatchParent

  const execSteps = useMemo(() => (responseObj ? extractExecutionSteps(responseObj) : []), [responseObj])

  const subTabs = useMemo(
    () => [
      { key: 'overview', label: 'Overview' },
      { key: 'performance', label: 'Performance' },
      { key: 'raw', label: 'Raw' },
    ],
    [],
  )

  const activeTab = subTabs.some((t) => t.key === tab) ? tab : 'overview'

  return (
    <div className="nw-response">
      <ActionViewSwitcher views={subTabs} activeView={activeTab} onChange={setTab} ariaLabel="Response views" />
      <div className="nw-response-body">
        {activeTab === 'overview' && <OverviewTab row={row} responseObj={responseObj} isParent={isParent} />}
        {activeTab === 'performance' && <PerformanceTab responseObj={responseObj} execSteps={execSteps} isParent={isParent} />}
        {activeTab === 'raw' && <NetworkJsonTree data={responseObj ?? {}} rootLabel="response" />}
      </div>
    </div>
  )
}

function OverviewTab({ row, responseObj, isParent }) {
  const sizes = useMemo(() => (responseObj ? extractCellSizes(responseObj) : []), [responseObj])
  const messages = useMemo(() => (responseObj ? extractMessages(responseObj) : []), [responseObj])

  if (isParent) return <div className="nw-empty">Batch parent is an aggregate — select a child for its response.</div>
  if (!responseObj) return <div className="nw-empty">No response body.</div>

  const severity = messageSeverity(messages)

  return (
    <div className="nw-summary">
      <Section title="Result">
        <Row label="Cache" value={<CacheBadge hit={row?.cacheHit} />} />
        <Row label="Object" value={row?.objectId || '—'} />
        <Row label="Story" value={row?.storyName || '—'} />
        <Row label="Instance ID" value={<span className="nw-break">{row?.instanceId || '—'}</span>} />
      </Section>

      <Section title="Returned Data">
        {sizes.length ? (
          sizes.map((s, i) => (
            <Row key={i} label={`Grid ${i + 1}`} value={`${s.rows ?? '?'} rows × ${s.columns ?? '?'} cols`} />
          ))
        ) : (
          <div className="nw-empty">This response returned no grids.</div>
        )}
      </Section>

      <Section title={`Messages (${messages.length})`}>
        {messages.length ? (
          <table className={`nw-msg-table${severity === 'error' ? ' nw-msg-table--error' : ''}`}>
            <thead><tr><th>Type</th><th>Number</th><th>Text</th></tr></thead>
            <tbody>
              {messages.map((m, i) => (
                <tr key={i}><td>{m.type}</td><td>{m.number ?? '—'}</td><td>{m.text}</td></tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="nw-empty">No warnings or errors.</div>
        )}
      </Section>
    </div>
  )
}

function PerformanceTab({ responseObj, execSteps, isParent }) {
  const [sort, setSort] = useState({ key: 'time', dir: 'desc' })
  const measures = useMemo(() => (responseObj ? extractMeasurements(responseObj) : []), [responseObj])
  const sorted = useMemo(() => {
    const arr = [...measures]
    arr.sort((a, b) => {
      const av = a[sort.key]
      const bv = b[sort.key]
      if (typeof av === 'number' || typeof bv === 'number') {
        const diff = (av ?? -Infinity) - (bv ?? -Infinity)
        return sort.dir === 'desc' ? -diff : diff
      }
      const cmp = String(av ?? '').localeCompare(String(bv ?? ''))
      return sort.dir === 'desc' ? -cmp : cmp
    })
    return arr
  }, [measures, sort])

  if (isParent) return <div className="nw-empty">Batch parent is an aggregate — select a child for its measurements.</div>
  if (!measures.length && !execSteps.length) return <div className="nw-empty">No PerformanceData measurements in this response.</div>

  const header = (key, label) => (
    <th
      className="nw-sortable"
      onClick={() => setSort((s) => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }))}
    >
      {label}{sort.key === key ? (sort.dir === 'desc' ? ' ▼' : ' ▲') : ''}
    </th>
  )

  return (
    <div className="nw-response-perf">
      {measures.length ? (
        <table className="nw-perf-table">
          <thead>
            <tr>{header('description', 'Description')}{header('time', 'Time')}{header('value', 'Value')}{header('calls', 'Calls')}</tr>
          </thead>
          <tbody>
            {sorted.map((m, i) => (
              <tr key={i}>
                <td>{m.description}</td>
                <td className="nw-num">{m.time != null ? formatDurationMs(m.time * 1000) : '—'}</td>
                <td className="nw-num">{m.value != null ? (m.description === 'Peak memory usage estimate' ? formatFileSize(m.value) : formatCount(m.value)) : '—'}</td>
                <td className="nw-num">{m.calls != null ? formatCount(m.calls) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {execSteps.length ? (
        <div className="nw-response-perftree">
          <div className="nw-section-title">Execution Steps</div>
          <NetworkPerfTree steps={execSteps} />
        </div>
      ) : null}
    </div>
  )
}

export default ResponsePanel
