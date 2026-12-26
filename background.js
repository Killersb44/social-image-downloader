import {
  getMediaUrls,
  isSupported,
  sanitizeFilenamePart,
  sanitizeCategoryName,
  isAllowedMediaUrl,
  isAllowedMediaExtension,
  isAllowedPostUrl,
  MAX_MEDIA_PER_POST,
} from './platforms.js';

const SESSION_WINDOW_KEY = 'popupWindowId';
const SESSION_ACTIVE_URL_KEY = 'lastActivePostUrl';
const HISTORY_STORAGE_KEY = 'downloadHistory';
const FOLDER_SETTINGS_KEY = 'folderSettings';
const LEGACY_AI_SETTINGS_KEY = 'aiSettings';
const MAX_HISTORY_ITEMS = 500;
const DOWNLOAD_CONCURRENCY = 3;
const DOWNLOAD_TIMEOUT_MS = 180000;

export const DEFAULT_CATEGORIES = ['精选', '人像', '风景', '其他'];

export const DEFAULT_FOLDER_SETTINGS = {
  dirMode: 'category', // 'category' -> SocialImages/{分类}/ ; 'platform-category' -> SocialImages/{X|IG}/{分类}/
  defaultCategory: '未分类',
  categories: [...DEFAULT_CATEGORIES],
};

// ====== 工具：向弹窗广播消息（弹窗已关闭时静默忽略）======

function notifyPopup(payload) {
  try {
    chrome.runtime.sendMessage(payload).catch(() => {});
  } catch { /* ignore */ }
}

// ====== 分类目录设置管理 ======

export function normalizeFolderSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const categories = [];
  const seen = new Set();

  if (Array.isArray(src.categories)) {
    for (const entry of src.categories) {
      const name = sanitizeCategoryName(typeof entry === 'string' ? entry : entry?.name, '');
      if (!name || name === '未分类' || seen.has(name)) continue;
      seen.add(name);
      categories.push(name);
    }
  }
  if (categories.length === 0) {
    categories.push(...DEFAULT_CATEGORIES);
  }

  const rawDefault = sanitizeCategoryName(src.defaultCategory, '未分类');
  const defaultCategory =
    rawDefault === '未分类' || categories.includes(rawDefault) ? rawDefault : '未分类';

  return {
    dirMode: src.dirMode === 'platform-category' ? 'platform-category' : 'category',
    defaultCategory,
    categories,
  };
}

async function readFolderSettings() {
  try {
    const res = await chrome.storage.local.get([FOLDER_SETTINGS_KEY, LEGACY_AI_SETTINGS_KEY]);
    if (res[FOLDER_SETTINGS_KEY]) {
      if (res[LEGACY_AI_SETTINGS_KEY]) {
        chrome.storage.local.remove(LEGACY_AI_SETTINGS_KEY).catch(() => {});
      }
      return normalizeFolderSettings(res[FOLDER_SETTINGS_KEY]);
    }

    if (res[LEGACY_AI_SETTINGS_KEY]) {
      const migrated = normalizeFolderSettings(res[LEGACY_AI_SETTINGS_KEY]);
      await chrome.storage.local.set({ [FOLDER_SETTINGS_KEY]: migrated });
      chrome.storage.local.remove(LEGACY_AI_SETTINGS_KEY).catch(() => {});
      return migrated;
    }

    return normalizeFolderSettings(null);
  } catch {
    return normalizeFolderSettings(null);
  }
}

async function saveFolderSettings(raw) {
  const normalized = normalizeFolderSettings(raw);
  await chrome.storage.local.set({ [FOLDER_SETTINGS_KEY]: normalized });
  chrome.storage.local.remove(LEGACY_AI_SETTINGS_KEY).catch(() => {});
  return normalized;
}

// ====== 窗口与图库整理页管理 ======

async function getStoredWindowId() {
  try {
    const res = await chrome.storage.session.get(SESSION_WINDOW_KEY);
    return typeof res[SESSION_WINDOW_KEY] === 'number' ? res[SESSION_WINDOW_KEY] : null;
  } catch {
    return null;
  }
}

async function setStoredWindowId(windowId) {
  try {
    if (windowId === null) {
      await chrome.storage.session.remove(SESSION_WINDOW_KEY);
    } else {
      await chrome.storage.session.set({ [SESSION_WINDOW_KEY]: windowId });
    }
  } catch { /* ignore */ }
}

async function setLastActivePostUrl(url) {
  try {
    if (url && isAllowedPostUrl(url) && isSupported(url)) {
      await chrome.storage.session.set({ [SESSION_ACTIVE_URL_KEY]: url });
    }
  } catch { /* ignore */ }
}

/**
 * 仅查看最近聚焦的单个普通窗口的活动标签页（不遍历后台全部窗口）
 */
async function findActivePostUrl() {
  try {
    if (typeof chrome.windows.getLastFocused === 'function') {
      const win = await chrome.windows.getLastFocused({ populate: true, windowTypes: ['normal'] });
      const activeTab = (win?.tabs || []).find((t) => t.active);
      if (activeTab?.url && isAllowedPostUrl(activeTab.url) && isSupported(activeTab.url)) {
        return activeTab.url;
      }
    }
  } catch { /* ignore */ }

  try {
    const res = await chrome.storage.session.get(SESSION_ACTIVE_URL_KEY);
    const saved = res[SESSION_ACTIVE_URL_KEY];
    if (saved && isAllowedPostUrl(saved) && isSupported(saved)) return saved;
  } catch { /* ignore */ }

  return null;
}

async function openOrganizerTab() {
  const organizerUrl = chrome.runtime.getURL('organizer.html');
  try {
    const tabs = await chrome.tabs.query({ url: organizerUrl });
    if (tabs && tabs.length > 0) {
      const target = tabs[0];
      await chrome.tabs.update(target.id, { active: true });
      if (typeof target.windowId === 'number') {
        await chrome.windows.update(target.windowId, { focused: true });
      }
      return;
    }
  } catch { /* ignore */ }
  await chrome.tabs.create({ url: organizerUrl });
}

chrome.action.onClicked.addListener(async (tab) => {
  const tabUrl = tab?.url && isAllowedPostUrl(tab.url) && isSupported(tab.url) ? tab.url : null;
  if (tabUrl) {
    await setLastActivePostUrl(tabUrl);
  }

  const existingId = await getStoredWindowId();
  if (existingId !== null) {
    try {
      await chrome.windows.get(existingId);
      await chrome.windows.update(existingId, { focused: true });
      if (tabUrl) {
        notifyPopup({ action: 'active-tab-url', url: tabUrl });
      }
      return;
    } catch {
      await setStoredWindowId(null);
    }
  }

  const win = await chrome.windows.create({
    url: 'popup.html',
    type: 'popup',
    width: 560,
    height: 740,
  });
  await setStoredWindowId(win.id ?? null);
});

chrome.windows.onRemoved.addListener(async (windowId) => {
  const existingId = await getStoredWindowId();
  if (windowId === existingId) {
    await setStoredWindowId(null);
  }
});

// ====== 下载历史管理（串行队列防止并发写竞争）======

let historyQueue = Promise.resolve();

function enqueueHistoryOp(task) {
  const next = historyQueue.then(task, task);
  historyQueue = next.catch(() => {});
  return next;
}

async function readHistoryList() {
  const res = await chrome.storage.local.get(HISTORY_STORAGE_KEY);
  return Array.isArray(res[HISTORY_STORAGE_KEY]) ? res[HISTORY_STORAGE_KEY] : [];
}

async function writeHistoryList(list) {
  await chrome.storage.local.set({
    [HISTORY_STORAGE_KEY]: list.slice(0, MAX_HISTORY_ITEMS),
  });
}

async function getPostHistory(postKey) {
  if (!postKey) return null;
  const list = await readHistoryList();
  return list.find((entry) => entry.postKey === postKey) || null;
}

function recordDownloadedItem(postMeta, mediaKey, category = '') {
  return enqueueHistoryOp(async () => {
    if (!postMeta?.postKey || !mediaKey) return null;
    const list = await readHistoryList();
    const idx = list.findIndex((entry) => entry.postKey === postMeta.postKey);
    const safePostUrl = isAllowedPostUrl(postMeta.postUrl) ? postMeta.postUrl : '';

    let entry;
    if (idx !== -1) {
      entry = list[idx];
      list.splice(idx, 1);
    } else {
      entry = {
        postKey: postMeta.postKey,
        provider: postMeta.provider,
        postId: postMeta.postId,
        postUrl: safePostUrl,
        author: postMeta.author || '',
        totalCount: Number(postMeta.totalCount) || 0,
        downloadedKeys: [],
        categoryMap: {},
        downloadedAt: Date.now(),
      };
    }

    const keySet = new Set(Array.isArray(entry.downloadedKeys) ? entry.downloadedKeys : []);
    keySet.add(mediaKey);
    entry.downloadedKeys = Array.from(keySet);
    if (!entry.categoryMap || typeof entry.categoryMap !== 'object') {
      entry.categoryMap = {};
    }
    if (category) {
      entry.categoryMap[mediaKey] = category;
    }
    entry.downloadedAt = Date.now();
    if (postMeta.author) entry.author = postMeta.author;
    if (safePostUrl) entry.postUrl = safePostUrl;
    if (Number(postMeta.totalCount) > 0) {
      entry.totalCount = Math.max(entry.totalCount || 0, Number(postMeta.totalCount));
    }

    list.unshift(entry);
    await writeHistoryList(list);
    return entry;
  });
}

function deleteHistoryEntry(postKey) {
  return enqueueHistoryOp(async () => {
    const list = await readHistoryList();
    const filtered = list.filter((entry) => entry.postKey !== postKey);
    await writeHistoryList(filtered);
    return filtered;
  });
}

function clearAllHistory() {
  return enqueueHistoryOp(async () => {
    await writeHistoryList([]);
    return [];
  });
}

// ====== 真实下载状态追踪（chrome.downloads.onChanged）======

const pendingDownloads = new Map();

function formatDownloadError(code) {
  const map = {
    USER_CANCELED: '已取消下载',
    USER_SHUTDOWN: '浏览器正在关闭',
    NETWORK_FAILED: '网络连接失败',
    NETWORK_TIMEOUT: '下载超时',
    NETWORK_DISCONNECTED: '网络已断开',
    NETWORK_SERVER_DOWN: '服务器无响应',
    SERVER_FAILED: '服务器响应失败',
    SERVER_BAD_CONTENT: '无法获取文件内容',
    SERVER_UNAUTHORIZED: '需要登录权限 (401)',
    SERVER_FORBIDDEN: '服务器拒绝访问 (403)',
    SERVER_NO_RANGE: '服务器不支持下载范围',
    FILE_FAILED: '文件写入失败',
    FILE_ACCESS_DENIED: '文件写入权限不足',
    FILE_NO_SPACE: '磁盘空间不足',
    FILE_NAME_TOO_LONG: '文件名过长',
    FILE_TOO_LARGE: '文件过大',
    FILE_BLOCKED: '文件被浏览器拦截',
  };
  return map[code] || code || '下载中断';
}

function settleDownload(downloadId, outcome) {
  const waiter = pendingDownloads.get(downloadId);
  if (!waiter) return;
  clearTimeout(waiter.timer);
  pendingDownloads.delete(downloadId);
  waiter.resolve(outcome);
}

chrome.downloads.onChanged.addListener((delta) => {
  if (!pendingDownloads.has(delta.id)) return;
  const nextState = delta.state?.current;
  if (nextState === 'complete') {
    settleDownload(delta.id, { ok: true });
  } else if (nextState === 'interrupted') {
    settleDownload(delta.id, {
      ok: false,
      error: formatDownloadError(delta.error?.current),
    });
  }
});

function waitForDownloadCompletion(downloadId) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      settleDownload(downloadId, { ok: false, error: '下载等待超时，请检查浏览器下载记录' });
    }, DOWNLOAD_TIMEOUT_MS);

    pendingDownloads.set(downloadId, { resolve, timer });

    chrome.downloads.search({ id: downloadId }, (items) => {
      if (chrome.runtime.lastError || !items || items.length === 0) return;
      const item = items[0];
      if (item.state === 'complete') {
        settleDownload(downloadId, { ok: true });
      } else if (item.state === 'interrupted') {
        settleDownload(downloadId, {
          ok: false,
          error: formatDownloadError(item.error),
        });
      }
    });
  });
}

/**
 * 校验并构建下载相对路径（强制限制为图片/视频白名单扩展名）
 */
export function buildDownloadRelativePath(item, dirMode = 'category') {
  const parts = String(item.filename || 'media.jpg').split('.');
  const rawExt = parts.length > 1 ? parts.pop().toLowerCase() : '';
  if (!isAllowedMediaExtension(rawExt)) {
    throw new Error(`不允许的文件扩展名: .${rawExt || '未知'}`);
  }
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
  const stem = sanitizeFilenamePart(parts.join('.'), 'media');
  const safeCat = sanitizeCategoryName(item.category, '未分类');

  if (dirMode === 'platform-category') {
    const safePlatform = item.subDir === 'IG' ? 'IG' : 'X';
    return `SocialImages/${safePlatform}/${safeCat}/${stem}.${ext}`;
  }

  return `SocialImages/${safeCat}/${stem}.${ext}`;
}

function startChromeDownload(item, dirMode) {
  // 下载层二次强制校验媒体域名白名单与扩展名白名单
  if (!isAllowedMediaUrl(item.url)) {
    return Promise.reject(new Error('已拦截：媒体链接不在受信任的 X / Instagram 图床白名单内'));
  }

  let fullPath;
  try {
    fullPath = buildDownloadRelativePath(item, dirMode);
  } catch (err) {
    return Promise.reject(err);
  }

  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      {
        url: item.url,
        filename: fullPath,
        conflictAction: 'uniquify',
        saveAs: false,
      },
      (downloadId) => {
        if (chrome.runtime.lastError || typeof downloadId !== 'number') {
          reject(new Error(chrome.runtime.lastError?.message || '无法发起下载'));
        } else {
          resolve({ downloadId, savedPath: fullPath });
        }
      }
    );
  });
}

async function downloadAndTrackOne(item, postMeta, dirMode) {
  notifyPopup({
    action: 'download-progress',
    index: item.index,
    mediaKey: item.mediaKey,
    status: 'downloading',
  });

  try {
    const { downloadId, savedPath } = await startChromeDownload(item, dirMode);
    const outcome = await waitForDownloadCompletion(downloadId);
    if (outcome.ok) {
      const catName = sanitizeCategoryName(item.category, '未分类');
      await recordDownloadedItem(postMeta, item.mediaKey, catName);
      notifyPopup({
        action: 'download-progress',
        index: item.index,
        mediaKey: item.mediaKey,
        status: 'done',
      });
      return {
        index: item.index,
        mediaKey: item.mediaKey,
        filename: item.filename,
        savedPath,
        category: catName,
        success: true,
        id: downloadId,
      };
    }

    notifyPopup({
      action: 'download-progress',
      index: item.index,
      mediaKey: item.mediaKey,
      status: 'error',
      error: outcome.error,
    });
    return { index: item.index, mediaKey: item.mediaKey, filename: item.filename, success: false, error: outcome.error };
  } catch (err) {
    const errMsg = err?.message || '下载失败';
    notifyPopup({
      action: 'download-progress',
      index: item.index,
      mediaKey: item.mediaKey,
      status: 'error',
      error: errMsg,
    });
    return { index: item.index, mediaKey: item.mediaKey, filename: item.filename, success: false, error: errMsg };
  }
}

async function handleDownload(postMeta, items) {
  const settings = await readFolderSettings();
  const dirMode = settings.dirMode || 'category';
  const rawQueue = Array.isArray(items) ? items : [];
  if (rawQueue.length > MAX_MEDIA_PER_POST) {
    throw new Error(`单次下载数量超过上限（最多 ${MAX_MEDIA_PER_POST} 项）`);
  }

  const queue = [...rawQueue];
  const results = new Array(queue.length);
  let cursor = 0;

  async function worker() {
    while (cursor < queue.length) {
      const slot = cursor;
      cursor += 1;
      results[slot] = await downloadAndTrackOne(queue[slot], postMeta, dirMode);
    }
  }

  const workerCount = Math.min(DOWNLOAD_CONCURRENCY, queue.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const historyEntry = postMeta?.postKey ? await getPostHistory(postMeta.postKey) : null;
  return { results, historyEntry, dirMode };
}

// ====== 业务处理 ======

async function handleFetchMedia(url) {
  const trimmed = String(url || '').trim();
  if (!trimmed) throw new Error('请输入帖子链接');

  const mediaData = await getMediaUrls(trimmed);
  const historyEntry = await getPostHistory(mediaData.postKey);
  return {
    ...mediaData,
    history: historyEntry
      ? {
          downloadedKeys: historyEntry.downloadedKeys || [],
          categoryMap: historyEntry.categoryMap || {},
          downloadedAt: historyEntry.downloadedAt || null,
        }
      : null,
  };
}

// ====== 消息路由 ======

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.action) return false;

  if (message.action === 'fetch-media') {
    handleFetchMedia(message.url)
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'download') {
    handleDownload(message.postMeta, message.items)
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'get-folder-settings') {
    readFolderSettings()
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'save-folder-settings') {
    saveFolderSettings(message.settings)
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'open-organizer') {
    openOrganizerTab()
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'get-active-post-url') {
    findActivePostUrl()
      .then((url) => sendResponse({ success: true, url }))
      .catch(() => sendResponse({ success: true, url: null }));
    return true;
  }

  if (message.action === 'get-history') {
    readHistoryList()
      .then((list) => sendResponse({ success: true, data: list }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'delete-history-item') {
    deleteHistoryEntry(message.postKey)
      .then((list) => sendResponse({ success: true, data: list }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'clear-history') {
    clearAllHistory()
      .then((list) => sendResponse({ success: true, data: list }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.action === 'check-support') {
    sendResponse({ supported: isSupported(message.url) });
    return true;
  }

  return false;
});
