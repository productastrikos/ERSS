"""A Modbus TCP server written for this device (stdlib only, no Modbus library).

It answers what the real controller answers and refuses what the real controller refuses:
  FC 03  Read Holding Registers           the holding-register map
  FC 04  Read Input Registers             the input-register map (if the real device has one)
  FC 43  Read Device Identification (14)  vendor, product code, firmware revision, model …
  anything else                           exception 01 (illegal function)
  an unmapped address                     exception 02 (illegal data address)
  a bad quantity                          exception 03 (illegal data value)
More than `max_connections` masters at once are refused, as on the real controller, and under
the `comms_loss` fault requests are read and dropped so the poller times out.
"""

import asyncio
import logging
import struct

log = logging.getLogger('vdev.modbus')

ILLEGAL_FUNCTION, ILLEGAL_ADDRESS, ILLEGAL_VALUE = 1, 2, 3


class ModbusServer:

    def __init__(self, device):
        self.d = device
        mb = device.manifest['protocol']['modbus_tcp']
        self.max_conn = mb.get('max_connections', 5)
        unit = mb.get('unit_id', 'any')
        self.unit = None if unit == 'any' else int(unit)
        ident = device.manifest['identity']
        self.objects = [ident.get(k, '') for k in (
            'vendor_name', 'product_code', 'revision', 'vendor_url',
            'product_name', 'model_name', 'user_application_name')]
        self.fcs = set(mb.get('function_codes', [3, 43]))
        self.conns = 0
        self.stats = {'requests': 0, 'exceptions': 0, 'dropped': 0, 'clients': {}}

    async def serve(self, host, port):
        server = await asyncio.start_server(self.client, host, port)
        log.info('Modbus TCP listening on %s:%s (unit %s)', host, port, self.unit if self.unit is not None else 'any')
        return server

    async def client(self, reader, writer):
        peer = '%s:%s' % writer.get_extra_info('peername')[:2]
        if not self.d.powered:
            writer.close()                     # no power: nothing behind the port
            return
        if self.conns >= self.max_conn:
            log.warning('refused %s: %s connections already open', peer, self.conns)
            writer.close()
            return
        self.conns += 1
        log.info('master connected %s', peer)
        try:
            while True:
                head = await reader.readexactly(7)
                tid, pid, length, unit = struct.unpack('>HHHB', head)
                if length < 2 or length > 254:
                    break
                pdu = await reader.readexactly(length - 1)
                if pid != 0:
                    continue
                self.stats['clients'][peer.rsplit(':', 1)[0]] = self.d.now()
                if not self.d.powered:
                    break                      # power lost mid-session: the link drops
                if self.d.comms_down():
                    self.stats['dropped'] += 1
                    continue
                if self.unit is not None and unit != self.unit:
                    continue  # not addressed to us: a real device stays silent
                self.stats['requests'] += 1
                resp = self.handle(pdu)
                writer.write(struct.pack('>HHHB', tid, 0, len(resp) + 1, unit) + resp)
                await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            self.conns -= 1
            log.info('master disconnected %s', peer)
            writer.close()

    def error(self, fc, code):
        self.stats['exceptions'] += 1
        return bytes([fc | 0x80, code])

    def handle(self, pdu):
        fc = pdu[0]
        if fc in (3, 4) and fc in self.fcs and self.d.registers.mapped.get(fc):
            if len(pdu) != 5:
                return self.error(fc, ILLEGAL_VALUE)
            start, count = struct.unpack('>HH', pdu[1:5])
            if not 1 <= count <= 125:
                return self.error(fc, ILLEGAL_VALUE)
            words = self.d.registers.read(start, count, fc)
            if words is None:
                return self.error(fc, ILLEGAL_ADDRESS)
            return bytes([fc, 2 * count]) + struct.pack('>%dH' % count, *words)
        if fc == 43 and 43 in self.fcs and len(pdu) >= 4 and pdu[1] == 14:
            return self.device_id(pdu[2], pdu[3])
        return self.error(fc, ILLEGAL_FUNCTION)

    def device_id(self, code, obj):
        """Read Device Identification: 1 basic (0–2), 2 regular (0–6), 4 one object."""
        if code == 1:
            ids = range(0, 3)
        elif code == 2:
            ids = range(0, 7)
        elif code == 4:
            if obj >= len(self.objects):
                return self.error(43, ILLEGAL_ADDRESS)
            ids = [obj]
        else:
            return self.error(43, ILLEGAL_VALUE)
        body = b''.join(bytes([i, len(v := self.objects[i].encode()[:240])]) + v for i in ids)
        # conformity 0x82: regular identification, stream and individual access
        return bytes([43, 14, code, 0x82, 0, 0, len(ids)]) + body
