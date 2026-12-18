"""The DC UPS's program: utility input, rectifier, battery string, load and cabinet heat.

Nothing here is random data with limits on it. Load follows the station's day; the battery
charges and discharges against that load (with Peukert's effect, so half the load gives
more than twice the runtime); the DC bus voltage follows the battery's discharge curve; the
cabinet temperature lags behind its heat sources. A fault changes the physics, and the
readings follow from it.
"""

import math

from .base import OU, Behaviour, lag

ALARM_BITS = ['mains_failure', 'low_battery', 'over_temperature', 'overload',
              'battery_degraded', 'input_voltage_abnormal', 'output_off']


class DcUps(Behaviour):

    def __init__(self, manifest, seed, now):
        super().__init__(manifest, seed, now)
        r = self.rng
        self.n_load = OU(r, 2.5, 300)
        self.n_vin = OU(r, 1.2, 120)
        self.n_freq = OU(r, 0.02, 60)
        self.n_vout = OU(r, 0.03, 30)
        self.n_temp = OU(r, 0.08, 60)
        self.n_brown = OU(r, 3.0, 20)
        self.soc = 100.0
        self.on_mains = True
        self.output_on = True
        self.temp = None   # settles on its first step
        self.step(now, 0.001)

    def runtime_full(self, load, cap):
        """Minutes a full battery lasts at `load` %: 12 min at 100 %, more than double at 50 %."""
        p = self.p
        return min(600.0, p['runtime_full_load_min'] * cap * (100 / max(load, 5)) ** p['peukert'])

    def step(self, now, dt):
        p = self.p
        m = dt / 60
        day = self.daytime(now)

        # Load: the station's day plus drift; an overload adds up to +70 % over 3 minutes.
        load = p['load_base_pct'] + p['load_day_swing_pct'] * day + self.n_load.step(dt)
        if self.active('overload'):
            load += 70 * min(1.0, self.elapsed_min('overload', now) / 3)
        load = max(3.0, min(140.0, load))

        # Utility input.
        if self.active('mains_failure'):
            vin, freq = 0.0, 0.0
        else:
            vin = p['nominal_input_v'] + self.n_vin.step(dt)
            if self.active('brownout'):
                vin -= min(60.0, 1.0 * self.elapsed_min('brownout', now)) + abs(self.n_brown.step(dt))
            freq = p['nominal_freq_hz'] + self.n_freq.step(dt)
        # Transfer to battery below the low limit; come back only above the retransfer limit.
        if self.on_mains and vin < p['input_low_transfer_v']:
            self.on_mains = False
        elif not self.on_mains and vin >= p['input_retransfer_v']:
            self.on_mains = True
        if vin < 100:
            freq = 0.0

        # Battery capacity (a degrading battery fades to 40 % over 20 minutes).
        cap = 1.0
        if self.active('battery_degradation'):
            cap = 1.0 - 0.6 * min(1.0, self.elapsed_min('battery_degradation', now) / 20)
        full = self.runtime_full(load, cap)

        if self.on_mains:
            if not self.output_on and self.soc > 5:
                self.output_on = True          # auto-restart when the utility returns
            rate = 0.8 if self.soc < 85 else 0.15   # %/min: bulk charge, then absorption
            self.soc = min(100.0, self.soc + rate * m)
        elif self.output_on:
            self.soc = max(0.0, self.soc - 100 * m / full)
            if self.soc <= 0.5:
                self.output_on = False         # low-voltage disconnect

        # DC bus.
        if not self.output_on:
            vout = 0.0
        elif self.on_mains:
            vout = (p['boost_v'] if self.soc < 99 else p['float_v']) - 0.3 * load / 100
        else:
            vout = 44 + 8 * (self.soc / 100) ** 0.6 - 0.8 * load / 100
        if vout:
            vout += self.n_vout.step(dt)

        # Cabinet temperature: room, load, discharge heat, and a dead fan.
        target = p['ambient_c'] + 2 * day + 9 * load / 100
        if not self.on_mains and self.output_on:
            target += 4
        if self.active('fan_failure'):
            target += 24
        self.temp = target if self.temp is None else lag(self.temp, target, dt, 12 * 60)

        out_load = load if self.output_on else 0.0
        self.values = {
            'input_voltage_v': max(0.0, vin),
            'output_voltage_v': vout,
            'input_frequency_hz': freq,
            'battery_charge_pct': self.soc,
            'load_pct': out_load,
            'output_power_kw': p['rated_kw'] * out_load / 100 * (1 + 0.004 * self.n_vout.x),
            'temperature_c': self.temp + self.n_temp.step(dt),
            'runtime_remaining_min': self.soc / 100 * full if self.output_on else 0.0,
        }
        self._cap = cap
        bits = self.alarm_flags(vin)
        self.values['alarm_code'] = sum(1 << i for i, on in enumerate(bits) if on)
        if not self.output_on:
            status = 3
        elif not self.on_mains:
            status = 2 if self.soc < p['low_battery_pct'] else 1
        else:
            status = 0
        self.values['ups_status'] = status
        self.values['uptime_s'] = int(now - self.boot)

    def alarm_flags(self, vin):
        p, v = self.p, self.values
        return [
            not self.on_mains,
            not self.on_mains and self.soc < p['low_battery_pct'],
            v['temperature_c'] > p['over_temperature_c'],
            v['load_pct'] > 100,
            self._cap < 0.8 if hasattr(self, '_cap') else False,
            self.on_mains and not (207 <= vin <= 253),
            not self.output_on,
        ]

    def alarms(self):
        code = self.values.get('alarm_code', 0)
        return [name for i, name in enumerate(ALARM_BITS) if code & (1 << i)]
