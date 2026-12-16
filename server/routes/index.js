/**
 * Route registration. One file per resource; this is the index.
 * Contract: docs/04-API-AND-SOCKET-CONTRACT.md
 */

import authRoutes from './auth.js';
import uaepassRoutes from './uaepass.js';
import partnerRoutes from './partners.js';
import bootstrapRoutes from './bootstrap.js';
import referenceRoutes from './reference.js';
import layerRoutes from './layers.js';
import incidentRoutes from './incidents.js';
import assignmentRoutes from './assignments.js';
import unitRoutes from './units.js';
import operationsRoutes from './operations.js';
import analyticsRoutes from './analytics.js';
import advisoryRoutes from './advisories.js';
import sosRoutes from './sos.js';
import meRoutes from './me.js';
import assistantRoutes from './assistant.js';
import patientRoutes from './patients.js';
import liveRoutes from './live.js';
import insightsRoutes from './insights.js';
import reportRoutes from './reports.js';
import eventRoutes from './events.js';
import ingestRoutes from './ingest.js';
import callRoutes from './calls.js';
import demoRoutes from './demo.js';
import studioRoutes from './studio.js';
import studioAiRoutes from './studioAi.js';

export function registerRoutes(app) {
  app.use('/api/auth/uaepass', uaepassRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/studio', studioRoutes);   // Astrikos Studio: cards and feeds (read key), results pushed back (push key)
  app.use('/api', studioAiRoutes);        // /studio-ai — Studio's results as the console reads them
  // First of the /api routers: edge devices authenticate with an API key, not a session, so
  // nothing mounted at /api must get to them first (routes/ingest.js).
  app.use('/api', ingestRoutes);          // /ingest/* (devices), /evidence/* (signed), /edge/devices
  app.use('/api', bootstrapRoutes);
  app.use('/api', referenceRoutes);
  app.use('/api/layers', layerRoutes);
  app.use('/api/incidents', incidentRoutes);
  app.use('/api/assignments', assignmentRoutes);
  app.use('/api/units', unitRoutes);
  app.use('/api', operationsRoutes);      // /kpi/today, /hospitals/recommend
  app.use('/api', analyticsRoutes);       // /analytics/response-time, /ranking
  app.use('/api', advisoryRoutes);        // /advisories
  app.use('/api', sosRoutes);             // /sos — citizen app
  app.use('/api', demoRoutes);            // /demo/crews, /demo/my-unit/area — the field app's demo sign-in
  app.use('/api', callRoutes);            // /calls/live — a live 998 call from the app, the AI agent answering
  app.use('/api', meRoutes);              // /me/medical-profile
  app.use('/api', assistantRoutes);       // /assistant/ask
  app.use('/api', patientRoutes);         // /incidents/:ref/patients, /patients/:id/*
  app.use('/api', partnerRoutes);         // /partner/*, /hospital/*, /live/clusters — the partner apps
  app.use('/api', liveRoutes);            // /sim, /live/*, /feed, /alerts
  app.use('/api', insightsRoutes);        // /insights/* — almanac, radial search, comparison, replay
  app.use('/api', reportRoutes);          // /reports/incidents/* — the report studio's data, every audience
  app.use('/api', eventRoutes);           // /events — planned mass gatherings, the AI's cover plan
}
