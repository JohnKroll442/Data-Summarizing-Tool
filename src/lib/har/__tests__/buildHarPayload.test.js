import { describe, it, expect } from 'vitest'
import { buildHarPayload } from '../buildHarPayload'

const rows = [
  {
    isBatchParent: true,
    type: 'Batch',
    entry: { sizeBytes: 50000, status: 200 },
    children: [
      { type: 'Analytics', subType: 'Fact Data', widget: 'Chart A', storyName: 'Story 1', objectId: 'OBJ1', cacheHit: false, e2eMs: 900, backendMs: 700, cpuMs: 120, memoryBytes: 1000, messages: [{ type: 'Warning', text: 'slow plan' }], entry: { sizeBytes: 50000, status: 200 } },
      { type: 'Analytics', subType: 'Metadata', widget: 'Chart B', storyName: 'Story 1', objectId: 'OBJ2', cacheHit: true, e2eMs: 300, backendMs: 90, cpuMs: 30, memoryBytes: 500, messages: [], entry: { sizeBytes: 50000, status: 200 } },
    ],
  },
  { isBatchParent: false, type: 'Analytics', subType: 'Fact Data', widget: 'Table C', storyName: 'Story 2', objectId: 'OBJ3', cacheHit: true, e2eMs: 1500, backendMs: 1200, cpuMs: 300, memoryBytes: 2000, messages: [], entry: { sizeBytes: 120000, status: 200 } },
  // A repeat of Chart A's query (same type/subType/widget/object) — redundant fetch.
  { isBatchParent: false, type: 'Analytics', subType: 'Fact Data', widget: 'Chart A', storyName: 'Story 1', objectId: 'OBJ1', cacheHit: false, e2eMs: 400, backendMs: 350, cpuMs: 60, memoryBytes: 800, messages: [{ type: 'Error', text: 'dimension not found' }], entry: { sizeBytes: 8000, status: 200 } },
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
  const mds = payload.mds_summary

  it('counts GetResponse leaf calls (batch children + flat rows), excluding parents', () => {
    expect(mds.total_getresponse_calls).toBe(4)
    expect(mds.batch_parents).toBe(1)
    expect(mds.total_batch_children).toBe(2)
    expect(mds.avg_batch_children).toBe(2)
  })

  it('computes cache hit/miss and backend cost of misses vs hits', () => {
    expect(mds.cache.known).toBe(4)
    expect(mds.cache.hits).toBe(2)
    expect(mds.cache.misses).toBe(2)
    expect(mds.cache.hit_rate_pct).toBe(50)
    expect(mds.cache.miss_backend_ms).toBe(1050) // 700 + 350
    expect(mds.cache.hit_backend_ms).toBe(1290)  // 1200 + 90
    // hits are enumerated so the model never has to guess where they are
    expect(mds.cache.hit_calls).toHaveLength(mds.cache.hits)
    expect(mds.cache.hit_calls.every((h) => 'widget' in h && 'type' in h)).toBe(true)
  })

  it('computes timing totals, percentiles, and total response bytes', () => {
    expect(mds.timing.total_backend_ms).toBe(2340) // 700+90+1200+350
    expect(mds.timing.e2e_max_ms).toBe(1500)
    expect(mds.timing.e2e_p50_ms).toBeGreaterThan(0)
    // bytes counted once per network response: batch 50000 + Table C 120000 + Chart A repeat 8000
    expect(mds.timing.total_response_bytes).toBe(178000)
  })

  it('ranks slowest calls by e2e descending (with peak memory + status)', () => {
    expect(mds.slowest_calls[0].widget).toBe('Table C')
    expect(mds.slowest_calls[0].e2e_ms).toBe(1500)
    expect(mds.slowest_calls[0].status).toBe(200)
    // peak memory is exposed as peak_memory_bytes (not a payload/response size)
    expect(mds.slowest_calls[0]).toHaveProperty('peak_memory_bytes')
    expect(mds.slowest_calls[0]).not.toHaveProperty('memory_bytes')
  })

  it('lists only cache misses, sorted by backend cost', () => {
    expect(mds.cache_misses).toHaveLength(2)
    expect(mds.cache_misses[0].widget).toBe('Chart A')
    expect(mds.cache_misses[0].backend_ms).toBe(700)
  })

  it('rolls up load by type and by widget, with cache hits and misses', () => {
    const factData = mds.by_type.find((t) => t.type.includes('Fact Data'))
    expect(factData.calls).toBe(3) // Chart A, Table C, Chart A repeat
    const chartA = mds.by_widget.find((w) => w.widget === 'Chart A')
    expect(chartA.calls).toBe(2)
    expect(chartA.cache_misses).toBe(2)
    expect(chartA.cache_hits).toBe(0)
    // every rollup carries both counts so the model never invents a hit location
    expect(factData).toHaveProperty('cache_hits')
    expect(factData).toHaveProperty('cache_misses')
  })

  it('flags duplicate (redundant) queries', () => {
    const dup = mds.duplicate_queries.find((d) => d.widget === 'Chart A')
    expect(dup).toBeDefined()
    expect(dup.count).toBe(2)
    expect(dup.total_backend_ms).toBe(1050)
  })

  it('surfaces backend warnings and errors, grouped as distinct messages with counts', () => {
    const rm = mds.response_messages
    expect(rm.error_occurrences).toBe(1)
    expect(rm.warning_occurrences).toBe(1)
    expect(rm.distinct_count).toBe(2)
    expect(rm.messages.every((m) => typeof m.count === 'number')).toBe(true)
  })

  it('ranks biggest responses by payload size', () => {
    expect(mds.biggest_responses[0].response_bytes).toBe(120000) // Table C
    expect(mds.biggest_responses[0].label).toBe('Table C')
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

  it('groups a repeated identical message into ONE entry with an occurrence count', () => {
    const repeated = [
      { type: 'Analytics', subType: 'Fact Data', widget: 'W1', cacheHit: true, e2eMs: 10, backendMs: 5, messages: [{ type: 'Warning', text: 'Fact Data is not a filter type' }], entry: { status: 200 } },
      { type: 'Analytics', subType: 'Fact Data', widget: 'W2', cacheHit: true, e2eMs: 10, backendMs: 5, messages: [{ type: 'Warning', text: 'Fact Data is not a filter type' }], entry: { status: 200 } },
      { type: 'Analytics', subType: 'Fact Data', widget: 'W3', cacheHit: true, e2eMs: 10, backendMs: 5, messages: [{ type: 'Warning', text: 'Fact Data is not a filter type' }], entry: { status: 200 } },
    ]
    const p = buildHarPayload({ rows: repeated })
    const rm = p.mds_summary.response_messages
    expect(rm.distinct_count).toBe(1)
    expect(rm.warning_occurrences).toBe(3)
    expect(rm.messages[0].count).toBe(3)
    expect(rm.messages[0].text).toBe('Fact Data is not a filter type')
  })

  it('is resilient to missing/empty input', () => {
    const empty = buildHarPayload({})
    expect(empty.mds_summary.total_getresponse_calls).toBe(0)
    expect(empty.action_summary.total_actions).toBe(0)
    expect(empty.mds_summary.cache.hit_rate_pct).toBeNull()
    expect(empty.mds_summary.timing.total_response_bytes).toBe(0)
  })
})
