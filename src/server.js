'use strict';

const http = require('http');
const https = require('https');
const { URL } = require('url');
const pkg = require('../package.json');
const scraper = require('./scraper');
const msx = require('./msx');
const ota = require('./ota');

const PORT = parseInt(process.env.PORT || '8740', 10);
const HOST = process.env.HOST || '0.0.0.0';

// Bounded image cache (max 12 MB total) to protect Oracle Free Tier RAM
const IMG_CACHE_MAX_BYTES = 12 * 1024 * 1024;
const imgCache = new Map();
let imgCacheBytes = 0;

function getImgCached(key) {
  const entry = imgCache.get(key);
  if (!entry) return null;
  imgCache.delete(key);
  imgCache.set(key, entry);
  return entry;
}

function setImgCached(key, buf, contentType) {
  if (buf.length > 512 * 1024) return; // Skip images > 512 KB
  if (imgCache.has(key)) {
    imgCacheBytes -= imgCache.get(key).buf.length;
    imgCache.delete(key);
  }
  imgCache.set(key, { buf, contentType });
  imgCacheBytes += buf.length;
  while (imgCacheBytes > IMG_CACHE_MAX_BYTES && imgCache.size > 0) {
    const oldestKey = imgCache.keys().next().value;
    imgCacheBytes -= imgCache.get(oldestKey).buf.length;
    imgCache.delete(oldestKey);
  }
}

function isSafePublicUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '::1' ||
      h === '0.0.0.0' ||
      h.startsWith('169.254.') ||
      h.startsWith('10.') ||
      h.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    ) {
      return false;
    }
    return true;
  } catch (_) {
    return false;
  }
}

function getBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) {
    return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  }
  const host = req.headers.host || `127.0.0.1:${PORT}`;
  return `http://${host}`;
}

function sendJson(res, obj, status = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendHtml(res, html, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  });
  res.end(html);
}

async function handleImgProxy(req, res, targetUrl) {
  if (!isSafePublicUrl(targetUrl)) {
    res.writeHead(400);
    return res.end('Invalid URL');
  }
  const cached = getImgCached(targetUrl);
  if (cached) {
    res.writeHead(200, {
      'Content-Type': cached.contentType,
      'Content-Length': cached.buf.length,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=86400'
    });
    return res.end(cached.buf);
  }
  try {
    const mirror = await scraper.resolveActiveMirror();
    // LG NetCast 4.0 (WebKit 537.1) does not support WebP.
    // RedeCanais proxies TMDB paths (/tmdb/t/p/...) as Cloudflare WebP,
    // so fetch the original JPEG directly from image.tmdb.org when possible.
    let fetchUrl = targetUrl;
    const tmdbMatch = targetUrl.match(/\/tmdb(\/t\/p\/[^?#]+)/i);
    if (tmdbMatch) {
      fetchUrl = `https://image.tmdb.org${tmdbMatch[1]}`;
    }
    const r = await fetch(fetchUrl, {
      headers: {
        'User-Agent': scraper.UA,
        Accept: 'image/jpeg, image/png, image/gif;q=0.8',
        Referer: tmdbMatch ? 'https://www.themoviedb.org/' : mirror + '/'
      },
      signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) {
      res.writeHead(r.status);
      return res.end();
    }
    const ct = r.headers.get('content-type') || 'image/jpeg';
    const buf = Buffer.from(await r.arrayBuffer());
    setImgCached(targetUrl, buf, ct);
    res.writeHead(200, {
      'Content-Type': ct,
      'Content-Length': buf.length,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=86400'
    });
    res.end(buf);
  } catch (_) {
    res.writeHead(502);
    res.end();
  }
}

function pipeStream(req, res, targetUrl, referer, baseUrl, redirects = 0) {
  if (!isSafePublicUrl(targetUrl) || redirects > 5) {
    res.writeHead(400);
    return res.end('Invalid stream URL');
  }

  const parsed = new URL(targetUrl);
  const lib = parsed.protocol === 'https:' ? https : http;
  const headers = {
    'User-Agent': scraper.UA,
    Accept: '*/*'
  };
  if (referer) headers['Referer'] = referer;
  if (req.headers.range) headers['Range'] = req.headers.range;
  if (process.env.RC_COOKIE) headers['Cookie'] = process.env.RC_COOKIE;

  const upstreamReq = lib.request(
    parsed,
    { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers, timeout: 15000 },
    (upstreamRes) => {
      if (
        upstreamRes.statusCode >= 300 &&
        upstreamRes.statusCode < 400 &&
        upstreamRes.headers.location
      ) {
        upstreamRes.resume();
        const nextUrl = new URL(upstreamRes.headers.location, targetUrl).toString();
        return pipeStream(req, res, nextUrl, referer, baseUrl, redirects + 1);
      }

      const ct = upstreamRes.headers['content-type'] || 'application/octet-stream';
      const isM3u8 =
        /mpegurl/i.test(ct) || /\.m3u8(\?|$)/i.test(parsed.pathname + parsed.search);

      if (isM3u8 && req.method !== 'HEAD') {
        const chunks = [];
        upstreamRes.on('data', (c) => chunks.push(c));
        upstreamRes.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const rewritten = text
            .split(/\r?\n/)
            .map((line) => {
              const trimmed = line.trim();
              if (!trimmed || trimmed.startsWith('#')) return line;
              try {
                const abs = new URL(trimmed, targetUrl).toString();
                return `${baseUrl}/stream?u=${encodeURIComponent(abs)}&ref=${encodeURIComponent(referer || targetUrl)}`;
              } catch (_) {
                return line;
              }
            })
            .join('\n');
          res.writeHead(200, {
            'Content-Type': 'application/vnd.apple.mpegurl',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store'
          });
          res.end(rewritten);
        });
        return;
      }

      const outHeaders = {
        'Content-Type': ct,
        'Access-Control-Allow-Origin': '*',
        'Accept-Ranges': upstreamRes.headers['accept-ranges'] || 'bytes'
      };
      if (upstreamRes.headers['content-length']) {
        outHeaders['Content-Length'] = upstreamRes.headers['content-length'];
      }
      if (upstreamRes.headers['content-range']) {
        outHeaders['Content-Range'] = upstreamRes.headers['content-range'];
      }

      res.writeHead(upstreamRes.statusCode || 200, outHeaders);
      if (req.method === 'HEAD') {
        upstreamRes.resume();
        return res.end();
      }
      upstreamRes.pipe(res);
    }
  );

  upstreamReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502);
      res.end('Upstream error');
    }
  });
  req.on('close', () => upstreamReq.destroy());
  upstreamReq.end();
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': '*'
    });
    return res.end();
  }

  const baseUrl = getBaseUrl(req);
  const parsedUrl = new URL(req.url, baseUrl);
  const pathname = parsedUrl.pathname;

  try {
    if (pathname === '/' || pathname === '/index.html') {
      return sendHtml(
        res,
        `<!doctype html><html><head><meta charset="utf-8"><title>RedeCanais LG NetCast</title></head>` +
          `<body style="background:#111;color:#eee;font-family:sans-serif;padding:24px">` +
          `<h1>RedeCanais LG NetCast Bridge v${pkg.version}</h1>` +
          `<p>No Media Station X da TV, configure o <b>Start Parameter</b> para:</p>` +
          `<pre style="background:#222;padding:12px;font-size:18px">${baseUrl.replace(/^http:\/\//, '')}</pre>` +
          `<p>Endpoints: <a style="color:#6cf" href="/msx/start.json">/msx/start.json</a> | ` +
          `<a style="color:#6cf" href="/health">/health</a></p></body></html>`
      );
    }

    if (pathname === '/msx/start.json') {
      return sendJson(res, msx.buildStartJson(baseUrl, pkg.version));
    }

    if (pathname === '/msx/menu.json') {
      const cfg = await scraper.getConfig();
      return sendJson(res, msx.buildMenuJson(baseUrl, cfg.categories));
    }

    if (pathname === '/msx/category') {
      const relPath = parsedUrl.searchParams.get('path') || '/';
      const title = parsedUrl.searchParams.get('title') || 'RedeCanais';
      const page = Math.max(1, parseInt(parsedUrl.searchParams.get('page') || '1', 10));
      const catRes = await scraper.fetchCatalogPage(relPath, page);
      return sendJson(res, msx.buildCatalogContent(baseUrl, title, catRes, relPath));
    }

    if (pathname === '/msx/search') {
      const q = parsedUrl.searchParams.get('q') || '';
      const searchRes = await scraper.searchCatalog(q);
      return sendJson(res, msx.buildCatalogContent(baseUrl, `Busca: ${q}`, searchRes, null));
    }

    if (pathname === '/msx/item') {
      const itemUrl = parsedUrl.searchParams.get('u') || '';
      const title = parsedUrl.searchParams.get('t') || 'Video';
      const itemRes = await scraper.extractMediaOrEpisodes(itemUrl);
      return sendJson(res, msx.buildItemContent(baseUrl, title, itemRes));
    }

    if (pathname === '/msx/status') {
      await scraper.resolveActiveMirror();
      const stats = scraper.getStats();
      const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
      return sendJson(
        res,
        msx.buildStatusContent(baseUrl, {
          version: pkg.version,
          activeMirror: stats.activeMirror,
          pageCacheEntries: stats.pageCacheEntries,
          rssMb
        })
      );
    }

    if (pathname === '/msx/clear-cache') {
      scraper.clearCache();
      imgCache.clear();
      imgCacheBytes = 0;
      return sendJson(res, {
        response: {
          status: 200,
          text: 'Cache limpo com sucesso',
          message: 'Cache limpo!',
          data: { action: 'reload' }
        }
      });
    }

    if (pathname === '/ota/check') {
      const result = await ota.checkAndApplyOta({ allowRestart: true });
      return sendJson(res, {
        response: {
          status: 200,
          text: result.message,
          message: result.message,
          data: { action: result.updated ? 'reload' : 'none' }
        },
        ota: result
      });
    }

    if (pathname === '/img') {
      const u = parsedUrl.searchParams.get('u') || '';
      return handleImgProxy(req, res, u);
    }

    if (pathname === '/stream') {
      const u = parsedUrl.searchParams.get('u') || '';
      const ref = parsedUrl.searchParams.get('ref') || '';
      return pipeStream(req, res, u, ref, baseUrl);
    }

    if (pathname === '/health') {
      const stats = scraper.getStats();
      return sendJson(res, {
        ok: true,
        version: pkg.version,
        rssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
        imgCacheMb: +(imgCacheBytes / (1024 * 1024)).toFixed(2),
        ...stats
      });
    }

    res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
    res.end('Not found');
  } catch (err) {
    sendJson(res, { ok: false, error: err.message }, 500);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[redecanais-lg-netcast] v${pkg.version} listening on http://${HOST}:${PORT}`);
  scraper.resolveActiveMirror().then((m) => {
    console.log(`[redecanais-lg-netcast] Active mirror: ${m}`);
  });
});

// Background OTA check every 6 hours
setInterval(() => {
  ota.checkAndApplyOta({ allowRestart: true }).catch(() => {});
}, 6 * 60 * 60 * 1000);
