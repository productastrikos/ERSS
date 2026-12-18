"""Writes the command-centre circuit's manifests from the vendors' published register maps.
Sources are listed inside each manifest. Run after changing this file:

  python manifests/_build_manifests.py
"""
import json
from pathlib import Path

HERE = Path(__file__).parent


def feed(n, name):
    return {'host': '10.50.1.%d' % n, 'port': 8080, 'name': name}


def R(name, reg, addr, typ, unit='', desc='', scale=None, words=None, normal=None, **kw):
    r = {'name': name, 'doc_register': reg, 'address': addr, 'fc': 3, 'type': typ, 'unit': unit, 'description': desc}
    if scale:
        r['scale'] = scale
    if words:
        r['words'] = words
    if normal:
        r['normal'] = normal
    r.update(kw)
    return r


SITE = {'site_utc_offset_h': 4, 'load_base_kw': 110, 'load_day_swing_kw': 30}
EMU = 'ERSS virtual lab emulation'

# ---- Deep Sea DSE7320 auto mains failure controller (GenComm) ------------------------------------
gen = {
    'catalogue_id': 'VD-DSE7320-AMF', 'kind': 'GENSET_AMF',
    'identity': {'vendor_name': 'Deep Sea Electronics', 'product_code': 'DSE7320', 'model_name': 'DSE7320 AMF controller',
                 'product_name': 'Auto mains failure control module (GenComm over Modbus)', 'revision': 'emulated',
                 'vendor_url': 'https://www.deepseaelectronics.com', 'user_application_name': EMU},
    'description': 'Standby diesel generator of the ERSS command centre, 250 kW, with its auto mains failure controller and '
                   'transfer switch. Register map: DSE GenComm pages 3, 4, 6 and 154; 0-based address = page x 256 + offset; '
                   'FC3 only; integer value x scale; defined but unimplemented registers read 0xFFFF. Manufacturer code and '
                   'model number values are not published, so they read as unimplemented.',
    'sources': ['DSE GenComm, document SP-228 Rev A "DSE7310 GENCOMM" (73xx family)'],
    'protocol': {'modbus_tcp': {
        'port': 502, 'unit_id': 'any', 'function_codes': [3], 'byte_order': 'BIG', 'word_order': 'BIG', 'max_connections': 4,
        'fill': [{'start': 768, 'end': 799, 'word': 65535}, {'start': 1024, 'end': 1087, 'word': 65535},
                 {'start': 1536, 'end': 1551, 'word': 65535}, {'start': 39424, 'end': 39488, 'word': 65535}]}},
    'power': {'controller_supply': 'own'},
    'constants': {'manufacturer_code': 65535, 'model_number': 65535},
    'registers': [
        R('manufacturer_code', 'p3/0', 768, 'uint16', '', 'Manufacturer code (value not published: reads unimplemented)'),
        R('model_number', 'p3/1', 769, 'uint16', '', 'Model number (value not published: reads unimplemented)'),
        R('serial_number', 'p3/2', 770, 'uint32', '', 'Serial number'),
        R('control_mode', 'p3/4', 772, 'uint16', '', 'Control mode', enum={'0': 'stop', '1': 'auto', '2': 'manual', '3': 'test on load'}),
        R('status_flags', 'p3/6', 774, 'uint16', 'bits', 'Status flags: bit 12 shutdown alarm active, bit 10 warning alarm active'),
        R('oil_pressure_kpa', 'p4/0', 1024, 'uint16', 'kPa', 'Oil pressure'),
        R('coolant_temp_c', 'p4/1', 1025, 'int16', '°C', 'Coolant temperature', normal=[0, 95]),
        R('fuel_level_pct', 'p4/3', 1027, 'uint16', '%', 'Fuel level', normal=[25, 100]),
        R('charge_alt_v', 'p4/4', 1028, 'uint16', 'V', 'Charge alternator voltage', scale=10),
        R('battery_v', 'p4/5', 1029, 'uint16', 'V', 'Engine battery voltage', scale=10),
        R('engine_rpm', 'p4/6', 1030, 'uint16', 'rpm', 'Engine speed'),
        R('gen_freq_hz', 'p4/7', 1031, 'uint16', 'Hz', 'Generator frequency', scale=10),
        R('gen_l1n_v', 'p4/8', 1032, 'uint32', 'V', 'Generator L1-N voltage', scale=10),
        R('gen_l2n_v', 'p4/10', 1034, 'uint32', 'V', 'Generator L2-N voltage', scale=10),
        R('gen_l3n_v', 'p4/12', 1036, 'uint32', 'V', 'Generator L3-N voltage', scale=10),
        R('gen_l1_a', 'p4/20', 1044, 'uint32', 'A', 'Generator L1 current', scale=10),
        R('gen_l2_a', 'p4/22', 1046, 'uint32', 'A', 'Generator L2 current', scale=10),
        R('gen_l3_a', 'p4/24', 1048, 'uint32', 'A', 'Generator L3 current', scale=10),
        R('mains_freq_hz', 'p4/35', 1059, 'uint16', 'Hz', 'Mains frequency', scale=10),
        R('mains_l1n_v', 'p4/36', 1060, 'uint32', 'V', 'Mains L1-N voltage', scale=10, normal=[207, 253]),
        R('gen_total_w', 'p6/0', 1536, 'int32', 'W', 'Generator total watts'),
        R('named_alarm_count', 'p154/0', 39424, 'uint16', '', 'Number of named alarms'),
        *[R(f'alarm_reg_{i}', f'p154/{i}', 39424 + i, 'uint16', 'codes',
            f'Named alarms register {i}: four 4-bit condition codes (1 not active, 2 warning, 3 shutdown)') for i in range(1, 7)],
    ],
    'model': {'behaviour': 'amf_genset', **SITE, 'ambient_c': 30, 'fuel_start_pct': 82, 'rated_kw': 250, 'rated_rpm': 1500,
              'nominal_hz': 50, 'nominal_v_ln': 230, 'mains_transient_s': 2, 'start_delay_s': 5, 'crank_s': 10,
              'crank_to_fire_s': 3, 'crank_rest_s': 10, 'crank_attempts': 3, 'safety_on_s': 10, 'mains_return_s': 60,
              'cooldown_s': 120, 'fuel_lph_idle': 6, 'fuel_lph_full': 62, 'tank_l': 1000, 'coolant_running_c': 84,
              'coolant_shutdown_c': 98},
    'faults': {
        'mains_failure': 'The DEWA utility supply to the command centre is lost: the controller starts the engine and transfers the load.',
        'fail_to_start': 'The engine will not fire: three crank attempts, then a Fail to start shutdown alarm; the controller locks out.',
        'low_fuel': 'Fuel level drops to 9 %: low fuel warning, shutdown when the tank runs dry.',
        'high_coolant_temp': 'Cooling fault while running (radiator blocked, fan belt slipping): coolant creeps up over about half an hour, through the 92 °C warning, to the 98 °C shutdown.',
        'comms_loss': 'The controller stops answering Modbus.'},
}

# ---- Schneider PowerLogic PM5560 on the LT panel -------------------------------------------------
F = 'float32'
mtr = {
    'catalogue_id': 'VD-PM5560-LT', 'kind': 'POWER_METER',
    'identity': {'vendor_name': 'Schneider Electric', 'product_code': 'METSEPM5560', 'model_name': 'PM5560',
                 'product_name': 'PowerLogic PM5560 power meter', 'revision': 'emulated', 'vendor_url': 'https://www.se.com',
                 'user_application_name': EMU},
    'description': 'Incomer power meter on the command centre LT panel (main distribution board), downstream of the transfer '
                   'switch; its control power is a DC auxiliary supply. Register map: Schneider PM556x public Modbus register '
                   'list; wire address = printed register - 1 (check: Product ID 15235 at address 89); FLOAT32 high word first; '
                   'quantities it does not measure read as the N/A float 0xFFC00000.',
    'sources': ['Schneider Electric PM556x Public Modbus Register List (FAQ FA234017)', 'Schneider FAQ FA275749 (word order)',
                'PM5500 user manual HRB1684301'],
    'protocol': {'modbus_tcp': {
        'port': 502, 'unit_id': 'any', 'function_codes': [3, 43], 'byte_order': 'BIG', 'word_order': 'BIG', 'max_connections': 4,
        'fill': [{'start': 2699, 'end': 2720, 'words': [0xFFC0, 0]}, {'start': 2999, 'end': 3200, 'words': [0xFFC0, 0]}]}},
    'power': {'fed_from': feed(41, 'ERSS-CC-GEN-01 transfer switch output'), 'controller_supply': 'own'},
    'constants': {'meter_name': 'ERSS-CC-MTR-01', 'meter_model': 'PM5560', 'manufacturer': 'Schneider Electric', 'product_id': 15235},
    'registers': [
        R('meter_name', 30, 29, 'string', '', 'Meter name', words=20),
        R('meter_model', 50, 49, 'string', '', 'Meter model', words=20),
        R('manufacturer', 70, 69, 'string', '', 'Manufacturer', words=20),
        R('product_id', 90, 89, 'uint16', '', 'Product ID (15235 = PM5560)'),
        R('serial_number', 130, 129, 'uint32', '', 'Serial number'),
        R('energy_delivered_kwh', 2700, 2699, F, 'kWh', 'Active energy delivered', resolution=0.1),
        R('current_a', 3000, 2999, F, 'A', 'Current A', resolution=0.1),
        R('current_b', 3002, 3001, F, 'A', 'Current B', resolution=0.1),
        R('current_c', 3004, 3003, F, 'A', 'Current C', resolution=0.1),
        R('current_avg', 3010, 3009, F, 'A', 'Current average', resolution=0.1),
        R('voltage_ll_avg', 3026, 3025, F, 'V', 'Voltage L-L average', resolution=0.1, normal=[360, 440]),
        R('voltage_an', 3028, 3027, F, 'V', 'Voltage A-N', resolution=0.1),
        R('voltage_bn', 3030, 3029, F, 'V', 'Voltage B-N', resolution=0.1),
        R('voltage_cn', 3032, 3031, F, 'V', 'Voltage C-N', resolution=0.1),
        R('voltage_ln_avg', 3036, 3035, F, 'V', 'Voltage L-N average', resolution=0.1, normal=[207, 253]),
        R('active_power_kw', 3060, 3059, F, 'kW', 'Active power total', resolution=0.01),
        R('apparent_power_kva', 3076, 3075, F, 'kVA', 'Apparent power total', resolution=0.01),
        R('power_factor', 3084, 3083, F, '', 'Power factor total (4-quadrant encoding; below 1 = lagging)', resolution=0.001),
        R('frequency_hz', 3110, 3109, F, 'Hz', 'Frequency', resolution=0.01),
        R('power_factor_iec', 3192, 3191, F, '', 'Power factor total, IEC sign convention', resolution=0.001),
    ],
    'model': {'behaviour': 'lt_panel_meter', **SITE, 'energy_start_kwh': 1843000},
    'faults': {'comms_loss': 'The meter stops answering Modbus.'},
}

# ---- APC Smart-UPS SRT 10 kVA ---------------------------------------------------------------------
ups = {
    'catalogue_id': 'VD-SRT10KXLI', 'kind': 'UPS',
    'identity': {'vendor_name': 'APC by Schneider Electric', 'product_code': 'SRT10KXLI', 'model_name': 'Smart-UPS SRT 10000',
                 'product_name': 'Smart-UPS SRT 10 kVA online UPS with network management card', 'revision': 'emulated',
                 'vendor_url': 'https://www.apc.com', 'user_application_name': EMU,
                 'serial_format': 'AS%.0s2412%06d'},
    'description': 'Communications UPS of the ERSS command centre: carries the 112 call gateway, the TETRA base station and '
                   'the CAD servers. Register map: APC Modbus Register Map 990-9840B (SMT/SMX/SURTD/SRT); register 40001 = '
                   'address 0; value = raw / scale; strings are 2 ASCII characters per register, space padded.',
    'sources': ['Schneider Electric / APC "Modbus Register Map - Smart-UPS, Models with prefix SMT, SMX, SURTD, and SRT", 990-9840B'],
    'protocol': {'modbus_tcp': {
        'port': 502, 'unit_id': 'any', 'function_codes': [3], 'byte_order': 'BIG', 'word_order': 'BIG', 'max_connections': 4,
        'fill': [{'start': 0, 'end': 160, 'word': 0}, {'start': 516, 'end': 600, 'word': 0}, {'start': 2048, 'end': 2060, 'word': 0}]}},
    'power': {'fed_from': feed(42, 'ERSS-CC-MTR-01 LT panel, UPS feeder'), 'controller_supply': 'own'},
    'constants': {'fw_version': 'UPS 15.5', 'model_str': 'Smart-UPS SRT 10000', 'sku_str': 'SRT10KXLI', 'va_rating': 10000,
                  'w_rating': 10000, 'test_string': '12345678', 'test_4b_1': 0x12345678, 'test_2b_1': 0x1234},
    'registers': [
        R('ups_status_bf', 40001, 0, 'uint32', 'bits', 'UPSStatus_BF: bit 1 online, 2 on battery, 4 output off, 6 input bad, 21 overload'),
        R('battery_runtime_s', 40129, 128, 'uint32', 's', 'Runtime remaining', normal=[600, 100000]),
        R('battery_charge_pct', 40131, 130, 'uint16', '%', 'State of charge', scale=512, normal=[80, 100]),
        R('battery_voltage_v', 40132, 131, 'int16', 'V', 'Battery voltage DC', scale=32),
        R('battery_temperature_c', 40136, 135, 'int16', '°C', 'Battery temperature', scale=128, normal=[15, 40]),
        R('output_real_power_pct', 40137, 136, 'uint16', '%', 'Output real power, % of rated W', scale=256),
        R('output_load_pct', 40139, 138, 'uint16', '%', 'Output apparent power, % of rated VA (load)', scale=256, normal=[0, 90]),
        R('output_current_a', 40141, 140, 'uint16', 'A', 'Output current', scale=32),
        R('output_voltage_v', 40143, 142, 'uint16', 'V', 'Output voltage', scale=64),
        R('output_frequency_hz', 40145, 144, 'uint16', 'Hz', 'Output frequency', scale=128),
        R('input_status_bf', 40151, 150, 'uint16', 'bits', 'Input status bitfield'),
        R('input_voltage_v', 40152, 151, 'uint16', 'V', 'Input voltage', scale=64, normal=[207, 253]),
        R('fw_version', 40517, 516, 'string', '', 'Firmware version', words=8),
        R('model_str', 40533, 532, 'string', '', 'Model', words=16),
        R('sku_str', 40549, 548, 'string', '', 'SKU', words=16),
        R('serial_number', 40565, 564, 'string', '', 'Serial number', words=8),
        R('va_rating', 40589, 588, 'uint16', 'VA', 'Apparent power rating'),
        R('w_rating', 40590, 589, 'uint16', 'W', 'Real power rating'),
        R('test_string', 42051, 2050, 'string', '', 'Byte-order test string, always 12345678', words=4),
        R('test_4b_1', 42055, 2054, 'uint32', '', 'Byte-order test, always 0x12345678'),
        R('test_2b_1', 42059, 2058, 'uint16', '', 'Byte-order test, always 0x1234'),
    ],
    'model': {'behaviour': 'ac_ups', 'site_utc_offset_h': 4, 'load_base_pct': 38, 'load_day_swing_pct': 8,
              'runtime_full_load_min': 8, 'peukert': 1.2, 'input_low_v': 176, 'input_high_v': 280, 'nominal_out_v': 230,
              'nominal_hz': 50, 'ambient_c': 24, 'rated_va': 10000, 'battery_float_v': 218, 'battery_nominal_v': 192,
              'low_battery_pct': 25},
    'faults': {'battery_degradation': 'Battery capacity fades to 40 % over 20 minutes: runtime falls, replace-battery alert.',
               'overload': 'Load climbs past the 10 kVA rating over 3 minutes.',
               'comms_loss': 'The network management card stops answering Modbus.'},
}

# ---- AudioCodes Mediant 1000: 112 call gateway ------------------------------------------------------
AC = '1.3.6.1.4.1.5003'
LAB = '1.3.6.1.4.1.8072.9999.9999'   # NET-SNMP-MIB netSnmpPlaypen: "a place for local experiments"
sbc = {
    'catalogue_id': 'VD-M1000-112', 'kind': 'VOICE_GATEWAY',
    'identity': {'vendor_name': 'AudioCodes', 'model_name': 'Mediant 1000', 'product_code': 'M1K', 'revision': 'emulated',
                 'sys_descr': f'AudioCodes Mediant 1000 media gateway, 112 E1 PRI trunks to SIP ({EMU})',
                 'sys_object_id': AC + '.8.1.1'},
    'description': '112 call gateway of the ERSS command centre: E1 PRI trunks from the operators, SIP to the call-handling '
                   '(ACD/CAD) platform. SNMP per the AudioCodes Gateway & SBC SNMP Reference Guide 7.6 (MIB-II, IF-MIB) and '
                   'the Performance Monitoring Reference 7.6 (active-call KPIs). sysObjectID is the acKnownProducts branch, as '
                   'the Mediant 1000 leaf is not published. Values with no vendor object (offered calls, rejected calls, free '
                   'channels) are in the NET-SNMP playpen branch and labelled lab.',
    'sources': ['AudioCodes Gateway & SBC Series SNMP Reference Guide 7.6', 'AudioCodes Performance Monitoring Reference Guide 7.6',
                'IANA enterprise numbers (5003 AudioCodes)'],
    'protocol': {'snmp': {
        'port': 161, 'community': 'public', 'location': 'ERSS command centre, comms room rack C2', 'contact': 'ERSS NOC',
        'objects': [
            {'oid': AC + '.15.3.1.1.1.2.0', 'type': 'gauge32', 'value': 'active_calls', 'key': 'active_calls_in',
             'name': 'acKpiSbcCallStatsCurrentGlobalActiveCallsIn'},
            {'oid': AC + '.15.4.1.1.2.1.1.32.1', 'type': 'gauge32', 'value': 'active_calls', 'key': 'ipgroup1_active_calls',
             'name': 'acKpiGatewayCallStatsCurrentIpGroupActiveCalls, IP Group 1 (CAD/ACD)'},
            {'oid': LAB + '.112.1.0', 'type': 'gauge32', 'value': 'call_demand', 'key': 'call_demand', 'name': 'lab: concurrent 112 calls offered'},
            {'oid': LAB + '.112.2.0', 'type': 'counter32', 'value': 'calls_rejected_total', 'key': 'calls_rejected_total', 'name': 'lab: calls rejected, no free channel'},
            {'oid': LAB + '.112.3.0', 'type': 'gauge32', 'value': 'trunks_up', 'key': 'trunks_up', 'name': 'lab: E1 trunks in service'},
            {'oid': LAB + '.112.4.0', 'type': 'gauge32', 'value': 'channels_free', 'key': 'channels_free', 'name': 'lab: free B-channels'},
        ]}},
    'power': {'fed_from': feed(43, 'ERSS-CC-UPS-01 output, PDU C2-A'), 'controller_supply': 'feed', 'min_v': 180, 'boot_s': 75},
    'interfaces': [
        {'index': 1, 'descr': 'GE_1', 'name': 'GE_1', 'role': 'lan', 'type': 6, 'speed': 1_000_000_000, 'mac': '00:90:8f:4a:11:01', 'alias': 'SIP to CAD/ACD (IP Group 1)'},
        {'index': 2, 'descr': 'GE_2', 'name': 'GE_2', 'role': 'oam', 'type': 6, 'speed': 1_000_000_000, 'mac': '00:90:8f:4a:11:02', 'alias': 'OAM'},
        {'index': 3, 'descr': 'E1 trunk 1', 'name': 'Trunk-1', 'role': 'trunk', 'type': 18, 'speed': 2_048_000, 'alias': 'du PRI 1', 'mtu': 0},
        {'index': 4, 'descr': 'E1 trunk 2', 'name': 'Trunk-2', 'role': 'trunk', 'type': 18, 'speed': 2_048_000, 'alias': 'du PRI 2', 'mtu': 0},
        {'index': 5, 'descr': 'E1 trunk 3', 'name': 'Trunk-3', 'role': 'trunk', 'type': 18, 'speed': 2_048_000, 'alias': 'etisalat PRI 1', 'mtu': 0},
        {'index': 6, 'descr': 'E1 trunk 4', 'name': 'Trunk-4', 'role': 'trunk', 'type': 18, 'speed': 2_048_000, 'alias': 'etisalat PRI 2', 'mtu': 0},
    ],
    'model': {'behaviour': 'sip_gateway', 'site_utc_offset_h': 4, 'channels_per_trunk': 30, 'calls_base': 38,
              'calls_day_swing': 34, 'mean_hold_s': 95, 'calls_total_start': 2418330},
    'faults': {'trunk_down': 'E1 trunk 1 loses signal: its calls move to the other trunks; at peak, calls overflow.',
               'lan_down': 'The SIP side to the CAD/ACD is lost: no call reaches a call taker.',
               'comms_loss': 'The SNMP agent stops answering.'},
}

# ---- TETRA base station -------------------------------------------------------------------------
TB = LAB + '.4'
tbs = {
    'catalogue_id': 'VD-TETRA-BS4', 'kind': 'RADIO_BASE_STATION',
    'identity': {'vendor_name': 'TETRA (generic)', 'model_name': 'TETRA base station, 4 carriers', 'product_code': 'TBS-4C',
                 'revision': 'emulated', 'sys_object_id': TB,
                 'sys_descr': f'TETRA base station, 4 carriers, ERSS command centre site ({EMU}; standard MIBs, TETRA values in lab branch)'},
    'description': 'TETRA radio base station at the ERSS command centre: carriers and traffic channels for the ambulance '
                   'crews, IP site link to the switch. TETRA vendors (Motorola, Hytera, Sepura, Airbus) publish no SNMP MIB, '
                   'so this device answers the standard MIBs (SNMPv2-MIB, IF-MIB) and keeps TETRA values (channels, '
                   'registrations, RSSI, site mode) in the NET-SNMP playpen branch, labelled lab.',
    'sources': ['RFC 3418 SNMPv2-MIB', 'RFC 2863 IF-MIB', 'NET-SNMP-MIB netSnmpPlaypen'],
    'protocol': {'snmp': {
        'port': 161, 'community': 'public', 'location': 'ERSS command centre, radio room / roof mast', 'contact': 'ERSS NOC',
        'objects': [
            {'oid': TB + '.1.0', 'type': 'integer', 'value': 'site_mode', 'key': 'site_mode', 'name': 'lab: site mode (1 wide area, 2 local site trunking, 0 off air)'},
            {'oid': TB + '.2.0', 'type': 'gauge32', 'value': 'carriers_up', 'key': 'carriers_up', 'name': 'lab: carriers on air'},
            {'oid': TB + '.3.0', 'type': 'gauge32', 'value': 'traffic_channels_total', 'key': 'traffic_channels_total', 'name': 'lab: traffic channels'},
            {'oid': TB + '.4.0', 'type': 'gauge32', 'value': 'traffic_channels_busy', 'key': 'traffic_channels_busy', 'name': 'lab: traffic channels busy'},
            {'oid': TB + '.5.0', 'type': 'gauge32', 'value': 'registered_radios', 'key': 'registered_radios', 'name': 'lab: radios registered'},
            {'oid': TB + '.6.0', 'type': 'integer', 'value': 'uplink_rssi_dbm', 'key': 'uplink_rssi_dbm', 'name': 'lab: mean uplink RSSI, dBm'},
            {'oid': TB + '.7.0', 'type': 'integer', 'value': 'cabinet_temp_c', 'key': 'cabinet_temp_c', 'name': 'lab: cabinet temperature, °C'},
        ]}},
    'power': {'fed_from': feed(43, 'ERSS-CC-UPS-01 output, PDU R1-A'), 'controller_supply': 'feed', 'min_v': 180, 'boot_s': 120},
    'interfaces': [
        {'index': 1, 'descr': 'site link', 'name': 'link0', 'role': 'site_link', 'type': 6, 'speed': 100_000_000, 'mac': '02:50:01:45:00:01', 'alias': 'IP site link to switch'},
        *[{'index': 1 + c, 'descr': f'carrier {c}', 'name': f'carrier{c}', 'role': 'carrier', 'type': 1, 'speed': 36_000,
           'alias': f'TETRA carrier {c}', 'mtu': 0} for c in range(1, 5)],
    ],
    'model': {'behaviour': 'tetra_base_station', 'site_utc_offset_h': 4, 'ambient_c': 26, 'busy_base': 3, 'busy_day_swing': 5,
              'radios_base': 140, 'radios_day_swing': 60},
    'faults': {'site_link_down': 'Site link to the switch lost: the station falls back to local site trunking (crews cannot reach dispatch).',
               'carrier_failure': 'Carrier 4 goes off air: fewer traffic channels.',
               'comms_loss': 'The SNMP agent stops answering.'},
}

if __name__ == '__main__':
    for fn, m in [('dse-7320-amf.json', gen), ('pm5560-lt-panel.json', mtr), ('apc-srt10k.json', ups),
                  ('mediant-1000-112.json', sbc), ('tetra-bs.json', tbs)]:
        (HERE / fn).write_text(json.dumps(m, indent=1, ensure_ascii=False) + '\n', encoding='utf-8')
        print('wrote', fn)
