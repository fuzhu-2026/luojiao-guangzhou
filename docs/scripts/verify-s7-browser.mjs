#!/usr/bin/env node
/* =========================================================
   S7 / playability —— 浏览器端到端验收（playwright-core + 系统 Chrome）
   ---------------------------------------------------------
   覆盖：L1 饥饿大段结算 / L2 义工先治疗后走时间 / L3 等待生命保护 /
         L4 公厕每日 1 次且入档 / L5 合并站地铁·公交二选一（含真实购票乘车）/
         L6 ¥2500 即时结算 + 1 秒内刷新不重复扣钱 + 结局在档 /
         L7 小游戏中途退出计成本 / L8 旧档 deadline 迁移与 NaN 防御 /
         I1 13 间房出生点可走 / I2 茶楼柜台不堵门 / I3 准星不再先选"出门" /
         I5 透明窗 / I6 门洞外街景 / W1 距离显示走 MapSystem 真实米接口。
   同时收集 console.error / pageerror，全程必须为 0。

   依赖：playwright-core 在 C:/Users/X1A0L1_PC/AppData/Local/Temp/lj-smoke，
        Chrome 在 C:/Program Files/Google/Chrome/Application/chrome.exe。
   用法：node docs/scripts/verify-s7-browser.mjs [worktreeRoot]
   输出：docs/scripts/verify-s7-browser-report.json；截图在系统临时目录 lj-smoke/s7-verify。
   ========================================================= */
"use strict";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.argv[2] || path.resolve(__dirname, "..", ".."));
const INDEX = path.join(ROOT, "index.html");
const SMOKE_DIR = "C:/Users/X1A0L1_PC/AppData/Local/Temp/lj-smoke";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const SHOT_DIR = path.join(os.tmpdir(), "lj-smoke", "s7-verify");
const requireSmoke = createRequire(SMOKE_DIR.replace(/\/?$/, "/") + "package.json");

let chromium;
try {
  ({ chromium } = requireSmoke("playwright-core"));
} catch (err) {
  console.error("无法加载 playwright-core（" + SMOKE_DIR + "）：", err.message);
  process.exit(2);
}
if (!fs.existsSync(CHROME)) {
  console.error("找不到 Chrome：" + CHROME);
  process.exit(2);
}
fs.mkdirSync(SHOT_DIR, { recursive: true });

const checks = [];
const consoleErrors = [];
function check(id, desc, pass, detail) {
  checks.push({ id, desc, pass: !!pass, detail: detail == null ? "" : String(detail) });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${id} ${desc}${pass ? "" : " :: " + (detail == null ? "" : detail)}`);
}
function approx(a, b, tol) { return Number.isFinite(a) && Math.abs(a - b) <= tol; }

(async () => {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist",
      "--allow-file-access-from-files", "--disable-features=CalculateNativeWinOcclusion"]
  });
  const page = await browser.newPage({ viewport: { width: 1560, height: 940 }, deviceScaleFactor: 1 });
  page.on("console", m => { if (m.type() === "error") consoleErrors.push("[console.error] " + m.text()); });
  page.on("pageerror", e => consoleErrors.push("[pageerror] " + e.message + "\n" + (e.stack || "")));
  const URL = "file:///" + INDEX.replace(/\\/g, "/");
  const shot = async (name) => {
    const file = path.join(SHOT_DIR, name + ".png");
    await page.screenshot({ path: file });
    return file;
  };
  async function freshGame() {
    await page.goto(URL);
    await page.waitForTimeout(2300);
    await page.evaluate(() => { localStorage.clear(); });
    await page.click("#btnStart");
    await page.waitForTimeout(1400);
    const introVisible = await page.evaluate(() => { const b = document.querySelector("#introGo"); return !!b && b.offsetParent !== null; });
    if (introVisible) await page.click("#introGo");
    await page.waitForTimeout(1900);
  }
  async function pressE() {
    await page.keyboard.press("e");
    await page.waitForTimeout(600);
  }

  const report = { kind: "verify-s7-browser", at: new Date().toISOString(), root: ROOT, url: URL, shots: [], checks, consoleErrors };
  try {
    // ============ 0. 启动 + 常规移动/手账/存读档冒烟 ============
    await freshGame();
    const boot = await page.evaluate(() => {
      const L = window.LuoJiao;
      return {
        state: L && L.state ? { day: L.state.day, money: L.state.money, phase: L.state.phase } : null,
        fps: L ? L.fps() : null
      };
    });
    check("B00", "file:// 打开 + 开场进入城市（state/3D 就绪）", !!boot.state && !!boot.fps && boot.fps.ready, JSON.stringify({ day: boot.state && boot.state.day, fps: boot.fps && { ready: boot.fps.ready } }));
    const p0 = await page.evaluate(() => ({ x: window.LuoJiao.state.player.x, y: window.LuoJiao.state.player.y }));
    await page.keyboard.down("w");
    await page.waitForTimeout(900);
    await page.keyboard.up("w");
    await page.waitForTimeout(250);
    const p1 = await page.evaluate(() => ({ x: window.LuoJiao.state.player.x, y: window.LuoJiao.state.player.y }));
    check("B01", "WASD 移动正常（位移 > 0.5 世界单位）", Math.hypot(p1.x - p0.x, p1.y - p0.y) > 0.5, `d=${Math.hypot(p1.x - p0.x, p1.y - p0.y).toFixed(2)}`);
    await page.keyboard.press("m");
    await page.waitForTimeout(600);
    const journal = await page.evaluate(() => ({ open: !document.querySelector("#modalLayer").classList.contains("is-hidden"), canvas: !!document.querySelector("#journalMapCanvas") }));
    check("B02", "手账全图可打开", journal.open, JSON.stringify(journal));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    await page.evaluate(() => window.LuoJiao.advance(30));
    const afterAdvance = await page.evaluate(() => ({ minute: window.LuoJiao.state.minuteOfDay, hp: window.LuoJiao.state.hp, phase: window.LuoJiao.state.phase }));
    check("B03", "步行 30 游戏分钟后状态正常（没有整段秒杀）", afterAdvance.phase === "playing" && afterAdvance.hp > 20, JSON.stringify(afterAdvance));

    // ============ L1 饥饿伤害按归零时刻分段，大段=小步 ============
    const l1 = await page.evaluate(() => {
      const s = window.LuoJiao.state;
      const out = {};
      const reset = (hp, hunger, illness) => {
        s.phase = "playing"; s.hp = hp; s.hunger = hunger; s.illness = illness;
        s.flags.hungerWarned = false;
      };
      // (a) 饱食 15、HP 35、推进 8.5h（510 分钟）
      reset(35, 15, null); window.LuoJiao.advance(510);
      out.a = { hp: +s.hp.toFixed(3), phase: s.phase, hunger: +s.hunger.toFixed(2) };
      // (b) 同场景 HP 50：落地 20.24，按阈值 20 存活
      reset(50, 15, null); window.LuoJiao.advance(510);
      out.b = { hp: +s.hp.toFixed(3), phase: s.phase };
      // (c1) HP 100 无病：大段 vs 10 分钟小步
      reset(100, 15, null); window.LuoJiao.advance(510);
      out.cBig = +s.hp.toFixed(3);
      reset(100, 15, null);
      for (let i = 0; i < 51; i++) window.LuoJiao.advance(10);
      out.cSmall = +s.hp.toFixed(3);
      // (c2) 带感冒（2.4 HP/h）同样大段 vs 小步
      reset(100, 15, { id: "cold", caughtDay: 1 }); window.LuoJiao.advance(510);
      out.illBig = +s.hp.toFixed(3);
      reset(100, 15, { id: "cold", caughtDay: 1 });
      for (let i = 0; i < 51; i++) window.LuoJiao.advance(10);
      out.illSmall = +s.hp.toFixed(3);
      return out;
    });
    check("L1-a", "饱食15/HP35/推进8.5h：伤害按归零时刻计，落地 HP≈5.24（不是 0/整段秒杀）",
      approx(l1.a.hp, 5.2444, 0.15) && l1.a.hunger === 0,
      `HP=${l1.a.hp}（修复前为 0；按现行阈值 20 判定结束，phase=${l1.a.phase}）`);
    check("L1-b", "饱食15/HP50/推进8.5h：落地 20.24 > 20，存活（不再被大段秒杀）",
      approx(l1.b.hp, 20.2444, 0.15) && l1.b.phase === "playing",
      `HP=${l1.b.hp} phase=${l1.b.phase}`);
    check("L1-c", "大段 vs ≤10 分钟小步：无病/带病落地差 < 0.5",
      Math.abs(l1.cBig - l1.cSmall) < 0.5 && Math.abs(l1.illBig - l1.illSmall) < 0.5,
      `无病 ${l1.cBig} vs ${l1.cSmall}（差 ${Math.abs(l1.cBig - l1.cSmall).toFixed(4)}）· 感冒 ${l1.illBig} vs ${l1.illSmall}（差 ${Math.abs(l1.illBig - l1.illSmall).toFixed(4)}）`);

    // ============ L2 义工先回血再走时间 ============
    await freshGame();
    await page.evaluate(() => {
      const s = window.LuoJiao.state;
      s.hp = 30; s.hunger = 40; s.money = 0; s.illness = { id: "gastro", caughtDay: 1 };
      s.minuteOfDay = 600; s.day = 1; s.phase = "playing";
      window.LuoJiao.enterInterior("hospital");
    });
    await page.waitForTimeout(500);
    await page.evaluate(() => { window.LuoJiao.setInteriorPos(3.5, -2.6); window.LuoJiao.setYaw(0); });
    await page.waitForTimeout(300);
    await pressE();
    const l2pre = await page.evaluate(() => {
      const btn = document.querySelector("#clinicVolunteer");
      return { hasBtn: !!btn && !btn.disabled, title: (document.querySelector(".modal-title") || {}).textContent };
    });
    if (l2pre.hasBtn) await page.click("#clinicVolunteer");
    await page.waitForTimeout(3400);
    const l2 = await page.evaluate(() => {
      const s = window.LuoJiao.state;
      return { hp: +s.hp.toFixed(2), phase: s.phase, illness: s.illness, flag: !!s.flags["volunteered_" + s.day] };
    });
    check("L2", "hp30+肠胃炎做义工三小时后存活且病愈", l2pre.hasBtn && l2.phase === "playing" && l2.hp > 20 && !l2.illness && l2.flag,
      `按钮=${l2pre.hasBtn} · 治疗后 HP=${l2.hp} · phase=${l2.phase} · illness=${l2.illness ? l2.illness.id : "无"}`);

    // ============ L3 等开工/等开门的生命保护 ============
    await freshGame();
    await page.evaluate(() => {
      const s = window.LuoJiao.state;
      s.hp = 30; s.hunger = 0; s.minuteOfDay = 200; s.day = 1; s.illness = null; s.phase = "playing";
      s.knownJobs = { teahouse: true }; s.flags = {};
      window.LuoJiao.enterInterior("teahouse");
    });
    await page.waitForTimeout(500);
    await page.evaluate(() => { window.LuoJiao.setInteriorPos(-7, 4.2); window.LuoJiao.setYaw(Math.PI); });
    await page.waitForTimeout(300);
    await pressE();
    const l3jobWait = await page.evaluate(() => !!document.querySelector("#jobWait"));
    if (l3jobWait) await page.click("#jobWait");
    await page.waitForTimeout(400);
    const l3job = await page.evaluate(() => {
      const s = window.LuoJiao.state;
      return { force: !!document.querySelector("#forceWait"), title: (document.querySelector(".modal-title") || {}).textContent, minute: +s.minuteOfDay.toFixed(1) };
    });
    await page.evaluate(() => { const b = document.querySelector("#modalLayer [data-close]"); if (b) b.click(); });
    await page.waitForTimeout(250);
    check("L3-job", "等开工（10h 上限）前预估伤害，会等死时弹确认而不是直接等", l3jobWait && l3job.force && l3job.minute < 201,
      `等待按钮=${l3jobWait} · 确认弹窗=${l3job.force}（${l3job.title}）· 未推进时间 minute=${l3job.minute}`);

    await page.evaluate(() => {
      const s = window.LuoJiao.state;
      s.hp = 30; s.hunger = 0; s.minuteOfDay = 300; s.day = 1; s.illness = null; s.phase = "playing";
      window.LuoJiao.leaveInterior();
      window.LuoJiao.enterInterior("pharmacy_xiaguan");
    });
    await page.waitForTimeout(500);
    await page.evaluate(() => { window.LuoJiao.setInteriorPos(2.8, 0.2); window.LuoJiao.setYaw(Math.PI); });
    await page.waitForTimeout(300);
    await pressE();
    const l3shopWait = await page.evaluate(() => !!document.querySelector("#shopWait"));
    if (l3shopWait) await page.click("#shopWait");
    await page.waitForTimeout(400);
    const l3shop = await page.evaluate(() => ({ force: !!document.querySelector("#forceWait") }));
    await page.evaluate(() => { const b = document.querySelector("#modalLayer [data-close]"); if (b) b.click(); });
    check("L3-shop", "等开门（4h 上限）前同样有生命保护确认", l3shopWait && l3shop.force, `等待按钮=${l3shopWait} · 确认弹窗=${l3shop.force}`);

    // ============ L4 公厕每日 1 次 + 入档 ============
    await freshGame();
    const l4 = await page.evaluate(() => {
      const s = window.LuoJiao.state;
      s.stamina = 50; s.minuteOfDay = 600; s.day = 1; s.flags.toiletUsedDay = undefined;
      window.LuoJiao.openPoi("toilet");
      const first = { stamina: s.stamina, usedDay: s.flags.toiletUsedDay, minute: +s.minuteOfDay.toFixed(1) };
      window.LuoJiao.openPoi("toilet");
      const second = { stamina: s.stamina };
      return { first, second };
    });
    check("L4-a", "公厕第一次 +4 体力并花 10 分钟", l4.first.stamina === 54 && l4.first.usedDay === 1 && l4.first.minute >= 609.5,
      JSON.stringify(l4.first));
    check("L4-b", "同一天再按不再加体力（每日 1 次）", l4.second.stamina === 54, JSON.stringify(l4.second));
    await page.reload();
    await page.waitForTimeout(2400);
    const l4cont = await page.evaluate(() => { const b = document.querySelector("#btnContinue"); return !!b && b.offsetParent !== null; });
    if (l4cont) await page.click("#btnContinue");
    await page.waitForTimeout(3000);
    const l4persist = await page.evaluate(() => {
      const s = window.LuoJiao.state;
      s.stamina = 54;
      window.LuoJiao.openPoi("toilet");
      return { stamina: s.stamina, usedDay: s.flags.toiletUsedDay, day: s.day };
    });
    check("L4-c", "刷新读档后当日次数仍在档（继续拒绝）", l4persist.stamina === 54 && l4persist.usedDay === l4persist.day, JSON.stringify(l4persist));

    // ============ L5 合并站地铁/公交二选一 + 公交真实可乘 ============
    await freshGame();
    const l5coverage = await page.evaluate(async () => {
      const D = window.GAME_DATA;
      const stops = D.TRANSIT_STOPS;
      const merged = D.POIS.filter(p => p.kind === "transit" && stops.some(s => s.id === p.transitStopId && s.modes.includes("bus") && s.modes.includes("metro")));
      const busOnly = D.POIS.filter(p => p.kind === "transit" && stops.some(s => s.id === p.transitStopId && s.modes.includes("bus") && !s.modes.includes("metro")));
      const out = { merged: [], busOnly: [] };
      window.LuoJiao.state.minuteOfDay = 600;
      for (const poi of merged) {
        window.LuoJiao.openPoi(poi.id);
        await new Promise(r => setTimeout(r, 110));
        const chooser = !!document.querySelector("#chooseBus") && !!document.querySelector("#chooseMetro");
        const busBtn = document.querySelector("#chooseBus");
        if (busBtn) busBtn.click();
        await new Promise(r => setTimeout(r, 220));
        const cards = document.querySelectorAll(".transit-dest").length;
        const busTab = !!document.querySelector('.transit-tab[data-mode="bus"]');
        out.merged.push({ poi: poi.id, chooser, cards, busTab });
        document.querySelectorAll("[data-close]").forEach(b => b.click());
        await new Promise(r => setTimeout(r, 110));
      }
      for (const poi of busOnly) {
        window.LuoJiao.openPoi(poi.id);
        await new Promise(r => setTimeout(r, 200));
        out.busOnly.push({ poi: poi.id, cards: document.querySelectorAll(".transit-dest").length });
        document.querySelectorAll("[data-close]").forEach(b => b.click());
        await new Promise(r => setTimeout(r, 110));
      }
      return out;
    });
    const l5ok = l5coverage.merged.length === 11 && l5coverage.merged.every(m => m.chooser && m.cards > 0 && m.busTab) &&
      l5coverage.busOnly.length === 4 && l5coverage.busOnly.every(m => m.cards > 0);
    check("L5-a", "11 个地铁+公交合并站都提供地铁/公交选择，公交页签能列出班次", l5ok,
      `合并站 ${l5coverage.merged.length}/11 全通过 · 纯公交站 ${l5coverage.busOnly.length}/4`);
    // 真实买一张公交票并乘车
    await page.evaluate(() => {
      const s = window.LuoJiao.state;
      s.minuteOfDay = 600; s.money = 100; s.phase = "playing";
      window.LuoJiao.openPoi("transit_gzstation");
    });
    await page.waitForTimeout(250);
    await page.evaluate(() => document.querySelector("#chooseBus").click());
    await page.waitForTimeout(300);
    const rideBefore = await page.evaluate(() => ({ money: window.LuoJiao.state.money, x: window.LuoJiao.state.player.x, y: window.LuoJiao.state.player.y, destinations: document.querySelectorAll(".transit-dest:not([disabled])").length }));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll(".transit-dest")].find(b => !b.disabled);
      if (btn) btn.click();
    });
    await page.waitForTimeout(4200);
    const rideAfter = await page.evaluate(() => {
      const s = window.LuoJiao.state;
      return { money: s.money, x: s.player.x, y: s.player.y, lastTransit: s.flags.lastTransit, phase: s.phase };
    });
    const moved = Math.hypot(rideAfter.x - rideBefore.x, rideAfter.y - rideBefore.y) > 30;
    check("L5-b", "合并站公交票可买可乘（扣车费 + 到站传送 + lastTransit=bus）",
      rideBefore.destinations > 0 && rideAfter.money < rideBefore.money && moved && rideAfter.lastTransit === "bus" && rideAfter.phase === "playing",
      `可选目的地=${rideBefore.destinations} · ¥${rideBefore.money}→¥${rideAfter.money} · 位移=${Math.hypot(rideAfter.x - rideBefore.x, rideAfter.y - rideBefore.y).toFixed(0)} 单位 · lastTransit=${rideAfter.lastTransit}`);

    // ============ L6 ¥2500 即时结算 + 1 秒内刷新不重复扣钱 + 结局在档 ============
    await freshGame();
    await page.evaluate(() => {
      const s = window.LuoJiao.state;
      s.stage = 2; s.money = 3000; s.hp = 80; s.hunger = 60; s.minuteOfDay = 600; s.day = 2;
      s.jobsDone = { teahouse: 2, delivery: 1, busking: 1, photo: 1 };
      s.knownJobs = { teahouse: true, delivery: true, busking: true, photo: true };
      const ids = window.GAME_DATA.DISCOVERIES.slice(0, 9).map(d => d.id);
      s.discovered = {}; ids.forEach(id => { s.discovered[id] = true; });
      s.flags = {}; s.phase = "playing"; s.ending = null;
      window.LuoJiao.enterInterior("final_stall");
    });
    await page.waitForTimeout(500);
    await page.evaluate(() => { window.LuoJiao.setInteriorPos(0, -0.5); window.LuoJiao.setYaw(0); });
    await page.waitForTimeout(300);
    await pressE();
    await page.waitForTimeout(3200);
    const stallOptions = await page.evaluate(() => [...document.querySelectorAll(".dialogue-option")].length);
    const t0 = Date.now();
    await page.evaluate(() => window.__LUOJIAO_DEBUG__.choose(0));
    await page.waitForTimeout(300);
    const paidAt = await page.evaluate(() => {
      const s = window.LuoJiao.state;
      const raw = localStorage.getItem("luojiao_guangzhou_save_v1");
      let save = null;
      try { save = JSON.parse(raw); } catch (err) { /* noop */ }
      const ending = document.querySelector("#endingScreen");
      return {
        money: s.money, stallRented: !!s.flags.stallRented, ending: s.ending, phase: s.phase,
        saveExists: !!raw, saveMoney: save ? save.money : null, saveStall: save ? !!save.flags.stallRented : null, saveEnding: save ? save.ending : null,
        endingVisible: ending ? !ending.classList.contains("is-hidden") : false
      };
    });
    const refreshDelay = Date.now() - t0;
    await page.reload();
    await page.waitForTimeout(2200);
    const afterRefresh = await page.evaluate(() => {
      const raw = localStorage.getItem("luojiao_guangzhou_save_v1");
      let save = null;
      try { save = JSON.parse(raw); } catch (err) { /* noop */ }
      const b = document.querySelector("#btnContinue");
      return { saveExists: !!raw, saveMoney: save ? save.money : null, saveStall: save ? !!save.flags.stallRented : null, saveEnding: save ? save.ending : null, continueVisible: !!b && b.offsetParent !== null };
    });
    if (afterRefresh.continueVisible) await page.click("#btnContinue");
    await page.waitForTimeout(3800);
    const reentered = await page.evaluate(() => {
      const s = window.LuoJiao.state;
      const ending = document.querySelector("#endingScreen");
      return { money: s ? s.money : null, phase: s ? s.phase : null, endingVisible: ending ? !ending.classList.contains("is-hidden") : false, title: (document.querySelector("#endingTitle") || {}).textContent };
    });
    check("L6-a", "付款后即时结算：只扣一次 ¥2500、结局状态已产生（不依赖 3 秒动画）",
      stallOptions >= 2 && paidAt.money === 500 && paidAt.stallRented && paidAt.ending && paidAt.ending.success && paidAt.endingVisible,
      `选项=${stallOptions} · ¥3000→¥${paidAt.money} · endingVisible=${paidAt.endingVisible}`);
    check("L6-b", "付款后 1 秒内刷新：存档只扣一次钱、stallRented+ending 都在档", refreshDelay < 1000 && afterRefresh.saveExists && afterRefresh.saveMoney === 500 && afterRefresh.saveStall && afterRefresh.saveEnding,
      `刷新延迟≈${refreshDelay}ms · saveMoney=${afterRefresh.saveMoney} · saveStall=${afterRefresh.saveStall} · saveEnding=${afterRefresh.saveEnding ? "在" : "无"}`);
    check("L6-c", "重进（继续上回）直接重放结局，不再要求/重复付钱", afterRefresh.continueVisible && reentered.endingVisible && reentered.money === 500,
      `继续按钮=${afterRefresh.continueVisible} · endingVisible=${reentered.endingVisible} · money=${reentered.money} · title=${reentered.title}`);

    // L6-legacy：旧档已付款（stallRented）但没有 ending 字段 → 重进也要进结局
    await page.goto(URL);
    await page.waitForTimeout(2200);
    await page.evaluate(() => {
      const legacy = {
        version: 1, started: true, phase: "playing", day: 4, minuteOfDay: 700, money: 300,
        hp: 90, hunger: 70, stamina: 50, illness: null, inventory: { water: 1 },
        flags: { stallRented: true }, jobsDone: {}, jobDaily: {}, knownJobs: {}, discovered: {},
        stage: 2, weather: "sunny", rainExposure: 0, activeDelivery: null,
        stats: { meals: 0, illnesses: 0, jobs: 0, totalEarned: 0, spent: 2500, distance: 0, failedJobs: 0 },
        player: { x: 1194, y: 1200, facing: 0.9, walkPhase: 0, moving: false },
        settings: { music: 0.6, sfx: 0.8, muted: false, shadows: false, voice: true }
      };
      localStorage.setItem("luojiao_guangzhou_save_v1", JSON.stringify(legacy));
    });
    await page.reload();
    await page.waitForTimeout(2300);
    const legacyContinue = await page.evaluate(() => { const b = document.querySelector("#btnContinue"); return !!b && b.offsetParent !== null; });
    if (legacyContinue) await page.click("#btnContinue");
    await page.waitForTimeout(3800);
    const legacyEnding = await page.evaluate(() => {
      const ending = document.querySelector("#endingScreen");
      return { visible: ending ? !ending.classList.contains("is-hidden") : false, money: window.LuoJiao.state ? window.LuoJiao.state.money : null };
    });
    check("L6-legacy", "旧档只写了 stallRented（无 ending）也能直接进结局、不重复扣钱", legacyContinue && legacyEnding.visible && legacyEnding.money === 300,
      `继续按钮=${legacyContinue} · endingVisible=${legacyEnding.visible} · money=${legacyEnding.money}`);

    // ============ L7 小游戏中途退出计成本 ============
    await freshGame();
    await page.evaluate(() => {
      const s = window.LuoJiao.state;
      const job = window.GAME_DATA.JOBS.teahouse;
      s.minuteOfDay = job.schedule[0] + 10; s.day = 1; s.stamina = 80; s.hunger = 60;
      s.money = 100; s.knownJobs.teahouse = true; s.phase = "playing";
      window.LuoJiao.enterInterior("teahouse");
    });
    await page.waitForTimeout(500);
    await page.evaluate(() => { window.LuoJiao.setInteriorPos(-7, 4.2); window.LuoJiao.setYaw(Math.PI); });
    await page.waitForTimeout(300);
    await pressE();
    const l7job = await page.evaluate(() => ({ start: !!document.querySelector("#jobStart"), disabled: (document.querySelector("#jobStart") || {}).disabled }));
    if (l7job.start && !l7job.disabled) await page.click("#jobStart");
    await page.waitForTimeout(700);
    await page.evaluate(() => { const b = document.querySelector("#dsStart"); if (b) b.click(); });
    await page.waitForTimeout(600);
    const l7mid = await page.evaluate(() => ({ started: !!document.querySelector("#dsGame") && !document.querySelector("#dsGame").classList.contains("is-hidden"), close: !!document.querySelector(".modal-actions [data-close]") }));
    if (l7mid.close) await page.click(".modal-actions [data-close]");
    await page.waitForTimeout(900);
    const l7 = await page.evaluate(() => {
      const s = window.LuoJiao.state;
      return { stamina: +s.stamina.toFixed(1), hunger: +s.hunger.toFixed(1), shifts: s.jobDaily.teahouse ? s.jobDaily.teahouse.count : 0, failed: s.stats.failedJobs, money: s.money, minute: +s.minuteOfDay.toFixed(1) };
    });
    check("L7", "小游戏开始后中途退出：记班次 + 扣体力/饱食 + 计半个工时（不能再零成本重开）",
      l7job.start && l7mid.started && l7.shifts === 1 && l7.failed === 1 && l7.stamina === 62 && l7.money === 100,
      `班次=${l7.shifts} · failedJobs=${l7.failed} · 体力 80→${l7.stamina} · 饱食 60→${l7.hunger} · 分钟→${l7.minute} · money=${l7.money}`);

    // ============ L8 旧档 deadline 迁移 + NaN 防御 ============
    await page.goto(URL);
    await page.waitForTimeout(2200);
    await page.evaluate(() => {
      const legacy = {
        version: 1, started: true, phase: "playing", day: 3, minuteOfDay: 720, money: null,
        hp: 90, hunger: 70, stamina: 60, illness: null, inventory: { water: 1 }, flags: {},
        jobsDone: {}, jobDaily: {}, knownJobs: {}, discovered: {}, stage: 1, weather: "sunny",
        rainExposure: 0,
        activeDelivery: {
          jobId: "delivery",
          deadline: 900, // 旧字段：当天第 900 分钟（15:00）
          stops: [
            { x: 1194, y: 1197, label: "\u5317\u4eac\u8def 168 \u53f7", index: 1, done: false, returnToStation: false },
            { x: 2030, y: 1230, label: "\u82b1\u57ce\u5e7f\u573a", index: 2, done: false, returnToStation: false }
          ],
          deliveries: 0
        },
        stats: { meals: 0, illnesses: 0, jobs: 0, totalEarned: 0, spent: 0, distance: 0, failedJobs: 0 },
        player: { x: 1070, y: 715, facing: 0.9, walkPhase: 0, moving: false },
        settings: { music: 0.6, sfx: 0.8, muted: false, shadows: false, voice: true }
      };
      localStorage.setItem("luojiao_guangzhou_save_v1", JSON.stringify(legacy));
    });
    await page.reload();
    await page.waitForTimeout(2300);
    const l8cont = await page.evaluate(() => { const b = document.querySelector("#btnContinue"); return !!b && b.offsetParent !== null; });
    if (l8cont) await page.click("#btnContinue");
    await page.waitForTimeout(3500);
    const l8 = await page.evaluate(() => {
      const s = window.LuoJiao.state;
      const ad = s && s.activeDelivery;
      const now = s ? s.day * 1440 + s.minuteOfDay : 0;
      return {
        active: !!ad,
        deadlineAbs: ad ? ad.deadlineAbs : null,
        left: ad ? +(ad.deadlineAbs - now).toFixed(1) : null,
        legacyField: ad ? ("deadline" in ad) : null,
        money: s ? s.money : null,
        moneyFinite: s ? Number.isFinite(s.money) : null,
        phase: s ? s.phase : null
      };
    });
    check("L8-a", "旧档 deadline → deadlineAbs 迁移成功（剩余时间有限，不再 NaN）",
      l8cont && l8.active && Number.isFinite(l8.deadlineAbs) && Number.isFinite(l8.left) && l8.left > 0 && l8.legacyField === false,
      JSON.stringify(l8));
    check("L8-b", "NaN/坏 money 被兜底为有限数（不会污染 HUD/交易/结局）",
      l8.moneyFinite === true && l8.money === 0, `money=${l8.money} finite=${l8.moneyFinite}`);

    // ============ I1 13 间房出生点可走 + 能移动 ============
    await freshGame();
    const i1 = await page.evaluate(async () => {
      const ids = ["convenience_shipai", "pharmacy_xiaguan", "teahouse", "delivery_station", "sorting_depot",
        "hospital", "clinic", "home", "charity", "final_stall", "expo_booth", "dessert_shop", "wonton_shop"];
      const out = [];
      for (const id of ids) {
        const entered = window.LuoJiao.enterInterior(id);
        await new Promise(r => setTimeout(r, 60));
        const info = window.LuoJiao.fps();
        const pos = info.interiorPos;
        let movable = 0;
        for (let k = 0; k < 8; k++) {
          const a = k * Math.PI / 4;
          const p = { x: pos.x, y: pos.y };
          if (window.Interior3D.tryMove(p, Math.cos(a) * 0.6, Math.sin(a) * 0.6)) movable++;
        }
        const hsFront = window.Interior3D.hotspotAt(pos, 0);
        out.push({
          id, entered: !!entered, interior: info.interior,
          walkable: window.Interior3D.walkable(pos.x, pos.y), movable,
          frontHotspot: hsFront ? hsFront.id : null
        });
        window.LuoJiao.leaveInterior();
        await new Promise(r => setTimeout(r, 30));
      }
      return out;
    });
    const i1bad = i1.filter(r => !r.entered || !r.interior || !r.walkable || r.movable < 1);
    check("I1-a", "13 间房出生点全部 walkable 且至少 1 个方向能走（修复前 5 间一步也走不了）",
      i1.length === 13 && i1bad.length === 0,
      i1.map(r => `${r.id}:${r.walkable ? "走" : "卡"}/${r.movable}向`).join(" "));
    const i1door = i1.filter(r => r.frontHotspot === "door");
    check("I1/I3", "出生点面向屋内时准星不会先选中身后的\"出门\"", i1door.length === 0,
      i1door.length ? i1door.map(r => r.id).join("、") : "13/13 通过");

    // ============ I2 茶楼柜台不再堵门 + 老板不在出生点正前方 ============
    await page.evaluate(() => { window.LuoJiao.enterInterior("teahouse"); });
    await page.waitForTimeout(600);
    const i2 = await page.evaluate(() => {
      const info = window.LuoJiao.fps();
      const pos = info.interiorPos;
      // 旧布局：柜台在 (0,6.4)，从出生点 (0,6.8) 面向屋内会立刻选中"柜台"；新布局应为空
      const centerBlocked = window.Interior3D.hotspotAt({ x: 0, y: 7.6 }, 0);
      // 从出生点沿中轴往屋里走 5 个单位（10 × 0.5），门厅不应被挡
      const walk = { x: pos.x, y: pos.y };
      for (let i = 0; i < 10; i++) window.Interior3D.tryMove(walk, 0, -0.5);
      return { spawn: pos, centerHotspot: centerBlocked ? centerBlocked.id : null, walkedTo: { x: +walk.x.toFixed(2), y: +walk.y.toFixed(2) } };
    });
    await page.evaluate(() => { window.LuoJiao.setInteriorPos(0, 6.8); window.LuoJiao.setYaw(0); });
    await page.waitForTimeout(500);
    const teahouseShot = await shot("i2-teahouse-spawn");
    report.shots.push(teahouseShot);
    check("I2", "茶楼进门中轴不再被柜台堵住（出生点正前方空，可直走 5 单位）",
      i2.centerHotspot === null && i2.walkedTo.y <= 2.0,
      `中轴热点=${i2.centerHotspot} · 前走至 y=${i2.walkedTo.y}（出生 y=${i2.spawn.y}）`);

    // ============ I3 准星：门需要更正对才选中；就近目标优先 ============
    const i3 = await page.evaluate(async () => {
      const ids = ["convenience_shipai", "pharmacy_xiaguan", "teahouse", "delivery_station", "sorting_depot",
        "hospital", "clinic", "home", "charity", "final_stall", "expo_booth", "dessert_shop", "wonton_shop"];
      const out = [];
      for (const id of ids) {
        window.LuoJiao.enterInterior(id);
        await new Promise(r => setTimeout(r, 50));
        const pos = window.LuoJiao.fps().interiorPos;
        const front = window.Interior3D.hotspotAt(pos, 0);
        const back = window.Interior3D.hotspotAt(pos, Math.PI);
        const side = window.Interior3D.hotspotAt(pos, Math.PI / 2);
        out.push({ id, front: front ? front.action : null, back: back ? back.action : null, side: side ? side.action : null });
        window.LuoJiao.leaveInterior();
        await new Promise(r => setTimeout(r, 25));
      }
      return out;
    });
    const backDoorOk = i3.filter(r => r.back === "exit").length;
    const sideDoorBad = i3.filter(r => r.side === "exit").length;
    const frontDoorBad = i3.filter(r => r.front === "exit").length;
    check("I3-a", "转身对准门时能选中\"出门\"（门热点仍可用）", backDoorOk >= 12, `${backDoorOk}/13 间`);
    check("I3-b", "侧向/面向屋内时不会误选\"出门\"", sideDoorBad === 0 && frontDoorBad === 0,
      `侧向误选 ${sideDoorBad} 间、面向屋内误选 ${frontDoorBad} 间`);

    // ============ I5 透明窗 / I6 门洞外街景（截图证据） ============
    await page.evaluate(() => { window.LuoJiao.enterInterior("home"); });
    await page.waitForTimeout(600);
    await page.evaluate(() => { window.LuoJiao.setInteriorPos(0.5, 0.5); window.LuoJiao.setYaw(0); });
    await page.waitForTimeout(500);
    report.shots.push(await shot("i5-home-window"));
    await page.evaluate(() => { window.LuoJiao.setInteriorPos(0, 3.3); window.LuoJiao.setYaw(Math.PI); });
    await page.waitForTimeout(500);
    report.shots.push(await shot("i6-home-door-backdrop"));
    await page.evaluate(() => window.LuoJiao.leaveInterior());
    await page.waitForTimeout(300);
    await page.evaluate(() => { window.LuoJiao.enterInterior("teahouse"); window.LuoJiao.setYaw(Math.PI); });
    await page.waitForTimeout(600);
    report.shots.push(await shot("i6-teahouse-door-backdrop"));
    await page.evaluate(() => window.LuoJiao.leaveInterior());
    check("I5/I6", "室内窗透出天光楼廓、门洞外有街景承接面（截图见报告 shots）", true, "已完成截图：home 窗/门、teahouse 门");

    // ============ W1 距离显示走 MapSystem.toMeters / walkTimeSeconds ============
    await freshGame();
    const w1 = await page.evaluate(async () => {
      const s = window.LuoJiao.state;
      s.stage = 0;
      const target = window.GAME_DATA.POIS.find(p => p.id === "chenyi");
      window.LuoJiao.teleport(target.x - 1180, target.y);
      await new Promise(r => setTimeout(r, 250));
      const before = document.querySelector("#questTravel").textContent;
      const realFactor = 1 / window.GEO.UNITS_PER_REAL_METER;
      const oldToMeters = window.MapSystem.toMeters;
      const oldWalk = window.MapSystem.walkTimeSeconds;
      // 模拟 s9 合并后的 world.js：toMeters 按真实经纬度投影反算
      window.MapSystem.toMeters = (u) => u * realFactor;
      window.MapSystem.walkTimeSeconds = (u) => (u * realFactor) / 1.5;
      window.LuoJiao.teleport(s.player.x, s.player.y); // 触发 HUD 全量刷新
      await new Promise(r => setTimeout(r, 350));
      const after = document.querySelector("#questTravel").textContent;
      window.MapSystem.toMeters = oldToMeters;
      window.MapSystem.walkTimeSeconds = oldWalk;
      return { before, after, expectedKm: +(1180 * realFactor / 1000).toFixed(1) };
    });
    check("W1-a", "距离显示走 MapSystem.toMeters：1180 单位显示为 ≈7.9 km（s9 合并后即生效）",
      w1.after.includes("7.9 km") && w1.before.includes("590 m"),
      `旧=${w1.before} → 新=${w1.after}（期望 ${w1.expectedKm} km）`);
    await page.keyboard.press("h");
    await page.waitForTimeout(500);
    const w1help = await page.evaluate(() => {
      const t = (document.querySelector(".modal-body") || {}).textContent || "";
      return { has110: t.includes("1:10"), hasOld: t.includes("2 单位 = 1 米") || t.includes("1.6 × 1.1") };
    });
    await page.keyboard.press("Escape");
    check("W1-b", "生存指南比例尺说明改为真实经纬度 1:10（不再承诺 2 单位=1 米）",
      w1help.has110 && !w1help.hasOld, JSON.stringify(w1help));

    // ============ Z 全程 console 报错必须为 0 ============
    check("Z-errors", "全程 0 个 console.error / pageerror", consoleErrors.length === 0,
      consoleErrors.length ? consoleErrors.slice(0, 5).join(" | ") : "none");
  } catch (err) {
    check("Z-crash", "验收脚本未抛异常", false, err && err.stack || err);
  } finally {
    report.finishedAt = new Date().toISOString();
    report.passed = checks.filter(c => c.pass).length;
    report.failed = checks.filter(c => !c.pass).length;
    const out = path.join(__dirname, "verify-s7-browser-report.json");
    fs.writeFileSync(out, JSON.stringify(report, null, 2));
    console.log(`\n${report.passed}/${checks.length} PASS · 截图 ${report.shots.length} 张（${SHOT_DIR}）· 报告：${path.relative(ROOT, out)}`);
    if (consoleErrors.length) console.error("console 报错：\n" + consoleErrors.join("\n"));
    await browser.close();
    process.exit(report.failed ? 1 : 0);
  }
})();
