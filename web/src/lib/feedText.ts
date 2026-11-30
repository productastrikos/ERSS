/**
 * A live-feed line in the reader's language.
 *
 * The server writes each timeline row's `label` in English ("AMB-14 on scene", "AMB-16
 * transporting to Fakeeh University Hospital") — it is the record, and the record is kept in
 * one language. Every row also carries its `stage`, so in Arabic or Spanish the line is built
 * again from the stage, with the unit, hospital and priority lifted out of the English. A stage
 * with no translation keeps the English line rather than showing nothing.
 */

import { getLocale, t } from './i18n';

const UNIT = /\b((?:AMB|MICU|MCU|MRU|PRV|FIRE|RESCUE|MARINE|SUP)-\d+)\b/;
const HOSPITAL = /\b(?:to|at|arrived at)\s+(.+?)(?:\s+ED\b|\s+—|\s+\(|$)/;
const PRIORITY = /\b(P[1-4])\b/;

export function feedText(row: { stage: string; label: string; unitRef?: string | null }): string {
  if (getLocale() === 'en' || !/[A-Za-z]{3}/.test(row.label.replace(UNIT, ''))) return row.label;
  const key = `feed.stage.${row.stage}`;
  const vars = {
    unit: row.unitRef ?? row.label.match(UNIT)?.[1] ?? '',
    hospital: row.label.match(HOSPITAL)?.[1] ?? '',
    priority: row.label.match(PRIORITY)?.[1] ?? '',
  };
  // A "reported" row is either a camera or a call; the English says which.
  if (row.stage === 'reported') {
    return t(/call|sos/i.test(row.label) ? 'feed.stage.reported.call' : 'feed.stage.reported.sensor');
  }
  const s = t(key, vars);
  return s === key ? row.label : s;
}

/** An incident kind in the reader's language: the server sends an English `kindLabel` with
 *  the `kind` code; the dictionary has every code (kind.*). Unknown codes keep the label. */
export function kindText(kind: string | null | undefined, label: string | null | undefined): string {
  if (!kind) return label ?? '';
  const key = `kind.${kind}`;
  const s = t(key);
  return s === key ? (label ?? kind) : s;
}
