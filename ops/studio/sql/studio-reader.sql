-- The read-only account Astrikos Studio's ERSS flows query the ERSS database with
-- (ops/studio/flows/erss_overview.py, erss_performance.py, …).
--
-- Studio computes the console's figures; the data stays on the ERSS server. This account can
-- read only what those figures are made of, cannot write, and cannot see callers' names or
-- phone numbers. The server's Postgres is shared with other projects: nothing here touches
-- anything outside erss_db.
--
-- Run as the database owner (or a superuser), once, on the ERSS server:
--
--   psql -d erss_db -v reader_password="'<a long random password>'" -f ops/studio/sql/studio-reader.sql
--
-- Re-running it is safe: it re-applies the grants and resets the password.
-- Each later stage (Radial search, Events, AI advisory, …) adds its tables at the bottom.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erss_studio_reader') THEN
    CREATE ROLE erss_studio_reader LOGIN;
  END IF;
END $$;

ALTER ROLE erss_studio_reader WITH LOGIN PASSWORD :reader_password
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 8;

-- Read-only by default, and no query may hold the database for long.
ALTER ROLE erss_studio_reader SET default_transaction_read_only = on;
ALTER ROLE erss_studio_reader SET statement_timeout = '30s';
ALTER ROLE erss_studio_reader SET idle_in_transaction_session_timeout = '60s';

GRANT CONNECT ON DATABASE erss_db TO erss_studio_reader;
GRANT USAGE ON SCHEMA public TO erss_studio_reader;

-- ── Stage 1: Dashboard, Overview, Performance ────────────────────────────────

-- The two views run with their owner's rights, so they need no grants on what they read.
GRANT SELECT ON v_incident_response, v_eta_accuracy TO erss_studio_reader;

-- Reference tables.
GRANT SELECT ON zones, agencies, stations, preempt_events TO erss_studio_reader;
GRANT SELECT (id, ref, kind, agency_id, home_station_id, archived_at) ON units TO erss_studio_reader;
GRANT SELECT (id, incident_id, unit_id, is_primary) ON assignments TO erss_studio_reader;

-- Incidents: every column the analytics filter on, none that identify a caller
-- (caller_name, caller_phone, reported_by and unit_no are left out; access_note and makani,
-- which are places, are granted further down for the pages that need them).
GRANT SELECT (
  id, ref, kind, subkind, priority, state, outcome, zone_id, floor, source,
  chief_complaint, triage_code, acuity, patients_count,
  reported_at, triaged_at, dispatched_at, first_onscene_at, first_at_patient_at, closed_at,
  lead_agency_id, agencies_involved, escalation_level, is_seed, is_resting, created_at
) ON incidents TO erss_studio_reader;

-- erss_within_target() is executable by everyone already (Postgres's default for functions).

-- ── Stages 2 and 3: Comparison, Call centre, Radial search, Events, AI advisory ─

-- Comparison and Call centre read only what is granted above.

-- Events (history around the venue) and Radial search: where each call was.
GRANT SELECT (geom) ON incidents TO erss_studio_reader;

-- AI advisory, past incidents: the forecast at dispatch re-run, then checked against the record.
-- access_note is the crew's access instruction ("tower B, gate 3"): a place, not a caller. The
-- AI advisory engine reads it to forecast a slow access; leave this line out to keep it in
-- ERSS, and that page's past incidents stay on ERSS's fallback.
GRANT SELECT (access_note) ON incidents TO erss_studio_reader;
GRANT SELECT (eta_predicted_at, offered_at, onscene_at, transporting_at, at_hospital_at, hospital_id) ON assignments TO erss_studio_reader;
GRANT SELECT (callsign) ON units TO erss_studio_reader;
GRANT SELECT (id, name) ON hospitals TO erss_studio_reader;
GRANT SELECT (incident_id, agency_id, notified_at) ON agency_notifications TO erss_studio_reader;
-- Patients: only whether and when the hospital was pre-alerted. No name, age or vitals.
GRANT SELECT (incident_id, prealert_sent_at) ON patients TO erss_studio_reader;

-- Radial search: the building each call came from, by its Makani number (a building's address
-- number, not a caller's), and the buildings register's name and floors.
GRANT SELECT (makani) ON incidents TO erss_studio_reader;
GRANT SELECT (makani, building_name, floors) ON makani_points TO erss_studio_reader;
