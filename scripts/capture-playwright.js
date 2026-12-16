#!/usr/bin/env node
/**
 * capture-playwright.js
 *
 * Standalone interactive capture + download runner using Playwright.
 * Opens a persistent Microsoft Edge / Chromium window so you sign into Microsoft 365
 * once, captures `videomanifest` + `x-spopactoken` + speaker-attributed transcripts
 * for one or more SharePoint `stream.aspx` video URLs, and optionally launches
 * `download-streams.js` automatically.
 *
 * Prerequisite: `npm install playwright`
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawnSync } = require('child_process');
const { captureStreamManifest, fetchSharePointTranscript } = require('./browser-snippet');
const { writeFormattedOutputs } = require('./format-transcript');

function parseCli(argv) {
  const opts = {
    urls: [],
    outputDir: path.resolve(process.cwd(), 'downloads'),
    profileDir: path.resolve(process.cwd(), '.browser-profile'),
    download: true,
    concurrency: 20
  };

  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' || a === '-u') opts.urls.push(argv[++i]);
    else if (a === '--output-dir' || a === '-o') opts.outputDir = path.resolve(argv[++i]);
    else if (a === '--no-download') opts.download = false;
    else if (a === '-N' || a === '--concurrency') opts.concurrency = parseInt(argv[++i], 10) || 20;
    else if (a.startsWith('http')) opts.urls.push(a);
  }
  return opts;
}

function deriveRecordingName(streamUrl, index) {
  try {
    const u = new URL(streamUrl);
    const idParam = u.searchParams.get('id');
    if (idParam) {
      const base = path.posix.basename(decodeURIComponent(idParam));
      if (base) return base.endsWith('.mp4') ? base : `${base}.mp4`;
    }
  } catch {
    // ignore
  }
  return `recording-${index + 1}.mp4`;
}

function askEnter(promptText) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(promptText, () => { rl.close(); resolve(); }));
}

async function main() {
  const opts = parseCli(process.argv);
  if (opts.urls.length === 0) {
    console.log('Usage: node scripts/capture-playwright.js <stream.aspx URL> [<stream.aspx URL> ...] [-o ./downloads]');
    process.exit(1);
  }

  let playwright;
  try {
    playwright = require('playwright');
  } catch {
    console.error('Playwright is not installed. Run `npm install playwright` first.');
    process.exit(1);
  }

  fs.mkdirSync(opts.outputDir, { recursive: true });
  const context = await playwright.chromium.launchPersistentContext(opts.profileDir, {
    channel: 'msedge',
    headless: false
  });

  try {
    const page = context.pages()[0] || (await context.newPage());
    await page.goto(opts.urls[0], { waitUntil: 'domcontentloaded' });

    if (/login\.microsoftonline\.com/i.test(page.url())) {
      console.log('\nComplete Microsoft 365 sign-in in the opened browser window.');
      await askEnter('Press ENTER here once the SharePoint / Stream page has loaded... ');
    }

    const capturedItems = [];
    for (let i = 0; i < opts.urls.length; i++) {
      const url = opts.urls[i];
      const name = deriveRecordingName(url, i);
      console.log(`\nCapturing manifest for [${i + 1}/${opts.urls.length}]: ${name}`);
      const item = await captureStreamManifest(page, url, name);
      capturedItems.push(item);

      const tr = await fetchSharePointTranscript(page, item);
      if (tr && tr.content) {
        const res = writeFormattedOutputs(name, opts.outputDir, tr.content);
        console.log(`Saved transcript (${res.entryCount} entries): ${res.txtPath}`);
      } else {
        console.log('No transcript found for this recording.');
      }
    }

    const captureFile = path.join(opts.outputDir, 'recordings.capture.json');
    fs.writeFileSync(captureFile, JSON.stringify({ results: capturedItems }, null, 2), 'utf8');

    if (opts.download) {
      const dlScript = path.join(__dirname, 'download-streams.js');
      const status = spawnSync(
        process.execPath,
        [dlScript, '--input', captureFile, '--output-dir', opts.outputDir, '-N', String(opts.concurrency)],
        { stdio: 'inherit' }
      ).status;
      fs.rmSync(captureFile, { force: true });
      process.exit(status || 0);
    } else {
      console.log(`Capture saved to: ${captureFile}`);
    }
  } finally {
    await context.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
