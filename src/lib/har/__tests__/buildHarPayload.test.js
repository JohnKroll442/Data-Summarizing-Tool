import { describe, it, expect } from 'vitest'
import { buildHarPayload } from '../buildHarPayload'

const rows = [
  {
    isBatchParent: true,
    type: 'Batch',
    children: [
      { type: 'Analytics', subType: 'Fact Data', widget: 'Chart A', storyName: 'Story 1', cacheHit: false, e2eMs: 900, backendMs: 700, cpuMs: 120, memoryBytes: 1000 },
      { type: 'Analytics', subType: 'Metadata', widget: 'Chart B', storyName: 'Story 1', cacheHit: true, e2eMs: 300, backendMs: 90, cpuMs: 30, memoryBytes: 500 },
    ],
  },
  { isBatchParent: false, type: 'Analytics', subType: 'Fact Data', widget: 'Table C', storyName: 'Story 2', cacheHit: true, e2eMs: 1500, backendMs: 1200, cpuMs: 300, memoryBytes: 2000 },
]

const perfLogEvents = [
  {
    userAction: 'Open Story', userActionDetails: 'Story 1', storyName: 'Story 1', durationMs: 4200,
    widgets: [
      { widgetName: 'Chart A', widgetType: 'chart', durationMs: 3600, networkMs: 500, backendMs: 2800, renderingMs: 300 },
      { widgetName: 'Chart B', widgetType: 'chart', durationMs: 600, networkMs: 100, backendMs: 200, renderingMs: 300 },
    ],
  },
  {
    userAction: 'Run Script', userActionDetails: 'onSelect', storyName: 'Story 1', durationMs: 1000,
    widgets: [
      { widgetName: 'Panel D', widgetType: 'panel', durationMs: 900, networkMs: 50, backendMs: 100, renderingMs: 750 },
    ],
  },
]

describe('buildHarPayload', () => {
  const payload = buildHarPayload({ rows, perfLogEvents, fileName: 'test.har' })

  it('counts leaf calls (batch children + flat rows), excluding parents', () => {
    expect(payload.mds_summary.total_leaf_calls).toBe(3)
    expect(payload.mds_summary.batch_parents).toBe(1)
    expect(payload.mds_summary.avg_batch_children).toBe(2)
  })

  it('computes cache hit/miss over calls with a known cache state', () => {
    const { cache } = payload.mds_summary
    expect(cache.known).toBe(3)
    expect(cache.hits).toBe(2)
    expect(cache.misses).toBe(1)
    expect(cache.hit_rate_pct).toBeCloseTo(66.7, 1)
  })

  it('ranks slowest calls by e2e descending', () => {
    const slow = payload.mds_summary.slowest_calls
    expect(slow[0].widget).toBe('Table C')
    expect(slow[0].e2e_ms).toBe(1500)
  })

  it('lists only cache misses', () => {
    const misses = payload.mds_summary.cache_misses
    expect(misses).toHaveLength(1)
    expect(misses[0].widget).toBe('Chart A')
  })

  it('computes the dominant phase per action from summed widget phases', () => {
    const actions = payload.action_summary.slowest_actions
    const openStory = actions.find((a) => a.action === 'Open Story')
    expect(openStory.dominant_phase).toBe('backend') // 3000 backend vs 600 net vs 600 render
    expect(openStory.backend_ms).toBe(3000)

    const runScript = actions.find((a) => a.action === 'Run Script')
    expect(runScript.dominant_phase).toBe('render') // 750 render dominates
  })

  it('picks the slowest widget per action as the bottleneck', () => {
    const openStory = payload.action_summary.slowest_actions.find((a) => a.action === 'Open Story')
    expect(openStory.top_widget.widget_name).toBe('Chart A')
    expect(openStory.top_widget.duration_ms).toBe(3600)
  })

  it('ranks slowest actions by duration descending', () => {
    expect(payload.action_summary.slowest_actions[0].action).toBe('Open Story')
    expect(payload.action_summary.total_actions).toBe(2)
  })

  it('is resilient to missing/empty input', () => {
    const empty = buildHarPayload({})
    expect(empty.mds_summary.total_leaf_calls).toBe(0)
    expect(empty.action_summary.total_actions).toBe(0)
    expect(empty.mds_summary.cache.hit_rate_pct).toBeNull()
  })
})
