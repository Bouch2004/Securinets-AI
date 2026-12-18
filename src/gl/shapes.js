// Shape targets for the swarm. Each shape is drawn on a canvas, then sampled into N points
// (60% inside, 40% on the edges so outlines stay crisp), normalized so the shape fits a
// 1.4 x 1 box centred on the origin. Every 8th particle is "dust" and never joins a shape.

import { EMBLEM_POINTS } from '../lib/emblem.js';

const C = 640;
const SANS = '"Bricolage Grotesque Variable", system-ui, sans-serif';
const MONO = '"JetBrains Mono Variable", ui-monospace, monospace';
export const isDust = (i) => i % 8 === 0;

function raster(draw) {
  const c = document.createElement('canvas');
  c.width = C; c.height = C;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  draw(ctx);
  return ctx.getImageData(0, 0, C, C).data;
}

function sample(data, n, { depth = 0.06, edgeShare = 0.4 } = {}) {
  const fill = [], edge = [];
  let minX = C, maxX = 0, minY = C, maxY = 0;
  const on = (x, y) => x >= 0 && y >= 0 && x < C && y < C && data[(y * C + x) * 4 + 3] > 110;
  for (let y = 0; y < C; y++) {
    for (let x = 0; x < C; x++) {
      if (!on(x, y)) continue;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      const e = !on(x + 1, y) || !on(x - 1, y) || !on(x, y + 1) || !on(x, y - 1);
      (e ? edge : fill).push(x, y);
    }
  }
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const k = 1 / Math.max(bw / 1.4, bh);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const src = (Math.random() < edgeShare && edge.length) || !fill.length ? edge : fill;
    const j = (Math.random() * (src.length / 2)) | 0;
    const x = src[j * 2] + Math.random() - 0.5, y = src[j * 2 + 1] + Math.random() - 0.5;
    out[i * 4] = (x - cx) * k;
    out[i * 4 + 1] = -(y - cy) * k;
    out[i * 4 + 2] = (Math.random() - 0.5) * depth * (src === edge ? 0.4 : 1);
    out[i * 4 + 3] = 1;
  }
  return out;
}

export function emblemShape(n) {
  const data = raster((ctx) => {
    const s = C * 0.32;
    ctx.beginPath();
    ctx.moveTo(C / 2 + EMBLEM_POINTS[0] * s, C / 2 - EMBLEM_POINTS[1] * s);
    for (let i = 2; i < EMBLEM_POINTS.length; i += 2) ctx.lineTo(C / 2 + EMBLEM_POINTS[i] * s, C / 2 - EMBLEM_POINTS[i + 1] * s);
    ctx.closePath();
    ctx.fill();
  });
  return sample(data, n, { depth: 0.09 });
}

export function lockShape(n, open = false) {
  const data = raster((ctx) => {
    const w = C * 0.46, h = C * 0.36, x = (C - w) / 2, y = C * 0.5;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, C * 0.04);
    ctx.fill();
    // keyhole
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(C / 2, y + h * 0.42, C * 0.035, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(C / 2 - C * 0.014, y + h * 0.42, C * 0.028, h * 0.3);
    ctx.globalCompositeOperation = 'source-over';
    // shackle
    ctx.lineWidth = C * 0.055;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    const r = w * 0.3;
    // open: the shackle lifts out of the body and swings away around its right leg
    const lift = open ? C * 0.09 : 0;
    ctx.save();
    if (open) {
      ctx.translate(C / 2 + r, y - lift);
      ctx.scale(-1, 1); // swing the free leg out to the right side
      ctx.translate(-(C / 2 + r), -(y - lift));
    }
    ctx.moveTo(C / 2 - r, y - (open ? lift + C * 0.03 : -4));
    ctx.lineTo(C / 2 - r, y - r * 0.6 - lift);
    ctx.arc(C / 2, y - r * 0.6 - lift, r, Math.PI, 0);
    ctx.lineTo(C / 2 + r, y + 4);
    ctx.stroke();
    ctx.restore();
  });
  return sample(data, n, { depth: 0.08, edgeShare: 0.35 });
}

export function textShape(n, text, { mono = false } = {}) {
  const data = raster((ctx) => {
    let size = C * 0.3;
    const family = mono ? MONO : SANS;
    const weight = mono ? 700 : 800;
    const lines = text.length > 14 ? wrap(text, 14) : [text];
    do {
      ctx.font = `${weight} ${size}px ${family}`;
      size -= 4;
    } while (Math.max(...lines.map((l) => ctx.measureText(l).width)) > C * 0.92 && size > 20);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lh = size * 1.05;
    lines.forEach((l, i) => ctx.fillText(l, C / 2, C / 2 + (i - (lines.length - 1) / 2) * lh));
  });
  return sample(data, n, { depth: 0.05, edgeShare: 0.3 });
}

function wrap(t, max) {
  const words = t.split(/\s+/);
  const lines = [''];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if ((cur + ' ' + w).trim().length > max && cur) lines.push(w);
    else lines[lines.length - 1] = (cur + ' ' + w).trim();
  }
  return lines.slice(0, 3);
}

// every particle a free-floating mote, spread across the whole view (absolute world space)
export function dustField(n, wW, hW) {
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = (Math.random() - 0.5) * wW * 1.15;
    out[i * 4 + 1] = (Math.random() - 0.5) * hW * 1.15;
    out[i * 4 + 2] = -1.5 - Math.random() * 3;
    out[i * 4 + 3] = 0;
  }
  return out;
}
