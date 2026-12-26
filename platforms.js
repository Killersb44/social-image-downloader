/**
 * 平台解析器 - 从 X(Twitter) / Instagram URL 提取原图与视频
 *
 * 统一返回结构:
 * {
 *   provider: 'twitter' | 'instagram',
 *   postId: string,
 *   postKey: string,
 *   postUrl: string,
 *   author: string,
 *   subDir: 'X' | 'IG',
 *   isFallbackCover: boolean,
 *   sourceUsed: string,
 *   urls: Array<{
 *     url: string,
 *     previewUrl: string | null,
 *     filename: string,
 *     subDir: 'X' | 'IG',
 *     type: 'image' | 'video',
 *     isGif?: boolean,
 *     isQuote?: boolean,
 *     quoteAuthor?: string,
 *     thumbnail: string | null,
 *     width: number | null,
 *     height: number | null,
 *     mediaKey: string,
 *   }>
 * }
 */

const IG_APP_ID = '936619743392459';
const IG_MAX_NODES = 80000;

export const MAX_API_JSON_BYTES = 2 * 1024 * 1024;   // 2 MiB
export const MAX_IG_HTML_BYTES = 12 * 1024 * 1024;   // 12 MiB
export const MAX_MEDIA_PER_POST = 50;

export const ALLOWED_MEDIA_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'avif', 'mp4', 'mov', 'webm',
]);

const ALLOWED_POST_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
  'instagram.com',
  'www.instagram.com',
]);

// ==================== 安全校验与通用工具 ====================

function isTwitterMediaHost(host) {
  return host === 'pbs.twimg.com' || host === 'video.twimg.com';
}

function isInstagramMediaHost(host) {
  return (
    host === 'cdninstagram.com' ||
    host.endsWith('.cdninstagram.com') ||
    host === 'fbcdn.net' ||
    host.endsWith('.fbcdn.net')
  );
}

/**
 * 严格校验媒体直链（只允许受信任图床的 HTTPS 地址，拒绝凭据与非法协议）
 * @param {string} rawUrl
 * @param {'twitter'|'instagram'|null} provider
 */
export function isAllowedMediaUrl(rawUrl, provider = null) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    if (provider === 'twitter') return isTwitterMediaHost(host);
    if (provider === 'instagram') return isInstagramMediaHost(host);
    return isTwitterMediaHost(host) || isInstagramMediaHost(host);
  } catch {
    return false;
  }
}

/**
 * 严格校验帖子跳转链接（仅允许 X / Twitter / Instagram 官方域名 HTTPS）
 */
export function isAllowedPostUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    return ALLOWED_POST_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isAllowedMediaExtension(ext) {
  return ALLOWED_MEDIA_EXTS.has(String(ext || '').toLowerCase());
}

async function fetchWithTimeout(url, opts = {}, ms = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('请求超时，请检查网络或代理后重试');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 带字节上限读取响应文本，防止异常超大响应占满内存
 */
export async function readResponseTextWithLimit(resp, maxBytes) {
  const contentLen = Number(resp.headers?.get?.('content-length'));
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    throw new Error(`响应体过大（超过 ${Math.round(maxBytes / (1024 * 1024))} MB 上限）`);
  }

  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let total = 0;
    let out = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* ignore */ }
          throw new Error(`响应体过大（超过 ${Math.round(maxBytes / (1024 * 1024))} MB 上限）`);
        }
        out += decoder.decode(value, { stream: true });
      }
      out += decoder.decode();
      return out;
    } finally {
      try { reader.releaseLock(); } catch { /* ignore */ }
    }
  }

  // 兼容无 ReadableStream 的测试桩
  const text = typeof resp.text === 'function' ? await resp.text() : JSON.stringify(await resp.json());
  if (text.length > maxBytes) {
    throw new Error(`响应体过大（超过 ${Math.round(maxBytes / (1024 * 1024))} MB 上限）`);
  }
  return text;
}

async function readResponseJsonWithLimit(resp, maxBytes = MAX_API_JSON_BYTES) {
  if (resp.body && typeof resp.body.getReader === 'function') {
    const text = await readResponseTextWithLimit(resp, maxBytes);
    return JSON.parse(text);
  }
  if (typeof resp.text === 'function') {
    const text = await readResponseTextWithLimit(resp, maxBytes);
    return JSON.parse(text);
  }
  return resp.json();
}

export function sanitizeFilenamePart(value, fallback = 'media') {
  const cleaned = String(value || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.]+|[_.]+$/g, '')
    .slice(0, 50);
  return cleaned || fallback;
}

export function sanitizeCategoryName(name, fallback = '未分类') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 32);
  return cleaned || fallback;
}

export function inferExtension(rawUrl, type = 'image') {
  try {
    const u = new URL(rawUrl);
    const fmt = (u.searchParams.get('format') || '').toLowerCase();
    if (fmt && ALLOWED_MEDIA_EXTS.has(fmt)) {
      return fmt === 'jpeg' ? 'jpg' : fmt;
    }
    const cleanPath = u.pathname.replace(/:(?:thumb|small|medium|large|orig)$/i, '');
    const m = cleanPath.match(/\.([a-z0-9]{2,5})$/i);
    if (m) {
      const ext = m[1].toLowerCase();
      if (ALLOWED_MEDIA_EXTS.has(ext)) {
        return ext === 'jpeg' ? 'jpg' : ext;
      }
    }
  } catch { /* ignore */ }
  return type === 'video' ? 'mp4' : 'jpg';
}

function cleanMediaUrl(rawUrl) {
  return String(rawUrl || '')
    .replace(/&amp;/g, '&')
    .replace(/\\u0026/g, '&')
    .trim();
}

function pickLargest(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  return list.reduce((best, item) => {
    if (!item?.url) return best;
    if (!best) return item;
    const bestScore = (best.width || 0) * (best.height || 1);
    const itemScore = (item.width || 0) * (item.height || 1);
    if (itemScore !== bestScore) return itemScore > bestScore ? item : best;
    return (item.width || 0) > (best.width || 0) ? item : best;
  }, null);
}

/**
 * 为媒体生成稳定的去重标识（不受 CDN 子域名和签名 query 变化影响）
 */
export function buildMediaKey(provider, rawUrl, explicitId = null) {
  if (explicitId) {
    const normalized = String(explicitId).split('_')[0].trim();
    if (normalized) return `${provider}:id:${normalized}`;
  }

  try {
    const u = new URL(rawUrl);
    const path = u.pathname.replace(/:(?:thumb|small|medium|large|orig)$/i, '');
    if (provider === 'twitter') {
      const mediaMatch = path.match(/\/media\/([^/.]+)/i);
      if (mediaMatch) return `twitter:media:${mediaMatch[1]}`;
      const vidMatch = path.match(/\/(?:ext_tw_video|amplify_video|tweet_video)\/(\d+|[^/.]+)/i);
      if (vidMatch) return `twitter:vid:${vidMatch[1]}`;
    }
    const segments = path.split('/').filter(Boolean);
    const basename = segments[segments.length - 1];
    if (basename) return `${provider}:file:${basename}`;
  } catch { /* ignore */ }

  return `${provider}:url:${String(rawUrl).split('?')[0]}`;
}

// ==================== Twitter / X ====================

export function extractTweetId(input) {
  const s = String(input || '').trim();
  if (/^\d{6,25}$/.test(s)) return s;
  const m = s.match(
    /(?:(?:mobile\.)?(?:twitter|x)|fixupx|fxtwitter|vxtwitter)\.com\/(?:i\/web\/)?(?:[^/?#]+\/)?status(?:es)?\/(\d+)/i
  );
  return m ? m[1] : null;
}

export function toTwitterOrigUrl(rawUrl) {
  const clean = cleanMediaUrl(rawUrl);
  if (!clean) return '';
  try {
    const u = new URL(clean);
    if (u.hostname === 'pbs.twimg.com') {
      u.pathname = u.pathname.replace(/:(?:thumb|small|medium|large|orig)$/i, '');
      if (u.pathname.includes('/media/') || u.searchParams.has('format') || u.searchParams.has('name')) {
        u.searchParams.set('name', 'orig');
      }
      return u.toString();
    }
  } catch { /* ignore */ }
  return clean.replace(/([?&])name=[^&]*/i, '$1name=orig');
}

/** 网格缩略图加速用（下载与灯箱放大均用 orig 原图） */
export function toTwitterPreviewUrl(rawUrl) {
  const clean = cleanMediaUrl(rawUrl);
  if (!clean) return '';
  try {
    const u = new URL(clean);
    if (u.hostname === 'pbs.twimg.com') {
      u.pathname = u.pathname.replace(/:(?:thumb|small|medium|large|orig)$/i, '');
      if (u.pathname.includes('/media/') || u.searchParams.has('format') || u.searchParams.has('name')) {
        u.searchParams.set('name', 'small');
      }
      return u.toString();
    }
  } catch { /* ignore */ }
  return clean;
}

function buildCanonicalTweetUrl(author, tweetId) {
  const safeHandle = String(author || '').replace(/[^a-zA-Z0-9_]/g, '');
  return safeHandle ? `https://x.com/${safeHandle}/status/${tweetId}` : `https://x.com/i/status/${tweetId}`;
}

function pickBestTwitterVideo(videoObj) {
  if (Array.isArray(videoObj?.variants) && videoObj.variants.length > 0) {
    const mp4s = videoObj.variants.filter(
      (v) => v?.url && (!v.content_type || v.content_type.includes('mp4')) && isAllowedMediaUrl(cleanMediaUrl(v.url), 'twitter')
    );
    if (mp4s.length > 0) {
      mp4s.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      return mp4s[0].url;
    }
  }
  return videoObj?.url || '';
}

function collectFxTweetMedia(tweet, targetList, seenKeys, isQuote = false) {
  if (!tweet?.media) return;
  const quoteAuthor = isQuote ? (tweet.author?.screen_name || '') : '';
  const quoteId = isQuote ? String(tweet.id || '') : '';

  const addItem = (item) => {
    if (targetList.length >= MAX_MEDIA_PER_POST) return;
    if (!item?.url) return;
    const isVideo = item.type === 'video' || item.type === 'gif';
    const finalUrl = isVideo ? cleanMediaUrl(pickBestTwitterVideo(item)) : toTwitterOrigUrl(item.url);
    if (!isAllowedMediaUrl(finalUrl, 'twitter')) return;

    const mediaKey = buildMediaKey('twitter', finalUrl);
    if (seenKeys.has(mediaKey)) return;
    seenKeys.add(mediaKey);

    const rawThumb = isVideo ? cleanMediaUrl(item.thumbnail_url || item.thumbnail || '') : '';
    const safeThumb = rawThumb && isAllowedMediaUrl(rawThumb, 'twitter') ? rawThumb : null;
    const rawPreview = isVideo ? safeThumb : toTwitterPreviewUrl(item.url);
    const safePreview = rawPreview && isAllowedMediaUrl(rawPreview, 'twitter') ? rawPreview : null;

    targetList.push({
      url: finalUrl,
      previewUrl: safePreview,
      type: isVideo ? 'video' : 'image',
      isGif: item.type === 'gif',
      isQuote,
      quoteAuthor,
      quoteId,
      thumbnail: safeThumb,
      width: Number(item.width) || null,
      height: Number(item.height) || null,
      mediaKey,
    });
  };

  if (Array.isArray(tweet.media.all) && tweet.media.all.length > 0) {
    tweet.media.all.forEach(addItem);
    return;
  }

  (tweet.media.photos || []).forEach((p) => addItem({ ...p, type: 'photo' }));
  (tweet.media.videos || []).forEach((v) => addItem({ ...v, type: v.type || 'video' }));
}

async function fetchTwitterFromFx(tweetId) {
  const resp = await fetchWithTimeout(`https://api.fxtwitter.com/status/${tweetId}`);
  if (!resp.ok) {
    throw new Error(`FxTwitter API 请求失败 (${resp.status})`);
  }
  const data = await readResponseJsonWithLimit(resp, MAX_API_JSON_BYTES);
  if (!data?.tweet) {
    throw new Error(data?.message || data?.error || '未找到该推文');
  }

  const tweet = data.tweet;
  const author = tweet.author?.screen_name || '';
  const items = [];
  const seenKeys = new Set();

  collectFxTweetMedia(tweet, items, seenKeys, false);
  if (tweet.quote) {
    collectFxTweetMedia(tweet.quote, items, seenKeys, true);
  }

  return {
    author,
    postUrl: buildCanonicalTweetUrl(author, tweetId),
    items,
    sourceUsed: 'FxTwitter',
  };
}

function collectVxTweetMedia(data, targetList, seenKeys, isQuote = false) {
  const list = Array.isArray(data?.media_extended) ? data.media_extended : [];
  const quoteAuthor = isQuote ? (data.user_screen_name || '') : '';
  const quoteId = isQuote ? String(data.tweetID || '') : '';

  for (const m of list) {
    if (targetList.length >= MAX_MEDIA_PER_POST) break;
    if (!m?.url) continue;
    const isVideo = m.type === 'video' || m.type === 'gif';
    const finalUrl = isVideo ? cleanMediaUrl(m.url) : toTwitterOrigUrl(m.url);
    if (!isAllowedMediaUrl(finalUrl, 'twitter')) continue;

    const mediaKey = buildMediaKey('twitter', finalUrl);
    if (seenKeys.has(mediaKey)) continue;
    seenKeys.add(mediaKey);

    const rawThumb = isVideo ? cleanMediaUrl(m.thumbnail_url || '') : '';
    const safeThumb = rawThumb && isAllowedMediaUrl(rawThumb, 'twitter') ? rawThumb : null;
    const rawPreview = isVideo ? safeThumb : toTwitterPreviewUrl(m.url);
    const safePreview = rawPreview && isAllowedMediaUrl(rawPreview, 'twitter') ? rawPreview : null;

    targetList.push({
      url: finalUrl,
      previewUrl: safePreview,
      type: isVideo ? 'video' : 'image',
      isGif: m.type === 'gif',
      isQuote,
      quoteAuthor,
      quoteId,
      thumbnail: safeThumb,
      width: Number(m.size?.width) || null,
      height: Number(m.size?.height) || null,
      mediaKey,
    });
  }
}

async function fetchTwitterFromVx(tweetId) {
  const resp = await fetchWithTimeout(`https://api.vxtwitter.com/Twitter/status/${tweetId}`);
  if (!resp.ok) {
    throw new Error(`VxTwitter API 请求失败 (${resp.status})`);
  }
  const data = await readResponseJsonWithLimit(resp, MAX_API_JSON_BYTES);
  if (!data || data.error) {
    throw new Error(data?.error || '未找到该推文');
  }

  const author = data.user_screen_name || '';
  const items = [];
  const seenKeys = new Set();

  collectVxTweetMedia(data, items, seenKeys, false);
  if (data.qrt) {
    collectVxTweetMedia(data.qrt, items, seenKeys, true);
  }

  return {
    author,
    postUrl: buildCanonicalTweetUrl(author, tweetId),
    items,
    sourceUsed: 'VxTwitter',
  };
}

async function parseTwitter(url) {
  const tweetId = extractTweetId(url);
  if (!tweetId) throw new Error('无法识别的 X/Twitter 链接格式');

  let result = null;
  let lastError = null;

  for (const fetcher of [fetchTwitterFromFx, fetchTwitterFromVx]) {
    try {
      result = await fetcher(tweetId);
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!result) {
    throw new Error(lastError?.message || '获取推文失败，请稍后重试');
  }

  let mainIdx = 0;
  let quoteIdx = 0;
  const authorPart = sanitizeFilenamePart(result.author || 'x', 'x');

  const urls = result.items.map((item) => {
    const ext = inferExtension(item.url, item.type);
    let filename;
    if (item.isQuote) {
      quoteIdx += 1;
      const qAuthor = sanitizeFilenamePart(item.quoteAuthor || 'quote', 'quote');
      const qId = /^\d+$/.test(item.quoteId) ? item.quoteId : tweetId;
      filename = `${qAuthor}_${qId}_q${quoteIdx}.${ext}`;
    } else {
      mainIdx += 1;
      filename = `${authorPart}_${tweetId}_${mainIdx}.${ext}`;
    }

    return {
      url: item.url,
      previewUrl: item.previewUrl || item.thumbnail || (item.type === 'image' ? item.url : null),
      filename,
      subDir: 'X',
      type: item.type,
      isGif: Boolean(item.isGif),
      isQuote: Boolean(item.isQuote),
      quoteAuthor: item.quoteAuthor || '',
      thumbnail: item.thumbnail,
      width: item.width,
      height: item.height,
      mediaKey: item.mediaKey,
    };
  });

  return {
    provider: 'twitter',
    postId: tweetId,
    postKey: `twitter:${tweetId}`,
    postUrl: result.postUrl,
    author: result.author,
    subDir: 'X',
    isFallbackCover: false,
    sourceUsed: result.sourceUsed,
    urls,
  };
}

// ==================== Instagram ====================

export function extractShortcode(input) {
  const s = String(input || '').trim();
  if (/\/stories\//i.test(s)) return null;
  const m = s.match(/instagram\.com\/(?:[^/?#]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
  return m ? m[1] : null;
}

/** shortcode -> 数字 mediaId（base64url 解码；超长合作/隐私短码取前 11 位） */
export function shortcodeToMediaId(shortcode) {
  const raw = String(shortcode || '').trim();
  if (!raw) return null;
  const code = raw.length > 15 ? raw.slice(0, 11) : raw;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let id = 0n;
  for (const ch of code) {
    const v = alphabet.indexOf(ch);
    if (v < 0) return null;
    id = id * 64n + BigInt(v);
  }
  return id.toString();
}

function igDisplayResources(node) {
  const res = node?.display_resources;
  if (!Array.isArray(res)) return null;
  return res
    .filter((r) => r?.src)
    .map((r) => ({
      width: Number(r.config_width || r.width) || 0,
      height: Number(r.config_height || r.height) || 0,
      url: r.src,
    }));
}

function igBestImage(node) {
  if (!node) return null;
  const candidates = [];
  if (Array.isArray(node.image_versions2?.candidates)) {
    for (const c of node.image_versions2.candidates) {
      if (c?.url) {
        candidates.push({
          url: c.url,
          width: Number(c.width) || 0,
          height: Number(c.height) || 0,
        });
      }
    }
  }
  const dispRes = igDisplayResources(node);
  if (dispRes) candidates.push(...dispRes);
  if (node.display_url) {
    candidates.push({
      url: node.display_url,
      width: Number(node.dimensions?.width || node.original_width) || 0,
      height: Number(node.dimensions?.height || node.original_height) || 0,
    });
  }
  return pickLargest(candidates);
}

function igIsVideo(node) {
  if (!node) return false;
  if (node.is_video === true) return true;
  if (node.media_type === 2) return true;
  if (node.__typename === 'XDTGraphVideo' || node.__typename === 'GraphVideo') return true;
  if (node.video_url) return true;
  return Array.isArray(node.video_versions) && node.video_versions.length > 0;
}

function igBestVideo(node) {
  if (!node) return null;
  const candidates = [];
  if (Array.isArray(node.video_versions)) {
    for (const v of node.video_versions) {
      if (v?.url) {
        candidates.push({
          url: v.url,
          width: Number(v.width) || 0,
          height: Number(v.height) || 0,
        });
      }
    }
  }
  if (node.video_url) {
    candidates.push({
      url: node.video_url,
      width: Number(node.dimensions?.width || node.original_width) || 0,
      height: Number(node.dimensions?.height || node.original_height) || 0,
    });
  }
  return pickLargest(candidates);
}

function igChildren(node) {
  const edges = node?.edge_sidecar_to_children?.edges;
  if (Array.isArray(edges) && edges.length > 0) {
    return edges.map((e) => e?.node).filter(Boolean);
  }
  if (Array.isArray(node?.carousel_media) && node.carousel_media.length > 0) {
    return node.carousel_media;
  }
  return null;
}

function igExtractAuthor(node) {
  return node?.user?.username || node?.owner?.username || '';
}

function igExpandNode(node, addMedia) {
  const children = igChildren(node);
  const list = children || [node];

  for (const child of list) {
    if (!child) continue;
    const itemId = child.pk || child.id || null;
    if (igIsVideo(child)) {
      const bestVid = igBestVideo(child);
      const bestCover = igBestImage(child);
      if (bestVid?.url) {
        addMedia({
          url: bestVid.url,
          type: 'video',
          thumbnail: bestCover?.url || null,
          width: bestVid.width || bestCover?.width || null,
          height: bestVid.height || bestCover?.height || null,
          explicitId: itemId,
        });
      } else if (bestCover?.url) {
        addMedia({
          url: bestCover.url,
          type: 'image',
          thumbnail: null,
          width: bestCover.width || null,
          height: bestCover.height || null,
          explicitId: itemId,
        });
      }
    } else {
      const bestImg = igBestImage(child);
      if (bestImg?.url) {
        addMedia({
          url: bestImg.url,
          type: 'image',
          thumbnail: null,
          width: bestImg.width || null,
          height: bestImg.height || null,
          explicitId: itemId,
        });
      }
    }
  }

  if (children) return { isCarousel: true, isSingleConclusive: false };
  const isKnownSingle =
    node.media_type === 1 ||
    node.media_type === 2 ||
    node.__typename === 'XDTGraphImage' ||
    node.__typename === 'GraphImage' ||
    node.__typename === 'XDTGraphVideo' ||
    node.__typename === 'GraphVideo';
  return { isCarousel: false, isSingleConclusive: isKnownSingle };
}

function igFindNodes(root, shortcode) {
  const found = [];
  const seen = new WeakSet();
  const stack = [root];
  let visited = 0;

  while (stack.length && visited < IG_MAX_NODES) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (seen.has(node)) continue;
    seen.add(node);
    visited += 1;

    if (!Array.isArray(node) && (node.code === shortcode || node.shortcode === shortcode)) {
      found.push(node);
    }
    for (const key in node) {
      const val = node[key];
      if (val && typeof val === 'object' && !seen.has(val)) {
        stack.push(val);
      }
    }
  }
  return found;
}

function igJsonBlobsFromHtml(html, shortcode) {
  const out = [];
  const re = /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  let guard = 0;
  while ((m = re.exec(html)) !== null && guard < 400) {
    guard += 1;
    const body = m[1];
    if (body && body.includes(shortcode)) out.push(body);
  }
  return out;
}

function igSliceBalanced(text, openIndex) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = openIndex; i < text.length; i += 1) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      continue;
    }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(openIndex, i + 1);
    }
  }
  return null;
}

async function parseInstagram(url) {
  const shortcode = extractShortcode(url);
  if (!shortcode) throw new Error('无法识别的 Instagram 链接格式（支持 /p/ /reel/ /tv/）');

  const mediaId = shortcodeToMediaId(shortcode);

  const mediaMap = new Map();
  let author = '';
  let singleConclusive = false;
  let hasCarousel = false;
  let sourceUsed = '';
  let isFallbackCover = false;

  const addMedia = ({ url: rawUrl, type, thumbnail, width, height, explicitId }) => {
    const clean = cleanMediaUrl(rawUrl);
    if (!isAllowedMediaUrl(clean, 'instagram')) return;

    const rawThumb = thumbnail ? cleanMediaUrl(thumbnail) : null;
    const cleanThumb = rawThumb && isAllowedMediaUrl(rawThumb, 'instagram') ? rawThumb : null;
    const mediaKey = buildMediaKey('instagram', clean, explicitId);
    const score = (width || 0) * (height || 1);

    const existing = mediaMap.get(mediaKey);
    if (existing) {
      const existingScore = (existing.width || 0) * (existing.height || 1);
      const shouldUpgrade =
        (existing.type !== 'video' && type === 'video') ||
        (existing.type === type && score > existingScore) ||
        (!existing.thumbnail && cleanThumb);
      if (shouldUpgrade) {
        mediaMap.set(mediaKey, {
          ...existing,
          url: score >= existingScore || type === 'video' ? clean : existing.url,
          type: type === 'video' ? 'video' : existing.type,
          thumbnail: cleanThumb || existing.thumbnail,
          width: Math.max(width || 0, existing.width || 0) || null,
          height: Math.max(height || 0, existing.height || 0) || null,
        });
      }
      return;
    }

    if (mediaMap.size >= MAX_MEDIA_PER_POST) return;
    mediaMap.set(mediaKey, {
      url: clean,
      type,
      thumbnail: cleanThumb,
      width: width || null,
      height: height || null,
      mediaKey,
    });
  };

  const isDone = () =>
    mediaMap.size >= MAX_MEDIA_PER_POST ||
    (hasCarousel && mediaMap.size >= 2) ||
    (singleConclusive && mediaMap.size >= 1);

  const absorbRoots = (roots, label) => {
    let matchedAny = false;
    for (const root of roots) {
      const nodes = igFindNodes(root, shortcode);
      for (const node of nodes) {
        matchedAny = true;
        if (!author) author = igExtractAuthor(node);
        const info = igExpandNode(node, addMedia);
        if (info.isCarousel) hasCarousel = true;
        if (info.isSingleConclusive && !hasCarousel) singleConclusive = true;
      }
    }
    if (matchedAny && mediaMap.size > 0 && !sourceUsed) {
      sourceUsed = label;
    }
  };

  // 策略 1: Instagram 内部 API
  if (mediaId) {
    try {
      const resp = await fetchWithTimeout(
        `https://www.instagram.com/api/v1/media/${mediaId}/info/`,
        {
          credentials: 'include',
          headers: {
            'Accept': '*/*',
            'X-IG-App-ID': IG_APP_ID,
            'X-IG-WWW-Claim': '0',
            'X-ASBD-ID': '129477',
          },
        }
      );
      if (resp.ok) {
        const data = await readResponseJsonWithLimit(resp, MAX_API_JSON_BYTES);
        const items = Array.isArray(data?.items) ? data.items : [];
        for (const item of items) {
          if (!author) author = igExtractAuthor(item);
          const info = igExpandNode(item, addMedia);
          if (info.isCarousel) hasCarousel = true;
          if (info.isSingleConclusive && !hasCarousel) singleConclusive = true;
        }
        if (mediaMap.size > 0) sourceUsed = 'IG API';
      }
    } catch { /* 走策略 2 */ }
  }

  let htmlCache = null;
  const fetchIgHtml = async (path) => {
    const resp = await fetchWithTimeout(
      `https://www.instagram.com${path}`,
      {
        credentials: 'include',
        headers: { 'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8' },
      },
      25000
    );
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return readResponseTextWithLimit(resp, MAX_IG_HTML_BYTES);
  };

  // 策略 2: 帖子 HTML 内嵌 JSON
  if (!isDone()) {
    try {
      htmlCache = await fetchIgHtml(`/p/${shortcode}/`);
      const roots = [];
      for (const body of igJsonBlobsFromHtml(htmlCache, shortcode)) {
        try { roots.push(JSON.parse(body)); } catch { /* skip */ }
      }
      absorbRoots(roots, 'IG HTML');
    } catch { /* 走策略 3 */ }
  }

  // 策略 3: Embed 页
  if (!isDone()) {
    try {
      const embedHtml = await fetchIgHtml(`/p/${shortcode}/embed/captioned/`);
      const roots = [];
      for (const body of igJsonBlobsFromHtml(embedHtml, shortcode)) {
        try { roots.push(JSON.parse(body)); } catch { /* skip */ }
      }
      const idx = embedHtml.indexOf('__additionalDataLoaded');
      if (idx !== -1) {
        const brace = embedHtml.indexOf('{', idx);
        if (brace !== -1) {
          const sliced = igSliceBalanced(embedHtml, brace);
          if (sliced) {
            try { roots.push(JSON.parse(sliced)); } catch { /* skip */ }
          }
        }
      }
      absorbRoots(roots, 'IG Embed');
    } catch { /* 走策略 4 */ }
  }

  // 策略 4: og:image 封面兜底
  if (mediaMap.size === 0) {
    try {
      const html = htmlCache || (await fetchIgHtml(`/p/${shortcode}/`));
      const og = html.match(/<meta\s+(?:property="og:image"\s+content="([^"]+)"|content="([^"]+)"\s+property="og:image")/i);
      const ogUrl = og && (og[1] || og[2]);
      if (ogUrl) {
        addMedia({ url: ogUrl, type: 'image', thumbnail: null, width: null, height: null, explicitId: null });
        if (mediaMap.size > 0) {
          sourceUsed = 'OG 封面兜底';
          isFallbackCover = true;
        }
      }
    } catch { /* ignore */ }
  }

  const authorPart = sanitizeFilenamePart(author || 'ig', 'ig');
  const urls = Array.from(mediaMap.values()).map((item, idx) => {
    const ext = inferExtension(item.url, item.type);
    return {
      url: item.url,
      previewUrl: item.type === 'video' ? item.thumbnail : item.url,
      filename: `${authorPart}_${shortcode}_${idx + 1}.${ext}`,
      subDir: 'IG',
      type: item.type,
      isGif: false,
      isQuote: false,
      quoteAuthor: '',
      thumbnail: item.thumbnail,
      width: item.width,
      height: item.height,
      mediaKey: item.mediaKey,
    };
  });

  return {
    provider: 'instagram',
    postId: shortcode,
    postKey: `instagram:${shortcode}`,
    postUrl: `https://www.instagram.com/p/${shortcode}/`,
    author,
    subDir: 'IG',
    isFallbackCover,
    sourceUsed: sourceUsed || 'Instagram',
    urls,
  };
}

// ==================== 统一入口 ====================

const parsers = [
  { name: 'Twitter / X', match: (url) => Boolean(extractTweetId(url)), parse: parseTwitter },
  { name: 'Instagram', match: (url) => Boolean(extractShortcode(url)), parse: parseInstagram },
];

export async function getMediaUrls(url) {
  const trimmed = String(url || '').trim();
  if (!trimmed) throw new Error('请输入帖子链接');

  for (const parser of parsers) {
    if (parser.match(trimmed)) {
      return parser.parse(trimmed);
    }
  }

  throw new Error('不支持该链接，目前支持 X(Twitter) 与 Instagram 帖子/Reels 链接');
}

export function isSupported(url) {
  const trimmed = String(url || '').trim();
  if (!trimmed) return false;
  return parsers.some((p) => p.match(trimmed));
}
