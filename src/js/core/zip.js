/**
 * 最小 ZIP 读写（store 方式，不压缩）。
 *
 * 为什么自己写：
 *  - M0 要求"离线、零依赖"，不想为了打包一个 .clab 引入 fflate/jszip；
 *  - 场景文件里主要是 JSON + 少量 PNG，store 已经够用（体积差异在可接受范围）；
 *  - 代码量比引依赖 + 版本兼容风险小。
 *
 * 兼容性：UTF-8 文件名用通用标志位 bit 11 标记；Windows 资源管理器、
 * macOS 归档实用工具、Python zipfile、7-Zip 都能正常打开。
 */

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const FLAG_UTF8 = 0x800;
const METHOD_STORE = 0;

/** CRC32 查表（IEEE 802.3，ZIP 用的就是这个） */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8");

function toDosTime(date) {
  const y = Math.max(1980, date.getFullYear());
  return {
    time: ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | ((date.getSeconds() / 2) & 31),
    date: (((y - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31),
  };
}

function fromDosTime(time, dosDate) {
  const y = ((dosDate >>> 9) & 127) + 1980;
  const mo = ((dosDate >>> 5) & 15) - 1;
  const d = dosDate & 31;
  const h = (time >>> 11) & 31;
  const mi = (time >>> 5) & 63;
  const s = (time & 31) * 2;
  return new Date(y, mo, d, h, mi, s);
}

/**
 * 把 { 路径: Uint8Array | string } 打包成 zip。
 * @param {Record<string, Uint8Array|string>} files
 * @param {{ date?: Date }} [opts]
 * @returns {Uint8Array}
 */
export function zipWrite(files, opts = {}) {
  const date = opts.date || new Date();
  const { time: dosTime, date: dosDate } = toDosTime(date);

  const entries = [];
  const chunks = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === "string" ? enc.encode(content) : content;
    const nameBytes = enc.encode(name);
    const crc = crc32(data);

    const header = new Uint8Array(30 + nameBytes.length);
    const hv = new DataView(header.buffer);
    hv.setUint32(0, SIG_LOCAL, true);
    hv.setUint16(4, 20, true); // version needed
    hv.setUint16(6, FLAG_UTF8, true);
    hv.setUint16(8, METHOD_STORE, true);
    hv.setUint16(10, dosTime, true);
    hv.setUint16(12, dosDate, true);
    hv.setUint32(14, crc, true);
    hv.setUint32(18, data.length, true);
    hv.setUint32(22, data.length, true);
    hv.setUint16(26, nameBytes.length, true);
    hv.setUint16(28, 0, true); // extra
    header.set(nameBytes, 30);

    chunks.push(header, data);
    entries.push({ nameBytes, crc, size: data.length, offset });
    offset += header.length + data.length;
  }

  const cdStart = offset;
  for (const e of entries) {
    const cd = new Uint8Array(46 + e.nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, SIG_CENTRAL, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, FLAG_UTF8, true);
    cv.setUint16(10, METHOD_STORE, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, e.crc, true);
    cv.setUint32(20, e.size, true);
    cv.setUint32(24, e.size, true);
    cv.setUint16(28, e.nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra
    cv.setUint16(32, 0, true); // comment
    cv.setUint16(34, 0, true); // disk
    cv.setUint16(36, 0, true); // internal attr
    cv.setUint32(38, 0, true); // external attr
    cv.setUint32(42, e.offset, true);
    cd.set(e.nameBytes, 46);
    chunks.push(cd);
    offset += cd.length;
  }

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, SIG_EOCD, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, offset - cdStart, true);
  ev.setUint32(16, cdStart, true);
  ev.setUint16(20, 0, true);
  chunks.push(eocd);

  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

/**
 * 读取 zip。只支持 store（method 0）；遇到 deflate 会抛出不支持的错。
 * @param {Uint8Array} bytes
 * @returns {Map<string, Uint8Array>}
 */
export function zipRead(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // 从尾部找 EOCD（可能有注释，最多回退 64KB）
  let eocd = -1;
  const minStart = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minStart; i--) {
    if (dv.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 zip（找不到 EOCD）");

  let count = dv.getUint16(eocd + 10, true);
  let ptr = dv.getUint32(eocd + 16, true);
  const out = new Map();

  for (let i = 0; i < count; i++) {
    if (dv.getUint32(ptr, true) !== SIG_CENTRAL) throw new Error(`中心目录损坏 @${ptr}`);
    const method = dv.getUint16(ptr + 10, true);
    const compSize = dv.getUint32(ptr + 20, true);
    const nameLen = dv.getUint16(ptr + 28, true);
    const extraLen = dv.getUint16(ptr + 30, true);
    const commentLen = dv.getUint16(ptr + 32, true);
    const localOff = dv.getUint32(ptr + 42, true);
    const name = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));

    if (method !== METHOD_STORE) {
      throw new Error(`不支持压缩方式 ${method}（${name}）：本实现只处理 store`);
    }

    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    out.set(name, bytes.subarray(dataStart, dataStart + compSize));

    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

export function zipEntryDate(bytes, name) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) !== SIG_EOCD) continue;
    let ptr = dv.getUint32(i + 16, true);
    const count = dv.getUint16(i + 10, true);
    for (let k = 0; k < count; k++) {
      const nameLen = dv.getUint16(ptr + 28, true);
      const extraLen = dv.getUint16(ptr + 30, true);
      const commentLen = dv.getUint16(ptr + 32, true);
      const n = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
      if (n === name) return fromDosTime(dv.getUint16(ptr + 12, true), dv.getUint16(ptr + 14, true));
      ptr += 46 + nameLen + extraLen + commentLen;
    }
  }
  return null;
}

export const _internal = { toDosTime, fromDosTime, METHOD_STORE, FLAG_UTF8 };
