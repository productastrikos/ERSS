// Minimal Astrikos Studio API client: cookie session + CSRF, the same way the Studio web app talks to its backend.
// Credentials come from STUDIO_USER / STUDIO_PASS (never hard-coded); STUDIO_URL defaults to the demo Studio.
export const STUDIO_URL = (process.env.STUDIO_URL || 'https://studio.demo.holasia.ai').replace(/\/$/, '');

export class Studio {
  constructor(base = STUDIO_URL) { this.base = base; this.cookies = new Map(); }

  cookieHeader() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  keepCookies(res) {
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair] = c.split(';'); const i = pair.indexOf('=');
      this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }

  // path is relative to the Studio origin, e.g. "/api/builder/models/cards/".
  async req(method, path, body, { raw = false, headers = {} } = {}) {
    const h = { Accept: 'application/json', Referer: this.base + '/', ...headers };
    if (this.cookies.size) h.Cookie = this.cookieHeader();
    if (!/^(GET|HEAD)$/i.test(method) && this.cookies.get('csrftoken')) h['X-CSRFToken'] = this.cookies.get('csrftoken');
    let payload = body;
    if (body !== undefined && !(body instanceof FormData) && typeof body !== 'string') { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(this.base + path, { method, headers: h, body: payload, redirect: 'manual' });
    this.keepCookies(res);
    if (raw) return res;
    const text = await res.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) { const e = new Error(`${method} ${path} -> ${res.status}: ${String(text).slice(0, 400)}`); e.status = res.status; e.data = data; throw e; }
    return data;
  }
  get(p) { return this.req('GET', p); }
  post(p, b) { return this.req('POST', p, b); }
  patch(p, b) { return this.req('PATCH', p, b); }
  put(p, b) { return this.req('PUT', p, b); }
  del(p) { return this.req('DELETE', p); }

  // Follows DRF pagination ({count, next, results}) and returns every row.
  async all(p) {
    let url = p + (p.includes('?') ? '&' : '?') + 'page_size=500';
    const rows = [];
    while (url) {
      const d = await this.get(url);
      if (Array.isArray(d)) return d;
      rows.push(...(d.results || []));
      // Studio's "next" links drop one /api from the path (/api/x/?page=2 for /api/api/x/):
      // keep our own path and take only the page query from them.
      url = d.next ? p.split('?')[0] + new URL(d.next).search : null;
    }
    return rows;
  }

  async login(username = process.env.STUDIO_USER, password = process.env.STUDIO_PASS) {
    if (!username || !password) throw new Error('Set STUDIO_USER and STUDIO_PASS');
    await this.req('GET', '/api/api/users/auth/csrf/').catch(() => {});
    const r = await this.post('/api/api/users/auth/login/', { email: username, password });
    if (r?.mfa_required) throw new Error('Studio asked for MFA; sign in once in the browser first');
    return r;
  }
}
