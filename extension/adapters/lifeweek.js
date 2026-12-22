import { extractImageUrls } from "../core/html-to-xhtml.js";
import { sanitizeFilename } from "../core/epub-builder.js";

export const LIFEWEEK_ORIGIN = "https://www.lifeweek.com.cn";

function normalizeId(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!/^\d+$/.test(s)) return null;
  if (Number(s) <= 0) return null;
  return s;
}

export function parseLifeweekUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) return { magId: null, artId: null };

  if (/^\d+$/.test(raw)) {
    return { magId: raw, artId: null };
  }

  let pathname = raw;
  try {
    const parsed = new URL(raw, LIFEWEEK_ORIGIN);
    pathname = parsed.pathname;
  } catch (_err) {
    pathname = raw;
  }

  const magMatch = pathname.match(/\/magazine\/(\d+)(?:\/|$|\?)/);
  const artMatch = pathname.match(/\/article\/(\d+)(?:\/|$|\?)/);

  return {
    magId: magMatch ? magMatch[1] : null,
    artId: artMatch ? artMatch[1] : null,
  };
}

export function normalizePubDate(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";

  const cnMatch = s.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (cnMatch) {
    const [, y, m, d] = cnMatch;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }

  const isoMatch = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }

  return s;
}

export function formatRecommendedFilename(issue) {
  const year = sanitizeFilename(issue.year ? String(issue.year).trim() : "") || "年份未知";
  const rawQikan = issue.qikan ? String(issue.qikan).trim().replace(/[\\/]+/g, "-") : "";
  const cleanQikan = sanitizeFilename(rawQikan);
  const paddedQikan = /^\d$/.test(cleanQikan) ? cleanQikan.padStart(2, "0") : cleanQikan;
  const qikan = paddedQikan ? `第${paddedQikan}期` : "期号未知";
  const titlePart =
    sanitizeFilename(issue.title || "未命名")
      .slice(0, 32)
      .replace(/\.+$/g, "")
      .trim() || "未命名";
  return `${year}-${qikan}-${titlePart}.epub`;
}

function normalizeAuthors(value) {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") return item.trim();
        if (item && typeof item === "object") return String(item.name || item.authorName || "").trim();
        return "";
      })
      .filter(Boolean)
      .join("、");
  }
  return String(value).trim();
}

function extractImageUrlsSafe(html, parseHtml) {
  if (!html) return [];
  if (typeof parseHtml === "function" || typeof DOMParser === "function") {
    return extractImageUrls(html, { parseHtml });
  }
  // 供无 DOMParser 的 Node 单测环境使用的轻量兜底
  const urls = [];
  const seen = new Set();
  const re = /<img[^>]+(?:src|data-src)=["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const u = m[1].trim();
    if (u && /^https?:\/\//i.test(u) && !seen.has(u)) {
      seen.add(u);
      urls.push(u);
    }
  }
  return urls;
}

function sleepRandom(minMs, maxMs, signal) {
  const lo = Math.max(0, Number(minMs) || 0);
  const hi = Math.max(lo, Number(maxMs) || lo);
  const delay = lo + Math.floor(Math.random() * (hi - lo + 1));
  if (delay <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(signal.reason || new Error("用户已取消"));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, delay);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new Error("用户已取消"));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function fetchIssueMetadata(magId, fetchJson) {
  const normalizedMagId = normalizeId(magId);
  if (!normalizedMagId) throw new Error("无效的期号 ID");

  const payload = await fetchJson(`/api/magazine/${normalizedMagId}`);
  const detail = payload && payload.model && payload.model.detail;
  if (!detail) {
    throw new Error(`未获取到期号 ${normalizedMagId} 的元数据`);
  }

  const subscribeState = Number(detail.subscribeState ?? 0);
  const resolvedId = String(detail.id || normalizedMagId);
  return {
    id: resolvedId,
    source: "lifeweek",
    uid: `urn:lifeweek:mag:${resolvedId}`,
    magazineName: String(detail.magazineName || "三联生活周刊").trim(),
    year: detail.year ? String(detail.year).trim() : "",
    qikan: detail.qikan ? String(detail.qikan).trim() : "",
    totalQikan: detail.totalQikan ? String(detail.totalQikan).trim() : "",
    pubDate: normalizePubDate(detail.pubTime),
    title: String(detail.name || "").trim(),
    subtitle: String(detail.title || "").trim(),
    coverPic: detail.coverPic ? String(detail.coverPic).trim() : "",
    subscribeState,
    isSubscribed: subscribeState === 2,
  };
}

export async function resolveMagIdFromArticle(artId, fetchJson) {
  const normalizedArtId = normalizeId(artId);
  if (!normalizedArtId) return null;

  const payload = await fetchJson(`/api/article/${normalizedArtId}`);
  const model = payload && payload.model;
  if (!model || !model.zhuanlan) return null;
  return normalizeId(model.zhuanlan.id);
}

export async function collectSeedArticleIds(magId, initialArtId, fetchJson) {
  const normalizedMagId = normalizeId(magId);
  const seeds = [];
  const seen = new Set();

  const pushSeed = (rawId) => {
    const id = normalizeId(rawId);
    if (id && !seen.has(id)) {
      seen.add(id);
      seeds.push(id);
    }
  };

  if (normalizedMagId) {
    try {
      const chPayload = await fetchJson(`/api/magazine/${normalizedMagId}/chapterList`);
      const songList = chPayload && chPayload.model && chPayload.model.songList;
      if (Array.isArray(songList)) {
        for (const item of songList) {
          if (!item || typeof item !== "object") continue;
          if (item.zhuanlanId && normalizeId(item.zhuanlanId) !== normalizedMagId) continue;
          pushSeed(item.artId ?? item.articleId ?? item.id);
        }
      }
    } catch (_err) {
      // chapterList 非强依赖，继续尝试 aboutArticle 与 initialArtId
    }

    try {
      const aboutPayload = await fetchJson(`/api/magazine/${normalizedMagId}/aboutArticle`);
      const model = aboutPayload && aboutPayload.model;
      const candidates = Array.isArray(model)
        ? model
        : model && typeof model === "object"
          ? Object.values(model).flatMap((v) => (Array.isArray(v) ? v : []))
          : [];
      for (const item of candidates) {
        if (!item || typeof item !== "object") continue;
        if (item.zhuanlanId && normalizeId(item.zhuanlanId) !== normalizedMagId) continue;
        pushSeed(item.artId ?? item.articleId ?? item.id);
      }
    } catch (_err) {
      // aboutArticle 仅作辅助种子来源
    }
  }

  // initialArtId 放在最后兜底，避免链表断裂时把后半期文章排到前半期前面
  pushSeed(initialArtId);

  return seeds;
}

export function normalizeArticleModel(model, expectedMagId, parseHtml = null) {
  if (!model || typeof model !== "object") return null;

  const id = normalizeId(model.id);
  if (!id) return null;

  const zl = model.zhuanlan && typeof model.zhuanlan === "object" ? model.zhuanlan : {};
  const artMagId = normalizeId(zl.id);
  if (expectedMagId && artMagId && artMagId !== String(expectedMagId)) {
    return null;
  }

  const rawFeeType = model.feeType;
  const feeType =
    rawFeeType === null || rawFeeType === undefined || rawFeeType === ""
      ? 1
      : Number(rawFeeType);
  const subscribe = Number(model.subscribe ?? 0);
  const isUnlocked = subscribe === 2 || feeType === 0;
  const locked = !isUnlocked;

  const column =
    (model.lanmuInfo && model.lanmuInfo.lanmuName) ||
    model.lanmu ||
    "正文";

  const content = typeof model.content === "string" ? model.content : "";
  const rawPicList = Array.isArray(model.picList) ? model.picList : [];
  const galleryItems = rawPicList
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => item && typeof item === "object")
    .sort((a, b) => {
      const sa = Number(a.item.sort);
      const sb = Number(b.item.sort);
      const na = Number.isFinite(sa) ? sa : a.idx;
      const nb = Number.isFinite(sb) ? sb : b.idx;
      if (na !== nb) return na - nb;
      return a.idx - b.idx;
    })
    .map(({ item, idx }) => {
      const picUrl = String(item.pic || item.capturedPic || "").trim();
      const safePicUrl = /^https?:\/\//i.test(picUrl) ? picUrl : "";
      const sortVal = Number(item.sort);
      return {
        sort: Number.isFinite(sortVal) ? sortVal : idx,
        title: String(item.title || "").trim(),
        picUrl: safePicUrl,
        desc: String(item.desc || "").trim(),
        author: normalizeAuthors(item.author),
      };
    })
    .filter((entry) => entry.picUrl || entry.title || entry.desc);

  const imageUrls = extractImageUrlsSafe(content, parseHtml);
  const seenImg = new Set(imageUrls);
  for (const card of galleryItems) {
    if (card.picUrl && !seenImg.has(card.picUrl)) {
      seenImg.add(card.picUrl);
      imageUrls.push(card.picUrl);
    }
  }

  const attrib = Number(model.attrib ?? 0);
  const isGallery = galleryItems.length > 0 && !content.trim();
  let wordNum = Number(model.wordNum || 0) || 0;
  if (wordNum === 0 && galleryItems.length > 0) {
    wordNum = galleryItems.reduce((sum, card) => sum + card.title.length + card.desc.length, 0);
  }

  return {
    id,
    magId: artMagId || (expectedMagId ? String(expectedMagId) : ""),
    column: String(column).trim() || "正文",
    title: String(model.title || "未命名文章").trim(),
    subtitle: String(model.stitle || "").trim(),
    daodu: String(model.daodu || model.summary || "").trim(),
    author: normalizeAuthors(model.aritcleAuthors ?? model.articleAuthors),
    picAuthor: normalizeAuthors(model.picAuthors),
    pubDate: normalizePubDate(zl.pubTime || model.pubTime),
    wordNum,
    attrib,
    isGallery,
    galleryItems,
    feeType,
    subscribe,
    locked,
    lockNotice: locked
      ? content.trim()
        ? "本文在接口中标记为未解锁状态（可能为试读片段或单独订阅的音频/播客图文），仅保留网页端可见内容，扩展不会绕过付费限制。"
        : "本文当前处于未解锁状态（未订阅或尚未开放），扩展不会绕过付费限制。"
      : "",
    contentHtml: content,
    imageUrls,
    lastArticleId: normalizeId(model.lastArticleId),
    nextArticleId: normalizeId(model.nextArticleId),
  };
}

/**
 * 利用 chapterList / aboutArticle / 当前文章作为种子，通过 lastArticleId/nextArticleId 双向链表
 * 礼貌串行遍历整期全部文章（包含无音频文章）。
 */
export async function fetchAllIssueArticles(magId, seeds, options = {}) {
  const normalizedMagId = normalizeId(magId);
  if (!normalizedMagId) throw new Error("无效的期号 ID");

  const minDelayMs = options.minDelayMs ?? 800;
  const maxDelayMs = options.maxDelayMs ?? 1300;
  const maxArticles = Math.max(10, Math.min(200, options.maxArticles ?? 150));
  const retryCount = Math.max(0, Math.min(4, options.retryCount ?? 2));
  const retryBaseDelayMs = Math.max(0, Number(options.retryBaseDelayMs ?? 1200));
  const fetchJson = options.fetchJson;
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
  const signal = options.signal || null;
  const parseHtml = options.parseHtml || null;

  if (typeof fetchJson !== "function") {
    throw new Error("缺少 fetchJson 请求器");
  }

  const seedList = (seeds || []).map(normalizeId).filter(Boolean);
  if (seedList.length === 0) {
    throw new Error("未在目录接口中找到文章入口，请先打开本期任意一篇文章页再点击扩展导出。");
  }

  const cache = new Map(); // artId -> article | null
  let requestCount = 0;

  async function loadArticle(rawId) {
    const id = normalizeId(rawId);
    if (!id) return null;
    if (cache.has(id)) return cache.get(id);
    if (cache.size >= maxArticles) return null;

    if (requestCount > 0) {
      await sleepRandom(minDelayMs, maxDelayMs, signal);
    }
    if (signal && signal.aborted) {
      throw signal.reason || new Error("用户已取消");
    }

    requestCount += 1;
    let payload = null;
    let lastError = null;
    const maxAttempts = retryCount + 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        payload = await fetchJson(`/api/article/${id}`);
        lastError = null;
        break;
      } catch (err) {
        if (signal && signal.aborted) throw err;
        lastError = err;
        if (attempt < maxAttempts) {
          const errMsg = err && err.message ? err.message : String(err);
          if (onProgress) {
            onProgress({
              phase: "article_retry",
              artId: id,
              attempt,
              error: errMsg,
              fetched: Array.from(cache.values()).filter(Boolean).length,
              seedCount: seedList.length,
            });
          }
          const backoff = retryBaseDelayMs * attempt;
          if (backoff > 0) {
            await sleepRandom(backoff, Math.round(backoff * 1.4), signal);
          }
        }
      }
    }

    if (lastError) {
      cache.set(id, null);
      if (onProgress) {
        onProgress({
          phase: "article_error",
          artId: id,
          error: lastError && lastError.message ? lastError.message : String(lastError),
          fetched: Array.from(cache.values()).filter(Boolean).length,
          seedCount: seedList.length,
        });
      }
      return null;
    }

    const article = normalizeArticleModel(payload && payload.model, normalizedMagId, parseHtml);
    cache.set(id, article);

    if (article && onProgress) {
      onProgress({
        phase: "article_loaded",
        article,
        fetched: Array.from(cache.values()).filter(Boolean).length,
        seedCount: seedList.length,
      });
    }
    return article;
  }

  const chains = [];

  for (const seedId of seedList) {
    if (cache.has(seedId)) continue;
    if (cache.size >= maxArticles) break;

    const center = await loadArticle(seedId);
    if (!center) continue;

    const chain = [center];

    // 向期首回溯
    let cursor = center.lastArticleId;
    while (cursor && !cache.has(cursor) && cache.size < maxArticles) {
      const prev = await loadArticle(cursor);
      if (!prev) break;
      chain.unshift(prev);
      cursor = prev.lastArticleId;
    }

    // 向期末推进
    cursor = center.nextArticleId;
    while (cursor && !cache.has(cursor) && cache.size < maxArticles) {
      const next = await loadArticle(cursor);
      if (!next) break;
      chain.push(next);
      cursor = next.nextArticleId;
    }

    chains.push(chain);
  }

  const seenOut = new Set();
  const orderedArticles = [];
  for (const chain of chains) {
    for (const art of chain) {
      if (seenOut.has(art.id)) continue;
      seenOut.add(art.id);
      orderedArticles.push({
        ...art,
        index: orderedArticles.length + 1,
      });
    }
  }

  return orderedArticles;
}

const GENERIC_SITE_TITLES = new Set([
  "三联生活周刊",
  "三联生活网",
  "杂志",
  "三联生活周刊一本杂志和他倡导的生活",
]);

function normalizeTitleKey(text) {
  return String(text || "")
    .replace(/[，。！？、：；“”‘’"'·\-—–|()（）【】《》\s]/g, "")
    .toLowerCase();
}

export function parseVisibleIssueMeta({
  visibleIssueNum = "",
  visibleTotalNum = "",
  visibleIssueTitle = "",
  tabTitle = "",
} = {}) {
  const totalText = String(visibleTotalNum || "").trim();
  const yearMatch = totalText.match(/(\d{4})\s*年/);
  const totalMatch = totalText.match(/总第\s*(\d+)\s*期/);
  const qikanMatch = String(visibleIssueNum || "").match(/(\d+)/);

  let title = String(visibleIssueTitle || "").trim();
  if (!title && tabTitle) {
    title = String(tabTitle)
      .replace(/[-–—]\s*三联生活(?:网|周刊).*$/i, "")
      .replace(/^三联生活(?:周刊|网)[：:|·\-\s]+/i, "")
      .replace(/^\d{4}\s*年(?:第\s*\d+\s*期)?[\s·\-|]+/, "")
      .trim();
  }
  if (title && GENERIC_SITE_TITLES.has(normalizeTitleKey(title))) {
    title = "";
  }

  return {
    year: yearMatch ? yearMatch[1] : "",
    qikan: qikanMatch ? qikanMatch[1] : "",
    totalQikan: totalMatch ? totalMatch[1] : "",
    title,
  };
}

export function doesIssueMatchVisible(issue, visible) {
  if (!issue || !visible) return true;

  if (issue.totalQikan && visible.totalQikan) {
    return String(issue.totalQikan) === String(visible.totalQikan);
  }
  if (issue.year && issue.qikan && visible.year && visible.qikan) {
    return (
      String(issue.year) === String(visible.year) &&
      String(issue.qikan) === String(visible.qikan)
    );
  }
  if (issue.title && visible.title) {
    const a = normalizeTitleKey(issue.title);
    const b = normalizeTitleKey(visible.title);
    if (!a || !b) return true;
    if (a === b) return true;
    const minLen = Math.min(a.length, b.length);
    if (minLen >= 3 && (a.includes(b) || b.includes(a))) return true;
    return false;
  }
  return true;
}

export function findMagIdInPeriodicalList(list, visible) {
  if (!Array.isArray(list) || !visible) return null;

  // 1. 最精确：按总期号匹配（兼容后端拼写 totalQiakn / totalQikan）
  if (visible.totalQikan) {
    const hit = list.find((item) => {
      if (!item || typeof item !== "object") return false;
      const total = String(item.totalQiakn ?? item.totalQikan ?? "").trim();
      return total === String(visible.totalQikan);
    });
    if (hit && normalizeId(hit.id)) return normalizeId(hit.id);
  }

  // 2. 次精确：按年份 + 期号匹配（兼容后端拼写 qikanNumer / qikanNum）
  if (visible.year && visible.qikan) {
    const hit = list.find((item) => {
      if (!item || typeof item !== "object") return false;
      const y = String(item.qikanYear ?? item.year ?? "").trim();
      const q = String(item.qikanNumer ?? item.qikanNum ?? "").trim();
      return y === String(visible.year) && q === String(visible.qikan);
    });
    if (hit && normalizeId(hit.id)) return normalizeId(hit.id);
  }

  // 3. 标题兜底（优先完全一致，其次包含匹配）
  if (visible.title) {
    const target = normalizeTitleKey(visible.title);
    if (target) {
      const exactHit = list.find((item) => {
        if (!item || typeof item !== "object") return false;
        const nameKey = normalizeTitleKey(item.name ?? item.title ?? "");
        return nameKey === target;
      });
      if (exactHit && normalizeId(exactHit.id)) return normalizeId(exactHit.id);

      if (target.length >= 3) {
        const fuzzyHit = list.find((item) => {
          if (!item || typeof item !== "object") return false;
          const nameKey = normalizeTitleKey(item.name ?? item.title ?? "");
          return nameKey.length >= 3 && (nameKey.includes(target) || target.includes(nameKey));
        });
        if (fuzzyHit && normalizeId(fuzzyHit.id)) return normalizeId(fuzzyHit.id);
      }
    }
  }

  return null;
}

export async function resolveMagIdByVisibleInfo(visible, fetchJson) {
  if (!visible || typeof fetchJson !== "function") return null;
  if (!visible.totalQikan && !(visible.year && visible.qikan) && !visible.title) {
    return null;
  }

  const yearParam = visible.year ? String(visible.year) : "0";
  const maxPages = visible.year ? 1 : 5;

  for (let page = 1; page <= maxPages; page++) {
    const query =
      `/api/magazine/periodical?pgNo=${page}&rowNum=60&lineType=1&categoryId=0&magazineId=1&year=${encodeURIComponent(yearParam)}`;
    const payload = await fetchJson(query);
    const model = payload && payload.model;
    const list = model && Array.isArray(model.list) ? model.list : [];
    if (list.length === 0) break;

    const matched = findMagIdInPeriodicalList(list, visible);
    if (matched) return matched;

    const currPage = Number(model.currPage ?? page);
    const totalPage = Number(model.totalPage ?? page);
    if (currPage >= totalPage) break;
  }

  return null;
}
