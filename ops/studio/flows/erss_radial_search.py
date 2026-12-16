# ── ERSS · Radial search ─────────────────────────────────────────────────────
# The figures on the ERSS console's Insights → Radial search page, computed in Astrikos Studio:
#   radial   everything inside a circle: calls, mix, response by priority against the rest of
#            the same slice, the buildings that generate them, the monthly trend and where it
#            is going (Holt–Winters), the latest calls and the nearest ambulance stations
#   geo      the demand surface: every call in the window binned to a fine lng/lat grid, sent
#            columnar, optionally with a 24-slot hour-of-day histogram per cell
# Ports of server/services/insights.js (radial, geo), on the ERSS database through a
# read-only account.

# P1 8:00 · P2 12:00 · P3 20:00 · P4 40:00 — server/config/jurisdiction.js `priorities`.
PRIORITIES = [
    {'code': 'P1', 'label': 'Life-threatening', 'targetSec': 480},
    {'code': 'P2', 'label': 'Emergency', 'targetSec': 720},
    {'code': 'P3', 'label': 'Urgent', 'targetSec': 1200},
    {'code': 'P4', 'label': 'Routine', 'targetSec': 2400},
]

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def _js_number(v):
    """Number(v) for the values a knob can carry (NaN for what JavaScript cannot read)."""
    if v is None:
        return 0.0
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        t = v.strip()
        if t == '':
            return 0.0
        try:
            return float(t)
        except ValueError:
            return float('nan')
    return float('nan')


def _js_truthy(v):
    if isinstance(v, float) and math.isnan(v):
        return False
    if isinstance(v, (list, dict)):
        return True
    return bool(v)


def _knob(knobs, key, default):
    """A destructuring default: applies only when the knob is absent (undefined)."""
    return knobs[key] if key in knobs else default


def _pg_date_iso(d):
    """A timestamptz as node-pg hands it over and JSON.stringify writes it: postgres-date
    turns the fraction into 1000 * parseFloat('.ffffff') and Date.UTC truncates that to ms."""
    if d is None:
        return None
    u = d.astimezone(timezone.utc)
    us = u.microsecond
    ms = math.trunc(1000 * float('0.%06d' % us)) if us else 0
    secs = (u.replace(microsecond=0) - _EPOCH) // timedelta(seconds=1)
    return iso_ms(secs * 1000 + ms)


def radial(db, knobs, filters):
    lng, lat = knobs.get('lng'), knobs.get('lat')
    r = clamp(_js_number(_knob(knobs, 'radius', 750)), 100, 10000, 750)
    mo = clamp(_js_number(_knob(knobs, 'months', 12)), 1, 36, 12)
    n = clamp(_js_number(_knob(knobs, 'ahead', 3)), 0, 12, 3)

    def push(f, v):
        f['params'].append(v)
        return '$%d' % len(f['params'])

    # Every sub-query needs its own builder (own params) plus the geo predicate.
    def geo_pred(f, alias='i'):
        a, b, c = push(f, lng), push(f, lat), push(f, r)
        return 'ST_DWithin(%s.geom::geography, ST_SetSRID(ST_MakePoint(%s,%s),4326)::geography, %s)' % (alias, a, b, c)

    def q(sql, source='incidents', alias='i', with_geo=True):
        f = build_filter(filters, source=source, alias=alias, window={'months': mo})
        g = (' AND %s' % geo_pred(f, alias)) if with_geo else ''
        return db.query(sql.replace('/*FILTER*/', f['where'] + g, 1), f['params'])

    HOUR = "EXTRACT(HOUR FROM i.reported_at AT TIME ZONE '%s')::int" % GST
    MONTH = "to_char(date_trunc('month', i.reported_at AT TIME ZONE '%s'), 'YYYY-MM')" % GST
    CUTS = '''
    SELECT GROUPING(i.priority) AS g_prio, GROUPING(i.kind) AS g_kind,
           GROUPING(i.source) AS g_src, GROUPING(%s) AS g_hour, GROUPING(%s) AS g_month,
           i.priority::text AS priority, i.kind, i.source,
           %s AS hour, %s AS month,
           COUNT(*)::int AS calls
      FROM incidents i WHERE TRUE/*FILTER*/
     GROUP BY GROUPING SETS ((i.priority), (i.kind), (i.source), (%s), (%s))''' % (HOUR, MONTH, HOUR, MONTH, HOUR, MONTH)

    PRIORITY_PERF = '''
    SELECT i.priority::text AS priority,
           COUNT(*)::int AS calls,
           COUNT(*) FILTER (WHERE i.first_onscene_at IS NOT NULL)::int AS reached,
           percentile_cont(0.5) WITHIN GROUP (
             ORDER BY EXTRACT(EPOCH FROM i.first_onscene_at - i.reported_at)) AS p50,
           percentile_cont(0.9) WITHIN GROUP (
             ORDER BY EXTRACT(EPOCH FROM i.first_onscene_at - i.reported_at)) AS p90,
           100.0 * COUNT(*) FILTER (WHERE erss_within_target(i.priority, i.reported_at, i.first_onscene_at))
                 / NULLIF(COUNT(*) FILTER (WHERE i.first_onscene_at IS NOT NULL), 0) AS within_pct
      FROM incidents i WHERE TRUE/*FILTER*/
     GROUP BY 1'''

    totals = q('''SELECT COUNT(*)::int AS calls,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY vr.response_sec) AS p50,
              percentile_cont(0.9) WITHIN GROUP (ORDER BY vr.response_sec) AS p90,
              100.0 * COUNT(*) FILTER (WHERE vr.within_target)
                    / NULLIF(COUNT(*) FILTER (WHERE vr.within_target IS NOT NULL), 0) AS within_pct,
              COUNT(*) FILTER (WHERE i.floor IS NOT NULL AND i.floor >= 10)::int AS highrise
         FROM incidents i JOIN v_incident_response vr ON vr.id = i.id
        WHERE TRUE/*FILTER*/''')
    cuts = q(CUTS)
    buildings = q('''SELECT COALESCE(m.building_name, 'Street or open ground') AS name,
              COUNT(*)::int AS calls,
              ST_X(ST_Centroid(ST_Collect(i.geom))) AS lng, ST_Y(ST_Centroid(ST_Collect(i.geom))) AS lat,
              MAX(m.floors) AS floors,
              COUNT(*) FILTER (WHERE i.priority IN ('P1','P2'))::int AS urgent
         FROM incidents i LEFT JOIN makani_points m ON m.makani = i.makani
        WHERE TRUE/*FILTER*/ GROUP BY 1 ORDER BY calls DESC LIMIT 12''')
    # The emirate baseline keeps the same filter but drops the circle.
    emirate = q('''SELECT COUNT(*)::int AS calls,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY r.response_sec) AS p50,
              percentile_cont(0.9) WITHIN GROUP (ORDER BY r.response_sec) AS p90,
              100.0 * COUNT(*) FILTER (WHERE r.within_target)
                    / NULLIF(COUNT(*) FILTER (WHERE r.within_target IS NOT NULL), 0) AS within_pct
         FROM v_incident_response r WHERE TRUE/*FILTER*/''', source='response', alias='r', with_geo=False)
    sample = q('''SELECT i.ref, i.kind, i.priority::text AS priority, i.reported_at, i.floor,
              ST_X(i.geom) AS lng, ST_Y(i.geom) AS lat
         FROM incidents i WHERE TRUE/*FILTER*/
        ORDER BY i.reported_at DESC LIMIT 600''')
    nearest = db.query(
        '''SELECT s.ref, s.name, ST_X(s.geom) AS lng, ST_Y(s.geom) AS lat,
              ST_Distance(s.geom::geography, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) AS distance_m
         FROM stations s JOIN agencies a ON a.id = s.agency_id
        WHERE a.code = 'DCAS' AND s.dispatchable
        ORDER BY distance_m LIMIT 5''', [lng, lat])
    prio_here = q(PRIORITY_PERF)
    prio_emirate = q(PRIORITY_PERF, with_geo=False)

    t = totals[0]
    e = emirate[0]

    def cut(flag, key):
        return [x for x in cuts if x[flag] == 0 and x[key] is not None]

    here = {x['priority']: x for x in prio_here}
    wide = {x['priority']: x for x in prio_emirate}
    by_priority = []
    for p in PRIORITIES:
        h = here.get(p['code']) or {}
        w = wide.get(p['code']) or {}
        by_priority.append({
            'priority': p['code'],
            'label': p['label'],
            'targetSec': p['targetSec'],
            'calls': h['calls'] if h.get('calls') is not None else 0,
            'reached': h['reached'] if h.get('reached') is not None else 0,
            'p50Sec': num(h.get('p50')),
            'p90Sec': num(h.get('p90')),
            'withinTargetPct': num1(h.get('within_pct')),
            'emirate': {'calls': w['calls'] if w.get('calls') is not None else 0,
                        'p50Sec': num(w.get('p50')), 'withinTargetPct': num1(w.get('within_pct'))},
        })
    by_kind = [{'kind': x['kind'], 'calls': x['calls']}
               for x in sorted(cut('g_kind', 'kind'), key=lambda x: -x['calls'])[:12]]
    by_source = [{'source': x['source'], 'calls': x['calls']}
                 for x in sorted(cut('g_src', 'source'), key=lambda x: -x['calls'])]
    by_hour = [{'hour': x['hour'], 'calls': x['calls']} for x in cut('g_hour', 'hour')]
    trend_rows = [{'month': x['month'], 'calls': x['calls']}
                  for x in sorted(cut('g_month', 'month'), key=lambda x: x['month'])]
    fc = forecast_labelled(trend_rows, 'month', 'calls', next_month, n,
                           12 if len(trend_rows) >= 24 else 0, integer=True)

    # The filter envelope, from a builder with no geo — the circle is described separately.
    env_f = build_filter(filters, source='incidents', window={'months': mo})

    per_week = js_round((t['calls'] / (mo * 4.345)) * 10) / 10

    def hour_calls(hour):
        for x in by_hour:
            if x['hour'] == hour:
                return x['calls'] if x['calls'] is not None else 0
        return 0

    return {
        'at': now_iso(),
        'centre': {'lng': lng, 'lat': lat},
        'radiusM': r,
        'window': {'months': mo, 'to': now_iso()},
        'source': 'incidents · v_incident_response',
        'filters': envelope(env_f),
        'totals': {
            'calls': t['calls'],
            'perWeek': per_week,
            'p50Sec': num(t['p50']),
            'p90Sec': num(t['p90']),
            'withinTargetPct': num1(t['within_pct']),
            'highriseCalls': t['highrise'],
        },
        'emirate': {
            'calls': e['calls'], 'p50Sec': num(e['p50']), 'p90Sec': num(e['p90']), 'withinTargetPct': num1(e['within_pct']),
        },
        'byPriority': by_priority,
        'byKind': by_kind,
        'bySource': by_source,
        'hourly': [{'hour': hour, 'calls': hour_calls(hour)} for hour in range(24)],
        'trend': trend_rows,
        'forecast': [{'month': p['month'], 'calls': p['predicted'], 'lower80': p['lower80'], 'upper80': p['upper80'],
                      'lower95': p['lower95'], 'upper95': p['upper95']} for p in fc['points']],
        'forecastMeta': {'method': fc['method'], 'mae': fc['mae'], 'mape': fc['mape'], 'coverage80Pct': fc['coverage80Pct'],
                         'sigma': fc['sigma'], 'season': fc['season'], 'n': fc['n'], 'caveats': fc['caveats']},
        'buildings': [{'name': b['name'], 'calls': b['calls'], 'urgent': b['urgent'], 'floors': b['floors'],
                       'lng': b['lng'], 'lat': b['lat']} for b in buildings],
        'incidents': [{'ref': s['ref'], 'kind': s['kind'], 'priority': s['priority'], 'floor': s['floor'],
                       'reportedAt': _pg_date_iso(s['reported_at']), 'lng': s['lng'], 'lat': s['lat']} for s in sample],
        'nearestStations': [{'ref': s['ref'], 'name': s['name'], 'distanceM': js_round(s['distance_m']),
                             'lng': s['lng'], 'lat': s['lat']} for s in nearest],
    }


def geo(db, knobs, filters):
    mo = clamp(_js_number(_knob(knobs, 'months', 12)), 1, 36, 12)
    c = _js_number(_knob(knobs, 'cell', 0.001))
    g = min(0.01, max(0.0005, c if (c and not math.isnan(c)) else 0.001))
    gs = repr(float(g))  # `${g}`: the same shortest round-trip digits for 0.0005 … 0.01
    hours = _js_truthy(_knob(knobs, 'hours', False))

    f = build_filter(filters, source='incidents', window={'months': mo})
    gx = 'floor(ST_X(i.geom) / %s)::int' % gs
    gy = 'floor(ST_Y(i.geom) / %s)::int' % gs

    # One scan for the surface; target attainment from erss_within_target(), inlined.
    cells = db.query(
        '''SELECT %s AS gx, %s AS gy,
            COUNT(*)::int AS calls,
            COUNT(*) FILTER (WHERE i.priority IN ('P1','P2'))::int AS urgent,
            COUNT(*) FILTER (WHERE i.first_onscene_at IS NOT NULL)::int AS resp_n,
            COALESCE(SUM(EXTRACT(EPOCH FROM i.first_onscene_at - i.reported_at)), 0)::int AS resp_sec,
            COUNT(*) FILTER (WHERE erss_within_target(i.priority, i.reported_at, i.first_onscene_at))::int AS within_n
       FROM incidents i
      WHERE TRUE%s AND i.geom IS NOT NULL
      GROUP BY 1, 2''' % (gx, gy, f['where']), f['params'])

    hour_rows = None
    if hours:
        h = build_filter(filters, source='incidents', window={'months': mo})
        hour_rows = db.query(
            '''SELECT floor(ST_X(i.geom) / %s)::int AS gx, floor(ST_Y(i.geom) / %s)::int AS gy,
                EXTRACT(HOUR FROM i.reported_at AT TIME ZONE '%s')::int AS hour,
                COUNT(*)::int AS calls
           FROM incidents i
          WHERE TRUE%s AND i.geom IS NOT NULL
          GROUP BY 1, 2, 3''' % (gs, gs, GST, h['where']), h['params'])

    index = {}
    for k, x in enumerate(cells):
        index['%s:%s' % (x['gx'], x['gy'])] = k

    out = {
        'gx': [x['gx'] for x in cells],
        'gy': [x['gy'] for x in cells],
        'calls': [x['calls'] for x in cells],
        'urgent': [x['urgent'] for x in cells],
        'respSec': [x['resp_sec'] for x in cells],
        'respN': [x['resp_n'] for x in cells],
        'withinN': [x['within_n'] for x in cells],
    }

    hourly = None
    if hour_rows is not None:
        hourly = [0] * (len(cells) * 24)
        for x in hour_rows:
            k = index.get('%s:%s' % (x['gx'], x['gy']))
            if k is not None:
                hourly[k * 24 + x['hour']] = x['calls']

    resp_n = total(out['respN'])

    return {
        'at': now_iso(),
        'window': {'months': mo, 'to': now_iso()},
        'source': 'incidents',
        'filters': envelope(f),
        'cell': g,
        'count': len(cells),
        'totals': {
            'calls': total(out['calls']),
            'urgent': total(out['urgent']),
            'respMeanSec': js_round(total(out['respSec']) / resp_n) if resp_n else None,
            'withinTargetPct': js_round((1000 * total(out['withinN'])) / resp_n) / 10 if resp_n else None,
        },
        'cells': out,
        'hours': hourly,
    }


ENDPOINTS = {'radial': radial, 'geo': geo}


def func(erss_url, read_key, push_key, db_dsn):
    return serve_requests('radial', 'ERSS · Radial search', ENDPOINTS, erss_url, read_key, push_key, db_dsn)
