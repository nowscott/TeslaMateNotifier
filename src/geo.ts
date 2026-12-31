import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { logger } from './logger.js';

export const previewOnly = new AsyncLocalStorage<boolean>();
const UGLY_ROAD = ['隧道', '地下', '停车场', '停车楼', '车库', '匝道', '内部道路', '地库'];
const POI_CATEGORIES = new Set(['amenity', 'tourism', 'shop', 'office', 'leisure', 'healthcare']);
const CACHE_FILE = () => path.join(config.dataDir, 'geocode-cache.json');
const HAS_CJK = /[\u4e00-\u9fff]/;

interface NominatimAddress {
  road?: string;
  neighbourhood?: string;
  quarter?: string;
  residential?: string;
  village?: string;
  hamlet?: string;
  suburb?: string;
  town?: string;
  city_district?: string;
  [k: string]: string | undefined;
}

interface NominatimReverse {
  name?: string;
  category?: string;
  display_name?: string;
  address?: NominatimAddress;
}

let cache: Record<string, string> | null = null;
let persistChain: Promise<void> = Promise.resolve();
let lastRequestAt = 0;

async function loadCache(): Promise<Record<string, string>> {
  if (cache) return cache;
  try {
    cache = JSON.parse(await readFile(CACHE_FILE(), 'utf8')) as Record<string, string>;
  } catch {
    cache = {};
  }
  return cache;
}

function persistCache(): Promise<void> {
  persistChain = persistChain.then(async () => {
    try {
      const keys = Object.keys(cache!);
      for (const key of keys.slice(0, Math.max(0, keys.length - 2000))) delete cache![key];
      await mkdir(config.dataDir, { recursive: true });
      const tmp = `${CACHE_FILE()}.tmp`;
      await writeFile(tmp, JSON.stringify(cache ?? {}), 'utf8');
      await rename(tmp, CACHE_FILE());
    } catch (e) {
      logger.warn('写地名缓存失败:', (e as Error).message);
    }
  });
  return persistChain;
}

/** Nominatim 限速 1 req/s */
async function throttle(): Promise<void> {
  const wait = lastRequestAt + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequestAt = Date.now();
}

export function shortPlace(name: string): string {
  const parts = name
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length ? parts.slice(0, 2).join(' · ') : '未解析地点';
}

/** 从 Nominatim addressdetails 拼短地名：片区名优先，路名做补充；路名像隧道/地库的就只留片区名 */
export function placeFromAddress(a: NominatimAddress, displayName = ''): string {
  let area = '';
  for (const k of [
    'neighbourhood',
    'quarter',
    'residential',
    'village',
    'hamlet',
    'suburb',
    'town',
    'city_district',
  ]) {
    if (a[k]) {
      area = a[k] as string;
      break;
    }
  }
  let road = a.road ?? '';
  if (road && UGLY_ROAD.some((w) => road.includes(w))) road = '';
  if (area && road && road !== area) return `${area} · ${road}`;
  if (area) return area;
  if (road) return road + (a.town ? ` · ${a.town}` : '');
  return shortPlace(displayName);
}

/**
 * Nominatim 中文反解，带本地缓存；失败退回 TeslaMate 自带地址。
 * preferPoi=true 用于充电场景：加油站/商场/充电站这类 POI 名优先。
 */
export async function zhPlace(lat: number, lon: number, fallback: string, preferPoi = false): Promise<string> {
  if (!config.externalGeocoding || !lat || !lon) return shortPlace(fallback);
  const base = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const key = preferPoi ? `${base}:poi` : base;
  const c = await loadCache();
  if (c[key]) return c[key];
  if (previewOnly.getStore()) return shortPlace(fallback);

  try {
    await throttle();
    const qs = new URLSearchParams({
      format: 'jsonv2',
      lat: String(lat),
      lon: String(lon),
      zoom: '18',
      'accept-language': 'zh-CN',
      addressdetails: '1',
    });
    const res = await fetch(`${config.nominatim.url}?${qs.toString()}`, {
      headers: { 'User-Agent': config.nominatim.userAgent, 'Accept-Language': 'zh-CN' },
      signal: AbortSignal.timeout(config.nominatim.timeoutMs),
    });
    lastRequestAt = Date.now();
    if (!res.ok) return shortPlace(fallback);
    const data = (await res.json()) as NominatimReverse;
    let name = '';
    if (preferPoi && data.name && data.category && POI_CATEGORIES.has(data.category)) name = data.name;
    if (!name) name = placeFromAddress(data.address ?? {}, data.display_name ?? '');
    if (name && name !== '未解析地点' && HAS_CJK.test(name)) {
      c[key] = name;
      await persistCache();
      return name;
    }
  } catch (e) {
    logger.warn(`Nominatim 反解失败改用地名原值:`, (e as Error).message);
  }
  return shortPlace(fallback);
}
// ---------------- 沿途地标（路线示意图用） ----------------

export interface RouteLandmark {
  /** 沿轨迹弧长比例 0~1 */
  frac: number;
  label: string;
}

interface LatLon {
  lat: number;
  lon: number;
}

function haversine(a: LatLon, b: LatLon): number {
  const R = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** 按弧长比例取轨迹上的点 */
function pointAtFraction(pts: LatLon[], frac: number): LatLon {
  const segs: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = haversine(pts[i - 1], pts[i]);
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
        lat: pts[i].lat + (pts[i + 1].lat - pts[i].lat) * t,
        lon: pts[i].lon + (pts[i + 1].lon - pts[i].lon) * t,
      };
    }
    acc += segs[i];
  }
  return pts[pts.length - 1];
}

interface OverpassElement {
  type: string;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/** Overpass 附近值得当地标的 POI：公园/景点/桥/商场/学校/医院/村镇，按类型加权取最近一个；带缓存 */
async function nearbyLandmark(lat: number, lon: number): Promise<string> {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}:ov`;
  const c = await loadCache();
  if (c[key]) return c[key];
  if (previewOnly.getStore()) return '';
  try {
    const r = config.overpass.radiusM;
    const p = `${lat},${lon}`;
    const q =
      `[out:json][timeout:8];(` +
      `nwr(around:${r},${p})["tourism"];` +
      `nwr(around:${r},${p})["leisure"="park"];` +
      `nwr(around:${r},${p})["amenity"~"^(mall|university|college|hospital|marketplace)$"];` +
      `nwr(around:${r},${p})["man_made"="bridge"];` +
      `nwr(around:${r},${p})["place"~"^(suburb|town|village)$"];` +
      `);out center tags 40;`;
    // 公共镜像常偶发 504/超时：轮询镜像并重试，全失败再退回 Nominatim
    let data: { elements?: OverpassElement[] } | null = null;
    let lastErr = '';
    outer: for (let attempt = 0; attempt < 3 && !data; attempt++) {
      for (const url of config.overpass.urls) {
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'User-Agent': config.nominatim.userAgent,
            },
            body: `data=${encodeURIComponent(q)}`,
            signal: AbortSignal.timeout(config.overpass.timeoutMs),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          data = (await res.json()) as { elements?: OverpassElement[] };
          break outer;
        } catch (e) {
          lastErr = (e as Error).message;
          await new Promise((r) => setTimeout(r, 800));
        }
      }
    }
    if (!data) throw new Error(lastErr || 'no response');
    let best = '';
    let bestScore = Infinity;
    for (const el of data.elements ?? []) {
      const tags = el.tags ?? {};
      const name = (tags['name:zh'] || tags.name || '').trim();
      if (!name || name.length > 10 || !HAS_CJK.test(name) || /\d{3,}/.test(name)) continue;
      if (UGLY_ROAD.some((w) => name.includes(w)) || /停车|充电站|加油站/.test(name)) continue;
      const elLat = el.lat ?? el.center?.lat;
      const elLon = el.lon ?? el.center?.lon;
      if (elLat === undefined || elLon === undefined) continue;
      const d = haversine({ lat, lon }, { lat: elLat, lon: elLon });
      let bonus = 0;
      if (tags.tourism || tags.leisure === 'park') bonus = 500;
      else if (tags.man_made === 'bridge') bonus = 350;
      else if (
        tags.amenity === 'mall' ||
        tags.amenity === 'university' ||
        tags.amenity === 'college' ||
        tags.amenity === 'hospital'
      )
        bonus = 300;
      else if (tags.amenity === 'marketplace') bonus = 250;
      else if (tags.place) bonus = 120;
      const score = d - bonus;
      if (score < bestScore) {
        bestScore = score;
        best = name;
      }
    }
    if (best) {
      c[key] = best;
      await persistCache();
      return best;
    }
  } catch (e) {
    logger.warn(`Overpass 地标查询失败:`, (e as Error).message);
  }
  return '';
}

/** 单个点的“地标名”：优先 Nominatim 命名的 POI/桥/公园/商圈，其次片区名；带缓存 */
async function landmarkAt(lat: number, lon: number): Promise<string> {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}:lm`;
  const c = await loadCache();
  if (c[key]) return c[key];
  if (previewOnly.getStore()) return '';
  try {
    await throttle();
    const qs = new URLSearchParams({
      format: 'jsonv2',
      lat: String(lat),
      lon: String(lon),
      zoom: '17',
      'accept-language': 'zh-CN',
      addressdetails: '1',
    });
    const res = await fetch(`${config.nominatim.url}?${qs.toString()}`, {
      headers: { 'User-Agent': config.nominatim.userAgent, 'Accept-Language': 'zh-CN' },
      signal: AbortSignal.timeout(config.nominatim.timeoutMs),
    });
    lastRequestAt = Date.now();
    if (!res.ok) return '';
    const data = (await res.json()) as NominatimReverse;
    let name = '';
    const n = data.name ?? '';
    if (n && HAS_CJK.test(n) && n.length <= 12 && !UGLY_ROAD.some((w) => n.includes(w))) name = n;
    if (!name) name = placeFromAddress(data.address ?? {}, data.display_name ?? '');
    if (name && name !== '未解析地点' && HAS_CJK.test(name)) {
      c[key] = name;
      await persistCache();
      return name;
    }
  } catch (e) {
    logger.warn(`沿途地标反解失败:`, (e as Error).message);
  }
  return '';
}

/**
 * 沿行程取 4 个中间点反解地标名，去掉与起终点同名、相邻重复的项。
 * 失败时返回空数组，不影响主流程。
 */
export async function landmarksAlong(
  points: LatLon[],
  startName: string,
  endName: string,
): Promise<RouteLandmark[]> {
  if (!config.externalGeocoding || points.length < 2) return [];
  // 抽稀到 ≤80 点算弧长，省 CPU
  const step = Math.max(1, Math.floor(points.length / 80));
  const pts = points.filter((_, i) => i % step === 0 || i === points.length - 1);
  const head = (s: string) => s.split(' · ')[0].trim();
  const skip = new Set([head(startName), head(endName)]);
  const results: RouteLandmark[] = [];
  let prev = '';
  const km = pts.slice(1).reduce((sum, p, i) => sum + haversine(pts[i], p), 0) / 1000;
  const count = Math.min(4, Math.ceil(km / 4));
  for (let i = 1; i <= count; i++) {
    const frac = i / (count + 1);
    const p = pointAtFraction(pts, frac);
    const label = (await nearbyLandmark(p.lat, p.lon)) || (await landmarkAt(p.lat, p.lon));
    const h = head(label);
    if (!h || skip.has(h) || h === prev || h.length > 10) continue;
    prev = h;
    results.push({ frac, label });
  }
  return results;
}
