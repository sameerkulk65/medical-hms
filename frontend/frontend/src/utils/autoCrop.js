// Automatic document crop for photos taken with the camera.
//
// detectDocumentBox() works on a small RGBA pixel array and returns the box
// { x0, y0, x1, y1 } (fractions of the image, 0..1) around the page, or null when no
// clear page is found. Two methods are used:
//   1. Plain background: when the outer edge of the photo is one even colour (a desk,
//      a table), the page is everything that clearly differs from that colour.
//   2. Cluttered background (wall, window, curtains): the bright areas are separated
//      from the dark ones, split apart, and the biggest bright block is the page.
// autoCropCanvas() applies the box to a canvas; without a clear page it trims a small edge.

const MAX_SIDE = 240;

function luminanceOf(data, count) {
  const lum = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    lum[i] = Math.round(0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]);
  }
  return lum;
}

function boxBlur3(lum, w, h) {
  const out = new Uint8Array(lum.length);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let sum = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const yy = y + dy;
          const xx = x + dx;
          if (yy >= 0 && yy < h && xx >= 0 && xx < w) {
            sum += lum[yy * w + xx];
            n += 1;
          }
        }
      }
      out[y * w + x] = Math.round(sum / n);
    }
  }
  return out;
}

function otsu(lum) {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < lum.length; i += 1) hist[lum[i]] += 1;
  const total = lum.length;
  let sumAll = 0;
  for (let t = 0; t < 256; t += 1) sumAll += t * hist[t];
  let wB = 0;
  let sumB = 0;
  let best = 0;
  let threshold = 128;
  for (let t = 0; t < 256; t += 1) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const between = wB * wF * (sumB / wB - (sumAll - sumB) / wF) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

function erode3(mask, w, h) {
  const out = new Uint8Array(mask.length);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      let keep = 1;
      for (let dy = -1; dy <= 1 && keep; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!mask[(y + dy) * w + x + dx]) {
            keep = 0;
            break;
          }
        }
      }
      out[y * w + x] = keep;
    }
  }
  return out;
}

// Largest 4-connected block of 1s. Returns its pixel list.
function largestComponent(mask, w, h) {
  const seen = new Uint8Array(mask.length);
  let best = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    const stack = [start];
    const pixels = [];
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop();
      pixels.push(p);
      const x = p % w;
      const y = (p - x) / w;
      if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
      if (x < w - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
      if (y > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; stack.push(p - w); }
      if (y < h - 1 && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; stack.push(p + w); }
    }
    if (pixels.length > best.length) best = pixels;
  }
  return best;
}

// Box from per-row / per-column counts, ignoring thin noise at the edges.
function boxFromCounts(rowCount, colCount, w, h, rowMin, colMin) {
  const top = rowCount.findIndex(c => c > rowMin);
  const bottom = h - 1 - [...rowCount].reverse().findIndex(c => c > rowMin);
  const left = colCount.findIndex(c => c > colMin);
  const right = w - 1 - [...colCount].reverse().findIndex(c => c > colMin);
  if (top < 0 || left < 0 || bottom <= top || right <= left) return null;
  return { left, right, top, bottom };
}

function plainBackgroundMethod(data, w, h) {
  const ringX = Math.max(1, Math.round(w * 0.06));
  const ringY = Math.max(1, Math.round(h * 0.06));
  const samples = [[], [], []];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (x < ringX || x >= w - ringX || y < ringY || y >= h - ringY) {
        const i = (y * w + x) * 4;
        samples[0].push(data[i]);
        samples[1].push(data[i + 1]);
        samples[2].push(data[i + 2]);
      }
    }
  }
  const median = list => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
  const bg = samples.map(median);

  const rowCount = new Array(h).fill(0);
  const colCount = new Array(w).fill(0);
  let marked = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const diff = Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
      if (diff > 90) {
        rowCount[y] += 1;
        colCount[x] += 1;
        marked += 1;
      }
    }
  }

  const box = boxFromCounts(rowCount, colCount, w, h, w * 0.08, h * 0.08);
  if (!box) return null;
  const boxArea = (box.right - box.left + 1) * (box.bottom - box.top + 1);
  const coverage = boxArea / (w * h);
  const solid = marked / boxArea;
  if (coverage < 0.12 || coverage > 0.97 || solid < 0.55) return null;
  return box;
}

function brightBlockMethod(data, w, h) {
  const lum = boxBlur3(luminanceOf(data, w * h), w, h);
  const threshold = otsu(lum);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i += 1) mask[i] = lum[i] > threshold ? 1 : 0;

  const pixels = largestComponent(erode3(mask, w, h), w, h);
  if (pixels.length < w * h * 0.08) return null;

  const rowCount = new Array(h).fill(0);
  const colCount = new Array(w).fill(0);
  for (const p of pixels) {
    const x = p % w;
    colCount[x] += 1;
    rowCount[(p - x) / w] += 1;
  }

  // Keep only rows/columns that are mostly page, so thin bright bits touching the page
  // (curtain highlights, window frames) do not stretch the box.
  const rough = boxFromCounts(rowCount, colCount, w, h, 0, 0);
  if (!rough) return null;
  const roughH = rough.bottom - rough.top + 1;
  const roughW = rough.right - rough.left + 1;
  const box = boxFromCounts(rowCount, colCount, w, h, roughW * 0.6, roughH * 0.6);
  if (!box) return null;

  const coverage = ((box.right - box.left + 1) * (box.bottom - box.top + 1)) / (w * h);
  if (coverage < 0.1 || coverage > 0.97) return null;
  return box;
}

export function detectDocumentBox(data, w, h) {
  // Is the photo's outer edge an even colour? Then the plain-background method is reliable.
  const lum = luminanceOf(data, w * h);
  const ring = [];
  const ringX = Math.max(1, Math.round(w * 0.06));
  const ringY = Math.max(1, Math.round(h * 0.06));
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (x < ringX || x >= w - ringX || y < ringY || y >= h - ringY) ring.push(lum[y * w + x]);
    }
  }
  const mean = ring.reduce((a, b) => a + b, 0) / ring.length;
  const spread = Math.sqrt(ring.reduce((a, b) => a + (b - mean) ** 2, 0) / ring.length);

  const order = spread < 30 ? [plainBackgroundMethod, brightBlockMethod] : [brightBlockMethod, plainBackgroundMethod];
  for (const method of order) {
    const box = method(data, w, h);
    if (box) {
      const padX = w * 0.015;
      const padY = h * 0.015;
      return {
        x0: Math.max(0, box.left - padX) / w,
        y0: Math.max(0, box.top - padY) / h,
        x1: Math.min(w, box.right + 1 + padX) / w,
        y1: Math.min(h, box.bottom + 1 + padY) / h
      };
    }
  }
  return null;
}

// Best guess of the page as fractions of the photo; a small edge trim when nothing is found.
// The staff can then adjust it by hand in the crop frame.
export function suggestCropBox(source) {
  const W = source.width;
  const H = source.height;
  const scale = Math.min(1, MAX_SIDE / Math.max(W, H));
  const sw = Math.max(1, Math.round(W * scale));
  const sh = Math.max(1, Math.round(H * scale));
  const small = document.createElement('canvas');
  small.width = sw;
  small.height = sh;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(source, 0, 0, sw, sh);
  return detectDocumentBox(sctx.getImageData(0, 0, sw, sh).data, sw, sh) || { x0: 0.04, y0: 0.04, x1: 0.96, y1: 0.96 };
}

// Cuts the box (fractions) out of an image or canvas and returns a canvas.
export function cropToCanvas(source, width, height, box) {
  const cx = Math.round(box.x0 * width);
  const cy = Math.round(box.y0 * height);
  const cw = Math.max(1, Math.round((box.x1 - box.x0) * width));
  const ch = Math.max(1, Math.round((box.y1 - box.y0) * height));
  const out = document.createElement('canvas');
  out.width = cw;
  out.height = ch;
  out.getContext('2d').drawImage(source, cx, cy, cw, ch, 0, 0, cw, ch);
  return out;
}

export function autoCropCanvas(source) {
  return cropToCanvas(source, source.width, source.height, suggestCropBox(source));
}
