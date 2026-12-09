import { useEffect, useMemo, useRef } from 'react'
import { AnalyticalTable } from '@ui5/webcomponents-react/AnalyticalTable'
import { formatDurationMs, formatFileSize, formatCount } from '../../lib/format'
import CacheBadge from './CacheBadge'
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

function TypeBadges({ row }) {
  const badges = []
  badges.push(row.type)
  if (row.isDataInput) badges.push('Data Entry')
  if (row.subType) badges.push(row.subType)
  return (
    <span className="nw-type">
      {badges.map((b, i) => (
        <span key={i} className={`nw-type-badge nw-type-badge--${slug(b)}`}>
          {b}
        </span>
      ))}
    </span>
  )
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-')
}

function NetworkTable({ rows, selectedId, onSelectRow, sort = null, onSortChange }) {
  const selectedRef = useRef(selectedId)
  selectedRef.current = selectedId

  // Expand all batch parents by default so children (the per-widget queries)
  // are visible on load — matching the DevTools tool's default view.
  const tableInstance = useRef(null)
  const hasParents = useMemo(() => rows.some((r) => r.subRows && r.subRows.length), [rows])
  useEffect(() => {
    if (hasParents && tableInstance.current?.toggleAllRowsExpanded) {
      tableInstance.current.toggleAllRowsExpanded(true)
    }
  }, [hasParents, rows])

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

  const reactTableOptions = useMemo(() => {
    // Expand every batch parent initially (react-table row id === data index for
    // top-level rows). The effect above re-expands when rows change.
    const expanded = {}
    rows.forEach((r, i) => {
      if (r.subRows && r.subRows.length) expanded[String(i)] = true
    })
    return {
      manualSortBy: true,
      state: { sortBy: sort ? [{ id: sort.key, desc: sort.dir === 'desc' }] : [] },
      initialState: { expanded },
      autoResetExpanded: false,
    }
  }, [sort, rows])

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
    <div className="network-table-wrap">
      <AnalyticalTable
        columns={columns}
        data={rows}
        isTreeTable
        subRowsKey="subRows"
        tableInstance={tableInstance}
        sortable={sortEnabled}
        scaleWidthMode="Smart"
        reactTableOptions={reactTableOptions}
        tableHooks={tableHooks}
        onSort={handleSort}
        onRowClick={handleRowClick}
        visibleRowCountMode="Auto"
        minRows={1}
        noDataText="No INA/MDS calls in this HAR."
      />
    </div>
  )
}

function fmtMs(ms) {
  return typeof ms === 'number' ? formatDurationMs(ms) : dash
}

export default NetworkTable
