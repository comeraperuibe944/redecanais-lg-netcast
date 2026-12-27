'use strict';

const fs = require('fs');
const path = require('path');

const UA =
  process.env.RC_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const CONFIG_PATH = path.join(__dirname, '..', 'ota', 'config.json');

class BoundedCache {
  constructor(maxEntries = 60, ttlMs = 10 * 60 * 1000) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.map = new Map();
  }
  get(key) {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return null;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }
  set(key, value, ttlMs = this.ttlMs) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
  }
  clear() {
    this.map.clear();
  }
  get size() {
    return this.map.size;
  }
}

const pageCache = new BoundedCache(60, 10 * 60 * 1000);
let activeMirror = null;
let activeMirrorAt = 0;
let cachedConfig = null;
let upstreamSyncAt = 0;

function loadLocalConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    cachedConfig = JSON.parse(raw);
  } catch (_) {
    cachedConfig = cachedConfig || {
      version: 1,
      startUrl: 'https://www.redecanais.ge',
      knownMirrors: ['https://www.redecanais.ge', 'https://www.redecanais.am'],
      categories: []
    };
  }
  return cachedConfig;
}

async function getConfig() {
  const cfg = cachedConfig || loadLocalConfig();
  // Sync mirror list from upstream redecanais-tv repo at most once every 6 hours
  if (cfg.upstreamConfigUrl && Date.now() - upstreamSyncAt > 6 * 60 * 60 * 1000) {
    upstreamSyncAt = Date.now();
    try {
      const res = await fetch(cfg.upstreamConfigUrl, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(6000)
      });
      if (res.ok) {
        const up = await res.json();
        if (Array.isArray(up.knownMirrors) && up.knownMirrors.length > 0) {
          const merged = Array.from(new Set([...(cfg.knownMirrors || []), ...(up.knownMirrors || [])]));
          cfg.knownMirrors = merged;
        }
      }
    } catch (_) {
      // Keep local config on network failure
    }
  }
  return cfg;
}

function buildHeaders(referer) {
  const h = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
    'Cache-Control': 'no-cache'
  };
  if (referer) h['Referer'] = referer;
  if (process.env.RC_COOKIE) h['Cookie'] = process.env.RC_COOKIE;
  return h;
}

async function fetchHtml(url, referer, timeoutMs = 12000) {
  const res = await fetch(url, {
    headers: buildHeaders(referer),
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await res.text();
  const isCfBlock =
    res.status === 403 ||
    /Attention Required!\s*\|\s*Cloudflare/i.test(text) ||
    /cf-browser-verification|Just a moment\.\.\./i.test(text);
  return {
    ok: res.ok && !isCfBlock,
    status: res.status,
    url: res.url || url,
    html: text,
    blocked: isCfBlock
  };
}

async function resolveActiveMirror(force = false) {
  if (!force && activeMirror && Date.now() - activeMirrorAt < 30 * 60 * 1000) {
    return activeMirror;
  }
  if (process.env.RC_BASE_URL) {
    activeMirror = process.env.RC_BASE_URL.replace(/\/+$/, '');
    activeMirrorAt = Date.now();
    return activeMirror;
  }

  const cfg = await getConfig();
  const candidates = Array.from(
    new Set([cfg.startUrl, ...(cfg.knownMirrors || [])].filter(Boolean))
  );

  for (const candidate of candidates) {
    try {
      const r = await fetchHtml(candidate, null, 8000);
      if (r.ok && r.html.length > 5000) {
        const u = new URL(r.url);
        activeMirror = `${u.protocol}//${u.host}`;
        activeMirrorAt = Date.now();
        return activeMirror;
      }
    } catch (_) {
      // Try next mirror
    }
  }

  activeMirror = (cfg.startUrl || 'https://www.redecanais.am').replace(/\/+$/, '');
  activeMirrorAt = Date.now();
  return activeMirror;
}

function decodeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&aacute;/gi, 'a')
    .replace(/&agrave;/gi, 'a')
    .replace(/&atilde;/gi, 'a')
    .replace(/&acirc;/gi, 'a')
    .replace(/&eacute;/gi, 'e')
    .replace(/&ecirc;/gi, 'e')
    .replace(/&iacute;/gi, 'i')
    .replace(/&oacute;/gi, 'o')
    .replace(/&otilde;/gi, 'o')
    .replace(/&ocirc;/gi, 'o')
    .replace(/&uacute;/gi, 'u')
    .replace(/&ccedil;/gi, 'c')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/\s+/g, ' ')
    .trim();
}

function absolutize(base, href) {
  if (!href) return '';
  try {
    return new URL(href, base).toString();
  } catch (_) {
    return href;
  }
}

function parseCardsFromHtml(html, baseUrl) {
  const items = [];
  const seen = new Set();

  // Pattern 1: RedeCanais video cards (href ending in _<hex>.html with an img inside or nearby)
  const blockRe =
    /<a[^>]+href=["']([^"']*_[0-9a-f]+\.html)["'][^>]*>([\s\S]{0,1200}?)<\/a>/gi;
  let m;
  while ((m = blockRe.exec(html)) !== null) {
    const rawHref = m[1];
    const inner = m[2];
    const fullUrl = absolutize(baseUrl, rawHref);
    if (seen.has(fullUrl)) continue;

    const imgMatch = inner.match(/<img[^>]+(?:data-echo|data-src|src)=["']([^"']+)["'][^>]*>/i);
    const altMatch = inner.match(/alt=["']([^"']+)["']/i);
    const titleAttr = m[0].match(/title=["']([^"']+)["']/i);
    const textOnly = decodeHtml(inner.replace(/<[^>]+>/g, ' '));

    let title = decodeHtml(
      (altMatch && altMatch[1]) ||
      (titleAttr && titleAttr[1]) ||
      textOnly
    );

    if (!title || title.length < 2) {
      // Fallback: derive readable title from slug
      const slug = rawHref.replace(/^.*\//, '').replace(/_[0-9a-f]+\.html$/i, '');
      title = slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    }

    const poster = imgMatch ? absolutize(baseUrl, imgMatch[1]) : '';
    const isSeries = /lista-de-episodios|temporada|episodios/i.test(rawHref);

    seen.add(fullUrl);
    items.push({
      title,
      url: fullUrl,
      path: new URL(fullUrl).pathname,
      poster,
      isSeries
    });
  }

  // Pattern 2: Live TV channel links (if page is /canais-de-tv or similar)
  if (items.length === 0) {
    const tvRe = /<a[^>]+href=["']([^"']*(?:canal|player|ao-vivo|assistir)[^"']*)["'][^>]*>([\s\S]{0,500}?)<\/a>/gi;
    while ((m = tvRe.exec(html)) !== null) {
      const fullUrl = absolutize(baseUrl, m[1]);
      if (seen.has(fullUrl) || /javascript:|#/i.test(m[1])) continue;
      const imgMatch = m[2].match(/<img[^>]+(?:data-echo|data-src|src)=["']([^"']+)["']/i);
      const title = decodeHtml(m[2].replace(/<[^>]+>/g, ' '));
      if (!title || title.length < 2) continue;
      seen.add(fullUrl);
      items.push({
        title,
        url: fullUrl,
        path: new URL(fullUrl).pathname,
        poster: imgMatch ? absolutize(baseUrl, imgMatch[1]) : '',
        isSeries: false,
        isLive: true
      });
    }
  }

  return items;
}

async function fetchCatalogPage(relPath, page = 1) {
  const base = await resolveActiveMirror();
  let targetPath = relPath || '/';
  if (page > 1 && /-videos-1-date\.html$/i.test(targetPath)) {
    targetPath = targetPath.replace(/-videos-1-date\.html$/i, `-videos-${page}-date.html`);
  }
  const targetUrl = absolutize(base, targetPath);
  const cacheKey = `cat:${targetUrl}`;
  const cached = pageCache.get(cacheKey);
  if (cached) return cached;

  const r = await fetchHtml(targetUrl, base + '/');
  if (!r.ok) {
    return {
      ok: false,
      blocked: r.blocked,
      status: r.status,
      mirror: base,
      items: [],
      hasNext: false
    };
  }

  const items = parseCardsFromHtml(r.html, base);
  const hasNext =
    /-videos-\d+-date\.html/i.test(targetPath) &&
    r.html.includes(`-videos-${page + 1}-date.html`);

  const result = {
    ok: true,
    blocked: false,
    mirror: base,
    url: r.url,
    page,
    hasNext,
    items
  };
  pageCache.set(cacheKey, result);
  return result;
}

async function searchCatalog(query) {
  const q = (query || '').trim();
  if (!q) return { ok: true, items: [], query: '' };

  const base = await resolveActiveMirror();
  const targetUrl = `${base}/search.php?keywords=${encodeURIComponent(q)}`;
  const cacheKey = `search:${targetUrl}`;
  const cached = pageCache.get(cacheKey);
  if (cached) return cached;

  const r = await fetchHtml(targetUrl, base + '/');
  if (!r.ok) {
    return { ok: false, blocked: r.blocked, status: r.status, query: q, items: [] };
  }

  const items = parseCardsFromHtml(r.html, base);
  const result = { ok: true, blocked: false, query: q, items };
  pageCache.set(cacheKey, result, 5 * 60 * 1000);
  return result;
}

async function extractMediaOrEpisodes(itemUrl) {
  const base = await resolveActiveMirror();
  const fullUrl = absolutize(base, itemUrl);
  const cacheKey = `item:${fullUrl}`;
  const cached = pageCache.get(cacheKey);
  if (cached) return cached;

  const r = await fetchHtml(fullUrl, base + '/');
  if (!r.ok) {
    return { ok: false, blocked: r.blocked, status: r.status, url: fullUrl, streams: [], episodes: [] };
  }

  const html = r.html;
  const titleMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || html.match(/<title>([\s\S]*?)<\/title>/i);
  const title = decodeHtml(titleMatch ? titleMatch[1].replace(/<[^>]+>/g, ' ') : 'Video');

  // Only extract episode links on actual series episode-list pages (never related-videos sidebar on movies)
  const episodes = [];
  const isEpisodeListPage = /lista-de-episodios/i.test(fullUrl);
  if (isEpisodeListPage) {
    // Strip common sidebar / related sections so we only capture real episodes from the main body
    const mainHtml = html.split(/id=["'](?:secondary|sidebar|related)["']|class=["'][^"']*(?:pm-ul-sidelist-videos|related-videos|sidebar)[^"']*["']/i)[0] || html;
    const epSeen = new Set();
    const epRe = /<a[^>]+href=["']([^"']*_[0-9a-f]+\.html)["'][^>]*>([\s\S]{1,180}?)<\/a>/gi;
    let m;
    while ((m = epRe.exec(mainHtml)) !== null) {
      const epUrl = absolutize(base, m[1]);
      if (epUrl === fullUrl || epSeen.has(epUrl) || /lista-de-episodios/i.test(epUrl)) continue;
      const label = decodeHtml(m[2].replace(/<[^>]+>/g, ' '));
      if (!label || label.length < 2) continue;
      if (/epis[oó]dio|assistir|dublado|legendado|ep\s*\d+/i.test(label)) {
        epSeen.add(epUrl);
        episodes.push({ title: label, url: epUrl });
      }
    }
  }

  // Extract player iframes and resolve direct media URLs
  const streams = [];
  const streamSeen = new Set();
  const addStream = (url, label, ref) => {
    if (!url || streamSeen.has(url)) return;
    streamSeen.add(url);
    streams.push({ url, label: label || 'Player Principal', referer: ref || fullUrl });
  };

  // Direct video URLs in main page
  for (const dm of html.matchAll(/https?:\/\/[^"'\s<>\\]+\.(?:mp4|m3u8)(?:\?[^"'\s<>\\]*)?/gi)) {
    addStream(dm[0], 'Stream Direto', fullUrl);
  }

  // Follow player iframes (up to 2 hops)
  const iframeRe = /<iframe[^>]+(?:name=["']Player["']|id=["']rcPlayer["'])[^>]*>|<iframe[^>]+(?:src|data-antigo)=["']([^"']+)["'][^>]*>/gi;
  const iframeUrls = [];
  let im;
  while ((im = iframeRe.exec(html)) !== null) {
    const tag = im[0];
    const srcM = tag.match(/(?:data-antigo|src)=["']([^"']+)["']/i);
    if (srcM && srcM[1] && !/chat|disqus|facebook|ads|about:blank/i.test(srcM[1])) {
      iframeUrls.push(absolutize(fullUrl, srcM[1]));
    }
  }

  for (const ifrUrl of Array.from(new Set(iframeUrls)).slice(0, 3)) {
    try {
      const ir = await fetchHtml(ifrUrl, fullUrl, 10000);
      if (!ir.ok) continue;
      for (const sm of ir.html.matchAll(/https?:\/\/[^"'\s<>\\]+\.(?:mp4|m3u8)(?:\?[^"'\s<>\\]*)?/gi)) {
        addStream(sm[0], /\.m3u8/i.test(sm[0]) ? 'HLS (Ao Vivo / Adaptativo)' : 'MP4 (H.264)', ir.url);
      }
      // Check second-level iframe inside player
      const subIfr = ir.html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
      if (subIfr && subIfr[1] && streams.length === 0) {
        const subUrl = absolutize(ir.url, subIfr[1]);
        const sr = await fetchHtml(subUrl, ir.url, 10000);
        if (sr.ok) {
          for (const sm2 of sr.html.matchAll(/https?:\/\/[^"'\s<>\\]+\.(?:mp4|m3u8)(?:\?[^"'\s<>\\]*)?/gi)) {
            addStream(sm2[0], /\.m3u8/i.test(sm2[0]) ? 'HLS' : 'MP4', sr.url);
          }
        }
      }
    } catch (_) {
      // Ignore individual iframe errors
    }
  }

  const result = {
    ok: true,
    blocked: false,
    title,
    url: fullUrl,
    streams,
    episodes
  };
  pageCache.set(cacheKey, result, 5 * 60 * 1000);
  return result;
}

function getStats() {
  return {
    activeMirror,
    pageCacheEntries: pageCache.size,
    configVersion: cachedConfig ? cachedConfig.version : null
  };
}

module.exports = {
  UA,
  getConfig,
  resolveActiveMirror,
  fetchCatalogPage,
  searchCatalog,
  extractMediaOrEpisodes,
  getStats,
  clearCache: () => pageCache.clear()
};
