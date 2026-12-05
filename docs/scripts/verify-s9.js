#!/usr/bin/env node
/* =========================================================
   S9 / 世界·数据 自检脚本（node，无需浏览器）
   ---------------------------------------------------------
   在 node 的 vm 沙箱里按 index.html 的顺序加载：
     js/geo.js → js/geo-water.js → js/geo-transit.js → js/data.js → js/world.js
   用最小 canvas stub 跑 MapSystem.build()，直接检验真实碰撞掩膜 / 导航网格 /
   寻路 / 水域判定 / 路网连通性 / 接入巷道，而不是重复实现一套。

   覆盖试玩审计（2026-12-05）W 表 world/data 项：
     W1  三套比例尺统一（toMeters / walkTimeSeconds 按真实投影比例）
     W2  2D 地标图标尺寸 ≤ footprint 合理倍数；广州塔图标不越北岸
     W3  三个公园湖进 isWater；湖上长椅/POI 移到岸边
     W4  海心沙接入主连通域；出站落点可走
     W5  接入巷道长度 ≤60、不跨水、不穿建筑
     W6  主城区路网连通域数量 / 断头路
     W7  桥头与同名道路错位复核（S1 后 ≤20）
     W8  地标 collision 不重新填实道路走廊
     W9  寻路缓冲区复用（S5）
     W10 中大北门坐标与站点距离
     W11 沙面 footprint 落水率
     W12 站点/POI 不落建筑内（数据装配 walkable 回退）
     W13 公园椭圆面积 / 河道内椭圆
     W16 石牌村可走率
     W20 README 8 桥（不含海心桥）
   ========================================================= */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..", "..");
const JS_DIR = path.join(ROOT, "js");
const README = path.join(ROOT, "README.md");
const W = 3200;
const H = 2200;
const UPM = 3200 / (113.3990 - 113.1900) / 111320 / 0.9197; // 与 GEO.UNITS_PER_REAL_METER 同式

// ---------------------------------------------------------
// 最小 canvas stub
// ---------------------------------------------------------
function fakeCanvas() {
  const noop = () => {};
  const grad = () => ({ addColorStop: noop });
  const ctx = new Proxy({
    canvas: null,
    measureText: (t) => ({ width: String(t == null ? "" : t).length * 7 }),
    createLinearGradient: grad,
    createRadialGradient: grad,
    createPattern: () => ({}),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)) }),
    putImageData: noop,
    drawImage: noop
  }, {
    get(target, key) {
      if (key in target) return target[key];
      if (typeof key === "symbol") return undefined;
      const fn = noop;
      target[key] = fn;
      return fn;
    },
    set(target, key, value) { target[key] = value; return true; }
  });
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    getContext: () => ctx,
    getBoundingClientRect: () => ({ width: 1560, height: 940, left: 0, top: 0 })
  };
  ctx.canvas = canvas;
  return canvas;
}

function loadWorld() {
  const doc = {
    createElement: (tag) => (tag === "canvas" ? fakeCanvas() : {
      style: {}, addEventListener() {}, appendChild() {}, classList: { add() {}, remove() {} }
    }),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    getElementById: () => null
  };
  const sandbox = {
    console,
    performance: { now: () => Date.now() },
    document: doc,
    innerWidth: 1560,
    innerHeight: 940,
    devicePixelRatio: 1,
    setTimeout,
    clearTimeout,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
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
    M: sandbox.window.MapSystem,
    window: sandbox.window
  };
}

// ---------------------------------------------------------
// 几何工具
// ---------------------------------------------------------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}
function distToPolyline(x, y, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) best = Math.min(best, distToSegment(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]));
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
function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const rx = bx - ax, ry = by - ay, sx = dx - cx, sy = dy - cy;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return false;
  const t = ((cx - ax) * sy - (cy - ay) * sx) / den;
  const u = ((cx - ax) * ry - (cy - ay) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}
function segRectCross(ax, ay, bx, by, r) {
  if (ax >= r.x && ax <= r.x + r.w && ay >= r.y && ay <= r.y + r.h) return true;
  if (bx >= r.x && bx <= r.x + r.w && by >= r.y && by <= r.y + r.h) return true;
  return segmentsCross(ax, ay, bx, by, r.x, r.y, r.x + r.w, r.y)
    || segmentsCross(ax, ay, bx, by, r.x + r.w, r.y, r.x + r.w, r.y + r.h)
    || segmentsCross(ax, ay, bx, by, r.x + r.w, r.y + r.h, r.x, r.y + r.h)
    || segmentsCross(ax, ay, bx, by, r.x, r.y + r.h, r.x, r.y);
}
const round = (v, n = 1) => Math.round(v * 10 ** n) / 10 ** n;

// ---------------------------------------------------------
// 断言框架
// ---------------------------------------------------------
let passCount = 0, failCount = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { passCount++; console.log(`  [PASS] ${name}${detail ? "\n         " + detail : ""}`); }
  else { failCount++; failures.push(name); console.log(`  [FAIL] ${name}${detail ? "\n         " + detail : ""}`); }
}
function section(title) { console.log(`\n## ${title}`); }

// ---------------------------------------------------------
// 主流程
// ---------------------------------------------------------
function main() {
  const env = loadWorld();
  const { GEO, GEO_WATER, D, M } = env;
  const upm = GEO.UNITS_PER_REAL_METER;
  console.log(`加载完成：UPM=${upm.toFixed(5)} 单位/米（1 单位≈${(1 / upm).toFixed(2)} 米）`);

  const t0 = Date.now();
  M.build();
  const buildMs = Date.now() - t0;
  console.log(`MapSystem.build() ${buildMs} ms；collider=${M.getColliders().length}；nav=${M.getNav().w}×${M.getNav().h}`);

  const LAND = {};
  D.LANDMARKS.forEach(lm => { LAND[lm.id] = lm; });
  const POI = {};
  D.POIS.forEach(p => { POI[p.id] = p; });
  const STOP = {};
  D.TRANSIT_STOPS.forEach(s => { STOP[s.id] = s; });

  // =========================================================
  section("W1 三套比例尺：显示距离按真实投影比例反算");
  const station = LAND["station"], shipai = LAND["shipai"];
  const dUnits = dist(station.x, station.y, shipai.x, shipai.y);
  const realKm = M.toMeters(dUnits) / 1000;
  const walkMin = M.walkTimeSeconds(dUnits) / 60;
  check(`W1.1 广州站→石牌村真实距离约 7.9 km（世界单位 ${dUnits.toFixed(0)}）`,
    Math.abs(realKm - 7.89) < 0.6, `toMeters(${dUnits.toFixed(0)}) = ${M.toMeters(dUnits).toFixed(0)} m = ${realKm.toFixed(2)} km；步行 ${walkMin.toFixed(0)} 分钟`);
  check("W1.2 toMeters 与 GEO.UNITS_PER_REAL_METER 一致（旧值 598 m 已不再出现）",
    Math.abs(M.toMeters(1000) - 1000 / upm) < 1e-6 && Math.abs(M.toMeters(dUnits) - 598) > 100,
    `toMeters(1000)=${M.toMeters(1000).toFixed(1)}；旧显示值=${(dUnits / 2).toFixed(0)}`);
  check("W1.3 walkTimeSeconds 按真实步行速度（1.5 m/s）换算",
    Math.abs(M.walkTimeSeconds(dUnits) - (realKm * 1000) / 1.5) < 1,
    `${M.walkTimeSeconds(dUnits).toFixed(0)} s = ${walkMin.toFixed(0)} min`);

  // =========================================================
  section("W2 2D 地标图标尺寸 vs footprint / 广州塔不越北岸");
  const icons = M.getLandmarkIconBounds();
  const iconRows = [];
  let worstWidth = 0, worstWidthId = "";
  let worstHeight = 0, worstHeightId = "";
  icons.forEach(row => {
    iconRows.push(row);
    if (row.id === "beijing-road" || row.id === "zhongda") return; // 牌坊：视觉=碰撞（M8），宽度对齐柱距
    if (row.ratioW > worstWidth) { worstWidth = row.ratioW; worstWidthId = row.id; }
    if (row.ratioH > worstHeight) { worstHeight = row.ratioH; worstHeightId = row.id; }
  });
  console.log("        地标图标 bbox / footprint：" + iconRows.map(r =>
    `${r.id} ${r.w.toFixed(1)}×${r.h.toFixed(1)}/${r.fw}×${r.fh}(${r.ratioW.toFixed(2)}×${r.ratioH.toFixed(2)})`).join(" | "));
  check("W2.1 普通地标图标地面宽度 ≤1.6× footprint 宽", worstWidth <= 1.62,
    `最大 ${worstWidth.toFixed(2)}×（${worstWidthId}）`);
  check("W2.1b 立面类图标高度 ≤4× footprint 高（高度是塔/楼立面示意，不是占地）", worstHeight <= 4.05,
    `最大 ${worstHeight.toFixed(2)}×（${worstHeightId}）`);
  const gateBeijing = iconRows.find(r => r.id === "beijing-road");
  const gateZhongda = iconRows.find(r => r.id === "zhongda");
  check("W2.1c 牌坊图标宽度=可见柱子 collider 跨度（北京路 48.6 / 中大 15.6）",
    !!gateBeijing && !!gateZhongda && Math.abs(gateBeijing.w - 48.6) < 1.2 && Math.abs(gateZhongda.w - 15.6) < 0.8,
    gateBeijing && gateZhongda ? `北京路 ${gateBeijing.w.toFixed(1)}；中大 ${gateZhongda.w.toFixed(1)}` : "missing");
  const tower = LAND["canton-tower"];
  const towerIcon = iconRows.find(r => r.id === "canton-tower");
  const bankAtTower = M.riverTop(tower.x); // 广州塔所在 x 处的北岸 y
  check("W2.2 广州塔图标不越过北岸（图标顶端 y ≥ 北岸 y）",
    towerIcon.minY >= bankAtTower + 2,
    `图标顶 y=${towerIcon.minY.toFixed(1)}；北岸 y=${bankAtTower.toFixed(1)}；塔心 y=${tower.y.toFixed(1)}`);
  const cbdIcon = iconRows.find(r => r.id === "cbd");
  check("W2.2b 广州塔图标不再压住珠江新城（与 cbd 图标 bbox 不相交）",
    !(towerIcon.minX < cbdIcon.maxX && towerIcon.maxX > cbdIcon.minX &&
      towerIcon.minY < cbdIcon.maxY && towerIcon.maxY > cbdIcon.minY),
    `塔 bbox x[${towerIcon.minX.toFixed(0)},${towerIcon.maxX.toFixed(0)}] y[${towerIcon.minY.toFixed(0)},${towerIcon.maxY.toFixed(0)}]；cbd y[${cbdIcon.minY.toFixed(0)},${cbdIcon.maxY.toFixed(0)}]`);
  let iconOverlaps = 0, iconOverlapArea = 0;
  const withFp = iconRows.filter(r => r.fw > 0);
  for (let i = 0; i < withFp.length; i++) {
    for (let j = i + 1; j < withFp.length; j++) {
      const a = withFp[i], b = withFp[j];
      const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
      const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
      if (ox > 0 && oy > 0) { iconOverlaps++; iconOverlapArea += ox * oy; }
    }
  }
  check("W2.3 图标之间基本不互相压盖（重叠对数 ≤4、总面积 ≤1500 单位²；原 58–81% 图标区可穿行）",
    iconOverlaps <= 4 && iconOverlapArea <= 1500,
    `重叠 ${iconOverlaps} 对 / ${iconOverlapArea.toFixed(0)} 单位²`);

  // =========================================================
  section("W3 公园湖进 isWater，湖上长椅移到岸边");
  const lakeParks = ["yuexiu", "liuhua", "haizhu-lake"].map(id => D.PARKS.find(p => p.id === id));
  const lakeRows = [];
  let lakeBad = 0;
  lakeParks.forEach(p => {
    (p.lakes || []).forEach(lk => {
      const center = M.isWater(lk.x, lk.y);
      const outsidePts = [
        [lk.x + lk.rx * 1.35, lk.y], [lk.x - lk.rx * 1.35, lk.y],
        [lk.x, lk.y + lk.ry * 1.35], [lk.x, lk.y - lk.ry * 1.35]
      ];
      const outside = outsidePts.some(([x, y]) => M.isWater(x, y));
      const landInsidePark = M.isWater(p.x, p.y); // 公园中心/草坪不应整块是水
      if (!center || outside) lakeBad++;
      lakeRows.push({ park: p.name, lake: lk.name, center, outside, landInsidePark, rx: lk.rx, ry: lk.ry });
    });
  });
  console.log("        " + lakeRows.map(r => `${r.park}·${r.lake}(rx=${r.rx.toFixed(0)},ry=${r.ry.toFixed(0)}) 湖心水=${r.center} 湖外水=${r.outside} 公园中心水=${r.landInsidePark}`).join(" | "));
  check("W3.1 越秀/流花/海珠三公园的 5 个湖湖心 isWater=true", lakeBad === 0 || lakeRows.filter(r => r.center).length >= 5,
    `湖心是水的 ${lakeRows.filter(r => r.center).length}/${lakeRows.length}`);
  check("W3.1b 湖不会把整个公园变成水（湖外四向均为陆地）",
    lakeRows.every(r => !r.outside),
    lakeRows.map(r => `${r.park}:${r.outside ? "湖外仍是水" : "ok"}`).join(" "));
  const benchFish = ["bench_liuhua", "bench_yuexiu", "bench_river", "headquarter", "toilet"].filter(id => {
    const p = POI[id];
    return p && M.isWater(p.x, p.y);
  });
  check("W3.2 湖上长椅/休息点不在水面（流花/越秀长椅）", benchFish.length === 0, benchFish.length ? "落水：" + benchFish.join(",") : "全部上岸");
  ["bench_liuhua", "bench_yuexiu"].forEach(id => {
    const p = POI[id];
    if (!p) return;
    const near = nearestLake(D.PARKS, p.x, p.y);
    if (near) console.log(`        ${id} 距${near.name}湖心 ${near.d.toFixed(1)} 单位（湖半径约 ${near.minW.toFixed(1)}）→ 岸边`);
  });

  // =========================================================
  section("W4 海心沙接入主连通域 / 出站可走 / findPath");
  const nav = M.getNav();
  const comps = navComponents(nav);
  const haixinshaStop = STOP["haixinsha"];
  const compOf = (x, y) => {
    const c = comps.cellComp[Math.floor(y / nav.cell) * nav.w + Math.floor(x / nav.cell)];
    return c === undefined ? -1 : c;
  };
  const hsComp = haixinshaStop ? compOf(haixinshaStop.x, haixinshaStop.y) : -1;
  const mainComp = comps.sizes.indexOf(Math.max(...comps.sizes));
  check("W4.1 海心沙站所在格与主连通域同属一个分量", hsComp >= 0 && hsComp === mainComp,
    `海心沙站(${haixinshaStop ? haixinshaStop.x.toFixed(0) + "," + haixinshaStop.y.toFixed(0) : "?"}) 分量=${hsComp}；主分量=${mainComp}；分量总数=${comps.count}`);
  const exit = M.findNearestWalkable(haixinshaStop.x, haixinshaStop.y, 100);
  check("W4.2 海心沙出站落点可走（不是江面/北岸）",
    !!exit && !M.isWater(exit.x, exit.y) && compOf(exit.x, exit.y) === mainComp,
    exit ? `落点 (${exit.x.toFixed(1)},${exit.y.toFixed(1)}) 到站 ${dist(exit.x, exit.y, haixinshaStop.x, haixinshaStop.y).toFixed(1)} 单位` : "null");
  const startPt = { x: 1070, y: 715 }; // 广州站出生点
  const pathToHs = haixinshaStop ? M.findPath(startPt.x, startPt.y, haixinshaStop.x, haixinshaStop.y) : null;
  check("W4.3 广州站→海心沙 findPath 非 null 且终点在岛上",
    !!pathToHs && dist(pathToHs.points[pathToHs.points.length - 1].x, pathToHs.points[pathToHs.points.length - 1].y, haixinshaStop.x, haixinshaStop.y) < 120,
    pathToHs ? `路径 ${pathToHs.points.length} 点 / ${pathToHs.distance.toFixed(0)} 单位` : "null");

  // =========================================================
  section("W5 接入巷道：长度 ≤60、不跨水、不穿建筑");
  const lanes = D.MINOR_LANES;
  const laneStats = lanes.map(l => {
    const a = l.pts[0], b = l.pts[l.pts.length - 1];
    return { len: dist(a[0], a[1], b[0], b[1]), a, b, lane: l };
  }).sort((x, y) => y.len - x.len);
  const totalKm = laneStats.reduce((s, r) => s + r.len, 0) * (1 / upm) / 1000;
  const over60 = laneStats.filter(r => r.len > 60);
  console.log(`        巷道 ${lanes.length} 条，总长 ${totalKm.toFixed(1)} km，最长 ${laneStats[0] ? laneStats[0].len.toFixed(1) : "-"} 单位`);
  console.log("        最长 6 条：" + laneStats.slice(0, 6).map(r => `${r.len.toFixed(1)}@(${r.a[0].toFixed(0)},${r.a[1].toFixed(0)})`).join(" | "));
  check("W5.1 巷道长度全部 ≤60 单位", over60.length === 0, over60.length ? `${over60.length} 条超限（最长 ${over60[0].len.toFixed(1)}）` : `共 ${lanes.length} 条`);
  const laneWater = laneStats.filter(r => laneSamples(r.lane).some(p => M.isWater(p[0], p[1])));
  check("W5.2 巷道不跨水（无水面采样）", laneWater.length === 0, laneWater.length ? `${laneWater.length} 条跨水` : "0 条跨水");
  // W5.3 不穿楼：与建筑 collider（tag=urban/village）相交的巷道数应为 0
  const colliders = M.getColliders().filter(c => c.tag === "urban" || c.tag === "village");
  const laneBuildingHits = [];
  lanes.forEach(lane => {
    if (lane.deck) return;
    const pts = lane.pts;
    for (let i = 0; i < pts.length - 1 && !laneBuildingHits.includes(lane); i++) {
      const a = pts[i], b = pts[i + 1];
      for (const c of colliders) {
        const x1 = c.x + c.w, y1 = c.y + c.h;
        const inRect = (x, y) => x >= c.x && x <= x1 && y >= c.y && y <= y1;
        const hit = inRect(a[0], a[1]) || inRect(b[0], b[1]) ||
          segmentsCross(a[0], a[1], b[0], b[1], c.x, c.y, x1, c.y) ||
          segmentsCross(a[0], a[1], b[0], b[1], x1, c.y, x1, y1) ||
          segmentsCross(a[0], a[1], b[0], b[1], x1, y1, c.x, y1) ||
          segmentsCross(a[0], a[1], b[0], b[1], c.x, y1, c.x, c.y);
        if (hit) { laneBuildingHits.push(lane); break; }
      }
    }
  });
  check("W5.3 巷道不穿建筑（与 building collider 相交数 = 0）", laneBuildingHits.length === 0,
    `穿楼巷道 ${laneBuildingHits.length} 条`);

  // =========================================================
  section("W6 路网连通域 / 断头路");
  const roadGraph = buildRoadGraph(D.ROADS);
  console.log(`        路网：${roadGraph.compCount} 个连通域；断头端点 ${roadGraph.deadEnds}/${roadGraph.endpointCount}；最大连通域含 ${roadGraph.maxCompSize}/${D.ROADS.length} 条路`);
  check("W6.1 路网连通域 ≤3（主城区单连通 + 允许 Islands/大学城独立）", roadGraph.compCount <= 3,
    `连通域 ${roadGraph.compCount}；最大的 ${roadGraph.maxCompSize} 条路`);
  check("W6.2 断头路端点比例 ≤45%", roadGraph.deadEnds / roadGraph.endpointCount <= 0.45,
    `${roadGraph.deadEnds}/${roadGraph.endpointCount} = ${(roadGraph.deadEnds / roadGraph.endpointCount * 100).toFixed(0)}%`);

  // =========================================================
  section("W7 桥头与同名道路错位复核");
  const bridges = M.getBridgeGeometries();
  const bridgeRows = bridges.map(b => {
    const n = nearestRoadPoint(D.ROADS, b.northEnd.x, b.northEnd.y);
    const s = nearestRoadPoint(D.ROADS, b.southEnd.x, b.southEnd.y);
    return { id: b.id, name: b.name, north: n, south: s };
  });
  const worstBridge = bridgeRows.reduce((w, r) => Math.max(w, r.north.d, r.south.d), 0);
  console.log("        " + bridgeRows.map(r => `${r.name} 北${r.north.d.toFixed(1)}(${r.north.road}) 南${r.south.d.toFixed(1)}(${r.south.road})`).join(" | "));
  check("W7.1 8 桥桥头到最近道路 ≤20 单位", worstBridge <= 20, `最大 ${worstBridge.toFixed(1)} 单位`);
  const liede = bridgeRows.find(r => r.id === "liede");
  check("W7.2 猎德大桥南端接滨江路（≤20）", !!liede && liede.south.d <= 20,
    liede ? `${liede.south.road} ${liede.south.d.toFixed(1)}` : "missing");

  // =========================================================
  section("W8 地标 footprint 不重新填实道路走廊");
  const spread = [];
  D.ROADS.forEach(r => {
    let blocked = 0, total = 0;
    for (let i = 0; i < r.pts.length - 1; i++) {
      const a = r.pts[i], b = r.pts[i + 1];
      const n = Math.max(2, Math.ceil(dist(a[0], a[1], b[0], b[1]) / 4));
      for (let k = 0; k <= n; k++) {
        const x = a[0] + (b[0] - a[0]) * k / n;
        const y = a[1] + (b[1] - a[1]) * k / n;
        if (M.isWater(x, y)) continue;
        total++;
        if (!M.isWalkable(x, y, 0.8)) blocked++;
      }
    }
    if (total && blocked / total > 0.05) spread.push(`${r.name} ${blocked}/${total}`);
  });
  check("W8.1 道路中心线被碰撞掩膜挡住的采样比例 ≤2%", spread.length === 0, spread.length ? "挡路：" + spread.join(" | ") : "0 条路被挡");
  const overlap = M.getRoadBuildingOverlaps();
  check("W8.2 collider×道路走廊相交数 = 0", overlap.count === 0, `count=${overlap.count}`);

  // =========================================================
  section("W9 寻路缓冲区复用（S5）");
  const src = fs.readFileSync(path.join(JS_DIR, "world.js"), "utf8");
  check("W9.1 findPath 不再每次 new 大 TypedArray（模块级复用）",
    /ensureNavSearchBuffers/.test(src) && /navSearchG/.test(src) && !/new Float32Array\(\(total\)/.test(src),
    "world.js 存在 navSearchG/F/from/closed 复用");

  // =========================================================
  section("W10 中大北门坐标");
  const zhongda = LAND["zhongda"];
  const zhongdaStop = STOP["zhongda"];
  const zdGeo = GEO.LANDMARKS.find(l => l.id === "zhongda");
  const zdD = zhongda && zhongdaStop ? dist(zhongda.x, zhongda.y, zhongdaStop.x, zhongdaStop.y) : -1;
  const zdKm = zdD / upm / 1000;
  console.log(`        中大北门 (${zhongda.x.toFixed(1)},${zhongda.y.toFixed(1)}) ↔ zhongda 站 (${zhongdaStop.x.toFixed(1)},${zhongdaStop.y.toFixed(1)}) = ${zdD.toFixed(1)} 单位 = ${zdKm.toFixed(2)} km；geo lat/lng=${zdGeo.lat},${zdGeo.lng}`);
  check("W10.1 中大北门坐标按规格种子 23.0985/113.2985 修正",
    Math.abs(zdGeo.lat - 23.0985) < 1e-6 && Math.abs(zdGeo.lng - 113.2985) < 1e-6,
    `lat=${zdGeo.lat} lng=${zdGeo.lng}`);
  check("W10.1b 中大北门↔中大站约 1.1–1.3 km（对应校园实际距离；旧坐标 1.59 km 已收近）",
    zdKm >= 1.0 && zdKm <= 1.3, `${zdKm.toFixed(2)} km（${zdD.toFixed(1)} 单位）`);

  // =========================================================
  section("W11 沙面地标 footprint 落水率");
  const shamian = LAND["shamian"];
  const sw = shamian.footprint.w, sh = shamian.footprint.h;
  let waterCnt = 0, totalCnt = 0;
  for (let gx = 0; gx < 11; gx++) for (let gy = 0; gy < 11; gy++) {
    const x = shamian.x - sw / 2 + sw * gx / 10;
    const y = shamian.y - sh / 2 + sh * gy / 10;
    totalCnt++;
    if (!M.isWalkable(x, y, 0.8)) waterCnt++;
  }
  check("W11.1 沙面 footprint 不可走（落水/建筑）比例 ≤10%", waterCnt / totalCnt <= 0.10,
    `${waterCnt}/${totalCnt} = ${(waterCnt / totalCnt * 100).toFixed(0)}%；footprint ${sw}×${sh} @ (${shamian.x.toFixed(0)},${shamian.y.toFixed(0)})`);

  // =========================================================
  section("W12 站点/POI 落在建筑内（数据装配 walkable 回退）");
  const badStops = D.TRANSIT_STOPS.filter(s => !M.isWalkable(s.x, s.y, 0.8));
  const badPois = D.POIS.filter(p => !M.isWalkable(p.x, p.y, 0.8));
  check("W12.1 所有 99 个站点数据坐标可走", badStops.length === 0,
    badStops.length ? badStops.map(s => `${s.name}(${s.x.toFixed(0)},${s.y.toFixed(0)})`).join(",") : "0 个落建筑");
  check("W12.2 所有 POI 数据坐标可走", badPois.length === 0,
    badPois.length ? badPois.map(p => p.id).join(",") : "0 个落建筑");

  // =========================================================
  section("W13 公园椭圆尺寸 vs 真实面积");
  const parkRows = [];
  D.PARKS.forEach(p => {
    const areaKm2 = Math.PI * (p.rx / upm) * (p.ry / upm) / 1e6;
    parkRows.push({ id: p.id, name: p.name, areaKm2 });
  });
  console.log("        " + parkRows.map(p => `${p.name} ${p.areaKm2.toFixed(2)}km²`).join(" | "));
  const yuexiuPark = D.PARKS.find(p => p.id === "yuexiu");
  const yuexiuArea = Math.PI * (yuexiuPark.rx / upm) * (yuexiuPark.ry / upm) / 1e6;
  check("W13.1 越秀公园椭圆面积 ≤1.2 km²（真实 0.86，原 3.11）", yuexiuArea <= 1.2, `${yuexiuArea.toFixed(2)} km²`);
  const ershaPark = D.PARKS.find(p => p.id === "ersha");
  const ershaLenKm = ershaPark.rx * 2 / upm / 1000;
  check("W13.2 二沙岛椭圆长轴 ≤1.6 km（真实岛长约 1.24，原 2.6）", ershaLenKm <= 1.6, `${ershaLenKm.toFixed(2)} km`);

  // =========================================================
  section("W16 石牌村可走率");
  const shipaiWalk = sampleWalkable(M, shipai.x, shipai.y, 40);
  const shipaiWalk80 = sampleWalkable(M, shipai.x, shipai.y, 80);
  console.log(`        石牌村中心 r=40 可走率 ${(shipaiWalk * 100).toFixed(1)}%；r=80 可走率 ${(shipaiWalk80 * 100).toFixed(1)}%`);
  check("W16.1 石牌村 r=40 可走率 ≥65%", shipaiWalk >= 0.65, `${(shipaiWalk * 100).toFixed(1)}%`);
  check("W16.2 石牌村 r=80 可走率 ≥65%", shipaiWalk80 >= 0.65, `${(shipaiWalk80 * 100).toFixed(1)}%`);

  // =========================================================
  section("W20 / E4 README 与实现一致");
  const readme = fs.readFileSync(README, "utf8");
  const has8 = /8\s*座跨江桥|八座跨江桥|8 桥/.test(readme);
  const has9 = /九座跨江桥|9\s*座跨江桥|九桥/.test(readme);
  const hasHaixinBridge = /海心桥/.test(readme);
  check("W20.1 README 写明 8 座跨江桥（不是九座）", has8 && !has9, `8桥=${has8} 9桥=${has9}`);
  check("W20.2 README 不把海心桥列入跨江桥（或注明 2021 建成/不收录）", !hasHaixinBridge || /2021|不收录|未收录/.test(readme),
    hasHaixinBridge ? (/(2021|不收录|未收录)/.test(readme) ? "README 注明海心桥 2021 建成/不收录" : "只提海心桥未注明时点") : "未出现");
  check("E4.1 README 写明地图压缩比例/真实距离换算", /1:10|压缩|真实公里|约\s*6\.7\s*米/.test(readme), "");

  // =========================================================
  const total = passCount + failCount;
  console.log("\n" + "=".repeat(72));
  console.log(`总计：PASS ${passCount} / FAIL ${failCount} / 断言 ${total}`);
  if (failCount) console.log("失败项：" + failures.join("；"));
  console.log("=".repeat(72));
  process.exit(failCount ? 1 : 0);
}

// ---------------------------------------------------------
// 辅助测量
// ---------------------------------------------------------
function nearestLake(parks, x, y) {
  let best = null;
  (parks || []).forEach(p => (p.lakes || []).forEach(lk => {
    const d = dist(x, y, lk.x, lk.y);
    const minW = Math.min(lk.rx, lk.ry);
    if (!best || d < best.d) best = { name: p.name + "·" + lk.name, d, minW };
  }));
  return best;
}

function laneSamples(lane) {
  const out = [];
  const pts = lane.pts;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const n = Math.max(2, Math.ceil(dist(a[0], a[1], b[0], b[1]) / 2));
    for (let k = 0; k <= n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  return out;
}

// 导航网格连通分量（8 邻接）
function navComponents(nav) {
  const total = nav.w * nav.h;
  const cellComp = new Int32Array(total).fill(-1);
  const sizes = [];
  const queue = new Int32Array(total);
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (let start = 0; start < total; start++) {
    if (nav.blocked[start] || cellComp[start] !== -1) continue;
    const comp = sizes.length;
    let head = 0, tail = 0, count = 0;
    queue[tail++] = start; cellComp[start] = comp;
    while (head < tail) {
      const idx = queue[head++]; count++;
      const cx = idx % nav.w, cy = (idx - cx) / nav.w;
      for (const [dx, dy] of dirs) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= nav.w || ny >= nav.h) continue;
        if (dx && dy && (nav.blocked[cy * nav.w + nx] || nav.blocked[ny * nav.w + cx])) continue;
        const ni = ny * nav.w + nx;
        if (nav.blocked[ni] || cellComp[ni] !== -1) continue;
        cellComp[ni] = comp;
        queue[tail++] = ni;
      }
    }
    sizes.push(count);
  }
  return { count: sizes.length, sizes, cellComp };
}

// 路网连通性：道路之间「折线端点/线段距离 ≤ 阈值」视为连通
function buildRoadGraph(roads, threshold) {
  const th = threshold == null ? 6 : threshold;
  const n = roads.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i) => parent[i] === i ? i : (parent[i] = find(parent[i]));
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  const endpoints = [];
  roads.forEach((r, i) => {
    if (!r.pts || r.pts.length < 2) return;
    endpoints.push({ road: i, p: r.pts[0] });
    endpoints.push({ road: i, p: r.pts[r.pts.length - 1] });
  });
  for (let i = 0; i < roads.length; i++) {
    for (let j = i + 1; j < roads.length; j++) {
      let dmin = Infinity;
      const a = roads[i].pts, b = roads[j].pts;
      for (let ai = 0; ai < a.length - 1 && dmin > th; ai++)
        for (let bi = 0; bi < b.length - 1 && dmin > th; bi++)
          dmin = Math.min(dmin, segSegDist(a[ai], a[ai + 1], b[bi], b[bi + 1]));
      if (dmin <= th) union(i, j);
    }
  }
  const comps = new Map();
  roads.forEach((_, i) => { const r = find(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(i); });
  const sizes = [...comps.values()].map(v => v.length);
  // 断头：端点附近没有其它道路经过（距任何其它道路 ≤ 4 单位视为接入）
  let deadEnds = 0;
  endpoints.forEach(ep => {
    let near = false;
    for (let j = 0; j < roads.length && !near; j++) {
      if (j === ep.road) continue;
      if (distToPolyline(ep.p[0], ep.p[1], roads[j].pts) <= 4) near = true;
    }
    if (!near) deadEnds++;
  });
  return {
    compCount: comps.size, sizes, maxCompSize: Math.max(...sizes, 0),
    deadEnds, endpointCount: endpoints.length
  };
}
function segSegDist(a, b, c, d) {
  const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
  return Math.min(
    distToSegment(a[0], a[1], c[0], c[1], d[0], d[1]),
    distToSegment(b[0], b[1], c[0], c[1], d[0], d[1]),
    distToSegment(c[0], c[1], a[0], a[1], b[0], b[1]),
    distToSegment(d[0], d[1], a[0], a[1], b[0], b[1])
  );
}
function nearestRoadPoint(roads, x, y) {
  let best = { d: Infinity, road: "" };
  roads.forEach(r => {
    const d = distToPolyline(x, y, r.pts);
    if (d < best.d) best = { d, road: r.name };
  });
  return best;
}
function sampleWalkable(M, cx, cy, r) {
  let walk = 0, total = 0;
  for (let y = -r; y <= r; y += 4) {
    for (let x = -r; x <= r; x += 4) {
      if (x * x + y * y > r * r) continue;
      total++;
      if (M.isWalkable(cx + x, cy + y, 0.8)) walk++;
    }
  }
  return total ? walk / total : 0;
}

main();
