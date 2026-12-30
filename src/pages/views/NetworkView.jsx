import { useCallback, useMemo, useState } from 'react'
import { BusyIndicator, MessageStrip } from '@ui5/webcomponents-react'
import { HeaderPortal } from '../../context/HeaderSlot'
import { useHarData } from '../../context/useHarData'
import { buildHarPayload } from '../../lib/har/buildHarPayload'
import FileUpload from '../../components/FileUpload'
import ActionViewSwitcher from '../../components/ActionViewSwitcher'
import MdsTab from '../../components/network/MdsTab'
import NetworkDetailsPane from '../../components/network/NetworkDetailsPane'
import WidgetTab from '../../components/network/WidgetTab'
import ActionsTab from '../../components/network/ActionsTab'
import NetworkSummaryPanel from '../../components/network/NetworkSummaryPanel'
import './NetworkView.css'

const SUB_TABS = [
  { key: 'mds', label: 'MDS Summary' },
  { key: 'widgets', label: 'Widgets' },
  { key: 'actions', label: 'Actions' },
]

const BACKEND = import.meta.env.VITE_BACKEND_URL || 'http://localhost:5000'
const SUMMARY_TIMEOUT_MS = 60000

async function fetchWithTimeout(url, options = {}, timeoutMs = SUMMARY_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

// Fields that carry the raw/parsed HAR bodies. They are MBs per row (a single
// batch row serialized to ~7 MB on a 147 MB capture) and are read ONLY by the
// Details pane for the one selected row — never by the tables. Stripping them
// from the rows handed to the AnalyticalTable turns a ~20 MB data array into a
// few KB, which is what makes filtering re-render instantly instead of freezing.
const HEAVY_ROW_FIELDS = ['entry', 'requestSlice', 'responseSlice']

/** Copy a row with the heavy body fields removed, recursing into batch children.
 *  Keeps every scalar display field the tables read (id, timings, cache, etc.). */
function slimTableRow(r) {
  const out = {}
  for (const k in r) {
    if (HEAVY_ROW_FIELDS.includes(k) || k === 'children' || k === 'subRows') continue
    out[k] = r[k]
  }
  if (r.children) {
    out.children = r.children.map(slimTableRow)
    out.subRows = out.children
  } else if (r.subRows) {
    out.subRows = r.subRows.map(slimTableRow)
  }
  return out
}


/**
 * NetworkView — the Network tab. Blank (an uploader) until a .har is loaded;
 * then an MDS Summary table (batch rows expandable) with a click-through
 * Details pane, plus an Actions sub-tab (perfLog events + waterfall).
 */
function NetworkView() {
  const { status, error, isParsing, hasHar, fileName, model, rows, perfLogEvents, setHarData } = useHarData()
  const [subTab, setSubTab] = useState('mds')
  const [selected, setSelected] = useState(null)
  const [widgetSelected, setWidgetSelected] = useState(null)
  // AI summary is cached here so it persists across sub-tab switches; reset when
  // a new HAR loads (keyed on fileName below).
  const [summary, setSummary] = useState(null)
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [summaryError, setSummaryError] = useState(null)
  const [summaryHidden, setSummaryHidden] = useState(false)
  const [summaryFile, setSummaryFile] = useState(fileName)

  // New HAR loaded → drop the cached summary.
  if (summaryFile !== fileName) {
    setSummaryFile(fileName)
    setSummary(null)
    setSummaryError(null)
    setSummaryHidden(false)
  }

  // Compact JSON payload the HAR AI backend narrates. Rebuilt only when the
  // parsed model changes (i.e. a new HAR), not on tab/selection changes.
  const buildPayload = useMemo(() => {
    return () => buildHarPayload({ model, rows, perfLogEvents, fileName })
  }, [model, rows, perfLogEvents, fileName])

  // Generate the AI summary. Triggered by the "AI Summary" button in the MDS
  // and Widgets filter bars; the result renders in NetworkSummaryPanel above the
  // sub-tabs and is cached in state across sub-tab switches.
  const generateSummary = useCallback(async () => {
    if (summaryLoading) return
    setSummaryLoading(true)
    setSummaryError(null)
    setSummaryHidden(false)
    try {
      const payload = buildPayload()
      const res = await fetchWithTimeout(`${BACKEND}/api/har/summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload }),
      })
      const data = await res.json()
      if (!res.ok) {
        setSummaryError(data.error || data.message || `Server error ${res.status}`)
        return
      }
      setSummary(data)
    } catch (err) {
      setSummaryError(
        err.name === 'AbortError'
          ? 'The backend took too long to respond (over 60s). Try again.'
          : err.message.includes('fetch')
            ? 'Cannot reach backend — is the server running on port 5000?'
            : err.message,
      )
    } finally {
      setSummaryLoading(false)
    }
  }, [buildPayload, summaryLoading])

  // One button drives the whole flow: with no summary yet it generates one; once
  // a summary exists it toggles the report's visibility (hide / show again).
  const toggleSummary = useCallback(() => {
    if (summaryLoading) return
    if (summary == null) {
      generateSummary()
      return
    }
    setSummaryHidden((h) => !h)
  }, [summary, summaryLoading, generateSummary])

  const summaryLabel = summaryLoading
    ? 'Generating…'
    : summary != null && !summaryHidden
      ? 'Hide AI Summary'
      : 'AI Summary'

  // Slim rows for the TABLES (no multi-MB body payloads) so filtering/sorting
  // re-renders are cheap. The full rows stay available via rowsById so the
  // Details pane still gets the request/response bodies for the selected row.
  const slimRows = useMemo(() => rows.map(slimTableRow), [rows])
  const rowsById = useMemo(() => {
    const m = new Map()
    for (const r of rows) {
      m.set(r.id, r)
      if (r.children) for (const c of r.children) m.set(c.id, c)
    }
    return m
  }, [rows])
  // Resolve a (slim) row clicked in a table back to its full row for the pane.
  const selectFull = (slim, setter) => setter(slim ? rowsById.get(slim.id) || slim : null)

  const handleFiles = (files) => {
    const file = files[0]
    if (!file) return
    if (!/\.har$/i.test(file.name)) {
      // still accept — some exports are .har.json; readHarFile validates structure.
    }
    setSelected(null)
    setWidgetSelected(null)
    setHarData(file)
  }

  // Empty / parsing / error states — the uploader lives in the tab.
  if (!hasHar) {
    return (
      <>
        <HeaderPortal></HeaderPortal>
        <div className="network-empty">
          {isParsing ? (
            <BusyIndicator active delay={0} text={`Parsing ${fileName || 'HAR'}…`} className="network-busy" />
          ) : (
            <>
              <div className="network-empty-copy">
                <h2>Network — SAC HAR Inspector</h2>
                <p>
                  Upload a SAP Analytics Cloud <code>.har</code> capture to inspect its INA/MDS
                  calls: cache Hit/Miss, backend/CPU/memory timings, batched widget queries, and
                  client-side action timings.
                </p>
              </div>
              {status === 'error' ? (
                <MessageStrip design="Negative" hideCloseButton className="network-error">
                  {error}
                </MessageStrip>
              ) : null}
              <FileUpload onFilesAdded={handleFiles} accept=".har" />
            </>
          )}
        </div>
      </>
    )
  }

  return (
    <>
      <HeaderPortal></HeaderPortal>
      <div className="network-view">
        <div className="network-toolbar">
          <ActionViewSwitcher views={SUB_TABS} activeView={subTab} onChange={setSubTab} ariaLabel="Network views" />
        </div>

        <NetworkSummaryPanel summary={summary} loading={summaryLoading} error={summaryError} hidden={summaryHidden} />

        {subTab === 'mds' ? (
          <div className={`network-split${selected ? ' is-split' : ''}`}>
            <div className="network-table-col">
              <MdsTab
                rows={slimRows}
                selectedId={selected?.id}
                onSelectRow={(r) => selectFull(r, setSelected)}
                onToggleSummary={toggleSummary}
                summaryLabel={summaryLabel}
                summaryLoading={summaryLoading}
              />
            </div>
            {selected ? (
              <div className="network-details-col">
                <NetworkDetailsPane row={selected} perfLogEvents={perfLogEvents} onClose={() => setSelected(null)} />
              </div>
            ) : null}
          </div>
        ) : subTab === 'widgets' ? (
          <div className={`network-split${widgetSelected ? ' is-split' : ''}`}>
            <div className="network-table-col">
              <WidgetTab
                rows={slimRows}
                selectedId={widgetSelected?.id}
                onSelectRow={(r) => selectFull(r, setWidgetSelected)}
                onToggleSummary={toggleSummary}
                summaryLabel={summaryLabel}
                summaryLoading={summaryLoading}
              />
            </div>
            {widgetSelected ? (
              <div className="network-details-col">
                <NetworkDetailsPane row={widgetSelected} perfLogEvents={perfLogEvents} onClose={() => setWidgetSelected(null)} />
              </div>
            ) : null}
          </div>
        ) : (
          <ActionsTab events={perfLogEvents} />
        )}
      </div>
    </>
  )
}

export default NetworkView
