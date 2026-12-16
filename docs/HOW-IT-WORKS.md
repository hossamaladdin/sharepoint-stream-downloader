# How It Works

This document explains the protocol mechanics behind Microsoft Stream (on SharePoint) / Clipchamp playback and why [`scripts/download-streams.js`](../scripts/download-streams.js) and [`scripts/format-transcript.js`](../scripts/format-transcript.js) are structured the way they are.

---

## 1. Why Direct `download.aspx` Fails on View-Only Recordings

By default, Microsoft Teams saves non-channel meeting recordings into the organizer's OneDrive `Recordings` folder and shares them with internal attendees using SharePoint's **Restricted View (`BlockDownload`)** role ("Can view, can't download").

- Navigating to `/_layouts/15/download.aspx?SourceUrl=...` redirects to `/_layouts/15/AccessDenied.aspx`.
- The OneDrive command bar omits the **Download** button, and the Stream player disables the **Download transcript** button.
- However, to play the video in the browser, SharePoint's player (`OnePlayer-Web`) requests a media stream from Microsoft's Media Transform service (`https://<region>-mediap.svc.ms/transform/videomanifest`) and fetches transcript data from SharePoint's v2.1 REST API.

---

## 2. Authenticating `videomanifest` with `x-spopactoken`

Modern SharePoint Stream (`eatqsp=true`) no longer embeds a standalone `tempauth` query token that works without headers. Instead, `OnePlayer-Web` sends:

- **Query string**: `docid=https://<tenant>-my.sharepoint.com/.../_api/v2.0/drives/<driveId>/items/<itemId>?version=Published&P1=...&P2=...&P3=...&P4=...` (pre-signed SharePoint item URL valid for ~20 minutes)
- **Request header**: `x-spopactoken: v1.<jwt>...` (SharePoint Pre-Authorized Content Token)
- **Request header**: `Referer: https://<tenant>-my.sharepoint.com/`

Without `x-spopactoken`, `yt-dlp` fails immediately with `HTTP Error 401: Unauthorized`.

---

## 3. Unlocking Unencrypted `vcopy` + `audcopy` (Why `yt-dlp` Says "DRM Protected")

When the browser requests `videomanifest`, it appends parameters such as:

```text
&altManifestMetadata=<base64>&altTranscode=1&useScf=true&format=dash
```

When `useScf=true` and `altManifestMetadata` are present, the returned MPEG-DASH `.mpd` manifest includes `<ContentProtection>` descriptors (Stream Content Encryption / ClearKey), causing `yt-dlp` to abort with:

```text
ERROR: [generic] videomanifest?...: This video is DRM protected
```

By stripping `useScf` and `altManifestMetadata` and keeping only the core parameters:

```text
provider, farmid, inputFormat, cs, docid, cTag, action=Access, part=index, eatqsp=true, format=dash
```

`svc.ms` returns a **clean, unencrypted MPEG-DASH `.mpd`** exposing two zero-transcode representations:
1. **`vcopy`** — Exact copy of the original H.264 video stream (e.g., `1920x1080`, ~410–430 kbps screen-share video)
2. **`audcopy`** — Exact copy of the original AAC audio stream (e.g., `16 kHz` mono speech AAC)

Because neither stream is re-encoded, merging them with `ffmpeg -c copy -movflags +faststart` produces a bit-accurate `.mp4` matching the original file size in SharePoint.

---

## 4. Parallel Track Isolation & Safe Resuming

SharePoint DASH manifests divide streams into **6-second segments**:
- A 1-hour recording has `~600` video segments + `~600` audio segments (`1,200` HTTP requests).
- A 4-hour recording has `~2,400` video segments + `~2,400` audio segments (`4,800` HTTP requests).

Even though 6 seconds of speech AAC audio is only `~6–8 KB`, SharePoint's segment endpoint (`/_api_cached/v2.1/drives/...`) still incurs the same per-request HTTP latency as a `300 KB` video chunk. Downloading video first and audio second doubles wall-clock time.

Furthermore, running a single `yt-dlp -f vcopy+audcopy --continue --no-part` command has a dangerous edge case: if interrupted during the audio phase (after `.fvcopy.mp4` finished and its `.ytdl` state file was removed), re-running `yt-dlp --continue --no-part` causes `yt-dlp`'s DASH segment writer to **append** a second copy of the video stream onto the end of `.fvcopy.mp4`!

`scripts/download-streams.js` eliminates both problems by:
1. Spawning **two parallel `yt-dlp` workers** (`-f vcopy` -> `<name>.video.mp4` and `-f audcopy` -> `<name>.audio.m4a`).
2. Checking `isTrackAlreadyComplete()` before launching each worker (`file exists && size > 0 && !<file>.ytdl exists`), so a completed video track is never touched again when resuming audio.
3. Running `ffmpeg -y -i <video> -i <audio> -c copy -movflags +faststart <final.mp4>` once both promises resolve.

---

## 5. Avoiding SharePoint `Throttle.htm` (`429` / `503`)

SharePoint Online enforces CSOM/REST request throttling per user and **per `User-Agent` category**:
- Automated/embedded User-Agents containing `Electron/...` or `HeadlessChrome/...` are placed into a stricter bucket and get redirected to `/_layouts/15/Throttle.htm` (`503 Service Unavailable`) after ~5,000 rapid `_api_cached` segment fetches.
- Overly aggressive concurrency (e.g., `-N 64` per track) can also trigger short burst 503s.

`download-streams.js` automatically replaces `Electron` / `HeadlessChrome` User-Agents with a standard desktop Edge User-Agent and defaults to `-N 20` per track (`40` concurrent connections across video + audio), with automatic fallback to `format=hls`.

---

## 6. Full Speaker-Attributed Transcripts via SharePoint v2.1 API

In the Stream web UI:
1. The transcript panel uses a **virtualized list**, so scraping the DOM only captures the ~8 lines currently scrolled into view.
2. View-only permissions disable the UI **Download** button on the transcript panel.

However, using the `siteBaseUrl`, `driveId`, and `itemId` extracted from `docid`, an authenticated browser page can query:

1. `GET {siteBaseUrl}/_api/v2.1/drives/{driveId}/items/{itemId}/media/transcripts` -> returns `transcriptId`
2. `GET {siteBaseUrl}/_api/v2.1/drives/{driveId}/items/{itemId}/media/transcripts/{transcriptId}/streamContent?format=json`

That endpoint returns the complete `http://stream.office.com/schemas/transcript.json` payload containing every `entries[]` item with `speakerDisplayName`, `startOffset`, `endOffset`, and `text`, which `format-transcript.js` converts into both speaker-tagged `.vtt` subtitles and clean `.txt` transcripts.
