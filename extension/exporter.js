import {
  LIFEWEEK_ORIGIN,
  parseLifeweekUrl,
  formatRecommendedFilename,
  fetchIssueMetadata,
  resolveMagIdFromArticle,
  collectSeedArticleIds,
  fetchAllIssueArticles,
} from "./adapters/lifeweek.js";
import {
  convertArticleHtmlToXhtml,
  extractImageUrls,
  isDuplicateDaodu,
  renderGalleryToXhtml,
} from "./core/html-to-xhtml.js";
import { downloadIssueImages } from "./core/image-fetcher.js";
import { buildEpubBlob } from "./core/epub-builder.js";

const RATE_PRESETS = {
  standard: { minDelayMs: 800, maxDelayMs: 1300 },
  conservative: { minDelayMs: 1500, maxDelayMs: 2500 },
  fast: { minDelayMs: 400, maxDelayMs: 800 },
};

const PREFS_KEY = "lifeweek_archiver_prefs_v1";
const REQUEST_TIMEOUT_MS = 15000;
const RELAY_TIMEOUT_MS = 16000;

const el = {
  targetInput: document.getElementById("target-input"),
  loadBtn: document.getElementById("load-btn"),
  issueCard: document.getElementById("issue-card"),
  issueCover: document.getElementById("issue-cover"),
  coverPlaceholder: document.getElementById("cover-placeholder"),
  issueNumPill: document.getElementById("issue-num-pill"),
  issueTotalPill: document.getElementById("issue-total-pill"),
  issueDatePill: document.getElementById("issue-date-pill"),
  subPill: document.getElementById("sub-pill"),
  issueTitle: document.getElementById("issue-title"),
  issueSubtitle: document.getElementById("issue-subtitle"),
  seedInfo: document.getElementById("seed-info"),
  filenamePreview: document.getElementById("filename-preview"),
  optImages: document.getElementById("opt-images"),
  optSaveAs: document.getElementById("opt-save-as"),
  optUnlockedOnly: document.getElementById("opt-unlocked-only"),
  optRate: document.getElementById("opt-rate"),
  exportBtn: document.getElementById("export-btn"),
  stopBtn: document.getElementById("stop-btn"),
  resaveBtn: document.getElementById("resave-btn"),
  progressStage: document.getElementById("progress-stage"),
  progressCount: document.getElementById("progress-count"),
  progressBar: document.getElementById("progress-bar"),
  articleStats: document.getElementById("article-stats"),
  articleList: document.getElementById("article-list"),
  logBox: document.getElementById("log-box"),
  clearLogBtn: document.getElementById("clear-log-btn"),
};

const params = new URLSearchParams(location.search);
let sourceTabId = params.get("tabId") ? Number(params.get("tabId")) : null;
let relayMode = "auto"; // "auto" | "direct" | "relay"
let relayLogged = false;
let currentIssue = null;
let currentSeeds = [];
let currentInitialArtId = params.get("artId") || null;
let abortController = null;
let lastBlob = null;
let lastFilename = "";
let isBusy = false;
let isSaving = false;
const downloadUrlMap = new Map();

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return;
    const prefs = JSON.parse(raw);
    if (typeof prefs.images === "boolean") el.optImages.checked = prefs.images;
    if (typeof prefs.saveAs === "boolean") el.optSaveAs.checked = prefs.saveAs;
    if (typeof prefs.unlockedOnly === "boolean") el.optUnlockedOnly.checked = prefs.unlockedOnly;
    if (typeof prefs.rate === "string" && RATE_PRESETS[prefs.rate]) {
      el.optRate.value = prefs.rate;
    }
  } catch (_err) {
    // 忽略本地存储读取异常
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        images: Boolean(el.optImages.checked),
        saveAs: Boolean(el.optSaveAs.checked),
        unlockedOnly: Boolean(el.optUnlockedOnly.checked),
        rate: el.optRate.value,
      })
    );
  } catch (_err) {
    // 忽略本地存储写入异常
  }
}

function revokeObjectUrlSafe(url) {
  if (!url) return;
  try {
    URL.revokeObjectURL(url);
  } catch (_err) {
    // 忽略重复释放异常
  }
}

if (typeof chrome !== "undefined" && chrome.downloads && chrome.downloads.onChanged) {
  chrome.downloads.onChanged.addListener((delta) => {
    if (!delta || !delta.state || typeof delta.id !== "number") return;
    const state = delta.state.current;
    if (state === "complete" || state === "interrupted") {
      const url = downloadUrlMap.get(delta.id);
      if (url) {
        downloadUrlMap.delete(delta.id);
        revokeObjectUrlSafe(url);
      }
    }
  });
}

window.addEventListener("beforeunload", () => {
  for (const url of downloadUrlMap.values()) {
    revokeObjectUrlSafe(url);
  }
  downloadUrlMap.clear();
});

function log(message, level = "info") {
  const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  const line = document.createElement("div");
  line.className = `log-line ${level}`;
  line.textContent = `[${time}] ${message}`;
  el.logBox.appendChild(line);
  el.logBox.scrollTop = el.logBox.scrollHeight;
}

function setProgress(stage, percent) {
  el.progressStage.textContent = stage;
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  el.progressCount.textContent = `${clamped}%`;
  el.progressBar.style.width = `${clamped}%`;
}

function setBusy(busy) {
  isBusy = busy;
  el.loadBtn.disabled = busy;
  el.exportBtn.disabled = busy || !currentIssue;
  el.stopBtn.disabled = !busy;
  el.resaveBtn.disabled = busy || isSaving || !lastBlob;
}

function createTimeoutSignal(parentSignal, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error("接口请求超时"));
  }, timeoutMs);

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

function hasSubscribedFlag(data) {
  const model = data && data.model;
  if (!model || typeof model !== "object") return true;
  if (model.detail && typeof model.detail.subscribeState !== "undefined") {
    return Number(model.detail.subscribeState) === 2;
  }
  if (typeof model.subscribe !== "undefined") {
    return Number(model.subscribe) === 2;
  }
  return true;
}

async function fetchViaTabRelay(apiPath) {
  if (sourceTabId === null || Number.isNaN(sourceTabId)) return null;
  let timer = null;
  try {
    const relayPromise = chrome.tabs.sendMessage(sourceTabId, {
      type: "LIFEWEEK_FETCH_JSON",
      path: apiPath,
    });
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("页面中继请求超时")), RELAY_TIMEOUT_MS);
    });
    const resp = await Promise.race([relayPromise, timeoutPromise]);
    if (resp && resp.ok && resp.data) {
      return resp.data;
    }
    return null;
  } catch (_err) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchDirectJson(apiPath, parentSignal) {
  const { signal, cleanup } = createTimeoutSignal(parentSignal, REQUEST_TIMEOUT_MS);
  try {
    const resp = await fetch(`${LIFEWEEK_ORIGIN}${apiPath}`, {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json, text/plain, */*" },
      signal,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} (${apiPath})`);
    }
    return await resp.json();
  } finally {
    cleanup();
  }
}

function markRelayActive() {
  relayMode = "relay";
  if (!relayLogged) {
    relayLogged = true;
    log("直连未识别到完整订阅态，已自动切换至原页面同源会话中继。", "warn");
  }
}

async function smartFetchJson(apiPath, options = {}) {
  const probeRelay = Boolean(options.probeRelay);
  const parentSignal = abortController ? abortController.signal : undefined;

  if (relayMode === "relay") {
    const relayData = await fetchViaTabRelay(apiPath);
    if (relayData) return relayData;
    if (parentSignal && parentSignal.aborted) {
      throw parentSignal.reason || new Error("用户已取消");
    }
    return await fetchDirectJson(apiPath, parentSignal);
  }

  let directData = null;
  let directError = null;
  try {
    directData = await fetchDirectJson(apiPath, parentSignal);
  } catch (err) {
    if (parentSignal && parentSignal.aborted) throw err;
    directError = err;
  }

  if (directData) {
    const subscribed = hasSubscribedFlag(directData);
    if (subscribed) {
      if (relayMode === "auto") relayMode = "direct";
      return directData;
    }
    // 仅在初始探测阶段尝试一次中继，防止对未解锁文章或播客产生双倍请求
    if (relayMode === "auto" && probeRelay) {
      const relayData = await fetchViaTabRelay(apiPath);
      if (relayData && hasSubscribedFlag(relayData)) {
        markRelayActive();
        return relayData;
      }
      relayMode = "direct";
    }
    return directData;
  }

  const relayData = await fetchViaTabRelay(apiPath);
  if (relayData) {
    markRelayActive();
    return relayData;
  }
  throw directError || new Error(`请求失败: ${apiPath}`);
}

function renderIssueCard(issue, seeds) {
  el.issueCard.hidden = false;
  el.issueNumPill.textContent = [issue.year ? `${issue.year}年` : "", issue.qikan ? `第${issue.qikan}期` : ""]
    .filter(Boolean)
    .join("") || `期号 ${issue.id}`;
  el.issueTotalPill.textContent = issue.totalQikan ? `总第${issue.totalQikan}期` : `ID ${issue.id}`;
  el.issueDatePill.textContent = issue.pubDate || "未知日期";

  if (issue.isSubscribed) {
    el.subPill.textContent = "已解锁订阅态";
    el.subPill.className = "pill ok";
  } else {
    el.subPill.textContent = "未检测到订阅态";
    el.subPill.className = "pill warn";
  }

  el.issueTitle.textContent = issue.title || "未命名刊期";
  el.issueSubtitle.textContent = issue.subtitle || "";
  el.seedInfo.textContent =
    seeds.length > 0
      ? `接口已发现 ${seeds.length} 个入口文章 ID（导出时会沿上下篇链表自动补齐无音频文章）`
      : "未从目录接口发现入口文章，请先打开本期任意文章页后重试。";
  el.filenamePreview.textContent = formatRecommendedFilename(issue);

  if (issue.coverPic) {
    const rawCover = String(issue.coverPic).trim();
    const preferredCover = rawCover.startsWith("http://") ? "https://" + rawCover.slice(7) : rawCover;
    let triedFallback = preferredCover === rawCover;
    el.issueCover.onerror = () => {
      if (!triedFallback) {
        triedFallback = true;
        el.issueCover.src = rawCover;
        return;
      }
      el.issueCover.hidden = true;
      el.coverPlaceholder.hidden = false;
    };
    el.issueCover.src = preferredCover;
    el.issueCover.hidden = false;
    el.coverPlaceholder.hidden = true;
  } else {
    el.issueCover.onerror = null;
    el.issueCover.hidden = true;
    el.coverPlaceholder.hidden = false;
  }
}

function renderArticleList(articles, options = {}) {
  const loading = Boolean(options.loading);
  el.articleList.textContent = "";
  const unlockedCount = articles.filter((a) => !a.locked).length;
  const lockedCount = articles.length - unlockedCount;
  if (loading) {
    el.articleStats.textContent = `已抓取 ${articles.length} 篇（抓取中，完成后按原刊顺序重排）`;
  } else {
    el.articleStats.textContent =
      lockedCount > 0 ? `${articles.length} 篇（未解锁 ${lockedCount} 篇）` : `${articles.length} 篇`;
  }

  if (articles.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "尚未抓到文章。";
    el.articleList.appendChild(empty);
    return;
  }

  let lastColumn = null;
  for (const art of articles) {
    if (art.column !== lastColumn) {
      lastColumn = art.column;
      const colTitle = document.createElement("div");
      colTitle.className = "col-group-title";
      colTitle.textContent = art.column;
      el.articleList.appendChild(colTitle);
    }

    const row = document.createElement("div");
    row.className = "art-row";

    const left = document.createElement("span");
    left.className = "art-title";
    left.textContent = `${String(art.index).padStart(2, "0")}. ${art.title}`;
    if (art.galleryItems && art.galleryItems.length > 0) {
      const badge = document.createElement("span");
      badge.className = "art-meta";
      badge.textContent = ` [图集 · ${art.galleryItems.length}图]`;
      left.appendChild(badge);
    }
    if (art.locked) {
      const lock = document.createElement("span");
      lock.className = "lock-tag";
      lock.textContent = "[未解锁]";
      left.appendChild(lock);
    }

    const right = document.createElement("span");
    right.className = "art-meta";
    const parts = [];
    if (art.wordNum) parts.push(`${art.wordNum}字`);
    if (art.imageUrls.length) parts.push(`${art.imageUrls.length}图`);
    right.textContent = parts.join(" · ");

    row.appendChild(left);
    row.appendChild(right);
    el.articleList.appendChild(row);
  }
}

async function saveBlob(blob, filename, saveAs) {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const downloadId = await chrome.downloads.download({
      url: objectUrl,
      filename,
      saveAs: Boolean(saveAs),
    });
    if (typeof downloadId === "number") {
      downloadUrlMap.set(downloadId, objectUrl);
    } else {
      setTimeout(() => revokeObjectUrlSafe(objectUrl), 15000);
    }
  } catch (err) {
    revokeObjectUrlSafe(objectUrl);
    throw err;
  }
}

async function loadTargetIssue(rawInput) {
  if (isBusy) return;
  const parsed = parseLifeweekUrl(rawInput);
  if (!parsed.magId && !parsed.artId) {
    log("请输入有效的期号 ID 或三联 /magazine/<ID>、/article/<ID> 链接。", "warn");
    return;
  }

  // 切换目标期号时彻底清理上一期状态，防止误存旧包或混入旧种子文章 ID
  currentIssue = null;
  currentSeeds = [];
  currentInitialArtId = parsed.artId || null;
  lastBlob = null;
  lastFilename = "";
  relayMode = "auto";
  relayLogged = false;
  el.issueCard.hidden = true;
  renderArticleList([]);

  abortController = new AbortController();
  const probeFetchJson = (path) => smartFetchJson(path, { probeRelay: true });
  setBusy(true);
  setProgress("正在读取期号元数据……", 10);

  try {
    let magId = parsed.magId;
    if (!magId && parsed.artId) {
      log(`正在根据文章 ${parsed.artId} 反查所属期号……`);
      magId = await resolveMagIdFromArticle(parsed.artId, probeFetchJson);
      if (!magId) {
        throw new Error(`无法从文章 ${parsed.artId} 解析出所属期号 ID`);
      }
      log(`已反查到所属期号 ID：${magId}`, "ok");
    }

    el.targetInput.value = `${LIFEWEEK_ORIGIN}/magazine/${magId}`;
    const issue = await fetchIssueMetadata(magId, probeFetchJson);
    const seeds = await collectSeedArticleIds(magId, currentInitialArtId, smartFetchJson);

    currentIssue = issue;
    currentSeeds = seeds;
    renderIssueCard(issue, seeds);

    log(
      `已加载：${issue.year}年第${issue.qikan}期《${issue.title}》（总第${issue.totalQikan || "?"}期，入口 ${seeds.length} 篇）`,
      issue.isSubscribed ? "ok" : "warn"
    );
    if (!issue.isSubscribed) {
      log("提示：当前未检测到已订阅状态，导出的未解锁文章仅保留可见信息。", "warn");
    }
    setProgress(seeds.length > 0 ? "就绪，点击「开始导出整期 EPUB」即可。" : "缺少文章入口 ID", 100);
  } catch (err) {
    currentIssue = null;
    currentSeeds = [];
    el.issueCard.hidden = true;
    log(`读取期号失败：${err && err.message ? err.message : err}`, "err");
    setProgress("读取失败", 0);
  } finally {
    abortController = null;
    setBusy(false);
  }
}

async function runExport() {
  if (isBusy || !currentIssue) return;
  if (currentSeeds.length === 0) {
    log("当前没有可用的入口文章 ID，请先在网页端打开本期任意文章后再点扩展图标。", "err");
    return;
  }

  abortController = new AbortController();
  const rate = RATE_PRESETS[el.optRate.value] || RATE_PRESETS.standard;
  const includeImages = el.optImages.checked;
  const unlockedOnly = el.optUnlockedOnly.checked;
  const saveAs = el.optSaveAs.checked;

  setBusy(true);
  renderArticleList([]);
  setProgress("正在沿文章链表抓取整期正文……", 8);
  log(
    `开始导出《${currentIssue.title}》| 内嵌图片=${includeImages ? "是" : "否"} | 限速=${rate.minDelayMs}~${rate.maxDelayMs}ms`
  );

  try {
    const liveArticles = [];
    const articles = await fetchAllIssueArticles(currentIssue.id, currentSeeds, {
      minDelayMs: rate.minDelayMs,
      maxDelayMs: rate.maxDelayMs,
      fetchJson: smartFetchJson,
      signal: abortController.signal,
      onProgress: (info) => {
        if (info.phase === "article_loaded") {
          liveArticles.push({ ...info.article, index: liveArticles.length + 1 });
          renderArticleList(liveArticles, { loading: true });
          const estTotal = Math.max(info.seedCount + 6, liveArticles.length);
          const pct = 8 + Math.min(52, (liveArticles.length / estTotal) * 52);
          setProgress(`正在抓取正文（已获取 ${liveArticles.length} 篇）：${info.article.title}`, pct);
          if (info.article.locked) {
            log(`  [未解锁] ${info.article.column} · ${info.article.title}`, "warn");
          } else if (info.article.galleryItems && info.article.galleryItems.length > 0) {
            log(
              `  [${info.article.column}] [图集 · ${info.article.galleryItems.length}图] ${info.article.title}（约 ${info.article.wordNum} 字）`
            );
          } else {
            log(`  [${info.article.column}] ${info.article.title}（约 ${info.article.wordNum} 字）`);
          }
        } else if (info.phase === "article_retry") {
          log(
            `  拉取文章 ${info.artId} 异常，准备第 ${info.attempt} 次重试：${info.error}`,
            "warn"
          );
        } else if (info.phase === "article_error") {
          log(`  拉取文章 ${info.artId} 失败：${info.error}`, "warn");
        }
      },
    });

    if (abortController.signal.aborted) {
      throw new Error("导出已手动停止");
    }

    if (articles.length === 0) {
      throw new Error("未抓到任何属于本期的文章。");
    }

    const filteredArticles = unlockedOnly ? articles.filter((a) => !a.locked) : articles;
    const reindexed = filteredArticles.map((a, idx) => ({ ...a, index: idx + 1 }));
    renderArticleList(reindexed);

    if (reindexed.length === 0) {
      throw new Error("过滤后没有已解锁全文的文章，请检查三联账号登录与订阅状态。");
    }

    const lockedCount = articles.filter((a) => a.locked).length;
    log(
      `正文抓取完成：共 ${articles.length} 篇（未解锁 ${lockedCount} 篇${unlockedOnly ? "，已跳过" : "，将标注提示"}）。`,
      "ok"
    );

    let imageBundle = null;
    if (includeImages) {
      const allUrls = [];
      if (currentIssue.coverPic) allUrls.push(currentIssue.coverPic);
      for (const art of reindexed) {
        for (const u of art.imageUrls) allUrls.push(u);
      }
      log(`准备下载封面与正文配图（去重后共 ${new Set(allUrls).size} 张，并发 2）……`);
      setProgress("正在下载封面与正文配图……", 62);

      imageBundle = await downloadIssueImages(allUrls, {
        concurrency: 2,
        delayMs: 120,
        coverUrl: currentIssue.coverPic || null,
        signal: abortController.signal,
        onProgress: (info) => {
          const pct = 62 + (info.done / Math.max(1, info.total)) * 28;
          setProgress(`正在下载配图（${info.done}/${info.total}，失败 ${info.failed}）`, pct);
        },
      });

      if (abortController.signal.aborted) {
        throw new Error("导出已手动停止");
      }

      log(
        `配图下载完成：成功 ${imageBundle.succeeded} 张，失败 ${imageBundle.failed} 张。`,
        imageBundle.failed > 0 ? "warn" : "ok"
      );
    } else {
      log("已按设置跳过图片下载，生成纯文字精简版 EPUB。");
    }

    setProgress("正在清洗 XHTML 并封装 EPUB……", 93);
    const urlMap = imageBundle ? imageBundle.urlMap : null;
    const coverFilename =
      includeImages && currentIssue.coverPic && urlMap
        ? urlMap.get(currentIssue.coverPic) || null
        : null;

    let dedupedCount = 0;
    let galleryCount = 0;

    const epubArticles = reindexed.map((art) => {
      const hasContent = Boolean(art.contentHtml && art.contentHtml.trim());
      const hasGallery = Array.isArray(art.galleryItems) && art.galleryItems.length > 0;
      const textXhtml = hasContent
        ? convertArticleHtmlToXhtml(art.contentHtml, urlMap, { includeImages })
        : "";
      const excludePicUrls =
        hasContent && hasGallery ? new Set(extractImageUrls(art.contentHtml)) : null;
      const galleryXhtml = hasGallery
        ? renderGalleryToXhtml(art.galleryItems, urlMap, {
            includeImages,
            articleTitle: art.title,
            excludePicUrls,
          })
        : "";
      const bodyXhtml = [textXhtml, galleryXhtml].filter(Boolean).join("\n").trim();

      if (hasGallery) galleryCount += 1;
      const dupDaodu = Boolean(art.daodu && isDuplicateDaodu(art.daodu, bodyXhtml));
      if (dupDaodu) dedupedCount += 1;

      return {
        ...art,
        daodu: dupDaodu ? "" : art.daodu,
        daoduChecked: true,
        bodyXhtml,
      };
    });

    log(
      `正文清洗完成：自动去重 ${dedupedCount} 篇重合导语，收录 ${galleryCount} 篇图集/卡片栏目。`,
      "ok"
    );

    const blob = await buildEpubBlob(
      { ...currentIssue, coverFilename },
      epubArticles,
      imageBundle ? imageBundle.images : null
    );
    const filename = formatRecommendedFilename(currentIssue);

    lastBlob = blob;
    lastFilename = filename;

    setProgress("正在保存 EPUB 到本地……", 98);
    await saveBlob(blob, filename, saveAs);

    const sizeMb = (blob.size / (1024 * 1024)).toFixed(2);
    log(`导出成功：${filename}（${sizeMb} MB，${reindexed.length} 篇）`, "ok");
    setProgress(`完成：${filename}（${sizeMb} MB）`, 100);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (abortController && abortController.signal.aborted) {
      log("任务已由用户停止。", "warn");
      setProgress("已停止", 0);
    } else {
      log(`导出失败：${msg}`, "err");
      setProgress(`失败：${msg}`, 0);
    }
  } finally {
    abortController = null;
    setBusy(false);
  }
}

el.loadBtn.addEventListener("click", () => {
  loadTargetIssue(el.targetInput.value);
});

el.targetInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    loadTargetIssue(el.targetInput.value);
  }
});

el.exportBtn.addEventListener("click", runExport);

el.stopBtn.addEventListener("click", () => {
  if (abortController) {
    abortController.abort(new Error("用户已取消"));
  }
});

el.resaveBtn.addEventListener("click", async () => {
  if (!lastBlob || !lastFilename || isSaving) return;
  isSaving = true;
  el.resaveBtn.disabled = true;
  try {
    await saveBlob(lastBlob, lastFilename, el.optSaveAs.checked);
    log(`已重新触发保存：${lastFilename}`, "ok");
  } catch (err) {
    log(`重新保存失败：${err && err.message ? err.message : err}`, "err");
  } finally {
    isSaving = false;
    setBusy(isBusy);
  }
});

for (const ctrl of [el.optImages, el.optSaveAs, el.optUnlockedOnly, el.optRate]) {
  ctrl.addEventListener("change", savePrefs);
}

el.clearLogBtn.addEventListener("click", () => {
  el.logBox.textContent = "";
});

// 初始化：恢复导出偏好并自动读取弹窗传入的期号或文章 ID
loadPrefs();
const initMagId = params.get("magId");
const initArtId = params.get("artId");
if (initMagId) {
  el.targetInput.value = `${LIFEWEEK_ORIGIN}/magazine/${initMagId}`;
  loadTargetIssue(el.targetInput.value);
} else if (initArtId) {
  el.targetInput.value = `${LIFEWEEK_ORIGIN}/article/${initArtId}`;
  loadTargetIssue(el.targetInput.value);
}
