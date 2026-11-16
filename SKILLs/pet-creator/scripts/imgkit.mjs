// Image intake toolkit for image-based pets: general PNG decoding, background
// removal, alpha trimming, rescaling and whole-body affine transforms.
// Pure Node.js (node:zlib only) — no packages, subprocess or network.
import { inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_SIDE = 4096;

// ---------------------------------------------------------------------------
// General PNG decoding (8/16-bit gray/rgb/alpha, palette with tRNS; no interlace)
// ---------------------------------------------------------------------------

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function unfilter(raw, width, height, stride, bpp) {
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const filter = raw[row];
    for (let x = 1; x < stride; x++) {
      const at = row + x;
      const left = x > bpp ? raw[at - bpp] : 0;
      const up = y > 0 ? raw[at - stride] : 0;
      const ul = y > 0 && x > bpp ? raw[at - stride - bpp] : 0;
      if (filter === 1) raw[at] = (raw[at] + left) & 255;
      else if (filter === 2) raw[at] = (raw[at] + up) & 255;
      else if (filter === 3) raw[at] = (raw[at] + ((left + up) >> 1)) & 255;
      else if (filter === 4) raw[at] = (raw[at] + paeth(left, up, ul)) & 255;
      else if (filter !== 0) throw new Error('Unsupported PNG row filter: ' + filter);
    }
  }
}

/** Expand one row of sub-byte samples (1/2/4-bit gray or palette indices). */
function subByteSamples(raw, row, width, bitDepth) {
  const out = new Uint8Array(width);
  const perByte = 8 / bitDepth, mask = (1 << bitDepth) - 1;
  for (let x = 0; x < width; x++) {
    const byte = raw[row + (x / perByte | 0)];
    const shift = 8 - bitDepth * (x % perByte + 1);
    out[x] = (byte >> shift) & mask;
  }
  return out;
}

/** Decode an arbitrary PNG file to {width, height, rgba} (8-bit RGBA). */
export function decodePng(bytes) {
  if (!bytes.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('Not a PNG file. Please provide a PNG image (convert JPEG/WebP to PNG first).');
  }
  let width = 0, height = 0, bitDepth = 0, colorType = -1, interlace = 0;
  let palette = null, trns = null;
  const idat = [];
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) throw new Error('Truncated PNG chunk');
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, end - 4);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
      if (data[10] !== 0 || data[11] !== 0) throw new Error('Unsupported PNG compression or filter method');
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    offset = end;
  }
  if (interlace) throw new Error('Interlaced PNG is not supported — re-save the image without interlacing');
  if (!width || !height || !idat.length) throw new Error('Incomplete PNG stream');
  if (width > MAX_SIDE || height > MAX_SIDE) throw new Error(`Image too large (${width}×${height}); max ${MAX_SIDE}×${MAX_SIDE}`);
  if (width < 8 || height < 8) throw new Error('Image too small (min 8×8)');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error('Unsupported PNG color type: ' + colorType);
  const lowDepth = colorType === 3 ? [1, 2, 4, 8] : colorType === 0 ? [1, 2, 4, 8, 16] : bitDepth === 8 || bitDepth === 16 ? [bitDepth] : [];
  if (!lowDepth.includes(bitDepth)) throw new Error(`Unsupported bit depth ${bitDepth} for color type ${colorType}`);
  if (colorType === 3 && !palette) throw new Error('Palette PNG without PLTE chunk');
  const sampleBytes = bitDepth === 16 ? 2 : 1;
  const stride = (colorType === 3 || bitDepth < 8 ? Math.ceil(width * channels * bitDepth / 8) : width * channels * sampleBytes) + 1;
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: stride * height });
  if (raw.length !== stride * height) throw new Error('Unexpected PNG data length');
  unfilter(raw, width, height, stride, Math.max(1, (channels * bitDepth) / 8 | 0));
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride + 1;
    let grayRow = null;
    if (bitDepth < 8) grayRow = subByteSamples(raw, rowStart, width, bitDepth);
    const maxIndex = bitDepth < 8 ? (1 << bitDepth) - 1 : 0;
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (colorType === 3) {
        const idx = grayRow ? grayRow[x] : raw[rowStart + x];
        const p = idx * 3;
        rgba[at] = palette[p]; rgba[at + 1] = palette[p + 1]; rgba[at + 2] = palette[p + 2];
        rgba[at + 3] = trns && idx < trns.length ? trns[idx] : 255;
      } else if (colorType === 0) {
        let v = bitDepth < 8 ? Math.round(grayRow[x] * 255 / maxIndex) : raw[rowStart + x * sampleBytes];
        rgba[at] = rgba[at + 1] = rgba[at + 2] = v; rgba[at + 3] = 255;
      } else if (colorType === 2) {
        for (let k = 0; k < 3; k++) rgba[at + k] = raw[rowStart + (x * 3 + k) * sampleBytes];
        rgba[at + 3] = 255;
      } else if (colorType === 4) {
        const v = raw[rowStart + x * 2 * sampleBytes];
        rgba[at] = rgba[at + 1] = rgba[at + 2] = v; rgba[at + 3] = raw[rowStart + (x * 2 + 1) * sampleBytes];
      } else {
        for (let k = 0; k < 4; k++) rgba[at + k] = raw[rowStart + (x * 4 + k) * sampleBytes];
      }
      if (!rgba[at + 3]) rgba[at] = rgba[at + 1] = rgba[at + 2] = 0;
    }
  }
  return { width, height, rgba };
}

// ---------------------------------------------------------------------------
// Background removal & trimming
// ---------------------------------------------------------------------------

function colorDistance2(r, g, b, s) {
  const dr = r - s[0], dg = g - s[1], db = b - s[2];
  return dr * dr + dg * dg + db * db;
}

/**
 * Remove a flat background. mode 'none' keeps pixels as-is; '#rrggbb' keys that
 * color everywhere; 'auto' flood-fills from the image border using seed colors
 * sampled at corners/edge midpoints. Returns {removed, mode, seeds}.
 */
export function removeBackground(img, { bg = 'auto', tolerance = 40 } = {}) {
  const { width, height, rgba } = img;
  if (bg === 'none') return { removed: 0, mode: 'none', seeds: [] };
  const tol2 = Math.max(1, tolerance) ** 2;
  const seeds = [];
  if (typeof bg === 'string' && bg.startsWith('#')) {
    const hex = bg.slice(1);
    if (!/^[0-9a-f]{6}$/i.test(hex)) throw new Error('bg must be "#RRGGBB", "auto" or "none"');
    seeds.push([parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)]);
  } else {
    const border = [];
    for (let x = 0; x < width; x += Math.max(1, (width / 24) | 0)) { border.push([x, 0]); border.push([x, height - 1]); }
    for (let y = 0; y < height; y += Math.max(1, (height / 24) | 0)) { border.push([0, y]); border.push([width - 1, y]); }
    let clear = 0;
    for (const [x, y] of border) if (rgba[(y * width + x) * 4 + 3] < 16) clear++;
    if (clear > border.length / 2) return { removed: 0, mode: 'already-transparent', seeds: [] };
    for (const [x, y] of border) {
      const at = (y * width + x) * 4;
      if (rgba[at + 3] < 16) continue;
      const c = [rgba[at], rgba[at + 1], rgba[at + 2]];
      if (!seeds.some(s => colorDistance2(c[0], c[1], c[2], s) <= tol2)) seeds.push(c);
    }
    if (!seeds.length) throw new Error('No background seed color found on the image border');
  }
  const isBg = at => rgba[at + 3] > 0 && seeds.some(s => colorDistance2(rgba[at], rgba[at + 1], rgba[at + 2], s) <= tol2);
  const queue = [];
  const visited = new Uint8Array(width * height);
  const push = (x, y) => {
    const i = y * width + x;
    if (visited[i]) return;
    visited[i] = 1;
    if (isBg(i * 4)) queue.push(i);
  };
  for (let x = 0; x < width; x++) { push(x, 0); push(x, height - 1); }
  for (let y = 0; y < height; y++) { push(0, y); push(width - 1, y); }
  let removed = 0;
  while (queue.length) {
    const i = queue.pop();
    const at = i * 4;
    if (!rgba[at + 3]) continue;
    rgba[at] = rgba[at + 1] = rgba[at + 2] = rgba[at + 3] = 0;
    removed++;
    const x = i % width, y = (i / width) | 0;
    if (x > 0) push(x - 1, y);
    if (x < width - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < height - 1) push(x, y + 1);
  }
  return { removed, mode: typeof bg === 'string' && bg.startsWith('#') ? 'keyed' : 'auto', seeds };
}

/**
 * Clean the antialiased background fringe left around the cutout: clear
 * semi-transparent pixels plus opaque pixels next to transparency whose color
 * still matches a background seed. Returns the number of cleared pixels.
 */
export function defringe(img, seeds, tolerance = 40) {
  if (!seeds.length) return 0;
  const { width, height, rgba } = img;
  const tol2 = (tolerance * 1.6) ** 2;
  const nearBg = at => seeds.some(s => colorDistance2(rgba[at], rgba[at + 1], rgba[at + 2], s) <= tol2);
  const opaque = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    return rgba[(y * width + x) * 4 + 3] > 0;
  };
  let cleared = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const a = rgba[at + 3];
      if (!a) continue;
      const touchesHole = !opaque(x - 1, y) || !opaque(x + 1, y) || !opaque(x, y - 1) || !opaque(x, y + 1);
      if (a < 250 || (touchesHole && nearBg(at))) {
        rgba[at] = rgba[at + 1] = rgba[at + 2] = rgba[at + 3] = 0;
        cleared++;
      }
    }
  }
  return cleared;
}

/** Crop to the bounding box of visible pixels (alpha above threshold). */
export function trimAlpha(img, threshold = 8) {
  const { width, height, rgba } = img;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (rgba[(y * width + x) * 4 + 3] > threshold) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) throw new Error('No visible pixels left after background removal — check the bg/tolerance settings or provide a cleaner cutout');
  const w = maxX - minX + 1, h = maxY - minY + 1;
  if (w < 12 || h < 12) throw new Error(`Foreground too small after cutout (${w}×${h}); the image needs a clearly larger subject`);
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) rgba.copy(out, y * w * 4, ((minY + y) * width + minX) * 4, ((minY + y) * width + minX + w) * 4);
  return { width: w, height: h, rgba: out };
}

// ---------------------------------------------------------------------------
// Rescaling (nearest for pixel art, premultiplied bilinear for everything else)
// ---------------------------------------------------------------------------

export function rescale(img, targetW, targetH, mode = 'bilinear') {
  const { width, height, rgba } = img;
  const out = Buffer.alloc(targetW * targetH * 4);
  for (let y = 0; y < targetH; y++) {
    for (let x = 0; x < targetW; x++) {
      const dst = (y * targetW + x) * 4;
      if (mode === 'nearest') {
        const sx = Math.min(width - 1, Math.round((x + 0.5) * width / targetW - 0.5));
        const sy = Math.min(height - 1, Math.round((y + 0.5) * height / targetH - 0.5));
        rgba.copy(out, dst, (sy * width + sx) * 4, (sy * width + sx) * 4 + 4);
        continue;
      }
      const fx = (x + 0.5) * width / targetW - 0.5, fy = (y + 0.5) * height / targetH - 0.5;
      const x0 = Math.max(0, Math.floor(fx)), y0 = Math.max(0, Math.floor(fy));
      const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
      const wx = Math.min(1, Math.max(0, fx - x0)), wy = Math.min(1, Math.max(0, fy - y0));
      let r = 0, g = 0, b = 0, a = 0;
      for (const [px, py, weight] of [[x0, y0, (1 - wx) * (1 - wy)], [x1, y0, wx * (1 - wy)], [x0, y1, (1 - wx) * wy], [x1, y1, wx * wy]]) {
        const at = (py * width + px) * 4, sa = rgba[at + 3] * weight;
        r += rgba[at] * sa; g += rgba[at + 1] * sa; b += rgba[at + 2] * sa; a += sa;
      }
      if (a < 1) { out[dst] = out[dst + 1] = out[dst + 2] = out[dst + 3] = 0; continue; }
      out[dst] = Math.round(r / a); out[dst + 1] = Math.round(g / a);
      out[dst + 2] = Math.round(b / a); out[dst + 3] = Math.round(a);
    }
  }
  return { width: targetW, height: targetH, rgba: out };
}

/** Fit an image inside a maxW×maxH box, keeping the aspect ratio. */
export function fitInto(img, maxW, maxH, mode = 'bilinear') {
  const scale = Math.min(maxW / img.width, maxH / img.height);
  const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
  return { ...rescale(img, w, h, mode), sourceScale: scale };
}

// ---------------------------------------------------------------------------
// Affine transform (mirror / scale / rotate about a pivot) with exact bbox
// ---------------------------------------------------------------------------

/**
 * Apply mirror + scale + rotation (degrees, clockwise on screen) about the
 * pivot to a copy of the image. The output canvas is sized to the transformed
 * bounding box, and the pivot's new position is returned for bottom anchoring.
 */
export function transform(img, { mirror = false, sx = 1, sy = 1, rotDeg = 0, pivotX = null, pivotY = null } = {}) {
  const { width, height, rgba } = img;
  const px = pivotX ?? width / 2, py = pivotY ?? height - 2;
  const th = rotDeg * Math.PI / 180, cos = Math.cos(th), sin = Math.sin(th);
  // Forward map (mirror about the image centre first, then scale+rotate about pivot).
  const map = (x, y) => {
    const mx = mirror ? width - 1 - x : x;
    const ax = px + (mx - px) * sx, ay = py + (y - py) * sy;
    return [px + (ax - px) * cos - (ay - py) * sin, py + (ax - px) * sin + (ay - py) * cos];
  };
  const corners = [map(0, 0), map(width - 1, 0), map(0, height - 1), map(width - 1, height - 1)];
  const minX = Math.min(...corners.map(c => c[0])), maxX = Math.max(...corners.map(c => c[0]));
  const minY = Math.min(...corners.map(c => c[1])), maxY = Math.max(...corners.map(c => c[1]));
  const outW = Math.ceil(maxX - minX) + 1, outH = Math.ceil(maxY - minY) + 1;
  const [pivotX2, pivotY2] = map(px, py);
  const out = Buffer.alloc(outW * outH * 4);
  // Inverse map: dest -> source (undo rotation and scale about the pivot, then mirror).
  const inv = (x, y) => {
    const rx = x + minX - pivotX2, ry = y + minY - pivotY2;
    const axRel = rx * cos + ry * sin, ayRel = -rx * sin + ry * cos;
    let mx = px + axRel / sx, my = py + ayRel / sy;
    if (mirror) mx = width - 1 - mx;
    return [mx, my];
  };
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const [fx, fy] = inv(x, y);
      if (fx < -0.5 || fy < -0.5 || fx > width - 0.5 || fy > height - 0.5) continue;
      const x0 = Math.max(0, Math.floor(fx)), y0 = Math.max(0, Math.floor(fy));
      const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
      const wx = Math.min(1, Math.max(0, fx - x0)), wy = Math.min(1, Math.max(0, fy - y0));
      const dst = (y * outW + x) * 4;
      let r = 0, g = 0, b = 0, a = 0;
      for (const [qx, qy, weight] of [[x0, y0, (1 - wx) * (1 - wy)], [x1, y0, wx * (1 - wy)], [x0, y1, (1 - wx) * wy], [x1, y1, wx * wy]]) {
        const at = (qy * width + qx) * 4, sa = rgba[at + 3] * weight;
        r += rgba[at] * sa; g += rgba[at + 1] * sa; b += rgba[at + 2] * sa; a += sa;
      }
      if (a < 1) continue;
      out[dst] = Math.round(r / a); out[dst + 1] = Math.round(g / a);
      out[dst + 2] = Math.round(b / a); out[dst + 3] = Math.round(a);
    }
  }
  return { width: outW, height: outH, rgba: out, pivot: [pivotX2 - minX, pivotY2 - minY] };
}

// ---------------------------------------------------------------------------
// Compositing helpers
// ---------------------------------------------------------------------------

/** Source-over paste with clipping. */
export function paste(dst, src, ox, oy) {
  const x0 = Math.max(0, ox), y0 = Math.max(0, oy);
  const x1 = Math.min(dst.width, ox + src.width), y1 = Math.min(dst.height, oy + src.height);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const s = ((y - oy) * src.width + (x - ox)) * 4, d = (y * dst.width + x) * 4;
      const sa = src.rgba[s + 3];
      if (!sa) continue;
      const da = dst.rgba[d + 3];
      if (sa === 255 || !da) {
        dst.rgba[d] = src.rgba[s]; dst.rgba[d + 1] = src.rgba[s + 1];
        dst.rgba[d + 2] = src.rgba[s + 2]; dst.rgba[d + 3] = 255;
      } else {
        const wa = sa + da * (255 - sa) / 255;
        for (let k = 0; k < 3; k++) dst.rgba[d + k] = Math.round((src.rgba[s + k] * sa + dst.rgba[d + k] * da * (255 - sa) / 255) / wa);
        dst.rgba[d + 3] = Math.round(wa);
      }
    }
  }
}

/** Soft black ellipse shadow (source-over). */
export function softShadow(dst, cx, cy, rx, ry, maxAlpha = 56) {
  const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(dst.width - 1, Math.ceil(cx + rx));
  const y0 = Math.max(0, Math.floor(cy - ry)), y1 = Math.min(dst.height - 1, Math.ceil(cy + ry));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      const d2 = dx * dx + dy * dy;
      if (d2 > 1) continue;
      const a = Math.round(maxAlpha * (1 - d2));
      const at = (y * dst.width + x) * 4, da = dst.rgba[at + 3];
      const wa = a + da * (255 - a) / 255;
      for (let k = 0; k < 3; k++) dst.rgba[at + k] = Math.round(dst.rgba[at + k] * da * (255 - a) / 255 / wa);
      dst.rgba[at + 3] = Math.round(wa);
    }
  }
}

/** Multiply RGB by (1 - factor) in place; alpha untouched. */
export function darken(img, factor) {
  if (!factor) return img;
  const rgba = img.rgba;
  for (let at = 0; at < rgba.length; at += 4) {
    if (!rgba[at + 3]) continue;
    rgba[at] = Math.round(rgba[at] * (1 - factor));
    rgba[at + 1] = Math.round(rgba[at + 1] * (1 - factor));
    rgba[at + 2] = Math.round(rgba[at + 2] * (1 - factor));
  }
  return img;
}

/** True when any pixel with alpha touches the cell border (x=0/w-1, y=0/h-1). */
export function touchesBorder(cell, width, height) {
  for (let x = 0; x < width; x++) {
    if (cell[x * 4 + 3] || cell[((height - 1) * width + x) * 4 + 3]) return true;
  }
  for (let y = 0; y < height; y++) {
    if (cell[y * width * 4 + 3] || cell[(y * width + width - 1) * 4 + 3]) return true;
  }
  return false;
}
