# ── ERSS · Comparison ────────────────────────────────────────────────────────
# The figures on the ERSS console's period-over-period comparison, computed in Astrikos Studio:
#   compare      the window against the window before it (and the one before that), the
#                change by call type, zone, hour and unit type, and a damped three-point
#                extrapolation of the window after
# Port of server/services/insights.js (compare), on the ERSS database through a read-only
# account.


COMPARE_TOTALS = '''SELECT COUNT(*)::int AS calls,
              COUNT(*) FILTER (WHERE r.priority = 'P1')::int AS p1,
              COUNT(*) FILTER (WHERE r.priority = 'P2')::int AS p2,
              COUNT(*) FILTER (WHERE r.priority = 'P3')::int AS p3,
              COUNT(*) FILTER (WHERE r.priority = 'P4')::int AS p4,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY r.response_sec) AS p50,
              percentile_cont(0.9) WITHIN GROUP (ORDER BY r.response_sec) AS p90,
              100.0 * COUNT(*) FILTER (WHERE r.within_target)
                    / NULLIF(COUNT(*) FILTER (WHERE r.within_target IS NOT NULL), 0) AS within_pct
         FROM v_incident_response r WHERE TRUE%s'''

COMPARE_BY = '''SELECT %s AS key, COUNT(*)::int AS calls,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY r.response_sec) AS p50,
              100.0 * COUNT(*) FILTER (WHERE r.within_target)
                    / NULLIF(COUNT(*) FILTER (WHERE r.within_target IS NOT NULL), 0) AS within_pct
         FROM v_incident_response r WHERE TRUE%s
        GROUP BY 1'''


def compare(db, knobs, filters):
    d = clamp(knobs.get('days', 30), 7, 730, 30)

    def totals_for(shift):
        f = build_filter(filters, source='response', window={'days': d}, shift=shift)
        x = db.query(COMPARE_TOTALS % f['where'], f['params'])[0]
        return {
            'calls': x['calls'], 'p1': x['p1'], 'p2': x['p2'], 'p3': x['p3'], 'p4': x['p4'],
            'p50Sec': num(x['p50']), 'p90Sec': num(x['p90']), 'withinTargetPct': num1(x['within_pct']),
            'filter': f,
        }

    def by_for(column, shift):
        f = build_filter(filters, source='response', window={'days': d}, shift=shift)
        rows = db.query(COMPARE_BY % (column, f['where']), f['params'])
        # new Map(rows.map(...)): insertion order kept, a repeated key keeps its first slot.
        out = {}
        for x in rows:
            out[x['key']] = {'calls': x['calls'], 'p50Sec': num(x['p50']), 'withinTargetPct': num1(x['within_pct'])}
        return out

    current, prior, before = totals_for(0), totals_for(1), totals_for(2)
    kind_now, kind_was = by_for('r.kind', 0), by_for('r.kind', 1)
    zone_now, zone_was = by_for('r.zone_name', 0), by_for('r.zone_name', 1)
    hour_now, hour_was = by_for("to_char(r.gst_hour, 'FM00')", 0), by_for("to_char(r.gst_hour, 'FM00')", 1)
    unit_now, unit_was = by_for('r.unit_kind::text', 0), by_for('r.unit_kind::text', 1)

    blank = {'calls': 0, 'p50Sec': None, 'withinTargetPct': None}

    def diff(now, was):
        out = []
        for key in unique(list(now.keys()) + list(was.keys())):
            if not key:  # .filter(Boolean): drops null and ''
                continue
            a = now.get(key, blank)
            b = was.get(key, blank)
            proj = project_categories([{'key': key, 'current': a['calls'], 'prior': b['calls']}])[0]
            out.append({
                'key': key, 'calls': a['calls'], 'priorCalls': b['calls'], 'delta': a['calls'] - b['calls'],
                'deltaPct': js_round((1000 * (a['calls'] - b['calls'])) / b['calls']) / 10 if b['calls'] else None,
                'p50Sec': a['p50Sec'], 'priorP50Sec': b['p50Sec'],
                'withinTargetPct': a['withinTargetPct'], 'priorWithinTargetPct': b['withinTargetPct'],
                'predictedCalls': proj['predicted'], 'predictedChangePct': proj['changePct'],
            })
        # Array.prototype.sort is stable, as is sorted().
        return sorted(out, key=lambda r: -abs(r['delta']))

    # Three equal windows is enough for a damped three-point extrapolation — stated as
    # exactly that, not dressed up as a model.
    def next_of(key, integer=True, mx=None):
        series = [v for v in (before[key], prior[key], current[key]) if v is not None]
        fc = forecast(series, horizon=1, season=0, integer=integer, non_negative=True)
        p = fc['points'][0] if fc['points'] else None
        if not p:
            return None

        # A percentage cannot exceed 100.
        def cap(v):
            return v if mx is None else min(mx, v)
        return {'predicted': cap(p['predicted']), 'lower80': p['lower80'], 'upper80': cap(p['upper80']), 'method': fc['method']}

    return {
        'at': now_iso(),
        'window': {'days': d},
        'source': 'v_incident_response',
        'filters': envelope(current['filter']),
        'current': current, 'prior': prior, 'before': before,
        'delta': {
            'calls': current['calls'] - prior['calls'],
            'callsPct': js_round((1000 * (current['calls'] - prior['calls'])) / prior['calls']) / 10 if prior['calls'] else None,
            'p50Sec': current['p50Sec'] - prior['p50Sec'] if current['p50Sec'] is not None and prior['p50Sec'] is not None else None,
            'p90Sec': current['p90Sec'] - prior['p90Sec'] if current['p90Sec'] is not None and prior['p90Sec'] is not None else None,
            'withinTargetPp': js_round((current['withinTargetPct'] - prior['withinTargetPct']) * 10) / 10
            if current['withinTargetPct'] is not None and prior['withinTargetPct'] is not None else None,
        },
        'next': {
            'calls': next_of('calls'),
            'p1': next_of('p1'),
            'p50Sec': next_of('p50Sec'),
            'withinTargetPct': next_of('withinTargetPct', integer=False, mx=100),
            'method': 'Three equal %d-day windows, damped extrapolation of the third' % d,
        },
        'byKind': diff(kind_now, kind_was),
        'byZone': diff(zone_now, zone_was)[:20],
        'byHour': sorted(diff(hour_now, hour_was), key=lambda r: r['key']),
        'byUnitKind': diff(unit_now, unit_was),
    }


ENDPOINTS = {'compare': compare}


def func(erss_url, read_key, push_key, db_dsn):
    return serve_requests('comparison', 'ERSS · Comparison', ENDPOINTS, erss_url, read_key, push_key, db_dsn)
