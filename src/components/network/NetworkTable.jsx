import { memo, useMemo, useRef } from 'react'
import { AnalyticalTable } from '@ui5/webcomponents-react/AnalyticalTable'
import { formatDurationMs, formatFileSize, formatCount } from '../../lib/format'
import CacheBadge from './CacheBadge'
import TypeBadges from './TypeBadges'
import './NetworkTable.css'

/**
 * NetworkTable — the MDS call list. Wraps UI5 AnalyticalTable in TREE mode so
 * async-batch parents expand to one child row per query (`subRows`). Kept
 * separate from the shared AnalyticalDataTable (which runs flat, for the CSV
 * views) because tree mode + the network-specific columns are a distinct need.
 *
 * Sorting is controlled/external (top-level rows only; children stay grouped).
 * Row click selects a row for the Details pane.
 */

const num = (v) => (typeof v === 'number' ? v : null)
const dash = '—'

function NetworkTable({ rows, selectedId, onSelectRow, sort = null, onSortChange, height = '65vh', noDataText = 'No INA/MDS calls in this HAR.', isTree }) {
  const selectedRef = useRef(selectedId)
  selectedRef.current = selectedId

  const columns = useMemo(
    () => [
      {
        id: 'instanceId',
        Header: 'Instance ID',
        accessor: (r) => r.instanceId,
        minWidth: 240,
        Cell: ({ row }) => <span className="nw-mono" title={row.original.instanceId}>{row.original.instanceId || dash}</span>,
      },
      {
        id: 'type',
        Header: 'Type',
        accessor: (r) => r.type,
        minWidth: 150,
        Cell: ({ row }) => <TypeBadges row={row.original} />,
      },
      {
        id: 'widget',
        Header: 'Widget',
        accessor: (r) => r.widget,
        minWidth: 140,
        Cell: ({ row }) => <span title={row.original.widget}>{row.original.widget || dash}</span>,
      },
      {
        id: 'objectId',
        Header: 'Object',
        accessor: (r) => r.objectId,
        minWidth: 140,
        Cell: ({ row }) => <span className="nw-ellipsis" title={row.original.objectId}>{row.original.objectId || dash}</span>,
      },
      {
        id: 'cache',
        Header: 'Cache',
        accessor: (r) => (r.cacheHit == null ? '' : r.cacheHit ? 'Hit' : 'Miss'),
        width: 90,
        Cell: ({ row }) => <CacheBadge hit={row.original.cacheHit} />,
      },
      {
        id: 'e2eMs',
        Header: 'E2E',
        accessor: (r) => num(r.e2eMs),
        width: 100,
        hAlign: 'End',
        Cell: ({ row }) => fmtMs(row.original.e2eMs),
      },
      {
        id: 'backendMs',
        Header: 'Backend',
        accessor: (r) => num(r.backendMs),
        width: 100,
        hAlign: 'End',
        Cell: ({ row }) => fmtMs(row.original.backendMs),
      },
      {
        id: 'cpuMs',
        Header: 'CPU',
        accessor: (r) => num(r.cpuMs),
        width: 90,
        hAlign: 'End',
        Cell: ({ row }) => fmtMs(row.original.cpuMs),
      },
      {
        id: 'memoryBytes',
        Header: 'Memory',
        accessor: (r) => num(r.memoryBytes),
        width: 100,
        hAlign: 'End',
        Cell: ({ row }) => (row.original.memoryBytes != null ? formatFileSize(row.original.memoryBytes) : dash),
      },
      {
        id: 'messages',
        Header: 'Msgs',
        accessor: (r) => (r.messages ? r.messages.length : 0),
        width: 70,
        hAlign: 'End',
        Cell: ({ row }) => {
          const n = row.original.messages?.length || 0
          return n ? formatCount(n) : dash
        },
      },
    ],
    [],
  )

  const sortEnabled = typeof onSortChange === 'function'

  // Only run react-table's (heavier) tree machinery when the view is actually a
  // tree. The caller (view mode) decides this explicitly so paging — which can
  // hand us a page with no batch rows — never flips the table in or out of tree
  // mode mid-interaction. Falls back to inferring from the data if unset.
  const treeMode = useMemo(
    () => (isTree != null ? isTree : rows.some((r) => (r.subRows && r.subRows.length) || (r.children && r.children.length))),
    [isTree, rows],
  )

  // Fixed visible-row count computed ONCE from the viewport. Using a fixed count
  // (instead of visibleRowCountMode="Auto"/"AutoWithEmptyRows") is deliberate:
  // the Auto modes measure the container and set internal state during commit,
  // which re-renders and re-measures — a loop that fired ~7-8 back-to-back
  // 50-85ms commits per filter change and froze the page ("page unresponsive").
  // A fixed count renders the body once, with a scrollbar past that many rows.
  const visibleRows = useMemo(
    () => Math.max(10, Math.floor(((typeof window !== 'undefined' ? window.innerHeight : 900) * 0.55) / 44)),
    [],
  )

  // Batch rows start collapsed; click the row's expand arrow to reveal children.
  const reactTableOptions = useMemo(
    () => ({
      manualSortBy: true,
      state: { sortBy: sort ? [{ id: sort.key, desc: sort.dir === 'desc' }] : [] },
      autoResetExpanded: false,
    }),
    [sort],
  )

  const tableHooks = useMemo(
    () => [
      (hooks) => {
        hooks.getRowProps.push((rowProps, { row }) => {
          const extra = {}
          const classes = []
          if (row.original?.id && row.original.id === selectedRef.current) classes.push('nw-row--selected')
          if (classes.length) extra.className = classes.join(' ')
          return [rowProps, extra]
        })
      },
    ],
    [],
  )

  const handleSort = (e) => {
    if (!sortEnabled) return
    const key = e.detail?.column?.id
    if (!key) return
    const dir = e.detail?.sortDirection
    if (dir === 'asc' || dir === 'desc') onSortChange({ key, dir })
    else onSortChange(null)
  }

  const handleRowClick = (e) => {
    const original = e.detail?.row?.original
    if (original) onSelectRow(original)
  }

  return (
    <div className="network-table-wrap" style={{ height }}>
      <AnalyticalTable
        columns={columns}
        data={rows}
        isTreeTable={treeMode}
        subRowsKey="subRows"
        sortable={sortEnabled}
        scaleWidthMode="Default"
        reactTableOptions={reactTableOptions}
        tableHooks={tableHooks}
        onSort={handleSort}
        onRowClick={handleRowClick}
        visibleRowCountMode="Fixed"
        visibleRows={visibleRows}
        minRows={visibleRows}
        rowHeight={44}
        headerRowHeight={44}
        noDataText={noDataText}
      />
    </div>
  )
}

function fmtMs(ms) {
  return typeof ms === 'number' ? formatDurationMs(ms) : dash
}

export default memo(NetworkTable)
