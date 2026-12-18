"""Read a Modbus TCP device the way Studio's IoT engine does (stdlib only, runs anywhere).

  python tools/modbus_read.py HOST PORT                    identify the device and read its map once
  python tools/modbus_read.py HOST PORT --watch 10         poll every 10 s, like Studio's pollPeriod
  python tools/modbus_read.py HOST PORT --manifest M       name the registers from a manifest

Without a manifest it reads the eight float32 registers of Studio's DC UPS template (0–15).
"""

import argparse
import json
import socket
import struct
import sys
import time

STUDIO_DC_UPS = [
    ('input_voltage_v', 0, 'float32'), ('output_voltage_v', 2, 'float32'),
    ('input_frequency_hz', 4, 'float32'), ('battery_charge_pct', 6, 'float32'),
    ('load_pct', 8, 'float32'), ('output_power_kw', 10, 'float32'),
    ('temperature_c', 12, 'float32'), ('runtime_remaining_min', 14, 'float32'),
]
WORDS = {'float32': 2, 'uint32': 2, 'int32': 2, 'uint16': 1, 'int16': 1}
EXC = {1: 'illegal function', 2: 'illegal data address', 3: 'illegal data value'}


class Master:
    def __init__(self, host, port, unit=0, timeout=5):
        self.s = socket.create_connection((host, port), timeout=timeout)
        self.unit, self.tid = unit, 0

    def request(self, pdu):
        self.tid = (self.tid + 1) & 0xFFFF
        self.s.sendall(struct.pack('>HHHB', self.tid, 0, len(pdu) + 1, self.unit) + pdu)
        head = self._exact(7)
        tid, _, length, _ = struct.unpack('>HHHB', head)
        body = self._exact(length - 1)
        if body[0] & 0x80:
            raise RuntimeError(f'exception {body[1]} ({EXC.get(body[1], "?")})')
        return body

    def _exact(self, n):
        b = b''
        while len(b) < n:
            chunk = self.s.recv(n - len(b))
            if not chunk:
                raise ConnectionError('closed by device')
            b += chunk
        return b

    def read_holding(self, start, count):
        body = self.request(struct.pack('>BHH', 3, start, count))
        return list(struct.unpack('>%dH' % count, body[2:2 + 2 * count]))

    def identify(self):
        body = self.request(bytes([43, 14, 2, 0]))
        n, i, out = body[6], 7, {}
        names = ['VendorName', 'ProductCode', 'Revision', 'VendorUrl', 'ProductName', 'ModelName', 'UserApplicationName']
        for _ in range(n):
            oid, ln = body[i], body[i + 1]
            out[names[oid] if oid < len(names) else oid] = body[i + 2:i + 2 + ln].decode(errors='replace')
            i += 2 + ln
        return out


def decode(words, r):
    """Engineering value of one register entry: (name, address, type) or a manifest entry."""
    typ, scale = (r['type'], r.get('scale', 1)) if isinstance(r, dict) else (r[2], 1)
    raw = b''.join(struct.pack('>H', w) for w in words)
    if typ == 'string':
        return raw.rstrip(b'\0 ').decode('ascii', 'replace')
    v = struct.unpack({'float32': '>f', 'uint32': '>I', 'int32': '>i', 'uint16': '>H', 'int16': '>h'}[typ], raw)[0]
    return round(v / scale, 3) if scale != 1 else (round(v, 3) if typ == 'float32' else v)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('host')
    ap.add_argument('port', type=int)
    ap.add_argument('--unit', type=int, default=0)
    ap.add_argument('--watch', type=float, default=0)
    ap.add_argument('--manifest')
    a = ap.parse_args()
    regs = STUDIO_DC_UPS
    if a.manifest:
        regs = json.load(open(a.manifest, encoding='utf-8'))['registers']

    m = Master(a.host, a.port, a.unit)
    try:
        print('Device identification:', json.dumps(m.identify()))
    except RuntimeError as e:
        print('Device identification:', e)
    while True:
        out = {}
        for r in regs:   # one read per tag, as Studio's Device Protocol defines them
            if isinstance(r, dict):
                n = r.get('words') if r['type'] == 'string' else WORDS[r['type']]
                out[r['name']] = decode(m.read_holding(r['address'], n), r)
            else:
                out[r[0]] = decode(m.read_holding(r[1], WORDS[r[2]]), r)
        print(time.strftime('%H:%M:%S'), json.dumps(out))
        if not a.watch:
            break
        time.sleep(a.watch)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (OSError, RuntimeError) as e:
        sys.exit(f'error: {e}')
