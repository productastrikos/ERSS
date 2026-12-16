# ── ERSS · Insights library ──────────────────────────────────────────────────
# Shared by the ERSS page flows in Astrikos Studio (flows/erss_<page>.py).
# build-erss-flows.mjs puts this file in front of each page's own code, so every flow is one
# self-contained Studio function.
#
# What it holds, each a line-for-line port of the ERSS code it is named after, so Studio's
# figures are the same as the ones ERSS would compute:
#   the universal filter ............ server/lib/filters.js   (buildFilter, summarise)
#   the forecaster .................. server/lib/forecast.js  (Holt–Winters, backtest, projections)
#   the GST day grid ................ server/lib/timegrid.js
# and the plumbing: the read-only database connection, the requests ERSS is waiting on, and
# posting the answers back.
#
# JavaScript arithmetic is kept on purpose: Math.round (half up), toFixed, and float sums
# added left to right. Python's sum() on floats compensates for rounding (3.12+), which
# JavaScript does not, so sums here are explicit loops.

import inspect
import json
import math
import re
import time
import urllib.request
import urllib.parse
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP, ROUND_HALF_DOWN

GST = 'Asia/Dubai'
GST_OFFSET_MS = 4 * 3600000
AGENT = 'ERSS-Studio-Flow/1.0 (Astrikos Studio)'


# ── JavaScript number semantics ──────────────────────────────────────────────

def is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def js_round(x):
    """Math.round: halves go up (towards +infinity)."""
    return int(math.floor(x + 0.5))


def total(xs):
    s = 0
    for x in xs:
        s = s + x
    return s


def mean(xs):
    return total(xs) / len(xs) if xs else 0


def fixed(x, d):
    """Number.prototype.toFixed on the value's exact binary expansion."""
    q = Decimal(1).scaleb(-d)
    v = Decimal(x)
    if v >= 0:
        return str(v.quantize(q, rounding=ROUND_HALF_UP))
    return str(-((-v).quantize(q, rounding=ROUND_HALF_DOWN)))


def num(v):
    return None if v is None else js_round(float(v))


def num1(v):
    return None if v is None else js_round(float(v) * 10) / 10


def round2(v):
    return js_round(v * 100) / 100 if is_num(v) else None


def unique(xs):
    return list(dict.fromkeys(xs))


def iso_ms(ms):
    """new Date(ms).toISOString()"""
    d = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    return d.strftime('%Y-%m-%dT%H:%M:%S.') + '%03dZ' % (d.microsecond // 1000)


def now_ms():
    return int(time.time() * 1000)


def now_iso():
    return iso_ms(now_ms())


def parse_ms(s):
    """Date.parse for the ISO strings the filter carries."""
    t = s.strip()
    if t.endswith('Z') or t.endswith('z'):
        t = t[:-1] + '+00:00'
    d = datetime.fromisoformat(t)
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return int(round(d.timestamp() * 1000))


# ── The database: ERSS's own SQL, read-only ──────────────────────────────────

class Db:
    """One read-only connection. Queries keep ERSS's $1, $2 … placeholders."""

    def __init__(self, dsn):
        import psycopg2
        self.conn = psycopg2.connect(dsn, connect_timeout=15, application_name='astrikos-studio-erss')
        self.conn.set_session(readonly=True, autocommit=True)
        self.queries = 0

    def query(self, sql, params=()):
        text = re.sub(r'\$(\d+)', lambda m: '%(p' + m.group(1) + ')s', sql.replace('%', '%%'))
        args = {'p%d' % (i + 1): v for i, v in enumerate(params)}
        with self.conn.cursor() as cur:
            cur.execute(text, args)
            cols = [c.name for c in cur.description]
            out = []
            for row in cur.fetchall():
                out.append({c: (float(v) if isinstance(v, Decimal) else v) for c, v in zip(cols, row)})
        self.queries += 1
        return out

    def close(self):
        try:
            self.conn.close()
        except Exception:
            pass


# ── The universal filter (server/lib/filters.js) ─────────────────────────────

DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']


def _columns(source, a):
    if source == 'incidents':
        return {
            'kind': '%s.kind' % a, 'priority': '%s.priority::text' % a, 'source': '%s.source' % a,
            'outcome': '%s.outcome' % a, 'escalation': '%s.escalation_level' % a,
            'complaint': "COALESCE(NULLIF(%s.chief_complaint, ''), %s.kind)" % (a, a),
            'zoneId': '%s.zone_id' % a, 'zoneClass': None, 'floor': '%s.floor' % a,
            'acuity': '%s.acuity' % a, 'patients': '%s.patients_count' % a,
            'reportedAt': '%s.reported_at' % a,
            'hour': "EXTRACT(HOUR FROM %s.reported_at AT TIME ZONE '%s')::int" % (a, GST),
            'dow': "EXTRACT(DOW  FROM %s.reported_at AT TIME ZONE '%s')::int" % (a, GST),
            'responseSec': 'EXTRACT(EPOCH FROM %s.first_onscene_at - %s.reported_at)' % (a, a),
            'agencies': '%s.agencies_involved' % a, 'seeded': '%s.is_seed' % a, 'resting': '%s.is_resting' % a,
            'withinTarget': 'erss_within_target(%s.priority, %s.reported_at, %s.first_onscene_at)' % (a, a, a),
            'unitKind': None, 'unitId': None, 'id': '%s.id' % a,
        }
    return {
        'kind': '%s.kind' % a, 'priority': '%s.priority::text' % a, 'source': '%s.source' % a,
        'outcome': '%s.outcome' % a, 'escalation': None, 'complaint': None,
        'zoneId': '%s.zone_id' % a, 'zoneClass': '%s.zone_class' % a, 'floor': '%s.floor' % a,
        'acuity': None, 'patients': None, 'reportedAt': '%s.reported_at' % a,
        'hour': '%s.gst_hour' % a, 'dow': '%s.gst_dow' % a, 'responseSec': '%s.response_sec' % a,
        'agencies': None, 'seeded': '%s.is_seed' % a, 'resting': None,
        'withinTarget': '%s.within_target' % a, 'unitKind': '%s.unit_kind::text' % a,
        'unitId': '%s.unit_id' % a, 'id': '%s.id' % a,
    }


def build_filter(filters=None, source='incidents', alias=None, window=None, skip_window=False, shift=0):
    filters = filters or {}
    alias = alias or ('i' if source == 'incidents' else 'r')
    col = _columns(source, alias)
    params = []

    def push(v):
        params.append(v)
        return '$%d' % len(params)

    conds = []
    described = []

    def describe(label, value):
        described.append({'label': label, 'value': value})

    window = window or {}
    unit = 'days' if window.get('days') is not None else 'weeks' if window.get('weeks') is not None \
        else 'months' if window.get('months') is not None else None
    span = window[unit] if unit else None
    f_from, f_to = filters.get('from'), filters.get('to')

    if not skip_window:
        if f_from or f_to:
            now = now_ms()
            ms = (parse_ms(f_to) if f_to else now) - (parse_ms(f_from) if f_from else now)
            from_iso = iso_ms(parse_ms(f_from) - shift * ms) if f_from else None
            to_iso = iso_ms(parse_ms(f_to) - shift * ms) if f_to else (iso_ms(now - shift * ms) if shift else None)
            if from_iso:
                conds.append('%s >= %s::timestamptz' % (col['reportedAt'], push(from_iso)))
            if to_iso:
                conds.append('%s < %s::timestamptz' % (col['reportedAt'], push(to_iso)))
            describe('Window', '%s → %s' % ((from_iso or '')[:10] or '…', (to_iso or '')[:10] or 'now'))
        elif unit:
            def back(n):
                return "now() - (%s || ' %s')::interval" % (push(str(n)), unit)
            conds.append('%s >= %s' % (col['reportedAt'], back(span * (shift + 1))))
            if shift:
                conds.append('%s < %s' % (col['reportedAt'], back(span * shift)))

    if filters.get('includeResting') is not True:
        conds.append(('NOT %s' % col['resting']) if col['resting']
                     else 'NOT EXISTS (SELECT 1 FROM incidents ri WHERE ri.id = %s.id AND ri.is_resting)' % alias)

    def in_list(column, values, label):
        if not values or not column:
            return
        conds.append('%s = ANY(%s)' % (column, push(list(values))))
        describe(label, ', '.join(str(v) for v in values))

    in_list(col['kind'], filters.get('kind'), 'Call type')
    in_list(col['priority'], filters.get('priority'), 'Priority')
    in_list(col['source'], filters.get('source'), 'Origin')
    in_list(col['outcome'], filters.get('outcome'), 'Outcome')
    in_list(col['escalation'], filters.get('escalation'), 'Escalation')
    in_list(col['complaint'], filters.get('complaint'), 'Complaint')

    if filters.get('zone'):
        p = push(list(filters['zone']))
        conds.append('''%s IN (
      WITH RECURSIVE picked AS (
        SELECT id FROM zones WHERE ref = ANY(%s)
        UNION ALL
        SELECT z.id FROM zones z JOIN picked pk ON z.parent_id = pk.id
      ) SELECT id FROM picked)''' % (col['zoneId'], p))
        describe('Zone', ', '.join(filters['zone']))

    if filters.get('zoneClass'):
        if col['zoneClass']:
            conds.append('%s = ANY(%s)' % (col['zoneClass'], push(list(filters['zoneClass']))))
        else:
            conds.append('%s IN (SELECT id FROM zones WHERE class = ANY(%s))' % (col['zoneId'], push(list(filters['zoneClass']))))
        describe('Zone class', ', '.join(filters['zoneClass']))

    def unit_array(sql, values):
        return 'ARRAY(SELECT fu.id FROM units fu %s(%s))' % (sql, push(list(values)))

    def primary_unit_in(arr):
        if col['unitId']:
            return '%s = ANY(%s)' % (col['unitId'], arr)
        return '''EXISTS (SELECT 1 FROM assignments fa
                WHERE fa.incident_id = %s AND fa.is_primary AND fa.unit_id = ANY(%s))''' % (col['id'], arr)

    if filters.get('unitKind'):
        conds.append(('%s = ANY(%s)' % (col['unitKind'], push(list(filters['unitKind'])))) if col['unitKind']
                     else primary_unit_in(unit_array('WHERE fu.kind::text = ANY', filters['unitKind'])))
        describe('Unit type', ', '.join(filters['unitKind']))
    if filters.get('agency'):
        conds.append(primary_unit_in(unit_array('JOIN agencies fg ON fg.id = fu.agency_id WHERE fg.code::text = ANY', filters['agency'])))
        describe('Agency', ', '.join(filters['agency']))
    if filters.get('station'):
        conds.append(primary_unit_in(unit_array('JOIN stations fs ON fs.id = fu.home_station_id WHERE fs.ref = ANY', filters['station'])))
        describe('Station', ', '.join(filters['station']))

    if filters.get('dow'):
        conds.append('%s = ANY(%s)' % (col['dow'], push(list(filters['dow']))))
        describe('Weekday', ', '.join(DOW_SHORT[d] if isinstance(d, int) and 0 <= d < 7 else str(d) for d in filters['dow']))
    hf, ht = filters.get('hourFrom'), filters.get('hourTo')
    if hf is not None or ht is not None:
        fr = 0 if hf is None else hf
        to = 23 if ht is None else ht
        if fr <= to:
            conds.append('%s BETWEEN %s AND %s' % (col['hour'], push(fr), push(to)))
        else:
            conds.append('(%s >= %s OR %s <= %s)' % (col['hour'], push(fr), col['hour'], push(to)))
        describe('Hours', '%02d:00–%02d:59 GST' % (fr, to))

    def band(column, mn, mx, label, fmt=str):
        if not column:
            return
        if mn is not None:
            conds.append('%s >= %s' % (column, push(mn)))
        if mx is not None:
            conds.append('%s <= %s' % (column, push(mx)))
        if mn is not None or mx is not None:
            describe(label, '%s – %s' % (fmt(mn) if mn is not None else '…', fmt(mx) if mx is not None else '…'))

    band(col['floor'], filters.get('floorMin'), filters.get('floorMax'), 'Floor')
    band(col['acuity'], filters.get('acuityMin'), filters.get('acuityMax'), 'Acuity')
    band(col['responseSec'], filters.get('responseMinSec'), filters.get('responseMaxSec'), 'Response', lambda v: '%ss' % v)
    if filters.get('patientsMin') is not None and col['patients']:
        conds.append('%s >= %s' % (col['patients'], push(filters['patientsMin'])))
        describe('Patients', 'at least %s' % filters['patientsMin'])

    if filters.get('highrise') is not None:
        conds.append(('%s >= 10' % col['floor']) if filters['highrise'] else '(%s IS NULL OR %s < 10)' % (col['floor'], col['floor']))
        describe('High-rise', 'floor 10 and above' if filters['highrise'] else 'ground and low-rise')
    if filters.get('withinTarget') is not None:
        conds.append('%s IS %s' % (col['withinTarget'], 'TRUE' if filters['withinTarget'] else 'FALSE'))
        describe('Target', 'met' if filters['withinTarget'] else 'missed')
    if filters.get('transported') is not None:
        conds.append(("%s = 'transported'" % col['outcome']) if filters['transported'] else "%s IS DISTINCT FROM 'transported'" % col['outcome'])
        describe('Transport', 'transported' if filters['transported'] else 'not transported')
    if filters.get('multiAgency') is not None:
        pred = ('array_length(%s, 1) > 1' % col['agencies']) if col['agencies'] \
            else '(SELECT array_length(mi.agencies_involved, 1) FROM incidents mi WHERE mi.id = %s.id) > 1' % alias
        conds.append(pred if filters['multiAgency'] else 'NOT COALESCE(%s, false)' % pred)
        describe('Agencies', 'multi-agency only' if filters['multiAgency'] else 'single agency')
    if filters.get('seeded') is not None:
        conds.append('%s IS %s' % (col['seeded'], 'TRUE' if filters['seeded'] else 'FALSE'))
        describe('Source data', 'seeded history' if filters['seeded'] else 'live-recorded')

    return {
        'where': (' AND ' + ' AND '.join(conds)) if conds else '',
        'params': params,
        'describe': described,
        'active': len(described) > 0,
        'window': {'from': f_from, 'to': f_to, 'unit': unit, 'span': span},
    }


def summarise(described):
    if not described:
        return 'No filter — everything in the window'
    return ' · '.join('%s: %s' % (d['label'], d['value']) for d in described)


def envelope(f):
    return {'describe': f['describe'], 'active': f['active'], 'summary': summarise(f['describe'])}


def clamp(n, lo, hi, fallback):
    try:
        v = float(n)
    except (TypeError, ValueError):
        return fallback
    return min(hi, max(lo, js_round(v))) if math.isfinite(v) else fallback


# ── The GST day grid (server/lib/timegrid.js) ────────────────────────────────

def gst_day_of(ms):
    return iso_ms(ms + GST_OFFSET_MS)[:10]


def shift_day_label(label, delta):
    d = datetime.strptime(label, '%Y-%m-%d') + timedelta(days=delta)
    return d.strftime('%Y-%m-%d')


def day_labels_between(fr, to, mx=1100):
    out = []
    cur = fr
    while cur <= to and len(out) < mx:
        out.append(cur)
        cur = shift_day_label(cur, 1)
    return out


def window_day_labels(filters, days, today):
    filters = filters or {}
    if filters.get('from') or filters.get('to'):
        from_ms = parse_ms(filters['from']) if filters.get('from') \
            else parse_ms('%sT00:00:00Z' % shift_day_label(today, -days)) - GST_OFFSET_MS
        to_ms = parse_ms(filters['to']) if filters.get('to') else parse_ms('%sT23:59:59Z' % today) - GST_OFFSET_MS
        return day_labels_between(gst_day_of(from_ms), gst_day_of(to_ms))
    return day_labels_between(shift_day_label(today, -days), today)


def fill_days(rows, labels, key, shape):
    by = {r[key]: r for r in rows}
    return [shape(by.get(label), label) for label in labels]


def gst_today(db):
    return db.query("SELECT to_char((now() AT TIME ZONE 'Asia/Dubai')::date, 'YYYY-MM-DD') AS today")[0]['today']


def split_partial_day(series, today):
    partial = next((r for r in series if r['day'] == today), None)
    return [r for r in series if r['day'] != today], partial


def DAY_BUCKET(a):
    return "to_char(date_trunc('day', %s.reported_at AT TIME ZONE '%s'), 'YYYY-MM-DD')" % (a, GST)


# ── The forecaster (server/lib/forecast.js) ──────────────────────────────────

Z80 = 1.2816
Z95 = 1.96


def forecast(values, horizon=6, season=0, non_negative=True, integer=False):
    horizon = max(0, min(60, js_round(horizon if horizon is not None else 6)))
    caveats = []
    series = []
    last = None
    for v in values or []:
        if is_num(v):
            last = v
            series.append(v)
        elif last is not None:
            series.append(last)
            caveats.append('gap')
    n = len(series)
    empty = {
        'method': 'No history', 'points': [], 'sigma': None, 'mae': None, 'mape': None, 'coverage80Pct': None,
        'alpha': 0, 'beta': 0, 'gamma': 0, 'phi': 0, 'season': 0, 'n': n, 'trendPerStep': None,
        'caveats': ['Not enough history to forecast'],
    }
    if n == 0 or horizon == 0:
        return dict(empty, method='No history' if n == 0 else 'No horizon requested')

    season = max(0, js_round(season or 0))
    if season < 2 or n < season * 2:
        if season >= 2:
            caveats.append('fewer than two full cycles of %d — seasonality not fitted' % season)
        season = 0

    if n < 3:
        flat = mean(series)
        sigma = math.sqrt(mean([(v - flat) ** 2 for v in series])) if n > 1 else abs(flat) * 0.25
        return dict(empty,
                    method='Flat mean of %d observation%s — too short to fit a trend' % (n, '' if n == 1 else 's'),
                    points=_intervals([flat] * horizon, sigma, non_negative, integer),
                    sigma=sigma, season=0, n=n, trendPerStep=0,
                    caveats=unique(caveats + ['Too few points for a trend or a season']))

    grid = [0.1, 0.2, 0.3, 0.4, 0.5, 0.65, 0.8]
    beta_grid = [0, 0.02, 0.05, 0.1, 0.2, 0.35]
    gamma_grid = [0.05, 0.15, 0.3, 0.5] if season else [0]
    phi_grid = [0.85, 0.92, 0.98]

    best = None
    for alpha in grid:
        for beta in beta_grid:
            for gamma in gamma_grid:
                for phi in phi_grid:
                    fit = _holt_winters(series, alpha, beta, gamma, phi, season)
                    if not fit:
                        continue
                    if not best or fit['sse'] < best['sse']:
                        best = dict(fit, alpha=alpha, beta=beta, gamma=gamma, phi=phi)
    if not best:
        return dict(empty, method='Fit failed')

    errs = [e for e in best['errors'] if is_num(e)]
    sigma = math.sqrt(total([e * e for e in errs]) / len(errs)) if len(errs) > 1 else abs(mean(series)) * 0.2

    path = _project(best, horizon, season)
    points = _intervals(path, sigma, non_negative, integer, best['phi'])
    back = _backtest(series, best, season, sigma)

    if season:
        method = 'Holt–Winters additive, season %d, damped (alpha %s, beta %s, gamma %s, phi %s)' % (
            season, best['alpha'], best['beta'], best['gamma'], best['phi'])
    elif best['beta'] > 0:
        method = 'Holt linear trend, damped (alpha %s, beta %s, phi %s)' % (best['alpha'], best['beta'], best['phi'])
    else:
        method = 'Exponential smoothing, level only (alpha %s)' % best['alpha']

    if back['mape'] is not None and back['mape'] > 35:
        caveats.append('backtest error is high (%s%% of volume) — treat the band, not the line' % fixed(back['mape'], 0))
    if n < 12:
        caveats.append('only %d points of history' % n)

    return {
        'method': method, 'points': points, 'sigma': round2(sigma),
        'mae': back['mae'], 'mape': back['mape'], 'coverage80Pct': back['coverage80Pct'],
        'alpha': best['alpha'], 'beta': best['beta'], 'gamma': best['gamma'], 'phi': best['phi'],
        'season': season, 'n': n, 'trendPerStep': round2(best['trend']), 'caveats': unique(caveats),
    }


def _holt_winters(y, alpha, beta, gamma, phi, season):
    n = len(y)
    s = [0] * season
    if season:
        first = y[0:season]
        second = y[season:season * 2]
        if len(second) < season:
            return None
        level = mean(first)
        trend = (mean(second) - mean(first)) / season
        for i in range(season):
            s[i] = y[i] - level
    else:
        level = y[0]
        trend = y[1] - y[0]
    start = season if season else 2
    sse = 0
    errors = []
    for t in range(start, n):
        si = s[t % season] if season else 0
        f = level + phi * trend + si
        e = y[t] - f
        errors.append(e)
        sse = sse + e * e
        prev = level
        if season:
            level = alpha * (y[t] - si) + (1 - alpha) * (prev + phi * trend)
            trend = beta * (level - prev) + (1 - beta) * phi * trend
            s[t % season] = gamma * (y[t] - level) + (1 - gamma) * si
        else:
            level = alpha * y[t] + (1 - alpha) * (prev + phi * trend)
            trend = beta * (level - prev) + (1 - beta) * phi * trend
    return {'sse': sse, 'errors': errors, 'level': level, 'trend': trend, 'seasonal': s, 'lastIndex': n - 1}


def _project(fit, horizon, season):
    out = []
    for h in range(1, horizon + 1):
        damped = 0
        for k in range(1, h + 1):
            damped = damped + fit['phi'] ** k
        si = fit['seasonal'][(fit['lastIndex'] + h) % season] if season else 0
        out.append(fit['level'] + damped * fit['trend'] + si)
    return out


def _intervals(path, sigma, non_negative, integer, damping=1):
    out = []
    for idx, v in enumerate(path):
        h = idx + 1
        var_mult = 0
        for k in range(h):
            var_mult = var_mult + damping ** (2 * k)
        sd = sigma * math.sqrt(max(h, var_mult))

        def clamp_(x):
            y = max(0, x) if non_negative else x
            return js_round(y) if integer else round2(y)
        out.append({
            'h': h, 'predicted': clamp_(v),
            'lower80': clamp_(v - Z80 * sd), 'upper80': clamp_(v + Z80 * sd),
            'lower95': clamp_(v - Z95 * sd), 'upper95': clamp_(v + Z95 * sd),
        })
    return out


def _backtest(y, fit, season, sigma):
    holdout = min(max(3, js_round(len(y) / 3)), max(0, len(y) - (season * 2 + 1 if season else 3)))
    if holdout < 2:
        return {'mae': None, 'mape': None, 'coverage80Pct': None}
    errs = []
    volume = 0
    covered = 0
    for cut in range(len(y) - holdout, len(y)):
        head = y[0:cut]
        f = _holt_winters(head, fit['alpha'], fit['beta'], fit['gamma'], fit['phi'], season)
        if not f:
            continue
        step = _project(dict(f, phi=fit['phi']), 1, season)[0]
        actual = y[cut]
        e = actual - step
        errs.append(abs(e))
        volume = volume + abs(actual)
        if abs(e) <= Z80 * sigma:
            covered += 1
    if not errs:
        return {'mae': None, 'mape': None, 'coverage80Pct': None}
    return {
        'mae': round2(mean(errs)),
        'mape': round2((100 * total(errs)) / volume) if volume > 0 else None,
        'coverage80Pct': round2((covered / len(errs)) * 100),
    }


def forecast_labelled(rows, label_key, value_key, next_label, horizon, season, integer=True, non_negative=True):
    f = forecast([r[value_key] for r in rows], horizon=horizon, season=season, integer=integer, non_negative=non_negative)
    last = rows[-1][label_key] if rows else None
    return dict(f, points=[dict(p, **{label_key: next_label(last, p['h']) if last is not None else str(p['h'])}) for p in f['points']])


def next_day(label, h):
    return shift_day_label(label, h)


def next_month(label, h):
    y, m = int(label[0:4]), int(label[5:7])
    k = y * 12 + (m - 1) + h
    return '%04d-%02d' % (k // 12, k % 12 + 1)


def project_categories(rows, damping=0.7):
    out = []
    for r in rows:
        cur = r['current'] if is_num(r.get('current')) else 0
        prev = r['prior'] if is_num(r.get('prior')) else None
        if prev is None or prev == 0:
            out.append({'key': r['key'], 'predicted': js_round(cur), 'changePct': None, 'method': 'held flat (no prior window)'})
            continue
        growth = cur / prev
        damped = 1 + (growth - 1) * damping
        out.append({
            'key': r['key'], 'predicted': max(0, js_round(cur * damped)), 'changePct': round2((damped - 1) * 100),
            'method': 'window-over-window growth %s, damped %s' % (fixed(growth, 2), damping),
        })
    return out


# ── Talking to ERSS: the requests it is waiting on, and the answers ──────────

class Erss:
    def __init__(self, url, read_key, push_key):
        self.base = url.rstrip('/') + '/api/studio'
        self.read_key, self.push_key = read_key, push_key

    def _call(self, method, path, key_header, key, body=None):
        data = json.dumps(body, separators=(',', ':')).encode('utf-8') if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        # Named: the ERSS server is behind Cloudflare, which refuses Python's default agent.
        req.add_header('User-Agent', AGENT)
        req.add_header('Accept', 'application/json')
        req.add_header(key_header, key)
        if data is not None:
            req.add_header('Content-Type', 'application/json')
        with urllib.request.urlopen(req, timeout=60) as res:
            return json.loads(res.read().decode('utf-8'))

    def get(self, path, **query):
        """A read from the ERSS adapter (/api/studio/…), with the read key: reference data
        that lives in ERSS's code rather than its database (event permits, hospitals)."""
        q = ('?' + urllib.parse.urlencode(query)) if query else ''
        return self._call('GET', path + q, 'X-Studio-Key', self.read_key)

    def requests(self, flow, limit=40):
        q = urllib.parse.urlencode({'flow': flow, 'limit': limit})
        return self._call('GET', '/insight-requests?' + q, 'X-Studio-Key', self.read_key)['requests']

    def push(self, envelopes):
        return self._call('POST', '/results', 'X-Studio-Push-Key', self.push_key, envelopes)


def serve_requests(flow, title, endpoints, erss_url, read_key, push_key, db_dsn, budget_sec=50):
    """Answer what the ERSS console is waiting on, then refresh the views it shows most.

    ERSS lists, for this flow: every request a console is waiting on now, then the views
    opened in the last hours whose Studio answer is getting old. Each one is computed here,
    from the ERSS database, and posted back. Requests that arrive while this runs are picked
    up before it ends, so the console never waits for the next schedule.
    """
    erss = Erss(erss_url, read_key, push_key)
    db = Db(db_dsn)
    done = set()
    log = []
    t0 = time.time()
    try:
        while time.time() - t0 < budget_sec:
            todo = [r for r in erss.requests(flow) if r['key'] not in done]
            if not todo:
                break
            batch, batch_size = [], 0
            for r in todo:
                if time.time() - t0 >= budget_sec:
                    break
                fn = endpoints.get(r['endpoint'])
                done.add(r['key'])
                if not fn:
                    continue
                t1 = time.time()
                try:
                    # A page function that also needs ERSS's reference data names an `erss` argument.
                    extra = {'erss': erss} if 'erss' in inspect.signature(fn).parameters else {}
                    body = fn(db, **r['params'], **extra)
                except Exception as err:  # one bad request must not hold up the others
                    print('[%s] %s failed: %s' % (title, r['endpoint'], str(err)[:300]))
                    log.append({'endpoint': r['endpoint'], 'error': str(err)[:200]})
                    continue
                ms = int((time.time() - t1) * 1000)
                computed = datetime.now(timezone.utc)
                envelope_ = {
                    'type': 'insight', 'key': r['key'],
                    'computed_at': computed.isoformat(timespec='milliseconds').replace('+00:00', 'Z'),
                    'valid_until': (computed + timedelta(minutes=15)).isoformat(timespec='seconds').replace('+00:00', 'Z'),
                    'source': {'kind': 'flow', 'name': title, 'flow': flow, 'endpoint': r['endpoint'], 'ms': ms},
                    'payload': {'endpoint': r['endpoint'], 'params': r['params'], 'body': body},
                }
                summary = ((body or {}).get('filters') or {}).get('summary') or ''
                print('[%s] %s %s — %s · %d ms' % (title, r['endpoint'], json.dumps(r['params'].get('knobs', {}), sort_keys=True), summary, ms))
                log.append({'endpoint': r['endpoint'], 'ms': ms, 'waiting': r.get('waiting', False)})
                # One envelope can be large (two years of days, the demand surface): send a few
                # at a time, and never more than ~1 MB in one post (ERSS takes 2 MB a request).
                size = len(json.dumps(envelope_, separators=(',', ':')))
                if size > 1800000:
                    # Larger than ERSS takes in one post (the demand surface over years with hours,
                    # on the finest grid): left to ERSS, which answers that one itself.
                    print('[%s] %s — %d KB, too large to send: ERSS answers this one' % (title, r['endpoint'], size // 1024))
                    log.append({'endpoint': r['endpoint'], 'error': 'too-large', 'kb': size // 1024})
                    continue
                if batch and (len(batch) >= 4 or batch_size + size > 1000000):
                    erss.push(batch)
                    batch, batch_size = [], 0
                batch.append(envelope_)
                batch_size += size
            if batch:
                erss.push(batch)
    finally:
        db.close()
    return {'flow': flow, 'computed': sum(1 for x in log if 'ms' in x), 'failed': sum(1 for x in log if 'error' in x),
            'waiting': sum(1 for x in log if x.get('waiting')),
            'queries': db.queries, 'seconds': round(time.time() - t0, 2), 'results': log[:50]}
