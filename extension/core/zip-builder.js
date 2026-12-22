const textEncoder = new TextEncoder();

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function utf8Bytes(str) {
  return textEncoder.encode(String(str));
}

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date = new Date()) {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dosDate, dosTime };
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream !== "function") {
    return null;
  }
  try {
    const compressedStream = new Blob([bytes])
      .stream()
      .pipeThrough(new CompressionStream("deflate-raw"));
    const buf = await new Response(compressedStream).arrayBuffer();
    return new Uint8Array(buf);
  } catch (_err) {
    return null;
  }
}

export class ZipBuilder {
  constructor() {
    this.entries = [];
    this.entryNames = new Set();
  }

  /**
   * @param {string} name UTF-8 entry path using '/'
   * @param {string|Uint8Array} content
   * @param {{ compress?: boolean, date?: Date }} [options]
   */
  addFile(name, content, options = {}) {
    const normalizedName = String(name).replace(/\\/g, "/").replace(/^\/+/, "");
    if (this.entryNames.has(normalizedName)) {
      throw new Error(`重复的 ZIP 条目路径: ${normalizedName}`);
    }
    const rawBytes = typeof content === "string" ? utf8Bytes(content) : new Uint8Array(content);
    const compress = options.compress !== false;
    const date = options.date instanceof Date ? options.date : new Date();
    this.entryNames.add(normalizedName);
    this.entries.push({ name: normalizedName, rawBytes, compress, date });
  }

  async buildChunks() {
    // 保证 EPUB 规范要求：若存在 mimetype，永远位于首条且不压缩
    const ordered = [...this.entries].sort((a, b) => {
      if (a.name === "mimetype" && b.name !== "mimetype") return -1;
      if (b.name === "mimetype" && a.name !== "mimetype") return 1;
      return 0;
    });

    const localChunks = [];
    const centralChunks = [];
    let offset = 0;

    for (const entry of ordered) {
      const nameBytes = utf8Bytes(entry.name);
      const isMime = entry.name === "mimetype";
      const raw = entry.rawBytes;
      const checksum = crc32(raw);

      let method = 0;
      let payload = raw;
      if (!isMime && entry.compress && raw.length > 0) {
        const compressed = await deflateRaw(raw);
        if (compressed && compressed.length < raw.length) {
          method = 8;
          payload = compressed;
        }
      }

      const { dosDate, dosTime } = toDosDateTime(entry.date);
      const flags = 0x0800; // UTF-8 filename flag

      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, flags, true);
      lv.setUint16(8, method, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, checksum, true);
      lv.setUint32(18, payload.length, true);
      lv.setUint32(22, raw.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true); // extra field length = 0
      localHeader.set(nameBytes, 30);

      localChunks.push(localHeader, payload);

      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(centralHeader.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, flags, true);
      cv.setUint16(10, method, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, checksum, true);
      cv.setUint32(20, payload.length, true);
      cv.setUint32(24, raw.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      centralHeader.set(nameBytes, 46);

      centralChunks.push(centralHeader);
      offset += localHeader.length + payload.length;
    }

    const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, ordered.length, true);
    ev.setUint16(10, ordered.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const totalSize = offset + centralSize + eocd.length;
    return { localChunks, centralChunks, eocd, totalSize };
  }

  async buildUint8Array() {
    const { localChunks, centralChunks, eocd, totalSize } = await this.buildChunks();
    const out = new Uint8Array(totalSize);
    let pos = 0;
    for (const chunk of localChunks) {
      out.set(chunk, pos);
      pos += chunk.length;
    }
    for (const chunk of centralChunks) {
      out.set(chunk, pos);
      pos += chunk.length;
    }
    out.set(eocd, pos);
    return out;
  }

  async buildBlob(mimeType = "application/epub+zip") {
    const { localChunks, centralChunks, eocd } = await this.buildChunks();
    return new Blob([...localChunks, ...centralChunks, eocd], { type: mimeType });
  }
}
