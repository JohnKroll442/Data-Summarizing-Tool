import { useMemo, useState } from 'react'
import { formatCount } from '../../lib/format'
import MultiFilterMenu from '../MultiFilterMenu'
import DurationFilterMenu from '../DurationFilterMenu'
import NetworkTable from './NetworkTable'
import './MdsTab.css'

/**
 * MdsTab — the Network tab's "MDS Summary" sub-tab: the batch/flat INA call tree
 * (NetworkTable) plus a filter bar. Filtering is TREE-AWARE: a batch parent is
 * kept whenever at least one of its children matches, and its visible children
 * are narrowed to the matches — so you can still see which batch a surviving
 * call came from instead of losing the grouping.
 *
 * Owns the sort state too (top-level rows only; children stay grouped), so the
 * whole MDS pipeline — filter then sort — lives in one place.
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

function MdsTab({ rows, selectedId, onSelectRow }) {
  const [cacheFilter, setCacheFilter] = useState([])
  const [typeFilter, setTypeFilter] = useState([])
  const [widgetFilter, setWidgetFilter] = useState([])
  const [objectFilter, setObjectFilter] = useState([])
  const [storyFilter, setStoryFilter] = useState([])
  const [duration, setDuration] = useState(null)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState(null)

  // Options come from ALL leaves (unfiltered) so toggling one filter never
  // removes another's choices.
  const allLeaves = useMemo(() => flattenLeaves(rows), [rows])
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

  // Tree-aware filter: keep a batch parent if any child matches (narrowing its
  // children to the matches); keep a flat row if it matches.
  const filteredRows = useMemo(() => {
    if (!anyActive) return rows
    const f = {
      cacheSet: new Set(cacheFilter),
      typeSet: new Set(typeFilter),
      widgetSet: new Set(widgetFilter),
      objectSet: new Set(objectFilter),
      storySet: new Set(storyFilter),
      duration,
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
  }, [rows, anyActive, cacheFilter, typeFilter, widgetFilter, objectFilter, storyFilter, duration, needle])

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

  const shownLeaves = useMemo(
    () => filteredRows.reduce((n, r) => n + (r.isBatchParent ? r.children.length : 1), 0),
    [filteredRows],
  )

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
    <div className="mds-tab">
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
        <span className="summary-filter-count">
          {formatCount(shownLeaves)}{anyActive ? ` of ${formatCount(allLeaves.length)}` : ''} calls
        </span>
        {anyActive && (
          <button type="button" className="summary-filter-clear" onClick={clearAll}>
            Clear filters
          </button>
        )}
      </div>

      <div className="mds-table-area">
        <NetworkTable
          rows={sortedRows}
          selectedId={selectedId}
          onSelectRow={onSelectRow}
          sort={sort}
          onSortChange={setSort}
          height="100%"
          noDataText={anyActive ? 'No calls match the current filters.' : undefined}
        />
      </div>
    </div>
  )
}

export default MdsTab
