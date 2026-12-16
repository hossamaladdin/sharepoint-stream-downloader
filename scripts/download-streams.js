#!/usr/bin/env node
/**
 * download-streams.js
 *
 * High-speed parallel SharePoint / Microsoft Stream (Clipchamp) downloader.
 *
 * Key techniques:
 * 1. Strips `useScf` and `altManifestMetadata` from `videomanifest` URLs so
 *    SharePoint serves clean, unencrypted `vcopy` (H.264) + `audcopy` (AAC) DASH streams
 *    instead of ClearKey/SCF-protected manifests that fail in yt-dlp.
 * 2. Authenticates requests using the captured `x-spopactoken` header + `Referer`.
 * 3. Uses a standard Chromium/Edge User-Agent to prevent SharePoint Online CSOM/REST
 *    throttling (`_layouts/15/Throttle.htm` HTTP 429/503) triggered by Electron/Headless UAs.
 * 4. Downloads video (`vcopy`) and audio (`audcopy`) tracks IN PARALLEL into dedicated
 *    per-track files (`.video.mp4` and `.audio.m4a`) so resuming never appends video
 *    fragments onto an already-completed video track, then losslessly muxes with
 *    `ffmpeg -c copy -movflags +faststart`.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const DEFAULT_EDGE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';

const SAFE_MANIFEST_PARAMS = [
  'provider',
  'farmid',
  'inputFormat',
  'cs',
  'docid',
  'cTag',
  'action',
  'part',
  'eatqsp'
];

function parseArgs(argv) {
  const opts = {
    input: null,
    manifestUrl: null,
    pacToken: null,
    referer: null,
    outputDir: path.resolve(process.cwd(), 'downloads'),
    name: 'recording.mp4',
    concurrency: 20,
    ytdlpPath: null,
    ffmpegPath: null
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    switch (arg) {
      case '--input':
      case '-i':
        opts.input = next();
        break;
      case '--manifest-url':
      case '-m':
        opts.manifestUrl = next();
        break;
      case '--pac-token':
      case '-t':
        opts.pacToken = next();
        break;
      case '--referer':
      case '-r':
        opts.referer = next();
        break;
      case '--output-dir':
      case '-o':
        opts.outputDir = path.resolve(next());
        break;
      case '--name':
      case '-n':
        opts.name = next();
        break;
      case '--concurrency':
      case '-N':
        opts.concurrency = Math.max(1, Math.min(32, parseInt(next(), 10) || 20));
        break;
      case '--ytdlp':
        opts.ytdlpPath = next();
        break;
      case '--ffmpeg':
        opts.ffmpegPath = next();
        break;
      case '--help':
      case '-h':
        printHelp();
        process.exit(0);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`
Usage:
  node scripts/download-streams.js --input capture.json [--output-dir ./downloads] [-N 20]
  node scripts/download-streams.js --manifest-url "<url>" --pac-token "<token>" --name "meeting.mp4"

Options:
  -i, --input <file>         JSON file containing [{ name, manifestUrl, pacToken, referer }]
  -m, --manifest-url <url>   Single SharePoint svc.ms videomanifest URL
  -t, --pac-token <token>    x-spopactoken request header value
  -r, --referer <url>        SharePoint origin referer (inferred from docid if omitted)
  -o, --output-dir <dir>     Destination folder (default: ./downloads)
  -n, --name <filename>      Output MP4 filename when using --manifest-url
  -N, --concurrency <1..32>  Parallel fragments per track (default: 20; 40 total across video+audio)
      --ytdlp <path>         Explicit path to yt-dlp binary
      --ffmpeg <path>        Explicit path to ffmpeg binary
`);
}

function findBinary(exeBaseName, explicitPath) {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  const isWin = process.platform === 'win32';
  const exeName = isWin && !exeBaseName.endsWith('.exe') ? `${exeBaseName}.exe` : exeBaseName;

  const whichCmd = isWin ? 'where.exe' : 'which';
  const probe = spawnSync(whichCmd, [exeName], { encoding: 'utf8' });
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0];
  }

  if (isWin && process.env.LOCALAPPDATA) {
    const wingetRoot = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    if (fs.existsSync(wingetRoot)) {
      const found = walkFind(wingetRoot, exeName);
      if (found) return found;
    }
  }
  throw new Error(
    `Could not find ${exeName}. Run ./scripts/install-deps.ps1 (Windows) or install yt-dlp and ffmpeg.`
  );
}

function walkFind(dir, targetFile) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = walkFind(full, targetFile);
      if (nested) return nested;
    } else if (entry.name.toLowerCase() === targetFile.toLowerCase()) {
      return full;
    }
  }
  return null;
}

/**
 * Strips `useScf` and `altManifestMetadata` so SharePoint returns unencrypted `vcopy` + `audcopy`.
 */
function buildCleanManifestUrl(rawManifestUrl, format = 'dash') {
  const src = new URL(rawManifestUrl);
  const clean = new URL(`${src.origin}${src.pathname}`);
  for (const key of SAFE_MANIFEST_PARAMS) {
    if (src.searchParams.has(key)) {
      clean.searchParams.set(key, src.searchParams.get(key));
    }
  }
  if (!clean.searchParams.has('action')) clean.searchParams.set('action', 'Access');
  if (!clean.searchParams.has('part')) clean.searchParams.set('part', 'index');
  clean.searchParams.set('format', format);
  return clean.toString();
}

function inferReferer(rawManifestUrl, explicitReferer) {
  if (explicitReferer) return explicitReferer;
  try {
    const src = new URL(rawManifestUrl);
    const docid = src.searchParams.get('docid');
    if (docid) {
      const docUrl = new URL(docid);
      return `${docUrl.origin}/`;
    }
  } catch {
    // ignore
  }
  return 'https://office.com/';
}

function sanitizeUserAgent(ua) {
  if (!ua || /Electron|HeadlessChrome/i.test(ua)) {
    return DEFAULT_EDGE_UA;
  }
  return ua;
}

function runSpawn(cmd, args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderrTail = '';

    child.stdout.on('data', (chunk) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) console.log(`[${label}] ${line}`);
      }
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrTail = (stderrTail + text).slice(-2000);
      for (const line of text.split(/\r?\n/)) {
        if (line.trim() && !line.includes('Falling back on generic information extractor')) {
          console.error(`[${label}] ${line}`);
        }
      }
    });

    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} exited with code ${code}: ${stderrTail.trim()}`));
    });
  });
}

function isTrackAlreadyComplete(filePath) {
  return fs.existsSync(filePath) && fs.statSync(filePath).size > 0 && !fs.existsSync(`${filePath}.ytdl`);
}

async function downloadTrack({ ytdlp, manifestUrl, formatSelector, outFile, pacToken, referer, userAgent, concurrency, label }) {
  if (isTrackAlreadyComplete(outFile)) {
    console.log(`[${label}] Skipping — completed track file already exists: ${path.basename(outFile)}`);
    return;
  }

  const args = [
    '-f', formatSelector,
    '-N', String(concurrency),
    '--continue',
    '--no-part',
    '--newline',
    '--progress-delta', '4',
    '--retries', '10',
    '--fragment-retries', '10',
    '--add-header', `Referer:${referer}`,
    '--user-agent', userAgent,
    '-o', outFile,
    manifestUrl
  ];

  if (pacToken) {
    args.unshift('--add-header', `x-spopactoken:${pacToken}`);
  }

  await runSpawn(ytdlp, args, label);
}

async function downloadSingleRecording(item, tools, opts) {
  const safeFileName = item.name.endsWith('.mp4') ? item.name : `${item.name}.mp4`;
  const finalPath = path.join(opts.outputDir, safeFileName);
  const stem = safeFileName.replace(/\.mp4$/i, '');
  const videoTempPath = path.join(opts.outputDir, `${stem}.video.mp4`);
  const audioTempPath = path.join(opts.outputDir, `${stem}.audio.m4a`);

  const referer = inferReferer(item.manifestUrl, item.referer || opts.referer);
  const userAgent = sanitizeUserAgent(item.userAgent);
  const dashUrl = buildCleanManifestUrl(item.manifestUrl, 'dash');

  console.log(`\n============================================================`);
  console.log(`Downloading: ${safeFileName}`);
  console.log(`Referer:     ${referer}`);
  console.log(`Concurrency: ${opts.concurrency} fragments/track (parallel video + audio)`);
  console.log(`============================================================`);

  try {
    await Promise.all([
      downloadTrack({
        ytdlp: tools.ytdlp,
        manifestUrl: dashUrl,
        formatSelector: 'vcopy/bestvideo',
        outFile: videoTempPath,
        pacToken: item.pacToken,
        referer,
        userAgent,
        concurrency: opts.concurrency,
        label: 'VIDEO'
      }),
      downloadTrack({
        ytdlp: tools.ytdlp,
        manifestUrl: dashUrl,
        formatSelector: 'audcopy/bestaudio',
        outFile: audioTempPath,
        pacToken: item.pacToken,
        referer,
        userAgent,
        concurrency: opts.concurrency,
        label: 'AUDIO'
      })
    ]);

    console.log(`[MUX] Losslessly remuxing video + audio with +faststart -> ${safeFileName}`);
    await runSpawn(
      tools.ffmpeg,
      ['-y', '-i', videoTempPath, '-i', audioTempPath, '-c', 'copy', '-movflags', '+faststart', finalPath],
      'MUX'
    );

    fs.rmSync(videoTempPath, { force: true });
    fs.rmSync(audioTempPath, { force: true });
    console.log(`[DONE] Saved ${finalPath} (${(fs.statSync(finalPath).size / (1024 * 1024)).toFixed(2)} MiB)`);
  } catch (dashErr) {
    console.warn(`[WARN] Clean DASH failed (${dashErr.message}). Falling back to clean HLS stream...`);
    const hlsUrl = buildCleanManifestUrl(item.manifestUrl, 'hls');
    const hlsArgs = [
      '-f', 'primary-0+group_audio_non_cdn-OriginalAudio/bestvideo+bestaudio/best',
      '--merge-output-format', 'mp4',
      '--ffmpeg-location', path.dirname(tools.ffmpeg),
      '-N', String(opts.concurrency),
      '--newline',
      '--progress-delta', '4',
      '--add-header', `Referer:${referer}`,
      '--user-agent', userAgent,
      '-o', finalPath,
      hlsUrl
    ];
    if (item.pacToken) {
      hlsArgs.unshift('--add-header', `x-spopactoken:${item.pacToken}`);
    }
    await runSpawn(tools.ytdlp, hlsArgs, 'HLS-FALLBACK');
    console.log(`[DONE] Saved via HLS fallback: ${finalPath}`);
  }
}

async function main() {
  const opts = parseArgs(process.argv);
  let items = [];

  if (opts.input) {
    const parsed = JSON.parse(fs.readFileSync(path.resolve(opts.input), 'utf8'));
    items = Array.isArray(parsed) ? parsed : parsed.results || parsed.items || [];
  } else if (opts.manifestUrl) {
    items = [{ name: opts.name, manifestUrl: opts.manifestUrl, pacToken: opts.pacToken, referer: opts.referer }];
  } else {
    printHelp();
    process.exit(1);
  }

  if (items.length === 0) {
    throw new Error('No stream items found to download.');
  }

  fs.mkdirSync(opts.outputDir, { recursive: true });
  const tools = {
    ytdlp: findBinary('yt-dlp', opts.ytdlpPath),
    ffmpeg: findBinary('ffmpeg', opts.ffmpegPath)
  };

  for (const item of items) {
    await downloadSingleRecording(item, tools, opts);
  }
}

main().catch((err) => {
  console.error(`\n[ERROR] ${err.message}`);
  process.exit(1);
});
