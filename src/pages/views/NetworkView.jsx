import { useMemo, useState } from 'react'
import { BusyIndicator, Button, MessageStrip } from '@ui5/webcomponents-react'
import { HeaderPortal } from '../../context/HeaderSlot'
import { useHarData } from '../../context/useHarData'
import { formatFileSize, formatCount } from '../../lib/format'
import FileUpload from '../../components/FileUpload'
import ActionViewSwitcher from '../../components/ActionViewSwitcher'
import NetworkTable from '../../components/network/NetworkTable'
import NetworkDetailsPane from '../../components/network/NetworkDetailsPane'
import ActionsTab from '../../components/network/ActionsTab'
import './NetworkView.css'

const SUB_TABS = [
  { key: 'mds', label: 'MDS Summary' },
  { key: 'actions', label: 'Actions' },
]

const NUMERIC_KEYS = new Set(['e2eMs', 'backendMs', 'cpuMs', 'memoryBytes', 'messages'])

/**
 * NetworkView — the Network tab. Blank (an uploader) until a .har is loaded;
 * then an MDS Summary table (batch rows expandable) with a click-through
 * Details pane, plus an Actions sub-tab (perfLog events + waterfall).
 */
function NetworkView() {
  const { status, error, isParsing, hasHar, fileName, fileSize, rows, perfLogEvents, setHarData, clearHar } = useHarData()
  const [subTab, setSubTab] = useState('mds')
  const [selected, setSelected] = useState(null)
  const [sort, setSort] = useState(null)

  const handleFiles = (files) => {
    const file = files[0]
    if (!file) return
    if (!/\.har$/i.test(file.name)) {
      // still accept — some exports are .har.json; readHarFile validates structure.
    }
    setSelected(null)
    setSort(null)
    setHarData(file)
  }

  const sortedRows = useMemo(() => {
    if (!sort) return rows
    const dir = sort.dir === 'desc' ? -1 : 1
    const copy = [...rows]
    copy.sort((a, b) => {
      let av = a[sort.key]
      let bv = b[sort.key]
      if (sort.key === 'messages') {
        av = a.messages?.length || 0
        bv = b.messages?.length || 0
      }
      if (sort.key === 'cache') {
        av = a.cacheHit === false ? 0 : a.cacheHit === true ? 1 : 2
        bv = b.cacheHit === false ? 0 : b.cacheHit === true ? 1 : 2
      }
      if (NUMERIC_KEYS.has(sort.key)) {
        return ((av ?? -Infinity) - (bv ?? -Infinity)) * dir
      }
      return String(av ?? '').localeCompare(String(bv ?? '')) * dir
    })
    return copy
  }, [rows, sort])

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
            <Button design="Transparent" icon="upload" onClick={() => clearHar()} tooltip="Load a different HAR">
              Load HAR
            </Button>
          </div>
        </div>

        {subTab === 'mds' ? (
          <div className={`network-split${selected ? ' is-split' : ''}`}>
            <div className="network-table-col">
              <NetworkTable
                rows={sortedRows}
                selectedId={selected?.id}
                onSelectRow={setSelected}
                sort={sort}
                onSortChange={setSort}
              />
            </div>
            {selected ? (
              <div className="network-details-col">
                <NetworkDetailsPane row={selected} perfLogEvents={perfLogEvents} onClose={() => setSelected(null)} />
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
