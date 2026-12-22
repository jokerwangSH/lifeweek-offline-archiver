import {
  LIFEWEEK_ORIGIN,
  parseLifeweekUrl,
  fetchIssueMetadata,
  parseVisibleIssueMeta,
  doesIssueMatchVisible,
  resolveMagIdByVisibleInfo,
} from "./adapters/lifeweek.js";

const statusEl = document.getElementById("detect-status");
const inputEl = document.getElementById("manual-input");
const warnEl = document.getElementById("warn-hint");
const openBtn = document.getElementById("open-btn");

let detectedTabId = null;
let userEditedInput = false;

function setWarning(msg) {
  if (!msg) {
    warnEl.hidden = true;
    warnEl.textContent = "";
    return;
  }
  warnEl.textContent = msg;
  warnEl.hidden = false;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatIssueLabel(issue, magId) {
  const numPart = [issue.year ? `${issue.year}年` : "", issue.qikan ? `第${issue.qikan}期` : ""]
    .filter(Boolean)
    .join("");
  const titlePart = issue.title ? `《${escapeHtml(issue.title)}》` : "";
  return `${numPart ? escapeHtml(numPart) + " " : ""}${titlePart}（ID：<strong>${escapeHtml(magId)}</strong>）`;
}

async function popupFetchJson(apiPath) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("请求超时")), 5000);
  try {
    const resp = await fetch(`${LIFEWEEK_ORIGIN}${apiPath}`, {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json, text/plain, */*" },
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function init() {
  openBtn.disabled = false;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url) {
      statusEl.textContent = "未检测到当前标签页，可手动输入三联期号 ID 或网址。";
      return;
    }

    if (!/^https:\/\/www\.lifeweek\.com\.cn\//.test(tab.url)) {
      statusEl.textContent = "当前不在三联生活网页面。你仍可直接粘贴期号链接打开工作台。";
      return;
    }

    detectedTabId = tab.id ?? null;
    let ctx = null;
    try {
      const resp = await chrome.tabs.sendMessage(tab.id, { type: "LIFEWEEK_GET_CONTEXT" });
      if (resp && resp.ok) ctx = resp.context;
    } catch (_err) {
      // 扩展重载后旧标签页可能未注入脚本，后续将结合实时 tab.title 交叉校验纠偏
    }

    const urlParsed = parseLifeweekUrl(tab.url);
    const urlMagId = (ctx && ctx.urlMagId) || urlParsed.magId;
    const artId = (ctx && ctx.artId) || urlParsed.artId;
    const candidateMagId = (ctx && (ctx.activeMagId || ctx.magId)) || urlParsed.magId;

    if (artId && !urlMagId) {
      if (!userEditedInput) {
        inputEl.value = `${LIFEWEEK_ORIGIN}/article/${artId}`;
        statusEl.innerHTML = `已识别文章 ID：<strong>${escapeHtml(artId)}</strong>（工作台将自动反查所属期号）`;
      }
    } else if (candidateMagId) {
      if (!userEditedInput) {
        inputEl.value = `${LIFEWEEK_ORIGIN}/magazine/${candidateMagId}`;
        statusEl.textContent = "正在核验当前页面实际期号……";
      }

      const visible = parseVisibleIssueMeta({
        visibleIssueNum: ctx ? ctx.visibleIssueNum : "",
        visibleTotalNum: ctx ? ctx.visibleTotalNum : "",
        visibleIssueTitle: ctx ? ctx.visibleIssueTitle : "",
        tabTitle: tab.title || "",
      });

      let finalMagId = candidateMagId;
      let finalIssue = null;
      let switchedFromUrl = Boolean(urlMagId && candidateMagId !== urlMagId);

      try {
        const candidateIssue = await fetchIssueMetadata(candidateMagId, popupFetchJson);
        if (doesIssueMatchVisible(candidateIssue, visible)) {
          finalIssue = candidateIssue;
        } else {
          // 地址栏或缓存的期号与当前界面显示不一致，按界面可见信息自动反查真实 magId
          const resolvedMagId = await resolveMagIdByVisibleInfo(visible, popupFetchJson);
          if (resolvedMagId) {
            finalMagId = resolvedMagId;
            switchedFromUrl = Boolean(urlMagId && resolvedMagId !== urlMagId);
            finalIssue = await fetchIssueMetadata(resolvedMagId, popupFetchJson);
          } else {
            finalIssue = candidateIssue;
            if (!userEditedInput) {
              const visibleLabel = visible.title || (visible.qikan ? `第${visible.qikan}期` : "其他期号");
              setWarning(
                `检测到当前界面似乎已切换至「${visibleLabel}」，但未能自动匹配其期号 ID。建议刷新一次当前网页后再点扩展，或手动输入目标期号 ID。`
              );
            }
          }
        }
      } catch (_err) {
        // 离线或超时时保留候选 ID，并给出基础提示
        if (!userEditedInput && ctx && ctx.visibleIssueTitle) {
          setWarning("未能联网核验期号元数据，已暂按当前识别到的 ID 填入，可在工作台确认。");
        }
      }

      if (!userEditedInput) {
        inputEl.value = `${LIFEWEEK_ORIGIN}/magazine/${finalMagId}`;
        if (finalIssue) {
          const prefix = switchedFromUrl ? "已自动识别界面切换后的实际期号：" : "已识别杂志期号：";
          statusEl.innerHTML = `${prefix}${formatIssueLabel(finalIssue, finalMagId)}`;
        } else {
          const extra = visible.title ? `（${escapeHtml(visible.title)}）` : "";
          statusEl.innerHTML = `已识别杂志期号 ID：<strong>${escapeHtml(finalMagId)}</strong>${extra}`;
        }
      }
    } else {
      if (!userEditedInput) {
        statusEl.textContent = "当前是三联首页或列表页，请进入具体某期目录页，或在下方输入期号链接。";
      }
    }
  } catch (err) {
    if (!userEditedInput) {
      statusEl.textContent = `识别异常：${err.message || err}`;
    }
  }
}

inputEl.addEventListener("input", () => {
  userEditedInput = true;
  setWarning("");
});

openBtn.addEventListener("click", () => {
  const raw = inputEl.value.trim();
  const parsed = parseLifeweekUrl(raw);
  if (!parsed.magId && !parsed.artId) {
    setWarning("请输入有效的期号 ID（如 5315）或三联 /magazine/<ID>、/article/<ID> 链接。");
    return;
  }

  setWarning("");
  const params = new URLSearchParams();
  if (parsed.magId) params.set("magId", parsed.magId);
  if (parsed.artId) params.set("artId", parsed.artId);
  if (detectedTabId !== null) params.set("tabId", String(detectedTabId));

  const url = chrome.runtime.getURL(`exporter.html?${params.toString()}`);
  chrome.tabs.create({ url });
  window.close();
});

inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    openBtn.click();
  }
});

init();
