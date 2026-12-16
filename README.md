# SharePoint & Microsoft Stream Video + Transcript Downloader

A **GitHub Copilot Skill** and standalone **Node.js + PowerShell toolkit** for archiving authenticated **SharePoint Online / OneDrive / Microsoft Stream (Clipchamp)** videos and **speaker-attributed transcripts** (`.mp4`, `.vtt`, and `.txt`) — including expiring or view-only Microsoft Teams meeting recordings.

---

## Why This Exists

Microsoft Teams and SharePoint Stream recordings often expire automatically (e.g., after 60 days), and attendee links frequently hide the **Download** button for both the video (`download.aspx` -> *Access Denied*) and the meeting transcript.

Even when you inspect the browser player, naive `yt-dlp` commands fail with:
- `HTTP Error 401: Unauthorized` (missing SharePoint `x-spopactoken` header)
- `ERROR: This video is DRM protected` (triggered by `useScf=true` + `altManifestMetadata` in the player's DASH URL)
- `HTTP Error 429 / 503 (Throttle.htm)` on multi-hour recordings (~2,400+ segments) when using Electron/Headless User-Agents or uncalibrated concurrency
- Very slow sequential audio downloads or corrupted files if `yt-dlp --no-part --continue` resumes across combined DASH tracks

This repository solves all of those issues out of the box.

---

## Key Features

- **Lossless Zero-Transcode Downloads (`vcopy` + `audcopy`)** — Strips SCF/ClearKey query flags from `videomanifest` so SharePoint serves the original `1920x1080` H.264 video and AAC audio streams directly, with automatic `format=hls` fallback.
- **True Parallel Video + Audio Pipeline** — Downloads video (`.video.mp4`) and audio (`.audio.m4a`) **simultaneously** in isolated processes (`-N 20` fragments each = `40` concurrent workers), cutting multi-hour recording download times dramatically while keeping resume state 100% safe.
- **SharePoint `Throttle.htm` Mitigation** — Automatically normalizes Electron/Headless `User-Agent` headers to standard Chromium/Edge and tunes per-track fragment concurrency so 4-hour (`4,800`-chunk) recordings don't trip SharePoint's rate limiter.
- **Full Speaker-Attributed Transcripts** — Queries SharePoint's `_api/v2.1/.../media/transcripts/.../streamContent?format=json` API directly in the authenticated browser context (bypassing virtualized DOM lists) to generate:
  - **`.vtt`** captions with `<v Speaker Name>...</v>` tags for VLC / Windows Media Player
  - **`.txt`** clean, speaker-grouped `[HH:MM:SS] Speaker Name:` transcripts ready for notes or LLMs
- **Transcript-Aware Audio Verification** — `verify-media.ps1` uses `ffprobe` + `ffmpeg volumedetect` at actual spoken timestamps from the `.vtt` file (avoiding false "no audio" alarms on muted stretches in 4-hour split Teams recordings).

---

## Architecture

```mermaid
flowchart LR
    A[Authenticated Browser Session<br/>Edge / Playwright / VS Code Browser] -->|Intercept request| B[videomanifest URL +<br/>x-spopactoken Header]
    A -->|SharePoint v2.1 API| C[streamContent?format=json]
    B --> D[download-streams.js<br/>Strip useScf & altManifestMetadata]
    D -->|Worker 1: -f vcopy -N 20| E[.video.mp4]
    D -->|Worker 2: -f audcopy -N 20| F[.audio.m4a]
    E & F -->|ffmpeg -c copy +faststart| G[Final Recording.mp4]
    C --> H[format-transcript.js]
    H --> I[Speaker-Tagged .vtt +<br/>Readable Transcript.txt]
```

---

## Quick Start

### 1. Install Dependencies (`yt-dlp` + `ffmpeg`)

**Windows (PowerShell + `winget`):**

```powershell
pwsh -NoProfile -File .\scripts\install-deps.ps1
```

**macOS / Linux:**

```bash
brew install yt-dlp ffmpeg   # macOS
# or: sudo apt install ffmpeg && pipx install yt-dlp
```

---

### 2A. Use as a GitHub Copilot Skill (VS Code / Copilot CLI)

Clone this repository into your personal or project Copilot skills folder:

```powershell
# Personal global skill (available across all workspaces)
git clone https://github.com/hossamaladdin/sharepoint-stream-downloader.git "$env:USERPROFILE\.copilot\skills\sharepoint-stream-downloader"

# Or workspace-scoped skill
git clone https://github.com/hossamaladdin/sharepoint-stream-downloader.git ".github\skills\sharepoint-stream-downloader"
```

Then simply ask Copilot:
> *"Download the recordings and transcripts from `<your SharePoint Recordings or Stream URL>` into `~/Downloads/Recordings`"*

Copilot will load [`SKILL.md`](./SKILL.md), let you sign in once in the browser, capture the manifests & speaker transcripts, download and mux all videos in parallel, and verify the output files.

---

### 2B. Standalone CLI Usage (Playwright Interactive Capture)

Install Playwright (`npm install playwright`) and pass one or more SharePoint `stream.aspx` URLs:

```powershell
node .\scripts\capture-playwright.js `
  "https://<tenant>-my.sharepoint.com/personal/<user>/_layouts/15/stream.aspx?id=..." `
  -o ".\downloads"
```

A persistent Edge window opens — sign into Microsoft 365 once, press `Enter`, and the script captures the manifests + transcripts and downloads the `.mp4` files automatically.

---

### 2C. Direct Download from a Captured Manifest + Token

If you already have a `videomanifest` URL and `x-spopactoken` header (or a JSON batch file):

```powershell
# Single recording
node .\scripts\download-streams.js `
  --manifest-url "https://<region>-mediap.svc.ms/transform/videomanifest?..." `
  --pac-token "<x-spopactoken>" `
  --name "Architecture-Review.mp4" `
  --output-dir ".\downloads" `
  -N 20

# Batch JSON file
node .\scripts\download-streams.js --input .\capture.json --output-dir ".\downloads" -N 20
```

Format a saved SharePoint JSON or VTT transcript anytime:

```powershell
node .\scripts\format-transcript.js .\raw-transcript.json .\downloads
```

Verify a downloaded `.mp4` (streams, duration, and peak dB at spoken timestamps):

```powershell
pwsh -NoProfile -File .\scripts\verify-media.ps1 -Mp4Path ".\downloads\Architecture-Review.mp4"
```

---

## Repository Structure

| Path | Purpose |
| --- | --- |
| [`SKILL.md`](./SKILL.md) | Copilot Agent Skill instructions, security guardrails, and end-to-end workflow |
| [`scripts/download-streams.js`](./scripts/download-streams.js) | Parallel `vcopy` + `audcopy` downloader, SCF stripper, UA sanitizer, HLS fallback, and `+faststart` muxer |
| [`scripts/format-transcript.js`](./scripts/format-transcript.js) | Converts SharePoint Stream JSON / VTT into `<v Speaker>` `.vtt` + grouped `.txt` |
| [`scripts/browser-snippet.js`](./scripts/browser-snippet.js) | Reusable Playwright `page` helpers for AI browser tools (`captureStreamManifest`, `fetchSharePointTranscript`) |
| [`scripts/capture-playwright.js`](./scripts/capture-playwright.js) | Standalone interactive Playwright CLI runner with persistent Edge auth profile |
| [`scripts/install-deps.ps1`](./scripts/install-deps.ps1) | Locates or installs `yt-dlp` and `ffmpeg` on Windows via `winget` |
| [`scripts/verify-media.ps1`](./scripts/verify-media.ps1) | `ffprobe` + transcript-guided `ffmpeg volumedetect` verification |
| [`docs/HOW-IT-WORKS.md`](./docs/HOW-IT-WORKS.md) | Technical deep dive into SharePoint Stream manifests, tokens, and rate-limiting |
| [`docs/TROUBLESHOOTING.md`](./docs/TROUBLESHOOTING.md) | Fixes for `401`, `DRM protected`, `Throttle.htm` (`429`/`503`), `500`, and 4-hour Teams splits |

---

## Responsible Use

This toolkit only accesses media and transcripts that your own Microsoft 365 account is already authorized to view, and never extracts browser cookies or stored credentials. Always follow your organization's data-handling and retention policies when archiving internal recordings.

## License

[MIT](./LICENSE)
