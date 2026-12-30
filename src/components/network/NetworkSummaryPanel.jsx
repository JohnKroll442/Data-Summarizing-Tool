/**
 * NetworkSummaryPanel — display-only AI summary area above the Network sub-tabs.
 *
 * Generation is triggered by the "AI Summary" button in the MDS and Widgets
 * filter bars; the fetch and state live in NetworkView. This component only
 * renders the result (or a transient loading/error state) in place, and renders
 * nothing at all until a generation has been started.
 */

import { MarkdownResponse } from '../chat/Markdown'
import './NetworkSummaryPanel.css'

export default function NetworkSummaryPanel({ summary, loading, error, hidden }) {
  const hasSummary = summary != null

  // Hidden by the toggle, or nothing to show yet → render nothing.
  if (hidden) return null
  if (!hasSummary && !loading && !error) return null

  return (
    <div className="nw-summary">
      {error && (
        <div className="nw-summary-error"><strong>Error:</strong> {error}</div>
      )}

      {loading && !hasSummary && (
        <div className="nw-summary-loading">
          <div className="ai-chat-loading-dots"><span/><span/><span/></div>
          Analyzing the capture…
        </div>
      )}

      {hasSummary && (
        <div className="nw-summary-body">
          {summary.status === 'not_configured' ? (
            <div className="ai-chat-not-configured">
              <strong>Backend not connected.</strong>
              <p>Paste the <code>call_llm()</code> implementation from <code>backend/README.md</code> into <code>backend/llm.py</code>, then set <code>AI_CORE_URL</code> and <code>AI_CORE_TOKEN</code> in <code>backend/.env</code>.</p>
            </div>
          ) : (
            <MarkdownResponse text={summary.response_text || summary.text || ''} />
          )}
        </div>
      )}
    </div>
  )
}
