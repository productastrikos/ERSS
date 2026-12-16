#!/usr/bin/env node
/**
 * After a deploy: is the live 998 AI call working on this server?
 *
 *   node ops/scripts/check-live-call.mjs [api-base]
 *   (default https://erss-api.astrikos.xyz:8443; on the server itself: http://127.0.0.1:4327)
 *
 * Checks, in order: the API and database are up; the AI call-taker has its key and its
 * speech recognition; a real test call reaches the live model ("Can you hear me?") and closes
 * politely on an all-clear WITHOUT opening an incident or sending an ambulance. Nothing is left
 * behind but one "no emergency" line in the call log. Exit code 0 = all passed.
 *
 * Signs in as the GITEX visitor demo account (CHECK_USER / CHECK_PASS override it).
 * Prints no secrets.
 */

const base = (process.argv[2] ?? 'https://erss-api.astrikos.xyz:8443').replace(/\/+$/, '');
const user = process.env.CHECK_USER ?? 'CIT-0998';
const pass = process.env.CHECK_PASS ?? 'erss2026';
let failed = 0;
const line = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? `  — ${extra}` : ''}`);
  if (!ok) failed += 1;
  return ok;
};
const get = async (path, headers = {}) => {
  const r = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(20_000) });
  return { status: r.status, j: await r.json().catch(() => null) };
};
const post = async (path, body, headers = {}) => {
  const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(30_000) });
  return { status: r.status, j: await r.json().catch(() => null) };
};

console.log(`ERSS live 998 call check → ${base}\n`);
try {
  const h = await get('/health');
  line(h.status === 200 && h.j?.status === 'ok', 'API up', `HTTP ${h.status}`);
  line(h.j?.database === 'up', 'database up', String(h.j?.database));

  const login = await post('/api/auth/login', { identifier: user, password: pass });
  const token = login.j?.token ?? login.j?.session?.token;
  if (!line(Boolean(token), `signed in as ${user}`, `HTTP ${login.status}`)) throw new Error('cannot sign in');
  const A = { authorization: `Bearer ${token}` };

  const ag = await get('/api/calls/agent', A);
  line(ag.j?.ready === true, 'AI call-taker has its key (GROK_API_KEY)', `${ag.j?.provider ?? '?'} · ${ag.j?.model ?? '?'}`);
  line(ag.j?.voice?.stt === true, 'speech recognition (Whisper) on', ag.j?.voice ? `stt=${ag.j.voice.stt} tts=${ag.j.voice.tts}` : 'no voice block');

  const st = await post('/api/calls/live', { lng: 55.37849, lat: 25.12628, placeName: 'Deploy check', lang: 'en' }, A);
  if (!line(st.status === 200 || st.status === 201, 'test call connects', `HTTP ${st.status}`)) throw new Error('no call');
  const id = st.j.call.id;
  console.log(`      AI: ${st.j.greeting}`);

  const t0 = Date.now();
  const a = await post(`/api/calls/live/${id}/turn`, { text: 'Can you hear me?' }, A);
  console.log(`      caller: Can you hear me?\n      AI (${a.j?.engine}, ${Date.now() - t0} ms): ${a.j?.reply}`);
  line(a.status === 200 && a.j?.engine === 'grok', 'live AI model answered (Groq reachable from this server)', a.j?.engine === 'rules' ? 'fell back to ERSS rules — check the key and outbound HTTPS to api.groq.com' : `${Date.now() - t0} ms`);
  line(!a.j?.call?.incidentRef, 'no incident opened for "can you hear me"');

  const b = await post(`/api/calls/live/${id}/turn`, { text: 'Everything is fine, this was a test call, bye.' }, A);
  console.log(`      caller: Everything is fine, this was a test call, bye.\n      AI: ${b.j?.reply}`);
  line(b.status === 200 && b.j?.ended === true, 'all-clear closes the call politely');
  line(!b.j?.call?.incidentRef, 'no incident opened, no ambulance sent');
  await post(`/api/calls/live/${id}/end`, {}, A).catch(() => {});
} catch (err) {
  line(false, 'check could not finish', err.message);
}

console.log(failed ? `\n✖ ${failed} check(s) failed` : '\n✔ the live 998 call works on this server');
process.exitCode = failed ? 1 : 0;
