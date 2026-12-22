import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const EXT_DIR = path.join(ROOT_DIR, "extension");

// 1. 语法与 Manifest 校验
console.log("[1/6] 检查全部 JS 语法与 manifest.json...");
const jsFiles = [
  "content/page-bridge.js",
  "core/zip-builder.js",
  "core/html-to-xhtml.js",
  "core/image-fetcher.js",
  "core/epub-builder.js",
  "adapters/lifeweek.js",
  "popup.js",
  "exporter.js",
];
for (const rel of jsFiles) {
  execFileSync(process.execPath, ["--check", path.join(EXT_DIR, rel)], { stdio: "inherit" });
}
const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
assert.equal(manifest.manifest_version, 3);
assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
assert.deepEqual(manifest.permissions, ["activeTab", "downloads"]);
assert.ok(Array.isArray(manifest.host_permissions) && manifest.host_permissions.length === 2);
console.log(`  OK: manifest v${manifest.version}, ${jsFiles.length} 个脚本语法无误`);

const { ZipBuilder } = await import(pathToFileURL(path.join(EXT_DIR, "core/zip-builder.js")).href);
const {
  convertArticleHtmlToXhtml,
  extractPlainText,
  isDuplicateDaodu,
  renderGalleryToXhtml,
} = await import(pathToFileURL(path.join(EXT_DIR, "core/html-to-xhtml.js")).href);
const {
  detectImageMeta,
  canonicalImageKey,
  fetchImageWithFallback,
  downloadIssueImages,
} = await import(pathToFileURL(path.join(EXT_DIR, "core/image-fetcher.js")).href);
const {
  sanitizeFilename,
  buildEpubBytes,
} = await import(pathToFileURL(path.join(EXT_DIR, "core/epub-builder.js")).href);
const {
  formatRecommendedFilename,
  fetchIssueMetadata,
  collectSeedArticleIds,
  normalizeArticleModel,
  fetchAllIssueArticles,
  parseVisibleIssueMeta,
  doesIssueMatchVisible,
  findMagIdInPeriodicalList,
} = await import(pathToFileURL(path.join(EXT_DIR, "adapters/lifeweek.js")).href);

// 轻量 HTML DOM 解析器（模拟浏览器 DOMParser：自动解码属性与文本实体）
function decodeEntities(str) {
  return String(str || "")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const c = parseInt(hex, 16);
      return Number.isFinite(c) && c >= 0 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff)
        ? String.fromCodePoint(c)
        : "";
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const c = parseInt(dec, 10);
      return Number.isFinite(c) && c >= 0 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff)
        ? String.fromCodePoint(c)
        : "";
    })
    .replace(/&nbsp;/gi, "\u00a0")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

const VOID_TAGS = new Set(["img", "br", "hr", "input", "meta", "link", "source", "embed"]);

function miniParseHtml(html) {
  const root = {
    nodeType: 1,
    tagName: "BODY",
    attrs: {},
    childNodes: [],
    getAttribute(n) {
      return this.attrs[n.toLowerCase()] || "";
    },
  };
  const stack = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(html)) !== null) {
    if (m[1]) {
      const closeTag = m[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === closeTag) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tagName = m[2].toUpperCase();
      const attrStr = m[3] || "";
      const selfClose = Boolean(m[4]) || VOID_TAGS.has(tagName.toLowerCase());
      const attrs = {};
      const attrRe = /([a-zA-Z0-9:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let am;
      while ((am = attrRe.exec(attrStr)) !== null) {
        attrs[am[1].toLowerCase()] = decodeEntities(am[2] ?? am[3] ?? am[4] ?? "");
      }
      const el = {
        nodeType: 1,
        tagName,
        attrs,
        childNodes: [],
        getAttribute(n) {
          return Object.prototype.hasOwnProperty.call(this.attrs, n.toLowerCase()) ? this.attrs[n.toLowerCase()] : "";
        },
        get textContent() {
          return this.childNodes.map((c) => c.textContent).join("");
        },
      };
      stack[stack.length - 1].childNodes.push(el);
      if (!selfClose) stack.push(el);
    } else if (m[5]) {
      stack[stack.length - 1].childNodes.push({ nodeType: 3, textContent: decodeEntities(m[5]) });
    }
  }
  return { body: root };
}

// 2. zip-builder 测试
console.log("[2/6] 测试 zip-builder...");
{
  const zip = new ZipBuilder();
  zip.addFile("OEBPS/big.txt", "测试文本".repeat(25000), { date: new Date("2150-05-01T00:00:00Z") });
  zip.addFile("mimetype", "application/epub+zip", { compress: false });
  assert.throws(() => zip.addFile("mimetype", "duplicate"), /重复的 ZIP 条目路径/);

  const bytes = await zip.buildUint8Array();
  const blob = await zip.buildBlob();
  const blobBytes = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual(bytes, blobBytes);

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  assert.equal(dv.getUint16(8, true), 0); // mimetype STORE
  assert.equal(new TextDecoder().decode(bytes.slice(30, 38)), "mimetype");
  console.log(`  OK: ZIP 压缩与 Blob 一致性通过（产物 ${bytes.length} bytes）`);
}

// 3. html-to-xhtml 测试
console.log("[3/6] 测试 html-to-xhtml...");
{
  assert.equal(extractPlainText("a&#99999999;b&#x1234567;c&#xD800;d&#x4e2d;e&#65;"), "abcd中eA");

  const sampleHtml = `
    <p><br/></p>
    <p>&nbsp;&nbsp;</p>
    <p>第一行<br/><br/><br/><br/>第二行</p>
    <center>居中文本</center>
    <center class="center_webview_text">图注居中</center>
    <container class="imgWrapper">
      <img src="http://cdn.example.com/a.jpg" />
      <center class="center_webview_text">示例图：A &amp; B 的 "记录" &lt;1&gt;</center>
    </container>
    <p>参考链接 <a href='https://example.com/jump?params={"type": 1,"id": 2}'>打开</a></p>
    <table>
      <thead><tr><th colspan="2">表头</th></tr></thead>
      <tr><td>甲</td><td rowspan="2">乙</td></tr>
      <tr><td>丙</td></tr>
    </table>
    <pre>const n = 1 &lt; 2;\nconsole.log(n);</pre>
    <dl><dt>术语</dt><dd><p>释义一</p><p>释义二</p></dd></dl>
    <ul>
      <li>条目一<ul><li>子条目</li></ul></li>
      <li><br/></li>
      <li><p>多段A</p><p>多段B</p></li>
    </ul>
  `;
  const urlMap = new Map([["http://cdn.example.com/a.jpg", "img_0001.jpg"]]);
  const xhtml = convertArticleHtmlToXhtml(sampleHtml, urlMap, { parseHtml: miniParseHtml });
  assert.ok(!xhtml.includes("<p><br/></p>"));
  assert.ok(xhtml.includes("第一行<br/><br/>第二行"));
  assert.ok(xhtml.includes('<p class="centered-text">居中文本</p>'));
  assert.ok(xhtml.includes('<p class="img-caption">图注居中</p>'));
  assert.ok(!xhtml.includes("&amp;amp;"));
  assert.ok(xhtml.includes('alt="示例图：A &amp; B 的 &quot;记录&quot; &lt;1&gt;"'));
  assert.ok(xhtml.includes("params=%7B%22type%22:%201,%22id%22:%202%7D"));
  assert.ok(xhtml.includes('<th colspan="2">表头</th>') && xhtml.includes('<td rowspan="2">乙</td>'));
  assert.ok(xhtml.includes("<pre><code>const n = 1 &lt; 2;\nconsole.log(n);</code></pre>"));
  assert.ok(xhtml.includes("<dl>\n<dt>术语</dt>\n<dd><p>释义一</p>\n<p>释义二</p></dd>\n</dl>"));
  assert.ok(xhtml.includes("<ul>\n<li>子条目</li>\n</ul>"));
  assert.ok(xhtml.includes("<p>多段A</p>\n<p>多段B</p>"));

  // 双模式导语去重：场景 A（图注 + 正文首段一起截入导语）
  const bodyWithCaptionAndLead =
    '<figure class="article-figure"><figcaption>（示例供图）</figcaption></figure>' +
    "<p>示例首段：这是一段用来模拟网站自动截取导语的测试文字，内容与正文开头完全一致。</p>";
  assert.equal(
    isDuplicateDaodu("（示例供图）示例首段：这是一段用来模拟网站自动截取导语的测试文字……", bodyWithCaptionAndLead),
    true
  );

  // 场景 B（超过 150 字的超长开篇图注 + 仅截取正文首段）
  const longCap = "这是一段用于测试抗干扰窗口的虚构长图注".repeat(10);
  const bodyWithLongCap =
    `<figure class="article-figure"><figcaption>${longCap}</figcaption></figure>` +
    "<p>虚构正文开头：城市公共图书馆在周末迎来了越来越多携带平板与笔记本的年轻读者。</p>";
  assert.equal(
    isDuplicateDaodu("虚构正文开头：城市公共图书馆在周末迎来了越来越多携带平板与笔记本的年轻读者……", bodyWithLongCap),
    true
  );

  // 场景 C（真实独立编辑导语，必须保留）
  assert.equal(isDuplicateDaodu("本文探讨公共空间更新背后的运营与设计方法。", bodyWithLongCap), false);
  console.log("  OK: html-to-xhtml 与双模式导语去重通过");
}

// 4. image-fetcher 测试
console.log("[4/6] 测试 image-fetcher...");
{
  const fakeHtml = new TextEncoder().encode("<html>not an image</html>");
  assert.equal(detectImageMeta(fakeHtml, "image/jpeg"), null);
  const validJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  assert.deepEqual(detectImageMeta(validJpg, ""), { ext: "jpg", mimeType: "image/jpeg" });
  assert.deepEqual(detectImageMeta(validPng, ""), { ext: "png", mimeType: "image/png" });
  assert.equal(canonicalImageKey("http://cdn.example.com/p.jpg"), canonicalImageKey("https://cdn.example.com/p.jpg"));

  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(url);
    if (url === "https://cdn.example.com/fallback.jpg") return new Response("miss", { status: 404 });
    if (url === "http://cdn.example.com/fallback.jpg") return new Response(validJpg, { status: 200 });
    if (url === "https://cdn.example.com/cover.png") return new Response(validPng, { status: 200 });
    if (url === "https://cdn.example.com/dup.jpg") return new Response(validJpg, { status: 200 });
    return new Response("err", { status: 500 });
  };
  try {
    const fb = await fetchImageWithFallback("http://cdn.example.com/fallback.jpg");
    assert.equal(fb.resolvedUrl, "http://cdn.example.com/fallback.jpg");
    assert.deepEqual(calls.slice(0, 2), [
      "https://cdn.example.com/fallback.jpg",
      "http://cdn.example.com/fallback.jpg",
    ]);

    calls.length = 0;
    const bundle = await downloadIssueImages(
      [
        "http://cdn.example.com/dup.jpg",
        "https://cdn.example.com/dup.jpg",
        "http://cdn.example.com/cover.png",
        "http://cdn.example.com/fallback.jpg",
      ],
      { concurrency: 2, delayMs: 0, coverUrl: "https://cdn.example.com/cover.png" }
    );
    assert.equal(bundle.total, 3);
    assert.equal(bundle.succeeded, 3);
    assert.equal(
      bundle.urlMap.get("http://cdn.example.com/dup.jpg"),
      bundle.urlMap.get("https://cdn.example.com/dup.jpg")
    );
    assert.equal(Array.from(bundle.images.keys())[0], "cover.png");
    assert.equal(calls.filter((u) => u.includes("dup.jpg")).length, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
  console.log("  OK: 魔数校验、HTTPS 优先降级与跨协议去重通过");
}

// 5. adapters/lifeweek 测试
console.log("[5/6] 测试 adapters/lifeweek...");
{
  assert.equal(formatRecommendedFilename({ year: 2027, qikan: 1, title: "示例标题" }), "2027-第01期-示例标题.epub");
  assert.equal(formatRecommendedFilename({ year: 2026, qikan: "4/5", title: "合刊..." }), "2026-第4-5期-合刊.epub");
  assert.equal(sanitizeFilename("CON"), "CON_");
  assert.equal(sanitizeFilename("...demo..."), "demo");

  const meta = await fetchIssueMetadata("9001", async () => ({
    model: { detail: { id: 9001, year: 2026, qikan: 10, name: "合成测试刊", pubTime: "2026年03月02日", subscribeState: 2 } },
  }));
  assert.equal(meta.source, "lifeweek");
  assert.equal(meta.uid, "urn:lifeweek:mag:9001");

  const artLocked = normalizeArticleModel(
    { id: 1001, zhuanlan: { id: 9001 }, title: "音频条目", feeType: "", subscribe: 0, content: "<p>可见简介</p>" },
    "9001",
    miniParseHtml
  );
  assert.equal(artLocked.locked, true);
  assert.ok(artLocked.lockNotice.includes("播客图文"));

  const seeds = await collectSeedArticleIds("9001", "999", async (p) => {
    if (p.endsWith("/chapterList")) return { model: { songList: [{ artId: 101 }, { artId: 102 }] } };
    if (p.endsWith("/aboutArticle")) return { model: [{ artId: 103 }] };
    return {};
  });
  assert.deepEqual(seeds, ["101", "102", "103", "999"]);

  const attempts = {};
  const retries = [];
  const articles = await fetchAllIssueArticles("9001", ["101", "102", "103"], {
    minDelayMs: 0,
    maxDelayMs: 0,
    retryCount: 2,
    retryBaseDelayMs: 0,
    parseHtml: miniParseHtml,
    fetchJson: async (p) => {
      const id = p.split("/").pop();
      attempts[id] = (attempts[id] || 0) + 1;
      if (id === "102" && attempts[id] === 1) throw new Error("模拟瞬时超时");
      const mockMap = {
        "101": { id: 101, zhuanlan: { id: 9001 }, title: "篇一", nextArticleId: 102, lastArticleId: null, subscribe: 2, content: "<p>A</p>" },
        "102": { id: 102, zhuanlan: { id: 9001 }, title: "篇二", nextArticleId: 103, lastArticleId: 101, subscribe: 2, content: "<p>B</p>" },
        "103": { id: 103, zhuanlan: { id: 9001 }, title: "篇三", nextArticleId: null, lastArticleId: 102, subscribe: 2, content: "<p>C</p>" },
      };
      return { model: mockMap[id] };
    },
    onProgress: (info) => {
      if (info.phase === "article_retry") retries.push(info.artId);
    },
  });
  assert.deepEqual(articles.map((a) => a.id), ["101", "102", "103"]);
  assert.deepEqual(retries, ["102"]);

  const vis = parseVisibleIssueMeta({ tabTitle: "三联生活周刊 - 2026年第12期 示例 - 三联生活网" });
  assert.equal(vis.title, "示例");
  assert.equal(doesIssueMatchVisible({ title: "示例" }, vis), true);
  assert.equal(doesIssueMatchVisible({ title: "其他刊期" }, vis), false);
  assert.equal(findMagIdInPeriodicalList([{ id: 8001, name: "示例" }, { id: 8002, name: "其他刊期" }], vis), "8001");
  console.log("  OK: 适配层文件名、种子顺序、重试恢复与 2 字标题匹配通过");
}

// 6. epub-builder 结构与规范测试
console.log("[6/6] 测试 epub-builder...");
{
  const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const galleryBody = renderGalleryToXhtml(
    [{ title: "卡片甲", picUrl: "http://cdn.example.com/cover.png", desc: "说明文字", author: "作者A" }],
    new Map([["http://cdn.example.com/cover.png", "cover.png"]]),
    { includeImages: true, articleTitle: "图集示例" }
  );
  const epubBytes = await buildEpubBytes(
    {
      id: "9001",
      source: "custom",
      uid: "urn:custom:demo:9001",
      magazineName: "示例刊物",
      year: "2026",
      qikan: "01",
      pubDate: "非法日期格式",
      title: "合成整期",
      coverFilename: "cover.png",
    },
    [
      { id: "10", column: "栏目甲", title: "首篇", daodu: "独立导语", daoduChecked: true, bodyXhtml: "<p>正文A</p>" },
      { id: "11", column: "栏目甲", title: "次篇", daodu: "", daoduChecked: true, bodyXhtml: "<p>正文B</p>" },
      { id: "12", column: "栏目乙", title: "图集示例", daodu: "", daoduChecked: true, bodyXhtml: galleryBody },
    ],
    new Map([["cover.png", { filename: "cover.png", mimeType: "image/png", bytes: validPng }]])
  );

  // 直接从 ZIP 二进制解码验证关键条目（无需外部依赖）
  const rawText = new TextDecoder("latin1").decode(epubBytes);
  assert.ok(rawText.includes("mimetypeapplication/epub+zip"));
  assert.ok(rawText.includes("OEBPS/content.opf"));
  assert.ok(rawText.includes("OEBPS/toc.ncx"));
  assert.ok(rawText.includes("OEBPS/styles/book.css"));
  assert.ok(rawText.includes("OEBPS/text/art_003.xhtml"));
  console.log(`  OK: EPUB 3+2 封装完成（${epubBytes.length} bytes）`);
}

console.log("\nALL TESTS PASSED");
