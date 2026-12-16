# ── ERSS · Overview ──────────────────────────────────────────────────────────
# The figures on the ERSS console's Insights → Overview page, computed in Astrikos Studio:
#   almanac      calls by weekday × hour, with next week's per-cell prediction
#   monthly      calls per month, the month in progress, and the months ahead (Holt–Winters)
#   daily        calls per day with a seven-day mean, and the days ahead
#   call-types   the call mix against the window before, each type projected forward
# Ports of server/services/insights.js (almanac, monthly, daily, callTypes), on the ERSS
# database through a read-only account.


def almanac(db, knobs, filters):
    w = clamp(knobs.get('weeks', 12), 1, 104, 12)
    ahead = knobs.get('ahead', 1)
    f = build_filter(filters, source='response', window={'weeks': w})
    rows = db.query(
        '''SELECT r.gst_dow AS dow, r.gst_hour AS hour, COUNT(*)::int AS calls,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY r.response_sec) AS p50,
            percentile_cont(0.9) WITHIN GROUP (ORDER BY r.response_sec) AS p90,
            100.0 * COUNT(*) FILTER (WHERE r.within_target)
                  / NULLIF(COUNT(*) FILTER (WHERE r.within_target IS NOT NULL), 0) AS within_pct
       FROM v_incident_response r
      WHERE TRUE%s
      GROUP BY 1, 2''' % f['where'], f['params'])

    observed = {'%s:%s' % (r['dow'], r['hour']): r for r in rows}
    tot = total([r['calls'] for r in rows])
    by_dow = [0] * 7
    by_hour = [0] * 24
    for r in rows:
        by_dow[r['dow']] += r['calls']
        by_hour[r['hour']] += r['calls']

    K = 6
    grid = []
    for dow in range(7):
        for hour in range(24):
            r = observed.get('%d:%d' % (dow, hour))
            calls = r['calls'] if r else 0
            own = calls / w
            independence = (by_dow[dow] / tot) * (by_hour[hour] / tot) * (tot / w) if tot > 0 else 0
            trust = calls / (calls + K)
            grid.append({
                'dow': dow, 'hour': hour, 'calls': calls,
                'perWeek': js_round(own * 10) / 10,
                'predicted': js_round((trust * own + (1 - trust) * independence) * ahead * 10) / 10,
                'p50Sec': num(r['p50']) if r else None,
                'p90Sec': num(r['p90']) if r else None,
                'withinTargetPct': num1(r['within_pct']) if r else None,
            })

    non_empty = [c for c in grid if c['calls'] > 0]
    peak = 0
    for c in grid:
        peak = max(peak, c['calls'])
    predicted_peak_value = 0
    for c in grid:
        predicted_peak_value = max(predicted_peak_value, c['predicted'])
    busiest = sorted(grid, key=lambda c: -c['calls'])[0] if grid else None
    predicted_busiest = sorted(grid, key=lambda c: -c['predicted'])[0] if grid else None

    return {
        'window': {'weeks': w, 'to': now_iso()},
        'source': 'v_incident_response',
        'filters': envelope(f),
        'grid': grid,
        'peak': peak,
        'predictedPeakValue': predicted_peak_value,
        'busiest': busiest if busiest and busiest['calls'] else None,
        'predictedBusiest': predicted_busiest if predicted_busiest and predicted_busiest['predicted'] else None,
        'weeks': w,
        'total': tot,
        'cellsWithData': len(non_empty),
        'forecast': {
            'horizonWeeks': ahead,
            'method': 'Empirical-Bayes per cell: own weekly rate shrunk towards weekday × hour independence by k/(k+n), k=%d' % K,
            'caveats': ['Fewer than 60 of the 168 cells have any call in this slice — most cells are borrowing from their neighbours']
            if len(non_empty) < 60 else [],
        },
    }


def monthly(db, knobs, filters):
    m = clamp(knobs.get('months', 18), 6, 60, 18)
    n = clamp(knobs.get('ahead', 3), 0, 12, 3)
    f = build_filter(filters, source='incidents', window={'months': m})
    rows = db.query(
        '''SELECT to_char(date_trunc('month', i.reported_at AT TIME ZONE '%s'), 'YYYY-MM') AS month,
            COUNT(*)::int AS calls,
            COUNT(*) FILTER (WHERE i.priority IN ('P1','P2'))::int AS urgent,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM i.first_onscene_at - i.reported_at)) AS p50
       FROM incidents i
      WHERE TRUE%s
      GROUP BY 1 ORDER BY 1''' % (GST, f['where']), f['params'])
    actual = [{'month': r['month'], 'calls': r['calls'], 'urgent': r['urgent'], 'p50Sec': num(r['p50'])} for r in rows]

    this_month = db.query('SELECT to_char(now() AT TIME ZONE $1, \'YYYY-MM\') AS m', [GST])[0]['m']
    complete = [a for a in actual if a['month'] != this_month]

    by_month = {x['month']: x['calls'] for x in complete}
    last3 = complete[-3:]
    prior_year = [by_month.get(next_month(x['month'], -12)) for x in last3]
    have_year = len(last3) == 3 and all(is_num(v) and v > 0 for v in prior_year)
    yoy = total([x['calls'] for x in last3]) / total(prior_year) if have_year else None
    if yoy is None and len(last3) == 3:
        fy = build_filter(filters, source='incidents', window={'months': 16})
        yr = db.query(
            '''SELECT to_char(date_trunc('month', i.reported_at AT TIME ZONE '%s'), 'YYYY-MM') AS month, COUNT(*)::int AS calls
         FROM incidents i WHERE TRUE%s GROUP BY 1''' % (GST, fy['where']), fy['params'])
        last_year = {}
        for r in yr:
            last_year[r['month']] = r['calls']
        prior = [last_year.get(next_month(x['month'], -12)) for x in last3]
        if all(is_num(v) and v > 0 for v in prior):
            yoy = total([x['calls'] for x in last3]) / total(prior)
            for month, calls in last_year.items():
                if month != this_month and month not in by_month:
                    by_month[month] = calls
            have_year = True

    seasonal_naive = []
    for k in range(n):
        key = next_month(this_month, k)
        base = by_month.get(next_month(key, -12))
        if base is None:
            base = complete[-1]['calls'] if complete else None
        seasonal_naive.append({'month': key, 'calls': None if base is None else js_round(base * (yoy if yoy is not None else 1))})

    fc = forecast_labelled(complete, 'month', 'calls', next_month, n, 12, integer=True)
    fc_p50 = forecast_labelled([x for x in complete if x['p50Sec'] is not None], 'month', 'p50Sec', next_month, n, 12, integer=True)
    fc_urgent = forecast_labelled(complete, 'month', 'urgent', next_month, n, 12, integer=True)

    partial = actual[-1] if actual and actual[-1]['month'] == this_month else None
    pace = db.query(
        '''SELECT EXTRACT(DAY FROM now() AT TIME ZONE $1)::int AS elapsed,
            EXTRACT(EPOCH FROM (now() AT TIME ZONE $1) - date_trunc('month', now() AT TIME ZONE $1)) / 86400.0 AS elapsed_days,
            EXTRACT(DAY FROM (date_trunc('month', now() AT TIME ZONE $1) + interval '1 month - 1 day'))::int AS in_month''',
        [GST])[0]
    elapsed_days = float(pace['elapsed_days'])
    projected = js_round((partial['calls'] / elapsed_days) * pace['in_month']) if partial and elapsed_days >= 3 else None

    return {
        'window': {'months': m, 'to': now_iso()},
        'source': 'incidents',
        'filters': envelope(f),
        'actual': complete,
        'partialMonth': dict(partial, elapsedDays=pace['elapsed'], daysInMonth=pace['in_month'], projectedCalls=projected) if partial else None,
        'forecast': [{'month': p['month'], 'calls': p['predicted'], 'lower80': p['lower80'], 'upper80': p['upper80'],
                      'lower95': p['lower95'], 'upper95': p['upper95']} for p in fc['points']],
        'forecastUrgent': [{'month': p['month'], 'urgent': p['predicted'], 'lower80': p['lower80'], 'upper80': p['upper80']} for p in fc_urgent['points']],
        'forecastP50': [{'month': p['month'], 'p50Sec': p['predicted'], 'lower80': p['lower80'], 'upper80': p['upper80']} for p in fc_p50['points']],
        'forecastMeta': {'method': fc['method'], 'mae': fc['mae'], 'mape': fc['mape'], 'coverage80Pct': fc['coverage80Pct'],
                         'sigma': fc['sigma'], 'season': fc['season'], 'n': fc['n'], 'caveats': fc['caveats']},
        'seasonalNaive': seasonal_naive,
        'method': ('%s · seasonal-naive comparison: same month last year × %s year-on-year' % (fc['method'], fixed(yoy, 2)))
        if have_year and yoy is not None else '%s · history too short to measure year-on-year growth' % fc['method'],
        'yoy': None if yoy is None else float(fixed(yoy, 3)),
    }


def daily(db, knobs, filters):
    d = clamp(knobs.get('days', 30), 7, 730, 30)
    n = clamp(knobs.get('ahead', 7), 0, 60, 7)
    f = build_filter(filters, source='incidents', window={'days': d})
    rows = db.query(
        '''SELECT %s AS day,
              COUNT(*)::int AS calls,
              COUNT(*) FILTER (WHERE i.priority = 'P1')::int AS p1,
              COUNT(*) FILTER (WHERE i.priority IN ('P1','P2'))::int AS urgent,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM i.first_onscene_at - i.reported_at)) AS p50
         FROM incidents i
        WHERE TRUE%s
        GROUP BY 1 ORDER BY 1''' % (DAY_BUCKET('i'), f['where']), f['params'])
    today = gst_today(db)

    filled = fill_days(rows, window_day_labels(filters, d, today), 'day', lambda r, day: {
        'day': day,
        'calls': r['calls'] if r else 0,
        'p1': r['p1'] if r else 0,
        'urgent': r['urgent'] if r else 0,
        'p50Sec': num(r['p50']) if r else None,
    })
    series, partial_day = split_partial_day(filled, today)
    smoothed = []
    for i, row in enumerate(series):
        sl = series[max(0, i - 6):i + 1]
        smoothed.append(dict(row, mean7=js_round((total([x['calls'] for x in sl]) / len(sl)) * 10) / 10))

    fc = forecast_labelled(smoothed, 'day', 'calls', next_day, n, 7, integer=True)
    fc_p1 = forecast_labelled(smoothed, 'day', 'p1', next_day, n, 7, integer=True)
    fc_p50 = forecast_labelled([x for x in smoothed if x['p50Sec'] is not None], 'day', 'p50Sec', next_day, n, 7, integer=True)

    return {
        'window': {'days': d, 'to': now_iso()},
        'source': 'incidents',
        'filters': envelope(f),
        'series': smoothed,
        'partialDay': partial_day,
        'forecast': [{'day': p['day'], 'calls': p['predicted'], 'lower80': p['lower80'], 'upper80': p['upper80'],
                      'lower95': p['lower95'], 'upper95': p['upper95']} for p in fc['points']],
        'forecastP1': [{'day': p['day'], 'p1': p['predicted'], 'lower80': p['lower80'], 'upper80': p['upper80']} for p in fc_p1['points']],
        'forecastP50': [{'day': p['day'], 'p50Sec': p['predicted'], 'lower80': p['lower80'], 'upper80': p['upper80']} for p in fc_p50['points']],
        'forecastMeta': {'method': fc['method'], 'mae': fc['mae'], 'mape': fc['mape'], 'coverage80Pct': fc['coverage80Pct'],
                         'sigma': fc['sigma'], 'season': fc['season'], 'n': fc['n'], 'caveats': fc['caveats']},
    }


def call_types(db, knobs, filters):
    d = clamp(knobs.get('days', 90), 1, 730, 90)
    n = clamp(knobs.get('limit', 10), 3, 40, 10)

    def query(shift):
        f = build_filter(filters, source='response', window={'days': d}, shift=shift)
        rows = db.query(
            '''SELECT r.kind, COUNT(*)::int AS calls,
              COUNT(*) FILTER (WHERE r.priority IN ('P1','P2'))::int AS urgent,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY r.response_sec) AS p50,
              percentile_cont(0.9) WITHIN GROUP (ORDER BY r.response_sec) AS p90,
              100.0 * COUNT(*) FILTER (WHERE r.within_target)
                    / NULLIF(COUNT(*) FILTER (WHERE r.within_target IS NOT NULL), 0) AS within_pct
         FROM v_incident_response r
        WHERE TRUE%s
        GROUP BY r.kind ORDER BY calls DESC''' % f['where'], f['params'])
        return rows, f

    now_rows, now_f = query(0)
    was_rows, _ = query(1)
    prior_by_kind = {}
    for r in was_rows:
        prior_by_kind[r['kind']] = r['calls']
    tot = total([r['calls'] for r in now_rows])
    prior_total = total([r['calls'] for r in was_rows])
    projected = {p['key']: p for p in project_categories(
        [{'key': r['kind'], 'current': r['calls'], 'prior': prior_by_kind.get(r['kind'])} for r in now_rows])}

    def shape(r):
        p = projected.get(r['kind'])
        return {
            'kind': r['kind'], 'calls': r['calls'], 'priorCalls': prior_by_kind.get(r['kind'], 0),
            'sharePct': js_round((1000 * r['calls']) / tot) / 10 if tot else 0,
            'urgent': r['urgent'], 'p50Sec': num(r['p50']), 'p90Sec': num(r['p90']),
            'withinTargetPct': num1(r['within_pct']),
            'predictedCalls': p['predicted'] if p and p.get('predicted') is not None else r['calls'],
            'predictedChangePct': p['changePct'] if p else None,
        }

    fc_total = project_categories([{'key': 'total', 'current': tot, 'prior': prior_total}])[0]
    return {
        'window': {'days': d, 'to': now_iso()},
        'source': 'v_incident_response',
        'filters': envelope(now_f),
        'total': tot,
        'priorTotal': prior_total,
        'top': [shape(r) for r in now_rows[:n]],
        'bottom': [shape(r) for r in reversed(now_rows[-n:])],
        'all': [shape(r) for r in now_rows],
        'forecast': {
            'horizonDays': d,
            'predictedTotal': fc_total['predicted'],
            'predictedChangePct': fc_total['changePct'],
            'method': 'Per call type: %s. Compared against the %d days immediately before this window.' % (fc_total['method'], d),
            'caveats': ['No prior window to compare — every projection is held flat'] if prior_total == 0 else [],
        },
    }


ENDPOINTS = {'almanac': almanac, 'monthly': monthly, 'daily': daily, 'call-types': call_types}


def func(erss_url, read_key, push_key, db_dsn):
    return serve_requests('overview', 'ERSS · Overview', ENDPOINTS, erss_url, read_key, push_key, db_dsn)
