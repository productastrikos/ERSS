# ── ERSS · AI advisory ───────────────────────────────────────────────────────
# The "past incidents" side of the ERSS console's Insights → AI advisory page, computed in
# Astrikos Studio:
#   advisory-past    past P1/P2 incidents with a dispatch and an arrival on record, newest first
#   advisory-retro   for one of them, the forecast the AI would have issued at dispatch, each
#                    item checked against what the record says happened
# Ports of server/services/foresightRetro.js (pastAdvisories, retroForecast) and of the whole
# rules engine it re-runs, server/engines/foresight.js (foresee), with the EngineResult
# envelope of server/lib/result.js, on the ERSS database through a read-only account.
# The live side of the page (services/foresight.js: the current incidents) stays in ERSS.
#
# Timestamps follow what node-postgres and JavaScript do to them, on purpose:
#   a timestamptz becomes a JS Date with whole milliseconds (postgres-date truncates the
#   microseconds), and Date.parse(aDate) goes through Date#toString, which has no
#   milliseconds, so the dispatch instant, the quoted ETA and the arrival used for the
#   arithmetic are whole seconds, while the ISO strings shown keep their milliseconds.

# server/config/jurisdiction.js → jurisdiction.priorities[].targetSec (first-arrival targets).
ADV_TARGET = {'P1': 480, 'P2': 720, 'P3': 1200, 'P4': 2400}
ADV_CLOSED_STATES = "('closed','resolved_on_scene','cancelled','non_emergency')"

_ADV_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


# ── JavaScript dates and strings ─────────────────────────────────────────────

def adv_date_ms(dt):
    """The time value of the JS Date node-postgres builds for a timestamptz (postgres-date:
    1000 * parseFloat('.ffffff'), truncated by Date.UTC)."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    d = dt - _ADV_EPOCH
    whole = d.days * 86400 + d.seconds
    frac = ('%06d' % d.microseconds).rstrip('0')
    ms = int(1000 * float('0.' + frac)) if frac else 0
    return whole * 1000 + ms


def adv_parse_date(dt):
    """Date.parse(aDate): the Date is turned into its toString() first, which drops the ms."""
    ms = adv_date_ms(dt)
    return None if ms is None else (ms // 1000) * 1000


def adv_iso(ms):
    """new Date(ms).toISOString()"""
    t = int(ms)  # TimeClip truncates towards zero
    d = _ADV_EPOCH + timedelta(milliseconds=t)
    return d.strftime('%Y-%m-%dT%H:%M:%S.') + '%03dZ' % (d.microsecond // 1000)


def adv_iso_v(v):
    """foresightRetro's iso(v): a Date (or ms) as ISO, or null."""
    if v is None:
        return None
    if isinstance(v, datetime):
        return adv_iso(adv_date_ms(v))
    if not v:
        return None
    return adv_iso(v)


def adv_parse_iso(s):
    """Date.parse on an ISO string with milliseconds and Z."""
    return parse_ms(s)


def js_str(v):
    """String(v) / a template literal's ${v}."""
    if v is None:
        return 'null'
    if v is True:
        return 'true'
    if v is False:
        return 'false'
    if isinstance(v, float):
        if v != v:
            return 'NaN'
        if v in (math.inf, -math.inf):
            return 'Infinity' if v > 0 else '-Infinity'
        if v == int(v) and abs(v) < 1e21:
            return str(int(v))
        return repr(v)
    return str(v)


# ── The rules engine (server/engines/foresight.js) ───────────────────────────

FORESIGHT_METHOD = 'foresight-rules-v1'
METRES_PER_QUEUED_VEHICLE = 7.5
QUEUE_RISK_DISTANCE_M = 400
ED_ALERT_PCT = 85


def _fs_mmss(sec):
    s = max(0, sec)
    return '%s:%s' % (js_str(math.floor(s / 60)), js_str(js_round(s) % 60).rjust(2, '0'))


def _fs_minutes(sec):
    return max(1, js_round(sec / 60))


def engine_result(value, unit, confidence, window, inputs, factors=None, method=None, caveats=None, meta=None):
    """server/lib/result.js → engineResult"""
    if not method:
        raise ValueError('engineResult: method is required (and must be versioned)')
    if not window or not window.get('from') or not window.get('to'):
        raise ValueError('engineResult(%s): window {from,to} is required' % method)
    if not isinstance(inputs, list) or len(inputs) == 0:
        raise ValueError('engineResult(%s): inputs must name at least one source' % method)
    if confidence is not None and (not is_num(confidence) or confidence < 0 or confidence > 1):
        raise ValueError('engineResult(%s): confidence must be 0..1 or null, got %s' % (method, confidence))
    return {
        'value': value,
        'unit': unit,
        'confidence': confidence,
        'window': window,
        'inputs': inputs,
        'factors': factors if factors is not None else [],
        'method': method,
        'caveats': caveats if caveats is not None else [],
        'meta': meta if meta is not None else {},
        'computedAt': now_iso(),
    }


def foresee(now_ms_, incident, target_sec, dispatch, sector, hospital, signals, calls):
    items = []
    reported_ms = adv_parse_iso(incident['reportedAt'])
    if dispatch['state'] == 'assigned':
        leaves_at_ms = now_ms_
    else:
        leaves_at_ms = dispatch['dueAtMs'] if dispatch.get('dueAtMs') is not None else now_ms_
    prio = js_str(incident['priority'])

    def unit_name():
        for v in (dispatch.get('callsign'), dispatch.get('unitRef')):
            if v is not None:
                return v
        return 'The ambulance'

    # 1 · The response target
    if dispatch.get('arrivesAtMs') is not None and target_sec:
        projected_sec = js_round((dispatch['arrivesAtMs'] - reported_ms) / 1000)
        margin = target_sec - projected_sec
        unit = js_str(unit_name())
        basis = [{'label': 'Projected on scene', 'value': _fs_mmss(projected_sec)},
                 {'label': '%s target' % prio, 'value': _fs_mmss(target_sec)}]
        if margin < 0:
            items.append({
                'key': 'response-target', 'category': 'breach', 'tone': 'bad', 'likelihood': 'likely',
                'expectedAtMs': reported_ms + target_sec * 1000,
                'title': 'Response target will be missed by %s' % _fs_mmss(-margin),
                'detail': '%s is projected on scene %s after the call; the %s target is %s.' % (
                    unit, _fs_mmss(projected_sec), prio, _fs_mmss(target_sec)),
                'basis': basis,
                'suggest': 'Add the nearest rapid-response unit now rather than after the breach alert.',
            })
        elif margin <= target_sec * 0.15:
            items.append({
                'key': 'response-target', 'category': 'breach', 'tone': 'warn', 'likelihood': 'possible',
                'expectedAtMs': reported_ms + target_sec * 1000,
                'title': 'Response target is tight — %s to spare' % _fs_mmss(margin),
                'detail': '%s is projected on scene %s after the call against a %s target. Any traffic delay turns this into a breach alert.' % (
                    unit, _fs_mmss(projected_sec), _fs_mmss(target_sec)),
                'basis': basis,
                'suggest': None,
            })
        else:
            items.append({
                'key': 'response-target', 'category': 'breach', 'tone': 'good', 'likelihood': 'on_track',
                'expectedAtMs': dispatch['arrivesAtMs'],
                'title': 'No breach expected — %s inside the target' % _fs_mmss(margin),
                'detail': '%s is projected on scene %s after the call against a %s %s target.' % (
                    unit, _fs_mmss(projected_sec), _fs_mmss(target_sec), prio),
                'basis': basis,
                'suggest': None,
            })

    # 2 · Coverage
    if sector and sector.get('availableAfter') == 0:
        unit = js_str(unit_name())
        items.append({
            'key': 'coverage-drop', 'category': 'coverage', 'tone': 'warn', 'likelihood': 'likely',
            'expectedAtMs': leaves_at_ms,
            'raised': sector.get('raised'),
            'title': '%s will have no available ambulance' % js_str(sector.get('name')),
            'detail': '%s is the last available ambulance in the sector. The moment it is committed, the next call there waits for a unit from outside.' % unit,
            'basis': [{'label': 'Available once committed', 'value': '0'}, {'label': 'Sector', 'value': sector.get('name')}],
            'suggest': 'Move a spare ambulance from a neighbouring sector into it as this one leaves.',
        })

    # 3 · Hospital load
    if hospital and hospital['projectedPct'] >= ED_ALERT_PCT - 7:
        hot = hospital['projectedPct'] >= ED_ALERT_PCT
        pts = incident.get('patients')
        items.append({
            'key': 'hospital-load', 'category': 'hospital', 'tone': 'warn' if hot else 'info',
            'likelihood': 'likely' if hot else 'possible',
            'expectedAtMs': None, 'when': 'when the crew starts transport',
            'title': '%s ED will be at %s%% when this patient arrives' % (js_str(hospital['name']), js_str(hospital['projectedPct'])),
            'detail': 'It is at %s%% now with %s ambulance%s inbound; %s more %s takes it to %s%% (alert at %s%%).' % (
                js_str(hospital['nowPct']), js_str(hospital['inbound']), '' if hospital['inbound'] == 1 else 's',
                js_str(pts), 'patient' if pts == 1 else 'patients', js_str(hospital['projectedPct']), ED_ALERT_PCT),
            'basis': [{'label': 'Destination', 'value': 'hospital engine pick'},
                      {'label': 'ED now', 'value': '%s%%' % js_str(hospital['nowPct'])},
                      {'label': 'Projected', 'value': '%s%%' % js_str(hospital['projectedPct'])}],
            'suggest': 'The hospital engine re-checks every ED when transport starts and steers the patient elsewhere if the case allows.',
        })

    # The receiving ED is told what is coming, automatically, when transport starts.
    if incident['priority'] == 'P1':
        items.append({
            'key': 'prealert', 'category': 'hospital', 'tone': 'info', 'likelihood': 'likely',
            'expectedAtMs': None, 'when': 'when the crew starts transport',
            'title': 'Hospital pre-alert will be sent%s' % ((' to %s' % js_str(hospital['name'])) if hospital else ''),
            'detail': 'The platform sends it by itself the moment the crew leaves for hospital, so the resus team is ready before the ambulance arrives.',
            'basis': [{'label': 'Trigger', 'value': 'transport starts'}, {'label': 'Priority', 'value': 'P1'}],
            'suggest': None,
        })

    # 4 · The queue behind the obstruction
    qg = signals.get('queueGrowthPerMin')
    if qg and qg >= 6:
        m_per_min = qg * METRES_PER_QUEUED_VEHICLE
        min_to_tail = QUEUE_RISK_DISTANCE_M / m_per_min
        items.append({
            'key': 'queue-secondary', 'category': 'secondary', 'tone': 'warn',
            'likelihood': 'likely' if qg >= 10 else 'possible',
            'expectedAtMs': now_ms_ + min_to_tail * 60000,
            'title': 'A second collision is likely at the tail of the queue',
            'detail': 'The queue is growing %s m a minute behind the obstruction and will reach %s m in about %s min — traffic still approaching at speed is where rear-end shunts start.' % (
                js_str(js_round(m_per_min)), QUEUE_RISK_DISTANCE_M, js_str(_fs_minutes(min_to_tail * 60))),
            'basis': [
                {'label': 'Queue growth', 'value': '+%s vehicles/min%s' % (js_str(qg), (' (%s)' % js_str(signals.get('camera'))) if signals.get('camera') else '')},
                {'label': 'Tail advances', 'value': '%s m/min' % js_str(js_round(m_per_min))},
            ],
            'suggest': 'Ask RTA for queue-warning signs on the approach, and keep a second ambulance in reach.',
        })

    # 5 · More callers
    calls_count = calls.get('count') if calls.get('count') is not None else 0
    if incident.get('source') == 'sensor' and qg and qg >= 6:
        expected = min(8, 1 + js_round(qg / 4))
        more = max(0, expected - calls_count)
        if more > 0:
            items.append({
                'key': 'more-calls', 'category': 'duplicate', 'tone': 'info', 'likelihood': 'likely',
                'expectedAtMs': now_ms_ + 3 * 60000,
                'title': 'About %s more 999 %s about this incident' % (js_str(more), 'call' if more == 1 else 'calls'),
                'detail': 'Motorists stuck in the queue will phone it in. The AI answers each one, links it to this incident by location and time, and opens no second job — no second ambulance goes.',
                'basis': [{'label': 'Queue growth', 'value': '+%s vehicles/min' % js_str(qg)},
                          {'label': 'Calls so far', 'value': js_str(calls_count)}],
                'suggest': None,
            })

    # 6 · Other agencies
    f = calls.get('facts')
    agencies = []
    reasons = []
    if incident.get('kind') == 'rta':
        agencies += ['Police', 'RTA']
        reasons.append('collision with lanes blocked: scene safety and diversion')
    if incident.get('kind') == 'fire_related' or (f and f.get('fire')):
        agencies.append('Civil Defence')
        reasons.append('fire on scene')
    complaint = incident.get('complaint')
    if (f and f.get('trapped')) or re.search(r'trapped|entrap|pinned', complaint if complaint is not None else '', re.I):
        agencies.append('Civil Defence')
        reasons.append('a driver is trapped: extrication')
    if f and f.get('fuel'):
        agencies.append('Civil Defence')
        reasons.append('fuel on the road: fire standby')
    if agencies:
        uniq = list(dict.fromkeys(agencies))
        from_call = bool(f and (f.get('trapped') or f.get('fuel')))
        items.append({
            'key': 'agencies', 'sig': 'agencies:%s' % '+'.join(uniq), 'category': 'agency',
            'tone': 'bad' if from_call else 'info', 'likelihood': 'likely',
            'expectedAtMs': now_ms_ + 90000,
            'title': '%s will be asked to attend' % ' + '.join(uniq),
            'detail': '%s%s.' % ('; '.join(reasons), ' — added by what the caller reported' if from_call else ''),
            'basis': [{'label': a, 'value': 'to be notified'} for a in uniq],
            'suggest': 'Request Civil Defence extrication now; the caller has confirmed the driver cannot get out.' if from_call else None,
        })

    # Soonest first; "when X happens" items after the timed ones; the all-clear last (stable).
    def rank(i):
        return 3 if i['likelihood'] == 'on_track' else 2 if i.get('expectedAtMs') is None else 0
    items = sorted(items, key=lambda i: (rank(i), i['expectedAtMs'] if i.get('expectedAtMs') is not None else 0))

    coming = len([i for i in items if i['likelihood'] != 'on_track'])
    return engine_result(
        value={
            'items': items,
            'comingCount': coming,
            'headline': 'No further alerts expected' if coming == 0
            else '%d alert%s likely as this incident develops' % (coming, '' if coming == 1 else 's'),
        },
        unit=None,
        confidence=None,
        window={'from': incident['reportedAt'], 'to': adv_iso(now_ms_)},
        inputs=[
            {'source': 'dispatch decision (live)', 'rows': 0 if dispatch['state'] == 'none' else 1},
            {'source': 'sector availability', 'rows': 1 if sector else 0},
            {'source': 'hospital ED load', 'rows': 1 if hospital else 0},
            {'source': 'camera signals', 'rows': 1 if qg else 0},
            {'source': '999 calls on this incident', 'rows': calls_count},
        ],
        factors=[{'name': i['key'], 'contribution': 1 / max(1, len(items)),
                  'direction': 'down' if i['tone'] == 'good' else 'up', 'detail': i['title']} for i in items],
        method=FORESIGHT_METHOD,
        caveats=['Rule-based projection from live state, not a trained model',
                 'Traffic, hospital load and handset location are simulated in this build'],
        meta={'rulesBased': True},
    )


# ── Past incidents (server/services/foresightRetro.js) ───────────────────────

def _retro_mmss(s):
    if s is None:
        return '—'
    return '%s:%s' % (js_str(math.floor(abs(s) / 60)), js_str(abs(js_round(s)) % 60).rjust(2, '0'))


def _adv_limit(v):
    """Math.min(Math.max(Number(limit) || 40, 1), 100) — the route already holds it to an int 1..100."""
    try:
        n = float(v) if v is not None and v != '' else 0.0
    except (TypeError, ValueError):
        n = float('nan')
    if n != n or n == 0:
        n = 40
    n = min(max(n, 1), 100)
    if n != int(n):
        raise ValueError('limit must be a whole number from 1 to 100')
    return int(n)


def past_advisories(db, limit=40, priority=None):
    rows = db.query(
        '''SELECT i.ref, i.kind, i.priority::text AS priority, i.chief_complaint AS complaint, i.source, i.reported_at,
            z.name AS zone_name, u.callsign,
            EXTRACT(EPOCH FROM i.first_onscene_at - i.reported_at)::int AS response_sec
       FROM incidents i
       JOIN assignments a ON a.incident_id = i.id AND a.is_primary
       JOIN units u ON u.id = a.unit_id
       LEFT JOIN zones z ON z.id = i.zone_id
      WHERE i.state IN %s AND i.priority IN ('P1','P2')
        AND i.first_onscene_at IS NOT NULL AND a.eta_predicted_at IS NOT NULL
        AND ($2::text IS NULL OR i.priority::text = $2)
      ORDER BY i.reported_at DESC LIMIT $1''' % ADV_CLOSED_STATES,
        [_adv_limit(limit), priority])
    out = []
    for r in rows:
        t = ADV_TARGET.get(r['priority'])
        out.append({
            'ref': r['ref'], 'kind': r['kind'], 'priority': r['priority'], 'complaint': r['complaint'], 'source': r['source'],
            'reportedAt': adv_iso_v(r['reported_at']), 'zoneName': r['zone_name'], 'callsign': r['callsign'],
            'responseSec': r['response_sec'], 'targetSec': t,
            'withinTarget': (r['response_sec'] <= t) if t is not None else None,
        })
    return out


def _adv_one(db, sql, params):
    rows = db.query(sql, params)
    return rows[0] if rows else None


def retro_forecast(db, ref):
    inc = _adv_one(db,
        '''SELECT i.id, i.ref, i.kind, i.priority::text AS priority, i.source, i.reported_at, i.patients_count AS patients,
            i.access_note, i.chief_complaint, i.first_onscene_at, i.closed_at, z.name AS zone_name
       FROM incidents i LEFT JOIN zones z ON z.id = i.zone_id WHERE i.ref = $1''', [ref])
    if not inc or not inc['first_onscene_at']:
        return None
    a = _adv_one(db,
        '''SELECT a.offered_at, a.onscene_at, a.transporting_at, a.at_hospital_at, a.eta_predicted_at,
            u.ref AS unit_ref, u.callsign, h.name AS hospital
       FROM assignments a JOIN units u ON u.id = a.unit_id LEFT JOIN hospitals h ON h.id = a.hospital_id
      WHERE a.incident_id = $1 AND a.is_primary ORDER BY a.offered_at LIMIT 1''', [inc['id']])
    if not a or not a['eta_predicted_at']:
        return None
    agency_rows = db.query(
        '''SELECT ag.code, ag.name, n.notified_at FROM agency_notifications n JOIN agencies ag ON ag.id = n.agency_id
        WHERE n.incident_id = $1 ORDER BY n.notified_at''', [inc['id']])
    try:
        prealert = _adv_one(db, 'SELECT MIN(prealert_sent_at) AS at FROM patients WHERE incident_id = $1', [inc['id']])
    except Exception:
        prealert = None

    at_ms = adv_parse_date(a['offered_at'])
    reported_at = adv_iso_v(inc['reported_at'])
    prio = inc['priority']
    target = ADV_TARGET.get(prio)
    hosp = a['hospital']
    result = foresee(
        now_ms_=at_ms,
        incident={
            'ref': ref, 'kind': inc['kind'], 'priority': prio, 'source': inc['source'], 'reportedAt': reported_at,
            'patients': inc['patients'] or 1, 'accessNote': inc['access_note'], 'complaint': inc['chief_complaint'],
        },
        target_sec=target,
        dispatch={'state': 'assigned', 'dueAtMs': None, 'unitRef': a['unit_ref'], 'callsign': a['callsign'],
                  'arrivesAtMs': adv_parse_date(a['eta_predicted_at'])},
        sector=None,
        # The ED's load at the time is not on record: the destination is named, the load rule stays silent.
        hospital={'name': hosp, 'nowPct': 0, 'projectedPct': 0, 'inbound': 0} if hosp else None,
        signals={'queueGrowthPerMin': None, 'camera': None},
        calls={'count': 0, 'facts': None},
    )

    actual_sec = js_round((adv_parse_date(inc['first_onscene_at']) - adv_parse_date(inc['reported_at'])) / 1000)
    agencies = [r['name'] if r['name'] is not None else r['code'] for r in agency_rows]

    def outcome(item):
        if item['key'] == 'response-target':
            breached = target is not None and actual_sec > target
            said_late = item['likelihood'] != 'on_track'
            if breached:
                gap = '%s past' % _retro_mmss(actual_sec - target)
            else:
                # JS: null - n is -n
                gap = '%s inside' % _retro_mmss((target if target is not None else 0) - actual_sec)
            return {
                'verdict': 'right' if said_late == breached else 'wrong',
                'text': 'Arrived %s after the call — %s the %s target. The AI said %s.' % (
                    _retro_mmss(actual_sec), gap, js_str(prio), 'it would be late' if said_late else 'on time'),
            }
        if item['key'] == 'prealert':
            if prealert and prealert['at']:
                return {'verdict': 'right', 'text': 'Pre-alert sent%s at %s UTC.' % (
                    (' to %s' % js_str(hosp)) if hosp else '', adv_iso_v(prealert['at'])[11:19])}
            if a['transporting_at']:
                return {'verdict': 'partly', 'text': 'Patient taken to %s; no pre-alert is on record.' % js_str(hosp if hosp is not None else 'hospital')}
            return {'verdict': 'wrong', 'text': 'No transport — treated on scene, so no pre-alert went.'}
        if item['key'] == 'agencies':
            if not agencies:
                return {'verdict': 'wrong', 'text': 'No other agency was notified.'}
            m = re.match(r'^(.*) will be asked', item['title'])
            asked = m.group(1).split(' + ') if m else []
            known = [('%s %s' % (r['name'] if r['name'] is not None else '', r['code'] if r['code'] is not None else '')).lower()
                     for r in agency_rows]
            got = [x for x in asked if any(x.lower().split(' ')[0] in g for g in known)]
            if asked and len(got) == len(asked):
                verdict = 'right'
            elif got:
                verdict = 'partly'
            else:
                verdict = 'wrong'
            return {'verdict': verdict, 'text': 'Notified: %s.' % ', '.join('' if x is None else js_str(x) for x in agencies)}
        return {'verdict': 'unknown', 'text': 'Not checkable from the record.'}

    items = []
    for i in result['value']['items']:
        o = dict(i)
        o['expectedAt'] = adv_iso(i['expectedAtMs']) if i.get('expectedAtMs') else None
        o['outcome'] = outcome(i)
        items.append(o)
    checked = [i for i in items if i['outcome']['verdict'] != 'unknown']

    unit_label = a['callsign'] if a['callsign'] is not None else a['unit_ref']
    timeline = [
        {'label': 'Call received', 'at': reported_at},
        {'label': '%s dispatched — the forecast is issued here' % js_str(unit_label), 'at': adv_iso_v(a['offered_at']), 'key': True},
        {'label': 'ETA quoted at dispatch', 'at': adv_iso_v(a['eta_predicted_at'])},
        {'label': 'On scene', 'at': adv_iso_v(a['onscene_at'])},
    ]
    if a['transporting_at']:
        timeline.append({'label': 'Transporting%s' % ((' to %s' % js_str(hosp)) if hosp else ''), 'at': adv_iso_v(a['transporting_at'])})
    if a['at_hospital_at']:
        timeline.append({'label': 'At hospital', 'at': adv_iso_v(a['at_hospital_at'])})
    for r in agency_rows:
        timeline.append({'label': '%s notified' % js_str(r['name'] if r['name'] is not None else r['code']),
                         'at': adv_iso_v(r['notified_at'])})
    timeline.append({'label': 'Closed', 'at': adv_iso_v(inc['closed_at'])})
    timeline = sorted([x for x in timeline if x['at']], key=lambda x: adv_parse_iso(x['at']))

    value = dict(result['value'])
    value.update({
        'incidentRef': ref, 'at': adv_iso(at_ms), 'closed': True, 'retro': True, 'items': items,
        'incident': {'ref': ref, 'kind': inc['kind'], 'priority': prio, 'complaint': inc['chief_complaint'],
                     'source': inc['source'], 'zoneName': inc['zone_name'], 'reportedAt': reported_at},
        'score': {
            'right': len([i for i in checked if i['outcome']['verdict'] == 'right']),
            'partly': len([i for i in checked if i['outcome']['verdict'] == 'partly']),
            'checked': len(checked),
        },
        'timeline': timeline,
    })
    out = dict(result)
    out['value'] = value
    out['caveats'] = result['caveats'] + ['rebuilt from the record: re-run with what was known at dispatch, then checked against what happened']
    return out


# ── The endpoints ────────────────────────────────────────────────────────────

def advisory_past(db, knobs, filters):
    """GET /live/advisory/past → { incidents }. The page's filter bar does not apply here."""
    knobs = knobs or {}
    priority = knobs.get('priority')
    if priority == '':
        priority = None
    if priority is not None and priority not in ('P1', 'P2'):
        raise ValueError('priority must be P1 or P2')
    return {'incidents': past_advisories(db, limit=knobs.get('limit', 40), priority=priority)}


def advisory_retro(db, knobs, filters):
    """GET /live/incidents/:ref/foresight/retro. None where ERSS answers 404."""
    ref = (knobs or {}).get('ref')
    if not ref:
        return None
    return retro_forecast(db, str(ref))


ENDPOINTS = {'advisory-past': advisory_past, 'advisory-retro': advisory_retro}


def func(erss_url, read_key, push_key, db_dsn):
    return serve_requests('advisory', 'ERSS · AI advisory', ENDPOINTS, erss_url, read_key, push_key, db_dsn)
