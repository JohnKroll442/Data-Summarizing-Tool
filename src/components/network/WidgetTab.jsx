import { useMemo, useRef, useState } from 'react'
import { AnalyticalTable } from '@ui5/webcomponents-react/AnalyticalTable'
import { formatDurationMs, formatCount } from '../../lib/format'
import MultiFilterMenu from '../MultiFilterMenu'
import CacheBadge from './CacheBadge'
import TypeBadges from './TypeBadges'
import './WidgetTab.css'

/**
 * WidgetTab — the Network tab's "Widgets" sub-tab. Re-groups the same INA calls
 * the MDS Summary shows, but BY WIDGET instead of by HTTP batch structure: one
 * expandable parent row per widget with aggregate stats (call count, Hit/Miss,
 * avg E2E, max backend), expanding to that widget's individual calls.
 *
 * This makes cache misses jump out per widget — the whole point of the view —
 * instead of being buried inside batch groups. Four filter dropdowns (Cache,
 * Type, Object, Story) scope the leaf calls before grouping. Clicking a child
 * row opens the shared NetworkDetailsPane (lifted to NetworkView via onSelectRow).
 */

const NO_WIDGET = '__none__'
const dash = '—'

const mean = (nums) => (nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null)
const num = (v) => (typeof v === 'number' ? v : null)

/** Flatten rows to leaf calls: batch children + flat (non-parent) rows. */
function flattenLeaves(rows) {
  const out = []
  for (const r of rows) {
    if (r.isBatchParent) {
      for (const c of r.subRows || []) out.push(c)
    } else {
      out.push(r)
    }
  }
  return out
}

function uniqueSorted(values) {
  return Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b))
}

/** Value a group row sorts by for a given column key. */
function groupSortValue(g, key) {
  switch (key) {
    case 'widget': return g.widget || ''
    case 'calls': return g.callCount
    case 'cache': return g.missCount // misses-first is the useful order
    case 'avgE2eMs': return g.avgE2eMs ?? -Infinity
    case 'maxBackendMs': return g.maxBackendMs ?? -Infinity
    case 'objectId': return g.objectId || ''
    case 'storyName': return g.storyName || ''
    default: return ''
  }
}

const NUMERIC_SORT = new Set(['calls', 'cache', 'avgE2eMs', 'maxBackendMs'])

function WidgetTab({ rows, selectedId, onSelectRow, onToggleSummary, summaryLabel, summaryLoading }) {
  const [cacheFilter, setCacheFilter] = useState([])
  const [typeFilter, setTypeFilter] = useState([])
  const [objectFilter, setObjectFilter] = useState([])
  const [storyFilter, setStoryFilter] = useState([])
  const [sort, setSort] = useState({ key: 'calls', dir: 'desc' })

  // Fixed visible-row count (see NetworkTable) — avoids the Auto-mode measure
  // loop that fired a storm of 50-85ms commits per filter change.
  const visibleRows = useMemo(
    () => Math.max(10, Math.floor(((typeof window !== 'undefined' ? window.innerHeight : 900) * 0.55) / 44)),
    [],
  )

  // All leaf calls (unfiltered) — drives both the filter option lists and,
  // after filtering, the grouping.
  const allLeaves = useMemo(() => flattenLeaves(rows), [rows])

  const typeOptions = useMemo(() => uniqueSorted(allLeaves.map((l) => l.type)), [allLeaves])
  const objectOptions = useMemo(() => uniqueSorted(allLeaves.map((l) => l.objectId)), [allLeaves])
  const storyOptions = useMemo(() => uniqueSorted(allLeaves.map((l) => l.storyName)), [allLeaves])

  const filteredLeaves = useMemo(() => {
    const cacheSet = new Set(cacheFilter)
    const typeSet = new Set(typeFilter)
    const objectSet = new Set(objectFilter)
    const storySet = new Set(storyFilter)
    return allLeaves.filter((l) => {
      if (cacheSet.size) {
        const label = l.cacheHit === true ? 'Hit' : l.cacheHit === false ? 'Miss' : null
        if (!label || !cacheSet.has(label)) return false
      }
      if (typeSet.size && !typeSet.has(l.type)) return false
      if (objectSet.size && !objectSet.has(l.objectId)) return false
      if (storySet.size && !storySet.has(l.storyName)) return false
      return true
    })
  }, [allLeaves, cacheFilter, typeFilter, objectFilter, storyFilter])

  // Group the filtered leaves by widget, then sort groups by the active column.
  const groups = useMemo(() => {
    const byWidget = new Map()
    for (const l of filteredLeaves) {
      const key = (l.widgetIds && l.widgetIds[0]) || NO_WIDGET
      if (!byWidget.has(key)) byWidget.set(key, [])
      byWidget.get(key).push(l)
    }

    const out = []
    for (const [widgetId, leaves] of byWidget) {
      const e2es = leaves.map((l) => l.e2eMs).filter((v) => typeof v === 'number')
      const backends = leaves.map((l) => l.backendMs).filter((v) => typeof v === 'number')
      const children = [...leaves].sort((a, b) => (b.e2eMs ?? -Infinity) - (a.e2eMs ?? -Infinity))
      out.push({
        id: `wg:${widgetId}`,
        isWidgetGroup: true,
        widgetId,
        widget: leaves.find((l) => l.widget)?.widget || (widgetId === NO_WIDGET ? '— (no widget)' : widgetId),
        callCount: leaves.length,
        hitCount: leaves.filter((l) => l.cacheHit === true).length,
        missCount: leaves.filter((l) => l.cacheHit === false).length,
        avgE2eMs: mean(e2es),
        maxBackendMs: backends.length ? Math.max(...backends) : null,
        objectId: leaves.find((l) => l.objectId)?.objectId || '',
        storyName: leaves.find((l) => l.storyName)?.storyName || '',
        subRows: children,
      })
    }

    const dir = sort.dir === 'desc' ? -1 : 1
    out.sort((a, b) => {
      // The "no widget" bucket always sinks to the bottom regardless of sort.
      if (a.widgetId === NO_WIDGET && b.widgetId !== NO_WIDGET) return 1
      if (b.widgetId === NO_WIDGET && a.widgetId !== NO_WIDGET) return -1
      const av = groupSortValue(a, sort.key)
      const bv = groupSortValue(b, sort.key)
      if (NUMERIC_SORT.has(sort.key)) return (av - bv) * dir
      return String(av).localeCompare(String(bv)) * dir
    })
    return out
  }, [filteredLeaves, sort])

  // Widget groups start collapsed; click a row's expand arrow to reveal calls.
  const selectedRef = useRef(selectedId)
  selectedRef.current = selectedId

  const columns = useMemo(
    () => [
      {
        id: 'widget',
        Header: 'Widget',
        accessor: (r) => r.widget,
        minWidth: 220,
        Cell: ({ row }) => {
          const o = row.original
          return o.isWidgetGroup
            ? <span className="wg-name" title={o.widget}>{o.widget}</span>
            : <span className="nw-mono" title={o.instanceId}>{o.instanceId || dash}</span>
        },
      },
      {
        id: 'calls',
        Header: 'Calls / Type',
        accessor: (r) => r.callCount,
        minWidth: 150,
        Cell: ({ row }) => {
          const o = row.original
          return o.isWidgetGroup
            ? <span className="wg-call-badge">{formatCount(o.callCount)}</span>
            : <TypeBadges row={o} />
        },
      },
      {
        id: 'cache',
        Header: 'Cache',
        accessor: (r) => r.missCount,
        minWidth: 130,
        Cell: ({ row }) => {
          const o = row.original
          if (!o.isWidgetGroup) return <CacheBadge hit={o.cacheHit} />
          return (
            <span className="wg-cache-summary">
              <span className="wg-hit-count">{o.hitCount} Hit</span>
              <span className="wg-cache-sep">/</span>
              <span className={o.missCount ? 'wg-miss-count' : 'wg-miss-count wg-miss-count--zero'}>{o.missCount} Miss</span>
            </span>
          )
        },
      },
      {
        id: 'avgE2eMs',
        Header: 'Avg E2E',
        accessor: (r) => num(r.avgE2eMs ?? r.e2eMs),
        width: 100,
        hAlign: 'End',
        Cell: ({ row }) => {
          const o = row.original
          const v = o.isWidgetGroup ? o.avgE2eMs : o.e2eMs
          return typeof v === 'number' ? formatDurationMs(v) : dash
        },
      },
      {
        id: 'maxBackendMs',
        Header: 'Max Backend',
        accessor: (r) => num(r.maxBackendMs ?? r.backendMs),
        width: 110,
        hAlign: 'End',
        Cell: ({ row }) => {
          const o = row.original
          const v = o.isWidgetGroup ? o.maxBackendMs : o.backendMs
          return typeof v === 'number' ? formatDurationMs(v) : dash
        },
      },
      {
        id: 'objectId',
        Header: 'Object',
        accessor: (r) => r.objectId,
        minWidth: 140,
        Cell: ({ row }) => <span className="nw-ellipsis" title={row.original.objectId}>{row.original.objectId || dash}</span>,
      },
      {
        id: 'storyName',
        Header: 'Story',
        accessor: (r) => r.storyName,
        minWidth: 140,
        Cell: ({ row }) => <span className="nw-ellipsis" title={row.original.storyName}>{row.original.storyName || dash}</span>,
      },
    ],
    [],
  )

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
          const o = row.original
          const classes = []
          if (o?.id && o.id === selectedRef.current) classes.push('nw-row--selected')
          if (o?.isWidgetGroup && o.missCount > 0) classes.push('wg-row--hasmiss')
          const extra = classes.length ? { className: classes.join(' ') } : {}
          return [rowProps, extra]
        })
      },
    ],
    [],
  )

  const handleSort = (e) => {
    const key = e.detail?.column?.id
    if (!key) return
    const dir = e.detail?.sortDirection
    if (dir === 'asc' || dir === 'desc') setSort({ key, dir })
    else setSort({ key: 'calls', dir: 'desc' })
  }

  const handleRowClick = (e) => {
    const o = e.detail?.row?.original
    if (o && !o.isWidgetGroup) onSelectRow(o)
  }

  const activeFilters = cacheFilter.length + typeFilter.length + objectFilter.length + storyFilter.length
  const clearAll = () => {
    setCacheFilter([])
    setTypeFilter([])
    setObjectFilter([])
    setStoryFilter([])
  }

  return (
    <div className="widget-tab">
      <div className="summary-filters">
        <MultiFilterMenu label="Cache" options={['Hit', 'Miss']} selected={cacheFilter} onChange={setCacheFilter} showSelectAll={false} />
        <MultiFilterMenu label="Type" options={typeOptions} selected={typeFilter} onChange={setTypeFilter} />
        <MultiFilterMenu label="Object" options={objectOptions} selected={objectFilter} onChange={setObjectFilter} />
        <MultiFilterMenu label="Story" options={storyOptions} selected={storyFilter} onChange={setStoryFilter} />
        {onToggleSummary && (
          <button
            type="button"
            className="mds-view-btn mds-ai-btn"
            onClick={onToggleSummary}
            disabled={summaryLoading}
          >
            {summaryLabel}
          </button>
        )}
        <span className="summary-filter-count">
          {formatCount(groups.length)} widgets · {formatCount(filteredLeaves.length)} calls
        </span>
        {activeFilters > 0 && (
          <button type="button" className="summary-filter-clear" onClick={clearAll}>
            Clear filters
          </button>
        )}
      </div>

      <div className="widget-table-wrap">
        <AnalyticalTable
          columns={columns}
          data={groups}
          isTreeTable
          subRowsKey="subRows"
          sortable
          scaleWidthMode="Default"
          reactTableOptions={reactTableOptions}
          tableHooks={tableHooks}
          onSort={handleSort}
          onRowClick={handleRowClick}
          visibleRowCountMode="Fixed"
          visibleRows={visibleRows}
          minRows={visibleRows}
          noDataText="No widget calls match the current filters."
        />
      </div>
    </div>
  )
}

export default WidgetTab
