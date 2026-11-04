import { useCallback, useMemo } from 'react'
import { useCsvData } from './useCsvData'
import { applySessionFilter, applySessionMultiFilter } from '../lib/drillDown'
import { aggregateByAction } from '../lib/actionAggregate'
import { aggregateBySession } from '../lib/sessionAggregate'
import { aggregateByWidget } from '../lib/widgetAggregate'
import { actionKpisFromAgg, sessionKpisFromAgg, widgetKpisFromAgg } from '../lib/kpis'
import { detectAnomalies, summarizeActionFlags, buildOffsetDurationPoints } from '../lib/anomalyDetect'
import { buildPhaseOverlap } from '../lib/phaseOverlap'
import { computeRankings, computeBusiest } from '../lib/summary'
import { generateInsights } from '../lib/generateInsights'
import { buildAgentPayload, buildPerActionWidgetRows } from '../lib/buildAgentPayload'

/**
 * useAgentPanelData — assembles everything the AI chat panel needs, derived from
 * the shared CSV context rather than any one view.
 *
 * This lives outside the individual views so the "Ask AI" panel can be mounted
 * once at the SummaryPage level and opened from any tab (Raw / Session / Action
 * / Widget / Summary). It honours the session-level drill-down filters that live
 * in context (sessionFilter / sessionMultiFilter) but — unlike the old Action
 * View payload — it does NOT reflect that table's transient duration-bucket or
 * time-brush selections. The assistant is global now, so it answers over the
 * full scoped dataset regardless of which view is active.
 *
 * Returns the exact prop set AgentChatPanel expects:
 *   { buildPayload, aggRows, scopedRows, headers, widgetRows, fileName }
 */
export function useAgentPanelData() {
  const {
    rows, headers, sessionFilter, sessionMultiFilter, thresholds, fileName,
  } = useCsvData()

  // Row scope honours the session drill-down filters (set from Session View /
  // the timeline), matching how every view narrows its data.
  const scopedRows = useMemo(() => {
    if (sessionMultiFilter.length > 0) {
      return applySessionMultiFilter(rows, headers, sessionMultiFilter)
    }
    return applySessionFilter(rows, headers, sessionFilter)
  }, [rows, headers, sessionFilter, sessionMultiFilter])

  const anomalies = useMemo(
    () => detectAnomalies(scopedRows, headers, thresholds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopedRows, headers, thresholds.slowActionMs, thresholds.healthyCeilingMs],
  )

  const { mapping, rows: aggRows } = useMemo(
    () => aggregateByAction(scopedRows, headers),
    [scopedRows, headers],
  )

  const widgetRows = useMemo(
    () => buildPerActionWidgetRows(scopedRows, headers),
    [scopedRows, headers],
  )

  const phaseOverlap = useMemo(
    () => buildPhaseOverlap(scopedRows, headers),
    [scopedRows, headers],
  )

  const offsetDuration = useMemo(
    () => buildOffsetDurationPoints(scopedRows, headers, thresholds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopedRows, headers, thresholds.slowActionMs],
  )

  // Cross-view aggregates — so the payload can describe Session and Widget data
  // too, not just actions.
  const { rows: sessionAggRows, mapping: sessionMapping } = useMemo(
    () => aggregateBySession(rows, headers),
    [rows, headers],
  )
  const sessionKpisData = useMemo(
    () => sessionKpisFromAgg(sessionAggRows, sessionMapping),
    [sessionAggRows, sessionMapping],
  )
  const { rows: widgetAggRows, mapping: widgetMapping } = useMemo(
    () => aggregateByWidget(rows, headers),
    [rows, headers],
  )
  const widgetKpisData = useMemo(
    () => widgetKpisFromAgg(widgetAggRows, widgetMapping),
    [widgetAggRows, widgetMapping],
  )
  const rankingsData = useMemo(() => computeRankings(rows, headers), [rows, headers])
  const busiestData = useMemo(() => computeBusiest(rows, headers), [rows, headers])

  // Dataset-wide KPIs + anomaly tally over the full scoped action set (no table
  // filtering) — the global equivalent of Action View's rail KPIs.
  const kpis = useMemo(
    () => actionKpisFromAgg(aggRows, mapping, thresholds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [aggRows, mapping, thresholds.slowActionMs],
  )
  const summary = useMemo(() => {
    const keys = aggRows.map((r) => `${r.action_name}::${r._action_timestamp ?? ''}`)
    return summarizeActionFlags(keys, anomalies.byActionKey)
  }, [aggRows, anomalies.byActionKey])
  const insightsData = useMemo(
    () => generateInsights({
      anomalies,
      filteredSummary: summary,
      filteredAnomalyRows: anomalies.rows ?? [],
      kpis,
      thresholds,
    }),
    [anomalies, summary, kpis, thresholds],
  )

  const buildPayload = useCallback(() => (
    buildAgentPayload({
      aggRows, mapping, anomalies, kpis, thresholds, fileName,
      sessionAggRows, sessionKpis: sessionKpisData,
      widgetAggRows, widgetKpis: widgetKpisData,
      perActionWidgetRows: widgetRows,
      phaseOverlap,
      rankings: rankingsData, busiest: busiestData,
      insights: insightsData,
      offsetDuration,
    })
  ), [
    aggRows, mapping, anomalies, kpis, thresholds, fileName,
    sessionAggRows, sessionKpisData,
    widgetAggRows, widgetKpisData,
    widgetRows, phaseOverlap,
    rankingsData, busiestData, insightsData,
    offsetDuration,
  ])

  return { buildPayload, aggRows, scopedRows, headers, widgetRows, fileName }
}
