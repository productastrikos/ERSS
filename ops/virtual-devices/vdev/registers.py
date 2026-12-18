"""The device's register map, built from its manifest, and the 16-bit images a Modbus master reads.

A register entry in the manifest:
  name      the tag the value is published under
  address   0-based protocol address (vendor documents often print 1-based register numbers:
            keep that in `doc_register` for traceability, put the wire address here)
  fc        3 holding registers (default) or 4 input registers
  type      int16 | uint16 | int32 | uint32 | float32 | string
  scale     raw = round(value * scale) for integer types (APC: 512 for /2^9; DSE: 10 for 0.1)
  words     string length in registers (2 characters each)
  word_order / byte_order   override the manifest's protocol default for this register
"""

import struct

from .models.base import quantise

WORDS = {'float32': 2, 'uint32': 2, 'int32': 2, 'uint16': 1, 'int16': 1}
LIMITS = {'uint16': (0, 0xFFFF), 'int16': (-0x8000, 0x7FFF), 'uint32': (0, 0xFFFFFFFF), 'int32': (-0x80000000, 0x7FFFFFFF)}
PACK = {'uint16': '>H', 'int16': '>h', 'uint32': '>I', 'int32': '>i', 'float32': '>f'}


def width(r):
    return r.get('words', 0) if r['type'] == 'string' else WORDS[r['type']]


class RegisterMap:

    def __init__(self, manifest):
        mb = manifest['protocol']['modbus_tcp']
        self.default_bytes = mb.get('byte_order', 'BIG')
        self.default_words = mb.get('word_order', 'BIG')
        self.regs = sorted(manifest['registers'], key=lambda r: (r.get('fc', 3), r['address']))
        self.mapped = {3: set(), 4: set()}
        for r in self.regs:
            fc = r.get('fc', 3)
            if fc not in self.mapped:
                raise SystemExit(f'{r["name"]}: fc must be 3 or 4')
            for a in range(r['address'], r['address'] + width(r)):
                if a in self.mapped[fc]:
                    raise SystemExit(f'Register {a} (fc {fc}) is mapped twice')
                self.mapped[fc].add(a)
        # What the real device returns for addresses it defines but does not implement (DSE: 0xFFFF),
        # or inside a block read (APC: zeros): protocol.modbus_tcp.fill = [{fc, start, end, word}].
        self.base = {3: {}, 4: {}}
        for f in mb.get('fill', []):
            for a in range(f['start'], f['end'] + 1):
                pat = f.get('words', [f.get('word', 0)])
                self.base[f.get('fc', 3)][a] = pat[(a - f['start']) % len(pat)]
        self.images = {fc: {**self.base[fc], **{a: 0 for a in s}} for fc, s in self.mapped.items()}

    def _words(self, r, value):
        typ = r['type']
        if typ == 'string':
            raw = str(value).encode('ascii', 'replace')[:2 * r['words']].ljust(2 * r['words'], b'\0')
        elif typ == 'float32':
            raw = struct.pack('>f', float(value))
        else:
            lo, hi = LIMITS[typ]
            raw = struct.pack(PACK[typ], max(lo, min(hi, int(round(float(value) * r.get('scale', 1))))))
        big_bytes = r.get('byte_order', self.default_bytes) == 'BIG'
        words = [int.from_bytes(raw[i:i + 2], 'big' if big_bytes else 'little') for i in range(0, len(raw), 2)]
        if typ != 'string' and r.get('word_order', self.default_words) != 'BIG':
            words.reverse()
        return words

    def update(self, values):
        """Quantise to each register's resolution and rebuild the images. Returns what was exposed,
        in engineering units (what a master reads after applying the documented scale)."""
        shown = {}
        images = {fc: dict(img) for fc, img in self.images.items()}
        for r in self.regs:
            v = values.get(r['name'], '' if r['type'] == 'string' else 0)
            if r['type'] == 'float32':
                v = quantise(v, r.get('resolution'))
            elif r['type'] != 'string':
                lo, hi = LIMITS[r['type']]
                raw = max(lo, min(hi, int(round(float(v) * r.get('scale', 1)))))
                v = raw / r['scale'] if r.get('scale', 1) != 1 else raw
                v = round(v, 4) if isinstance(v, float) else v
            shown[r['name']] = v
            for i, w in enumerate(self._words(r, v if r['type'] in ('string', 'float32') else values.get(r['name'], 0))):
                images[r.get('fc', 3)][r['address'] + i] = w
        self.images = images  # swapped whole: a reader never sees half an update
        return shown

    def read(self, start, count, fc=3):
        """Words for a read, or None if any address in the range is not mapped (exception 02)."""
        image = self.images.get(fc, {})
        out = []
        for a in range(start, start + count):
            if a not in image:
                return None
            out.append(image[a])
        return out
