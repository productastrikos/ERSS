#!/usr/bin/env python3
"""
Reference sender for the ERSS edge-ingest contract v0.1 (DRAFT).

An illustration of the contract, NOT part of ERSS and not production code. Standard library
only (Python 3.8+).

    export ERSS_BASE_URL=https://erss-api.astrikos.xyz:8443   # confirm with the ERSS team
    export ERSS_API_KEY='<DEVICE_API_KEY>'                    # never commit this
    export ERSS_DEVICE_ID=edge-01

    python reference_sender.py heartbeat --camera cam-01
    python reference_sender.py alert --camera cam-01 --still-sec 10.3 \
        --snapshot frame.jpg --clip clip.mp4 --test

What it shows:
  * the alert is persisted to ./outbox BEFORE the first attempt, so a crash loses nothing;
  * the same eventId is reused on every retry (that is what makes retries safe);
  * the clip is sent AFTER the alert is accepted, as raw bytes with a SHA-256;
  * back-off 1, 2, 4 ... 30 s, retrying only on network errors, 404, 429 and 5xx.
"""

import argparse
import base64
import datetime as dt
import hashlib
import json
import os
import pathlib
import sys
import time
import urllib.error
import urllib.request
import uuid

BASE = os.environ.get("ERSS_BASE_URL", "").rstrip("/")
KEY = os.environ.get("ERSS_API_KEY", "")
DEVICE = os.environ.get("ERSS_DEVICE_ID", "edge-01")
OUTBOX = pathlib.Path(os.environ.get("ERSS_OUTBOX", "./outbox"))
GST = dt.timezone(dt.timedelta(hours=4))          # Dubai, UTC+4
RETRY_STATUS = {404, 429}                          # plus every 5xx


def iso(t=None):
    return (t or dt.datetime.now(GST)).isoformat(timespec="milliseconds")


def call(method, path, body=None, content_type="application/json", headers=None):
    """One HTTP call. Returns (status, parsed_json_or_None). Network errors are raised."""
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("X-Api-Key", KEY)
    req.add_header("X-Request-Id", uuid.uuid4().hex[:12])
    if data is not None:
        req.add_header("Content-Type", content_type)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, {"raw": raw[:200].decode(errors="replace")}


def call_with_retry(give_up_after_s, *args, **kwargs):
    """Retry on network errors, 404, 429 and 5xx; return any other answer at once."""
    started, delay = time.monotonic(), 1
    while True:
        try:
            status, body = call(*args, **kwargs)
            if status not in RETRY_STATUS and status < 500:
                return status, body
            why = f"HTTP {status}"
        except (urllib.error.URLError, OSError) as e:
            why = f"network error: {e}"
        if time.monotonic() - started > give_up_after_s:
            raise SystemExit(f"giving up after {give_up_after_s}s ({why})")
        print(f"  retrying in {delay}s ({why})", file=sys.stderr)
        time.sleep(delay)
        delay = min(delay * 2, 30)


def heartbeat(a):
    body = {"deviceId": DEVICE, "at": iso(), "uptimeSec": 0,
            "cameras": [{"cameraId": a.camera, "status": "ok"}]}
    status, _ = call_with_retry(60, "POST", "/api/ingest/heartbeat", body)
    print("heartbeat ->", status, "(expect 204)")


def alert(a):
    detected = dt.datetime.now(GST)
    fell = detected - dt.timedelta(seconds=a.still_sec)
    event_id = f"{DEVICE}-{a.camera}-{detected.astimezone(dt.timezone.utc):%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:4]}"
    body = {
        "schemaVersion": "0.1", "eventId": event_id, "deviceId": DEVICE, "cameraId": a.camera,
        "type": "person_down", "test": a.test,
        "fallAt": iso(fell), "detectedAt": iso(detected),
        "stillSec": a.still_sec, "confidence": a.confidence,
        "rule": {"stillThresholdSec": 10},
        "clip": {"willFollow": bool(a.clip), "codec": "h264",
                 "startAt": iso(fell - dt.timedelta(seconds=8)),
                 "endAt": iso(detected + dt.timedelta(seconds=2))},
    }
    if a.snapshot:
        raw = pathlib.Path(a.snapshot).read_bytes()
        if len(raw) > 200 * 1024:
            raise SystemExit("snapshot must be at most 200 KB")
        body["snapshot"] = {"mime": "image/jpeg", "capturedAt": iso(),
                            "dataBase64": base64.b64encode(raw).decode()}

    # 1. persist first, then send (a crash or reboot must not lose the alert)
    OUTBOX.mkdir(parents=True, exist_ok=True)
    queued = OUTBOX / f"{event_id}.alert.json"
    queued.write_text(json.dumps(body))

    # 2. the alert — do NOT wait for the clip
    status, resp = call_with_retry(600, "POST", "/api/ingest/detections", body)
    print("alert ->", status, resp)
    if status not in (200, 202):
        raise SystemExit("alert was not accepted; fix the request (it is kept in ./outbox)")
    queued.unlink()

    # 3. the clip, after the alert was accepted: raw bytes, not base64, not multipart
    if a.clip:
        clip = pathlib.Path(a.clip).read_bytes()
        headers = {"X-Clip-Start": body["clip"]["startAt"], "X-Clip-End": body["clip"]["endAt"],
                   "X-Content-SHA256": hashlib.sha256(clip).hexdigest()}
        status, resp = call_with_retry(1800, "PUT", f"/api/ingest/detections/{event_id}/clip",
                                       clip, "video/mp4", headers)
        print("clip  ->", status, resp)


def main():
    if not BASE or not KEY:
        raise SystemExit("set ERSS_BASE_URL and ERSS_API_KEY")
    if not BASE.startswith("https://") and os.environ.get("ERSS_ALLOW_HTTP") != "1":
        raise SystemExit("the contract is HTTPS-only (ERSS_ALLOW_HTTP=1 is for local tests only)")
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    h = sub.add_parser("heartbeat")
    h.add_argument("--camera", default="cam-01")
    h.set_defaults(fn=heartbeat)
    s = sub.add_parser("alert")
    s.add_argument("--camera", default="cam-01")
    s.add_argument("--still-sec", type=float, default=10.3)
    s.add_argument("--confidence", type=float, default=0.93)
    s.add_argument("--snapshot", help="JPEG file, at most 200 KB")
    s.add_argument("--clip", help="H.264 MP4 file (see 03-CLIP-AND-SNAPSHOT-REQUIREMENTS.md)")
    s.add_argument("--test", action="store_true", help="mark as a rehearsal event")
    s.set_defaults(fn=alert)
    a = p.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
