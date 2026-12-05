#!/usr/bin/env node
/* =========================================================
   task-21 / S5 perf —— 性能基线 / 复测脚本（playwright-core）
   ---------------------------------------------------------
   在 file:// 下打开本 worktree 的 index.html，走「#btnStart → #introGo」进入游戏，
   在 3 个固定机位（城中心·北京路 / 老城·上下九 / 珠江新城·花城广场）各采样 N 秒：
     · rAF 帧数 / 帧间隔中位数 / p95（帧率）
     · renderer.info.render.calls / triangles / geometries / textures / programs
     · scene.children 数 / 场景对象数 / Mesh / InstancedMesh 数
     · 主循环回调耗时（per-frame 主线程 JS 耗时，含 drawScene）
     · View3D.render / WebGL render / Crowd3D.update / Npcs3D.update CPU 耗时
     · 每帧 new Color / Matrix4 / Vector3 / Vector2 / Quaternion 次数
     · HUD：updateHUD 调用次数（= drawMinimap 调用数）、DOM textContent 写入数、
       innerHTML 写入数、MutationObserver 结构变更数
     · 2D 底图路径 CPU 微基准：drawWorld / drawNightGlow / drawMinimap（同步 N 次平均）
     · 手账大图拖拽：30 个 pointermove 触发的大图重绘次数与主线程阻塞时长
     · 2D fallback 模式（禁用 WebGL）3 机位帧率与 drawWorld/drawNightGlow 每帧耗时
   结果写入 <root>/docs/perf/perf-<tag>.json，截图写入 <root>/docs/perf/shots-<tag>/。

   运行：node docs/scripts/perf-baseline.mjs --tag baseline [--seconds 10] [--mode 3d|2d|both]
   说明：
     · Chrome 用系统安装路径；playwright-core 从本机 smoke 环境加载。
     · measure 机器可能有其他任务并行，帧率受 GPU/CPU 争用影响；--tag 前后对比时
       建议用 docs/scripts/perf-compare.mjs 做同机位交替 A/B（消除时变噪声）。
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

// ---- 参数 ----
function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith("--") ? true : v;
}
const ROOT = path.resolve(String(arg("root", path.resolve(__dirname, "..", ".."))));
const INDEX = path.join(ROOT, "index.html");
const OUT = path.resolve(String(arg("out", path.join(ROOT, "docs", "perf"))));
const TAG = String(arg("tag", "baseline"));
const SECONDS = Number(arg("seconds", 10));
const MODE = String(arg("mode", "both"));
const SKIP_SHOTS = !!arg("skip-shots", false);
const VIEWPORT = { width: 1440, height: 900 };
const DPR = 1;

// 3 个固定机位（世界坐标 = world.js 画布坐标；yaw 0 = 朝北 = -z）
const POSITIONS = [
  { id: "city-center", name: "城中心·北京路", x: 1171, y: 1200, yaw: 0 },
  { id: "old-town", name: "老城·上下九", x: 773, y: 1262, yaw: 0.35 },
  { id: "cbd", name: "珠江新城·花城广场", x: 2029, y: 1240, yaw: 0.15 }
];
const NIGHT_POSITION = { id: "cbd-night", name: "珠江新城·夜景 22:00", x: 2029, y: 1240, yaw: 0.15, night: true };

const errors = [];
let expect2d = false; // 2D fallback 模式下，WebGL 初始化失败是预期行为
function log(...a) { console.log(...a); }
function nowIso() { return new Date().toISOString(); }
function round(v, n = 3) { return typeof v === "number" && isFinite(v) ? +v.toFixed(n) : v; }

// ---------------------------------------------------------
// init script（页面脚本之前注入）：rAF 计时 / DOM 写入计数
// ---------------------------------------------------------
function initScript() {
  const P = (window.__perf = {
    frames: 0, appCb: 0, appMs: 0, appMax: 0,
    domText: 0, domHTML: 0,
    newCounts: {},
    times: {}, counts: {},
    gradCreated: 0, drawImage: 0, fillRect: 0, fillText: 0
  });
  const nativeRAF = window.requestAnimationFrame.bind(window);
  window.__nativeRAF = nativeRAF;
  window.requestAnimationFrame = function (cb) {
    return nativeRAF(function (t) {
      P.frames++;
      if (cb && cb.__perfSampler) { cb(t); return; }
      const s = performance.now();
      try { cb(t); } finally {
        const d = performance.now() - s;
        P.appCb++; P.appMs += d; if (d > P.appMax) P.appMax = d;
      }
    });
  };
  // HUD/任意 DOM 文本写入计数（诊断用；不改行为）
  const tdesc = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
  if (tdesc && tdesc.set) {
    Object.defineProperty(Node.prototype, "textContent", {
      configurable: true,
      get: tdesc.get,
      set(v) { P.domText++; tdesc.set.call(this, v); }
    });
  }
  const edesc = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
  if (edesc && edesc.set) {
    Object.defineProperty(Element.prototype, "innerHTML", {
      configurable: true,
      get: edesc.get,
      set(v) { P.domHTML++; edesc.set.call(this, v); }
    });
  }
  // 2D 渐变 / 绘制次数（诊断 2D 路径的每帧新对象/绘制量）
  const C = CanvasRenderingContext2D.prototype;
  ["createRadialGradient", "createLinearGradient", "createConicGradient"].forEach(k => {
    if (!C[k]) return;
    const o = C[k];
    C[k] = function () { P.gradCreated++; return o.apply(this, arguments); };
  });
  ["drawImage", "fillRect", "fillText"].forEach(k => {
    const o = C[k];
    if (!o) return;
    C[k] = function () { P[k]++; return o.apply(this, arguments); };
  });
  window.__perfSnap = function () {
    return {
      frames: P.frames, appCb: P.appCb, appMs: P.appMs, appMax: P.appMax,
      domText: P.domText, domHTML: P.domHTML,
      newCounts: JSON.parse(JSON.stringify(P.newCounts)),
      times: JSON.parse(JSON.stringify(P.times)),
      counts: JSON.parse(JSON.stringify(P.counts)),
      gradCreated: P.gradCreated, drawImage: P.drawImage, fillRect: P.fillRect, fillText: P.fillText
    };
  };
  window.__perfResetWindow = function () {
    P.domText = 0; P.domHTML = 0;
    window.__perfMO.n = 0; window.__perfMO.attr = 0; window.__perfMO.child = 0; window.__perfMO.text = 0;
  };
  const mo = new MutationObserver(recs => {
    for (const r of recs) {
      window.__perfMO.n += r.addedNodes.length + r.removedNodes.length;
      if (r.type === "attributes") window.__perfMO.attr++;
      else if (r.type === "childList") window.__perfMO.child++;
      else if (r.type === "characterData") window.__perfMO.text++;
    }
  });
  window.__perfMO = { n: 0, attr: 0, child: 0, text: 0, mo };
  window.addEventListener("DOMContentLoaded", () => {
    mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
}

// ---------------------------------------------------------
// 页面内安装探针（THREE 已加载、游戏未开始）
// ---------------------------------------------------------
function installProbe() {
  const P = window.__perf;
  const T = window.THREE;
  if (!T) return { ok: false, reason: "no THREE" };
  // 1) 场景/渲染器捕获 + GL render CPU 计时
  const OrigRenderer = T.WebGLRenderer;
  function Wrapped(canvas, opts) {
    const r = new OrigRenderer(canvas, opts);
    const orig = r.render;
    r.render = function (scene, camera) {
      window.__perfScene = scene; window.__perfCamera = camera; window.__perfRenderer = r;
      const s = performance.now();
      const res = orig.call(this, scene, camera);
      P.times.glRender = (P.times.glRender || 0) + performance.now() - s;
      P.counts.glRender = (P.counts.glRender || 0) + 1;
      return res;
    };
    // draw call 归因（只在一个采样帧开启）
    const origRBD = r.renderBufferDirect;
    if (origRBD) {
      r.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
        const probe = window.__perfDrawProbe;
        if (probe && probe.on) {
          const col = material && material.color && material.color.getHexString ? material.color.getHexString() : "map";
          const key = (object.isInstancedMesh ? "Instanced" : object.isLine ? "Line" : "Mesh") + "|" + (material && material.type || "?") + "|" + col;
          probe.groups[key] = (probe.groups[key] || 0) + 1;
          const idx = geometry && geometry.index ? geometry.index.count : (geometry && geometry.attributes.position ? geometry.attributes.position.count : 0);
          probe.tris[key] = (probe.tris[key] || 0) + idx / 3 * (object.count || 1);
        }
        return origRBD.call(this, camera, scene, geometry, material, object, group);
      };
    }
    return r;
  }
  Wrapped.prototype = OrigRenderer.prototype;
  T.WebGLRenderer = Wrapped;
  // 2) 临时对象计数（每帧 new xxx 次数）
  ["Color", "Matrix4", "Vector3", "Vector2", "Quaternion", "Euler", "Frustum", "Box3", "Raycaster"].forEach(name => {
    const O = T[name];
    if (!O) return;
    function W(...a) { P.newCounts["new" + name] = (P.newCounts["new" + name] || 0) + 1; return new O(...a); }
    W.prototype = O.prototype;
    try { T[name] = W; } catch (e) { /* ignore */ }
  });
  // 3) 关键函数 CPU 计时
  function timeMethod(obj, name, key) {
    if (!obj || typeof obj[name] !== "function") return;
    const orig = obj[name];
    obj[name] = function () {
      const s = performance.now();
      try { return orig.apply(this, arguments); } finally {
        P.times[key] = (P.times[key] || 0) + performance.now() - s;
        P.counts[key] = (P.counts[key] || 0) + 1;
      }
    };
  }
  timeMethod(window.View3D, "render", "view3dRender");
  timeMethod(window.View3D, "build", "view3dBuild");
  timeMethod(window.Crowd3D, "update", "crowdUpdate");
  timeMethod(window.Npcs3D, "update", "npcsUpdate");
  const M = window.MapSystem;
  timeMethod(M, "build", "mapBuild");
  timeMethod(M, "ensurePoiAccess", "poiAccess");
  timeMethod(M, "drawWorld", "drawWorld");
  timeMethod(M, "drawNightGlow", "drawNightGlow");
  timeMethod(M, "drawMinimap", "drawMinimap");
  timeMethod(M, "drawJournalMapBase", "drawJournalBase");
  timeMethod(M, "updateAmbient", "updateAmbient");
  window.__perfDrawProbe = { on: false, groups: {}, tris: {} };
  return { ok: true, hasView3D: !!window.View3D, hasMap: !!M };
}

// ---------------------------------------------------------
// 启动浏览器 + 进入游戏
// ---------------------------------------------------------
const CHROME_ARGS = [
  "--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist",
  "--allow-file-access-from-files", "--disable-features=CalculateNativeWinOcclusion"
];

async function launch(extraArgs, initExtra) {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: CHROME_ARGS.concat(extraArgs || []) });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DPR });
  await context.addInitScript(initScript);
  if (initExtra) await context.addInitScript(initExtra);
  const page = await context.newPage();
  page.on("console", m => {
    if (m.type() === "error") {
      const text = m.text();
      // 2D fallback 模式预期：View3D/Interior3D 初始化失败（本意即禁用 WebGL）
      if (expect2d && (/WebGL/.test(text) || /室内渲染器初始化失败/.test(text))) {
        errors.push("[expected-2d-fallback] " + text);
      } else errors.push("[console.error] " + text);
    }
  });
  page.on("pageerror", e => errors.push("[pageerror] " + e.message));
  return { browser, context, page };
}

async function startGame(page, measureStartup) {
  const t0 = Date.now();
  await page.goto("file:///" + INDEX.replace(/\\/g, "/"), { waitUntil: "load" });
  await page.waitForTimeout(2200);
  const probe = await page.evaluate(installProbe);
  if (!probe.ok) throw new Error("probe install failed: " + JSON.stringify(probe));
  // 记录「点击开始 → 世界构建完成（开场出现）」以及「走下站台 → 进入 playing」
  const clickAt = Date.now();
  await page.click("#btnStart");
  await page.waitForSelector("#introGo", { state: "visible", timeout: 45000 });
  const builtMs = Date.now() - clickAt;
  const goAt = Date.now();
  await page.click("#introGo");
  await page.waitForFunction(() => !!(window.LuoJiao && window.LuoJiao.state && window.LuoJiao.state.phase === "playing"), { timeout: 15000 }).catch(() => { });
  await page.waitForTimeout(1400);
  const readyMs = Date.now() - clickAt;
  const info = await page.evaluate(() => ({
    ready: !!(window.View3D && window.View3D.isReady()),
    state: !!window.LuoJiao.state,
    day: window.LuoJiao.state ? window.LuoJiao.state.day : null,
    minute: window.LuoJiao.state ? Math.round(window.LuoJiao.state.minuteOfDay) : null,
    viewport: [window.innerWidth, window.innerHeight],
    dpr: window.devicePixelRatio,
    buildTimings: (() => {
      const P = window.__perf;
      return {
        mapBuildMs: +(P.times.mapBuild || 0).toFixed(0),
        poiAccessMs: +(P.times.poiAccess || 0).toFixed(0),
        view3dBuildMs: +(P.times.view3dBuild || 0).toFixed(0)
      };
    })()
  }));
  return { readyMs, builtMs, phaseReadyMs: readyMs - (goAt - clickAt), clickAt, loadMs: clickAt - t0, info };
}

// ---------------------------------------------------------
// 采样一个机位
// ---------------------------------------------------------
async function samplePosition(page, pos, seconds, use3d) {
  await page.evaluate(p => {
    const st = window.LuoJiao.state;
    st.player.x = p.x; st.player.y = p.y;
    if (p.night) st.minuteOfDay = 22 * 60;
    window.LuoJiao.state.player.moving = false;
  }, pos);
  await page.evaluate(yaw => window.LuoJiao.setYaw(yaw), pos.yaw);
  await page.waitForTimeout(900);

  // 开启 draw call 归因，取一帧
  const attr = await page.evaluate(() => new Promise(resolve => {
    const probe = window.__perfDrawProbe;
    probe.groups = {}; probe.tris = {};
    probe.on = true;
    window.__nativeRAF(function () {
      probe.on = false;
      const gs = Object.entries(probe.groups).sort((a, b) => b[1] - a[1]);
      resolve({
        total: gs.reduce((s, x) => s + x[1], 0),
        top: gs.slice(0, 24).map(([k, v]) => ({ key: k, calls: v, tris: Math.round(probe.tris[k] || 0) }))
      });
    });
  }));

  // 清空测量窗口
  await page.evaluate(() => { window.__perfResetWindow(); window.__perfSnap(); });
  const before = await page.evaluate(() => window.__perfSnap());

  const rafStats = await page.evaluate(secs => new Promise(resolve => {
    const iv = [];
    let last = performance.now();
    const t0 = last;
    function tick(t) {
      iv.push(t - last); last = t;
      if (t - t0 < secs * 1000) { tick.__perfSampler = true; window.__nativeRAF.call(window, tick); }
      else {
        iv.sort((a, b) => a - b);
        resolve({
          secs: +((t - t0) / 1000).toFixed(2),
          frameCount: iv.length,
          fps: +(iv.length / ((t - t0) / 1000)).toFixed(1),
          medianFrameMs: +iv[iv.length >> 1].toFixed(2),
          p95FrameMs: +iv[Math.floor(iv.length * 0.95)].toFixed(2)
        });
      }
    }
    tick.__perfSampler = true;
    window.__nativeRAF.call(window, tick);
  }), seconds);

  const after = await page.evaluate(() => window.__perfSnap());
  const mo = await page.evaluate(() => ({ ...window.__perfMO, mo: undefined }));
  const stats = await page.evaluate(() => {
    const out = { calls: null, triangles: null, geometries: null, textures: null, programs: null, sceneChildren: null, sceneObjects: null, meshes: null, instancedMeshes: null, groups: null, groupsVisible: null };
    const V = window.View3D;
    if (V && V.stats) {
      const s = V.stats();
      if (s) { out.calls = s.calls; out.triangles = s.triangles; out.geometries = s.geometries; out.textures = s.textures; out.programs = s.programs; }
    }
    const scene = window.__perfScene;
    if (scene) {
      let objs = 0, meshes = 0, inst = 0, groups = 0;
      scene.traverse(o => {
        objs++;
        if (o.isGroup) groups++;
        if (o.isMesh) { meshes++; if (o.isInstancedMesh) inst++; }
      });
      out.sceneChildren = scene.children.length;
      out.sceneObjects = objs;
      out.meshes = meshes;
      out.instancedMeshes = inst;
      out.groups = groups;
      out.autoUpdate = scene.autoUpdate;
      out.memory = window.__perfRenderer ? {
        geometries: window.__perfRenderer.info.memory.geometries,
        textures: window.__perfRenderer.info.memory.textures
      } : null;
    }
    return out;
  });

  const dt = (k) => round((after.times[k] || 0) - (before.times[k] || 0));
  const dc = (k) => (after.counts[k] || 0) - (before.counts[k] || 0);
  const dnew = (k) => (after.newCounts[k] || 0) - (before.newCounts[k] || 0);
  const appCbs = after.appCb - before.appCb;
  const appMsTotal = after.appMs - before.appMs;
  const framesInWindow = after.frames - before.frames;
  const out = {
    id: pos.id, name: pos.name, x: pos.x, y: pos.y, yaw: pos.yaw, night: !!pos.night,
    use3d,
    ...rafStats,
    appCallbacks: appCbs,
    appCbPerFrame: round(framesInWindow ? appCbs / framesInWindow : 0),
    appMsPerFrame: round(appCbs ? appMsTotal / appCbs : 0),
    appMaxMs: round(after.appMax - before.appMax),
    view3dRenderPerFrame: round(dc("view3dRender") ? dt("view3dRender") / dc("view3dRender") : 0),
    glRenderPerFrame: round(dc("glRender") ? dt("glRender") / dc("glRender") : 0),
    crowdUpdatePerFrame: round(dc("crowdUpdate") ? dt("crowdUpdate") / dc("crowdUpdate") : 0),
    npcsUpdatePerFrame: round(dc("npcsUpdate") ? dt("npcsUpdate") / dc("npcsUpdate") : 0),
    drawWorldPerFrame: round(dc("drawWorld") ? dt("drawWorld") / dc("drawWorld") : 0),
    drawNightGlowPerFrame: round(dc("drawNightGlow") ? dt("drawNightGlow") / dc("drawNightGlow") : 0),
    updateAmbientPerFrame: round(dc("updateAmbient") ? dt("updateAmbient") / dc("updateAmbient") : 0),
    drawMinimapCalls: dc("drawMinimap"),
    drawMinimapMsTotal: round(dt("drawMinimap")),
    counts: {
      glRender: dc("glRender"), view3dRender: dc("view3dRender"), crowdUpdate: dc("crowdUpdate"),
      npcsUpdate: dc("npcsUpdate"), drawWorld: dc("drawWorld"), drawNightGlow: dc("drawNightGlow"),
      drawMinimap: dc("drawMinimap"), updateAmbient: dc("updateAmbient")
    },
    allocPerFrame: {
      newColor: round((dnew("newColor") || 0) / Math.max(1, framesInWindow)),
      newMatrix4: round((dnew("newMatrix4") || 0) / Math.max(1, framesInWindow)),
      newVector3: round((dnew("newVector3") || 0) / Math.max(1, framesInWindow)),
      newVector2: round((dnew("newVector2") || 0) / Math.max(1, framesInWindow)),
      newQuaternion: round((dnew("newQuaternion") || 0) / Math.max(1, framesInWindow)),
      newEuler: round((dnew("newEuler") || 0) / Math.max(1, framesInWindow))
    },
    dom: {
      textWrites: after.domText - before.domText,
      htmlWrites: after.domHTML - before.domHTML,
      mutations: mo.n, attrMutations: mo.attr, childMutations: mo.child,
      textWritesPerSec: round((after.domText - before.domText) / rafStats.secs, 1),
      attrMutationsPerSec: round(mo.attr / rafStats.secs, 1)
    },
    canvas2d: {
      gradientsPerSec: round((after.gradCreated - before.gradCreated) / rafStats.secs, 1),
      drawImagePerSec: round((after.drawImage - before.drawImage) / rafStats.secs, 1),
      fillRectPerSec: round((after.fillRect - before.fillRect) / rafStats.secs, 1),
      fillTextPerSec: round((after.fillText - before.fillText) / rafStats.secs, 1)
    },
    hudUpdatesPerSec: round(dc("drawMinimap") / rafStats.secs, 1),
    stats,
    drawCallTop: attr.top,
    drawCallTotal: attr.total
  };
  return out;
}

// ---------------------------------------------------------
// 2D 底图 CPU 微基准（同步 N 次，不受渲染循环影响）
// ---------------------------------------------------------
async function cpu2dBench(page) {
  return page.evaluate(() => {
    const M = window.MapSystem;
    const st = window.LuoJiao.state;
    const cam = window.LuoJiao.camera;
    const cv = document.getElementById("worldCanvas");
    const ctx = cv.getContext("2d");
    const w = window.innerWidth, h = window.innerHeight;
    const day = { minutes: 600, hour: 10, night: 0, warmth: 0 };
    const night = { minutes: 1320, hour: 22, night: 1, warmth: 0 };
    function bench(fn, n) {
      n = n || 40;
      fn();
      const arr = [];
      for (let i = 0; i < n; i++) {
        const s = performance.now();
        fn();
        arr.push(performance.now() - s);
      }
      arr.sort((a, b) => a - b);
      return { avgMs: +(arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(3), medianMs: +arr[arr.length >> 1].toFixed(3), p95Ms: +arr[Math.floor(arr.length * 0.95)].toFixed(3) };
    }
    return {
      drawWorldDay: bench(() => M.drawWorld(ctx, cam, cam.zoom, day, w, h)),
      drawWorldNight: bench(() => M.drawWorld(ctx, cam, cam.zoom, night, w, h)),
      drawNightGlow: bench(() => M.drawNightGlow(ctx, cam, cam.zoom, w, h, 1)),
      drawMinimap: bench(() => M.drawMinimap(document.getElementById("minimapCanvas"), st, st.player, cam, cam.zoom, null), 30),
      updateAmbient: bench(() => M.updateAmbient(0.016), 200)
    };
  });
}

// ---------------------------------------------------------
// 手账大图拖拽：30 个 pointermove 的同步阻塞 + 大图重绘次数
// ---------------------------------------------------------
async function journalDragBench(page) {
  await page.evaluate(() => {
    const btn = document.getElementById("btnMapOpen");
    if (btn) btn.click();
  });
  await page.waitForTimeout(500);
  const r = await page.evaluate(() => new Promise(resolve => {
    const cv = document.getElementById("journalMapCanvas");
    if (!cv) { resolve({ ok: false, reason: "no journal canvas" }); return; }
    const rect = cv.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const P = window.__perf;
    const before = P.counts.drawJournalBase || 0;
    const ev = (type, x, y) => cv.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: "mouse", isPrimary: true,
      clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1
    }));
    const t0 = performance.now();
    ev("pointerdown", cx, cy);
    for (let i = 1; i <= 30; i++) ev("pointermove", cx + i * 2, cy + i);
    const syncMs = performance.now() - t0;
    ev("pointerup", cx + 60, cy + 30);
    const syncRenders = (P.counts.drawJournalBase || 0) - before;
    // 等 2 帧看 rAF 合帧后的补充重绘
    window.__nativeRAF(() => window.__nativeRAF(() => setTimeout(() => {
      const after = P.counts.drawJournalBase || 0;
      resolve({ ok: true, pointerMoves: 30, syncMs: +syncMs.toFixed(2), syncRenders, rendersAfter2Frames: after - before });
    }, 40)));
  }));
  // 关闭手账
  await page.keyboard.press("Escape").catch(() => { });
  await page.waitForTimeout(400);
  return r;
}

// ---------------------------------------------------------
// 运行 3D 模式
// ---------------------------------------------------------
async function run3D() {
  const { browser, page } = await launch();
  const out = { mode: "3d", positions: [] };
  try {
    const startup = await startGame(page, true);
    out.startup = startup;
    log(`[3d] ready=${startup.info.ready} startup=${startup.readyMs}ms day=${startup.info.day} minute=${startup.info.minute}`);
    for (const pos of POSITIONS) {
      const s = await samplePosition(page, pos, SECONDS, true);
      log(`[3d] ${pos.id}: fps=${s.fps} med=${s.medianFrameMs}ms calls=${s.stats.calls} tris=${s.stats.triangles} appFrame=${s.appMsPerFrame}ms view3d=${s.view3dRenderPerFrame}ms crowd=${s.crowdUpdatePerFrame}ms sceneObjs=${s.stats.sceneObjects}`);
      if (!SKIP_SHOTS) {
        fs.mkdirSync(path.join(OUT, "shots-" + TAG), { recursive: true });
        const file = path.join(OUT, "shots-" + TAG, `3d-${pos.id}.png`);
        await page.screenshot({ path: file });
        s.screenshot = path.relative(ROOT, file).replace(/\\/g, "/");
      }
      out.positions.push(s);
    }
    // 夜景（额外指标，不计入 3 机位验收）
    const n = await samplePosition(page, NIGHT_POSITION, Math.max(5, Math.round(SECONDS / 2)), true);
    log(`[3d] ${NIGHT_POSITION.id}: fps=${n.fps} calls=${n.stats.calls} tris=${n.stats.triangles} appFrame=${n.appMsPerFrame}ms`);
    if (!SKIP_SHOTS) {
      const file = path.join(OUT, "shots-" + TAG, `3d-${NIGHT_POSITION.id}.png`);
      await page.screenshot({ path: file });
      n.screenshot = path.relative(ROOT, file).replace(/\\/g, "/");
    }
    out.positions.push(n);
    // HUD 空闲窗口：20 秒内 DOM 写入 / 调用次数
    await page.evaluate(() => { window.LuoJiao.teleport(1171, 1200); window.LuoJiao.setYaw(0); });
    await page.waitForTimeout(600);
    await page.evaluate(() => window.__perfResetWindow());
    const hudBefore = await page.evaluate(() => window.__perfSnap());
    await page.waitForTimeout(10000);
    const hudAfter = await page.evaluate(() => window.__perfSnap());
    const hudMo = await page.evaluate(() => ({ ...window.__perfMO, mo: undefined }));
    out.hud = {
      windowSecs: 10,
      textWrites: hudAfter.domText - hudBefore.domText,
      htmlWrites: hudAfter.domHTML - hudBefore.domHTML,
      domMutations: hudMo.n,
      attrMutations: hudMo.attr,
      childMutations: hudMo.child,
      hashCalls: 0,
      textWritesPerSec: round((hudAfter.domText - hudBefore.domText) / 10, 1),
      attrMutationsPerSec: round(hudMo.attr / 10, 1)
    };
    log(`[3d] HUD 10s: textWrites=${out.hud.textWrites} attrMutations=${out.hud.attrMutations}`);
    // 2D 底图 CPU 微基准（同一进程，3D 游戏中隐藏的 worldCanvas 下测）
    out.cpu2d = await cpu2dBench(page);
    log(`[cpu2d] drawWorldDay=${out.cpu2d.drawWorldDay.avgMs}ms night=${out.cpu2d.drawWorldNight.avgMs}ms nightGlow=${out.cpu2d.drawNightGlow.avgMs}ms minimap=${out.cpu2d.drawMinimap.avgMs}ms`);
    // 手账拖拽
    out.journal = await journalDragBench(page);
    log(`[journal] sync=${out.journal.syncMs}ms renders=${out.journal.syncRenders} afterFrames=${out.journal.rendersAfter2Frames}`);
    // 运行期 HUD 调用频率（drawMinimap 次数 / 秒）
    out.hudUpdatesPerSec = out.positions[0] ? out.positions[0].hudUpdatesPerSec : null;
  } finally {
    await browser.close();
  }
  return out;
}

// ---------------------------------------------------------
// 运行 2D fallback 模式（禁用 WebGL）
// ---------------------------------------------------------
async function run2D() {
  expect2d = true;
  const disableWebGL = () => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type) {
      if (typeof type === "string" && /webgl/i.test(type)) return null;
      return orig.apply(this, arguments);
    };
  };
  const { browser, page } = await launch([], disableWebGL);
  const out = { mode: "2d", positions: [] };
  try {
    const startup = await startGame(page, true);
    out.startup = startup;
    const is2d = await page.evaluate(() => !(window.View3D && window.View3D.isReady()));
    out.fallback2d = is2d;
    log(`[2d] fallback=${is2d} startup=${startup.readyMs}ms`);
    const list = POSITIONS.map(p => ({ ...p }));
    list.push({ ...NIGHT_POSITION, night: true });
    for (const pos of list) {
      const s = await samplePosition(page, pos, SECONDS, false);
      log(`[2d] ${pos.id}: fps=${s.fps} med=${s.medianFrameMs}ms appFrame=${s.appMsPerFrame}ms drawWorld=${s.drawWorldPerFrame}ms nightGlow=${s.drawNightGlowPerFrame}ms`);
      if (!SKIP_SHOTS) {
        fs.mkdirSync(path.join(OUT, "shots-" + TAG), { recursive: true });
        const file = path.join(OUT, "shots-" + TAG, `2d-${pos.id}.png`);
        await page.screenshot({ path: file });
        s.screenshot = path.relative(ROOT, file).replace(/\\/g, "/");
      }
      out.positions.push(s);
    }
    out.cpu2d = await cpu2dBench(page);
    out.journal = await journalDragBench(page);
  } finally {
    await browser.close();
  }
  return out;
}

// ---------------------------------------------------------
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const report = {
    tag: TAG,
    root: ROOT,
    startedAt: nowIso(),
    env: {
      chrome: CHROME, headless: true, viewport: [VIEWPORT.width, VIEWPORT.height], deviceScaleFactor: DPR,
      node: process.version, mode: MODE, seconds: SECONDS
    },
    errors
  };
  try {
    if (MODE === "3d" || MODE === "both") report["3d"] = await run3D();
    if (MODE === "2d" || MODE === "both") report["2d"] = await run2D();
  } catch (err) {
    errors.push("[fatal] " + (err && err.stack || err));
    console.error(err);
  }
  report.finishedAt = nowIso();
  const file = path.join(OUT, `perf-${TAG}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  log(`\n[report] ${file}`);
  log(`[errors] ${errors.length}`);
  errors.slice(0, 12).forEach(e => log("  " + e));
  process.exitCode = errors.filter(e => !e.startsWith("[expected-2d-fallback]")).length ? 1 : 0;
})();
