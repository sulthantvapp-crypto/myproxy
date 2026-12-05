import { Readable } from 'node:stream';

const REFERER_URL = 'https://einthusan.tv/movie/watch/';
const USER_AGENT =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36';
const B64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const FORWARD_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'cache-control',
  'etag',
  'last-modified',
];

function randomInt(max) {
  return Math.floor(Math.random() * max);
}

function jcEncrypt(obj) {
  const jsonStr = JSON.stringify(obj);
  const rawB64 = Buffer.from(jsonStr, 'utf8').toString('base64');
  const rand2 =
    B64_CHARS[randomInt(B64_CHARS.length)] +
    B64_CHARS[randomInt(B64_CHARS.length)];

  if (rawB64.length <= 11) {
    return rawB64 + rand2;
  }
  return rawB64.slice(0, 10) + rand2 + rawB64.slice(11) + rawB64.slice(10, 11);
}

function jcDecrypt(encStr) {
  if (!encStr) return null;
  const s = String(encStr).trim();
  if (!s) return null;

  const fixed = s.length > 12 ? s.slice(0, 10) + s.slice(-1) + s.slice(12, -1) : s;

  const tryDecode = (candidate) => {
    const pad = (-candidate.length) % 4;
    const padded = candidate + '='.repeat(pad);
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    return JSON.parse(decoded);
  };

  try {
    return tryDecode(fixed);
  } catch {
    try {
      return tryDecode(s);
    } catch {
      return null;
    }
  }
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function directCdn4(rawUrl, forceCdn4 = true) {
  if (!rawUrl) return '';
  let cleanUrl = decodeHtmlEntities(String(rawUrl)).replace(/\\\//g, '/').trim();
  if (cleanUrl.startsWith('//')) {
    cleanUrl = 'https:' + cleanUrl;
  }
  if (!forceCdn4) {
    return cleanUrl;
  }
  const match = cleanUrl.match(/^https?:\/\/[^/]+(\/.*)$/);
  if (match) {
    let pathPart = match[1];
    if (!pathPart.includes('.m3u8')) {
      pathPart = pathPart.replace(/\/+$/, '') + '/index.m3u8';
    }
    return `https://cdn4.einthusan.io${pathPart}`;
  }
  return cleanUrl.replace(/^https?:\/\/[^/]+/, 'https://cdn4.einthusan.io');
}

function toAjaxUrl(watchUrl) {
  const match = String(watchUrl).match(/^(https?:\/\/[^/]+)(\/[^?#]*)(.*)$/);
  if (!match) return watchUrl;
  const [, origin, rawPath, query] = match;
  const path = rawPath.startsWith('/ajax') ? rawPath : '/ajax' + rawPath;
  return `${origin}${path}${query}`;
}

function isWatchPageUrl(urlStr) {
  return /\/movie\/watch\//i.test(urlStr);
}

function detectStreamType(urlStr, contentType = '') {
  const combined = `${urlStr} ${contentType}`.toLowerCase();
  if (combined.includes('.m3u8') || combined.includes('mpegurl')) {
    return 'M3U8';
  }
  if (combined.includes('.mp4') || combined.includes('video/mp4')) {
    return 'MP4';
  }
  return 'UNKNOWN';
}

async function resolveEinthusanStream(watchUrl, cookie = '', forceCdn4 = true) {
  const baseHeaders = {
    'User-Agent': USER_AGENT,
    Referer: REFERER_URL,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    Connection: 'keep-alive',
  };
  if (cookie) {
    baseHeaders.Cookie = cookie;
  }

  let cookieJar = cookie ? cookie : '';

  const mergeCookies = (resp) => {
    const setCookies =
      typeof resp.headers.getSetCookie === 'function'
        ? resp.headers.getSetCookie()
        : [];
    if (setCookies.length > 0) {
      const pairs = setCookies
        .map((c) => c.split(';')[0].trim())
        .filter(Boolean);
      if (pairs.length > 0) {
        cookieJar = cookieJar ? `${cookieJar}; ${pairs.join('; ')}` : pairs.join('; ');
      }
    }
  };

  try {
    const pageResp = await fetch(watchUrl, {
      headers: cookieJar ? { ...baseHeaders, Cookie: cookieJar } : baseHeaders,
    });
    mergeCookies(pageResp);
    if (!pageResp.ok) return '';

    const pageHtml = await pageResp.text();

    const csrfMatch = pageHtml.match(/data-pageid=["']([^"']+)["']/i);
    const csrfToken = csrfMatch ? decodeHtmlEntities(csrfMatch[1]) : '';

    let pingUrls = ['https://cdn4.einthusan.io/ping.m4v'];
    const pingAttr = pageHtml.match(/data-ejpingables=["']([^"']+)["']/i);
    if (pingAttr) {
      const decPings = jcDecrypt(decodeHtmlEntities(pingAttr[1]));
      if (Array.isArray(decPings) && decPings.length > 0) {
        const cdn4First = decPings.filter((u) => String(u).includes('cdn4'));
        const others = decPings.filter((u) => !String(u).includes('cdn4'));
        pingUrls = [...cdn4First, ...others];
      }
    }

    const ajaxUrl = toAjaxUrl(watchUrl);
    const digits = Array.from({ length: 4 }, () => randomInt(10)).join('');
    const tabId = (csrfToken ? csrfToken.slice(0, 12) : 'tab') + digits;

    const formBody = new URLSearchParams({
      xEvent: 'UIVideoPlayer.PingOutcome',
      xJson: JSON.stringify({
        EJOutcomes: jcEncrypt(pingUrls),
        NativeHLS: true,
      }),
      tabID: tabId,
      'gorilla.csrf.Token': csrfToken,
    });

    const ajaxHeaders = {
      ...baseHeaders,
      Referer: watchUrl,
      Origin: 'https://einthusan.tv',
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'application/json, text/javascript, */*; q=0.01',
    };
    if (cookieJar) {
      ajaxHeaders.Cookie = cookieJar;
    }

    const ajaxResp = await fetch(ajaxUrl, {
      method: 'POST',
      headers: ajaxHeaders,
      body: formBody.toString(),
    });
    mergeCookies(ajaxResp);

    let respJson = null;
    try {
      respJson = await ajaxResp.json();
    } catch {
      respJson = null;
    }

    if (respJson && typeof respJson === 'object') {
      const dataObj =
        respJson.Data && typeof respJson.Data === 'object'
          ? respJson.Data
          : respJson;
      const ejEnc = dataObj?.EJLinks;
      if (ejEnc) {
        const decLinks = jcDecrypt(ejEnc);
        if (decLinks && typeof decLinks === 'object') {
          const hls = decLinks.HLSLink || decLinks.hls_link;
          if (hls) {
            return directCdn4(hls, forceCdn4);
          }
        }
      }
    }

    const hlsAttr = pageHtml.match(/data-hls-link=["']([^"']+)["']/i);
    if (hlsAttr && hlsAttr[1].trim()) {
      return directCdn4(hlsAttr[1].trim(), forceCdn4);
    }
  } catch {
    return '';
  }

  return '';
}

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

  const rawTargetUrl = req.query?.url;
  if (!rawTargetUrl) {
    return res.status(400).json({ error: 'URL parameter is missing' });
  }

  let parsedInputUrl;
  try {
    parsedInputUrl = new URL(rawTargetUrl);
    if (!['http:', 'https:'].includes(parsedInputUrl.protocol)) {
      return res.status(400).json({ error: 'Invalid protocol' });
    }
  } catch {
    return res.status(400).json({ error: 'Invalid URL' });
  }

  const cookieParam = req.query?.cookie || '';
  const forceCdn4 = req.query?.nocdn4 !== '1';

  let resolvedUrl = parsedInputUrl.toString();
  if (isWatchPageUrl(resolvedUrl)) {
    const extracted = await resolveEinthusanStream(
      resolvedUrl,
      cookieParam,
      forceCdn4
    );
    if (!extracted) {
      return res.status(404).json({
        error: 'Could not extract stream URL from watch page',
        watchUrl: resolvedUrl,
      });
    }
    resolvedUrl = extracted;
  }

  const parsedTarget = new URL(resolvedUrl);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  const onClose = () => {
    clearTimeout(timeoutId);
    controller.abort();
  };
  req.on('close', onClose);

  try {
    const upstreamHeaders = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Referer: 'https://einthusan.tv/',
    };

    if (cookieParam) {
      upstreamHeaders.Cookie = cookieParam;
    }

    if (req.headers?.range) {
      upstreamHeaders.Range = req.headers.range;
    }

    const method = ['GET', 'HEAD', 'POST'].includes(req.method)
      ? req.method
      : 'GET';
    const fetchOptions = {
      method,
      signal: controller.signal,
      headers: upstreamHeaders,
    };

    if (method === 'POST' && req.body) {
      fetchOptions.body =
        typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    }

    const response = await fetch(parsedTarget.toString(), fetchOptions);
    clearTimeout(timeoutId);
    req.off('close', onClose);

    const contentType = response.headers.get('content-type') || '';
    const streamType = detectStreamType(parsedTarget.toString(), contentType);

    if (req.query?.check === '1') {
      return res.status(200).json({
        type: streamType,
        resolvedUrl: parsedTarget.toString(),
        status: response.status,
        contentType,
        acceptRanges: response.headers.get('accept-ranges') || null,
        contentRange: response.headers.get('content-range') || null,
      });
    }

    for (const headerName of FORWARD_RESPONSE_HEADERS) {
      const val = response.headers.get(headerName);
      if (val) {
        res.setHeader(headerName, val);
      }
    }

    if (!response.headers.get('accept-ranges') && response.status === 206) {
      res.setHeader('Accept-Ranges', 'bytes');
    }

    res.status(response.status);

    if (method === 'HEAD' || !response.body) {
      return res.end();
    }

    const nodeStream = Readable.fromWeb(response.body);

    nodeStream.on('error', (streamErr) => {
      if (!res.headersSent) {
        res
          .status(502)
          .json({ error: 'Stream error', details: streamErr.message });
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    res.on('close', () => {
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
