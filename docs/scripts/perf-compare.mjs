#!/usr/bin/env node
/* =========================================================
   task-21 / S5 perf —— 基线 vs 优化后 同进程交替 A/B 对比脚本
   ---------------------------------------------------------
   性能测试机的帧率会受其他任务 / GPU 争用影响，两次独立运行可能相差 ±30%。
   本脚本把「基线 worktree」与「优化后 worktree」各跑在一个并行的无头 Chrome 里，
   在同一时间窗口内交替采样相同机位（A→B→A→B…），用中位数报告相对差异，
   把时变噪声抵消掉。

   运行：node docs/scripts/perf-compare.mjs --baseline <baselineDir> [--current <dir>]
   输出：<current>/docs/perf/perf-compare.json（含每个机位的 A/B 中位数与变化率）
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
  console.error("用法: node docs/scripts/perf-compare.mjs --baseline <baseline工作树目录> [--current <目录>]");
  process.exit(2);
}
const OUT = path.join(CURRENT, "docs", "perf");
const SECONDS = Number(arg("seconds", 8));
const ROUNDS = Number(arg("rounds", 2));
const POSITIONS = [
  { id: "city-center", name: "城中心·北京路", x: 1171, y: 1200, yaw: 0 },
  { id: "old-town", name: "老城·上下九", x: 773, y: 1262, yaw: 0.35 },
  { id: "cbd", name: "珠江新城·花城广场", x: 2029, y: 1240, yaw: 0.15 }
];
const VIEWPORT = { width: 1440, height: 900 };
const errors = [];
const round1 = (v) => typeof v === "number" && isFinite(v) ? +v.toFixed(2) : v;
const log = (...a) => console.log(...a);

const probeScript = () => {
  const P = (window.__perf = {
    frames: 0, appCb: 0, appMs: 0, domText: 0, times: {}, counts: {},
    grad: 0, drawImage: 0, fillRect: 0, mo: { attr: 0, child: 0, text: 0 }
  });
  const nativeRAF = window.requestAnimationFrame.bind(window);
  window.__nativeRAF = nativeRAF;
  window.requestAnimationFrame = function (cb) {
    return nativeRAF(function (t) {
      P.frames++;
      if (cb && cb.__perfSampler) { cb(t); return; }
      const s = performance.now();
      try { cb(t); } finally { const d = performance.now() - s; P.appCb++; P.appMs += d; }
    });
  };
  const tdesc = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
  Object.defineProperty(Node.prototype, "textContent", {
    configurable: true, get: tdesc.get,
    set(v) { P.domText++; tdesc.set.call(this, v); }
  });
  const C = CanvasRenderingContext2D.prototype;
  ["createRadialGradient", "createLinearGradient"].forEach(k => {
    const o = C[k];
    if (o) C[k] = function () { P.grad++; return o.apply(this, arguments); };
  });
  ["drawImage", "fillRect"].forEach(k => {
    const o = C[k];
    if (o) C[k] = function () { P[k]++; return o.apply(this, arguments); };
  });
  const mo = new MutationObserver(recs => {
    for (const r of recs) {
      if (r.type === "attributes") P.mo.attr++;
      else if (r.type === "childList") P.mo.child++;
    }
  });
  window.addEventListener("DOMContentLoaded", () => mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }));
  window.__perfSnap = () => ({
    frames: P.frames, appCb: P.appCb, appMs: P.appMs, domText: P.domText,
    times: JSON.parse(JSON.stringify(P.times)), counts: JSON.parse(JSON.stringify(P.counts)),
    grad: P.grad, drawImage: P.drawImage, fillRect: P.fillRect, mo: { ...P.mo }
  });
  window.__perfReset = () => { P.domText = 0; P.mo.attr = 0; P.mo.child = 0; };
  window.__install = () => {
    const T = window.THREE;
    if (!T) return { ok: false };
    const Orig = T.WebGLRenderer;
    function Wrapped(canvas, opts) {
      const r = new Orig(canvas, opts);
      const orig = r.render;
      r.render = function (scene, camera) {
        window.__perfScene = scene;
        const s = performance.now();
        const res = orig.call(this, scene, camera);
        P.times.glRender = (P.times.glRender || 0) + performance.now() - s;
        P.counts.glRender = (P.counts.glRender || 0) + 1;
        return res;
      };
      return r;
    }
    Wrapped.prototype = Orig.prototype;
    T.WebGLRenderer = Wrapped;
    const tm = (obj, name, key) => {
      if (!obj || typeof obj[name] !== "function") return;
      const o = obj[name];
      obj[name] = function () {
        const s = performance.now();
        try { return o.apply(this, arguments); } finally { P.times[key] = (P.times[key] || 0) + performance.now() - s; P.counts[key] = (P.counts[key] || 0) + 1; }
      };
    };
    tm(window.View3D, "render", "view3dRender");
    tm(window.Crowd3D, "update", "crowdUpdate");
    tm(window.Npcs3D, "update", "npcsUpdate");
    tm(window.MapSystem, "drawMinimap", "drawMinimap");
    return { ok: true };
  };
};

const CHROME_ARGS = [
  "--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist",
  "--allow-file-access-from-files", "--disable-features=CalculateNativeWinOcclusion"
];

async function launchTree(rootDir, label) {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: CHROME_ARGS });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  await context.addInitScript(probeScript);
  const page = await context.newPage();
  page.on("console", m => { if (m.type() === "error") errors.push(`[${label}] ` + m.text()); });
  page.on("pageerror", e => errors.push(`[${label}] pageerror: ` + e.message));
  await page.goto("file:///" + path.join(rootDir, "index.html").replace(/\\/g, "/"), { waitUntil: "load" });
  await page.waitForTimeout(2200);
  const probe = await page.evaluate(() => window.__install());
  await page.click("#btnStart");
  await page.waitForSelector("#introGo", { state: "visible", timeout: 60000 });
  await page.click("#introGo");
  await page.waitForTimeout(2000);
  const ready = await page.evaluate(() => !!(window.View3D && window.View3D.isReady()));
  return { browser, page, ready, probe, label };
}

async function samplePos(ctx, pos, seconds) {
  await ctx.page.evaluate(p => {
    const st = window.LuoJiao.state;
    st.player.x = p.x; st.player.y = p.y;
    st.player.moving = false;
    window.LuoJiao.state.player.facing = 0;
  }, pos);
  await ctx.page.evaluate(y => window.LuoJiao.setYaw(y), pos.yaw);
  await ctx.page.waitForTimeout(700);
  const b = await ctx.page.evaluate(() => window.__perfSnap());
  const raf = await ctx.page.evaluate(secs => new Promise(resolve => {
    const iv = [];
    let last = performance.now();
    const t0 = last;
    function tick(t) {
      iv.push(t - last); last = t;
      if (t - t0 < secs * 1000) { tick.__perfSampler = true; window.__nativeRAF.call(window, tick); }
      else {
        iv.sort((a, b) => a - b);
        resolve({
          fps: +(iv.length / ((t - t0) / 1000)).toFixed(1),
          frameCount: iv.length,
          medianFrameMs: +iv[iv.length >> 1].toFixed(2)
        });
      }
    }
    tick.__perfSampler = true;
    window.__nativeRAF.call(window, tick);
  }), seconds);
  const a = await ctx.page.evaluate(() => {
    const snap = window.__perfSnap();
    const st = window.View3D.stats ? window.View3D.stats() : null;
    let sceneObjects = null;
    if (window.__perfScene) {
      let n = 0; window.__perfScene.traverse(() => { n++; });
      sceneObjects = n;
    }
    return { snap, stats: st, sceneObjects };
  });
  const n = Math.max(1, a.snap.appCb - b.appCb);
  const dc = (k) => (a.snap.counts[k] || 0) - (b.counts[k] || 0);
  const dt = (k) => (a.snap.times[k] || 0) - (b.times[k] || 0);
  return {
    fps: raf.fps,
    medianFrameMs: raf.medianFrameMs,
    appMsPerFrame: round1((a.snap.appMs - b.appMs) / n),
    view3dMsPerFrame: round1(dc("view3dRender") ? dt("view3dRender") / dc("view3dRender") : 0),
    glRenderMsPerFrame: round1(dc("glRender") ? dt("glRender") / dc("glRender") : 0),
    crowdMsPerFrame: round1(dc("crowdUpdate") ? dt("crowdUpdate") / dc("crowdUpdate") : 0),
    calls: a.stats ? a.stats.calls : null,
    triangles: a.stats ? a.stats.triangles : null,
    geometries: a.stats ? a.stats.geometries : null,
    textures: a.stats ? a.stats.textures : null,
    sceneObjects: a.sceneObjects,
    domTextWrites: a.snap.domText - b.domText,
    attrMutations: a.snap.mo.attr - b.mo.attr,
    canvasGradients: a.snap.grad - b.grad
  };
}

async function hudWindow(ctx, seconds) {
  await ctx.page.evaluate(() => { window.LuoJiao.teleport(1171, 1200); window.LuoJiao.setYaw(0); window.__perfReset(); });
  await ctx.page.waitForTimeout(400);
  const b = await ctx.page.evaluate(() => window.__perfSnap());
  await ctx.page.waitForTimeout(seconds * 1000);
  const a = await ctx.page.evaluate(() => window.__perfSnap());
  return {
    domTextWritesPerSec: +((a.domText - b.domText) / seconds).toFixed(1),
    attrMutationsPerSec: +(((a.mo.attr - b.mo.attr)) / seconds).toFixed(1),
    drawMinimapCalls: (a.counts.drawMinimap || 0) - (b.counts.drawMinimap || 0),
    gradientsPerSec: +((a.grad - b.grad) / seconds).toFixed(1)
  };
}

async function cpu2d(ctxA, ctxB, rounds) {
  const benchOne = (ctx) => ctx.page.evaluate(() => {
    const M = window.MapSystem;
    const st = window.LuoJiao.state;
    const cam = window.LuoJiao.camera;
    const cv = document.getElementById("worldCanvas");
    const g = cv.getContext("2d");
    const w = window.innerWidth, h = window.innerHeight;
    const day = { minutes: 600, hour: 10, night: 0, warmth: 0 };
    const night = { minutes: 1320, hour: 22, night: 1, warmth: 0 };
    function bench(f, n) {
      n = n || 30;
      f();
      const arr = [];
      for (let i = 0; i < n; i++) { const s = performance.now(); f(); arr.push(performance.now() - s); }
      arr.sort((a, b) => a - b);
      return +arr[arr.length >> 1].toFixed(3);
    }
    return {
      drawWorldDay: bench(() => M.drawWorld(g, cam, cam.zoom, day, w, h)),
      drawWorldNight: bench(() => M.drawWorld(g, cam, cam.zoom, night, w, h)),
      drawNightGlow: bench(() => M.drawNightGlow(g, cam, cam.zoom, w, h, 1)),
      drawMinimap: bench(() => M.drawMinimap(document.getElementById("minimapCanvas"), st, st.player, cam, cam.zoom, null), 25)
    };
  });
  const samples = {};
  for (let r = 0; r < rounds; r++) {
    const a = await benchOne(ctxA);
    const b = await benchOne(ctxB);
    for (const k of Object.keys(a)) {
      (samples[k] || (samples[k] = { baseline: [], current: [] }));
      samples[k].baseline.push(a[k]);
      samples[k].current.push(b[k]);
    }
  }
  const res = {};
  for (const k of Object.keys(samples)) {
    const a = medianOf(samples[k].baseline);
    const b = medianOf(samples[k].current);
    res[k] = { baseline: a, current: b, changePct: a ? +(((b - a) / a) * 100).toFixed(1) : null };
  }
  return res;
}

function medianOf(list) {
  const v = list.filter(x => typeof x === "number" && isFinite(x)).sort((a, b) => a - b);
  return v.length ? v[v.length >> 1] : null;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const report = {
    startedAt: new Date().toISOString(),
    current: CURRENT, baseline: BASELINE,
    env: { chrome: CHROME, headless: true, viewport: [VIEWPORT.width, VIEWPORT.height], seconds: SECONDS, rounds: ROUNDS },
    positions: [], hud: null, cpu2d: null, errors
  };
  let A = null, B = null;
  try {
    log(`[launch] baseline=${BASELINE}`);
    A = await launchTree(BASELINE, "base");
    log(`[launch] current=${CURRENT}`);
    B = await launchTree(CURRENT, "after");
    log(`[ready] baseline=${A.ready} current=${B.ready}`);
    const samplesByPos = {};
    for (let round = 0; round < ROUNDS; round++) {
      for (const pos of POSITIONS) {
        const sa = await samplePos(A, pos, SECONDS);
        const sb = await samplePos(B, pos, SECONDS);
        (samplesByPos[pos.id] || (samplesByPos[pos.id] = { base: [], after: [] }));
        samplesByPos[pos.id].base.push(sa);
        samplesByPos[pos.id].after.push(sb);
        log(`[r${round + 1}] ${pos.id}: base fps=${sa.fps} app=${sa.appMsPerFrame}ms calls=${sa.calls} | after fps=${sb.fps} app=${sb.appMsPerFrame}ms calls=${sb.calls}`);
      }
    }
    for (const pos of POSITIONS) {
      const g = samplesByPos[pos.id];
      const base = {}, after = {};
      for (const key of ["fps", "medianFrameMs", "appMsPerFrame", "view3dMsPerFrame", "glRenderMsPerFrame", "crowdMsPerFrame", "calls", "triangles", "geometries", "textures", "sceneObjects", "domTextWrites", "attrMutations", "canvasGradients"]) {
        base[key] = medianOf(g.base.map(s => s[key]));
        after[key] = medianOf(g.after.map(s => s[key]));
      }
      const pct = (a, b) => (a && typeof a === "number" && typeof b === "number") ? +(((b - a) / a) * 100).toFixed(1) : null;
      report.positions.push({
        id: pos.id, name: pos.name,
        baseline: base, current: after,
        changePct: {
          fps: pct(base.fps, after.fps),
          appMsPerFrame: pct(base.appMsPerFrame, after.appMsPerFrame),
          view3dMsPerFrame: pct(base.view3dMsPerFrame, after.view3dMsPerFrame),
          glRenderMsPerFrame: pct(base.glRenderMsPerFrame, after.glRenderMsPerFrame),
          crowdMsPerFrame: pct(base.crowdMsPerFrame, after.crowdMsPerFrame),
          calls: pct(base.calls, after.calls),
          triangles: pct(base.triangles, after.triangles),
          geometries: pct(base.geometries, after.geometries),
          sceneObjects: pct(base.sceneObjects, after.sceneObjects),
          domTextWrites: pct(base.domTextWrites, after.domTextWrites),
          attrMutations: pct(base.attrMutations, after.attrMutations),
          canvasGradients: pct(base.canvasGradients, after.canvasGradients)
        }
      });
    }
    report.hud = { baseline: await hudWindow(A, 8), current: await hudWindow(B, 8) };
    log(`[hud] base text/s=${report.hud.baseline.domTextWritesPerSec} attr/s=${report.hud.baseline.attrMutationsPerSec} | after text/s=${report.hud.current.domTextWritesPerSec} attr/s=${report.hud.current.attrMutationsPerSec}`);
    report.cpu2d = await cpu2d(A, B, 2);
    log(`[cpu2d] drawWorldDay ${JSON.stringify(report.cpu2d.drawWorldDay)}`);
    log(`[cpu2d] drawNightGlow ${JSON.stringify(report.cpu2d.drawNightGlow)}`);
  } catch (err) {
    errors.push("[fatal] " + (err && err.stack || err));
    console.error(err);
  } finally {
    if (A) await A.browser.close().catch(() => { });
    if (B) await B.browser.close().catch(() => { });
  }
  report.finishedAt = new Date().toISOString();
  const file = path.join(OUT, "perf-compare.json");
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  log(`\n[report] ${file}`);
  log(`[errors] ${errors.length}`);
  errors.slice(0, 10).forEach(e => log("  " + e));
  process.exitCode = errors.length ? 1 : 0;
})();
