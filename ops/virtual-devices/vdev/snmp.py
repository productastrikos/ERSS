"""An SNMP agent written for the device (stdlib only, no SNMP library), on UDP 161.

What any NMS, snmpwalk or the gateway's SNMP connector expects of a managed device:
  SNMPv1 and v2c, read-only community
  GetRequest, GetNextRequest, GetBulkRequest (so snmpwalk / snmpbulkwalk work)
  SetRequest                         refused: noAccess (v2c) / readOnly (v1), nothing changes
  unknown object                     noSuchObject / noSuchInstance (v2c), noSuchName (v1)
  end of the MIB                     endOfMibView (v2c), noSuchName (v1)
  wrong community                    silently dropped, as real agents do
  no power / comms_loss              no answer at all: the manager times out

The objects come from the device: `device.mib()` returns {oid tuple: (asn type, value)}.
"""

import asyncio
import bisect
import logging

log = logging.getLogger('vdev.snmp')

INTEGER, OCTETS, NULL, OID, SEQ = 0x02, 0x04, 0x05, 0x06, 0x30
IPADDR, COUNTER32, GAUGE32, TIMETICKS, COUNTER64 = 0x40, 0x41, 0x42, 0x43, 0x46
NO_SUCH_OBJECT, NO_SUCH_INSTANCE, END_OF_MIB = 0x80, 0x81, 0x82
GET, GETNEXT, RESPONSE, SET, GETBULK = 0xA0, 0xA1, 0xA2, 0xA3, 0xA5
TYPES = {'integer': INTEGER, 'string': OCTETS, 'oid': OID, 'ipaddress': IPADDR, 'counter32': COUNTER32,
         'gauge32': GAUGE32, 'timeticks': TIMETICKS, 'counter64': COUNTER64}


# ---- BER -------------------------------------------------------------------------------
def _len(n):
    if n < 0x80:
        return bytes([n])
    b = n.to_bytes((n.bit_length() + 7) // 8, 'big')
    return bytes([0x80 | len(b)]) + b


def tlv(tag, body):
    return bytes([tag]) + _len(len(body)) + body


def enc_int(v, tag=INTEGER):
    v = int(v)
    if tag == INTEGER:
        n = max(1, (v + (v < 0)).bit_length() // 8 + 1)
        return tlv(tag, v.to_bytes(n, 'big', signed=True))
    mod = 1 << (64 if tag == COUNTER64 else 32)
    v %= mod
    b = v.to_bytes(max(1, (v.bit_length() + 7) // 8), 'big')
    if b[0] & 0x80:
        b = b'\0' + b
    return tlv(tag, b)


def enc_oid(oid):
    oid = list(oid)
    out = bytearray([40 * oid[0] + oid[1]])
    for n in oid[2:]:
        chunk = [n & 0x7F]
        n >>= 7
        while n:
            chunk.append(0x80 | (n & 0x7F))
            n >>= 7
        out += bytes(reversed(chunk))
    return tlv(OID, bytes(out))


def enc_value(typ, v):
    if typ in (INTEGER, COUNTER32, GAUGE32, TIMETICKS, COUNTER64):
        return enc_int(v, typ)
    if typ == OCTETS:
        return tlv(OCTETS, v if isinstance(v, bytes) else str(v).encode())
    if typ == OID:
        return enc_oid(parse_oid(v) if isinstance(v, str) else v)
    if typ == IPADDR:
        return tlv(IPADDR, bytes(int(x) for x in str(v).split('.')))
    return tlv(typ, b'')  # NULL and the v2c exceptions


def dec(buf, i=0):
    """One TLV at i: (tag, value bytes, next index)."""
    tag = buf[i]
    n = buf[i + 1]
    i += 2
    if n & 0x80:
        k = n & 0x7F
        n = int.from_bytes(buf[i:i + k], 'big')
        i += k
    return tag, buf[i:i + n], i + n


def dec_seq(body):
    out, i = [], 0
    while i < len(body):
        tag, v, i = dec(body, i)
        out.append((tag, v))
    return out


def dec_int(b):
    return int.from_bytes(b, 'big', signed=True)


def dec_oid(b):
    oid = [b[0] // 40, b[0] % 40]
    n = 0
    for x in b[1:]:
        n = (n << 7) | (x & 0x7F)
        if not x & 0x80:
            oid.append(n)
            n = 0
    return tuple(oid)


def parse_oid(s):
    return tuple(int(x) for x in s.strip('.').split('.'))


# ---- agent -----------------------------------------------------------------------------
class SnmpAgent(asyncio.DatagramProtocol):

    def __init__(self, device):
        self.d = device
        cfg = device.manifest['protocol']['snmp']
        self.community = cfg.get('community', 'public').encode()
        self.stats = {'requests': 0, 'bad_community': 0, 'dropped': 0, 'managers': {}}

    def connection_made(self, transport):
        self.transport = transport

    def datagram_received(self, data, addr):
        try:
            reply = self.handle(data, addr)
        except (IndexError, ValueError) as e:
            log.debug('malformed request from %s: %s', addr, e)
            return
        if reply:
            self.transport.sendto(reply, addr)

    def handle(self, data, addr):
        tag, body, _ = dec(data)
        if tag != SEQ:
            return None
        parts = dec_seq(body)
        version, community = dec_int(parts[0][1]), parts[1][1]
        pdu_tag, pdu = parts[2]
        if version not in (0, 1):
            return None
        if community != self.community:
            self.stats['bad_community'] += 1
            return None
        self.stats['managers'][addr[0]] = self.d.now()
        if not self.d.powered or self.d.comms_down():
            self.stats['dropped'] += 1
            return None
        self.stats['requests'] += 1
        f = dec_seq(pdu)
        rid, a, b = dec_int(f[0][1]), dec_int(f[1][1]), dec_int(f[2][1])
        names = [dec_oid(dec_seq(vb)[0][1]) for _, vb in dec_seq(f[3][1])]
        mib = self.d.mib()
        keys = sorted(mib)
        v1 = version == 0
        err, idx, out = 0, 0, []

        def nxt(oid):
            k = bisect.bisect_right(keys, oid)
            return keys[k] if k < len(keys) else None

        if pdu_tag == GET:
            for n, oid in enumerate(names, 1):
                if oid in mib:
                    out.append((oid, *mib[oid]))
                elif v1:
                    err, idx = 2, n   # noSuchName
                    break
                else:
                    prefix = any(k[:len(oid) - 1] == oid[:-1] for k in keys)
                    out.append((oid, NO_SUCH_INSTANCE if prefix else NO_SUCH_OBJECT, None))
        elif pdu_tag == GETNEXT:
            for n, oid in enumerate(names, 1):
                k = nxt(oid)
                if k is None:
                    if v1:
                        err, idx = 2, n
                        break
                    out.append((oid, END_OF_MIB, None))
                else:
                    out.append((k, *mib[k]))
        elif pdu_tag == GETBULK and not v1:
            non_rep, max_rep = max(0, a), max(0, min(b, 50))
            for oid in names[:non_rep]:
                k = nxt(oid)
                out.append((k, *mib[k]) if k else (oid, END_OF_MIB, None))
            cur = list(names[non_rep:])
            for _ in range(max_rep):
                if not cur:
                    break
                row = []
                for i, oid in enumerate(cur):
                    k = nxt(oid) if oid is not None else None
                    row.append((k, *mib[k]) if k else (oid or names[non_rep + i], END_OF_MIB, None))
                    cur[i] = k
                out += row
                if all(c is None for c in cur):
                    break
        elif pdu_tag == SET:
            err, idx = (4 if v1 else 6), 1   # readOnly / noAccess: this community cannot write
        else:
            return None

        if err:
            vbs = b''.join(tlv(SEQ, enc_oid(o) + tlv(NULL, b'')) for o in names)
        else:
            vbs = b''.join(tlv(SEQ, enc_oid(o) + enc_value(t, v)) for o, t, v in out)
        resp = tlv(RESPONSE, enc_int(rid) + enc_int(err) + enc_int(idx) + tlv(SEQ, vbs))
        return tlv(SEQ, enc_int(version) + tlv(OCTETS, self.community) + resp)


async def serve_snmp(device, host, port):
    loop = asyncio.get_running_loop()
    agent = SnmpAgent(device)
    await loop.create_datagram_endpoint(lambda: agent, local_addr=(host, port))
    log.info('SNMP agent on udp %s:%s (v1/v2c, read-only)', host, port)
    return agent
