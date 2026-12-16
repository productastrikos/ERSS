def func(work, rule_id):
    """ERSS · Demand anomaly — the detect step of Studio rule R-ERSS-DEM-001.

    ERSS's anomaly method (server/engines/anomaly.js, ewma-robust-z-v1), unchanged, run on
    the calls per hour Studio holds for each ERSS zone over the use case's 7-day window:

      - the series is the hours that had calls (as ERSS's v_zone_hourly), oldest first;
      - baseline = every hour but the last two; centre = its median; spread = 1.4826 × MAD;
      - each hour is smoothed with an EWMA (alpha 0.3) and scored z = (smoothed − median) / spread;
      - the zone fires when the last two hours are both beyond |z| > 3 (sustained).

    `work` = {"assets": [{"id", "name"}], "readings": [{"asset_id", "timestamp", "key", "value"}]}.
    Returns one {"asset_id", "fired", "stats"} per zone; Studio's rule turns a firing into the
    insight and advisory and runs the rule's actions.
    """
    MIN_POINTS = 8
    ALPHA = 0.3
    Z_THRESHOLD = 3.0
    KEY = "ERSS_Calls"

    def median(values):
        s = sorted(values)
        n = len(s)
        mid = n // 2
        return s[mid] if n % 2 else (s[mid - 1] + s[mid]) / 2.0

    series = {}
    for r in work.get("readings", []):
        if r.get("key") != KEY or r.get("value") is None:
            continue
        v = float(r["value"])
        if v <= 0:
            continue  # ERSS's series has only the hours that had calls
        series.setdefault(r["asset_id"], []).append((str(r["timestamp"]), v))

    findings = []
    for asset in work.get("assets", []):
        aid = asset["id"]
        points = sorted(series.get(aid, []))
        values = [v for _, v in points]
        if len(values) < MIN_POINTS:
            findings.append({"asset_id": aid, "fired": False,
                             "stats": {"total": len(values), "reason": "insufficient data"}})
            continue

        baseline = values[:-2] or values
        med = median(baseline)
        spread = 1.4826 * median([abs(v - med) for v in baseline]) or 1.0

        smoothed, prev = [], None
        for v in values:
            prev = v if prev is None else ALPHA * v + (1 - ALPHA) * prev
            smoothed.append(prev)
        z = [(s - med) / spread for s in smoothed]

        latest, prior = z[-1], z[-2]
        sustained = abs(latest) > Z_THRESHOLD and abs(prior) > Z_THRESHOLD
        breaches = sum(1 for x in z if abs(x) > Z_THRESHOLD)
        findings.append({
            "asset_id": aid,
            "fired": bool(sustained),
            "stats": {
                "method": "ewma-robust-z-v1",
                "total": len(values),
                "breaches": breaches,
                "breach_pct": round(100.0 * breaches / len(values), 2),
                "current_value": values[-1],
                "peak": max(values),
                "median": round(med, 2),
                "spread": round(spread, 2),
                "latest_z": round(latest, 2),
                "prior_z": round(prior, 2),
                "direction": "rising" if latest > 0 else "falling",
                "magnitude": "alert" if abs(latest) > 5 else "warning",
                "first_breach": points[-2][0] if sustained else None,
                "last_breach": points[-1][0] if sustained else None,
            },
        })
    return findings

findings = func(work, rule_id)
