/**
 * Compact, structurally-faithful SAC HAR fixture for unit tests.
 *
 * Hand-built (not a slice of the real 150 MB capture) so it stays tiny while
 * exercising every parser path: XHR/fetch dedupe, Metadata / plain-Analytics /
 * batch-parent / heartbeat / data-input classification, cache Hit vs Miss,
 * backend/CPU/memory extraction, batch child timing by InstanceId, widget-name
 * resolution from contentLib, and the perfLog Actions shape.
 *
 * Shapes mirror what `scripts/har-analysis` observed in the real capture.
 */

// --- batch children (live inside the parent request's Batch[]) ---
const childQ1 = {
  Analytics: {
    DataSource: { InstanceId: 'INST1', ObjectName: '/model/finance', SchemaName: 'TENANT_3', Type: 'Planning' },
    Definition: {
      Dimensions: [
        { Name: 'Account', Axis: 'Rows' },
        { Name: 'Time', Axis: 'Columns' },
      ],
    },
  },
  ClientInfo: { Context: { StoryId: 'S1', StoryName: 'Finance Story', WidgetId: ['W1'] } },
}
const childQ2 = {
  Analytics: {
    DataSource: { InstanceId: 'INST2', ObjectName: '/model/finance', SchemaName: 'TENANT_3', Type: 'Planning' },
    Definition: { Dimensions: [{ Name: 'Company Code', Axis: 'Rows' }] }, // 1 dim -> Master Data
  },
  ClientInfo: { Context: { StoryId: 'S1', StoryName: 'Finance Story', WidgetId: ['W2'] } },
}

// --- PerformanceData builders ---
function perf({ overall, cpu, mem, planExec }) {
  const m = []
  if (overall != null) m.push({ Description: 'Overall runtime', Time: overall, Calls: 1 })
  m.push({ Description: 'EPM: Overall runtime', Time: 999, Calls: 1 }) // decoy: strict === must ignore
  if (cpu != null) m.push({ Description: 'CPU Time', Time: cpu, Calls: 1 })
  if (mem != null) m.push({ Description: 'Peak memory usage estimate', Value: mem, Calls: 1 })
  if (planExec) m.push({ Description: 'Plan execution', Time: 0.01, Calls: 1 })
  m.push({ Description: 'Database SQL', Time: 0.038, Calls: 19 })
  return { SessionId: '16445236', StepId: '', Runtime: overall ?? 0, Timestamp: '2026-12-01 14:41:55.2870000', Measurements: m }
}

function gridResult(instanceId, perfOpts, messages = []) {
  return {
    HostId: '506444',
    DataSource: { Type: 'Planning', SchemaName: 'TENANT_3', ObjectName: '/model/finance', InstanceId: instanceId, Alias: '' },
    // Real INA shape: CellArraySizes is a [rowCount, colCount] number tuple,
    // Axes carry the tuple counts, and Cells is an object of parallel arrays.
    Grids: [
      {
        Axes: [
          { Name: 'ROWS', Type: 'Rows', TupleCount: 2 },
          { Name: 'COLUMNS', Type: 'Columns', TupleCount: 2 },
        ],
        CellArraySizes: [2, 2],
        Cells: {
          Values: { Encoding: 'None', Values: [1200, 800, 300, 500] },
          ValuesFormatted: { Encoding: 'None', Values: ['1,200', '800', '300', '500'] },
        },
        Messages: [],
      },
    ],
    PerformanceData: perf(perfOpts),
    PerformanceAnalysis: { Messages: messages },
  }
}

// --- entries ---
const T0 = '2026-12-01T14:41:55.000Z'
const T1 = '2026-12-01T14:41:55.200Z'
const T2 = '2026-12-01T14:41:55.600Z'

function entry({ url, method = 'POST', rt, time, started, req, res }) {
  return {
    _resourceType: rt,
    startedDateTime: started,
    time,
    request: {
      method,
      url,
      headers: [{ name: 'x-csrf-token', value: 'tok123' }],
      postData: req != null ? { mimeType: 'application/json', text: JSON.stringify(req) } : undefined,
    },
    response: {
      status: 200,
      statusText: 'OK',
      headers: [{ name: 'content-type', value: 'application/json' }],
      content: { mimeType: 'application/json', size: res != null ? JSON.stringify(res).length : 0, text: res != null ? JSON.stringify(res) : '' },
    },
    timings: { wait: time, receive: 0 },
  }
}

const INA = 'https://tenant.sapanalytics.cloud/sap/bc/ina/service/v2/GetResponse?tenant=abc'
const PERFLOG = 'https://tenant.sapanalytics.cloud/sap/fpa/services/rest/userFriendlyPerfLog'
const CONTENTLIB = 'https://tenant.sapanalytics.cloud/sap/fpa/services/rest/epm/contentlib'

// Batch parent (xhr + its dropped fetch twin)
const batchParentReq = { AsyncResponseRequest: { BatchId: 'BID1', Heartbeat: 'true' }, Batch: [childQ1, childQ2] }
const batchParentRes = { Batch: [], AsyncResponseRequest: { BatchId: 'BID1', HostId: '506444' }, PerformanceData: perf({ overall: 0 }) }

// Heartbeat 1 -> delivers INST1 (cache MISS: Plan execution present), with a message
const hb1Res = {
  Batch: [gridResult('INST1', { overall: 0.05, cpu: 0.003, mem: 1724119, planExec: true }, [{ Type: 'Warning', Number: 42, Text: 'slow query' }])],
  AsyncResponseRequest: { BatchId: 'BID1', HostId: '506444' },
}
// Heartbeat 2 -> delivers INST2 (cache HIT: no Plan execution)
const hb2Res = {
  Batch: [gridResult('INST2', { overall: 0.02, cpu: 0.001, mem: 50000 })],
  AsyncResponseRequest: { BatchId: 'BID1', HostId: '506444' },
}
const heartbeatReq = { Analytics: { Actions: [{ BatchId: 'BID1', Type: 'GetNextAsyncResponse' }] } }

// Plain Analytics (Fact Data: 2 dims, cache HIT)
const plainReq = {
  Analytics: {
    DataSource: { InstanceId: 'INST3', ObjectName: '/model/sales', SchemaName: 'TENANT_3', Type: 'Planning' },
    Definition: { Dimensions: [{ Name: 'Product', Axis: 'Rows' }, { Name: 'Time', Axis: 'Columns' }] },
  },
  ClientInfo: { Context: { StoryId: 'S1', StoryName: 'Finance Story', WidgetId: ['W3'] } },
}
const plainRes = gridResult('INST3', { overall: 0.038, cpu: 0.02, mem: 50000 })

// Metadata call
const metaReq = { Metadata: { DataSource: { ObjectName: '/model/finance', SchemaName: 'TENANT_3', Type: 'Planning' } }, ClientInfo: { Context: { WidgetId: ['udm'] } }, Expand: ['Cube'] }
const metaRes = { Cube: { Description: 'Finance' }, PerformanceData: perf({ overall: 0.3 }) }

// Data Input (synchronous Batch write: NewValues present, no AsyncResponseRequest)
const dataInputReq = {
  Batch: [
    { Analytics: { DataSource: { InstanceId: 'INST5', ObjectName: '/model/finance', Type: 'Planning' }, Definition: { NewValues: { cells: [{ value: 10 }] }, Dimensions: [{ Name: 'Account', Axis: 'Rows' }] } }, ClientInfo: { Context: { WidgetId: ['W5'] } } },
    { Analytics: { Actions: [{ Type: 'get_versions' }] } },
  ],
}
const dataInputRes = { Batch: [{ DataSource: { InstanceId: 'INST5' }, PerformanceData: perf({ overall: 0.1 }) }] }

// contentLib STORY -> widget names. Mirrors the real capture: cdata.content is
// a JSON STRING (double-encoded), names keyed by JSON-array strings.
const contentLibReq = { action: 'getContent', data: { resourceType: 'STORY' } }
const contentLibRes = {
  cdata: {
    content: JSON.stringify({
      entities: [
        { id: 'story', name: 'Finance Story', type: 'story' },
        {
          id: 'app',
          app: {
            names: {
              '[{"story":"storyID"},{"table1":"W1"}]': 'Sales_Table',
              '[{"story":"storyID"},{"chart2":"W3"}]': 'Revenue_Chart',
            },
          },
        },
        { data: { uqmStoryFilters: [{ icElementStringId: 'W2', title: { customTitle: 'Company Code' } }] } },
      ],
    }),
  },
}

// perfLog (Actions) response
const perfLogRes = {
  fact: [
    {
      widgetId: 'W1', widgetType: 'Table', widgetName: 'Sales_Table',
      widgetRenderTstampStart: '2026-12-01 14:41:55.100', widgetRenderTstamp: '2026-12-01 14:41:55.500',
      userAction: 'Open story', userActionDetails: 'Open Story from URL', actionTstamp: '2026-12-01 14:41:55.000',
      storyName: 'Finance Story',
    },
    { type: 'xhr', widgetId: 'W1', perfDataRuntime: 50, ttfb: 120, networkWaiting: 70, instanceId: 'INST1' },
  ],
  widget: [{ id: 'W1', name: 'Sales_Table', type: 'Table' }],
  story: [{ id: 'S1', name: 'Finance Story' }],
  action: [{ userAction: 'Open story', actionName: 'Open Story from URL', actionTstamp: '2026-12-01 14:41:55.000', actionDuration: '500' }],
  xhrResidualInfo: [],
}

export const sampleHar = {
  log: {
    version: '1.2',
    creator: { name: 'WebInspector', version: '537.36' },
    pages: [{ startedDateTime: T0, id: 'page_1', title: 'SAC', pageTimings: {} }],
    entries: [
      entry({ url: INA, rt: 'xhr', time: 269, started: T0, req: batchParentReq, res: batchParentRes }),
      entry({ url: INA, rt: 'fetch', time: 269, started: T0, req: batchParentReq, res: null }), // dropped twin
      entry({ url: INA, rt: 'xhr', time: 165, started: T1, req: heartbeatReq, res: hb1Res }),
      entry({ url: INA, rt: 'xhr', time: 170, started: T2, req: heartbeatReq, res: hb2Res }),
      entry({ url: INA, rt: 'xhr', time: 272, started: T1, req: plainReq, res: plainRes }),
      entry({ url: INA, rt: 'fetch', time: 272, started: T1, req: plainReq, res: null }), // dropped twin
      entry({ url: INA, rt: 'xhr', time: 358, started: T0, req: metaReq, res: metaRes }),
      entry({ url: INA, rt: 'xhr', time: 90, started: T2, req: dataInputReq, res: dataInputRes }),
      entry({ url: CONTENTLIB, rt: 'xhr', time: 40, started: T0, req: contentLibReq, res: contentLibRes }),
      entry({ url: PERFLOG, rt: 'fetch', time: 24, started: T2, req: { any: 1 }, res: perfLogRes }),
    ],
  },
}

export default sampleHar
