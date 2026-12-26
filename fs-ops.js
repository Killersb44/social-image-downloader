/**
 * 本地文件系统安全操作模块（File System Access API）
 *
 * 保障措施：
 *  1. 重命名前严格检查目标文件不存在，绝不截断/覆盖已有文件
 *  2. 复制式重命名与移动后校验写入字节数，写入失败自动清理残留目标文件
 *  3. 两阶段批量重命名记录每一步完成状态，中途失败自动逆序回滚并准确同步磁盘状态
 */

import { stripSortPrefix } from './similarity.js';

export async function fileExistsInDirectory(dirHandle, name) {
  try {
    await dirHandle.getFileHandle(name);
    return true;
  } catch (err) {
    if (err?.name === 'NotFoundError') return false;
    // 若存在同名目录（TypeMismatchError）或权限异常，也按“已占用”保守拒绝覆盖
    return true;
  }
}

/**
 * 安全的单文件重命名（绝不覆盖已存在的目标文件）
 */
export async function safeRenameInDirectory(dirHandle, oldName, newName) {
  if (oldName === newName) return;

  if (await fileExistsInDirectory(dirHandle, newName)) {
    throw new Error(`目标文件已存在，已拒绝覆盖：${newName}`);
  }

  const oldHandle = await dirHandle.getFileHandle(oldName);

  // 优先尝试原生 move()，不支持时回退到字节校验复制+删除
  if (typeof oldHandle.move === 'function') {
    try {
      await oldHandle.move(newName);
      return;
    } catch { /* fallback to verified copy+delete */ }
  }

  // 回退路径前再次确认目标不存在，避免并发或竞态覆盖
  if (await fileExistsInDirectory(dirHandle, newName)) {
    throw new Error(`目标文件已存在，已拒绝覆盖：${newName}`);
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
    try { await dirHandle.removeEntry(newName); } catch { /* ignore */ }
    throw err;
  }

  const verifyFile = await newHandle.getFile();
  if (verifyFile.size !== srcBytes.byteLength) {
    try { await dirHandle.removeEntry(newName); } catch { /* ignore */ }
    throw new Error(`重命名完整性校验失败：${oldName} -> ${newName}`);
  }

  await dirHandle.removeEntry(oldName);
}

/**
 * 安全复制文件到目标目录（自动避开重名，失败清理半成品）
 */
export async function copyFileToDirectorySafe(srcHandle, targetDirHandle, targetName) {
  const srcFile = await srcHandle.getFile();
  const bytes = await srcFile.arrayBuffer();

  let finalName = targetName;
  const dotIdx = targetName.lastIndexOf('.');
  const stem = dotIdx > 0 ? targetName.slice(0, dotIdx) : targetName;
  const ext = dotIdx > 0 ? targetName.slice(dotIdx) : '';

  let foundFreeSlot = false;
  for (let suffix = 0; suffix < 999; suffix += 1) {
    const candidate = suffix === 0 ? targetName : `${stem}_${suffix}${ext}`;
    if (!(await fileExistsInDirectory(targetDirHandle, candidate))) {
      finalName = candidate;
      foundFreeSlot = true;
      break;
    }
  }
  if (!foundFreeSlot) {
    throw new Error(`目标目录重名过多，无法生成可用文件名：${targetName}`);
  }

  const destHandle = await targetDirHandle.getFileHandle(finalName, { create: true });
  const writable = await destHandle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (err) {
    try { await writable.abort(); } catch { /* ignore */ }
    try { await targetDirHandle.removeEntry(finalName); } catch { /* ignore */ }
    throw err;
  }

  const verify = await destHandle.getFile();
  if (verify.size !== bytes.byteLength) {
    try { await targetDirHandle.removeEntry(finalName); } catch { /* ignore */ }
    throw new Error(`复制完整性校验失败：${targetName}`);
  }
  return finalName;
}

async function allocateUniqueTempName(dirHandle, stamp, index, baseName) {
  const cleanBase = stripSortPrefix(baseName);
  for (let retry = 0; retry < 50; retry += 1) {
    const suffix = retry === 0 ? '' : `_${retry}`;
    const candidate = `__sidl_tmp_${stamp}_${index}${suffix}_${cleanBase}`;
    if (!(await fileExistsInDirectory(dirHandle, candidate))) {
      return candidate;
    }
  }
  throw new Error(`无法分配无冲突临时文件名：${baseName}`);
}

async function syncItemHandle(entry, diskName) {
  if (!entry?.item) return;
  entry.item.name = diskName;
  try {
    entry.item.fileHandle = await entry.dirHandle.getFileHandle(diskName);
  } catch { /* ignore */ }
}

/**
 * 带完整事务回滚的两阶段批量重命名
 *
 * - 预先检查目标文件名不与批次外已存在文件冲突
 * - Phase 1: oldName -> unique tmpName
 * - Phase 2: tmpName -> newName
 * - 任一步失败时自动逆序回滚已改名文件并同步内存中的 item.name/fileHandle
 */
export async function executeTwoPhaseRename(plan, onProgress = null) {
  const changing = (plan || []).filter((p) => p.oldName !== p.newName);
  if (changing.length === 0) return [];

  // 预检：禁止目标文件名覆盖同目录中不在本批次内的已有文件
  const oldNamesByDir = new Map();
  for (const p of changing) {
    if (!oldNamesByDir.has(p.dirHandle)) oldNamesByDir.set(p.dirHandle, new Set());
    oldNamesByDir.get(p.dirHandle).add(p.oldName);
  }
  for (const p of changing) {
    const batchOldNames = oldNamesByDir.get(p.dirHandle);
    if (!batchOldNames.has(p.newName) && (await fileExistsInDirectory(p.dirHandle, p.newName))) {
      throw new Error(`目录中已存在同名文件「${p.newName}」，已取消本次重命名以避免覆盖`);
    }
  }

  const stamp = Date.now().toString(36);
  const staged = [];    // 已从 oldName -> tmpName
  const finalized = []; // 已从 tmpName -> newName
  let failedStepLabel = '';

  try {
    // Phase 1: 全部移至无冲突临时名
    for (let i = 0; i < changing.length; i += 1) {
      const p = changing[i];
      failedStepLabel = `准备重命名「${p.oldName}」`;
      const tmpName = await allocateUniqueTempName(p.dirHandle, stamp, i, p.oldName);
      if (onProgress) onProgress(`准备重命名 (${i + 1}/${changing.length})...`, i + 1, changing.length * 2);
      await safeRenameInDirectory(p.dirHandle, p.oldName, tmpName);
      const rec = { ...p, tmpName, currentDiskName: tmpName };
      staged.push(rec);
      await syncItemHandle(rec, tmpName);
    }

    // Phase 2: 从临时名写入最终目标名
    for (let i = 0; i < staged.length; i += 1) {
      const rec = staged[i];
      failedStepLabel = `写入目标文件名「${rec.newName}」`;
      if (onProgress) {
        onProgress(`写入新文件名 (${i + 1}/${staged.length})：${rec.newName}`, changing.length + i + 1, changing.length * 2);
      }
      await safeRenameInDirectory(rec.dirHandle, rec.tmpName, rec.newName);
      rec.currentDiskName = rec.newName;
      finalized.push(rec);
      await syncItemHandle(rec, rec.newName);
    }

    return finalized.map((rec) => ({
      item: rec.item,
      dirHandle: rec.dirHandle,
      currentName: rec.newName,
      prevName: rec.oldName,
    }));
  } catch (err) {
    // 自动回滚：先将 Phase 2 已落盘的新名退回临时名，再将所有临时名还原为原名
    let rolledBack = 0;
    const rollbackErrors = [];

    for (let i = finalized.length - 1; i >= 0; i -= 1) {
      const rec = finalized[i];
      try {
        await safeRenameInDirectory(rec.dirHandle, rec.newName, rec.tmpName);
        rec.currentDiskName = rec.tmpName;
        await syncItemHandle(rec, rec.tmpName);
      } catch (rbErr) {
        rollbackErrors.push(`${rec.newName} (${rbErr.message})`);
      }
    }

    for (let i = staged.length - 1; i >= 0; i -= 1) {
      const rec = staged[i];
      if (rec.currentDiskName !== rec.tmpName) continue;
      try {
        await safeRenameInDirectory(rec.dirHandle, rec.tmpName, rec.oldName);
        rec.currentDiskName = rec.oldName;
        await syncItemHandle(rec, rec.oldName);
        rolledBack += 1;
      } catch (rbErr) {
        rollbackErrors.push(`${rec.tmpName} -> ${rec.oldName} (${rbErr.message})`);
      }
    }

    const rollbackSummary =
      rollbackErrors.length === 0
        ? `已自动完整回滚 ${rolledBack} 个已改动文件。`
        : `已回滚 ${rolledBack} 个文件，仍有 ${rollbackErrors.length} 个未还原（${rollbackErrors.slice(0, 3).join('；')}），请检查文件是否被占用后重新扫描。`;

    throw new Error(`${failedStepLabel}失败（${err.message}）。${rollbackSummary}`);
  }
}
