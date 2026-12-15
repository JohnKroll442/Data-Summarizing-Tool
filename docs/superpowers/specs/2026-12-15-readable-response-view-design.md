# Readable Response View — Design

**Date:** 2026-12-15
**Status:** Approved design, pre-implementation
**Area:** Network tab → details pane → Response

## Problem

The Response tab in `NetworkDetailsPane` renders the raw response body as a
collapsible JSON tree (`NetworkJsonTree`). To read what a GET/Response call
actually returned, the user must manually expand `DataSource`, `Grids`,
`PerformanceData`, and `PerformanceAnalysis` one node at a time and mentally
reassemble the meaning. This is the opposite of the stated product goal:
GET/Response is the primary focus, so its response should be the most readable
surface in the tool — not the least.

The tool already extracts every meaningful response field deterministically
(`extractPerformance`, `extractMeasurements`, `extractMessages`,
`extractCellSizes`, `extractExecutionSteps`, plus the request-side layout
extractors `extractStoryName` / `extractDimensions` / `extractDynamicFilters`).
Those extracted values are shown on the **Summary** tab but ignored by the
**Response** tab, which falls back to raw JSON.

## Goal

Make the response data accessible, findable, readable, and understandable by
replacing the single raw-JSON Response tab with a **sub-tabbed Response view**
(chosen approach: Option B from brainstorming). Each sub-tab presents one facet
cleanly; the raw JSON remains available as an escape hatch.

## Chosen Approach

**Option B — Sub-tabbed Response**, with the **Performance** facet folded in
(confirmed decision). The response becomes a self-contained group where
everything about a call's response lives in one place.

### Details-pane top-level tabs (before → after)

- **Before:** Summary · Request · Response · Performance · Perf Tree* · Headers
  (*Perf Tree only present when the response carries `ExecutionSteps`)
- **After:** Summary · Request · Response · Headers

The standalone **Performance** and **Perf Tree** top-level tabs are removed;
their content moves into the Response group's Performance sub-tab.

### Response sub-tabs

Clicking **Response** reveals a nested sub-tab switcher with four sub-tabs:

1. **Overview** — the at-a-glance summary of the response:
   - Cache Hit/Miss badge (green/red, reuses `CacheBadge`)
   - Object + Schema (from `DataSource.ObjectName` / `SchemaName`, via the row)
   - Instance ID
   - Result size — "128 rows × 6 cols" per returned grid (from
     `extractCellSizes`)
   - Messages — count, with the first few shown; red styling when any message
     `type` indicates an error/warning (from `extractMessages`)

2. **Data Grid** — the returned grid(s) presented structurally:
   - One section per grid in `Grids[]`
   - A header line: "Grid N — R rows × C cols" (from `extractCellSizes`)
   - **Cell values rendered as a real HTML table WHEN the response carries
     renderable cell arrays; otherwise show the dimensions/size summary only.**
     SAC responses do not always inline cell tuples (the committed sample
     fixture has `CellArraySizes` but no cell values), so the grid renderer MUST
     degrade gracefully: render a table if cells exist, else render the size +
     the request-side row/column dimensions (`extractDimensions`) so the user
     still sees the grid's shape and what it was querying.
   - Large grids are capped (e.g. first 100 rows) with a "+N more rows" footer.

3. **Performance** — the folded-in performance facet:
   - Headline Backend / CPU / Memory numbers (from `extractPerformance`)
   - The full measurements table (the current `PerformanceTab` content, from
     `extractMeasurements`)
   - When the response has `ExecutionSteps`, the hierarchical Perf Tree
     (`NetworkPerfTree`) renders below the measurements table — this is where
     the old top-level "Perf Tree" tab's content goes.
   - Batch-parent rows show the existing "aggregate — select a child" notice.

4. **Raw** — the existing `NetworkJsonTree` for the response object, unchanged.
   The developer escape hatch; search + Tree/Raw toggle preserved.

## Architecture

### New component: `ResponsePanel`

A new component `src/components/network/ResponsePanel.jsx` owns the Response
sub-tab state and renders the four sub-tabs. It receives the same inputs the
Response/Performance tabs receive today:

```
<ResponsePanel
  row={Row}               // the selected MDS row
  responseObj={object}    // the parsed response body (or batch slice)
  requestObj={object}     // parsed request body — needed for Data Grid fallback dimensions
/>
```

It reuses the existing nested `ActionViewSwitcher` for its sub-tab bar (the same
component `NetworkDetailsPane` already uses for its top-level tabs), so the
visual language matches.

### Changes to `NetworkDetailsPane`

- Remove `'performance'` and `'perftree'` from the top-level `tabs` array;
  remove the `execSteps`-driven conditional Perf Tree tab.
- The top-level `tabs` array becomes a stable constant:
  `Summary · Request · Response · Headers`.
- The `activeTab === 'response'` branch renders `<ResponsePanel …>` instead of
  `<NetworkJsonTree data={responseObj} rootLabel="response" />`.
- `PerformanceTab`, the `execSteps` memo, and the `NetworkPerfTree` import move
  out of `NetworkDetailsPane` and into `ResponsePanel` (they are response
  concerns now).
- `SummaryTab`, `HeadersTab`, `Request` (JSON tree), `Section`, `Row`,
  `DimGroup` stay where they are — `SummaryTab` is unchanged.

### New pieces inside `ResponsePanel` (or small sibling files)

- **`ResponseOverview`** — renders the Overview sub-tab. Pure presentation over
  already-extracted values. Reuses `CacheBadge`, `Section`, `Row` (the latter
  two will be exported from a shared module — see below).
- **`ResponseDataGrid`** — renders the Data Grid sub-tab, including the
  graceful-degradation logic (table when cells exist, size+dimensions
  otherwise). This needs a new extractor `extractGridCells(responseObj)` that
  returns, per grid, `{ rows, columns, cells: string[][] | null }`.
- **Performance sub-tab** — reuses the moved `PerformanceTab` + `NetworkPerfTree`.

### New extractor: `extractGridCells`

Add to `src/lib/har/harPerformance.js` (co-located with `extractCellSizes`):

```
extractGridCells(responseObj) -> Array<{
  rows: number|null,
  columns: number|null,
  cells: string[][] | null   // null when the response carries no renderable cells
}>
```

It reads `Grids[]`, pairs each grid's `CellArraySizes` with any inline cell
array the response provides, and returns `cells: null` when no renderable cell
data is present (the common case for the committed fixture). The exact SAC cell
container key is determined during implementation by inspecting a real HAR
(`HAR_FILE` smoke path); until a real grid with inline cells is confirmed,
`cells` is `null` and the Data Grid tab shows the size+dimensions fallback. This
keeps the feature correct and shippable without depending on cell data that may
not be present.

### Shared `Section` / `Row` helpers

`NetworkDetailsPane` currently defines small `Section` and `Row` presentational
helpers privately. `ResponseOverview` wants the same look. Extract `Section` and
`Row` into `src/components/network/DetailPrimitives.jsx` and import them from
both `NetworkDetailsPane` and `ResponsePanel`. This is a targeted DRY
improvement directly serving this work (not unrelated refactoring).

## Data Flow

```
NetworkDetailsPane
  selected row  ──►  requestObj / responseObj (memo, unchanged)
                      │
                      ▼
            ResponsePanel(row, requestObj, responseObj)
              ├─ Overview   ◄─ extractCellSizes, extractMessages, CacheBadge, row fields
              ├─ Data Grid  ◄─ extractGridCells (new) + extractDimensions (fallback)
              ├─ Performance◄─ extractPerformance, extractMeasurements, extractExecutionSteps → NetworkPerfTree
              └─ Raw        ◄─ NetworkJsonTree(responseObj)
```

No changes to the HAR parser, row model, or `NetworkView`. All data is already
on the parsed `row` / `responseObj` / `requestObj`.

## Error / Edge Handling

- **Batch parent selected:** Overview and Data Grid show "Batch parent is an
  aggregate — select a child for its response." (mirrors today's
  `PerformanceTab` behavior). Performance sub-tab keeps its existing parent
  notice.
- **No response body:** sub-tabs render empty-state text ("No response body.");
  Raw shows `{}`.
- **No grids:** Data Grid shows "This response returned no grids."
- **No measurements:** Performance shows the existing "No PerformanceData
  measurements in this response."
- **No ExecutionSteps:** Perf Tree section is simply absent from the Performance
  sub-tab (no empty tree).
- **Messages present:** error/warning-typed messages get red styling; info
  messages neutral.

## Testing

Unit tests (vitest), co-located in `src/lib/har/__tests__/` and
`src/components/network/__tests__/`:

1. **`extractGridCells`** (`harPerformance.test.js` — add cases):
   - returns `cells: null` with correct `rows`/`columns` when only
     `CellArraySizes` present (the committed fixture shape)
   - returns one entry per grid for a multi-grid response
   - returns `[]` for a response with no `Grids`
   - when a synthetic response includes inline cells, returns a `string[][]`
     matching the declared size

2. **`ResponseDataGrid` fallback logic** (pure helper test): given
   `cells: null`, the chosen render mode is "size + dimensions"; given a cell
   array, the render mode is "table". (Test the decision helper, not the DOM.)

3. **`ResponseOverview` message severity** (pure helper test): a helper
   `messageSeverity(messages)` returns `'error'` when any message type is an
   error/warning, else `'none'` — drives the red styling.

Manual smoke (documented, not automated): load a real `.har`, open a
GetResponse call, confirm Response → Overview / Data Grid / Performance / Raw
each render and that the top-level Performance/Perf Tree tabs are gone.

## Out of Scope (YAGNI)

- Sorting/filtering within the rendered data grid.
- Charting the returned grid.
- Exporting the response.
- Any change to the Request tab (stays raw JSON tree — request readability was
  not raised).
- Any change to `NetworkView`, the sub-tab list, or the GetResponse KPI strip.

## Files

- **Create:** `src/components/network/ResponsePanel.jsx`
- **Create:** `src/components/network/ResponsePanel.css`
- **Create:** `src/components/network/DetailPrimitives.jsx` (extracted
  `Section` / `Row`)
- **Create:** `src/components/network/__tests__/responsePanel.test.js`
- **Modify:** `src/components/network/NetworkDetailsPane.jsx` (remove Perf/Perf
  Tree top-level tabs; render `ResponsePanel` for Response; import shared
  primitives)
- **Modify:** `src/lib/har/harPerformance.js` (add `extractGridCells`)
- **Modify:** `src/lib/har/__tests__/harPerformance.test.js` (new extractor
  cases) — create if it does not yet exist
