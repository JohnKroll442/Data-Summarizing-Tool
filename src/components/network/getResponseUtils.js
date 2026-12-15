/**
 * Helpers for the GetResponse sub-tab: reduce the parsed row tree to the actual
 * GetResponse leaf calls and compute the summary KPIs shown above the table.
 */

const EXCLUDED_TYPES = new Set(['Batch', 'Unknown', 'Batch Heartbeat'])

/** Every leaf call: batch children expanded, batch parents dropped. */
export function flattenLeaves(rows) {
  const out = []
  for (const r of rows) {
    if (r.isBatchParent) {
      for (const c of r.children || []) out.push(c)
    } else {
      out.push(r)
    }
  }
  return out
}

/** Leaf calls that are actual GetResponse calls (Analytics + Metadata). */
export function filterGetResponse(leaves) {
  return leaves.filter((r) => !EXCLUDED_TYPES.has(r.type))
}

/**
 * KPI stats for the GetResponse strip.
 * Returns { total, hitCount, missCount, hitPct, avgE2eMs, avgBackendMs }.
 * hitPct is over calls with a KNOWN cache state (unknown ones are excluded from
 * the denominator); avgs ignore null samples. Empty input → zeros and '—'.
 */
export function computeGetResponseKpis(leaves) {
  if (!leaves.length) {
    return { total: 0, hitCount: 0, missCount: 0, hitPct: '—', avgE2eMs: null, avgBackendMs: null }
  }

  let hitCount = 0
  let missCount = 0
  const e2eSamples = []
  const backendSamples = []

  for (const l of leaves) {
    if (l.cacheHit === true) hitCount++
    else if (l.cacheHit === false) missCount++
    if (typeof l.e2eMs === 'number') e2eSamples.push(l.e2eMs)
    if (typeof l.backendMs === 'number') backendSamples.push(l.backendMs)
  }

  const avg = (arr) => (arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : null)
  const knownCache = hitCount + missCount
  const hitPct = knownCache > 0 ? `${Math.round((hitCount / knownCache) * 100)}%` : '—'

  return {
    total: leaves.length,
    hitCount,
    missCount,
    hitPct,
    avgE2eMs: avg(e2eSamples),
    avgBackendMs: avg(backendSamples),
  }
}
