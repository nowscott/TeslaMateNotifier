/**
 * 行程轨迹示意图：纯 HTML + 内联 CSS 绘制（不用 <svg>，Pushplus 会过滤 SVG 图形只剩文字）。
 * 把 GPS 轨迹投影到本地平面，拟合进 320x230 的 relative 容器，用旋转的细 div 拼折线，
 * 圆点表示起终点/沿途地标，绝对定位胶囊显示地名（自动避让）。
 */
import type { TrackPoint } from './repos/drives.js';

const W = 320;
const H = 230;
const PAD = 26;
const M_PER_DEG_LAT = 111_320;

interface XY {
  x: number;
  y: number;
}

// 逐次保留离当前折线最远的点，避免等时间抽样削平转弯。
function decimate(points: XY[], limit: number) {
  const keep = [0, points.length - 1];
  while (keep.length < limit) {
    let best = 0,
      index = 0,
      at = 0;
    for (let j = 1; j < keep.length; j++) {
      const a = points[keep[j - 1]],
        b = points[keep[j]];
      const dx = b.x - a.x,
        dy = b.y - a.y;
      for (let i = keep[j - 1] + 1; i < keep[j]; i++) {
        const x = points[i].x - a.x,
          y = points[i].y - a.y;
        const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy || 1)));
        const d = (x - t * dx) ** 2 + (y - t * dy) ** 2;
        if (d > best) {
          best = d;
          index = i;
          at = j;
        }
      }
    }
    if (!index) break;
    keep.splice(at, 0, index);
  }
  return keep.map((i) => points[i]);
}

/** 经纬度 → 本地平面米（等距圆柱近似），北为上 */
function toMeters(points: TrackPoint[]): XY[] {
  const lat0 = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const cos = Math.cos((lat0 * Math.PI) / 180);
  return points.map((p) => ({
    x: p.lon * M_PER_DEG_LAT * cos,
    y: -p.lat * M_PER_DEG_LAT,
  }));
}

function niceScaleBar(metersPerPx: number): { px: number; label: string } {
  const candidates = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
  for (const m of candidates) {
    const px = m / metersPerPx;
    if (px >= 36 && px <= 110) return { px, label: m >= 1000 ? `${m / 1000} km` : `${m} m` };
  }
  return { px: Math.min(110, Math.max(36, 1000 / metersPerPx)), label: '1 km' };
}

/** 按像素弧长比例取轨迹上的点（用于放在线中途的地标圆点） */
function anchorAt(pts: XY[], frac: number): XY {
  const segs: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    segs.push(d);
    total += d;
  }
  if (total <= 0) return pts[0];
  const target = total * frac;
  let acc = 0;
  for (let i = 0; i < segs.length; i++) {
    if (acc + segs[i] >= target) {
      const t = segs[i] > 0 ? (target - acc) / segs[i] : 0;
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * t,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * t,
      };
    }
    acc += segs[i];
  }
  return pts[pts.length - 1];
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += /[\u4e00-\u9fff]/.test(ch) ? 10.5 : 6;
  return w;
}

export interface MapWaypoint {
  frac: number;
  label: string;
}

export interface RouteMapOptions {
  width?: number;
  height?: number;
  padding?: number;
  startLabel?: string;
  endLabel?: string;
  waypoints?: MapWaypoint[];
}

/**
 * 生成轨迹示意地图的 HTML 片段；轨迹点不足 2 个时返回空串。
 * 固定 320x230，max-width 100%，手机上不会撑破。
 */
export function buildRouteMapHtml(points: TrackPoint[], opts: RouteMapOptions = {}): string {
  const W_ = opts.width ?? W;
  const H_ = opts.height ?? H;
  const pad = opts.padding ?? PAD;
  if (points.length < 2) return '';

  // 抽稀到 ≤26 点：控制 div 数量，Pushplus 页面更轻（每段会生成 2 个 div，56 点会超过 2 万字上限）
  const meters = decimate(toMeters(points), 26);
  const xs = meters.map((p) => p.x);
  const ys = meters.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const scale = Math.min((W_ - 2 * pad) / spanX, (H_ - 2 * pad) / spanY);
  const offX = (W_ - spanX * scale) / 2 - minX * scale;
  const offY = (H_ - spanY * scale) / 2 - minY * scale;
  const pts: XY[] = meters.map((p) => ({ x: p.x * scale + offX, y: p.y * scale + offY }));
  const s = pts[0];
  const e = pts[pts.length - 1];

  const layers: string[] = [];

  // 折线段：白底 6px + 蓝线 4px，圆头 div 旋转拼接
  const whiteSeg: string[] = [];
  const blueSeg: string[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - pts[i - 1].x;
    const dy = pts[i].y - pts[i - 1].y;
    const len = Math.hypot(dx, dy);
    if (len < 0.4) continue;
    const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
    const x = pts[i - 1].x.toFixed(1);
    const y = pts[i - 1].y.toFixed(1);
    const rot = `transform:rotate(${ang.toFixed(1)}deg);`;
    whiteSeg.push(
      `<div style="position:absolute;left:${x}px;top:${y}px;width:${len.toFixed(1)}px;height:6px;border-radius:3px;margin-top:-3px;transform-origin:0 50%;${rot}background:#ffffff;"></div>`,
    );
    blueSeg.push(
      `<div style="position:absolute;left:${x}px;top:${y}px;width:${len.toFixed(1)}px;height:4px;border-radius:2px;margin-top:-2px;transform-origin:0 50%;${rot}background:#2563eb;"></div>`,
    );
  }
  layers.push(whiteSeg.join(''), blueSeg.join(''));

  // 方向箭头：小三角形（CSS border）沿路线 3 处
  for (const frac of [0.2, 0.5, 0.8]) {
    const a = anchorAt(pts, frac);
    const b = anchorAt(pts, Math.min(1, frac + 0.015));
    const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    layers.push(
      `<div style="position:absolute;left:${(a.x - 4).toFixed(1)}px;top:${(a.y - 4).toFixed(1)}px;width:0;height:0;border-left:8px solid #1d4ed8;border-top:4px solid transparent;border-bottom:4px solid transparent;transform:rotate(${ang.toFixed(1)}deg);transform-origin:4px 4px;"></div>`,
    );
  }

  // 起终点圆点
  const dot = (p: XY, color: string) =>
    `<div style="position:absolute;left:${(p.x - 9).toFixed(1)}px;top:${(p.y - 9).toFixed(1)}px;width:18px;height:18px;border-radius:9px;background:#ffffff;box-sizing:border-box;border:6px solid ${color};"></div>`;
  layers.push(dot(s, '#22c55e'));
  layers.push(dot(e, '#ef4444'));

  // 地标胶囊（自动避让），沿途点先画小圆点
  const occupied: { x: number; y: number; w: number; h: number }[] = [];
  const overlaps = (r: { x: number; y: number; w: number; h: number }) =>
    occupied.some((o) => r.x < o.x + o.w + 3 && r.x + r.w + 3 > o.x && r.y < o.y + o.h + 2 && r.y + r.h + 2 > o.y);
  const drawLabel = (anchor: XY, raw: string, kind: 'start' | 'end' | 'mid') => {
    const text = raw.length > 9 ? raw.slice(0, 8) + '…' : raw;
    if (!text) return;
    const w = Math.ceil(textWidth(text)) + 12;
    const h = 17;
    const preferRight = anchor.x < W_ / 2;
    for (const dir of preferRight ? [1, -1] : [-1, 1]) {
      for (let dy = -h - 8; dy <= 12; dy += 19) {
        let x = dir > 0 ? anchor.x + 11 : anchor.x - 11 - w;
        let y = anchor.y + dy;
        x = Math.max(4, Math.min(W_ - w - 4, x));
        y = Math.max(4, Math.min(H_ - h - 20, y));
        const rect = { x, y, w, h };
        if (overlaps(rect)) continue;
        occupied.push(rect);
        const fill = kind === 'start' ? '#16a34a' : kind === 'end' ? '#dc2626' : 'rgba(148,163,184,0.22)';
        const color = kind === 'mid' ? 'inherit' : '#ffffff';
        const border = kind === 'mid' ? 'border:1px solid rgba(148,163,184,0.55);' : `border:1px solid ${fill};`;
        layers.push(
          `<div style="position:absolute;left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;height:${h}px;line-height:${h - 2}px;padding:0 6px;border-radius:9px;background:${fill};${border}color:${color};font-size:10px;font-weight:${kind === 'mid' ? 500 : 600};white-space:nowrap;box-sizing:border-box;">${esc(text)}</div>`,
        );
        return;
      }
    }
  };
  for (const wp of opts.waypoints ?? []) {
    if (wp.frac <= 0.05 || wp.frac >= 0.95) continue;
    const a = anchorAt(pts, wp.frac);
    layers.push(
      `<div style="position:absolute;left:${(a.x - 4).toFixed(1)}px;top:${(a.y - 4).toFixed(1)}px;width:8px;height:8px;border-radius:4px;background:#ffffff;border:2px solid #2563eb;box-sizing:border-box;"></div>`,
    );
    drawLabel(a, wp.label, 'mid');
  }
  if (opts.startLabel) drawLabel(s, opts.startLabel, 'start');
  if (opts.endLabel) drawLabel(e, opts.endLabel, 'end');

  // 比例尺：一根横线 + 两端竖线 + 文字
  const bar = niceScaleBar(1 / scale);
  const barX = 12;
  const barY = H_ - 16;
  layers.push(
    `<div style="position:absolute;left:${barX}px;top:${barY}px;width:${bar.px.toFixed(1)}px;height:6px;border-bottom:1.5px solid #8a94a6;box-sizing:border-box;">` +
      `<div style="position:absolute;left:0;top:0;width:1.5px;height:6px;background:#8a94a6;"></div>` +
      `<div style="position:absolute;right:0;top:0;width:1.5px;height:6px;background:#8a94a6;"></div></div>`,
  );
  layers.push(
    `<div style="position:absolute;left:${barX}px;top:${barY - 13}px;width:${bar.px.toFixed(1)}px;text-align:center;font-size:10px;color:#8a94a6;line-height:12px;">${bar.label}</div>`,
  );
  // 指北
  layers.push(
    `<div style="position:absolute;right:10px;top:6px;font-size:10px;color:#8a94a6;line-height:12px;text-align:center;">N<br>▲</div>`,
  );

  const mapBox =
    `<div style="position:relative;width:${W_}px;max-width:100%;height:${H_}px;border-radius:12px;overflow:hidden;background:rgba(148,163,184,0.14);border:1px solid rgba(148,163,184,0.32);margin:12px auto 0;box-sizing:border-box;">` +
    layers.join('') +
    `</div>`;

  const legend =
    `<div style="font-size:11px;color:#8a94a6;margin-top:4px;line-height:1.5;text-align:center;">` +
    `<span style="color:#22c55e;">●</span> 起点　<span style="color:#ef4444;">●</span> 终点　<span style="color:#2563eb;">▸</span> 行驶方向 · 轨迹示意（非真实路网）` +
    `</div>`;

  return mapBox + legend;
}
