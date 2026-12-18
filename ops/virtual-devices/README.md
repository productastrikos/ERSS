# ERSS virtual device lab

Virtual devices that behave like the real equipment, the way GNS3 runs a router's own OS: each is a
container with its own OS and IP on the lab network, running the equipment's controller program, and
answering on the wire exactly as the real product does, from the vendor's published register map
or MIB. Studio reads them through the site gateway like any field device; nothing on the Studio or
ERSS side knows they are virtual. Swapping in the real unit means pointing the gateway at its IP.

## What runs

| Device | Real product emulated | Protocol (host port on .166) | Map from |
|---|---|---|---|
| ERSS-UPS-01 | 48 V DC UPS, Medic 22 station | Modbus TCP :15021 | Studio's DC UPS template |
| ERSS-CC-GEN-01 | Deep Sea DSE7320 AMF controller, 250 kW standby generator + transfer switch | Modbus TCP :15041 | DSE GenComm (SP-228) |
| ERSS-CC-MTR-01 | Schneider PowerLogic PM5560, LT panel incomer | Modbus TCP :15042 | PM556x public register list |
| ERSS-CC-UPS-01 | APC Smart-UPS SRT 10 kVA (NMC) | Modbus TCP :15043 | APC 990-9840B |
| ERSS-CC-SBC-01 | AudioCodes Mediant 1000, 112 E1 PRI to SIP | SNMP v2c udp :16144 | AudioCodes SNMP Ref 7.6, IF-MIB |
| ERSS-CC-TBS-01 | TETRA base station, 4 carriers | SNMP v2c udp :16145 | SNMPv2-MIB, IF-MIB (no vendor publishes a TETRA MIB) |

The command centre devices form one circuit, wired through the lab the way cables are:

```
DEWA utility ─▶ GEN-01 (AMF + ATS) ─▶ MTR-01 (LT panel) ─▶ UPS-01 ─┬▶ SBC-01 (112 gateway)
                                                                   └▶ TBS-01 (TETRA)
```

Each device asks the one upstream what it delivers (`/power`, once a second). A mains failure is
seen by the generator controller, which runs its real sequence: mains transient delay, start delay,
crank (3 attempts), safety-on, transfer; and back: mains return delay, transfer, cool-down. The LT
panel meter reads the dead bus in the gap; the UPS rides it on battery. If the engine fails to start,
the UPS carries the 112 gateway and the radio for about 20 minutes, then its output goes off and
both go dark: their SNMP agents stop answering, and when power returns they boot again (sysUpTime
from zero, links coming up one by one).

Values that have no vendor object (TETRA channels and site mode, 112 offered and rejected calls)
sit in the NET-SNMP playpen branch `1.3.6.1.4.1.8072.9999.9999`, labelled lab in the manifests.

```
 site gateway (ThingsBoard IoT Gateway 3.8.7, 10.50.1.3)
   ├─ Modbus connector ── polls UPS-01, GEN-01, MTR-01, CC-UPS-01 every 10 s
   ├─ SNMP connector  ─── polls SBC-01, TBS-01 every 10 s
   └─ MQTT 1883 ───────── Studio Real-Time IoT Engine ─▶ Studio assets, FEEDS graph, rules ─▶ ERSS advisories
```

The gateway is the IoT engine's own gateway software, and its Modbus connector uses the same
configuration as Studio's Konnekt Device Protocols. Studio's cloud gateway (ADP Gateway) cannot
reach the office LAN, which is why it runs on site.

## Files

| Path | What it is |
|---|---|
| `manifests/*.json` | One per kind of device: identity, protocol, register map / SNMP objects with the vendor's printed register number, the model's parameters, the faults it can suffer, its power feed. `_build_manifests.py` writes the circuit's five. |
| `vdev/models/` | The controller programs: `power_chain.py` (AMF genset, LT panel meter, AC UPS), `comms.py` (112 gateway, TETRA base station), `dc_ups.py`. |
| `vdev/modbus.py`, `vdev/snmp.py` | Modbus TCP server and SNMP v1/v2c agent written for the devices (no libraries): FC 3/4/43 and real exception codes; GET/GETNEXT/GETBULK, read-only community. |
| `vdev/registers.py` | Register images: scaled integers, floats, strings, word order, the vendor's unimplemented-register values. |
| `gateway/build_config.py` | Writes `gateway/connectors/modbus.json` and `snmp.json` from the manifests. |
| `gateway/patch_config.py` | Points the gateway at the engine with its token and adds the connectors. |
| `tools/modbus_read.py`, `tools/snmp_walk.py` | A Modbus master and an snmpwalk, stdlib only, for machines without the usual tools. |
| `studio/build-cc-circuit.mjs` | Studio: measurements, profiles with the real make and model, assets at DCAS HQ, mappings, FEEDS relationships, saved graph "ERSS · Command centre power". |
| `studio/build-cc-rules.mjs` | Studio: use case "ERSS · Command centre power and comms", 7 rules with advisories sent to ERSS. |

## Run it on .166

The lab lives in `/opt/poc_product_team_react/erss/ops/virtual-devices` (outside the `erss` tree).
Ports needed: tcp 15021, 15041–15043, 127.0.0.1:15121, 15141–15145; udp 16144–16145.

### Site gateway, first time

1. In the IoT engine console (`https://studio.demo.holasia.ai:11006`): Devices → add device
   **ERSS Site Gateway**, tick **Is gateway**, then copy its access token into `.env` as
   `TOKEN_ERSS_GATEWAY=...`.
2. Seed the gateway's own config, then patch it:

```bash
docker pull thingsboard/tb-gateway:3.8.7
mkdir -p gateway/config
docker run --rm --entrypoint sh thingsboard/tb-gateway:3.8.7 -c 'cd /thingsboard_gateway/config && tar cf - .' | tar -C gateway/config -xf -
docker compose build
set -a; . ./.env; set +a
docker run --rm --user 0 --entrypoint python -e TOKEN_ERSS_GATEWAY -v "$PWD/gateway:/g" erss-vdev:2.0 /g/patch_config.py
docker compose up -d
docker compose logs --tail 30 erss-gateway
```

The engine creates the devices (ERSS-CC-GEN-01 …) itself the first time the gateway publishes them.

### Read them the industrial way

```bash
python3 tools/modbus_read.py 127.0.0.1 15042 --manifest manifests/pm5560-lt-panel.json   # FC43 identity + every register
snmpwalk -v2c -c public 127.0.0.1:16144                                                   # or: python3 tools/snmp_walk.py 127.0.0.1 16144
snmpget  -v2c -c public 127.0.0.1:16144 1.3.6.1.4.1.5003.15.3.1.1.1.2.0                    # AudioCodes active calls
sudo tcpdump -ni any 'tcp port 502 or udp port 161' -c 20                                 # the gateway polling
```

From the office LAN, Modbus Poll / QModMaster: 192.168.0.166, ports above, the addresses in the manifests
(`address` is the wire address; `doc_register` is the number printed in the vendor document).

### Faults (the world around the devices)

```bash
curl -s localhost:15141/state                           # any device: registers, alarms, supply, events
curl -s -XPOST localhost:15141/inject/mains_failure      # utility lost: generator starts and transfers (~25 s gap)
curl -s -XPOST localhost:15141/inject/fail_to_start      # with mains_failure: generator locks out, UPS on battery ~20 min
curl -s -XPOST localhost:15144/inject/trunk_down         # 112 E1 trunk 1 LOS
curl -s -XPOST localhost:15145/inject/site_link_down     # TETRA site falls back to local trunking
curl -s -XPOST localhost:15141/clear                     # all faults on that device (or /clear/<fault>)
```

`available_faults` in `/state` lists each device's faults. The DC UPS at Medic 22 keeps its own
(port 15121): mains_failure, brownout, fan_failure, battery_degradation, overload, comms_loss.

## Add a device

A new kind: a manifest from the vendor's register map plus a behaviour in `vdev/models/`. Another unit
of a kind: one more service in `docker-compose.yml` (next IP, ports), its row in
`gateway/build_config.py`, and its asset in `studio/build-cc-circuit.mjs`.
