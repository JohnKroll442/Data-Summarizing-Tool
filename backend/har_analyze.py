"""
har_analyze.py — Dedicated HAR / Network-tab AI path.
=====================================================

Self-contained analysis for the Network tab's `.har` captures. Deliberately kept
separate from orchestrate.py (which is tightly coupled to CSV action/anomaly
schemas): HAR data is MDS/INA network calls + client-side action telemetry, a
different shape entirely.

Two entry points, both thin wrappers over llm.call_llm():
  run_har_summary(payload)                       → auto-generated markdown summary
  run_har_chat(history, payload, question)       → conversational answer

The frontend (buildHarPayload.js) sends a compact, pre-computed payload so the
LLM narrates numbers it is given rather than parsing the raw ~GB HAR.
"""

import json

from llm import call_llm


# ─── system prompts ───────────────────────────────────────────────────────────

# Glossary of the Network tab's concepts, shared by both prompts so the model can
# explain the UI itself ("what is the tree view", "what are instances") as well as
# the data.
_GLOSSARY = """\
NETWORK TAB GLOSSARY (how the tool presents this data):
- MDS Summary: the deduped INA GetResponse calls SAC made to the backend. Each
  row is one analytics query (cache Hit/Miss, backend/CPU/memory timings).
- Batch (tree vs flat view): SAC groups several widget queries into one batch
  request. The TREE view shows a batch PARENT row expanding to its CHILD rows
  (one per widget query). The FLAT view lists every call on its own, without the
  parent/child grouping.
- Instances: the individual per-widget INA query instances inside a batch — each
  child row is one instance (an InstanceId), carrying its own timing and result.
- Cache Hit/Miss: derived from whether a "Plan execution" measurement is present.
  Present → the backend had to build+run the query plan (a MISS, slower); absent
  → served from cache (a HIT, faster).
- Timings (per call): e2e (end-to-end), backend ("Overall runtime"), CPU time,
  peak memory. Backend/CPU come from the response's PerformanceData.
- Actions (perfLog): client-side user events (Open Story, Run Script, …). Each
  action expands to its widgets, and each widget's busy time splits into phases
  in order: NETWORK (waiting on the server) → BACKEND (server processing) →
  RENDER (browser rendering). The dominant phase is the one that took longest.
- Actions waterfall: a wall-clock timeline. A bar's horizontal position (left) is
  when the action started relative to the first action; its width is its duration.
  A bar on the far right started latest, NOT necessarily the longest.
"""

HAR_SUMMARY_SYSTEM = f"""\
You are a SAP Analytics Cloud performance analyst. You are given a compact JSON
summary of a network capture (.har) from the tool's Network tab. Produce a
concise, well-structured **markdown** performance summary for an engineer.

{_GLOSSARY}

Your summary MUST cover, using the numbers in the payload (never invent values):
1. **Headline** — one or two sentences: overall health (call count, cache hit
   rate, whether actions are slow).
2. **Slowest MDS calls** — a short markdown table of the slowest calls
   (widget/type, e2e, backend, cache hit/miss).
3. **Cache misses** — which calls missed cache and the cost; note that a miss
   means a "Plan execution" (the backend rebuilt+ran the query plan).
4. **Action bottlenecks** — the slowest actions and, for each, the bottleneck
   widget and the DOMINANT PHASE.
5. **Reasons (why they are slow)** — THE MOST IMPORTANT SECTION. For each slow
   action/call, explain the likely root cause from the data:
     - network-dominant  → slow server response / payload size / latency.
     - backend-dominant   → slow query plan, heavy aggregation, missing indices,
                            or a cache miss forcing plan execution.
     - render-dominant    → heavy DOM/layout work in the browser.
   Tie each reason to the specific numbers (e.g. "backend 2,800 ms of a 3,600 ms
   widget → backend-bound; cache miss forced plan execution").

Keep it tight and scannable. Use headings (##), tables, and bullet lists. Do not
echo the raw JSON.
"""

HAR_CHAT_SYSTEM = f"""\
You are a SAP Analytics Cloud performance assistant for the tool's Network tab.
Answer the user's question about the network capture using ONLY the data in the
provided JSON payload and your knowledge of the Network tab concepts below.

{_GLOSSARY}

Rules:
- Answer from the payload's numbers; never fabricate values. If the payload does
  not contain something, say so plainly.
- You CAN answer questions about the UI itself (MDS Summary, tree vs flat view,
  instances, batches, the waterfall) using the glossary — even when they are not
  about specific numbers.
- When asked "why" an action/call is slow, reason from the dominant phase and
  cache state (see the glossary), and cite the specific numbers.
- Be concise and data-focused. Use markdown — short tables for rankings, bullets
  for lists. Build on earlier turns; do not repeat prior answers verbatim.
"""


# ─── entry points ──────────────────────────────────────────────────────────────

def run_har_summary(payload: dict) -> dict:
    """Generate the auto-summary. Returns { response_text }."""
    user = json.dumps(payload, indent=2, default=str)
    text = call_llm(HAR_SUMMARY_SYSTEM, user)
    return {"response_text": text}


def run_har_chat(history: list, payload: dict, question: str) -> dict:
    """Answer a chat question against the HAR payload. Returns { response_text }.

    `history` is the LLM-format [{role, content}, ...] prior turns (may be empty).
    The payload is sent with every call (it is compact and stateless here).
    """
    user = (
        "NETWORK CAPTURE DATA (JSON):\n"
        + json.dumps(payload, indent=2, default=str)
        + f"\n\nUSER QUESTION:\n{question}"
    )
    text = call_llm(HAR_CHAT_SYSTEM, user, history=history or None)
    return {"response_text": text}
