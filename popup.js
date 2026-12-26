// DOM refs
const urlInput = document.getElementById('urlInput');
const clearBtn = document.getElementById('clearBtn');
const fetchBtn = document.getElementById('fetchBtn');
const currentTabBtn = document.getElementById('currentTabBtn');
const organizerBtn = document.getElementById('organizerBtn');
const historyToggleBtn = document.getElementById('historyToggleBtn');
const historyBadge = document.getElementById('historyBadge');
const settingsToggleBtn = document.getElementById('settingsToggleBtn');

const tabHint = document.getElementById('tabHint');
const tabHintText = document.getElementById('tabHintText');
const tabHintFillBtn = document.getElementById('tabHintFillBtn');
const tabHintCloseBtn = document.getElementById('tabHintCloseBtn');

const statusEl = document.getElementById('status');
const emptyState = document.getElementById('emptyState');
const previewArea = document.getElementById('previewArea');
const postPlatformTag = document.getElementById('postPlatformTag');
const postAuthorText = document.getElementById('postAuthorText');
const selectionSummary = document.getElementById('selectionSummary');
const selectAllBtn = document.getElementById('selectAllBtn');
const invertSelectBtn = document.getElementById('invertSelectBtn');
const selectNoneBtn = document.getElementById('selectNoneBtn');
const quickCatPills = document.getElementById('quickCatPills');
const imageGrid = document.getElementById('imageGrid');

const actionBar = document.getElementById('actionBar');
const downloadAllBtn = document.getElementById('downloadAllBtn');
const downloadLabel = document.getElementById('downloadLabel');
const retryFailedBtn = document.getElementById('retryFailedBtn');
const failedCountEl = document.getElementById('failedCount');

// History drawer refs
const historyBackdrop = document.getElementById('historyBackdrop');
const historyDrawer = document.getElementById('historyDrawer');
const historyTotalText = document.getElementById('historyTotalText');
const historyListEl = document.getElementById('historyList');
const clearHistoryBtn = document.getElementById('clearHistoryBtn');
const closeHistoryBtn = document.getElementById('closeHistoryBtn');

// Settings drawer refs
const settingsBackdrop = document.getElementById('settingsBackdrop');
const settingsDrawer = document.getElementById('settingsDrawer');
const closeSettingsBtn = document.getElementById('closeSettingsBtn');
const dirModeSelect = document.getElementById('dirModeSelect');
const defaultCatSelect = document.getElementById('defaultCatSelect');
const resetCatsBtn = document.getElementById('resetCatsBtn');
const addCatBtn = document.getElementById('addCatBtn');
const catEditorList = document.getElementById('catEditorList');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');

// Lightbox refs
const lightbox = document.getElementById('lightbox');
const lbCounter = document.getElementById('lbCounter');
const lbFilename = document.getElementById('lbFilename');
const lbSubmeta = document.getElementById('lbSubmeta');
const lbDownloadedBadge = document.getElementById('lbDownloadedBadge');
const lbCloseBtn = document.getElementById('lbCloseBtn');
const lbPrevBtn = document.getElementById('lbPrevBtn');
const lbNextBtn = document.getElementById('lbNextBtn');
const lbMediaContainer = document.getElementById('lbMediaContainer');
const lbCategorySelect = document.getElementById('lbCategorySelect');
const lbSelectBtn = document.getElementById('lbSelectBtn');
const lbDownloadOneBtn = document.getElementById('lbDownloadOneBtn');
const lbDownloadOneLabel = document.getElementById('lbDownloadOneLabel');

const FALLBACK_DEFAULT_CATEGORIES = ['精选', '人像', '风景', '其他'];
const CAT_COLORS = ['#ff7eb6', '#66c2ff', '#f0b44c', '#5ee2a5', '#b794ff', '#ff9e7d'];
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

function isSafePostUrl(rawUrl) {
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

function isSafeMediaUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    return (
      h === 'pbs.twimg.com' ||
      h === 'video.twimg.com' ||
      h === 'cdninstagram.com' ||
      h.endsWith('.cdninstagram.com') ||
      h === 'fbcdn.net' ||
      h.endsWith('.fbcdn.net')
    );
  } catch {
    return false;
  }
}

// === App State ===
let folderSettings = {
  dirMode: 'category',
  defaultCategory: '未分类',
  categories: [...FALLBACK_DEFAULT_CATEGORIES],
};

let currentPost = null;
let currentMedia = [];
let historyCache = [];
let detectedTabUrl = null;
let dismissedTabUrl = null;
let lightboxIndex = -1;
let parseToken = 0;
let isFetching = false;
let clearHistoryConfirmTimer = null;

// === Category Helpers ===

function getCategoryNames() {
  return Array.isArray(folderSettings.categories) && folderSettings.categories.length > 0
    ? folderSettings.categories
    : FALLBACK_DEFAULT_CATEGORIES;
}

function colorForCategory(name) {
  if (!name || name === '未分类') return '#6e7394';
  const names = getCategoryNames();
  const idx = names.indexOf(name);
  if (idx >= 0) return CAT_COLORS[idx % CAT_COLORS.length];
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return CAT_COLORS[hash % CAT_COLORS.length];
}

function populateCategoryOptions(selectEl, currentValue) {
  selectEl.replaceChildren();
  const names = getCategoryNames();
  const optionSet = new Set(names);

  if (currentValue && currentValue !== '未分类' && !optionSet.has(currentValue)) {
    const extra = document.createElement('option');
    extra.value = currentValue;
    extra.textContent = `📁 ${currentValue}`;
    selectEl.appendChild(extra);
  }

  for (const name of names) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = `📁 ${name}`;
    selectEl.appendChild(opt);
  }

  const uncat = document.createElement('option');
  uncat.value = '未分类';
  uncat.textContent = '📁 未分类';
  selectEl.appendChild(uncat);
  selectEl.value = currentValue || '未分类';
}

function renderQuickCatPills() {
  quickCatPills.replaceChildren();
  const names = [...getCategoryNames(), '未分类'];

  const activeTargets = currentMedia.filter((m) => m.selected);
  const checkTargets = activeTargets.length > 0 ? activeTargets : currentMedia;
  const unifiedCat =
    checkTargets.length > 0 && checkTargets.every((m) => m.category === checkTargets[0].category)
      ? checkTargets[0].category
      : null;

  for (const name of names) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = `quick-cat-pill${unifiedCat === name ? ' active' : ''}`;
    pill.title = activeTargets.length > 0
      ? `将已选的 ${activeTargets.length} 项归入「${name}」`
      : `将全部项目归入「${name}」`;

    const dot = document.createElement('span');
    dot.className = 'cat-dot';
    dot.style.background = colorForCategory(name);
    pill.appendChild(dot);

    const txt = document.createElement('span');
    txt.textContent = name;
    pill.appendChild(txt);

    pill.addEventListener('click', () => {
      const selected = currentMedia.filter((m) => m.selected);
      const targets = selected.length > 0 ? selected : currentMedia;
      targets.forEach((m) => setItemCategory(m.index, name));
      renderQuickCatPills();
    });

    quickCatPills.appendChild(pill);
  }
}

// === Status & Helpers ===

function showStatus(msg, type = 'info') {
  statusEl.className = `status status-${type}`;
  statusEl.textContent = msg;
  statusEl.classList.remove('hidden');
}

function showLoadingStatus(msg = '正在解析帖子媒体...') {
  statusEl.className = 'status status-info';
  statusEl.replaceChildren();
  const spin = document.createElement('span');
  spin.className = 'spinner';
  statusEl.appendChild(spin);
  statusEl.appendChild(document.createTextNode(msg));
  statusEl.classList.remove('hidden');
}

function hideStatus() {
  statusEl.classList.add('hidden');
  statusEl.replaceChildren();
}

function setFetching(loading) {
  isFetching = loading;
  fetchBtn.disabled = loading;
  fetchBtn.textContent = loading ? '解析中...' : '解析';
}

function formatRelativeTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 3600 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  if (d.getFullYear() === now.getFullYear()) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function mediaTypeBadgeText(item) {
  if (item.type === 'video') return item.isGif ? 'GIF' : 'MP4';
  const ext = (item.filename.split('.').pop() || 'img').toUpperCase();
  return ext === 'JPEG' ? 'JPG' : ext;
}

// === Active Tab Hint ===

function renderTabHint() {
  const inputVal = urlInput.value.trim();
  if (!detectedTabUrl || detectedTabUrl === dismissedTabUrl || detectedTabUrl === inputVal) {
    tabHint.classList.add('hidden');
    return;
  }
  const cleanDisplay = detectedTabUrl.replace(/^https?:\/\/(?:www\.)?/i, '').split('?')[0];
  tabHintText.textContent = `当前页：${cleanDisplay}`;
  tabHintText.title = detectedTabUrl;
  tabHint.classList.remove('hidden');
}

async function refreshActiveTabUrl(autoUseIfClicked = false) {
  try {
    const resp = await chrome.runtime.sendMessage({ action: 'get-active-post-url' });
    const url = resp?.url || null;
    detectedTabUrl = url;
    if (autoUseIfClicked) {
      if (url) {
        urlInput.value = url;
        clearBtn.classList.remove('hidden');
        tabHint.classList.add('hidden');
        await handleFetch();
      } else {
        showStatus('当前浏览器活动标签页不是 X / Instagram 帖子页', 'info');
      }
      return;
    }
    renderTabHint();
  } catch {
    if (autoUseIfClicked) {
      showStatus('无法读取当前标签页链接', 'error');
    }
  }
}

// === Toolbar & Action Bar ===

function updateToolbarAndActions() {
  const total = currentMedia.length;
  if (total === 0) {
    actionBar.classList.add('hidden');
    return;
  }

  const selectedCount = currentMedia.filter((m) => m.selected).length;
  const downloadedCount = currentMedia.filter((m) => m.alreadyDownloaded).length;
  const failedCount = currentMedia.filter((m) => m.dlState === 'error').length;
  const downloadingCount = currentMedia.filter((m) => m.dlState === 'downloading').length;

  const summaryParts = [`共 ${total} 项`, `已选 ${selectedCount} 项`];
  if (downloadedCount > 0) summaryParts.push(`${downloadedCount} 项已下过`);
  selectionSummary.textContent = summaryParts.join(' · ');

  actionBar.classList.remove('hidden');

  if (failedCount > 0 && downloadingCount === 0) {
    failedCountEl.textContent = String(failedCount);
    retryFailedBtn.classList.remove('hidden');
    retryFailedBtn.disabled = false;
  } else {
    retryFailedBtn.classList.add('hidden');
  }

  if (downloadingCount > 0) {
    downloadAllBtn.disabled = true;
    downloadLabel.textContent = `下载中 (${downloadingCount})...`;
  } else if (selectedCount === 0) {
    downloadAllBtn.disabled = true;
    downloadLabel.textContent = '请选择要下载的媒体';
  } else {
    downloadAllBtn.disabled = false;
    downloadLabel.textContent =
      selectedCount === total ? `全部下载 (${total})` : `下载选中 (${selectedCount})`;
  }

  renderQuickCatPills();
}

// === Grid Rendering ===

function createPlaceholder(label, isVideo) {
  const box = document.createElement('div');
  box.className = 'media-placeholder';
  const icon = document.createElement('div');
  icon.className = 'media-placeholder-icon';
  icon.textContent = isVideo ? '🎬' : '🖼';
  const text = document.createElement('div');
  text.textContent = label;
  box.appendChild(icon);
  box.appendChild(text);
  return box;
}

function createCardElement(item) {
  const div = document.createElement('div');
  div.className = 'img-item';
  div.dataset.index = String(item.index);

  const mediaBox = document.createElement('div');
  mediaBox.className = 'img-media-box';

  const isVideo = item.type === 'video';
  const rawThumb = isVideo ? item.thumbnail : (item.previewUrl || item.url);
  const thumbUrl = isSafeMediaUrl(rawThumb) ? rawThumb : null;

  if (thumbUrl) {
    const img = document.createElement('img');
    img.alt = `媒体 ${item.index + 1}`;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      if (!isVideo && img.src !== item.url && isSafeMediaUrl(item.url)) {
        img.src = item.url;
        return;
      }
      img.replaceWith(createPlaceholder(isVideo ? '视频封面加载失败' : '缩略图加载失败', isVideo));
    });
    img.src = thumbUrl;
    mediaBox.appendChild(img);
  } else {
    mediaBox.appendChild(createPlaceholder(isVideo ? '点击试看视频' : '无预览图', isVideo));
  }

  if (isVideo && thumbUrl) {
    const play = document.createElement('div');
    play.className = 'video-play-overlay';
    play.textContent = '▶';
    mediaBox.appendChild(play);
  }

  const checkBtn = document.createElement('button');
  checkBtn.type = 'button';
  checkBtn.className = 'img-check-btn';
  checkBtn.title = '切换选中';
  checkBtn.setAttribute('aria-label', `选择第 ${item.index + 1} 项`);

  const checkBox = document.createElement('span');
  checkBox.className = 'img-check';
  checkBtn.appendChild(checkBox);

  checkBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleItem(item.index);
  });
  mediaBox.appendChild(checkBtn);

  const topRight = document.createElement('div');
  topRight.className = 'img-top-right';

  const dlBadge = document.createElement('span');
  dlBadge.className = 'badge-downloaded hidden';
  dlBadge.textContent = '已下载';
  topRight.appendChild(dlBadge);

  const idxBadge = document.createElement('span');
  idxBadge.className = 'img-index';
  idxBadge.textContent = `#${item.index + 1}`;
  topRight.appendChild(idxBadge);
  mediaBox.appendChild(topRight);

  const bottomLeft = document.createElement('div');
  bottomLeft.className = 'img-bottom-left';

  if (item.isQuote) {
    const qBadge = document.createElement('span');
    qBadge.className = 'img-quote-badge';
    qBadge.textContent = '引用';
    bottomLeft.appendChild(qBadge);
  }

  if (item.width && item.height) {
    const dimBadge = document.createElement('span');
    dimBadge.className = 'img-dim-badge';
    dimBadge.textContent = `${item.width}×${item.height}`;
    bottomLeft.appendChild(dimBadge);
  }
  if (bottomLeft.childElementCount > 0) {
    mediaBox.appendChild(bottomLeft);
  }

  const typeBadge = document.createElement('span');
  typeBadge.className = `img-type-badge ${isVideo ? 'video' : 'image'}`;
  typeBadge.textContent = mediaTypeBadgeText(item);
  mediaBox.appendChild(typeBadge);

  const dlOverlay = document.createElement('div');
  dlOverlay.className = 'dl-overlay hidden';
  mediaBox.appendChild(dlOverlay);

  mediaBox.addEventListener('click', () => {
    openLightbox(item.index);
  });
  div.appendChild(mediaBox);

  // Card bottom category selector
  const catBar = document.createElement('div');
  catBar.className = 'card-cat-bar';

  const catDot = document.createElement('span');
  catDot.className = 'cat-dot';
  catBar.appendChild(catDot);

  const catSelect = document.createElement('select');
  catSelect.className = 'card-cat-select';
  catSelect.title = '选择此项保存的分类文件夹';
  catSelect.addEventListener('click', (e) => e.stopPropagation());
  catSelect.addEventListener('change', (e) => {
    e.stopPropagation();
    setItemCategory(item.index, catSelect.value);
    renderQuickCatPills();
  });
  catBar.appendChild(catSelect);
  div.appendChild(catBar);

  syncCardElement(div, item);
  return div;
}

function syncCardElement(cardEl, item) {
  cardEl.classList.toggle('selected', item.selected);
  cardEl.classList.toggle('deselected', !item.selected);

  const checkBox = cardEl.querySelector('.img-check');
  if (checkBox) {
    checkBox.classList.toggle('checked', item.selected);
    checkBox.textContent = item.selected ? '✓' : '';
  }

  const dlBadge = cardEl.querySelector('.badge-downloaded');
  if (dlBadge) {
    dlBadge.classList.toggle('hidden', !item.alreadyDownloaded);
  }

  const catDot = cardEl.querySelector('.cat-dot');
  const catSelect = cardEl.querySelector('.card-cat-select');
  if (catDot && catSelect) {
    catDot.style.background = colorForCategory(item.category);
    populateCategoryOptions(catSelect, item.category || '未分类');
  }

  const dlOverlay = cardEl.querySelector('.dl-overlay');
  if (dlOverlay) {
    dlOverlay.replaceChildren();
    dlOverlay.className = 'dl-overlay hidden';

    if (item.dlState === 'downloading') {
      dlOverlay.className = 'dl-overlay state-downloading';
      const spin = document.createElement('span');
      spin.className = 'spinner';
      const txt = document.createElement('div');
      txt.className = 'dl-overlay-text';
      txt.textContent = '下载中...';
      dlOverlay.appendChild(spin);
      dlOverlay.appendChild(txt);
    } else if (item.dlState === 'error') {
      dlOverlay.className = 'dl-overlay state-error';
      const txt = document.createElement('div');
      txt.className = 'dl-overlay-text';
      txt.textContent = '下载失败';
      const err = document.createElement('div');
      err.className = 'dl-overlay-err';
      err.textContent = item.dlError || '未知错误';
      err.title = item.dlError || '';
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn-card-retry';
      retryBtn.textContent = '重试';
      retryBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        downloadItems([item]);
      });
      dlOverlay.appendChild(txt);
      dlOverlay.appendChild(err);
      dlOverlay.appendChild(retryBtn);
    }
  }
}

function updateCardByIndex(idx) {
  const item = currentMedia[idx];
  if (!item) return;
  const cardEl = imageGrid.querySelector(`.img-item[data-index="${idx}"]`);
  if (cardEl) syncCardElement(cardEl, item);
}

function setItemCategory(idx, category) {
  const item = currentMedia[idx];
  if (!item) return;
  item.category = category || '未分类';
  updateCardByIndex(idx);
  if (lightboxIndex === idx) syncLightboxMeta();
}

function renderGrid() {
  imageGrid.replaceChildren();
  const frag = document.createDocumentFragment();
  for (const item of currentMedia) {
    frag.appendChild(createCardElement(item));
  }
  imageGrid.appendChild(frag);
}

function showPreview(postData) {
  currentPost = {
    provider: postData.provider,
    postId: postData.postId,
    postKey: postData.postKey,
    postUrl: postData.postUrl,
    author: postData.author,
    subDir: postData.subDir,
    isFallbackCover: Boolean(postData.isFallbackCover),
    sourceUsed: postData.sourceUsed || '',
    totalCount: postData.urls.length,
  };

  const downloadedSet = new Set(postData.history?.downloadedKeys || []);
  const prevCatMap = postData.history?.categoryMap || {};
  const hasMainMedia = postData.urls.some((u) => !u.isQuote);
  const fallbackDefault = folderSettings.defaultCategory || '未分类';

  currentMedia = postData.urls.map((u, idx) => {
    const alreadyDownloaded = downloadedSet.has(u.mediaKey);
    const defaultSelected = !alreadyDownloaded && !(u.isQuote && hasMainMedia);
    const prevCategory = prevCatMap[u.mediaKey] || '';
    return {
      ...u,
      index: idx,
      selected: defaultSelected,
      alreadyDownloaded,
      category: prevCategory || fallbackDefault,
      dlState: 'idle',
      dlError: null,
    };
  });

  postPlatformTag.textContent = postData.provider === 'twitter' ? 'X' : 'IG';
  postPlatformTag.className = `platform-tag ${postData.provider}`;
  postAuthorText.textContent = postData.author ? `@${postData.author}` : postData.postId;
  postAuthorText.title = postData.postUrl || '';

  emptyState.classList.add('hidden');
  previewArea.classList.remove('hidden');
  renderGrid();
  updateToolbarAndActions();
}

function hidePreview() {
  closeLightbox();
  currentPost = null;
  currentMedia = [];
  imageGrid.replaceChildren();
  previewArea.classList.add('hidden');
  actionBar.classList.add('hidden');
  emptyState.classList.remove('hidden');
}

function toggleItem(idx) {
  const item = currentMedia[idx];
  if (!item) return;
  item.selected = !item.selected;
  updateCardByIndex(idx);
  updateToolbarAndActions();
  if (lightboxIndex === idx) syncLightboxMeta();
}

// === Lightbox ===

function clearLightboxMedia() {
  const existingVideo = lbMediaContainer.querySelector('video');
  if (existingVideo) {
    existingVideo.pause();
    existingVideo.removeAttribute('src');
    existingVideo.load();
  }
  lbMediaContainer.replaceChildren();
}

function openLightbox(idx) {
  if (idx < 0 || idx >= currentMedia.length) return;
  lightboxIndex = idx;
  lightbox.classList.remove('hidden');
  renderLightboxSlide();
}

function closeLightbox() {
  if (lightboxIndex === -1) return;
  lightboxIndex = -1;
  clearLightboxMedia();
  lightbox.classList.add('hidden');
}

function syncLightboxMeta() {
  const item = currentMedia[lightboxIndex];
  if (!item) return;

  lbCounter.textContent = `${lightboxIndex + 1} / ${currentMedia.length}`;
  lbFilename.textContent = item.filename;
  lbFilename.title = item.filename;

  const subParts = [mediaTypeBadgeText(item)];
  if (item.width && item.height) subParts.push(`${item.width}×${item.height}`);
  if (item.isQuote) subParts.push(item.quoteAuthor ? `引用 @${item.quoteAuthor}` : '引用推文');
  lbSubmeta.textContent = subParts.join(' · ');

  lbDownloadedBadge.classList.toggle('hidden', !item.alreadyDownloaded);

  lbPrevBtn.disabled = lightboxIndex <= 0;
  lbNextBtn.disabled = lightboxIndex >= currentMedia.length - 1;

  populateCategoryOptions(lbCategorySelect, item.category || '未分类');

  lbSelectBtn.textContent = item.selected ? '✓ 已选中' : '○ 未选中';
  lbSelectBtn.classList.toggle('lb-select-active', item.selected);

  if (item.dlState === 'downloading') {
    lbDownloadOneBtn.disabled = true;
    lbDownloadOneLabel.textContent = '下载中...';
  } else {
    lbDownloadOneBtn.disabled = false;
    lbDownloadOneLabel.textContent = item.alreadyDownloaded ? '重新下载此项' : '单独下载此项';
  }
}

function renderLightboxSlide() {
  const item = currentMedia[lightboxIndex];
  if (!item) return;

  clearLightboxMedia();
  syncLightboxMeta();

  if (item.type === 'video') {
    if (!isSafeMediaUrl(item.url)) {
      lbMediaContainer.replaceChildren(createPlaceholder('媒体链接未通过安全域名校验', true));
      return;
    }
    const video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    if (isSafeMediaUrl(item.thumbnail)) video.poster = item.thumbnail;
    video.addEventListener('error', () => {
      lbMediaContainer.replaceChildren(
        createPlaceholder('视频无法在此直接播放，仍可点击下方单独下载', true)
      );
    });
    video.src = item.url;
    lbMediaContainer.appendChild(video);
  } else {
    if (!isSafeMediaUrl(item.url)) {
      lbMediaContainer.replaceChildren(createPlaceholder('媒体链接未通过安全域名校验', false));
      return;
    }
    const loadingSpin = document.createElement('span');
    loadingSpin.className = 'spinner';
    lbMediaContainer.appendChild(loadingSpin);

    const img = document.createElement('img');
    img.alt = item.filename;
    img.referrerPolicy = 'no-referrer';
    const onLoaded = () => {
      loadingSpin.remove();
      if (!item.width && img.naturalWidth) {
        item.width = img.naturalWidth;
        item.height = img.naturalHeight;
        syncLightboxMeta();
      }
    };
    img.addEventListener('load', onLoaded);
    img.addEventListener('error', () => {
      lbMediaContainer.replaceChildren(createPlaceholder('原图预览加载失败，可尝试直接下载', false));
    });
    img.src = item.url;
    lbMediaContainer.appendChild(img);
    if (img.complete && img.naturalWidth > 0) {
      onLoaded();
    }
  }
}

// === History Drawer ===

function updateHistoryBadge() {
  const count = historyCache.length;
  historyBadge.textContent = String(count);
  historyBadge.classList.toggle('hidden', count === 0);
  historyTotalText.textContent = count > 0 ? `共 ${count} 条` : '';
  clearHistoryBtn.disabled = count === 0;
}

function renderHistoryList() {
  updateHistoryBadge();
  historyListEl.replaceChildren();

  if (historyCache.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'history-empty';
    empty.textContent = '还没有下载记录，下载过的帖子会自动记录在这里。';
    historyListEl.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const entry of historyCache) {
    const row = document.createElement('div');
    row.className = 'history-row';

    const main = document.createElement('div');
    main.className = 'history-main';

    const top = document.createElement('div');
    top.className = 'history-top';

    const pTag = document.createElement('span');
    pTag.className = `platform-tag ${entry.provider}`;
    pTag.textContent = entry.provider === 'twitter' ? 'X' : 'IG';
    top.appendChild(pTag);

    const author = document.createElement('span');
    author.className = 'history-author';
    author.textContent = entry.author ? `@${entry.author}` : entry.postId;
    top.appendChild(author);

    const sub = document.createElement('div');
    sub.className = 'history-sub';
    const dlLen = Array.isArray(entry.downloadedKeys) ? entry.downloadedKeys.length : 0;
    const countSpan = document.createElement('span');
    countSpan.textContent = entry.totalCount ? `已下 ${dlLen}/${entry.totalCount} 项` : `已下 ${dlLen} 项`;
    sub.appendChild(countSpan);

    const cats = Array.from(new Set(Object.values(entry.categoryMap || {}).filter(Boolean)));
    for (const c of cats.slice(0, 2)) {
      const pill = document.createElement('span');
      pill.className = 'history-cat-pill';
      pill.textContent = c;
      sub.appendChild(pill);
    }

    const timeSpan = document.createElement('span');
    timeSpan.textContent = formatRelativeTime(entry.downloadedAt);
    sub.appendChild(timeSpan);

    main.appendChild(top);
    main.appendChild(sub);
    row.appendChild(main);

    const ops = document.createElement('div');
    ops.className = 'history-ops';

    const safeUrl = isSafePostUrl(entry.postUrl) ? entry.postUrl : '';
    if (safeUrl) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn-icon-only btn-xs';
      openBtn.title = '在浏览器中打开原帖';
      openBtn.textContent = '↗';
      openBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isSafePostUrl(safeUrl)) {
          chrome.tabs.create({ url: safeUrl });
        }
      });
      ops.appendChild(openBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-icon-only btn-xs';
    delBtn.title = '删除该条记录';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await deleteHistoryEntry(entry.postKey);
    });
    ops.appendChild(delBtn);

    row.appendChild(ops);

    row.addEventListener('click', () => {
      if (!safeUrl) return;
      closeHistoryDrawer();
      urlInput.value = safeUrl;
      clearBtn.classList.remove('hidden');
      renderTabHint();
      handleFetch();
    });

    frag.appendChild(row);
  }
  historyListEl.appendChild(frag);
}

async function loadHistory() {
  try {
    const resp = await chrome.runtime.sendMessage({ action: 'get-history' });
    if (resp?.success && Array.isArray(resp.data)) {
      historyCache = resp.data;
      renderHistoryList();
    }
  } catch { /* ignore */ }
}

async function deleteHistoryEntry(postKey) {
  try {
    const resp = await chrome.runtime.sendMessage({ action: 'delete-history-item', postKey });
    if (resp?.success) {
      historyCache = resp.data || [];
      renderHistoryList();
      if (currentPost && currentPost.postKey === postKey) {
        currentMedia.forEach((m) => {
          m.alreadyDownloaded = false;
          updateCardByIndex(m.index);
        });
        updateToolbarAndActions();
        if (lightboxIndex >= 0) syncLightboxMeta();
      }
    }
  } catch { /* ignore */ }
}

function resetClearHistoryConfirm() {
  if (clearHistoryConfirmTimer) {
    clearTimeout(clearHistoryConfirmTimer);
    clearHistoryConfirmTimer = null;
  }
  clearHistoryBtn.classList.remove('confirming');
  clearHistoryBtn.textContent = '清空';
}

function openHistoryDrawer() {
  closeSettingsDrawer();
  resetClearHistoryConfirm();
  loadHistory();
  historyBackdrop.classList.remove('hidden');
  historyDrawer.classList.remove('hidden');
}

function closeHistoryDrawer() {
  resetClearHistoryConfirm();
  historyBackdrop.classList.add('hidden');
  historyDrawer.classList.add('hidden');
}

// === Folder Settings Drawer ===

function syncDefaultCatSelectFromEditor() {
  const prev = defaultCatSelect.value || folderSettings.defaultCategory || '未分类';
  const names = [];
  catEditorList.querySelectorAll('.cat-name-input').forEach((inp) => {
    const v = inp.value.trim();
    if (v && v !== '未分类' && !names.includes(v)) names.push(v);
  });

  defaultCatSelect.replaceChildren();
  const uncat = document.createElement('option');
  uncat.value = '未分类';
  uncat.textContent = '未分类（下载前手动选）';
  defaultCatSelect.appendChild(uncat);

  for (const name of names) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = `📁 ${name}`;
    defaultCatSelect.appendChild(opt);
  }
  defaultCatSelect.value = names.includes(prev) ? prev : '未分类';
}

function appendCategoryEditorRow(name = '', idx = 0) {
  const row = document.createElement('div');
  row.className = 'cat-editor-row';

  const dot = document.createElement('span');
  dot.className = 'cat-dot';
  dot.style.background = CAT_COLORS[idx % CAT_COLORS.length];

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'cat-name-input';
  nameInput.placeholder = '输入分类文件夹名（如 精选）';
  nameInput.value = name;
  nameInput.maxLength = 32;
  nameInput.addEventListener('input', syncDefaultCatSelectFromEditor);

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn-icon-only btn-xs';
  delBtn.title = '删除此分类';
  delBtn.textContent = '✕';
  delBtn.addEventListener('click', () => {
    if (catEditorList.childElementCount <= 1) return;
    row.remove();
    syncDefaultCatSelectFromEditor();
  });

  row.appendChild(dot);
  row.appendChild(nameInput);
  row.appendChild(delBtn);
  catEditorList.appendChild(row);
}

function populateSettingsForm() {
  dirModeSelect.value = folderSettings.dirMode || 'category';
  catEditorList.replaceChildren();
  const cats = getCategoryNames();
  cats.forEach((name, idx) => appendCategoryEditorRow(name, idx));
  defaultCatSelect.value = folderSettings.defaultCategory || '未分类';
  syncDefaultCatSelectFromEditor();
  defaultCatSelect.value = folderSettings.defaultCategory || '未分类';
}

function readSettingsFromForm() {
  const categories = [];
  catEditorList.querySelectorAll('.cat-name-input').forEach((inp) => {
    const name = inp.value.trim();
    if (name && name !== '未分类' && !categories.includes(name)) {
      categories.push(name);
    }
  });

  return {
    dirMode: dirModeSelect.value === 'platform-category' ? 'platform-category' : 'category',
    defaultCategory: defaultCatSelect.value || '未分类',
    categories: categories.length > 0 ? categories : [...FALLBACK_DEFAULT_CATEGORIES],
  };
}

async function loadFolderSettings() {
  try {
    const resp = await chrome.runtime.sendMessage({ action: 'get-folder-settings' });
    if (resp?.success && resp.data) {
      folderSettings = resp.data;
    }
  } catch { /* ignore */ }
  if (currentMedia.length > 0) renderQuickCatPills();
}

function openSettingsDrawer() {
  closeHistoryDrawer();
  populateSettingsForm();
  settingsBackdrop.classList.remove('hidden');
  settingsDrawer.classList.remove('hidden');
}

function closeSettingsDrawer() {
  settingsBackdrop.classList.add('hidden');
  settingsDrawer.classList.add('hidden');
}

// === Core Fetch & Download Logic ===

async function handleFetch() {
  const url = urlInput.value.trim();
  if (!url) {
    showStatus('请输入 X 或 Instagram 帖子链接', 'error');
    urlInput.focus();
    return;
  }

  const myToken = ++parseToken;
  hidePreview();
  setFetching(true);
  showLoadingStatus('正在解析帖子媒体...');

  try {
    const resp = await chrome.runtime.sendMessage({ action: 'fetch-media', url });
    if (myToken !== parseToken) return;

    if (!resp?.success) {
      showStatus(resp?.error || '解析失败', 'error');
      return;
    }

    const data = resp.data;
    if (!data?.urls || data.urls.length === 0) {
      showStatus('该帖子中没有可下载的图片或视频', 'info');
      return;
    }

    showPreview(data);

    const platformName = data.provider === 'twitter' ? 'X' : 'Instagram';
    const downloadedCount = currentMedia.filter((m) => m.alreadyDownloaded).length;
    const hasQuoteWithMain =
      currentMedia.some((m) => !m.isQuote) && currentMedia.some((m) => m.isQuote);

    if (data.isFallbackCover) {
      showStatus(
        '仅获取到帖子封面图（如需原图或完整多图轮播，请先在浏览器中登录 Instagram 后重试）',
        'warning'
      );
    } else if (downloadedCount === currentMedia.length) {
      showStatus(`该帖子全部 ${currentMedia.length} 个媒体你都下载过了（已自动取消勾选）`, 'warning');
    } else {
      const notes = [];
      if (downloadedCount > 0) notes.push(`其中 ${downloadedCount} 个已下过并取消勾选`);
      if (hasQuoteWithMain) notes.push('含引用推文媒体（默认未勾选）');
      const suffix = notes.length ? `（${notes.join('；')}）` : '';
      showStatus(`从 ${platformName} 解析到 ${data.urls.length} 个原图/视频${suffix}`, 'success');
    }
  } catch (err) {
    if (myToken !== parseToken) return;
    showStatus(`解析请求失败: ${err.message}`, 'error');
  } finally {
    if (myToken === parseToken) setFetching(false);
  }
}

async function downloadItems(itemsToDownload) {
  if (!currentPost) return;
  const targets = itemsToDownload.filter((m) => m.dlState !== 'downloading');
  if (targets.length === 0) return;

  targets.forEach((item) => {
    item.dlState = 'downloading';
    item.dlError = null;
    updateCardByIndex(item.index);
  });
  updateToolbarAndActions();
  if (lightboxIndex >= 0) syncLightboxMeta();

  showLoadingStatus(`正在下载 ${targets.length} 个媒体到 SocialImages/ ...`);

  try {
    const payloadItems = targets.map((item) => ({
      index: item.index,
      url: item.url,
      filename: item.filename,
      subDir: item.subDir,
      category: item.category || '未分类',
      mediaKey: item.mediaKey,
    }));

    const resp = await chrome.runtime.sendMessage({
      action: 'download',
      postMeta: currentPost,
      items: payloadItems,
    });

    if (!resp?.success) {
      targets.forEach((item) => {
        if (item.dlState === 'downloading') {
          item.dlState = 'error';
          item.dlError = resp?.error || '下载失败';
          updateCardByIndex(item.index);
        }
      });
      showStatus(`下载失败: ${resp?.error || '未知错误'}`, 'error');
      return;
    }

    const results = resp.data?.results || [];
    let okCount = 0;
    let errCount = 0;
    const savedCats = new Map();

    for (const r of results) {
      const item = currentMedia[r.index];
      if (!item || item.mediaKey !== r.mediaKey) continue;
      if (r.success) {
        okCount += 1;
        item.dlState = 'done';
        item.dlError = null;
        item.alreadyDownloaded = true;
        item.selected = false;
        const c = r.category || item.category || '未分类';
        savedCats.set(c, (savedCats.get(c) || 0) + 1);
      } else {
        errCount += 1;
        item.dlState = 'error';
        item.dlError = r.error || '下载失败';
      }
      updateCardByIndex(item.index);
    }

    const catDetail = Array.from(savedCats.entries())
      .map(([c, n]) => `${c} ×${n}`)
      .join('、');

    if (errCount === 0) {
      showStatus(`已保存 ${okCount} 个媒体（${catDetail}）`, 'success');
    } else if (okCount > 0) {
      showStatus(`已保存 ${okCount} 个（${catDetail}），${errCount} 个失败可重试`, 'warning');
    } else {
      showStatus(`${errCount} 个媒体下载失败，可点击重试`, 'error');
    }

    loadHistory();
  } catch (err) {
    targets.forEach((item) => {
      if (item.dlState === 'downloading') {
        item.dlState = 'error';
        item.dlError = err.message;
        updateCardByIndex(item.index);
      }
    });
    showStatus(`下载失败: ${err.message}`, 'error');
  } finally {
    updateToolbarAndActions();
    if (lightboxIndex >= 0) syncLightboxMeta();
  }
}

// === Background Push Listener ===

chrome.runtime.onMessage.addListener((message) => {
  if (!message || !message.action) return;

  if (message.action === 'active-tab-url' && message.url) {
    detectedTabUrl = message.url;
    dismissedTabUrl = null;
    renderTabHint();
    return;
  }

  if (message.action === 'download-progress') {
    const item = currentMedia[message.index];
    if (!item || item.mediaKey !== message.mediaKey) return;

    item.dlState = message.status;
    item.dlError = message.error || null;
    if (message.status === 'done') {
      item.alreadyDownloaded = true;
      item.selected = false;
    }
    updateCardByIndex(item.index);
    updateToolbarAndActions();
    if (lightboxIndex === item.index) syncLightboxMeta();
  }
});

// === Event Bindings ===

urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !isFetching) handleFetch();
});

urlInput.addEventListener('input', () => {
  clearBtn.classList.toggle('hidden', !urlInput.value.trim());
  renderTabHint();
});

fetchBtn.addEventListener('click', () => {
  if (!isFetching) handleFetch();
});

clearBtn.addEventListener('click', () => {
  parseToken += 1;
  setFetching(false);
  urlInput.value = '';
  clearBtn.classList.add('hidden');
  hidePreview();
  hideStatus();
  renderTabHint();
  urlInput.focus();
});

currentTabBtn.addEventListener('click', () => refreshActiveTabUrl(true));

organizerBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'open-organizer' }).catch(() => {});
});

tabHintFillBtn.addEventListener('click', () => {
  if (!detectedTabUrl) return;
  urlInput.value = detectedTabUrl;
  clearBtn.classList.remove('hidden');
  tabHint.classList.add('hidden');
  handleFetch();
});

tabHintCloseBtn.addEventListener('click', () => {
  dismissedTabUrl = detectedTabUrl;
  tabHint.classList.add('hidden');
});

selectAllBtn.addEventListener('click', () => {
  currentMedia.forEach((m) => {
    m.selected = true;
    updateCardByIndex(m.index);
  });
  updateToolbarAndActions();
});

selectNoneBtn.addEventListener('click', () => {
  currentMedia.forEach((m) => {
    m.selected = false;
    updateCardByIndex(m.index);
  });
  updateToolbarAndActions();
});

invertSelectBtn.addEventListener('click', () => {
  currentMedia.forEach((m) => {
    m.selected = !m.selected;
    updateCardByIndex(m.index);
  });
  updateToolbarAndActions();
});

downloadAllBtn.addEventListener('click', () => {
  const selected = currentMedia.filter((m) => m.selected);
  if (selected.length > 0) downloadItems(selected);
});

retryFailedBtn.addEventListener('click', () => {
  const failed = currentMedia.filter((m) => m.dlState === 'error');
  if (failed.length > 0) downloadItems(failed);
});

// History drawer events
historyToggleBtn.addEventListener('click', openHistoryDrawer);
closeHistoryBtn.addEventListener('click', closeHistoryDrawer);
historyBackdrop.addEventListener('click', closeHistoryDrawer);

clearHistoryBtn.addEventListener('click', async () => {
  if (!clearHistoryBtn.classList.contains('confirming')) {
    clearHistoryBtn.classList.add('confirming');
    clearHistoryBtn.textContent = '确认清空?';
    clearHistoryConfirmTimer = setTimeout(resetClearHistoryConfirm, 3000);
    return;
  }

  resetClearHistoryConfirm();
  try {
    const resp = await chrome.runtime.sendMessage({ action: 'clear-history' });
    if (resp?.success) {
      historyCache = [];
      renderHistoryList();
      if (currentMedia.length > 0) {
        currentMedia.forEach((m) => {
          m.alreadyDownloaded = false;
          updateCardByIndex(m.index);
        });
        updateToolbarAndActions();
        if (lightboxIndex >= 0) syncLightboxMeta();
      }
    }
  } catch { /* ignore */ }
});

// Settings drawer events
settingsToggleBtn.addEventListener('click', openSettingsDrawer);
closeSettingsBtn.addEventListener('click', closeSettingsDrawer);
settingsBackdrop.addEventListener('click', closeSettingsDrawer);

addCatBtn.addEventListener('click', () => {
  appendCategoryEditorRow('', catEditorList.childElementCount);
  const inputs = catEditorList.querySelectorAll('.cat-name-input');
  inputs[inputs.length - 1]?.focus();
});

resetCatsBtn.addEventListener('click', () => {
  catEditorList.replaceChildren();
  FALLBACK_DEFAULT_CATEGORIES.forEach((name, idx) => appendCategoryEditorRow(name, idx));
  syncDefaultCatSelectFromEditor();
});

saveSettingsBtn.addEventListener('click', async () => {
  const draft = readSettingsFromForm();
  const resp = await chrome.runtime.sendMessage({ action: 'save-folder-settings', settings: draft });
  if (resp?.success && resp.data) {
    folderSettings = resp.data;
    currentMedia.forEach((m) => updateCardByIndex(m.index));
    renderQuickCatPills();
    if (lightboxIndex >= 0) syncLightboxMeta();
    closeSettingsDrawer();
    showStatus('分类目录设置已保存', 'success');
  }
});

// Lightbox events
lbCloseBtn.addEventListener('click', closeLightbox);
lbPrevBtn.addEventListener('click', () => {
  if (lightboxIndex > 0) {
    lightboxIndex -= 1;
    renderLightboxSlide();
  }
});
lbNextBtn.addEventListener('click', () => {
  if (lightboxIndex < currentMedia.length - 1) {
    lightboxIndex += 1;
    renderLightboxSlide();
  }
});
lbCategorySelect.addEventListener('change', () => {
  if (lightboxIndex >= 0) {
    setItemCategory(lightboxIndex, lbCategorySelect.value);
    renderQuickCatPills();
  }
});
lbSelectBtn.addEventListener('click', () => {
  if (lightboxIndex >= 0) toggleItem(lightboxIndex);
});
lbDownloadOneBtn.addEventListener('click', () => {
  const item = currentMedia[lightboxIndex];
  if (item) downloadItems([item]);
});

lightbox.addEventListener('click', (e) => {
  if (e.target === lightbox || e.target === lbMediaContainer) {
    closeLightbox();
  }
});

// Global keyboard shortcuts
document.addEventListener('keydown', (e) => {
  if (lightboxIndex >= 0) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeLightbox();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (lightboxIndex > 0) {
        lightboxIndex -= 1;
        renderLightboxSlide();
      }
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (lightboxIndex < currentMedia.length - 1) {
        lightboxIndex += 1;
        renderLightboxSlide();
      }
    } else if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const catNames = getCategoryNames();
      const targetCat = catNames[Number(e.key) - 1];
      if (targetCat) {
        e.preventDefault();
        setItemCategory(lightboxIndex, targetCat);
        renderQuickCatPills();
      }
    } else if (e.code === 'Space' && document.activeElement?.tagName !== 'VIDEO' && document.activeElement?.tagName !== 'SELECT') {
      e.preventDefault();
      toggleItem(lightboxIndex);
    } else if (
      (e.key === 'd' || e.key === 'D') &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      document.activeElement?.tagName !== 'INPUT'
    ) {
      e.preventDefault();
      const item = currentMedia[lightboxIndex];
      if (item && item.dlState !== 'downloading') downloadItems([item]);
    }
    return;
  }

  if (e.key === 'Escape') {
    if (!settingsDrawer.classList.contains('hidden')) {
      e.preventDefault();
      closeSettingsDrawer();
    } else if (!historyDrawer.classList.contains('hidden')) {
      e.preventDefault();
      closeHistoryDrawer();
    }
  }
});

// === Init ===
urlInput.focus();
loadFolderSettings();
loadHistory();
refreshActiveTabUrl(false);
