#!/usr/bin/env node
/* =========================================================
   task-16 / P3 verify —— 数据层真实性断言脚本（node 直接加载，无需浏览器）
   ---------------------------------------------------------
   在 node 的 vm 沙箱里按 index.html 的顺序加载：
     js/geo.js → js/geo-water.js → js/geo-transit.js → js/data.js → js/world.js
   （world.js 只用到 document.createElement 的惰性工厂，用最小 stub 即可拿到
     MapSystem.isWater / riverCenterY / getRiverGeometry / getBridgeGeometries，
     从而用水域判定与真实河道几何做断言，而不是重复实现一套。）

   覆盖 docs/map-reset-spec.md 与 task-16 验收清单 1.a–1.f：
     A 投影/地标位置真实性   B 珠江岸线归属   C 画布范围
     D 河道/岛屿形态         E 跨江桥         F 道路压河
     G 地铁线网与换乘拓扑     H POI 锚定真实地标

   输出：docs/verify/data-report.json（逐项 PASS/FAIL/WARN/KNOWN + 明细）
   退出码：存在 FAIL 时 1，否则 0。
   ========================================================= */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..", "..");
const JS_DIR = path.join(ROOT, "js");
const OUT_DIR = path.join(ROOT, "docs", "verify");
const OUT_JSON = path.join(OUT_DIR, "data-report.json");
const W = 3200;
const H = 2200;

// ---------------------------------------------------------
// 最小 canvas / document stub（world.js 顶层只注册，不立即建 canvas）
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
      addEventListener() {}, querySelector: () => null
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const files = ["geo.js", "geo-water.js", "geo-transit.js", "data.js", "world.js"];
  for (const f of files) {
    const file = path.join(JS_DIR, f);
    const src = fs.readFileSync(file, "utf8");
    vm.runInContext(src, sandbox, { filename: file });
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
function round(v, n) { const p = 10 ** (n == null ? 1 : n); return Math.round(v * p) / p; }
function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function pointInPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1];
    const xj = pts[j][0], yj = pts[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointInRect(x, y, rect) {
  return x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1;
}

// 最近河段信息：{d, half, px, py, seg}
function nearestOnLine(line, x, y) {
  if (!line || !line.segs || !line.segs.length) return null;
  let best = null;
  for (const s of line.segs) {
    const dx = s.bx - s.ax, dy = s.by - s.ay;
    const l2 = dx * dx + dy * dy || 1;
    const t = clamp(((x - s.ax) * dx + (y - s.ay) * dy) / l2, 0, 1);
    const px = s.ax + dx * t, py = s.ay + dy * t;
    const d = Math.hypot(x - px, y - py);
    const half = (s.wA + (s.wB - s.wA) * t) / 2;
    if (!best || d - half < best.d - best.half) best = { d, half, px, py, seg: s, t };
  }
  return best;
}

// 主河道 + 航道里最近的水域信息（与 world.js nearestWater 等价的简化版）
function nearestWater(M, x, y) {
  const geo = M.getRiverGeometry();
  const main = nearestOnLine(geo.main, x, y);
  let best = main ? { d: main.d, half: main.half, which: "main" } : null;
  for (const ch of geo.channels) {
    const hit = nearestOnLine(ch.line, x, y);
    if (!hit) continue;
    if (!best || hit.d - hit.half < best.d - best.half) best = { d: hit.d, half: hit.half, which: ch.name };
  }
  return best;
}

// 河道切向（用于桥轴垂直度）
function riverTangentAt(geo, x) {
  let best = null;
  for (const s of geo.main.segs) {
    const lo = Math.min(s.ax, s.bx) - 2, hi = Math.max(s.ax, s.bx) + 2;
    if (x < lo || x > hi) continue;
    const dx = s.bx - s.ax || 1e-6;
    const t = clamp((x - s.ax) / dx, 0, 1);
    const px = s.ax + dx * t, py = s.ay + (s.by - s.ay) * t;
    const d = Math.abs(px - x);
    if (!best || d < best.d) best = { d, ux: s.ux, uy: s.uy };
  }
  return best;
}

// 河流逐点宽度（data.RIVER.widths）→ 由中心线参数 t 反查半宽（用于河带判定）
// 这里直接用 world.js 的 buildLineGeometry 结果（segs 上 wA/wB），无需另算。

// ---------------------------------------------------------
// 断言收集
// ---------------------------------------------------------
const checks = [];
const sections = [];
function section(name) { sections.push(name); }
function check(id, group, desc, pass, detail) {
  const status = pass === true ? "PASS" : pass === "known" ? "KNOWN" : pass === "warn" ? "WARN" : "FAIL";
  checks.push({ id, group, desc, status, detail: detail == null ? "" : detail });
  return pass === true;
}
function num(v) { return round(v, 1); }
function fmtPts(pts) { return pts.map(p => `(${num(p[0])},${num(p[1])})`).join(" "); }

function main() {
  const { GEO, GEO_WATER, GEO_TRANSIT, D, M } = loadGameData();
  const geo = M.getRiverGeometry();
  const bridgeGeos = M.getBridgeGeometries();

  const LM = {};
  D.LANDMARKS.forEach(l => { LM[l.id] = l; });
  const GEO_LM = {};
  GEO.LANDMARKS.forEach(l => { GEO_LM[l.id] = l; });

  // =========================================================
  section("A. 投影与地标位置真实性");
  // A01 投影契约
  const boxOk = GEO.BOX.west === 113.19 && GEO.BOX.east === 113.399 &&
    GEO.BOX.south === 23.06 && GEO.BOX.north === 23.192 &&
    GEO.WORLD.w === 3200 && GEO.WORLD.h === 2200;
  check("A01", "A", "投影契约：BOX=113.19/113.399/23.06/23.192，WORLD=3200×2200", boxOk,
    `BOX=${JSON.stringify(GEO.BOX)} WORLD=${JSON.stringify(GEO.WORLD)}`);

  // A02 地标数量 / 唯一 id
  const lmIds = D.LANDMARKS.map(l => l.id);
  const lmUnique = new Set(lmIds).size === lmIds.length;
  check("A02", "A", "LANDMARKS 26 个且 id 唯一", D.LANDMARKS.length === 26 && lmUnique,
    `count=${D.LANDMARKS.length} unique=${lmUnique}`);

  // A03/A04 纪念堂 / 石牌村 坐标
  const hall = LM["zhongshan-hall"];
  const shipai = LM["shipai"];
  const hallExp = { x: 1145.3, y: 1020 };
  const shipaiExp = { x: 2212.4, y: 975 };
  const hallErr = dist(hall.x, hall.y, hallExp.x, hallExp.y);
  const shipaiErr = dist(shipai.x, shipai.y, shipaiExp.x, shipaiExp.y);
  check("A03", "A", "中山纪念堂世界坐标 ≈(1145,1020)（误差 ≤2）", hallErr <= 2,
    `data=(${num(hall.x)},${num(hall.y)}) 期望=(${hallExp.x},${hallExp.y}) 误差=${num(hallErr)}`);
  check("A04", "A", "石牌村世界坐标 ≈(2212,975)（误差 ≤2）", shipaiErr <= 2,
    `data=(${num(shipai.x)},${num(shipai.y)}) 期望=(${shipaiExp.x},${shipaiExp.y}) 误差=${num(shipaiErr)}`);

  // A05 两者距离 ≈1068
  const hallShipai = dist(hall.x, hall.y, shipai.x, shipai.y);
  check("A05", "A", "纪念堂—石牌村相距 ≈1068 世界单位（±5）", Math.abs(hallShipai - 1068) <= 5,
    `实测=${num(hallShipai)}`);

  // A06 纪念堂不在石牌村 footprint 内（footprint 是真实米×UPM 的矩形，四边再外扩 8 单位容差）
  const spRect = {
    x0: shipai.x - shipai.footprint.w / 2 - 8, x1: shipai.x + shipai.footprint.w / 2 + 8,
    y0: shipai.y - shipai.footprint.h / 2 - 8, y1: shipai.y + shipai.footprint.h / 2 + 8
  };
  const hallInShipai = pointInRect(hall.x, hall.y, spRect);
  check("A06", "A", "中山纪念堂不落在石牌村 footprint 内", !hallInShipai,
    `纪念堂=(${num(hall.x)},${num(hall.y)}) 石牌村 footprint rect=${JSON.stringify(spRect)}`);

  // A07 数据层 LANDMARKS 坐标必须等于 GEO.project(lat,lng)（不许二次手调）
  let lmProjMax = 0, lmProjWorst = "";
  D.LANDMARKS.forEach(l => {
    const g = GEO_LM[l.id];
    if (!g) return;
    const p = GEO.project(g.lat, g.lng);
    const e = dist(p.x, p.y, l.x, l.y);
    if (e > lmProjMax) { lmProjMax = e; lmProjWorst = l.id; }
  });
  check("A07", "A", "26 地标世界坐标全部由 GEO.project 生成（误差 <0.2）", lmProjMax < 0.2,
    `maxErr=${lmProjMax.toFixed(3)} @${lmProjWorst}`);

  // A08 footprint 换算：真实米 × UPM（data.js 的 0.14955）
  let fpMax = 0, fpWorst = "";
  D.LANDMARKS.forEach(l => {
    const g = GEO_LM[l.id];
    if (!g || !g.footprint || !l.footprint) return;
    const e = Math.max(
      Math.abs(l.footprint.w - g.footprint.w * GEO.UNITS_PER_REAL_METER),
      Math.abs(l.footprint.h - g.footprint.h * GEO.UNITS_PER_REAL_METER)
    );
    if (e > fpMax) { fpMax = e; fpWorst = l.id; }
  });
  check("A08", "A", "地标 footprint = 真实米 ×0.14955（与投影真实比例一致）", fpMax < 0.1,
    `maxErr=${fpMax.toFixed(3)} @${fpWorst}；注：spec §1 写 0.19，实际投影比例为 0.1495（见报告 §已知偏差）`);

  // A09 地标不应落在水面（允许：海心沙=江心岛；海珠桥=桥心；沙面北侧沙基涌未建模为已知折衷；
  // W3 之后「湖」类地标=公园湖本身，落在自己湖面上是设计）
  const waterAllowed = new Set(["haixinsha", "haizhu-bridge"]);
  const lmWet = D.LANDMARKS.filter(l => !waterAllowed.has(l.id) && l.draw !== "lake" && M.isWater(l.x, l.y))
    .map(l => `${l.id}(${num(l.x)},${num(l.y)})`);
  check("A09", "A", "地标（除海心沙/桥/公园湖本身）不落在水面", lmWet.length === 0,
    lmWet.length ? "落在水中的地标: " + lmWet.join(", ") : "全部在岸上");

  // =========================================================
  section("B. 珠江岸线归属");
  function bankOf(lm) {
    const top = M.riverTop(lm.x), bottom = M.riverBottom(lm.x);
    if (lm.y < top) return "north";
    if (lm.y > bottom) return "south";
    return "in-water";
  }
  const towerBank = bankOf(LM["canton-tower"]);
  const towerCenterY = M.riverCenterY(LM["canton-tower"].x);
  check("B01", "B", "广州塔在珠江南岸（塔 y > 该 x 河心 y 且 > 南岸线）",
    LM["canton-tower"].y > towerCenterY && towerBank === "south",
    `塔=(${num(LM["canton-tower"].x)},${num(LM["canton-tower"].y)}) riverCenterY=${num(towerCenterY)} riverBottom=${num(M.riverBottom(LM["canton-tower"].x))} 岸=${towerBank}`);
  for (const [id, name] of [["zhongshan-hall", "中山纪念堂"], ["beijing-road", "北京路"], ["shangxiajiu", "上下九"]]) {
    const lm = LM[id];
    const bank = bankOf(lm);
    check("B02-" + id, "B", `${name}在江北岸（y < 该 x 北岸线）`, bank === "north",
      `(${num(lm.x)},${num(lm.y)}) riverTop=${num(M.riverTop(lm.x))} 岸=${bank}`);
  }
  // 关键相对位置（现实方位）
  const rel = [];
  rel.push(["纪念堂在公园前北", LM["zhongshan-hall"].y < (D.TRANSIT_STOPS.find(s => s.id === "gongyuanqian") || {}).y]);
  rel.push(["体育西路在石牌村西", (D.TRANSIT_STOPS.find(s => s.id === "tiyuxilu") || {}).x < LM["shipai"].x]);
  rel.push(["广州塔在海珠桥东", LM["canton-tower"].x > LM["haizhu-bridge"].x]);
  rel.push(["琶洲在广州塔东", LM["pazhou"].x > LM["canton-tower"].x]);
  rel.push(["白云山在镇海楼北", LM["baiyun"].y < LM["zhenhai"].y]);
  rel.push(["沙面在粤海关西", LM["shamian"].x < LM["customs"].x]);
  rel.push(["石室圣心在沙面东", LM["sacred-heart"].x > LM["shamian"].x]);
  rel.push(["广州站在纪念堂北", LM["station"].y < LM["zhongshan-hall"].y]);
  rel.push(["石牌村在天河体育中心东", LM["shipai"].x > LM["tianhe-stadium"].x]);
  const relBad = rel.filter(r => !r[1]).map(r => r[0]);
  check("B03", "B", "关键地标相对方位与现实一致（9 项）", relBad.length === 0,
    relBad.length ? "不符: " + relBad.join("; ") : rel.map(r => r[0]).join("; "));

  // =========================================================
  section("C. 画布范围（0–3200 × 0–2200）");
  function inCanvas(x, y) { return x >= 0 && x <= W && y >= 0 && y <= H; }
  function boundsCheck(id, arr, label) {
    const bad = arr.filter(o => !inCanvas(o.x, o.y)).map(o => o.id || o.name);
    check(id, "C", `${label}全部在画布内`, bad.length === 0,
      bad.length ? "越界: " + bad.join(", ") : `${arr.length} 项全部在框内`);
  }
  boundsCheck("C01", D.LANDMARKS, "LANDMARKS");
  let roadBad = [];
  D.ROADS.forEach(r => (r.pts || []).forEach(p => { if (!inCanvas(p[0], p[1])) roadBad.push(`${r.id}${JSON.stringify(p)}`); }));
  check("C02", "C", "ROADS 折线全部在画布内", roadBad.length === 0, roadBad.join(", "));
  boundsCheck("C03", D.PARKS, "PARKS");
  boundsCheck("C04", D.POIS, "POIS");
  boundsCheck("C05", D.TRANSIT_STOPS, "TRANSIT_STOPS");
  boundsCheck("C06", D.BRIDGES, "BRIDGES");
  boundsCheck("C07", D.DISTRICTS, "DISTRICTS");
  const islandBad = [];
  (D.RIVER.islands || []).forEach(isl => (isl.pts || []).forEach(p => { if (!inCanvas(p[0], p[1])) islandBad.push(`${isl.id}${JSON.stringify(p)}`); }));
  check("C08", "C", "江心洲多边形全部在画布内", islandBad.length === 0, islandBad.join(", "));
  // 地标 footprint 四角是否越界（视觉溢出提示，非硬性）
  const fpOut = [];
  D.LANDMARKS.forEach(l => {
    if (!l.footprint) return;
    const r = { x0: l.x - l.footprint.w / 2, x1: l.x + l.footprint.w / 2, y0: l.y - l.footprint.h / 2, y1: l.y + l.footprint.h / 2 };
    if (r.x0 < 0 || r.x1 > W || r.y0 < 0 || r.y1 > H) fpOut.push(l.id);
  });
  check("C09", "C", "地标 footprint 四角不越出画布", fpOut.length === 0, fpOut.join(", "));

  // =========================================================
  section("D. 珠江河道 / 江心洲形态");
  const rc = D.RIVER.center;
  let mono = true, revMax = 0;
  for (let i = 1; i < rc.length; i++) {
    if (rc[i][0] < rc[i - 1][0]) { mono = false; revMax = Math.max(revMax, rc[i - 1][0] - rc[i][0]); }
  }
  check("D01", "D", "主河道中心线 50 点、x 自西向东单调递增（白鹅潭→琶洲）",
    rc.length === 50 && mono,
    `points=${rc.length} monotonic=${mono} maxReverse=${num(revMax)}；起=(${num(rc[0][0])},${num(rc[0][1])}) 终=(${num(rc[rc.length - 1][0])},${num(rc[rc.length - 1][1])})`);

  // D02 三段走向：白鹅潭(宽水域)、二沙岛分汊、琶洲
  const yAt = (x) => M.riverCenterY(x);
  const walrus = { x: 700, y: yAt(700) };          // 白鹅潭
  const ersha = { x: 1750, y: yAt(1750) };         // 二沙岛
  const pazhou = { x: 2750, y: yAt(2750) };        // 琶洲
  const shapeOk = walrus.y > 1300 && ersha.y > 1270 && ersha.y < 1340 && pazhou.y > 1340 && pazhou.y < 1440;
  check("D02", "D", "河道三段形态：白鹅潭(y≈1300-1450)→二沙岛分汊(y≈1270-1340)→琶洲(y≈1340-1440)",
    shapeOk,
    `白鹅潭 x=700 → y=${num(walrus.y)}；二沙岛 x=1750 → y=${num(ersha.y)}；琶洲 x=2750 → y=${num(pazhou.y)}`);

  // D03 二沙岛南北航道
  const chNames = geo.channels.map(c => c.name).join(" / ");
  const chOk = geo.channels.length === 2 &&
    geo.channels.some(c => c.name.includes("北航道")) &&
    geo.channels.some(c => c.name.includes("南航道"));
  const ershaIsland = (D.RIVER.islands || []).find(i => i.id === "ersha");
  let ershaBetween = false;
  if (ershaIsland && geo.channels.length === 2) {
    const cx = ershaIsland.pts.reduce((a, p) => a + p[0], 0) / ershaIsland.pts.length;
    const cy = ershaIsland.pts.reduce((a, p) => a + p[1], 0) / ershaIsland.pts.length;
    const nCh = geo.channels.find(c => c.name.includes("北航道"));
    const sCh = geo.channels.find(c => c.name.includes("南航道"));
    const nY = nearestOnLine(nCh.line, cx, cy).py;
    const sY = nearestOnLine(sCh.line, cx, cy).py;
    ershaBetween = nY < cy && cy < sY;
  }
  check("D03", "D", "二沙岛被北/南航道夹在中间（分汊）", chOk && ershaBetween,
    `channels=[${chNames}] ershaBetween=${ershaBetween}`);
  check("D04", "D", "江心洲 3 座（沙面/二沙岛/海心沙）多边形 ≥3 点",
    (D.RIVER.islands || []).length === 3 && D.RIVER.islands.every(i => (i.pts || []).length >= 3),
    (D.RIVER.islands || []).map(i => `${i.id}:${i.pts.length}点`).join(" "));

  // D05 岛屿与河道关系：二沙岛/海心沙在水带内；沙面因沙基涌未建模属已知折衷
  const islandRel = (D.RIVER.islands || []).map(isl => {
    const cx = isl.pts.reduce((a, p) => a + p[0], 0) / isl.pts.length;
    const cy = isl.pts.reduce((a, p) => a + p[1], 0) / isl.pts.length;
    const nw = nearestWater(M, cx, cy);
    return { id: isl.id, cx, cy, d: nw.d, half: nw.half, inside: nw.d <= nw.half + 2 };
  });
  const ershaInside = islandRel.find(i => i.id === "ersha");
  const haixinInside = islandRel.find(i => i.id === "haixinsha");
  const shamianInside = islandRel.find(i => i.id === "shamian");
  check("D05", "D", "江心洲质心处于主河道水带内（海心沙/二沙岛）",
    !!(ershaInside && ershaInside.inside && haixinInside && haixinInside.inside),
    islandRel.map(i => `${i.id} d=${num(i.d)} half=${num(i.half)} ${i.inside ? "in" : "out"}`).join("; "));
  check("D06", "D", "沙面北侧沙基涌未建模（已知折衷）：沙面质心在主水带北岸陆地",
    !!(shamianInside && !shamianInside.inside),
    `沙面质心 d=${num(shamianInside.d)} half=${num(shamianInside.half)}→ 位于主水带北侧（沙基涌未建，已知折衷）`);

  // D07 桥位顺序（真实顺序：人民→解放→海珠→江湾→海印→广州→猎德→琶洲）
  const bridgeOrder = bridgeGeos.map(b => b.id);
  const expectBridgeOrder = ["renmin", "jiefang", "haizhu", "jiangwan", "haiyin", "guangzhou", "liede", "pazhou"];
  const orderOk = bridgeOrder.length === 8 && expectBridgeOrder.every((id, i) => bridgeOrder[i] === id) &&
    bridgeGeos.every((b, i) => i === 0 || b.cx > bridgeGeos[i - 1].cx);
  check("D07", "D", "8 座跨江桥自西向东顺序正确且坐标递增", orderOk,
    bridgeGeos.map(b => `${b.name}(${num(b.cx)})`).join(" "));

  // =========================================================
  section("E. 跨江桥：桥心在河、两端在岸");
  const bridgeDetail = [];
  let centerOk = true, endsOk = true, normalOk = true;
  for (const b of bridgeGeos) {
    const nwC = nearestWater(M, b.cx, b.cy);
    const nwN = nearestWater(M, b.northEnd.x, b.northEnd.y);
    const nwS = nearestWater(M, b.southEnd.x, b.southEnd.y);
    const cMargin = nwC.half - nwC.d;          // >0 表示桥心在水带内
    const nMargin = nwN.d - nwN.half;          // >0 表示北端在岸上
    const sMargin = nwS.d - nwS.half;
    const tan = riverTangentAt(geo, b.cx);
    let normalAngle = null;
    if (tan) {
      const dot = Math.abs(b.ux * tan.ux + b.uy * tan.uy);
      normalAngle = Math.acos(clamp(dot, -1, 1)) * 180 / Math.PI; // 与河道切向夹角
    }
    const thisCenter = cMargin > -1;
    const thisEnds = nMargin > 0 && sMargin > 0;
    const thisNormal = normalAngle == null || Math.abs(normalAngle - 90) <= 20;
    centerOk = centerOk && thisCenter;
    endsOk = endsOk && thisEnds;
    normalOk = normalOk && thisNormal;
    bridgeDetail.push(`${b.name}: 桥心 ${thisCenter ? "PASS" : "FAIL"}(余量${num(cMargin)}) 北端 ${num(nMargin)} 南端 ${num(sMargin)} 轴-切向=${normalAngle == null ? "?" : normalAngle.toFixed(1)}°`);
  }
  check("E01", "E", "8 座桥桥心位于河道带内", centerOk, bridgeDetail.join(" | "));
  check("E02", "E", "8 座桥两端都在岸上（dryMargin>0）", endsOk, bridgeDetail.join(" | "));
  check("E03", "E", "8 座桥桥轴与河道切向近似垂直（±20°）", normalOk, bridgeDetail.join(" | "));

  // =========================================================
  section("F. 道路压河检查");
  check("F01", "F", "ROADS 38 条且 id 唯一", D.ROADS.length === 38 && new Set(D.ROADS.map(r => r.id)).size === 38,
    `count=${D.ROADS.length}`);
  const RIVERSIDE = new Set(["yanjiang", "binjiang", "linjiang", "yuejiang", "dashaotou"]);
  const RIVERSIDE_NAME = { yanjiang: "沿江路", binjiang: "滨江路", linjiang: "临江大道", yuejiang: "阅江路", dashaotou: "大沙头路" };

  function wetSamplesOf(road) {
    const pts = road.pts || [];
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = dist(a[0], a[1], b[0], b[1]);
      const n = Math.max(1, Math.ceil(len / 2));
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
        if (M.isWater(x, y)) out.push({ x, y, seg: i });
      }
    }
    return out;
  }
  function nearestBridgeDist(x, y) {
    let best = Infinity, id = "";
    bridgeGeos.forEach(b => {
      const d = dist(x, y, b.cx, b.cy);
      if (d < best) { best = d; id = b.id; }
    });
    return { d: best, id };
  }

  // F02 滨海/临江等 5 条路必须严格在岸上
  const riversideBad = [];
  for (const road of D.ROADS.filter(r => RIVERSIDE.has(r.id))) {
    const wet = wetSamplesOf(road);
    if (wet.length) riversideBad.push(`${road.name}(${road.id}) 有水段 ${wet.length} 采样`);
  }
  check("F02", "F", "沿江/滨江/临江/阅江/大沙头 5 条滨江路严格在岸上", riversideBad.length === 0,
    riversideBad.length ? riversideBad.join("; ") : "5 条均在岸上");

  // 判断道路是否真正跨越河道（首末两点分别落在北岸/南岸）
  function crossesRiver(road) {
    const p0 = road.pts[0], p1 = road.pts[road.pts.length - 1];
    const north = (p) => p[1] < M.riverTop(p[0]);
    const south = (p) => p[1] > M.riverBottom(p[0]);
    return (north(p0) && south(p1)) || (south(p0) && north(p1));
  }
  // F03 其余道路：水段只允许出现在「真正跨江 + 桥引道概化」的道路上；
  //    不跨江却把折线伸进水里的 = 入水断头缺陷。
  const overshoot = [];
  const bridgeApprox = [];
  const legacyBridgeApprox = [];
  for (const road of D.ROADS.filter(r => !RIVERSIDE.has(r.id))) {
    const wet = wetSamplesOf(road);
    if (!wet.length) continue;
    const near = wet.map(w => nearestBridgeDist(w.x, w.y));
    const minD = Math.min(...near.map(n => n.d));
    const nearBridge = near.find(n => n.d === minD);
    const last = road.pts[road.pts.length - 1];
    if (crossesRiver(road) && minD < 60) {
      bridgeApprox.push(`${road.name}(${road.id}) 水段${wet.length}采样 距${nearBridge.id}桥心${num(minD)}`);
    } else {
      overshoot.push(`${road.name}(${road.id}) 水段${wet.length}采样 最近桥${num(minD)} 末端(${num(last[0])},${num(last[1])})`);
      if (minD < 60) legacyBridgeApprox.push(`${road.name}(${road.id}) 距${nearBridge.id}桥心${num(minD)}（末端入水未接南岸）`);
    }
  }
  check("F03", "F", "其余 33 条道路不压主河道（水段仅允许出现在真正跨江的桥引道）", overshoot.length === 0,
    overshoot.length ? "入水断头: " + overshoot.map(s => s.split(" 最近桥")[0]).join("; ") : "无越界");
  check("F04", "F", "跨江桥引道概化误差属已知折衷（28–60 单位）", "known",
    (bridgeApprox.length ? "跨江引道: " + bridgeApprox.join("; ") : "无跨江引道水段") +
    (legacyBridgeApprox.length ? "；另有桥旁断头（属 F03/F05 缺陷）: " + legacyBridgeApprox.join("; ") : ""));
  // F05 道路末端在水中的清单（用于缺陷跟踪）
  const wetEnds = D.ROADS.filter(r => {
    const last = r.pts[r.pts.length - 1];
    return M.isWater(last[0], last[1]);
  }).map(r => `${r.name}(${r.id}) 末端(${num(r.pts[r.pts.length - 1][0])},${num(r.pts[r.pts.length - 1][1])})`);
  check("F05", "F", "道路末端不落在水面（视觉上不会被河面裁掉一截）", wetEnds.length === 0,
    wetEnds.length ? wetEnds.join("; ") : "全部末端在岸上");

  // =========================================================
  section("G. 地铁线网与换乘拓扑");
  const geoStopIds = new Set(GEO_TRANSIT.STOPS.map(s => s.id));
  const dataStopIds = new Set(D.TRANSIT_STOPS.map(s => s.id));
  const excluded = GEO_TRANSIT.STOPS.filter(s => !dataStopIds.has(s.id));
  const excludedOk = excluded.length === 2 && excluded.every(s => {
    const p = GEO.project(s.lat, s.lng);
    return p.x < 0 || p.x > W || p.y < 0 || p.y > H;
  });
  check("G01", "G", "GEO_TRANSIT 101 站 → 数据层 99 站，框外 2 站被正确截断",
    GEO_TRANSIT.STOPS.length === 101 && D.TRANSIT_STOPS.length === 99 && excludedOk,
    `excluded=${excluded.map(s => s.id + "(" + s.name + ")").join(", ")}`);
  const missingInFrame = GEO_TRANSIT.STOPS.filter(s => {
    const p = GEO.project(s.lat, s.lng);
    const inFrame = p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H;
    return inFrame && !dataStopIds.has(s.id);
  });
  check("G02", "G", "框内 GEO_TRANSIT 站点全部进入 TRANSIT_STOPS", missingInFrame.length === 0,
    missingInFrame.map(s => s.id).join(", "));
  let stopProjMax = 0, stopProjWorst = "";
  D.TRANSIT_STOPS.forEach(s => {
    const g = GEO_TRANSIT.STOPS.find(x => x.id === s.id);
    if (!g) return;
    const p = GEO.project(g.lat, g.lng);
    const e = dist(p.x, p.y, s.x, s.y);
    if (e > stopProjMax) { stopProjMax = e; stopProjWorst = s.id; }
  });
  check("G03", "G", "99 站世界坐标全部由 GEO.project 生成（误差 <0.3）", stopProjMax < 0.3,
    `maxErr=${stopProjMax.toFixed(3)} @${stopProjWorst}`);

  const metroLines = D.TRANSIT_LINES.filter(l => l.mode === "metro");
  const busLines = D.TRANSIT_LINES.filter(l => l.mode === "bus");
  const lineStopOk = D.TRANSIT_LINES.every(l => l.stops.every(id => dataStopIds.has(id)));
  const stopLineOk = D.TRANSIT_STOPS.every(s => D.TRANSIT_LINES.some(l => l.stops.includes(s.id)));
  check("G04", "G", "13 条线（10 地铁 + 3 公交）、99 站每站至少属一线、线内站 id 均存在",
    D.TRANSIT_LINES.length === 13 && metroLines.length === 10 && busLines.length === 3 && lineStopOk && stopLineOk,
    `lines=${D.TRANSIT_LINES.length} metro=${metroLines.length} bus=${busLines.length} 线内站id有效=${lineStopOk} 每站有线=${stopLineOk}`);

  const transferPairs = {
    gongyuanqian: ["metro1", "metro2"], tiyuxilu: ["metro1", "metro3"], yangji: ["metro1", "metro5"],
    huangsha: ["metro1", "metro6"], haizhu: ["metro2", "metro6"], dongshankou: ["metro1", "metro6"],
    quzhuang: ["metro5", "metro6"], zhujiang: ["metro3", "metro5"], cantontower: ["metro3", "apm"],
    kecun: ["metro3", "metro8"], changgang: ["metro2", "metro8"], wanshengwei: ["metro4", "metro8"],
    yantang: ["metro3n", "metro6"], tanwei: ["metro5", "metro6"], chebeinan: ["metro4", "metro5"],
    shayuan: ["metro8", "guangfo"], xilang: ["metro1", "guangfo"], gzstation: ["metro2", "metro5"]
  };
  const transferBad = [];
  for (const [sid, want] of Object.entries(transferPairs)) {
    const stop = D.TRANSIT_STOPS.find(s => s.id === sid);
    if (!stop) { transferBad.push(`${sid} 不存在`); continue; }
    const have = D.TRANSIT_LINES.filter(l => l.stops.includes(sid)).map(l => l.id);
    const ok = want.every(w => have.includes(w));
    if (!ok) transferBad.push(`${stop.name}(${sid}) 期望[${want.join("/")}] 实际[${have.join("/")}]`);
  }
  check("G05", "G", "18 组换乘站拓扑与规格一致", transferBad.length === 0,
    transferBad.length ? transferBad.join("; ") : Object.keys(transferPairs).length + " 组全部通过");

  const officialColors = {
    metro1: "#F3D03E", metro2: "#00629B", metro3: "#ECA154", metro3n: "#ECA154",
    metro4: "#00843D", metro5: "#C5003E", metro6: "#80225F", metro8: "#008A96",
    guangfo: "#C4D600", apm: "#00BDE2"
  };
  const colorBad = Object.entries(officialColors)
    .filter(([id, c]) => (D.TRANSIT_LINES.find(l => l.id === id) || {}).color !== c)
    .map(([id, c]) => `${id} 期望${c} 实际${(D.TRANSIT_LINES.find(l => l.id === id) || {}).color}`);
  check("G06", "G", "10 条地铁线颜色为广州地铁官方色", colorBad.length === 0, colorBad.join("; ") || "全部一致");

  // G07 线内相邻站间距提示（只警告，不作失败）
  const gapWarn = [];
  D.TRANSIT_LINES.forEach(l => {
    for (let i = 1; i < l.stops.length; i++) {
      const a = D.TRANSIT_STOPS.find(s => s.id === l.stops[i - 1]);
      const b = D.TRANSIT_STOPS.find(s => s.id === l.stops[i]);
      if (!a || !b) continue;
      const d = dist(a.x, a.y, b.x, b.y);
      if (d > 500) gapWarn.push(`${l.short} ${a.name}→${b.name} ${num(d)}`);
    }
  });
  check("G07", "G", "线内站间距无异常断档（>500 单位仅提示）", "known",
    gapWarn.length ? "提示: " + gapWarn.join("; ") : "无 >500 单位断档");

  // =========================================================
  section("H. POI 锚定真实地标");
  const poiById = {};
  D.POIS.forEach(p => { poiById[p.id] = p; });
  check("H01", "H", "POIS 136 个且 id 唯一", D.POIS.length === 136 && new Set(D.POIS.map(p => p.id)).size === 136,
    `count=${D.POIS.length}`);
  const anchors = [
    ["teahouse", "shangxiajiu", 40, "陶陶居在上下九"],
    ["chenyi", "shipai", 80, "陈姨家在石牌村"],
    ["home", "shipai", 80, "住处锚定石牌村"],
    ["delivery_station", "shipai", 100, "跑腿站锚定石牌村"],
    ["expo_booth", "pazhou", 80, "会展翻译锚定琶洲"],
    ["tower_photographer", "canton-tower", 80, "摄影师锚定广州塔"],
    ["board_shipai", "shipai", 60, "石牌村招工栏"],
    ["final_stall", "beijing-road", 120, "文明路档口锚定老城"]
  ];
  const anchorBad = [];
  for (const [poiId, lmId, maxD, label] of anchors) {
    const p = poiById[poiId];
    const l = LM[lmId];
    if (!p || !l) { anchorBad.push(`${label}: 缺数据`); continue; }
    const d = dist(p.x, p.y, l.x, l.y);
    if (d > maxD) anchorBad.push(`${label} 偏差 ${num(d)}>${maxD}`);
  }
  check("H02", "H", "POIS 手工点位锚定真实地标（8 项 ≤ 阈值）", anchorBad.length === 0,
    anchorBad.length ? anchorBad.join("; ") : "8 项全部锚定");
  // 坦尾=大坦沙岛（未建模，已知折衷）；如意坊=白鹅潭西端宽水域（geo-water 标注 ±150m UNVERIFIED）
  const wetKnown = new Set(["tanwei", "ruyifang"]);
  const poiWet = D.POIS.filter(p => M.isWater(p.x, p.y) && !(p.id.startsWith("transit_") && wetKnown.has(p.id.slice(8))))
    .map(p => `${p.id}(${num(p.x)},${num(p.y)})`);
  check("H03", "H", "POI 不落在水面（transit_坦尾/如意坊属已知折衷）", poiWet.length === 0,
    poiWet.length ? poiWet.join(", ") : "全部在岸上或属已知折衷");
  const stopWet = D.TRANSIT_STOPS.filter(s => M.isWater(s.x, s.y)).map(s => `${s.id}(${s.name})`);
  const stopWetKnown = new Set(["tanwei", "ruyifang"]);
  const stopWetBad = D.TRANSIT_STOPS.filter(s => M.isWater(s.x, s.y) && !stopWetKnown.has(s.id)).map(s => s.id);
  check("H04", "H", "地铁/公交站不落在水面（坦尾/如意坊属已知折衷）", stopWetBad.length === 0,
    stopWet.length ? "水上站: " + stopWet.join(", ") + (stopWetBad.length ? "；其中非已知折衷: " + stopWetBad.join(", ") : "（均为已知折衷：大坦沙未建模 / 白鹅潭西端宽水域精度 ±150m）") : "全部在岸上");

  // 城区标签也不该浮在水面（只影响文字标签观感）
  const districtWet = D.DISTRICTS.filter(d => M.isWater(d.x, d.y)).map(d => `${d.name}(${num(d.x)},${num(d.y)})`);
  check("H05", "H", "6 个城区标签不浮在水面", districtWet.length === 0,
    districtWet.length ? districtWet.join(", ") : "全部在岸上");

  // =========================================================
  // 汇总
  // =========================================================
  const counts = { PASS: 0, FAIL: 0, WARN: 0, KNOWN: 0 };
  checks.forEach(c => { counts[c.status] = (counts[c.status] || 0) + 1; });
  const itemMap = {
    "1a 位置真实性-纪念堂/石牌村": ["A03", "A04", "A05", "A06"],
    "1b 珠江岸线归属": ["B01", "B02-zhongshan-hall", "B02-beijing-road", "B02-shangxiajiu"],
    "1c 画布边界": ["C01", "C02", "C03", "C04", "C05", "C06", "C07", "C08", "C09"],
    "1d 道路不压主河道": ["F01", "F02", "F03", "F05"],
    "1e 跨江桥": ["E01", "E02", "E03"],
    "1f 线网与换乘": ["G01", "G02", "G03", "G04", "G05", "G06"],
    "附加 地标不落水": ["A09"],
    "附加 POI/站点不落水": ["H03", "H04", "H05"]
  };
  const itemSummary = Object.entries(itemMap).map(([name, ids]) => {
    const list = checks.filter(c => ids.includes(c.id));
    const fail = list.filter(c => c.status === "FAIL");
    return { item: name, status: fail.length ? "FAIL" : "PASS", failed: fail.map(c => c.id + " " + c.desc) };
  });
  const report = {
    generatedAt: new Date().toISOString(),
    root: ROOT,
    counts,
    items: itemSummary,
    sections,
    checks
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2), "utf8");

  // 终端输出
  console.log("=".repeat(78));
  console.log("数据层验证（task-16 清单 1）  " + new Date().toISOString());
  console.log("=".repeat(78));
  for (const s of sections) {
    console.log("\n## " + s);
    checks.filter(c => c.group === s.split(".")[0]).forEach(c => {
      const tag = c.status === "PASS" ? "PASS" : c.status;
      console.log(`  [${tag}] ${c.id} ${c.desc}`);
      if (c.status !== "PASS" && c.detail) console.log(`         ${c.detail}`);
    });
  }
  console.log("\n" + "-".repeat(78));
  console.log("验收项汇总：");
  itemSummary.forEach(i => console.log(`  ${i.status === "PASS" ? "PASS" : "FAIL"}  ${i.item}${i.failed.length ? " ← " + i.failed.join("；") : ""}`));
  console.log(`\n总计：PASS ${counts.PASS} / FAIL ${counts.FAIL} / WARN ${counts.WARN} / KNOWN ${counts.KNOWN}`);
  console.log(`明细已写入 ${OUT_JSON}`);
  process.exitCode = counts.FAIL > 0 ? 1 : 0;
}

try {
  main();
} catch (err) {
  console.error("[verify-data] 运行失败:", err && err.stack || err);
  process.exitCode = 2;
}
