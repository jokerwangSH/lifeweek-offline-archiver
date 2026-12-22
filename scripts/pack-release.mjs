import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ZipBuilder } from "../extension/core/zip-builder.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const EXT_DIR = path.join(ROOT_DIR, "extension");
const DIST_DIR = path.join(ROOT_DIR, "dist");
const NO_COMPRESS_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".zip", ".gz"]);

function walkFiles(dir, baseDir = dir) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, baseDir));
    } else if (entry.isFile()) {
      const relPath = path.relative(baseDir, fullPath).replace(/\\/g, "/");
      results.push({ fullPath, relPath });
    }
  }
  return results;
}

const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
const version = String(manifest.version || "").trim();
if (!version) {
  throw new Error("extension/manifest.json 缺少有效的 version 字段");
}

const packageName = `lifeweek-offline-archiver-v${version}`;
const zip = new ZipBuilder();

const extFiles = walkFiles(EXT_DIR);
for (const file of extFiles) {
  const data = fs.readFileSync(file.fullPath);
  const ext = path.extname(file.relPath).toLowerCase();
  zip.addFile(`${packageName}/${file.relPath}`, new Uint8Array(data), {
    compress: !NO_COMPRESS_EXTS.has(ext),
  });
}

const licensePath = path.join(ROOT_DIR, "LICENSE");
let fileCount = extFiles.length;
if (fs.existsSync(licensePath)) {
  const licenseData = fs.readFileSync(licensePath);
  zip.addFile(`${packageName}/LICENSE`, new Uint8Array(licenseData), { compress: true });
  fileCount += 1;
}

fs.mkdirSync(DIST_DIR, { recursive: true });
const outPath = path.join(DIST_DIR, `${packageName}.zip`);
const zipBytes = await zip.buildUint8Array();
fs.writeFileSync(outPath, zipBytes);

console.log(`Packed ${fileCount} files -> ${path.relative(ROOT_DIR, outPath).replace(/\\/g, "/")} (${zipBytes.length} bytes)`);
