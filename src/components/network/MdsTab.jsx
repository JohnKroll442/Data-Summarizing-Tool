import { useMemo, useState, useDeferredValue, startTransition } from 'react'
import { Card, CardHeader } from '@ui5/webcomponents-react'
import { formatDurationMs, formatCount } from '../../lib/format'
import MultiFilterMenu from '../MultiFilterMenu'
import DurationFilterMenu from '../DurationFilterMenu'
import NetworkTable from './NetworkTable'
import { computeGetResponseKpis } from './getResponseUtils'
import './MdsTab.css'

/**
 * MdsTab — the Network tab's "MDS Summary" sub-tab: a persistent KPI strip
 * (Total / Cache Hit % / Hits / Misses / Avg E2E / Avg Backend) above the INA
 * call table. KPIs are computed from ALL filtered leaf calls — the same set the
 * table shows and the "N calls" count reports — so the Total Calls figure always
 * matches the table (including sync "Batch"/Data-Input leaves, which carry their
 * own cache state).
 *
 * Two view modes toggled by the "Flat view / Tree view" button:
 *  - Tree (default): batch/flat INA call tree with filter bar. Filtering is
 *    TREE-AWARE: a batch parent is kept whenever at least one child matches.
 *  - Flat: all leaf calls expanded to the same level, fully sortable uniformly.
 */

const CACHE_OPTIONS = ['Hit', 'Miss', 'Unknown']
const NUMERIC_KEYS = new Set(['e2eMs', 'backendMs', 'cpuMs', 'memoryBytes', 'messages'])

const cacheLabel = (v) => (v === true ? 'Hit' : v === false ? 'Miss' : 'Unknown')

function uniqueSorted(values) {
  return Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b))
}

/** Every leaf call (flat rows + batch children) — drives filter options + counts. */
function flattenLeaves(rows) {
  const out = []
  for (const r of rows) {
    if (r.isBatchParent) for (const c of r.children || []) out.push(c)
    else out.push(r)
  }
  return out
}

/** True when a single leaf call passes every active filter. */
function leafMatches(leaf, f) {
  if (f.cacheSet.size && !f.cacheSet.has(cacheLabel(leaf.cacheHit))) return false
  if (f.typeSet.size && !f.typeSet.has(leaf.type)) return false
  if (f.widgetSet.size && !f.widgetSet.has(leaf.widget)) return false
  if (f.objectSet.size && !f.objectSet.has(leaf.objectId)) return false
  if (f.storySet.size && !f.storySet.has(leaf.storyName)) return false
  if (f.duration) {
    const v = leaf.e2eMs
    if (typeof v !== 'number') return false
    if (f.duration.minMs !== null && !(v > f.duration.minMs)) return false
    if (f.duration.maxMs !== null && !(v < f.duration.maxMs)) return false
  }
  if (f.needle && !String(leaf.instanceId || '').toLowerCase().includes(f.needle)) return false
  return true
}

function sortLeafValue(row, key) {
  if (key === 'messages') return row.messages?.length || 0
  if (key === 'cache') return row.cacheHit === false ? 0 : row.cacheHit === true ? 1 : 2
  return row[key]
}

function MdsTab({ rows, selectedId, onSelectRow, onToggleSummary, summaryLabel, summaryLoading }) {
  const [cacheFilter, setCacheFilter] = useState([])
  const [typeFilter, setTypeFilter] = useState([])
  const [widgetFilter, setWidgetFilter] = useState([])
  const [objectFilter, setObjectFilter] = useState([])
  const [storyFilter, setStoryFilter] = useState([])
  const [duration, setDuration] = useState(null)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState(null)
  // Flat view is the default: it renders a plain (non-tree) table, which is
  // markedly cheaper to re-render under filtering than UI5's tree table. The
  // batch Tree view stays one click away via the toggle.
  const [viewMode, setViewMode] = useState('flat')

  // Selecting a filter option updates the control's own state URGENTLY, so the
  // checkbox tick and the trigger pill flip instantly. The expensive work that
  // selection triggers — re-filtering every leaf call, recomputing the KPI
  // strip, and re-rendering the (potentially large) table — reads these
  // DEFERRED copies instead. React keeps the current table on screen and
  // recomputes the new one in the background rather than blocking the click, so
  // the dropdown never janks. (Wrapping the setters in startTransition wouldn't
  // work here: the checkbox's `checked` reads this same state, so deferring the
  // setter would make the tick itself lag.)
  const dCacheFilter = useDeferredValue(cacheFilter)
  const dTypeFilter = useDeferredValue(typeFilter)
  const dWidgetFilter = useDeferredValue(widgetFilter)
  const dObjectFilter = useDeferredValue(objectFilter)
  const dStoryFilter = useDeferredValue(storyFilter)
  const dDuration = useDeferredValue(duration)
  const dSearch = useDeferredValue(search)

  // All leaf calls (unfiltered) — drives filter option lists.
  const allLeaves = useMemo(() => flattenLeaves(rows), [rows])
  const typeOptions = useMemo(() => uniqueSorted(allLeaves.map((l) => l.type)), [allLeaves])
  const widgetOptions = useMemo(() => uniqueSorted(allLeaves.map((l) => l.widget)), [allLeaves])
  const objectOptions = useMemo(() => uniqueSorted(allLeaves.map((l) => l.objectId)), [allLeaves])
  const storyOptions = useMemo(() => uniqueSorted(allLeaves.map((l) => l.storyName)), [allLeaves])

  // Deferred filter values drive filtering + the "N of M" count, so the count,
  // KPIs, and table always agree with each other (one beat behind the pills).
  const needle = dSearch.trim().toLowerCase()
  const anyActive =
    dCacheFilter.length > 0 ||
    dTypeFilter.length > 0 ||
    dWidgetFilter.length > 0 ||
    dObjectFilter.length > 0 ||
    dStoryFilter.length > 0 ||
    dDuration != null ||
    needle.length > 0

  // Flat filtered leaves — for KPI strip (always) and flat mode table.
  const filteredLeaves = useMemo(() => {
    if (!anyActive) return allLeaves
    const f = {
      cacheSet: new Set(dCacheFilter),
      typeSet: new Set(dTypeFilter),
      widgetSet: new Set(dWidgetFilter),
      objectSet: new Set(dObjectFilter),
      storySet: new Set(dStoryFilter),
      duration: dDuration,
      needle,
    }
    return allLeaves.filter((l) => leafMatches(l, f))
  }, [allLeaves, anyActive, dCacheFilter, dTypeFilter, dWidgetFilter, dObjectFilter, dStoryFilter, dDuration, needle])

  // KPIs — computed over ALL filtered leaf calls (the exact set the table shows
  // and the "N calls" label counts), so Total Calls / Hits never disagree with
  // the table or the AI payload. filterGetResponse is intentionally NOT applied
  // here: a sync "Batch"/Data-Input leaf is a real call with a real cache state.
  const kpis = useMemo(() => computeGetResponseKpis(filteredLeaves), [filteredLeaves])

  // Tree-aware filter for tree mode: keep a batch parent if any child matches,
  // narrowing its visible children to the matches.
  const filteredRows = useMemo(() => {
    if (!anyActive) return rows
    const f = {
      cacheSet: new Set(dCacheFilter),
      typeSet: new Set(dTypeFilter),
      widgetSet: new Set(dWidgetFilter),
      objectSet: new Set(dObjectFilter),
      storySet: new Set(dStoryFilter),
      duration: dDuration,
      needle,
    }
    const out = []
    for (const r of rows) {
      if (r.isBatchParent) {
        const kids = (r.children || []).filter((c) => leafMatches(c, f))
        if (kids.length) out.push({ ...r, children: kids, subRows: kids })
      } else if (leafMatches(r, f)) {
        out.push(r)
      }
    }
    return out
  }, [rows, anyActive, dCacheFilter, dTypeFilter, dWidgetFilter, dObjectFilter, dStoryFilter, dDuration, needle])

  const sortedRows = useMemo(() => {
    if (!sort) return filteredRows
    const dir = sort.dir === 'desc' ? -1 : 1
    const copy = [...filteredRows]
    copy.sort((a, b) => {
      const av = sortLeafValue(a, sort.key)
      const bv = sortLeafValue(b, sort.key)
      if (NUMERIC_KEYS.has(sort.key)) return ((av ?? -Infinity) - (bv ?? -Infinity)) * dir
      return String(av ?? '').localeCompare(String(bv ?? '')) * dir
    })
    return copy
  }, [filteredRows, sort])

  // Sorted flat leaves for flat mode — all leaf calls uniformly sortable.
  const sortedLeaves = useMemo(() => {
    if (!sort) return filteredLeaves
    const dir = sort.dir === 'desc' ? -1 : 1
    const copy = [...filteredLeaves]
    copy.sort((a, b) => {
      const av = sortLeafValue(a, sort.key)
      const bv = sortLeafValue(b, sort.key)
      if (NUMERIC_KEYS.has(sort.key)) return ((av ?? -Infinity) - (bv ?? -Infinity)) * dir
      return String(av ?? '').localeCompare(String(bv ?? '')) * dir
    })
    return copy
  }, [filteredLeaves, sort])

  const clearAll = () => {
    setCacheFilter([])
    setTypeFilter([])
    setWidgetFilter([])
    setObjectFilter([])
    setStoryFilter([])
    setDuration(null)
    setSearch('')
  }

  const tableRows = viewMode === 'flat' ? sortedLeaves : sortedRows

  return (
    <div className="mds-tab">
      <div className="mds-kpi-strip">
        <KpiCard label="Total Calls" value={formatCount(kpis.total)} />
        <KpiCard label="Cache Hit %" value={kpis.hitPct} />
        <KpiCard label="Cache Hits" value={formatCount(kpis.hitCount)} variant="hit" />
        <KpiCard label="Cache Misses" value={formatCount(kpis.missCount)} variant="miss" />
        <KpiCard label="Avg E2E" value={kpis.avgE2eMs != null ? formatDurationMs(kpis.avgE2eMs) : '—'} />
        <KpiCard label="Avg Backend" value={kpis.avgBackendMs != null ? formatDurationMs(kpis.avgBackendMs) : '—'} />
      </div>

      <div className="summary-filters mds-filters">
        <MultiFilterMenu label="Cache" options={CACHE_OPTIONS} selected={cacheFilter} onChange={setCacheFilter} showSelectAll={false} />
        <MultiFilterMenu label="Type" options={typeOptions} selected={typeFilter} onChange={setTypeFilter} />
        <MultiFilterMenu label="Widget" options={widgetOptions} selected={widgetFilter} onChange={setWidgetFilter} />
        <MultiFilterMenu label="Object" options={objectOptions} selected={objectFilter} onChange={setObjectFilter} />
        <MultiFilterMenu label="Story" options={storyOptions} selected={storyFilter} onChange={setStoryFilter} />
        <DurationFilterMenu label="E2E" value={duration} onChange={setDuration} />
        <input
          type="search"
          className="summary-filter-search mds-search"
          placeholder="Search Instance ID…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button
          type="button"
          className={`mds-view-btn${viewMode === 'flat' ? ' mds-view-btn--active' : ''}`}
          onClick={() => startTransition(() => setViewMode((v) => (v === 'tree' ? 'flat' : 'tree')))}
        >
          {viewMode === 'tree' ? 'Flat view' : 'Tree view'}
        </button>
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
          {formatCount(filteredLeaves.length)}{anyActive ? ` of ${formatCount(allLeaves.length)}` : ''} calls
        </span>
        {anyActive && (
          <button type="button" className="summary-filter-clear" onClick={clearAll}>
            Clear filters
          </button>
        )}
      </div>

      <div className="mds-table-area">
        <NetworkTable
          key={viewMode}
          rows={tableRows}
          selectedId={selectedId}
          onSelectRow={onSelectRow}
          sort={sort}
          onSortChange={setSort}
          height="100%"
          isTree={viewMode === 'tree'}
          noDataText={anyActive ? 'No calls match the current filters.' : undefined}
        />
      </div>
    </div>
  )
}

function KpiCard({ label, value, variant }) {
  const cls =
    variant === 'hit'
      ? 'mds-kpi-value mds-kpi-value--hit'
      : variant === 'miss'
      ? 'mds-kpi-value mds-kpi-value--miss'
      : 'mds-kpi-value'
  return (
    <Card header={<CardHeader titleText={label} />}>
      <div className={cls}>{value}</div>
    </Card>
  )
}

export default MdsTab
