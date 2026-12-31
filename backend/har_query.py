"""
har_query.py — On-demand per-instance retrieval over a stored HAR capture.

The HAR chat path (har_analyze.run_har_chat) sends the LLM a COMPACT payload.
The full, uncapped per-instance list is held server-side on the session
(instances_full). This module lets the chat answer instance-level drill-downs —
"list the instances in the udm widget", "which instance had backend time of
50 ms", "show the cache misses over 1 s" — by deterministically parsing the
question into a filter spec, filtering the stored instances, and returning a
compact block that gets injected into that turn's payload as
`on_demand_instances`.

Mirrors query_engine.py (the CSV equivalent) but over the flat HAR instance row
shape produced by buildHarInstances() in src/lib/har/buildHarPayload.js:
    { instance_id, type, sub_type, widget, object, story, cache_hit,
      e2e_ms, backend_ms, cpu_ms, peak_memory_bytes, *_fmt siblings }

No LLM calls happen here — the trigger is keyword/entity parsing (see
parse_har_query). Entity names (widget/object/story/type) are validated against
the values actually present in the capture, so a non-existent name yields no
spec rather than a silent empty match.
"""

import re
import logging

# Reuse the CSV engine's duration grammar so "over 500 ms", "under 2 s",
# ">= 1s" parse identically on both paths (query_engine imports only stdlib, so
# no circular-import risk).
from query_engine import _DUR_UNIT_MS, _DUR_UNIT_ALT, _DUR_MIN_RE, _DUR_MAX_RE

log = logging.getLogger(__name__)

# The three per-instance timings a question can filter on, and the words that
# select each. Default metric is end-to-end (the primary timing).
_METRIC_FIELDS = ("e2e_ms", "backend_ms", "cpu_ms")
_METRIC_KEYWORDS = (
    ("backend_ms", ("backend", "overall runtime", "server time")),
    ("cpu_ms",     ("cpu",)),
    ("e2e_ms",     ("e2e", "end-to-end", "end to end", "total time", "duration", "elapsed")),
)

# Metrics a ranking ("top N by X") can sort on. Superset of the timing metrics
# above plus peak memory, which is a byte count (not a timing) so it only ever
# participates in ranking, never in the ms-based bound/exact filters.
_RANK_METRIC_KEYWORDS = (
    ("peak_memory_bytes", ("memory", "peak memory", "ram", "memory usage")),
    ("backend_ms",        ("backend", "overall runtime", "server time")),
    ("cpu_ms",            ("cpu",)),
    ("e2e_ms",            ("e2e", "end-to-end", "end to end", "total time", "duration",
                           "elapsed", "slowest", "longest", "fastest", "shortest")),
)

# Superlative / ranking intent. Descending words (top/most/highest/…) ask for the
# largest by the chosen metric; ascending words (bottom/least/lowest/…) the
# smallest. Either one, paired with an instance/call word or a recognized entity,
# makes the question a RANKED drill-down (sort server-side, return the real top N
# — the LLM must never rank dozens of instances by eye).
_RANK_DESC_RE = re.compile(
    r"\b(top|highest|most|largest|biggest|greatest|slowest|longest|worst|heaviest)\b", re.IGNORECASE)
_RANK_ASC_RE = re.compile(
    r"\b(bottom|lowest|least|smallest|fastest|shortest|lightest)\b", re.IGNORECASE)
_RANK_N_RE = re.compile(
    r"\b(?:top|bottom|first|last|highest|lowest)\s+(\d{1,3})\b", re.IGNORECASE)
_RANK_N_ALT_RE = re.compile(
    r"\b(\d{1,3})\s+(?:instances?|calls?|queries|query|rows?|requests?)\b", re.IGNORECASE)

# "backend time of 50 ms", "= 50ms", "exactly 2 s", "around 500 ms", "~1s",
# "equals 50 ms", "is 50 ms" → an exact/approx target on the chosen metric.
_DUR_EXACT_RE = re.compile(
    r"(?:of|=|equals?|exactly|precisely|around|about|roughly|approximately|~|is)\s*"
    r"(\d[\d,]*\.?\d*)\s*(" + _DUR_UNIT_ALT + r")\b",
    re.IGNORECASE,
)

# Words that, alongside a recognized entity, signal the user wants the
# individual calls enumerated (not an aggregate).
_CALL_WORDS_RE = re.compile(
    r"\b(instances?|calls?|queries|query|rows?|requests?|hits?|misses|executions?)\b",
    re.IGNORECASE,
)
_INSTANCE_WORD_RE = re.compile(r"\binstances?\b", re.IGNORECASE)

# Hyphenated id-like tokens (e.g. "9abfc233-a503-dd71-5ee1-04744f137b35"). Any
# match is confirmed against the capture's real instance_id set before use, so
# this only needs to be loose enough to capture the candidate token.
_ID_TOKEN_RE = re.compile(r"[0-9A-Za-z]{4,}(?:-[0-9A-Za-z]+){2,}")


def _to_ms(num_str, unit):
    """('50', 'ms') → 50.0 ms. Returns float or None."""
    try:
        value = float(num_str.replace(",", ""))
    except (ValueError, AttributeError):
        return None
    return value * _DUR_UNIT_MS.get((unit or "").lower(), 1)


def _distinct(instances, field):
    """Case-insensitive map: lowercased value → first original value seen."""
    out = {}
    for r in instances:
        v = r.get(field)
        if isinstance(v, str) and v.strip():
            out.setdefault(v.strip().lower(), v.strip())
    return out


def _match_name(question_lc, names_lc):
    """Longest distinct name (whole-word) mentioned in the question, or None.

    `names_lc` maps lowercased name → original. Longest first so "sales by
    region" wins over "sales" when both are real widget names.
    """
    best = None
    for name_lc, original in names_lc.items():
        if re.search(r"(?<!\w)" + re.escape(name_lc) + r"(?!\w)", question_lc):
            if best is None or len(name_lc) > len(best[0]):
                best = (name_lc, original)
    return best[1] if best else None


def _pick_metric(question_lc):
    """Which timing the question's bound/exact value refers to."""
    for field, keywords in _METRIC_KEYWORDS:
        if any(k in question_lc for k in keywords):
            return field
    return "e2e_ms"


def _pick_rank_metric(question_lc):
    """Which field a ranking ('top N by X') sorts on. Defaults to end-to-end."""
    for field, keywords in _RANK_METRIC_KEYWORDS:
        if any(k in question_lc for k in keywords):
            return field
    return "e2e_ms"


def _rank_n(question, default=10):
    """The N in 'top N' / 'N instances', clamped to 1..50, else `default`."""
    m = _RANK_N_RE.search(question) or _RANK_N_ALT_RE.search(question)
    if m:
        try:
            n = int(m.group(1))
            if n > 0:
                return min(n, 50)
        except ValueError:
            pass
    return default


def parse_har_query(question, instances_full):
    """Parse a question into a HAR instance filter spec, or None.

    Returns None when the question is not an instance drill-down, or when it is
    but carries no concrete filter (so we never return the entire capture — the
    compact payload's capped `instances` list already covers "list everything").

    Spec shape (only present keys are set):
        { metric, min_ms, max_ms, exact_ms, tol_ms,
          widget, object, story, type, sub_type, cache_hit, describe }
    """
    if not question or not isinstance(instances_full, list) or not instances_full:
        return None
    q = question.strip()
    q_lc = q.lower()

    spec = {}

    # ── exact instance_id lookup (a UUID-like token that matches a real id) ──
    # Works regardless of capture size / the 200-row narration cap, so
    # "summary for instance <id>" / "its messages" target that exact call.
    id_tokens = [t.lower() for t in _ID_TOKEN_RE.findall(q)]
    if id_tokens:
        token_set = set(id_tokens)
        for r in instances_full:
            iid = r.get("instance_id")
            if isinstance(iid, str) and iid.lower() in token_set:
                spec["instance_id"] = iid
                break

    # ── entity filters (validated against values present in the capture) ──
    widget = _match_name(q_lc, _distinct(instances_full, "widget"))
    obj    = _match_name(q_lc, _distinct(instances_full, "object"))
    story  = _match_name(q_lc, _distinct(instances_full, "story"))
    typ    = _match_name(q_lc, _distinct(instances_full, "type"))
    subt   = _match_name(q_lc, _distinct(instances_full, "sub_type"))
    if widget: spec["widget"] = widget
    if obj:    spec["object"] = obj
    if story:  spec["story"] = story
    if typ:    spec["type"] = typ
    if subt:   spec["sub_type"] = subt

    # ── cache state ──
    cache_filter = False
    if re.search(r"\bcache\s+miss|\bmisses?\b|\bmissed\b", q_lc):
        spec["cache_hit"] = False
        cache_filter = True
    elif re.search(r"\bcache\s+hit|\bhits?\b", q_lc):
        spec["cache_hit"] = True
        cache_filter = True

    # ── timing (min / max / exact) on the chosen metric ──
    metric = _pick_metric(q_lc)
    timing_filter = False
    m_min = _DUR_MIN_RE.search(q)
    m_max = _DUR_MAX_RE.search(q)
    m_exact = _DUR_EXACT_RE.search(q)
    if m_min:
        v = _to_ms(m_min.group(1), m_min.group(2))
        if v is not None:
            spec["min_ms"] = v; timing_filter = True
    if m_max:
        v = _to_ms(m_max.group(1), m_max.group(2))
        if v is not None:
            spec["max_ms"] = v; timing_filter = True
    # An exact target only applies when no explicit bound was given (bounds are
    # the stronger, more specific signal).
    if m_exact and not (m_min or m_max):
        v = _to_ms(m_exact.group(1), m_exact.group(2))
        if v is not None:
            spec["exact_ms"] = v
            # Tolerance: tight for ms-scale targets, relative for larger ones, so
            # "backend time of 50 ms" matches ~50 (rounded ints) without grabbing
            # neighbours, while "around 2 s" allows a sensible window.
            spec["tol_ms"] = max(1.0, round(v * 0.02))
            timing_filter = True
    if timing_filter:
        spec["metric"] = metric

    # ── drill-down intent gate ──
    # Trigger when the user explicitly says "instance(s)"; OR there is a TIMING
    # filter (filtering individual calls by their own timing is inherently a
    # per-instance drill-down); OR a recognized entity is paired with a cache
    # filter or an enumeration word. A bare aggregate question ("what is the
    # cache hit rate?", "what is udm's total backend time?") has none of these
    # and does NOT trigger — the rollups answer it.
    has_entity = bool(widget or obj or story)
    has_instance_word = bool(_INSTANCE_WORD_RE.search(q_lc))
    has_call_word = bool(_CALL_WORDS_RE.search(q_lc))

    # ── ranking / superlative ("top 5 by memory", "which call used the most CPU") ──
    # A ranking must enumerate individual calls, so it only applies alongside an
    # instance/call word or a recognized entity (this keeps aggregate "top
    # widgets" / "top stories" questions on the rollups). When it applies we sort
    # the FULL instance set server-side and return the real top N, so the model
    # never has to rank dozens of numbers by eye (which it does unreliably).
    rank_desc = bool(_RANK_DESC_RE.search(q_lc))
    rank_asc = bool(_RANK_ASC_RE.search(q_lc))
    ranking = (rank_desc or rank_asc) and (has_instance_word or has_call_word or has_entity)
    if ranking:
        spec["rank"] = True
        spec["order_desc"] = not rank_asc  # ascending words → smallest first
        spec["limit"] = _rank_n(q)
        # The ranking metric drives the sort, unless a timing bound already chose
        # one (a bound is the more specific signal).
        if not timing_filter:
            spec["metric"] = _pick_rank_metric(q_lc)

    is_drilldown = (
        "instance_id" in spec
        or has_instance_word
        or timing_filter
        or ranking
        or (has_entity and (cache_filter or has_call_word))
    )
    if not is_drilldown:
        return None

    # Require at least one concrete filter/ranking so we never dump the whole
    # capture unordered.
    concrete = any(k in spec for k in (
        "instance_id", "widget", "object", "story", "type", "sub_type",
        "cache_hit", "min_ms", "max_ms", "exact_ms", "rank",
    ))
    if not concrete:
        return None

    spec["describe"] = _describe(spec)
    return spec


def _describe(spec):
    """Human-readable echo of the filter spec for the injected block."""
    parts = []
    if spec.get("instance_id"): parts.append(f"instance_id = {spec['instance_id']}")
    if spec.get("widget"):   parts.append(f"widget = {spec['widget']}")
    if spec.get("object"):   parts.append(f"object = {spec['object']}")
    if spec.get("story"):    parts.append(f"story = {spec['story']}")
    if spec.get("type"):     parts.append(f"type = {spec['type']}")
    if spec.get("sub_type"): parts.append(f"sub_type = {spec['sub_type']}")
    if "cache_hit" in spec:
        parts.append("cache = hit" if spec["cache_hit"] else "cache = miss")
    metric = spec.get("metric", "e2e_ms")
    if "exact_ms" in spec:
        parts.append(f"{metric} ≈ {int(spec['exact_ms'])} ms (±{int(spec['tol_ms'])} ms)")
    if "min_ms" in spec:
        parts.append(f"{metric} ≥ {int(spec['min_ms'])} ms")
    if "max_ms" in spec:
        parts.append(f"{metric} ≤ {int(spec['max_ms'])} ms")
    if spec.get("rank"):
        order_word = "bottom" if spec.get("order_desc") is False else "top"
        parts.append(f"{order_word} {spec.get('limit', 10)} by {metric}")
    return "; ".join(parts) if parts else "all instances"


def filter_instances(instances_full, spec):
    """Apply a spec (AND over all present filters). Returns matched rows sorted
    by the spec's metric (or e2e) — descending by default, ascending when the
    ranking asked for the smallest. Missing metric values sort to the bottom."""
    if not spec or not isinstance(instances_full, list):
        return []
    metric = spec.get("metric", "e2e_ms")
    reverse = spec.get("order_desc", True)

    def _eq(row, field, want):
        v = row.get(field)
        return isinstance(v, str) and v.strip().lower() == want.strip().lower()

    out = []
    for r in instances_full:
        if not isinstance(r, dict):
            continue
        if spec.get("instance_id") and not _eq(r, "instance_id", spec["instance_id"]): continue
        if spec.get("widget")   and not _eq(r, "widget", spec["widget"]):     continue
        if spec.get("object")   and not _eq(r, "object", spec["object"]):     continue
        if spec.get("story")    and not _eq(r, "story", spec["story"]):       continue
        if spec.get("type")     and not _eq(r, "type", spec["type"]):         continue
        if spec.get("sub_type") and not _eq(r, "sub_type", spec["sub_type"]): continue
        if "cache_hit" in spec and r.get("cache_hit") is not spec["cache_hit"]:
            continue
        mv = r.get(metric)
        if "min_ms" in spec and not (isinstance(mv, (int, float)) and mv >= spec["min_ms"]):
            continue
        if "max_ms" in spec and not (isinstance(mv, (int, float)) and mv <= spec["max_ms"]):
            continue
        if "exact_ms" in spec:
            if not (isinstance(mv, (int, float)) and abs(mv - spec["exact_ms"]) <= spec["tol_ms"]):
                continue
        out.append(r)

    def _sort_key(r):
        v = r.get(metric)
        if isinstance(v, (int, float)):
            return v
        # Unknown metric value always sorts last, in either direction.
        return float("-inf") if reverse else float("inf")

    out.sort(key=_sort_key, reverse=reverse)
    return out


def retrieve(question, instances_full, cap=50):
    """Parse → filter → compact block for injection, or None when not applicable.

    Returns None when the question is not an instance drill-down. When it IS,
    always returns a block (even with 0 matches) so the model can state "none
    matched" accurately instead of declining or guessing.

    Block shape:
        { query, metric, total_matched, returned, truncated, note, rows }
    Rows are passed through verbatim, preserving their `_fmt` siblings.
    """
    spec = parse_har_query(question, instances_full)
    if not spec:
        return None
    # A ranking ("top N") caps the returned rows to N; otherwise the default cap.
    effective_cap = spec.get("limit", cap)
    matched = filter_instances(instances_full, spec)
    returned = matched[:effective_cap]
    truncated = len(matched) > len(returned)
    metric = spec.get("metric", "e2e_ms")
    order_word = "lowest" if spec.get("order_desc") is False else "highest"
    if not matched:
        note = f"No instances in the capture matched this filter ({spec['describe']})."
    elif truncated:
        note = (f"{len(matched)} instances matched; the {len(returned)} {order_word} by "
                f"{metric} are listed (already sorted — rank them in this order).")
    else:
        note = f"All {len(matched)} matching instances are listed."
    return {
        "query": spec["describe"],
        "metric": metric,
        "total_matched": len(matched),
        "returned": len(returned),
        "truncated": truncated,
        "note": note,
        "rows": returned,
    }
