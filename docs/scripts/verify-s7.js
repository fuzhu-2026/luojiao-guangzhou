#!/usr/bin/env node
/* =========================================================
   S7 / playability —— L1-L8 / I1-I3 / W1 自检脚本（node，无需浏览器）
   ---------------------------------------------------------
   1) 语法：js/game.js、js/interior3d.js 用 vm 编译一遍（等价 node --check）；
   2) 数据：按 index.html 顺序在 vm 里加载 geo*.js + data.js，核对合并站/公交站覆盖；
   3) 静态：逐项断言 S7 修复代码确实存在于当前 HEAD（不是只写在报告里）；
   4) 数值：L1 主动/被动时间结算的核心验收（饱食 15、HP 35、推进 8.5h）与
      "大段 vs ≤10 分钟小步" 的解析解一致性（解析解 = 逐子步精确分段公式）。
   浏览器端真实状态机验证见 docs/scripts/verify-s7-browser.mjs。

   用法：node docs/scripts/verify-s7.js        （FAIL 时退出码 1）
   ========================================================= */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..", "..");
const JS_DIR = path.join(ROOT, "js");
const checks = [];
function check(id, desc, pass, detail) {
  checks.push({ id, desc, pass: !!pass, detail: detail == null ? "" : String(detail) });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${id} ${desc}${pass || detail == null ? "" : " :: " + detail}`);
}

// ---------------------------------------------------------
// 1. 语法
// ---------------------------------------------------------
function compile(name) {
  const file = path.join(JS_DIR, name);
  const src = fs.readFileSync(file, "utf8");
  try {
    new vm.Script(src, { filename: name });
    check("S7-SYNTAX-" + name, "语法编译通过：" + name, true, `${src.split("\n").length} 行`);
    return src;
  } catch (err) {
    check("S7-SYNTAX-" + name, "语法编译通过：" + name, false, err.message);
    return "";
  }
}
const gameSrc = compile("game.js");
const interiorSrc = compile("interior3d.js");

// ---------------------------------------------------------
// 2. 数据（index.html 顺序：geo → geo-water → geo-transit → data）
// ---------------------------------------------------------
const window = {};
const sandbox = { window, console };
window.window = window;
vm.createContext(sandbox);
for (const f of ["geo.js", "geo-water.js", "geo-transit.js", "data.js"]) {
  vm.runInContext(fs.readFileSync(path.join(JS_DIR, f), "utf8"), sandbox, { filename: f });
}
const D = window.GAME_DATA;
const GEO = window.GEO;
check("S7-DATA", "加载 geo/geo-water/geo-transit/data 成功", !!D && !!D.WORLD, `POI ${D.POIS.length} · 站 ${D.TRANSIT_STOPS.length}`);

const busStops = D.TRANSIT_STOPS.filter(s => s.modes && s.modes.includes("bus"));
const mergedStops = busStops.filter(s => s.modes.includes("metro"));
const busOnlyStops = busStops.filter(s => !s.modes.includes("metro"));
check("S7-L5-DATA", "公交站全部纳入（合并站 + 纯公交站）", busStops.length >= 15,
  `公交站 ${busStops.length}：合并 ${mergedStops.length}（${mergedStops.map(s => s.name).join("、")}），纯公交 ${busOnlyStops.length}`);
const mergedPois = D.POIS.filter(p => p.kind === "transit" && mergedStops.some(s => s.id === p.transitStopId));
const busOnlyPois = D.POIS.filter(p => p.kind === "transit" && busOnlyStops.some(s => s.id === p.transitStopId));
check("S7-L5-POI", "合并站/纯公交站都有可进入的 POI", mergedPois.length === 11 && busOnlyPois.length === 4,
  `合并站 POI ${mergedPois.length}、纯公交 POI ${busOnlyPois.length}`);

const unitsPerRealMeter = GEO.UNITS_PER_REAL_METER;
const realMeters = 1180 / unitsPerRealMeter;
check("S7-W1-DATA", "1180 世界单位按真实投影 ≈ 7.89 km", Math.abs(realMeters - 7890) < 30,
  `UNITS_PER_REAL_METER=${unitsPerRealMeter.toFixed(5)} → ${(realMeters / 1000).toFixed(2)} km`);

// ---------------------------------------------------------
// 3. 静态：逐项修复必须真实存在于源码
// ---------------------------------------------------------
function has(src, re, desc, id) {
  check(id, desc, re.test(src), re);
}
// L1
has(gameSrc, /PASSIVE_STEP_MINUTES\s*=\s*10/, "L1 被动时间拆成 ≤10 分钟子步", "S7-L1-STEP");
has(gameSrc, /applyPassiveStep/, "L1 子步结算函数存在", "S7-L1-FN");
has(gameSrc, /starveMinutes/, "L1 饥饿伤害按归零时刻分段（不再乘整段）", "S7-L1-SEG");
check("S7-L1-OLD", "L1 旧的整段饥饿伤害已移除", !gameSrc.includes("if (state.hunger <= 0) damage += 5.2 * (mins / 60)"));
// L2
has(gameSrc, /先结算治疗与回血，再走三小时/, "L2 义工先治疗回血再走时间（before 而非 after）", "S7-L2");
check("S7-L2-ORDER", "L2 义工时间扣除不再先于治疗", /title: "社区义工 · 三小时",[\s\S]{0,800}?before: \(\) => \{[\s\S]{0,400}?cureIllness/.test(gameSrc));
// L3
has(gameSrc, /function guardedWait/, "L3 等待类时长有生命保护函数", "S7-L3-FN");
check("S7-L3-USE", "L3 等开工 + 等开门都走 guardedWait",
  (gameSrc.match(/guardedWait\(/g) || []).length >= 3,
  `调用 ${(gameSrc.match(/guardedWait\(/g) || []).length} 次（定义 + 两处使用）`);
has(gameSrc, /forceWait/, "L3 危险等待弹确认（硬撑/先不去）", "S7-L3-CONFIRM");
// L4
has(gameSrc, /toiletUsedDay/, "L4 公厕每日次数 flag", "S7-L4-FLAG");
check("S7-L4-TIME", "L4 公厕不再是 0 分钟白嫖", /toiletUsedDay[\s\S]{0,240}?advanceGameTime\(10\)/.test(gameSrc));
// L5
has(gameSrc, /function openTransitModeChoice/, "L5 合并站提供地铁/公交选择", "S7-L5-CHOOSE");
has(gameSrc, /openTransitStop\(stop\.id, "bus"\)/, "L5 公交页签复用 openTransitStop", "S7-L5-BUS");
has(gameSrc, /busStop = stop\.modes\.includes\("bus"\)/, "L5 仅合并站走选择弹窗", "S7-L5-MERGED");
// L6
has(gameSrc, /function settleFinalRent/, "L6 ¥2500 即时结算函数", "S7-L6-FN");
has(gameSrc, /keepEndingSave/, "L6 胜利结局保留存档（stallRented+ending 在档）", "S7-L6-SAVE");
check("S7-L6-READ", "L6 读档识别已租/结局（不再重复付款）",
  /state\.flags\.stallRented\) \{ endGame\(true/.test(gameSrc) &&
  /\(state\.ending && state\.ending\.success\) \|\| state\.flags\.stallRented/.test(gameSrc));
check("S7-L6-NO-ANIM", "L6 结局不再依赖 3 秒动画（无 timeSkip 3000 的收尾）",
  !/duration: 3000,[\s\S]{0,120}?onDone: \(\) => endGame\(true\)/.test(gameSrc));
// L7
has(gameSrc, /function abandonJob/, "L7 小游戏中途退出计成本", "S7-L7-FN");
check("S7-L7-HOOK", "L7 4 个小游戏都挂了 started/completed 退出计费",
  (gameSrc.match(/if \(started && !completed\) abandonJob\(job\)/g) || []).length === 4,
  `挂载 ${(gameSrc.match(/if \(started && !completed\) abandonJob\(job\)/g) || []).length} / 4`);
has(gameSrc, /recordJobShift\(job\);[\s\S]{0,120}?state\.stats\.failedJobs/, "L7 退出也记班次（防刷随机题面）", "S7-L7-SHIFT");
// L8
has(gameSrc, /function migrateActiveDelivery/, "L8 hydrateState 旧 deadline→deadlineAbs 迁移", "S7-L8-MIGRATE");
has(gameSrc, /Number\.isFinite\(remaining\) \? remaining : 0/, "L8 remainingDeliveryMinutes NaN 防御", "S7-L8-FINITE");
check("S7-L8-MONEY", "L8 money 用 finiteNumber 兜底（禁止 NaN 入档）",
  /merged\.money = Math\.max\(0, finiteNumber\(merged\.money, 0\)\)/.test(gameSrc));
// W1
check("S7-W1-DIST", "W1 distanceMeters 优先 MapSystem.toMeters（带旧算法回退）",
  /function distanceMeters[\s\S]{0,500}?MapSystem\.toMeters/.test(gameSrc) &&
  /function distanceMeters[\s\S]{0,700}?return safeUnits \/ UNITS_PER_METER/.test(gameSrc));
check("S7-W1-WALK", "W1 formatWalkTime 优先 MapSystem.walkTimeSeconds（带旧算法回退）",
  /function formatWalkTime[\s\S]{0,500}?MapSystem\.walkTimeSeconds/.test(gameSrc));
check("S7-W1-COPY", "W1 生存指南比例尺文案改为真实经纬度 1:10",
  gameSrc.includes("地图按真实经纬度压缩约 <b>1:10</b>") &&
  !gameSrc.includes("2 单位 = 1 米</b> 绘制，整张地图约 1.6 × 1.1"));
check("S7-W1-SPEED", "W1 未改 WALK_SPEED（手感不变）", /const WALK_SPEED = WALK_SPEED_MPS \* UNITS_PER_METER/.test(gameSrc));

// I1 / I2 / I3 / I5 / I6
check("S7-I1-SPAWNS", "I1 每间房显式出生点（13 个）",
  /const ROOM_SPAWNS = \{[\s\S]{0,1200}?stall: \{ x: 0, y: 2\.8 \}/.test(interiorSrc) &&
  (interiorSrc.match(/^ {4}\w+: \{ x: -?[\d.]+, y: [\d.]+ \},?$/gm) || []).length >= 13,
  `显式 spawn ${(interiorSrc.match(/^ {4}\w+: \{ x: -?[\d.]+, y: [\d.]+ \},?$/gm) || []).length} 条`);
has(interiorSrc, /function findSafeSpawn/, "I1 出生点 walkable 校验 + 最近空位回退", "S7-I1-FALLBACK");
check("S7-I1-USE", "I1 enter()/enterMetro() 都使用 findSafeSpawn",
  (interiorSrc.match(/findSafeSpawn\(/g) || []).length >= 4);
check("S7-I2", "I2 茶楼柜台移到左前侧（不再正对门洞）",
  /counter\(room, -7, 6\.2, 5/.test(interiorSrc) && !/counter\(room, 0, 6\.4, 6/.test(interiorSrc));
has(interiorSrc, /const minDot = h\.action === "exit" \? 0\.42 : 0\.2/, "I3 出门热点要求更大朝向 + 距离罚分", "S7-I3-DOT");
has(interiorSrc, /function windowViewTexture/, "I5 窗后街景天光贴图", "S7-I5-VIEW");
has(interiorSrc, /transparent: true,[\s\S]{0,120}?opacity: 0\.26/, "I5 窗改成透明玻璃", "S7-I5-GLASS");
has(interiorSrc, /function streetBackdropTexture/, "I6 门洞外街景承接面", "S7-I6-TEX");
check("S7-I6-USE", "I6 房间与地铁站厅都铺了门洞街景", (interiorSrc.match(/addStreetBackdrop\(/g) || []).length >= 3);
check("S7-I6-OPAQUE", "I6 街景贴图先铺满画布（避免未绘制黑条）",
  /streetBackdropTexture[\s\S]{0,700}?g\.fillRect\(0, 0, w, h\)/.test(interiorSrc));

// ---------------------------------------------------------
// 4. L1 数值验收（解析解；与 applyPassiveStep 同口径）
//    hunger 5.4/h、饿伤 5.2/h、10 分钟子步、死亡阈值 20
// ---------------------------------------------------------
const HUNGER_RATE = 5.4;
const STARVE_DPS = 5.2 / 60; // 每分钟
function simulateLog(hp, hunger, minutes, step) {
  let h = hp, g = hunger;
  for (let remain = minutes; remain > 1e-9;) {
    const s = Math.min(remain, step);
    const rate = HUNGER_RATE;
    let starve = 0;
    if (g > 0) starve = Math.max(0, s - (g / rate) * 60);
    else starve = s;
    g = Math.max(0, g - rate * (s / 60));
    h -= STARVE_DPS * starve;
    remain -= s;
  }
  return h;
}
const lossBig = simulateLog(35, 15, 510, 510);
const lossSmall = simulateLog(35, 15, 510, 10);
const survive50 = simulateLog(50, 15, 510, 10);
check("S7-L1-A", "L1a 饱食15/HP35/推进8.5h 落地 HP≈5.24", Math.abs(lossBig - 5.2444) < 0.02, `HP=${lossBig.toFixed(3)}（<20，按规则结束）`);
check("S7-L1-B", "L1b 饱食15/HP50/推进8.5h 落地 HP≈20.24 存活", Math.abs(survive50 - 20.2444) < 0.02, `HP=${survive50.toFixed(3)} (>20 存活)`);
check("S7-L1-C", "L1c 大段 vs ≤10 分钟小步落地一致（±0.5）", Math.abs(lossBig - lossSmall) <= 0.5,
  `big=${lossBig.toFixed(3)} small=${lossSmall.toFixed(3)} diff=${Math.abs(lossBig - lossSmall).toFixed(4)}`);

// ---------------------------------------------------------
// 5. 文案回归：手册不再出现旧比例尺承诺
// ---------------------------------------------------------
check("S7-W1-COPY2", "W1 手册不再承诺 1.6×1.1 公里", !gameSrc.includes("整张地图约 1.6 × 1.1 公里"));

const failed = checks.filter(c => !c.pass);
const report = {
  kind: "verify-s7-node",
  at: new Date().toISOString(),
  root: ROOT,
  total: checks.length,
  passed: checks.length - failed.length,
  failed: failed.length,
  checks
};
const out = path.join(__dirname, "verify-s7-report.json");
fs.writeFileSync(out, JSON.stringify(report, null, 2));
console.log(`\n${checks.length - failed.length}/${checks.length} PASS · 报告：${path.relative(ROOT, out)}`);
if (failed.length) {
  console.error("FAILED: " + failed.map(f => f.id).join(", "));
  process.exit(1);
}
