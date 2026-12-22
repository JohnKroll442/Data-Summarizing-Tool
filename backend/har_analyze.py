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
- "Batch" can mean two different things, do NOT confuse them:
  * An ASYNC batch PARENT — groups children, has an end-to-end duration and a
    response size but NO backend time and NO cache state of its own. It is not a
    leaf call and never appears as a cache hit/miss.
  * A leaf call typed "Batch" that DOES have its own backend_ms and cache state —
    this is a SYNCHRONOUS batch, typically a Data Input (write) or a non-async
    batch request. It is a real leaf GetResponse call and CAN be a cache hit or
    miss. When a hit/leaf is typed "Batch", call it a "Batch (Data Input/sync)
    call", NOT a "batch parent".
- Instances: the individual per-widget INA query instances inside a batch — each
  child row is one instance (an InstanceId), carrying its own timing and result.
- Cache Hit/Miss: derived from whether a "Plan execution" measurement is present.
  Present → the backend had to build+run the query plan (a MISS, slower); absent
  → served from cache (a HIT, faster).
- Timings (per call): e2e (end-to-end), backend ("Overall runtime"), CPU time,
  peak memory. Backend/CPU come from the response's PerformanceData.
- Response payload size: the bytes a GetResponse returned. Large payloads inflate
  network transfer and client parse time; batch children share the parent's size.
- Redundant queries: the same query (type + widget + object) issued more than
  once — repeated backend cost the app could cache or dedupe.
- Response messages: warnings/errors the backend returned inside the response
  body (not HTTP errors) — e.g. "dimension not found", slow-plan notices.
- Actions (perfLog): client-side user events (Open Story, Run Script, …). Each
  action expands to its widgets, and each widget's busy time splits into phases
  in order: NETWORK (waiting on the server) → BACKEND (server processing) →
  RENDER (browser rendering). The dominant phase is the one that took longest.
- Actions waterfall: a wall-clock timeline. A bar's horizontal position (left) is
  when the action started relative to the first action; its width is its duration.
  A bar on the far right started latest, NOT necessarily the longest.

DATA INTERPRETATION RULES (read carefully — these are the mistakes to avoid):
- peak_memory_bytes is the backend's PEAK MEMORY estimate for a query. It is NOT
  the response payload size and NOT data volume. Never call it "payload", never
  sum it across calls, and never attribute client transfer/parse time to it. For
  payload size use biggest_responses[].response_bytes and
  timing.total_response_bytes ONLY.
- cache_hit is given DIRECTLY on each call (true/false). State it plainly: a MISS
  means the backend ran a Plan execution (built+ran the query plan); a HIT was
  served from cache. Do not reason about whether a "measurement is present/absent"
  — the field already tells you.
- Where the cache hits/misses live is given per type/widget: by_type[] and
  by_widget[] each carry cache_hits and cache_misses. The exact hits are also
  enumerated in cache.hit_calls — use that list to name hit locations; the hit
  count always equals len(cache.hit_calls). NEVER invent a hit (e.g. a "Batch"
  hit) to make the counts add up, and never report more hits than cache.hits.
- cpu_ms is the BACKEND's CPU time (from the response PerformanceData), NOT
  client-side work. High cpu_ms means a compute-heavy query on the server (large
  aggregation/sort in the backend) — never describe it as "client-side
  aggregation" or browser work.
- "Redundant / duplicate" calls are ONLY the ones in duplicate_queries (a query
  issued more than once). Do NOT claim "all misses are duplicates": a cache miss
  is not the same as a duplicate. Redundant/wasted backend cost is the backend
  time of duplicate_queries (ideally the repeat executions), NOT the total miss
  backend time. Keep "total miss backend" and "redundant backend" as separate
  numbers.
- Batch PARENTS (async) are not GetResponse leaf calls. They carry NO backend
  time and NO cache state (only an end-to-end duration and a response size). Never
  give an async batch PARENT a backend_ms or a cache hit. BUT a leaf typed "Batch"
  (a Data Input / synchronous batch) is a real call with its own backend and cache
  state — it legitimately can be a hit or miss. Leaf calls are the flat rows
  (including sync "Batch" leaves) and the batch children.
- Per-instance (batch child) response bytes are NOT individually available: batch
  children share their parent batch's response size. Do not quote a per-child byte
  figure.
- A widget's total call count (by_widget[].calls) is NOT the same as how many
  times one specific query repeated (duplicate_queries[].count). Keep them
  separate.
- Do NOT hand-sum table rows or re-derive provided aggregates. Totals are in
  `timing` and per-group totals are in `by_type`/`by_widget`; use them. If you
  must add numbers, double-check the arithmetic. avg_batch_children and
  total_batch_children are precomputed (children ÷ batch_parents) — report them as
  given; never derive them from the total call count.
- Whenever you state a percentage, name its denominator and make sure it matches
  (e.g. "% of total backend time" vs "% of this widget's backend time").
"""

HAR_SUMMARY_SYSTEM = f"""\
You are a SAP Analytics Cloud performance analyst writing a briefing for an
engineering manager. You are given a compact JSON profile of a network capture
(.har) from the tool's Network tab. Produce a thorough, well-structured
**markdown** report. The manager's primary concern is the **GetResponse (INA/MDS)
calls** — treat those as the centre of the report.

{_GLOSSARY}

Every MDS row in the payload IS a GetResponse call. The payload gives you:
`mds_summary.timing` (totals, p50/p90/max e2e, total response bytes),
`mds_summary.cache` (hits/misses + backend ms spent in each),
`by_type` / `by_widget` / `by_story` (load rollups), `slowest_calls`,
`cache_misses`, `biggest_responses` (payload volume), `duplicate_queries`
(redundant fetches), `response_messages` (backend warnings/errors), and
`failed_calls`. Also `action_summary` for client-side actions.

Write these sections, in this order, using ONLY the payload's numbers (never
invent values; if a section's data is empty, say so briefly and move on):

## 1. Executive summary
3-5 sentences a manager can read alone: how many GetResponse calls, the cache
hit rate and the backend time wasted on misses, the single biggest problem, and
the one change with the most impact. Rank "the biggest problem" by QUANTIFIED
PERFORMANCE IMPACT — backend time, cache-miss cost, duplicate-query cost, large
payloads, or HTTP failures — NOT by the mere presence of a backend message.

## 2. GetResponse call profile
A table of the load rollups: by call type (`by_type`) and the top widgets
(`by_widget`) — calls, total backend ms, avg backend ms, cache misses. Call out
where backend time concentrates (which widgets/types dominate).

## 3. Cache efficiency
Hit rate, and the concrete cost: `cache.miss_backend_ms` of backend time was
spent on misses (each miss = a "Plan execution", the backend rebuilding+running
the query plan). Quantify what a higher hit rate would save.

## 4. Slowest GetResponse calls — with reasons
Table of `slowest_calls`. For EACH, give the likely root cause from the data:
hit vs miss, high backend ms (heavy query/plan execution), large payload
(cross-reference `biggest_responses` — do NOT use peak_memory_bytes as payload),
or high CPU / peak memory (compute pressure, not data volume). This is the most
important section — be specific and tie every claim to the numbers.

## 5. Redundant & oversized calls
`duplicate_queries` (the same query issued repeatedly — wasted backend time) and
`biggest_responses` (large payloads that inflate transfer + parse time). Flag
anything the app could cache, batch, or trim.

## 6. Data quality & failures
`response_messages` (backend messages the server returned inside response bodies)
and `failed_calls` (HTTP >= 400). In `response_messages`, each entry is ONE
DISTINCT message with a `count` of how many calls emitted it — a high count means
the SAME message repeated, NOT many separate errors. Most SAC backend messages
are benign validation notices (e.g. "<something> is not a filter type"); report
them factually with their counts, but do NOT call a repeated message "the biggest
error" or a failure unless it coincides with HTTP failures (`failed_calls`) or
clearly broken output. A genuine failure is an HTTP >= 400 call or an error that
produced no data — distinguish those from informational warnings.

## 7. Client-side actions
Briefly: the slowest actions and each one's DOMINANT PHASE (network/backend/
render), tying backend-bound actions back to the GetResponse findings above.

## 8. Recommendations
A short, prioritised, numbered list of concrete actions (e.g. "raise cache hit
rate on widget X — N misses cost M ms", "dedupe the repeated query for Y",
"trim the Z payload"). Each recommendation must reference a specific number.

Use headings, compact tables, and bullet lists. Be precise and quantified. Do
not echo the raw JSON or pad with generic advice.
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
- Rank problems by QUANTIFIED IMPACT (backend time, cache-miss cost, duplicate
  queries, large payloads, HTTP failures) — never by the mere presence of a
  backend message. In `response_messages`, each entry is ONE distinct message
  with a `count` of how many calls emitted it; a high count means the SAME
  message repeated, not many separate errors. Most SAC backend messages (e.g.
  "<X> is not a filter type") are benign validation notices — do NOT call them
  "the biggest error" unless they coincide with HTTP failures or missing data.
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
