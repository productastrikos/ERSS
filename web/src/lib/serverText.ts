/**
 * Server text in the reader's language.
 *
 * The screens translate their own words through t() (lib/i18n.ts). Much of what a screen shows,
 * though, is written by the server: the AI log's sentences, a forecast's caveats, an event's
 * recommendations, complaint names, zone and station names. The server keeps one record, in
 * English. This translates it on the way in — every API response (lib/api.ts) and every socket
 * event (lib/socket.ts) — from a catalogue of what the server says (lib/server-text/*.json):
 *
 *   exact      a whole string or a name                    "Vomiting" → "قيء"
 *   template   a sentence with values in it                "{unit} acknowledged in {s} s"
 *              — each value is itself translated if it is a name
 *   pieces     a string joined from parts with " · ", " — " or "; " is translated part by part
 *
 * Anything the catalogue does not know stays as the server wrote it. Identifiers (ref, id,
 * kind, stage, …) are never touched: the client compares those.
 */

import { getLocale } from './i18n';

type Entry = [en: string, ar: string, es: string];
interface Template { re: RegExp; vars: string[]; out: string; weight: number }
interface Catalog { exact: Map<string, string>; buckets: Map<string, Template[]>; wild: Template[]; cache: Map<string, string> }

let catalog: Catalog | null = null;
let loading: Promise<void> | null = null;

const PLACEHOLDER = /\{([a-zA-Z0-9_]+)\}/g;
const esc = (s: string) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
const bucketKey = (s: string) => s.slice(0, 3).toLowerCase();

function build(entries: Entry[], col: 1 | 2): Catalog {
  const exact = new Map<string, string>();
  const buckets = new Map<string, Template[]>();
  const wild: Template[] = [];
  for (const e of entries) {
    const [en, ...tr] = e;
    const out = tr[col - 1];
    if (!en || !out || en === out) continue;
    if (!en.includes('{')) { exact.set(en, out); continue; }
    const vars: string[] = [];
    let re = '^';
    let last = 0;
    for (const m of en.matchAll(PLACEHOLDER)) {
      re += esc(en.slice(last, m.index)) + '(.+?)';
      vars.push(m[1]);
      last = (m.index ?? 0) + m[0].length;
    }
    re += `${esc(en.slice(last))}$`;
    const literal = en.replace(PLACEHOLDER, '');
    if (literal.replace(/\s/g, '').length < 2) continue;   // "{a} {b}" matches anything — no use
    const tpl: Template = { re: new RegExp(re, 's'), vars, out, weight: literal.length };
    // Indexed by the text before its first value — only when there are three characters of it
    // ("+{n} vehicles/min" has one: it goes with the templates tried on every string).
    const prefix = en.slice(0, en.indexOf('{'));
    if (prefix.length < 3) wild.push(tpl);
    else {
      const k = bucketKey(prefix);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k)!.push(tpl);
    }
  }
  const byWeight = (a: Template, b: Template) => b.weight - a.weight;
  for (const list of buckets.values()) list.sort(byWeight);
  wild.sort(byWeight);
  return { exact, buckets, wild, cache: new Map() };
}

/** Load the catalogue for the current language (nothing to do in English). */
export function ensureServerText(): Promise<void> {
  const loc = getLocale();
  if (loc === 'en' || catalog) return Promise.resolve();
  loading ??= import('./server-text/catalog.json')
    .then((m) => { catalog = build((m.default ?? m) as unknown as Entry[], loc === 'ar' ? 1 : 2); })
    .catch(() => { /* untranslated server text is better than none */ });
  return loading;
}

/** How the server joins parts, most telling first. ", " is the last resort (lists of kinds). */
const SEPARATORS = [' · ', ' › ', ' — ', '; ', ' – ', ' | ', ', '];

function tr(s: string, depth = 0): string {
  const c = catalog;
  if (!c || depth > 3) return s;
  const hit = c.cache.get(s);
  if (hit !== undefined) return hit;
  let out = s;
  const trimmed = s.trim();
  if (trimmed && /[A-Za-z]{2}/.test(trimmed)) {
    const lead = s.slice(0, s.indexOf(trimmed));
    const tail = s.slice(lead.length + trimmed.length);
    const exact = c.exact.get(trimmed);
    if (exact !== undefined) out = lead + exact + tail;
    else {
      let done = false;
      // The most specific template wins, wherever it is indexed: "{area} Ambulance Point {n}"
      // must beat a shorter "Al Barsha {n}" on "Al Barsha South Ambulance Point 79".
      const candidates = [...(c.buckets.get(bucketKey(trimmed)) ?? []), ...c.wild].sort((a, b) => b.weight - a.weight);
      const joined = SEPARATORS.some((sep) => sep !== ', ' && trimmed.includes(sep));
      for (const tpl of candidates) {
        // A short template ("{n} trapped") must not swallow a string joined from parts
        // ("Two vehicles · 1 trapped · fuel smell"): those go part by part instead.
        if (joined && tpl.weight < trimmed.length * 0.35) continue;
        const m = tpl.re.exec(trimmed);
        if (!m) continue;
        const vals = Object.fromEntries(tpl.vars.map((v, i) => [v, tr(m[i + 1], depth + 1)]));
        out = lead + tpl.out.replace(PLACEHOLDER, (_, k: string) => vals[k] ?? `{${k}}`) + tail;
        done = true;
        break;
      }
      // A paragraph of sentences (a report's summary): sentence by sentence.
      if (!done && /[.!?]\s+\S/.test(trimmed)) {
        const sentences = trimmed.split(/(?<=[.!?])\s+(?=\S)/);
        if (sentences.length > 1) {
          const ts = sentences.map((x) => tr(x, depth + 1));
          if (ts.some((x, i) => x !== sentences[i])) { out = lead + ts.join(' ') + tail; done = true; }
        }
      }
      if (!done) {
        for (const sep of SEPARATORS) {
          if (!trimmed.includes(sep)) continue;
          const parts = trimmed.split(sep);
          const tp = parts.map((p) => tr(p, depth + 1));
          if (tp.some((p, i) => p !== parts[i])) { out = lead + tp.join(sep) + tail; break; }
        }
      }
    }
  }
  if (c.cache.size > 20_000) c.cache.clear();
  c.cache.set(s, out);
  return out;
}

/** Keys whose values the client compares or sends back — never translated. */
const KEEP = new Set([
  'id', 'ref', 'code', 'key', 'kind', 'stage', 'state', 'status', 'priority', 'type', 'role', 'url',
  'icon', 'tone', 'level', 'category', 'action', 'makani', 'mode', 'channel', 'leg', 'phase',
  'party', 'severity', 'unitKind', 'agency', 'speech', 'token', 'username', 'email', 'phone', 'number',
  'callsignCode', 'triageCode', 'class', 'zoneClass', 'sop', 'stages', 'lang', 'locale',
]);
const keepKey = (k: string) => KEEP.has(k) || /(Ref|Id|Ids|Refs|At|Url|Code|Key|Kind|Stage|State|Status)$/.test(k);

/** Translate every server-written string in a response or socket payload (in place is avoided). */
export function localizeServerText<T>(data: T): T {
  if (!catalog || getLocale() === 'en') return data;
  const walk = (v: unknown, key: string | null): unknown => {
    if (typeof v === 'string') {
      if (key && keepKey(key)) return v;
      // "source" is a code on an incident ("sensor") and a sentence on a corroboration row.
      if (key === 'source' && /^[a-z0-9_]+$/.test(v)) return v;
      return tr(v);
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      // A kept key keeps its own value — a code, or a list of codes — but objects under it
      // (`stages: [{ key, label }]`) still have labels to translate.
      for (const [k, x] of Object.entries(v)) {
        const codes = typeof x === 'string' || (Array.isArray(x) && x.every((y) => typeof y === 'string'));
        out[k] = keepKey(k) && codes ? x : walk(x, keepKey(k) ? null : k);
      }
      return out;
    }
    return v;
  };
  return walk(data, null) as T;
}

/** One string, for a component that builds text from server values. */
export const serverText = (s: string): string => (catalog && getLocale() !== 'en' ? tr(s) : s);
