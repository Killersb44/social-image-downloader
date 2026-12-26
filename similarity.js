/**
 * 本地图片查重与视觉相似排序核心算法（纯 JS，零外部依赖，可独立单测）
 *
 * 视觉指纹组合：
 *  1. SHA-256：字节级完全重复检测（100% 精确）
 *  2. 63 维归一化 2D-DCT 连续频域向量（32×32 灰度 -> 8×8 低频 AC 分量）：
 *     无二值化过零抖动，天然抗亮度/对比度变化、抗缩放重压缩，对棚拍人像/纯色天空尤其稳健
 *  3. 64-bit dHash（9×8 水平梯度）：敏锐捕捉画面边缘结构
 *  4. 4×4 RGB 空间色彩特征（48 维）：区分构图相近但配色/打光不同的场景
 */

const DCT_N = 32;
const DCT_K = 8;
const COS_TABLE = Array.from({ length: DCT_K }, (_, k) => {
  const row = new Float64Array(DCT_N);
  const scale = k === 0 ? Math.sqrt(1 / DCT_N) : Math.sqrt(2 / DCT_N);
  for (let n = 0; n < DCT_N; n += 1) {
    row[n] = scale * Math.cos(((2 * n + 1) * k * Math.PI) / (2 * DCT_N));
  }
  return row;
});

function rgbaToGray(rgba, count) {
  const gray = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const o = i * 4;
    gray[i] = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
  }
  return gray;
}

function computeDct8x8(rgba32x32) {
  const gray = rgbaToGray(rgba32x32, DCT_N * DCT_N);

  const temp = new Float64Array(DCT_N * DCT_K);
  for (let y = 0; y < DCT_N; y += 1) {
    const rowOff = y * DCT_N;
    for (let u = 0; u < DCT_K; u += 1) {
      const cosRow = COS_TABLE[u];
      let sum = 0;
      for (let x = 0; x < DCT_N; x += 1) {
        sum += gray[rowOff + x] * cosRow[x];
      }
      temp[y * DCT_K + u] = sum;
    }
  }

  const dct8x8 = new Float64Array(DCT_K * DCT_K);
  for (let v = 0; v < DCT_K; v += 1) {
    const cosCol = COS_TABLE[v];
    for (let u = 0; u < DCT_K; u += 1) {
      let sum = 0;
      for (let y = 0; y < DCT_N; y += 1) {
        sum += temp[y * DCT_K + u] * cosCol[y];
      }
      dct8x8[v * DCT_K + u] = sum;
    }
  }
  return dct8x8;
}

/**
 * 64-bit 梯度感知哈希 dHash（输入 9×8 RGBA）
 */
export function computeDHashFromRgba(rgba9x8) {
  const gray = rgbaToGray(rgba9x8, 9 * 8);
  let hash = 0n;
  let bit = 0n;
  for (let y = 0; y < 8; y += 1) {
    const rowOff = y * 9;
    for (let x = 0; x < 8; x += 1) {
      if (gray[rowOff + x] > gray[rowOff + x + 1]) {
        hash |= 1n << bit;
      }
      bit += 1n;
    }
  }
  return hash;
}

/**
 * 63 维 L2 归一化 2D-DCT 低频交流向量（输入 32×32 RGBA）
 * 相比传统二值 pHash，不会在平滑背景/棚拍渐变上产生随机比特翻转
 */
export function computeDctVectorFromRgba(rgba32x32) {
  const dct8x8 = computeDct8x8(rgba32x32);
  const vec = new Float32Array(63);
  let normSq = 0;
  for (let i = 1; i < 64; i += 1) {
    const val = dct8x8[i];
    vec[i - 1] = val;
    normSq += val * val;
  }
  const norm = Math.sqrt(normSq);
  if (norm > 1e-6) {
    for (let i = 0; i < 63; i += 1) {
      vec[i] /= norm;
    }
  }
  return vec;
}

/**
 * 兼容导出：64-bit pHash
 */
export function computePHashFromRgba(rgba32x32) {
  const dct8x8 = computeDct8x8(rgba32x32);
  let sum = 0;
  for (let i = 1; i < 64; i += 1) sum += dct8x8[i];
  const avg = sum / 63;

  let hash = 0n;
  for (let i = 1; i < 64; i += 1) {
    if (dct8x8[i] > avg) {
      hash |= 1n << BigInt(i);
    }
  }
  return hash;
}

/**
 * 4×4 RGB 空间色彩签名（输入 4×4 RGBA -> 48 个 [0,1] 浮点数）
 */
export function computeColorSignatureFromRgba(rgba4x4) {
  const sig = new Float32Array(16 * 3);
  for (let i = 0; i < 16; i += 1) {
    const o = i * 4;
    const s = i * 3;
    sig[s] = rgba4x4[o] / 255;
    sig[s + 1] = rgba4x4[o + 1] / 255;
    sig[s + 2] = rgba4x4[o + 2] / 255;
  }
  return sig;
}

export function hammingDistance64(a, b) {
  let x = a ^ b;
  let dist = 0;
  while (x > 0n) {
    x &= x - 1n;
    dist += 1;
  }
  return dist;
}

function dctCosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    const a = vecA[i];
    const b = vecB[i];
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  // 两张都是纯色图时视为结构一致，交由色彩特征区分
  if (normA < 1e-8 && normB < 1e-8) return 1;
  if (normA < 1e-8 || normB < 1e-8) return 0;
  return Math.max(0, Math.min(1, dot));
}

export function colorSimilarity(sigA, sigB) {
  if (!sigA || !sigB || sigA.length !== sigB.length) return 1;
  let l1 = 0;
  for (let i = 0; i < sigA.length; i += 1) {
    l1 += Math.abs(sigA[i] - sigB[i]);
  }
  // 适度放大色彩差异敏感度（L1 均值 0.35 以上即视为配色明显不同）
  return Math.max(0, 1 - (l1 / sigA.length) * 2.2);
}

/**
 * 计算两张图片综合视觉相似度（0~100）
 */
export function computePairSimilarity(a, b) {
  if (a.sha256 && b.sha256 && a.sha256 === b.sha256) {
    return { score: 100, exact: true };
  }

  const dctSim = a.dctVec && b.dctVec
    ? dctCosineSimilarity(a.dctVec, b.dctVec)
    : Math.max(0, 1 - hammingDistance64(a.pHash || 0n, b.pHash || 0n) / 63);
  const dSim = Math.max(0, 1 - hammingDistance64(a.dHash || 0n, b.dHash || 0n) / 64);
  const cSim = colorSimilarity(a.colorSig, b.colorSig);

  let aspectFactor = 1;
  if (a.width && a.height && b.width && b.height) {
    const ra = a.width / a.height;
    const rb = b.width / b.height;
    const ratioDiff = Math.max(ra / rb, rb / ra);
    if (ratioDiff > 1.75) {
      aspectFactor = 0.84;
    } else if (ratioDiff > 1.35) {
      aspectFactor = 0.93;
    }
  }

  // 连续 DCT 频域结构权重最高（55%），搭配色彩布局（25%）与局部梯度 dHash（20%）
  const raw = (0.55 * dctSim + 0.25 * cSim + 0.20 * dSim) * aspectFactor;
  const score = Math.min(99, Math.max(0, Math.round(raw * 100)));
  return { score, exact: false };
}

function compareQualityDesc(a, b) {
  const pxA = (a.width || 0) * (a.height || 0);
  const pxB = (b.width || 0) * (b.height || 0);
  if (pxB !== pxA) return pxB - pxA;
  if ((b.size || 0) !== (a.size || 0)) return (b.size || 0) - (a.size || 0);
  return String(a.name || '').localeCompare(String(b.name || ''));
}

/**
 * 构建全图相似度矩阵，执行防链式漂移聚类 + 全局相似链排序
 */
export function analyzeAndOrderImages(items, threshold = 84) {
  const n = items.length;
  if (n === 0) {
    return {
      groups: [],
      ordered: [],
      exactGroupCount: 0,
      similarGroupCount: 0,
      duplicateItemCount: 0,
      reclaimableBytes: 0,
    };
  }

  const simMatrix = new Uint8Array(n * n);
  const exactPairs = [];
  const simPairs = [];

  for (let i = 0; i < n; i += 1) {
    simMatrix[i * n + i] = 100;
    for (let j = i + 1; j < n; j += 1) {
      const { score, exact } = computePairSimilarity(items[i], items[j]);
      simMatrix[i * n + j] = score;
      simMatrix[j * n + i] = score;
      if (exact) {
        exactPairs.push({ i, j, score: 100, exact: true });
      } else if (score >= threshold) {
        simPairs.push({ i, j, score, exact: false });
      }
    }
  }

  simPairs.sort((a, b) => b.score - a.score);
  const allEdges = [...exactPairs, ...simPairs];

  const clusterOf = new Int32Array(n).fill(-1);
  const clusters = [];
  const minLinkThreshold = Math.max(60, threshold - 4);

  for (const edge of allEdges) {
    const ci = clusterOf[edge.i];
    const cj = clusterOf[edge.j];

    if (ci === -1 && cj === -1) {
      const cid = clusters.length;
      clusters.push({ members: [edge.i, edge.j], hasExact: edge.exact });
      clusterOf[edge.i] = cid;
      clusterOf[edge.j] = cid;
    } else if (ci !== -1 && cj === -1) {
      const cluster = clusters[ci];
      const ok = edge.exact || cluster.members.every((m) => simMatrix[m * n + edge.j] >= minLinkThreshold);
      if (ok) {
        cluster.members.push(edge.j);
        if (edge.exact) cluster.hasExact = true;
        clusterOf[edge.j] = ci;
      }
    } else if (ci === -1 && cj !== -1) {
      const cluster = clusters[cj];
      const ok = edge.exact || cluster.members.every((m) => simMatrix[m * n + edge.i] >= minLinkThreshold);
      if (ok) {
        cluster.members.push(edge.i);
        if (edge.exact) cluster.hasExact = true;
        clusterOf[edge.i] = cj;
      }
    } else if (ci !== cj) {
      const ca = clusters[ci];
      const cb = clusters[cj];
      const canMerge =
        edge.exact ||
        ca.members.every((ma) => cb.members.every((mb) => simMatrix[ma * n + mb] >= minLinkThreshold));
      if (canMerge) {
        for (const m of cb.members) {
          ca.members.push(m);
          clusterOf[m] = ci;
        }
        if (cb.hasExact || edge.exact) ca.hasExact = true;
        cb.members = [];
      }
    }
  }

  const groups = [];
  for (const raw of clusters) {
    if (raw.members.length < 2) continue;
    raw.members.sort((idxA, idxB) => compareQualityDesc(items[idxA], items[idxB]));

    let maxScore = 0;
    let minScore = 100;
    for (let a = 0; a < raw.members.length; a += 1) {
      for (let b = a + 1; b < raw.members.length; b += 1) {
        const s = simMatrix[raw.members[a] * n + raw.members[b]];
        if (s > maxScore) maxScore = s;
        if (s < minScore) minScore = s;
      }
    }

    groups.push({
      memberIndices: raw.members,
      items: raw.members.map((idx, pos) => ({
        item: items[idx],
        recommendedKeep: pos === 0,
        simToKeeper: pos === 0 ? 100 : simMatrix[raw.members[0] * n + idx],
      })),
      hasExact: raw.hasExact,
      allExact: minScore === 100,
      maxScore,
      minScore,
    });
  }

  groups.sort((a, b) => {
    if (a.hasExact !== b.hasExact) return Number(b.hasExact) - Number(a.hasExact);
    if (b.maxScore !== a.maxScore) return b.maxScore - a.maxScore;
    return b.items.length - a.items.length;
  });

  let exactGroupCount = 0;
  let similarGroupCount = 0;
  let duplicateItemCount = 0;
  let reclaimableBytes = 0;

  groups.forEach((g, idx) => {
    g.groupNumber = idx + 1;
    if (g.hasExact) exactGroupCount += 1;
    else similarGroupCount += 1;
    duplicateItemCount += g.items.length - 1;
    for (let k = 1; k < g.items.length; k += 1) {
      reclaimableBytes += g.items[k].item.size || 0;
    }
  });

  const ordered = [];
  const used = new Uint8Array(n);
  let seqGroup = 0;

  for (const g of groups) {
    seqGroup += 1;
    g.items.forEach((entry, memberPos) => {
      const idx = g.memberIndices[memberPos];
      used[idx] = 1;
      ordered.push({
        item: entry.item,
        groupSeq: seqGroup,
        memberSeq: memberPos + 1,
        inCluster: true,
        clusterSize: g.items.length,
        clusterScore: g.maxScore,
        recommendedKeep: entry.recommendedKeep,
      });
    });
  }

  const remaining = [];
  for (let i = 0; i < n; i += 1) {
    if (!used[i]) remaining.push(i);
  }

  if (remaining.length > 0) {
    let startPos = 0;
    let bestSeedScore = -1;
    for (let a = 0; a < remaining.length; a += 1) {
      const ia = remaining[a];
      let localBest = -1;
      for (let b = 0; b < remaining.length; b += 1) {
        if (a === b) continue;
        const s = simMatrix[ia * n + remaining[b]];
        if (s > localBest) localBest = s;
      }
      if (localBest > bestSeedScore) {
        bestSeedScore = localBest;
        startPos = a;
      }
    }

    const unvisited = new Set(remaining);
    let current = remaining[startPos];

    while (unvisited.size > 0) {
      unvisited.delete(current);
      seqGroup += 1;
      ordered.push({
        item: items[current],
        groupSeq: seqGroup,
        memberSeq: 1,
        inCluster: false,
        clusterSize: 1,
        clusterScore: 0,
        recommendedKeep: true,
      });

      if (unvisited.size === 0) break;

      let nextBest = -1;
      let nextScore = -1;
      for (const cand of unvisited) {
        const s = simMatrix[current * n + cand];
        if (s > nextScore) {
          nextScore = s;
          nextBest = cand;
        }
      }
      current = nextBest;
    }
  }

  return {
    groups,
    ordered,
    exactGroupCount,
    similarGroupCount,
    duplicateItemCount,
    reclaimableBytes,
  };
}

// ==================== 排序重命名前缀工具 ====================

const SORT_PREFIX_RE = /^S\d{3,4}_\d{2,3}_/;

export function stripSortPrefix(filename) {
  return String(filename || '').replace(SORT_PREFIX_RE, '');
}

export function buildSortedFilename(originalName, groupSeq, memberSeq, groupPad = 3) {
  const base = stripSortPrefix(originalName);
  const gStr = String(groupSeq).padStart(groupPad, '0');
  const mStr = String(memberSeq).padStart(2, '0');
  return `S${gStr}_${mStr}_${base}`;
}
