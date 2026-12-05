#!/usr/bin/env node
/* =========================================================
   task-17 / S1 geo —— 大坦沙岛 / 沙基涌 / 8 桥桥路对齐 自检脚本（node，无需浏览器）
   ---------------------------------------------------------
   在 node 的 vm 沙箱里按 index.html 的顺序加载：
     js/geo.js → js/geo-water.js → js/geo-transit.js → js/data.js → js/world.js
   （world.js 只用到 document.createElement 的惰性工厂，用最小 canvas stub 即可拿到
     MapSystem.getRiverGeometry / getBridgeGeometries / isWater，用真实桥几何与
     水域判定做断言，而不是重复实现一套。）

   覆盖 S1 交付（task-17）验收：
     A 大坦沙岛：真实多边形、框内、与既有岛不重叠、坦尾/河沙落岛
     B 大坦沙东/西航道：150–300 m、分列岛两侧、与主河道连通、主中心线不穿岛
     C 沙基涌：单条 CHANNELS、20–30 m、沙面北侧、两端通珠江
     D 8 桥桥路对齐：桥心在水带内、桥头↔道路 ≤20、中点/方向后处理、引道字段
     E 回归：既有装配字段数量、地标/POI/站点不落水、岸线归属、8 桥东西顺序

   输出：控制台逐项 PASS/FAIL + 对齐前后桥位/误差明细；存在 FAIL 时退出码 1。
   用法：node docs/scripts/verify-s1.js            （在 worktree 根目录 / 任意目录均可）
   ========================================================= */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..", "..");
const JS_DIR = path.join(ROOT, "js");
const W = 3200;
const H = 2200;
const UPM = 3200 / (113.3990 - 113.1900) / 111320 / 0.9197; // 与 GEO.UNITS_PER_REAL_METER 同式
const M_PER_DEG = 111320;
const mPerLon = lat => M_PER_DEG * Math.cos((lat * Math.PI) / 180);

// ---------------------------------------------------------
// 最小 canvas / document stub（对应 verify-data.js 的同款加载方式）
// ---------------------------------------------------------
function fakeGradient() { return { addColorStop() {} }; }
function fakeCtx() {
  const noop = () => {};
  return {
    canvas: { width: W, height: H },
    scale: noop, clearRect: noop, fillRect: noop, beginPath: noop,
    moveTo: noop, lineTo: noop, closePath: noop, fill: noop, stroke: noop,
    save: noop, restore: noop, translate: noop, rotate: noop, arc: noop,
    ellipse: noop, rect: noop, drawImage: noop, setTransform: noop, clip: noop,
    fillText: noop, strokeText: noop, quadraticCurveTo: noop, bezierCurveTo: noop,
    setLineDash: noop, putImageData: noop,
    measureText: () => ({ width: 10 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    createLinearGradient: fakeGradient,
    createRadialGradient: fakeGradient,
    createPattern: () => ({})
  };
}
function fakeCanvas() {
  return { width: 0, height: 0, getContext: () => fakeCtx(), style: {} };
}

function loadGameData() {
  const sandbox = {
    console,
    performance: { now: () => Date.now() },
    document: {
      createElement: (tag) => (tag === "canvas" ? fakeCanvas() : { style: {}, addEventListener() {} }),
      addEventListener() {},
      querySelector: () => null
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const files = ["geo.js", "geo-water.js", "geo-transit.js", "data.js", "world.js"];
  for (const f of files) {
    const file = path.join(JS_DIR, f);
    vm.runInContext(fs.readFileSync(file, "utf8"), sandbox, { filename: file });
  }
  return {
    GEO: sandbox.window.GEO,
    GEO_WATER: sandbox.window.GEO_WATER,
    GEO_TRANSIT: sandbox.window.GEO_TRANSIT,
    D: sandbox.window.GAME_DATA,
    M: sandbox.window.MapSystem
  };
}

// ---------------------------------------------------------
// 几何工具
// ---------------------------------------------------------
const round = (v, n = 1) => Math.round(v * 10 ** n) / 10 ** n;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
// 经纬度近似米距（局部平面）
function distM(lat1, lng1, lat2, lng2) {
  const my = mPerLon((lat1 + lat2) / 2);
  return Math.hypot((lat2 - lat1) * M_PER_DEG, (lng2 - lng1) * my);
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
// 线段最近点距离
function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}
function distToPolyline(x, y, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = distToSegment(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    if (d < best) best = d;
  }
  return best;
}
// 折线（闭合环）边相交判定
function segmentsIntersect(a, b, c, d) {
  const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}
// 多边形面积（局部平面近似，km²）
function polygonAreaKm2(ring) {
  const lat0 = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  const my = mPerLon(lat0);
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    s += (a[1] * my) * (b[0] * M_PER_DEG) - (b[1] * my) * (a[0] * M_PER_DEG);
  }
  return Math.abs(s) / 2 / 1e6;
}
// 折线长度（米）
function polylineLengthM(pts) {
  let s = 0;
  for (let i = 0; i < pts.length - 1; i++) s += distM(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
  return s;
}
// 水平线与闭合环的交点经度
function ringLonsAtLat(ring, lat) {
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    if ((a[0] - lat) * (b[0] - lat) <= 0 && a[0] !== b[0]) {
      const t = (lat - a[0]) / (b[0] - a[0]);
      out.push(a[1] + (b[1] - a[1]) * t);
    }
  }
  return out;
}
// 点到 RIVER 主中心线（世界坐标折线）的最近点信息
function nearestMain(center, widths, x, y) {
  let best = null;
  for (let i = 0; i < center.length - 1; i++) {
    const a = center[i], b = center[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy || 1;
    const t = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / l2, 0, 1);
    const px = a[0] + dx * t, py = a[1] + dy * t;
    const d = Math.hypot(x - px, y - py);
    const half = (widths[i] + (widths[i + 1] - widths[i]) * t) / 2;
    if (!best || d - half < best.d - best.half) {
      const len = Math.hypot(dx, dy) || 1;
      best = { d, half, px, py, ux: dx / len, uy: dy / len, nx: dy / len, ny: -dx / len, i, t };
    }
  }
  return best;
}
// 平滑河道切向（取最近段前后各 1 段平均，避免中心线折点处切向跳变）
function smoothTangent(center, x, y) {
  const near = nearestMain(center, center.map(() => 0), x, y);
  let sx = 0, sy = 0;
  for (let k = -1; k <= 1; k++) {
    const i = clamp(near.i + k, 0, center.length - 2);
    const a = center[i], b = center[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    sx += (b[0] - a[0]) / len;
    sy += (b[1] - a[1]) / len;
  }
  const len = Math.hypot(sx, sy) || 1;
  return { ux: sx / len, uy: sy / len };
}
// 最近道路折线点 / 折线端点（世界坐标）
function nearestRoadPoint(roads, x, y) {
  let best = null;
  roads.forEach(r => {
    const pts = r.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy || 1;
      const t = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / l2, 0, 1);
      const px = a[0] + dx * t, py = a[1] + dy * t;
      const d = Math.hypot(x - px, y - py);
      if (!best || d < best.d) best = { d, x: px, y: py, roadId: r.id, roadName: r.name };
    }
  });
  return best;
}
function nearestRoadEndpoint(roads, x, y) {
  let best = null;
  roads.forEach(r => {
    const pts = r.pts;
    [pts[0], pts[pts.length - 1]].forEach(p => {
      const d = Math.hypot(x - p[0], y - p[1]);
      if (!best || d < best.d) best = { d, x: p[0], y: p[1], roadId: r.id };
    });
  });
  return best;
}
function axisAngle(north, south) {
  let deg = (Math.atan2(south.x - north.x, -(south.y - north.y)) * 180) / Math.PI;
  deg = (deg + 360) % 360;
  return deg > 180 ? deg - 180 : deg;
}
function angleDiff(a, b) {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
}

// ---------------------------------------------------------
// 断言收集
// ---------------------------------------------------------
const checks = [];
function check(id, desc, pass, detail) {
  checks.push({ id, desc, status: pass ? "PASS" : "FAIL", detail: detail == null ? "" : detail });
  console.log(`  [${pass ? "PASS" : "FAIL"}] ${id} ${desc}${detail ? "\n         " + detail : ""}`);
  return pass;
}

// ---------------------------------------------------------
// 主流程
// ---------------------------------------------------------
function main() {
  const { GEO, GEO_WATER, GEO_TRANSIT, D, M } = loadGameData();
  const geo = M.getRiverGeometry();
  const bridgeGeos = M.getBridgeGeometries();
  const riverCenter = D.RIVER.center;
  const riverWidths = D.RIVER.widths;

  // geo-water 源数据（经纬度）→ 世界坐标
  const project = (lat, lng) => GEO.project(lat, lng);
  const srcIslands = GEO_WATER.ISLANDS;
  const srcChannels = GEO_WATER.CHANNELS;
  const srcBridges = GEO_WATER.BRIDGES;
  const datanSrc = srcIslands.find(i => i.id === "datan");
  const datanData = D.RIVER.islands.find(i => i.id === "datan");
  // 各岛源多边形（经纬度）
  const islandById = {};
  srcIslands.forEach(i => { islandById[i.id] = i; });
  // 大坦沙岛按世界坐标的多边形（取自 data.js 投影结果、末点回环）
  const datanRing = datanData ? datanData.pts : [];
  const datanLL = datanSrc ? datanSrc.polygon : [];

  // -------------------------------------------------------
  console.log("\n## A. 大坦沙岛");
  // -------------------------------------------------------
  check("A01", "ISLANDS 含大坦沙岛（id=datan，名=大坦沙岛）且 data 装配出多边形",
    !!(datanSrc && datanData) && datanSrc.name === "大坦沙岛" && datanData.name === "大坦沙岛",
    datanSrc ? `源多边形 ${datanSrc.polygon.length} 点；data 多边形 ${datanData.pts.length} 点（含回环首点）` : "缺少 datan");

  const llLat = datanLL.map(p => p[0]);
  const llLng = datanLL.map(p => p[1]);
  const bb = {
    minLat: Math.min(...llLat), maxLat: Math.max(...llLat),
    minLng: Math.min(...llLng), maxLng: Math.max(...llLng)
  };
  check("A02", "多边形点数 ≥20 且全部在地图框内（经纬度 + 世界坐标）",
    datanLL.length >= 20 &&
    bb.minLat >= GEO.BOX.south && bb.maxLat <= GEO.BOX.north &&
    bb.minLng >= GEO.BOX.west && bb.maxLng <= GEO.BOX.east &&
    datanRing.every(p => p[0] >= 0 && p[0] <= W && p[1] >= 0 && p[1] <= H),
    `点数=${datanLL.length}，bbox lat ${bb.minLat.toFixed(5)}..${bb.maxLat.toFixed(5)} / lng ${bb.minLng.toFixed(5)}..${bb.maxLng.toFixed(5)}`);

  // 真实 OSM relation 6917081 实测范围：23.1167307–23.1503059N / 113.2068694–113.2216677E
  const bboxOk = Math.abs(bb.minLat - 23.11673) <= 0.0015 && Math.abs(bb.maxLat - 23.15031) <= 0.0015 &&
    Math.abs(bb.minLng - 113.20687) <= 0.0015 && Math.abs(bb.maxLng - 113.22167) <= 0.0015;
  const nsSpanM = (bb.maxLat - bb.minLat) * M_PER_DEG;
  const ewSpanM = (bb.maxLng - bb.minLng) * mPerLon((bb.minLat + bb.maxLat) / 2);
  const aspect = nsSpanM / ewSpanM;
  const areaKm2 = polygonAreaKm2(datanLL);
  check("A03", "岛体范围/形态与 OSM 实测一致：南北向长条形，面积约 3.6 km²",
    bboxOk && aspect >= 2.2 && areaKm2 >= 3.2 && areaKm2 <= 4.0,
    `bbox 偏差=${bboxOk ? "≤0.0015°" : "超限"}；南北 ${round(nsSpanM)}m / 东西 ${round(ewSpanM)}m，长宽比 ${round(aspect, 2)}；面积 ${round(areaKm2, 2)} km²（公开资料约 3.6）`);

  // 与既有三岛不重叠：顶点互不包含 + 边不相交 + 内部采样不落入对方
  let overlapHits = 0;
  const otherIslands = srcIslands.filter(i => i.id !== "datan");
  for (const other of otherIslands) {
    const a = datanLL, b = other.polygon;
    for (const p of a) if (pointInPolygon(p[0], p[1], b)) overlapHits++;
    for (const p of b) if (pointInPolygon(p[0], p[1], a)) overlapHits++;
    for (let i = 0; i < a.length; i++) {
      for (let j = 0; j < b.length; j++) {
        if (segmentsIntersect(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) overlapHits++;
      }
    }
    // 内部采样（约 100 m 网格）
    for (let lat = bb.minLat; lat <= bb.maxLat; lat += 0.001) {
      if (!pointInPolygon(lat, (bb.minLng + bb.maxLng) / 2, a)) continue;
      for (let lng = bb.minLng; lng <= bb.maxLng; lng += 0.001) {
        if (pointInPolygon(lat, lng, a) && pointInPolygon(lat, lng, b)) overlapHits++;
      }
    }
  }
  check("A04", "大坦沙岛与既有 3 座江心洲不重叠",
    overlapHits === 0,
    `与 ersha/shamian/haixinsha 的重叠判定命中 ${overlapHits} 次（期望 0）`);

  // 坦尾/河沙应该落在岛上（2015-2017 真实：两站位于大坦沙岛）
  const onIsland = id => {
    const s = D.TRANSIT_STOPS.find(x => x.id === id);
    if (!s) return null;
    const ll = GEO.unproject(s.x, s.y);
    return pointInPolygon(ll.lat, ll.lng, datanLL);
  };
  const tanweiOn = onIsland("tanwei"), heshaOn = onIsland("hesha");
  const offIslandIds = ["ruyifang", "jiaokou", "shabei", "hengsha", "xunfenggang"];
  const offOk = offIslandIds.every(id => {
    const s = D.TRANSIT_STOPS.find(x => x.id === id);
    if (!s) return false;
    const ll = GEO.unproject(s.x, s.y);
    return !pointInPolygon(ll.lat, ll.lng, datanLL);
  });
  check("A05", "坦尾/河沙两站落在大坦沙岛上；如意坊/滘口/沙贝/横沙/浔峰岗不在岛上",
    tanweiOn === true && heshaOn === true && offOk,
    `坦尾=${tanweiOn} 河沙=${heshaOn} 岛外站=${offOk}`);

  // 岛内陆地为「非水面」；既有 ROADS 不穿岛
  let roadInsideIsland = 0;
  D.ROADS.forEach(r => {
    const pts = r.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.max(1, Math.ceil(len / 2));
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
        if (!pointInPolygon(x, y, datanRing)) continue;
        const ll = GEO.unproject(x, y);
        if (pointInPolygon(ll.lat, ll.lng, datanLL)) roadInsideIsland++;
      }
    }
  });
  const datanCx = datanRing.reduce((s, p) => s + p[0], 0) / (datanRing.length - 1);
  const datanCy = datanRing.reduce((s, p) => s + p[1], 0) / (datanRing.length - 1);
  check("A06", "岛体内部为陆地（isWater=false）且既有 ROADS 不穿岛",
    M.isWater(datanCx, datanCy) === false && roadInsideIsland === 0,
    `质心 isWater=${M.isWater(datanCx, datanCy)}；道路落岛采样=${roadInsideIsland}`);

  // -------------------------------------------------------
  console.log("\n## B. 大坦沙东/西航道（绕岛分汊）");
  // -------------------------------------------------------
  const eastSrc = srcChannels.find(c => c.name === "大坦沙东航道");
  const westSrc = srcChannels.find(c => c.name === "大坦沙西航道");
  const eastData = D.RIVER.channels.find(c => c.name === "大坦沙东航道");
  const westData = D.RIVER.channels.find(c => c.name === "大坦沙西航道");
  const widthsOk = ch => ch && ch.widths.every(w => w >= 150 && w <= 300);
  const dataWidthsOk = ch => ch && ch.widths.every(w => w >= 150 * UPM - 0.2 && w <= 300 * UPM + 0.2);
  check("B01", "新增东/西两条航道，逐点宽 150–300 m（data 层已投影为世界单位）",
    !!(eastSrc && westSrc && eastData && westData) && eastSrc.center.length >= 2 && westSrc.center.length >= 2 &&
    widthsOk(eastSrc) && widthsOk(westSrc) && dataWidthsOk(eastData) && dataWidthsOk(westData),
    `东航道 ${eastSrc ? eastSrc.center.length : 0} 点 宽 ${eastSrc ? Math.min(...eastSrc.widths) : "-"}–${eastSrc ? Math.max(...eastSrc.widths) : "-"}m；` +
    `西航道 ${westSrc ? westSrc.center.length : 0} 点 宽 ${westSrc ? Math.min(...westSrc.widths) : "-"}–${westSrc ? Math.max(...westSrc.widths) : "-"}m`);

  // 分列岛两侧：东航道在岛东界以东、西航道在岛西界以西，间距 ≤300 m
  const channelLatLngAt = (ch, lat) => {
    // 按纬度线性插值取航道中心经度
    for (let i = 0; i < ch.center.length - 1; i++) {
      const a = ch.center[i], b = ch.center[i + 1];
      if ((a[0] - lat) * (b[0] - lat) <= 0 && a[0] !== b[0]) {
        const t = (lat - a[0]) / (b[0] - a[0]);
        return a[1] + (b[1] - a[1]) * t;
      }
    }
    return null;
  };
  const sideLat = [23.125, 23.133, 23.142];
  const sideDetail = [];
  let sideOk = true;
  sideLat.forEach(lat => {
    const lons = ringLonsAtLat(datanLL, lat);
    if (!lons.length) { sideOk = false; sideDetail.push(`lat=${lat} 无岛界交点`); return; }
    const westBound = Math.min(...lons), eastBound = Math.max(...lons);
    const eLng = channelLatLngAt(eastSrc, lat);
    const wLng = channelLatLngAt(westSrc, lat);
    const my = mPerLon(lat);
    const eGap = (eLng - eastBound) * my;
    const wGap = (westBound - wLng) * my;
    const ok = eLng > eastBound && wLng < westBound && eGap >= 0 && eGap <= 300 && wGap >= 0 && wGap <= 300;
    if (!ok) sideOk = false;
    sideDetail.push(`lat=${lat}: 岛界 ${westBound.toFixed(5)}..${eastBound.toFixed(5)} / 东航道 ${eLng != null ? eLng.toFixed(5) : "-"} (距东岸 ${round(eGap)}m) / 西航道 ${wLng != null ? wLng.toFixed(5) : "-"} (距西岸 ${round(wGap)}m)`);
  });
  check("B02", "东、西航道分列大坦沙岛两侧（距岛岸 0–300 m）", sideOk, sideDetail.join("；"));

  // 与主河道连通：南端与 RIVER.center 起点重合，北端两航道汇合
  const junction = riverCenter[0];
  const eStart = project(eastSrc.center[0][0], eastSrc.center[0][1]);
  const wStart = project(westSrc.center[0][0], westSrc.center[0][1]);
  const mergeLngLatOk = (() => {
    // 东航道北延到地图框北缘（框外余量 ≤0.003°），西航道北端与东航道上一点汇合
    const northExt = eastSrc.center[eastSrc.center.length - 1];
    const inBoxOk = northExt[0] >= GEO.BOX.north - 0.003 && northExt[0] <= GEO.BOX.north + 0.003;
    const wEndLL = westSrc.center[westSrc.center.length - 1];
    let bestD = Infinity;
    eastSrc.center.forEach(p => { bestD = Math.min(bestD, distM(p[0], p[1], wEndLL[0], wEndLL[1])); });
    return { inBoxOk, mergeDist: bestD };
  })();
  const dEast = dist(eStart.x, eStart.y, junction[0], junction[1]);
  const dWest = dist(wStart.x, wStart.y, junction[0], junction[1]);
  check("B03", "两航道南端汇入主河道起点、北端汇合，东航道北延出地图框北缘",
    dEast <= 5 && dWest <= 5 &&
    mergeLngLatOk.mergeDist <= 20 && mergeLngLatOk.inBoxOk,
    `南端距主河道起点：东 ${round(dEast)} / 西 ${round(dWest)} 世界单位；` +
    `北端汇合距 ${round(mergeLngLatOk.mergeDist)} m；东航道北端 lat=${eastSrc.center[eastSrc.center.length - 1][0]}（框北缘 ${GEO.BOX.north}）`);

  // RIVER.center 白鹅潭段已按分汊修正：起点=大坦沙南端汇流点；中心线不穿岛
  const startLL = GEO.unproject(junction[0], junction[1]);
  let centerInsideIsland = 0;
  for (let i = 0; i < riverCenter.length - 1; i++) {
    const a = riverCenter[i], b = riverCenter[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / 2));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      const ll = GEO.unproject(x, y);
      if (pointInPolygon(ll.lat, ll.lng, datanLL)) centerInsideIsland++;
    }
  }
  let xMonotonic = true;
  for (let i = 1; i < riverCenter.length; i++) if (riverCenter[i][0] <= riverCenter[i - 1][0]) xMonotonic = false;
  check("B04", "RIVER.center 白鹅潭段按分汊修正：起点=岛南汇流点、中心线不穿岛、长度不变",
    Math.abs(startLL.lat - 23.1135) <= 0.0005 && Math.abs(startLL.lng - 113.2221) <= 0.0005 &&
    centerInsideIsland === 0 && riverCenter.length === 50 && riverWidths.length === 50 && xMonotonic,
    `起点 (${round(startLL.lat, 5)},${round(startLL.lng, 5)})；中心线入岛采样 ${centerInsideIsland}；` +
    `center/widths=${riverCenter.length}/${riverWidths.length}；x 单调递增=${xMonotonic}`);

  // 岛四周为水（东西两侧水面），证明"绕岛分流"
  const ringLat0 = (bb.minLat + bb.maxLat) / 2;
  const lonsAtMid = ringLonsAtLat(datanLL, ringLat0);
  const midWest = Math.min(...lonsAtMid), midEast = Math.max(...lonsAtMid);
  const wProbe = project(ringLat0, midWest - 0.0015); // 岛西约 150 m
  const eProbe = project(ringLat0, midEast + 0.0015); // 岛东约 150 m
  check("B05", "岛东/西两侧约 150 m 处均为水面（主河道绕岛分流成立）",
    M.isWater(eProbe.x, eProbe.y) === true && M.isWater(wProbe.x, wProbe.y) === true,
    `东侧 (${round(eProbe.x)},${round(eProbe.y)}) isWater=${M.isWater(eProbe.x, eProbe.y)}；` +
    `西侧 (${round(wProbe.x)},${round(wProbe.y)}) isWater=${M.isWater(wProbe.x, wProbe.y)}`);

  // -------------------------------------------------------
  console.log("\n## C. 沙基涌");
  // -------------------------------------------------------
  const shajiSrc = srcChannels.find(c => c.name === "沙基涌");
  const shajiData = D.RIVER.channels.find(c => c.name === "沙基涌");
  const shajiLen = shajiSrc ? polylineLengthM(shajiSrc.center) : 0;
  check("C01", "沙基涌进入 CHANNELS：单条中心线 ≥6 点、逐点宽 20–30 m、长度 900–1800 m（含两端入江短汊）",
    !!(shajiSrc && shajiData) && shajiSrc.center.length >= 6 &&
    shajiSrc.widths.every(w => w >= 20 && w <= 30) &&
    shajiData.widths.every(w => w >= 20 * UPM - 0.2 && w <= 30 * UPM + 0.2) &&
    shajiLen >= 900 && shajiLen <= 1800,
    `${shajiSrc ? shajiSrc.center.length : 0} 点；宽 ${shajiSrc ? Math.min(...shajiSrc.widths) : "-"}–${shajiSrc ? Math.max(...shajiSrc.widths) : "-"} m；长度 ${round(shajiLen)} m（沙面北侧主涌约 950 m + 两端入江短汊）`);

  // 位置：沙面岛北侧（各点到沙面多边形 ≤60 世界单位，且不在岛内）
  const shamianRing = D.RIVER.islands.find(i => i.id === "shamian").pts;
  let shajiNorthOk = true, shajiMaxGap = 0, shajiInside = 0;
  if (shajiData) {
    shajiData.center.forEach(p => {
      if (pointInPolygon(p[0], p[1], shamianRing)) shajiInside++;
      const d = distToPolyline(p[0], p[1], shamianRing);
      shajiMaxGap = Math.max(shajiMaxGap, d);
      if (d > 60) shajiNorthOk = false;
    });
  }
  check("C02", "沙基涌位于沙面岛北侧（岛外、距岛岸 ≤60 世界单位 ≈400 m）",
    !!(shajiData && shajiData.center.length >= 2) && shajiNorthOk && shajiInside === 0,
    `最大距岛 ${round(shajiMaxGap)} 世界单位；落入岛内点=${shajiInside}`);

  // 两端连通珠江（端点在主河道水带内或距水带 ≤0 世界单位）
  let shajiEndsOk = false, shajiEndGaps = [];
  if (shajiData) {
    [shajiData.center[0], shajiData.center[shajiData.center.length - 1]].forEach(p => {
      const nm = nearestMain(riverCenter, riverWidths, p[0], p[1]);
      shajiEndGaps.push(round(nm.d - nm.half));
    });
    shajiEndsOk = shajiEndGaps.every(g => g <= 0);
  }
  check("C03", "沙基涌两端均汇入珠江主河道（端点在主水带内）",
    shajiEndsOk,
    `两端「距主水带边缘」=${shajiEndGaps.join(" / ")} 世界单位（≤0 即连通）`);

  // 水面生效：沙面北侧主涌段（东西向 3 个采样点）均在 CHANNELS 水带内
  const shajiMidPts = shajiData
    ? [shajiData.center[3], shajiData.center[4], shajiData.center[5], shajiData.center[6]]
    : [];
  const shajiMidWet = shajiMidPts.map(p => M.isWater(p[0], p[1]));
  check("C04", "沙基涌水面生效（沙面岛北侧主涌段采样点均为水）",
    shajiMidWet.length > 0 && shajiMidWet.every(Boolean),
    shajiMidPts.map((p, i) => `(${round(p[0])},${round(p[1])})=${shajiMidWet[i]}`).join("；"));

  // -------------------------------------------------------
  console.log("\n## D. 8 桥桥路对齐");
  // -------------------------------------------------------
  const expectBridgeIds = ["renmin", "jiefang", "haizhu", "jiangwan", "haiyin", "guangzhou", "liede", "pazhou"];
  const bridgeIds = D.BRIDGES.map(b => b.id);
  const orderOk = bridgeIds.length === 8 && expectBridgeIds.every((id, i) => bridgeIds[i] === id) &&
    bridgeGeos.every((b, i) => i === 0 || b.cx > bridgeGeos[i - 1].cx);
  check("D01", "8 座跨江桥齐全、自西向东顺序正确且 x 递增",
    orderOk, bridgeGeos.map(b => `${b.name}(${round(b.cx)})`).join(" → "));

  // D02 桥心在 RIVER 水带内
  const centerRows = [];
  let centerOk = true;
  bridgeGeos.forEach(bg => {
    const nm = nearestMain(riverCenter, riverWidths, bg.cx, bg.cy);
    const margin = nm.half - nm.d;
    if (margin <= 0) centerOk = false;
    centerRows.push(`${bg.name} 余量${round(margin)}`);
  });
  check("D02", "8 座桥桥心位于 RIVER 水带内（到中心线距离 ≤ 半宽）", centerOk, centerRows.join(" | "));

  // D03 桥头↔最近道路折线 ≤20；connect/approach 字段自洽
  const headRows = [];
  let headOk = true, fieldsOk = true;
  bridgeGeos.forEach((bg, i) => {
    const b = D.BRIDGES[i];
    const nRoad = nearestRoadPoint(D.ROADS, bg.northEnd.x, bg.northEnd.y);
    const sRoad = nearestRoadPoint(D.ROADS, bg.southEnd.x, bg.southEnd.y);
    const nEnd = nearestRoadEndpoint(D.ROADS, bg.northEnd.x, bg.northEnd.y);
    const sEnd = nearestRoadEndpoint(D.ROADS, bg.southEnd.x, bg.southEnd.y);
    if (!nRoad || !sRoad || nRoad.d > 20 || sRoad.d > 20) headOk = false;
    headRows.push(`${bg.name}: 北 ${round(nRoad ? nRoad.d : 999)}(${nRoad ? nRoad.roadId : "-"}) / 南 ${round(sRoad ? sRoad.d : 999)}(${sRoad ? sRoad.roadId : "-"})`);
    // connect 字段：距离/道路名与实测一致；approach 与 connect 对应
    if (!b || !b.connect || !b.connect.north || !b.connect.south) { fieldsOk = false; return; }
    ["north", "south"].forEach(side => {
      const c = b.connect[side];
      const g = side === "north" ? bg.northEnd : bg.southEnd;
      const dMeas = Math.hypot(g.x - c.x, g.y - c.y);
      if (Math.abs(dMeas - c.d) > 1.5 || c.d > 20) fieldsOk = false;
      const approach = b.approach ? b.approach[side] : null;
      if (c.d > 0.6) {
        if (!Array.isArray(approach) || approach.length !== 2) fieldsOk = false;
        else if (Math.hypot(approach[0][0] - g.x, approach[0][1] - g.y) > 1.5 ||
          Math.hypot(approach[1][0] - c.x, approach[1][1] - c.y) > 1.5) fieldsOk = false;
      } else if (approach !== null) fieldsOk = false;
    });
  });
  const endNote = bridgeGeos.map((bg, i) => {
    const nEnd = nearestRoadEndpoint(D.ROADS, bg.northEnd.x, bg.northEnd.y);
    const sEnd = nearestRoadEndpoint(D.ROADS, bg.southEnd.x, bg.southEnd.y);
    return `${bg.name}: 北${round(nEnd ? nEnd.d : 999)}/南${round(sEnd ? sEnd.d : 999)}`;
  }).join(" ");
  check("D03", "两桥头到最近道路折线距离 ≤20 世界单位；connect/approach 字段与实测自洽", headOk && fieldsOk,
    headRows.join(" | ") + `\n         （参考：桥头到最近「折线端点」距离 ${endNote}；滨江路为过境干道，验收按最近道路折线计）`);

  // D04 桥心=推导用两岸连接点中点、angle=连线方向；相对真实桥位位移 ≤200、桥轴差 ≤45°
  const alignRows = [];
  let alignOk = true, allAligned = true;
  D.BRIDGES.forEach((b, i) => {
    const src = srcBridges[i];
    const srcP = project(src.lat, src.lng);
    if (!b.aligned || !b.align) { allAligned = false; alignOk = false; return; }
    const mx = (b.align.north.x + b.align.south.x) / 2;
    const my = (b.align.north.y + b.align.south.y) / 2;
    const axis = axisAngle(b.align.north, b.align.south);
    const move = Math.hypot(b.x - srcP.x, b.y - srcP.y);
    const dAngle = angleDiff(b.angle, src.angle);
    const midErr = Math.hypot(b.x - mx, b.y - my);
    const angErr = angleDiff(b.angle, axis);
    if (midErr > 0.3 || angErr > 0.3 || move > 200 || dAngle > 45) alignOk = false;
    alignRows.push(`${b.name} (${round(srcP.x)},${round(srcP.y)},${src.angle}) → (${round(b.x)},${round(b.y)},${round(b.angle)}) 位移${round(move)} 角差${round(dAngle)} | 中点误差 ${round(midErr)} 方向误差 ${round(angErr)}°`);
  });
  check("D04", "8 桥均按「桥心=两岸连接点中点、angle=连线方向」对齐；位移 ≤200、桥轴差 ≤45°",
    alignOk && allAligned,
    alignRows.join("\n         "));

  // D05 桥头在岸上（P3 E02 回归）；桥轴与平滑河道切向近似垂直（±20°）
  const dryRows = [], perpRows = [];
  let dryOk = true, perpOk = true;
  bridgeGeos.forEach(bg => {
    const nN = nearestMain(riverCenter, riverWidths, bg.northEnd.x, bg.northEnd.y);
    const nS = nearestMain(riverCenter, riverWidths, bg.southEnd.x, bg.southEnd.y);
    const dryN = nN.d - nN.half, dryS = nS.d - nS.half;
    if (!(dryN > 0 && dryS > 0)) dryOk = false;
    dryRows.push(`${bg.name} ${round(dryN)}/${round(dryS)}`);
    const tan = smoothTangent(riverCenter, bg.cx, bg.cy);
    const perp = (Math.acos(clamp(Math.abs(bg.ux * tan.ux + bg.uy * tan.uy), 0, 1)) * 180) / Math.PI;
    if (Math.abs(perp - 90) > 20) perpOk = false;
    perpRows.push(`${bg.name} ${round(perp)}°`);
  });
  check("D05", "两桥头均在岸上（dryMargin>0，P3 E02 回归）", dryOk, dryRows.join(" | "));
  check("D06", "桥轴与平滑河道切向近似垂直（±20°，P3 E03 回归按平滑切向）", perpOk, perpRows.join(" | "));

  // D07 滨江路 data 层东延（补真实滨江东路—阅江中路），使猎德大桥南桥头有路可接
  const binjiang = D.ROADS.find(r => r.id === "binjiang");
  const yuejiang = D.ROADS.find(r => r.id === "yuejiang");
  const tailOk = (() => {
    if (!binjiang || !yuejiang) return false;
    const last = binjiang.pts[binjiang.pts.length - 1];
    const y0 = yuejiang.pts[0];
    let wet = 0;
    // 检查末 3 段东延段是否在岸上
    for (let i = Math.max(0, binjiang.pts.length - 4); i < binjiang.pts.length - 1; i++) {
      const a = binjiang.pts[i], b = binjiang.pts[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.max(1, Math.ceil(len / 2));
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        if (M.isWater(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) wet++;
      }
    }
    return { ok: Math.hypot(last[0] - y0[0], last[1] - y0[1]) <= 5 && wet === 0, d: Math.hypot(last[0] - y0[0], last[1] - y0[1]), wet };
  })();
  const liedeGeo = bridgeGeos.find(b => b.id === "liede");
  const liedeSouthD = liedeGeo && binjiang ? distToPolyline(liedeGeo.southEnd.x, liedeGeo.southEnd.y, binjiang.pts) : 999;
  check("D07", "滨江路东延补全（接阅江路、岸上无水面采样），猎德大桥南桥头 ≤20 接滨江路",
    tailOk.ok && liedeSouthD <= 20,
    `滨江路末点→阅江路起点 ${round(tailOk.d)} 世界单位；东延段水面采样=${tailOk.wet}；猎德南桥头→滨江路 ${round(liedeSouthD)}`);

  // -------------------------------------------------------
  console.log("\n## E. 回归与装配完整性");
  // -------------------------------------------------------
  const counts = {
    LANDMARKS: D.LANDMARKS.length, PARKS: D.PARKS.length, POIS: D.POIS.length,
    TRANSIT_STOPS: D.TRANSIT_STOPS.length, TRANSIT_LINES: D.TRANSIT_LINES.length,
    ROADS: D.ROADS.length, DISTRICTS: D.DISTRICTS.length,
    islands: D.RIVER.islands.length, channels: D.RIVER.channels.length
  };
  check("E01", "既有装配字段未被破坏（26 地标/15 公园/136 POI/99 站/13 线/38 路/6 城区），新增 1 岛 + 3 航道",
    counts.LANDMARKS === 26 && counts.PARKS === 15 && counts.POIS === 136 &&
    counts.TRANSIT_STOPS === 99 && counts.TRANSIT_LINES === 13 && counts.ROADS === 38 &&
    counts.DISTRICTS === 6 && counts.islands === 4 && counts.channels === 5,
    JSON.stringify(counts));

  // W3 之后公园湖进 isWater：「湖」类地标与公园中心落在自己的湖面上是设计而不是落水。
  const wetLm = D.LANDMARKS
    .filter(l => l.draw !== "lake" && M.isWater(l.x, l.y))
    .map(l => l.id);
  const wetPark = D.PARKS
    .filter(p => M.isWater(p.x, p.y) && !(Array.isArray(p.lakes) && p.lakes.some(lk => {
      const dx = (p.x - lk.x) / lk.rx, dy = (p.y - lk.y) / lk.ry;
      return dx * dx + dy * dy <= 1;
    })))
    .map(p => p.id);
  const wetPoi = D.POIS.filter(p => M.isWater(p.x, p.y)).map(p => p.id);
  const wetStop = D.TRANSIT_STOPS.filter(s => M.isWater(s.x, s.y)).map(s => s.id);
  check("E02", "地标/公园（排除公园湖本身）/ POI / 站全部不在水面（公园湖进 isWater 后不允许落水）",
    wetLm.length === 0 && wetPark.length === 0 && wetPoi.length === 0 && wetStop.length === 0,
    `落水地标=${wetLm.join(",") || "无"}；公园=${wetPark.join(",") || "无"}；POI=${wetPoi.slice(0, 8).join(",") || "无"}（共${wetPoi.length}）；站点=${wetStop.join(",") || "无"}`);

  // 岸线归属回归：广州塔在南岸，中山纪念堂/北京路/上下九在北岸
  const sideOfWorld = (x, y) => {
    const nm = nearestMain(riverCenter, riverWidths, x, y);
    return (x - nm.px) * nm.nx + (y - nm.py) * nm.ny >= 0 ? "N" : "S";
  };
  const lm = id => D.LANDMARKS.find(l => l.id === id);
  const bankRows = ["canton-tower", "zhongshan-hall", "beijing-road", "shangxiajiu"].map(id => `${id}=${sideOfWorld(lm(id).x, lm(id).y)}`);
  check("E03", "关键地标岸线归属不变：广州塔南岸，纪念堂/北京路/上下九北岸",
    sideOfWorld(lm("canton-tower").x, lm("canton-tower").y) === "S" &&
    ["zhongshan-hall", "beijing-road", "shangxiajiu"].every(id => sideOfWorld(lm(id).x, lm(id).y) === "N"),
    bankRows.join(" "));

  // 坐标范围：新增/修改数据全部在画布内
  const outOfCanvas = [];
  D.BRIDGES.forEach(b => { if (b.x < 0 || b.x > W || b.y < 0 || b.y > H) outOfCanvas.push("bridge:" + b.id); });
  D.RIVER.islands.forEach(isl => isl.pts.forEach(p => {
    if (p[0] < 0 || p[0] > W || p[1] < 0 || p[1] > H) outOfCanvas.push("island:" + isl.id);
  }));
  D.RIVER.channels.forEach(ch => ch.center.forEach(p => {
    // 东航道北端按设计略出框（≤60 世界单位），其余必须在框内
    if (p[0] < -60 || p[0] > W + 60 || p[1] < -60 || p[1] > H + 60) outOfCanvas.push("channel:" + ch.name);
  }));
  check("E04", "BRIDGES / 江心洲 / 航道坐标全部在 3200×2200 画布内（东航道北端出框余量 ≤60）",
    outOfCanvas.length === 0, outOfCanvas.length ? outOfCanvas.join(",") : "全部在框内");

  // -------------------------------------------------------
  // 汇总
  // -------------------------------------------------------
  const pass = checks.filter(c => c.status === "PASS").length;
  const fail = checks.filter(c => c.status === "FAIL").length;
  console.log("\n" + "=".repeat(72));
  console.log(`总计：PASS ${pass} / FAIL ${fail} / 断言 ${checks.length}`);
  if (fail) {
    console.log("FAIL 项：" + checks.filter(c => c.status === "FAIL").map(c => c.id).join(", "));
  } else {
    console.log("S1 交付自检全部通过。");
  }
  console.log("=".repeat(72));
  return fail === 0 ? 0 : 1;
}

process.exitCode = main();
