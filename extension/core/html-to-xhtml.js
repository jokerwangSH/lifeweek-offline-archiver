const DROP_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "audio",
  "video",
  "source",
  "form",
  "button",
  "input",
  "select",
  "textarea",
  "noscript",
  "svg",
  "canvas",
  "object",
  "embed",
]);

const BLOCK_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "ul",
  "ol",
  "li",
  "hr",
  "figure",
  "figcaption",
  "table",
  "pre",
  "dl",
  "div",
  "section",
  "article",
  "center",
  "container",
]);

const INLINE_MAP = {
  strong: "strong",
  b: "strong",
  em: "em",
  i: "em",
  sup: "sup",
  sub: "sub",
  u: "span",
  code: "code",
  del: "del",
  s: "del",
  mark: "mark",
};

const HEADING_MAP = {
  h1: "h2",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h5",
};

export function stripInvalidXmlChars(input) {
  return String(input ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "");
}

export function escapeXml(input) {
  return stripInvalidXmlChars(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeAttr(input) {
  return escapeXml(input).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function getAttr(node, name) {
  if (!node || typeof node.getAttribute !== "function") return "";
  return node.getAttribute(name) || "";
}

function getClassName(node) {
  return getAttr(node, "class").toLowerCase();
}

function parseDocument(rawHtml, options = {}) {
  const cleaned = stripInvalidXmlChars(rawHtml || "");
  if (typeof options.parseHtml === "function") {
    return options.parseHtml(cleaned);
  }
  if (typeof DOMParser === "function") {
    return new DOMParser().parseFromString(cleaned, "text/html");
  }
  throw new Error("当前环境缺少 DOMParser，请通过 options.parseHtml 提供 HTML 解析器");
}

function lookupImageFilename(rawUrl, imageUrlMap) {
  if (!rawUrl || !imageUrlMap) return null;
  const trimmed = rawUrl.trim();
  const getVal = (key) => {
    if (imageUrlMap instanceof Map) {
      return imageUrlMap.get(key) || null;
    }
    return Object.prototype.hasOwnProperty.call(imageUrlMap, key) ? imageUrlMap[key] : null;
  };

  const direct = getVal(trimmed);
  if (direct) return direct;

  if (trimmed.startsWith("http://")) {
    return getVal("https://" + trimmed.slice(7));
  }
  if (trimmed.startsWith("https://")) {
    return getVal("http://" + trimmed.slice(8));
  }
  return null;
}

function sanitizeHref(rawHref) {
  const href = String(rawHref || "").trim();
  if (!/^https?:\/\//i.test(href)) {
    return null;
  }
  try {
    const normalized = new URL(href).href.replace(/\{/g, "%7B").replace(/\}/g, "%7D");
    return /^https?:\/\//i.test(normalized) ? normalized : null;
  } catch (_err) {
    return null;
  }
}

function isEmptyXhtmlFragment(xhtml) {
  const s = String(xhtml || "");
  if (!s) return true;
  if (/<img\b/i.test(s)) return false;
  const stripped = s
    .replace(/<br\s*\/?>/gi, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/\u00a0/g, " ")
    .replace(/<[^>]+>/g, "")
    .trim();
  return stripped.length === 0;
}

function collapseExcessBr(xhtml) {
  return String(xhtml || "")
    .replace(/(?:<br\s*\/>\s*){3,}/gi, "<br/><br/>")
    .trim();
}

function isMutedStyle(styleText) {
  const lower = String(styleText || "").toLowerCase().replace(/\s+/g, "");
  return (
    lower.includes("rgb(165,165,165)") ||
    lower.includes("#a5a5a5") ||
    lower.includes("#999") ||
    lower.includes("rgb(153,153,153)")
  );
}

function getChildNodes(node) {
  return Array.from(node.childNodes || []);
}

function isBlockElement(node) {
  if (!node || node.nodeType !== 1) return false;
  return BLOCK_TAGS.has(String(node.tagName || "").toLowerCase());
}

function serializeInlineChildren(node, imageUrlMap, options) {
  let out = "";
  for (const child of getChildNodes(node)) {
    out += serializeInlineNode(child, imageUrlMap, options);
  }
  return out;
}

function serializeInlineNode(node, imageUrlMap, options) {
  if (!node) return "";
  if (node.nodeType === 3) {
    return escapeXml(node.textContent || "");
  }
  if (node.nodeType !== 1) {
    return "";
  }

  const tag = String(node.tagName || "").toLowerCase();
  if (DROP_TAGS.has(tag)) return "";

  if (tag === "br") {
    return "<br/>";
  }

  if (tag === "img") {
    const imgUrl = (getAttr(node, "src") || getAttr(node, "data-src")).trim();
    const filename = options.includeImages !== false ? lookupImageFilename(imgUrl, imageUrlMap) : null;
    if (!filename) return "";
    const alt = getAttr(node, "alt").trim();
    return `<img class="article-img" src="../images/${escapeAttr(filename)}" alt="${escapeAttr(alt)}"/>`;
  }

  if (tag === "a") {
    const inner = serializeInlineChildren(node, imageUrlMap, options);
    const safeHref = sanitizeHref(getAttr(node, "href"));
    if (!safeHref) return inner;
    return `<a href="${escapeAttr(safeHref)}">${inner}</a>`;
  }

  if (tag === "span") {
    const inner = serializeInlineChildren(node, imageUrlMap, options);
    if (!inner) return "";
    if (isMutedStyle(getAttr(node, "style"))) {
      return `<span class="muted-note">${inner}</span>`;
    }
    return inner;
  }

  if (INLINE_MAP[tag]) {
    const mapped = INLINE_MAP[tag];
    const inner = serializeInlineChildren(node, imageUrlMap, options);
    if (!inner.trim()) return inner;
    return `<${mapped}>${inner}</${mapped}>`;
  }

  return serializeInlineChildren(node, imageUrlMap, options);
}

function serializeFigureContainer(node, imageUrlMap, options) {
  const imgNodes = [];
  const captionParts = [];

  const walk = (cur) => {
    for (const child of getChildNodes(cur)) {
      if (child.nodeType === 3) {
        const text = stripInvalidXmlChars(child.textContent || "").trim();
        if (text) captionParts.push(escapeXml(text));
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = String(child.tagName || "").toLowerCase();
      if (DROP_TAGS.has(tag)) continue;
      if (tag === "img") {
        imgNodes.push(child);
      } else if (tag === "center" || tag === "figcaption") {
        const capHtml = serializeInlineChildren(child, imageUrlMap, options).trim();
        if (capHtml) captionParts.push(capHtml);
      } else {
        walk(child);
      }
    }
  };
  walk(node);

  const renderedImgs = [];
  if (options.includeImages !== false) {
    for (const img of imgNodes) {
      const imgUrl = (getAttr(img, "src") || getAttr(img, "data-src")).trim();
      const filename = lookupImageFilename(imgUrl, imageUrlMap);
      if (!filename) continue;
      const alt = getAttr(img, "alt").trim() || extractPlainText(captionParts.join(" ")).trim();
      renderedImgs.push(
        `<img class="article-img" src="../images/${escapeAttr(filename)}" alt="${escapeAttr(alt)}"/>`
      );
    }
  }

  const caption = captionParts.join(" ").trim();
  if (renderedImgs.length === 0 && !caption) {
    return "";
  }
  if (renderedImgs.length === 0) {
    return `<p class="img-caption">${caption}</p>\n`;
  }
  if (!caption) {
    return `<figure class="article-figure">${renderedImgs.join("")}</figure>\n`;
  }
  return `<figure class="article-figure">${renderedImgs.join("")}<figcaption>${caption}</figcaption></figure>\n`;
}

function parseSpanAttr(node, name) {
  const raw = getAttr(node, name).trim();
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 1 && n <= 100 ? n : null;
}

function serializeTableRow(trNode, imageUrlMap, options) {
  let cells = "";
  let hasContent = false;
  for (const cell of getChildNodes(trNode)) {
    if (cell.nodeType !== 1) continue;
    const cellTag = String(cell.tagName || "").toLowerCase();
    if (cellTag !== "td" && cellTag !== "th") continue;

    const attrs = [];
    const colspan = parseSpanAttr(cell, "colspan");
    const rowspan = parseSpanAttr(cell, "rowspan");
    if (colspan) attrs.push(` colspan="${colspan}"`);
    if (rowspan) attrs.push(` rowspan="${rowspan}"`);

    const hasNestedBlock = getChildNodes(cell).some((n) => isBlockElement(n));
    const inner = hasNestedBlock
      ? serializeBlocks(cell, imageUrlMap, options).trim()
      : collapseExcessBr(serializeInlineChildren(cell, imageUrlMap, options));
    if (!isEmptyXhtmlFragment(inner)) {
      hasContent = true;
    }
    cells += `<${cellTag}${attrs.join("")}>${inner}</${cellTag}>`;
  }
  if (!cells) return { html: "", hasContent: false };
  return { html: `<tr>${cells}</tr>\n`, hasContent };
}

function serializeTable(tableNode, imageUrlMap, options) {
  let sections = "";
  let hasAnyContent = false;

  const emitSection = (tagName, rowNodes) => {
    let rowsHtml = "";
    for (const r of rowNodes) {
      const { html, hasContent } = serializeTableRow(r, imageUrlMap, options);
      if (html) {
        rowsHtml += html;
        if (hasContent) hasAnyContent = true;
      }
    }
    if (rowsHtml) {
      sections += `<${tagName}>\n${rowsHtml}</${tagName}>\n`;
    }
  };

  let looseRows = [];
  for (const child of getChildNodes(tableNode)) {
    if (child.nodeType !== 1) continue;
    const tag = String(child.tagName || "").toLowerCase();
    if (tag === "thead" || tag === "tbody" || tag === "tfoot") {
      if (looseRows.length > 0) {
        emitSection("tbody", looseRows);
        looseRows = [];
      }
      const trs = getChildNodes(child).filter(
        (n) => n.nodeType === 1 && String(n.tagName || "").toLowerCase() === "tr"
      );
      emitSection(tag, trs);
    } else if (tag === "tr") {
      looseRows.push(child);
    }
  }
  if (looseRows.length > 0) {
    emitSection("tbody", looseRows);
  }

  if (!sections || !hasAnyContent) return "";
  return `<table>\n${sections}</table>\n`;
}

function serializeBlocks(parentNode, imageUrlMap, options) {
  let out = "";
  let inlineBuffer = "";

  const flushInline = () => {
    const cleaned = collapseExcessBr(inlineBuffer);
    if (!isEmptyXhtmlFragment(cleaned)) {
      out += `<p>${cleaned}</p>\n`;
    }
    inlineBuffer = "";
  };

  for (const child of getChildNodes(parentNode)) {
    if (child.nodeType === 3) {
      const text = escapeXml(child.textContent || "");
      if (text.trim()) {
        inlineBuffer += text;
      } else if (inlineBuffer) {
        inlineBuffer += " ";
      }
      continue;
    }
    if (child.nodeType !== 1) continue;

    const tag = String(child.tagName || "").toLowerCase();
    if (DROP_TAGS.has(tag)) continue;

    if (!isBlockElement(child)) {
      if (tag === "img") {
        const imgUrl = (getAttr(child, "src") || getAttr(child, "data-src")).trim();
        const filename = options.includeImages !== false ? lookupImageFilename(imgUrl, imageUrlMap) : null;
        if (filename) {
          flushInline();
          const alt = getAttr(child, "alt").trim();
          out += `<figure class="article-figure"><img class="article-img" src="../images/${escapeAttr(filename)}" alt="${escapeAttr(alt)}"/></figure>\n`;
        }
        continue;
      }
      inlineBuffer += serializeInlineNode(child, imageUrlMap, options);
      continue;
    }

    flushInline();

    if (tag === "hr") {
      out += "<hr/>\n";
      continue;
    }

    if (tag === "container" || tag === "figure") {
      out += serializeFigureContainer(child, imageUrlMap, options);
      continue;
    }

    if (tag === "center") {
      const cls = getClassName(child);
      const hasImg = getChildNodes(child).some(
        (n) => n.nodeType === 1 && String(n.tagName || "").toLowerCase() === "img"
      );
      if (hasImg) {
        out += serializeFigureContainer(child, imageUrlMap, options);
      } else {
        const inner = collapseExcessBr(serializeInlineChildren(child, imageUrlMap, options));
        if (!isEmptyXhtmlFragment(inner)) {
          const pClass = cls.includes("center_webview_text") || cls.includes("caption")
            ? "img-caption"
            : "centered-text";
          out += `<p class="${pClass}">${inner}</p>\n`;
        }
      }
      continue;
    }

    if (HEADING_MAP[tag]) {
      const mapped = HEADING_MAP[tag];
      const inner = collapseExcessBr(serializeInlineChildren(child, imageUrlMap, options));
      if (!isEmptyXhtmlFragment(inner)) {
        out += `<${mapped}>${inner}</${mapped}>\n`;
      }
      continue;
    }

    if (tag === "p") {
      const hasNestedBlock = getChildNodes(child).some((n) => isBlockElement(n));
      if (hasNestedBlock) {
        out += serializeBlocks(child, imageUrlMap, options);
      } else {
        const inner = collapseExcessBr(serializeInlineChildren(child, imageUrlMap, options));
        if (!isEmptyXhtmlFragment(inner)) {
          const cls = getClassName(child);
          const pAttr = cls.includes("caption") ? ' class="img-caption"' : "";
          out += `<p${pAttr}>${inner}</p>\n`;
        }
      }
      continue;
    }

    if (tag === "table") {
      out += serializeTable(child, imageUrlMap, options);
      continue;
    }

    if (tag === "pre") {
      const preText = stripInvalidXmlChars(child.textContent || "").replace(/^\r?\n|\r?\n$/g, "");
      if (preText.trim()) {
        out += `<pre><code>${escapeXml(preText)}</code></pre>\n`;
      }
      continue;
    }

    if (tag === "dl") {
      let dlItems = "";
      for (const entry of getChildNodes(child)) {
        if (entry.nodeType !== 1) continue;
        const entryTag = String(entry.tagName || "").toLowerCase();
        if (entryTag !== "dt" && entryTag !== "dd") continue;
        const hasNestedBlock = entryTag === "dd" && getChildNodes(entry).some((n) => isBlockElement(n));
        const entryInner = hasNestedBlock
          ? serializeBlocks(entry, imageUrlMap, options).trim()
          : collapseExcessBr(serializeInlineChildren(entry, imageUrlMap, options));
        if (!isEmptyXhtmlFragment(entryInner)) {
          dlItems += `<${entryTag}>${entryInner}</${entryTag}>\n`;
        }
      }
      if (dlItems) {
        out += `<dl>\n${dlItems}</dl>\n`;
      }
      continue;
    }

    if (tag === "blockquote") {
      const inner = serializeBlocks(child, imageUrlMap, options).trim();
      if (inner) {
        out += `<blockquote>\n${inner}\n</blockquote>\n`;
      }
      continue;
    }

    if (tag === "ul" || tag === "ol") {
      let items = "";
      for (const li of getChildNodes(child)) {
        if (li.nodeType === 1 && String(li.tagName || "").toLowerCase() === "li") {
          const hasNestedBlock = getChildNodes(li).some((n) => isBlockElement(n));
          const liInner = hasNestedBlock
            ? serializeBlocks(li, imageUrlMap, options).trim()
            : collapseExcessBr(serializeInlineChildren(li, imageUrlMap, options));
          if (!isEmptyXhtmlFragment(liInner)) items += `<li>${liInner}</li>\n`;
        }
      }
      if (items) {
        out += `<${tag}>\n${items}</${tag}>\n`;
      }
      continue;
    }

    if (tag === "div" || tag === "section" || tag === "article" || tag === "li") {
      out += serializeBlocks(child, imageUrlMap, options);
      continue;
    }
  }

  flushInline();
  return out;
}

export function extractImageUrls(rawHtml, options = {}) {
  const doc = parseDocument(rawHtml || "", options);
  const root = doc && doc.body ? doc.body : doc;
  const urls = [];
  const seen = new Set();

  const walk = (node) => {
    for (const child of getChildNodes(node)) {
      if (child.nodeType !== 1) continue;
      const tag = String(child.tagName || "").toLowerCase();
      if (DROP_TAGS.has(tag)) continue;
      if (tag === "img") {
        const url = (getAttr(child, "src") || getAttr(child, "data-src")).trim();
        if (url && /^https?:\/\//i.test(url) && !seen.has(url)) {
          seen.add(url);
          urls.push(url);
        }
      } else {
        walk(child);
      }
    }
  };

  if (root) walk(root);
  return urls;
}

export function convertArticleHtmlToXhtml(rawHtml, imageUrlMap = null, options = {}) {
  const doc = parseDocument(rawHtml || "", options);
  const root = doc && doc.body ? doc.body : doc;
  if (!root) return "";
  return serializeBlocks(root, imageUrlMap, options).trim();
}

function decodeSafeCodePoint(code) {
  if (
    !Number.isFinite(code) ||
    code < 0 ||
    code > 0x10ffff ||
    (code >= 0xd800 && code <= 0xdfff)
  ) {
    return "";
  }
  return String.fromCodePoint(code);
}

export function extractPlainText(htmlOrXhtml) {
  const raw = String(htmlOrXhtml || "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, "");

  return stripInvalidXmlChars(
    raw
      .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => decodeSafeCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_m, dec) => decodeSafeCodePoint(parseInt(dec, 10)))
      .replace(/&nbsp;/gi, " ")
      .replace(/&quot;/gi, '"')
      .replace(/&apos;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&")
  );
}

function normalizeForCompare(text) {
  return stripInvalidXmlChars(text || "")
    .replace(/[\u200B-\u200D\uFEFF\s]+/g, "")
    .replace(/(?:…|\.{3,})+$/g, "");
}

function matchesDuplicateLead(dNorm, bNorm) {
  if (!dNorm || !bNorm) return false;
  if (bNorm.startsWith(dNorm)) return true;
  if (dNorm.length >= 20 && bNorm.startsWith(dNorm.slice(0, 28))) return true;
  if (dNorm.length >= 16) {
    const probe = dNorm.slice(0, Math.min(dNorm.length, 28));
    if (bNorm.slice(0, dNorm.length + 80).includes(probe)) return true;
  }
  return false;
}

export function isDuplicateDaodu(daoduText, bodyHtmlOrXhtml) {
  const dNorm = normalizeForCompare(daoduText);
  if (!dNorm) return false;

  const rawBody = String(bodyHtmlOrXhtml || "");
  const fullNorm = normalizeForCompare(extractPlainText(rawBody));
  if (matchesDuplicateLead(dNorm, fullNorm)) {
    return true;
  }

  const bodyWithoutCaptions = rawBody
    .replace(/<figcaption\b[^>]*>[\s\S]*?<\/figcaption>/gi, "")
    .replace(/<p\b[^>]*class=["'][^"']*img-caption[^"']*["'][^>]*>[\s\S]*?<\/p>/gi, "");
  const noCaptionNorm = normalizeForCompare(extractPlainText(bodyWithoutCaptions));
  return matchesDuplicateLead(dNorm, noCaptionNorm);
}

export function renderGalleryToXhtml(galleryItems, imageUrlMap = null, options = {}) {
  if (!Array.isArray(galleryItems) || galleryItems.length === 0) return "";

  const includeImages = options.includeImages !== false;
  const articleTitle = String(options.articleTitle || "").trim();
  const excludePicUrls = options.excludePicUrls instanceof Set ? options.excludePicUrls : null;
  const cards = [];

  for (const item of galleryItems) {
    if (!item || typeof item !== "object") continue;

    const parts = [];
    const title = String(item.title || "").trim();
    const picUrl = String(item.picUrl || item.pic || "").trim();
    const desc = String(item.desc || "").trim();
    const author = String(item.author || "").trim();

    if (title && title !== articleTitle) {
      parts.push(`<h3 class="gallery-card-title">${escapeXml(title)}</h3>`);
    }

    const skipByExclude =
      excludePicUrls &&
      (excludePicUrls.has(picUrl) ||
        (picUrl.startsWith("http://") && excludePicUrls.has("https://" + picUrl.slice(7))) ||
        (picUrl.startsWith("https://") && excludePicUrls.has("http://" + picUrl.slice(8))));

    if (includeImages && picUrl && !skipByExclude) {
      const filename = lookupImageFilename(picUrl, imageUrlMap);
      if (filename) {
        parts.push(
          `<figure class="article-figure"><img class="article-img" src="../images/${escapeAttr(filename)}" alt="${escapeAttr(title || articleTitle)}"/></figure>`
        );
      }
    }

    if (desc) {
      const lines = desc
        .split(/\r?\n+/)
        .map((line) => line.trim())
        .filter(Boolean);
      for (const line of lines) {
        parts.push(`<p>${escapeXml(line)}</p>`);
      }
    }

    if (author) {
      parts.push(`<p class="img-caption">摄影/作者：${escapeXml(author)}</p>`);
    }

    if (parts.length > 0) {
      cards.push(`<section class="gallery-card">\n${parts.join("\n")}\n</section>`);
    }
  }

  return cards.join("\n");
}
