/* =========================================================
   落脚广州 · 地图绘制 / 城市环境
   A painterly, hand-drawn map of a Guangzhou-inspired city.
   ========================================================= */
(function () {
  "use strict";

  const D = window.GAME_DATA;
  const W = D.WORLD.w;
  const H = D.WORLD.h;
  const WORLD = D.WORLD;

  const PAPER = "#ece3cf";
  const PAPER_LIGHT = "#f6efdf";
  const INK = "#2b3e34";
  const INK_SOFT = "#5c6d60";
  const RIVER_LIGHT = "#89b3ae";
  const RIVER_DARK = "#628e8c";
  const GREEN = "#92a388";
  const GREEN_DARK = "#617b67";
  const ROAD = "#f4eedf";
  const ROAD_EDGE = "#d7cbb4";
  const RED = "#ad4a36";
  const GOLD = "#b18a47";

  let baseCanvas = null;
  let groundCanvas = null;
  let minimapBase = null;
  let minimapHalo = null;
  // 小地图重绘节流状态（详见 drawMinimap）
  let minimapLastAt = 0;
  let minimapLastSig = "";
  let built = false;
  let ambient = null;
  let jmTransform = null;
  let nightPoints = [];
  let buildingColliders = [];
  let landmarkColliders = [];
  let solidColliders = [];
  let collisionMask = null;
  let nav = null;
  let transitStopMap = null;
  const HASH_CELL = 64;
  const NAV_CELL = 4;
  const MASK_CELL = 2;
  const NAV_CLEARANCE = 1.5;
  const PLAYER_RADIUS = (D.WORLD && D.WORLD.playerRadius) || 0.8;
  const BASE_RENDER_SCALE = window.innerWidth < 760 ? 1.5 : 1.75;
  const AMBIENT_PERSON_SCALE = 0.45;


  // ---------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rngBase = mulberry32(20240618);

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function rr(g, x, y, w, h, r) {
    const rad = Math.min(r || 0, w / 2, h / 2);
    g.beginPath();
    g.moveTo(x + rad, y);
    g.arcTo(x + w, y, x + w, y + h, rad);
    g.arcTo(x + w, y + h, x, y + h, rad);
    g.arcTo(x, y + h, x, y, rad);
    g.arcTo(x, y, x + w, y, rad);
    g.closePath();
  }
  function poly(g, pts) {
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  }
  function line(g, pts) {
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  }
  function smoothBlob(g, cx, cy, rx, ry, seed, points) {
    const rnd = mulberry32(seed);
    const n = points || 32;
    const bumps = [];
    for (let i = 0; i < n; i++) bumps.push(0.88 + rnd() * 0.2);
    g.beginPath();
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const k = bumps[i % n];
      const x = cx + Math.cos(a) * rx * k;
      const y = cy + Math.sin(a) * ry * k;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
  }
  function measureRoadPath(pts) {
    let total = 0;
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const dx = pts[i + 1][0] - pts[i][0];
      const dy = pts[i + 1][1] - pts[i][1];
      const len = Math.hypot(dx, dy);
      segs.push({ a: pts[i], b: pts[i + 1], len, total });
      total += len;
    }
    return { segs, total };
  }
  function pointAlong(path, p) {
    const t = clamp(p, 0, 1) * path.total;
    let seg = path.segs[path.segs.length - 1];
    for (const s of path.segs) {
      if (t <= s.total + s.len) { seg = s; break; }
    }
    const local = clamp(t - seg.total, 0, seg.len) / (seg.len || 1);
    return {
      x: lerp(seg.a[0], seg.b[0], local),
      y: lerp(seg.a[1], seg.b[1], local),
      angle: Math.atan2(seg.b[1] - seg.a[1], seg.b[0] - seg.a[0])
    };
  }

  // ---------------------------------------------------------
  // River geometry（v2：折线中心线 + 逐点宽度）
  // 新数据（P2-data）：D.RIVER = { center:[[x,y],...], widths:[宽...], width,
  //   thickness, channels:[{center,widths}], islands:[{id,name,pts}] }，世界坐标。
  // 旧数据（center 为数字）：完整回退旧水平带公式，保持旧观感。
  // 对外签名不变：riverTop / riverBottom / isWater / isRiverChannel / bridgeAt。
  // ---------------------------------------------------------
  const RIVER_DATA = D.RIVER || {};
  const LEGACY_RIVER = !(Array.isArray(RIVER_DATA.center) && RIVER_DATA.center.length > 1 &&
    (Array.isArray(RIVER_DATA.center[0]) || (RIVER_DATA.center[0] && typeof RIVER_DATA.center[0] === "object")));
  const GEO = window.GEO || null;
  const UNITS_PER_REAL_METER = (GEO && GEO.UNITS_PER_REAL_METER) || 0.14955;
  // data.js 的路宽/公园尺寸已是「真实米 × 0.1496」的世界单位；旧数据 w 已是手绘视觉宽度。
  // 视觉放大系数 ≈ 1/0.1496，让新数据路网回到旧手绘画风的粗细。
  const ROAD_VISUAL_SCALE = 6.7;
  const WATER_INDEX_CELL = 96;
  const RIVER_WAVE_STEP = 9;

  let riverGeo = null;
  let bridgeGeos = null;

  function finiteNumber(v, fallback) {
    return typeof v === "number" && isFinite(v) ? v : fallback;
  }
  function medianOf(list) {
    if (!list || !list.length) return 0;
    const sorted = list.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  // 旧版水平带公式（仅旧数据 / 兜底使用）
  function legacyRiverTop(x) {
    return RIVER_DATA.center + Math.sin(x * 0.00285) * 18 + Math.sin(x * 0.0091 + 1.2) * 6;
  }
  function legacyRiverBottom(x) {
    return legacyRiverTop(x) + RIVER_DATA.thickness + Math.sin(x * 0.0039 + 2.4) * 9;
  }

  function toWorldPoints(raw) {
    const out = [];
    if (!Array.isArray(raw)) return out;
    raw.forEach(p => {
      if (!p) return;
      const x = Array.isArray(p) ? +p[0] : +p.x;
      const y = Array.isArray(p) ? +p[1] : +p.y;
      if (isFinite(x) && isFinite(y)) out.push([x, y]);
    });
    return out;
  }

  function normalizeWidths(raw, n, fallback) {
    const src = Array.isArray(raw) ? raw.map(Number).filter(w => isFinite(w) && w > 0) : [];
    const fb = Math.max(4, finiteNumber(fallback, 40));
    if (!src.length) return new Array(n).fill(fb);
    if (src.length === n) return src.slice();
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0 : (i / (n - 1)) * (src.length - 1);
      const i0 = Math.floor(t);
      const i1 = Math.min(src.length - 1, i0 + 1);
      out[i] = lerp(src[i0], src[i1], t - i0);
    }
    return out;
  }

  // 折线 → 平滑法线采样（步长约 9 世界单位），供河岸多边形 / 水波 / 游船使用
  function buildLineGeometry(rawPts, rawWidths, nominalWidth) {
    const pts = toWorldPoints(rawPts);
    if (pts.length < 2) return null;
    const widths = normalizeWidths(rawWidths, pts.length, nominalWidth || 40);
    // 数据可能误传真实米（如 450m）；正常契约下已是世界单位（220m→≈33）
    const conv = medianOf(widths) > 380 ? UNITS_PER_REAL_METER : 1;
    const w = widths.map(v => Math.max(2, v * conv));
    const segs = [];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i][0], ay = pts[i][1];
      const bx = pts[i + 1][0], by = pts[i + 1][1];
      const dx = bx - ax, dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (len < 0.01) continue;
      segs.push({ ax, ay, bx, by, len, cum: total, ux: dx / len, uy: dy / len, wA: w[i], wB: w[i + 1] });
      total += len;
    }
    if (!segs.length || total < 1) return null;
    const pointNormals = pts.map((p, i) => {
      const a = segs[Math.max(0, i - 1)];
      const b = segs[Math.min(segs.length - 1, i)];
      let tx = a.ux + b.ux, ty = a.uy + b.uy;
      const tl = Math.hypot(tx, ty) || 1;
      tx /= tl; ty /= tl;
      return { tx, ty, nx: ty, ny: -tx };
    });
    const count = Math.max(12, Math.ceil(total / RIVER_WAVE_STEP));
    const samples = [];
    let segCursor = 0;
    for (let k = 0; k <= count; k++) {
      const d = total * k / count;
      while (segCursor < segs.length - 1 && d > segs[segCursor].cum + segs[segCursor].len) segCursor++;
      const seg = segs[segCursor];
      const f = seg.len > 0 ? clamp((d - seg.cum) / seg.len, 0, 1) : 0;
      const nA = pointNormals[segCursor];
      const nB = pointNormals[Math.min(pointNormals.length - 1, segCursor + 1)];
      let tx = lerp(nA.tx, nB.tx, f), ty = lerp(nA.ty, nB.ty, f);
      const tl = Math.hypot(tx, ty) || 1;
      tx /= tl; ty /= tl;
      samples.push({
        x: lerp(seg.ax, seg.bx, f),
        y: lerp(seg.ay, seg.by, f),
        tx, ty, nx: ty, ny: -tx,
        halfW: Math.max(2, lerp(seg.wA, seg.wB, f) / 2),
        t: k / count
      });
    }
    return { pts, segs, samples, total };
  }

  function ellipsePolygon(cx, cy, rx, ry, n) {
    const pts = [];
    const count = n || 28;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
    }
    return pts;
  }

  // 无 RIVER.islands 时（旧数据 / 缺字段兜底）用 PARKS 椭圆近似沙洲
  function fallbackIslandsFromParks() {
    const out = [];
    (D.PARKS || []).forEach(p => {
      const id = String(p.id || "");
      if (id !== "ersha" && id !== "shamian") return;
      out.push({
        id, name: p.name || id,
        pts: ellipsePolygon(p.x, p.y, p.rx, p.ry, 30)
      });
    });
    return out;
  }

  // 河道折线在东西两端向画布外延伸，避免河面在图幅中间「凭空断头」
  function extendLineEnds(pts, widths) {
    const out = pts.map(p => [p[0], p[1]]);
    const w = widths.slice();
    const extend = dir => {
      const i0 = dir > 0 ? pts.length - 2 : 1;
      const i1 = dir > 0 ? pts.length - 1 : 0;
      if (i0 < 0 || i1 < 0) return;
      const dx = pts[i1][0] - pts[i0][0];
      const dy = pts[i1][1] - pts[i0][1];
      const segLen = Math.hypot(dx, dy) || 1;
      const ux = dx / segLen, uy = dy / segLen;
      const edgeX = dir > 0 ? W + 40 : -40;
      const edgeW = dir > 0 ? widths[widths.length - 1] : widths[0];
      for (let k = 1; k <= 48; k++) {
        const nx = pts[i1][0] + ux * segLen * k;
        const ny = pts[i1][1] + uy * segLen * k;
        if (dir > 0 ? nx > edgeX : nx < edgeX) break;
        if (ny < -60 || ny > H + 60) break;
        if (dir > 0) { out.push([nx, ny]); w.push(edgeW); }
        else { out.unshift([nx, ny]); w.unshift(edgeW); }
      }
    };
    extend(1);
    extend(-1);
    return { pts: out, widths: w };
  }

  function buildRiverGeometry() {
    const geo = {
      legacy: LEGACY_RIVER,
      main: null,
      lines: [],
      channels: [],
      islands: [],
      index: null
    };
    if (LEGACY_RIVER) {
      // 旧数据：用旧河岸公式生成水平带状中心线（渲染与旧版一致）
      const pts = [];
      for (let x = -40; x <= W + 40; x += 16) {
        pts.push([x, (legacyRiverTop(x) + legacyRiverBottom(x)) / 2]);
      }
      const widths = pts.map(p => legacyRiverBottom(p[0]) - legacyRiverTop(p[0]));
      geo.main = buildLineGeometry(pts, widths, RIVER_DATA.thickness || 148);
      if (geo.main) geo.lines.push({ kind: "river", line: geo.main });
    } else {
      const nominal = RIVER_DATA.width || RIVER_DATA.thickness || 33;
      const mainPts = toWorldPoints(RIVER_DATA.center);
      const mainWidths = normalizeWidths(RIVER_DATA.widths, mainPts.length, nominal);
      const extended = extendLineEnds(mainPts, mainWidths);
      geo.main = buildLineGeometry(extended.pts, extended.widths, nominal);
      if (geo.main) geo.lines.push({ kind: "river", line: geo.main });
      const rawChannels = Array.isArray(RIVER_DATA.channels) ? RIVER_DATA.channels : [];
      rawChannels.forEach((ch, ci) => {
        if (!ch) return;
        const line = buildLineGeometry(ch.center || ch.pts, ch.widths, ch.width || ch.thickness || 60);
        if (!line) return;
        const channel = { name: ch.name || ("航道" + (ci + 1)), line };
        geo.channels.push(channel);
        geo.lines.push({ kind: "channel", channel, line });
      });
      const rawIslands = Array.isArray(RIVER_DATA.islands) ? RIVER_DATA.islands : [];
      rawIslands.forEach((isl, ii) => {
        if (!isl) return;
        const pts = toWorldPoints(isl.pts || isl.polygon || isl.points);
        if (pts.length < 3) return;
        geo.islands.push({ id: isl.id || ("island" + ii), name: isl.name || "", pts });
      });
    }
    if (!geo.islands.length) geo.islands = fallbackIslandsFromParks();
    geo.index = buildWaterIndex(geo);
    riverGeo = geo;
    return geo;
  }

  function ensureRiverGeometry() {
    if (!riverGeo) buildRiverGeometry();
    return riverGeo;
  }

  function buildWaterIndex(geo) {
    const cell = WATER_INDEX_CELL;
    const cols = Math.ceil(W / cell) + 2;
    const rows = Math.ceil(H / cell) + 2;
    const cells = new Array(cols * rows);
    const segs = [];
    geo.lines.forEach(entry => {
      const line = entry.line;
      let maxHalf = 0;
      line.segs.forEach(s => { maxHalf = Math.max(maxHalf, s.wA / 2, s.wB / 2); });
      line.segs.forEach(s => {
        const dx = s.bx - s.ax, dy = s.by - s.ay;
        const l2 = dx * dx + dy * dy || 1;
        segs.push({ ax: s.ax, ay: s.ay, dx, dy, l2, halfA: s.wA / 2, halfB: s.wB / 2 });
        const si = segs.length - 1;
        const pad = maxHalf + 6;
        const x0 = Math.max(0, Math.floor((Math.min(s.ax, s.bx) - pad) / cell));
        const x1 = Math.min(cols - 1, Math.floor((Math.max(s.ax, s.bx) + pad) / cell));
        const y0 = Math.max(0, Math.floor((Math.min(s.ay, s.by) - pad) / cell));
        const y1 = Math.min(rows - 1, Math.floor((Math.max(s.ay, s.by) + pad) / cell));
        for (let gy = y0; gy <= y1; gy++) {
          for (let gx = x0; gx <= x1; gx++) {
            const key = gy * cols + gx;
            if (!cells[key]) cells[key] = [];
            cells[key].push(si);
          }
        }
      });
    });
    return { cell, cols, rows, cells, segs };
  }

  // 点到最近水线（主河道 + 航道）的投影信息，供 isWater / 采样使用
  function nearestWater(x, y) {
    const geo = ensureRiverGeometry();
    const idx = geo.index;
    if (!idx) return null;
    const gx = clamp(Math.floor(x / idx.cell), 0, idx.cols - 1);
    const gy = clamp(Math.floor(y / idx.cell), 0, idx.rows - 1);
    const list = idx.cells[gy * idx.cols + gx];
    if (!list) return null;
    let best = null;
    for (let k = 0; k < list.length; k++) {
      const s = idx.segs[list[k]];
      let t = ((x - s.ax) * s.dx + (y - s.ay) * s.dy) / s.l2;
      t = clamp(t, 0, 1);
      const px = s.ax + s.dx * t, py = s.ay + s.dy * t;
      const d = Math.hypot(x - px, y - py);
      const half = lerp(s.halfA, s.halfB, t);
      if (!best || d - half < best.d - best.half) best = { d, half, px, py };
    }
    return best;
  }

  function pointInPolygon(x, y, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], yi = pts[i][1];
      const xj = pts[j][0], yj = pts[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function islandAt(x, y) {
    const geo = ensureRiverGeometry();
    const islands = geo.islands;
    for (let i = 0; i < islands.length; i++) {
      const isl = islands[i];
      // 先用包围盒快速排除（islandAt 在水/碰撞热点路径上，每帧被 crowd 等调用数百次；
      // 直接对每个岛做逐边点在多边形测试成本高，多数查询离岛很远）。
      const b = islandBBox(isl);
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
      if (pointInPolygon(x, y, isl.pts)) return isl;
    }
    return null;
  }

  // 岛多边形包围盒（惰性缓存，只算一次）
  function islandBBox(isl) {
    if (isl._bbox) return isl._bbox;
    const pts = isl.pts || [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (!p) continue;
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    isl._bbox = [minX, minY, maxX, maxY];
    return isl._bbox;
  }

  // 折线最近点（投影 + 局部半宽 / 法线），供桥梁与河岸使用
  function nearestOnLine(line, x, y) {
    if (!line) return null;
    let best = null;
    for (let i = 0; i < line.segs.length; i++) {
      const s = line.segs[i];
      const dx = s.bx - s.ax, dy = s.by - s.ay;
      const l2 = dx * dx + dy * dy || 1;
      let t = ((x - s.ax) * dx + (y - s.ay) * dy) / l2;
      t = clamp(t, 0, 1);
      const px = s.ax + dx * t, py = s.ay + dy * t;
      const d2 = (x - px) ** 2 + (y - py) ** 2;
      if (!best || d2 < best.d2) {
        best = {
          d2, px, py, t,
          halfW: lerp(s.wA, s.wB, t) / 2,
          nx: s.uy, ny: -s.ux,
          tx: s.ux, ty: s.uy
        };
      }
    }
    return best;
  }

  // 沿中心线参数 t（0..1 弧长）采样，附切线与法线
  function riverSampleAt(t) {
    const geo = ensureRiverGeometry();
    if (!geo.main) return null;
    const samples = geo.main.samples;
    const tt = clamp(t, 0, 1) * (samples.length - 1);
    const i0 = Math.floor(tt);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const f = tt - i0;
    const a = samples[i0], b = samples[i1];
    let tx = lerp(a.tx, b.tx, f), ty = lerp(a.ty, b.ty, f);
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl; ty /= tl;
    return {
      x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f),
      tx, ty, nx: ty, ny: -tx,
      halfW: lerp(a.halfW, b.halfW, f)
    };
  }

  // 对给定 x 找 |px-x| 最小的采样段做折线插值（最近点投影）
  function projectVertical(line, x) {
    let best = null;
    for (let i = 0; i < line.segs.length; i++) {
      const s = line.segs[i];
      const dx = s.bx - s.ax;
      if (Math.abs(dx) < 0.001) {
        if (Math.abs(x - s.ax) < 0.5) {
          const d = Math.abs(x - s.ax);
          if (!best || d < best.d) best = { d, y: (s.ay + s.by) / 2, halfW: (s.wA + s.wB) / 4 };
        }
        continue;
      }
      const t = clamp((x - s.ax) / dx, 0, 1);
      const px = s.ax + dx * t;
      const d = Math.abs(px - x);
      if (!best || d < best.d) best = { d, y: lerp(s.ay, s.by, t), halfW: lerp(s.wA, s.wB, t) / 2 };
    }
    return best;
  }

  function riverCenterY(x) {
    const geo = ensureRiverGeometry();
    if (geo.main) {
      const hit = projectVertical(geo.main, x);
      if (hit) return hit.y;
    }
    return (legacyRiverTop(x) + legacyRiverBottom(x)) / 2;
  }
  function riverHalfWidth(x) {
    const geo = ensureRiverGeometry();
    if (geo.main) {
      const hit = projectVertical(geo.main, x);
      if (hit) return hit.halfW;
    }
    return Math.max(2, (legacyRiverBottom(x) - legacyRiverTop(x)) / 2);
  }
  function riverTop(x) {
    return riverCenterY(x) - riverHalfWidth(x);
  }
  function riverBottom(x) {
    return riverCenterY(x) + riverHalfWidth(x);
  }

  // 桥梁几何：新数据 {id,name,x,y,angle(0-180 北起顺时针)}；旧数据 {x,w}
  function nearestRoadDrawWidth(x, y) {
    let best = null;
    (D.ROADS || []).forEach(r => {
      const pts = r.pts || [];
      for (let i = 0; i < pts.length - 1; i++) {
        const d2 = squaredDistanceToSegment(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
        if (!best || d2 < best.d2) best = { d2, r };
      }
    });
    if (!best || best.d2 > 110 * 110) return 15;
    return roadDrawW(best.r) * 0.92;
  }

  function buildBridgeGeometry() {
    const out = [];
    const list = Array.isArray(D.BRIDGES) ? D.BRIDGES : [];
    const geo = ensureRiverGeometry();
    list.forEach((b, bi) => {
      if (!b) return;
      const hasAxis = typeof b.angle === "number" && isFinite(b.angle) && isFinite(b.x) && isFinite(b.y);
      let cx, cy, angleDeg;
      if (hasAxis) {
        cx = b.x; cy = b.y; angleDeg = b.angle;
      } else if (isFinite(b.x)) {
        cx = b.x;
        cy = (legacyRiverTop(cx) + legacyRiverBottom(cx)) / 2;
        angleDeg = 180; // 旧数据桥为南北向
      } else {
        return;
      }
      const near = geo.main ? nearestOnLine(geo.main, cx, cy) : null;
      const halfW = near ? near.halfW : Math.max(10, (legacyRiverBottom(cx) - legacyRiverTop(cx)) / 2);
      const nx = near ? near.nx : 0;
      const ny = near ? near.ny : -1;
      const rad = (angleDeg * Math.PI) / 180;
      const ux = Math.sin(rad), uy = -Math.cos(rad); // 桥轴方向（正北为 0°，顺时针）
      const vx = -uy, vy = ux;                       // 桥面横向
      const dot = Math.abs(ux * nx + uy * ny);
      let len, deckW;
      if (hasAxis) {
        len = clamp((2 * halfW) / Math.max(0.42, dot) + 46, 2 * halfW + 30, 2 * halfW + 260);
        deckW = clamp(nearestRoadDrawWidth(cx, cy), 10, 26);
      } else {
        len = (legacyRiverBottom(cx) - legacyRiverTop(cx)) + 50;
        deckW = Math.max(20, finiteNumber(b.w, 80));
      }
      const halfLen = len / 2;
      const halfDeck = deckW / 2;
      const endA = { x: cx + ux * halfLen, y: cy + uy * halfLen };
      const endB = { x: cx - ux * halfLen, y: cy - uy * halfLen };
      const northEnd = endA.y <= endB.y ? endA : endB;
      const southEnd = endA.y <= endB.y ? endB : endA;
      const corners = [
        { x: cx + ux * halfLen + vx * halfDeck, y: cy + uy * halfLen + vy * halfDeck },
        { x: cx + ux * halfLen - vx * halfDeck, y: cy + uy * halfLen - vy * halfDeck },
        { x: cx - ux * halfLen - vx * halfDeck, y: cy - uy * halfLen - vy * halfDeck },
        { x: cx - ux * halfLen + vx * halfDeck, y: cy - uy * halfLen + vy * halfDeck }
      ];
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      corners.forEach(c => {
        x0 = Math.min(x0, c.x); x1 = Math.max(x1, c.x);
        y0 = Math.min(y0, c.y); y1 = Math.max(y1, c.y);
      });
      out.push({
        id: b.id || ("bridge" + bi),
        name: b.name || "",
        cx, cy, angleDeg, ux, uy, vx, vy,
        canvasAngle: Math.atan2(uy, ux),
        halfW, len, deckW, northEnd, southEnd, corners,
        bbox: { x0, x1, y0, y1 }
      });
    });
    bridgeGeos = out;
    return out;
  }

  function ensureBridgeGeometry() {
    if (!bridgeGeos) buildBridgeGeometry();
    return bridgeGeos;
  }

  // 桥面矩形内（含桥头引道余量）判定：桥面可走，不属于水面
  function onBridgeDeck(x, y, pad) {
    const geos = ensureBridgeGeometry();
    const extra = pad || 0;
    for (let i = 0; i < geos.length; i++) {
      const g = geos[i];
      const dx = x - g.cx, dy = y - g.cy;
      const lx = dx * g.ux + dy * g.uy;
      const ly = dx * g.vx + dy * g.vy;
      if (Math.abs(lx) <= g.len / 2 - 1.5 + extra && Math.abs(ly) <= g.deckW / 2 - 0.4 + extra) return true;
    }
    return false;
  }

  function bridgeAt(x) {
    const geos = ensureBridgeGeometry();
    for (let i = 0; i < geos.length; i++) {
      const b = geos[i];
      if (x >= b.bbox.x0 && x <= b.bbox.x1 && b.bbox.y1 - b.bbox.y0 > 40) {
        return { id: b.id, name: b.name, x: b.cx, y: b.cy, w: b.deckW, angle: b.angleDeg };
      }
    }
    return null;
  }

  // ---------------------------------------------------------
  // W3 公园湖：旧版 isWater 只认珠江河道，三个公园湖（越秀/流花湖/海珠湖）
  // 单独由 buildWater 画出来却可以走进去。现在水域的唯一事实来源是
  // D.PARKS[].lakes（geo.js 的真实湖中心/半径米，data.js 投影成世界单位），
  // 2D 绘制、3D 水面、碰撞/导航都读同一份数据。
  // ---------------------------------------------------------
  // 湖圆拍平成数组缓存：isWater 在 buildNavGrid 里要被调用 40 万+ 次，
  // 不能每次都遍历 15 个公园对象（性能）。
  let lakeFlatCache = null;
  function lakeCircles() {
    if (lakeFlatCache) return lakeFlatCache;
    const out = [];
    const parks = D.PARKS || [];
    for (let i = 0; i < parks.length; i++) {
      const lakes = parks[i].lakes;
      if (!Array.isArray(lakes)) continue;
      for (let k = 0; k < lakes.length; k++) out.push(lakes[k]);
    }
    lakeFlatCache = out;
    return out;
  }
  function lakeAt(x, y) {
    const lakes = lakeCircles();
    for (let i = 0; i < lakes.length; i++) {
      const lk = lakes[i];
      const dx = (x - lk.x) / lk.rx;
      const dy = (y - lk.y) / lk.ry;
      if (dx * dx + dy * dy <= 1) return lk;
    }
    return null;
  }

  function isLakeWater(x, y) {
    return !!lakeAt(x, y);
  }

  // W4：数据层标注 deck:true 的接入道（海心沙人行桥）是「水面上的桥面」，
  // 其走廊内不算水面，导航网格与碰撞因此贯通；桥面绘制沿用 MINOR_LANES 的画笔。
  // 拍平成线段缓存（isWater 在 buildNavGrid 里会被调用 40 万+ 次）。
  let deckSegCache = null;
  function deckSegments() {
    if (deckSegCache) return deckSegCache;
    const out = [];
    const lanes = D.MINOR_LANES || [];
    for (let i = 0; i < lanes.length; i++) {
      const lane = lanes[i];
      if (!lane || !lane.deck || !Array.isArray(lane.pts) || lane.pts.length < 2) continue;
      const half = finiteNumber(lane.w, 8) / 2;
      for (let k = 0; k < lane.pts.length - 1; k++) {
        out.push({
          ax: lane.pts[k][0], ay: lane.pts[k][1],
          bx: lane.pts[k + 1][0], by: lane.pts[k + 1][1],
          halfSq: half * half
        });
      }
    }
    deckSegCache = out;
    return out;
  }
  function onAccessDeck(x, y) {
    const segs = deckSegments();
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (squaredDistanceToSegment(x, y, s.ax, s.ay, s.bx, s.by) <= s.halfSq) return true;
    }
    return false;
  }

  function isWater(x, y) {
    if (onAccessDeck(x, y)) return false;
    if (onBridgeDeck(x, y, 0)) return false;
    const geo = ensureRiverGeometry();
    if (geo.islands.length && islandAt(x, y)) return false;
    const near = nearestWater(x, y);
    if (near && near.d <= near.half) return true;
    return isLakeWater(x, y);
  }
  function isRiverChannel(x, y) {
    return isWater(x, y);
  }
  function isBlocked(x, y) {
    if (!built) {
      if (x < 26 || y < 26 || x > W - 26 || y > H - 26) return true;
      return isWater(x, y);
    }
    return !isWalkable(x, y, PLAYER_RADIUS);
  }

  // 河道（含航道）的封闭填充带：north 岸正序 + south 岸逆序
  function riverBandPath(g, line, outset) {
    const o = outset || 0;
    const samples = line.samples;
    if (!samples.length) return;
    g.beginPath();
    let s = samples[0];
    g.moveTo(s.x + s.nx * (s.halfW + o), s.y + s.ny * (s.halfW + o));
    for (let i = 1; i < samples.length; i++) {
      s = samples[i];
      g.lineTo(s.x + s.nx * (s.halfW + o), s.y + s.ny * (s.halfW + o));
    }
    for (let i = samples.length - 1; i >= 0; i--) {
      s = samples[i];
      g.lineTo(s.x - s.nx * (s.halfW + o), s.y - s.ny * (s.halfW + o));
    }
    g.closePath();
  }

  // 主河道填充带（旧签名 riverPath(g, outset) 保留给内部绘制使用）
  function riverPath(g, outset) {
    const geo = ensureRiverGeometry();
    riverBandPath(g, geo.main, outset || 0);
  }

  // 沿道路取「非水面」子折线，供 3D 地面缓存的车道线使用
  function drySubpaths(pts) {
    const out = [];
    let cur = [];
    const step = 8;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i][0], ay = pts[i][1];
      const bx = pts[i + 1][0], by = pts[i + 1][1];
      const len = Math.hypot(bx - ax, by - ay);
      const n = Math.max(1, Math.ceil(len / step));
      for (let k = 0; k <= n; k++) {
        const f = k / n;
        const px = ax + (bx - ax) * f;
        const py = ay + (by - ay) * f;
        if (isWater(px, py)) {
          if (cur.length > 1) out.push(cur);
          cur = [];
        } else {
          cur.push([px, py]);
        }
      }
    }
    if (cur.length > 1) out.push(cur);
    return out;
  }

  // ---------------------------------------------------------
  // Main map composition
  // ---------------------------------------------------------
  function build() {
    if (built) return;
    // 先构建河道 / 桥梁几何（后续碰撞、导航、绘制共用同一份数据）
    ensureRiverGeometry();
    ensureBridgeGeometry();
    baseCanvas = document.createElement("canvas");
    baseCanvas.width = Math.round(W * BASE_RENDER_SCALE);
    baseCanvas.height = Math.round(H * BASE_RENDER_SCALE);
    const g = baseCanvas.getContext("2d");
    g.scale(BASE_RENDER_SCALE, BASE_RENDER_SCALE);
    drawPaper(g);
    // 先画街区（drawUrban 顺带生成 buildingColliders），再复核/剔除接入巷道，
    // 最后建碰撞与导航；之后才开始画其余图层（POI/站点坐标可能被 W12 回退，
    // 所以必须先做数据装配再画，保证手账/小地图/3D 用同一份坐标）。
    drawUrban(g);
    pruneAccessLanes();
    buildCollisionWorld();
    snapDataPointsToWalkable();
    drawParks(g);
    drawRoads(g);
    drawRiver(g);
    drawIslands(g);
    drawBridges(g);
    drawTransit(g);
    drawLandmarks(g);
    drawLabels(g);
    drawMapFurniture(g);
    buildMinimap();
    buildAmbient();
    buildNightLights();
    built = true;
  }

  // ---------------------------------------------------------
  // Clean ground-only cache for the 3D view.
  // No buildings, roofs, labels, transit lines or map furniture —
  // those become real 3D volumes / screen-space overlays instead.
  // ---------------------------------------------------------
  const GROUND_RENDER_SCALE = 0.64; // 2048×1408，低于常见 WebGL 纹理上限
  function buildGroundMap() {
    if (groundCanvas) return groundCanvas;
    groundCanvas = document.createElement("canvas");
    groundCanvas.width = Math.round(W * GROUND_RENDER_SCALE);
    groundCanvas.height = Math.round(H * GROUND_RENDER_SCALE);
    const g = groundCanvas.getContext("2d");
    g.scale(GROUND_RENDER_SCALE, GROUND_RENDER_SCALE);
    drawPaper(g);
    drawParks(g);
    drawRoads(g);
    drawRiver(g);
    drawIslands(g);
    drawBridges(g);
    drawGroundDetail(g);
    return groundCanvas;
  }

  // ---------------------------------------------------------
  // 近处地面细节：车道线、斑马线、路缘、人行道砖缝、井盖、
  // 公园草斑、水波高光。只画在地面缓存上，供 3D 视图使用。
  // ---------------------------------------------------------
  // 道路交点（供斑马线/井盖自动生成），道路折线两两求交 + 20 世界单位去重
  let roadCrossingsCache = null;
  function segmentIntersection(ax, ay, bx, by, cx, cy, dx, dy) {
    const rX = bx - ax, rY = by - ay;
    const sX = dx - cx, sY = dy - cy;
    const denom = rX * sY - rY * sX;
    if (Math.abs(denom) < 1e-6) return null;
    const t = ((cx - ax) * sY - (cy - ay) * sX) / denom;
    const u = ((cx - ax) * rY - (cy - ay) * rX) / denom;
    if (t < 0 || t > 1 || u < 0 || u > 1) return null;
    return { x: ax + rX * t, y: ay + rY * t, t, u };
  }
  function roadIntersections() {
    if (roadCrossingsCache) return roadCrossingsCache;
    const roads = (D.ROADS || []).filter(r => r.pts && r.pts.length > 1);
    const out = [];
    const seen = {};
    for (let i = 0; i < roads.length; i++) {
      for (let j = i + 1; j < roads.length; j++) {
        const a = roads[i], b = roads[j];
        for (let ai = 0; ai < a.pts.length - 1; ai++) {
          for (let bi = 0; bi < b.pts.length - 1; bi++) {
            const hit = segmentIntersection(
              a.pts[ai][0], a.pts[ai][1], a.pts[ai + 1][0], a.pts[ai + 1][1],
              b.pts[bi][0], b.pts[bi][1], b.pts[bi + 1][0], b.pts[bi + 1][1]
            );
            if (!hit) continue;
            const key = Math.round(hit.x / 22) + ":" + Math.round(hit.y / 22);
            if (seen[key]) continue;
            seen[key] = 1;
            const ang = Math.atan2(a.pts[ai + 1][1] - a.pts[ai][1], a.pts[ai + 1][0] - a.pts[ai][0]);
            out.push({ x: hit.x, y: hit.y, angle: ang, major: !!(a.major || b.major) });
          }
        }
      }
    }
    roadCrossingsCache = out;
    return out;
  }

  function drawGroundDetail(g) {
    const rnd = mulberry32(7743);
    g.save();
    g.lineCap = "butt";
    g.lineJoin = "round";

    // 主干道：沥青磨损噪点 + 中央虚线 + 两侧实线 + 路缘 + 人行道砖缝
    D.ROADS.forEach(r => {
      if (!r.major || !r.pts || r.pts.length < 2) return;
      const rw = roadDrawW(r);
      const pts = r.pts;
      const dry = drySubpaths(pts);
      // 磨损噪点（沿道路撒少量深色斑，跨水段跳过）
      let total = 0;
      for (let i = 0; i < pts.length - 1; i++) total += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      const specks = Math.min(150, Math.floor(total / 12));
      for (let i = 0; i < specks; i++) {
        let t = rnd() * total;
        for (let k = 0; k < pts.length - 1; k++) {
          const segLen = Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]);
          if (t <= segLen) {
            const f = segLen > 0 ? t / segLen : 0;
            const x = pts[k][0] + (pts[k + 1][0] - pts[k][0]) * f + (rnd() - 0.5) * rw * 0.8;
            const y = pts[k][1] + (pts[k + 1][1] - pts[k][1]) * f + (rnd() - 0.5) * rw * 0.8;
            if (isWater(x, y)) break;
            g.fillStyle = `rgba(96,86,64,${0.04 + rnd() * 0.06})`;
            g.fillRect(x, y, 1.4 + rnd() * 2.2, 1 + rnd() * 1.6);
            break;
          }
          t -= segLen;
        }
      }
      // 中央虚线
      g.strokeStyle = "rgba(250,246,232,.55)";
      g.lineWidth = 1.5;
      g.setLineDash([10, 14]);
      dry.forEach(sub => { line(g, sub); g.stroke(); });
      g.setLineDash([]);
      // 两侧车道实线
      g.strokeStyle = "rgba(248,243,228,.34)";
      g.lineWidth = 1;
      [-1, 1].forEach(side => {
        drySubpaths(offsetPolyline(pts, rw * 0.27 * side)).forEach(sub => { line(g, sub); g.stroke(); });
      });
      // 路缘石
      g.strokeStyle = "rgba(105,93,70,.3)";
      g.lineWidth = 1.8;
      [-1, 1].forEach(side => {
        drySubpaths(offsetPolyline(pts, (rw / 2 + 1.6) * side)).forEach(sub => { line(g, sub); g.stroke(); });
      });
      // 人行道砖缝（路缘外侧横向短刻线）
      const step = 11;
      let acc = 0;
      for (let k = 0; k < pts.length - 1; k++) {
        const ax = pts[k][0], ay = pts[k][1];
        const bx = pts[k + 1][0], by = pts[k + 1][1];
        const segLen = Math.hypot(bx - ax, by - ay);
        const nx = -(by - ay) / (segLen || 1), ny = (bx - ax) / (segLen || 1);
        for (let s = step - (acc % step); s < segLen; s += step) {
          const f = s / segLen;
          const x = ax + (bx - ax) * f, y = ay + (by - ay) * f;
          if (isWater(x, y)) continue;
          [-1, 1].forEach(side => {
            const o1 = rw / 2 + 2.4, o2 = rw / 2 + 8.5;
            g.strokeStyle = "rgba(112,99,75,.16)";
            g.lineWidth = 0.8;
            g.beginPath();
            g.moveTo(x + nx * o1 * side, y + ny * o1 * side);
            g.lineTo(x + nx * o2 * side, y + ny * o2 * side);
            g.stroke();
          });
        }
        acc += segLen;
      }
    });

    // 斑马线：由道路交叉点自动生成（按两路夹角方向铺斑马条）
    const crossings = roadIntersections().filter(c => c.major);
    crossings.forEach(c => {
      if (isWater(c.x, c.y)) return;
      g.save();
      g.translate(c.x, c.y);
      g.rotate(c.angle + Math.PI / 2);
      g.fillStyle = "rgba(250,246,233,.5)";
      for (let i = -3; i <= 3; i++) {
        g.fillRect(i * 5 - 1.6, -13, 3.2, 26);
      }
      g.restore();
    });

    // 井盖：沿主干道自动撒点
    (D.ROADS || []).forEach(r => {
      if (!r.pts || r.pts.length < 2) return;
      const path = measureRoadPath(r.pts);
      if (!path.total) return;
      const count = r.major ? Math.max(2, Math.floor(path.total / 340)) : 0;
      for (let i = 0; i < count; i++) {
        const p = pointAlong(path, (i + 0.5) / count);
        const off = (rnd() - 0.5) * roadDrawW(r) * 0.55;
        const nx = -Math.sin(p.angle), ny = Math.cos(p.angle);
        const x = p.x + nx * off, y = p.y + ny * off;
        if (isWater(x, y)) continue;
        g.strokeStyle = "rgba(88,78,58,.4)";
        g.lineWidth = 1.2;
        g.beginPath(); g.arc(x, y, 3.4, 0, Math.PI * 2); g.stroke();
        g.strokeStyle = "rgba(88,78,58,.25)";
        g.lineWidth = 0.7;
        g.beginPath(); g.arc(x, y, 2.1, 0, Math.PI * 2); g.stroke();
        g.beginPath(); g.moveTo(x - 2.1, y); g.lineTo(x + 2.1, y); g.stroke();
      }
    });

    // 公园草斑
    (D.PARKS || []).forEach(p => {
      if (p.id === "ersha" || p.id === "shamian") return;
      const n = p.type === "mountain" ? 90 : 40;
      for (let i = 0; i < n; i++) {
        const a = rnd() * Math.PI * 2;
        const rr = Math.sqrt(rnd()) * 0.9;
        const x = p.x + Math.cos(a) * p.rx * rr;
        const y = p.y + Math.sin(a) * p.ry * rr;
        g.fillStyle = `rgba(${70 + Math.floor(rnd() * 30)},${100 + Math.floor(rnd() * 30)},66,${0.06 + rnd() * 0.08})`;
        g.beginPath();
        g.ellipse(x, y, 2.5 + rnd() * 4, 1.6 + rnd() * 2.6, rnd() * Math.PI, 0, Math.PI * 2);
        g.fill();
      }
    });

    // 珠江水波高光：沿折线河道法向撒点，沿切线画短高光
    const geo = ensureRiverGeometry();
    const samples = geo.main.samples;
    for (let i = 0; i < 280; i++) {
      const s = samples[Math.floor(rnd() * samples.length)];
      const lateral = (rnd() * 2 - 1) * 0.82 * s.halfW;
      const x = s.x + s.nx * lateral;
      const y = s.y + s.ny * lateral;
      g.save();
      g.translate(x, y);
      g.rotate(Math.atan2(s.ty, s.tx));
      g.strokeStyle = `rgba(238,244,236,${0.1 + rnd() * 0.14})`;
      g.lineWidth = 0.9;
      g.beginPath();
      g.moveTo(0, 0);
      g.quadraticCurveTo(6, -1.6, 12 + rnd() * 10, 0);
      g.stroke();
      g.restore();
    }

    // 桥面砖缝（横向刻线，沿桥轴旋转）
    ensureBridgeGeometry().forEach(b => {
      g.save();
      g.translate(b.cx, b.cy);
      g.rotate(b.canvasAngle);
      g.strokeStyle = "rgba(96,84,62,.2)";
      g.lineWidth = 0.8;
      for (let x = -b.len / 2 + 6; x < b.len / 2; x += 9) {
        g.beginPath();
        g.moveTo(x, -b.deckW / 2 + 4);
        g.lineTo(x, b.deckW / 2 - 4);
        g.stroke();
      }
      g.restore();
    });

    g.restore();
  }

  function offsetPolyline(pts, off) {
    // 简单法线偏移（路口处近似处理，细节纹理允许轻微误差）
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[Math.min(pts.length - 1, i + 1)];
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
      const len = Math.hypot(dx, dy) || 1;
      out.push([pts[i][0] - dy / len * off, pts[i][1] + dx / len * off]);
    }
    return out;
  }

  function drawPaper(g) {
    g.fillStyle = PAPER;
    g.fillRect(0, 0, W, H);

    const wash = g.createLinearGradient(0, 0, W, H);
    wash.addColorStop(0, "rgba(255,250,239,.62)");
    wash.addColorStop(0.38, "rgba(242,232,213,.18)");
    wash.addColorStop(0.72, "rgba(221,210,186,.25)");
    wash.addColorStop(1, "rgba(248,241,226,.4)");
    g.fillStyle = wash;
    g.fillRect(0, 0, W, H);

    // broad watercolour stains
    const stains = [
      [350, 280, 460, "rgba(202,173,125,.08)"],
      [2150, 450, 520, "rgba(154,174,144,.08)"],
      [1700, 1860, 530, "rgba(194,164,115,.07)"],
      [2800, 900, 380, "rgba(144,167,137,.07)"],
      [840, 1580, 450, "rgba(206,179,132,.06)"]
    ];
    stains.forEach((s, i) => {
      const r = g.createRadialGradient(s[0], s[1], 0, s[0], s[1], s[2]);
      r.addColorStop(0, s[3]);
      r.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = r;
      g.fillRect(0, 0, W, H);
    });

    // fine paper grain
    const rnd = mulberry32(9182);
    for (let i = 0; i < 3800; i++) {
      const x = rnd() * W;
      const y = rnd() * H;
      const a = rnd() * 0.055;
      g.fillStyle = `rgba(82,69,45,${a})`;
      g.fillRect(x, y, 1 + rnd() * 1.5, 1 + rnd() * 1.2);
    }
    for (let i = 0; i < 60; i++) {
      const x = rnd() * W;
      const y = rnd() * H;
      g.strokeStyle = `rgba(97,82,55,${0.018 + rnd() * 0.025})`;
      g.lineWidth = 0.7;
      g.beginPath();
      g.moveTo(x, y);
      g.bezierCurveTo(x + 20, y - 3, x + 42, y + 5, x + 70 + rnd() * 60, y - 2);
      g.stroke();
    }

    // very light survey grid
    g.save();
    g.strokeStyle = "rgba(72,88,63,.042)";
    g.lineWidth = 0.8;
    for (let x = 100; x < W; x += 128) {
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
    }
    for (let y = 90; y < H; y += 128) {
      g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
    }
    g.restore();
  }

  // ---------------------------------------------------------
  // Urban texture
  // ---------------------------------------------------------
  // 城市肌理：不再用固定分区矩形，改为按「街区距离 + 片区风格」铺满陆地。
  // 老城连排低层 / 天河珠江新城高层 / 石牌等城中村握手楼 / 沙面低层（沙面在岛屿层绘制）。
  const VILLAGE_ZONES = [
    // 2015–2017 仍在的城中村（真实位置；半径世界单位）
    { name: "石牌村", lat: 23.1335, lng: 113.3345, r: 78 },
    { name: "冼村", lat: 23.1240, lng: 113.3330, r: 52 },
    { name: "杨箕村", lat: 23.1270, lng: 113.3010, r: 44 },
    { name: "客村", lat: 23.0990, lng: 113.3170, r: 55 },
    { name: "康乐村", lat: 23.0870, lng: 113.3000, r: 62 },
    { name: "员村", lat: 23.1130, lng: 113.3550, r: 66 }
  ];
  let villageZones = null;

  function projectLatLng(lat, lng, fallbackX, fallbackY) {
    if (GEO && typeof GEO.project === "function") {
      const p = GEO.project(lat, lng);
      return { x: p.x, y: p.y };
    }
    return { x: fallbackX, y: fallbackY };
  }

  function getVillageZones() {
    if (villageZones) return villageZones;
    villageZones = VILLAGE_ZONES.map(z => {
      const p = projectLatLng(z.lat, z.lng, (z.lng - 113.19) / 0.209 * W, (23.192 - z.lat) / 0.132 * H);
      return { name: z.name, x: p.x, y: p.y, r: z.r };
    });
    return villageZones;
  }

  function villageZoneAt(x, y) {
    const zones = getVillageZones();
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if ((x - z.x) ** 2 + (y - z.y) ** 2 <= z.r * z.r) return z;
    }
    return null;
  }

  function insideAnyPark(x, y, pad) {
    const extra = pad || 0;
    for (let i = 0; i < D.PARKS.length; i++) {
      const p = D.PARKS[i];
      if (p.id === "ersha" || p.id === "shamian") continue;
      const dx = (x - p.x) / (p.rx + extra);
      const dy = (y - p.y) / (p.ry + extra);
      if (dx * dx + dy * dy <= 1) return true;
    }
    return false;
  }

  // 片区风格：old 老城连排 / modern 天河高层 / mixed 海珠混合 / village 握手楼
  function districtLabelAt(x, y) {
    if (Array.isArray(D.DISTRICTS_AT)) {
      const z = D.DISTRICTS_AT.find(entry => {
        try { return entry.test(x, y); } catch (e) { return false; }
      });
      if (z) return z.label || z.id || "";
    }
    let best = null;
    (D.DISTRICTS || []).forEach(d => {
      const dd = (x - d.x) ** 2 + (y - d.y) ** 2;
      if (!best || dd < best.d) best = { d: dd, d };
    });
    return best ? best.d.name : "";
  }

  function urbanStyleAt(x, y) {
    if (villageZoneAt(x, y)) return "village";
    const label = districtLabelAt(x, y);
    if (label.indexOf("天河") >= 0 || label.indexOf("黄埔") >= 0 || label.indexOf("珠江新城") >= 0) return "modern";
    if (label.indexOf("海珠") >= 0) return "mixed";
    if (label.indexOf("白云") >= 0) return "mixed";
    return "old";
  }

  function nearBridgeDeck(x, y, pad) {
    const geos = ensureBridgeGeometry();
    for (let i = 0; i < geos.length; i++) {
      const b = geos[i];
      const lx = (x - b.cx) * b.ux + (y - b.cy) * b.uy;
      const ly = (x - b.cx) * b.vx + (y - b.cy) * b.vy;
      if (Math.abs(lx) <= b.len / 2 + (pad || 0) && Math.abs(ly) <= b.deckW / 2 + (pad || 0)) return true;
    }
    return false;
  }

  // 建筑矩形与桥面/桥头引道相交（四角+中心采样）
  function rectNearBridgeDeck(x, y, w, h, pad) {
    const probes = [
      [x + w / 2, y + h / 2],
      [x, y], [x + w, y], [x, y + h], [x + w, y + h],
      [x + w / 2, y], [x + w / 2, y + h], [x, y + h / 2], [x + w, y + h / 2]
    ];
    for (let i = 0; i < probes.length; i++) {
      if (nearBridgeDeck(probes[i][0], probes[i][1], pad)) return true;
    }
    return false;
  }

  // 建筑矩形触碰江心洲
  function rectTouchesIsland(x, y, w, h) {
    const probes = [
      [x + w / 2, y + h / 2],
      [x, y], [x + w, y], [x, y + h], [x + w, y + h]
    ];
    for (let i = 0; i < probes.length; i++) {
      if (islandAt(probes[i][0], probes[i][1])) return true;
    }
    return false;
  }

  function drawUrban(g) {
    const rnd = mulberry32(20240618);
    const STEP_X = 58;
    const STEP_Y = 48;
    const corridors = getRoadCorridors();
    for (let gy = 60; gy < H - 60; gy += STEP_Y) {
      for (let gx = 56; gx < W - 56; gx += STEP_X) {
        const cx = gx + (rnd() - 0.5) * 12;
        const cy = gy + (rnd() - 0.5) * 10;
        const gate = rnd();
        if (isWater(cx, cy)) continue;
        if (islandAt(cx, cy)) continue;
        if (insideAnyPark(cx, cy, 6)) continue;
        const style = urbanStyleAt(cx, cy);
        if (style === "village") continue; // 城中村单独密排
        const accept = style === "modern" ? 0.62 : style === "mixed" ? 0.76 : 0.86;
        if (gate > accept) continue;
        const w = STEP_X * (0.62 + rnd() * 0.34);
        const h = STEP_Y * (0.62 + rnd() * 0.32);
        const bx = cx - w / 2;
        const by = cy - h / 2;
        // 桥面 / 桥头引道全部留空，保证过江可走
        if (rectNearBridgeDeck(bx, by, w, h, 30)) continue;
        if (rectTouchesIsland(bx, by, w, h)) continue;
        // 道路走廊（含桥面/桥头引道）：命中的块拆到走廊外，碎块 <6×6 丢弃，
        // 这样 3D 填充楼体不会压在路面上（2D 底图也不再靠路面色盖住楼块）。
        const pieces = splitRectOutsideCorridors(bx, by, w, h, corridors, MIN_BUILDING_SIZE, 5);
        if (!pieces.length) continue;
        for (let k = 0; k < pieces.length; k++) {
          const p = pieces[k];
          drawCityBlock(g, p.x, p.y, p.w, p.h, rnd, style);
        }
        if (rnd() < 0.14) drawTree(g, cx + w * 0.55, cy, 3.2 + rnd() * 2, rnd);
      }
    }

    // 城中村：密排握手楼 + 一线天巷道（楼块同样避让道路/巷道走廊）
    // W16：原网格 11×12 步距、楼块 7–12 单位 → 楼缝 0–5 单位，r=40/80 可走率只
    // 44.8%/45.2%（"看着有路走不通"）。步距放宽到 13/14、楼块收到 5.5–10 单位，
    // 保证楼与楼之间至少留 ≥3 单位的巷道（握手楼肌理保留，巷子真的能走）。
    getVillageZones().forEach(zone => {
      const zrnd = mulberry32(9100 + Math.round(zone.x));
      for (let gy = zone.y - zone.r; gy <= zone.y + zone.r; gy += 14) {
        for (let gx = zone.x - zone.r * 1.25; gx <= zone.x + zone.r * 1.25; gx += 15) {
          if ((gx - zone.x) ** 2 + (gy - zone.y) ** 2 > zone.r * zone.r * 1.2) continue;
          if (zrnd() > 0.8) continue;
          if (isWater(gx, gy)) continue;
          const vx = gx + (zrnd() - 0.5) * 2.4;
          const vy = gy + (zrnd() - 0.5) * 2.4;
          const vw = 5 + zrnd() * 2.8;
          const vh = 4.6 + zrnd() * 2.8;
          // 巷道（走廊）从楼块中间穿过时，7–12 单位的握手楼无法对半拆；
          // 优先把整块平移出巷道（握手楼沿巷道错位是真实的城中村肌理），
          // 平移不下再丢弃，保证巷道贯通且楼不压路。
          let pieces = splitRectOutsideCorridors(vx, vy, vw, vh, corridors, MIN_BUILDING_SIZE, 4);
          if (!pieces.length) {
            const shifted = shiftRectOutsideCorridors(
              { x: vx, y: vy, w: vw, h: vh }, corridors, 9
            );
            if (shifted) pieces = [{ x: shifted.x, y: shifted.y, w: vw, h: vh }];
          }
          for (let k = 0; k < pieces.length; k++) {
            const p = pieces[k];
            drawVillageBlock(g, p.x, p.y, p.w, p.h, zrnd);
          }
        }
      }
      // 巷口电线
      g.save();
      g.strokeStyle = "rgba(55,60,51,.30)";
      g.lineWidth = 0.55;
      for (let i = 0; i < 3; i++) {
        g.beginPath();
        g.moveTo(zone.x - zone.r * 0.9, zone.y - zone.r * 0.5 + i * 12);
        g.bezierCurveTo(zone.x - zone.r * 0.2, zone.y + zone.r * 0.3 + i * 8, zone.x + zone.r * 0.3, zone.y - zone.r * 0.4 + i * 10, zone.x + zone.r * 0.95, zone.y + zone.r * 0.35 + i * 6);
        g.stroke();
      }
      g.restore();
    });

    drawPocketGreens(g);

    // scattered street trees
    const trnd = mulberry32(771);
    for (let i = 0; i < 220; i++) {
      const x = 50 + trnd() * (W - 100);
      const y = 300 + trnd() * (H - 420);
      if (isWater(x, y) || insideAnyPark(x, y, 0)) continue;
      if (trnd() > 0.34) continue;
      drawTree(g, x, y, 4 + trnd() * 3.2, trnd);
    }
  }

  // 握手楼：小体量、奶油/灰砖色、紧贴巷道
  function drawVillageBlock(g, x, y, w, h, rnd) {
    buildingColliders.push({ x, y, w, h, tag: "village" });
    g.fillStyle = `rgba(${118 + Math.floor(rnd() * 40)},${112 + Math.floor(rnd() * 34)},${88 + Math.floor(rnd() * 28)},.7)`;
    g.fillRect(x + 1.4, y + 1.4, w, h);
    g.fillStyle = ["#cbbba3", "#c3b39c", "#d4c7b2", "#b8ad99"][Math.floor(rnd() * 4)];
    g.fillRect(x, y, w, h);
    g.strokeStyle = "rgba(90,75,51,.2)";
    g.lineWidth = 0.5;
    g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    if (rnd() < 0.28) {
      g.fillStyle = "rgba(154,65,47,.4)";
      g.fillRect(x + 1.4, y + 0.8, w * 0.4, 1.4);
    }
    // 天台水塔 / 晾衣杆
    if (rnd() < 0.3) {
      g.fillStyle = "rgba(124,132,120,.55)";
      g.beginPath();
      g.arc(x + w * (0.3 + rnd() * 0.4), y + h * (0.3 + rnd() * 0.4), 1.1, 0, Math.PI * 2);
      g.fill();
    }
  }

  function drawCityBlock(g, x, y, w, h, rnd, style) {
    const oldPalettes = ["#d8cbb4", "#d3c5ad", "#ded2bd", "#cbbda4", "#e1d5bf"];
    const modernPalettes = ["#d1d2c4", "#c9cfc4", "#dcd9cb", "#bec6bc", "#e0dccd"];
    const mixedPalettes = ["#d9cfbb", "#d0c5b0", "#ddd4c2", "#c8bca7"];
    const roofOld = ["#a77f69", "#987563", "#8b7565", "#b08a6e", "#8d8874", "#a68c6f"];
    const roofModern = ["#9ba69e", "#aeb5a8", "#8d9e97", "#b4b5a6"];
    const roofMixed = ["#a28b73", "#9a9f8f", "#b09278", "#8b9080"];
    let walls = oldPalettes;
    let roofs = roofOld;
    if (style === "modern") { walls = modernPalettes; roofs = roofModern; }
    if (style === "mixed") { walls = mixedPalettes; roofs = roofMixed; }

    g.save();
    g.globalAlpha = 0.88;
    const units = 1 + Math.floor(rnd() * 3);
    let cursorX = x;
    for (let i = 0; i < units; i++) {
      let uw = i === units - 1 ? x + w - cursorX : w * (0.3 + rnd() * 0.35);
      // 单元必须严格落在候选矩形内（收缩后可能只有 6 单位宽）：
      // 越界单元会让 3D 楼体重新压到路面上（__roadBuildingOverlaps ≠ 0）。
      uw = Math.min(uw, x + w - cursorX);
      if (!(uw > 0.5)) break;
      const uh = h * (0.55 + rnd() * 0.4);
      // 竖向错落同样留在候选矩形内。
      const uy = y + rnd() * (h - uh);
      buildingColliders.push({ x: cursorX, y: uy, w: uw, h: uh, tag: "urban" });
      // shadow
      g.fillStyle = "rgba(72,66,48,.13)";
      g.fillRect(cursorX + 3, uy + 3, uw, uh);
      // body / roof
      const wall = walls[Math.floor(rnd() * walls.length)];
      g.fillStyle = wall;
      g.fillRect(cursorX, uy, uw, uh);
      g.strokeStyle = "rgba(93,82,61,.28)";
      g.lineWidth = 0.7;
      g.strokeRect(cursorX + 0.5, uy + 0.5, uw - 1, uh - 1);
      // a coloured pitched-roof edge on some old buildings
      if (rnd() < 0.39) {
        g.fillStyle = roofs[Math.floor(rnd() * roofs.length)];
        g.globalAlpha = 0.56;
        g.fillRect(cursorX + 1.5, uy + 1.5, uw - 3, Math.min(4.5, uh * 0.23));
        g.globalAlpha = 0.88;
      }
      // roof details
      if (uw > 20 && uh > 13) {
        g.strokeStyle = "rgba(115,99,73,.24)";
        g.lineWidth = 0.6;
        g.beginPath();
        g.moveTo(cursorX + uw * 0.2, uy + uh * 0.62);
        g.lineTo(cursorX + uw * 0.8, uy + uh * 0.62);
        g.stroke();
        if (rnd() < 0.45) {
          g.fillStyle = "rgba(120,110,86,.18)";
          g.fillRect(cursorX + uw * 0.18, uy + uh * 0.2, 4, 4);
        }
        if (style !== "modern" && rnd() < 0.33) {
          g.strokeStyle = "rgba(91,76,54,.23)";
          g.strokeRect(cursorX + uw * 0.58, uy + uh * 0.18, uw * 0.25, uh * 0.28);
        }
      }
      cursorX += uw + 2 + rnd() * 3;
      if (cursorX > x + w - 4) break;
    }
    g.restore();
  }

  function drawTree(g, x, y, r, rnd) {
    const dark = rnd() < 0.35;
    g.save();
    g.fillStyle = "rgba(58,74,49,.13)";
    g.beginPath(); g.ellipse(x + 2, y + r * 0.65, r * 0.9, r * 0.55, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = dark ? "#6f876c" : "#819675";
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    g.fillStyle = "rgba(218,226,199,.25)";
    g.beginPath(); g.arc(x - r * 0.3, y - r * 0.3, r * 0.45, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "rgba(71,90,67,.34)";
    g.lineWidth = 0.6;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.stroke();
    g.restore();
  }

  function drawPocketGreens(g) {
    const rnd = mulberry32(50231);
    const spots = [];
    (D.PARKS || []).forEach(p => {
      if (p.id === "ersha" || p.id === "shamian" || p.type === "mountain") return;
      for (let k = 0; k < 2; k++) {
        const a = rnd() * Math.PI * 2;
        spots.push({
          x: p.x + Math.cos(a) * p.rx * 1.16,
          y: p.y + Math.sin(a) * p.ry * 1.1,
          rx: 24 + rnd() * 22,
          ry: 14 + rnd() * 12
        });
      }
    });
    (D.ROADS || []).forEach(r => {
      if (!r.major) return;
      const path = measureRoadPath(r.pts);
      for (let k = 0; k < 2; k++) {
        if (rnd() > 0.5) continue;
        const pt = pointAlong(path, 0.18 + rnd() * 0.64);
        const nx = -Math.sin(pt.angle), ny = Math.cos(pt.angle);
        const off = roadDrawW(r) / 2 + 16 + rnd() * 14;
        spots.push({ x: pt.x + nx * off, y: pt.y + ny * off, rx: 15 + rnd() * 13, ry: 9 + rnd() * 8 });
      }
    });
    const placed = [];
    spots.forEach(s => {
      if (isWater(s.x, s.y)) return;
      if (insideAnyPark(s.x, s.y, 2)) return;
      if (villageZoneAt(s.x, s.y)) return;
      if (placed.some(q => (q.x - s.x) ** 2 + (q.y - s.y) ** 2 < 88 * 88)) return;
      placed.push(s);
      g.save();
      smoothBlob(g, s.x, s.y, s.rx, s.ry, 8800 + placed.length, 18);
      g.fillStyle = "rgba(143,164,133,.72)";
      g.fill();
      g.strokeStyle = "rgba(92,117,84,.35)";
      g.lineWidth = 0.8;
      g.stroke();
      for (let j = 0; j < 7; j++) {
        const a = rnd() * Math.PI * 2;
        const rr = Math.sqrt(rnd()) * 0.8;
        drawTree(g, s.x + Math.cos(a) * s.rx * rr, s.y + Math.sin(a) * s.ry * rr, 2.2 + rnd() * 2.4, rnd);
      }
      g.restore();
    });
  }

  // ---------------------------------------------------------
  // Parks
  // ---------------------------------------------------------
  function drawParks(g) {
    const rnd = mulberry32(441);
    for (const p of D.PARKS) {
      // 沙面 / 二沙岛等沙洲由 drawIslands 用多边形绘制，公园层跳过
      if (p.id === "ersha" || p.id === "shamian") continue;
      drawPark(g, p, rnd);
    }
  }

  function drawPark(g, p, rnd) {
    g.save();
    if (p.type === "mountain") return drawMountainPark(g, p);
    if (p.type === "plaza") return drawPlazaPark(g, p);

    const pathSeed = p.x + p.y;
    // shadow / border
    smoothBlob(g, p.x + 2, p.y + 4, p.rx + 4, p.ry + 4, pathSeed + 3);
    g.fillStyle = "rgba(79,97,66,.14)";
    g.fill();
    smoothBlob(g, p.x, p.y, p.rx, p.ry, pathSeed);
    const gradient = g.createRadialGradient(p.x - p.rx * 0.3, p.y - p.ry * 0.35, 5, p.x, p.y, p.rx);
    gradient.addColorStop(0, p.type === "island" ? "#b5c0a4" : "#aab798");
    gradient.addColorStop(1, p.type === "island" ? "#93a484" : "#869b7d");
    g.fillStyle = gradient;
    g.fill();
    g.strokeStyle = "rgba(82,104,74,.45)";
    g.lineWidth = 1;
    g.stroke();

    if (p.type === "island") {
      g.strokeStyle = "rgba(228,211,177,.7)";
      g.lineWidth = 3;
      g.stroke();
    }

    // inner pathways
    g.save();
    smoothBlob(g, p.x, p.y, p.rx * 0.98, p.ry * 0.98, pathSeed);
    g.clip();
    g.strokeStyle = "rgba(244,235,215,.48)";
    g.lineWidth = 3.2;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(p.x - p.rx * 0.8, p.y + p.ry * 0.2);
    g.bezierCurveTo(p.x - p.rx * 0.2, p.y - p.ry * 0.4, p.x + p.rx * 0.1, p.y + p.ry * 0.55, p.x + p.rx * 0.9, p.y + p.ry * 0.1);
    g.stroke();
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(p.x - p.rx * 0.1, p.y - p.ry * 0.9);
    g.bezierCurveTo(p.x, p.y - p.ry * 0.1, p.x + p.rx * 0.3, p.y + p.ry * 0.2, p.x + p.rx * 0.2, p.y + p.ry * 0.9);
    g.stroke();

    // W3 湖面：显式 lakes 数据（真实位置/尺寸）；旧数据（无 lakes）保留合成湖兜底
    const lakes = Array.isArray(p.lakes) ? p.lakes : null;
    if (lakes && lakes.length) {
      lakes.forEach(lk => {
        const lake = g.createRadialGradient(lk.x - lk.rx * 0.25, lk.y - lk.ry * 0.25, 2, lk.x, lk.y, Math.max(lk.rx, lk.ry));
        lake.addColorStop(0, "#9fc2ba");
        lake.addColorStop(1, "#6f9c98");
        g.fillStyle = lake;
        g.beginPath();
        g.ellipse(lk.x, lk.y, lk.rx, lk.ry, 0, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = "rgba(239,233,213,.58)";
        g.lineWidth = 1.6;
        g.stroke();
        g.fillStyle = "rgba(244,237,218,.26)";
        g.beginPath(); g.ellipse(lk.x - lk.rx * 0.25, lk.y - lk.ry * 0.2, lk.rx * 0.3, Math.min(3.5, lk.ry * 0.12), -0.14, 0, Math.PI * 2); g.fill();
      });
    } else if (p.type === "lake") {
      const lx = p.x - p.rx * 0.18;
      const ly = p.y + p.ry * 0.1;
      const lake = g.createRadialGradient(lx - 10, ly - 10, 2, lx, ly, p.rx * 0.55);
      lake.addColorStop(0, "#9fc2ba");
      lake.addColorStop(1, "#6f9c98");
      g.fillStyle = lake;
      smoothBlob(g, lx, ly, p.rx * 0.45, p.ry * 0.36, pathSeed + 8);
      g.fill();
      g.strokeStyle = "rgba(239,233,213,.58)";
      g.lineWidth = 1.6;
      g.stroke();
      g.fillStyle = "rgba(244,237,218,.26)";
      g.beginPath(); g.ellipse(lx - 12, ly - 3, p.rx * 0.17, 3.5, -0.14, 0, Math.PI * 2); g.fill();
    }

    // trees（不种在湖面里）
    const count = p.type === "campus" ? 35 : 26;
    for (let i = 0; i < count; i++) {
      const a = rnd() * Math.PI * 2;
      const r = Math.sqrt(rnd()) * 0.85;
      const tx = p.x + Math.cos(a) * p.rx * r;
      const ty = p.y + Math.sin(a) * p.ry * r;
      if (isLakeWater(tx, ty)) continue;
      drawTree(g, tx, ty, 3.8 + rnd() * 4.6, rnd);
    }

    if (p.type === "campus") {
      for (let i = 0; i < 7; i++) {
        const bx = p.x - p.rx * 0.45 + (i % 4) * 40 + rnd() * 8;
        const by = p.y - p.ry * 0.2 + Math.floor(i / 4) * 45 + rnd() * 5;
        g.fillStyle = "rgba(138,83,62,.7)";
        g.fillRect(bx, by, 25, 11);
        g.fillStyle = "rgba(98,128,104,.7)";
        g.fillRect(bx + 2, by + 2, 21, 3.5);
      }
    }

    // shrub rings
    g.strokeStyle = "rgba(212,224,194,.24)";
    g.lineWidth = 6;
    g.beginPath();
    g.ellipse(p.x + 2, p.y, p.rx * 0.94, p.ry * 0.9, 0, 0.2, 2.2);
    g.stroke();
    g.restore();

    // name engraved on map, small
    g.fillStyle = "rgba(54,78,58,.5)";
    g.font = '600 10px "Songti SC","SimSun",serif';
    g.textAlign = "center";
    g.fillText(p.name, p.x, p.y + p.ry + 16);
    g.restore();
  }

  function drawMountainPark(g, p) {
    g.save();
    // soft field
    smoothBlob(g, p.x, p.y, p.rx, p.ry, 33341, 36);
    const grad = g.createRadialGradient(p.x - 90, p.y - 100, 20, p.x, p.y, p.rx);
    grad.addColorStop(0, "#aebc9f");
    grad.addColorStop(0.6, "#91a484");
    grad.addColorStop(1, "#7b9276");
    g.fillStyle = grad;
    g.fill();
    g.strokeStyle = "rgba(83,106,77,.34)";
    g.lineWidth = 1.2;
    g.stroke();

    const rnd = mulberry32(88231);
    // contour terraces
    for (let i = 0; i < 8; i++) {
      g.beginPath();
      g.ellipse(p.x - 20 + rnd() * 30, p.y + 4 + rnd() * 24, p.rx * (0.18 + i * 0.065), p.ry * (0.16 + i * 0.06), -0.16, 0, Math.PI * 2);
      g.strokeStyle = `rgba(226,233,206,${0.12 + rnd() * 0.1})`;
      g.lineWidth = 1;
      g.stroke();
    }
    // three hills
    const hills = [
      [p.x - 140, p.y + 20, 172, 100],
      [p.x + 20, p.y - 8, 205, 122],
      [p.x + 180, p.y + 24, 148, 90]
    ];
    hills.forEach((hh, i) => {
      smoothBlob(g, hh[0], hh[1], hh[2], hh[3], 112 + i, 24);
      g.fillStyle = i === 1 ? "rgba(111,135,102,.44)" : "rgba(121,145,111,.34)";
      g.fill();
      g.strokeStyle = "rgba(74,99,71,.18)";
      g.lineWidth = 0.9;
      g.stroke();
      // ridge strokes
      g.beginPath();
      g.moveTo(hh[0] - hh[2] * 0.55, hh[1] + 12);
      g.quadraticCurveTo(hh[0] - hh[2] * 0.08, hh[1] - hh[3] * 0.4, hh[0] + hh[2] * 0.52, hh[1] + 8);
      g.stroke();
    });
    // winding trails
    g.strokeStyle = "rgba(242,234,213,.55)";
    g.lineWidth = 2.2;
    g.setLineDash([5, 5]);
    g.beginPath();
    g.moveTo(p.x + 260, p.y + 180);
    g.bezierCurveTo(p.x + 120, p.y + 95, p.x + 90, p.y + 65, p.x - 20, p.y - 55);
    g.bezierCurveTo(p.x - 100, p.y - 115, p.x - 170, p.y - 122, p.x - 240, p.y - 160);
    g.stroke();
    g.setLineDash([]);
    // trees
    for (let i = 0; i < 85; i++) {
      const a = rnd() * Math.PI * 2;
      const r = Math.sqrt(rnd()) * 0.93;
      drawTree(g, p.x + Math.cos(a) * p.rx * r, p.y + Math.sin(a) * p.ry * r, 2.8 + rnd() * 4.2, rnd);
    }
    // cloud wisps
    g.strokeStyle = "rgba(249,244,230,.42)";
    g.lineWidth = 3;
    g.lineCap = "round";
    for (let i = 0; i < 4; i++) {
      const cx = p.x - 180 + rnd() * 360;
      const cy = p.y - 80 + rnd() * 130;
      g.beginPath();
      g.moveTo(cx - 30, cy);
      g.bezierCurveTo(cx - 12, cy - 8, cx + 8, cy + 5, cx + 34, cy - 2);
      g.stroke();
    }
    g.fillStyle = "rgba(48,77,55,.46)";
    g.font = '600 10px "Songti SC","SimSun",serif';
    g.textAlign = "center";
    g.fillText(p.name, p.x, p.y + p.ry + 15);
    g.restore();
  }

  function drawPlazaPark(g, p) {
    g.save();
    g.fillStyle = "rgba(80,100,74,.14)";
    rr(g, p.x - p.rx + 3, p.y - p.ry + 4, p.rx * 2, p.ry * 2, 6);
    g.fill();
    g.fillStyle = "#e6ddc8";
    rr(g, p.x - p.rx, p.y - p.ry, p.rx * 2, p.ry * 2, 5);
    g.fill();
    g.strokeStyle = "rgba(114,102,77,.28)";
    g.lineWidth = 1;
    g.stroke();
    // paving grid
    g.save();
    rr(g, p.x - p.rx, p.y - p.ry, p.rx * 2, p.ry * 2, 5);
    g.clip();
    g.strokeStyle = "rgba(154,140,111,.22)";
    g.lineWidth = 0.7;
    for (let x = p.x - p.rx; x < p.x + p.rx; x += 17) {
      g.beginPath(); g.moveTo(x, p.y - p.ry); g.lineTo(x + 30, p.y + p.ry); g.stroke();
    }
    for (let y = p.y - p.ry; y < p.y + p.ry; y += 16) {
      g.beginPath(); g.moveTo(p.x - p.rx, y); g.lineTo(p.x + p.rx, y); g.stroke();
    }
    // lawn ellipses
    g.fillStyle = "#a9b898";
    g.beginPath(); g.ellipse(p.x - 82, p.y + 5, 26, 19, -0.2, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.ellipse(p.x + 82, p.y + 8, 29, 17, 0.25, 0, Math.PI * 2); g.fill();
    // central pool
    g.fillStyle = "#9ebebb";
    g.beginPath(); g.ellipse(p.x, p.y + 1, 46, 22, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "rgba(244,236,215,.7)";
    g.lineWidth = 1.8;
    g.stroke();
    g.fillStyle = "rgba(240,234,216,.23)";
    g.beginPath(); g.ellipse(p.x - 10, p.y - 5, 20, 4, -0.12, 0, Math.PI * 2); g.fill();
    // little people dots
    const rnd = mulberry32(612);
    for (let i = 0; i < 20; i++) {
      g.fillStyle = "rgba(86,82,66,.42)";
      g.beginPath(); g.arc(p.x - 110 + rnd() * 220, p.y - 55 + rnd() * 105, 1.2, 0, Math.PI * 2); g.fill();
    }
    g.restore();
    g.fillStyle = "rgba(54,78,58,.52)";
    g.font = '600 10px "Songti SC","SimSun",serif';
    g.textAlign = "center";
    g.fillText(p.name, p.x, p.y + p.ry + 16);
    g.restore();
  }

  function drawIslandPath(g, pts) {
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.closePath();
  }

  // 江心洲：由 D.RIVER.islands 多边形覆盖水面（沙面 / 二沙岛 / 海心沙）
  function drawIslands(g) {
    const geo = ensureRiverGeometry();
    const rnd = mulberry32(9182);
    geo.islands.forEach(isl => {
      const pts = isl.pts;
      const id = String(isl.id || "");
      const name = isl.name || "";
      const isShamian = id.indexOf("shamian") >= 0 || name.indexOf("沙面") >= 0;
      const isHaixinsha = id.indexOf("haixinsha") >= 0 || name.indexOf("海心沙") >= 0;
      let xs = 0, ys = 0;
      pts.forEach(p => { xs += p[0]; ys += p[1]; });
      const cx = xs / pts.length, cy = ys / pts.length;
      g.save();
      // 沙洲投影阴影
      g.save();
      g.translate(3, 6);
      drawIslandPath(g, pts);
      g.fillStyle = "rgba(37,77,75,.20)";
      g.fill();
      g.restore();
      // 岛缘水线：真实沙基涌等窄水道示意（描边一半被陆地覆盖，只留外侧水环）
      drawIslandPath(g, pts);
      g.strokeStyle = "rgba(108,152,148,.95)";
      g.lineWidth = 6;
      g.stroke();
      // 陆地底色
      drawIslandPath(g, pts);
      if (isShamian) {
        const grad = g.createLinearGradient(cx, cy - 60, cx, cy + 60);
        grad.addColorStop(0, "#d9cdb2");
        grad.addColorStop(1, "#c9bda3");
        g.fillStyle = grad;
      } else if (isHaixinsha) {
        g.fillStyle = "#ded5bd";
      } else {
        const grad = g.createRadialGradient(cx - 40, cy - 20, 5, cx, cy, 200);
        grad.addColorStop(0, "#b7c0a7");
        grad.addColorStop(1, "#9daf94");
        g.fillStyle = grad;
      }
      g.fill();
      g.strokeStyle = "rgba(238,229,208,.75)";
      g.lineWidth = 2.2;
      g.stroke();

      // 岛内细节（裁剪在岛形内）
      g.save();
      drawIslandPath(g, pts);
      g.clip();
      if (isShamian) {
        // 沙面：2–3 层欧式建筑群 + 榕树 + 江边步道
        for (let gy = cy - 42; gy <= cy + 42; gy += 15) {
          for (let gx = cx - 100; gx <= cx + 100; gx += 19) {
            if (rnd() > 0.68) continue;
            const bx = gx + (rnd() - 0.5) * 5;
            const by = gy + (rnd() - 0.5) * 4;
            const w = 9 + rnd() * 6, h = 8 + rnd() * 5;
            g.fillStyle = ["#e2d3b6", "#d8c3a2", "#e8dcc4", "#ddcdb0"][Math.floor(rnd() * 4)];
            g.fillRect(bx, by, w, h);
            g.strokeStyle = "rgba(112,95,68,.32)";
            g.lineWidth = 0.5;
            g.strokeRect(bx + 0.4, by + 0.4, w - 0.8, h - 0.8);
            if (rnd() < 0.3) {
              g.fillStyle = "rgba(169,80,58,.5)";
              g.fillRect(bx + 1, by + 0.8, w * 0.6, 1.3);
            }
          }
        }
        for (let i = 0; i < 16; i++) {
          drawTree(g, cx - 115 + rnd() * 230, cy - 50 + rnd() * 100, 4 + rnd() * 4, rnd);
        }
        g.strokeStyle = "rgba(244,236,216,.55)";
        g.lineWidth = 2.6;
        g.beginPath();
        g.moveTo(cx - 115, cy + 42);
        g.quadraticCurveTo(cx, cy + 54, cx + 112, cy + 38);
        g.stroke();
      } else if (isHaixinsha) {
        // 海心沙：看台环 + 两片帆棚 + 旗列
        g.strokeStyle = "rgba(150,140,116,.45)";
        g.lineWidth = 1;
        for (let i = 1; i <= 3; i++) {
          g.beginPath();
          g.ellipse(cx, cy, 44 - i * 8, 22 - i * 4, -0.05, 0, Math.PI * 2);
          g.stroke();
        }
        g.fillStyle = "rgba(236,228,208,.9)";
        [[-30, -3, -16, -20, 2, -5], [6, -4, 14, -18, 26, -2]].forEach(s => {
          g.beginPath();
          g.moveTo(cx + s[0], cy + s[1]);
          g.quadraticCurveTo(cx + (s[0] + s[2]) / 2 + 2, cy + s[3] - 2, cx + s[4], cy + s[5]);
          g.lineTo(cx + s[0] + 3, cy + s[1] + 1);
          g.closePath();
          g.fill();
          g.strokeStyle = "rgba(118,128,112,.5)";
          g.lineWidth = 0.5;
          g.stroke();
        });
        for (let i = 0; i < 10; i++) {
          g.fillStyle = ["#b5543f", "#d1a54d", "#5f8778", "#6d8496"][i % 4];
          g.fillRect(cx - 50 + i * 11, cy + 30, 4, 2.6);
        }
      } else {
        // 二沙岛：绿地公园 + 环岛路 + 场馆体量
        g.strokeStyle = "rgba(247,240,224,.5)";
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(cx - 160, cy + 4);
        g.quadraticCurveTo(cx, cy - 18, cx + 158, cy + 3);
        g.stroke();
        for (let i = 0; i < 34; i++) {
          drawTree(g, cx - 160 + rnd() * 320, cy - 34 + rnd() * 70, 2.4 + rnd() * 2.6, rnd);
        }
        g.fillStyle = "rgba(214,206,186,.9)";
        g.fillRect(cx - 58, cy - 8, 26, 12);
        g.fillRect(cx + 34, cy - 10, 30, 13);
        g.strokeStyle = "rgba(110,100,78,.4)";
        g.lineWidth = 0.6;
        g.strokeRect(cx - 58, cy - 8, 26, 12);
        g.strokeRect(cx + 34, cy - 10, 30, 13);
      }
      g.restore();

      // 岛名
      g.fillStyle = "rgba(60,82,64,.5)";
      g.font = '500 8px "Songti SC","SimSun",serif';
      g.textAlign = "center";
      g.fillText(name || "二沙岛", cx, cy + 52);
      g.restore();
    });
  }

  // ---------------------------------------------------------
  // Roads
  // ---------------------------------------------------------
  // 道路视觉宽度：新数据里 D.ROADS[].w 是「真实米 × 0.1496」世界单位（≈1.8–6），
  // 乘回 ≈6.7 的系数以保持旧手绘风的道路粗细；旧数据 w 本就是视觉宽度。
  function roadDrawW(r) {
    if (!r) return 14;
    let w = finiteNumber(r.w, 4);
    if (w < 9) w = clamp(w * ROAD_VISUAL_SCALE, 8, 38);
    else w = clamp(w, 6, 44);
    return w * (r.major ? 1 : 0.9);
  }

  let roadLabelCache = null;
  function roadLabels() {
    if (roadLabelCache) return roadLabelCache;
    const list = [];
    (D.ROADS || []).forEach((r, i) => {
      if (!r.name || !Array.isArray(r.pts) || r.pts.length < 2) return;
      const path = measureRoadPath(r.pts);
      if (!path.total) return;
      for (let k = 0; k < 4; k++) {
        const frac = 0.26 + ((i * 31 + k * 23) % 48) / 100;
        const p = pointAlong(path, frac);
        if (isWater(p.x, p.y)) continue;
        let a = p.angle;
        if (a > Math.PI / 2) a -= Math.PI;
        else if (a < -Math.PI / 2) a += Math.PI;
        list.push({ text: r.name, x: p.x, y: p.y, a });
        break;
      }
    });
    roadLabelCache = list;
    return list;
  }

  function drawRoads(g) {
    g.save();
    g.lineCap = "round";
    g.lineJoin = "round";
    // minor lanes
    D.MINOR_LANES.forEach(lane => {
      if (!lane || !lane.pts || lane.pts.length < 2) return;
      const lw = finiteNumber(lane.w, 6);
      line(g, lane.pts);
      g.strokeStyle = "rgba(115,103,79,.15)";
      g.lineWidth = lw + 2.6;
      g.stroke();
      line(g, lane.pts);
      g.strokeStyle = "rgba(246,239,224,.7)";
      g.lineWidth = lw;
      g.stroke();
    });
    // all named roads, quiet outer edge and light centre
    D.ROADS.forEach(r => {
      if (!r.pts || r.pts.length < 2) return;
      const rw = roadDrawW(r);
      line(g, r.pts);
      g.strokeStyle = "rgba(111,99,76,.17)";
      g.lineWidth = rw + 4;
      g.stroke();
      line(g, r.pts);
      g.strokeStyle = r.major ? "#f3ecdb" : "#f1ead8";
      g.lineWidth = rw;
      g.stroke();
      line(g, r.pts);
      g.strokeStyle = "rgba(255,252,242,.62)";
      g.lineWidth = Math.max(2, rw - 6);
      g.stroke();
      if (r.major) {
        line(g, r.pts);
        g.strokeStyle = "rgba(177,150,103,.45)";
        g.lineWidth = 1;
        g.setLineDash([8, 12]);
        g.stroke();
        g.setLineDash([]);
      }
    });

    // 路名标签：沿 D.ROADS 折线自动取点，文字方向跟随道路走向
    g.font = '500 8px "PingFang SC","Microsoft YaHei",sans-serif';
    g.textAlign = "center";
    g.textBaseline = "middle";
    roadLabels().forEach(l => {
      g.save();
      g.translate(l.x, l.y);
      g.rotate(l.a);
      g.strokeStyle = "rgba(246,240,226,.8)";
      g.lineWidth = 3.2;
      g.strokeText(l.text, 0, 0);
      g.fillStyle = "rgba(113,101,77,.62)";
      g.fillText(l.text, 0, 0);
      g.restore();
    });
    g.restore();
  }

  // ---------------------------------------------------------
  // River, bridges
  // ---------------------------------------------------------
  function drawRiver(g) {
    const rnd = mulberry32(5511);
    const geo = ensureRiverGeometry();
    const main = geo.main;
    g.save();

    // 河岸投影阴影
    riverPath(g, 13);
    g.strokeStyle = "rgba(77,108,99,.18)";
    g.lineWidth = 18;
    g.stroke();

    // 河面渐变：按整条河道南北跨度取纵向渐变（适配折线走向）
    let yMin = Infinity;
    let yMax = -Infinity;
    main.samples.forEach(s => {
      yMin = Math.min(yMin, s.y - s.halfW);
      yMax = Math.max(yMax, s.y + s.halfW);
    });
    riverPath(g);
    g.save();
    g.clip();
    const grad = g.createLinearGradient(0, yMin - 20, 0, yMax + 20);
    grad.addColorStop(0, "#99bdb5");
    grad.addColorStop(0.25, RIVER_LIGHT);
    grad.addColorStop(0.56, "#78a4a1");
    grad.addColorStop(1, RIVER_DARK);
    g.fillStyle = grad;
    g.fillRect(0, yMin - 40, W, yMax - yMin + 80);

    // 水面高光
    const glow = g.createLinearGradient(0, yMin, 0, yMax);
    glow.addColorStop(0, "rgba(235,235,208,.15)");
    glow.addColorStop(0.4, "rgba(237,239,217,.03)");
    glow.addColorStop(1, "rgba(38,93,94,.15)");
    g.fillStyle = glow;
    g.fillRect(0, yMin - 10, W, yMax - yMin + 20);

    // 水波（沿折线切线方向）
    for (let i = 0; i < 260; i++) {
      const s = main.samples[Math.floor(rnd() * main.samples.length)];
      const lateral = (rnd() * 2 - 1) * 0.82 * s.halfW;
      const x = s.x + s.nx * lateral;
      const y = s.y + s.ny * lateral;
      const len = 5 + rnd() * 30;
      g.save();
      g.translate(x, y);
      g.rotate(Math.atan2(s.ty, s.tx));
      g.strokeStyle = rnd() < 0.1 ? "rgba(241,238,215,.28)" : "rgba(223,234,216,.15)";
      g.lineWidth = 0.7 + rnd() * 0.9;
      g.beginPath();
      g.moveTo(0, 0);
      g.bezierCurveTo(len * 0.3, -1.8, len * 0.7, 1.8, len, -0.6);
      g.stroke();
      g.restore();
    }
    // 南岸深色带
    g.fillStyle = "rgba(44,90,90,.12)";
    for (let i = 2; i < main.samples.length - 2; i += 6) {
      const s = main.samples[i];
      g.beginPath();
      g.ellipse(
        s.x - s.nx * s.halfW * 0.55,
        s.y - s.ny * s.halfW * 0.55,
        60, 11,
        Math.atan2(s.ty, s.tx),
        0, Math.PI * 2
      );
      g.fill();
    }
    // 河名（沿中心线三处，方向跟随河流切线）
    g.font = '400 42px "STKaiti","KaiTi","Songti SC",serif';
    g.fillStyle = "rgba(239,238,216,.28)";
    g.textAlign = "center";
    g.textBaseline = "middle";
    [0.14, 0.48, 0.82].forEach(t => {
      const s = riverSampleAt(t);
      if (!s) return;
      g.save();
      g.translate(s.x, s.y);
      g.rotate(Math.atan2(s.ty, s.tx));
      g.fillText("珠  江", 0, 0);
      g.restore();
    });
    const midSample = riverSampleAt(0.5);
    if (midSample) {
      g.save();
      g.translate(midSample.x, midSample.y + 30);
      g.rotate(Math.atan2(midSample.ty, midSample.tx));
      g.font = '400 8px "Helvetica Neue",sans-serif';
      g.fillStyle = "rgba(238,236,217,.27)";
      g.fillText("P E A R L   R I V E R", 0, 0);
      g.restore();
    }
    g.restore(); // clip

    // 二沙岛南北航道：与主河道同色系
    geo.channels.forEach(ch => {
      riverBandPath(g, ch.line, 0);
      g.fillStyle = "rgba(118,160,157,.8)";
      g.fill();
      riverBandPath(g, ch.line, 0);
      g.strokeStyle = "rgba(71,97,84,.26)";
      g.lineWidth = 1.2;
      g.stroke();
    });

    // 河岸线
    riverPath(g);
    g.strokeStyle = "rgba(71,97,84,.55)";
    g.lineWidth = 2;
    g.stroke();
    // 岸边芦苇 / 小树
    for (let i = 0; i < 80; i++) {
      const s = main.samples[Math.floor(rnd() * main.samples.length)];
      const sign = rnd() < 0.5 ? 1 : -1;
      const x = s.x + s.nx * sign * (s.halfW + 4);
      const y = s.y + s.ny * sign * (s.halfW + 4);
      if (isWater(x, y)) continue;
      g.strokeStyle = "rgba(79,100,74,.36)";
      g.lineWidth = 0.8;
      g.beginPath();
      g.moveTo(x, y + 3);
      g.quadraticCurveTo(x + 2, y - 4, x + (rnd() - 0.5) * 7, y - 8 - rnd() * 5);
      g.stroke();
    }
    // 桥墩周围涟漪
    ensureBridgeGeometry().forEach(b => {
      g.strokeStyle = "rgba(232,238,217,.27)";
      g.lineWidth = 1;
      [-0.5, 0.5].forEach(f => {
        const px = b.cx - b.ux * b.len * f;
        const py = b.cy - b.uy * b.len * f;
        g.beginPath();
        g.ellipse(px, py, b.deckW * 1.1, 8, b.canvasAngle, 0, Math.PI * 2);
        g.stroke();
      });
    });
    g.restore();
  }

  // 桥头短引道：把桥面两端接到最近同岸道路端点/路面上（≤20 单位）。
  // 宽度取桥面宽与所接道路视觉宽度的较小值，画法与主路一致（浅色铺装 + 中线）。
  function drawBridgeApproach(g, from, target, deckW) {
    if (!target) return;
    const laneW = clamp(Math.min(deckW, roadDrawW(target.road)), 8, 26);
    const pts = [[from.x, from.y], [target.x, target.y]];
    if (Math.hypot(target.x - from.x, target.y - from.y) < 0.08) return;
    g.save();
    g.lineCap = "round";
    g.lineJoin = "round";
    line(g, pts);
    g.strokeStyle = "rgba(111,99,76,.18)";
    g.lineWidth = laneW + 4;
    g.stroke();
    line(g, pts);
    g.strokeStyle = "#efe6d2";
    g.lineWidth = laneW;
    g.stroke();
    line(g, pts);
    g.strokeStyle = "rgba(255,252,242,.55)";
    g.lineWidth = Math.max(2, laneW - 6);
    g.stroke();
    g.restore();
  }

  // 跨江桥：桥面按 BRIDGES 的 x,y,angle 绘制（canvasAngle = 桥轴方向），
  // 两端各生成短引道接到最近两岸道路端点（≤20 单位），桥头区域已由道路走廊
  // 避让（drawUrban 不生成建筑）保证无楼体。
  function drawBridges(g) {
    const geos = ensureBridgeGeometry();
    const approaches = bridgeApproaches();
    g.save();
    // 先铺引道，桥面随后覆盖接头处，保证连接处不露缝
    geos.forEach((b, bi) => {
      const ap = approaches[bi];
      if (!ap) return;
      drawBridgeApproach(g, b.northEnd, ap.north, b.deckW);
      drawBridgeApproach(g, b.southEnd, ap.south, b.deckW);
    });
    geos.forEach(b => {
      const L = b.len, DW = b.deckW;
      g.save();
      g.translate(b.cx, b.cy);
      g.rotate(b.canvasAngle);
      // 水面投影
      g.fillStyle = "rgba(37,69,68,.22)";
      rr(g, -L / 2 + 5, -DW / 2 + 6, L, DW, 3);
      g.fill();
      // 桥面
      rr(g, -L / 2, -DW / 2, L, DW, 2);
      g.fillStyle = "#e5dabf";
      g.fill();
      g.strokeStyle = "rgba(110,96,70,.42)";
      g.lineWidth = 1.1;
      g.stroke();
      // 车行道
      const inset = Math.min(11, DW * 0.24);
      g.fillStyle = "#f5eddc";
      g.fillRect(-L / 2, -DW / 2 + inset, L, DW - inset * 2);
      g.strokeStyle = "rgba(121,106,80,.25)";
      g.lineWidth = 0.7;
      [-1, 1].forEach(side => {
        g.beginPath();
        g.moveTo(-L / 2, side * (DW / 2 - inset));
        g.lineTo(L / 2, side * (DW / 2 - inset));
        g.stroke();
      });
      // 中央虚线
      g.setLineDash([7, 9]);
      g.strokeStyle = "rgba(173,144,91,.55)";
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(-L / 2 + 4, 0); g.lineTo(L / 2 - 4, 0); g.stroke();
      g.setLineDash([]);
      // 栏杆
      g.strokeStyle = "rgba(87,78,58,.55)";
      g.lineWidth = 1.3;
      [-1, 1].forEach(side => {
        g.beginPath();
        g.moveTo(-L / 2 + 3, side * (DW / 2 - 2));
        g.lineTo(L / 2 - 3, side * (DW / 2 - 2));
        g.stroke();
      });
      // 海珠桥钢桁架
      if (b.id === "haizhu") {
        g.strokeStyle = "rgba(96,84,62,.32)";
        g.lineWidth = 0.8;
        for (let x = -L / 2 + 10; x < L / 2 - 8; x += 19) {
          [-1, 1].forEach(side => {
            const y0 = side * (DW / 2 - 2);
            const y1 = side * (DW / 2 - 8);
            g.beginPath();
            g.moveTo(x, y0);
            g.lineTo(x + 9, (y0 + y1) / 2);
            g.lineTo(x, y1);
            g.stroke();
          });
        }
      }
      g.restore();

      // 桥名：放在桥侧面，文字沿桥轴方向
      if (b.name) {
        g.save();
        g.translate(b.cx + b.vx * (DW / 2 + 12), b.cy + b.vy * (DW / 2 + 12));
        let rot = b.canvasAngle;
        if (rot > Math.PI / 2 || rot < -Math.PI / 2) rot += Math.PI;
        g.rotate(rot);
        g.font = '500 8px "Songti SC","SimSun",serif';
        g.fillStyle = "rgba(89,79,60,.68)";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(b.name, 0, 0);
        g.restore();
      }
    });
    g.restore();
  }

  // ---------------------------------------------------------
  // Public transport lines drawn onto the paper map
  // ---------------------------------------------------------
  function drawTransit(g) {
    if (!D.TRANSIT_LINES || !D.TRANSIT_STOPS) return;
    if (!transitStopMap) {
      transitStopMap = {};
      D.TRANSIT_STOPS.forEach(s => { transitStopMap[s.id] = s; });
    }
    g.save();
    g.lineCap = "round";
    g.lineJoin = "round";
    D.TRANSIT_LINES.forEach(transitLine => {
      const pts = transitLine.stops.map(id => transitStopMap[id]).filter(Boolean).map(s => [s.x, s.y]);
      if (pts.length < 2) return;
      const metro = transitLine.mode === "metro";
      // A pale paper halo keeps the coloured line legible over blocks.
      line(g, pts);
      g.strokeStyle = "rgba(248,242,229,.62)";
      g.lineWidth = metro ? 5.4 : 4;
      g.stroke();
      line(g, pts);
      g.strokeStyle = transitLine.color;
      g.globalAlpha = metro ? 0.62 : 0.34;
      g.lineWidth = metro ? 2.2 : 1.35;
      g.setLineDash(metro ? [] : [6, 8]);
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha = 1;
      // line label at the middle of the route
      const a = pts[Math.floor(pts.length / 2) - 1];
      const b = pts[Math.floor(pts.length / 2)];
      if (a && b) {
        const mx = (a[0] + b[0]) / 2;
        const my = (a[1] + b[1]) / 2;
        const label = transitLine.short;
        g.font = '600 7px "PingFang SC","Microsoft YaHei",sans-serif';
        const tw = g.measureText(label).width + 10;
        g.fillStyle = "rgba(249,243,231,.94)";
        rr(g, mx - tw / 2, my - 13, tw, 13, 6);
        g.fill();
        g.strokeStyle = transitLine.color;
        g.lineWidth = 0.8;
        g.stroke();
        g.fillStyle = transitLine.color;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(label, mx, my - 6.5);
      }
    });
    // station rings
    D.TRANSIT_STOPS.forEach(stop => {
      g.beginPath();
      g.arc(stop.x, stop.y, 3.8, 0, Math.PI * 2);
      g.fillStyle = "rgba(248,242,229,.92)";
      g.fill();
      g.strokeStyle = stop.modes.includes("metro") ? "#426c70" : "#8b7445";
      g.lineWidth = 1.1;
      g.stroke();
      if (stop.modes.includes("metro")) {
        g.beginPath();
        g.arc(stop.x, stop.y, 1.6, 0, Math.PI * 2);
        g.fillStyle = "#426c70";
        g.fill();
      } else {
        g.fillStyle = "#8b7445";
        g.fillRect(stop.x - 1.4, stop.y - 1.4, 2.8, 2.8);
      }
    });
    g.restore();
  }

  // ---------------------------------------------------------
  // Landmarks
  // ---------------------------------------------------------
  const LANDMARK_DRAW_FNS = {
    station: drawStation,
    ancestral: drawAncestral,
    fiveRams: drawFiveRams,
    hall: drawHall,
    arcade: drawArcade,
    alley: drawAlley,
    arch: drawArch,
    shamian: drawShamian,
    cbd: drawCBD,
    stadium: drawStadium,
    village: drawVillage,
    plaza: drawPlazaIcon,
    tower: drawTower,
    expo: drawExpo,
    gate: drawGate,
    mountain: drawMountainIcon,
    zhenhai: drawZhenhai,
    cathedral: drawCathedral,
    customs: drawCustoms,
    haixinsha: drawHaixinsha,
    opera: drawOpera,
    lake: function () {}
  };

  // ---- W2：2D 地标图标尺寸与碰撞 footprint 对齐 -------------------------
  // 旧图标是「1 世界单位 ≈ 1 米」的手绘立面示意（乘 6.7 的绘制层比例），
  // 而 D.LANDMARKS.footprint 是「真实米 × 0.14955」的碰撞占地，两者相差 3–48 倍：
  // 图标区可穿行、互相压盖，广州塔图标甚至越到北岸压住珠江与珠江新城。
  // 这里先用一个「边界记录 canvas」量出每个图标的实际绘制包围盒，再统一缩放到
  // footprint 的 ≤1.6 倍（水平方向=地面占地；立面类图标的高度允许上浮到 4 倍，
  // 但不允许越过所在岸线），保留地标可辨识度（缩放后仍有约 10–70 单位大小）。
  const LM_ICON_MAX_WIDTH_RATIO = 1.6;
  const LM_ICON_MAX_HEIGHT_RATIO = 4.0;
  const LM_ICON_MIN_SCALE = 0.02;
  const lmIconRawBounds = {};
  const lmIconScaleCache = {};

  function parseFontPx(font) {
    const m = /([\d.]+)px/.exec(String(font || ""));
    return m ? parseFloat(m[1]) : 8;
  }

  // 只记录绘制坐标、不真正画像素的最小 canvas 2D 上下文。
  // 支持 save/restore/translate/scale/rotate 与常见路径/文字 API；未知方法为 no-op。
  function createBoundsRecorder() {
    let mtx = [1, 0, 0, 1, 0, 0];
    const stack = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let maxLineW = 0;
    let font = "8px sans-serif";
    const apply = (x, y) => [mtx[0] * x + mtx[2] * y + mtx[4], mtx[1] * x + mtx[3] * y + mtx[5]];
    const add = (x, y) => {
      if (!isFinite(x) || !isFinite(y)) return;
      const p = apply(x, y);
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    };
    const addRect = (x, y, w, h) => { add(x, y); add(x + w, y); add(x + w, y + h); add(x, y + h); };
    const addText = (text, x, y) => {
      const size = parseFontPx(font);
      const w = String(text == null ? "" : text).length * size * 0.82;
      add(x - w / 2, y - size);
      add(x + w / 2, y + size * 0.25);
    };
    const api = {
      save() { stack.push(mtx.slice()); },
      restore() { mtx = stack.pop() || [1, 0, 0, 1, 0, 0]; },
      translate(x, y) { mtx[4] += mtx[0] * x + mtx[2] * y; mtx[5] += mtx[1] * x + mtx[3] * y; },
      rotate(a) {
        const c = Math.cos(a), s = Math.sin(a);
        const a0 = mtx[0], b0 = mtx[1], c0 = mtx[2], d0 = mtx[3];
        mtx[0] = a0 * c + c0 * s; mtx[1] = b0 * c + d0 * s;
        mtx[2] = -a0 * s + c0 * c; mtx[3] = -b0 * s + d0 * c;
      },
      scale(x, y) { mtx[0] *= x; mtx[1] *= x; mtx[2] *= y; mtx[3] *= y; },
      setTransform(a, b, c, d, e, f) { mtx = [a, b, c, d, e, f]; },
      resetTransform() { mtx = [1, 0, 0, 1, 0, 0]; },
      beginPath() {}, closePath() {}, clip() {}, fill() {}, stroke() {},
      moveTo(x, y) { add(x, y); },
      lineTo(x, y) { add(x, y); },
      arcTo(x1, y1, x2, y2) { add(x1, y1); add(x2, y2); },
      quadraticCurveTo(cx, cy, x, y) { add(cx, cy); add(x, y); },
      bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { add(c1x, c1y); add(c2x, c2y); add(x, y); },
      arc(x, y, r) { add(x - r, y - r); add(x + r, y + r); },
      ellipse(x, y, rx, ry) { add(x - rx, y - ry); add(x + rx, y + ry); },
      rect(x, y, w, h) { addRect(x, y, w, h); },
      fillRect(x, y, w, h) { addRect(x, y, w, h); },
      strokeRect(x, y, w, h) { addRect(x, y, w, h); },
      fillText(text, x, y) { addText(text, x, y); },
      strokeText(text, x, y) { addText(text, x, y); },
      measureText(text) {
        const size = parseFontPx(api.font);
        return { width: String(text == null ? "" : text).length * size * 0.82 };
      },
      createLinearGradient() { return { addColorStop() {} }; },
      createRadialGradient() { return { addColorStop() {} }; },
      drawImage() {}, setLineDash() {}, putImageData() {}
    };
    // lineWidth 参与描边外扩；font/其它绘制状态直接挂在 api 上（Canvas 语义）
    Object.defineProperty(api, "lineWidth", {
      get() { return api._lineWidth || 1; },
      set(v) { api._lineWidth = +v || 0; maxLineW = Math.max(maxLineW, +v || 0); },
      configurable: true
    });
    Object.defineProperty(api, "font", {
      get() { return font; },
      set(v) { font = v; },
      configurable: true
    });
    const ctx = new Proxy(api, {
      get(target, key) {
        if (key in target) return target[key];
        if (typeof key === "symbol") return undefined;
        const fn = function () {};
        target[key] = fn;
        return fn;
      },
      set(target, key, value) { target[key] = value; return true; }
    });
    return {
      ctx,
      bounds() {
        if (!isFinite(minX) || !isFinite(maxX)) return null;
        const pad = maxLineW / 2 + 0.5;
        return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
      }
    };
  }

  function rawLandmarkIconBounds(lm) {
    if (!lm) return null;
    const key = lm.id || (lm.draw + "@" + lm.x + "," + lm.y);
    if (lmIconRawBounds[key]) return lmIconRawBounds[key];
    const fn = LANDMARK_DRAW_FNS[lm.draw];
    if (!fn) { lmIconRawBounds[key] = null; return null; }
    const rec = createBoundsRecorder();
    try { fn(rec.ctx, lm.x, lm.y); } catch (err) { lmIconRawBounds[key] = null; return null; }
    const b = rec.bounds();
    lmIconRawBounds[key] = b;
    return b;
  }

  // 牌坊类地标（北京路 / 中大北门）的 2D 图标宽度直接对齐 M8 的「看得见的柱子」
  // collider 跨度（视觉=碰撞）：北京路两柱 x=lm.x±23、柱宽 2.6 → 跨度 48.6；
  // 中大两柱 x=lm.x±6.9、柱宽 1.8 → 跨度 15.6。其余地标按 footprint 缩放。
  const LM_ICON_TARGET_WIDTH = {
    "beijing-road": 48.6,
    zhongda: 15.6
  };

  // 2D 图标缩放系数：图标 bbox 宽 ≤ 1.6×footprint 宽；高 ≤ 4×footprint 高。
  function landmarkIconScale(lm) {
    if (!lm) return 1;
    const key = lm.id || "anon";
    if (lmIconScaleCache[key] != null) return lmIconScaleCache[key];
    const b = rawLandmarkIconBounds(lm);
    const bw = b ? Math.max(0.01, b.maxX - b.minX) : 0;
    let s = 1;
    if (LM_ICON_TARGET_WIDTH[lm.id] && bw) {
      s = LM_ICON_TARGET_WIDTH[lm.id] / bw;
    } else if (lm.footprint && lm.footprint.w > 0 && lm.footprint.h > 0 && b) {
      const bh = Math.max(0.01, b.maxY - b.minY);
      s = Math.min(
        LM_ICON_MAX_WIDTH_RATIO * lm.footprint.w / bw,
        LM_ICON_MAX_HEIGHT_RATIO * lm.footprint.h / bh,
        1
      );
    }
    s = Math.max(LM_ICON_MIN_SCALE, s);
    lmIconScaleCache[key] = s;
    return s;
  }

  // 缩放后的图标包围盒（供自检/DEBUG；坐标仍是世界坐标）
  function landmarkIconBounds(lm) {
    const b = rawLandmarkIconBounds(lm);
    const s = landmarkIconScale(lm);
    if (!b) return null;
    const yMin = lm.y + (b.minY - lm.y) * s;
    const yMax = lm.y + (b.maxY - lm.y) * s;
    const xMin = lm.x + (b.minX - lm.x) * s;
    const xMax = lm.x + (b.maxX - lm.x) * s;
    return {
      id: lm.id, name: lm.name, x: lm.x, y: lm.y, scale: s,
      minX: xMin, minY: yMin, maxX: xMax, maxY: yMax,
      w: xMax - xMin, h: yMax - yMin,
      fw: lm.footprint ? lm.footprint.w : 0,
      fh: lm.footprint ? lm.footprint.h : 0,
      ratioW: lm.footprint && lm.footprint.w > 0 ? (xMax - xMin) / lm.footprint.w : 0,
      ratioH: lm.footprint && lm.footprint.h > 0 ? (yMax - yMin) / lm.footprint.h : 0
    };
  }

  function drawLandmarks(g) {
    D.LANDMARKS.forEach(lm => {
      const fn = LANDMARK_DRAW_FNS[lm.draw];
      if (!fn) return;
      const s = landmarkIconScale(lm);
      g.save();
      if (s !== 1) {
        g.translate(lm.x, lm.y);
        g.scale(s, s);
        g.translate(-lm.x, -lm.y);
      }
      fn(g, lm.x, lm.y);
      g.restore();
    });
  }

  function getLandmarkIconBounds() {
    return (D.LANDMARKS || []).map(lm => landmarkIconBounds(lm)).filter(Boolean);
  }

  function shadowEllipse(g, x, y, rx, ry, alpha) {
    g.fillStyle = `rgba(72,65,47,${alpha || 0.16})`;
    g.beginPath();
    g.ellipse(x + 5, y + 7, rx, ry, 0, 0, Math.PI * 2);
    g.fill();
  }
  function iconLabel(g, text, x, y, size, align) {
    g.save();
    g.font = `600 ${size || 11}px "Songti SC","STSong","SimSun",serif`;
    g.textAlign = align || "center";
    g.textBaseline = "middle";
    g.strokeStyle = "rgba(247,241,229,.92)";
    g.lineWidth = 4;
    g.lineJoin = "round";
    g.strokeText(text, x, y);
    g.fillStyle = "#35493b";
    g.fillText(text, x, y);
    g.restore();
  }

  function drawStation(g, x, y) {
    shadowEllipse(g, x, y, 63, 15, 0.18);
    // forecourt
    g.fillStyle = "rgba(228,219,199,.7)";
    rr(g, x - 72, y + 8, 144, 24, 2);
    g.fill();
    g.strokeStyle = "rgba(119,104,78,.2)";
    g.lineWidth = 0.6;
    for (let i = -4; i <= 4; i++) {
      g.beginPath(); g.moveTo(x + i * 15, y + 9); g.lineTo(x + i * 17, y + 31); g.stroke();
    }
    // wings
    g.fillStyle = "#e4d8bf";
    g.fillRect(x - 57, y - 16, 40, 25);
    g.fillRect(x + 18, y - 16, 40, 25);
    g.fillStyle = "rgba(154,132,98,.28)";
    g.fillRect(x - 57, y - 16, 40, 5);
    g.fillRect(x + 18, y - 16, 40, 5);
    // main block
    g.fillStyle = "#efe3cb";
    g.fillRect(x - 28, y - 25, 56, 35);
    g.strokeStyle = "rgba(104,87,61,.45)";
    g.lineWidth = 0.7;
    g.strokeRect(x - 28, y - 25, 56, 35);
    // windows
    g.fillStyle = "rgba(92,119,107,.52)";
    for (let i = 0; i < 5; i++) g.fillRect(x - 23 + i * 10, y - 14, 4, 9);
    // green tiled roof
    g.fillStyle = "#697f6b";
    g.beginPath();
    g.moveTo(x - 66, y - 24);
    g.quadraticCurveTo(x - 50, y - 39, x - 30, y - 38);
    g.lineTo(x + 30, y - 38);
    g.quadraticCurveTo(x + 50, y - 39, x + 66, y - 24);
    g.quadraticCurveTo(x + 38, y - 30, x, y - 31);
    g.quadraticCurveTo(x - 38, y - 30, x - 66, y - 24);
    g.closePath();
    g.fill();
    g.strokeStyle = "rgba(54,75,58,.6)";
    g.lineWidth = 0.8;
    g.stroke();
    g.strokeStyle = "rgba(225,226,197,.16)";
    for (let i = 0; i < 8; i++) {
      g.beginPath(); g.moveTo(x - 56 + i * 14, y - 30); g.lineTo(x - 62 + i * 16, y - 23); g.stroke();
    }
    // clock tower
    g.fillStyle = "#d7c5a5";
    g.fillRect(x - 13, y - 60, 26, 38);
    g.fillStyle = "#f1e6ce";
    g.fillRect(x - 10, y - 57, 20, 15);
    g.beginPath(); g.arc(x, y - 49, 7, 0, Math.PI * 2);
    g.fillStyle = "#f8f1df";
    g.fill();
    g.strokeStyle = "#5b6453";
    g.lineWidth = 0.8;
    g.stroke();
    g.beginPath(); g.moveTo(x, y - 49); g.lineTo(x, y - 54); g.moveTo(x, y - 49); g.lineTo(x + 3, y - 47); g.stroke();
    g.fillStyle = "#627966";
    g.beginPath();
    g.moveTo(x - 18, y - 60);
    g.quadraticCurveTo(x, y - 74, x + 18, y - 60);
    g.quadraticCurveTo(x, y - 65, x - 18, y - 60);
    g.fill();
    g.strokeStyle = "rgba(54,75,58,.5)";
    g.stroke();
    g.font = '500 7px "Songti SC","SimSun",serif';
    g.fillStyle = "rgba(66,77,61,.72)";
    g.textAlign = "center";
    g.fillText("广州站", x, y - 2);
    // flag
    g.strokeStyle = "rgba(92,82,60,.6)";
    g.lineWidth = 0.6;
    g.beginPath(); g.moveTo(x - 45, y + 8); g.lineTo(x - 45, y - 20); g.stroke();
    g.fillStyle = "#b94b38";
    g.fillRect(x - 45, y - 20, 9, 5);
    iconLabel(g, "广州站", x, y + 54, 12);
  }

  function drawAncestral(g, x, y) {
    shadowEllipse(g, x, y, 55, 15, 0.15);
    g.fillStyle = "rgba(228,218,197,.62)";
    rr(g, x - 64, y + 3, 128, 17, 2);
    g.fill();
    // walls
    g.fillStyle = "#b7745d";
    g.fillRect(x - 38, y - 20, 24, 22);
    g.fillRect(x + 14, y - 20, 24, 22);
    g.fillStyle = "#a9634f";
    g.fillRect(x - 12, y - 26, 24, 28);
    // green roofs with upturned ends
    const roof = (rx, ry, rw, rh) => {
      g.beginPath();
      g.moveTo(rx - rw / 2, ry);
      g.quadraticCurveTo(rx - rw / 2 - 6, ry - 3, rx - rw / 2 + 3, ry - rh);
      g.lineTo(rx + rw / 2 - 3, ry - rh);
      g.quadraticCurveTo(rx + rw / 2 + 6, ry - 3, rx + rw / 2, ry);
      g.quadraticCurveTo(rx, ry + 4, rx - rw / 2, ry);
      g.closePath();
      g.fillStyle = "#4d6556";
      g.fill();
      g.strokeStyle = "rgba(36,54,43,.5)";
      g.lineWidth = 0.7;
      g.stroke();
      g.strokeStyle = "rgba(226,222,190,.2)";
      g.lineWidth = 0.6;
      g.beginPath();
      for (let i = -2; i <= 2; i++) {
        g.moveTo(rx + i * rw * 0.18, ry - 1);
        g.lineTo(rx + i * rw * 0.12, ry - rh);
      }
      g.stroke();
    };
    roof(x - 26, y - 20, 32, 9);
    roof(x + 26, y - 20, 32, 9);
    roof(x, y - 25, 33, 11);
    // courtyard
    g.fillStyle = "rgba(232,220,196,.8)";
    g.fillRect(x - 11, y - 3, 22, 11);
    g.strokeStyle = "rgba(99,82,58,.3)";
    g.strokeRect(x - 11, y - 3, 22, 11);
    g.strokeStyle = "rgba(205,190,163,.75)";
    g.beginPath(); g.moveTo(x - 36, y + 1); g.lineTo(x - 14, y + 1); g.stroke();
    g.beginPath(); g.moveTo(x + 14, y + 1); g.lineTo(x + 36, y + 1); g.stroke();
    // trees
    drawTree(g, x - 52, y + 8, 7, mulberry32(1));
    drawTree(g, x + 52, y + 6, 8, mulberry32(2));
    iconLabel(g, "陈家祠", x, y + 48, 12);
  }

  function drawFiveRams(g, x, y) {
    // 越秀山五羊石像：花岗岩台座 + 领头公羊 + 四只小羊环抱
    g.fillStyle = "rgba(121,129,103,.62)";
    g.beginPath();
    g.moveTo(x - 34, y + 19);
    g.quadraticCurveTo(x - 22, y - 2, x - 6, y - 8);
    g.quadraticCurveTo(x + 12, y - 2, x + 33, y + 19);
    g.closePath();
    g.fill();
    g.strokeStyle = "rgba(68,86,65,.4)";
    g.lineWidth = 0.8;
    g.stroke();
    // 花岗岩台座（两级）
    g.fillStyle = "#cbbfa4";
    g.fillRect(x - 26, y + 3, 52, 6);
    g.fillRect(x - 22, y + 9, 44, 5);
    g.strokeStyle = "rgba(104,94,71,.35)";
    g.lineWidth = 0.6;
    g.strokeRect(x - 26, y + 3, 52, 6);
    // 单只石羊：躯干 + 四腿 + 昂起的头 + 螺旋角
    const ram = (cx, cy, s, hx, hy) => {
      g.save();
      g.translate(cx, cy);
      g.scale(s, s);
      g.fillStyle = "#e8ddc4";
      g.beginPath(); g.ellipse(0, 0, 7.4, 4.4, -0.06, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "rgba(104,94,71,.5)";
      g.lineWidth = 0.55;
      g.stroke();
      g.beginPath(); g.moveTo(-5, 3.4); g.lineTo(-5.6, 7.2); g.stroke();
      g.beginPath(); g.moveTo(-2.6, 3.6); g.lineTo(-2.8, 7.4); g.stroke();
      g.beginPath(); g.moveTo(3.2, 3.6); g.lineTo(3.4, 7.2); g.stroke();
      g.beginPath(); g.moveTo(5.4, 3.2); g.lineTo(5.8, 7); g.stroke();
      g.beginPath(); g.arc(hx, hy, 2.9, 0, Math.PI * 2);
      g.fillStyle = "#eee3cb"; g.fill();
      g.strokeStyle = "rgba(104,94,71,.5)"; g.lineWidth = 0.5; g.stroke();
      g.strokeStyle = "#8d7f61";
      g.lineWidth = 0.9;
      g.beginPath(); g.arc(hx - 0.8, hy - 1.2, 1.9, Math.PI * 0.2, Math.PI * 1.5); g.stroke();
      g.beginPath(); g.arc(hx + 0.8, hy - 1.2, 1.9, Math.PI * 1.5, Math.PI * 0.2); g.stroke();
      g.restore();
    };
    ram(x - 15, y + 0.4, 0.86, 4.4, -3.2);
    ram(x + 9, y + 1, 0.9, -4.0, -3.4);
    ram(x - 1, y - 3.4, 1.18, 5.0, -5.6);   // 领头公羊
    ram(x - 22, y + 4.8, 0.72, 3.4, -2.8);
    ram(x + 19, y + 5, 0.7, -3.2, -2.8);
    iconLabel(g, "五羊石像", x, y + 72, 11);
  }

  function drawHall(g, x, y) {
    // 中山纪念堂：白墙红柱 + 宝蓝琉璃八角攒尖顶（双层檐）+ 台阶
    shadowEllipse(g, x, y, 45, 12, 0.15);
    // 台阶
    g.fillStyle = "#e5d8bd";
    g.beginPath();
    g.moveTo(x - 46, y + 7);
    g.lineTo(x + 46, y + 7);
    g.lineTo(x + 40, y + 1);
    g.lineTo(x - 40, y + 1);
    g.closePath();
    g.fill();
    g.strokeStyle = "rgba(101,86,62,.3)";
    g.lineWidth = 0.6;
    g.stroke();
    // 台基 + 白墙主体
    g.fillStyle = "#dcccaa";
    g.fillRect(x - 36, y - 7, 72, 9);
    g.fillStyle = "#efe4cc";
    g.fillRect(x - 30, y - 22, 60, 16);
    // 红柱门廊
    for (let i = 0; i < 6; i++) {
      g.fillStyle = i % 2 === 0 ? "#a9553f" : "#b25c45";
      g.fillRect(x - 26 + i * 10.4, y - 20, 2.6, 14);
    }
    // 尖拱窗
    g.fillStyle = "rgba(96,120,106,.55)";
    for (let i = 0; i < 4; i++) {
      const wx = x - 19 + i * 13;
      g.beginPath();
      g.arc(wx, y - 19, 2.2, Math.PI, 0);
      g.lineTo(wx + 2.2, y - 9);
      g.lineTo(wx - 2.2, y - 9);
      g.closePath();
      g.fill();
    }
    // 宝蓝琉璃八角顶（上下两层檐）
    const roof = (halfW, apexY, eaveY) => {
      g.beginPath();
      g.moveTo(x, apexY);
      g.lineTo(x + halfW * 0.72, eaveY - 3);
      g.quadraticCurveTo(x + halfW, eaveY - 1, x + halfW + 3, eaveY + 1.5);
      g.quadraticCurveTo(x + halfW * 0.6, eaveY + 2.4, x, eaveY + 2.8);
      g.quadraticCurveTo(x - halfW * 0.6, eaveY + 2.4, x - halfW - 3, eaveY + 1.5);
      g.quadraticCurveTo(x - halfW, eaveY - 1, x - halfW * 0.72, eaveY - 3);
      g.closePath();
      const grad = g.createLinearGradient(x, apexY, x, eaveY + 3);
      grad.addColorStop(0, "#5f8a96");
      grad.addColorStop(1, "#33596a");
      g.fillStyle = grad;
      g.fill();
      g.strokeStyle = "rgba(45,72,81,.65)";
      g.lineWidth = 0.8;
      g.stroke();
      g.strokeStyle = "rgba(220,226,207,.22)";
      g.lineWidth = 0.5;
      for (let i = 1; i < 6; i++) {
        const t = i / 6;
        g.beginPath();
        g.moveTo(x, apexY + 1);
        g.lineTo(x - halfW + t * halfW * 2, eaveY + 1.4);
        g.stroke();
      }
    };
    roof(30, y - 40, y - 27);
    roof(38, y - 33, y - 19);
    // 宝顶
    g.fillStyle = "#b9a57c";
    g.beginPath(); g.arc(x, y - 41, 3, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "rgba(120,104,74,.6)";
    g.lineWidth = 0.6;
    g.stroke();
    g.fillStyle = "#f1e8d3";
    g.fillRect(x - 4, y - 4, 8, 5);
    iconLabel(g, "中山纪念堂", x, y + 47, 11);
  }

  function drawArcade(g, x, y) {
    shadowEllipse(g, x, y, 67, 12, 0.14);
    for (let i = 0; i < 7; i++) {
      const bx = x - 63 + i * 18;
      const hgt = 21 + (i % 3) * 3;
      g.fillStyle = ["#cdaa88", "#d6b695", "#bf9d7e", "#d9ba98"][i % 4];
      g.fillRect(bx, y - hgt, 16, hgt + 3);
      g.fillStyle = "rgba(103,82,61,.3)";
      g.fillRect(bx, y - hgt, 16, 3);
      g.strokeStyle = "rgba(94,76,55,.45)";
      g.lineWidth = 0.6;
      // arches
      g.beginPath();
      g.arc(bx + 4, y - 4, 3.8, Math.PI, 0);
      g.lineTo(bx + 8, y + 1);
      g.lineTo(bx + 0.5, y + 1);
      g.closePath();
      g.stroke();
      g.beginPath();
      g.arc(bx + 12, y - 4, 2.6, Math.PI, 0);
      g.lineTo(bx + 14.6, y + 1);
      g.lineTo(bx + 9.4, y + 1);
      g.stroke();
      // red lanterns on second floor
      if (i % 2 === 0) {
        g.fillStyle = "#ad4a36";
        g.beginPath(); g.ellipse(bx + 10, y - 15, 2, 3, 0, 0, Math.PI * 2); g.fill();
      }
    }
    g.fillStyle = "#e7d8bc";
    g.fillRect(x - 37, y + 2, 74, 6);
    iconLabel(g, "上下九 · 骑楼", x, y + 46, 11);
  }

  function drawAlley(g, x, y) {
    g.save();
    g.strokeStyle = "rgba(224,216,198,.75)";
    g.lineWidth = 8;
    g.beginPath();
    g.moveTo(x - 30, y + 15);
    g.lineTo(x, y - 11);
    g.lineTo(x + 28, y + 8);
    g.stroke();
    // walls
    g.fillStyle = "rgba(231,222,203,.8)";
    g.fillRect(x - 47, y - 24, 18, 32);
    g.fillRect(x + 20, y - 28, 19, 34);
    g.fillStyle = "rgba(253,250,239,.7)";
    g.fillRect(x - 31, y - 19, 13, 21);
    g.fillRect(x + 4, y - 24, 15, 23);
    g.strokeStyle = "rgba(111,95,71,.4)";
    g.lineWidth = 0.7;
    g.strokeRect(x - 47, y - 24, 18, 32);
    g.strokeRect(x + 20, y - 28, 19, 34);
    // moon gate
    g.strokeStyle = "#9d7d60";
    g.lineWidth = 2;
    g.beginPath();
    g.arc(x - 8, y - 4, 8, Math.PI * 0.45, Math.PI * 1.55);
    g.stroke();
    g.fillStyle = "#a94d39";
    g.beginPath(); g.arc(x + 37, y - 16, 2.2, 0, Math.PI * 2); g.fill();
    g.restore();
  }

  function drawArch(g, x, y) {
    shadowEllipse(g, x, y, 49, 9, 0.14);
    // pillars
    g.fillStyle = "#a94f3e";
    g.fillRect(x - 35, y - 25, 5, 28);
    g.fillRect(x + 30, y - 25, 5, 28);
    g.fillStyle = "#8e3f32";
    g.fillRect(x - 38, y + 1, 12, 4);
    g.fillRect(x + 26, y + 1, 12, 4);
    // roof
    g.fillStyle = "#526d59";
    g.beginPath();
    g.moveTo(x - 46, y - 26);
    g.quadraticCurveTo(x - 26, y - 35, x - 20, y - 43);
    g.lineTo(x + 20, y - 43);
    g.quadraticCurveTo(x + 26, y - 35, x + 46, y - 26);
    g.quadraticCurveTo(x, y - 31, x - 46, y - 26);
    g.closePath();
    g.fill();
    g.strokeStyle = "rgba(44,63,49,.6)";
    g.lineWidth = 0.8;
    g.stroke();
    // sign
    g.fillStyle = "#e8d8b9";
    g.fillRect(x - 17, y - 25, 34, 9);
    g.strokeStyle = "#8b7152";
    g.lineWidth = 0.5;
    g.strokeRect(x - 17, y - 25, 34, 9);
    g.font = '500 6px "Songti SC","SimSun",serif';
    g.fillStyle = "#5d5542";
    g.textAlign = "center";
    g.fillText("北京路", x, y - 18.5);
    // road in perspective
    g.strokeStyle = "rgba(160,145,117,.5)";
    g.lineWidth = 0.7;
    g.beginPath(); g.moveTo(x - 25, y + 4); g.lineTo(x + 27, y + 4); g.stroke();
    iconLabel(g, "北京路", x, y + 42, 12);
  }

  function drawShamian(g, x, y) {
    // 沙面岛：2–3 层欧式连排街区（券廊/拱窗/坡顶/女儿墙/烟囱/塔楼）+ 古榕 + 江边步道。
    // 配色取 docs/ref/photos-2015-2017.md §6：米白 #E8E1D2、奶油黄 #D9C49A、
    // 红砖 #9B5A45、白线脚 #E8E3D8、灰瓦 #7C7A72、木窗 #6E4A38、铁艺 #2E2E2E。
    const CREAM = "#e8e1d2";
    const CREAM_LIGHT = "#f5efe2";
    const CREAM_SHADE = "#c9c0ae";
    const YELLOW = "#d9c49a";
    const YELLOW_SHADE = "#b3a078";
    const BRICK = "#9b5a45";
    const BRICK_SHADE = "#7e4636";
    const TRIM = "#e8e3d8";
    const TILE = "#7c7a72";
    const WOOD = "#6e4a38";
    const IRON = "#2e2e2e";
    const FLOOR = 7.6;

    // 古榕（先画，建筑压在前景）
    drawTree(g, x - 60, y + 8, 10.5, mulberry32(44));
    drawTree(g, x + 55, y + 3, 11.5, mulberry32(45));
    drawTree(g, x - 14, y - 30, 7.5, mulberry32(46));
    drawTree(g, x + 36, y - 24, 6.5, mulberry32(47));

    // 单栋：底层券廊 + 楼上拱窗 + 白色线脚 + 屋顶（坡顶/女儿墙/穹顶/塔楼）
    const house = (bx, bw, floors, wall, shade, roof, seed) => {
      const hrnd = mulberry32(seed);
      const bh = floors * FLOOR;
      const top = y - bh;
      // 楼体 + 背光面
      g.fillStyle = wall;
      g.fillRect(bx, top, bw, bh + 2.5);
      g.fillStyle = shade;
      g.globalAlpha = 0.4;
      g.fillRect(bx + bw * 0.8, top, bw * 0.2, bh + 2.5);
      g.globalAlpha = 1;
      const bays = Math.max(2, Math.floor(bw / 6.2));
      const bayW = bw / bays;
      // 楼上拱窗（2–3 层）+ 楼层线脚 + 铁艺阳台
      for (let k = 1; k < floors; k++) {
        const bandTop = y - (k + 1) * FLOOR;
        for (let a = 0; a < bays; a++) {
          const wcx = bx + bayW * (a + 0.5);
          const wy = bandTop + FLOOR * 0.22;
          const ww = Math.min(2.5, bayW * 0.26);
          const wh = FLOOR * 0.5;
          g.fillStyle = WOOD;
          g.beginPath();
          g.moveTo(wcx - ww, wy + wh);
          g.lineTo(wcx - ww, wy + ww);
          g.arc(wcx, wy + ww, ww, Math.PI, 0);
          g.lineTo(wcx + ww, wy + wh);
          g.closePath();
          g.fill();
          g.strokeStyle = TRIM;
          g.lineWidth = 0.55;
          g.stroke();
          // 绿色装饰窗套（S14 特征）
          g.strokeStyle = "rgba(106,128,104,.55)";
          g.lineWidth = 0.45;
          g.beginPath();
          g.arc(wcx, wy + ww, ww + 0.7, Math.PI, 0);
          g.stroke();
          // 铁艺小阳台
          if (hrnd() < 0.45) {
            g.strokeStyle = IRON;
            g.lineWidth = 0.45;
            const ry = wy + wh + 0.5;
            g.beginPath();
            g.moveTo(wcx - ww - 0.9, ry);
            g.lineTo(wcx + ww + 0.9, ry);
            g.stroke();
            for (let n = -2; n <= 2; n++) {
              g.beginPath();
              g.moveTo(wcx + n * ww * 0.5, ry);
              g.lineTo(wcx + n * ww * 0.5, ry + 1.3);
              g.stroke();
            }
          }
        }
        g.fillStyle = TRIM;
        g.fillRect(bx, bandTop - 0.45, bw, 1.1);
      }
      // 底层券廊：半圆拱 + 白柱
      g.fillStyle = shade;
      g.globalAlpha = 0.45;
      for (let a = 0; a < bays; a++) {
        const acx = bx + bayW * (a + 0.5);
        const ar = Math.min(2.3, bayW * 0.3);
        const ay = y - FLOOR * 0.7;
        g.beginPath();
        g.arc(acx, ay, ar, Math.PI, 0);
        g.lineTo(acx + ar, y - 1.2);
        g.lineTo(acx - ar, y - 1.2);
        g.closePath();
        g.fill();
      }
      g.globalAlpha = 1;
      g.strokeStyle = TRIM;
      g.lineWidth = 0.6;
      for (let a = 0; a < bays; a++) {
        const acx = bx + bayW * (a + 0.5);
        const ar = Math.min(2.3, bayW * 0.3);
        g.beginPath();
        g.arc(acx, y - FLOOR * 0.7, ar, Math.PI, 0);
        g.stroke();
      }
      g.fillStyle = TRIM;
      for (let a = 1; a < bays; a++) {
        g.fillRect(bx + bayW * a - 0.9, y - FLOOR * 0.78, 1.8, FLOOR * 0.76);
      }
      // 檐口 + 白色线脚
      g.fillStyle = TRIM;
      g.fillRect(bx - 1.2, top - 1.8, bw + 2.4, 2.2);
      g.fillStyle = shade;
      g.fillRect(bx - 0.5, top - 2.5, bw + 1, 0.9);
      // 屋顶
      if (roof === "pitch") {
        const roofH = 5.2 + hrnd() * 1.8;
        g.fillStyle = TILE;
        g.beginPath();
        g.moveTo(bx - 2.6, top - 1.6);
        g.lineTo(bx + bw / 2, top - roofH - 1.6);
        g.lineTo(bx + bw + 2.6, top - 1.6);
        g.closePath();
        g.fill();
        g.strokeStyle = "rgba(70,70,64,.5)";
        g.lineWidth = 0.6;
        g.stroke();
        // 瓦垄
        g.strokeStyle = "rgba(120,118,110,.35)";
        g.lineWidth = 0.4;
        for (let k = 1; k <= 4; k++) {
          const t = k / 5;
          const lx = bx - 2.6 + (bw + 5.2) * t;
          g.beginPath();
          g.moveTo(lx, top - 1.8);
          g.lineTo(bx + bw / 2 + (lx - bx - bw / 2) * 0.3, top - 1.6 - roofH * 0.72);
          g.stroke();
        }
        // 烟囱
        const chx = bx + bw * (0.22 + hrnd() * 0.5);
        g.fillStyle = BRICK_SHADE;
        g.fillRect(chx, top - roofH * 0.7, 2.2, roofH * 0.6);
        g.fillStyle = "#6b5b4e";
        g.fillRect(chx - 0.5, top - roofH * 0.7 - 1.1, 3.2, 1.2);
        // 老虎窗
        if (hrnd() < 0.55) {
          const dx = bx + bw * (0.55 + hrnd() * 0.25);
          g.fillStyle = CREAM_LIGHT;
          g.beginPath();
          g.moveTo(dx - 2.1, top - roofH * 0.42);
          g.lineTo(dx, top - roofH * 0.64);
          g.lineTo(dx + 2.1, top - roofH * 0.42);
          g.closePath();
          g.fill();
          g.strokeStyle = "rgba(80,78,70,.45)";
          g.lineWidth = 0.45;
          g.stroke();
          g.fillStyle = WOOD;
          g.fillRect(dx - 0.9, top - roofH * 0.42, 1.8, 2.1);
        }
      } else if (roof === "dome") {
        g.fillStyle = "#b98e6a";
        g.beginPath();
        g.arc(bx + bw / 2, top - 1.4, bw * 0.2, Math.PI, 0);
        g.fill();
        g.strokeStyle = "rgba(96,72,52,.5)";
        g.lineWidth = 0.6;
        g.stroke();
        g.strokeStyle = "rgba(238,227,205,.5)";
        g.lineWidth = 0.45;
        for (let k = 1; k <= 2; k++) {
          g.beginPath();
          g.arc(bx + bw / 2, top - 1.4, bw * 0.2 * k * 0.45, Math.PI, 0);
          g.stroke();
        }
        g.fillStyle = "#8f7554";
        g.fillRect(bx + bw / 2 - 0.6, top - bw * 0.2 - 2.4, 1.2, 2.8);
      } else if (roof === "tower") {
        // 小塔楼：方塔 + 拱窗 + 尖顶 + 旗杆
        const tw = Math.min(9, bw * 0.5);
        const tx = bx + bw / 2 - tw / 2;
        const th = FLOOR * 1.5;
        g.fillStyle = CREAM_LIGHT;
        g.fillRect(tx, top - th - 1.6, tw, th + 1.6);
        g.strokeStyle = "rgba(112,95,68,.3)";
        g.lineWidth = 0.5;
        g.strokeRect(tx, top - th - 1.6, tw, th + 1.6);
        g.fillStyle = TRIM;
        g.fillRect(tx - 0.9, top - th - 1.6, tw + 1.8, 1.6);
        g.fillStyle = WOOD;
        g.beginPath();
        g.arc(tx + tw / 2, top - th + th * 0.36, 1.2, Math.PI, 0);
        g.lineTo(tx + tw / 2 + 1.2, top - th + th * 0.62);
        g.lineTo(tx + tw / 2 - 1.2, top - th + th * 0.62);
        g.closePath();
        g.fill();
        g.fillStyle = TILE;
        g.beginPath();
        g.moveTo(tx - 1.7, top - th - 1.6);
        g.lineTo(tx + tw / 2, top - th - tw * 0.95 - 1.6);
        g.lineTo(tx + tw + 1.7, top - th - 1.6);
        g.closePath();
        g.fill();
        g.strokeStyle = "rgba(70,70,64,.5)";
        g.lineWidth = 0.6;
        g.stroke();
        g.strokeStyle = "#3d463f";
        g.lineWidth = 0.55;
        g.beginPath();
        g.moveTo(tx + tw / 2, top - th - tw * 0.95 - 1.6);
        g.lineTo(tx + tw / 2, top - th - tw * 0.95 - 4.2);
        g.stroke();
      } else {
        // 女儿墙 + 铁艺栏杆
        g.fillStyle = TRIM;
        g.fillRect(bx - 1, top - 2.6, bw + 2, 2.6);
        g.strokeStyle = IRON;
        g.lineWidth = 0.45;
        const railY = top - 2.6;
        for (let k = 1; k < Math.floor(bw / 2.2); k++) {
          const rx = bx + k * 2.2;
          g.beginPath();
          g.moveTo(rx, railY);
          g.lineTo(rx, railY - 2.3);
          g.stroke();
        }
        g.beginPath();
        g.moveTo(bx, railY - 2.3);
        g.lineTo(bx + bw, railY - 2.3);
        g.stroke();
      }
      // 立面外框（手绘墨线）
      g.strokeStyle = "rgba(112,95,68,.32)";
      g.lineWidth = 0.55;
      g.strokeRect(bx, top, bw, bh + 2.5);
    };

    // 连排街坊：2–3 层高低错落（坡顶 / 女儿墙 / 穹顶 / 塔楼）
    house(x - 64, 20, 2, CREAM, CREAM_SHADE, "pitch", 101);
    house(x - 43, 22, 3, YELLOW, YELLOW_SHADE, "parapet", 102);
    house(x - 20, 17, 2, CREAM_LIGHT, CREAM_SHADE, "dome", 103);
    house(x - 2, 20, 3, BRICK, BRICK_SHADE, "tower", 104);
    house(x + 19, 22, 2, YELLOW, YELLOW_SHADE, "pitch", 105);
    house(x + 42, 19, 3, CREAM, CREAM_SHADE, "parapet", 106);

    // 江边步道 + 铁艺栏杆 + 灯柱
    g.strokeStyle = "rgba(154,149,140,.5)";
    g.lineWidth = 3.4;
    g.beginPath(); g.moveTo(x - 74, y + 18); g.lineTo(x + 72, y + 15.6); g.stroke();
    g.strokeStyle = "rgba(239,231,212,.7)";
    g.lineWidth = 1.4;
    g.beginPath(); g.moveTo(x - 74, y + 16.4); g.lineTo(x + 72, y + 14); g.stroke();
    g.strokeStyle = IRON;
    g.lineWidth = 0.55;
    g.beginPath(); g.moveTo(x - 74, y + 13.6); g.lineTo(x + 72, y + 11.2); g.stroke();
    for (let i = 0; i < 15; i++) {
      const lx = x - 72 + i * 10;
      const ly = y + 13.4 - i * 0.17;
      g.beginPath(); g.moveTo(lx, ly); g.lineTo(lx, ly + 1.6); g.stroke();
    }
    g.fillStyle = "rgba(90,82,60,.55)";
    for (let i = 0; i < 6; i++) {
      const lx = x - 62 + i * 24;
      g.beginPath(); g.arc(lx, y + 13.2 - i * 0.4, 1.15, 0, Math.PI * 2); g.fill();
    }
    // 沙面西桥入口意象：两柱 + 横梁
    g.strokeStyle = "rgba(120,105,80,.5)";
    g.lineWidth = 1.1;
    g.beginPath();
    g.moveTo(x - 70, y - 4); g.lineTo(x - 70, y + 6);
    g.moveTo(x - 64, y - 4); g.lineTo(x - 64, y + 6);
    g.stroke();
    g.fillStyle = "rgba(223,212,188,.85)";
    g.fillRect(x - 72.5, y - 6.4, 11, 2.6);
    iconLabel(g, "沙面", x + 2, y + 51, 12);
  }

  function drawCBD(g, x, y) {
    // 珠江新城天际线：东西塔双地标 + 中信尖顶 + 玻璃幕墙楼群
    const towers = [
      { dx: -85, h: 78, w: 22, color: "#7f9b98", kind: "plain" },
      { dx: -55, h: 118, w: 26, color: "#77938f", kind: "plain" },
      { dx: -22, h: 196, w: 30, color: "#6e8c88", kind: "west" },
      { dx: 18, h: 214, w: 32, color: "#647f7b", kind: "east" },
      { dx: 56, h: 128, w: 26, color: "#93aaa1", kind: "plain" },
      { dx: 88, h: 168, w: 22, color: "#8aa39b", kind: "citic" }
    ];
    g.fillStyle = "rgba(58,86,78,.1)";
    g.beginPath();
    g.ellipse(x, y + 4, 118, 14, 0, 0, Math.PI * 2);
    g.fill();
    towers.forEach(t => {
      const bx = x + t.dx - t.w / 2;
      const by = y - t.h;
      g.fillStyle = "rgba(67,81,66,.13)";
      g.fillRect(bx + 4, by + 4, t.w, t.h);
      g.fillStyle = t.color;
      g.fillRect(bx, by, t.w, t.h);
      g.strokeStyle = "rgba(53,77,70,.5)";
      g.lineWidth = 0.7;
      g.strokeRect(bx, by, t.w, t.h);
      g.fillStyle = "rgba(222,230,213,.17)";
      g.fillRect(bx + 3, by + 3, t.w * 0.3, t.h - 7);
      // 竖向幕墙线
      g.strokeStyle = "rgba(232,231,207,.19)";
      g.lineWidth = 0.5;
      for (let wx = bx + 4; wx < bx + t.w - 3; wx += 5) {
        g.beginPath(); g.moveTo(wx, by + 5); g.lineTo(wx, y - 4); g.stroke();
      }
      // 顶部造型：东塔斜切冠 / 西塔弧顶 / 中信双天线
      if (t.kind === "east") {
        g.fillStyle = "rgba(216,222,205,.4)";
        g.beginPath();
        g.moveTo(bx + t.w * 0.2, by);
        g.lineTo(bx + t.w * 0.8, by - 9);
        g.lineTo(bx + t.w, by);
        g.closePath();
        g.fill();
      } else if (t.kind === "west") {
        g.fillStyle = "rgba(216,222,205,.36)";
        g.beginPath();
        g.arc(bx + t.w / 2, by, t.w * 0.5, Math.PI, 0);
        g.fill();
      } else if (t.kind === "citic") {
        g.strokeStyle = "rgba(55,80,73,.65)";
        g.lineWidth = 1;
        [-t.w * 0.3, t.w * 0.3].forEach(dx2 => {
          g.beginPath();
          g.moveTo(bx + t.w / 2 + dx2, by);
          g.lineTo(bx + t.w / 2 + dx2, by - 12);
          g.stroke();
        });
        g.fillStyle = "rgba(216,222,205,.38)";
        g.fillRect(bx + t.w * 0.2, by - 3, t.w * 0.6, 3);
      } else {
        g.fillStyle = "rgba(216,220,201,.38)";
        g.fillRect(bx + t.w * 0.25, by - 3, t.w * 0.5, 3);
      }
    });
    g.strokeStyle = "rgba(248,241,226,.38)";
    g.lineWidth = 2.4;
    g.beginPath();
    g.moveTo(x - 118, y - 120);
    g.bezierCurveTo(x - 82, y - 126, x - 55, y - 112, x - 25, y - 118);
    g.stroke();
    iconLabel(g, "珠江新城", x + 12, y + 48, 11);
  }

  function drawStadium(g, x, y) {
    shadowEllipse(g, x, y, 63, 26, 0.12);
    g.save();
    g.translate(x, y);
    g.rotate(-0.07);
    g.fillStyle = "rgba(242,236,220,.85)";
    g.beginPath(); g.ellipse(0, 0, 53, 24, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "rgba(111,98,73,.45)";
    g.lineWidth = 1;
    g.stroke();
    g.strokeStyle = "rgba(130,114,85,.23)";
    g.lineWidth = 0.6;
    for (let i = 1; i < 4; i++) {
      g.beginPath(); g.ellipse(0, 0, 53 - i * 8, 24 - i * 3.4, 0, 0, Math.PI * 2); g.stroke();
    }
    g.fillStyle = "#8fa685";
    g.beginPath(); g.ellipse(0, 0, 27, 11, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "rgba(247,241,223,.5)";
    g.lineWidth = 0.6;
    g.strokeRect(-14, -7, 28, 14);
    g.restore();
    iconLabel(g, "天河体育中心", x, y + 46, 10);
  }

  function drawVillage(g, x, y) {
    // boundary
    g.strokeStyle = "rgba(151,129,95,.25)";
    g.setLineDash([4, 6]);
    g.lineWidth = 0.8;
    rr(g, x - 127, y - 70, 254, 125, 4);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = "rgba(178,77,52,.8)";
    rr(g, x - 27, y + 55, 54, 13, 1);
    g.fill();
    g.font = '500 6px "Songti SC","SimSun",serif';
    g.fillStyle = "#f7ecd4";
    g.textAlign = "center";
    g.fillText("石 牌 村", x, y + 64);
    iconLabel(g, "石牌村 · 握手楼", x, y + 90, 11);
  }

  function drawPlazaIcon(g, x, y) {
    // geometric paving/civic axis
    g.strokeStyle = "rgba(126,112,84,.28)";
    g.lineWidth = 0.8;
    g.setLineDash([2, 4]);
    g.beginPath();
    g.moveTo(x - 105, y + 60);
    g.lineTo(x - 30, y - 8);
    g.lineTo(x + 85, y - 32);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = "rgba(177,71,51,.7)";
    g.beginPath(); g.arc(x - 20, y + 22, 3.5, 0, Math.PI * 2); g.fill();
    iconLabel(g, "花城广场", x, y + 49, 11);
  }

  function drawTower(g, x, y) {
    // 广州塔：双曲收腰的扭转网格形象，游客地图式放大绘制
    g.save();
    g.translate(x, y);
    // 基座广场：外圈铺装 + 内圈平台 + 栏杆点
    g.fillStyle = "rgba(55,74,63,.16)";
    g.beginPath(); g.ellipse(4, 8, 46, 13, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = "rgba(232,223,203,.7)";
    g.beginPath(); g.ellipse(0, 6, 63, 15, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "rgba(126,111,84,.25)";
    g.lineWidth = 0.7;
    g.stroke();
    g.beginPath(); g.ellipse(0, 5, 46, 10.5, 0, 0, Math.PI * 2);
    g.strokeStyle = "rgba(126,111,84,.16)";
    g.stroke();
    g.fillStyle = "rgba(94,86,64,.32)";
    for (let i = 0; i < 22; i++) {
      const a = i / 22 * Math.PI * 2;
      g.beginPath();
      g.arc(Math.cos(a) * 59, 6 + Math.sin(a) * 14, 0.85, 0, Math.PI * 2);
      g.fill();
    }
    // 塔身：正面沙漏形轮廓（腰在高处收窄）
    g.beginPath();
    g.moveTo(-19, 2);
    g.bezierCurveTo(-23, -56, -8, -128, -6, -212);
    g.lineTo(6, -212);
    g.bezierCurveTo(8, -128, 23, -56, 19, 2);
    g.closePath();
    const bodyGrad = g.createLinearGradient(-19, 0, 19, 0);
    bodyGrad.addColorStop(0, "rgba(187,209,197,.6)");
    bodyGrad.addColorStop(0.45, "rgba(150,181,171,.42)");
    bodyGrad.addColorStop(1, "rgba(200,217,204,.6)");
    g.fillStyle = bodyGrad;
    g.fill();
    g.strokeStyle = "#3d655e";
    g.lineWidth = 2.2;
    g.stroke();
    // 扭转网格：水平环 + 双向斜撑
    g.strokeStyle = "rgba(56,92,84,.55)";
    g.lineWidth = 0.65;
    for (let i = 1; i < 18; i++) {
      const t = i / 18;
      const yy = -t * 208;
      const half = 19 - Math.sin(t * Math.PI) * 13;
      if (i % 2 === 0) {
        g.beginPath();
        g.moveTo(-half, yy);
        g.quadraticCurveTo(0, yy + 1.2, half, yy);
        g.stroke();
      }
      g.beginPath(); g.moveTo(-half, yy); g.lineTo(half, yy - 13); g.stroke();
      g.beginPath(); g.moveTo(half, yy); g.lineTo(-half, yy - 13); g.stroke();
    }
    // 塔身左缘反光
    g.strokeStyle = "rgba(247,245,233,.45)";
    g.lineWidth = 1.3;
    g.beginPath();
    g.moveTo(-15, -8);
    g.bezierCurveTo(-18, -66, -7, -140, -5.4, -206);
    g.stroke();
    // 三段观景平台（自上而下收放）
    const deck = (dy, rx, ry) => {
      g.beginPath(); g.ellipse(0, dy, rx, ry, 0, 0, Math.PI * 2);
      g.fillStyle = "rgba(243,235,216,.9)"; g.fill();
      g.strokeStyle = "rgba(57,87,79,.7)";
      g.lineWidth = 0.8;
      g.stroke();
    };
    deck(-176, 15, 4.6);   // 天线平台
    deck(-140, 26, 7.4);   // 主观光层
    g.beginPath(); g.ellipse(0, -97, 17, 5, 0, 0, Math.PI * 2);
    g.strokeStyle = "rgba(57,87,79,.55)";
    g.stroke();             // 低区平台
    // 天线桅杆：三级收细 + 航空障碍灯
    g.strokeStyle = "#41645c";
    g.lineWidth = 2.4;
    g.beginPath(); g.moveTo(0, -212); g.lineTo(0, -224); g.stroke();
    g.lineWidth = 1.4;
    g.beginPath(); g.moveTo(0, -224); g.lineTo(0, -240); g.stroke();
    g.lineWidth = 0.9;
    g.beginPath(); g.moveTo(0, -240); g.lineTo(0, -250); g.stroke();
    g.fillStyle = "#b34c38";
    g.beginPath(); g.arc(0, -249, 2.3, 0, Math.PI * 2); g.fill();
    // 顶部暖光
    const glow = g.createRadialGradient(0, -240, 1, 0, -240, 26);
    glow.addColorStop(0, "rgba(229,180,100,.35)");
    glow.addColorStop(1, "rgba(229,180,100,0)");
    g.fillStyle = glow;
    g.beginPath(); g.arc(0, -240, 26, 0, Math.PI * 2); g.fill();
    g.restore();
    iconLabel(g, "广州塔", x + 1, y + 34, 12);
  }

  function drawExpo(g, x, y) {
    shadowEllipse(g, x, y, 140, 23, 0.12);
    g.save();
    g.translate(x, y);
    // 广交会展馆：一期四座波浪顶 + 二期两座大跨度顶 + 中央连廊
    for (let i = 0; i < 6; i++) {
      const bx = -132 + i * 45;
      const big = i >= 4;
      const h = big ? 44 : 32;
      const w = big ? 42 : 38;
      g.beginPath();
      g.moveTo(bx, 0);
      g.quadraticCurveTo(bx + w * 0.18, -h * 0.85, bx + w * 0.42, -h * 0.62);
      g.quadraticCurveTo(bx + w * 0.62, -h * 0.42, bx + w * 0.78, -h * 0.9);
      g.quadraticCurveTo(bx + w * 0.9, -h * 0.4, bx + w, 0);
      g.closePath();
      g.fillStyle = "rgba(226,223,208,.95)";
      g.fill();
      g.strokeStyle = "rgba(93,111,101,.42)";
      g.lineWidth = 0.8;
      g.stroke();
      // 玻璃幕墙竖线
      g.strokeStyle = "rgba(116,142,139,.5)";
      g.lineWidth = 0.55;
      for (let gl = 1; gl < 5; gl++) {
        const gx = bx + w * gl / 5;
        g.beginPath();
        g.moveTo(gx, -2);
        g.lineTo(gx, -h * (0.3 + 0.5 * Math.sin(gl * 1.3)));
        g.stroke();
      }
      // 屋脊高光
      g.strokeStyle = "rgba(247,243,231,.6)";
      g.lineWidth = 0.7;
      g.beginPath();
      g.moveTo(bx + w * 0.3, -h * 0.72);
      g.quadraticCurveTo(bx + w * 0.55, -h * 0.5, bx + w * 0.8, -h * 0.78);
      g.stroke();
      // 底座
      g.fillStyle = "rgba(79,120,121,.5)";
      g.fillRect(bx + 2, -2.4, w - 4, 3);
    }
    // 中央连廊
    g.fillStyle = "rgba(210,204,186,.9)";
    g.fillRect(-60, -8, 52, 8);
    g.strokeStyle = "rgba(93,111,101,.35)";
    g.lineWidth = 0.6;
    g.strokeRect(-60, -8, 52, 8);
    // 旗列
    for (let i = 0; i < 12; i++) {
      g.fillStyle = ["#b5543f", "#d1a54d", "#5f8778", "#6d8496"][i % 4];
      g.fillRect(-137 + i * 23, 6, 5, 3);
      g.strokeStyle = "rgba(92,83,62,.4)";
      g.lineWidth = 0.5;
      g.beginPath(); g.moveTo(-136 + i * 23, 6); g.lineTo(-136 + i * 23, 12); g.stroke();
    }
    g.restore();
    iconLabel(g, "琶洲 · 广交会展馆", x, y + 53, 11);
  }

  function drawGate(g, x, y) {
    shadowEllipse(g, x, y, 43, 10, 0.14);
    g.fillStyle = "#e5d9c0";
    g.fillRect(x - 31, y - 20, 5, 24);
    g.fillRect(x + 26, y - 20, 5, 24);
    g.fillStyle = "#5f7d68";
    g.beginPath();
    g.moveTo(x - 48, y - 21);
    g.quadraticCurveTo(x, y - 36, x + 48, y - 21);
    g.quadraticCurveTo(x, y - 28, x - 48, y - 21);
    g.fill();
    g.strokeStyle = "rgba(52,75,56,.55)";
    g.lineWidth = 0.7;
    g.stroke();
    g.fillStyle = "#9c4b3a";
    g.fillRect(x - 19, y - 22, 38, 8);
    g.font = '500 6px "Songti SC","SimSun",serif';
    g.fillStyle = "#f3e6cc";
    g.textAlign = "center";
    g.fillText("中山大学", x, y - 16);
    drawTree(g, x - 55, y + 3, 10, mulberry32(72));
    drawTree(g, x + 53, y + 4, 11, mulberry32(73));
    iconLabel(g, "中山大学", x, y + 44, 11);
  }

  function drawMountainIcon(g, x, y) {
    // a small pavilion near the peak
    const px = x - 5;
    const py = y + 2;
    g.fillStyle = "#d8c9ac";
    g.fillRect(px - 4, py - 12, 8, 10);
    g.fillStyle = "#536e59";
    g.beginPath();
    g.moveTo(px - 14, py - 12);
    g.quadraticCurveTo(px, py - 22, px + 14, py - 12);
    g.quadraticCurveTo(px, py - 16, px - 14, py - 12);
    g.fill();
    g.strokeStyle = "rgba(55,77,58,.45)";
    g.lineWidth = 0.6;
    g.stroke();
    g.strokeStyle = "rgba(245,238,222,.3)";
    g.lineWidth = 3;
    g.beginPath(); g.moveTo(x - 90, y + 50); g.bezierCurveTo(x - 50, y + 38, x - 20, y + 58, x + 20, y + 43); g.stroke();
  }

  // ---------------------------------------------------------
  // 近现代地标（新增大图细节）：镇海楼 / 石室 / 粤海关 / 海心沙 / 大剧院
  // ---------------------------------------------------------
  function drawZhenhai(g, x, y) {
    // 越秀山上的五层红墙楼阁：红砂岩台基 + 逐层收分 + 绿琉璃瓦檐
    shadowEllipse(g, x, y, 36, 8, 0.12);
    g.fillStyle = "rgba(118,131,105,.38)";
    g.beginPath();
    g.moveTo(x - 40, y + 14);
    g.quadraticCurveTo(x - 18, y - 2, x - 4, y - 6);
    g.quadraticCurveTo(x + 16, y - 2, x + 40, y + 14);
    g.closePath();
    g.fill();
    // 台基
    g.fillStyle = "#b0876a";
    g.fillRect(x - 17, y + 2, 34, 8);
    // 五层楼身
    for (let i = 0; i < 5; i++) {
      const w = 26 - i * 3.6;
      const baseY = y + 2 - (i + 1) * 8.2;
      g.fillStyle = i % 2 === 0 ? "#b4543f" : "#aa4d3a";
      g.fillRect(x - w / 2, baseY, w, 7.4);
      g.fillStyle = "rgba(243,235,214,.55)";
      g.fillRect(x - w / 2 + 2.6, baseY + 2.4, 2.2, 2.8);
      g.fillRect(x + w / 2 - 4.8, baseY + 2.4, 2.2, 2.8);
      g.beginPath();
      g.moveTo(x - w / 2 - 3.2, baseY + 0.6);
      g.quadraticCurveTo(x - w / 2 - 1.5, baseY - 2.6, x - w / 2 + 1.6, baseY - 3.4);
      g.lineTo(x + w / 2 - 1.6, baseY - 3.4);
      g.quadraticCurveTo(x + w / 2 + 1.5, baseY - 2.6, x + w / 2 + 3.2, baseY + 0.6);
      g.quadraticCurveTo(x, baseY - 1.2, x - w / 2 - 3.2, baseY + 0.6);
      g.closePath();
      g.fillStyle = "#4d6a56";
      g.fill();
      g.strokeStyle = "rgba(43,64,50,.5)";
      g.lineWidth = 0.5;
      g.stroke();
    }
    // 顶层匾额
    g.fillStyle = "#3f5145";
    g.fillRect(x - 6, y - 37, 12, 3.4);
    iconLabel(g, "镇海楼", x, y + 32, 10);
  }

  function drawCathedral(g, x, y) {
    // 石室圣心大教堂：全花岗岩哥特式——中殿 + 双尖塔 + 玫瑰窗 + 尖券门 + 扶壁 + 小尖饰。
    // 配色取 docs/ref/photos-2015-2017.md §7：花岗岩 #9C978D / 受光 #B5AFA5 /
    // 背光 #6E6A62、玫瑰窗 #4A5F9E + #8E3B4A、金色点 #C9A24A、铜门 #5A4A32。
    const GRANITE = "#9c978d";
    const GRANITE_LIGHT = "#b5afa5";
    const GRANITE_DARK = "#6e6a62";
    const SPIRE = "#8a857b";
    const SPIRE_DARK = "#5e5a52";
    const GLASS_BLUE = "#4a5f9e";
    const GLASS_RED = "#8e3b4a";
    const GOLD = "#c9a24a";
    const DOOR = "#5a4a32";
    const PLAZA = "#b3ada2";
    shadowEllipse(g, x, y, 34, 9, 0.14);
    // 前广场 + 台阶
    g.globalAlpha = 0.55;
    g.fillStyle = PLAZA;
    g.fillRect(x - 26, y + 2, 52, 5);
    g.globalAlpha = 1;
    g.fillStyle = GRANITE_LIGHT;
    g.fillRect(x - 16, y - 1.6, 32, 1.6);
    g.fillRect(x - 13, y + 0.1, 26, 1.4);
    // 中殿主体
    g.fillStyle = GRANITE;
    g.fillRect(x - 13, y - 22, 26, 22);
    g.strokeStyle = "rgba(78,74,66,.55)";
    g.lineWidth = 0.7;
    g.strokeRect(x - 13, y - 22, 26, 22);
    // 两侧扶壁（带小尖顶）
    [-1, 1].forEach(side => {
      const bx = side < 0 ? x - 15.4 : x + 12.8;
      g.fillStyle = GRANITE_LIGHT;
      g.fillRect(bx, y - 23, 2.6, 23);
      g.strokeStyle = "rgba(78,74,66,.45)";
      g.lineWidth = 0.5;
      g.strokeRect(bx, y - 23, 2.6, 23);
      g.fillStyle = SPIRE;
      g.beginPath();
      g.moveTo(bx - 0.8, y - 23);
      g.lineTo(bx + 1.3, y - 28.5);
      g.lineTo(bx + 3.4, y - 23);
      g.closePath();
      g.fill();
    });
    // 正立面（双塔之间的中段）
    g.fillStyle = GRANITE_LIGHT;
    g.fillRect(x - 9.2, y - 23, 18.4, 23);
    g.strokeStyle = "rgba(78,74,66,.45)";
    g.lineWidth = 0.6;
    g.strokeRect(x - 9.2, y - 23, 18.4, 23);
    // 尖券门：中央大铜门 + 两侧小门（尖拱 + 层叠拱券）
    const portal = (px, pw, ph) => {
      g.beginPath();
      g.moveTo(px - pw / 2, y);
      g.lineTo(px - pw / 2, y - ph * 0.5);
      g.quadraticCurveTo(px - pw / 2, y - ph * 0.88, px, y - ph);
      g.quadraticCurveTo(px + pw / 2, y - ph * 0.88, px + pw / 2, y - ph * 0.5);
      g.lineTo(px + pw / 2, y);
      g.closePath();
      g.fillStyle = DOOR;
      g.fill();
      g.strokeStyle = GRANITE_DARK;
      g.lineWidth = 0.6;
      g.stroke();
      // 拱券线脚
      g.strokeStyle = "rgba(232,227,216,.65)";
      g.lineWidth = 0.5;
      for (let k = 1; k <= 2; k++) {
        const s = 1 - k * 0.16;
        g.beginPath();
        g.moveTo(px - pw / 2 * s, y - ph * 0.08);
        g.lineTo(px - pw / 2 * s, y - ph * 0.5 * s);
        g.quadraticCurveTo(px - pw / 2 * s, y - ph * 0.88 * s, px, y - ph * s);
        g.quadraticCurveTo(px + pw / 2 * s, y - ph * 0.88 * s, px + pw / 2 * s, y - ph * 0.5 * s);
        g.lineTo(px + pw / 2 * s, y - ph * 0.08);
        g.stroke();
      }
      // 铜门竖缝
      g.strokeStyle = "rgba(30,24,16,.45)";
      g.lineWidth = 0.4;
      g.beginPath();
      g.moveTo(px, y);
      g.lineTo(px, y - ph * 0.6);
      g.stroke();
    };
    portal(x, 5.8, 9);
    portal(x - 6.4, 3, 6);
    portal(x + 6.4, 3, 6);
    // 玫瑰窗：花岗岩窗框 + 彩色玻璃扇面 + 石券辐条 + 金色花心
    const roseY = y - 16.4;
    g.fillStyle = GRANITE_LIGHT;
    g.beginPath(); g.arc(x, roseY, 5.4, 0, Math.PI * 2); g.fill();
    g.strokeStyle = GRANITE_DARK;
    g.lineWidth = 0.7;
    g.stroke();
    for (let i = 0; i < 8; i++) {
      const a0 = (i / 8) * Math.PI * 2;
      const a1 = ((i + 1) / 8) * Math.PI * 2;
      g.beginPath();
      g.arc(x, roseY, 4.3, a0, a1);
      g.arc(x, roseY, 0.9, a1, a0, true);
      g.closePath();
      g.fillStyle = i % 2 === 0 ? GLASS_BLUE : GLASS_RED;
      g.fill();
    }
    g.strokeStyle = "rgba(232,227,216,.7)";
    g.lineWidth = 0.5;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      g.beginPath();
      g.moveTo(x + Math.cos(a) * 0.9, roseY + Math.sin(a) * 0.9);
      g.lineTo(x + Math.cos(a) * 4.3, roseY + Math.sin(a) * 4.3);
      g.stroke();
    }
    g.beginPath(); g.arc(x, roseY, 3, 0, Math.PI * 2);
    g.strokeStyle = "rgba(232,227,216,.55)";
    g.stroke();
    g.fillStyle = GOLD;
    g.beginPath(); g.arc(x, roseY, 0.9, 0, Math.PI * 2); g.fill();
    // 山花 + 十字
    g.fillStyle = GRANITE_LIGHT;
    g.beginPath();
    g.moveTo(x - 9.2, y - 23);
    g.lineTo(x, y - 33.5);
    g.lineTo(x + 9.2, y - 23);
    g.closePath();
    g.fill();
    g.strokeStyle = "rgba(78,74,66,.5)";
    g.lineWidth = 0.6;
    g.stroke();
    g.strokeStyle = GRANITE_DARK;
    g.lineWidth = 0.9;
    g.beginPath();
    g.moveTo(x, y - 33.5); g.lineTo(x, y - 38.6);
    g.moveTo(x - 2, y - 36.8); g.lineTo(x + 2, y - 36.8);
    g.stroke();
    // 双尖塔（塔身 → 钟室尖券窗 → 檐口 → 尖锥 → 十字）
    [-14, 14].forEach(dx => {
      const tx = x + dx - 5;
      // 塔身
      g.fillStyle = GRANITE;
      g.fillRect(tx, y - 32, 10, 32);
      g.strokeStyle = "rgba(78,74,66,.5)";
      g.lineWidth = 0.6;
      g.strokeRect(tx, y - 32, 10, 32);
      // 角部隅石（明暗交替）
      g.fillStyle = GRANITE_DARK;
      g.globalAlpha = 0.35;
      for (let k = 0; k < 6; k++) {
        g.fillRect(tx, y - 4 - k * 5, 1.4, 2.4);
        g.fillRect(tx + 8.6, y - 4 - k * 5, 1.4, 2.4);
      }
      g.globalAlpha = 1;
      // 楼层线脚
      g.fillStyle = GRANITE_LIGHT;
      g.fillRect(tx - 0.5, y - 12, 11, 1);
      g.fillRect(tx - 0.5, y - 22, 11, 1);
      // 钟室尖券窗（百叶）
      g.fillStyle = GRANITE_DARK;
      g.beginPath();
      g.moveTo(tx + 2.8, y - 23.5);
      g.lineTo(tx + 2.8, y - 28.5);
      g.quadraticCurveTo(tx + 2.8, y - 30.6, tx + 5, y - 31.2);
      g.quadraticCurveTo(tx + 7.2, y - 30.6, tx + 7.2, y - 28.5);
      g.lineTo(tx + 7.2, y - 23.5);
      g.closePath();
      g.fill();
      g.strokeStyle = "rgba(232,227,216,.5)";
      g.lineWidth = 0.4;
      for (let k = 0; k < 3; k++) {
        g.beginPath();
        g.moveTo(tx + 3.6 + k * 1.4, y - 24.5);
        g.lineTo(tx + 3.6 + k * 1.4, y - 29.6);
        g.stroke();
      }
      // 檐口挑出
      g.fillStyle = GRANITE_LIGHT;
      g.fillRect(tx - 1.2, y - 33.2, 12.4, 1.4);
      // 尖锥
      g.fillStyle = SPIRE;
      g.beginPath();
      g.moveTo(tx - 0.9, y - 33.2);
      g.lineTo(tx + 5, y - 47);
      g.lineTo(tx + 10.9, y - 33.2);
      g.closePath();
      g.fill();
      g.strokeStyle = SPIRE_DARK;
      g.lineWidth = 0.55;
      g.stroke();
      // 尖锥棱线
      g.strokeStyle = "rgba(216,211,200,.4)";
      g.lineWidth = 0.4;
      g.beginPath();
      g.moveTo(tx + 5, y - 47);
      g.lineTo(tx + 3.2, y - 33.2);
      g.moveTo(tx + 5, y - 47);
      g.lineTo(tx + 6.8, y - 33.2);
      g.stroke();
      // 四角小尖饰
      [-1, 1].forEach(s => {
        const px = tx + 5 + s * 5.4;
        g.fillStyle = SPIRE_DARK;
        g.beginPath();
        g.moveTo(px - 1.2, y - 33.2);
        g.lineTo(px, y - 38.4);
        g.lineTo(px + 1.2, y - 33.2);
        g.closePath();
        g.fill();
      });
      // 塔尖十字
      g.strokeStyle = SPIRE_DARK;
      g.lineWidth = 0.7;
      g.beginPath();
      g.moveTo(tx + 5, y - 47); g.lineTo(tx + 5, y - 51);
      g.moveTo(tx + 3.6, y - 49.4); g.lineTo(tx + 6.4, y - 49.4);
      g.stroke();
    });
    iconLabel(g, "石室圣心大教堂", x, y + 30, 10);
  }

  function drawCustoms(g, x, y) {
    // 粤海关大钟楼：新古典主义——3 层横楼 + 8 根白色立柱 + 中央钟楼（钟面 + 山花 + 小穹顶 + 旗杆）。
    // 配色取 docs/ref/photos-2015-2017.md §8：米白石材 #DCD5C5、立柱 #E2DBCC、
    // 窗洞 #4A4136、钟面 #F2EFE6 / 黑针 #222、檐口 #C4BCAA、屋顶 #6E6A62。
    const STONE = "#dcd5c5";
    const STONE_LIGHT = "#ede6d6";
    const STONE_DARK = "#b0a896";
    const COLUMN = "#e2dbcc";
    const WINDOW = "#4a4136";
    const CLOCK_FACE = "#f2efe6";
    const HAND = "#222222";
    const CORNICE = "#c4bcaa";
    const ROOF = "#6e6a62";
    shadowEllipse(g, x, y, 30, 8, 0.13);
    // 台基 / 台阶
    g.fillStyle = STONE_DARK;
    g.globalAlpha = 0.7;
    g.fillRect(x - 19, y + 2, 38, 3);
    g.globalAlpha = 1;
    g.fillStyle = STONE_LIGHT;
    g.fillRect(x - 16, y - 0.4, 32, 1.6);
    g.fillRect(x - 13, y + 1, 26, 1.2);
    // 主体 3 层
    g.fillStyle = STONE;
    g.fillRect(x - 17, y - 24, 34, 24);
    g.strokeStyle = "rgba(99,86,63,.42)";
    g.lineWidth = 0.7;
    g.strokeRect(x - 17, y - 24, 34, 24);
    // 楼层檐口线脚
    g.fillStyle = CORNICE;
    g.fillRect(x - 17.6, y - 8.4, 35.2, 1.2);
    g.fillRect(x - 17.6, y - 16.4, 35.2, 1.2);
    // 窗：底层高窗 + 上两层方窗（深色窗洞 + 白色窗台）
    const winCols = [-14, -10, -6, 6, 10, 14];
    winCols.forEach(wx => {
      g.fillStyle = WINDOW;
      g.fillRect(x + wx - 1.3, y - 14.6, 2.6, 5.4);
      g.fillRect(x + wx - 1.3, y - 6.6, 2.6, 4.8);
      g.fillRect(x + wx - 1.3, y - 22.4, 2.6, 4.2);
      g.fillStyle = STONE_LIGHT;
      g.fillRect(x + wx - 1.6, y - 8.9, 3.2, 0.6);
      g.fillRect(x + wx - 1.6, y - 16.9, 3.2, 0.6);
    });
    // 正立面 8 根白色立柱（柱础 + 柱头）
    g.fillStyle = COLUMN;
    for (let i = 0; i < 8; i++) {
      const cx = x - 14 + i * 4;
      g.fillRect(cx - 0.8, y - 23.4, 1.6, 15);
      g.fillRect(cx - 1.4, y - 9, 2.8, 1.2);
      g.fillRect(cx - 1.4, y - 24.2, 2.8, 1.2);
    }
    // 檐口 + 女儿墙栏杆
    g.fillStyle = CORNICE;
    g.fillRect(x - 18.2, y - 25.4, 36.4, 1.6);
    g.fillStyle = STONE_LIGHT;
    g.fillRect(x - 17.4, y - 27.4, 34.8, 2);
    g.strokeStyle = "rgba(120,106,80,.4)";
    g.lineWidth = 0.45;
    for (let i = 0; i < 17; i++) {
      const bx = x - 16.4 + i * 2.1;
      g.beginPath();
      g.moveTo(bx, y - 27.4);
      g.lineTo(bx, y - 25.4);
      g.stroke();
    }
    // 中央钟楼：塔身（含钟室）+ 钟面 + 山花 + 小穹顶 + 旗杆
    g.fillStyle = STONE;
    g.fillRect(x - 6.2, y - 42, 12.4, 18);
    g.strokeStyle = "rgba(99,86,63,.45)";
    g.lineWidth = 0.6;
    g.strokeRect(x - 6.2, y - 42, 12.4, 18);
    // 塔身两侧壁柱
    g.fillStyle = STONE_LIGHT;
    g.fillRect(x - 6.8, y - 42, 1.6, 18);
    g.fillRect(x + 5.2, y - 42, 1.6, 18);
    // 钟面
    g.fillStyle = CLOCK_FACE;
    g.beginPath(); g.arc(x, y - 35.8, 4.4, 0, Math.PI * 2); g.fill();
    g.strokeStyle = STONE_DARK;
    g.lineWidth = 0.9;
    g.stroke();
    // 钟点刻度
    g.strokeStyle = HAND;
    g.lineWidth = 0.4;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      g.beginPath();
      g.moveTo(x + Math.cos(a) * 3.5, y - 35.8 + Math.sin(a) * 3.5);
      g.lineTo(x + Math.cos(a) * 4.1, y - 35.8 + Math.sin(a) * 4.1);
      g.stroke();
    }
    // 时针 / 分针
    g.lineWidth = 0.75;
    g.beginPath();
    g.moveTo(x, y - 35.8); g.lineTo(x, y - 38.9);
    g.moveTo(x, y - 35.8); g.lineTo(x + 2.6, y - 34.7);
    g.stroke();
    g.fillStyle = HAND;
    g.beginPath(); g.arc(x, y - 35.8, 0.5, 0, Math.PI * 2); g.fill();
    // 山花（三角楣）
    g.fillStyle = STONE_LIGHT;
    g.beginPath();
    g.moveTo(x - 7.4, y - 42);
    g.lineTo(x, y - 47.6);
    g.lineTo(x + 7.4, y - 42);
    g.closePath();
    g.fill();
    g.strokeStyle = "rgba(99,86,63,.5)";
    g.lineWidth = 0.6;
    g.stroke();
    // 小穹顶 + 旗杆
    g.fillStyle = ROOF;
    g.beginPath();
    g.arc(x, y - 47.6, 4.2, Math.PI, 0);
    g.fill();
    g.strokeStyle = "rgba(60,58,52,.5)";
    g.lineWidth = 0.5;
    g.stroke();
    g.strokeStyle = "#4a4b45";
    g.lineWidth = 0.7;
    g.beginPath();
    g.moveTo(x, y - 51.6); g.lineTo(x, y - 56.4);
    g.stroke();
    g.fillStyle = "#a8442f";
    g.fillRect(x + 0.2, y - 56.2, 4.2, 2.6);
    // 中央入口
    g.fillStyle = WINDOW;
    g.beginPath();
    g.moveTo(x - 2.6, y);
    g.lineTo(x - 2.6, y - 4.4);
    g.quadraticCurveTo(x - 2.6, y - 6.6, x, y - 7);
    g.quadraticCurveTo(x + 2.6, y - 6.6, x + 2.6, y - 4.4);
    g.lineTo(x + 2.6, y);
    g.closePath();
    g.fill();
    g.strokeStyle = STONE_DARK;
    g.lineWidth = 0.5;
    g.stroke();
    iconLabel(g, "粤海关大钟楼", x, y + 26, 10);
  }

  function drawHaixinsha(g, x, y) {
    // 海心沙亚运公园：船形看台 + 两片帆船顶棚
    shadowEllipse(g, x, y, 34, 8, 0.1);
    g.beginPath();
    g.moveTo(x - 32, y + 2);
    g.quadraticCurveTo(x - 14, y + 12, x + 4, y + 8);
    g.quadraticCurveTo(x + 22, y + 12, x + 31, y - 1);
    g.lineTo(x + 26, y - 7);
    g.quadraticCurveTo(x + 6, y - 3, x - 26, y - 5);
    g.closePath();
    g.fillStyle = "rgba(219,208,186,.92)";
    g.fill();
    g.strokeStyle = "rgba(96,85,64,.42)";
    g.lineWidth = 0.6;
    g.stroke();
    g.strokeStyle = "rgba(120,106,80,.4)";
    g.lineWidth = 0.5;
    for (let i = 0; i < 3; i++) {
      g.beginPath();
      g.moveTo(x - 24 + i * 2, y - 1 + i * 2.4);
      g.quadraticCurveTo(x, y + 3 + i * 2.2, x + 22 - i * 2, y - 0.6 + i * 2.4);
      g.stroke();
    }
    g.fillStyle = "rgba(236,228,208,.9)";
    [[-18, -4, -8, -22, 2, -6], [4, -5, 12, -20, 20, -3]].forEach(s => {
      g.beginPath();
      g.moveTo(x + s[0], y + s[1]);
      g.quadraticCurveTo(x + (s[0] + s[2]) / 2 + 2, y + s[3] - 2, x + s[4], y + s[5]);
      g.lineTo(x + s[0] + 3, y + s[1] + 1);
      g.closePath();
      g.fill();
      g.strokeStyle = "rgba(118,128,112,.5)";
      g.lineWidth = 0.5;
      g.stroke();
    });
    iconLabel(g, "海心沙", x, y + 24, 10);
  }

  function drawOpera(g, x, y) {
    // 广州大剧院：圆润双砾体量 + 玻璃幕缝 + 屋面反光
    shadowEllipse(g, x, y, 30, 8, 0.1);
    g.beginPath();
    g.moveTo(x - 28, y + 1);
    g.bezierCurveTo(x - 26, y - 16, x - 8, y - 21, x + 2, y - 8);
    g.bezierCurveTo(x + 6, y - 3, x + 2, y + 2, x - 28, y + 1);
    g.closePath();
    g.fillStyle = "rgba(206,196,174,.94)";
    g.fill();
    g.strokeStyle = "rgba(96,85,64,.42)";
    g.lineWidth = 0.7;
    g.stroke();
    g.strokeStyle = "rgba(126,134,122,.45)";
    g.lineWidth = 0.5;
    for (let i = 0; i < 3; i++) {
      g.beginPath();
      g.moveTo(x - 22 + i * 4, y + 0.6);
      g.quadraticCurveTo(x - 16 + i * 4, y - 12 + i * 1.4, x - 8 + i * 3, y - 14 + i * 1.6);
      g.stroke();
    }
    g.beginPath();
    g.moveTo(x + 1, y + 2);
    g.bezierCurveTo(x + 6, y - 12, x + 22, y - 17, x + 28, y - 3);
    g.bezierCurveTo(x + 24, y + 4, x + 8, y + 6, x + 1, y + 2);
    g.closePath();
    g.fillStyle = "rgba(213,203,180,.92)";
    g.fill();
    g.strokeStyle = "rgba(96,85,64,.4)";
    g.lineWidth = 0.6;
    g.stroke();
    g.strokeStyle = "rgba(246,241,226,.5)";
    g.lineWidth = 0.6;
    g.beginPath();
    g.moveTo(x - 20, y - 6);
    g.quadraticCurveTo(x - 12, y - 16, x - 4, y - 12);
    g.stroke();
    iconLabel(g, "广州大剧院", x, y + 24, 10);
  }

  // ---------------------------------------------------------
  // Labels / furniture
  // ---------------------------------------------------------
  function drawLabels(g) {
    // district names as pale watermarks
    D.DISTRICTS.forEach(d => {
      g.save();
      g.translate(d.x, d.y);
      g.rotate(-0.04);
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.font = `400 ${d.size}px "STKaiti","KaiTi","Songti SC",serif`;
      g.fillStyle = "rgba(54,80,60,.105)";
      const chars = d.name.split("");
      const step = d.size * 1.25;
      chars.forEach((ch, i) => {
        g.fillText(ch, (i - (chars.length - 1) / 2) * step, 0);
      });
      g.font = '500 8px "Helvetica Neue",sans-serif';
      g.fillStyle = "rgba(54,80,60,.09)";
      g.fillText(d.id.toUpperCase() + " DISTRICT", 0, d.size * 0.7);
      g.restore();
    });

    // 真实街区小字：用 GEO 把真实经纬度投影到世界坐标；旧数据环境退回旧手写坐标
    const NEIGHBOURHOODS = [
      ["海珠广场", 23.1148, 113.2600], ["江南西", 23.0975, 113.2685],
      ["客村", 23.0990, 113.3149], ["赤岗", 23.0985, 113.3290],
      ["员村", 23.1130, 113.3550], ["淘金", 23.1355, 113.2810],
      ["东山口", 23.1265, 113.2885], ["沙园", 23.0950, 113.2545],
      ["宝岗大道", 23.0915, 113.2670], ["五山", 23.1520, 113.3400],
      ["广州东站", 23.1490, 113.3230], ["荔枝湾", 23.1170, 113.2350],
      ["一德路", 23.1160, 113.2555], ["文明路", 23.1205, 113.2695],
      ["太古仓", 23.0890, 113.2440], ["中大北门", 23.1030, 113.2985],
      ["白鹅潭", 23.1060, 113.2350], ["天河城", 23.1325, 113.3275],
      ["杨箕", 23.1280, 113.3020], ["昌岗", 23.0905, 113.2680],
      ["晓港", 23.0930, 113.2760], ["芳村", 23.0950, 113.2300],
      ["石围塘", 23.1010, 113.2285], ["黄沙", 23.1119, 113.2350]
    ];
    const neighbourhoods = [];
    if (GEO && typeof GEO.project === "function") {
      NEIGHBOURHOODS.forEach(n => {
        const p = GEO.project(n[1], n[2]);
        neighbourhoods.push([n[0], p.x, p.y]);
      });
    } else {
      neighbourhoods.push(
        ["海珠广场", 1080, 1374], ["江南西", 1085, 1568], ["客村", 1490, 1404],
        ["赤岗", 1815, 1520], ["员村", 2380, 1090], ["淘金", 1480, 742],
        ["东山口", 1372, 816], ["沙园", 845, 1640], ["宝岗大道", 1175, 1670],
        ["五山", 2010, 500], ["广州东站", 2390, 430], ["荔枝湾", 625, 930],
        ["一德路", 960, 1010], ["文明路", 1115, 1000], ["太古仓", 940, 1398],
        ["中大北门", 1350, 1408]
      );
    }
    g.save();
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = '500 7px "PingFang SC","Microsoft YaHei",sans-serif';
    neighbourhoods.forEach(n => {
      const x = n[1], y = n[2];
      if (isWater(x, y)) return;
      g.strokeStyle = "rgba(247,241,228,.8)";
      g.lineWidth = 2.7;
      g.strokeText(n[0], x, y);
      g.fillStyle = "rgba(91,101,80,.55)";
      g.fillText(n[0], x, y);
      g.fillStyle = "rgba(159,74,56,.42)";
      g.beginPath();
      g.arc(x - g.measureText(n[0]).width / 2 - 4, y, 1.2, 0, Math.PI * 2);
      g.fill();
    });
    g.restore();

    // landmark labels
    D.LANDMARKS.forEach(lm => {
      if (!lm.name) return;
      const ownLabel = ["village", "plaza", "tower", "expo", "gate", "mountain", "arch", "ancestral", "fiveRams", "hall", "arcade", "shamian", "cbd", "stadium", "station", "zhenhai", "cathedral", "customs", "haixinsha", "opera", "lake", "bridge"];
      if (ownLabel.includes(lm.draw)) return;
      iconLabel(g, lm.name, lm.x, lm.y + (lm.labelY || 30), 10);
    });

    // small hand-written notes
    g.save();
    g.font = '400 12px "STKaiti","KaiTi",serif';
    g.fillStyle = "rgba(113,94,65,.42)";
    g.translate(3060, 1830);
    g.rotate(Math.PI / 2);
    g.fillText("珠水云山 · 得闲饮茶", 0, 0);
    g.restore();

    // river captions：沿新河道参数位置取点，标在北岸外侧
    g.save();
    g.font = '400 9px "Songti SC","SimSun",serif';
    g.fillStyle = "rgba(89,94,73,.48)";
    [["白鹅潭", 0.045], ["沙面", 0.13], ["海心沙", 0.63], ["琶洲", 0.9]].forEach(item => {
      const s = riverSampleAt(item[1]);
      if (!s) return;
      g.fillText(item[0], s.x, s.y - s.halfW - 11);
    });
    g.restore();
  }

  function drawMapFurniture(g) {
    // cartouche, tucked into the south-east corner of the sheet
    g.save();
    g.translate(2600, 1880);
    rr(g, 78, 78, 242, 104, 2);
    g.fillStyle = "rgba(244,237,223,.72)";
    g.fill();
    g.strokeStyle = "rgba(57,76,60,.3)";
    g.lineWidth = 1;
    g.stroke();
    rr(g, 84, 84, 230, 92, 1);
    g.strokeStyle = "rgba(57,76,60,.14)";
    g.stroke();
    g.fillStyle = "rgba(43,64,49,.78)";
    g.font = '500 23px "STKaiti","KaiTi","Songti SC",serif';
    g.fillText("羊城内外", 102, 120);
    g.font = '400 9px "Songti SC","SimSun",serif';
    g.fillStyle = "rgba(55,76,59,.48)";
    g.fillText("广 州 · 行 旅 图", 104, 141);
    g.font = '400 7px "Helvetica Neue",sans-serif';
    g.fillStyle = "rgba(55,76,59,.33)";
    g.fillText("A WALKER'S MAP OF CANTON  ·  N 23°06′", 104, 159);
    g.fillStyle = RED;
    g.globalAlpha = 0.85;
    g.fillRect(274, 103, 27, 50);
    g.fillStyle = "#f5ead3";
    g.font = '400 18px "STKaiti","KaiTi",serif';
    g.fillText("穗", 280, 136);
    g.restore();

    // scale bar（W1：与地图真实投影比例统一——按 500 真实米反算世界单位长度，
    // 不再用 80 单位硬编码再四舍五入成 550 M）
    g.save();
    g.translate(90, 201);
    const barMeters = 500;
    const barUnits = barMeters * UNITS_PER_REAL_METER; // ≈74.8 世界单位
    g.strokeStyle = "rgba(57,76,59,.45)";
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(barUnits, 0); g.stroke();
    for (let i = 0; i < 5; i++) {
      g.beginPath(); g.moveTo(i * barUnits / 5, -3); g.lineTo(i * barUnits / 5, 3); g.stroke();
    }
    g.font = '400 7px "Helvetica Neue",sans-serif';
    g.fillStyle = "rgba(57,76,59,.4)";
    g.fillText(`0              ${barMeters} M`, 0, 14);
    g.restore();

    // compass rose
    g.save();
    g.translate(2985, 350);
    g.globalAlpha = 0.32;
    g.strokeStyle = "#314c3d";
    g.fillStyle = "#314c3d";
    g.lineWidth = 0.8;
    g.beginPath(); g.arc(0, 0, 51, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(0, 0, 38, 0, Math.PI * 2); g.stroke();
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const r = i % 4 === 0 ? 34 : i % 2 === 0 ? 16 : 8;
      g.beginPath();
      g.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      g.lineTo(Math.cos(a + 0.18) * 11, Math.sin(a + 0.18) * 11);
      g.lineTo(Math.cos(a) * 18, Math.sin(a) * 18);
      g.closePath();
      g.fill();
    }
    g.font = '500 16px "Songti SC","SimSun",serif';
    g.textAlign = "center";
    g.fillText("北", 0, -61);
    g.font = '500 8px "Helvetica Neue",sans-serif';
    g.fillText("N", 0, 37);
    g.restore();

    // thin double border
    g.save();
    g.strokeStyle = "rgba(63,81,62,.16)";
    g.lineWidth = 1;
    g.strokeRect(12, 12, W - 24, H - 24);
    g.strokeStyle = "rgba(63,81,62,.07)";
    g.strokeRect(20, 20, W - 40, H - 40);
    g.restore();
  }

  // ---------------------------------------------------------
  // Ambient city life
  // ---------------------------------------------------------
  function buildAmbient() {
    const rnd = mulberry32(66501);
    const cars = [];
    const roadPaths = D.ROADS.filter(r => r.major).map(r => ({ ...r, path: measureRoadPath(r.pts) }));
    for (let i = 0; i < 15; i++) {
      const r = roadPaths[Math.floor(rnd() * roadPaths.length)];
      const type = rnd() < 0.56 ? "car" : rnd() < 0.75 ? "taxi" : "bus";
      cars.push({
        road: r,
        p: rnd(),
        speed: (type === "bus" ? 24 : 37) + rnd() * 30,
        dir: rnd() < 0.5 ? 1 : -1,
        type,
        color: ["#b04f3c", "#78918d", "#c3a35e", "#d0c6b0", "#607a72"][Math.floor(rnd() * 5)],
        wobble: rnd() * Math.PI * 2
      });
    }
    const people = [];
    for (let i = 0; i < 64; i++) {
      let placed = null;
      for (let attempt = 0; attempt < 10 && !placed; attempt++) {
        const r = roadPaths[Math.floor(rnd() * roadPaths.length)];
        const pt = pointAlong(r.path, rnd());
        const side = rnd() < 0.5 ? 1 : -1;
        const off = roadDrawW(r) * 0.5 + 3 + rnd() * 16;
        const nx = -Math.sin(pt.angle), ny = Math.cos(pt.angle);
        const x = pt.x + nx * off * side;
        const y = pt.y + ny * off * side;
        if (x < 30 || y < 30 || x > W - 30 || y > H - 30) continue;
        if (isWater(x, y)) continue;
        placed = { x, y };
      }
      if (!placed) continue;
      people.push({
        x: placed.x, y: placed.y,
        color: ["#4d5c4e", "#7c5948", "#5a6570", "#8a6e4d", "#4f6f62"][Math.floor(rnd() * 5)],
        phase: rnd() * Math.PI * 2,
        speed: 1.5 + rnd() * 3,
        amp: 1.5 + rnd() * 5
      });
    }
    const boats = [];
    for (let i = 0; i < 5; i++) {
      boats.push({
        t: 0.08 + i * 0.18 + (rnd() - 0.5) * 0.05, // 沿河道弧长参数
        speed: 3.2 + rnd() * 3.4,                   // 世界单位/秒
        lateral: (rnd() - 0.5) * 0.55,              // 相对半宽的横向偏移
        kind: i === 2 ? "cruise" : "ferry",
        dir: rnd() < 0.5 ? 1 : -1
      });
    }
    const birds = [];
    for (let i = 0; i < 9; i++) {
      birds.push({
        x: 400 + rnd() * 2400,
        y: 180 + rnd() * 900,
        phase: rnd() * 100,
        speed: 3 + rnd() * 5,
        scale: 0.7 + rnd() * 0.7
      });
    }
    ambient = { cars, people, boats, birds, time: 0 };
  }

  function updateAmbient(dt) {
    if (!ambient) return;
    ambient.time += dt;
    const cars = ambient.cars;
    cars.forEach(c => {
      c.p += (c.speed * c.dir * dt) / c.road.path.total;
      if (c.p > 1) c.p -= 1;
      if (c.p < 0) c.p += 1;
    });
    const boats = ambient.boats;
    const geo = ensureRiverGeometry();
    const riverLen = geo.main ? geo.main.total : 1;
    boats.forEach(b => {
      b.t += (b.speed * b.dir * dt) / riverLen;
      if (b.t > 1) b.t -= 1;
      if (b.t < 0) b.t += 1;
    });
    const birds = ambient.birds;
    birds.forEach(b => {
      b.x += b.speed * dt;
      if (b.x > W + 30) b.x = -30;
    });
  }

  function drawAmbient(g, timeInfo, night) {
    if (!ambient) return;
    const t = ambient.time;
    // boats（沿折线河道采样，桥面附近避让）
    ambient.boats.forEach(b => {
      const s = riverSampleAt(b.t);
      if (!s) return;
      const lateral = b.lateral * s.halfW;
      const x = s.x + s.nx * lateral;
      const y = s.y + s.ny * lateral;
      if (nearBridgeDeck(x, y, 8)) return;
      g.save();
      g.translate(x, y);
      g.rotate(Math.atan2(s.ty, s.tx));
      if (b.dir < 0) g.scale(-1, 1);
      const w = b.kind === "cruise" ? 36 : 20;
      const h = b.kind === "cruise" ? 10 : 6;
      g.fillStyle = "rgba(39,73,72,.18)";
      g.beginPath(); g.ellipse(0, 5, w * 0.9, 4, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = b.kind === "cruise" ? "#e6dcc4" : "#ddd2b9";
      g.beginPath();
      g.moveTo(-w, 0); g.lineTo(w * 0.72, 0); g.lineTo(w * 0.9, -h * 0.5); g.lineTo(-w * 0.75, -h * 0.45); g.closePath();
      g.fill();
      g.strokeStyle = "rgba(72,92,81,.55)";
      g.lineWidth = 0.6;
      g.stroke();
      g.fillStyle = b.kind === "cruise" ? "#b64f3b" : "#6d8d83";
      g.fillRect(-w * 0.25, -h * 1.55, w * 0.42, h * 0.95);
      g.fillStyle = "rgba(87,119,109,.65)";
      g.fillRect(-w * 0.18, -h * 1.35, w * 0.15, h * 0.32);
      g.strokeStyle = "rgba(238,235,213,.48)";
      g.lineWidth = 0.7;
      g.beginPath(); g.moveTo(-w, 2); g.lineTo(-w - 16, 5); g.stroke();
      if (night) {
        g.fillStyle = "rgba(244,201,119,.9)";
        g.beginPath(); g.arc(w * 0.3, -h * 1.2, 1.5, 0, Math.PI * 2); g.fill();
      }
      g.restore();
    });

    // pedestrians
    const people = ambient.people;
    const n = night ? Math.floor(people.length * 0.4) : people.length;
    for (let i = 0; i < n; i++) {
      const p = people[i];
      const bob = Math.sin(t * p.speed + p.phase) * 0.6;
      const sway = Math.cos(t * 0.7 + p.phase) * p.amp;
      const x = p.x + sway;
      const y = p.y + bob;
      if (isWater(x, y)) continue;
      g.save();
      g.translate(x, y);
      g.scale(AMBIENT_PERSON_SCALE, AMBIENT_PERSON_SCALE);
      g.globalAlpha = night ? 0.38 : 0.62;
      g.fillStyle = "rgba(53,69,54,.2)";
      g.beginPath(); g.ellipse(1.6, 2.2, 3.2, 1.4, 0, 0, Math.PI * 2); g.fill();
      g.strokeStyle = p.color;
      g.lineWidth = 1.25;
      g.lineCap = "round";
      g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -4.8); g.stroke();
      g.beginPath(); g.moveTo(0, -4.2); g.lineTo(-2, -0.5); g.moveTo(0, -4.2); g.lineTo(2, -0.2); g.stroke();
      g.fillStyle = "#c4ae91";
      g.beginPath(); g.arc(0, -6.2, 1.35, 0, Math.PI * 2); g.fill();
      g.restore();
    }

    // cars
    ambient.cars.forEach(c => {
      const p = pointAlong(c.road.path, c.p);
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.angle + (c.dir < 0 ? Math.PI : 0));
      const len = c.type === "bus" ? 21 : 11;
      const wid = c.type === "bus" ? 8 : 6;
      g.globalAlpha = night ? 0.8 : 0.88;
      g.fillStyle = "rgba(53,65,50,.16)";
      rr(g, -len / 2 + 2, -wid / 2 + 2.5, len, wid, 2);
      g.fill();
      g.fillStyle = c.type === "taxi" ? "#b6944d" : c.type === "bus" ? "#557c68" : c.color;
      rr(g, -len / 2, -wid / 2, len, wid, 2);
      g.fill();
      g.strokeStyle = "rgba(72,70,52,.4)";
      g.lineWidth = 0.5;
      g.stroke();
      g.fillStyle = "rgba(244,237,219,.65)";
      g.fillRect(len * 0.2, -wid * 0.3, len * 0.22, wid * 0.6);
      if (c.type === "taxi") {
        g.fillStyle = "rgba(247,241,227,.8)";
        g.fillRect(-len * 0.04, -wid / 2 + 0.5, len * 0.32, 1.2);
      }
      if (night) {
        g.fillStyle = "rgba(248,214,145,.9)";
        g.beginPath(); g.arc(len / 2 - 1, -wid * 0.24, 1.2, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.arc(len / 2 - 1, wid * 0.24, 1.2, 0, Math.PI * 2); g.fill();
        g.fillStyle = "rgba(240,219,157,.15)";
        g.beginPath();
        g.moveTo(len / 2, -wid / 2); g.lineTo(len / 2 + 25, -wid * 1.8); g.lineTo(len / 2 + 25, wid * 1.8); g.lineTo(len / 2, wid / 2);
        g.closePath(); g.fill();
      }
      g.restore();
    });

    // birds
    g.save();
    g.strokeStyle = "rgba(60,82,67,.42)";
    g.lineWidth = 0.8;
    ambient.birds.forEach(b => {
      const x = b.x;
      const y = b.y + Math.sin(t * 0.6 + b.phase) * 9;
      const flap = Math.sin(t * 3 + b.phase) * 1.4;
      g.beginPath();
      g.moveTo(x - 4 * b.scale, y + flap);
      g.quadraticCurveTo(x - 2 * b.scale, y - 1.8 * b.scale, x, y);
      g.quadraticCurveTo(x + 2 * b.scale, y - 1.8 * b.scale, x + 4 * b.scale, y + flap);
      g.stroke();
    });
    g.restore();
  }

  // ---------------------------------------------------------
  // Dynamic glows after dusk
  // ---------------------------------------------------------
  function buildNightLights() {
    const rnd = mulberry32(48011);
    nightPoints = [];
    // 窗户灯光：直接来自沿路网生成的城市填充建筑（按片区决定高度感/密度）
    buildingColliders.forEach(c => {
      if (c.tag !== "urban" && c.tag !== "village") return;
      const density = c.tag === "village" ? 0.32 : 0.26;
      if (rnd() > density) return;
      const cx = c.x + c.w / 2;
      const cy = c.y + c.h / 2;
      const style = urbanStyleAt(cx, cy);
      const tall = rnd() < (style === "modern" ? 0.52 : 0.2);
      nightPoints.push({
        x: c.x + rnd() * c.w,
        y: c.y + rnd() * c.h,
        size: 1.3 + rnd() * 2.4,
        bright: 0.42 + rnd() * 0.58,
        tall,
        warm: rnd() < 0.22
      });
    });
    // 路灯：沿主干道与次干道自动布点
    D.ROADS.forEach(road => {
      if (!road.pts || road.pts.length < 2) return;
      const path = measureRoadPath(road.pts);
      if (!path.total) return;
      const step = road.major ? 74 : 130;
      const count = Math.max(2, Math.floor(path.total / step));
      for (let i = 0; i < count; i++) {
        const pt = pointAlong(path, (i + 0.5) / count);
        if (isWater(pt.x, pt.y)) continue;
        const side = i % 2 === 0 ? 1 : -1;
        const off = roadDrawW(road) * 0.5 + 2.4;
        const nx = -Math.sin(pt.angle), ny = Math.cos(pt.angle);
        nightPoints.push({
          x: pt.x + nx * off * side,
          y: pt.y + ny * off * side,
          size: 1.2, bright: 0.55, lamp: true, tall: false, warm: true
        });
      }
    });
    // 江心洲与江岸补几盏亮灯
    ensureRiverGeometry().islands.forEach(isl => {
      if (!isl.pts.length) return;
      let xs = 0, ys = 0;
      isl.pts.forEach(p => { xs += p[0]; ys += p[1]; });
      const cx = xs / isl.pts.length;
      const cy = ys / isl.pts.length;
      for (let i = 0; i < 6; i++) {
        nightPoints.push({
          x: cx + (rnd() - 0.5) * 160,
          y: cy + (rnd() - 0.5) * 44,
          size: 1.6, bright: 0.9, lamp: false, tall: false, warm: true
        });
      }
    });
  }

  // 夜间大范围光晕：由地标数据推导（广州塔/珠江新城/会展/老城骑楼等）
  let glowPointsCache = null;
  function nightGlowPoints() {
    if (glowPointsCache) return glowPointsCache;
    const colorByDraw = {
      tower: "rgba(245,185,108,1)",
      cbd: "rgba(174,216,208,1)",
      expo: "rgba(220,214,173,1)",
      station: "rgba(245,204,133,1)",
      arcade: "rgba(245,195,113,1)",
      ancestral: "rgba(237,190,124,1)",
      hall: "rgba(209,225,207,1)",
      cathedral: "rgba(230,214,180,1)",
      customs: "rgba(245,204,135,1)",
      stadium: "rgba(210,222,210,1)",
      village: "rgba(242,181,112,1)",
      opera: "rgba(214,222,205,1)",
      plaza: "rgba(209,225,207,1)",
      zhenhai: "rgba(238,192,123,1)",
      gate: "rgba(238,205,160,1)"
    };
    const radiusByDraw = {
      "canton-tower": 110, cbd: 140, expo: 120, stadium: 100,
      "zhongshan-hall": 95, "beijing-road": 80, shangxiajiu: 90,
      station: 95, shipai: 105, huacheng: 95
    };
    const out = [];
    (D.LANDMARKS || []).forEach(lm => {
      if (!lm || !isFinite(lm.x) || !isFinite(lm.y)) return;
      if (lm.draw === "bridge" || lm.draw === "lake" || lm.draw === "mountain") return;
      const color = colorByDraw[lm.draw] || "rgba(238,205,150,1)";
      const radius = radiusByDraw[lm.id] || (lm.draw === "cbd" ? 140 : 80);
      out.push([lm.x, lm.y, radius, color]);
    });
    glowPointsCache = out;
    return out;
  }

  // 夜间光晕 sprite 缓存（性能）：
  // 光晕的径向渐变形状与相机/位置无关，只有中心位置、半径、整体透明度逐帧变化。
  // 预渲染成离屏 sprite 后每帧只 drawImage（原实现每个光点每帧 createRadialGradient，
  // 是 2D 夜间绘制的主要分配/CPU 来源）。
  let glowSpriteMap = null;
  let warmHaloSprite = null;
  const warmWindowStyles = [];
  const coolWindowStyles = [];

  function glowColorWithAlpha(color, a) {
    return String(color).replace(/[\d.]+\)\s*$/, a + ")");
  }

  function radialGlowSprite(size, stops) {
    const cv = document.createElement("canvas");
    cv.width = size;
    cv.height = size;
    const c = cv.getContext("2d");
    const half = size / 2;
    const grad = c.createRadialGradient(half, half, 1, half, half, half);
    stops.forEach(s => grad.addColorStop(s[0], s[1]));
    c.fillStyle = grad;
    c.fillRect(0, 0, size, size);
    return cv;
  }

  function glowSprite(color) {
    if (!glowSpriteMap) glowSpriteMap = new Map();
    let cv = glowSpriteMap.get(color);
    if (!cv) {
      cv = radialGlowSprite(256, [
        [0, glowColorWithAlpha(color, 0.14)],
        [0.42, glowColorWithAlpha(color, 0.045)],
        [1, glowColorWithAlpha(color, 0)]
      ]);
      glowSpriteMap.set(color, cv);
    }
    return cv;
  }

  function getWarmHaloSprite() {
    if (!warmHaloSprite) {
      warmHaloSprite = radialGlowSprite(128, [
        [0, "rgba(250,194,111,0.22)"],
        [0.5, "rgba(238,177,97,0.06)"],
        [1, "rgba(238,177,97,0)"]
      ]);
    }
    return warmHaloSprite;
  }

  // 窗户灯光 fillStyle 按 alpha（0.01 量化）分桶缓存：原实现每点每帧用模板字符串
  // 新建 rgba 字符串；这里复用固定字符串，避免每帧 ~1100 次字符串分配。
  function windowGlowStyle(warm, alpha) {
    const k = Math.max(0, Math.min(95, Math.round(alpha * 100)));
    const arr = warm ? warmWindowStyles : coolWindowStyles;
    let s = arr[k];
    if (!s) {
      const a = k / 100;
      s = warm ? "rgba(255,201,112," + a + ")" : "rgba(233,233,192," + (a * 0.9) + ")";
      arr[k] = s;
    }
    return s;
  }

  function drawNightGlow(g, camera, zoom, viewW, viewH, nightAmount) {
    if (nightAmount <= 0.03) return;
    const glowPoints = nightGlowPoints();
    g.save();
    g.globalCompositeOperation = "screen";
    // 地标大光晕：sprite 按当前半径缩放，整体透明度 = nightAmount（与原逐帧渐变 alpha 线性等价）
    for (let i = 0; i < glowPoints.length; i++) {
      const p = glowPoints[i];
      const sx = (p[0] - camera.x) * zoom + viewW / 2;
      const sy = (p[1] - camera.y) * zoom + viewH / 2;
      if (sx < -180 || sy < -180 || sx > viewW + 180 || sy > viewH + 180) continue;
      const r = p[2] * zoom * (0.55 + nightAmount * 0.55);
      if (r <= 0.5) continue;
      const sprite = glowSprite(p[3]);
      g.globalAlpha = nightAmount;
      g.drawImage(sprite, sx - r, sy - r, r * 2, r * 2);
    }
    g.globalAlpha = 1;
    // 窗户灯光：细碎点，仍是 fillRect（这里每帧上千次，保持最小状态切换）
    const halo = getWarmHaloSprite();
    for (let index = 0; index < nightPoints.length; index++) {
      const p = nightPoints[index];
      const sx = (p.x - camera.x) * zoom + viewW / 2;
      const sy = (p.y - camera.y) * zoom + viewH / 2;
      if (sx < -12 || sy < -12 || sx > viewW + 12 || sy > viewH + 12) continue;
      const alpha = Math.min(0.95, (p.lamp ? 0.8 : p.tall ? 0.72 : 0.52) * p.bright * nightAmount);
      g.fillStyle = windowGlowStyle(p.warm, alpha);
      if (p.tall && !p.lamp) {
        g.fillRect(sx, sy, p.size * 1.3, p.size * 3);
      } else {
        g.fillRect(sx, sy, p.size * 1.25, p.size);
      }
      if (p.lamp || p.bright > 0.55) {
        const r = (p.lamp ? 18 : 8) * Math.max(0.75, Math.min(1.2, zoom));
        if (p.lamp || (index + Math.floor(p.x)) % 3 === 0) {
          g.globalAlpha = nightAmount;
          g.drawImage(halo, sx - r, sy - r, r * 2, r * 2);
          g.globalAlpha = 1;
        }
      }
    }
    g.restore();
  }

  // ---------------------------------------------------------
  // Mini map
  // ---------------------------------------------------------
  function buildMinimap() {
    minimapBase = document.createElement("canvas");
    minimapBase.width = 440;
    minimapBase.height = 300;
    const g = minimapBase.getContext("2d");
    const sx = 440 / W;
    const sy = 300 / H;
    g.fillStyle = "#e8dfcb";
    g.fillRect(0, 0, 440, 300);

    // green
    D.PARKS.forEach(p => {
      if (p.id === "ersha" || p.id === "shamian") return;
      g.fillStyle = p.type === "mountain" ? "#91a484" : "#9cae91";
      g.beginPath();
      g.ellipse(p.x * sx, p.y * sy, p.rx * sx, p.ry * sy, 0, 0, Math.PI * 2);
      g.fill();
    });

    // urban texture：由建筑 collider 抽样，保证与主图一致
    buildingColliders.forEach((c, i) => {
      if (i % 3 !== 0) return;
      const px = (c.x + c.w * 0.5) * sx;
      const py = (c.y + c.h * 0.5) * sy;
      g.fillStyle = c.tag === "village"
        ? "rgba(140,124,96,.22)"
        : `rgba(${113 + (i % 3) * 12},${102 + (i % 4) * 8},${82 + (i % 5) * 7},.16)`;
      g.fillRect(px, py, 0.9, 0.7);
    });

    // river：沿折线中心线画 ±halfW 的填充带
    const river = ensureRiverGeometry();
    const drawMiniBand = (line, alpha) => {
      if (!line) return;
      g.beginPath();
      line.samples.forEach((s, i) => {
        const px = (s.x + s.nx * s.halfW) * sx;
        const py = (s.y + s.ny * s.halfW) * sy;
        if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
      });
      for (let i = line.samples.length - 1; i >= 0; i--) {
        const s = line.samples[i];
        g.lineTo((s.x - s.nx * s.halfW) * sx, (s.y - s.ny * s.halfW) * sy);
      }
      g.closePath();
      g.fillStyle = alpha;
      g.fill();
    };
    drawMiniBand(river.main, "#7fa9a5");
    river.channels.forEach(ch => drawMiniBand(ch.line, "#7fa9a5"));
    drawMiniBand(river.main, "rgba(0,0,0,0)");
    g.strokeStyle = "rgba(61,86,76,.36)";
    g.lineWidth = 1.6;
    g.stroke();

    // 江心洲（沙面 / 二沙岛 / 海心沙）
    river.islands.forEach(isl => {
      g.beginPath();
      isl.pts.forEach((p, i) => {
        if (i === 0) g.moveTo(p[0] * sx, p[1] * sy);
        else g.lineTo(p[0] * sx, p[1] * sy);
      });
      g.closePath();
      g.fillStyle = "#b7c0a7";
      g.fill();
      g.strokeStyle = "rgba(238,229,208,.7)";
      g.lineWidth = 0.9;
      g.stroke();
    });

    // roads, with a light edge so the network reads at thumbnail size
    D.ROADS.forEach(r => {
      g.beginPath();
      r.pts.forEach((pt, i) => {
        if (i === 0) g.moveTo(pt[0] * sx, pt[1] * sy);
        else g.lineTo(pt[0] * sx, pt[1] * sy);
      });
      g.strokeStyle = "rgba(113,100,78,.18)";
      g.lineWidth = r.major ? 2.4 : 1.2;
      g.stroke();
      g.strokeStyle = r.major ? "rgba(251,246,233,.96)" : "rgba(246,239,225,.77)";
      g.lineWidth = r.major ? 1.5 : 0.7;
      g.stroke();
    });

    // bridges：用桥几何的南北端连线
    ensureBridgeGeometry().forEach(b => {
      g.strokeStyle = "rgba(242,233,214,.95)";
      g.lineWidth = 2.1;
      g.beginPath();
      g.moveTo(b.northEnd.x * sx, b.northEnd.y * sy);
      g.lineTo(b.southEnd.x * sx, b.southEnd.y * sy);
      g.stroke();
      g.strokeStyle = "rgba(96,82,60,.3)";
      g.lineWidth = 0.6;
      g.beginPath();
      g.moveTo(b.northEnd.x * sx, b.northEnd.y * sy);
      g.lineTo(b.southEnd.x * sx, b.southEnd.y * sy);
      g.stroke();
    });

    // transit lines at thumbnail scale
    if (D.TRANSIT_LINES && D.TRANSIT_STOPS) {
      const smap = {};
      D.TRANSIT_STOPS.forEach(s => { smap[s.id] = s; });
      D.TRANSIT_LINES.forEach(tl => {
        const pts = tl.stops.map(id => smap[id]).filter(Boolean);
        if (pts.length < 2) return;
        g.beginPath();
        pts.forEach((p, i) => {
          if (i === 0) g.moveTo(p.x * sx, p.y * sy);
          else g.lineTo(p.x * sx, p.y * sy);
        });
        g.strokeStyle = tl.color;
        g.globalAlpha = tl.mode === "metro" ? 0.66 : 0.34;
        g.lineWidth = tl.mode === "metro" ? 0.9 : 0.55;
        g.setLineDash(tl.mode === "metro" ? [] : [2, 2]);
        g.stroke();
        g.setLineDash([]);
        g.globalAlpha = 1;
      });
      D.TRANSIT_STOPS.forEach(s => {
        g.fillStyle = "rgba(247,241,229,.95)";
        g.strokeStyle = s.modes.includes("metro") ? "#426c70" : "#8b7445";
        g.lineWidth = 0.7;
        g.beginPath();
        g.arc(s.x * sx, s.y * sy, 1.6, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      });
    }

    // district names
    g.font = '500 9px "Songti SC","SimSun",serif';
    g.fillStyle = "rgba(52,74,56,.33)";
    g.textAlign = "center";
    D.DISTRICTS.forEach(d => {
      if (d.id === "baiyun") return;
      g.fillText(d.name, d.x * sx, d.y * sy);
    });
    g.font = '400 6px "Songti SC","SimSun",serif';
    g.fillStyle = "rgba(70,92,72,.36)";
    const riverMid = riverSampleAt(0.5);
    if (riverMid) g.fillText("珠 江", riverMid.x * sx, riverMid.y * sy);

    // paper texture dots
    const rnd = mulberry32(14);
    g.fillStyle = "rgba(80,68,45,.08)";
    for (let i = 0; i < 440; i++) g.fillRect(rnd() * 440, rnd() * 300, 0.7, 0.7);

    // tint edge
    const edge = g.createLinearGradient(0, 0, 440, 300);
    edge.addColorStop(0, "rgba(255,250,238,.15)");
    edge.addColorStop(0.6, "rgba(255,255,255,0)");
    edge.addColorStop(1, "rgba(77,67,45,.09)");
    g.fillStyle = edge;
    g.fillRect(0, 0, 440, 300);
  }

  function nextDeliveryIndexForMinimap(ad) {
    if (!ad) return -1;
    let idx = ad.stops.findIndex(s => !s.done && !s.returnToStation);
    if (idx < 0) idx = ad.stops.findIndex(s => !s.done);
    return idx;
  }

  // 小地图「当前位置」呼吸光环：一次性预渲染成 64×64 渐变 sprite，
  // 每帧只 drawImage + globalAlpha，不产生任何堆分配。
  function ensureMinimapHalo() {
    if (minimapHalo) return minimapHalo;
    minimapHalo = document.createElement("canvas");
    minimapHalo.width = 64;
    minimapHalo.height = 64;
    const hg = minimapHalo.getContext("2d");
    const grad = hg.createRadialGradient(32, 32, 6, 32, 32, 32);
    grad.addColorStop(0, "rgba(198,150,70,0)");
    grad.addColorStop(0.42, "rgba(198,150,70,0.08)");
    grad.addColorStop(0.66, "rgba(214,164,78,0.5)");
    grad.addColorStop(0.8, "rgba(198,150,70,0.2)");
    grad.addColorStop(1, "rgba(198,150,70,0)");
    hg.fillStyle = grad;
    hg.fillRect(0, 0, 64, 64);
    // 一圈细金线，强化「当前位置」记号
    hg.strokeStyle = "rgba(206,160,80,0.55)";
    hg.lineWidth = 1.1;
    hg.beginPath();
    hg.arc(32, 32, 23, 0, Math.PI * 2);
    hg.stroke();
    return minimapHalo;
  }

  function drawMinimap(canvas, state, player, camera, zoom, questTarget, viewYaw) {
    if (!minimapBase) return;
    // 节流（性能）：updateHUD 每 0.1s 调用一次；玩家位置 / 任务目标 / 缩放 /
    // 朝向都没有变化时，按约 6.7Hz（150ms）重绘缩略图即可——原实现每次 HUD
    // 刷新都全量重画（底图 + 见闻点 + 活路点 + 交付点 + 视野框 + 呼吸光环）。
    const nowMs = performance.now();
    if (player) {
      const sig = (questTarget ? questTarget.id : "") + "|" +
        (state.activeDelivery ? state.activeDelivery.deliveries : "") + "|" +
        Math.round(zoom * 100) + "|" +
        (typeof viewYaw === "number" ? Math.round(viewYaw * 20) : "x") + "|" +
        Math.round(player.x) + "," + Math.round(player.y);
      if (nowMs - minimapLastAt < 150 && sig === minimapLastSig) return;
      minimapLastAt = nowMs;
      minimapLastSig = sig;
    }
    const g = canvas.getContext("2d");
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.drawImage(minimapBase, 0, 0);
    const sx = canvas.width / W;
    const sy = canvas.height / H;

    // discovered landmarks
    D.DISCOVERIES.forEach(d => {
      if (!state.discovered[d.id]) return;
      g.fillStyle = "rgba(174,73,52,.72)";
      g.beginPath(); g.arc(d.x * sx, d.y * sy, d.id === "d_tower" ? 2.2 : 1.5, 0, Math.PI * 2); g.fill();
    });

    // known jobs
    D.POIS.forEach(p => {
      if (p.kind !== "job") return;
      if (!state.knownJobs[p.jobId]) return;
      g.fillStyle = "rgba(152,116,52,.9)";
      g.beginPath(); g.arc(p.x * sx, p.y * sy, 1.8, 0, Math.PI * 2); g.fill();
    });
    // essential services
    D.POIS.forEach(p => {
      if (!["home", "shop", "board", "charity"].includes(p.kind)) return;
      if (p.requiresFlag && !state.flags[p.requiresFlag]) return;
      g.fillStyle = "rgba(66,91,73,.5)";
      g.beginPath(); g.arc(p.x * sx, p.y * sy, 1.2, 0, Math.PI * 2); g.fill();
    });

    // viewport
    if (camera && zoom) {
      const vw = (window.innerWidth / zoom) * sx;
      const vh = (window.innerHeight / zoom) * sy;
      g.strokeStyle = "rgba(250,243,227,.8)";
      g.lineWidth = 1;
      g.strokeRect(camera.x * sx - vw / 2, camera.y * sy - vh / 2, vw, vh);
    }

    // active delivery stops
    if (state.activeDelivery) {
      const ad = state.activeDelivery;
      ad.stops.forEach((stop, i) => {
        if (stop.done) return;
        if (stop.returnToStation && ad.deliveries < 3) return;
        const isNext = nextDeliveryIndexForMinimap(ad) === i;
        g.strokeStyle = isNext ? "rgba(176,69,49,.96)" : "rgba(176,69,49,.52)";
        g.fillStyle = "rgba(248,240,226,.9)";
        g.lineWidth = isNext ? 1.4 : 0.8;
        g.beginPath();
        g.arc(stop.x * sx, stop.y * sy, isNext ? 3.2 : 2.1, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      });
    }

    // quest target
    if (questTarget) {
      const pulse = 2.6 + Math.sin(performance.now() / 330) * 0.7;
      g.strokeStyle = "rgba(177,72,52,.85)";
      g.lineWidth = 1;
      g.beginPath(); g.arc(questTarget.x * sx, questTarget.y * sy, pulse + 3.2, 0, Math.PI * 2); g.stroke();
      g.fillStyle = "#b14835";
      g.beginPath(); g.arc(questTarget.x * sx, questTarget.y * sy, pulse, 0, Math.PI * 2); g.fill();
    }

    // player
    if (player) {
      // 当前位置呼吸光环（预渲染 sprite，每帧仅 drawImage + globalAlpha，零分配）
      const halo = ensureMinimapHalo();
      if (halo) {
        const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 640);
        const dia = 22 + pulse * 6;
        g.save();
        g.globalAlpha = 0.5 + pulse * 0.4;
        g.drawImage(halo, player.x * sx - dia / 2, player.y * sy - dia / 2, dia, dia);
        g.restore();
      }
      // first-person view cone (optional; only when viewYaw is supplied)
      if (typeof viewYaw === "number") {
        const px = player.x * sx;
        const py = player.y * sy;
        const coneR = 30;
        const half = 0.72;
        g.save();
        g.fillStyle = "rgba(250,244,228,.22)";
        g.strokeStyle = "rgba(250,244,228,.35)";
        g.lineWidth = 0.8;
        g.beginPath();
        g.moveTo(px, py);
        for (let a = -half; a <= half + 0.001; a += half / 6) {
          const ang = viewYaw + a;
          g.lineTo(px + Math.sin(ang) * coneR, py - Math.cos(ang) * coneR);
        }
        g.closePath();
        g.fill();
        g.stroke();
        g.restore();
      }
      g.save();
      g.translate(player.x * sx, player.y * sy);
      g.rotate((player.facing || 0) + Math.PI / 2);
      g.fillStyle = "#1f3a2e";
      g.strokeStyle = "rgba(249,242,226,.9)";
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(0, -5); g.lineTo(3.4, 4.3); g.lineTo(0, 2.4); g.lineTo(-3.4, 4.3);
      g.closePath();
      g.fill();
      g.stroke();
      g.restore();
    }
  }

  // ---------------------------------------------------------
  // Large map for the journal
  // ---------------------------------------------------------
  // view: { scale, ox, oy }（可选）。缺省为整图适配视口。
  // 放大时只截取视口对应的底图区域绘制，避免整张重绘卡顿。
  function drawJournalMapBase(canvas, view) {
    const g = canvas.getContext("2d");
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(240, rect.width);
    const ch = Math.max(200, rect.height);
    // 只在尺寸变化时重设 canvas.width/height：赋值同尺寸也会重建画布后备缓冲
    // （手账拖拽时每帧重绘会反复分配/清空，改为尺寸不变时只 clearRect）。
    const pxW = Math.round(cw * dpr);
    const pxH = Math.round(ch * dpr);
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);
    g.fillStyle = "#d8cfba";
    g.fillRect(0, 0, cw, ch);
    if (!baseCanvas) return null;
    const fitScale = Math.min(cw / W, ch / H);
    const scale = view && view.scale ? view.scale : fitScale;
    const ox = view && typeof view.ox === "number" ? view.ox : (cw - W * scale) / 2;
    const oy = view && typeof view.oy === "number" ? view.oy : (ch - H * scale) / 2;
    const bs = baseCanvas.width / W;
    // 视口对应的世界区域
    const wx0 = Math.max(0, -ox / scale);
    const wy0 = Math.max(0, -oy / scale);
    const wx1 = Math.min(W, (cw - ox) / scale);
    const wy1 = Math.min(H, (ch - oy) / scale);
    if (wx1 > wx0 && wy1 > wy0) {
      g.save();
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      g.drawImage(
        baseCanvas,
        wx0 * bs, wy0 * bs, (wx1 - wx0) * bs, (wy1 - wy0) * bs,
        ox + wx0 * scale, oy + wy0 * scale, (wx1 - wx0) * scale, (wy1 - wy0) * scale
      );
      g.restore();
    }
    g.strokeStyle = "rgba(51,66,51,.4)";
    g.strokeRect(ox + 0.5, oy + 0.5, W * scale - 1, H * scale - 1);
    jmTransform = { x: ox, y: oy, scale, cw, ch };
    return jmTransform;
  }

  function journalCanvasToWorld(canvas, clientX, clientY) {
    if (!jmTransform) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const wx = (x - jmTransform.x) / jmTransform.scale;
    const wy = (y - jmTransform.y) / jmTransform.scale;
    if (wx < 0 || wy < 0 || wx > W || wy > H) return null;
    return { x: wx, y: wy };
  }

  // ---------------------------------------------------------
  // Main render
  // ---------------------------------------------------------
  function drawWorld(g, cam, zoom, timeInfo, width, height) {
    if (!baseCanvas) return;
    const vw = width || g.canvas.width / (window.devicePixelRatio || 1);
    const vh = height || g.canvas.height / (window.devicePixelRatio || 1);
    const z = zoom || 1;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    // 只绘制视口覆盖的底图区域：原实现每帧把整张底图（BASE_RENDER_SCALE=1.75，
    // 即 5600×3850）缩放后 drawImage，视野小时绝大多像素被裁掉但仍参与采样。
    // 这里按视口换算源矩形（四周留 4 世界单位余量），屏幕坐标与原来严格一致。
    const halfW = vw / z / 2, halfH = vh / z / 2;
    const margin = 4;
    const x0 = Math.max(0, cam.x - halfW - margin);
    const y0 = Math.max(0, cam.y - halfH - margin);
    const x1 = Math.min(W, cam.x + halfW + margin);
    const y1 = Math.min(H, cam.y + halfH + margin);
    if (x1 > x0 && y1 > y0) {
      const bs = baseCanvas.width / W;
      g.drawImage(
        baseCanvas,
        x0 * bs, y0 * bs, (x1 - x0) * bs, (y1 - y0) * bs,
        (x0 - cam.x) * z + vw / 2, (y0 - cam.y) * z + vh / 2,
        (x1 - x0) * z, (y1 - y0) * z
      );
    }
    // world-space dynamic layer（环境车流/行人/船/鸟）
    g.save();
    g.translate(vw / 2, vh / 2);
    g.scale(z, z);
    g.translate(-cam.x, -cam.y);
    drawAmbient(g, timeInfo, timeInfo && timeInfo.night > 0.5);
    g.restore();
  }

  function getCameraView(cam, zoom) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    return {
      left: cam.x - vw / zoom / 2,
      top: cam.y - vh / zoom / 2,
      width: vw / zoom,
      height: vh / zoom
    };
  }

  function getDistrict(x, y) {
    if (isRiverChannel(x, y)) return "珠江";
    const match = D.DISTRICTS_AT.find(z => z.test(x, y));
    return match ? match.label : "广州";
  }

  function routeAcrossRiver(from, to) {
    const bridges = ensureBridgeGeometry();
    const fromSouth = from.y > riverCenterY(from.x);
    const toSouth = to.y > riverCenterY(to.x);
    if (fromSouth === toSouth) return [];
    let best = null;
    let bestDist = Infinity;
    bridges.forEach(b => {
      const d = Math.hypot(from.x - b.cx, from.y - b.cy) + Math.hypot(to.x - b.cx, to.y - b.cy);
      if (d < bestDist) { bestDist = d; best = b; }
    });
    if (!best) return [];
    const northPoint = { x: best.northEnd.x, y: best.northEnd.y - 12 };
    const southPoint = { x: best.southEnd.x, y: best.southEnd.y + 12 };
    return fromSouth ? [southPoint, northPoint] : [northPoint, southPoint];
  }

  function nearestBridgeSide(x, y) {
    return y > riverCenterY(x) ? "south" : "north";
  }

  // ---------------------------------------------------------
  // Collision world
  // ---------------------------------------------------------
  function squaredDistanceToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    if (dx === 0 && dy === 0) return (px - ax) ** 2 + (py - ay) ** 2;
    let t = ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy);
    t = Math.max(0, Math.min(1, t));
    const x = ax + t * dx;
    const y = ay + t * dy;
    return (px - x) ** 2 + (py - y) ** 2;
  }

  function buildRoadCorridors() {
    const corridors = [];
    D.ROADS.forEach(r => {
      if (!r.pts || r.pts.length < 2) return;
      const half = roadDrawW(r) / 2;
      for (let i = 0; i < r.pts.length - 1; i++) {
        corridors.push({
          ax: r.pts[i][0], ay: r.pts[i][1],
          bx: r.pts[i + 1][0], by: r.pts[i + 1][1],
          half,
          kind: "road", id: r.id, name: r.name
        });
      }
    });
    D.MINOR_LANES.forEach(r => {
      if (!r.pts || r.pts.length < 2) return;
      for (let i = 0; i < r.pts.length - 1; i++) {
        corridors.push({
          ax: r.pts[i][0], ay: r.pts[i][1],
          bx: r.pts[i + 1][0], by: r.pts[i + 1][1],
          half: finiteNumber(r.w, 6) / 2,
          kind: "lane"
        });
      }
    });
    return corridors;
  }

  function pointNearCorridor(x, y, corridors) {
    for (let i = 0; i < corridors.length; i++) {
      const c = corridors[i];
      const d2 = squaredDistanceToSegment(x, y, c.ax, c.ay, c.bx, c.by);
      if (d2 < (c.half + 1.2) ** 2) return true;
    }
    return false;
  }

  // ---------------------------------------------------------
  // 道路走廊避让（建筑 / 城中村 / 地标 footprint 不压路面）
  // ---------------------------------------------------------
  // 走廊 = buildRoadCorridors()（ROADS + MINOR_LANES）+ 桥面矩形 + 桥头引道。
  // 判定用「矩形到走廊中心线距离 < half + ROAD_CLEAR_MARGIN」，命中则把矩形
  // 拆分/收缩到走廊外（最小 MIN_BUILDING_SIZE×MIN_BUILDING_SIZE 才保留）。
  const ROAD_CLEAR_MARGIN = 2;
  const MIN_BUILDING_SIZE = 6;
  const BRIDGE_APPROACH_MAX = 20;  // 桥头接「道路端点」的最大距离
  const BRIDGE_CONNECTOR_MAX = 26; // 端点太远时退化为最近道路折线点的最大距离
  const LANDMARK_MAX_SHIFT = 64;   // 地标 collider 平移避让上限
  const LANDMARK_MIN_PIECE = 1.2;  // 地标裁切后碎块最小边

  let roadCorridorCache = null;
  let bridgeApproachCache = null;
  let roadBuildingOverlapStats = null;
  let landmarkRoadFitStats = [];

  // 点到线段最近点（不平方，供几何距离使用）
  function closestOnSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-9) return { x: ax, y: ay, dist: Math.hypot(px - ax, py - ay) };
    let t = ((px - ax) * dx + (py - ay) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    const x = ax + dx * t;
    const y = ay + dy * t;
    return { x, y, dist: Math.hypot(px - x, py - y) };
  }

  // 两条线段是否相交（含端点接触）
  function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
    const rx = bx - ax, ry = by - ay;
    const sx = dx - cx, sy = dy - cy;
    const den = rx * sy - ry * sx;
    if (Math.abs(den) < 1e-9) return false;
    const t = ((cx - ax) * sy - (cy - ay) * sx) / den;
    const u = ((cx - ax) * ry - (cy - ay) * rx) / den;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  }

  function distancePointRect(px, py, x, y, w, h) {
    const dx = Math.max(x - px, 0, px - (x + w));
    const dy = Math.max(y - py, 0, py - (y + h));
    return Math.hypot(dx, dy);
  }

  // 线段到轴对齐矩形的最近距离（0 = 相交/接触）
  function distanceSegmentRect(ax, ay, bx, by, x, y, w, h) {
    const x1 = x + w, y1 = y + h;
    if (ax >= x && ax <= x1 && ay >= y && ay <= y1) return 0;
    if (bx >= x && bx <= x1 && by >= y && by <= y1) return 0;
    if (segmentsCross(ax, ay, bx, by, x, y, x1, y)) return 0;
    if (segmentsCross(ax, ay, bx, by, x1, y, x1, y1)) return 0;
    if (segmentsCross(ax, ay, bx, by, x1, y1, x, y1)) return 0;
    if (segmentsCross(ax, ay, bx, by, x, y1, x, y)) return 0;
    let d = Math.min(
      closestOnSegment(x, y, ax, ay, bx, by).dist,
      closestOnSegment(x1, y, ax, ay, bx, by).dist,
      closestOnSegment(x1, y1, ax, ay, bx, by).dist,
      closestOnSegment(x, y1, ax, ay, bx, by).dist
    );
    d = Math.min(d, distancePointRect(ax, ay, x, y, w, h), distancePointRect(bx, by, x, y, w, h));
    return d;
  }

  function nearestRoadEndpoint(point, northSide) {
    let best = null;
    let bestD = Infinity;
    const roads = D.ROADS || [];
    for (let i = 0; i < roads.length; i++) {
      const pts = roads[i].pts;
      if (!pts || pts.length < 2) continue;
      const cands = [pts[0], pts[pts.length - 1]];
      for (let k = 0; k < 2; k++) {
        const ep = cands[k];
        const epNorth = ep[1] < riverCenterY(ep[0]);
        if (epNorth !== northSide) continue;
        const d = Math.hypot(point.x - ep[0], point.y - ep[1]);
        if (d < bestD) {
          bestD = d;
          best = { x: ep[0], y: ep[1], dist: d, road: roads[i] };
        }
      }
    }
    return best;
  }

  function nearestRoadPoint(point) {
    let best = null;
    let bestD = Infinity;
    const roads = D.ROADS || [];
    for (let i = 0; i < roads.length; i++) {
      const pts = roads[i].pts;
      if (!pts || pts.length < 2) continue;
      for (let k = 0; k < pts.length - 1; k++) {
        const p = closestOnSegment(point.x, point.y, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]);
        if (p.dist < bestD) {
          bestD = p.dist;
          best = { x: p.x, y: p.y, dist: p.dist, road: roads[i] };
        }
      }
    }
    return best;
  }

  // 桥头引道：两端优先接「最近同岸道路端点」（≤20 单位，task-17 对齐后正好落位）；
  // 当前数据桥头离端点较远时，退化为最近道路折线点（≤26 单位）的短接线，
  // 保证桥面与路面视觉连续。缓存一次，供绘制与建筑避让共用。
  function bridgeApproaches() {
    if (bridgeApproachCache) return bridgeApproachCache;
    const geos = ensureBridgeGeometry();
    bridgeApproachCache = geos.map(b => {
      const pick = (end, northSide) => {
        const ep = nearestRoadEndpoint(end, northSide);
        if (ep && ep.dist <= BRIDGE_APPROACH_MAX) return { x: ep.x, y: ep.y, dist: ep.dist, road: ep.road, kind: "endpoint" };
        const near = nearestRoadPoint(end);
        if (near && near.dist <= BRIDGE_CONNECTOR_MAX) {
          // 只接同岸路面，避免引道跨到对岸
          const nearNorth = near.y < riverCenterY(near.x);
          if (nearNorth === northSide) return { x: near.x, y: near.y, dist: near.dist, road: near.road, kind: "connector" };
        }
        return null;
      };
      return {
        id: b.id,
        north: pick(b.northEnd, true),
        south: pick(b.southEnd, false)
      };
    });
    return bridgeApproachCache;
  }

  // 建筑/地标避让用的完整走廊集合（roads + lanes + 桥面 + 桥头引道），只构建一次。
  function getRoadCorridors() {
    if (roadCorridorCache) return roadCorridorCache;
    const corridors = buildRoadCorridors();
    const geos = ensureBridgeGeometry();
    const approaches = bridgeApproaches();
    for (let i = 0; i < geos.length; i++) {
      const b = geos[i];
      corridors.push({
        ax: b.northEnd.x, ay: b.northEnd.y,
        bx: b.southEnd.x, by: b.southEnd.y,
        half: b.deckW / 2,
        kind: "bridge", id: b.id, name: b.name
      });
      const ap = approaches[i];
      if (!ap) continue;
      [["northEnd", ap.north], ["southEnd", ap.south]].forEach(entry => {
        const end = b[entry[0]];
        const target = entry[1];
        if (!target) return;
        const laneW = clamp(Math.min(b.deckW, roadDrawW(target.road)), 8, 26);
        corridors.push({
          ax: end.x, ay: end.y, bx: target.x, by: target.y,
          half: laneW / 2,
          kind: "approach", id: b.id, name: b.name
        });
      });
    }
    // 预计算「半宽 + 余量」包围盒，建筑候选快筛时先做矩形重叠排除
    for (let i = 0; i < corridors.length; i++) {
      const c = corridors[i];
      const pad = c.half + ROAD_CLEAR_MARGIN;
      c.x0 = Math.min(c.ax, c.bx) - pad;
      c.x1 = Math.max(c.ax, c.bx) + pad;
      c.y0 = Math.min(c.ay, c.by) - pad;
      c.y1 = Math.max(c.ay, c.by) + pad;
    }
    roadCorridorCache = corridors;
    return corridors;
  }

  function invalidateRoadCorridors() {
    roadCorridorCache = null;
  }

  // 矩形与走廊冲突：返回穿透量最大的走廊 { c, pen }，无冲突返回 null
  function corridorConflict(x, y, w, h, corridors) {
    const x1 = x + w;
    const y1 = y + h;
    let worst = null;
    let worstPen = 0;
    for (let i = 0; i < corridors.length; i++) {
      const c = corridors[i];
      if (c.x1 < x || c.x0 > x1 || c.y1 < y || c.y0 > y1) continue;
      const d = distanceSegmentRect(c.ax, c.ay, c.bx, c.by, x, y, w, h);
      const pen = c.half + ROAD_CLEAR_MARGIN - d;
      if (pen > 0 && pen > worstPen) {
        worstPen = pen;
        worst = c;
      }
    }
    return worst ? { c: worst, pen: worstPen } : null;
  }

  // 把矩形递归对半拆成「走廊外」的碎块；每块都 ≥ minSize，拆不动的块直接丢弃。
  function splitRectOutsideCorridors(x, y, w, h, corridors, minSize, maxDepth) {
    const min = minSize || MIN_BUILDING_SIZE;
    const depthLimit = maxDepth == null ? 5 : maxDepth;
    const out = [];
    const stack = [{ x, y, w, h, d: 0 }];
    let guard = 0;
    while (stack.length && guard++ < 256) {
      const r = stack.pop();
      if (!corridorConflict(r.x, r.y, r.w, r.h, corridors)) {
        if (r.w >= min && r.h >= min) out.push({ x: r.x, y: r.y, w: r.w, h: r.h });
        continue;
      }
      if (r.d >= depthLimit) continue;
      if (r.w >= r.h) {
        if (r.w < min * 2) continue;
        const half = r.w / 2;
        stack.push({ x: r.x + half, y: r.y, w: r.w - half, h: r.h, d: r.d + 1 });
        stack.push({ x: r.x, y: r.y, w: half, h: r.h, d: r.d + 1 });
      } else {
        if (r.h < min * 2) continue;
        const half = r.h / 2;
        stack.push({ x: r.x, y: r.y + half, w: r.w, h: r.h - half, d: r.d + 1 });
        stack.push({ x: r.x, y: r.y, w: r.w, h: half, d: r.d + 1 });
      }
    }
    return out;
  }

  // 保持 footprint 尺寸，在附近环形搜索一个完全不压走廊的落点（由近到远）。
  // 用环形搜索而不是沿法线梯度移动：老城/珠江新城常见「两条平行道路夹一栋楼」，
  // 只沿法线移动会在两条路之间来回震荡，永远停不下来。
  function shiftRectOutsideCorridors(rect, corridors, maxShift, avoidWater) {
    const limit = maxShift == null ? LANDMARK_MAX_SHIFT : maxShift;
    const w = rect.w;
    const h = rect.h;
    const cx = rect.x + w / 2;
    const cy = rect.y + h / 2;
    // 首选「背离最近的走廊」的方向（即道路法线方向），环形搜索从该方向开始，
    // 这样楼体不会因为角度采样顺序被挪到奇怪的一侧。
    let prefer = 0;
    const first = corridorConflict(rect.x, rect.y, w, h, corridors);
    if (first) {
      const c = first.c;
      let nx = -(c.by - c.ay);
      let ny = c.bx - c.ax;
      const nl = Math.hypot(nx, ny) || 1;
      nx /= nl;
      ny /= nl;
      const proj = (cx - c.ax) * nx + (cy - c.ay) * ny;
      const side = proj >= 0 ? 1 : -1;
      prefer = Math.atan2(ny * side, nx * side);
    }
    const rings = Math.max(1, Math.ceil(limit));
    for (let r = 1; r <= rings; r++) {
      const steps = Math.max(8, Math.min(28, Math.ceil(r * 1.5)));
      for (let s = 0; s < steps; s++) {
        const a = prefer + (s / steps) * Math.PI * 2;
        const x = cx + Math.cos(a) * r - w / 2;
        const y = cy + Math.sin(a) * r - h / 2;
        if (corridorConflict(x, y, w, h, corridors)) continue;
        if (avoidWater && colliderIntersectsWater({ x, y, w, h })) continue;
        return { x, y, w, h, tag: rect.tag, shift: r };
      }
    }
    return null;
  }

  // M8：牌坊的柱子 collider 由「看得见的柱子」决定（视觉=碰撞），不参与
  // 平移避让，否则两柱会被挪到一起、门洞被堵死（审计 M8）。
  const LANDMARK_FIT_SKIP_TAGS = new Set([
    "arch-pillar-l", "arch-pillar-r",
    "zhongda-pillar-l", "zhongda-pillar-r", "zhongda-gate"
  ]);

  function fitLandmarkCollidersToRoads() {
    if (!landmarkColliders.length) return;
    const corridors = getRoadCorridors();
    const fitted = [];
    const moved = [];
    landmarkColliders.forEach(c => {
      const rect = { x: c.x, y: c.y, w: c.w, h: c.h, tag: c.tag };
      if (LANDMARK_FIT_SKIP_TAGS.has(c.tag)) {
        fitted.push(c);
        return;
      }
      const inWater = colliderIntersectsWater(rect);
      if (!corridorConflict(rect.x, rect.y, rect.w, rect.h, corridors) && !inWater) {
        fitted.push(c);
        return;
      }
      // 压路或落水：环形搜索一个既让开道路走廊、又在岸上的落点（W11 沙面）
      const shift = shiftRectOutsideCorridors(rect, corridors, null, true);
      if (shift) {
        fitted.push({ x: shift.x, y: shift.y, w: shift.w, h: shift.h, tag: c.tag });
        moved.push({ tag: c.tag, shift: +shift.shift.toFixed(1) });
        return;
      }
      const pieces = splitRectOutsideCorridors(rect.x, rect.y, rect.w, rect.h, corridors, LANDMARK_MIN_PIECE, 6)
        .filter(p => !colliderIntersectsWater(p));
      if (pieces.length) {
        pieces.forEach(p => fitted.push({ x: p.x, y: p.y, w: p.w, h: p.h, tag: c.tag }));
        moved.push({ tag: c.tag, pieces: pieces.length });
      } else {
        // 极端兜底：走廊/水域完全覆盖 footprint —— 丢弃以免压路/落水（自检会记录数）
        moved.push({ tag: c.tag, dropped: true });
      }
    });
    landmarkColliders = fitted;
    // 记录平移/裁切结果，供 P3 复核（MapSystem.getRoadBuildingOverlaps().landmarkFits）
    landmarkRoadFitStats = moved;
  }

  // 自检：所有 collider（建筑 + 地标）与道路走廊（含桥面/引道）零相交。
  function computeRoadBuildingOverlaps() {
    const corridors = getRoadCorridors();
    // M8 牌坊柱（arch-pillar / zhongda-pillar）按「视觉=碰撞」定位、不参与避让，
    // 与小巷走廊可能擦边 ≤1 单位；碰撞掩膜最后会再按道路走廊清一遍（W8），
    // 不会形成隐形墙，因此这里不计入不符项。
    const all = buildingColliders.concat(landmarkColliders.filter(c => !LANDMARK_FIT_SKIP_TAGS.has(c.tag)));
    let count = 0;
    const details = [];
    for (let i = 0; i < all.length; i++) {
      const c = all[i];
      const hit = corridorConflict(c.x, c.y, c.w, c.h, corridors);
      if (!hit) continue;
      count++;
      if (details.length < 8) {
        details.push({
          tag: c.tag,
          rect: [c.x, c.y, c.w, c.h].map(v => Math.round(v * 10) / 10),
          corridor: (hit.c.kind || "road") + ":" + (hit.c.name || hit.c.id || ""),
          penetration: Math.round(hit.pen * 10) / 10
        });
      }
    }
    roadBuildingOverlapStats = { count, details, corridors: corridors.length, landmarkFits: landmarkRoadFitStats };
    // P3 复核入口：一次性统计，构建完成后即可读取
    window.__roadBuildingOverlaps = count;
    window.__roadBuildingOverlapDetails = details;
    return roadBuildingOverlapStats;
  }

  function pointInsidePark(x, y, extra) {
    for (let i = 0; i < D.PARKS.length; i++) {
      const p = D.PARKS[i];
      if (p.id === "ersha" || p.id === "shamian") continue;
      const dx = (x - p.x) / (p.rx + (extra || 0));
      const dy = (y - p.y) / (p.ry + (extra || 0));
      if (dx * dx + dy * dy <= 1) return true;
    }
    return false;
  }

  function colliderIntersectsWater(c) {
    if (isWater(c.x + c.w / 2, c.y + c.h / 2)) return true;
    if (isWater(c.x + 1, c.y + 1) || isWater(c.x + c.w - 1, c.y + 1)) return true;
    if (isWater(c.x + 1, c.y + c.h - 1) || isWater(c.x + c.w - 1, c.y + c.h - 1)) return true;
    return false;
  }

  // 地标 collider：由 D.LANDMARKS.footprint（世界单位）生成，tag 保持 view3d 识别集合
  const LANDMARK_TAG_MAP = {
    station: "station",
    "chen-clan": "ancestral",
    "yuexiu-park": "five-rams",
    "zhongshan-hall": "zhongshan-hall",
    shangxiajiu: "arcade",
    yongqing: "alley",
    shamian: "shamian",
    cbd: "cbd",
    "tianhe-stadium": "stadium",
    shipai: "village",
    "canton-tower": "canton-tower",
    pazhou: "expo",
    baiyun: "baiyun-pavilion",
    zhenhai: "zhenhai",
    "sacred-heart": "sacred-heart",
    customs: "customs",
    haixinsha: "haixinsha-seat",
    opera: "opera",
    huacheng: "huacheng",
    museum: "museum",
    library: "library",
    citic: "citic"
  };

  function addLandmarkColliders() {
    const withFootprint = (D.LANDMARKS || []).filter(lm =>
      lm && lm.footprint &&
      finiteNumber(lm.footprint.w, 0) > 1 &&
      finiteNumber(lm.footprint.h, 0) > 1
    );
    if (!withFootprint.length) {
      // 旧数据（无 footprint）：保留旧手调底座，避免旧档位回归
      addLegacyLandmarkColliders();
      return;
    }
    const add = (x, y, w, h, tag) => {
      if (!(w > 0.8 && h > 0.8)) return;
      landmarkColliders.push({ x, y, w, h, tag });
    };
    // M8：牌坊 collider 优先用 3D 侧导出的「看得见的柱子」矩形（视觉=碰撞）。
    // 3D 侧未加载（Node 自检 / 2D 回退）时用同一组数值兜底。
    let gateApi = null;
    try {
      gateApi = (window.View3D && typeof window.View3D.gateColliders === "function")
        ? window.View3D.gateColliders() : null;
    } catch (err) {
      gateApi = null;
      if (window.console && console.warn) console.warn("gateColliders 不可用，使用本地兜底", err);
    }
    const gatePillarFallback = {
      "beijing-road": [
        { tag: "arch-pillar-l", dx: -23, w: 2.6, h: 9 },
        { tag: "arch-pillar-r", dx: 23, w: 2.6, h: 9 }
      ],
      zhongda: [
        { tag: "zhongda-pillar-l", dx: -6.9, w: 1.8, h: 4.5 },
        { tag: "zhongda-pillar-r", dx: 6.9, w: 1.8, h: 4.5 }
      ]
    };
    withFootprint.forEach(lm => {
      const fw = finiteNumber(lm.footprint.w, 0);
      const fh = finiteNumber(lm.footprint.h, 0);
      const x = finiteNumber(lm.x, 0);
      const y = finiteNumber(lm.y, 0);
      if (lm.draw === "bridge" || lm.id === "haizhu-bridge") return; // 桥由 BRIDGES 绘制/通行
      // W16：石牌村是「城中村片区」而不是一栋楼——它的 38.9×23.9 footprint 如果把
      // 整个村心变实心，就会出现"看着有一线天、走不进去"（可走率被这块 collider
      // 再砍掉 ~18 个百分点）。村内可走/不可走由 drawUrban 生成的握手楼 collider
      // 逐栋表达，这里不建整块地标 collider。
      if (lm.id === "shipai") return;
      if (lm.id === "beijing-road" || lm.id === "zhongda") {
        // 牌坊：只建左右两根柱（横梁/匾额在高处，不需要地面碰撞），中间门洞可穿行。
        // M8 修复：旧版北京路两柱间距只有 0.448、中大还有一块 7.5×3 的隐形实心门槛。
        const apiList = gateApi && ((lm.id === "beijing-road") ? gateApi.arch : gateApi.zhongda);
        if (Array.isArray(apiList) && apiList.length) {
          apiList.forEach(c => add(c.x, c.y, c.w, c.h, c.tag));
          return;
        }
        (gatePillarFallback[lm.id] || []).forEach(p => {
          add(x + p.dx - p.w / 2, y - p.h / 2, p.w, p.h, p.tag);
        });
        return;
      }
      const tag = LANDMARK_TAG_MAP[lm.id] || lm.id || lm.draw || "landmark";
      add(x - fw / 2, y - fh / 2, fw, fh, tag);
    });
  }

  // 仅旧数据走这里（P2-data 之后 D.LANDMARKS 自带 footprint，不再使用手调表）
  function addLegacyLandmarkColliders() {
    const add = (x, y, w, h, tag) => {
      landmarkColliders.push({ x, y, w, h, tag });
    };
    add(320, 512, 146, 58, "station");
    add(635, 774, 112, 40, "ancestral");
    add(988, 540, 62, 23, "five-rams");
    add(1041, 710, 80, 30, "zhongshan-hall");
    add(744, 934, 134, 34, "arcade");
    add(786, 1001, 145, 24, "alley");
    add(1115, 856, 8, 34, "arch-pillar-l");
    add(1154, 856, 8, 34, "arch-pillar-r");
    add(645, 1051, 120, 48, "shamian");
    add(1928, 784, 214, 28, "cbd");
    add(2057, 674, 107, 48, "stadium");
    add(1803, 1363, 64, 36, "canton-tower");
    add(2428, 1460, 280, 39, "expo");
    add(1349, 1571, 102, 25, "zhongda-gate");
    add(1494, 204, 34, 38, "baiyun-pavilion");
    add(928, 432, 34, 40, "zhenhai");
    add(957, 947, 36, 58, "sacred-heart");
    add(786, 1040, 26, 50, "customs");
    add(1818, 920, 60, 32, "haixinsha-seat");
    add(1892, 918, 54, 26, "opera");
    add(1378, 1560, 7, 26, "zhongda-pillar-l");
    add(1416, 1560, 7, 26, "zhongda-pillar-r");
    add(1958, 779, 22, 19, "cbd-tower-a");
    add(2001, 778, 26, 20, "cbd-tower-b");
    add(2044, 776, 24, 21, "cbd-tower-c");
    add(2086, 777, 26, 19, "cbd-tower-d");
    add(372, 508, 36, 54, "station-clock");
  }

  function fillMaskRect(mask, c) {
    const x0 = Math.max(0, Math.floor(c.x / MASK_CELL));
    const y0 = Math.max(0, Math.floor(c.y / MASK_CELL));
    const x1 = Math.min(mask.w - 1, Math.floor((c.x + c.w) / MASK_CELL));
    const y1 = Math.min(mask.h - 1, Math.floor((c.y + c.h) / MASK_CELL));
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        mask.data[gy * mask.w + gx] = 1;
      }
    }
  }

  function clearMaskRoad(mask, c) {
    const margin = 1.2;
    const half = c.half + margin;
    const x0 = Math.max(0, Math.floor((Math.min(c.ax, c.bx) - half) / MASK_CELL));
    const y0 = Math.max(0, Math.floor((Math.min(c.ay, c.by) - half) / MASK_CELL));
    const x1 = Math.min(mask.w - 1, Math.ceil((Math.max(c.ax, c.bx) + half) / MASK_CELL));
    const y1 = Math.min(mask.h - 1, Math.ceil((Math.max(c.ay, c.by) + half) / MASK_CELL));
    const halfSq = half * half;
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        const px = gx * MASK_CELL + MASK_CELL / 2;
        const py = gy * MASK_CELL + MASK_CELL / 2;
        if (squaredDistanceToSegment(px, py, c.ax, c.ay, c.bx, c.by) <= halfSq) {
          mask.data[gy * mask.w + gx] = 0;
        }
      }
    }
  }

  function clearMaskPark(mask, p) {
    const pad = 2;
    const x0 = Math.max(0, Math.floor((p.x - p.rx - pad) / MASK_CELL));
    const y0 = Math.max(0, Math.floor((p.y - p.ry - pad) / MASK_CELL));
    const x1 = Math.min(mask.w - 1, Math.ceil((p.x + p.rx + pad) / MASK_CELL));
    const y1 = Math.min(mask.h - 1, Math.ceil((p.y + p.ry + pad) / MASK_CELL));
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        const px = gx * MASK_CELL + MASK_CELL / 2;
        const py = gy * MASK_CELL + MASK_CELL / 2;
        const dx = (px - p.x) / p.rx;
        const dy = (py - p.y) / p.ry;
        if (dx * dx + dy * dy <= 1) mask.data[gy * mask.w + gx] = 0;
      }
    }
  }

  function clearMaskRect(mask, c) {
    const x0 = Math.max(0, Math.floor(c.x / MASK_CELL));
    const y0 = Math.max(0, Math.floor(c.y / MASK_CELL));
    const x1 = Math.min(mask.w - 1, Math.floor((c.x + c.w) / MASK_CELL));
    const y1 = Math.min(mask.h - 1, Math.floor((c.y + c.h) / MASK_CELL));
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        mask.data[gy * mask.w + gx] = 0;
      }
    }
  }

  // M3：3D 侧会在地标广场/体量范围内把填充楼「只剔渲染」，旧碰撞掩膜仍把这些楼
  // 当实心 → 空地上出现隐形墙。View3D.landmarkLayout() 会给出 hiddenBuildings
  // （被剔渲染的填充楼 collider 矩形）；存在时在 building fill 之后清掉这些格子。
  // 2D 回退路径 / Node 自检下 View3D 不存在，静默跳过。
  function view3DLandmarkLayout() {
    try {
      if (window.View3D && typeof window.View3D.landmarkLayout === "function") {
        const layout = window.View3D.landmarkLayout();
        if (layout && Array.isArray(layout.hiddenBuildings)) return layout;
      }
    } catch (err) {
      if (typeof console !== "undefined" && console.warn) console.warn("View3D.landmarkLayout 不可用", err);
    }
    return null;
  }

  function buildCollisionMask(corridors) {
    const w = Math.ceil(W / MASK_CELL);
    const h = Math.ceil(H / MASK_CELL);
    const mask = { w, h, cell: MASK_CELL, data: new Uint8Array(w * h) };
    // Every drawn rooftop becomes a solid footprint.
    buildingColliders.forEach(c => fillMaskRect(mask, c));
    // M3：被 3D 剔掉的填充楼不再是墙（先清楼，再填地标，地标自身保持实心）
    const layout = view3DLandmarkLayout();
    if (layout) layout.hiddenBuildings.forEach(c => clearMaskRect(mask, c));
    // Roads and parks are painted over the low city texture. Clear exactly
    // those cells so collision and the visible map agree.
    corridors.forEach(c => clearMaskRoad(mask, c));
    D.PARKS.forEach(p => {
      if (p.id === "ersha") return;
      clearMaskPark(mask, p);
    });
    // Landmarks are drawn above roads/parks, so their footprints are solid.
    landmarkColliders.forEach(c => fillMaskRect(mask, c));
    // W8：地标 footprint 填过之后再按道路走廊清一遍（与绘制顺序一致：
    // 道路画在地标之后/地标避让已由 fitLandmarkCollidersToRoads 保证，
    // 这里再做一次硬保险，避免任何地标把已清空的道路重新变实）。
    // 为控制构建耗时，只重清「包围盒与某个地标 collider 相交」的走廊；
    // 正常数据下 fit 之后只有牌坊柱与巷道擦边，命中数 ≤ 个位数。
    const hitCorridors = [];
    for (let i = 0; i < corridors.length; i++) {
      const c = corridors[i];
      const x0 = Math.min(c.ax, c.bx) - c.half;
      const x1 = Math.max(c.ax, c.bx) + c.half;
      const y0 = Math.min(c.ay, c.by) - c.half;
      const y1 = Math.max(c.ay, c.by) + c.half;
      for (let k = 0; k < landmarkColliders.length; k++) {
        const lc = landmarkColliders[k];
        if (lc.x + lc.w < x0 || lc.x > x1 || lc.y + lc.h < y0 || lc.y > y1) continue;
        hitCorridors.push(c);
        break;
      }
    }
    hitCorridors.forEach(c => clearMaskRoad(mask, c));
    collisionMask = mask;
  }

  function solidCircle(x, y, r) {
    if (!collisionMask) return false;
    const cell = collisionMask.cell;
    const x0 = Math.max(0, Math.floor((x - r) / cell));
    const y0 = Math.max(0, Math.floor((y - r) / cell));
    const x1 = Math.min(collisionMask.w - 1, Math.floor((x + r) / cell));
    const y1 = Math.min(collisionMask.h - 1, Math.floor((y + r) / cell));
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        if (!collisionMask.data[gy * collisionMask.w + gx]) continue;
        const rx = gx * cell;
        const ry = gy * cell;
        const nx = Math.max(rx, Math.min(x, rx + cell));
        const ny = Math.max(ry, Math.min(y, ry + cell));
        if ((x - nx) ** 2 + (y - ny) ** 2 <= r * r) return true;
      }
    }
    return false;
  }

  function isWalkable(x, y, radius) {
    const r = radius === undefined ? PLAYER_RADIUS : radius;
    if (x < 22 || y < 22 || x > W - 22 || y > H - 22) return false;
    if (isWater(x, y)) return false;
    return !solidCircle(x, y, r);
  }

  // ---------------------------------------------------------
  // W5 接入巷道复核
  // 数据层 buildAccessLanes 只按「离最近道路的距离」生成巷道，不知道建筑布局；
  // 建筑 collider 生成后（drawUrban 之后）在这里复核并剔除：
  //   · 长度 > 60 世界单位（≈400 m）的直线长巷（原实现最长 553 单位、总长 77.6 km）；
  //   · 跨江/跨湖的巷道（原实现 6 条跨江）；
  //   · 穿过楼体的巷道（原实现把楼体切成两半）。
  // deck:true 的人行桥（海心沙）是水面上的合法桥面，不按跨水剔除。
  // ---------------------------------------------------------
  const ACCESS_LANE_MAX_LEN = 60;
  function pointInRect(x, y, c) { return x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h; }
  function segmentTouchesRect(ax, ay, bx, by, c) {
    if (pointInRect(ax, ay, c) || pointInRect(bx, by, c)) return true;
    const x1 = c.x + c.w, y1 = c.y + c.h;
    return segmentsCross(ax, ay, bx, by, c.x, c.y, x1, c.y)
      || segmentsCross(ax, ay, bx, by, x1, c.y, x1, y1)
      || segmentsCross(ax, ay, bx, by, x1, y1, c.x, y1)
      || segmentsCross(ax, ay, bx, by, c.x, y1, c.x, c.y);
  }
  function laneLength(lane) {
    let len = 0;
    for (let i = 0; i < lane.pts.length - 1; i++) {
      len += Math.hypot(lane.pts[i + 1][0] - lane.pts[i][0], lane.pts[i + 1][1] - lane.pts[i][1]);
    }
    return len;
  }
  function laneCrossesWater(lane) {
    const pts = lane.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(len / 2));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        if (isWater(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return true;
      }
    }
    return false;
  }
  function laneHitsBuilding(lane) {
    const pts = lane.pts;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    pts.forEach(p => {
      minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
      minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
    });
    const candidates = buildingColliders.filter(c =>
      !(c.x + c.w < minX - 2 || c.x > maxX + 2 || c.y + c.h < minY - 2 || c.y > maxY + 2));
    if (!candidates.length) return false;
    for (let i = 0; i < pts.length - 1; i++) {
      for (let k = 0; k < candidates.length; k++) {
        if (segmentTouchesRect(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], candidates[k])) return true;
      }
    }
    return false;
  }
  function pruneAccessLanes() {
    const lanes = D.MINOR_LANES || [];
    if (!lanes.length) return 0;
    const kept = [];
    const removed = [];
    lanes.forEach(lane => {
      if (!lane || !Array.isArray(lane.pts) || lane.pts.length < 2) return;
      if (lane.deck) { kept.push(lane); return; }
      const len = laneLength(lane);
      let reason = "";
      if (len > ACCESS_LANE_MAX_LEN) reason = "过长(" + len.toFixed(1) + ")";
      else if (laneCrossesWater(lane)) reason = "跨水";
      else if (laneHitsBuilding(lane)) reason = "穿楼";
      if (!reason) { kept.push(lane); return; }
      if (removed.length < 8) removed.push({ len: +len.toFixed(1), reason, pts: lane.pts });
    });
    D.MINOR_LANES.length = 0;
    kept.forEach(l => D.MINOR_LANES.push(l));
    window.__accessLanePrune = { total: lanes.length, kept: kept.length, removed: lanes.length - kept.length, details: removed };
    return lanes.length - kept.length;
  }

  // ---------------------------------------------------------
  // W12 站点/POI 落建筑内
  // 审计：7 个站点 + 4 个 POI 的数据坐标落在建筑实体内（isWalkable=false），
  // 只靠 game.js 运行时「搬到最近可达格」掩盖。这里在数据装配完成后统一做一次
  // walkable 校验：不可走的数据点回退到最近的可走路侧（nav 最近自由格），
  // 让 D.TRANSIT_STOPS / D.POIS 的坐标本身就可走（世界/3D/手账/寻路共用）。
  // ---------------------------------------------------------
  function snapDataPointsToWalkable() {
    if (!nav) return 0;
    const samples = [];
    let moved = 0;
    const snapOne = (obj, kind) => {
      if (!obj || !isFinite(obj.x) || !isFinite(obj.y)) return false;
      if (isWalkable(obj.x, obj.y, PLAYER_RADIUS)) return false;
      const target = findNearestWalkable(obj.x, obj.y, 90);
      if (!target || !isFinite(target.x) || !isFinite(target.y)) return false;
      const d = Math.hypot(target.x - obj.x, target.y - obj.y);
      if (d < 0.01) return false;
      samples.push({ kind, id: obj.id || obj.name, from: [Math.round(obj.x * 10) / 10, Math.round(obj.y * 10) / 10], to: [Math.round(target.x * 10) / 10, Math.round(target.y * 10) / 10], d: Math.round(d * 10) / 10 });
      obj.x = Math.round(target.x * 10) / 10;
      obj.y = Math.round(target.y * 10) / 10;
      return true;
    };
    (D.TRANSIT_STOPS || []).forEach(s => { if (snapOne(s, "stop")) moved++; });
    const stopById = {};
    (D.TRANSIT_STOPS || []).forEach(s => { stopById[s.id] = s; });
    (D.POIS || []).forEach(p => {
      if (!p) return;
      if (p.kind === "transit") {
        const s = stopById[p.transitStopId];
        if (s) { p.x = s.x; p.y = s.y; }
        return;
      }
      if (snapOne(p, "poi")) moved++;
    });
    window.__dataWalkSnaps = samples;
    return moved;
  }

  function buildCollisionWorld() {
    const corridors = buildRoadCorridors();
    landmarkColliders = [];
    addLandmarkColliders();
    // 地标 footprint 同样避让道路走廊（优先保道路；保持 footprint 尺寸优先平移，
    // 平移不下再裁切），避免 3D 地标体量压在路面上 / 地标阻断路面通行。
    fitLandmarkCollidersToRoads();
    solidColliders = buildingColliders.concat(landmarkColliders);
    buildCollisionMask(corridors);
    buildNavGrid();
    // 一次性自检（P3 复核 window.__roadBuildingOverlaps 必须为 0）
    computeRoadBuildingOverlaps();
  }

  // POI 位置在 prepareWorldPositions 中可能被移动到可达点，
  // 此函数在其后调用：为仍离道路走廊过远的 POI 补接入巷道，
  // 重建碰撞掩码与导航网格，并把新巷道画进底图（幂等）。
  // W5：补的巷道同样受「≤60 单位 / 不跨水 / 不穿楼」约束，超限时宁可让 POI
  // 留在最近的 walkable 格，也不再拉一条横穿街区的长巷。
  function ensurePoiAccess() {
    if (!built) return;
    const corridors = buildRoadCorridors();
    function nearestCorridor(x, y) {
      let best = null, bd = Infinity;
      for (const s of corridors) {
        const dx = s.bx - s.ax, dy = s.by - s.ay;
        const l2 = dx * dx + dy * dy || 1;
        let t = ((x - s.ax) * dx + (y - s.ay) * dy) / l2;
        t = Math.max(0, Math.min(1, t));
        const px = s.ax + dx * t, py = s.ay + dy * t;
        const d = Math.hypot(x - px, y - py) - s.half;
        if (d < bd) { bd = d; best = { px, py, d }; }
      }
      return best;
    }
    const added = [];
    (D.POIS || []).forEach(p => {
      if (!p || !isFinite(p.x) || !isFinite(p.y)) return;
      const n = nearestCorridor(p.x, p.y);
      if (!n || n.d <= 2) return;
      const lane = { w: 6, pts: [[p.x, p.y], [n.px, n.py]] };
      if (laneLength(lane) > ACCESS_LANE_MAX_LEN) return;
      if (laneCrossesWater(lane)) return;
      if (laneHitsBuilding(lane)) return;
      D.MINOR_LANES.push(lane);
      added.push(lane);
    });
    if (!added.length) return;
    invalidateRoadCorridors();
    buildCollisionMask(buildRoadCorridors());
    buildNavGrid();
    computeRoadBuildingOverlaps();
    // 画进 2D 底图（groundCanvas 若未建则稍后自动包含；已建则补画）
    const paint = (canvas, scale) => {
      if (!canvas) return;
      const g = canvas.getContext("2d");
      g.save();
      g.setTransform(scale, 0, 0, scale, 0, 0);
      g.lineCap = "round"; g.lineJoin = "round";
      added.forEach(lane => {
        line(g, lane.pts);
        g.strokeStyle = "rgba(115,103,79,.15)";
        g.lineWidth = lane.w + 2.6;
        g.stroke();
        line(g, lane.pts);
        g.strokeStyle = "rgba(246,239,224,.7)";
        g.lineWidth = lane.w;
        g.stroke();
      });
      g.restore();
    };
    paint(baseCanvas, BASE_RENDER_SCALE);
    paint(groundCanvas, GROUND_RENDER_SCALE);
  }

  function buildNavGrid() {
    const w = Math.ceil(W / NAV_CELL);
    const h = Math.ceil(H / NAV_CELL);
    const blocked = new Uint8Array(w * h);
    for (let gy = 0; gy < h; gy++) {
      for (let gx = 0; gx < w; gx++) {
        const cx = gx * NAV_CELL + NAV_CELL / 2;
        const cy = gy * NAV_CELL + NAV_CELL / 2;
        if (cx < 22 || cy < 22 || cx > W - 22 || cy > H - 22 ||
            isWater(cx, cy) || solidCircle(cx, cy, NAV_CLEARANCE)) {
          blocked[gy * w + gx] = 1;
        }
      }
    }
    nav = { w, h, cell: NAV_CELL, blocked };
  }

  function navCellFree(cx, cy) {
    if (!nav) return false;
    if (cx < 0 || cy < 0 || cx >= nav.w || cy >= nav.h) return false;
    return nav.blocked[cy * nav.w + cx] === 0;
  }

  function findNearestFreeCell(cx, cy, maxRadius) {
    if (!nav) return null;
    const maxR = maxRadius || 24;
    if (navCellFree(cx, cy)) return { cx, cy };
    for (let r = 1; r <= maxR; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          if (navCellFree(cx + dx, cy + dy)) return { cx: cx + dx, cy: cy + dy };
        }
      }
    }
    return null;
  }

  function cellToWorld(cx, cy) {
    return {
      x: cx * NAV_CELL + NAV_CELL / 2,
      y: cy * NAV_CELL + NAV_CELL / 2
    };
  }

  function findNearestWalkable(x, y, maxUnits) {
    if (!nav) return { x, y };
    if (isWalkable(x, y, PLAYER_RADIUS)) return { x, y };
    const maxCells = Math.max(4, Math.ceil((maxUnits || 90) / NAV_CELL));
    const c = findNearestFreeCell(Math.floor(x / NAV_CELL), Math.floor(y / NAV_CELL), maxCells);
    if (!c) return null;
    return cellToWorld(c.cx, c.cy);
  }

  // 导航网格大缓冲区模块级复用：
  // markReachable / findPath 每次调用原实现都新建 4 个 total 大小（约 44 万格）的
  // TypedArray（合计 MB 级），启动与点选寻路时造成瞬时分配与 GC 抖动。
  // 这里按 total 尺寸复用，用前 fill 重置，语义不变。
  let navReachBuf = null, navReachQueue = null, navReachCap = 0;
  let navSearchG = null, navSearchF = null, navSearchFrom = null, navSearchClosed = null, navSearchCap = 0;

  function ensureNavReachBuffers(total) {
    if (navReachCap !== total) {
      navReachBuf = new Uint8Array(total);
      navReachQueue = new Int32Array(total);
      navReachCap = total;
    } else {
      navReachBuf.fill(0);
    }
  }

  function ensureNavSearchBuffers(total) {
    if (navSearchCap !== total) {
      navSearchG = new Float32Array(total);
      navSearchF = new Float32Array(total);
      navSearchFrom = new Int32Array(total);
      navSearchClosed = new Uint8Array(total);
      navSearchCap = total;
    }
  }

  function markReachable(x, y) {
    if (!nav) return 0;
    const start = findNearestFreeCell(
      Math.max(0, Math.min(nav.w - 1, Math.floor(x / NAV_CELL))),
      Math.max(0, Math.min(nav.h - 1, Math.floor(y / NAV_CELL))),
      30
    );
    if (!start) return 0;
    const total = nav.w * nav.h;
    ensureNavReachBuffers(total);
    const reachable = navReachBuf;
    const queue = navReachQueue;
    let head = 0;
    let tail = 0;
    const startIdx = start.cy * nav.w + start.cx;
    queue[tail++] = startIdx;
    reachable[startIdx] = 1;
    let count = 1;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    while (head < tail) {
      const idx = queue[head++];
      const cx = idx % nav.w;
      const cy = (idx - cx) / nav.w;
      for (let d = 0; d < dirs.length; d++) {
        const nx = cx + dirs[d][0];
        const ny = cy + dirs[d][1];
        if (!navCellFree(nx, ny)) continue;
        if (dirs[d][0] !== 0 && dirs[d][1] !== 0) {
          if (!navCellFree(cx + dirs[d][0], cy) || !navCellFree(cx, cy + dirs[d][1])) continue;
        }
        const ni = ny * nav.w + nx;
        if (reachable[ni]) continue;
        reachable[ni] = 1;
        count += 1;
        queue[tail++] = ni;
      }
    }
    nav.reachable = reachable;
    nav.reachableCount = count;
    nav.reachableSeed = { cx: start.cx, cy: start.cy };
    return count;
  }

  function findNearestReachable(x, y, maxUnits) {
    if (!nav || !nav.reachable) return findNearestWalkable(x, y, maxUnits);
    const maxCells = Math.max(4, Math.ceil((maxUnits || 90) / NAV_CELL));
    const baseX = Math.floor(x / NAV_CELL);
    const baseY = Math.floor(y / NAV_CELL);
    for (let r = 0; r <= maxCells; r++) {
      let best = null;
      let bestD = Infinity;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const cx = baseX + dx;
          const cy = baseY + dy;
          if (cx < 0 || cy < 0 || cx >= nav.w || cy >= nav.h) continue;
          if (!nav.reachable[cy * nav.w + cx]) continue;
          const d = dx * dx + dy * dy;
          if (d < bestD) { bestD = d; best = { cx, cy }; }
        }
      }
      if (best) return cellToWorld(best.cx, best.cy);
    }
    return null;
  }

  function findPath(startX, startY, targetX, targetY) {
    if (!nav) return null;
    let sc = {
      cx: Math.max(0, Math.min(nav.w - 1, Math.floor(startX / NAV_CELL))),
      cy: Math.max(0, Math.min(nav.h - 1, Math.floor(startY / NAV_CELL)))
    };
    if (!navCellFree(sc.cx, sc.cy)) {
      const sc2 = findNearestFreeCell(sc.cx, sc.cy, 30);
      if (!sc2) return null;
      sc = sc2;
    }
    let tc = {
      cx: Math.max(0, Math.min(nav.w - 1, Math.floor(targetX / NAV_CELL))),
      cy: Math.max(0, Math.min(nav.h - 1, Math.floor(targetY / NAV_CELL)))
    };
    if (!navCellFree(tc.cx, tc.cy)) {
      const tc2 = findNearestFreeCell(tc.cx, tc.cy, 40);
      if (!tc2) return null;
      tc = tc2;
    }
    const total = nav.w * nav.h;
    const startIdx = sc.cy * nav.w + sc.cx;
    const goalIdx = tc.cy * nav.w + tc.cx;
    // 连通预检：目标格与玩家不在同一连通分量时直接失败，
    // 避免跨河无桥等情况烧满 26 万格探索预算（reachable 由 markReachable
    // 以玩家位置为种子维护；未初始化时保持原 A* 行为）。
    if (nav.reachable && !nav.reachable[goalIdx]) return null;
    if (startIdx === goalIdx) {
      const pt = isWalkable(targetX, targetY, PLAYER_RADIUS)
        ? { x: targetX, y: targetY }
        : cellToWorld(tc.cx, tc.cy);
      return { points: [pt], distance: Math.hypot(pt.x - startX, pt.y - startY), snapped: !isWalkable(targetX, targetY, PLAYER_RADIUS) };
    }
    // 搜索缓冲区模块级复用（gScore/fScore/cameFrom/closed 合计约 4.4MB/次），
    // 避免每次点选寻路都新建 TypedArray 造成 GC 抖动。
    ensureNavSearchBuffers(total);
    const gScore = navSearchG;
    const fScore = navSearchF;
    const cameFrom = navSearchFrom;
    const closed = navSearchClosed;
    gScore.fill(Infinity);
    fScore.fill(Infinity);
    cameFrom.fill(-1);
    closed.fill(0);
    // 二叉堆：只存格子索引 + 入堆时的 f 快照（原实现每个节点 new 一个 {idx,f}
    // 对象，探索量大时产生大量临时对象；改为两个数字数组，排序行为与原来一致）。
    const openHeap = [];
    const openF = [];
    const heuristic = (idx) => {
      const x = idx % nav.w;
      const y = (idx - x) / nav.w;
      const dx = Math.abs(x - tc.cx);
      const dy = Math.abs(y - tc.cy);
      return Math.max(dx, dy) + 0.414 * Math.min(dx, dy);
    };
    const pushOpen = (idx) => {
      const f = fScore[idx];
      let i = openHeap.length;
      openHeap.push(idx);
      openF.push(f);
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (openF[parent] <= openF[i]) break;
        const ti = openHeap[parent]; openHeap[parent] = openHeap[i]; openHeap[i] = ti;
        const tf = openF[parent]; openF[parent] = openF[i]; openF[i] = tf;
        i = parent;
      }
    };
    const popOpen = () => {
      const top = openHeap[0];
      const last = openHeap.pop();
      const lastF = openF.pop();
      if (openHeap.length && last !== undefined) {
        openHeap[0] = last;
        openF[0] = lastF;
        let i = 0;
        while (true) {
          const l = i * 2 + 1;
          const r = l + 1;
          let small = i;
          if (l < openHeap.length && openF[l] < openF[small]) small = l;
          if (r < openHeap.length && openF[r] < openF[small]) small = r;
          if (small === i) break;
          const ti = openHeap[i]; openHeap[i] = openHeap[small]; openHeap[small] = ti;
          const tf = openF[i]; openF[i] = openF[small]; openF[small] = tf;
          i = small;
        }
      }
      return top;
    };
    gScore[startIdx] = 0;
    fScore[startIdx] = heuristic(startIdx);
    pushOpen(startIdx);
    const dirs = [
      [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
      [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]
    ];
    let found = false;
    let guard = 0;
    while (openHeap.length && guard++ < 260000) {
      const idx = popOpen();
      if (closed[idx]) continue;
      closed[idx] = 1;
      if (idx === goalIdx) { found = true; break; }
      const x = idx % nav.w;
      const y = (idx - x) / nav.w;
      for (let d = 0; d < dirs.length; d++) {
        const nx = x + dirs[d][0];
        const ny = y + dirs[d][1];
        if (nx < 0 || ny < 0 || nx >= nav.w || ny >= nav.h) continue;
        const ni = ny * nav.w + nx;
        if (closed[ni] || nav.blocked[ni]) continue;
        if (dirs[d][0] !== 0 && dirs[d][1] !== 0) {
          if (!navCellFree(x + dirs[d][0], y) || !navCellFree(x, y + dirs[d][1])) continue;
        }
        const tentative = gScore[idx] + dirs[d][2];
        if (tentative >= gScore[ni]) continue;
        cameFrom[ni] = idx;
        gScore[ni] = tentative;
        fScore[ni] = tentative + heuristic(ni);
        pushOpen(ni);
      }
    }
    if (!found) return null;
    const cells = [];
    let cur = goalIdx;
    let safety = 0;
    while (cur !== startIdx && cur !== -1 && safety++ < total) {
      cells.push(cur);
      cur = cameFrom[cur];
    }
    cells.push(startIdx);
    cells.reverse();
    let points = cells.map(idx => {
      const x = idx % nav.w;
      const y = (idx - x) / nav.w;
      return cellToWorld(x, y);
    });
    // Use the actual player position as the first anchor when clear.
    if (isWalkable(startX, startY, PLAYER_RADIUS)) points.unshift({ x: startX, y: startY });
    // Light local smoothing: remove an intermediate point when the direct
    // line to the following point is clear.
    if (points.length > 2) {
      const smoothed = [points[0]];
      for (let i = 1; i < points.length - 1; i++) {
        const prev = smoothed[smoothed.length - 1];
        const next = points[i + 1];
        if (!lineWalkable(prev.x, prev.y, next.x, next.y)) smoothed.push(points[i]);
      }
      smoothed.push(points[points.length - 1]);
      points = smoothed;
    }
    // Replace the final nav cell with the actual click if it is walkable.
    if (isWalkable(targetX, targetY, PLAYER_RADIUS)) {
      const last = points[points.length - 1];
      if (!last || points.length === 1 || lineWalkable(points[points.length - 2].x, points[points.length - 2].y, targetX, targetY)) {
        points[points.length - 1] = { x: targetX, y: targetY };
      }
    }
    let distance = 0;
    for (let i = 1; i < points.length; i++) {
      distance += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    return { points, distance, snapped: Math.abs(points[points.length - 1].x - targetX) > 1 || Math.abs(points[points.length - 1].y - targetY) > 1 };
  }

  function lineWalkable(ax, ay, bx, by) {
    const d = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(d / 1.5));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      if (!isWalkable(ax + (bx - ax) * t, ay + (by - ay) * t, PLAYER_RADIUS)) return false;
    }
    return true;
  }

  // W1 比例尺统一：世界坐标 → 真实米数用投影比例（GEO.UNITS_PER_REAL_METER，
  // 1 单位 ≈ 6.69 米），不再沿用玩法层 unitsPerMeter=2。审计：广州站→石牌村
  // 1180 单位旧显示 598 m（≈6 分 39 秒），真实是 ≈7.89 km（步行约 88 分钟）。
  // 步速换算仍按玩法米（unitsPerMeter）保留在 WALK_SPEED 里，不受这里影响。
  const REAL_METERS_PER_UNIT = 1 / UNITS_PER_REAL_METER; // ≈6.687 真实米/世界单位
  function toMeters(units) {
    const u = finiteNumber(units, 0);
    // 旧数据/异常调用兜底：没有 GEO 时用玩法比例（2 单位/米）
    if (!(UNITS_PER_REAL_METER > 0)) return u / ((D.WORLD && D.WORLD.unitsPerMeter) || 2);
    return u * REAL_METERS_PER_UNIT;
  }

  function walkTimeSeconds(units) {
    // 真实步行时间：按真实米数 / 真实步速（walkSpeedMps，默认 1.5 m/s）
    return toMeters(units) / ((D.WORLD && D.WORLD.walkSpeedMps) || 1.5);
  }

  window.MapSystem = {
    build,
    drawWorld,
    drawNightGlow,
    updateAmbient,
    drawMinimap,
    drawJournalMapBase,
    journalCanvasToWorld,
    getCameraView,
    getDistrict,
    routeAcrossRiver,
    nearestBridgeSide,
    isBlocked,
    isWalkable,
    ensurePoiAccess,
    findPath,
    findNearestWalkable,
    findNearestReachable,
    markReachable,
    lineWalkable,
    toMeters,
    walkTimeSeconds,
    getColliders: () => solidColliders,
    getNav: () => nav,
    // task-18 调试接口：道路走廊（含桥面/引道）、桥头引道、collider×走廊自检
    getRoadCorridors: () => getRoadCorridors(),
    getBridgeApproaches: () => bridgeApproaches(),
    getRoadBuildingOverlaps: () => {
      const stats = roadBuildingOverlapStats || computeRoadBuildingOverlaps();
      return { count: stats.count, corridors: stats.corridors, details: stats.details, landmarkFits: stats.landmarkFits };
    },
    isWater,
    isRiverChannel,
    isLakeWater,
    lakeAt,
    getAccessLanePrune: () => window.__accessLanePrune || null,
    getDataWalkSnaps: () => window.__dataWalkSnaps || [],
    getLandmarkIconBounds,
    riverTop,
    riverBottom,
    riverCenterY,
    bridgeAt,
    getRiverGeometry: () => ensureRiverGeometry(),
    getBridgeGeometries: () => ensureBridgeGeometry(),
    getBase: () => baseCanvas,
    getGround: () => buildGroundMap(),
    getLandmarkColliders: () => landmarkColliders,
    worldSize: WORLD,
    get transform() { return jmTransform; }
  };
})();
