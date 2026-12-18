"""The command centre's power chain, one program per device:

  DEWA utility ─▶ AMF generator controller (ATS) ─▶ LT panel (power meter) ─▶ UPS ─▶ 112 gateway, TETRA base station

Each program runs its equipment's own logic; the cable between two devices is `feed()` upstream and
`self.supply` downstream. A mains failure is therefore not a number someone types: the controller
sees mains go, starts the engine, and transfers; the panel sees the gap; the UPS carries its load
on battery through the gap, or for as long as the battery lasts if the engine never starts.
"""

import math

from .base import OU, Behaviour, lag

SQRT3 = math.sqrt(3)


def site_load_kw(beh, now):
    """The command centre's demand on the LT panel: 24/7 operations, a little higher by day."""
    p = beh.p
    return p['load_base_kw'] + p['load_day_swing_kw'] * beh.daytime(now)


# ---------------------------------------------------------------------------------------------
class AmfGenset(Behaviour):
    """Automatic mains failure controller on a standby diesel generator, with its transfer switch.

    Sequence (times from the manifest): mains fails → mains transient delay → start delay → crank
    (up to N attempts, rest between) → safety-on / warm-up → transfer to generator. Mains returns →
    return delay → transfer back → cooling run → stop. Fail to start locks out with an alarm until
    the lab clears it (on site: an operator resets the controller)."""

    def __init__(self, manifest, seed, now):
        super().__init__(manifest, seed, now)
        r = self.rng
        self.n_v = OU(r, 1.0, 90)
        self.n_hz = OU(r, 0.03, 30)
        self.n_load = OU(r, 3.0, 300)
        self.n_oil = OU(r, 6.0, 60)
        self.state, self.t_state = 'mains_on_load', now
        self.attempts = 0
        self.coolant = self.p['ambient_c'] + 15     # block heater keeps it warm
        self.fuel = self.p['fuel_start_pct']
        self.run_s = self.p.get('engine_hours_start', 412) * 3600.0
        self.starts = self.p.get('starts_start', 186)
        self.alarm = set()
        self.step(now, 0.001)

    def go(self, state, now):
        self.state, self.t_state = state, now

    def mains_ok(self):
        return not self.active('mains_failure')

    def step(self, now, dt):
        p = self.p
        in_state = now - self.t_state
        mains = self.mains_ok()
        s = self.state

        # ---- the controller's sequence -------------------------------------------------
        if s == 'mains_on_load' and not mains:
            self.go('mains_fail_delay', now)
        elif s == 'mains_fail_delay':
            if mains:
                self.go('mains_on_load', now)
            elif in_state >= p['mains_transient_s']:
                self.go('start_delay', now)
        elif s == 'start_delay':
            if mains:
                self.go('mains_on_load', now)
            elif in_state >= p['start_delay_s']:
                self.attempts = 1
                self.go('cranking', now)
        elif s == 'cranking':
            fires = not self.active('fail_to_start') and in_state >= p['crank_to_fire_s']
            if fires:
                self.starts += 1
                self.go('warming', now)
            elif in_state >= p['crank_s']:
                if self.attempts >= p['crank_attempts']:
                    self.alarm.add('fail_to_start')
                    self.go('locked_out', now)
                else:
                    self.go('crank_rest', now)
        elif s == 'crank_rest' and in_state >= p['crank_rest_s']:
            self.attempts += 1
            self.go('cranking', now)
        elif s == 'warming' and in_state >= p['safety_on_s']:
            self.go('cooling' if mains else 'gen_on_load', now)    # mains back before transfer: never transferred
        elif s == 'gen_on_load' and mains:
            self.go('mains_return_delay', now)
        elif s == 'mains_return_delay':
            if not mains:
                self.go('gen_on_load', now)
            elif in_state >= p['mains_return_s']:
                self.go('cooling', now)
        elif s == 'cooling':
            if not mains:
                self.go('gen_on_load', now)
            elif in_state >= p['cooldown_s']:
                self.go('mains_on_load', now)
        elif s == 'locked_out':
            # A shutdown alarm latches until it is reset at the controller (here: the fault cleared).
            if not self.active('fail_to_start'):
                self.alarm.discard('fail_to_start')
            if not self.active('high_coolant_temp'):
                self.alarm.discard('high_coolant_temp_shutdown')
            if not self.active('low_fuel'):
                self.alarm.discard('low_fuel_shutdown')
            if not self.alarm:
                self.go('mains_on_load' if mains else 'start_delay', now)
        if self.active('low_fuel') and self.fuel > 9:
            self.fuel = min(self.fuel, 9.5)
        if self.fuel <= 1 and self.state in ('warming', 'gen_on_load', 'mains_return_delay', 'cooling'):
            self.alarm.add('low_fuel_shutdown')
            self.go('locked_out', now)

        # ---- the engine and alternator ---------------------------------------------------
        running = self.state in ('warming', 'gen_on_load', 'mains_return_delay', 'cooling')
        cranking = self.state == 'cranking'
        on_gen = self.state in ('gen_on_load', 'mains_return_delay')   # load stays on the generator until transfer back
        self.on_gen = on_gen
        load_kw = max(5.0, site_load_kw(self, now) + self.n_load.step(dt))
        gen_kw = load_kw if on_gen else (0.03 * p['rated_kw'] if running else 0.0)
        if running:
            self.run_s += dt
            self.fuel = max(0.0, self.fuel - (p['fuel_lph_idle'] + (p['fuel_lph_full'] - p['fuel_lph_idle']) * gen_kw / p['rated_kw'])
                            * dt / 3600 / p['tank_l'] * 100)
        # A cooling fault (radiator blocked, fan belt slipping) heats the engine slowly: the coolant
        # creeps up over half an hour, through the controller's warning, to the shutdown level.
        # That build-up is what an early warning can catch.
        fault = self.active('high_coolant_temp')
        hot = p['coolant_running_c'] + (25 if fault else 0)
        # Normal warm-up first; the slow creep starts once the engine is at its running temperature.
        creeping = fault and self.coolant >= p['coolant_running_c']
        tau = (p.get('coolant_fault_tau_s', 2400) if creeping else 240) if running else 1800
        self.coolant = lag(self.coolant, hot if running else p['ambient_c'] + 15, dt, tau)
        if self.coolant >= p['coolant_shutdown_c'] and running:
            self.alarm.add('high_coolant_temp_shutdown')
            self.go('locked_out', now)
            running = on_gen = False
        if not self.active('high_coolant_temp'):
            self.alarm.discard('high_coolant_temp_shutdown')
        if not self.active('low_fuel'):
            self.alarm.discard('low_fuel_shutdown')

        rpm = p['rated_rpm'] if running else (200.0 if cranking else 0.0)
        gen_hz = (p['nominal_hz'] + self.n_hz.step(dt)) if running else 0.0
        gen_v = (p['nominal_v_ln'] + self.n_v.step(dt) - 2.5 * gen_kw / p['rated_kw']) if running else 0.0
        pf = 0.9
        amps = gen_kw * 1000 / (3 * gen_v * pf) if gen_v > 50 and gen_kw > 0 else 0.0
        mains_v = (p['nominal_v_ln'] + self.n_v.x * 0.8) if mains else 0.0
        batt = 27.6 if running else (21.5 if cranking else 25.4)

        self.values = {
            'oil_pressure_kpa': (420 + self.n_oil.step(dt)) if running else 0.0,
            'coolant_temp_c': self.coolant,
            'fuel_level_pct': self.fuel,
            'charge_alt_v': 28.0 if running else 0.0,
            'battery_v': batt,
            'engine_rpm': rpm,
            'gen_freq_hz': gen_hz,
            'gen_l1n_v': gen_v, 'gen_l2n_v': gen_v * 1.003 if gen_v else 0.0, 'gen_l3n_v': gen_v * 0.997 if gen_v else 0.0,
            'gen_l1_a': amps * 1.02, 'gen_l2_a': amps, 'gen_l3_a': amps * 0.98,
            'mains_l1n_v': mains_v, 'mains_freq_hz': (p['nominal_hz'] + self.n_hz.x * 0.5) if mains else 0.0,
            'gen_total_kw': gen_kw,
            'engine_run_hours': self.run_s / 3600,
            'engine_starts': self.starts,
            'control_mode': 1,        # auto
            'engine_state': self.state,
            'gen_on_load': 1 if on_gen else 0,
            'mains_on_load': 1 if mains and not on_gen else 0,
            'uptime_s': int(now - self.boot),
        }
        self._bus = (gen_v, gen_hz, 'generator') if on_gen else ((mains_v, self.values['mains_freq_hz'], 'mains') if mains else (0.0, 0.0, 'none'))

        self.values.update(self.gencomm_codes())

    # GenComm alarm condition codes (page 154): 1 not active, 2 warning, 3 shutdown
    ALARM_ORDER = [
        ['emergency_stop', 'low_oil_pressure', 'high_coolant_temp', 'low_coolant_temp'],
        ['under_speed', 'over_speed', 'gen_under_frequency', 'gen_over_frequency'],
        ['gen_low_voltage', 'gen_high_voltage', 'battery_low_voltage', 'battery_high_voltage'],
        ['charge_alt_failure', 'fail_to_start', 'fail_to_stop', 'gen_fail_to_close'],
        ['mains_fail_to_close', 'oil_pressure_sender_fault', 'loss_of_mag_pickup', 'mag_pickup_open'],
        ['gen_high_current', 'calibration_lost', 'low_fuel_level', 'can_ecu_warning'],
    ]

    def gencomm_codes(self):
        cond = {a: 1 for row in self.ALARM_ORDER for a in row}
        if 'fail_to_start' in self.alarm:
            cond['fail_to_start'] = 3
        if 'high_coolant_temp_shutdown' in self.alarm:
            cond['high_coolant_temp'] = 3
        elif self.coolant > self.p['coolant_shutdown_c'] - 6:
            cond['high_coolant_temp'] = 2
        if 'low_fuel_shutdown' in self.alarm:
            cond['low_fuel_level'] = 3
        elif self.fuel < 20:
            cond['low_fuel_level'] = 2
        out = {'named_alarm_count': 24}
        for i, row in enumerate(self.ALARM_ORDER, 1):
            out[f'alarm_reg_{i}'] = sum(cond[a] << (12 - 4 * k) for k, a in enumerate(row))
        shutdown = any(c == 3 for c in cond.values())
        warning = any(c == 2 for c in cond.values())
        out['status_flags'] = (1 << 12 if shutdown else 0) | (1 << 10 if warning else 0)
        return out

    def feed(self):
        v, hz, src = self._bus
        return {'v': round(v, 1), 'hz': round(hz, 2), 'source': src}

    def alarms(self):
        out = sorted(self.alarm)
        if not self.mains_ok():
            out.append('mains_failure')
        if self.fuel < 20:
            out.append('low_fuel_warning')
        return out


# ---------------------------------------------------------------------------------------------
class LtPanelMeter(Behaviour):
    """The incomer power meter on the LT panel. Its control power is a DC auxiliary supply, so it
    keeps reporting through a mains gap (and reads 0 V while the bus is dead). The panel passes
    whatever is on the bus to its outgoing feeders."""

    def __init__(self, manifest, seed, now):
        super().__init__(manifest, seed, now)
        r = self.rng
        self.n_load = OU(r, 3.0, 300)
        self.n_v = [OU(r, 0.8, 60) for _ in range(3)]
        self.n_pf = OU(r, 0.01, 600)
        self.kwh = self.p['energy_start_kwh']
        self.step(now, 0.001)

    def step(self, now, dt):
        p = self.p
        bus = self.supply.get('v', 0.0)
        hz = self.supply.get('hz', 0.0)
        live = bus > 50
        vln = [max(0.0, bus * f + n.step(dt)) if live else 0.0 for f, n in zip((1.0, 1.004, 0.996), self.n_v)]
        kw = max(5.0, site_load_kw(self, now) + self.n_load.step(dt)) if live else 0.0
        pf = min(0.99, 0.93 + self.n_pf.step(dt)) if live else 0.0
        amps = [kw * 1000 / (3 * v * pf) * f if live and v > 50 else 0.0 for v, f in zip(vln, (1.03, 1.0, 0.97))]
        self.kwh += kw * dt / 3600
        vll = [vln[0] * SQRT3 * 1.0005, vln[1] * SQRT3 * 0.9998, vln[2] * SQRT3 * 1.0002]
        self.values = {
            'current_a': amps[0], 'current_b': amps[1], 'current_c': amps[2], 'current_avg': sum(amps) / 3,
            'voltage_ab': vll[0], 'voltage_bc': vll[1], 'voltage_ca': vll[2], 'voltage_ll_avg': sum(vll) / 3,
            'voltage_an': vln[0], 'voltage_bn': vln[1], 'voltage_cn': vln[2], 'voltage_ln_avg': sum(vln) / 3,
            'active_power_kw': kw, 'apparent_power_kva': kw / pf if pf else 0.0, 'power_factor': pf, 'power_factor_iec': pf,
            'frequency_hz': hz if live else 0.0,
            'energy_delivered_kwh': self.kwh,
            'supply_source': self.supply.get('source', 'none'),
            'uptime_s': int(now - self.boot),
        }

    def feed(self):
        return {'v': round(self.values['voltage_ln_avg'], 1), 'hz': round(self.values['frequency_hz'], 2),
                'source': self.supply.get('source', 'none')}

    def alarms(self):
        v = self.values['voltage_ln_avg']
        if v < 50:
            return ['bus_dead']
        if not 207 <= v <= 253:
            return ['voltage_out_of_band']
        return []


# ---------------------------------------------------------------------------------------------
class AcUps(Behaviour):
    """Online double-conversion UPS for the command centre's communications equipment.
    Input from the LT panel; output to the 112 gateway, radio base station and CAD servers."""

    def __init__(self, manifest, seed, now):
        super().__init__(manifest, seed, now)
        r = self.rng
        self.n_load = OU(r, 1.5, 300)
        self.n_v = OU(r, 0.3, 30)
        self.n_t = OU(r, 0.1, 120)
        self.soc = 100.0
        self.on_battery = False
        self.output_on = True
        self.temp = None
        self.step(now, 0.001)

    def step(self, now, dt):
        p = self.p
        m = dt / 60
        vin = self.supply.get('v', 0.0)
        hz_in = self.supply.get('hz', 0.0)
        load = p['load_base_pct'] + p['load_day_swing_pct'] * self.daytime(now) + self.n_load.step(dt)
        if self.active('overload'):
            load += 75 * min(1.0, self.elapsed_min('overload', now) / 3)
        load = max(3.0, min(150.0, load))
        cap = 1.0 - (0.6 * min(1.0, self.elapsed_min('battery_degradation', now) / 20) if self.active('battery_degradation') else 0.0)
        full = min(600.0, p['runtime_full_load_min'] * cap * (100 / max(load, 5)) ** p['peukert'])

        input_ok = p['input_low_v'] <= vin <= p['input_high_v']
        self.on_battery = not input_ok
        if input_ok:
            # Auto restart when input returns, once the battery holds the "minimum battery capacity for
            # return from shutdown" (APC's setting, 0 % by default: straight back on).
            if not self.output_on and self.soc >= p.get('restart_min_pct', 0):
                self.output_on = True
            self.soc = min(100.0, self.soc + (0.6 if self.soc < 90 else 0.12) * m)
        elif self.output_on:
            self.soc = max(0.0, self.soc - 100 * m / full)
            if self.soc <= 0.5:
                self.output_on = False
        if self.active('overload') and load > 125 and not self.on_battery:
            pass                                             # on bypass in a real unit; keep it simple
        vout = (p['nominal_out_v'] + self.n_v.step(dt)) if self.output_on else 0.0
        target = p['ambient_c'] + 6 * load / 100 + (3 if self.on_battery else 0)
        self.temp = target if self.temp is None else lag(self.temp, target, dt, 900)
        out_load = load if self.output_on else 0.0
        batt_v = (p['battery_float_v'] if not self.on_battery else p['battery_nominal_v'] * (0.88 + 0.14 * (self.soc / 100) ** 0.5))
        self.values = {
            'input_voltage_v': vin, 'input_frequency_hz': hz_in if vin > 50 else 0.0,
            'output_voltage_v': vout, 'output_frequency_hz': p['nominal_hz'] if self.output_on else 0.0,
            'output_load_pct': out_load,
            'output_real_power_pct': out_load * 0.9,
            'output_current_a': p['rated_va'] * out_load / 100 / max(vout, 1) if self.output_on else 0.0,
            'battery_charge_pct': self.soc,
            'battery_runtime_s': int(self.soc / 100 * full * 60) if self.output_on else 0,
            'battery_voltage_v': batt_v,
            'battery_temperature_c': self.temp - 2 + self.n_t.step(dt),
            'on_battery': 1 if self.on_battery and self.output_on else 0,
            'output_on': 1 if self.output_on else 0,
            'low_battery': 1 if self.output_on and self.on_battery and self.soc < p['low_battery_pct'] else 0,
            'replace_battery': 1 if cap < 0.8 else 0,
            'overload': 1 if out_load > 100 else 0,
            'uptime_s': int(now - self.boot),
        }
        v = self.values
        # UPSStatus_BF (990-9840B): bit 1 online, 2 on battery, 4 output off, 6 input bad, 21 overload
        state = (1 << 4) if not self.output_on else ((1 << 2) if self.on_battery else (1 << 1))
        v['ups_status_bf'] = state | ((1 << 6) if not input_ok else 0) | ((1 << 21) if v['overload'] else 0)
        v['input_status_bf'] = 0 if input_ok else 1

    def feed(self):
        on = self.values['output_on']
        return {'v': round(self.values['output_voltage_v'], 1) if on else 0.0, 'hz': self.p['nominal_hz'] if on else 0.0,
                'source': 'ups_battery' if self.values['on_battery'] else 'ups_online'}

    def alarms(self):
        v = self.values
        return [k for k in ('on_battery', 'low_battery', 'replace_battery', 'overload') if v[k]] + ([] if v['output_on'] else ['output_off'])
