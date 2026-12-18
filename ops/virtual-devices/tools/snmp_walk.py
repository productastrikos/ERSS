"""snmpwalk / snmpget for machines without net-snmp (stdlib only, SNMPv2c).

  python tools/snmp_walk.py HOST PORT                      walk the whole agent (GETBULK)
  python tools/snmp_walk.py HOST PORT 1.3.6.1.2.1.2.2.1.8  walk a subtree (here ifOperStatus)
  python tools/snmp_walk.py HOST PORT --get 1.3.6.1.2.1.1.3.0

Where net-snmp is installed, the standard commands do the same:
  snmpwalk -v2c -c public HOST:PORT
  snmpbulkwalk -v2c -c public HOST:PORT IF-MIB::ifOperStatus
"""

import argparse
import os
import socket
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from vdev.snmp import (COUNTER32, COUNTER64, END_OF_MIB, GAUGE32, GET, GETBULK, INTEGER, IPADDR, NO_SUCH_INSTANCE,  # noqa: E402
                       NO_SUCH_OBJECT, OCTETS, OID, SEQ, TIMETICKS, dec, dec_int, dec_oid, dec_seq, enc_int, enc_oid, parse_oid, tlv)

NAMES = {
    '1.3.6.1.2.1.1.1': 'sysDescr', '1.3.6.1.2.1.1.2': 'sysObjectID', '1.3.6.1.2.1.1.3': 'sysUpTime', '1.3.6.1.2.1.1.4': 'sysContact',
    '1.3.6.1.2.1.1.5': 'sysName', '1.3.6.1.2.1.1.6': 'sysLocation', '1.3.6.1.2.1.1.7': 'sysServices', '1.3.6.1.2.1.2.1': 'ifNumber',
    '1.3.6.1.2.1.2.2.1.1': 'ifIndex', '1.3.6.1.2.1.2.2.1.2': 'ifDescr', '1.3.6.1.2.1.2.2.1.3': 'ifType', '1.3.6.1.2.1.2.2.1.4': 'ifMtu',
    '1.3.6.1.2.1.2.2.1.5': 'ifSpeed', '1.3.6.1.2.1.2.2.1.6': 'ifPhysAddress', '1.3.6.1.2.1.2.2.1.7': 'ifAdminStatus',
    '1.3.6.1.2.1.2.2.1.8': 'ifOperStatus', '1.3.6.1.2.1.2.2.1.9': 'ifLastChange', '1.3.6.1.2.1.2.2.1.10': 'ifInOctets',
    '1.3.6.1.2.1.2.2.1.11': 'ifInUcastPkts', '1.3.6.1.2.1.2.2.1.14': 'ifInErrors', '1.3.6.1.2.1.2.2.1.16': 'ifOutOctets',
    '1.3.6.1.2.1.2.2.1.17': 'ifOutUcastPkts', '1.3.6.1.2.1.2.2.1.20': 'ifOutErrors', '1.3.6.1.2.1.31.1.1.1.1': 'ifName',
    '1.3.6.1.2.1.31.1.1.1.6': 'ifHCInOctets', '1.3.6.1.2.1.31.1.1.1.10': 'ifHCOutOctets', '1.3.6.1.2.1.31.1.1.1.15': 'ifHighSpeed',
    '1.3.6.1.2.1.31.1.1.1.18': 'ifAlias',
    '1.3.6.1.4.1.5003.15.3.1.1.1.2': 'acKpiSbcCallStatsCurrentGlobalActiveCallsIn',
    '1.3.6.1.4.1.5003.15.4.1.1.2.1.1.32': 'acKpiGatewayCallStatsCurrentIpGroupActiveCalls',
    '1.3.6.1.4.1.8072.9999.9999': 'netSnmpPlaypen(lab)',
}
TYPE = {INTEGER: 'INTEGER', OCTETS: 'STRING', OID: 'OID', IPADDR: 'IpAddress', COUNTER32: 'Counter32', GAUGE32: 'Gauge32',
        TIMETICKS: 'Timeticks', COUNTER64: 'Counter64'}


def label(oid):
    s = '.'.join(map(str, oid))
    for k in sorted(NAMES, key=len, reverse=True):
        if s == k or s.startswith(k + '.'):
            return NAMES[k] + s[len(k):]
    return s


def show(tag, v):
    if tag in (INTEGER,):
        return dec_int(v)
    if tag in (COUNTER32, GAUGE32, COUNTER64):
        return int.from_bytes(v, 'big')
    if tag == TIMETICKS:
        t = int.from_bytes(v, 'big')
        return f'({t}) {t // 360000 // 24}d {t // 360000 % 24:02d}:{t // 6000 % 60:02d}:{t // 100 % 60:02d}'
    if tag == OID:
        return label(dec_oid(v))
    if tag == OCTETS:
        return v.decode() if all(32 <= c < 127 for c in v) else ':'.join('%02x' % c for c in v)
    return {NO_SUCH_OBJECT: 'No Such Object', NO_SUCH_INSTANCE: 'No Such Instance', END_OF_MIB: 'End of MIB'}.get(tag, v.hex())


def request(sock, addr, community, pdu_tag, oids, a=0, b=0, rid=[1]):
    rid[0] += 1
    vbs = b''.join(tlv(SEQ, enc_oid(o) + tlv(0x05, b'')) for o in oids)
    pdu = tlv(pdu_tag, enc_int(rid[0]) + enc_int(a) + enc_int(b) + tlv(SEQ, vbs))
    sock.sendto(tlv(SEQ, enc_int(1) + tlv(OCTETS, community.encode()) + pdu), addr)
    _, body, _ = dec(sock.recv(65535))
    f = dec_seq(dec_seq(body)[2][1])
    if dec_int(f[1][1]):
        raise RuntimeError(f'error-status {dec_int(f[1][1])} at {dec_int(f[2][1])}')
    out = []
    for _, vb in dec_seq(f[3][1]):
        (_, o), (t, v) = dec_seq(vb)
        out.append((dec_oid(o), t, v))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('host')
    ap.add_argument('port', type=int, nargs='?', default=161)
    ap.add_argument('oid', nargs='?', default='1.3.6.1')
    ap.add_argument('--get', action='store_true')
    ap.add_argument('-c', '--community', default='public')
    a = ap.parse_args()
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(3)
    addr = (a.host, a.port)
    root = parse_oid(a.oid)
    try:
        if a.get:
            for o, t, v in request(s, addr, a.community, GET, [root]):
                print(f'{label(o)} = {TYPE.get(t, "")}: {show(t, v)}')
            return
        cur, n = root, 0
        while True:
            rows = request(s, addr, a.community, GETBULK, [cur], 0, 20)
            for o, t, v in rows:
                if t == END_OF_MIB or o[:len(root)] != root:
                    print(f'-- {n} objects')
                    return
                print(f'{label(o)} = {TYPE.get(t, "")}: {show(t, v)}')
                n += 1
                cur = o
    except socket.timeout:
        sys.exit(f'Timeout: No Response from {a.host}:{a.port}')


if __name__ == '__main__':
    main()
