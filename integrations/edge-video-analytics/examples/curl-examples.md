# The calls as `curl`

> Contract v0.1 **DRAFT** — the endpoints do not exist on the ERSS server yet.
> Never type the API key into a command line you will keep in shell history or share; read it
> from an environment variable as below.

```bash
export ERSS=https://erss-api.astrikos.xyz:8443   # confirm the host with the ERSS team
export ERSS_API_KEY='<DEVICE_API_KEY>'            # issued out of band; never commit it
EVENT=edge01-cam01-20261201T063712Z-0001
```

## 1 · Heartbeat

```bash
curl -sS -X POST "$ERSS/api/ingest/heartbeat" \
  -H "X-Api-Key: $ERSS_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "deviceId": "edge-01",
    "at": "2026-12-01T10:37:00.000+04:00",
    "uptimeSec": 86400,
    "model": { "name": "pose-fall", "version": "1.4.2" },
    "cameras": [ { "cameraId": "cam-01", "status": "ok", "fps": 14.8 } ]
  }' -o /dev/null -w "%{http_code}\n"          # expect 204
```

## 2 · The alert

Edit [`person-down-event.json`](person-down-event.json) first (replace the snapshot placeholder
or delete the `snapshot` block), then:

```bash
curl -sS -X POST "$ERSS/api/ingest/detections" \
  -H "X-Api-Key: $ERSS_API_KEY" -H "Content-Type: application/json" \
  --data-binary @person-down-event.json          # expect 202 (200 if the eventId was already seen)
```

## 3 · The clip

```bash
curl -sS -X PUT "$ERSS/api/ingest/detections/$EVENT/clip" \
  -H "X-Api-Key: $ERSS_API_KEY" -H "Content-Type: video/mp4" \
  -H "X-Clip-Start: 2026-12-01T10:36:54.400+04:00" \
  -H "X-Clip-End: 2026-12-01T10:37:14.700+04:00" \
  -H "X-Content-SHA256: $(sha256sum clip.mp4 | cut -d' ' -f1)" \
  --data-binary @clip.mp4                        # expect 201
```

## 4 · What did ERSS do?

```bash
curl -sS "$ERSS/api/ingest/detections/$EVENT" -H "X-Api-Key: $ERSS_API_KEY"
```

## 5 · A follow-up fact

```bash
curl -sS -X POST "$ERSS/api/ingest/detections/$EVENT/events" \
  -H "X-Api-Key: $ERSS_API_KEY" -H "Content-Type: application/json" \
  -d '{ "type": "person_moved", "at": "2026-12-01T10:37:31.000+04:00", "note": "Movement resumed" }'
```

## 6 · Expected failures (for testing)

| Do this | Expect |
|---|---|
| Omit `X-Api-Key` | `401` |
| Use a `cameraId` ERSS does not know | `403` |
| Omit `confidence` | `422` with the field named |
| Send the same `eventId` again | `200`, no second incident |
| `PUT` the clip before the alert | `404` (retry after a second) |
| `PUT` a file over 25 MB | `413` |
