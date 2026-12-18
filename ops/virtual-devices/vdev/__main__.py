"""A virtual device: the controller program of one piece of equipment.

Power is part of the world: a device with `power.fed_from` in its manifest takes its supply from
the device upstream (the panel, generator or UPS that feeds it, asked over the lab network the way
a cable "asks" its breaker). When the supply goes, a device whose controller runs off that supply
goes dark: its ports stop answering; when it returns, the device boots again (uptime from zero).

  python -m vdev run      --manifest M --name ERSS-UPS-01      boot it (Modbus TCP + lab control)
  python -m vdev history  --manifest M --name ERSS-UPS-01      write N days of past readings (CSV)

The same behaviour produces the live readings and the history, so Studio's baseline and the
live feed come from one program.
"""

import argparse
import asyncio
import csv
import datetime as dt
import json
import logging
import os
import random
import threading
import time
import urllib.request
import zlib
from pathlib import Path

from .control import serve_control
from .modbus import ModbusServer
from .models import behaviour_for
from .registers import RegisterMap
from .snmp import serve_snmp

log = logging.getLogger('vdev')
TICK_S = 1.0


class Device:

    def __init__(self, manifest, name, seed, data_dir):
        self.manifest, self.name = manifest, name
        self.seed = seed
        self.lock = threading.Lock()
        power = manifest.get('power', {})
        self.fed_from = power.get('fed_from')               # {"host": ..., "port": 8080} or None
        self.runs_off_feed = power.get('controller_supply', 'own') == 'feed'
        self.min_v = power.get('min_v', 160)
        self.boot_s = power.get('boot_s', 30)
        self.supply = {'v': 230.0, 'hz': 50.0, 'source': 'utility'} if not self.fed_from else {'v': 0.0, 'hz': 0.0, 'source': 'unknown'}
        self.powered, self.booting_until = True, None
        self.model = behaviour_for(manifest, seed, self.now())
        self.model.supply = self.supply
        self.registers = RegisterMap(manifest) if 'modbus_tcp' in manifest['protocol'] else None
        self.shown = self._expose()
        serial_fmt = manifest['identity'].get('serial_format', 'VD%s-%06d')
        self.serial = serial_fmt % (manifest['catalogue_id'].split('-')[1], zlib.crc32(name.encode()) % 1_000_000)
        self.model.serial = self.serial
        sreg = next((r for r in manifest.get('registers', []) if r['name'] == 'serial_number'), None)
        self.manifest.setdefault('constants', {}).setdefault(
            'serial_number', self.serial if not sreg or sreg['type'] == 'string' else zlib.crc32(name.encode()) % 100_000_000)
        self.model.device_name = name
        self.data_dir = Path(data_dir) if data_dir else None
        self.events = []
        self.modbus = self.snmp = None

    def _expose(self):
        values = {**self.manifest.get('constants', {}), **self.model.values}
        return self.registers.update(values) if self.registers else values

    def mib(self):
        with self.lock:
            return self.model.mib()

    def set_supply(self, supply):
        """Called by the feed watcher with what the upstream device delivers."""
        with self.lock:
            self.supply.update(supply)
        live = supply.get('v', 0) >= self.min_v
        if not self.runs_off_feed:
            return
        if self.powered and not live:
            self.powered, self.booting_until = False, None
            self.event('power lost', f'supply {supply.get("v", 0):.0f} V from {supply.get("source")}')
        elif not self.powered and live and self.booting_until is None:
            self.booting_until = self.now() + self.boot_s
            self.event('power restored', f'booting, {self.boot_s} s')
        elif not self.powered and live and self.now() >= self.booting_until:
            with self.lock:
                self.model.reboot(self.now())
            self.powered, self.booting_until = True, None
            self.event('booted', 'answering again')

    @staticmethod
    def now():
        return time.time()

    def comms_down(self):
        return self.model.active('comms_loss')

    def feed(self):
        with self.lock:
            out = self.model.feed() if self.powered or not self.runs_off_feed else {'v': 0.0, 'hz': 0.0, 'source': 'none'}
        return out

    def tick(self, dt_s):
        with self.lock:
            before = set(self.model.alarms())
            self.model.powered = self.powered
            self.model.step(self.now(), dt_s)
            self.shown = self._expose()
            after = set(self.model.alarms())
        for a in sorted(after - before):
            self.event('alarm raised', a)
        for a in sorted(before - after):
            self.event('alarm cleared', a)

    def event(self, what, detail):
        stamp = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
        self.events = (self.events + [{'at': stamp, 'event': what, 'detail': detail}])[-50:]
        log.info('%s: %s', what, detail)

    def inject(self, fault):
        with self.lock:
            self.model.inject(fault, self.now())
        self.event('fault injected', fault)

    def clear(self, fault=None):
        with self.lock:
            self.model.clear(fault)
        self.event('fault cleared', fault or 'all')

    def state(self):
        with self.lock:
            return {
                'device': self.name,
                'serial': self.serial,
                'catalogue_id': self.manifest['catalogue_id'],
                'identity': self.manifest['identity'],
                'uptime_s': self.shown.get('uptime_s'),
                'powered': self.powered,
                'booting': self.booting_until is not None,
                'supply': dict(self.supply),
                'feeds_out': self.model.feed(),
                'registers': self.shown,
                'alarms': self.model.alarms(),
                'faults': {k: {'since': dt.datetime.fromtimestamp(v['since'], dt.timezone.utc).isoformat(timespec='seconds')}
                           for k, v in self.model.faults.items()},
                'available_faults': self.manifest.get('faults', {}),
                'events': self.events[-15:],
            }


async def datalog(device, every_s):
    """The controller's own flat-file log, as a real one keeps on its flash."""
    path = device.data_dir / 'datalog.csv'
    names = [r['name'] for r in device.manifest['registers']] if device.registers else sorted(device.shown)
    while True:
        await asyncio.sleep(every_s)
        try:
            if path.exists() and path.stat().st_size > 20_000_000:
                path.replace(path.with_suffix('.1.csv'))
            new = not path.exists()
            with path.open('a', newline='') as f:
                w = csv.writer(f)
                if new:
                    w.writerow(['timestamp'] + names)
                stamp = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
                w.writerow([stamp] + ([device.shown.get(n, '') for n in names] if device.powered else [''] * len(names)))
        except OSError as e:
            log.warning('datalog: %s', e)


async def run(args, manifest):
    device = Device(manifest, args.name, args.seed, args.data_dir)
    ident = manifest['identity']
    log.info('%s %s  firmware %s  serial %s', ident['vendor_name'], ident['model_name'], ident['revision'], device.serial)
    log.info('device name %s, behaviour %s', args.name, manifest['model']['behaviour'])
    if device.data_dir:
        device.data_dir.mkdir(parents=True, exist_ok=True)

    tasks = []
    if device.registers:
        device.modbus = ModbusServer(device)
        server = await device.modbus.serve(args.host, args.port)
        tasks.append(asyncio.create_task(server.serve_forever()))
    if 'snmp' in manifest['protocol']:
        device.snmp = await serve_snmp(device, args.host, int(os.environ.get('SNMP_PORT') or manifest['protocol']['snmp'].get('port', 161)))
    serve_control(device, args.host, args.control_port, os.environ.get('CONTROL_TOKEN', ''))
    if device.fed_from:
        tasks.append(asyncio.create_task(watch_feed(device)))
    if device.data_dir:
        tasks.append(asyncio.create_task(datalog(device, args.datalog_every)))

    last = time.monotonic()
    while True:
        await asyncio.sleep(TICK_S)
        t = time.monotonic()
        device.tick(t - last)
        last = t


async def watch_feed(device):
    """The cable to the upstream device: once a second, what does it deliver?"""
    f = device.fed_from
    url = f'http://{os.environ.get("FED_FROM") or "%s:%s" % (f["host"], f.get("port", 8080))}/power'   # FED_FROM=host:port to override
    hdr = {'X-Control-Token': os.environ.get('CONTROL_TOKEN', '')}
    log.info('fed from %s (%s)', f.get('name', f['host']), url)

    def ask():
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=hdr), timeout=2) as r:
                return json.load(r)
        except (OSError, ValueError):
            return {'v': 0.0, 'hz': 0.0, 'source': 'none'}   # upstream gone: no supply

    while True:
        device.set_supply(await asyncio.to_thread(ask))
        await asyncio.sleep(1)


def history(args, manifest):
    """Days of normal operation with a few real-looking incidents, stepped through the same model."""
    end = int(time.time() // args.step * args.step)
    start = end - args.days * 86400
    model = behaviour_for(manifest, args.seed, start)
    regs = RegisterMap(manifest)
    rng = random.Random(args.seed + 1)

    # A month at a station: a couple of short utility outages, one brownout, one fan fault.
    plan = []
    for fault, n, lo, hi in [('mains_failure', args.outages, 6, 25), ('brownout', 1, 40, 70), ('fan_failure', 1, 90, 180)]:
        for _ in range(n):
            at = rng.uniform(start + 86400, end - 86400)
            plan.append((at, at + rng.uniform(lo, hi) * 60, fault))

    names = [r['name'] for r in manifest['registers']]
    out = Path(args.out or f'{args.name}.csv')
    with out.open('w', newline='') as f:
        w = csv.writer(f)
        w.writerow(['timestamp'] + names)
        t = start
        while t <= end:
            for a, b, fault in plan:
                if a <= t < b:
                    model.inject(fault, t)
                elif t >= b and model.active(fault):
                    model.clear(fault)
            model.step(t, args.step)
            shown = regs.update(model.values)
            w.writerow([dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')] + [shown[n] for n in names])
            t += args.step
    print(f'{out}: {args.days} days every {args.step} s, incidents:')
    for a, b, fault in sorted(plan):
        print(f'  {fault:14s} {dt.datetime.fromtimestamp(a, dt.timezone.utc):%Y-%m-%d %H:%M} UTC for {(b - a) / 60:.0f} min')


def main():
    ap = argparse.ArgumentParser(prog='vdev')
    ap.add_argument('command', choices=['run', 'history'])
    ap.add_argument('--manifest', default=os.environ.get('DEVICE_MANIFEST'))
    ap.add_argument('--name', default=os.environ.get('DEVICE_NAME'))
    ap.add_argument('--seed', type=int, default=None)
    ap.add_argument('--host', default=os.environ.get('BIND_HOST', '0.0.0.0'))
    ap.add_argument('--port', type=int, default=int(os.environ.get('MODBUS_PORT', 502)))
    ap.add_argument('--control-port', type=int, default=int(os.environ.get('CONTROL_PORT', 8080)))
    ap.add_argument('--data-dir', default=os.environ.get('DATA_DIR'))
    ap.add_argument('--datalog-every', type=int, default=60)
    ap.add_argument('--days', type=int, default=30)
    ap.add_argument('--step', type=int, default=300, help='history step in seconds')
    ap.add_argument('--outages', type=int, default=2)
    ap.add_argument('--out')
    args = ap.parse_args()
    if not args.manifest or not args.name:
        ap.error('--manifest and --name (or DEVICE_MANIFEST and DEVICE_NAME) are required')
    if args.seed is None:
        args.seed = int(os.environ.get('SEED') or zlib.crc32(args.name.encode()))
    manifest = json.loads(Path(args.manifest).read_text(encoding='utf-8'))

    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(name)s %(message)s', datefmt='%Y-%m-%dT%H:%M:%S')
    if args.command == 'history':
        history(args, manifest)
    else:
        asyncio.run(run(args, manifest))


if __name__ == '__main__':
    main()
