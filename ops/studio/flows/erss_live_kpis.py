def func(erss_url, read_key, push_key):
    """
    ERSS · Live KPIs — today's response figures for the ERSS console, computed in Astrikos Studio.

    Every minute (the flow's schedule):
      1. reads today's incidents from ERSS's incident feed (GET /api/studio/incidents, read key),
      2. computes the figures the console's KPI strip shows, by ERSS's own definitions
         (server/repos/incidents.js kpisBetween): calls, responded, median and 90th-percentile
         response, % within target, median acknowledge, mean turnout, median VRT, and the
         median response for each hour of the day,
      3. posts them to ERSS (POST /api/studio/results, push key) as one result:
         type 'kpi.value', key 'live:today', valid for three minutes.

    ERSS shows them while they are fresh and computes its own when they are not
    (server/services/analyticsSource.js). Percentiles are interpolated the way PostgreSQL's
    percentile_cont is, so the two agree to the second. Standard library only.

    Returns a short summary: what was computed and ERSS's answer.
    """
    import json
    import urllib.parse
    import urllib.request
    from datetime import datetime, timedelta, timezone

    gst = timezone(timedelta(hours=4))
    base = str(erss_url).rstrip("/")
    now = datetime.now(timezone.utc)
    midnight = now.astimezone(gst).replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)

    def iso(d):
        return d.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (d.microsecond // 1000)

    def when(s):
        return datetime.fromisoformat(s.replace("Z", "+00:00")) if s else None

    def call(method, path, body=None, headers=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(base + path, data=data, method=method, headers=dict(headers or {}))
        # Named: the ERSS server is behind Cloudflare, which refuses Python's default agent (403).
        req.add_header("User-Agent", "ERSS-Studio-Flow/1.0 (Astrikos Studio)")
        req.add_header("Accept", "application/json")
        if data is not None:
            req.add_header("Content-Type", "application/json")
        with urllib.request.urlopen(req, timeout=30) as res:
            return json.loads(res.read().decode("utf-8") or "null")

    # 1. Today's incidents. The feed pages by change time; anything reported today changed today.
    rows = {}
    since = iso(midnight)
    for _ in range(50):
        page = call("GET", "/api/studio/incidents?" + urllib.parse.urlencode({"since": since, "limit": 5000}),
                    headers={"X-Studio-Key": read_key})
        for r in page.get("data", []):
            rows[r["ref"]] = r
        if not page.get("more"):
            break
        since = page["next_since"]
    today = [r for r in rows.values() if midnight <= when(r["reported_at"]) <= now]

    # 2. The figures.
    def pct(values, p):
        v = sorted(x for x in values if x is not None)
        if not v:
            return None
        pos = p * (len(v) - 1)
        lo = int(pos)
        hi = min(lo + 1, len(v) - 1)
        return v[lo] + (v[hi] - v[lo]) * (pos - lo)

    def mean(values):
        v = [x for x in values if x is not None]
        return sum(v) / len(v) if v else None

    def rnd(x):
        return None if x is None else int(round(x))

    response = [r["response_sec"] for r in today]
    judged = [r["within_target"] for r in today if r.get("within_target") is not None]
    vrt = [r.get("vrt_sec") for r in today if r.get("vrt_sec") is not None]

    by_hour = {}
    for r in today:
        if r["response_sec"] is None:
            continue
        h = when(r["reported_at"]).astimezone(gst).hour
        by_hour.setdefault(h, []).append(r["response_sec"])

    payload = {
        "window": {"from": iso(midnight), "to": iso(now)},
        "calls": len(today),
        "responded": sum(1 for x in response if x is not None),
        "responseP50Sec": rnd(pct(response, 0.5)),
        "responseP90Sec": rnd(pct(response, 0.9)),
        "withinTargetPct": None if not judged else round(100.0 * sum(1 for x in judged if x) / len(judged), 1),
        "acknowledgeP50Sec": rnd(pct([r["acknowledge_sec"] for r in today], 0.5)),
        "turnoutMeanSec": rnd(mean([r["turnout_sec"] for r in today])),
        "vrtP50Sec": rnd(pct(vrt, 0.5)),
        "vrtSamples": len(vrt),
        "trend": [{"hour": h, "p50Sec": rnd(pct(v, 0.5)), "n": len(v)} for h, v in sorted(by_hour.items())],
        "definitions": "server/repos/incidents.js kpisBetween; percentiles interpolated as percentile_cont",
    }

    # 3. Back to ERSS.
    envelope = {
        "type": "kpi.value",
        "key": "live:today",
        "computed_at": iso(now),
        "valid_until": iso(now + timedelta(minutes=3)),
        "source": {"kind": "flow", "name": "ERSS · Live KPIs", "flow": "flows/erss/ERSS · Live KPIs"},
        "payload": payload,
    }
    answer = call("POST", "/api/studio/results", envelope, headers={"X-Studio-Push-Key": push_key})
    return {"calls": payload["calls"], "responseP50Sec": payload["responseP50Sec"], "erss": answer}

result = func(erss_url, read_key, push_key)
