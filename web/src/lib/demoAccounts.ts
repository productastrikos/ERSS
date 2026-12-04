/**
 * The demo accounts, in ONE place.
 *
 * These are exactly the credentials the seed writes (server/db/seed/reference.js
 * seedUsers) and exactly what both login screens offer. One list, so the console, the
 * field app and the database can never disagree about what signs in — and so changing a
 * demo credential is one edit in two files, not a hunt through three screens.
 *
 * They are shown in the UI on purpose: this is a trial build seeded with invented people
 * (docs/09 §1), demonstrated to a room that should not have to be handed a password on
 * paper. Nothing here reaches a production deployment with real accounts in it, because a
 * production deployment does not run this seed.
 */

import { t } from './i18n';

export interface DemoAccount {
  /** What a visitor types into the ID field — a username for the administrator, the
   *  operational ref (`<rolecode>-<4 hex>`, docs/03 §1) for everyone else. */
  identifier: string;
  password: string;
  /** Where the account lands after signing in, chosen by its role (server lib/auth.js
   *  ROLES) — `/` for the console, `/app` for the field app. */
  surface: 'console' | 'mobile';
  /** The role as a person would say it. */
  role: string;
  /** One short qualifier: what this account is for, or which unit it drives. */
  note?: string;
  /** The field app's sign-in groups its accounts by this (a dropdown per type). */
  group?: DemoGroup;
}

export type DemoGroup = 'citizen' | 'ambulance' | 'hospital' | 'civil_defence' | 'police';

/** The visitor at the GITEX stand who rings 998 about the fall the camera saw (server
 *  sim/live.js ensureDemoAccounts). Their phone stands at the stand (citizen AiCall). */
export const GITEX_GUEST_ID = 'CIT-0998';

/** Shared by every seeded account except the administrator. */
export const DEMO_PASSWORD = 'erss2026';

export const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  // Full access: the `admin` role holds every capability in server lib/auth.js
  // PERMISSIONS, so this one account opens every page in the console.
  { identifier: 'admin', password: 'Astrikos2026', surface: 'console', get role() { return t('demoacct.admin'); }, get note() { return t('demoacct.fullAccess'); } },
  { identifier: 'DSP-4A1C', password: DEMO_PASSWORD, surface: 'console', get role() { return t('demoacct.dispatcher'); } },
  { identifier: 'DUT-1F09', password: DEMO_PASSWORD, surface: 'console', get role() { return t('demoacct.dutyOfficer'); } },
  { identifier: 'LED-2C55', password: DEMO_PASSWORD, surface: 'console', get role() { return t('demoacct.serviceLead'); } },
  // The trial's crew phone: AMB-122 is one of the eight on the console map. The seed also
  // writes RSP-AMB14 (outside the trial fleet) for the full-fleet build and the flow test.
  // Every trial ambulance has a crew account (RSP-<unit>); the sign-in lists them from the
  // server with where each is based (/api/demo/crews). This one is the fallback.
  { identifier: 'RSP-AMB122', password: DEMO_PASSWORD, surface: 'mobile', group: 'ambulance', get role() { return t('demoacct.paramedic'); }, note: 'AMB-122 · Medic 22' },
  { identifier: GITEX_GUEST_ID, password: DEMO_PASSWORD, surface: 'mobile', group: 'citizen', get role() { return t('demoacct.gitexGuest'); }, get note() { return t('demoacct.gitexGuestNote'); } },
  { identifier: 'CIT-71BE', password: DEMO_PASSWORD, surface: 'mobile', group: 'citizen', get role() { return t('demoacct.citizen'); }, get note() { return t('demoacct.regularCitizen'); } },
  // The partner apps. Each hospital account answers for one department: the AI's choice of
  // hospital depends on the incident, and each of these is one a demonstration reaches.
  { identifier: 'HED-04A1', password: DEMO_PASSWORD, surface: 'mobile', group: 'hospital', get role() { return t('partner.hospital.title'); }, note: 'Fakeeh University Hospital' },
  { identifier: 'HED-09C3', password: DEMO_PASSWORD, surface: 'mobile', group: 'hospital', get role() { return t('partner.hospital.title'); }, get note() { return t('demoacct.trellisBurns'); } },
  { identifier: 'CDF-5A2E', password: DEMO_PASSWORD, surface: 'mobile', group: 'civil_defence', get role() { return t('agency.CIVIL_DEFENCE'); }, get note() { return t('demoacct.fireRescue'); } },
  { identifier: 'POF-7C1D', password: DEMO_PASSWORD, surface: 'mobile', group: 'police', get role() { return t('agency.POLICE'); }, get note() { return t('demoacct.sceneControl'); } },
];

/** The administrator — named separately because both surfaces point at it by name. */
export const DEMO_ADMIN: DemoAccount = DEMO_ACCOUNTS[0];

export const demoAccountsFor = (surface: DemoAccount['surface']): DemoAccount[] =>
  DEMO_ACCOUNTS.filter((a) => a.surface === surface);
