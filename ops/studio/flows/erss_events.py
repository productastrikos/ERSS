# ── ERSS · Events ────────────────────────────────────────────────────────────
# The medical-cover plan on the ERSS console's Events page (planned mass gatherings),
# computed in Astrikos Studio:
#   event-plan   one event's plan: the crowd slot by slot, the exits on the way out, the
#                patient load, the ambulances and posts it needs, where to stand the posts
#                in each phase (build-up, peak, egress) and the moves between phases, with
#                the call hotspots, nearby stations, nearest hospitals and the event's map.
# Ports of server/services/events.js (planFor: history, stations, the decoration of the
# plan) and server/engines/eventPlan.js (planEvent) with server/engines/crowd.js
# (classifyDensity, chokePoint), on the ERSS database through a read-only account.
#
# Not here, on purpose: the plan's `summary` (approval, live/upcoming status) — ERSS adds
# that when it serves the plan, since it holds the approvals — and the five-minute cache.
#
# The event's permit facts and the hospital list live in ERSS's code, not its database:
# they are read from the ERSS adapter, GET /api/studio/event-inputs?ref=<ref>, which
# answers {"event": <EVENTS entry>, "hospitals": <HOSPITALS minus children-only>}.
#
# Distances: metres() is the haversine of eventPlan.js. Node's Math.sin / cos / asin are
# fdlibm, and the platform libm differs from them in the last bit often enough (about one
# cos in twenty-five at Dubai's latitude) to move a rounded distance, so the fdlibm kernels
# are ported below and used for every angle a Dubai plan meets (|x| < π/4, asin below ½).

import struct
import urllib.error
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_EVEN

EV_GST = 'Asia/Dubai'
EV_HISTORY_MONTHS = 24
EV_HISTORY_RADIUS_M = 1800
EV_CELL_DEG = 0.0015            # ≈ 150 m
EV_NEAR_STATION_M = 2500

EV_METHOD = 'event-cover-v1'
EV_RATES = {
    'pprPer1000': 0.8,
    'transportShare': 0.08,
    'cycleHours': 1.5,
    'perPost': 45000,
    'maxPosts': 7,
    'crowdSpeedMps': 1.9,
    'roadFactor': 1.35,
    'roadKmh': 40,
}
EV_LOS_WEIGHT = {'A': 0.6, 'B': 0.8, 'C': 1, 'D': 1.3, 'E': 1.7, 'F': 2.2}
EV_SLOT_MIN = 15
EV_MIN_GAIN = 0.03
EV_FRUIN = [('A', 0.08), ('B', 0.27), ('C', 0.43), ('D', 0.72), ('E', 1.08), ('F', math.inf)]
EV_PHASES = [('buildup', 'Build-up'), ('peak', 'Peak'), ('egress', 'Egress')]
EV_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


# ── JavaScript numbers, exactly ──────────────────────────────────────────────

def ev_round(x):
    """Math.round, exact for every double (floor(x + 0.5) is off for 0.49999999999999994)."""
    f = math.floor(x)
    return int(f) + (1 if x - f >= 0.5 else 0)


def ev_fixed(x, d):
    """Number.prototype.toFixed: the exact binary value, halves away from zero."""
    neg = x < 0
    v = Decimal(-x if neg else x).quantize(Decimal(1).scaleb(-d), rounding=ROUND_HALF_UP)
    s = format(v, 'f')
    return '-' + s if neg else s


def ev_fixed_num(x, d):
    """+x.toFixed(d) — a -0 result is a plain 0, as JSON.stringify writes it."""
    return float(ev_fixed(x, d)) + 0.0


def ev_str(x):
    """String(number), as a template literal writes it."""
    if x is None:
        return 'null'
    if isinstance(x, bool):
        return 'true' if x else 'false'
    if isinstance(x, int):
        return str(x)
    if isinstance(x, str):
        return x
    if math.isnan(x):
        return 'NaN'
    if math.isinf(x):
        return 'Infinity' if x > 0 else '-Infinity'
    if x == 0:
        return '0'
    sign = '-' if x < 0 else ''
    mant, _, exp = repr(abs(x)).partition('e')
    ip, _, fp = mant.partition('.')
    alld = (ip + fp).lstrip('0')
    digits = alld.rstrip('0')
    k = len(digits)
    n = k + (int(exp) if exp else 0) - len(fp) + (len(alld) - k)
    if k <= n <= 21:
        out = digits + '0' * (n - k)
    elif 0 < n <= 21:
        out = digits[:n] + '.' + digits[n:]
    elif -6 < n <= 0:
        out = '0.' + '0' * (-n) + digits
    else:
        e = n - 1
        out = digits[0] + ('.' + digits[1:] if k > 1 else '') + 'e' + ('+' if e >= 0 else '-') + str(abs(e))
    return sign + out


def ev_locale(x):
    """Number.prototype.toLocaleString('en'): grouped thousands, at most three decimals."""
    if isinstance(x, float) and x.is_integer():
        x = int(x)
    if isinstance(x, int):
        return format(x, ',')
    v = Decimal(x).quantize(Decimal('0.001'), rounding=ROUND_HALF_EVEN)
    s = format(v, ',f')
    if '.' in s:
        s = s.rstrip('0').rstrip('.')
    return s


def ev_iso(ms):
    """new Date(ms).toISOString(), on whole milliseconds."""
    d = EV_EPOCH + timedelta(milliseconds=int(ms))
    return d.strftime('%Y-%m-%dT%H:%M:%S.') + '%03dZ' % (d.microsecond // 1000)


def ev_pg_ms(dt):
    """What node-postgres makes of a timestamptz: whole seconds, plus the fraction Postgres
    prints (trailing zeros dropped) as 1000 * parseFloat(fraction), cut to whole ms."""
    whole = dt.replace(microsecond=0)
    secs = (whole - EV_EPOCH) // timedelta(seconds=1)
    frac = ('%06d' % dt.microsecond).rstrip('0')
    ms = math.trunc(1000 * float('0.' + frac)) if frac else 0
    return secs * 1000 + ms


def ev_gst_clock(iso):
    return ev_iso(parse_ms(iso) + 4 * 3600000)[11:16]


# ── fdlibm, as V8 runs it (Math.sin, Math.cos, Math.asin) ────────────────────

def _ev_hi(x):
    return struct.unpack('<Q', struct.pack('<d', x))[0] >> 32


def _ev_from_hi(h):
    return struct.unpack('<d', struct.pack('<Q', (h & 0xffffffff) << 32))[0]


_EV_S = (-1.66666666666666324348e-01, 8.33333333332248946124e-03, -1.98412698298579493134e-04,
         2.75573137070700676789e-06, -2.50507602534068634195e-08, 1.58969099521155010221e-10)
_EV_C = (4.16666666666666019037e-02, -1.38888888888741095749e-03, 2.48015872894767294178e-05,
         -2.75573143513906633035e-07, 2.08757232129817482790e-09, -1.13596475577881948265e-11)
_EV_PS = (1.66666666666666657415e-01, -3.25565818622400915405e-01, 2.01212532134862925881e-01,
          -4.00555345006794114027e-02, 7.91534994289814532176e-04, 3.47933107596021167570e-05)
_EV_QS = (-2.40339491173441421878e+00, 2.02094576023350569471e+00, -6.88283971605453293030e-01,
          7.70381505559019352791e-02)


def ev_sin(x):
    ix = _ev_hi(x) & 0x7fffffff
    if ix > 0x3fe921fb:                 # beyond π/4: never for a plan in Dubai
        return math.sin(x)
    if ix < 0x3e400000:
        return x
    S1, S2, S3, S4, S5, S6 = _EV_S
    z = x * x
    v = z * x
    r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)))
    return x + v * (S1 + z * r)


def ev_cos(x):
    ix = _ev_hi(x) & 0x7fffffff
    if ix > 0x3fe921fb:                 # beyond π/4 (latitude above 45°): never in Dubai
        return math.cos(x)
    if ix < 0x3e400000:
        return 1.0
    C1, C2, C3, C4, C5, C6 = _EV_C
    z = x * x
    r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))))
    if ix < 0x3FD33333:
        return 1.0 - (0.5 * z - (z * r - x * 0.0))
    qx = 0.28125 if ix > 0x3fe90000 else _ev_from_hi(ix - 0x00200000)
    hz = 0.5 * z - qx
    a = 1.0 - qx
    return a - (hz - (z * r - x * 0.0))


def ev_asin(x):
    ix = _ev_hi(x) & 0x7fffffff
    if ix >= 0x3fe00000:                # half a radian: thousands of km, never here
        return math.asin(x)
    if ix < 0x3e400000:
        return x
    p0, p1, p2, p3, p4, p5 = _EV_PS
    q1, q2, q3, q4 = _EV_QS
    t = x * x
    p = t * (p0 + t * (p1 + t * (p2 + t * (p3 + t * (p4 + t * p5)))))
    q = 1.0 + t * (q1 + t * (q2 + t * (q3 + t * q4)))
    return x + x * (p / q)


def ev_metres(a, b):
    R = 6371000
    d_lat = ((b['lat'] - a['lat']) * math.pi) / 180
    d_lng = ((b['lng'] - a['lng']) * math.pi) / 180
    sl = ev_sin(d_lat / 2)
    sg = ev_sin(d_lng / 2)
    s = sl * sl + ev_cos((a['lat'] * math.pi) / 180) * ev_cos((b['lat'] * math.pi) / 180) * (sg * sg)
    return 2 * R * ev_asin(math.sqrt(s))


def ev_wsum(points):
    s = 0
    for p in points:
        s = s + p['weight']
    return s


# ── The crowd (eventPlan.js §1, crowd.js) ────────────────────────────────────

def ev_classify(density):
    for band, mx in EV_FRUIN:
        if density <= mx:
            return band
    return EV_FRUIN[-1][0]


def ev_choke(width_m, inflow):
    capacity = width_m * 1.3
    return {
        'capacityPersonsPerSec': ev_fixed_num(capacity, 2),
        'exceeded': inflow > capacity,
        'marginPct': ev_fixed_num(100 * (inflow - capacity) / capacity, 1),
    }


def ev_on_site(profile, mn):
    if mn <= profile[0][0]:
        return profile[0][1]
    for i in range(1, len(profile)):
        m1, v1 = profile[i][0], profile[i][1]
        m0, v0 = profile[i - 1][0], profile[i - 1][1]
        if mn <= m1:
            return v0 + ((v1 - v0) * (mn - m0)) / (m1 - m0)
    return profile[-1][1]


def ev_phase_of(event, mn):
    if mn >= event['egress']['fromMin']:
        return 'egress'
    if mn >= -90:
        return 'peak'
    return 'buildup'


def ev_timeline(event):
    focus = parse_ms(event['focusAt'])
    fr = ev_round((parse_ms(event['opensAt']) - focus) / 60000)
    to = ev_round((parse_ms(event['endsAt']) - focus) / 60000)
    slots = []
    m = fr
    while m <= to:
        share = ev_on_site(event['profile'], m)
        people = ev_round(event['attendance'] * share)
        zones = []
        for z in event['zones']:
            persons = ev_round(people * z['share'])
            density = persons / z['areaM2']
            zones.append({'ref': z['ref'], 'persons': persons, 'density': ev_fixed_num(density, 3),
                          'los': ev_classify(density)})
        slots.append({'min': m, 'at': ev_iso(focus + m * 60000), 'phase': ev_phase_of(event, m),
                      'people': people, 'zones': zones})
        m += EV_SLOT_MIN
    return slots


def ev_egress_load(event):
    eg = event['egress']
    leaving = event['attendance'] * ev_on_site(event['profile'], eg['fromMin']) * eg['shareInFirst45']
    out = []
    for x in event['exits']:
        inflow = (leaving * x['share']) / (45 * 60)
        row = {'ref': x['ref'], 'name': x['name'], 'lng': x['lng'], 'lat': x['lat'], 'widthM': x['widthM'],
               'inflowPerSec': ev_fixed_num(inflow, 1)}
        row.update(ev_choke(x['widthM'], inflow))
        out.append(row)
    return out


# ── The patients (§2) ────────────────────────────────────────────────────────

def ev_patient_load(event, slots):
    multiplier = 1
    for r in event['risks']:
        multiplier = multiplier * r['multiplier']
    presentations = ev_round((event['attendance'] / 1000) * EV_RATES['pprPer1000'] * multiplier)
    transports = max(1, ev_round(presentations * EV_RATES['transportShare']))
    w = [s['people'] * (1.5 if s['phase'] == 'egress' else 1) for s in slots]
    tot = 0
    for x in w:
        tot = tot + x
    tot = tot or 1
    per_slot = [(presentations * x) / tot for x in w]
    step = 60 // EV_SLOT_MIN
    per_hour = []
    for i in range(len(per_slot)):
        acc = 0
        for v in per_slot[i:i + step]:
            acc = acc + v
        per_hour.append(acc)
    top = per_hour[0]
    for v in per_hour:
        top = max(top, v)
    peak_idx = per_hour.index(top)
    return {
        'presentations': presentations, 'transports': transports,
        'multiplier': ev_fixed_num(multiplier, 2), 'peakPerHour': ev_round(per_hour[peak_idx]),
        'peakAt': slots[peak_idx]['at'] if peak_idx < len(slots) else None,
        'curve': [{'at': s['at'], 'perHour': ev_fixed_num(per_hour[i], 1)} for i, s in enumerate(slots)],
    }


# ── The resources (§3) ───────────────────────────────────────────────────────

def ev_resources(event, patients, peak_slot):
    peak_transports = patients['peakPerHour'] * EV_RATES['transportShare']
    ambulances = max(2, math.ceil(peak_transports * EV_RATES['cycleHours']) + 1)
    hot_zones = len([z for z in peak_slot['zones'] if z['los'] in ('E', 'F')])
    posts = min(len(event['sites']), EV_RATES['maxPosts'],
                max(2, ev_round(event['attendance'] / EV_RATES['perPost']) + 1))
    return {'ambulances': ambulances, 'posts': posts, 'bikeTeams': max(2, hot_zones * 2),
            'treatmentTents': max(1, math.ceil(event['attendance'] / 100000))}


# ── The posts (§4) ───────────────────────────────────────────────────────────

def ev_demand_points(event, slots, exits, hotspots, phase):
    top = None
    for s in slots:
        if s['phase'] == phase and s['people'] > (top['people'] if top else -1):
            top = s
    mix = {'crowd': 0.4, 'exits': 0.4, 'history': 0.2} if phase == 'egress' else {'crowd': 0.7, 'exits': 0, 'history': 0.3}

    crowd = []
    for z in (top['zones'] if top else []):
        zone = next(x for x in event['zones'] if x['ref'] == z['ref'])
        crowd.append({'kind': 'crowd', 'ref': z['ref'], 'name': zone['name'], 'lng': zone['lng'], 'lat': zone['lat'],
                      'raw': z['persons'] * EV_LOS_WEIGHT[z['los']], 'los': z['los']})
    ex = [{'kind': 'exit', 'ref': x['ref'], 'name': x['name'], 'lng': x['lng'], 'lat': x['lat'],
           'raw': x['inflowPerSec'] * (2 if x['exceeded'] else 1)} for x in exits] if mix['exits'] else []
    hist = [{'kind': 'history', 'ref': 'H-%d' % i, 'name': 'Call hotspot', 'lng': h['lng'], 'lat': h['lat'],
             'raw': h['calls'] + h['urgent']} for i, h in enumerate(hotspots)]

    def norm(arr, share):
        sm = 0
        for p in arr:
            sm = sm + p['raw']
        return [dict(p, weight=(share * p['raw']) / sm) for p in arr] if sm else []

    return top, norm(crowd, mix['crowd']) + norm(ex, mix['exits']) + norm(hist, mix['history'])


def ev_pick_posts(sites, points, k, reach_m):
    covered = []                        # point indices, in the order they were covered (a JS Set)
    is_covered = set()
    chosen = []
    for _ in range(k):
        best = None
        for s in sites:
            if any(c['ref'] == s['ref'] for c in chosen):
                continue
            near = [i for i, p in enumerate(points) if i not in is_covered and ev_metres(s, p) <= reach_m]
            gain = 0
            for i in near:
                gain = gain + points[i]['weight']
            if not best or gain > best['gain']:
                best = {'site': s, 'gain': gain, 'near': near}
        if not best or best['gain'] < EV_MIN_GAIN:
            break
        for i in best['near']:
            if i not in is_covered:
                is_covered.add(i)
                covered.append(i)
        chosen.append(dict(best['site'], gain=best['gain'], near=[points[i] for i in best['near']]))
    share = 0
    for i in covered:
        share = share + points[i]['weight']
    return chosen, share


def ev_baseline_cover(stations, points, reach_m):
    return ev_wsum([p for p in points if any(ev_metres(s, p) <= reach_m for s in stations)])


def ev_crew_for(gain):
    if gain >= 0.2:
        return {'als': 1, 'bls': 1, 'bikes': 2, 'label': '1 ALS + 1 BLS + 2 bike teams'}
    if gain >= 0.1:
        return {'als': 1, 'bls': 0, 'bikes': 1, 'label': '1 ALS + 1 bike team'}
    return {'als': 0, 'bls': 1, 'bikes': 1, 'label': '1 BLS + 1 bike team'}


def ev_nearest(lst, p):
    rows = sorted((dict(x, distanceM=ev_round(ev_metres(x, p))) for x in lst), key=lambda x: x['distanceM'])
    return rows[0] if rows else None


def ev_plan(event, hotspots, stations, hospitals, history_window, history_calls, now):
    """planEvent (engines/eventPlan.js)."""
    R = EV_RATES
    slots = ev_timeline(event)
    exits = ev_egress_load(event)
    patients = ev_patient_load(event, slots)
    peak_slot = slots[0]
    for s in slots:
        if s['people'] > peak_slot['people']:
            peak_slot = s
    need = ev_resources(event, patients, peak_slot)
    reach_m = event['reachM'] if event.get('reachM') is not None else ev_round(R['crowdSpeedMps'] * 240)
    near_stations = [s for s in stations if ev_metres(s, event['focus']) <= EV_NEAR_STATION_M]

    phases = []
    for key, label in EV_PHASES:
        at_peak, points = ev_demand_points(event, slots, exits, hotspots, key)
        chosen, covered_share = ev_pick_posts(event['sites'], points, need['posts'], reach_m)
        first_slot = next((s for s in slots if s['phase'] == key), None)
        posts = []
        for i, s in enumerate(chosen):
            hospital = ev_nearest(hospitals, s)
            station = ev_nearest(near_stations if near_stations else stations, s)

            def by(kind, s=s):
                return ev_round(100 * ev_wsum([p for p in s['near'] if p['kind'] == kind]))
            post = {'rank': i + 1, 'ref': s['ref'], 'name': s['name'], 'lng': s['lng'], 'lat': s['lat']}
            if 'access' in s:
                post['access'] = s['access']
            road_km = (hospital['distanceM'] * R['roadFactor']) / 1000 if hospital else None
            post.update({
                'coversPct': ev_round(s['gain'] * 100),
                'covers': {'crowd': by('crowd'), 'exits': by('exit'), 'history': by('history')},
                'areas': [p['name'] for p in s['near'] if p['kind'] != 'history'],
                'hotspotsInReach': len([p for p in s['near'] if p['kind'] == 'history']),
                'crew': ev_crew_for(s['gain']),
                'from': {'ref': station['ref'], 'name': station['name'], 'lng': station['lng'], 'lat': station['lat'],
                         'distanceM': station['distanceM']} if station else None,
                'hospital': {
                    'ref': hospital['ref'], 'name': hospital['name'], 'lng': hospital['lng'], 'lat': hospital['lat'],
                    'roadKm': ev_fixed_num(road_km, 1),
                    'minutes': ev_round((road_km / R['roadKmh']) * 60),
                } if hospital else None,
            })
            posts.append(post)
        phases.append({
            'key': key, 'label': label,
            'from': first_slot['at'] if first_slot else None,
            'peopleAtPeak': at_peak['people'] if at_peak else 0,
            'coveredPct': ev_round(covered_share * 100),
            'baselinePct': ev_round(ev_baseline_cover(near_stations, points, reach_m) * 100),
            'posts': posts,
            'demand': [{'kind': p['kind'], 'ref': p['ref'], 'name': p['name'], 'lng': p['lng'], 'lat': p['lat'],
                        'weight': ev_fixed_num(p['weight'], 4), 'los': p.get('los')} for p in points],
        })

    # What changes between phases: a post that appears is a move the crews must make.
    moves = []
    for i in range(1, len(phases)):
        before = {p['ref'] for p in phases[i - 1]['posts']}
        after = {p['ref'] for p in phases[i]['posts']}
        added = [p for p in phases[i]['posts'] if p['ref'] not in before]
        freed = [p for p in phases[i - 1]['posts'] if p['ref'] not in after]
        for j, to in enumerate(added):
            fj = freed[j] if j < len(freed) else None
            moves.append({
                'at': phases[i]['from'], 'phase': phases[i]['key'],
                'from': {'ref': fj['ref'], 'name': fj['name'], 'lng': fj['lng'], 'lat': fj['lat']} if fj else None,
                'to': {'ref': to['ref'], 'name': to['name'], 'lng': to['lng'], 'lat': to['lat']},
            })

    peak = next((p for p in phases if p['key'] == 'peak'), None)
    worst_zone = sorted(peak_slot['zones'], key=lambda z: -z['density'])[0]
    wz_event = next((z for z in event['zones'] if z['ref'] == worst_zone['ref']), None)
    worst_zone_name = wz_event['name'] if wz_event else None
    first_f = next((s for s in slots if any(z['los'] == 'F' for z in s['zones'])), None)
    chokes = sorted([x for x in exits if x['exceeded']], key=lambda x: -x['marginPct'])
    near_hospital = ev_nearest(hospitals, event['focus'])

    findings = []
    if first_f:
        findings.append({
            'key': 'crush', 'tone': 'bad', 'at': first_f['at'],
            'title': '%s reaches Fruin level %s at peak' % (ev_str(worst_zone_name) if worst_zone_name is not None else 'undefined', worst_zone['los']),
            'detail': '%s people on %s m² (%s per m²). First area into level F from the time shown.' % (
                ev_locale(worst_zone['persons']), ev_locale(wz_event['areaM2']), ev_str(worst_zone['density'])),
            'suggest': 'Stand a post with a bike team inside reach of this area before the crowd closes the access.',
        })
    egress = next((p for p in phases if p['key'] == 'egress'), None)
    for x in chokes[:2]:
        findings.append({
            'key': 'choke-%s' % x['ref'], 'tone': 'bad', 'at': egress['from'] if egress else None,
            'title': '%s runs %s%% over capacity on the way out' % (x['name'], ev_str(x['marginPct'])),
            'detail': '%s people/s arriving at a %s m walkway that clears %s/s.' % (
                ev_str(x['inflowPerSec']), ev_str(x['widthM']), ev_str(x['capacityPersonsPerSec'])),
            'suggest': 'Move a post to this exit for the egress phase; ask RTA to meter the platform.',
        })
    findings.append({
        'key': 'load', 'tone': 'warn', 'at': patients['peakAt'],
        'title': 'About %s people will need care; %s to hospital' % (ev_str(patients['presentations']), ev_str(patients['transports'])),
        'detail': '%s per 1,000 attendees × %s for %s. Busiest hour ≈ %s patients.' % (
            ev_str(R['pprPer1000']), ev_str(patients['multiplier']),
            ', '.join(r['label'].lower() for r in event['risks']), ev_str(patients['peakPerHour'])),
        'suggest': 'Field %s ambulances, %s bike teams and %s treatment tent%s.' % (
            ev_str(need['ambulances']), ev_str(need['bikeTeams']), ev_str(need['treatmentTents']),
            's' if need['treatmentTents'] > 1 else ''),
    })
    if history_calls > 0:
        findings.append({
            'key': 'history', 'tone': 'info', 'at': None,
            'title': '%s past calls in the event area at these hours' % ev_locale(history_calls),
            'detail': '%d hotspot cells from the call history are weighted into every post.' % len(hotspots),
            'suggest': 'Posts are biased toward the streets that already generate calls at this time of day.',
        })
    if peak:
        findings.append({
            'key': 'cover', 'tone': 'good' if peak['coveredPct'] >= 80 else 'warn', 'at': peak['from'],
            'title': 'The plan reaches %s%% of predicted demand within %s min — stations alone reach %s%%' % (
                ev_str(peak['coveredPct']), ev_str(ev_round(reach_m / R['crowdSpeedMps'] / 60)), ev_str(peak['baselinePct'])),
            'detail': '%d posts at peak, %s m reach each through the crowd.' % (len(peak['posts']), ev_str(reach_m)),
            'suggest': None,
        })
    if near_hospital:
        beds = near_hospital.get('edBeds')
        findings.append({
            'key': 'hospital', 'tone': 'info', 'at': None,
            'title': 'Nearest emergency department: %s, %s km by road' % (
                ev_str(near_hospital['name']), ev_fixed((near_hospital['distanceM'] * R['roadFactor']) / 1000, 1)),
            'detail': '%s ED beds. Pre-alert it for a mass-gathering surge from %s GST.' % (
                '—' if beds is None else ev_str(beds), ev_gst_clock(ev_iso(parse_ms(event['focusAt']) - 60 * 60000))),
            'suggest': 'Send the hospital pre-alert with the expected transport count.',
        })

    worst = dict(worst_zone)
    if worst_zone_name is not None:
        worst['name'] = worst_zone_name
    return {
        'value': {
            'event': {k: event[k] for k in ('ref', 'name', 'focusAt', 'opensAt', 'endsAt', 'attendance')},
            'reachM': reach_m, 'need': need, 'patients': patients, 'exits': exits, 'slots': slots,
            'phases': phases, 'moves': moves, 'findings': findings,
            'peak': {'at': peak_slot['at'], 'people': peak_slot['people'], 'worstZone': worst},
        },
        'unit': 'plan',
        'confidence': None,
        'window': history_window if history_window is not None else {'from': event['opensAt'], 'to': event['endsAt']},
        'inputs': [
            {'source': 'events:permit', 'rows': 1},
            {'source': 'incidents:history', 'rows': history_calls},
            {'source': 'stations', 'rows': len(stations)},
            {'source': 'hospitals', 'rows': len(hospitals)},
        ],
        'factors': [
            {'name': 'Predicted crowd density', 'contribution': 0.55, 'direction': 'up', 'detail': 'Fruin level of service per viewing area'},
            {'name': 'Exit choke points', 'contribution': 0.25, 'direction': 'up', 'detail': 'Inflow against walkway capacity during egress'},
            {'name': 'Historical call hotspots', 'contribution': 0.2, 'direction': 'up', 'detail': 'Past calls at the same hours near the venue'},
        ],
        'method': EV_METHOD,
        'caveats': [
            "rules over the organiser's figures and the call history — not a trained model",
            "patient rate %s/1,000 and transport share %s%% are mass-gathering planning figures, raised by the event's named risk factors" % (
                ev_str(R['pprPer1000']), ev_str(R['transportShare'] * 100)),
            'walking reach is straight-line; barriers and one-way crowd flow are not modelled',
        ],
        'meta': {'rulesBased': True},
        'computedAt': ev_iso(now),
    }


# ── The inputs (services/events.js) ──────────────────────────────────────────

def ev_gst_hours(event):
    """The GST hours of the day the event runs across — the history is read at those hours only."""
    hours = []
    t = parse_ms(event['opensAt'])
    end = parse_ms(event['endsAt'])
    while t <= end:
        h = int(ev_iso(t + 4 * 3600000)[11:13])
        if h not in hours:
            hours.append(h)
        t += 30 * 60000
    return hours


def ev_history(db, event):
    params = [event['focus']['lng'], event['focus']['lat'], EV_HISTORY_RADIUS_M, ev_gst_hours(event), EV_CELL_DEG]
    where = '''ST_DWithin(i.geom::geography, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, $3)
     AND i.reported_at >= now() - interval '%d months'
     AND EXTRACT(HOUR FROM i.reported_at AT TIME ZONE '%s')::int = ANY($4::int[])''' % (EV_HISTORY_MONTHS, EV_GST)
    cells = db.query(
        '''SELECT round(ST_X(i.geom) / $5) * $5 AS lng, round(ST_Y(i.geom) / $5) * $5 AS lat,
              COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE i.priority IN ('P1','P2'))::int AS urgent
         FROM incidents i WHERE %s
        GROUP BY 1, 2 ORDER BY calls DESC LIMIT 30''' % where, params)
    t = db.query('''SELECT COUNT(*)::int AS calls, MIN(i.reported_at) AS "from", MAX(i.reported_at) AS "to"
                  FROM incidents i WHERE %s''' % where, params[:4])[0]
    return {
        'hotspots': [{'lng': float(r['lng']), 'lat': float(r['lat']), 'calls': r['calls'], 'urgent': r['urgent']} for r in cells],
        'calls': t['calls'],
        'window': {'from': ev_iso(ev_pg_ms(t['from'])), 'to': ev_iso(ev_pg_ms(t['to']))} if t['from'] else None,
    }


def ev_stations(db):
    return db.query(
        '''SELECT s.ref, s.name, ST_X(s.geom) AS lng, ST_Y(s.geom) AS lat
       FROM stations s JOIN agencies a ON a.id = s.agency_id
      WHERE a.code = 'DCAS' AND s.dispatchable''')


def event_plan(db, knobs, filters, erss, now=None):
    """planFor(ref) without the summary and the cache. `now` (ms) only stamps computedAt;
    it defaults to the real clock."""
    ref = (knobs or {}).get('ref')
    if not ref:
        return None
    try:
        inputs = erss.get('/event-inputs', ref=ref)
    except urllib.error.HTTPError as err:
        if err.code == 404:
            return None
        raise
    event = (inputs or {}).get('event')
    if not event or event.get('ref') != ref:
        return None
    hospitals = inputs.get('hospitals') or []

    h = ev_history(db, event)
    s = ev_stations(db)
    plan = ev_plan(event, h['hotspots'], s, hospitals, h['window'], h['calls'], now_ms() if now is None else now)

    v = plan['value']
    v['hotspots'] = h['hotspots']
    v['stations'] = [x for x in s if ev_metres(x, event['focus']) <= EV_NEAR_STATION_M]
    near = []
    for x in hospitals:
        row = {'ref': x['ref'], 'name': x['name'], 'lng': x['lng'], 'lat': x['lat']}
        if 'edBeds' in x:
            row['edBeds'] = x['edBeds']
        row['distanceM'] = ev_round(ev_metres({'lng': x['lng'], 'lat': x['lat']}, event['focus']))
        near.append(row)
    v['hospitals'] = sorted(near, key=lambda x: x['distanceM'])[:3]
    v['geometry'] = {
        'focus': event['focus'], 'zones': event['zones'], 'exits': event['exits'], 'closures': event['closures'],
        'route': event.get('route'), 'sites': event['sites'],
    }
    return plan


ENDPOINTS = {'event-plan': event_plan}


def func(erss_url, read_key, push_key, db_dsn):
    return serve_requests('events', 'ERSS · Events', ENDPOINTS, erss_url, read_key, push_key, db_dsn)
