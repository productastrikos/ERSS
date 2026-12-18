"""Builds the site gateway's connector configuration from the device manifests.

The site gateway is the ThingsBoard IoT Gateway, the engine's own gateway software. Its Modbus
connector uses the same configuration format as Studio's Konnekt Device Protocols, so each block
below is what you would paste into a Device Protocol card. Run after changing a manifest:

  python gateway/build_config.py           writes gateway/connectors/modbus.json and snmp.json

On the server, gateway/patch_config.py merges these into the gateway's own tb_gateway.json.
"""
import json
from pathlib import Path

HERE = Path(__file__).parent
MAN = HERE.parent / 'manifests'

# device name, manifest, lab address, profile (deviceType) in the IoT engine
MODBUS = [
    ('ERSS-UPS-01', 'dc-ups-48v-10kw.json', '10.50.1.21', 'ERSS_DC_UPS'),
    ('ERSS-CC-GEN-01', 'dse-7320-amf.json', '10.50.1.41', 'ERSS_CC_GENSET'),
    ('ERSS-CC-MTR-01', 'pm5560-lt-panel.json', '10.50.1.42', 'ERSS_CC_POWER_METER'),
    ('ERSS-CC-UPS-01', 'apc-srt10k.json', '10.50.1.43', 'ERSS_CC_UPS'),
]
SNMP = [
    ('ERSS-CC-SBC-01', 'mediant-1000-112.json', '10.50.1.44', 'ERSS_CC_VOICE_GATEWAY'),
    ('ERSS-CC-TBS-01', 'tetra-bs.json', '10.50.1.45', 'ERSS_CC_RADIO_BASE_STATION'),
]
GW_TYPE = {'float32': '32float', 'uint32': '32uint', 'int32': '32int', 'uint16': '16uint', 'int16': '16int', 'string': 'string'}
WORDS = {'float32': 2, 'uint32': 2, 'int32': 2, 'uint16': 1, 'int16': 1}
IDENTITY = {'meter_name', 'meter_model', 'manufacturer', 'product_id', 'serial_number', 'fw_version', 'model_str', 'sku_str',
            'va_rating', 'w_rating', 'manufacturer_code', 'model_number', 'test_string', 'test_4b_1', 'test_2b_1'}


def modbus_row(r):
    row = {'tag': r['name'], 'type': GW_TYPE[r['type']], 'functionCode': r.get('fc', 3),
           'objectsCount': r['words'] if r['type'] == 'string' else WORDS[r['type']], 'address': r['address']}
    if r.get('scale', 1) != 1:
        row['divider'] = r['scale']
    return row


def modbus():
    slaves = []
    for name, fn, host, profile in MODBUS:
        m = json.loads((MAN / fn).read_text(encoding='utf-8'))
        mb = m['protocol']['modbus_tcp']
        regs = [r for r in m['registers'] if not r['name'].startswith('test_')]
        slaves.append({
            'name': name, 'deviceName': name, 'deviceType': profile,
            'host': host, 'port': 502, 'type': 'tcp', 'method': 'socket', 'unitId': 1, 'timeout': 5,
            'byteOrder': mb.get('byte_order', 'BIG'), 'wordOrder': mb.get('word_order', 'BIG'),
            'pollPeriod': 10000, 'sendDataOnlyOnChange': False,
            'connectAttemptTimeMs': 5000, 'connectAttemptCount': 5, 'waitAfterFailedAttemptsMs': 30000,
            'retries': True, 'retryOnEmpty': True, 'retryOnInvalid': True,
            'attributes': [modbus_row(r) for r in regs if r['name'] in IDENTITY],
            'timeseries': [modbus_row(r) for r in regs if r['name'] not in IDENTITY],
            'attributeUpdates': [], 'rpc': [],
        })
    return {'master': {'slaves': slaves}}


def snmp():
    devices = []
    for name, fn, host, profile in SNMP:
        m = json.loads((MAN / fn).read_text(encoding='utf-8'))
        get = lambda key, oid: {'key': key, 'method': 'get', 'oid': oid, 'timeout': 6}
        tele = [get('sys_uptime_ticks', '1.3.6.1.2.1.1.3.0')]
        for f in m.get('interfaces', []):
            tele.append(get(f"if_{f['name'].lower().replace('-', '_')}_oper", f"1.3.6.1.2.1.2.2.1.8.{f['index']}"))
        for o in m['protocol']['snmp']['objects']:
            tele.append(get(o['key'], o['oid']))
        devices.append({
            'deviceName': name, 'deviceType': profile, 'ip': host, 'port': 161, 'pollPeriod': 10000,
            'community': m['protocol']['snmp'].get('community', 'public'),
            'attributes': [get('sysDescr', '1.3.6.1.2.1.1.1.0'), get('sysObjectID', '1.3.6.1.2.1.1.2.0'),
                           get('sysName', '1.3.6.1.2.1.1.5.0'), get('sysLocation', '1.3.6.1.2.1.1.6.0')],
            'telemetry': tele,
            'attributeUpdateRequests': [], 'serverSideRpcRequests': [],
        })
    return {'devices': devices}


if __name__ == '__main__':
    out = HERE / 'connectors'
    out.mkdir(exist_ok=True)
    for fn, data in (('modbus.json', modbus()), ('snmp.json', snmp())):
        (out / fn).write_text(json.dumps(data, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
        print('wrote', out / fn)
