export function detectImageMeta(bytes, _contentTypeHeader = "") {
  if (!bytes || bytes.length < 4) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mimeType: "image/jpeg" };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: "png", mimeType: "image/png" };
  }
  // GIF: GIF8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { ext: "gif", mimeType: "image/gif" };
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: "webp", mimeType: "image/webp" };
  }

  return null;
}

export function canonicalImageKey(url) {
  return String(url || "").trim().replace(/^https?:\/\//i, "//");
}

function createTimeoutSignal(parentSignal, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("图片请求超时")), timeoutMs);

  const onParentAbort = () => {
    controller.abort(parentSignal.reason || new Error("用户已取消"));
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener("abort", onParentAbort);
      }
    },
  };
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(signal.reason || new Error("用户已取消"));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new Error("用户已取消"));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function fetchImageWithFallback(url, options = {}) {
  const timeoutMs = options.timeoutMs || 15000;
  const parentSignal = options.signal || null;
  const trimmed = String(url || "").trim();
  const candidates = [];
  if (trimmed.startsWith("http://")) {
    candidates.push("https://" + trimmed.slice(7), trimmed);
  } else if (trimmed.startsWith("https://")) {
    candidates.push(trimmed, "http://" + trimmed.slice(8));
  } else if (trimmed) {
    candidates.push(trimmed);
  }

  let lastError = null;
  for (const candidate of candidates) {
    if (parentSignal && parentSignal.aborted) {
      throw parentSignal.reason || new Error("用户已取消");
    }
    const { signal, cleanup } = createTimeoutSignal(parentSignal, timeoutMs);
    try {
      const resp = await fetch(candidate, { method: "GET", signal });
      if (!resp.ok) {
        lastError = new Error(`HTTP ${resp.status}`);
        continue;
      }
      const bytes = new Uint8Array(await resp.arrayBuffer());
      const meta = detectImageMeta(bytes, resp.headers.get("content-type"));
      if (!meta) {
        lastError = new Error("响应内容不是有效图片");
        continue;
      }
      return { bytes, ext: meta.ext, mimeType: meta.mimeType, resolvedUrl: candidate };
    } catch (err) {
      lastError = err;
    } finally {
      cleanup();
    }
  }
  throw lastError || new Error("图片下载失败");
}

/**
 * 批量去重下载本期图片（限并发、失败不中断整体导出）。
 * @param {string[]} urls
 * @param {{
 *   concurrency?: number,
 *   delayMs?: number,
 *   coverUrl?: string|null,
 *   onProgress?: (info: { done: number, total: number, succeeded: number, failed: number, url: string, ok: boolean, error?: string }) => void,
 *   signal?: AbortSignal
 * }} [options]
 */
export async function downloadIssueImages(urls, options = {}) {
  const concurrency = Math.max(1, Math.min(4, options.concurrency || 2));
  const delayMs = options.delayMs ?? 120;
  const coverUrl = options.coverUrl ? String(options.coverUrl).trim() : null;
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
  const signal = options.signal || null;

  const coverKey = coverUrl ? canonicalImageKey(coverUrl) : null;
  const groups = [];
  const keyToGroup = new Map();
  for (const raw of urls || []) {
    const u = String(raw || "").trim();
    if (!u) continue;
    const key = canonicalImageKey(u);
    let group = keyToGroup.get(key);
    if (!group) {
      group = { key, primaryUrl: u, variants: new Set() };
      keyToGroup.set(key, group);
      groups.push(group);
    } else if (group.primaryUrl.startsWith("http://") && u.startsWith("https://")) {
      group.primaryUrl = u;
    }
    group.variants.add(u);
  }

  const rawImages = new Map();
  const urlMap = new Map();
  const errors = [];
  let cursor = 0;
  let done = 0;
  let succeeded = 0;
  let failed = 0;
  let imgCounter = 0;

  async function worker() {
    while (true) {
      if (signal && signal.aborted) break;
      const idx = cursor++;
      if (idx >= groups.length) break;
      const group = groups[idx];
      const url = group.primaryUrl;

      try {
        const res = await fetchImageWithFallback(url, { signal });
        const isCover = Boolean(coverKey && group.key === coverKey);
        let filename;
        if (isCover && !rawImages.has(`cover.${res.ext}`)) {
          filename = `cover.${res.ext}`;
        } else {
          imgCounter += 1;
          filename = `img_${String(imgCounter).padStart(4, "0")}.${res.ext}`;
        }
        rawImages.set(filename, {
          filename,
          mimeType: res.mimeType,
          bytes: res.bytes,
        });
        for (const variant of group.variants) {
          urlMap.set(variant, filename);
        }
        if (res.resolvedUrl) {
          urlMap.set(res.resolvedUrl, filename);
        }
        succeeded += 1;
        done += 1;
        if (onProgress) {
          onProgress({ done, total: groups.length, succeeded, failed, url, ok: true });
        }
      } catch (err) {
        if (signal && signal.aborted) break;
        const message = err && err.message ? err.message : String(err);
        failed += 1;
        done += 1;
        errors.push({ url, error: message });
        if (onProgress) {
          onProgress({ done, total: groups.length, succeeded, failed, url, ok: false, error: message });
        }
      }

      if (delayMs > 0 && cursor < groups.length) {
        try {
          await sleep(delayMs, signal);
        } catch (_abortErr) {
          break;
        }
      }
    }
  }

  const workers = [];
  const count = Math.min(concurrency, groups.length);
  for (let i = 0; i < count; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);

  // 保证 cover.* 排在最前，其余按文件名升序排列，确保 OPF manifest ID 确定性一致
  const sortedNames = Array.from(rawImages.keys()).sort((a, b) => {
    const aCover = a.startsWith("cover.");
    const bCover = b.startsWith("cover.");
    if (aCover && !bCover) return -1;
    if (!aCover && bCover) return 1;
    return a.localeCompare(b);
  });
  const images = new Map();
  for (const name of sortedNames) {
    images.set(name, rawImages.get(name));
  }

  return { images, urlMap, succeeded, failed, errors, total: groups.length };
}
