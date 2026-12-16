# ── ERSS · Call centre ───────────────────────────────────────────────────────
# The figures on the ERSS console's Insights → Call centre page (UP-112 parity, in DCAS
# terms), computed in Astrikos Studio:
#   call-centre    volume by hour, where the calls come from, how they resolved, the top
#                  complaints, call-handling times, the daily series with a 7-day forecast,
#                  and tomorrow's hourly profile forecast from the day × hour history with a
#                  24-step season
# Port of server/services/insights.js (callCentre), on the ERSS database through a
# read-only account.


def window_days(filters, fallback_days):
    """windowDays (server/lib/filters.js): the days a from/to window spans, else the knob."""
    filters = filters or {}
    if filters.get('from'):
        to = parse_ms(filters['to']) if filters.get('to') else now_ms()
        return max(1, js_round((to - parse_ms(filters['from'])) / 86400000))
    return fallback_days


def fill_day_hours(rows, labels, shape):
    """fillDayHours (server/lib/timegrid.js): every day × hour, zero-filled by `shape`."""
    by_key = {'%s:%d' % (r['day'], int(r['hour'])): r for r in rows}
    out = []
    for day in labels:
        for hour in range(24):
            out.append(shape(by_key.get('%s:%d' % (day, hour)), day, hour))
    return out


def HOUR_BUCKET(a):
    return "EXTRACT(HOUR FROM %s.reported_at AT TIME ZONE '%s')::int" % (a, GST)


def call_centre(db, knobs, filters):
    d = clamp(knobs.get('days', 30), 1, 730, 30)
    n = clamp(knobs.get('ahead', 24), 0, 48, 24)

    def q(sql):
        f = build_filter(filters, source='incidents', alias='i', window={'days': d})
        return db.query(sql.replace('/*FILTER*/', f['where'], 1), f['params'])

    hourly = q('''SELECT EXTRACT(HOUR FROM i.reported_at AT TIME ZONE '%s')::int AS hour, COUNT(*)::int AS calls,
              COUNT(*) FILTER (WHERE i.priority IN ('P1','P2'))::int AS urgent,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM i.triaged_at - i.reported_at)) AS p50_handling
         FROM incidents i WHERE TRUE/*FILTER*/ GROUP BY 1 ORDER BY 1''' % GST)
    sources = q('''SELECT i.source, COUNT(*)::int AS calls FROM incidents i
        WHERE TRUE/*FILTER*/ GROUP BY 1 ORDER BY calls DESC''')
    classes = q('''SELECT CASE
                WHEN i.kind = 'non_emergency' OR i.priority = 'P4' THEN 'non_emergency'
                WHEN i.outcome IN ('false_alarm','duplicate','cancelled_by_caller','no_patient_found') THEN 'non_actionable'
                WHEN i.outcome = 'refused' THEN 'refused_care'
                WHEN i.outcome = 'transported' THEN 'transported'
                WHEN i.outcome = 'treated_released' THEN 'treated_on_scene'
                ELSE 'in_progress' END AS bucket,
              COUNT(*)::int AS calls
         FROM incidents i WHERE TRUE/*FILTER*/ GROUP BY 1 ORDER BY calls DESC''')
    complaints = q('''SELECT COALESCE(NULLIF(i.chief_complaint, ''), i.kind) AS complaint, COUNT(*)::int AS calls,
              COUNT(*) FILTER (WHERE i.priority IN ('P1','P2'))::int AS urgent
         FROM incidents i WHERE TRUE/*FILTER*/ GROUP BY 1 ORDER BY calls DESC LIMIT 20''')
    totals = q('''SELECT COUNT(*)::int AS calls,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM i.triaged_at - i.reported_at)) AS p50_handling,
              percentile_cont(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM i.triaged_at - i.reported_at)) AS p90_handling,
              COUNT(*) FILTER (WHERE i.dispatched_at IS NOT NULL)::int AS dispatched,
              COUNT(*) FILTER (WHERE i.triaged_at IS NULL)::int AS untriaged
         FROM incidents i WHERE TRUE/*FILTER*/''')
    # The hour-by-hour history the 24-step forecast is fitted on — grouped here,
    # zero-filled below, because an hour with no call is information, not a gap.
    hour_rows = q('''SELECT %s AS day, %s AS hour, COUNT(*)::int AS calls
         FROM incidents i WHERE TRUE/*FILTER*/ GROUP BY 1, 2 ORDER BY 1, 2''' % (DAY_BUCKET('i'), HOUR_BUCKET('i')))
    day_rows = q('''SELECT %s AS day, COUNT(*)::int AS calls
         FROM incidents i WHERE TRUE/*FILTER*/ GROUP BY 1 ORDER BY 1''' % DAY_BUCKET('i'))
    today = gst_today(db)

    t = totals[0]
    effective_days = window_days(filters, d)
    labels = window_day_labels(filters, d, today)
    # Today's hours are still filling in, so it is excluded from BOTH histories: a 24-step
    # seasonal fit whose last day stops at 11:00 learns that the afternoon is dead.
    past_labels = [x for x in labels if x != today]
    hour_series = fill_day_hours(hour_rows, past_labels,
                                 lambda r, day, hour: {'day': day, 'hour': hour,
                                                       'calls': r['calls'] if r and r.get('calls') is not None else 0})
    daily7, partial_day = split_partial_day(
        fill_days(day_rows, labels, 'day',
                  lambda r, day: {'day': day, 'calls': r['calls'] if r and r.get('calls') is not None else 0}),
        today)

    # 24 hourly steps ahead = the next calendar day, hour by hour.
    fc_hour = forecast([x['calls'] for x in hour_series], horizon=n, season=24, integer=True)
    last_hour = hour_series[-1]['hour'] if hour_series else 23
    next_hourly = []
    for p in fc_hour['points']:
        ab = last_hour + p['h']
        next_hourly.append({
            'hour': ((ab % 24) + 24) % 24,
            'dayOffset': ab // 24,
            'calls': p['predicted'], 'lower80': p['lower80'], 'upper80': p['upper80'],
            'lower95': p['lower95'], 'upper95': p['upper95'],
        })

    fc_day = forecast_labelled(daily7, 'day', 'calls', next_day, 7, 7, integer=True)

    def rate(v):
        return js_round((v / effective_days) * 10) / 10

    def hour_out(hour):
        row = next((x for x in hourly if x['hour'] == hour), None)
        # The predicted profile for the same hour tomorrow, where the horizon reaches it.
        pred = next((x for x in next_hourly if x['hour'] == hour and x['dayOffset'] <= 1), None)
        calls = row['calls'] if row and row.get('calls') is not None else 0
        urgent = row['urgent'] if row and row.get('urgent') is not None else 0
        return {
            'hour': hour,
            'calls': calls,
            'urgent': urgent,
            'callsPerDay': rate(calls),
            'urgentPerDay': rate(urgent),
            'handlingP50Sec': num(row.get('p50_handling')) if row else None,
            'predictedCalls': pred['calls'] if pred and pred['calls'] is not None else None,
            'lower80': pred['lower80'] if pred and pred['lower80'] is not None else None,
            'upper80': pred['upper80'] if pred and pred['upper80'] is not None else None,
        }

    peak = None
    if next_hourly:
        for x in next_hourly:
            if x['dayOffset'] <= 1 and x['calls'] > (peak['calls'] if peak and peak['calls'] is not None else -1):
                peak = x

    return {
        'window': {'days': d, 'to': now_iso()},
        'source': 'incidents',
        'filters': envelope(build_filter(filters, source='incidents', window={'days': d})),
        'totals': {
            'calls': t['calls'],
            'dispatched': t['dispatched'],
            'untriaged': t['untriaged'],
            'perDay': js_round(t['calls'] / effective_days),
            'callHandlingP50Sec': num(t['p50_handling']),
            'callHandlingP90Sec': num(t['p90_handling']),
        },
        'hourly': [hour_out(h) for h in range(24)],
        'sources': sources,
        'classes': classes,
        'complaints': complaints,
        'daily': daily7,
        'partialDay': partial_day,
        'forecastDaily': [{'day': p['day'], 'calls': p['predicted'], 'lower80': p['lower80'], 'upper80': p['upper80'],
                           'lower95': p['lower95'], 'upper95': p['upper95']} for p in fc_day['points']],
        'forecastHourly': next_hourly,
        'forecastMeta': {
            'method': '%s on %d hourly buckets' % (fc_hour['method'], len(hour_series)),
            'mae': fc_hour['mae'], 'mape': fc_hour['mape'], 'coverage80Pct': fc_hour['coverage80Pct'],
            'sigma': fc_hour['sigma'], 'season': fc_hour['season'], 'n': fc_hour['n'], 'caveats': fc_hour['caveats'],
            'daily': {'method': fc_day['method'], 'mae': fc_day['mae'], 'mape': fc_day['mape'],
                      'coverage80Pct': fc_day['coverage80Pct']},
        },
        'predictedPeakHour': peak,
    }


ENDPOINTS = {'call-centre': call_centre}


def func(erss_url, read_key, push_key, db_dsn):
    return serve_requests('callcentre', 'ERSS · Call centre', ENDPOINTS, erss_url, read_key, push_key, db_dsn)
