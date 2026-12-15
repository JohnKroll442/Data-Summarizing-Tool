import { describe, it, expect } from 'vitest'
import { flattenLeaves, filterGetResponse, computeGetResponseKpis } from '../getResponseUtils'

const makeLeaf = (overrides) => ({
  id: 'leaf-1',
  type: 'Analytics',
  subType: 'Fact Data',
  isBatchParent: false,
  isBatchChild: false,
  cacheHit: true,
  e2eMs: 200,
  backendMs: 100,
  ...overrides,
})

const makeBatchParent = (children) => ({
  id: 'batch-1',
  type: 'Batch',
  isBatchParent: true,
  children,
  subRows: children,
})

describe('flattenLeaves', () => {
  it('returns flat non-parent rows directly', () => {
    const rows = [makeLeaf({ id: 'a' }), makeLeaf({ id: 'b' })]
    expect(flattenLeaves(rows)).toHaveLength(2)
  })

  it('expands batch parent to its children', () => {
    const c1 = makeLeaf({ id: 'c1', isBatchChild: true })
    const c2 = makeLeaf({ id: 'c2', isBatchChild: true })
    const rows = [makeBatchParent([c1, c2])]
    expect(flattenLeaves(rows)).toEqual([c1, c2])
  })

  it('mixes flat rows and batch children', () => {
    const flat = makeLeaf({ id: 'flat' })
    const c = makeLeaf({ id: 'child', isBatchChild: true })
    const rows = [flat, makeBatchParent([c])]
    expect(flattenLeaves(rows)).toHaveLength(2)
  })

  it('tolerates a batch parent with no children array', () => {
    const rows = [{ id: 'empty-batch', type: 'Batch', isBatchParent: true }]
    expect(flattenLeaves(rows)).toEqual([])
  })
})

describe('filterGetResponse', () => {
  it('keeps Analytics rows', () => {
    expect(filterGetResponse([makeLeaf({ type: 'Analytics' })])).toHaveLength(1)
  })

  it('keeps Metadata rows', () => {
    expect(filterGetResponse([makeLeaf({ type: 'Metadata' })])).toHaveLength(1)
  })

  it('drops Batch type rows', () => {
    expect(filterGetResponse([makeLeaf({ type: 'Batch' })])).toHaveLength(0)
  })

  it('drops Unknown rows', () => {
    expect(filterGetResponse([makeLeaf({ type: 'Unknown' })])).toHaveLength(0)
  })

  it('drops Batch Heartbeat rows', () => {
    expect(filterGetResponse([makeLeaf({ type: 'Batch Heartbeat' })])).toHaveLength(0)
  })
})

describe('computeGetResponseKpis', () => {
  it('counts totals and hit/miss', () => {
    const leaves = [
      makeLeaf({ cacheHit: true, e2eMs: 100, backendMs: 50 }),
      makeLeaf({ cacheHit: false, e2eMs: 300, backendMs: 150 }),
    ]
    const result = computeGetResponseKpis(leaves)
    expect(result.total).toBe(2)
    expect(result.hitCount).toBe(1)
    expect(result.missCount).toBe(1)
    expect(result.hitPct).toBe('50%')
    expect(result.avgE2eMs).toBe(200)
    expect(result.avgBackendMs).toBe(100)
  })

  it('handles all hits', () => {
    expect(computeGetResponseKpis([makeLeaf({ cacheHit: true })]).hitPct).toBe('100%')
  })

  it('excludes unknown cache state from the hit % denominator', () => {
    const leaves = [
      makeLeaf({ cacheHit: true }),
      makeLeaf({ cacheHit: null }),
    ]
    const result = computeGetResponseKpis(leaves)
    expect(result.total).toBe(2)
    expect(result.hitPct).toBe('100%')
  })

  it('reports — for hit % when no cache state is known', () => {
    const result = computeGetResponseKpis([makeLeaf({ cacheHit: null })])
    expect(result.hitPct).toBe('—')
  })

  it('handles empty input', () => {
    const result = computeGetResponseKpis([])
    expect(result.total).toBe(0)
    expect(result.hitPct).toBe('—')
    expect(result.avgE2eMs).toBeNull()
    expect(result.avgBackendMs).toBeNull()
  })

  it('ignores null e2eMs / backendMs in avg calculation', () => {
    const leaves = [
      makeLeaf({ e2eMs: 100, backendMs: null }),
      makeLeaf({ e2eMs: null, backendMs: null }),
    ]
    const result = computeGetResponseKpis(leaves)
    expect(result.avgE2eMs).toBe(100)
    expect(result.avgBackendMs).toBeNull()
  })
})
