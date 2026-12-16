/**
 * The ONLY place process.env is read.
 *
 * Everything else imports from here. This is what makes `npm run audit:env` able to
 * prove there is no host, IP or port literal anywhere else in the source, and what
 * makes a misconfiguration produce one clear error at boot instead of a mystery at
 * request time.
 */

/** @param {string} name @param {string} [fallback] */
function str(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') {
    if (fallback === undefined) return undefined;
    return fallback;
  }
  return v;
}

function int(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number.parseInt(v, 10);
  if (Number.isNaN(n)) throw new Error(`env ${name} must be an integer, got "${v}"`);
  return n;
}

function bool(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return v === 'true' || v === '1' || v === 'yes';
}

function list(name, fallback = []) {
  const v = process.env[name];
  if (!v) return fallback;
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

export const env = {
  nodeEnv: str('NODE_ENV', 'development'),
  isProd: str('NODE_ENV', 'development') === 'production',
  port: int('PORT', 4327),
  logLevel: str('LOG_LEVEL', 'info'),
  corsOrigins: list('CORS_ORIGINS', ['http://localhost:3327', 'https://localhost:3327']),

  db: {
    host: str('DB_HOST', '127.0.0.1'),
    port: int('DB_PORT', 5432),
    name: str('DB_NAME', 'erss_db'),
    user: str('DB_USER', 'erss'),
    password: str('DB_PASSWORD', ''),
    poolMax: int('DB_POOL_MAX', 10),
    ssl: bool('DB_SSL', false),
  },

  /**
   * Astrikos Studio (ops/studio/README.md). Studio's backend calls this API server-to-server
   * for its dashboard cards. It cannot keep a 12-hour session alive, so it sends a fixed
   * X-Studio-Key instead, which signs it in as STUDIO_ACTOR_REF for GET requests only.
   * Unset = the Studio adapter is off and the key is never accepted.
   */
  studio: {
    apiKey: str('STUDIO_API_KEY', ''),
    actorRef: str('STUDIO_ACTOR_REF', 'ADM-0001'),
    /**
     * The Studio bridge (services/studioBridge.js): ERSS's side of the results contract.
     * STUDIO_PUSH_KEY = the key Studio sends (X-Studio-Push-Key) when it posts a result to
     * /api/studio/results; unset = pushes are refused. STUDIO_URL + STUDIO_BRIDGE_USER/_PASS =
     * the Studio account the bridge signs in as to pull KPI values, model cards, the forecast
     * and surge scores; unset = the bridge does not pull. Neither affects operations.
     */
    pushKey: str('STUDIO_PUSH_KEY', ''),
    url: str('STUDIO_URL', ''),
    bridgeUser: str('STUDIO_BRIDGE_USER', ''),
    bridgePass: str('STUDIO_BRIDGE_PASS', ''),
    pullSec: int('STUDIO_PULL_SEC', 300),
    timeoutMs: int('STUDIO_TIMEOUT_MS', 15000),
    /**
     * Where each analytic value on the console comes from (services/analyticsSource.js).
     * auto = Studio's result while it is fresh, ERSS's own calculation when it is not (the
     * default); studio = Studio's result only, even when out of date; local = ERSS only.
     * ANALYTICS_SOURCE_OVERRIDES sets single values: "kpi.today=local,advisories=studio".
     */
    sourceMode: str('ANALYTICS_SOURCE', 'auto'),
    /** How long a console page waits for Studio to compute a figure it was just asked for
     *  before ERSS computes it instead (services/studioInsights.js). */
    insightWaitMs: int('STUDIO_INSIGHT_WAIT_MS', 8000),
    sourceOverrides: list('ANALYTICS_SOURCE_OVERRIDES'),
  },

  auth: {
    sessionSecret: str('SESSION_SECRET', ''),
    sessionHours: int('SESSION_HOURS', 12),
    bcryptRounds: int('BCRYPT_ROUNDS', 12),
    eidHashSalt: str('EID_HASH_SALT', ''),
    cookieName: 'erss_sid',
  },

  osrmUrl: str('OSRM_URL', 'https://router.project-osrm.org'),

  /**
   * UAE PASS, the national digital identity (integrations/uaepass.js, docs/15).
   * demo = no connection, seeded identities, and the screen says so.
   * staging = the real flow; no credentials falls back to the guide's public sandbox client.
   * production = the real flow; needs the entity's own credentials from UAE PASS onboarding.
   */
  uaepass: {
    mode: str('UAEPASS_MODE', 'demo'),
    baseUrl: str('UAEPASS_BASE_URL', ''),
    clientId: str('UAEPASS_CLIENT_ID', ''),
    clientSecret: str('UAEPASS_CLIENT_SECRET', ''),
    /** The public address of /api/auth/uaepass/callback. Derived from the request when empty. */
    redirectUri: str('UAEPASS_REDIRECT_URI', ''),
    /** Where UAE PASS returns the browser after single sign-out. */
    postLogoutUri: str('UAEPASS_POST_LOGOUT_URI', ''),
    scope: str('UAEPASS_SCOPE', 'urn:uae:digitalid:profile:general'),
    acr: str('UAEPASS_ACR', 'urn:safelayer:tws:policies:authentication:level:low'),
  },

  /**
   * Edge analytics devices — a camera's own AI pushing detections in (routes/ingest.js,
   * integrations/edge-video-analytics). EDGE_DEVICES is `deviceId:apiKey` pairs, comma
   * separated; each key is bound to its one device. Empty in development falls back to a
   * single dev device (validateEnv says so); empty in production turns the ingest off.
   * EVIDENCE_DIR holds the clips and snapshots the devices upload — keep it OUTSIDE the
   * release folder so a redeploy does not move the evidence with the old code.
   */
  edge: {
    devices: list('EDGE_DEVICES').map((pair) => {
      const at = pair.indexOf(':');
      return at > 0 ? { id: pair.slice(0, at).trim(), key: pair.slice(at + 1).trim() } : null;
    }).filter((d) => d && d.id && d.key),
    evidenceDir: str('EVIDENCE_DIR', ''),
    /** How long a signed evidence link (a clip, a snapshot) stays valid. */
    evidenceLinkHours: int('EVIDENCE_LINK_HOURS', 24),
    /**
     * An alert that waited longer than this on the device (it was offline — `delivery.queuedSec`)
     * is a LATE REPORT: recorded and shown, but no ambulance is sent automatically for a fall
     * that happened that long ago. A person decides.
     */
    lateAfterSec: int('EDGE_LATE_AFTER_SEC', 300),
  },

  /** Extend seeded history to "now" at start-up, so today's figures are never empty. */
  historyCatchup: str('HISTORY_CATCHUP', 'on') !== 'off',

  seed: {
    rng: str('SEED_RNG', 'erss-dubai-2026'),
    months: int('SEED_MONTHS', 24),
  },

  llm: {
    provider: str('LLM_PROVIDER', ''),
    apiKey: str('LLM_API_KEY', ''),
    model: str('LLM_MODEL', ''),
    baseUrl: str('LLM_BASE_URL', ''),
    get enabled() { return Boolean(this.provider && (this.apiKey || this.provider === 'ollama')); },
  },

  /**
   * The live 998 call's voice agent (services/callAgent.js, services/callVoice.js):
   * OpenAI-compatible. The key says the provider: `gsk_…` is Groq (chat + Whisper speech-to-
   * text + Orpheus voice), `xai-…` is xAI Grok (chat only). No key → the agent still answers,
   * from its rules (never a silent line). GROK_MODEL / GROK_BASE_URL empty → the provider's own.
   */
  grok: {
    apiKey: str('GROK_API_KEY', '') || str('GROQ_API_KEY', '') || str('XAI_API_KEY', ''),
    model: str('GROK_MODEL', ''),
    baseUrl: str('GROK_BASE_URL', ''),
    timeoutMs: int('GROK_TIMEOUT_MS', 7000),
    sttModel: str('CALL_STT_MODEL', 'whisper-large-v3-turbo'),
    ttsVoiceEn: str('CALL_TTS_VOICE_EN', 'troy'),
    ttsVoiceAr: str('CALL_TTS_VOICE_AR', 'fahad'),
  },

  integrations: {
    makani: { apiKey: str('MAKANI_API_KEY', ''), baseUrl: str('MAKANI_BASE_URL', '') },
    nabidh: {
      baseUrl: str('NABIDH_BASE_URL', ''),
      clientId: str('NABIDH_CLIENT_ID', ''),
      clientSecret: str('NABIDH_CLIENT_SECRET', ''),
    },
    fcmKey: str('FCM_SERVER_KEY', ''),
  },
};

/**
 * Fail loudly at boot rather than quietly at request time.
 * In development we substitute dev-only defaults and say so; in production we refuse
 * to start, because a production server with a default session secret is not a server.
 */
export function validateEnv(log = console) {
  const problems = [];
  const warnings = [];

  if (env.uaepass.mode === 'production' && !(env.uaepass.clientId && env.uaepass.clientSecret)) {
    warnings.push('UAEPASS_MODE=production but no UAEPASS_CLIENT_ID / UAEPASS_CLIENT_SECRET — UAE PASS sign-in is unavailable until onboarding issues them');
  }

  if (!env.db.password) {
    (env.isProd ? problems : warnings).push(
      'DB_PASSWORD is empty — set it in server/.env (see docs/12-DEPLOYMENT.md §3)',
    );
  }

  if (!env.auth.sessionSecret) {
    if (env.isProd) {
      problems.push('SESSION_SECRET is required in production');
    } else {
      env.auth.sessionSecret = 'dev-only-insecure-session-secret-do-not-ship';
      warnings.push('SESSION_SECRET not set — using an insecure development default');
    }
  } else if (env.auth.sessionSecret.length < 32 && env.isProd) {
    problems.push('SESSION_SECRET must be at least 32 characters');
  }

  if (!env.auth.eidHashSalt) {
    if (env.isProd) {
      problems.push('EID_HASH_SALT is required in production (Emirates ID is never stored raw)');
    } else {
      env.auth.eidHashSalt = 'dev-only-eid-salt';
      warnings.push('EID_HASH_SALT not set — using a development default');
    }
  }

  if (!env.edge.devices.length) {
    if (env.isProd) {
      warnings.push('EDGE_DEVICES not set — edge analytics ingest (/api/ingest) is off');
    } else {
      env.edge.devices = [{ id: 'gitex-edge-01', key: 'dev-edge-key' }];
      warnings.push('EDGE_DEVICES not set — using the development edge device gitex-edge-01 / dev-edge-key');
    }
  } else if (env.isProd && env.edge.devices.some((d) => d.key.length < 24)) {
    problems.push('EDGE_DEVICES keys must be at least 24 characters in production');
  }

  if (env.isProd && env.corsOrigins.includes('*')) {
    problems.push('CORS_ORIGINS may not contain "*" in production — cookie sessions need a specific origin');
  }

  for (const w of warnings) log.warn?.(`[env] ${w}`) ?? console.warn(`[env] ${w}`);
  if (problems.length) {
    for (const p of problems) console.error(`[env] FATAL ${p}`);
    throw new Error(`${problems.length} fatal configuration problem(s) — refusing to start`);
  }

  return { warnings };
}
