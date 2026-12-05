#!/usr/bin/env node
/* =========================================================
   task-21 / S5 perf —— 视觉 / 功能回归验证脚本
   ---------------------------------------------------------
   1) 确定性截图：接管 requestAnimationFrame + performance.now（帧步进泵），
      在两个 worktree（基线 / 优化后）上按完全相同的帧序列复位机位并截图，
      使水面/人流/光照等时间相关画面可逐像素比对（人流更新在截图中冻结）。
   2) 逐像素比较：把 PNG 读入无头浏览器用 canvas 比对，输出差异像素数/占比/
      平均绝对误差/差异包围盒；小地图（呼吸光环动画）区域单独标记但不计入
      「静态场景」判定。
   3) HUD DOM 比对：两边冻结帧的 .hud innerHTML 应完全一致（验证 HUD 值不变
      不写 DOM 的 diff 缓存没有漏写）。
   4) 功能流程（仅当前 worktree）：手账全图打开/拖拽（rAF 合帧）、陈姨对话、
      公园前地铁站厅进出；全程收集 console.error / pageerror。

   运行：node docs/scripts/perf-verify.mjs --baseline <baselineDir> [--current <dir>]
   输出：<current>/docs/perf/perf-verify.json 与 docs/perf/shots-verify/*.png
   ========================================================= */
"use strict";

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SMOKE_DIR = "C:/Users/X1A0L1_PC/AppData/Local/Temp/lj-smoke";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const requireSmoke = createRequire(SMOKE_DIR.replace(/\/?$/, "/") + "package.json");
const { chromium } = requireSmoke("playwright-core");

function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith("--") ? true : v;
}
const CURRENT = path.resolve(String(arg("current", path.resolve(__dirname, "..", ".."))));
const BASELINE = path.resolve(String(arg("baseline", "")));
if (!BASELINE || !fs.existsSync(path.join(BASELINE, "index.html"))) {
  console.error("用法: node docs/scripts/perf-verify.mjs --baseline <baseline工作树目录> [--current <目录>]");
  process.exit(2);
}
const OUT = path.join(CURRENT, "docs", "perf");
const SHOTS = path.join(OUT, "shots-verify");
const VIEWPORT = { width: 1440, height: 900 };
const CHROME_ARGS = [
  "--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist",
  "--allow-file-access-from-files", "--disable-features=CalculateNativeWinOcclusion"
];
const POSITIONS_3D = [
  { id: "city-center", x: 1171, y: 1200, yaw: 0, minute: 480 },
  { id: "old-town", x: 773, y: 1262, yaw: 0.35, minute: 480 },
  { id: "cbd", x: 2029, y: 1240, yaw: 0.15, minute: 480 }
];
const POSITIONS_2D = POSITIONS_3D.concat([
  { id: "cbd-night", x: 2029, y: 1240, yaw: 0.15, minute: 1320 }
]);
const errors = [];
const log = (...a) => console.log(...a);

// ---------------- 帧泵 init script ----------------
function pumpScript() {
  const P = (window.__pump = { time: 0, frame: 0, queue: [], nextId: 0, frozen: false, error: null });
  const nativeRaf = window.requestAnimationFrame.bind(window);
  window.__nativeRAF = nativeRaf;
  try {
    Object.defineProperty(performance, "now", { configurable: true, value: () => P.time });
  } catch (e) { /* ignore */ }
  window.requestAnimationFrame = function (cb) {
    if (P.frozen) return 0;
    P.nextId++;
    P.queue.push({ id: P.nextId, cb });
    return P.nextId;
  };
  window.cancelAnimationFrame = function (id) {
    for (let i = 0; i < P.queue.length; i++) if (P.queue[i].id === id) { P.queue.splice(i, 1); return; }
  };
  window.__pumpFrames = function (n) {
    for (let f = 0; f < n; f++) {
      P.time += 1000 / 60;
      const q = P.queue;
      P.queue = [];
      for (let i = 0; i < q.length; i++) {
        try { q[i].cb(P.time); } catch (e) { P.error = (P.error || "") + " | " + (e && e.message); }
      }
      P.frame++;
    }
    return P.frame;
  };
  window.__freezePump = function () { P.frozen = true; return P.frame; };
  window.__clearToasts = function () {
    const t = document.getElementById("toastStack");
    if (t) t.innerHTML = "";
    const d = document.getElementById("dialogueLayer");
    if (d) d.classList.add("is-hidden");
  };
  // 固定随机序列：两边 worktree 在相同帧序列下事件完全一致
  let seed = 20240618;
  Math.random = function () {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  // 长延时（toast 自动消失等）在截图窗口内不触发，避免 DOM 抖动
  const origSetTimeout = window.setTimeout.bind(window);
  window.setTimeout = function (fn, ms) {
    const delay = (ms || 0) > 400 ? 1e9 : ms;
    return origSetTimeout.apply(window, [fn, delay].concat(Array.prototype.slice.call(arguments, 2)));
  };
}

function disableWebglScript() {
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type) {
    if (typeof type === "string" && /webgl/i.test(type)) return null;
    return orig.apply(this, arguments);
  };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---------------- 采集一个 worktree 的确定性截图 ----------------
async function capture(rootDir, label, mode) {
  const is2d = mode === "2d";
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: CHROME_ARGS });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  await context.addInitScript(pumpScript);
  if (is2d) await context.addInitScript(disableWebglScript);
  const page = await context.newPage();
  const localErrors = [];
  page.on("console", m => {
    if (m.type() !== "error") return;
    const text = m.text();
    if (is2d && (/WebGL/.test(text) || /室内渲染器初始化失败/.test(text))) return; // 预期：强制 2D
    localErrors.push("[console.error] " + text);
  });
  page.on("pageerror", e => localErrors.push("[pageerror] " + e.message));
  const files = {};
  try {
    await page.goto("file:///" + path.join(rootDir, "index.html").replace(/\\/g, "/"), { waitUntil: "load" });
    await sleep(2500);
    await page.click("#btnStart");
    await page.waitForSelector("#introGo", { state: "visible", timeout: 60000 });
    await page.click("#introGo");
    await sleep(300);
    // 固定初始状态 + 冻结人流（两边同样只更新一次，消除动画相位差）
    await page.evaluate(() => {
      const st = window.LuoJiao.state;
      st.day = 1; st.minuteOfDay = 480; st.weather = "sunny";
      st.money = 420; st.hp = 100; st.hunger = 75; st.stamina = 100; st.stage = 0;
      st.player.moving = false; st.player.facing = 0;
      if (window.Crowd3D && !window.__crowdPatched) {
        window.__crowdPatched = true;
        const orig = window.Crowd3D.update;
        let used = false;
        window.Crowd3D.update = function (dt, player, t) {
          if (used) return;
          used = true;
          return orig.call(this, 0, player, 0);
        };
      }
      window.__pumpFrames(90);
    });
    const positions = is2d ? POSITIONS_2D : POSITIONS_3D;
    for (const pos of positions) {
      await page.evaluate(p => {
        const st = window.LuoJiao.state;
        st.player.x = p.x; st.player.y = p.y;
        st.player.moving = false;
        st.minuteOfDay = p.minute;
        window.LuoJiao.setYaw(p.yaw);
        window.__pumpFrames(45);
        window.__clearToasts();
        window.__pumpFrames(2);
        window.__clearToasts();
      }, pos);
      await sleep(120);
      const file = path.join(SHOTS, `${label}-${mode}-${pos.id}.png`);
      await page.screenshot({ path: file });
      files[pos.id] = file;
    }
    // HUD DOM 与统计（最后一帧状态）
    const extra = await page.evaluate(() => {
      const hud = document.querySelector(".hud");
      const edge = document.getElementById("screenEdgeHint");
      const st = window.LuoJiao.state;
      return {
        hudHtml: hud ? hud.innerHTML : null,
        edgeHtml: edge ? edge.outerHTML : null,
        stats: window.View3D && window.View3D.stats ? window.View3D.stats() : null,
        player: { x: +st.player.x.toFixed(3), y: +st.player.y.toFixed(3) },
        minute: st.minuteOfDay,
        pumpError: window.__pump.error
      };
    });
    return { files, extra, errors: localErrors, is2d, mode, root: rootDir };
  } finally {
    await browser.close();
  }
}

// ---------------- 逐像素比较 ----------------
async function pixelCompare(pairs) {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: CHROME_ARGS });
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const results = [];
  try {
    for (const pair of pairs) {
      if (!fs.existsSync(pair.a) || !fs.existsSync(pair.b)) {
        results.push({ id: pair.id, ok: false, reason: "missing screenshot" });
        continue;
      }
      const b64a = fs.readFileSync(pair.a).toString("base64");
      const b64b = fs.readFileSync(pair.b).toString("base64");
      const r = await page.evaluate(async ([a, b, maskRects]) => {
        const decode = async (b64) => {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return createImageBitmap(new Blob([bytes], { type: "image/png" }));
        };
        const [ia, ib] = await Promise.all([decode(a), decode(b)]);
        if (ia.width !== ib.width || ia.height !== ib.height) {
          return { ok: false, reason: `size ${ia.width}x${ia.height} vs ${ib.width}x${ib.height}` };
        }
        const w = ia.width, h = ia.height;
        const cv = document.createElement("canvas");
        cv.width = w; cv.height = h;
        const g = cv.getContext("2d", { willReadFrequently: true });
        g.drawImage(ia, 0, 0);
        const da = g.getImageData(0, 0, w, h).data;
        g.clearRect(0, 0, w, h);
        g.drawImage(ib, 0, 0);
        const db = g.getImageData(0, 0, w, h).data;
        const mask = (x, y) => maskRects.some(m => x >= m.x0 && x < m.x1 && y >= m.y0 && y < m.y1);
        const diffCv = document.createElement("canvas");
        diffCv.width = w; diffCv.height = h;
        const dg = diffCv.getContext("2d");
        const dimg = dg.createImageData(w, h);
        let diffPixels = 0, diffPixelsMasked = 0, maskedPixels = 0, totalMasked = 0;
        let sumAbs = 0, maxAbs = 0;
        let minX = w, minY = h, maxX = -1, maxY = -1;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const dr = Math.abs(da[i] - db[i]);
            const dg2 = Math.abs(da[i + 1] - db[i + 1]);
            const dbb = Math.abs(da[i + 2] - db[i + 2]);
            const d = Math.max(dr, dg2, dbb);
            const isMasked = mask(x, y);
            if (isMasked) { totalMasked++; }
            if (d > 0) {
              sumAbs += dr + dg2 + dbb;
              if (d > maxAbs) maxAbs = d;
              if (isMasked) { maskedPixels++; diffPixelsMasked++; }
              else {
                diffPixels++;
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
              }
              dimg.data[i] = 255; dimg.data[i + 1] = Math.min(255, d * 4); dimg.data[i + 2] = 0; dimg.data[i + 3] = 255;
            } else {
              dimg.data[i] = da[i]; dimg.data[i + 1] = da[i + 1]; dimg.data[i + 2] = da[i + 2]; dimg.data[i + 3] = 40;
            }
          }
        }
        dg.putImageData(dimg, 0, 0);
        const drawn = diffPixels > 0;
        return {
          ok: true, width: w, height: h,
          totalPixels: w * h,
          diffPixels, diffRatioPct: +((diffPixels / (w * h)) * 100).toFixed(4),
          maskedDiffPixels: diffPixelsMasked, maskedAreaPixels: totalMasked,
          diffBBox: maxX >= 0 ? { x0: minX, y0: minY, x1: maxX, y1: maxY } : null,
          maxChannelDiff: maxAbs,
          meanChannelDiff: diffPixels ? +(sumAbs / (diffPixels * 3)).toFixed(3) : 0,
          diffImage: drawn ? diffCv.toDataURL("image/png").replace(/^data:image\/png;base64,/, "") : null
        };
      }, [b64a, b64b, pair.masks || []]);
      // 保存差异图
      if (r.ok && r.diffImage) {
        const f = path.join(SHOTS, `diff-${pair.id}.png`);
        fs.writeFileSync(f, Buffer.from(r.diffImage, "base64"));
        r.diffImageFile = path.relative(CURRENT, f).replace(/\\/g, "/");
        delete r.diffImage;
      }
      r.id = pair.id;
      results.push(r);
      log(`[diff] ${pair.id}: diff=${r.diffPixels}px (${r.diffRatioPct}%) masked=${r.maskedDiffPixels || 0} bbox=${JSON.stringify(r.diffBBox)} max=${r.maxChannelDiff}`);
    }
  } finally {
    await browser.close();
  }
  return results;
}

// ---------------- 功能流程（当前 worktree，实时 rAF） ----------------
async function runFlows() {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: CHROME_ARGS });
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const flowErrors = [];
  page.on("console", m => { if (m.type() === "error") flowErrors.push("[console.error] " + m.text()); });
  page.on("pageerror", e => flowErrors.push("[pageerror] " + e.message));
  const checks = {};
  try {
    await page.goto("file:///" + path.join(CURRENT, "index.html").replace(/\\/g, "/"), { waitUntil: "load" });
    await sleep(2500);
    await page.click("#btnStart");
    await page.waitForSelector("#introGo", { state: "visible", timeout: 45000 });
    await page.click("#introGo");
    await sleep(2200);
    checks.ready = await page.evaluate(() => !!(window.LuoJiao && window.LuoJiao.state && window.View3D && window.View3D.isReady()));
    // --- 手账全图 + 拖拽合帧 ---
    await page.evaluate(() => document.getElementById("btnMapOpen").click());
    await sleep(600);
    checks.journal = await page.evaluate(() => new Promise(resolve => {
      const cv = document.getElementById("journalMapCanvas");
      if (!cv) { resolve({ ok: false }); return; }
      const r = cv.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const orig = window.MapSystem.drawJournalMapBase;
      let renders = 0;
      window.MapSystem.drawJournalMapBase = function () { renders++; return orig.apply(this, arguments); };
      const ev = (t, x, y) => cv.dispatchEvent(new PointerEvent(t, {
        bubbles: true, cancelable: true, pointerId: 3, pointerType: "mouse", isPrimary: true,
        clientX: x, clientY: y, buttons: t === "pointerup" ? 0 : 1
      }));
      const t0 = performance.now();
      ev("pointerdown", cx, cy);
      for (let i = 1; i <= 30; i++) ev("pointermove", cx + i * 2, cy + i);
      const syncMs = performance.now() - t0;
      ev("pointerup", cx + 60, cy + 30);
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => {
        window.MapSystem.drawJournalMapBase = orig;
        resolve({ ok: true, canvasW: cv.width, canvasH: cv.height, pointerMoves: 30, syncMs: +syncMs.toFixed(2), rendersDuringDrag: renders });
      }, 60)));
    }));
    await page.screenshot({ path: path.join(SHOTS, "flow-journal.png") });
    await page.keyboard.press("Escape");
    await sleep(400);
    // --- 陈姨对话 ---
    await page.evaluate(() => { window.LuoJiao.teleport(2212, 975); window.LuoJiao.openPoi("chenyi"); });
    await sleep(700);
    checks.dialogue = await page.evaluate(() => {
      const layer = document.getElementById("dialogueLayer");
      const open = !!layer && !layer.classList.contains("is-hidden");
      const opts = document.querySelectorAll(".dialogue-option").length;
      const text = (document.getElementById("dialogueText") || {}).textContent || "";
      return { open, optionCount: opts, textLen: text.length };
    });
    await page.screenshot({ path: path.join(SHOTS, "flow-dialogue.png") });
    await page.evaluate(() => { const b = document.querySelector(".dialogue-option"); if (b) b.click(); });
    await sleep(500);
    await page.keyboard.press("Escape");
    await sleep(400);
    // --- 地铁站厅 ---
    await page.evaluate(() => {
      window.LuoJiao.teleport(1054, 1065);
      window.LuoJiao.openPoi("transit_gongyuanqian");
      window.LuoJiao.openPoi("transit_gongyuanqian");
    });
    await sleep(1600);
    checks.metroHall = await page.evaluate(() => ({
      interior: window.LuoJiao.interiorInfo(),
      metro: window.LuoJiao.metroState()
    }));
    await page.screenshot({ path: path.join(SHOTS, "flow-metro-hall.png") });
    await page.evaluate(() => { try { window.LuoJiao.leaveInterior(); } catch (e) { } });
    await sleep(600);
    checks.metroLeft = await page.evaluate(() => window.LuoJiao.interiorInfo());
    checks.hudConsistency = await page.evaluate(() => {
      // HUD 数值应与 state 一致（diff 缓存不得漏写）
      const st = window.LuoJiao.state;
      const $ = (id) => document.getElementById(id);
      return {
        money: $("clockMoney").textContent === String(Math.round(st.money)),
        hp: $("hpNum").textContent === String(Math.ceil(Math.max(0, Math.min(100, st.hp)))),
        clockTime: /^\d\d:\d\d$/.test($("clockTime").textContent),
        district: ($("districtLabel") || {}).textContent !== undefined
      };
    });
  } finally {
    await browser.close();
  }
  return { checks, errors: flowErrors };
}

// ---------------- 主流程 ----------------
(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const report = {
    startedAt: new Date().toISOString(),
    baseline: BASELINE, current: CURRENT,
    env: { chrome: CHROME, headless: true, viewport: [VIEWPORT.width, VIEWPORT.height] },
    capture: {}, pixelDiff: [], hudDom: {}, flows: null, errors
  };
  try {
    log("[capture] baseline 3d ...");
    const b3d = await capture(BASELINE, "base", "3d");
    log("[capture] current 3d ...");
    const c3d = await capture(CURRENT, "cur", "3d");
    log("[capture] baseline 2d ...");
    const b2d = await capture(BASELINE, "base", "2d");
    log("[capture] current 2d ...");
    const c2d = await capture(CURRENT, "cur", "2d");
    report.capture = {
      baseline3d: { errors: b3d.errors, stats: b3d.extra.stats, pumpError: b3d.extra.pumpError },
      current3d: { errors: c3d.errors, stats: c3d.extra.stats, pumpError: c3d.extra.pumpError },
      baseline2d: { errors: b2d.errors, pumpError: b2d.extra.pumpError },
      current2d: { errors: c2d.errors, pumpError: c2d.extra.pumpError }
    };
    // 掩膜：小地图（呼吸光环动画相位）区域
    const maskOf = async (file) => {
      // 用最后一张截图对应页面不方便，直接用固定坐标 (minimap 面板位于右上)
      // 由截图尺寸 1440x900：右上小地图 canvas 约 x 1180-1420, y 10-300
      return [{ x0: 1170, y0: 0, x1: 1440, y1: 310 }];
    };
    const masks3d = await Promise.resolve([{ x0: 1170, y0: 0, x1: 1440, y1: 310 }]);
    const masks2d = masks3d;
    const pairs = [];
    for (const pos of POSITIONS_3D) pairs.push({ id: `3d-${pos.id}`, a: b3d.files[pos.id], b: c3d.files[pos.id], masks: masks3d });
    for (const pos of POSITIONS_2D) pairs.push({ id: `2d-${pos.id}`, a: b2d.files[pos.id], b: c2d.files[pos.id], masks: masks2d });
    log("[diff] pixel compare ...");
    report.pixelDiff = await pixelCompare(pairs);
    // HUD DOM 一致性（最后一帧）
    report.hudDom = {
      baselineLen: b3d.extra.hudHtml ? b3d.extra.hudHtml.length : 0,
      currentLen: c3d.extra.hudHtml ? c3d.extra.hudHtml.length : 0,
      identical: b3d.extra.hudHtml === c3d.extra.hudHtml,
      baselineSample: b3d.extra.hudHtml ? b3d.extra.hudHtml.slice(0, 400) : null,
      currentSample: c3d.extra.hudHtml ? c3d.extra.hudHtml.slice(0, 400) : null,
      baselinePlayer: b3d.extra.player, currentPlayer: c3d.extra.player,
      baselineMinute: b3d.extra.minute, currentMinute: c3d.extra.minute
    };
    log(`[hud] identical=${report.hudDom.identical} baseLen=${report.hudDom.baselineLen} curLen=${report.hudDom.currentLen}`);
    log("[flows] ...");
    report.flows = await runFlows();
  } catch (err) {
    errors.push("[fatal] " + (err && err.stack || err));
    console.error(err);
  }
  report.finishedAt = new Date().toISOString();
  report.summary = {
    pixelPairs: report.pixelDiff.length,
    pixelPairsIdentical: report.pixelDiff.filter(p => p.ok && p.diffPixels === 0).length,
    pixelPairsOk: report.pixelDiff.filter(p => p.ok).length,
    hudIdentical: report.hudDom.identical,
    flowErrors: report.flows ? report.flows.errors.length : null,
    captureErrors: Object.values(report.capture || {}).reduce((s, c) => s + ((c && c.errors && c.errors.length) || 0), 0),
    fatalErrors: errors.length
  };
  const file = path.join(OUT, "perf-verify.json");
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  log(`\n[report] ${file}`);
  log(`[summary] ${JSON.stringify(report.summary)}`);
  process.exitCode = report.summary.fatalErrors || report.summary.flowErrors || report.summary.captureErrors ? 1 : 0;
})();
