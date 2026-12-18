"""Points the gateway's own tb_gateway.json at Studio's IoT engine and adds the ERSS connectors.

Runs on the server inside the lab image (no host Python needed), after the gateway image's default
config has been copied into gateway/config (see README, "Site gateway"):

  docker run --rm --user 0 --entrypoint python -e TOKEN_ERSS_GATEWAY -v "$PWD/gateway:/g" erss-vdev:2.0 /g/patch_config.py

Only the keys it names are changed; everything else stays as the gateway version ships it.
"""
import json
import os
import shutil
from pathlib import Path

G = Path('/g') if Path('/g').exists() else Path(__file__).parent
cfg_dir = G / 'config'
main = cfg_dir / 'tb_gateway.json'
cfg = json.loads(main.read_text(encoding='utf-8'))

token = os.environ.get('TOKEN_ERSS_GATEWAY', '').strip()
if not token:
    raise SystemExit('Set TOKEN_ERSS_GATEWAY (the access token of the gateway device in the IoT engine console)')

tb = cfg.setdefault('thingsboard', {})
tb['host'] = os.environ.get('TB_ENGINE_HOST', 'studio.demo.holasia.ai')
tb['port'] = int(os.environ.get('TB_ENGINE_MQTT_PORT', '1883'))
tb['remoteConfiguration'] = False      # this file is the source of truth; the engine shows, it does not overwrite
tb['remoteShell'] = False
tb['security'] = {'type': 'accessToken', 'accessToken': token}

for fn in ('modbus.json', 'snmp.json'):
    shutil.copyfile(G / 'connectors' / fn, cfg_dir / fn)
cfg['connectors'] = [
    {'type': 'modbus', 'name': 'ERSS Modbus (UPS, generator, LT panel)', 'configuration': 'modbus.json'},
    {'type': 'snmp', 'name': 'ERSS SNMP (112 gateway, TETRA)', 'configuration': 'snmp.json'},
]
main.write_text(json.dumps(cfg, indent=2) + '\n', encoding='utf-8')
# The image's start script copies its default config over this folder on a first launch, unless
# this marker exists: without it our connectors are replaced by the defaults (no connectors).
(cfg_dir / '.firstlaunch').touch()
print(f'tb_gateway.json -> {tb["host"]}:{tb["port"]}, token set, connectors: modbus.json, snmp.json')
