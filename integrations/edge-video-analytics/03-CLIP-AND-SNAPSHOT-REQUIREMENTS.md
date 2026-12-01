# 03 · Clip and snapshot requirements

The clip is the **proof**: what the camera saw. It plays **inside the operator's browser**, so it
has to be a file a browser can play — which is stricter than "a video file".

## 1. The requirements

| | Requirement | Why |
|---|---|---|
| Container | **MP4** | Plays everywhere |
| Video codec | **H.264 (AVC)** | The only codec every browser plays without plug-ins |
| Pixel format | **`yuv420p`** | A different pixel format plays as a black or green frame in some browsers |
| `moov` atom | **At the start of the file** (`-movflags +faststart`) | The browser can start playing before the whole file arrives |
| Audio | **None** (`-an`) | Smaller, and avoids recording speech |
| Resolution | **≤ 1280×720** | Plenty for evidence; keeps the upload small |
| Frame rate | 10–25 fps, constant | |
| Length | **About 20 s**: ~8 s before the fall → the whole stillness → ~2 s after the trigger | Shows how it happened *and* that the person did not move |
| Size | **≤ 25 MB**, typically 2–5 MB | |
| Timestamps | Burned-in overlay with the camera time is welcome | Evidence value |

> ⚠ **Most common failure:** a clip written with OpenCV's default `mp4v` codec (MPEG-4 part 2).
> Desktop players open it; **browsers do not**. The operator would see "no signal". Re-encode to
> H.264 (§3) or encode H.264 in the first place.

## 2. Pre-roll: keep a rolling buffer

A clip must contain the seconds **before** the alert, so the pipeline needs a **ring buffer**
that is always recording. Sketch:

1. Continuously write the camera stream into **short segments** (2 s each) and delete anything
   older than ~60 s.
2. On the trigger, pick the segments covering `fallAt − 8 s … detectedAt + 2 s`. With a 10 s
   stillness rule that is `detectedAt − 18 s … detectedAt + 2 s`, about 20 s in total.
3. Join them into one MP4 **without re-encoding** (fast) if the camera stream is already H.264,
   otherwise encode (§3).

Illustrative `ffmpeg` commands (a starting point — **verify on your build and camera**):

```bash
# 1. Always-on ring buffer: no re-encode, 2-second segments named by time
ffmpeg -rtsp_transport tcp -i "rtsp://<CAMERA>/<STREAM>" \
  -c:v copy -an -f segment -segment_time 2 -reset_timestamps 1 \
  -strftime 1 /var/buffer/cam01/%Y%m%dT%H%M%S.ts
# (a small cleanup job removes segments older than 60 s)

# 2. On trigger: write list.txt with one line per wanted segment, oldest first, e.g.
#      file '/var/buffer/cam01/20261201T063654.ts'
#      file '/var/buffer/cam01/20261201T063656.ts'
#      ...
#    then join them without re-encoding
ffmpeg -f concat -safe 0 -i list.txt -c copy -an -movflags +faststart clip.mp4
```

(`-strftime` names segments in the machine's *local* time zone — keep that in mind when you
map `fallAt` / `detectedAt` to file names.)

## 3. If the source is not already browser-friendly H.264

The edge device is an Intel "Panther Lake" mini-PC with an integrated Arc GPU, which has
**hardware H.264 encoding (Quick Sync)** — use it, so the encode takes a second or two rather
than ten.

```bash
# Hardware (Intel Quick Sync) — if your ffmpeg is built with QSV
ffmpeg -i in.mp4 -c:v h264_qsv -preset veryfast -global_quality 24 \
  -pix_fmt nv12 -an -movflags +faststart clip.mp4

# Software fallback — works anywhere
ffmpeg -i in.mp4 -c:v libx264 -preset veryfast -crf 23 \
  -pix_fmt yuv420p -an -movflags +faststart clip.mp4
```

If the clip is produced by OpenCV / a Python writer, write it to a temporary file and run it
through one of the commands above before upload.

## 4. Check a clip before you send it

```bash
ffprobe -v error -select_streams v:0 \
  -show_entries stream=codec_name,pix_fmt,width,height,r_frame_rate \
  -show_entries format=duration,size -of default=nw=1 clip.mp4
```

Expect `codec_name=h264`, `pix_fmt=yuv420p`, a duration near 20 s, and a size under 25 MB.
**Final test:** drag the file into a Chrome or Edge window. If it plays there, it will play on
the dashboard.

## 5. The snapshot (in the alert)

| | |
|---|---|
| Format | JPEG, base64 in `snapshot.dataBase64` |
| Size | ≤ 200 KB after decoding (≈ 1280×720 at quality 70–80) |
| Content | The frame at/near `detectedAt`, ideally with the person's bounding box |
| Why | It reaches the operator **with the alert**, ~3 s before the clip is encoded and uploaded |

## 6. What the dashboard does with the clip

- It plays the clip **once and holds the last frame**, because a looping clip would show the
  person getting up again — and a person who is not moving *is* a still image on a live feed.
- The feed is labelled with the camera name and a clock; a thermal camera is labelled as such.
- If the file cannot be played, the panel says **"no signal"** with the camera id. It never shows
  a black box.

## 7. Privacy

A clip may show faces. Record only what the evidence needs (no audio; the window above), send it
only over TLS, and expect ERSS to keep it under a retention rule — see
[05-SECURITY-AND-NETWORK.md](05-SECURITY-AND-NETWORK.md) §5 and [QUESTIONS.md](QUESTIONS.md) Q-006.
