"""What every device behaviour shares: noise processes, fault bookkeeping, a thermal lag."""

import math
import random


class OU:
    """Ornstein-Uhlenbeck noise: wanders around zero with standard deviation `sigma`, and
    forgets its past over `tau_s` seconds. Real sensor readings drift like this rather than
    jumping independently from one poll to the next."""

    def __init__(self, rng, sigma, tau_s):
        self.rng, self.sigma, self.tau = rng, sigma, tau_s
        self.x = rng.gauss(0, sigma)

    def step(self, dt):
        a = math.exp(-dt / self.tau)
        self.x = self.x * a + self.sigma * math.sqrt(1 - a * a) * self.rng.gauss(0, 1)
        return self.x


def lag(value, target, dt, tau_s):
    """First-order lag: how a temperature follows its heat source."""
    return target + (value - target) * math.exp(-dt / tau_s)


def quantise(value, resolution):
    if not resolution:
        return value
    return round(round(value / resolution) * resolution, 6)


class Behaviour:
    """A device's program. `step(now, dt)` advances the physics; `values` holds what the
    register map exposes; faults are injected and cleared from outside (the lab)."""

    FAULTS = {}

    def __init__(self, manifest, seed, now):
        self.manifest = manifest
        self.p = manifest['model']
        self.rng = random.Random(seed)
        self.boot = now
        self.faults = {}  # name -> {'since': epoch, 'params': {...}}
        self.values = {}
        self.supply = {'v': 230.0, 'hz': 50.0, 'source': 'utility'}   # set by the device from upstream
        self.powered = True
        self.serial = ''
        self.device_name = ''

    # ---- power ------------------------------------------------------------------------
    def feed(self):
        """What this device delivers to the devices it feeds. Override in panels, gensets, UPSs."""
        return {'v': 0.0, 'hz': 0.0, 'source': 'none'}

    def reboot(self, now):
        """Power came back: the controller starts again from zero."""
        self.boot = now

    def uptime_ticks(self, now):
        return int((now - self.boot) * 100)          # SNMP TimeTicks, hundredths of a second

    # ---- SNMP -------------------------------------------------------------------------
    def mib(self):
        """{oid tuple: (asn tag, value)} for the SNMP agent. Devices with SNMP extend this."""
        return {}

    def system_group(self, now):
        """SNMPv2-MIB system group (1.3.6.1.2.1.1), from the manifest's identity."""
        from ..snmp import OCTETS, OID, TIMETICKS, INTEGER, parse_oid
        idn, sysm = self.manifest['identity'], self.manifest['protocol']['snmp']
        b = (1, 3, 6, 1, 2, 1, 1)
        return {
            b + (1, 0): (OCTETS, idn['sys_descr']),
            b + (2, 0): (OID, parse_oid(idn['sys_object_id'])),
            b + (3, 0): (TIMETICKS, self.uptime_ticks(now)),
            b + (4, 0): (OCTETS, sysm.get('contact', 'ERSS command centre NOC')),
            b + (5, 0): (OCTETS, self.device_name),
            b + (6, 0): (OCTETS, sysm.get('location', '')),
            b + (7, 0): (INTEGER, sysm.get('services', 72)),
        }

    def if_table(self, now, ifaces):
        """IF-MIB ifNumber, ifTable and ifXTable (ifName, ifHC counters, ifAlias).
        `ifaces`: list of dicts with index, descr, type, speed, mtu, mac, admin, oper, last_change,
        in_octets, out_octets, in_errors, out_errors, in_pkts, out_pkts, alias."""
        from ..snmp import OCTETS, INTEGER, GAUGE32, COUNTER32, COUNTER64, TIMETICKS
        mib = {(1, 3, 6, 1, 2, 1, 2, 1, 0): (INTEGER, len(ifaces))}
        t, x = (1, 3, 6, 1, 2, 1, 2, 2, 1), (1, 3, 6, 1, 2, 1, 31, 1, 1, 1)
        for f in ifaces:
            i = f['index']
            mib.update({
                t + (1, i): (INTEGER, i), t + (2, i): (OCTETS, f['descr']), t + (3, i): (INTEGER, f['type']),
                t + (4, i): (INTEGER, f.get('mtu', 1500)), t + (5, i): (GAUGE32, min(f['speed'], 4294967295)),
                t + (6, i): (OCTETS, bytes.fromhex(f.get('mac', '').replace(':', ''))),
                t + (7, i): (INTEGER, f.get('admin', 1)), t + (8, i): (INTEGER, f['oper']),
                t + (9, i): (TIMETICKS, f.get('last_change', 0)),
                t + (10, i): (COUNTER32, f.get('in_octets', 0)), t + (11, i): (COUNTER32, f.get('in_pkts', 0)),
                t + (14, i): (COUNTER32, f.get('in_errors', 0)),
                t + (16, i): (COUNTER32, f.get('out_octets', 0)), t + (17, i): (COUNTER32, f.get('out_pkts', 0)),
                t + (20, i): (COUNTER32, f.get('out_errors', 0)),
                x + (1, i): (OCTETS, f.get('name', f['descr'])),
                x + (6, i): (COUNTER64, f.get('in_octets', 0)), x + (10, i): (COUNTER64, f.get('out_octets', 0)),
                x + (15, i): (GAUGE32, f['speed'] // 1_000_000),
                x + (18, i): (OCTETS, f.get('alias', '')),
            })
        return mib

    # ---- faults ---------------------------------------------------------------------
    def inject(self, name, now, params=None):
        if name not in self.manifest.get('faults', {}):
            raise KeyError(name)
        self.faults.setdefault(name, {'since': now, 'params': params or {}})

    def clear(self, name=None):
        if name is None:
            self.faults.clear()
        else:
            self.faults.pop(name, None)

    def active(self, name):
        return name in self.faults

    def elapsed_min(self, name, now):
        f = self.faults.get(name)
        return 0.0 if f is None else max(0.0, (now - f['since']) / 60)

    # ---- the site's day ---------------------------------------------------------------
    def local_hour(self, now):
        return ((now / 3600) + self.p.get('site_utc_offset_h', 0)) % 24

    def daytime(self, now):
        """0 at night, rising to 1 mid-afternoon (07:00–21:00 local)."""
        h = self.local_hour(now)
        return max(0.0, math.sin(math.pi * (h - 7) / 14)) if 7 <= h <= 21 else 0.0

    def step(self, now, dt):
        raise NotImplementedError

    def alarms(self):
        return []
