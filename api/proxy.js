import { Readable } from 'node:stream';

const FORWARD_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'cache-control',
  'etag',
  'last-modified',
];

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS, POST');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Range, Accept-Ranges'
  );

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
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  // യൂസർ വീഡിയോ ഫോർവേഡ് ചെയ്യുമ്പോഴോ പേജ് മാറ്റുമ്പോഴോ കണക്ഷൻ കട്ട് ചെയ്താൽ അപ്‌സ്ട്രീം നിർത്തുക
  const onClose = () => {
    clearTimeout(timeoutId);
    controller.abort();
  };
  req.on('close', onClose);

  try {
    const upstreamHeaders = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Referer: `${parsedUrl.origin}/`,
    };

    // ഫോർവേഡ് (seek) ചെയ്യുമ്പോൾ പ്ലെയർ അയക്കുന്ന Range ഹെഡർ കൈമാറുക
    if (req.headers?.range) {
      upstreamHeaders.Range = req.headers.range;
    }

    const method = ['GET', 'HEAD', 'POST'].includes(req.method) ? req.method : 'GET';
    const fetchOptions = {
      method,
      signal: controller.signal,
      headers: upstreamHeaders,
    };

    if (method === 'POST' && req.body) {
      fetchOptions.body =
        typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    }

    const response = await fetch(parsedUrl.toString(), fetchOptions);
    clearTimeout(timeoutId);

    for (const headerName of FORWARD_RESPONSE_HEADERS) {
      const val = response.headers.get(headerName);
      if (val) {
        res.setHeader(headerName, val);
      }
    }

    // സോഴ്സ് സെർവർ accept-ranges തന്നില്ലെങ്കിലും 206 വരുമ്പോൾ bytes എന്ന് സൂചിപ്പിക്കുക
    if (!response.headers.get('accept-ranges') && response.status === 206) {
      res.setHeader('Accept-Ranges', 'bytes');
    }

    res.status(response.status);

    if (method === 'HEAD' || !response.body) {
      req.off('close', onClose);
      return res.end();
    }

    const nodeStream = Readable.fromWeb(response.body);

    nodeStream.on('error', (streamErr) => {
      clearTimeout(timeoutId);
      req.off('close', onClose);
      if (!res.headersSent) {
        res.status(502).json({ error: 'Stream error', details: streamErr.message });
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    res.on('close', () => {
      clearTimeout(timeoutId);
      controller.abort();
      nodeStream.destroy();
    });

    nodeStream.pipe(res);
  } catch (err) {
    clearTimeout(timeoutId);
    req.off('close', onClose);

    if (req.closed || res.writableEnded) {
      return;
    }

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
