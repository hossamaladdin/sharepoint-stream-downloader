---
name: sharepoint-stream-downloader
description: Download and archive authenticated SharePoint Online / Microsoft Stream (Clipchamp) videos and speaker-attributed meeting transcripts (.mp4, .vtt, .txt), including view-only Microsoft Teams recordings.
---

# SharePoint & Microsoft Stream Video + Transcript Downloader

Use this skill when the user asks to download, save, or archive videos and/or transcripts from **SharePoint Online**, **OneDrive for Business**, **Microsoft Stream (on SharePoint)**, or **Clipchamp** (`.../videohub.aspx`, `.../stream.aspx`, or shared `Recordings` folders).

## Core Principles & Security Rules

1. **User-Owned Authentication Only**:
   - Never inspect browser profile databases, saved passwords, cookies, or local storage to extract credentials.
   - Always let the user complete Microsoft 365 / SSO / MFA sign-in directly in the browser window, then confirm when ready.
2. **Keep Stream Tokens Out of Chat & Git**:
   - Captured `videomanifest` URLs (`docid` pre-signed parameters) and `x-spopactoken` headers are short-lived bearer tokens (~20 minutes).
   - Write capture payloads to a temporary `.capture.json` file (or let tool output offload to `$TEMP`), pass `--input` to `scripts/download-streams.js`, and **delete all temporary capture files** once downloading completes.

## Step-by-Step Workflow

### 1. Ensure `yt-dlp` and `ffmpeg` Are Installed

On Windows, run the bundled helper script to locate or install `yt-dlp` and `ffmpeg` via `winget`:

```powershell
pwsh -NoProfile -File "<skill-dir>\scripts\install-deps.ps1"
```

### 2. Inspect Target Recordings & Ask User Preferences

1. Inspect the shared folder or `stream.aspx` page to list the available `.mp4` recordings, durations, and sizes.
2. Notice Microsoft Teams **4-hour auto-split naming**:
   - `Meeting Recording.mp4` (`04:00:00`) is **Part 1** (hours `0:00–4:00`).
   - `Meeting Recording 1.mp4` is **Part 2** (overflow after hour `4:00`, which often contains long muted stretches).
3. Confirm with the user:
   - Which recording(s) to download
   - Whether to extract transcripts (`.vtt` + speaker-labeled `.txt`)
   - Destination directory (e.g., `~/Downloads/Recordings`)

### 3. Capture `videomanifest`, `x-spopactoken`, and JSON Transcripts

#### Option A: Via Integrated Playwright / VS Code Browser (`openBrowserPage` + `runPlaywrightCode`)

1. Open the SharePoint URL with `openBrowserPage`. If redirected to `login.microsoftonline.com`, pause and ask the user to finish signing in.
2. For each recording's `.../_layouts/15/stream.aspx?id=...` URL, attach a request listener **before** navigating:
   - Capture the first `svc.ms/transform/videomanifest` request containing an `x-spopactoken` header, along with `referer` and `docid` (`siteBaseUrl`, `driveId`, `itemId`).
   - Fetch the complete structured transcript inside `page.evaluate()` from:
     `{siteBaseUrl}/_api/v2.1/drives/{driveId}/items/{itemId}/media/transcripts`
     followed by `.../{transcriptId}/streamContent?format=json` (fallback: `?isTranscript=true` for raw VTT).
   - Reference implementation: [`scripts/browser-snippet.js`](./scripts/browser-snippet.js).

#### Option B: Via Standalone Playwright Script

If Playwright is installed locally (`npm install playwright`), run:

```powershell
node "<skill-dir>\scripts\capture-playwright.js" "<stream.aspx-url-1>" "<stream.aspx-url-2>" -o "<destination-dir>"
```

### 4. Format Speaker-Attributed Transcripts

Pass each captured JSON (or VTT) transcript to [`scripts/format-transcript.js`](./scripts/format-transcript.js):

```powershell
node "<skill-dir>\scripts\format-transcript.js" "<raw-transcript.json>" "<destination-dir>"
```

This writes:
- `<Recording Name>.vtt` — WebVTT captions with `<v Speaker Name>...</v>` voice tags for VLC / media players
- `<Recording Name> - Transcript.txt` — Clean `[HH:MM:SS] Speaker Name:` grouped transcript for reading and summarization

### 5. Download Video & Audio Tracks in Parallel

Run [`scripts/download-streams.js`](./scripts/download-streams.js) against your capture JSON:

```powershell
node "<skill-dir>\scripts\download-streams.js" --input "<temp-capture.json>" --output-dir "<destination-dir>" -N 20
```

Why you should always use `download-streams.js` instead of raw `yt-dlp`:
- **Clean Unencrypted DASH (`vcopy` + `audcopy`)**: Strips `useScf` and `altManifestMetadata` so SharePoint serves the lossless original H.264 video and AAC audio streams without ClearKey `<ContentProtection>` (`ERROR: This video is DRM protected`).
- **Parallel Track Isolation**: Downloads `vcopy` (`.video.mp4`) and `audcopy` (`.audio.m4a`) **simultaneously** in separate processes, preventing `yt-dlp --no-part --continue` from re-appending video fragments onto a completed video file if interrupted.
- **SharePoint Throttle Protection**: Forces a standard Edge browser `User-Agent` (avoiding `_layouts/15/Throttle.htm` `429`/`503` blocks triggered by `Electron`/`HeadlessChrome` UAs after ~5,000 segment requests) and defaults to `-N 20` per track (`40` concurrent workers total), with automatic `format=hls` fallback.
- **Faststart Remux**: Losslessly muxes with `ffmpeg -c copy -movflags +faststart`.

### 6. Verify Output & Clean Up

1. Verify stream integrity and audio levels at spoken timestamps:
   ```powershell
   pwsh -NoProfile -File "<skill-dir>\scripts\verify-media.ps1" -Mp4Path "<destination-dir>\<Recording>.mp4"
   ```
2. Delete all temporary `.capture.json`, `.ytdl`, and `*Frag*` files before finishing.

## Additional References

- Protocol & architecture details: [`docs/HOW-IT-WORKS.md`](./docs/HOW-IT-WORKS.md)
- Error recovery (`401`, `DRM protected`, `Throttle.htm`, `500`, silent segments): [`docs/TROUBLESHOOTING.md`](./docs/TROUBLESHOOTING.md)
