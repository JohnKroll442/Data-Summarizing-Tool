import { useCallback, useMemo } from 'react'
import { useCsvData } from './useCsvData'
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
 * / Widget / Summary).
 *
 * The assistant is GLOBAL: it always describes the entire loaded dataset. It
 * deliberately ignores transient session drill-down filters (sessionFilter /
 * sessionMultiFilter) so every dimension — actions, anomalies, widgets, sessions,
 * rankings — is computed over the same full row set. (An earlier version scoped
 * action/anomaly data to the active drill-down while leaving widget/session data
 * unscoped, which made different questions report different dataset totals.)
 *
 * Returns the exact prop set AgentChatPanel expects:
 *   { buildPayload, aggRows, rows, headers, widgetRows, fileName }
 */
export function useAgentPanelData() {
  const { rows, headers, thresholds, fileName } = useCsvData()

  const anomalies = useMemo(
    () => detectAnomalies(rows, headers, thresholds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, headers, thresholds.slowActionMs, thresholds.healthyCeilingMs],
  )

  const { mapping, rows: aggRows } = useMemo(
    () => aggregateByAction(rows, headers),
    [rows, headers],
  )

  const widgetRows = useMemo(
    () => buildPerActionWidgetRows(rows, headers),
    [rows, headers],
  )

  const phaseOverlap = useMemo(
    () => buildPhaseOverlap(rows, headers),
    [rows, headers],
  )

  const offsetDuration = useMemo(
    () => buildOffsetDurationPoints(rows, headers, thresholds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, headers, thresholds.slowActionMs],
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

  // Dataset-wide KPIs + anomaly tally over the full action set.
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

  return { buildPayload, aggRows, rows, headers, widgetRows, fileName }
}
