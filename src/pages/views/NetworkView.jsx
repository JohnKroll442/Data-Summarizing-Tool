import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { BusyIndicator, Button, MessageStrip } from '@ui5/webcomponents-react'
import { HeaderPortal } from '../../context/HeaderSlot'
import { useHarData } from '../../context/useHarData'
import { formatFileSize, formatCount } from '../../lib/format'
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

/**
 * NetworkView — the Network tab. Blank (an uploader) until a .har is loaded;
 * then an MDS Summary table (batch rows expandable) with a click-through
 * Details pane, plus an Actions sub-tab (perfLog events + waterfall).
 */
function NetworkView() {
  const { status, error, isParsing, hasHar, fileName, fileSize, model, rows, perfLogEvents, setHarData } = useHarData()
  const navigate = useNavigate()
  const [subTab, setSubTab] = useState('mds')
  const [selected, setSelected] = useState(null)
  const [widgetSelected, setWidgetSelected] = useState(null)
  // AI summary is cached here so it persists across sub-tab switches; reset when
  // a new HAR loads (keyed on fileName below).
  const [summary, setSummary] = useState(null)
  const [summaryFile, setSummaryFile] = useState(fileName)

  // New HAR loaded → drop the cached summary.
  if (summaryFile !== fileName) {
    setSummaryFile(fileName)
    setSummary(null)
  }

  // Compact JSON payload the HAR AI backend narrates. Rebuilt only when the
  // parsed model changes (i.e. a new HAR), not on tab/selection changes.
  const buildPayload = useMemo(() => {
    return () => buildHarPayload({ model, rows, perfLogEvents, fileName })
  }, [model, rows, perfLogEvents, fileName])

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

  const parents = rows.filter((r) => r.isBatchParent).length
  // Actual query count = flat rows + batch children (the leaf calls).
  const leafCalls = rows.reduce((n, r) => n + (r.isBatchParent ? r.children.length : 1), 0)

  return (
    <>
      <HeaderPortal></HeaderPortal>
      <div className="network-view">
        <div className="network-toolbar">
          <ActionViewSwitcher views={SUB_TABS} activeView={subTab} onChange={setSubTab} ariaLabel="Network views" />
          <div className="network-fileinfo">
            <span className="network-filename" title={fileName}>{fileName}</span>
            <span className="network-filemeta">
              {formatFileSize(fileSize)} · {formatCount(leafCalls)} calls{parents ? ` · ${formatCount(parents)} batches` : ''}
            </span>
            <Button design="Transparent" icon="upload" onClick={() => navigate('/')} tooltip="Load a different HAR (back to upload)">
              Load HAR
            </Button>
          </div>
        </div>

        <NetworkSummaryPanel buildPayload={buildPayload} summary={summary} onSummary={setSummary} />

        {subTab === 'mds' ? (
          <div className={`network-split${selected ? ' is-split' : ''}`}>
            <div className="network-table-col">
              <MdsTab rows={rows} selectedId={selected?.id} onSelectRow={setSelected} />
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
              <WidgetTab rows={rows} selectedId={widgetSelected?.id} onSelectRow={setWidgetSelected} />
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
