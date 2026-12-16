/**
 * browser-snippet.js
 *
 * Reusable Playwright `page` helpers for AI agents (VS Code Browser / Playwright MCP)
 * to capture SharePoint / Microsoft Stream `videomanifest` URLs, `x-spopactoken` headers,
 * and complete speaker-attributed JSON transcripts.
 */

/**
 * Navigates an authenticated Playwright `page` to a SharePoint `stream.aspx` video URL
 * and captures its `videomanifest` URL, `x-spopactoken`, and SharePoint Drive/Item IDs.
 *
 * @param {import('playwright').Page} page
 * @param {string} streamPageUrl - Full `.../_layouts/15/stream.aspx?id=...` URL
 * @param {string} [displayName] - Desired `.mp4` filename
 */
async function captureStreamManifest(page, streamPageUrl, displayName = 'recording.mp4') {
  let captured = null;

  const onRequest = (req) => {
    const url = req.url();
    if (!captured && url.includes('videomanifest') && req.headers()['x-spopactoken']) {
      const headers = req.headers();
      let siteBaseUrl = null;
      let driveId = null;
      let itemId = null;

      try {
        const docid = new URL(url).searchParams.get('docid');
        if (docid) {
          const m = docid.match(/^(https:\/\/[^/]+(?:\/(?:personal|sites)\/[^/]+)?)\/_api\/v2\.\d\/drives\/([^/]+)\/items\/([^?]+)/i);
          if (m) {
            siteBaseUrl = m[1];
            driveId = m[2];
            itemId = m[3];
          }
        }
      } catch {
        // ignore URL parse issues
      }

      captured = {
        name: displayName,
        manifestUrl: url,
        pacToken: headers['x-spopactoken'],
        referer: headers['referer'] || (siteBaseUrl ? `${ new URL(siteBaseUrl).origin }/` : null),
        userAgent: headers['user-agent'] || null,
        siteBaseUrl,
        driveId,
        itemId
      };
    }
  };

  page.on('request', onRequest);
  try {
    await page.goto(streamPageUrl, { waitUntil: 'domcontentloaded' });
    const deadline = Date.now() + 18000;
    while (Date.now() < deadline && !captured) {
      await page.waitForTimeout(300);
    }
  } finally {
    page.off('request', onRequest);
  }

  if (!captured) {
    throw new Error(`Timed out waiting for videomanifest request on ${streamPageUrl}`);
  }
  return captured;
}

/**
 * Fetches the full speaker-attributed JSON transcript (or VTT fallback) directly from
 * SharePoint's v2.1 media API inside the authenticated browser context, even when
 * the UI's Download Transcript button is disabled for view-only attendees.
 *
 * @param {import('playwright').Page} page
 * @param {{ siteBaseUrl: string, driveId: string, itemId: string }} ids
 */
async function fetchSharePointTranscript(page, { siteBaseUrl, driveId, itemId }) {
  if (!siteBaseUrl || !driveId || !itemId) return null;

  return await page.evaluate(
    async ({ siteBaseUrl, driveId, itemId }) => {
      const apiBase = `${siteBaseUrl}/_api/v2.1/drives/${driveId}/items/${itemId}/media/transcripts`;
      const listRes = await fetch(apiBase, {
        headers: { Accept: 'application/json' },
        credentials: 'include'
      });
      if (!listRes.ok) return null;

      const listJson = await listRes.json();
      const first = (listJson.value || [])[0];
      if (!first) return null;

      const jsonRes = await fetch(
        `${apiBase}/${encodeURIComponent(first.id)}/streamContent?format=json`,
        { credentials: 'include' }
      );
      if (jsonRes.ok) {
        return { format: 'json', content: await jsonRes.text() };
      }

      const vttRes = await fetch(
        `${apiBase}/${encodeURIComponent(first.id)}/streamContent?isTranscript=true`,
        { credentials: 'include' }
      );
      if (vttRes.ok) {
        return { format: 'vtt', content: await vttRes.text() };
      }
      return null;
    },
    { siteBaseUrl, driveId, itemId }
  );
}

module.exports = { captureStreamManifest, fetchSharePointTranscript };
