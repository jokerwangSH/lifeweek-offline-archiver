import { ZipBuilder } from "./zip-builder.js";
import { escapeAttr, escapeXml, isDuplicateDaodu, stripInvalidXmlChars } from "./html-to-xhtml.js";

const BOOK_CSS = `body {
  font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Serif CJK SC", serif;
  line-height: 1.78;
  margin: 0;
  padding: 1.1em 1.2em;
}
h1.article-title {
  font-size: 1.5em;
  line-height: 1.35;
  margin: 0.2em 0 0.45em;
}
p.article-subtitle {
  font-size: 1.02em;
  opacity: 0.8;
  margin: 0 0 0.7em;
}
p.column-badge {
  display: inline-block;
  font-size: 0.82em;
  letter-spacing: 0.08em;
  color: #b23b3b;
  font-weight: 600;
  border-bottom: 2px solid #b23b3b;
  padding-bottom: 0.15em;
  margin: 0 0 0.6em;
}
p.article-meta {
  font-size: 0.88em;
  opacity: 0.68;
  margin: 0 0 1em;
}
div.daodu {
  border-left: 3px solid #b23b3b;
  background: rgba(155, 44, 44, 0.06);
  padding: 0.75em 1em;
  margin: 0 0 1.3em;
  font-size: 0.95em;
}
div.daodu p {
  margin: 0;
  text-indent: 0;
}
h2, h3, h4, h5 {
  margin: 1.45em 0 0.55em;
  line-height: 1.4;
}
h2 { font-size: 1.22em; }
h3 { font-size: 1.12em; }
p {
  margin: 0.75em 0;
  text-align: justify;
}
p.centered-text {
  text-align: center;
  text-indent: 0;
}
blockquote {
  margin: 1em 0;
  padding: 0.6em 1em;
  border-left: 3px solid rgba(128, 128, 128, 0.45);
  background: rgba(128, 128, 128, 0.08);
  opacity: 0.9;
}
table {
  width: 100%;
  border-collapse: collapse;
  margin: 1.1em 0;
  font-size: 0.92em;
}
th, td {
  border: 1px solid rgba(128, 128, 128, 0.35);
  padding: 0.45em 0.6em;
  text-align: left;
  vertical-align: top;
}
th {
  font-weight: 600;
  background: rgba(128, 128, 128, 0.1);
}
pre {
  margin: 1em 0;
  padding: 0.75em 0.9em;
  background: rgba(128, 128, 128, 0.08);
  border-radius: 4px;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 0.88em;
  line-height: 1.5;
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.92em;
}
dl {
  margin: 1em 0;
}
dt {
  font-weight: 600;
  margin-top: 0.6em;
}
dd {
  margin: 0.25em 0 0.5em 1.2em;
}
figure.article-figure {
  margin: 1.25em 0;
  text-align: center;
}
section.gallery-card {
  margin: 1.4em 0;
  padding: 0 0 1.1em;
  border-bottom: 1px solid rgba(128, 128, 128, 0.28);
}
section.gallery-card:last-child {
  border-bottom: none;
}
h3.gallery-card-title {
  font-size: 1.08em;
  margin: 0.4em 0 0.6em;
  color: #b23b3b;
}
img.article-img {
  max-width: 100%;
  height: auto;
}
figcaption, p.img-caption {
  font-size: 0.84em;
  opacity: 0.72;
  text-align: center;
  margin: 0.45em 0 0;
  line-height: 1.5;
}
span.muted-note {
  opacity: 0.68;
  font-size: 0.92em;
}
div.lock-notice {
  border: 1px dashed rgba(217, 119, 6, 0.7);
  background: rgba(217, 119, 6, 0.1);
  padding: 0.8em 1em;
  margin: 1em 0;
  font-size: 0.92em;
}
.cover-wrap {
  text-align: center;
  padding: 1.5em 1em;
}
.cover-image {
  max-width: 76%;
  height: auto;
  margin-bottom: 1.2em;
}
.cover-magazine {
  font-size: 0.95em;
  letter-spacing: 0.16em;
  color: #b23b3b;
  font-weight: 600;
  margin: 0 0 0.5em;
}
.cover-title {
  font-size: 1.75em;
  line-height: 1.3;
  margin: 0.25em 0;
}
.cover-subtitle {
  font-size: 1.05em;
  opacity: 0.8;
  margin: 0.4em 0 1em;
}
.cover-meta {
  font-size: 0.9em;
  opacity: 0.72;
  margin: 0.2em 0;
}
nav ol {
  list-style: none;
  padding-left: 0;
}
nav li {
  margin: 0.35em 0;
}
nav .toc-col {
  font-weight: 600;
  color: #b23b3b;
  margin-top: 0.95em;
}
nav .toc-col ol {
  padding-left: 1.1em;
  font-weight: 400;
}
a {
  color: #b23b3b;
  text-decoration: none;
}
`;

const WIN_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sanitizeFilename(name) {
  let cleaned = stripInvalidXmlChars(name || "")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 60)
    .replace(/\.+$/g, "")
    .trim();
  if (cleaned && WIN_RESERVED_NAME_RE.test(cleaned)) {
    cleaned = `${cleaned}_`;
  }
  return cleaned;
}

function normalizeImages(images) {
  const list = [];
  if (!images) return list;
  if (images instanceof Map) {
    for (const val of images.values()) {
      if (val && val.filename && val.bytes) list.push(val);
    }
    return list;
  }
  if (Array.isArray(images)) {
    for (const val of images) {
      if (val && val.filename && val.bytes) list.push(val);
    }
  }
  return list;
}

function groupArticlesByColumn(articles) {
  const groups = [];
  let current = null;
  for (const art of articles) {
    const colName = stripInvalidXmlChars(art.column || "正文").trim() || "正文";
    if (!current || current.column !== colName) {
      current = { column: colName, items: [] };
      groups.push(current);
    }
    current.items.push(art);
  }
  return groups;
}

function formatUtcModified() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function buildCoverXhtml(issue, coverFilename) {
  const magName = issue.magazineName || "期刊离线归档";
  const issueLabel = [
    issue.year ? `${issue.year}年` : "",
    issue.qikan ? `第${issue.qikan}期` : "",
  ]
    .filter(Boolean)
    .join("");
  const totalLabel = issue.totalQikan ? `总第${issue.totalQikan}期` : "";
  const pubDate = issue.pubDate || "";
  const title = issue.title || `${magName} ${issueLabel}`.trim();
  const subtitle = issue.subtitle || "";

  const imgBlock = coverFilename
    ? `<img class="cover-image" src="images/${escapeAttr(coverFilename)}" alt="${escapeAttr(title)}"/>`
    : "";

  const metaParts = [issueLabel, totalLabel, pubDate ? `出版日期：${pubDate}` : ""].filter(Boolean);

  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="styles/book.css"/>
</head>
<body>
  <section class="cover-wrap">
    ${imgBlock}
    <p class="cover-magazine">${escapeXml(magName)}</p>
    <h1 class="cover-title">${escapeXml(title)}</h1>
    ${subtitle ? `<p class="cover-subtitle">${escapeXml(subtitle)}</p>` : ""}
    <p class="cover-meta">${escapeXml(metaParts.join(" · "))}</p>
    <p class="cover-meta">本期共收录 ${escapeXml(String(issue.articleCount || 0))} 篇文章 · 个人订阅离线归档本</p>
  </section>
</body>
</html>
`;
}

function buildArticleXhtml(art, issue) {
  const fileTitle = art.title || "未命名文章";
  const col = art.column ? `<p class="column-badge">${escapeXml(art.column)}</p>` : "";
  const subtitle = art.subtitle ? `<p class="article-subtitle">${escapeXml(art.subtitle)}</p>` : "";

  const metaItems = [];
  if (art.author) metaItems.push(`文：${art.author}`);
  if (art.picAuthor) metaItems.push(`图：${art.picAuthor}`);
  if (art.pubDate || issue.pubDate) metaItems.push(art.pubDate || issue.pubDate);
  if (issue.year && issue.qikan) metaItems.push(`${issue.year}年第${issue.qikan}期`);
  if (issue.totalQikan) metaItems.push(`总第${issue.totalQikan}期`);
  if (art.wordNum) metaItems.push(`约 ${art.wordNum} 字`);

  const metaLine = metaItems.length
    ? `<p class="article-meta">${escapeXml(metaItems.join(" · "))}</p>`
    : "";

  const body = art.bodyXhtml || "";

  const showDaodu = art.daodu && (art.daoduChecked === true || !isDuplicateDaodu(art.daodu, body));
  const daoduBlock = showDaodu ? `<div class="daodu"><p>${escapeXml(art.daodu)}</p></div>` : "";

  const lockBlock = art.locked
    ? `<div class="lock-notice">${escapeXml(art.lockNotice || "本文在导出时处于未解锁状态，仅保留可见元数据与试读片段。")}</div>`
    : "";

  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <title>${escapeXml(fileTitle)}</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <article>
    <header>
      ${col}
      <h1 class="article-title">${escapeXml(fileTitle)}</h1>
      ${subtitle}
      ${metaLine}
      ${daoduBlock}
    </header>
    ${lockBlock}
    <section class="article-body">
${body}
    </section>
  </article>
</body>
</html>
`;
}

function buildNavXhtml(bookTitle, groups) {
  const sectionsHtml = groups
    .map((g) => {
      const firstHref = g.items[0].href;
      const itemsHtml = g.items
        .map((art) => {
          const lockTag = art.locked ? "（未解锁）" : "";
          return `          <li><a href="${escapeAttr(art.href)}">${escapeXml(art.title + lockTag)}</a></li>`;
        })
        .join("\n");
      return `      <li class="toc-col"><a href="${escapeAttr(firstHref)}">${escapeXml(g.column)}</a>\n        <ol>\n${itemsHtml}\n        </ol>\n      </li>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <title>目录 - ${escapeXml(bookTitle)}</title>
  <link rel="stylesheet" type="text/css" href="styles/book.css"/>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
      <li><a href="cover.xhtml">封面与刊期信息</a></li>
${sectionsHtml}
    </ol>
  </nav>
</body>
</html>
`;
}

function buildTocNcx(bookUid, bookTitle, groups) {
  let playOrder = 1;
  const navPoints = [];

  navPoints.push(`    <navPoint id="np-cover" playOrder="${playOrder++}">
      <navLabel><text>封面与刊期信息</text></navLabel>
      <content src="cover.xhtml"/>
    </navPoint>`);

  let colIdx = 0;
  for (const g of groups) {
    colIdx += 1;
    const firstHref = g.items[0].href;
    // DAISY NCX 规范：指向相同 content src 的栏目父节点与首篇子节点必须共享相同 playOrder
    const colOrder = playOrder++;
    const childPoints = g.items
      .map((art, itemIdx) => {
        const lockTag = art.locked ? "（未解锁）" : "";
        const itemOrder = itemIdx === 0 ? colOrder : playOrder++;
        return `      <navPoint id="np-${escapeAttr(art.manifestId)}" playOrder="${itemOrder}">
        <navLabel><text>${escapeXml(art.title + lockTag)}</text></navLabel>
        <content src="${escapeAttr(art.href)}"/>
      </navPoint>`;
      })
      .join("\n");

    navPoints.push(`    <navPoint id="np-col-${colIdx}" playOrder="${colOrder}">
      <navLabel><text>${escapeXml(g.column)}</text></navLabel>
      <content src="${escapeAttr(firstHref)}"/>
${childPoints}
    </navPoint>`);
  }

  return `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeAttr(bookUid)}"/>
    <meta name="dtb:depth" content="2"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(bookTitle)}</text></docTitle>
  <navMap>
${navPoints.join("\n")}
  </navMap>
</ncx>
`;
}

function buildContentOpf(bookUid, bookTitle, issue, articleEntries, imageList, coverImageId) {
  const modified = formatUtcModified();
  const creator = issue.magazineName || "期刊离线归档";
  const rawDate = String(issue.pubDate || "").trim();
  const pubDate = /^\d{4}(-\d{2}(-\d{2})?)?$/.test(rawDate) ? rawDate : "";
  const description = [
    issue.year && issue.qikan ? `${issue.year}年第${issue.qikan}期` : "",
    issue.totalQikan ? `总第${issue.totalQikan}期` : "",
    issue.subtitle || "",
  ]
    .filter(Boolean)
    .join(" · ");

  const manifestItems = [
    `    <item id="css" href="styles/book.css" media-type="text/css"/>`,
    `    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>`,
  ];

  for (const art of articleEntries) {
    manifestItems.push(
      `    <item id="${escapeAttr(art.manifestId)}" href="${escapeAttr(art.href)}" media-type="application/xhtml+xml"/>`
    );
  }

  for (const img of imageList) {
    const props = img.manifestId === coverImageId ? ' properties="cover-image"' : "";
    manifestItems.push(
      `    <item id="${escapeAttr(img.manifestId)}" href="images/${escapeAttr(img.filename)}" media-type="${escapeAttr(img.mimeType)}"${props}/>`
    );
  }

  const spineItems = [
    `    <itemref idref="cover"/>`,
    `    <itemref idref="nav"/>`,
    ...articleEntries.map((art) => `    <itemref idref="${escapeAttr(art.manifestId)}"/>`),
  ];

  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${escapeXml(bookUid)}</dc:identifier>
    <dc:title>${escapeXml(bookTitle)}</dc:title>
    <dc:creator>${escapeXml(creator)}</dc:creator>
    <dc:publisher>${escapeXml(creator)}</dc:publisher>
    <dc:language>zh-CN</dc:language>
    ${pubDate ? `<dc:date>${escapeXml(pubDate)}</dc:date>` : ""}
    ${description ? `<dc:description>${escapeXml(description)}</dc:description>` : ""}
    <meta property="dcterms:modified">${escapeXml(modified)}</meta>
    ${coverImageId ? `<meta name="cover" content="${escapeAttr(coverImageId)}"/>` : ""}
  </metadata>
  <manifest>
${manifestItems.join("\n")}
  </manifest>
  <spine toc="ncx">
${spineItems.join("\n")}
  </spine>
</package>
`;
}

export async function buildEpubBytes(issue, articles, images = null) {
  const zip = new ZipBuilder();
  const magName = issue.magazineName || "期刊离线归档";
  const issueTag = [issue.year ? `${issue.year}年` : "", issue.qikan ? `第${issue.qikan}期` : ""]
    .filter(Boolean)
    .join("");
  const bookTitle = `${magName} ${issueTag} ${issue.title || ""}`.replace(/\s+/g, " ").trim();
  const bookUid = issue.uid || `urn:periodical:${issue.source || "issue"}:${issue.id || Date.now()}`;

  const imageList = normalizeImages(images).map((img, idx) => ({
    ...img,
    manifestId: `img_${idx + 1}`,
  }));

  const coverFilename = issue.coverFilename || null;
  const coverImageEntry = coverFilename
    ? imageList.find((img) => img.filename === coverFilename) || null
    : null;

  const articleEntries = (articles || []).map((art, idx) => {
    const seq = String(idx + 1).padStart(3, "0");
    return {
      ...art,
      manifestId: `art_${seq}`,
      href: `text/art_${seq}.xhtml`,
    };
  });

  const groups = groupArticlesByColumn(articleEntries);
  const issueWithCount = { ...issue, articleCount: articleEntries.length };

  // 1. EPUB mimetype 必须首条无压缩
  zip.addFile("mimetype", "application/epub+zip", { compress: false });

  // 2. container.xml
  zip.addFile(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`,
    { compress: true }
  );

  // 3. CSS / Cover / Nav / NCX / OPF
  zip.addFile("OEBPS/styles/book.css", BOOK_CSS, { compress: true });
  zip.addFile(
    "OEBPS/cover.xhtml",
    buildCoverXhtml(issueWithCount, coverImageEntry ? coverImageEntry.filename : null),
    { compress: true }
  );
  zip.addFile("OEBPS/nav.xhtml", buildNavXhtml(bookTitle, groups), { compress: true });
  zip.addFile("OEBPS/toc.ncx", buildTocNcx(bookUid, bookTitle, groups), { compress: true });

  // 4. Articles
  for (const art of articleEntries) {
    zip.addFile(`OEBPS/${art.href}`, buildArticleXhtml(art, issueWithCount), { compress: true });
  }

  // 5. Images (已压缩格式，直接 STORE 减少 CPU 耗时)
  for (const img of imageList) {
    zip.addFile(`OEBPS/images/${img.filename}`, img.bytes, { compress: false });
  }

  // 6. content.opf
  zip.addFile(
    "OEBPS/content.opf",
    buildContentOpf(
      bookUid,
      bookTitle,
      issueWithCount,
      articleEntries,
      imageList,
      coverImageEntry ? coverImageEntry.manifestId : null
    ),
    { compress: true }
  );

  return zip.buildUint8Array();
}

export async function buildEpubBlob(issue, articles, images = null) {
  const bytes = await buildEpubBytes(issue, articles, images);
  return new Blob([bytes], { type: "application/epub+zip" });
}
