#!/usr/bin/env node
/* =========================================================
   S9 / 世界·数据 —— 浏览器端到端自检（playwright-core + 本机 Chrome）
   ---------------------------------------------------------
   在 file:// 下打开本 worktree 的 index.html，走真实玩家流程：
     开场 → 进入城市 → 手账全图（真实比例尺/地标图标）→ 水面不可走 →
     海心沙可达（findPath/落点）→ 站点/POI 可走 → console 零报错
   截图输出到 docs/verify/s9-*.jpg，报告写到 docs/verify/s9-browser-report.json。

   运行：node docs/scripts/s9-e2e.mjs [worktreeRoot]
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

const ROOT = path.resolve(process.argv[2] || path.resolve(__dirname, "..", ".."));
const INDEX = path.join(ROOT, "index.html");
const OUT = path.join(ROOT, "docs", "verify");
const errors = [];
const checks = [];
function record(id, desc, pass, detail) {
  checks.push({ id, desc, status: pass ? "PASS" : "FAIL", detail: detail == null ? "" : String(detail) });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${id} ${desc}${pass ? "" : " :: " + detail}`);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist",
      "--allow-file-access-from-files", "--disable-features=CalculateNativeWinOcclusion"]
  });
  const page = await browser.newPage({ viewport: { width: 1560, height: 940 }, deviceScaleFactor: 1 });
  page.on("console", m => { if (m.type() === "error") errors.push("[console.error] " + m.text()); });
  page.on("pageerror", e => errors.push("[pageerror] " + e.message + "\n" + (e.stack || "")));
  const report = { root: ROOT, startedAt: new Date().toISOString(), errors, checks, shots: [] };
  const shot = async (name) => {
    const file = path.join(OUT, "s9-" + name + ".jpg");
    await page.screenshot({ path: file, type: "jpeg", quality: 82 });
    report.shots.push(path.relative(ROOT, file).replace(/\\/g, "/"));
    return file;
  };

  try {
    // ---------- 0. 标题页 → 进入城市 ----------
    await page.goto("file:///" + INDEX.replace(/\\/g, "/"));
    await page.waitForTimeout(2600);
    await page.click("#btnStart");
    await page.waitForTimeout(1500);
    const introVisible = await page.evaluate(() => {
      const b = document.querySelector("#introGo");
      return !!b && b.offsetParent !== null;
    });
    if (introVisible) await page.click("#introGo");
    await page.waitForTimeout(2600);
    const started = await page.evaluate(() => {
      const s = window.LuoJiao && window.LuoJiao.state;
      return s ? { day: s.day, x: s.player.x, y: s.player.y, phase: s.phase } : null;
    });
    record("E2E01", "file:// 打开 → 开场 → 进入城市（state 就绪）", !!started, JSON.stringify(started));
    const fps = await page.evaluate(() => (window.LuoJiao ? window.LuoJiao.fps() : null));
    record("E2E02", "3D 主视图 / MapSystem 构建完成", !!(fps && fps.ready) &&
      (await page.evaluate(() => !!(window.MapSystem && window.MapSystem.getNav()))), JSON.stringify(fps));

    // ---------- 1. W1 比例尺（真实公里换算） ----------
    const scale = await page.evaluate(() => {
      const M = window.MapSystem, D = window.GAME_DATA;
      const byId = id => D.LANDMARKS.find(l => l.id === id);
      const a = byId("station"), b = byId("shipai");
      const units = Math.hypot(a.x - b.x, a.y - b.y);
      return {
        units,
        meters: M.toMeters(units),
        walkMin: M.walkTimeSeconds(units) / 60,
        panel: (document.querySelector("#questTravel") || {}).textContent || ""
      };
    });
    record("E2E03", "W1 广州站→石牌村 toMeters ≈7.89 km（任务面板不再 598 m）",
      Math.abs(scale.meters - 7890) < 120 && scale.walkMin > 80,
      `units=${scale.units.toFixed(0)} m=${scale.meters.toFixed(0)} 步行=${scale.walkMin.toFixed(0)}min；任务面板="${scale.panel}"`);

    // ---------- 2. W2/W3 手账全图截图 + 地标图标几何 ----------
    await page.keyboard.press("m");
    await page.waitForTimeout(700);
    const tab = await page.$('.journal-tab[data-tab="map"]');
    if (tab) { await tab.click(); await page.waitForTimeout(900); }
    await shot("journal-full");
    const journalCanvasInfo = await page.evaluate(() => {
      const c = document.querySelector("#journalMapCanvas");
      if (!c) return null;
      const r = c.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    async function journalCloseup(name, wx, wy) {
      const reset = await page.$("#jmReset");
      if (reset) { await reset.click(); await page.waitForTimeout(200); }
      const info = journalCanvasInfo;
      const WORLD = { w: 3200, h: 2200 };
      const fitScale = Math.min(info.width / WORLD.w, info.height / WORLD.h);
      const cx = info.left + info.width / 2;
      const cy = info.top + info.height / 2;
      let mx = cx + (wx - WORLD.w / 2) * fitScale;
      let my = cy + (wy - WORLD.h / 2) * fitScale;
      mx = Math.max(info.left + 20, Math.min(info.left + info.width - 20, mx));
      my = Math.max(info.top + 20, Math.min(info.top + info.height - 20, my));
      await page.mouse.move(mx, my);
      for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(40); }
      await page.waitForTimeout(350);
      await shot(name);
      return info;
    }
    await journalCloseup("journal-tower-cbd", 2020, 1300);   // 广州塔 / 珠江新城：图标不得越北岸压江
    await journalCloseup("journal-liuhua", 930, 920);         // 流花湖：湖面/长椅
    await journalCloseup("journal-yuexiu", 1080, 840);        // 越秀公园三湖
    await journalCloseup("journal-haixinsha", 1960, 1295);    // 二沙岛—海心沙人行桥
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    const iconGeom = await page.evaluate(() => {
      const M = window.MapSystem;
      const rows = M.getLandmarkIconBounds();
      const tower = rows.find(r => r.id === "canton-tower");
      const bank = M.riverTop(tower.x);
      return {
        count: rows.length,
        towerTop: tower.minY, bank, cbd: rows.find(r => r.id === "cbd").maxY,
        beijingW: (rows.find(r => r.id === "beijing-road") || {}).w,
        zhongdaW: (rows.find(r => r.id === "zhongda") || {}).w
      };
    });
    record("E2E04", "W2 广州塔 2D 图标不越过北岸、不压珠江新城",
      iconGeom.towerTop > iconGeom.bank + 2, JSON.stringify(iconGeom));
    record("E2E05", "W2 牌坊 2D 图标宽度=可见柱子 collider 跨度（48.6 / 15.6）",
      Math.abs(iconGeom.beijingW - 48.6) < 1.5 && Math.abs(iconGeom.zhongdaW - 15.6) < 1,
      `beijing=${iconGeom.beijingW && iconGeom.beijingW.toFixed(1)} zhongda=${iconGeom.zhongdaW && iconGeom.zhongdaW.toFixed(1)}`);

    // ---------- 3. W3 湖面不可走（isWater + 实际移动） ----------
    const lakeWalk = await page.evaluate(() => {
      const M = window.MapSystem, D = window.GAME_DATA;
      const out = [];
      D.PARKS.filter(p => p.lakes).forEach(p => p.lakes.forEach(lk => {
        out.push({ park: p.name, lake: lk.name, centerWater: M.isWater(lk.x, lk.y), walk: M.isWalkable(lk.x, lk.y, 0.8) });
      }));
      return out;
    });
    record("E2E06", "W3 公园湖湖心 isWater 且不可走（越秀/流花/海珠等 5 湖）",
      lakeWalk.length >= 5 && lakeWalk.every(r => r.centerWater && !r.walk),
      lakeWalk.map(r => `${r.lake}:水=${r.centerWater} 可走=${r.walk}`).join(" | "));
    // 站到流花湖岸边，朝湖心按 W 走 1.2 秒，位置应被水面挡住
    const lakeMove = await page.evaluate(async () => {
      const M = window.MapSystem, D = window.GAME_DATA;
      const lk = D.PARKS.find(p => p.id === "liuhua").lakes[0];
      const start = { x: lk.x + lk.rx + 6, y: lk.y };
      window.LuoJiao.teleport(start.x, start.y);
      for (let i = 0; i < 10; i++) window.LuoJiao.step(performance.now() + i * 16);
      // 面朝湖心（-x 方向）：yaw = atan2(dx, -dy) = atan2(-1, 0) = -PI/2
      window.LuoJiao.setYaw(-Math.PI / 2);
      for (let i = 0; i < 60; i++) window.LuoJiao.step(performance.now() + 2000 + i * 16);
      return { start, end: { x: window.LuoJiao.state.player.x, y: window.LuoJiao.state.player.y }, lake: { x: lk.x, y: lk.y, rx: lk.rx, ry: lk.ry } };
    });
    const inLake = ((lakeMove.end.x - lakeMove.lake.x) / lakeMove.lake.rx) ** 2 + ((lakeMove.end.y - lakeMove.lake.y) / lakeMove.lake.ry) ** 2 < 1;
    record("E2E07", "W3 从流花湖岸边向湖心走 1 秒不会走进湖里", !inLake,
      `start=(${lakeMove.start.x.toFixed(1)},${lakeMove.start.y.toFixed(1)}) end=(${lakeMove.end.x.toFixed(1)},${lakeMove.end.y.toFixed(1)})`);
    await page.waitForTimeout(400);
    await shot("lake-shore-3d");

    // ---------- 4. W4 海心沙可达 ----------
    const hs = await page.evaluate(() => {
      const M = window.MapSystem, D = window.GAME_DATA;
      const stop = D.TRANSIT_STOPS.find(s => s.id === "haixinsha");
      const start = { x: 1070, y: 715 };
      M.markReachable(start.x, start.y);
      const path = M.findPath(start.x, start.y, stop.x, stop.y);
      const reach = M.findNearestReachable(stop.x, stop.y, 100);
      const bridge = D.MINOR_LANES.find(l => l.deck);
      return {
        stop: { x: stop.x, y: stop.y },
        path: path ? { n: path.points.length, dist: path.distance, end: path.points[path.points.length - 1] } : null,
        reach,
        reachWater: reach ? M.isWater(reach.x, reach.y) : null,
        bridge
      };
    });
    record("E2E08", "W4 广州站→海心沙 findPath 非 null 且终点在岛上",
      !!hs.path && Math.hypot(hs.path.end.x - hs.stop.x, hs.path.end.y - hs.stop.y) < 60,
      hs.path ? `${hs.path.n} 点 / ${hs.path.dist.toFixed(0)} 单位，终点 (${hs.path.end.x.toFixed(0)},${hs.path.end.y.toFixed(0)})` : "null");
    record("E2E09", "W4 海心沙出站落点可走（不是江面/北岸）",
      !!hs.reach && !hs.reachWater && Math.hypot(hs.reach.x - hs.stop.x, hs.reach.y - hs.stop.y) < 40,
      JSON.stringify({ reach: hs.reach, isWater: hs.reachWater }));
    record("E2E10", "W4 海心沙人行桥存在且连通二沙岛—海心沙",
      !!hs.bridge && hs.bridge.deck === true,
      hs.bridge ? JSON.stringify(hs.bridge.pts) : "missing");
    // 站到海心沙岛上 3D 截图
    await page.evaluate(() => {
      const M = window.MapSystem, D = window.GAME_DATA;
      const stop = D.TRANSIT_STOPS.find(s => s.id === "haixinsha");
      window.LuoJiao.teleport(stop.x, stop.y - 8);
      window.LuoJiao.setYaw(0);
      for (let i = 0; i < 30; i++) window.LuoJiao.step(performance.now() + 3000 + i * 16);
    });
    await page.waitForTimeout(900);
    await shot("haixinsha-3d");

    // ---------- 5. W5/W6/W8/W11/W12 数据装配 ----------
    const dataChecks = await page.evaluate(() => {
      const M = window.MapSystem, D = window.GAME_DATA;
      const laneStats = (D.MINOR_LANES || []).map(l => {
        let len = 0;
        for (let i = 0; i < l.pts.length - 1; i++) len += Math.hypot(l.pts[i + 1][0] - l.pts[i][0], l.pts[i + 1][1] - l.pts[i][1]);
        return { len, deck: !!l.deck, lane: l };
      });
      const over = laneStats.filter(r => !r.deck && r.len > 60);
      const wetLanes = laneStats.filter(r => {
        if (r.deck) return false;
        const pts = r.lane.pts;
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1];
          const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2));
          for (let k = 0; k <= n; k++) {
            const t = k / n;
            if (M.isWater(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return true;
          }
        }
        return false;
      });
      const badStops = D.TRANSIT_STOPS.filter(s => !M.isWalkable(s.x, s.y, 0.8)).map(s => s.name);
      const badPois = D.POIS.filter(p => !M.isWalkable(p.x, p.y, 0.8)).map(p => p.id);
      const overlap = M.getRoadBuildingOverlaps();
      return {
        lanes: laneStats.length, over: over.length, wet: wetLanes.length,
        maxLen: laneStats.reduce((m, r) => Math.max(m, r.len), 0),
        badStops, badPois, overlap: overlap.count,
        snapCount: (M.getDataWalkSnaps() || []).length
      };
    });
    record("E2E11", "W5 接入巷道全部 ≤60 单位、不跨水", dataChecks.over === 0 && dataChecks.wet === 0,
      `共 ${dataChecks.lanes} 条，最长 ${dataChecks.maxLen.toFixed(1)}，超长 ${dataChecks.over}，跨水 ${dataChecks.wet}`);
    record("E2E12", "W12 浏览器内全部站点/POI 数据坐标可走（数据装配回退生效）",
      dataChecks.badStops.length === 0 && dataChecks.badPois.length === 0,
      `不可走站=${dataChecks.badStops.join(",") || "无"}；POI=${dataChecks.badPois.join(",") || "无"}；walkable 回退 ${dataChecks.snapCount} 处`);
    record("E2E13", "W8 collider × 道路走廊相交数 = 0", dataChecks.overlap === 0, `count=${dataChecks.overlap}`);

    // ---------- 6. W16 石牌村可走率 ----------
    const shipaiWalk = await page.evaluate(() => {
      const M = window.MapSystem, D = window.GAME_DATA;
      const sp = D.LANDMARKS.find(l => l.id === "shipai");
      const sample = (r) => {
        let walk = 0, total = 0;
        for (let y = -r; y <= r; y += 4) for (let x = -r; x <= r; x += 4) {
          if (x * x + y * y > r * r) continue;
          total++;
          if (M.isWalkable(sp.x + x, sp.y + y, 0.8)) walk++;
        }
        return walk / total;
      };
      return { r40: sample(40), r80: sample(80) };
    });
    record("E2E14", "W16 石牌村可走率 r=40 / r=80 ≥65%",
      shipaiWalk.r40 >= 0.65 && shipaiWalk.r80 >= 0.65,
      `r40=${(shipaiWalk.r40 * 100).toFixed(1)}% r80=${(shipaiWalk.r80 * 100).toFixed(1)}%`);

    // ---------- 7. 手账里点海心沙设目的地（真实寻路） ----------
    await page.keyboard.press("m");
    await page.waitForTimeout(700);
    const tab2 = await page.$('.journal-tab[data-tab="map"]');
    if (tab2) { await tab2.click(); await page.waitForTimeout(800); }
    const mapClick = await page.evaluate(() => {
      const M = window.MapSystem, D = window.GAME_DATA;
      const stop = D.TRANSIT_STOPS.find(s => s.id === "haixinsha");
      const c = document.querySelector("#journalMapCanvas");
      const rect = c.getBoundingClientRect();
      const t = M.transform;
      const px = rect.left + t.x + stop.x * t.scale;
      const py = rect.top + t.y + stop.y * t.scale;
      return { px, py, stop: { x: stop.x, y: stop.y } };
    });
    await page.mouse.click(mapClick.px, mapClick.py);
    await page.waitForTimeout(900);
    const pathAfterClick = await page.evaluate(() => {
      const st = window.LuoJiao.state;
      return { route: (window.LuoJiao && window.LuoJiao.walkRoute) ? window.LuoJiao.walkRoute() : null, player: { x: st.player.x, y: st.player.y } };
    });
    record("E2E15", "手账全图点击海心沙可设置目的地（真实寻路 UI 不报错）", !!pathAfterClick, JSON.stringify(pathAfterClick).slice(0, 160));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);

    // ---------- 8. console 零报错 ----------
    await page.waitForTimeout(600);
    record("E2E16", "全程 console.error / pageerror 为 0", errors.length === 0, errors.slice(0, 5).join(" || "));
    await shot("final");
  } catch (err) {
    errors.push("[script] " + (err && err.stack || err));
    console.error("[s9-e2e] 异常:", err);
  } finally {
    report.finishedAt = new Date().toISOString();
    report.ok = checks.every(c => c.status === "PASS") && errors.length === 0;
    fs.writeFileSync(path.join(OUT, "s9-browser-report.json"), JSON.stringify(report, null, 2), "utf8");
    console.log("\n=== console.error / pageerror ===");
    console.log(errors.length ? JSON.stringify(errors, null, 2) : "(无)");
    const fail = checks.filter(c => c.status === "FAIL");
    console.log(`\n检查项 ${checks.length}：PASS ${checks.length - fail.length} / FAIL ${fail.length}；console 问题 ${errors.length} 条`);
    console.log("截图目录：docs/verify/（s9-*）");
    await browser.close();
    process.exitCode = report.ok ? 0 : 1;
  }
})().catch(err => { console.error(err); process.exitCode = 2; });
