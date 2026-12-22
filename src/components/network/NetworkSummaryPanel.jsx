/**
 * NetworkSummaryPanel — collapsible AI summary banner above the Network sub-tabs.
 *
 * A "Generate AI summary" button POSTs the HAR payload to /api/har/summary and
 * renders the returned markdown. The result is lifted to NetworkView state
 * (via `summary`/`onSummary`) so it persists across sub-tab switches and resets
 * when a new HAR loads.
 */

import { useState } from 'react'
import { MarkdownResponse } from '../chat/Markdown'
import './NetworkSummaryPanel.css'

const BACKEND = import.meta.env.VITE_BACKEND_URL || 'http://localhost:5000'
const FETCH_TIMEOUT_MS = 60000

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

export default function NetworkSummaryPanel({ buildPayload, summary, onSummary }) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [collapsed, setCollapsed] = useState(false)

  const generate = async () => {
    if (loading) return
    setLoading(true)
    setError(null)
    try {
      const payload = buildPayload()
      const res = await fetchWithTimeout(`${BACKEND}/api/har/summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error || data.message || `Server error ${res.status}`)
        return
      }
      onSummary(data)
    } catch (err) {
      setError(
        err.name === 'AbortError'
          ? 'The backend took too long to respond (over 60s). Try again.'
          : err.message.includes('fetch')
            ? 'Cannot reach backend — is the server running on port 5000?'
            : err.message,
      )
    } finally {
      setLoading(false)
    }
  }

  const hasSummary = summary != null

  return (
    <div className="nw-summary">
      <div className="nw-summary-head">
        <div className="nw-summary-title">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8"/>
          </svg>
          AI Summary
        </div>
        <div className="nw-summary-actions">
          {hasSummary && (
            <button type="button" className="nw-summary-btn nw-summary-btn--ghost" onClick={() => setCollapsed((c) => !c)}>
              {collapsed ? 'Show' : 'Hide'}
            </button>
          )}
          <button type="button" className="nw-summary-btn" onClick={generate} disabled={loading}>
            {loading ? 'Generating…' : hasSummary ? 'Regenerate' : 'Generate AI summary'}
          </button>
        </div>
      </div>

      {error && (
        <div className="nw-summary-error"><strong>Error:</strong> {error}</div>
      )}

      {loading && !hasSummary && (
        <div className="nw-summary-loading">
          <div className="ai-chat-loading-dots"><span/><span/><span/></div>
          Analyzing the capture…
        </div>
      )}

      {hasSummary && !collapsed && (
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
