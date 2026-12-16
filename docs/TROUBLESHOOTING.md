# Troubleshooting

Common errors encountered when downloading SharePoint / Microsoft Stream (Clipchamp) recordings and how to resolve them.

---

## 1. `HTTP Error 401: Unauthorized`

**Cause:** `yt-dlp` was called without the `x-spopactoken` header or without a matching `Referer` header.

**Fix:** Capture the `x-spopactoken` request header sent on the `svc.ms/transform/videomanifest` request and pass `--pac-token "<token>"` to `scripts/download-streams.js`.

---

## 2. `ERROR: [generic] videomanifest?...: This video is DRM protected`

**Cause:** The raw `videomanifest` URL copied from browser DevTools still contains `&useScf=true` and `&altManifestMetadata=...`, which instructs `svc.ms` to emit ClearKey `<ContentProtection>` elements in the MPEG-DASH manifest.

**Fix:** Run the URL through `scripts/download-streams.js`, which strips `useScf` and `altManifestMetadata` automatically (or switch `format=dash` to `format=hls`).

---

## 3. `HTTP Error 500: Internal Server Error` on `videomanifest`

**Cause:** Either:
1. The pre-signed `docid` parameters (`P1`, `P4`) or `x-spopactoken` expired (~20-minute lifetime), **or**
2. SharePoint returned a `Throttle.htm` page upstream to `svc.ms` because your `User-Agent` contained `Electron` or `HeadlessChrome`.

**Fix:**
1. Ensure `--user-agent` is a standard browser string (`scripts/download-streams.js` enforces an Edge UA automatically).
2. If more than ~20 minutes have passed since capturing the manifest, reload the `stream.aspx` page to grab a fresh `videomanifest` URL and `x-spopactoken`. Completed `.video.mp4` tracks and partial `.audio.m4a.ytdl` progress are preserved automatically!

---

## 4. Slow Audio Downloads or `HTTP Error 503: Service Unavailable` (`Throttle.htm`)

**Cause:**
- A 4-hour recording contains `2,400` 6-second audio chunks. At low concurrency (`-N 1` or `-N 8`), per-chunk HTTP round-trip latency dominates even though the total audio track is only ~15–20 MB.
- Conversely, extreme concurrency (`-N 64+`) or an `Electron` User-Agent can trigger SharePoint's `/_layouts/15/Throttle.htm` rate limiter.

**Fix:**
- Use `scripts/download-streams.js` with `-N 16` to `-N 24` (default: `20`), which downloads video and audio concurrently using an Edge User-Agent.
- If SharePoint has already throttled your session in the browser (`Throttle.htm`), wait 60–90 seconds for SharePoint's `Retry-After` window to clear before reloading.

---

## 5. "No Audio / Silent Video" on `Meeting Recording 1.mp4`

**Cause:** Microsoft Teams automatically splits long recordings at the **4-hour (`04:00:00`)** mark:
- `Meeting Recording.mp4` (`04:00:00`) is **Part 1** (the start of the meeting).
- `Meeting Recording 1.mp4` is **Part 2** (everything after hour 4).

In long working sessions or automated job runs, participants often stay muted for 20–50 minutes at a time (`-91.0 dB` digital silence), unmuting only briefly.

**Fix:** Check `<Recording Name> - Transcript.txt` for spoken timestamps, or run:

```powershell
pwsh -NoProfile -File .\scripts\verify-media.ps1 -Mp4Path ".\downloads\<Recording Name>.mp4"
```

`verify-media.ps1` automatically reads the `.vtt` file and runs `ffmpeg volumedetect` right at the spoken timestamps to confirm voice audio (`-10 dB` to `-2 dB` peaks) is present.
