import { describe, it, expect } from 'vitest'
import sampleHar from './fixtures/sampleHar'
import { buildModel, buildRows } from '../parseHar'
import { selectXhrEntries, classify } from '../harClassify'
import { extractPerformance } from '../harPerformance'
import { extractWidgetNames } from '../harWidgetNames'
import { parsePerfLog, mergePerfLogEvents } from '../harPerfLog'

describe('selectXhrEntries', () => {
  it('keeps XHR INA entries and drops the paired fetch', () => {
    const kept = selectXhrEntries(sampleHar.log.entries)
    // 8 INA entries in the fixture: 2 are fetch twins (batch parent + plain) -> 6 kept
    expect(kept.length).toBe(6)
    expect(kept.every((e) => e._resourceType === 'xhr')).toBe(true)
  })
})

describe('classify', () => {
  const byReq = (fn) => {
    const e = selectXhrEntries(sampleHar.log.entries).find((e) => fn(JSON.parse(e.request.postData.text)))
    return classify(JSON.parse(e.request.postData.text))
  }
  it('identifies a batch parent', () => {
    expect(byReq((b) => b.AsyncResponseRequest && b.Batch)).toMatchObject({ type: 'Batch', isBatchParent: true, batchId: 'BID1' })
  })
  it('identifies a heartbeat', () => {
    expect(byReq((b) => b.Analytics?.Actions)).toMatchObject({ type: 'Batch Heartbeat', batchId: 'BID1' })
  })
  it('identifies plain Analytics with a Fact Data sub-type (2 dims)', () => {
    expect(byReq((b) => b.Analytics?.DataSource?.InstanceId === 'INST3')).toMatchObject({ type: 'Analytics', subType: 'Fact Data' })
  })
  it('identifies Metadata', () => {
    expect(byReq((b) => b.Metadata)).toMatchObject({ type: 'Metadata' })
  })
  it('identifies a Data Input write', () => {
    expect(byReq((b) => Array.isArray(b.Batch) && !b.AsyncResponseRequest)).toMatchObject({ type: 'Batch', isDataInput: true })
  })
})

describe('extractPerformance', () => {
  it('reports cache MISS when "Plan execution" is present, ignoring "EPM: Overall runtime"', () => {
    const miss = { PerformanceData: { Measurements: [
      { Description: 'Overall runtime', Time: 0.05 },
      { Description: 'EPM: Overall runtime', Time: 999 },
      { Description: 'CPU Time', Time: 0.003 },
      { Description: 'Peak memory usage estimate', Value: 1724119 },
      { Description: 'Plan execution', Time: 0.01 },
    ] } }
    expect(extractPerformance(miss)).toEqual({ backend: 0.05, cpu: 0.003, memoryBytes: 1724119, cacheHit: false })
  })
  it('reports cache HIT when no "Plan execution"', () => {
    const hit = { PerformanceData: { Measurements: [{ Description: 'Overall runtime', Time: 0.02 }] } }
    expect(extractPerformance(hit).cacheHit).toBe(true)
  })
  it('returns null cacheHit when there is no PerformanceData', () => {
    expect(extractPerformance({}).cacheHit).toBe(null)
  })
})

describe('buildModel + buildRows', () => {
  const model = buildModel(sampleHar, { fileName: 'x.har', fileSize: 10 })

  it('slims to MDS / perfLog / contentLib', () => {
    expect(model.mds.length).toBe(6)
    expect(model.perfLog.length).toBe(1)
    expect(model.contentLib.length).toBe(1)
  })

  it('builds rows: batch parent with children, heartbeats dropped', () => {
    const rows = buildRows(model)
    const parent = rows.find((r) => r.isBatchParent)
    expect(parent).toBeTruthy()
    expect(parent.children.length).toBe(2)
    // no top-level heartbeat rows
    expect(rows.some((r) => r.type === 'Batch Heartbeat')).toBe(false)
    // parent row count: 1 batch parent + plain + metadata + data input = 4
    expect(rows.length).toBe(4)
  })

  it('correlates batch child timing + cache by InstanceId', () => {
    const rows = buildRows(model)
    const parent = rows.find((r) => r.isBatchParent)
    const c1 = parent.children.find((c) => c.instanceId === 'INST1')
    const c2 = parent.children.find((c) => c.instanceId === 'INST2')
    expect(c1.cacheHit).toBe(false) // heartbeat 1: Plan execution present
    expect(c2.cacheHit).toBe(true) // heartbeat 2: no Plan execution
    expect(c1.backendMs).toBeCloseTo(50) // 0.05s -> 50ms
    expect(c1.memoryBytes).toBe(1724119)
    // INST1 delivered by hb1 (T1=+200ms, time 165) -> end 365ms after parent start (T0)
    expect(c1.e2eMs).toBeCloseTo(365)
    // INST2 delivered by hb2 (T2=+600ms, time 170) -> 770ms
    expect(c2.e2eMs).toBeCloseTo(770)
  })

  it('resolves widget names from contentLib', () => {
    const names = extractWidgetNames(model.contentLib[0].res)
    expect(names.W1).toBe('Sales_Table')
    expect(names.W3).toBe('Revenue_Chart')
    expect(names.W2).toBe('Story Filter: Company Code')
    const rows = buildRows(model, names)
    const parent = rows.find((r) => r.isBatchParent)
    expect(parent.children.find((c) => c.instanceId === 'INST1').widget).toBe('Sales_Table')
  })
})

describe('parsePerfLog', () => {
  it('groups a render fact + xhr backend fact into one event with derived times', () => {
    const model = buildModel(sampleHar)
    const events = mergePerfLogEvents([parsePerfLog(model.perfLog[0].res)])
    expect(events.length).toBe(1)
    const ev = events[0]
    expect(ev.userAction).toBe('Open story')
    expect(ev.widgets.length).toBe(1)
    const w = ev.widgets[0]
    expect(w.widgetName).toBe('Sales_Table')
    expect(w.durationMs).toBeCloseTo(400) // 55.500 - 55.100
    expect(w.offsetMs).toBeCloseTo(100) // 55.100 - 55.000
    expect(w.backendMs).toBe(50)
    expect(w.networkMs).toBeCloseTo(70) // ttfb 120 - backend 50
    expect(w.renderingMs).toBeCloseTo(280) // duration 400 - ttfb 120
  })
})
