// Creates (or updates) the virtual devices' Device Protocol in Studio's Konnekt, the same call the
// "Add Device Protocol" dialog makes (POST /api/konnekt/gateway-connectors/ {name, protocol, config}).
// Studio's web UI refuses writes (CSRF origin check), so this goes through the API.
//
//   node ops/virtual-devices/studio/push-device-protocol.mjs            create or update, then show the state
//   node ops/virtual-devices/studio/push-device-protocol.mjs --show     only show the IoT engine's connectors
//
// Credentials: STUDIO_USER / STUDIO_PASS, else STUDIO_BRIDGE_USER / STUDIO_BRIDGE_PASS from server/.env.

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from '../../studio/studio-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const NAME = 'ERSS · Virtual devices';
const CONFIG = JSON.parse(readFileSync(join(here, 'erss-ups-01.modbus.json'), 'utf8'));
const API = '/api/api/konnekt';

function envFile() {
  const p = join(here, '../../../server/.env');
  if (!existsSync(p)) return {};
  return Object.fromEntries(readFileSync(p, 'utf8').split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)).filter(Boolean)
    .map(([, k, v]) => [k, v.replace(/^["']|["']$/g, '')]));
}

const env = envFile();
const user = process.env.STUDIO_USER || env.STUDIO_BRIDGE_USER;
const pass = process.env.STUDIO_PASS || env.STUDIO_BRIDGE_PASS;

const s = new Studio();
await s.login(user, pass);
console.log(`signed in to ${s.base} as ${user}`);

const list = async () => { const d = await s.get(`${API}/gateway-connectors/`); return d.results ?? d; };

if (!process.argv.includes('--show')) {
  const existing = (await list()).find((c) => c.name === NAME);
  const body = { name: NAME, protocol: 'modbus', config: CONFIG };
  const saved = existing
    ? await s.patch(`${API}/gateway-connectors/${existing.id}/`, body)
    : await s.post(`${API}/gateway-connectors/`, body);
  console.log(`${existing ? 'updated' : 'created'} "${NAME}" (id ${saved.id}) and pushed to the IoT engine`);
}

for (const c of await list()) {
  const slaves = c.config?.master?.slaves?.map((x) => `${x.deviceName}@${x.host}:${x.port}`).join(', ') ?? '';
  const flags = Object.entries(c).filter(([k, v]) => /status|active|enabled|state|error/i.test(k) && v !== null && typeof v !== 'object');
  console.log(`- ${c.name} [${c.protocol}] ${slaves} ${flags.map(([k, v]) => `${k}=${v}`).join(' ')}`);
}
try {
  const g = await s.get(`${API}/gateway/`);
  console.log('IoT engine gateway:', JSON.stringify(g).slice(0, 600));
} catch (e) { console.log('gateway state:', e.message.slice(0, 200)); }
