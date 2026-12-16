#!/usr/bin/env node
/**
 * format-transcript.js
 *
 * Converts SharePoint / Microsoft Stream transcripts (`streamContent?format=json`
 * or raw `.vtt` payloads) into:
 *   1. Speaker-tagged WebVTT (`.vtt` with `<v Speaker Name>...</v>`) for media players
 *   2. Clean, grouped speaker-attributed `.txt` transcripts for reading & LLM summarization
 */

const fs = require('fs');
const path = require('path');

function formatFromStreamJson(jsonPayload) {
  const parsed = typeof jsonPayload === 'string' ? JSON.parse(jsonPayload) : jsonPayload;
  const entries = parsed.entries || [];
  const txtLines = [];
  const vttBlocks = ['WEBVTT', ''];
  let lastSpeaker = null;

  for (const entry of entries) {
    const speaker = (entry.speakerDisplayName || 'Speaker').trim();
    const startClean = (entry.startOffset || '00:00:00').replace(/\.\d+$/, '');
    const startVtt = normalizeVttTimestamp(entry.startOffset || '00:00:00.000');
    const endVtt = normalizeVttTimestamp(entry.endOffset || entry.startOffset || '00:00:00.000');
    const text = (entry.text || '').trim();
    if (!text) continue;

    if (speaker !== lastSpeaker) {
      txtLines.push(`\n[${startClean}] ${speaker}:`);
      lastSpeaker = speaker;
    }
    txtLines.push(`  ${text}`);

    vttBlocks.push(`${entry.id || startVtt}\n${startVtt} --> ${endVtt}\n<v ${speaker}>${text}</v>\n`);
  }

  return {
    entryCount: entries.length,
    txt: `${txtLines.join('\n').trim()}\n`,
    vtt: vttBlocks.join('\n')
  };
}

function formatFromRawVtt(vttContent) {
  const blocks = vttContent.replace(/\r\n/g, '\n').split(/\n\n+/).slice(1);
  const txtLines = [];
  let lastSpeaker = null;
  let count = 0;

  for (const block of blocks) {
    const parts = block.trim().split('\n');
    const timeIdx = parts.findIndex((p) => p.includes('-->'));
    if (timeIdx === -1) continue;
    count++;
    const startClean = parts[timeIdx].split('-->')[0].trim().replace(/\.\d+$/, '');
    const rawText = parts.slice(timeIdx + 1).join(' ').trim();
    const voiceMatch = rawText.match(/^<v\s+([^>]+)>([\s\S]*?)(?:<\/v>)?$/i);

    if (voiceMatch) {
      const speaker = voiceMatch[1].trim();
      const spoken = voiceMatch[2].trim();
      if (speaker !== lastSpeaker) {
        txtLines.push(`\n[${startClean}] ${speaker}:`);
        lastSpeaker = speaker;
      }
      txtLines.push(`  ${spoken}`);
    } else if (rawText) {
      txtLines.push(`[${startClean}] ${rawText}`);
      lastSpeaker = null;
    }
  }

  return {
    entryCount: count,
    txt: `${txtLines.join('\n').trim()}\n`,
    vtt: vttContent
  };
}

function normalizeVttTimestamp(ts) {
  const m = String(ts).match(/^(\d{2}:\d{2}:\d{2})(?:\.(\d+))?/);
  if (!m) return '00:00:00.000';
  const ms = (m[2] || '000').slice(0, 3).padEnd(3, '0');
  return `${m[1]}.${ms}`;
}

function writeFormattedOutputs(baseName, outputDir, payloadString) {
  fs.mkdirSync(outputDir, { recursive: true });
  const stem = baseName.replace(/\.(mp4|json|vtt)$/i, '');
  const trimmed = payloadString.trim();
  const formatted = trimmed.startsWith('{')
    ? formatFromStreamJson(trimmed)
    : formatFromRawVtt(trimmed);

  const vttPath = path.join(outputDir, `${stem}.vtt`);
  const txtPath = path.join(outputDir, `${stem} - Transcript.txt`);
  fs.writeFileSync(vttPath, formatted.vtt, 'utf8');
  fs.writeFileSync(txtPath, formatted.txt, 'utf8');

  return { vttPath, txtPath, entryCount: formatted.entryCount };
}

if (require.main === module) {
  const inputPath = process.argv[2];
  const outputDir = process.argv[3] ? path.resolve(process.argv[3]) : path.dirname(path.resolve(inputPath || '.'));

  if (!inputPath || inputPath === '--help' || inputPath === '-h') {
    console.log('Usage: node scripts/format-transcript.js <transcript.json|transcript.vtt> [outputDir]');
    process.exit(inputPath ? 0 : 1);
  }

  const raw = fs.readFileSync(path.resolve(inputPath), 'utf8');
  const res = writeFormattedOutputs(path.basename(inputPath), outputDir, raw);
  console.log(`Processed ${res.entryCount} entries:\n  VTT: ${res.vttPath}\n  TXT: ${res.txtPath}`);
}

module.exports = { formatFromStreamJson, formatFromRawVtt, writeFormattedOutputs };
