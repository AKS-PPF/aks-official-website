// Only user-selected vehicle photos enter this module. No result/reference APIs.
const MiB = 1024 * 1024;
const fail = message => { throw new Error(message); };
const abortError = () => new DOMException('操作已取消', 'AbortError');
const checkAbort = signal => { if (signal?.aborted) throw abortError(); };
const text = (bytes, start, length) => String.fromCharCode(...bytes.subarray(start, start + length));

// ICC RGB matrix/shaper profiles only. Descriptions/names never grant trust.
// D50-adapted colorants and the sRGB transfer curve identify SDR sRGB/Display P3.
const matrices = {
  srgb: [[.436075, .222505, .013932], [.385065, .716879, .097105], [.143080, .060617, .714173]],
  'display-p3': [[.515102, .241182, -.001049], [.291965, .692236, .041882], [.157153, .066581, .784378]],
};
const linearSRGB = value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
const encodedSRGB = value => value <= .0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - .055;
export function classifyICC(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 132 || bytes.length > MiB) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = at => view.getUint32(at), fixed = at => view.getInt32(at) / 65536;
  if (u32(0) !== bytes.length || ![2, 4].includes(bytes[8]) || text(bytes, 36, 4) !== 'acsp'
    || !['mntr', 'scnr'].includes(text(bytes, 12, 4)) || text(bytes, 16, 4) !== 'RGB ' || text(bytes, 20, 4) !== 'XYZ '
    || u32(64) > 3 || [0.9642, 1, .8249].some((value, i) => Math.abs(fixed(68 + i * 4) - value) > .002)) return null;
  const count = u32(128), tags = new Map(), ranges = [];
  const allowed = ['desc', 'cprt', 'wtpt', 'bkpt', 'chad', 'chrm', 'dmnd', 'dmdd', 'tech', 'view', 'lumi', 'meas', 'rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC'];
  if (!count || count > 64 || 132 + count * 12 > bytes.length) return null;
  for (let i = 0; i < count; i++) {
    const at = 132 + i * 12, name = text(bytes, at, 4), offset = u32(at + 4), size = u32(at + 8);
    if (!allowed.includes(name) || tags.has(name) || offset % 4 || offset < 132 + count * 12 || size < 8 || offset + size > bytes.length
      || ranges.some(range => offset < range.end && offset + size > range.start && (offset !== range.start || offset + size !== range.end))) return null;
    ranges.push({ start: offset, end: offset + size }); tags.set(name, { offset, size });
  }
  const xyz = name => {
    const tag = tags.get(name);
    return tag?.size === 20 && text(bytes, tag.offset, 4) === 'XYZ ' && u32(tag.offset + 4) === 0
      ? [0, 1, 2].map(i => fixed(tag.offset + 8 + i * 4)) : null;
  };
  const colorants = ['rXYZ', 'gXYZ', 'bXYZ'].map(xyz);
  if (colorants.some(value => !value)) return null;
  const space = Object.keys(matrices).find(name => colorants.every((row, i) => row.every((value, j) => Math.abs(value - matrices[name][i][j]) <= .002)));
  if (!space) return null;
  for (const name of ['rTRC', 'gTRC', 'bTRC']) {
    const tag = tags.get(name); if (!tag || tag.size < 12 || u32(tag.offset + 4) !== 0) return null;
    const at = tag.offset, type = text(bytes, at, 4); let curve;
    if (type === 'curv') {
      const entries = u32(at + 8);
      if (entries < 2 || entries > 4096 || 12 + entries * 2 > tag.size) return null;
      let previous = -1;
      for (let i = 0; i < entries; i++) { const value = view.getUint16(at + 12 + i * 2); if (value < previous) return null; previous = value; }
      curve = x => { const p = x * (entries - 1), low = Math.floor(p), high = Math.min(entries - 1, low + 1);
        return (view.getUint16(at + 12 + low * 2) * (high - p) + view.getUint16(at + 12 + high * 2) * (p - low)) / 65535 || (x === 1 ? 1 : 0); };
    } else if (type === 'para') {
      const fn = view.getUint16(at + 8), length = [1, 3, 4, 5, 7][fn];
      if (!length || view.getUint16(at + 10) !== 0 || 12 + length * 4 > tag.size) return null;
      const [g, a = 1, b = 0, c = 0, d = 0, e = 0, f = 0] = Array.from({ length }, (_, i) => fixed(at + 12 + i * 4));
      if (g < 1 || g > 4 || a <= 0 || a > 2 || Math.abs(b) > 1 || c < 0 || c > 2 || d < 0 || d > 1 || Math.abs(e) > 1 || Math.abs(f) > 1) return null;
      curve = x => fn === 0 ? x ** g : fn === 1 ? x >= -b / a ? (a * x + b) ** g : 0
        : fn === 2 ? x >= -b / a ? (a * x + b) ** g + c : c
        : fn === 3 ? x >= d ? (a * x + b) ** g : c * x : x >= d ? (a * x + b) ** g + e : c * x + f;
    } else return null;
    for (let i = 0; i <= 256; i++) { const value = curve(i / 256); if (!Number.isFinite(value) || Math.abs(value - linearSRGB(i / 256)) > .002) return null; }
  }
  return space;
}

function xmpKind(bytes) {
  const end = bytes.indexOf(0);
  if (end < 0 || end > 80 || bytes.length > MiB) return 'unknown';
  const header = text(bytes, 0, end);
  if (header !== ['http:', '', 'ns.adobe.com', 'xap', '1.0', ''].join('/')) return 'unknown';
  let xml; try { xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(end + 1)); } catch { return 'unknown'; }
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return 'unknown';
  // Actual gain-map namespace/attributes, not a casual "HDR" in a caption.
  return /xmlns(?::[\w.-]+)?\s*=\s*["'][^"']*(?:hdr-gain-map|HDRGainMap|urn:com:apple:photo:2020:aux:hdrgainmap)|\b(?:hdrgm|hdrGainMap):[\w.-]+\s*=|<\/?(?:hdrgm|hdrGainMap):/i.test(xml) ? 'hdr' : 'metadata';
}

// ISO 21496-1 v0 gain-map JPEG (including Apple's compatible JPEG export).
// The primary carries versions only; the auxiliary carries headroom fractions.
// We accept only a known SDR base, never infer SDR from the file name or ICC alone.
const isoGainMapTag = 'urn:iso:std:iso:ts:21496:-1\0';
const isIsoGainMap = bytes => text(bytes, 0, isoGainMapTag.length) === isoGainMapTag;
function isoSdrMetadata(bytes, primary) {
  const data = bytes.subarray(isoGainMapTag.length);
  if (data.length < 4) return false;
  const d = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (d.getUint16(0) !== 0 || d.getUint16(2) !== 0) return false;
  if (primary) return data.length === 4;
  if (data.length < 5 || (data[4] & ~0xc0) !== 0) return false;
  const channels = data[4] & 0x80 ? 3 : 1;
  if (data.length !== 21 + channels * 40) return false;
  // Headroom is log2: zero identifies the SDR base, positive the HDR alternate.
  if (d.getUint32(5) !== 0 || !d.getUint32(9) || !d.getUint32(13) || !d.getUint32(17)) return false;
  for (let c = 0; c < channels; c++) {
    const at = 21 + c * 40;
    for (let pair = 0; pair < 5; pair++) if (!d.getUint32(at + pair * 8 + 4)) return false;
    if (!d.getUint32(at + 16) || d.getInt32(at) / d.getUint32(at + 4) > d.getInt32(at + 8) / d.getUint32(at + 12)) return false;
  }
  return true;
}

function exifOrientation(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = text(bytes, 0, 2) === 'II';
  const fits = (at, size) => { if (at < 0 || at + size > bytes.length) fail('照片方向資料不完整，請重新匯出 JPEG。'); };
  fits(0, 8);
  if (!little && text(bytes, 0, 2) !== 'MM' || view.getUint16(2, little) !== 42) fail('照片方向無法確認，請重新匯出 JPEG。');
  const offset = view.getUint32(4, little); fits(offset, 2);
  const count = view.getUint16(offset, little);
  if (count > 512) fail('照片中繼資料過於複雜，請重新匯出 JPEG。');
  fits(offset + 2, count * 12 + 4);
  let orientation = 1, found = false;
  for (let i = 0; i < count; i++) {
    const at = offset + 2 + i * 12;
    if (view.getUint16(at, little) !== 0x112) continue;
    if (found || view.getUint16(at + 2, little) !== 3 || view.getUint32(at + 4, little) !== 1) fail('照片方向資料有衝突，請重新匯出 JPEG。');
    found = true; orientation = view.getUint16(at + 8, little);
    if (orientation < 1 || orientation > 8) fail('照片方向無法確認，請重新匯出 JPEG。');
  }
  return orientation;
}

// Inspect bounded file bytes before allocating any decoded pixel buffer.
export function inspectPhoto(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width, height, mime, orientation = 1, colorSensitive = false, unknownColor = false, iccProfile = null, compressedICC = null, hdr = false, declaredColorSpace = null;
  const declareSpace = space => { if (declaredColorSpace && declaredColorSpace !== space) unknownColor = true; declaredColorSpace = space; };
  if (bytes.length >= 12 && text(bytes, 4, 4) === 'ftyp') {
    if (['avif', 'avis'].includes(text(bytes, 8, 4))) fail('AVIF 尚未經方向與色彩驗證，請先匯出 sRGB JPEG。');
    fail('HEIC／HEIF 尚未經方向與色彩驗證；請將相機設為「最相容」拍攝 JPEG，或先匯出 JPEG。');
  }
  if (bytes[0] === 255 && bytes[1] === 216) {
    if (bytes.at(-2) !== 255 || bytes.at(-1) !== 217) fail('JPEG 檔案不完整，請重新匯出照片。');
    mime = 'image/jpeg'; let at = 2, exifSeen = false, segments = 0, iccCount = null;
    const iccParts = new Map();
    while (at < bytes.length && ++segments <= 4096) {
      if (bytes[at++] !== 255) fail('JPEG 檔案損壞，請重新匯出照片。');
      while (bytes[at] === 255) at++;
      const marker = bytes[at++];
      if (marker === 0xda || marker === 0xd9) break;
      if (at + 2 > bytes.length) fail('JPEG 檔案不完整。');
      const length = view.getUint16(at), start = at + 2, end = at + length;
      if (length < 2 || end > bytes.length) fail('JPEG 檔案不完整。');
      if ([0xc0, 0xc1, 0xc2].includes(marker)) {
        if (length < 8 || bytes[start] !== 8 || ![1, 3].includes(bytes[start + 5])) fail('此 JPEG 色彩／位元格式尚未驗證，請匯出一般 sRGB JPEG。');
        if (width) fail('JPEG 包含多個影像，請匯出單張靜態照片。');
        height = view.getUint16(start + 1); width = view.getUint16(start + 3);
      }
      if (marker === 0xe1 && text(bytes, start, 6) === 'Exif\0\0') {
        if (exifSeen) fail('照片方向資料有衝突，請重新匯出 JPEG。');
        exifSeen = true; orientation = exifOrientation(bytes.subarray(start + 6, end));
      } else if (marker === 0xe2 && text(bytes, start, 12) === 'ICC_PROFILE\0' && length >= 16) {
        colorSensitive = true;
        const index = bytes[start + 12], count = bytes[start + 13];
        if (!index || !count || index > count || iccCount !== null && iccCount !== count || iccParts.has(index)) unknownColor = true;
        iccCount = count; iccParts.set(index, bytes.subarray(start + 14, end));
      } else if (marker === 0xe1) {
        const kind = xmpKind(bytes.subarray(start, end));
        if (kind === 'hdr') hdr = true;
        else if (kind !== 'metadata') colorSensitive = unknownColor = true;
      } else if (marker === 0xe2) {
        if (text(bytes, start, 4) === 'MPF\0' || isIsoGainMap(bytes.subarray(start, end)) || text(bytes, start, 12).includes('HDR')) hdr = true;
        else colorSensitive = unknownColor = true;
      }
      at = end;
    }
    if (segments > 4096) fail('照片中繼資料過於複雜。');
    if (iccParts.size) {
      const size = [...iccParts.values()].reduce((total, value) => total + value.length, 0);
      if (iccCount !== iccParts.size || size > MiB) unknownColor = true;
      else { iccProfile = new Uint8Array(size); let offset = 0; for (let i = 1; i <= iccCount; i++) { const part = iccParts.get(i); if (!part) { unknownColor = true; break; } iccProfile.set(part, offset); offset += part.length; } }
    }
  } else if (text(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') {
    mime = 'image/png'; let at = 8, chunks = 0, ended = false;
    while (at + 12 <= bytes.length && ++chunks <= 10000) {
      const size = view.getUint32(at), type = text(bytes, at + 4, 4), start = at + 8;
      if (start + size + 4 > bytes.length) fail('PNG 檔案不完整。');
      if (chunks === 1 && (type !== 'IHDR' || size !== 13)) fail('PNG 標頭不正確。');
      if (type === 'IHDR') { if (chunks !== 1) fail('PNG 尺寸資料有衝突。'); width = view.getUint32(start); height = view.getUint32(start + 4); if (bytes[start + 8] === 16) hdr = true; }
      if (type === 'acTL') fail('請改用單張靜態圖片，不支援動畫。');
      if (type === 'eXIf') fail('此 PNG 方向資料尚未驗證，請重新匯出一般 PNG 或 JPEG。');
      if (type === 'iCCP') {
        colorSensitive = true;
        const payload = bytes.subarray(start, start + size), zero = payload.indexOf(0);
        if (compressedICC || zero < 1 || zero > 79 || payload[zero + 1] !== 0 || size <= zero + 2 || size > MiB) unknownColor = true;
        else compressedICC = payload.subarray(zero + 2);
      }
      if (['mDCV', 'cLLI'].includes(type)) hdr = true;
      if (type === 'cICP') {
        if (size === 4 && [16, 18].includes(bytes[start + 1])) hdr = true;
        else if (size !== 4 || [1, 13, 0, 1].some((value, i) => bytes[start + i] !== value)) colorSensitive = unknownColor = true;
        else declareSpace('srgb');
      }
      if (type === 'cHRM') {
        const values = { srgb: [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000], 'display-p3': [31270, 32900, 68000, 32000, 26500, 69000, 15000, 6000] };
        const space = size === 32 && Object.keys(values).find(name => values[name].every((value, i) => Math.abs(view.getUint32(start + i * 4) - value) <= 1));
        if (!space) colorSensitive = unknownColor = true;
        else { declareSpace(space); if (space === 'display-p3') colorSensitive = true; }
      }
      if (type === 'sRGB') { if (size !== 1 || bytes[start] > 3 || compressedICC) colorSensitive = unknownColor = true; declareSpace('srgb'); }
      if (type === 'gAMA' && (size !== 4 || view.getUint32(start) !== 45455)) colorSensitive = unknownColor = true;
      if (type === 'IEND') { ended = true; break; }
      at = start + size + 4;
    }
    if (!ended) fail('PNG 檔案不完整或過於複雜。');
  } else if (text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 4) === 'WEBP') {
    mime = 'image/webp'; let at = 12, chunks = 0, codedWidth, codedHeight;
    if (bytes.length < 20 || view.getUint32(4, true) + 8 !== bytes.length) fail('WebP 檔案不完整。');
    while (at + 8 <= bytes.length && ++chunks <= 10000) {
      const type = text(bytes, at, 4), size = view.getUint32(at + 4, true), start = at + 8;
      if (start + size > bytes.length) fail('WebP 檔案不完整。');
      if (type === 'ANIM' || type === 'ANMF' || type === 'VP8X' && bytes[start] & 2) fail('請改用單張靜態圖片，不支援動畫。');
      if (type === 'EXIF') fail('此 WebP 方向資料尚未驗證，請重新匯出一般 WebP 或 JPEG。');
      if (type === 'ICCP') { colorSensitive = true; if (iccProfile || size > MiB) unknownColor = true; else iccProfile = bytes.subarray(start, start + size); }
      if (type === 'VP8X' && size >= 10) {
        if (chunks !== 1 || width) fail('WebP 尺寸資料有衝突。');
        width = 1 + bytes[start + 4] + (bytes[start + 5] << 8) + (bytes[start + 6] << 16);
        height = 1 + bytes[start + 7] + (bytes[start + 8] << 8) + (bytes[start + 9] << 16);
      } else if (type === 'VP8 ' && size >= 10) {
        if (codedWidth) fail('WebP 包含多個影像，請匯出單張照片。');
        if (text(bytes, start + 3, 3) !== '\x9d\x01\x2a') fail('WebP 標頭不正確。');
        codedWidth = view.getUint16(start + 6, true) & 0x3fff; codedHeight = view.getUint16(start + 8, true) & 0x3fff;
      } else if (type === 'VP8L' && size >= 5) {
        if (codedWidth) fail('WebP 包含多個影像，請匯出單張照片。');
        if (bytes[start] !== 0x2f) fail('WebP 標頭不正確。');
        const bits = view.getUint32(start + 1, true); codedWidth = (bits & 0x3fff) + 1; codedHeight = ((bits >>> 14) & 0x3fff) + 1;
      }
      at = start + size + (size & 1);
    }
    if (chunks > 10000 || at !== bytes.length) fail('WebP 檔案不完整或過於複雜。');
    if (!codedWidth || width && (width !== codedWidth || height !== codedHeight)) fail('WebP 尺寸資料有衝突或缺少影像。');
    width = codedWidth; height = codedHeight;
  } else fail('請選擇真正的 JPEG、PNG 或 WebP；HEIC／HEIF 請先匯出 JPEG。');
  if (!width || !height) fail('圖片尺寸無法確認，請重新匯出照片。');
  return { width, height, mime, orientation, colorSensitive, unknownColor, iccProfile, compressedICC, hdr, declaredColorSpace };
}

export function fitPhoto(width, height, longEdge) {
  const scale = Math.min(1, longEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function photoWait(promise, signal, ms = 20000, lateCleanup = () => {}) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const done = (fn, value) => { if (finished) return false; finished = true; clearTimeout(timer); signal?.removeEventListener('abort', cancel); fn(value); return true; };
    const cancel = () => done(reject, abortError());
    const timer = setTimeout(() => done(reject, new Error('照片處理逾時，請縮小照片或重新匯出後手動再試。')), ms);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    Promise.resolve(promise).then(value => { if (!done(resolve, value)) lateCleanup(value); }, error => done(reject, error));
  });
}

let nativeDecodePending = false, nativeEncodePending = false;
function canvas(width, height) {
  const result = document.createElement('canvas'); result.width = width; result.height = height; return result;
}
async function browserDecode(blob, signal) {
  checkAbort(signal);
  if (typeof createImageBitmap !== 'function') fail('此瀏覽器缺少已驗證的照片解碼能力，請改用新版瀏覽器或先匯出 JPEG。');
  if (nativeDecodePending) fail('上一張照片仍在釋放解碼資源，請稍後手動再試。');
  nativeDecodePending = true;
  let pending;
  try { pending = createImageBitmap(blob, { imageOrientation: 'from-image', colorSpaceConversion: 'default' }); }
  catch (error) { nativeDecodePending = false; throw error; }
  pending = pending.then(value => { nativeDecodePending = false; return value; }, () => { nativeDecodePending = false; throw new Error('瀏覽器無法可靠解碼此照片，請重新匯出 JPEG、PNG 或 WebP。'); });
  return photoWait(pending, signal, 20000, bitmap => bitmap.close());
}
async function browserEncode(bitmap, size, mime, quality, signal) {
  checkAbort(signal);
  if (nativeEncodePending) fail('上一張照片仍在釋放編碼資源，請稍後手動再試。');
  const surface = canvas(size.width, size.height);
  try {
    const context = surface.getContext('2d', { colorSpace: 'srgb' });
    if (!context || typeof surface.toBlob !== 'function') fail('此瀏覽器無法安全準備照片，請重新匯出較小圖片。');
    context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    nativeEncodePending = true;
    let pending;
    try { pending = new Promise((resolve, reject) => { try { surface.toBlob(value => { nativeEncodePending = false; resolve(value); }, mime, quality); } catch (error) { nativeEncodePending = false; reject(error); } }); }
    catch (error) { nativeEncodePending = false; throw error; }
    return await photoWait(pending, signal, 12000);
  } finally { surface.width = surface.height = 1; }
}

// Probe the browser's actual EXIF behavior with a synthetic, asymmetric JPEG.
// Never apply a second manual rotation to an already oriented ImageBitmap.
async function browserOrientation(orientation, signal) {
  const surface = canvas(24, 16), ctx = surface.getContext('2d');
  if (!ctx) return false;
  try {
    for (const [color, x, y] of [['#ff0000', 0, 0], ['#00ff00', 12, 0], ['#0000ff', 0, 8], ['#ffff00', 12, 8]]) { ctx.fillStyle = color; ctx.fillRect(x, y, 12, 8); }
    const jpeg = await photoWait(new Promise(resolve => surface.toBlob(resolve, 'image/jpeg', 1)), signal);
    if (!jpeg) return false;
    const bytes = new Uint8Array(await jpeg.arrayBuffer());
    const segment = new Uint8Array([255,225,0,34,69,120,105,102,0,0,73,73,42,0,8,0,0,0,1,0,18,1,3,0,1,0,0,0,orientation,0,0,0,0,0,0,0]);
    const probe = new Blob([bytes.subarray(0, 2), segment, bytes.subarray(2)], { type: 'image/jpeg' });
    const bitmap = await browserDecode(probe, signal);
    try {
      const swapped = orientation >= 5;
      if (bitmap.width !== (swapped ? 16 : 24) || bitmap.height !== (swapped ? 24 : 16)) return false;
      surface.width = bitmap.width; surface.height = bitmap.height;
      ctx.drawImage(bitmap, 0, 0);
      const expected = { 2: [1,0,3,2], 3: [3,2,1,0], 4: [2,3,0,1], 5: [0,2,1,3], 6: [2,0,3,1], 7: [3,1,2,0], 8: [1,3,0,2] }[orientation];
      const colors = [[255,0,0], [0,255,0], [0,0,255], [255,255,0]];
      return expected.every((index, i) => {
        const pixel = ctx.getImageData(Math.floor(bitmap.width * (i % 2 ? .75 : .25)), Math.floor(bitmap.height * (i >= 2 ? .75 : .25)), 1, 1).data;
        return colors[index].every((value, channel) => Math.abs(value - pixel[channel]) < 65);
      });
    } finally { bitmap.close(); }
  } finally { surface.width = surface.height = 1; }
}

async function inflateICC(compressed, signal) {
  if (typeof DecompressionStream !== 'function') return null;
  const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  try {
    return await photoWait((async () => {
      let size = 0; const parts = [];
      while (true) {
        checkAbort(signal); const part = await reader.read(); if (part.done) break;
        size += part.value.length; if (size > MiB) return null; parts.push(part.value);
      }
      const result = new Uint8Array(size); let offset = 0;
      for (const part of parts) { result.set(part, offset); offset += part.length; }
      return result;
    })(), signal, 5000);
  } catch (error) { if (error.name === 'AbortError') throw error; return null; }
  finally { await reader.cancel().catch(() => {}); }
}
async function colorDescription(info, signal) {
  if (info.compressedICC) {
    info.iccProfile = await inflateICC(info.compressedICC, signal);
    if (!info.iccProfile) info.unknownColor = true;
  }
  const space = info.iccProfile && !info.unknownColor ? classifyICC(info.iccProfile) : null;
  return space && (!info.declaredColorSpace || info.declaredColorSpace === space) ? space : null;
}
function pngChunk(name, bytes) {
  const result = new Uint8Array(bytes.length + 12), view = new DataView(result.buffer);
  view.setUint32(0, bytes.length); for (let i = 0; i < 4; i++) result[i + 4] = name.charCodeAt(i); result.set(bytes, 8);
  let crc = 0xffffffff;
  for (const byte of result.subarray(4, -4)) { crc ^= byte; for (let i = 0; i < 8; i++) crc = crc & 1 ? 0xedb88320 ^ crc >>> 1 : crc >>> 1; }
  view.setUint32(result.length - 4, (crc ^ 0xffffffff) >>> 0); return result;
}
async function colorProbe(profile, signal) {
  if (typeof CompressionStream !== 'function') return null;
  const pack = async bytes => new Uint8Array(await photoWait(new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer(), signal, 5000));
  const header = new Uint8Array(13), view = new DataView(header.buffer); view.setUint32(0, 4); view.setUint32(4, 1); header[8] = 8; header[9] = 2;
  const colors = [[150, 100, 100], [80, 160, 120], [120, 110, 180], [180, 150, 80]];
  const pixels = new Uint8Array([0, ...colors.flat()]), compressed = await pack(profile), icc = new Uint8Array(compressed.length + 5);
  icc.set([65, 75, 83, 0, 0]); icc.set(compressed, 5);
  return { colors, width: 4, height: 1, points: [[0, 0], [1, 0], [2, 0], [3, 0]], blob: new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header), pngChunk('iCCP', icc), pngChunk('IDAT', await pack(pixels)), pngChunk('IEND', new Uint8Array())], { type: 'image/png' }) };
}
function joinBytes(parts) {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; } return bytes;
}
async function codecColorProbe(profile, mime, signal) {
  if (mime === 'image/png') return colorProbe(profile, signal);
  const surface = canvas(64, 16), context = surface.getContext('2d', { colorSpace: 'srgb' });
  if (context?.getContextAttributes?.().colorSpace !== 'srgb') { surface.width = surface.height = 1; return null; }
  const colors = [[150, 100, 100], [80, 160, 120], [120, 110, 180], [180, 150, 80]];
  let encoded;
  try {
    colors.forEach((rgb, i) => { context.fillStyle = `rgb(${rgb.join(' ')})`; context.fillRect(i * 16, 0, 16, 16); });
    encoded = await photoWait(new Promise(done => surface.toBlob(done, mime, 1)), signal);
  } finally { surface.width = surface.height = 1; }
  if (!encoded || encoded.type !== mime) return null;
  const bytes = new Uint8Array(await photoWait(encoded.arrayBuffer(), signal)), view = new DataView(bytes.buffer);
  let tagged;
  if (mime === 'image/jpeg') {
    if (bytes[0] !== 255 || bytes[1] !== 216) return null;
    const parts = [bytes.subarray(0, 2)], count = Math.ceil(profile.length / 65519);
    for (let i = 0; i < count; i++) {
      const part = profile.subarray(i * 65519, (i + 1) * 65519), segment = new Uint8Array(18 + part.length);
      segment.set([255, 226]); new DataView(segment.buffer).setUint16(2, 16 + part.length);
      segment.set(new TextEncoder().encode('ICC_PROFILE\0'), 4); segment[16] = i + 1; segment[17] = count; segment.set(part, 18); parts.push(segment);
    }
    let at = 2, segments = 0;
    while (at + 4 <= bytes.length && ++segments <= 4096) {
      if (bytes[at] !== 255) return null;
      const marker = bytes[at + 1]; if (marker === 0xda || marker === 0xd9) break;
      const length = view.getUint16(at + 2), end = at + length + 2; if (length < 2 || end > bytes.length) return null;
      if (marker !== 0xe2 || text(bytes, at + 4, 12) !== 'ICC_PROFILE\0') parts.push(bytes.subarray(at, end));
      at = end;
    }
    if (segments > 4096) return null; parts.push(bytes.subarray(at)); tagged = joinBytes(parts);
  } else if (mime === 'image/webp') {
    if (text(bytes, 0, 4) !== 'RIFF' || text(bytes, 8, 4) !== 'WEBP' || view.getUint32(4, true) + 8 !== bytes.length) return null;
    const chunk = (name, value) => {
      const out = new Uint8Array(8 + value.length + (value.length & 1)); out.set(new TextEncoder().encode(name));
      new DataView(out.buffer).setUint32(4, value.length, true); out.set(value, 8); return out;
    };
    let extended = new Uint8Array([32, 0, 0, 0, 63, 0, 0, 15, 0, 0]), at = 12; const parts = [];
    while (at + 8 <= bytes.length) {
      const name = text(bytes, at, 4), size = view.getUint32(at + 4, true), end = at + 8 + size + (size & 1); if (end > bytes.length) return null;
      if (name === 'VP8X') { if (size !== 10) return null; extended = bytes.slice(at + 8, at + 18); extended[0] |= 32; }
      else if (name !== 'ICCP') parts.push(bytes.subarray(at, end)); at = end;
    }
    if (at !== bytes.length) return null;
    const body = joinBytes([new TextEncoder().encode('WEBP'), chunk('VP8X', extended), chunk('ICCP', profile), ...parts]), header = new Uint8Array(8);
    header.set(new TextEncoder().encode('RIFF')); new DataView(header.buffer).setUint32(4, body.length, true); tagged = joinBytes([header, body]);
  } else return null;
  return { colors, width: 64, height: 16, points: [[8, 8], [24, 8], [40, 8], [56, 8]], blob: new Blob([tagged], { type: mime }) };
}
// Validate actual decoder -> explicit sRGB canvas pixels using a tiny synthetic
// image tagged with the verified input ICC. No device gamut or profile-name guess.
async function browserColorProfile(info, signal) {
  const space = !info.unknownColor && classifyICC(info.iccProfile);
  if (!space) return false;
  const probe = await codecColorProbe(info.iccProfile, info.mime, signal); if (!probe) return false;
  const surface = canvas(probe.width, probe.height), context = surface.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
  let bitmap;
  try {
    if (context?.getContextAttributes?.().colorSpace !== 'srgb') return false;
    bitmap = await browserDecode(probe.blob, signal); context.drawImage(bitmap, 0, 0);
    return probe.colors.every((rgb, index) => {
      const pixels = context.getImageData(...probe.points[index], 1, 1).data;
      const linear = rgb.map(value => linearSRGB(value / 255));
      const converted = space === 'srgb' ? linear : [
        1.224745 * linear[0] - .224904 * linear[1], -.042058 * linear[0] + 1.042081 * linear[1],
        -.019642 * linear[0] - .078655 * linear[1] + 1.098537 * linear[2],
      ];
      return converted.every((value, channel) => Math.abs(pixels[channel] - Math.round(255 * encodedSRGB(Math.max(0, Math.min(1, value))))) <= 4);
    });
  } finally { bitmap?.close(); surface.width = surface.height = 1; }
}

// Large sources are decoded once in a disposable worker, with native resize.
// Source/output byte budgets are bounded; browser codec internal RSS is not controllable.
export function largePhotoPlan(info, target) {
  const estimatedBytes = info.width * info.height * 4 + 25 * MiB + target.width * target.height * 12;
  if (info.mime !== 'image/jpeg' || info.width * info.height > 50_000_000 || Math.max(info.width, info.height) > 16000 || estimatedBytes > 320 * MiB)
    fail('照片超過高畫素安全預算，請匯出長邊 2560px 的 JPEG；未開始上傳。');
  return { ...target, estimatedBytes };
}
let largePending = false;
function largeDecode(blob, size, signal) {
  if (typeof Worker !== 'function' || largePending) fail('此瀏覽器無法安全處理大型照片，請先匯出長邊 2560px 的 JPEG。');
  largePending = true;
  return new Promise((resolve, reject) => {
    let worker, timer, settled = false;
    const finish = (error, bitmap) => {
      if (settled) { bitmap?.close(); return; }
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', cancel);
      worker?.terminate(); largePending = false;
      if (error) reject(error); else resolve(bitmap);
    };
    const cancel = () => finish(abortError());
    try {
      worker = new Worker(new URL('./photo-prepare.js', import.meta.url), { type: 'module' });
      worker.onmessage = event => event.data.bitmap ? finish(null, event.data.bitmap) : finish(new Error('大型照片解碼失敗，請先匯出較小的 sRGB JPEG。'));
      worker.onerror = () => finish(new Error('大型照片處理失敗，請先匯出較小的 JPEG。'));
      timer = setTimeout(() => finish(new Error('大型照片處理逾時，已停止處理；請先縮小照片。')), 20000);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) return cancel();
      worker.postMessage({ blob, width: size.width, height: size.height });
    } catch { finish(new Error('瀏覽器不支援安全的大型照片處理，請先匯出較小的 JPEG。')); }
  });
}
if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope) {
  globalThis.onmessage = async ({ data }) => {
    try {
      if (!(data.blob instanceof Blob) || data.blob.size > 25 * MiB) throw Error('invalid');
      const info = inspectPhoto(new Uint8Array(await data.blob.arrayBuffer()));
      largePhotoPlan(info, data);
      if (![2048, 2560].includes(Math.max(data.width, data.height)) || data.width < 1 || data.height < 1) throw Error('size');
      const bitmap = await createImageBitmap(data.blob, { imageOrientation: 'from-image', colorSpaceConversion: 'default', resizeWidth: data.width, resizeHeight: data.height, resizeQuality: 'high' });
      if (bitmap.width !== data.width || bitmap.height !== data.height) { bitmap.close(); throw Error('resize'); }
      globalThis.postMessage({ bitmap }, [bitmap]);
    } catch { globalThis.postMessage({ failed: true }); }
  };
}

// Keep the verified SDR primary codestream of an MPO/gain-map JPEG. This is
// byte extraction, not HDR tone mapping: no gain is applied, no pixels allocated,
// and ICC/EXIF remain intact for the existing color/orientation verification.
export function extractSdrPrimary(bytes, info = inspectPhoto(bytes)) {
  if (!info.hdr || info.mime !== 'image/jpeg') return null;
  if (info.unknownColor || !classifyICC(info.iccProfile)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kept = [bytes.subarray(0, 2)]; let at = 2, mpf = null, scan = false, end = null, markers = 0, explicitSdr = false, isoPrimary = false, isoAuxiliary = false;
  while (at < bytes.length) {
    if (scan) {
      while (at < bytes.length && bytes[at] !== 255) at++;
      if (at + 1 >= bytes.length) break;
      if (bytes[at + 1] === 0 || bytes[at + 1] >= 0xd0 && bytes[at + 1] <= 0xd7) { at += 2; continue; }
    }
    // Stuffed entropy bytes / restart markers are not metadata segments.
    if (++markers > 20000) return null;
    const start = at;
    if (bytes[at++] !== 255) return null;
    while (bytes[at] === 255) at++;
    const code = bytes[at++];
    if (code === 0xd9) { end = at; break; }
    if (code === 0xd8 || code === 0 || code >= 0xd0 && code <= 0xd7 || at + 2 > bytes.length) return null;
    const length = view.getUint16(at), payload = at + 2, next = at + length;
    if (length < 2 || next > bytes.length) return null;
    if (!scan) {
      const isMpf = code === 0xe2 && text(bytes, payload, 4) === 'MPF\0';
      if (isMpf) { if (mpf) return null; mpf = {start: payload + 4, end: next}; }
      const isIso = code === 0xe2 && isIsoGainMap(bytes.subarray(payload, next));
      if (isIso) {
        if (isoPrimary || !isoSdrMetadata(bytes.subarray(payload, next), true)) return null;
        isoPrimary = true;
      }
      if (code === 0xe1 && xmpKind(bytes.subarray(payload, next)) === 'hdr') {
        const xml = new TextDecoder().decode(bytes.subarray(payload, next));
        if (/BaseRenditionIsHDR(?:\s*=\s*["']|\s*>\s*)(?:True|1)(?:["']|\s*<)/i.test(xml)) return null;
        explicitSdr ||= /BaseRenditionIsHDR\s*=\s*["'](?:False|0)["']/i.test(xml)
          || xml.includes('urn:com:apple:photo:2020:aux:hdrgainmap');
      }
      const remove = isMpf || isIso || code === 0xe1 && xmpKind(bytes.subarray(payload, next)) === 'hdr'
        || code === 0xe2 && text(bytes, payload, Math.min(12, length - 2)).includes('HDR');
      if (!remove) kept.push(bytes.subarray(start, next));
      if (code === 0xda) { scan = true; kept.push(bytes.subarray(next)); }
    } else if (code >= 0xe0 && code <= 0xef) return null; // unusual post-scan metadata: fail closed
    at = next;
  }
  if (!mpf || !scan || !end) return null;
  try {
    const t = bytes.subarray(mpf.start, mpf.end), d = new DataView(t.buffer, t.byteOffset, t.byteLength);
    const little = text(t, 0, 2) === 'II';
    if (!little && text(t, 0, 2) !== 'MM' || d.getUint16(2, little) !== 42) return null;
    const offset = d.getUint32(4, little), count = d.getUint16(offset, little);
    if (count > 64 || offset < 8 || offset + 2 + count * 12 + 4 > t.length) return null;
    let images, entries, size;
    for (let i = 0; i < count; i++) {
      const p = offset + 2 + i * 12, tag = d.getUint16(p, little);
      if (tag === 0xb001) { if (images != null || d.getUint16(p + 2, little) !== 4 || d.getUint32(p + 4, little) !== 1) return null; images = d.getUint32(p + 8, little); }
      if (tag === 0xb002) { if (entries != null || d.getUint16(p + 2, little) !== 7) return null; size = d.getUint32(p + 4, little); entries = d.getUint32(p + 8, little); }
    }
    if (!Number.isInteger(images) || images < 2 || images > 16 || size !== images * 16 || entries < offset + 2 + count * 12 + 4 || entries + size > t.length) return null;
    let previousEnd = end;
    for (let i = 0; i < images; i++) {
      const p = entries + i * 16, attr = d.getUint32(p, little), size = d.getUint32(p + 4, little), off = d.getUint32(p + 8, little);
      if (i === 0) { if (off !== 0 || size !== end || (attr & 0x07000000) !== 0) return null; }
      else {
        const start = mpf.start + off, stop = start + size;
        if (!off || size < 4 || start < previousEnd || stop > bytes.length || bytes[start] !== 255 || bytes[start + 1] !== 216 || bytes[stop - 2] !== 255 || bytes[stop - 1] !== 217) return null;
        // Apple/Ultra HDR writers may put the gain-map declaration on the
        // auxiliary JPEG. Inspect bounded headers only; never decode its pixels.
        let cursor = start + 2, segments = 0;
        while (cursor + 4 <= stop && ++segments <= 4096) {
          if (bytes[cursor++] !== 255) return null;
          while (bytes[cursor] === 255) cursor++;
          const marker = bytes[cursor++]; if (marker === 0xda || marker === 0xd9) break;
          if (cursor + 2 > stop) return null;
          const length = view.getUint16(cursor), payload = cursor + 2, next = cursor + length;
          if (length < 2 || next > stop) return null;
          if (marker === 0xe2 && isIsoGainMap(bytes.subarray(payload, next))) {
            if (isoAuxiliary || !isoPrimary || images !== 2 || !isoSdrMetadata(bytes.subarray(payload, next), false)) return null;
            isoAuxiliary = true; explicitSdr = true;
          }
          if (marker === 0xe1 && xmpKind(bytes.subarray(payload, next)) === 'hdr') {
            const xml = new TextDecoder().decode(bytes.subarray(payload, next));
            if (/BaseRenditionIsHDR(?:\s*=\s*["']|\s*>\s*)(?:True|1)(?:["']|\s*<)/i.test(xml)) return null;
            explicitSdr ||= /BaseRenditionIsHDR\s*=\s*["'](?:False|0)["']/i.test(xml)
              || xml.includes('urn:com:apple:photo:2020:aux:hdrgainmap');
          }
          cursor = next;
        }
        if (segments > 4096) return null;
        previousEnd = stop;
      }
    }
    if (previousEnd !== bytes.length || !explicitSdr || isoPrimary !== isoAuxiliary) return null;
  } catch { return null; }
  // The final kept range included entropy and trailing images; truncate at the first EOI.
  kept[kept.length - 1] = kept.at(-1).subarray(0, end - (bytes.length - kept.at(-1).length));
  const result = new Uint8Array(kept.reduce((n, b) => n + b.length, 0)); let offset = 0;
  for (const part of kept) { result.set(part, offset); offset += part.length; }
  const checked = inspectPhoto(result);
  if (checked.hdr || checked.unknownColor || classifyICC(checked.iccProfile) !== classifyICC(info.iccProfile)
      || checked.width !== info.width || checked.height !== info.height || checked.orientation !== info.orientation) return null;
  return result;
}

export async function preparePhoto(file, { limits, longEdge = 2560, quality = .90, signal } = {}, platform = {}) {
  const decode = platform.decode || browserDecode, encode = platform.encode || browserEncode;
  checkAbort(signal);
  if (!(file instanceof Blob) || !file.size) fail('照片檔案無法讀取，請重新選擇。');
  if (file.size > 25 * MiB) fail('選取照片超過前端安全上限 25 MiB，請先縮小照片。');
  if (![2048, 2560].includes(longEdge) || ![.85, .90].includes(quality)) fail('照片準備設定不受支援。');
  if (!limits || !Number.isSafeInteger(limits.bytes) || limits.bytes < 1) fail('無法確認上傳服務限制。');
  const bytes = new Uint8Array(await photoWait(file.arrayBuffer(), signal));
  let info = inspectPhoto(bytes);
  const primary = extractSdrPrimary(bytes, info);
  if (primary) info = inspectPhoto(primary);
  if (info.hdr) fail('此照片包含 HDR／Gain Map、16-bit 或多影像資料，尚未驗證安全的 SDR 轉換；請匯出 SDR sRGB JPEG。');
  const sourceColorSpace = await colorDescription(info, signal);
  const large = info.width * info.height > 16_000_000;
  if (Math.max(info.width, info.height) > 16000) fail('照片解析度超過裝置安全上限，請先縮小或重新匯出。');
  if (info.orientation !== 1 && !await (platform.orientation || browserOrientation)(info.orientation, signal)) fail('此瀏覽器無法確認照片方向，請先正向匯出 JPEG。');
  checkAbort(signal);
  const oriented = info.orientation >= 5 ? { width: info.height, height: info.width } : info;
  const target = fitPhoto(oriented.width, oriented.height, longEdge);
  if (target.width * target.height > (limits.pixels || 40_000_000)) fail('輸出解析度超過服務限制。');
  if (large) largePhotoPlan(info, target);
  let colorVerified = false;
  if (large && info.colorSensitive) {
    colorVerified = Boolean(sourceColorSpace) && await (platform.colorProfile || browserColorProfile)(info, signal);
    if (!colorVerified) fail('大型照片的 ICC／瀏覽器色彩轉換尚未驗證，請先匯出 sRGB JPEG。');
  }
  const source = new Blob([primary || file], { type: info.mime });
  let bitmap = large ? await (platform.largeDecode || largeDecode)(source, target, signal) : await decode(source, signal), output = source, reencoded = false;
  try {
    checkAbort(signal);
    if (bitmap.width !== (large ? target.width : oriented.width) || bitmap.height !== (large ? target.height : oriented.height)) fail('解碼方向或尺寸與照片資料不一致，請重新匯出。');
    if (info.colorSensitive && !colorVerified) {
      colorVerified = Boolean(sourceColorSpace) && await (platform.colorProfile || browserColorProfile)(info, signal);
      if (!colorVerified) fail('此照片的 ICC 或瀏覽器 sRGB 轉換無法驗證，請匯出 sRGB JPEG；不會忽略色彩檢查。');
    }
    if (target.width !== oriented.width || target.height !== oriented.height || file.size > limits.bytes || info.orientation !== 1 || sourceColorSpace === 'display-p3') {
      checkAbort(signal);
      output = await encode(bitmap, target, info.mime, quality, signal); reencoded = true;
      if (!(output instanceof Blob) || !output.size) fail('瀏覽器未能輸出照片，請手動匯出較小圖片。');
    }
  } finally { bitmap.close(); bitmap = null; }
  checkAbort(signal);
  if (output.size > limits.bytes) fail(`準備後照片仍超過 ${Number((limits.bytes / MiB).toFixed(2))} MiB，請手動縮小；未連續重壓縮。`);
  if (reencoded) {
    const result = inspectPhoto(new Uint8Array(await photoWait(output.arrayBuffer(), signal)));
    if (result.mime !== info.mime || output.type !== info.mime || result.orientation !== 1 || result.width !== target.width || result.height !== target.height) fail('輸出格式、方向或尺寸驗證失敗，請重新匯出。');
    if (result.hdr || result.unknownColor || result.colorSensitive && await colorDescription(result, signal) !== 'srgb') fail('輸出照片未能驗證為 SDR sRGB，已停止上傳。');
    const verification = await decode(output, signal);
    try { if (verification.width !== target.width || verification.height !== target.height) fail('輸出照片無法正確解碼。'); }
    finally { verification.close(); }
  }
  checkAbort(signal);
  return { blob: output, width: reencoded ? target.width : oriented.width, height: reencoded ? target.height : oriented.height,
    mimeType: info.mime, inputBytes: file.size, outputBytes: output.size, reencoded, orientation: info.orientation, longEdge, quality,
    hdrHandling: primary ? 'verified-sdr-primary' : 'none', sourceColorSpace: sourceColorSpace || 'srgb', outputColorSpace: 'srgb', colorConverted: sourceColorSpace === 'display-p3' };
}

export function sendPhoto(blob, { token, signal, onStage = () => {}, onResponse = () => {}, xhrFactory = () => new XMLHttpRequest() } = {}) {
  return new Promise((resolve, reject) => {
    checkAbort(signal);
    const xhr = xhrFactory(); let settled = false;
    const done = (fn, value) => { if (settled) return; settled = true; signal?.removeEventListener('abort', cancel); fn(value); };
    const cancel = () => { done(reject, abortError()); xhr.abort(); };
    const stage = (...args) => { if (!settled && !signal?.aborted) onStage(...args); };
    xhr.open('POST', '/api/uploads', true); xhr.timeout = 120000;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    if (token !== undefined) xhr.setRequestHeader('X-Local-Token', token);
    xhr.upload.onprogress = event => stage('uploading', event.lengthComputable && event.total > 0 ? { loaded: event.loaded, total: event.total } : null);
    xhr.upload.onload = () => stage('saving');
    xhr.onload = () => {
      if (settled || signal?.aborted) return;
      stage('saving');
      let data;
      try { data = JSON.parse(xhr.responseText); }
      catch { const error = new Error('服務回應無法確認，請查詢自己的最近照片。'); error.status = xhr.status; done(reject, error); return; }
      if (xhr.status < 200 || xhr.status >= 300) {
        const error = new Error(typeof data?.error === 'string' ? data.error : '照片上傳失敗。');
        error.status = xhr.status; error.code = data?.code || (typeof data?.error === 'string' ? data.error : data?.error?.code);
        if (xhr.status === 429 && error.code === 'challenge-required') error.siteKey = data.error?.siteKey;
        done(reject, error);
      } else {
        onResponse(data, { ok: true, json: /^application\/json(?:\s*;|$)/i.test(xhr.getResponseHeader?.('Content-Type') || '') });
        done(resolve, data);
      }
    };
    xhr.onerror = xhr.ontimeout = () => done(reject, new Error('上傳結果尚未確認，請查詢自己的最近照片，不會自動重送。'));
    xhr.onabort = () => done(reject, abortError());
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) { cancel(); return; }
    stage('uploading', null);
    if (!settled) { try { xhr.send(blob); } catch (error) { done(reject, error); } }
  });
}
