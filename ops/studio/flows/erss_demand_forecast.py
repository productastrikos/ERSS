def func(erss_url, read_key, push_key):
    """
    ERSS · Demand forecast — calls per community per hour, computed in Astrikos Studio.

    Every hour (the flow's schedule):
      1. reads per-community hourly call counts from ERSS (GET /api/studio/demand-history),
         with the model's settings and the hours the run covers,
      2. runs the seasonal Poisson model (server/engines/demand.js, seasonal-poisson-ewma-v1):
         for every community and hour, from 30 days back (a true backtest) to 14 days ahead,
         the exponentially weighted mean of the same hour on the same weekday in the 26 weeks
         before it (12-week half-life), with the Poisson 80% interval around it,
      3. posts one result per community (type 'forecast', key 'community:<ref>:hourly-demand')
         in batches, then a marker (key 'communities:hourly-demand') that says the run is
         complete — ERSS judges freshness by the marker.

    ERSS writes the rows into demand_forecast, marked computed_by = 'studio', and stops running
    its own copy while the marker is fresh (server/services/demandForecast.js). Standard library.
    """
    import json
    import math
    import urllib.request
    from datetime import datetime, timedelta, timezone

    base = str(erss_url).rstrip("/")

    def call(method, path, body=None, headers=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(base + path, data=data, method=method, headers=dict(headers or {}))
        # Named: the ERSS server is behind Cloudflare, which refuses Python's default agent (403).
        req.add_header("User-Agent", "ERSS-Studio-Flow/1.0 (Astrikos Studio)")
        req.add_header("Accept", "application/json")
        if data is not None:
            req.add_header("Content-Type", "application/json")
        with urllib.request.urlopen(req, timeout=120) as res:
            return json.loads(res.read().decode("utf-8") or "null")

    def iso_hour(h):
        return datetime.fromtimestamp(h * 3600, tz=timezone.utc).strftime("%Y-%m-%dT%H:00:00.000Z")

    # 1. The history.
    hist = call("GET", "/api/studio/demand-history", headers={"X-Studio-Key": read_key})
    week = 168
    hour_now = int(hist["hourNow"])
    observed_to = int(hist["observedTo"])
    first = hour_now - int(hist["backtestDays"]) * 24
    last = hour_now + int(hist["aheadDays"]) * 24
    lookback = int(hist["lookbackWeeks"])
    half_life = float(hist["halfLifeWeeks"])
    lo_p = round((1 - float(hist["intervalP"])) / 2, 10)
    hi_p = round(1 - lo_p, 10)

    counts = {}
    for ci, h, n in hist["counts"]:
        counts.setdefault(ci, {})[int(h)] = int(n)

    # 2. The model — engines/demand.js, line for line.
    def ewma(weekly):
        w_sum = 0.0
        wn_sum = 0.0
        for weeks_ago, count in weekly:
            w = 0.5 ** (weeks_ago / half_life)
            w_sum += w
            wn_sum += w * count
        return wn_sum / w_sum if w_sum > 0 else None

    def poisson_quantile(lam, p):
        if not lam > 0:
            return 0
        max_k = max(20, int(math.ceil(lam + 10 * math.sqrt(lam) + 10)))
        pmf = math.exp(-lam)
        acc = pmf
        if acc >= p:
            return 0
        for k in range(1, max_k + 1):
            pmf = pmf * (lam / k)
            acc += pmf
            if acc >= p:
                return k
        return max_k

    results = []
    rows = 0
    scored = 0
    for ci, ref in enumerate(hist["communities"]):
        hours = counts.get(ci, {})
        if sum(hours.values()) < int(hist["minCalls"]):
            continue
        predicted, lower, upper, actual = [], [], [], []
        for b in range(first, last):
            weekly = []
            for k in range(1, lookback + 1):
                t = b - k * week
                if t >= observed_to:
                    continue
                weekly.append((len(weekly), hours.get(t, 0)))
            lam = ewma(weekly)
            if lam is None:
                predicted.append(None); lower.append(None); upper.append(None); actual.append(None)
                continue
            predicted.append(round(lam, 3))
            lower.append(poisson_quantile(lam, lo_p))
            upper.append(poisson_quantile(lam, hi_p))
            if b + 1 <= observed_to:
                actual.append(hours.get(b, 0))
                scored += 1
            else:
                actual.append(None)
            rows += 1
        results.append({"zone": ref, "predicted": predicted, "lower80": lower, "upper80": upper, "actual": actual})

    # 3. Back to ERSS: the communities in batches, then the marker.
    now = datetime.now(timezone.utc)
    stamp = now.strftime("%Y-%m-%dT%H:%M:%S.000Z")
    source = {"kind": "flow", "name": "ERSS · Demand forecast", "flow": "flows/erss/ERSS · Demand forecast", "model": hist["model"]}
    envelopes = [{
        "type": "forecast", "key": "community:%s:hourly-demand" % r["zone"], "computed_at": stamp,
        "source": source,
        "payload": dict(r, start=iso_hour(first), model=hist["model"]),
    } for r in results]
    pushed = 0
    for i in range(0, len(envelopes), 40):
        answer = call("POST", "/api/studio/results", envelopes[i:i + 40], headers={"X-Studio-Push-Key": push_key})
        pushed += int(answer.get("received", 0))
    marker = {
        "type": "forecast", "key": "communities:hourly-demand", "computed_at": stamp,
        "valid_until": (now + timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        "source": source,
        "payload": {"communities": len(results), "rows": rows, "scored": scored,
                    "from": iso_hour(first), "to": iso_hour(last), "model": hist["model"]},
    }
    call("POST", "/api/studio/results", marker, headers={"X-Studio-Push-Key": push_key})
    return {"communities": len(results), "rows": rows, "pushed": pushed}

result = func(erss_url, read_key, push_key)
