import json
import math
import urllib.request
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP, ROUND_HALF_DOWN


def func(erss_url, read_key, push_key):
    """ERSS · Advisories — the three ERSS advisory detectors that need incident- and
    fleet-level data rather than per-asset readings, run in Astrikos Studio:

      equity    distance-controlled-p90-v1   server/engines/equity.js
      coverage  coverage-gap-v1              server/engines/coverage.js (mexclp-greedy-v1)
      preempt   measured-preempt-impact-v1   server/engines/preempt.js

    Line-for-line ports of ERSS's engines and of the advisory decisions in
    server/engines/advisory.js. Reads the inputs from the ERSS adapter
    (GET /api/studio/advisory-inputs, read key) and posts the findings back as one result
    (type 'advisory', key 'erss:advisories', push key). An empty list is a real answer:
    Studio looked and found nothing, so ERSS does not run these detectors itself.
    Standard library only.
    """
    base = erss_url.rstrip("/") + "/api/studio"
    agent = "ERSS-Studio-Flow/1.0 (Astrikos Studio)"

    def call(method, path, key_header, key, body=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(base + path, data=data, method=method)
        # Named: the ERSS server is behind Cloudflare, which refuses Python's default agent (403).
        req.add_header("User-Agent", agent)
        req.add_header("Accept", "application/json")
        req.add_header(key_header, key)
        if data is not None:
            req.add_header("Content-Type", "application/json")
        with urllib.request.urlopen(req, timeout=60) as res:
            return json.loads(res.read().decode("utf-8"))

    # ── JavaScript's number formatting, so titles and figures match ERSS exactly ──
    def fixed(x, d):
        """Number.prototype.toFixed: the exact value, ties to the larger integer."""
        q = Decimal(1).scaleb(-d)
        v = Decimal(x)
        if v >= 0:
            return str(v.quantize(q, rounding=ROUND_HALF_UP))
        return str(-((-v).quantize(q, rounding=ROUND_HALF_DOWN)))

    def num(x, d):
        return float(fixed(x, d))  # +x.toFixed(d)

    def js_round(x):
        return int(math.floor(x + 0.5))  # Math.round

    def now_iso():
        return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

    def insufficient(method, window, inputs, minimum, actual):
        return {"value": None, "unit": None, "confidence": None, "window": window,
                "inputs": inputs or [{"source": "n/a", "rows": actual}], "factors": [], "method": method,
                "caveats": ["sample of %s below the minimum of %s" % (actual, minimum)],
                "meta": {"insufficient": True, "minimum": minimum, "actual": actual}, "computedAt": now_iso()}

    def result(value, unit, confidence, window, inputs, factors, method, caveats, meta):
        return {"value": value, "unit": unit, "confidence": confidence, "window": window, "inputs": inputs,
                "factors": factors, "method": method, "caveats": caveats, "meta": meta, "computedAt": now_iso()}

    def confidence_from_sample(n, reference=100):
        if not n or n <= 0:
            return None
        return max(0.05, min(0.98, n / (n + reference * 0.3)))

    # ── equity — distance-controlled-p90-v1 ──────────────────────────────────────
    def assess_equity(zones, emirate_p90, window):
        method = "distance-controlled-p90-v1"
        usable = [z for z in (zones or []) if (z.get("sampleN") or 0) >= 30
                  and isinstance(z.get("distanceToStationM"), (int, float)) and math.isfinite(z["distanceToStationM"])]
        if len(usable) < 5 or not isinstance(emirate_p90, (int, float)) or not math.isfinite(emirate_p90):
            return insufficient(method, window, [{"source": "v_zone_daily", "rows": len(zones or [])}], 5, len(usable))
        pts = [(z["distanceToStationM"], z["p90ResponseSec"]) for z in usable]
        n = len(pts)
        mx = sum(p[0] for p in pts) / n
        my = sum(p[1] for p in pts) / n
        num_, den = 0.0, 0.0
        for x, y in pts:
            num_ += (x - mx) * (y - my)
            den += (x - mx) ** 2
        b = 0 if den == 0 else num_ / den
        a = my - b * mx
        rows = []
        for z in usable:
            expected = a + b * z["distanceToStationM"]
            residual = z["p90ResponseSec"] - expected
            excess = 100 * (z["p90ResponseSec"] - emirate_p90) / emirate_p90
            flagged = excess > 20 and residual > 60
            rows.append({
                "zoneRef": z["zoneRef"], "zoneName": z["zoneName"],
                "p90ResponseSec": z["p90ResponseSec"], "distanceToStationM": z["distanceToStationM"],
                "expectedP90Sec": num(expected, 1), "residualSec": num(residual, 1),
                "excessOverEmiratePct": num(excess, 1), "sampleN": z["sampleN"], "flagged": flagged,
                "classification": "within_expected" if not flagged else ("process_flag" if residual > 60 else "geography_explained"),
            })
        flagged_n = sum(1 for r in rows if r["flagged"])
        return result(
            {"zones": rows, "fit": {"intercept": num(a, 1), "slopePerMetre": num(b, 4)}, "emirateP90Sec": emirate_p90},
            "seconds", confidence_from_sample(len(usable), 30), window, [{"source": "v_zone_daily", "rows": len(usable)}],
            [{"name": "Distance to nearest station", "contribution": abs(b) * 1000, "direction": "up" if b > 0 else "down",
              "detail": "%s s per km, fitted across %d zones" % (fixed(b * 1000, 1), len(usable))}],
            method, [] if flagged_n else ["no zone exceeds the emirate p90 by more than distance already explains"],
            {"minSampleN": 30, "flagThresholdPct": 20, "flaggedCount": flagged_n})

    def equity_candidates(r):
        if not r or not r.get("value") or not r["value"].get("zones"):
            return []
        out = []
        for z in r["value"]["zones"]:
            if not z["flagged"]:
                continue
            out.append({
                "severity": "warning", "category": "equity", "detector": "distance-controlled-p90-v1",
                "title": "%s responds slower than distance to the nearest station explains" % z["zoneName"],
                "body": "%s's p90 response time is %ds, %s%% above the emirate p90 — %ds of that is not explained by its %s km distance to the nearest station." % (
                    z["zoneName"], js_round(z["p90ResponseSec"]), fixed(z["excessOverEmiratePct"], 0),
                    js_round(z["residualSec"]), fixed(z["distanceToStationM"] / 1000, 1)),
                "evidence": {"method": r["method"], "window": r["window"], "inputs": r["inputs"], "factors": r["factors"],
                             "confidence": r["confidence"], "zone": z},
                "zoneRefs": [z["zoneRef"]],
                "recommendedAction": "Review dispatch patterns and standby coverage for this zone specifically.",
                "agencyCode": "DCAS",
                "baselineValue": r["value"]["emirateP90Sec"], "targetValue": z["expectedP90Sec"],
                "dedupeKey": "distance-controlled-p90-v1:%s" % z["zoneRef"],
            })
        return out

    # ── coverage — mexclp-greedy-v1 ──────────────────────────────────────────────
    EARTH_M = 6371000
    ROAD_SPEED_MPS = 11.1

    def haversine_m(p, q):
        rad = math.pi / 180
        d_lat = (q["lat"] - p["lat"]) * rad
        d_lng = (q["lng"] - p["lng"]) * rad
        s = math.sin(d_lat / 2) ** 2 + math.cos(p["lat"] * rad) * math.cos(q["lat"] * rad) * math.sin(d_lng / 2) ** 2
        return 2 * EARTH_M * math.asin(min(1, math.sqrt(s)))

    def eta_sec(p, q):
        return (haversine_m(p, q) * 1.34) / ROAD_SPEED_MPS

    def compute_coverage(units, demand, target_sec, window):
        method = "mexclp-greedy-v1"
        if not units or not demand:
            return insufficient(method, window, [{"source": "units", "rows": len(units or [])},
                                                 {"source": "demand_forecast", "rows": len(demand or [])}], 1, 0)

        def expected(fleet):
            covered, total = 0.0, 0.0
            per_zone = []
            for d in demand:
                in_range = [u for u in fleet if eta_sec(u, d) <= target_sec]
                uncovered = 1
                for u in in_range:
                    uncovered = uncovered * (1 - (1 - u["busyProbability"]))
                frac = 1 - uncovered
                covered += d["demandWeight"] * frac
                total += d["demandWeight"]
                per_zone.append({"zoneRef": d["zoneRef"], "coverageFrac": num(frac, 3), "unitsInRange": len(in_range)})
            return {"pct": (100 * covered) / total if total > 0 else 0, "perZone": per_zone}

        current = expected(units)
        gaps = sorted(current["perZone"], key=lambda z: z["coverageFrac"])[:5]
        best = None
        for u in [x for x in units if x["relocatable"]]:
            for gap in gaps:
                target = next((d for d in demand if d["zoneRef"] == gap["zoneRef"]), None)
                if not target:
                    continue
                moved = [dict(x, lng=target["lng"], lat=target["lat"]) if x["unitRef"] == u["unitRef"] else x for x in units]
                after = expected(moved)
                gain = after["pct"] - current["pct"]
                cost = eta_sec(u, target) / 60
                if not best or gain - cost * 0.05 > best["gain"] - best["costMin"] * 0.05:
                    best = {"unitRef": u["unitRef"], "toZoneRef": target["zoneRef"], "gain": num(gain, 2),
                            "costMin": num(cost, 1), "resultingPct": num(after["pct"], 1)}
        optimal = best["resultingPct"] if best else current["pct"]
        gap_pp = num(optimal - current["pct"], 1)
        return result(
            {"currentPct": num(current["pct"], 1), "optimalPct": num(optimal, 1), "gapPp": gap_pp,
             "perZone": current["perZone"], "recommendedMove": best if gap_pp > 0.5 else None},
            "percent", None, window,
            [{"source": "units", "rows": len(units)}, {"source": "demand_forecast", "rows": len(demand)}],
            [{"name": z["zoneRef"], "contribution": 1 - z["coverageFrac"], "direction": "down",
              "detail": "%d unit(s) within target" % z["unitsInRange"]} for z in current["perZone"] if z["coverageFrac"] < 0.7],
            method,
            ["relocation search evaluates only currently idle/standby units against the five lowest-coverage zones, not a full 1-opt exchange",
             "ETA is a straight-line × 1.34 estimate, not a re-run of engines/eta.js per candidate"],
            {"targetSec": target_sec, "roadSpeedMps": ROAD_SPEED_MPS})

    def coverage_candidate(r):
        v = r.get("value") if r else None
        if not v or v["gapPp"] <= 8:
            return None
        move = v["recommendedMove"]
        body = "Current expected coverage is %s%%, against %s%% achievable." % (fixed(v["currentPct"], 1), fixed(v["optimalPct"], 1))
        if move:
            body += " Moving %s to %s (%s min) would recover %s points." % (move["unitRef"], move["toZoneRef"], fixed(move["costMin"], 1), fixed(move["gain"], 1))
        return {
            "severity": "warning", "category": "coverage", "detector": "coverage-gap-v1",
            "title": "Expected coverage is %s points below what a single relocation would buy" % fixed(v["gapPp"], 1),
            "body": body, "evidence": r, "zoneRefs": [],
            "recommendedAction": ("Relocate %s to %s." % (move["unitRef"], move["toZoneRef"])) if move else "Review fleet distribution against forecast demand.",
            "agencyCode": "DCAS", "baselineValue": v["currentPct"], "targetValue": v["optimalPct"],
            "dedupeKey": "coverage-gap-v1:all",
        }

    # ── pre-empt — measured-preempt-impact-v1 ────────────────────────────────────
    def summarise_preempt(rows, total_assignments, window):
        method = "measured-preempt-impact-v1"
        if not rows:
            return insufficient(method, window, [{"source": "v_preempt_impact", "rows": 0}], 1, 0)
        requests = sum(r["requests"] for r in rows)
        granted = sum(r["granted"] for r in rows)
        total_saved = sum(r.get("totalSavedSec") or 0 for r in rows)
        grant_pct = (100 * granted) / requests if requests > 0 else 0
        mean_saved = total_saved / granted if granted > 0 else 0
        pct_of_total = (100 * requests) / total_assignments if total_assignments > 0 else None
        by_corridor = [{
            "signalRef": r["signalRef"], "corridor": r["corridor"], "requests": r["requests"], "granted": r["granted"],
            "grantPct": num((100 * r["granted"]) / r["requests"], 1) if r["requests"] > 0 else 0,
            "meanSavedSec": r.get("meanSavedSec") or 0, "totalSavedSec": r.get("totalSavedSec") or 0,
        } for r in sorted(rows, key=lambda r: -(r.get("totalSavedSec") or 0))[:10]]
        shortfall = grant_pct < 60 or mean_saved < 10
        return result(
            {"requests": requests, "granted": granted, "grantPct": num(grant_pct, 1), "meanSavedSec": num(mean_saved, 1),
             "totalSavedSec": total_saved, "pctOfTotal": None if pct_of_total is None else num(pct_of_total, 2),
             "byCorridor": by_corridor, "shortfall": shortfall},
            "seconds", None, window, [{"source": "v_preempt_impact", "rows": len(rows)}],
            [{"name": c["corridor"] or c["signalRef"], "contribution": c["totalSavedSec"], "direction": "up",
              "detail": "%s/%s granted, %ss mean saving" % (c["granted"], c["requests"], fixed(c["meanSavedSec"], 0))} for c in by_corridor[:5]],
            method, ["EVP is not verified as deployed in Dubai — this measures what preemption WOULD recover over the seeded/simulated event log"],
            {"shortfall": shortfall})

    def preempt_candidate(r):
        v = r.get("value") if r else None
        if not v or not v["shortfall"]:
            return None
        pct = v["pctOfTotal"]
        return {
            "severity": "alert", "category": "preempt", "detector": "measured-preempt-impact-v1",
            "title": "Pre-empt events%s are affecting average response time by %ss" % (
                (" — %s%% of assignments" % fixed(pct, 2)) if pct is not None else "", fixed(v["meanSavedSec"], 0)),
            "body": "%s pre-empt requests were logged with a %s%% grant rate and a mean measured saving of %ss per granted request. This reproduces the Concept Note's UP-112 worked example over Dubai's own data." % (
                "{:,}".format(v["requests"]), fixed(v["grantPct"], 0), fixed(v["meanSavedSec"], 0)),
            "evidence": r, "zoneRefs": [],
            "recommendedAction": "Issue a dispatch, acknowledge and en-route procedural advisory to close the gap.",
            "agencyCode": "RTA", "baselineValue": v["meanSavedSec"], "targetValue": None,
            "dedupeKey": "measured-preempt-impact-v1:all",
        }

    # ── run ──────────────────────────────────────────────────────────────────────
    t0 = datetime.now(timezone.utc)
    inp = call("GET", "/advisory-inputs", "X-Studio-Key", read_key)
    eq, cov, pre = inp["equity"], inp["coverage"], inp["preempt"]
    candidates = equity_candidates(assess_equity(eq["zones"], eq["emirateP90Sec"], eq["window"]))
    c = coverage_candidate(compute_coverage(cov["units"], cov["demandPoints"], cov["targetSec"], cov["window"]))
    p = preempt_candidate(summarise_preempt(pre["rows"], pre["totalAssignments"], pre["window"]))
    candidates += [x for x in (c, p) if x]

    computed = datetime.now(timezone.utc)
    envelope = {
        "type": "advisory", "key": "erss:advisories",
        "computed_at": computed.isoformat(timespec="seconds").replace("+00:00", "Z"),
        "valid_until": (computed + timedelta(minutes=45)).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "source": {"kind": "flow", "name": "ERSS · Advisories",
                   "detectors": ["distance-controlled-p90-v1", "coverage-gap-v1", "measured-preempt-impact-v1"]},
        "payload": {"candidates": candidates, "engineVersion": "1.0.0"},
    }
    sent = call("POST", "/results", "X-Studio-Push-Key", push_key, envelope)
    return {"candidates": len(candidates), "detectors": sorted({x["detector"] for x in candidates}),
            "seconds": round((computed - t0).total_seconds(), 2), "erss": sent}

result = func(erss_url, read_key, push_key)
