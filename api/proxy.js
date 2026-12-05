import { Readable } from 'node:stream';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS, POST');
  res.setHeader('Access-Control-Allow-Headers', '*');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const targetUrl = req.query?.url;
  if (!targetUrl) {
    return res.status(400).json({ error: 'URL parameter is missing' });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(targetUrl);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return res.status(400).json({ error: 'Invalid protocol' });
    }
  } catch {
    return res.status(400).json({ error: 'Invalid URL' });
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(parsedUrl.toString(), {
      method: req.method === 'POST' ? 'POST' : 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Referer: `${parsedUrl.origin}/`,
      },
    });

    clearTimeout(timeoutId);

    const contentType = response.headers.get('content-type');
    if (contentType) {
      res.setHeader('Content-Type', contentType);
    }

    const cacheControl = response.headers.get('cache-control');
    if (cacheControl) {
      res.setHeader('Cache-Control', cacheControl);
    }

    res.status(response.status);

    if (!response.body) {
      return res.end();
    }

    const nodeStream = Readable.fromWeb(response.body);

    nodeStream.on('error', (streamErr) => {
      if (!res.headersSent) {
        res.status(502).json({ error: 'Stream error', details: streamErr.message });
      } else {
        res.end();
      }
    });

    nodeStream.pipe(res);
  } catch (err) {
    clearTimeout(timeoutId);
    const isTimeout = err?.name === 'AbortError';

    if (!res.headersSent) {
      return res.status(isTimeout ? 504 : 500).json({
        error: isTimeout ? 'Upstream timeout' : 'Proxy failed',
        details: err?.message || 'Unknown error',
      });
    }
    res.end();
  }
}
