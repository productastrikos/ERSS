"""Command-centre communications equipment, managed over SNMP: the 112 call gateway and the TETRA
radio base station. Both run off the communications UPS; when it drops, they go dark (no SNMP
answer), and when power returns they boot again (sysUpTime from zero, links come up one by one).

The SNMP view is built from the manifest:
  identity.sys_descr / sys_object_id        SNMPv2-MIB system group
  interfaces[]                              IF-MIB ifTable / ifXTable rows (E1 trunks, Ethernet, links)
  protocol.snmp.objects[]                   scalar objects: {oid, type, value: <name in self.values>}
"""

import math

from .base import OU, Behaviour
from ..snmp import TYPES, parse_oid

DOWN, UP = 2, 1


class SnmpDevice(Behaviour):
    """Common SNMP plumbing: interfaces with counters that keep counting, and the vendor scalars."""

    def __init__(self, manifest, seed, now):
        super().__init__(manifest, seed, now)
        self.ifaces = [dict(f, in_octets=0, out_octets=0, in_pkts=0, out_pkts=0, in_errors=0, out_errors=0,
                            oper=UP, last_change=0) for f in manifest.get('interfaces', [])]
        self.objects = [(parse_oid(o['oid']), TYPES[o['type']], o['value']) for o in manifest['protocol']['snmp'].get('objects', [])]
        self.now_ = now

    def reboot(self, now):
        super().reboot(now)
        for f in self.ifaces:
            f.update(in_octets=0, out_octets=0, in_pkts=0, out_pkts=0, in_errors=0, out_errors=0, oper=DOWN, last_change=0)

    def set_oper(self, f, up, now):
        want = UP if up else DOWN
        if f['oper'] != want:
            f['oper'] = want
            f['last_change'] = self.uptime_ticks(now)

    def count(self, f, bps_in, bps_out, dt):
        if f['oper'] != UP:
            return
        f['in_octets'] += int(bps_in / 8 * dt)
        f['out_octets'] += int(bps_out / 8 * dt)
        f['in_pkts'] += int(bps_in / 8 / 400 * dt)
        f['out_pkts'] += int(bps_out / 8 / 400 * dt)

    def mib(self):
        now = self.now_
        mib = self.system_group(now)
        mib.update(self.if_table(now, self.ifaces))
        for oid, typ, name in self.objects:
            v = self.values.get(name, 0)
            mib[oid] = (typ, v)
        return mib


class SipGateway(SnmpDevice):
    """The 112 call gateway: E1 PRI trunks from the operators, SIP to the call-handling platform.
    Concurrent calls follow Dubai's 112 demand over the day; a trunk failure moves its calls to
    the other trunks until they are full, then calls overflow (rejected for lack of channels)."""

    def __init__(self, manifest, seed, now):
        super().__init__(manifest, seed, now)
        self.n_calls = OU(self.rng, 2.0, 240)
        self.calls_total = self.p.get('calls_total_start', 0)
        self.rejected = 0
        self.step(now, 0.001)

    def step(self, now, dt):
        p = self.p
        self.now_ = now
        up_s = now - self.boot
        trunks = [f for f in self.ifaces if f.get('role') == 'trunk']
        for i, f in enumerate(self.ifaces):
            fault = (f.get('role') == 'trunk' and self.active('trunk_down') and f is trunks[0]) or \
                    (f.get('role') == 'lan' and self.active('lan_down'))
            # after a boot, Ethernet comes up at ~20 s, the trunks synchronise at ~40 s
            ready = up_s >= (20 if f.get('role') == 'lan' else 40 + 5 * i)
            self.set_oper(f, ready and not fault, now)
        up_trunks = [f for f in trunks if f['oper'] == UP]
        capacity = p['channels_per_trunk'] * len(up_trunks)
        demand = max(0.0, p['calls_base'] + p['calls_day_swing'] * self.daytime(now) + self.n_calls.step(dt))
        lan_up = any(f['oper'] == UP for f in self.ifaces if f.get('role') == 'lan')
        active = min(demand, capacity) if lan_up else 0.0
        overflow = max(0.0, demand - active)
        # call arrivals: concurrent / mean holding time; rejected = arrivals that found no channel
        self.calls_total += active / p['mean_hold_s'] * dt
        self.rejected += overflow / p['mean_hold_s'] * dt
        for f in self.ifaces:
            role = f.get('role')
            share = active / max(1, len(up_trunks)) if role == 'trunk' else (active if role == 'lan' else 0.05)
            self.count(f, share * 64_000 + 2_000, share * 64_000 + 2_000, dt)   # 64 kbit/s per call, plus signalling
        self.values = {
            'active_calls': int(round(active)),
            'call_demand': int(round(demand)),
            'calls_rejected_total': int(self.rejected),
            'calls_total': int(self.calls_total),
            'trunks_up': len(up_trunks), 'trunks_total': len(trunks),
            'channels_free': int(capacity - round(active)),
            'lan_up': 1 if lan_up else 0,
            'uptime_s': int(up_s),
        }

    def alarms(self):
        v = self.values
        out = []
        if v['trunks_up'] < v['trunks_total']:
            out.append('trunk_down')
        if v['call_demand'] > v['active_calls']:
            out.append('calls_overflowing')
        if not v['lan_up']:
            out.append('lan_down')
        return out


class TetraBaseStation(SnmpDevice):
    """A TETRA base station: carriers with traffic channels, and the site link to the switching
    and management infrastructure. If the site link fails the station falls back to local site
    trunking: crews on the site can talk to each other but not to dispatch."""

    def __init__(self, manifest, seed, now):
        super().__init__(manifest, seed, now)
        self.n_use = OU(self.rng, 1.2, 180)
        self.n_rssi = OU(self.rng, 1.5, 120)
        self.step(now, 0.001)

    def step(self, now, dt):
        p = self.p
        self.now_ = now
        up_s = now - self.boot
        carriers = [f for f in self.ifaces if f.get('role') == 'carrier']
        for i, f in enumerate(self.ifaces):
            role = f.get('role')
            fault = (role == 'site_link' and self.active('site_link_down')) or \
                    (role == 'carrier' and self.active('carrier_failure') and f is carriers[-1])
            ready = up_s >= (30 if role == 'site_link' else 60 + 10 * i)
            self.set_oper(f, ready and not fault, now)
        link_up = any(f['oper'] == UP for f in self.ifaces if f.get('role') == 'site_link')
        up_carriers = [f for f in carriers if f['oper'] == UP]
        # carrier 1 gives 3 traffic channels (one timeslot is the control channel), the rest 4 each
        channels = (3 + 4 * (len(up_carriers) - 1)) if up_carriers else 0
        busy = min(channels, max(0.0, p['busy_base'] + p['busy_day_swing'] * self.daytime(now) + self.n_use.step(dt)))
        for f in self.ifaces:
            self.count(f, 36_000 * busy / max(1, len(up_carriers)) + 4_000, 36_000 * busy / max(1, len(up_carriers)) + 4_000, dt)
        self.values = {
            'site_link_up': 1 if link_up else 0,
            'site_mode': 1 if link_up and up_carriers else (2 if up_carriers else 0),   # 1 wide-area, 2 local fallback, 0 off air
            'carriers_up': len(up_carriers), 'carriers_total': len(carriers),
            'traffic_channels_total': channels,
            'traffic_channels_busy': int(round(busy)),
            'registered_radios': int(p['radios_base'] + p['radios_day_swing'] * self.daytime(now)) if up_carriers else 0,
            'uplink_rssi_dbm': round(-95 + self.n_rssi.step(dt), 1) if up_carriers else -140,
            'cabinet_temp_c': round(p['ambient_c'] + 8 + 2 * math.sin(now / 900), 1),
            'uptime_s': int(up_s),
        }

    def alarms(self):
        v = self.values
        out = []
        if not v['site_link_up']:
            out.append('site_link_down')
        if v['carriers_up'] < v['carriers_total']:
            out.append('carrier_failure')
        return out
