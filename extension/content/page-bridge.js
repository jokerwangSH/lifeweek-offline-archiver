(() => {
  "use strict";

  const MAG_API_RE = /^(?:https:\/\/www\.lifeweek\.com\.cn)?\/api\/magazine\/(\d+)(?:\/chapterList)?(?:\?|$)/;
  const ART_PATH_RE = /^\/article\/(\d+)(?:\/|$)/;
  let lastKnownPathname = location.pathname;
  let latestObservedMagId = null;

  function extractMagIdFromResourceUrl(rawUrl) {
    if (typeof rawUrl !== "string") return null;
    const match = rawUrl.match(MAG_API_RE);
    return match ? match[1] : null;
  }

  function recordResourceEntries(entries) {
    if (!entries || !entries.length) return;
    if (location.pathname !== lastKnownPathname) {
      lastKnownPathname = location.pathname;
      latestObservedMagId = null;
    }
    if (ART_PATH_RE.test(location.pathname)) {
      return;
    }
    for (let i = 0; i < entries.length; i++) {
      const id = extractMagIdFromResourceUrl(entries[i] && entries[i].name);
      if (id) {
        latestObservedMagId = id;
      }
    }
  }

  try {
    if (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
      recordResourceEntries(performance.getEntriesByType("resource"));
    }
  } catch (_err) {
    // 忽略性能 API 异常
  }

  try {
    if (typeof PerformanceObserver === "function") {
      const observer = new PerformanceObserver((list) => {
        recordResourceEntries(list.getEntries());
      });
      observer.observe({ type: "resource" });
    }
  } catch (_err) {
    // 忽略 PerformanceObserver 兼容性异常
  }

  function parsePageContext() {
    if (location.pathname !== lastKnownPathname) {
      lastKnownPathname = location.pathname;
      latestObservedMagId = null;
    }

    const url = location.href;
    const magMatch = location.pathname.match(/^\/magazine\/(\d+)(?:\/|$)/);
    const artMatch = location.pathname.match(ART_PATH_RE);
    const urlMagId = magMatch ? magMatch[1] : null;
    const artId = artMatch ? artMatch[1] : null;
    const activeMagId = artId && !urlMagId ? null : (latestObservedMagId || urlMagId);

    const visibleIssueNum = (() => {
      const el = document.querySelector(".magazine-detail-banner .info .magazine-num span");
      return el ? el.textContent.trim() : "";
    })();

    const visibleIssueTitle = (() => {
      const el = document.querySelector(".magazine-detail-banner .info .title");
      return el ? el.textContent.trim() : "";
    })();

    const visibleTotalNum = (() => {
      const el = document.querySelector(".magazine-detail-banner .info .magazine-total-num");
      return el ? el.textContent.trim() : "";
    })();

    return {
      url,
      title: document.title || "",
      magId: activeMagId,
      urlMagId,
      activeMagId,
      artId,
      visibleIssueNum,
      visibleIssueTitle,
      visibleTotalNum,
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") {
      return false;
    }

    if (message.type === "LIFEWEEK_GET_CONTEXT") {
      sendResponse({ ok: true, context: parsePageContext() });
      return false;
    }

    if (message.type === "LIFEWEEK_FETCH_JSON") {
      const apiPath = typeof message.path === "string" ? message.path.trim() : "";
      if (!apiPath.startsWith("/api/") || apiPath.includes("://") || apiPath.includes("..")) {
        sendResponse({ ok: false, status: 0, error: "仅允许同源 /api/ 只读路径" });
        return false;
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => {
        controller.abort(new Error("同源请求超时"));
      }, 15000);

      fetch(apiPath, {
        method: "GET",
        credentials: "include",
        headers: { Accept: "application/json, text/plain, */*" },
        signal: controller.signal,
      })
        .then(async (resp) => {
          const text = await resp.text();
          let data = null;
          try {
            data = JSON.parse(text);
          } catch (_err) {
            sendResponse({
              ok: false,
              status: resp.status,
              error: `接口返回非 JSON 内容 (HTTP ${resp.status})`,
            });
            return;
          }
          sendResponse({ ok: resp.ok, status: resp.status, data });
        })
        .catch((err) => {
          const isAbort = controller.signal.aborted;
          sendResponse({
            ok: false,
            status: 0,
            error: isAbort ? "同源请求超时" : err && err.message ? err.message : String(err),
          });
        })
        .finally(() => {
          clearTimeout(timeoutId);
        });

      return true;
    }

    return false;
  });
})();
