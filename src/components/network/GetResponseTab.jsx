import { useMemo, useState } from 'react'
import { Card, CardHeader } from '@ui5/webcomponents-react'
import { formatDurationMs, formatCount } from '../../lib/format'
import MultiFilterMenu from '../MultiFilterMenu'
import DurationFilterMenu from '../DurationFilterMenu'
import NetworkTable from './NetworkTable'
import { flattenLeaves, filterGetResponse, computeGetResponseKpis } from './getResponseUtils'
import './GetResponseTab.css'

/**
 * GetResponseTab — the Network tab's primary "GetResponse" sub-tab. Scoped to
 * the actual INA GetResponse leaf calls (Analytics + Metadata), it shows a KPI
 * strip (total / cache hit % / hits / misses / avg E2E / avg backend) above a
 * flat, chronologically-ordered call list. Default order is the HAR's own
 * timestamp order (the order buildRows returns leaves in); clicking a column
 * header sorts, clicking a row opens the shared NetworkDetailsPane (lifted to
 * NetworkView via onSelectRow).
 *
 * Unlike MdsTab this works on flat leaves — no batch tree — so filtering is a
 * plain predicate, not the tree-aware keep-parent-if-child-matches logic.
 */

const CACHE_OPTIONS = ['Hit', 'Miss', 'Unknown']
const NUMERIC_KEYS = new Set(['e2eMs', 'backendMs', 'cpuMs', 'memoryBytes', 'messages', 'cache'])

const cacheLabel = (v) => (v === true ? 'Hit' : v === false ? 'Miss' : 'Unknown')

function uniqueSorted(values) {
  return Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b))
}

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

function GetResponseTab({ rows, selectedId, onSelectRow }) {
  const [cacheFilter, setCacheFilter] = useState([])
  const [typeFilter, setTypeFilter] = useState([])
  const [widgetFilter, setWidgetFilter] = useState([])
  const [objectFilter, setObjectFilter] = useState([])
  const [storyFilter, setStoryFilter] = useState([])
  const [duration, setDuration] = useState(null)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState(null)

  // All GetResponse leaves before any user filtering — drives option lists + KPIs.
  const allLeaves = useMemo(() => filterGetResponse(flattenLeaves(rows)), [rows])

  const kpis = useMemo(() => computeGetResponseKpis(allLeaves), [allLeaves])

  const typeOptions = useMemo(() => uniqueSorted(allLeaves.map((l) => l.type)), [allLeaves])
  const widgetOptions = useMemo(() => uniqueSorted(allLeaves.map((l) => l.widget)), [allLeaves])
  const objectOptions = useMemo(() => uniqueSorted(allLeaves.map((l) => l.objectId)), [allLeaves])
  const storyOptions = useMemo(() => uniqueSorted(allLeaves.map((l) => l.storyName)), [allLeaves])

  const needle = search.trim().toLowerCase()
  const anyActive =
    cacheFilter.length > 0 ||
    typeFilter.length > 0 ||
    widgetFilter.length > 0 ||
    objectFilter.length > 0 ||
    storyFilter.length > 0 ||
    duration != null ||
    needle.length > 0

  const filteredLeaves = useMemo(() => {
    if (!anyActive) return allLeaves
    const f = {
      cacheSet: new Set(cacheFilter),
      typeSet: new Set(typeFilter),
      widgetSet: new Set(widgetFilter),
      objectSet: new Set(objectFilter),
      storySet: new Set(storyFilter),
      duration,
      needle,
    }
    return allLeaves.filter((l) => leafMatches(l, f))
  }, [allLeaves, anyActive, cacheFilter, typeFilter, widgetFilter, objectFilter, storyFilter, duration, needle])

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

  return (
    <div className="gr-tab">
      <div className="gr-kpi-strip">
        <KpiCard label="Total Calls" value={formatCount(kpis.total)} />
        <KpiCard label="Cache Hit %" value={kpis.hitPct} />
        <KpiCard label="Cache Hits" value={formatCount(kpis.hitCount)} variant="hit" />
        <KpiCard label="Cache Misses" value={formatCount(kpis.missCount)} variant="miss" />
        <KpiCard label="Avg E2E" value={kpis.avgE2eMs != null ? formatDurationMs(kpis.avgE2eMs) : '—'} />
        <KpiCard label="Avg Backend" value={kpis.avgBackendMs != null ? formatDurationMs(kpis.avgBackendMs) : '—'} />
      </div>

      <div className="summary-filters gr-filters">
        <MultiFilterMenu label="Cache" options={CACHE_OPTIONS} selected={cacheFilter} onChange={setCacheFilter} showSelectAll={false} />
        <MultiFilterMenu label="Type" options={typeOptions} selected={typeFilter} onChange={setTypeFilter} />
        <MultiFilterMenu label="Widget" options={widgetOptions} selected={widgetFilter} onChange={setWidgetFilter} />
        <MultiFilterMenu label="Object" options={objectOptions} selected={objectFilter} onChange={setObjectFilter} />
        <MultiFilterMenu label="Story" options={storyOptions} selected={storyFilter} onChange={setStoryFilter} />
        <DurationFilterMenu label="E2E" value={duration} onChange={setDuration} />
        <input
          type="search"
          className="summary-filter-search gr-search"
          placeholder="Search Instance ID…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <span className="summary-filter-count">
          {formatCount(sortedLeaves.length)}{anyActive ? ` of ${formatCount(allLeaves.length)}` : ''} calls
        </span>
        {anyActive && (
          <button type="button" className="summary-filter-clear" onClick={clearAll}>
            Clear filters
          </button>
        )}
      </div>

      <div className="gr-table-area">
        <NetworkTable
          rows={sortedLeaves}
          selectedId={selectedId}
          onSelectRow={onSelectRow}
          sort={sort}
          onSortChange={setSort}
          height="100%"
          noDataText={anyActive ? 'No calls match the current filters.' : 'No GetResponse calls in this HAR.'}
        />
      </div>
    </div>
  )
}

/** NetworkTable's `messages` column sorts by count; everything else is direct. */
function sortLeafValue(row, key) {
  if (key === 'messages') return row.messages?.length || 0
  if (key === 'cache') return row.cacheHit === false ? 0 : row.cacheHit === true ? 1 : 2
  return row[key]
}

function KpiCard({ label, value, variant }) {
  const cls =
    variant === 'hit'
      ? 'gr-kpi-value gr-kpi-value--hit'
      : variant === 'miss'
      ? 'gr-kpi-value gr-kpi-value--miss'
      : 'gr-kpi-value'
  return (
    <Card header={<CardHeader titleText={label} />}>
      <div className={cls}>{value}</div>
    </Card>
  )
}

export default GetResponseTab
