import {
  computeDHashFromRgba,
  computeDctVectorFromRgba,
  computeColorSignatureFromRgba,
  analyzeAndOrderImages,
  stripSortPrefix,
  buildSortedFilename,
} from './similarity.js';

const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|gif|bmp|avif)$/i;
const QUARANTINE_DIR_NAME = '_重复待删';
const CLUSTER_PALETTE = ['#ff7eb6', '#66c2ff', '#f0b44c', '#5ee2a5', '#b794ff', '#ff9e7d', '#4dd0e1'];

// DOM refs
const recursiveChk = document.getElementById('recursiveChk');
const pickDirBtn = document.getElementById('pickDirBtn');
const welcomePickBtn = document.getElementById('welcomePickBtn');
const rescanBtn = document.getElementById('rescanBtn');

const progressBarWrap = document.getElementById('progressBarWrap');
const progressText = document.getElementById('progressText');
const progressCount = document.getElementById('progressCount');
const progressFill = document.getElementById('progressFill');
const bannerEl = document.getElementById('banner');

const controlsBar = document.getElementById('controlsBar');
const tabGroupsBtn = document.getElementById('tabGroupsBtn');
const tabOrderBtn = document.getElementById('tabOrderBtn');
const tabGroupsCount = document.getElementById('tabGroupsCount');
const tabOrderCount = document.getElementById('tabOrderCount');
const thresholdSlider = document.getElementById('thresholdSlider');
const thresholdValue = document.getElementById('thresholdValue');
const presetBtns = Array.from(document.querySelectorAll('.preset-btn'));
const statsSummary = document.getElementById('statsSummary');

const selectLowQualBtn = document.getElementById('selectLowQualBtn');
const clearSelectionBtn = document.getElementById('clearSelectionBtn');
const quarantineBtn = document.getElementById('quarantineBtn');
const quarantineCount = document.getElementById('quarantineCount');
const deleteSelectedBtn = document.getElementById('deleteSelectedBtn');
const applySortBtn = document.getElementById('applySortBtn');
const undoRenameBtn = document.getElementById('undoRenameBtn');
const stripPrefixBtn = document.getElementById('stripPrefixBtn');

const welcomeState = document.getElementById('welcomeState');
const groupsView = document.getElementById('groupsView');
const orderView = document.getElementById('orderView');

// Modal refs
const previewModal = document.getElementById('previewModal');
const modalTitle = document.getElementById('modalTitle');
const modalMeta = document.getElementById('modalMeta');
const modalSelectBtn = document.getElementById('modalSelectBtn');
const modalCloseBtn = document.getElementById('modalCloseBtn');
const modalPrevBtn = document.getElementById('modalPrevBtn');
const modalNextBtn = document.getElementById('modalNextBtn');
const modalImg = document.getElementById('modalImg');

// Reusable offscreen canvases for fast hashing
const canvas9x8 = new OffscreenCanvas(9, 8);
const ctx9x8 = canvas9x8.getContext('2d', { willReadFrequently: true });
const canvas32x32 = new OffscreenCanvas(32, 32);
const ctx32x32 = canvas32x32.getContext('2d', { willReadFrequently: true });
const canvas4x4 = new OffscreenCanvas(4, 4);
const ctx4x4 = canvas4x4.getContext('2d', { willReadFrequently: true });

// === State ===
let rootDirHandle = null;
let scannedItems = []; // [{ id, name, relDir, dirHandle, fileHandle, size, width, height, sha256, pHash, dHash, colorSig, objectUrl }]
let skippedVideos = 0;
let analysis = null;
let currentView = 'groups'; // 'groups' | 'order'
let currentThreshold = 84;
let selectedIds = new Set();
let lastUndoBatch = null; // [{ dirHandle, currentName, prevName }]
let isBusy = false;
let deleteConfirmTimer = null;

// Modal navigation state
let modalSequence = [];
let modalPos = -1;

// === Helpers ===

function showBanner(msg, type = 'info') {
  bannerEl.className = `banner banner-${type}`;
  bannerEl.textContent = msg;
  bannerEl.classList.remove('hidden');
}

function hideBanner() {
  bannerEl.classList.add('hidden');
}

function setProgress(text, done, total) {
  progressBarWrap.classList.remove('hidden');
  progressText.textContent = text;
  progressCount.textContent = total > 0 ? `${done} / ${total}` : '';
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  progressFill.style.width = `${pct}%`;
}

function hideProgress() {
  progressBarWrap.classList.add('hidden');
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function bufferToHex(buf) {
  const arr = new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < arr.length; i += 1) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function revokeAllObjectUrls() {
  for (const item of scannedItems) {
    if (item.objectUrl) {
      URL.revokeObjectURL(item.objectUrl);
      item.objectUrl = null;
    }
  }
}

function resetDeleteConfirm() {
  if (deleteConfirmTimer) {
    clearTimeout(deleteConfirmTimer);
    deleteConfirmTimer = null;
  }
  deleteSelectedBtn.classList.remove('confirming');
  deleteSelectedBtn.replaceChildren();
  deleteSelectedBtn.appendChild(document.createTextNode('永久删除 ('));
  const span = document.createElement('span');
  span.id = 'deleteCount';
  span.textContent = String(selectedIds.size);
  deleteSelectedBtn.appendChild(span);
  deleteSelectedBtn.appendChild(document.createTextNode(')'));
}

function setControlsDisabled(disabled) {
  isBusy = disabled;
  pickDirBtn.disabled = disabled;
  rescanBtn.disabled = disabled;
  selectLowQualBtn.disabled = disabled;
  quarantineBtn.disabled = disabled;
  deleteSelectedBtn.disabled = disabled;
  applySortBtn.disabled = disabled;
  undoRenameBtn.disabled = disabled;
  stripPrefixBtn.disabled = disabled;
}

// === Local Directory Scanning & Fingerprinting ===

async function collectFilesFromDirectory(dirHandle, relDir, recursive, outList) {
  for await (const [name, handle] of dirHandle.entries()) {
    if (handle.kind === 'directory') {
      if (!recursive) continue;
      if (name === QUARANTINE_DIR_NAME || name.startsWith('.')) continue;
      const nextRel = relDir ? `${relDir}/${name}` : name;
      await collectFilesFromDirectory(handle, nextRel, true, outList);
    } else if (handle.kind === 'file') {
      if (IMAGE_EXT_RE.test(name)) {
        outList.push({ name, relDir, dirHandle, fileHandle: handle });
      } else if (/\.(?:mp4|mov|webm|mkv)$/i.test(name)) {
        skippedVideos += 1;
      }
    }
  }
}

async function fingerprintFileEntry(entry, idSeq) {
  const file = await entry.fileHandle.getFile();
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  const sha256 = bufferToHex(digest);

  let bitmap = null;
  try {
    bitmap = await createImageBitmap(file);
    const width = bitmap.width || 0;
    const height = bitmap.height || 0;

    ctx9x8.clearRect(0, 0, 9, 8);
    ctx9x8.drawImage(bitmap, 0, 0, 9, 8);
    const dHash = computeDHashFromRgba(ctx9x8.getImageData(0, 0, 9, 8).data);

    ctx32x32.clearRect(0, 0, 32, 32);
    ctx32x32.drawImage(bitmap, 0, 0, 32, 32);
    const dctVec = computeDctVectorFromRgba(ctx32x32.getImageData(0, 0, 32, 32).data);

    ctx4x4.clearRect(0, 0, 4, 4);
    ctx4x4.drawImage(bitmap, 0, 0, 4, 4);
    const colorSig = computeColorSignatureFromRgba(ctx4x4.getImageData(0, 0, 4, 4).data);

    return {
      id: `img_${idSeq}`,
      name: entry.name,
      relDir: entry.relDir,
      dirHandle: entry.dirHandle,
      fileHandle: entry.fileHandle,
      size: file.size,
      width,
      height,
      sha256,
      dctVec,
      dHash,
      colorSig,
      objectUrl: URL.createObjectURL(file),
    };
  } finally {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
  }
}

async function scanSelectedFolder() {
  if (!rootDirHandle || isBusy) return;
  hideBanner();
  closePreviewModal();
  setControlsDisabled(true);
  revokeAllObjectUrls();
  scannedItems = [];
  selectedIds.clear();
  skippedVideos = 0;

  try {
    setProgress(`正在遍历目录「${rootDirHandle.name}」...`, 0, 0);
    const fileEntries = [];
    await collectFilesFromDirectory(rootDirHandle, '', recursiveChk.checked, fileEntries);

    if (fileEntries.length === 0) {
      hideProgress();
      welcomeState.classList.add('hidden');
      controlsBar.classList.add('hidden');
      groupsView.classList.add('hidden');
      orderView.classList.add('hidden');
      showBanner(`目录「${rootDirHandle.name}」下没有找到可检索的图片文件`, 'warning');
      return;
    }

    const results = [];
    let failedCount = 0;
    const total = fileEntries.length;

    for (let i = 0; i < total; i += 1) {
      if (i % 6 === 0 || i === total - 1) {
        setProgress(`正在提取视觉指纹（${fileEntries[i].name}）...`, i + 1, total);
        // 让出主线程保持进度条流畅渲染
        await new Promise((r) => setTimeout(r, 0));
      }
      try {
        const item = await fingerprintFileEntry(fileEntries[i], i + 1);
        results.push(item);
      } catch {
        failedCount += 1;
      }
    }

    scannedItems = results;
    setProgress('正在计算相似度与聚类排序...', total, total);
    await new Promise((r) => setTimeout(r, 0));

    recomputeAndRender();
    hideProgress();

    welcomeState.classList.add('hidden');
    controlsBar.classList.remove('hidden');
    rescanBtn.classList.remove('hidden');

    if (failedCount > 0) {
      showBanner(`扫描完成：成功读取 ${results.length} 张图片，${failedCount} 张损坏或无法解码已跳过`, 'warning');
    } else {
      showBanner(`扫描完成：共分析 ${results.length} 张图片`, 'success');
    }
  } catch (err) {
    hideProgress();
    showBanner(`扫描失败：${err.message}`, 'error');
  } finally {
    setControlsDisabled(false);
    updateSelectionButtons();
  }
}

// === Analysis & Rendering ===

function recomputeAndRender() {
  analysis = analyzeAndOrderImages(scannedItems, currentThreshold);

  tabGroupsCount.textContent = String(analysis.groups.length);
  tabOrderCount.textContent = String(analysis.ordered.length);

  const summaryParts = [
    `目录：${rootDirHandle?.name || ''}`,
    `图片 ${scannedItems.length} 张`,
  ];
  if (skippedVideos > 0) summaryParts.push(`跳过视频 ${skippedVideos} 个`);
  if (analysis.groups.length > 0) {
    summaryParts.push(`完全重复 ${analysis.exactGroupCount} 组 · 视觉相似 ${analysis.similarGroupCount} 组`);
    summaryParts.push(`冗余 ${analysis.duplicateItemCount} 张（约 ${formatBytes(analysis.reclaimableBytes)}）`);
  } else {
    summaryParts.push('当前阈值下未发现重复或相似图');
  }
  statsSummary.textContent = summaryParts.join(' · ');

  undoRenameBtn.classList.toggle('hidden', !lastUndoBatch || lastUndoBatch.length === 0);
  renderCurrentView();
  updateSelectionButtons();
}

function updateSelectionButtons() {
  const count = selectedIds.size;
  clearSelectionBtn.classList.toggle('hidden', count === 0);
  quarantineBtn.classList.toggle('hidden', count === 0);
  deleteSelectedBtn.classList.toggle('hidden', count === 0);
  quarantineCount.textContent = String(count);
  resetDeleteConfirm();
}

function toggleSelectItem(id) {
  if (selectedIds.has(id)) selectedIds.delete(id);
  else selectedIds.add(id);

  document.querySelectorAll(`.photo-card[data-id="${id}"]`).forEach((card) => {
    const isSel = selectedIds.has(id);
    card.classList.toggle('selected', isSel);
    const chk = card.querySelector('.card-check');
    if (chk) {
      chk.classList.toggle('checked', isSel);
      chk.textContent = isSel ? '✓' : '';
    }
  });
  updateSelectionButtons();
  if (modalPos >= 0 && modalSequence[modalPos]?.id === id) {
    syncModalSelection();
  }
}

function createPhotoCard(item, options, modalList) {
  const isSel = selectedIds.has(item.id);
  const card = document.createElement('div');
  card.className = `photo-card${isSel ? ' selected' : ''}`;
  card.dataset.id = item.id;

  if (options.clusterColor) {
    card.classList.add('cluster-accent');
    card.style.borderTopColor = options.clusterColor;
  }

  const thumbWrap = document.createElement('div');
  thumbWrap.className = 'photo-thumb-wrap';

  const img = document.createElement('img');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.alt = item.name;
  img.src = item.objectUrl;
  thumbWrap.appendChild(img);

  const checkBtn = document.createElement('button');
  checkBtn.type = 'button';
  checkBtn.className = 'card-check-btn';
  checkBtn.title = '选中待清理';
  const checkBox = document.createElement('span');
  checkBox.className = `card-check${isSel ? ' checked' : ''}`;
  checkBox.textContent = isSel ? '✓' : '';
  checkBtn.appendChild(checkBox);
  checkBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSelectItem(item.id);
  });
  thumbWrap.appendChild(checkBtn);

  const topRight = document.createElement('div');
  topRight.className = 'card-top-right';
  if (options.recommendedKeep) {
    const keepPill = document.createElement('span');
    keepPill.className = 'pill-keep';
    keepPill.textContent = '推荐保留';
    topRight.appendChild(keepPill);
  }
  if (typeof options.simScore === 'number' && !options.recommendedKeep) {
    const simPill = document.createElement('span');
    simPill.className = 'pill-sim';
    simPill.textContent = options.simScore === 100 ? '完全相同' : `${options.simScore}%`;
    topRight.appendChild(simPill);
  }
  if (topRight.childElementCount > 0) thumbWrap.appendChild(topRight);

  if (options.seqLabel) {
    const seq = document.createElement('span');
    seq.className = 'pill-seq';
    seq.textContent = options.seqLabel;
    thumbWrap.appendChild(seq);
  }

  thumbWrap.addEventListener('click', () => {
    const pos = modalList.findIndex((x) => x.id === item.id);
    openPreviewModal(modalList, Math.max(0, pos));
  });
  card.appendChild(thumbWrap);

  const info = document.createElement('div');
  info.className = 'photo-info';

  const nameEl = document.createElement('div');
  nameEl.className = 'photo-name';
  nameEl.textContent = item.name;
  nameEl.title = item.name;
  info.appendChild(nameEl);

  const metaEl = document.createElement('div');
  metaEl.className = 'photo-meta';
  const dimSpan = document.createElement('span');
  dimSpan.textContent = item.width && item.height ? `${item.width}×${item.height}` : '未知尺寸';
  const sizeSpan = document.createElement('span');
  sizeSpan.textContent = formatBytes(item.size);
  metaEl.appendChild(dimSpan);
  metaEl.appendChild(sizeSpan);
  info.appendChild(metaEl);

  if (item.relDir) {
    const dirEl = document.createElement('div');
    dirEl.className = 'photo-dir';
    dirEl.textContent = `📁 ${item.relDir}`;
    dirEl.title = item.relDir;
    info.appendChild(dirEl);
  }

  card.appendChild(info);
  return card;
}

function renderGroupsView() {
  groupsView.replaceChildren();
  if (!analysis || analysis.groups.length === 0) {
    const panel = document.createElement('div');
    panel.className = 'empty-panel';
    const h3 = document.createElement('h3');
    h3.textContent = `在 ${currentThreshold}% 相似度下没有检测到重复或相似图片`;
    const p = document.createElement('p');
    p.textContent = '你可以调低上方「相似阈值」（比如 76%），或者切到「全图相似排序流」浏览并按相似度排序整个文件夹。';
    panel.appendChild(h3);
    panel.appendChild(p);
    groupsView.appendChild(panel);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const group of analysis.groups) {
    const section = document.createElement('article');
    section.className = 'group-card';

    const head = document.createElement('div');
    head.className = 'group-head';

    const left = document.createElement('div');
    left.className = 'group-head-left';

    const badge = document.createElement('span');
    badge.className = `group-badge ${group.hasExact ? 'exact' : 'similar'}`;
    badge.textContent = group.allExact
      ? '完全相同'
      : group.hasExact
        ? `含完全重复 · ${group.minScore}%~100%`
        : `视觉相似 ${group.maxScore}%`;
    left.appendChild(badge);

    const title = document.createElement('span');
    title.className = 'group-title';
    title.textContent = `第 ${group.groupNumber} 组 · 共 ${group.items.length} 张`;
    left.appendChild(title);
    head.appendChild(left);

    const selectRestBtn = document.createElement('button');
    selectRestBtn.type = 'button';
    selectRestBtn.className = 'btn-ghost btn-sm';
    selectRestBtn.textContent = '保留最高清、选中其余';
    selectRestBtn.addEventListener('click', () => {
      group.items.forEach((entry) => {
        if (entry.recommendedKeep) selectedIds.delete(entry.item.id);
        else selectedIds.add(entry.item.id);
      });
      renderCurrentView();
      updateSelectionButtons();
    });
    head.appendChild(selectRestBtn);
    section.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'group-grid';
    const modalList = group.items.map((e) => e.item);
    for (const entry of group.items) {
      grid.appendChild(
        createPhotoCard(
          entry.item,
          {
            recommendedKeep: entry.recommendedKeep,
            simScore: entry.simToKeeper,
          },
          modalList
        )
      );
    }
    section.appendChild(grid);
    frag.appendChild(section);
  }
  groupsView.appendChild(frag);
}

function renderOrderView() {
  orderView.replaceChildren();
  if (!analysis || analysis.ordered.length === 0) return;

  const hint = document.createElement('div');
  hint.className = 'order-hint';
  hint.textContent =
    '下方已按视觉相似度将相似图片排到相邻位置（同色顶部彩条代表同一相似组）。点击上方「将相似排序写入文件夹」即可为各子目录内图片写入 S001_01_ 前缀，在 Windows 资源管理器中按文件名排序即可直接看到相似图挨在一起。';
  orderView.appendChild(hint);

  const grid = document.createElement('div');
  grid.className = 'order-grid';
  const modalList = analysis.ordered.map((e) => e.item);
  const groupPad = Math.max(3, String(analysis.ordered.length).length);

  const frag = document.createDocumentFragment();
  for (const entry of analysis.ordered) {
    const seqLabel = `S${String(entry.groupSeq).padStart(groupPad, '0')}-${String(entry.memberSeq).padStart(2, '0')}`;
    const color = entry.inCluster
      ? CLUSTER_PALETTE[(entry.groupSeq - 1) % CLUSTER_PALETTE.length]
      : null;

    frag.appendChild(
      createPhotoCard(
        entry.item,
        {
          recommendedKeep: entry.inCluster && entry.recommendedKeep,
          simScore: entry.inCluster ? entry.clusterScore : undefined,
          seqLabel,
          clusterColor: color,
        },
        modalList
      )
    );
  }
  grid.appendChild(frag);
  orderView.appendChild(grid);
}

function renderCurrentView() {
  const isGroups = currentView === 'groups';
  tabGroupsBtn.classList.toggle('active', isGroups);
  tabOrderBtn.classList.toggle('active', !isGroups);
  groupsView.classList.toggle('hidden', !isGroups);
  orderView.classList.toggle('hidden', isGroups);
  if (isGroups) renderGroupsView();
  else renderOrderView();
}

// === Safe Local File Operations ===

async function safeRenameInDirectory(dirHandle, oldName, newName) {
  if (oldName === newName) return;
  const oldHandle = await dirHandle.getFileHandle(oldName);

  // 优先尝试原生 move()，不支持时回退到字节校验复制+删除
  if (typeof oldHandle.move === 'function') {
    try {
      await oldHandle.move(newName);
      return;
    } catch { /* fallback to verified copy+delete */ }
  }

  const srcFile = await oldHandle.getFile();
  const srcBytes = await srcFile.arrayBuffer();
  const newHandle = await dirHandle.getFileHandle(newName, { create: true });
  const writable = await newHandle.createWritable();
  try {
    await writable.write(srcBytes);
    await writable.close();
  } catch (err) {
    try { await writable.abort(); } catch { /* ignore */ }
    throw err;
  }

  const verifyFile = await newHandle.getFile();
  if (verifyFile.size !== srcBytes.byteLength) {
    throw new Error(`重命名校验失败：${oldName} -> ${newName}`);
  }
  await dirHandle.removeEntry(oldName);
}

async function copyFileToDirectory(srcHandle, targetDirHandle, targetName) {
  const srcFile = await srcHandle.getFile();
  const bytes = await srcFile.arrayBuffer();

  // 目标目录如已有同名文件，自动追加数字后缀防覆盖
  let finalName = targetName;
  const dotIdx = targetName.lastIndexOf('.');
  const stem = dotIdx > 0 ? targetName.slice(0, dotIdx) : targetName;
  const ext = dotIdx > 0 ? targetName.slice(dotIdx) : '';

  for (let suffix = 1; suffix < 999; suffix += 1) {
    try {
      await targetDirHandle.getFileHandle(finalName);
      finalName = `${stem}_${suffix}${ext}`;
    } catch {
      break;
    }
  }

  const destHandle = await targetDirHandle.getFileHandle(finalName, { create: true });
  const writable = await destHandle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (err) {
    try { await writable.abort(); } catch { /* ignore */ }
    throw err;
  }

  const verify = await destHandle.getFile();
  if (verify.size !== bytes.byteLength) {
    throw new Error(`移动校验失败：${targetName}`);
  }
  return finalName;
}

async function quarantineSelectedFiles() {
  if (!rootDirHandle || selectedIds.size === 0 || isBusy) return;
  const targets = scannedItems.filter((it) => selectedIds.has(it.id));
  if (targets.length === 0) return;

  setControlsDisabled(true);
  try {
    const qDir = await rootDirHandle.getDirectoryHandle(QUARANTINE_DIR_NAME, { create: true });
    let moved = 0;

    for (let i = 0; i < targets.length; i += 1) {
      const item = targets[i];
      setProgress(`正在移入「${QUARANTINE_DIR_NAME}」：${item.name}`, i + 1, targets.length);
      const targetName = item.relDir ? `${item.relDir.replace(/[\\/]/g, '_')}__${item.name}` : item.name;
      await copyFileToDirectory(item.fileHandle, qDir, targetName);
      await item.dirHandle.removeEntry(item.name);
      if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
      moved += 1;
    }

    const removedIds = new Set(targets.map((t) => t.id));
    scannedItems = scannedItems.filter((it) => !removedIds.has(it.id));
    selectedIds.clear();
    lastUndoBatch = null;
    hideProgress();
    recomputeAndRender();
    showBanner(`已安全移动 ${moved} 张图片到「${rootDirHandle.name}/${QUARANTINE_DIR_NAME}/」，随时可找回或统一清空`, 'success');
  } catch (err) {
    hideProgress();
    showBanner(`移动失败：${err.message}`, 'error');
  } finally {
    setControlsDisabled(false);
    updateSelectionButtons();
  }
}

async function permanentlyDeleteSelectedFiles() {
  if (!rootDirHandle || selectedIds.size === 0 || isBusy) return;
  const targets = scannedItems.filter((it) => selectedIds.has(it.id));
  if (targets.length === 0) return;

  setControlsDisabled(true);
  try {
    let deleted = 0;
    for (let i = 0; i < targets.length; i += 1) {
      const item = targets[i];
      setProgress(`正在永久删除：${item.name}`, i + 1, targets.length);
      await item.dirHandle.removeEntry(item.name);
      if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
      deleted += 1;
    }

    const removedIds = new Set(targets.map((t) => t.id));
    scannedItems = scannedItems.filter((it) => !removedIds.has(it.id));
    selectedIds.clear();
    lastUndoBatch = null;
    hideProgress();
    recomputeAndRender();
    showBanner(`已永久删除 ${deleted} 张图片`, 'success');
  } catch (err) {
    hideProgress();
    showBanner(`删除失败：${err.message}`, 'error');
  } finally {
    setControlsDisabled(false);
    updateSelectionButtons();
  }
}

/**
 * 两阶段安全批量重命名（先统一改为临时名避免目标名互相碰撞，再改为最终名）
 */
async function executeTwoPhaseRename(plan) {
  const changing = plan.filter((p) => p.oldName !== p.newName);
  if (changing.length === 0) return [];

  const stamp = Date.now().toString(36);
  const staged = [];

  for (let i = 0; i < changing.length; i += 1) {
    const p = changing[i];
    const tmpName = `__sidl_tmp_${stamp}_${i}_${stripSortPrefix(p.oldName)}`;
    setProgress(`准备重命名 (${i + 1}/${changing.length})...`, i + 1, changing.length * 2);
    await safeRenameInDirectory(p.dirHandle, p.oldName, tmpName);
    staged.push({ ...p, tmpName });
  }

  const completed = [];
  for (let i = 0; i < staged.length; i += 1) {
    const p = staged[i];
    setProgress(`写入新文件名 (${i + 1}/${staged.length})：${p.newName}`, changing.length + i + 1, changing.length * 2);
    await safeRenameInDirectory(p.dirHandle, p.tmpName, p.newName);
    p.item.name = p.newName;
    p.item.fileHandle = await p.dirHandle.getFileHandle(p.newName);
    completed.push({ item: p.item, dirHandle: p.dirHandle, currentName: p.newName, prevName: p.oldName });
  }

  return completed;
}

async function applySimilaritySortToFolder() {
  if (!analysis || analysis.ordered.length === 0 || isBusy) return;
  setControlsDisabled(true);

  try {
    // 按所在文件夹分别生成连贯序号，绝不跨分类文件夹移动文件
    const byDir = new Map();
    for (const entry of analysis.ordered) {
      const dirKey = entry.item.relDir || '__root__';
      if (!byDir.has(dirKey)) byDir.set(dirKey, []);
      byDir.get(dirKey).push(entry);
    }

    const plan = [];
    for (const dirEntries of byDir.values()) {
      const groupSeqMap = new Map();
      let localGroupSeq = 0;
      const memberCounter = new Map();
      const usedTargets = new Set();
      const groupPad = Math.max(3, String(dirEntries.length).length);

      for (const entry of dirEntries) {
        let gNum = groupSeqMap.get(entry.groupSeq);
        if (!gNum) {
          localGroupSeq += 1;
          gNum = localGroupSeq;
          groupSeqMap.set(entry.groupSeq, gNum);
        }
        const mNum = (memberCounter.get(gNum) || 0) + 1;
        memberCounter.set(gNum, mNum);

        let newName = buildSortedFilename(entry.item.name, gNum, mNum, groupPad);
        const dot = newName.lastIndexOf('.');
        const stem = dot > 0 ? newName.slice(0, dot) : newName;
        const ext = dot > 0 ? newName.slice(dot) : '';
        let dup = 1;
        while (usedTargets.has(newName)) {
          newName = `${stem}_${dup++}${ext}`;
        }
        usedTargets.add(newName);

        plan.push({
          item: entry.item,
          dirHandle: entry.item.dirHandle,
          oldName: entry.item.name,
          newName,
        });
      }
    }

    const completed = await executeTwoPhaseRename(plan);
    hideProgress();

    if (completed.length === 0) {
      showBanner('文件夹里的文件名已经是最新相似排序，无需修改', 'info');
    } else {
      lastUndoBatch = completed;
      recomputeAndRender();
      showBanner(
        `已完成！共重命名 ${completed.length} 张图片。现在在 Windows 文件夹中按「名称」排序，相似图片就会直接排在一起！`,
        'success'
      );
    }
  } catch (err) {
    hideProgress();
    showBanner(`写入排序失败：${err.message}`, 'error');
  } finally {
    setControlsDisabled(false);
    updateSelectionButtons();
  }
}

async function undoLastRename() {
  if (!lastUndoBatch || lastUndoBatch.length === 0 || isBusy) return;
  setControlsDisabled(true);
  try {
    const plan = lastUndoBatch.map((r) => ({
      item: r.item,
      dirHandle: r.dirHandle,
      oldName: r.currentName,
      newName: r.prevName,
    }));
    const restored = await executeTwoPhaseRename(plan);
    lastUndoBatch = null;
    hideProgress();
    recomputeAndRender();
    showBanner(`已撤销上次排序，恢复 ${restored.length} 个文件名`, 'success');
  } catch (err) {
    hideProgress();
    showBanner(`撤销失败：${err.message}`, 'error');
  } finally {
    setControlsDisabled(false);
  }
}

async function stripAllSortPrefixes() {
  if (scannedItems.length === 0 || isBusy) return;
  setControlsDisabled(true);
  try {
    const usedNamesByDir = new Map();
    for (const item of scannedItems) {
      const dirKey = item.relDir || '__root__';
      if (!usedNamesByDir.has(dirKey)) usedNamesByDir.set(dirKey, new Set());
      if (stripSortPrefix(item.name) === item.name) {
        usedNamesByDir.get(dirKey).add(item.name);
      }
    }

    const plan = [];
    for (const item of scannedItems) {
      const stripped = stripSortPrefix(item.name);
      if (stripped === item.name) continue;
      const dirKey = item.relDir || '__root__';
      const usedSet = usedNamesByDir.get(dirKey);

      let targetName = stripped;
      const dot = stripped.lastIndexOf('.');
      const stem = dot > 0 ? stripped.slice(0, dot) : stripped;
      const ext = dot > 0 ? stripped.slice(dot) : '';
      let n = 1;
      while (usedSet.has(targetName)) {
        targetName = `${stem}_${n++}${ext}`;
      }
      usedSet.add(targetName);

      plan.push({ item, dirHandle: item.dirHandle, oldName: item.name, newName: targetName });
    }

    const completed = await executeTwoPhaseRename(plan);
    hideProgress();
    if (completed.length === 0) {
      showBanner('当前文件夹中没有带 S001_01_ 排序前缀的图片', 'info');
    } else {
      lastUndoBatch = completed;
      recomputeAndRender();
      showBanner(`已清除 ${completed.length} 张图片的排序前缀，恢复原文件名`, 'success');
    }
  } catch (err) {
    hideProgress();
    showBanner(`清除前缀失败：${err.message}`, 'error');
  } finally {
    setControlsDisabled(false);
  }
}

// === Preview Modal ===

function syncModalSelection() {
  const item = modalSequence[modalPos];
  if (!item) return;
  const isSel = selectedIds.has(item.id);
  modalSelectBtn.textContent = isSel ? '✓ 已选中待清理' : '○ 选中待清理';
  modalSelectBtn.style.borderColor = isSel ? '#f06068' : '';
}

function renderModalSlide() {
  const item = modalSequence[modalPos];
  if (!item) return;
  modalTitle.textContent = item.name;
  const dirPart = item.relDir ? `${item.relDir} · ` : '';
  modalMeta.textContent = `${modalPos + 1} / ${modalSequence.length} · ${dirPart}${item.width}×${item.height} · ${formatBytes(item.size)}`;
  modalImg.src = item.objectUrl;
  modalPrevBtn.disabled = modalPos <= 0;
  modalNextBtn.disabled = modalPos >= modalSequence.length - 1;
  syncModalSelection();
}

function openPreviewModal(list, pos) {
  modalSequence = list;
  modalPos = pos;
  previewModal.classList.remove('hidden');
  renderModalSlide();
}

function closePreviewModal() {
  modalPos = -1;
  modalSequence = [];
  modalImg.removeAttribute('src');
  previewModal.classList.add('hidden');
}

// === Events ===

async function handlePickDirectory() {
  if (typeof window.showDirectoryPicker !== 'function') {
    showBanner('当前浏览器不支持本地目录访问 API，请使用最新版 Chrome / Edge', 'error');
    return;
  }
  try {
    rootDirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    lastUndoBatch = null;
    await scanSelectedFolder();
  } catch (err) {
    if (err?.name !== 'AbortError') {
      showBanner(`打开文件夹失败：${err.message}`, 'error');
    }
  }
}

pickDirBtn.addEventListener('click', handlePickDirectory);
welcomePickBtn.addEventListener('click', handlePickDirectory);
rescanBtn.addEventListener('click', scanSelectedFolder);

tabGroupsBtn.addEventListener('click', () => {
  currentView = 'groups';
  renderCurrentView();
});

tabOrderBtn.addEventListener('click', () => {
  currentView = 'order';
  renderCurrentView();
});

function setThreshold(val) {
  currentThreshold = Math.max(65, Math.min(100, Number(val) || 84));
  thresholdSlider.value = String(currentThreshold);
  thresholdValue.textContent = `${currentThreshold}%`;
  presetBtns.forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.th) === currentThreshold);
  });
  if (scannedItems.length > 0) recomputeAndRender();
}

thresholdSlider.addEventListener('input', () => setThreshold(thresholdSlider.value));
presetBtns.forEach((btn) => {
  btn.addEventListener('click', () => setThreshold(btn.dataset.th));
});

selectLowQualBtn.addEventListener('click', () => {
  if (!analysis || analysis.groups.length === 0) {
    showBanner('当前阈值下没有重复或相似分组可选', 'info');
    return;
  }
  selectedIds.clear();
  for (const g of analysis.groups) {
    for (const entry of g.items) {
      if (!entry.recommendedKeep) selectedIds.add(entry.item.id);
    }
  }
  renderCurrentView();
  updateSelectionButtons();
  showBanner(`已自动选中 ${selectedIds.size} 张低画质/冗余重复图（每组最高清那张已保留）`, 'info');
});

clearSelectionBtn.addEventListener('click', () => {
  selectedIds.clear();
  renderCurrentView();
  updateSelectionButtons();
});

quarantineBtn.addEventListener('click', quarantineSelectedFiles);

deleteSelectedBtn.addEventListener('click', () => {
  if (!deleteSelectedBtn.classList.contains('confirming')) {
    deleteSelectedBtn.classList.add('confirming');
    deleteSelectedBtn.textContent = `再次点击确认永久删除 (${selectedIds.size})`;
    deleteConfirmTimer = setTimeout(resetDeleteConfirm, 3500);
    return;
  }
  resetDeleteConfirm();
  permanentlyDeleteSelectedFiles();
});

applySortBtn.addEventListener('click', applySimilaritySortToFolder);
undoRenameBtn.addEventListener('click', undoLastRename);
stripPrefixBtn.addEventListener('click', stripAllSortPrefixes);

modalCloseBtn.addEventListener('click', closePreviewModal);
modalPrevBtn.addEventListener('click', () => {
  if (modalPos > 0) { modalPos -= 1; renderModalSlide(); }
});
modalNextBtn.addEventListener('click', () => {
  if (modalPos < modalSequence.length - 1) { modalPos += 1; renderModalSlide(); }
});
modalSelectBtn.addEventListener('click', () => {
  const item = modalSequence[modalPos];
  if (item) toggleSelectItem(item.id);
});
previewModal.addEventListener('click', (e) => {
  if (e.target === previewModal || e.target.classList.contains('modal-body')) {
    closePreviewModal();
  }
});

document.addEventListener('keydown', (e) => {
  if (modalPos < 0) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closePreviewModal();
  } else if (e.key === 'ArrowLeft' && modalPos > 0) {
    e.preventDefault();
    modalPos -= 1;
    renderModalSlide();
  } else if (e.key === 'ArrowRight' && modalPos < modalSequence.length - 1) {
    e.preventDefault();
    modalPos += 1;
    renderModalSlide();
  } else if (e.code === 'Space') {
    e.preventDefault();
    const item = modalSequence[modalPos];
    if (item) toggleSelectItem(item.id);
  }
});

window.addEventListener('beforeunload', revokeAllObjectUrls);
