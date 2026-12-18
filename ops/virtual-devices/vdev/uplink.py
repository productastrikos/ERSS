"""The site's uplink: polls each virtual device over Modbus TCP, as a building gateway does, and
pushes the readings to Studio's Real-Time IoT Engine over HTTPS (device telemetry API).

Only outbound HTTPS is needed: no open port, no Studio-side gateway.

  python -m vdev.uplink --config /opt/vdev/uplink.json

uplink.json:
  { "engine": "https://studio.demo.holasia.ai:11006", "period_s": 10,
    "devices": [ { "name": "ERSS-UPS-01", "host": "10.50.1.21", "port": 502,
                   "manifest": "/opt/vdev/manifests/dc-ups-48v-10kw.json", "token_env": "TOKEN_ERSS_UPS_01" } ] }

Each device's access token comes from the environment (never the file): copy it from the engine
console, Devices -> the device -> Copy access token.
"""

import argparse
import json
import logging
import os
import socket
import struct
import time
import urllib.error
import urllib.request

log = logging.getLogger('uplink')
WORDS = {'float32': 2, 'uint32': 2, 'uint16': 1}


class Master:
    """A minimal Modbus TCP master (FC 3)."""

    def __init__(self, host, port, timeout=5):
        self.addr, self.timeout, self.s, self.tid = (host, port), timeout, None, 0

    def _connect(self):
        if self.s is None:
            self.s = socket.create_connection(self.addr, timeout=self.timeout)

    def close(self):
        if self.s:
            self.s.close()
        self.s = None

    def _exact(self, n):
        b = b''
        while len(b) < n:
            c = self.s.recv(n - len(b))
            if not c:
                raise ConnectionError('closed by device')
            b += c
        return b

    def read(self, start, count):
        self._connect()
        self.tid = (self.tid + 1) & 0xFFFF
        self.s.sendall(struct.pack('>HHHBBHH', self.tid, 0, 6, 0, 3, start, count))
        _, _, length, _ = struct.unpack('>HHHB', self._exact(7))
        body = self._exact(length - 1)
        if body[0] & 0x80:
            raise RuntimeError(f'Modbus exception {body[1]}')
        return struct.unpack('>%dH' % count, body[2:2 + 2 * count])


def decode(words, typ):
    raw = b''.join(struct.pack('>H', w) for w in words)
    if typ == 'float32':
        return round(struct.unpack('>f', raw)[0], 4)
    if typ == 'uint32':
        return struct.unpack('>I', raw)[0]
    return words[0]


def poll(master, regs):
    """One block read over the whole map (as a gateway would), then decode each register."""
    lo = min(r['address'] for r in regs)
    hi = max(r['address'] + WORDS[r['type']] for r in regs)
    words = master.read(lo, hi - lo)
    return {r['name']: decode(words[r['address'] - lo:r['address'] - lo + WORDS[r['type']]], r['type']) for r in regs}


def push(engine, token, values, ts_ms):
    body = json.dumps({'ts': ts_ms, 'values': values}).encode()
    req = urllib.request.Request(f'{engine}/api/v1/{token}/telemetry', data=body, method='POST',
                                 headers={'Content-Type': 'application/json', 'User-Agent': 'erss-vdev-uplink/1.0'})
    with urllib.request.urlopen(req, timeout=10) as r:
        return r.status


def main():
    ap = argparse.ArgumentParser(prog='vdev.uplink')
    ap.add_argument('--config', default=os.environ.get('UPLINK_CONFIG', '/opt/vdev/uplink.json'))
    ap.add_argument('--once', action='store_true', help='one poll and push, then exit')
    a = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(name)s %(message)s', datefmt='%Y-%m-%dT%H:%M:%S')
    cfg = json.load(open(a.config, encoding='utf-8'))
    engine = cfg['engine'].rstrip('/')
    period = cfg.get('period_s', 10)

    devices = []
    for d in cfg['devices']:
        token = os.environ.get(d['token_env'], '').strip()
        if not token:
            log.warning('%s: no token in %s, skipped', d['name'], d['token_env'])
            continue
        regs = json.load(open(d['manifest'], encoding='utf-8'))['registers']
        devices.append({**d, 'token': token, 'regs': regs, 'master': Master(d['host'], d['port']), 'ok': None})
    if not devices:
        raise SystemExit('No device has a token: set them in the environment (see uplink.json)')
    log.info('uplink to %s every %ss: %s', engine, period, ', '.join(d['name'] for d in devices))

    while True:
        started = time.time()
        for d in devices:
            try:
                values = poll(d['master'], d['regs'])
            except (OSError, RuntimeError) as e:
                d['master'].close()
                if d['ok'] is not False:
                    log.warning('%s: no Modbus answer (%s): nothing sent', d['name'], e)
                d['ok'] = False
                continue
            try:
                push(engine, d['token'], values, int(started * 1000))
                if d['ok'] is not True:
                    log.info('%s: polling and pushing (%s)', d['name'], ', '.join(f'{k}={v}' for k, v in list(values.items())[:4]))
                d['ok'] = True
            except urllib.error.HTTPError as e:
                log.warning('%s: engine refused (%s %s)%s', d['name'], e.code, e.reason,
                            ': check the access token' if e.code == 401 else '')
                d['ok'] = None
            except OSError as e:
                log.warning('%s: engine unreachable (%s)', d['name'], e)
                d['ok'] = None
        if a.once:
            break
        time.sleep(max(0.5, period - (time.time() - started)))


if __name__ == '__main__':
    main()
