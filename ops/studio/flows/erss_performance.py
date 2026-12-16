# ── ERSS · Performance ───────────────────────────────────────────────────────
# The figures on the ERSS console's Insights → Performance page and the Dashboard's
# fortnight card, computed in Astrikos Studio:
#   performance    response totals, the six stages, breakdowns by zone class, priority, unit
#                  type, hour and station, the daily trend with its forecast, signal pre-empt
#   eta-accuracy   the ETA model held to account: error spread, histogram, daily trend
# Ports of server/services/insights.js (performance, etaAccuracy), on the ERSS database
# through a read-only account.


def eta_accuracy(db, knobs, filters):
    d = clamp(knobs.get('days', 90), 1, 730, 90)
    n = clamp(knobs.get('ahead', 7), 0, 30, 7)

    def sub(alias):
        f = build_filter(filters, source='incidents', alias='fi', window={'days': d})
        return {'clause': 'EXISTS (SELECT 1 FROM incidents fi WHERE fi.id = %s.incident_id%s)' % (alias, f['where']),
                'params': f['params'], 'f': f}

    a = sub('v')
    r = db.query(
        '''SELECT COUNT(*)::int AS n,
            AVG(abs_error_sec)::numeric(10,1) AS mae,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY eta_error_sec) AS median_error,
            100.0 * COUNT(*) FILTER (WHERE abs_error_sec <= 60)  / NULLIF(COUNT(*), 0) AS within_60,
            100.0 * COUNT(*) FILTER (WHERE abs_error_sec <= 120) / NULLIF(COUNT(*), 0) AS within_120,
            COUNT(*) FILTER (WHERE eta_error_sec < 0)::int AS early
       FROM v_eta_accuracy v WHERE %s''' % a['clause'], a['params'])[0]
    b = sub('v')
    buckets = db.query(
        '''SELECT width_bucket(GREATEST(-300, LEAST(300, eta_error_sec)), -300, 300, 12) AS b,
            COUNT(*)::int AS n
       FROM v_eta_accuracy v WHERE %s
      GROUP BY 1 ORDER BY 1''' % b['clause'], b['params'])
    c = sub('v')
    days = db.query(
        '''SELECT to_char((v.onscene_at AT TIME ZONE '%s')::date, 'YYYY-MM-DD') AS day,
            AVG(v.abs_error_sec)::numeric(10,1) AS mae, COUNT(*)::int AS n
       FROM v_eta_accuracy v WHERE %s
      GROUP BY 1 ORDER BY 1''' % (GST, c['clause']), c['params'])

    trend = [{'day': x['day'], 'maeSec': num(x['mae']), 'samples': x['n']} for x in days]
    fc = forecast_labelled(trend, 'day', 'maeSec', next_day, n, 7, integer=True)
    return {
        'window': {'days': d, 'to': now_iso()},
        'source': 'v_eta_accuracy',
        'filters': envelope(c['f']),
        'samples': r['n'],
        'maeSec': num(r['mae']),
        'medianErrorSec': num(r['median_error']),
        'within60Pct': num1(r['within_60']),
        'within120Pct': num1(r['within_120']),
        'earlyPct': js_round((1000 * r['early']) / r['n']) / 10 if r['n'] else None,
        'histogram': [{'fromSec': -300 + (x['b'] - 1) * 50, 'toSec': -300 + x['b'] * 50, 'n': x['n']} for x in buckets],
        'trend': trend,
        'forecast': [{'day': p['day'], 'maeSec': p['predicted'], 'lower80': p['lower80'], 'upper80': p['upper80']} for p in fc['points']],
        'forecastMeta': {'method': fc['method'], 'mae': fc['mae'], 'mape': fc['mape'], 'coverage80Pct': fc['coverage80Pct'], 'caveats': fc['caveats']},
    }


BREAKDOWN = '''
    SELECT GROUPING(r.zone_class) AS g_class,
           GROUPING(r.priority)   AS g_prio,
           GROUPING(r.unit_kind)  AS g_unit,
           GROUPING(r.gst_hour)   AS g_hour,
           r.zone_class AS class, r.priority::text AS priority,
           r.unit_kind::text AS unit_kind, r.gst_hour AS hour,
           COUNT(*)::int AS calls,
           COUNT(*) FILTER (WHERE r.response_sec IS NOT NULL)::int AS responded,
           AVG(r.call_handling_sec)::numeric(10,1) AS call_handling,
           AVG(r.dispatch_sec)::numeric(10,1)      AS dispatch,
           AVG(r.acknowledge_sec)::numeric(10,1)   AS acknowledge,
           AVG(r.turnout_sec)::numeric(10,1)       AS turnout,
           AVG(r.travel_sec)::numeric(10,1)        AS travel,
           AVG(r.vrt_sec)::numeric(10,1)           AS vertical,
           AVG(r.total_sec)::numeric(10,1)         AS close,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY r.response_sec) AS p50,
           percentile_cont(0.9) WITHIN GROUP (ORDER BY r.response_sec) AS p90,
           100.0 * COUNT(*) FILTER (WHERE r.within_target)
                 / NULLIF(COUNT(*) FILTER (WHERE r.within_target IS NOT NULL), 0) AS within_pct
      FROM v_incident_response r WHERE TRUE/*FILTER*/
     GROUP BY GROUPING SETS ((), (r.zone_class), (r.priority), (r.unit_kind), (r.gst_hour))'''


def performance(db, knobs, filters):
    d = clamp(knobs.get('days', 30), 1, 730, 30)
    n = clamp(knobs.get('ahead', 7), 0, 60, 7)

    def q(sql):
        f = build_filter(filters, source='response', window={'days': d})
        return db.query(sql.replace('/*FILTER*/', f['where'], 1), f['params'])

    breakdown = q(BREAKDOWN)
    by_station = q('''SELECT s.ref AS station_ref, s.name AS station, COUNT(*)::int AS calls,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY r.response_sec) AS p50,
              100.0 * COUNT(*) FILTER (WHERE r.within_target)
                    / NULLIF(COUNT(*) FILTER (WHERE r.within_target IS NOT NULL), 0) AS within_pct
         FROM v_incident_response r
         JOIN units u ON u.id = r.unit_id
         JOIN stations s ON s.id = u.home_station_id
        WHERE TRUE/*FILTER*/ GROUP BY 1, 2 ORDER BY calls DESC LIMIT 20''')
    trend_raw = q('''SELECT %s AS day,
               COUNT(*)::int AS calls,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY r.response_sec) AS p50,
               100.0 * COUNT(*) FILTER (WHERE r.within_target)
                     / NULLIF(COUNT(*) FILTER (WHERE r.within_target IS NOT NULL), 0) AS within_pct
          FROM v_incident_response r WHERE TRUE/*FILTER*/
         GROUP BY 1 ORDER BY 1''' % DAY_BUCKET('r'))
    p = db.query(
        '''SELECT COUNT(*)::int AS requests,
            COUNT(*) FILTER (WHERE outcome = 'granted')::int AS granted,
            AVG(saved_sec) FILTER (WHERE outcome = 'granted')::numeric(10,1) AS mean_saved,
            SUM(saved_sec) FILTER (WHERE outcome = 'granted')::int AS total_saved
       FROM preempt_events WHERE requested_at >= now() - ($1 || ' days')::interval''', [str(d)])[0]
    eta = eta_accuracy(db, {'days': d}, filters)
    today = gst_today(db)

    s = next((r for r in breakdown if r['g_class'] == 1 and r['g_prio'] == 1 and r['g_unit'] == 1 and r['g_hour'] == 1), {})

    def pick(flag, key):
        return [r for r in breakdown if r[flag] == 0 and r[key] is not None]
    by_class = sorted(pick('g_class', 'class'), key=lambda r: -r['calls'])
    by_priority = sorted(pick('g_prio', 'priority'), key=lambda r: str(r['priority']))
    by_unit = sorted(pick('g_unit', 'unit_kind'), key=lambda r: -r['calls'])
    by_hour = pick('g_hour', 'hour')

    trend_rows, partial_day = split_partial_day(
        fill_days(trend_raw, window_day_labels(filters, d, today), 'day', lambda r, day: {
            'day': day, 'calls': r['calls'] if r else 0,
            'p50Sec': num(r['p50']) if r else None, 'withinTargetPct': num1(r['within_pct']) if r else None,
        }), today)
    fc_p50 = forecast_labelled([r for r in trend_rows if r['p50Sec'] is not None], 'day', 'p50Sec', next_day, n, 7, integer=True)
    fc_within = forecast_labelled([r for r in trend_rows if r['withinTargetPct'] is not None], 'day', 'withinTargetPct', next_day, n, 7, integer=False)
    fc_calls = forecast_labelled(trend_rows, 'day', 'calls', next_day, n, 7, integer=True)

    def hour_row(hour):
        r = next((x for x in by_hour if x['hour'] == hour), None)
        return {'hour': hour, 'calls': r['calls'] if r else 0, 'p50Sec': num(r['p50']) if r else None,
                'withinTargetPct': num1(r['within_pct']) if r else None}

    return {
        'window': {'days': d, 'to': now_iso()},
        'source': 'v_incident_response · preempt_events · v_eta_accuracy',
        'filters': envelope(build_filter(filters, source='response', window={'days': d})),
        'totals': {
            'calls': s.get('calls'), 'responded': s.get('responded'),
            'p50Sec': num(s.get('p50')), 'p90Sec': num(s.get('p90')),
            'withinTargetPct': num1(s.get('within_pct')),
        },
        'stages': [
            {'key': 'call_handling', 'label': 'Call handling', 'meanSec': num(s.get('call_handling'))},
            {'key': 'dispatch', 'label': 'Dispatch decision', 'meanSec': num(s.get('dispatch'))},
            {'key': 'acknowledge', 'label': 'Crew acknowledge', 'meanSec': num(s.get('acknowledge'))},
            {'key': 'turnout', 'label': 'Turnout', 'meanSec': num(s.get('turnout'))},
            {'key': 'travel', 'label': 'Travel', 'meanSec': num(s.get('travel'))},
            {'key': 'vertical', 'label': 'Vertical access', 'meanSec': num(s.get('vertical'))},
        ],
        'closeMeanSec': num(s.get('close')),
        'byZoneClass': [{'class': r['class'], 'calls': r['calls'], 'p50Sec': num(r['p50']), 'p90Sec': num(r['p90']),
                         'withinTargetPct': num1(r['within_pct'])} for r in by_class],
        'byPriority': [{'priority': r['priority'], 'calls': r['calls'], 'p50Sec': num(r['p50']),
                        'withinTargetPct': num1(r['within_pct'])} for r in by_priority],
        'byUnitKind': [{'unitKind': r['unit_kind'], 'calls': r['calls'], 'p50Sec': num(r['p50']),
                        'withinTargetPct': num1(r['within_pct'])} for r in by_unit],
        'byHour': [hour_row(h) for h in range(24)],
        'byStation': [{'stationRef': r['station_ref'], 'station': r['station'], 'calls': r['calls'], 'p50Sec': num(r['p50']),
                       'withinTargetPct': num1(r['within_pct'])} for r in by_station],
        'trend': trend_rows,
        'partialDay': partial_day,
        'forecast': {
            'p50Sec': [{'day': x['day'], 'p50Sec': x['predicted'], 'lower80': x['lower80'], 'upper80': x['upper80']} for x in fc_p50['points']],
            'withinTargetPct': [{'day': x['day'], 'withinTargetPct': x['predicted'], 'lower80': x['lower80'],
                                 'upper80': min(100, x['upper80'])} for x in fc_within['points']],
            'calls': [{'day': x['day'], 'calls': x['predicted'], 'lower80': x['lower80'], 'upper80': x['upper80']} for x in fc_calls['points']],
            'meta': {'method': fc_p50['method'], 'mae': fc_p50['mae'], 'mape': fc_p50['mape'], 'coverage80Pct': fc_p50['coverage80Pct'],
                     'caveats': fc_p50['caveats'], 'n': fc_p50['n']},
        },
        'preempt': {
            'requests': p['requests'], 'granted': p['granted'],
            'grantPct': js_round((1000 * p['granted']) / p['requests']) / 10 if p['requests'] else None,
            'meanSavedSec': num(p['mean_saved']),
            'totalSavedSec': p['total_saved'] if p['total_saved'] is not None else 0,
        },
        'eta': eta,
    }


ENDPOINTS = {'performance': performance, 'eta-accuracy': eta_accuracy}


def func(erss_url, read_key, push_key, db_dsn):
    return serve_requests('performance', 'ERSS · Performance', ENDPOINTS, erss_url, read_key, push_key, db_dsn)
