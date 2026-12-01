# Changelog

Every change to the contract, newest first. Bump the version when a field, endpoint, limit or
rule changes. Inside `0.x` changes are additive; a breaking change needs a new major version
and a note here.

## 0.1.0 — 2026-12-01 — DRAFT

First proposal. **Nothing is implemented.**

- Added: the integration pack — overview, contract, clip requirements, sequence and timing,
  security, testing checklist, edge system profile, questions and decisions logs.
- Proposed endpoints: `POST /api/ingest/detections`, `PUT /api/ingest/detections/{eventId}/clip`,
  `GET /api/ingest/detections/{eventId}`, `POST /api/ingest/detections/{eventId}/events`,
  `POST /api/ingest/heartbeat`.
- Proposed authentication: per-device `X-Api-Key` over TLS.
- Proposed fallback: an ERSS-side bridge that reads the edge's existing WebSocket stream.
