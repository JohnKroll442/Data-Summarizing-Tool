import { useMemo, useState } from 'react'
import { formatDurationMs, formatFileSize, formatCount } from '../../lib/format'
import ActionViewSwitcher from '../ActionViewSwitcher'
import CacheBadge from './CacheBadge'
import NetworkJsonTree from './NetworkJsonTree'
import NetworkPerfTree from './NetworkPerfTree'
import { extractMeasurements, extractExecutionSteps, extractCellSizes } from '../../lib/har/harPerformance'
import { extractStoryName, extractDimensions, extractDynamicFilters } from '../../lib/har/harLayout'
import { matchActionForCall } from '../../lib/har/harActions'
import './NetworkDetailsPane.css'

/**
 * NetworkDetailsPane — right-side details for the selected MDS call. Sub-tabs:
 * Summary · Request · Response · Performance · Perf Tree (only when the
 * response carries ExecutionSteps) · Headers. All bodies are inline in the
 * .har, so everything resolves synchronously.
 */
function NetworkDetailsPane({ row, perfLogEvents, onClose }) {
  const [tab, setTab] = useState('summary')

  // Request / response objects for the selected row (batch children use slices).
  const { requestObj, responseObj } = useMemo(() => {
    if (!row) return { requestObj: null, responseObj: null }
    if (row.isBatchChild) return { requestObj: row.requestSlice, responseObj: row.responseSlice }
    return { requestObj: row.entry?.req ?? null, responseObj: row.entry?.res ?? null }
  }, [row])

  const execSteps = useMemo(() => (responseObj ? extractExecutionSteps(responseObj) : []), [responseObj])

  const tabs = useMemo(() => {
    const base = [
      { key: 'summary', label: 'Summary' },
      { key: 'request', label: 'Request' },
      { key: 'response', label: 'Response' },
      { key: 'performance', label: 'Performance' },
    ]
    if (execSteps.length) base.push({ key: 'perftree', label: 'Perf Tree' })
    base.push({ key: 'headers', label: 'Headers' })
    return base
  }, [execSteps.length])

  if (!row) return null

  // Fall back to Summary if the active tab vanished (e.g. Perf Tree hidden).
  const activeTab = tabs.some((t) => t.key === tab) ? tab : 'summary'

  return (
    <aside className="nw-details">
      <div className="nw-details-head">
        <div className="nw-details-title">
          <span className="nw-details-type">{row.type}{row.subType ? ` · ${row.subType}` : ''}</span>
          <span className="nw-details-id" title={row.instanceId}>{row.instanceId || '—'}</span>
        </div>
        <button type="button" className="nw-details-close" onClick={onClose} aria-label="Close details">✕</button>
      </div>

      <ActionViewSwitcher views={tabs} activeView={activeTab} onChange={setTab} ariaLabel="Call details" />

      <div className="nw-details-body">
        {activeTab === 'summary' && <SummaryTab row={row} requestObj={requestObj} responseObj={responseObj} perfLogEvents={perfLogEvents} />}
        {activeTab === 'request' && <NetworkJsonTree data={requestObj ?? {}} rootLabel="request" />}
        {activeTab === 'response' && <NetworkJsonTree data={responseObj ?? {}} rootLabel="response" />}
        {activeTab === 'performance' && <PerformanceTab responseObj={responseObj} isParent={row.isBatchParent} />}
        {activeTab === 'perftree' && <NetworkPerfTree steps={execSteps} />}
        {activeTab === 'headers' && <HeadersTab row={row} />}
      </div>
    </aside>
  )
}

function SummaryTab({ row, requestObj, responseObj, perfLogEvents }) {
  const action = useMemo(() => matchActionForCall(row, perfLogEvents), [row, perfLogEvents])
  const story = extractStoryName(requestObj)
  const dims = useMemo(() => extractDimensions(requestObj), [requestObj])
  const filters = useMemo(() => extractDynamicFilters(requestObj), [requestObj])
  const cells = useMemo(() => extractCellSizes(responseObj), [responseObj])
  const messages = row.messages || []
  const parallel = row.cpuMs != null && row.backendMs ? (row.cpuMs / row.backendMs).toFixed(2) : '—'

  return (
    <div className="nw-summary">
      <Section title="Metadata">
        <Row label="Action" value={action ? `${action.userAction} · ${action.userActionDetails}` : '—'} />
        <Row label="Story" value={story || '—'} />
        <Row label="Widget" value={row.widget || '—'} />
        <Row label="Object" value={row.objectId || '—'} />
        <Row label="Type" value={`${row.type}${row.subType ? ` · ${row.subType}` : ''}${row.isDataInput ? ' · Data Entry' : ''}`} />
      </Section>

      <Section title="Performance / Runtime">
        <Row label="Cache" value={<CacheBadge hit={row.cacheHit} />} />
        <Row label="E2E Duration" value={fmtMs(row.e2eMs)} />
        <Row label="Backend" value={fmtMs(row.backendMs)} />
        <Row label="CPU Time" value={fmtMs(row.cpuMs)} />
        <Row label="Memory" value={row.memoryBytes != null ? formatFileSize(row.memoryBytes) : '—'} />
        <Row label="Parallel Factor" value={parallel} />
      </Section>

      {(dims.rows.length || dims.columns.length || filters.length) ? (
        <Section title="Layout">
          {filters.length ? (
            <div className="nw-sub">
              <div className="nw-sub-head">Filters</div>
              {filters.map((f, i) => (
                <div key={i} className="nw-chip-row">
                  <span className="nw-chip">{f.dimension}</span>
                  <span className="nw-chip-count">{f.values.length} value{f.values.length === 1 ? '' : 's'}</span>
                </div>
              ))}
            </div>
          ) : null}
          {dims.rows.length ? <DimGroup title="Rows" dims={dims.rows} /> : null}
          {dims.columns.length ? <DimGroup title="Columns" dims={dims.columns} /> : null}
        </Section>
      ) : null}

      {messages.length ? (
        <Section title={`Messages (${messages.length})`}>
          <table className="nw-msg-table">
            <thead><tr><th>Type</th><th>Number</th><th>Text</th></tr></thead>
            <tbody>
              {messages.map((m, i) => (
                <tr key={i}><td>{m.type}</td><td>{m.number ?? '—'}</td><td>{m.text}</td></tr>
              ))}
            </tbody>
          </table>
        </Section>
      ) : null}

      {cells.length ? (
        <Section title="Response">
          {cells.map((c, i) => (
            <Row key={i} label={`Grid ${i + 1}`} value={`${c.rows ?? '?'} rows × ${c.columns ?? '?'} cols`} />
          ))}
        </Section>
      ) : null}
    </div>
  )
}

function DimGroup({ title, dims }) {
  return (
    <div className="nw-sub">
      <div className="nw-sub-head">{title}</div>
      {dims.map((d, i) => (
        <div key={i} className="nw-chip-row">
          <span className="nw-chip">{d.name}</span>
          {d.hierarchy ? <span className="nw-chip nw-chip--ghost">{d.hierarchy}</span> : null}
          {d.leaves ? <span className="nw-chip nw-chip--ghost">Leaves</span> : null}
        </div>
      ))}
    </div>
  )
}

function PerformanceTab({ responseObj, isParent }) {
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
  if (!measures.length) return <div className="nw-empty">No PerformanceData measurements in this response.</div>

  const header = (key, label) => (
    <th
      className="nw-sortable"
      onClick={() => setSort((s) => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }))}
    >
      {label}{sort.key === key ? (sort.dir === 'desc' ? ' ▼' : ' ▲') : ''}
    </th>
  )

  return (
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
  )
}

function HeadersTab({ row }) {
  const e = row.entry || {}
  return (
    <div className="nw-headers">
      <Section title="General">
        <Row label="Method" value={e.method || '—'} />
        <Row label="URL" value={<span className="nw-break">{e.url || '—'}</span>} />
        <Row label="Status" value={`${e.status ?? ''} ${e.statusText ?? ''}`.trim() || '—'} />
      </Section>
      <Section title="Request Headers">
        <HeaderList headers={e.requestHeaders} />
      </Section>
      <Section title="Response Headers">
        <HeaderList headers={e.responseHeaders} />
      </Section>
    </div>
  )
}

function HeaderList({ headers }) {
  if (!Array.isArray(headers) || !headers.length) return <div className="nw-empty">—</div>
  return (
    <div className="nw-hdr-list">
      {headers.map((h, i) => (
        <div key={i} className="nw-hdr-row"><span className="nw-hdr-name">{h.name}</span><span className="nw-hdr-val">{h.value}</span></div>
      ))}
    </div>
  )
}

function Section({ title, children }) {
  return (
    <div className="nw-section">
      <div className="nw-section-title">{title}</div>
      <div className="nw-section-body">{children}</div>
    </div>
  )
}

function Row({ label, value }) {
  return (
    <div className="nw-kv">
      <span className="nw-kv-label">{label}</span>
      <span className="nw-kv-value">{value}</span>
    </div>
  )
}

function fmtMs(ms) {
  return typeof ms === 'number' ? formatDurationMs(ms) : '—'
}

export default NetworkDetailsPane
