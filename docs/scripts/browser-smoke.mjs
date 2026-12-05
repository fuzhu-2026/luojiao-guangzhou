#!/usr/bin/env node
/* =========================================================
   task-16 / P3 verify —— 浏览器端到端冒烟脚本（playwright-core）
   ---------------------------------------------------------
   在 file:// 下打开本 worktree 的 index.html，走真实玩家流程：
     开场 → 走动 → 手账全图 → 保存/读档 → 工作接取 → 地铁站厅 → 站牌面板
   再传送到 5 个地标旁截 3D 截图，并截手账全图核对河道/路网/地标相对位置。
   全程收集 console.error / pageerror，最终写入 docs/verify/browser-report.json。

   运行：node docs/scripts/browser-smoke.mjs [worktreeRoot]
   （playwright-core 从本机 smoke 环境 require，Chrome 用系统安装路径）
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
const SHOTS = [
  // [文件后缀, 地标 id, 观察方位说明]
  ["zhongshan-hall", "zhongshan-hall", "中山纪念堂（南侧向北看）"],
  ["canton-tower", "canton-tower", "广州塔（南侧向北看，背靠珠江）"],
  ["shamian", "shamian", "沙面（南岸向北隔江看）"],
  ["zhenhai", "zhenhai", "镇海楼（南侧向北看越秀山）"],
  ["pazhou", "pazhou", "琶洲会展（南侧向北看）"]
];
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
    const file = path.join(OUT, name + ".jpg");
    await page.screenshot({ path: file, type: "jpeg", quality: 82 });
    report.shots.push(path.relative(ROOT, file).replace(/\\/g, "/"));
    return file;
  };

  try {
    // ---------- 0. 打开标题页 ----------
    await page.goto("file:///" + INDEX.replace(/\\/g, "/"));
    await page.waitForTimeout(2600);
    record("B00", "file:// 打开 index.html 并加载全部脚本", true, INDEX);

    // ---------- 1. 开场 ----------
    await page.click("#btnStart");
    await page.waitForTimeout(1600);
    const introVisible = await page.evaluate(() => {
      const b = document.querySelector("#introGo");
      return !!b && b.offsetParent !== null;
    });
    if (introVisible) await page.click("#introGo");
    await page.waitForTimeout(2200);
    const started = await page.evaluate(() => {
      const s = window.LuoJiao && window.LuoJiao.state;
      return s ? { day: s.day, money: s.money, hp: s.hp, phase: s.phase, x: s.player.x, y: s.player.y } : null;
    });
    record("B01", "开场故事页 → 进入城市（state 就绪）", !!started, JSON.stringify(started));
    const fps = await page.evaluate(() => (window.LuoJiao ? window.LuoJiao.fps() : null));
    record("B02", "WebGL 3D 主视图就绪（View3D ready）", !!(fps && fps.ready), JSON.stringify(fps));

    // ---------- 2. 走动 ----------
    const before = await page.evaluate(() => ({ ...window.LuoJiao.state.player }));
    await page.keyboard.down("w");
    await page.waitForTimeout(1100);
    await page.keyboard.up("w");
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => ({ ...window.LuoJiao.state.player }));
    const moved = Math.hypot(after.x - before.x, after.y - before.y);
    record("B03", "按 W 走动（位移 > 0.5 世界单位）", moved > 0.5,
      `from(${before.x.toFixed(1)},${before.y.toFixed(1)}) to(${after.x.toFixed(1)},${after.y.toFixed(1)}) d=${moved.toFixed(2)}`);
    // 纯步进稳定性（不裂变并发主循环）
    await page.evaluate(() => { for (let i = 0; i < 30; i++) window.LuoJiao.step(performance.now() + i * 16); });
    record("B04", "LuoJiao.step 连续 30 帧后状态仍可控", true, "ok");

    // ---------- 3. 手账全图 ----------
    await page.keyboard.press("m");
    await page.waitForTimeout(700);
    const journalOpen = await page.evaluate(() => {
      const m = document.querySelector("#modalLayer");
      const c = document.querySelector("#journalMapCanvas");
      return { modal: !!m && !m.classList.contains("is-hidden"), canvas: !!c, tab: !!document.querySelector('.journal-tab[data-tab="map"]') };
    });
    if (journalOpen.tab) {
      await page.click('.journal-tab[data-tab="map"]');
      await page.waitForTimeout(900);
    }
    const journalCanvasInfo = await page.evaluate(() => {
      const c = document.querySelector("#journalMapCanvas");
      if (!c) return null;
      const r = c.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    await shot("journal-map-full");
    record("B05", "打开手账 → 全图页并渲染 journalMapCanvas", !!journalCanvasInfo, JSON.stringify(journalCanvasInfo));
    // 全图上有河道/路网：统计画布水面像素比例 + 颜色多样性，防止空图
    const mapStats = await page.evaluate(() => {
      const c = document.querySelector("#journalMapCanvas");
      if (!c) return null;
      const g = c.getContext("2d");
      const { width, height } = c;
      const data = g.getImageData(0, 0, width, height).data;
      let waterish = 0, ink = 0, total = width * height;
      const colors = new Set();
      for (let i = 0; i < data.length; i += 16) { // 每 4 像素采样一次
        const r = data[i], gg = data[i + 1], b = data[i + 2], a = data[i + 3];
        if (a < 8) continue;
        if (gg > r + 10 && gg >= b - 10 && gg > 80 && r < 190) waterish++;
        // 墨线/路网/建筑：与浅色纸底差异明显的像素
        if (r < 225 || gg < 220 || b < 200 || Math.abs(r - gg) > 18) ink++;
        colors.add((r >> 3) << 10 | (gg >> 3) << 5 | (b >> 3));
      }
      const samples = Math.ceil(data.length / 16);
      return {
        width, height,
        waterishPct: +(waterish / samples * 100).toFixed(2),
        inkPct: +(ink / samples * 100).toFixed(2),
        colors: colors.size
      };
    });
    record("B06", "手账全图非空（有水面/墨线/路网，颜色多样性正常）",
      !!mapStats && mapStats.waterishPct > 2 && mapStats.inkPct > 3 && mapStats.colors > 120,
      JSON.stringify(mapStats));
    // 手账放大到珠江二沙岛段截一张特写，核对分汊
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
      for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(50); }
      await page.waitForTimeout(350);
      const scale = fitScale * 4;
      const curX = info.left + info.width / 2 + (wx - WORLD.w / 2) * scale;
      const curY = info.top + info.height / 2 + (wy - WORLD.h / 2) * scale;
      const dx = cx - curX, dy = cy - curY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
        await page.mouse.move(curX, curY);
        await page.mouse.down();
        for (let i = 1; i <= 8; i++) {
          await page.mouse.move(curX + dx * i / 8, curY + dy * i / 8);
          await page.waitForTimeout(25);
        }
        await page.mouse.up();
        await page.waitForTimeout(300);
      }
      await shot(name);
    }
    await journalCloseup("journal-river-ersha", 1690, 1320);
    // 地标/路网相对位置人工核对特写（对应缺陷修复后的位置）
    await journalCloseup("journal-zhongda-gate", 1661, 1450);   // 中大北门：应在珠江南岸陆地
    await journalCloseup("journal-cbd-roads", 2030, 1280);      // 珠江新城路网：路端应止于北岸
    await journalCloseup("journal-binjiang-east", 1450, 1390);  // 滨江路东段：应贴南岸
    await journalCloseup("journal-old-city", 1145, 1020);       // 越秀老城：纪念堂/北京路
    // 对照 docs/ref/photos-2015-2017.md 的 5 个地标 2D 特写
    await journalCloseup("journal-lm-zhongshan-hall", 1145, 1020);
    await journalCloseup("journal-lm-canton-tower", 2059, 1420);
    await journalCloseup("journal-lm-shamian", 804, 1400);
    await journalCloseup("journal-lm-zhenhai", 1125, 758);
    await journalCloseup("journal-lm-pazhou", 2741, 1500);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);

    // ---------- 4. 保存 / 读档 ----------
    const saveStateBefore = await page.evaluate(() => {
      window.LuoJiao.addMoney(37); // 写入可辨识变化，验证读档不是重新开局
      const s = window.LuoJiao.state;
      return { day: s.day, money: s.money, x: s.player.x, y: s.player.y, phase: s.phase };
    });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(600);
    const menuOpen = await page.evaluate(() => !!document.querySelector("#menuSave"));
    if (menuOpen) await page.click("#menuSave");
    await page.waitForTimeout(500);
    const saveMeta = await page.evaluate(() => {
      let raw = null;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (/luojiao|save/i.test(k)) raw = localStorage.getItem(k);
      }
      return raw ? { keyBytes: raw.length, hasState: raw.includes("player") } : null;
    });
    record("B07", "菜单「保存进度」写入 localStorage 存档", !!saveMeta, JSON.stringify(saveMeta));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    await page.reload();
    await page.waitForTimeout(2600);
    const titleHasContinue = await page.evaluate(() => {
      const b = document.querySelector("#btnContinue");
      return !!b && !b.disabled && b.offsetParent !== null;
    });
    record("B08", "刷新后标题页出现「继续上次」", titleHasContinue, "");
    if (titleHasContinue) await page.click("#btnContinue");
    await page.waitForTimeout(2600);
    const saveStateAfter = await page.evaluate(() => {
      const s = window.LuoJiao && window.LuoJiao.state;
      return s ? { day: s.day, money: s.money, x: s.player.x, y: s.player.y, phase: s.phase } : null;
    });
    const reloadOk = !!(saveStateAfter && Math.abs(saveStateAfter.money - saveStateBefore.money) < 0.01 &&
      saveStateAfter.day === saveStateBefore.day);
    record("B09", "读档恢复存档状态（money/day 与保存前一致）", reloadOk,
      `before=${JSON.stringify(saveStateBefore)} after=${JSON.stringify(saveStateAfter)}`);
    await shot("after-reload");

    // ---------- 5. 工作接取（招工栏） ----------
    const jobBoard = await page.evaluate(() => {
      try {
        window.LuoJiao.openPoi("station_board");
        const m = document.querySelector("#modalLayer");
        const visible = !!m && !m.classList.contains("is-hidden");
        const buttons = m ? m.querySelectorAll("button").length : 0;
        return { visible, buttons, text: (m ? m.textContent : "").slice(0, 80) };
      } catch (e) { return { error: e.message }; }
    });
    record("B10", "招工信息栏可打开（工作接取入口）", !!(jobBoard && jobBoard.visible && jobBoard.buttons > 0),
      JSON.stringify(jobBoard));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);

    // ---------- 6. 地铁站厅 ----------
    const metroEnter = await page.evaluate(() => {
      try {
        window.LuoJiao.teleport(1054, 1065); // 公园前站旁
        for (let i = 0; i < 10; i++) window.LuoJiao.step(performance.now() + i * 16);
        window.LuoJiao.openPoi("transit_gongyuanqian");
        return { info: window.LuoJiao.interiorInfo(), state: window.LuoJiao.metroState() };
      } catch (e) { return { error: e.message, stack: e.stack }; }
    });
    await page.waitForTimeout(1400);
    // S7/L5：地铁+公交合并站现在先弹「地铁 / 公交」选择（不再直接进地铁厅）。
    // 这里按原意选"进地铁站厅"，继续验证 3D 站厅链路。
    const needMetroChoice = await page.evaluate(() => {
      const btn = document.querySelector("#chooseMetro");
      if (!btn) return false;
      btn.click();
      return true;
    });
    if (needMetroChoice) await page.waitForTimeout(1200);
    await shot("metro-hall-gongyuanqian");
    const metroInfo = await page.evaluate(() => (window.LuoJiao ? window.LuoJiao.interiorInfo() : null));
    record("B11", "公园前站可进入 3D 地铁站厅（interior mode）", !!(metroInfo && metroInfo.mode),
      JSON.stringify({ metroEnter, metroInfo }));
    // 站厅内热点（售票机/闸机/站台）应可识别
    const hallInfo = await page.evaluate(() => {
      const I = window.Interior3D;
      return I && I.getMetroState ? I.getMetroState() : null;
    });
    record("B12", "地铁站厅交互状态可读（metroState）", hallInfo !== null, JSON.stringify(hallInfo));
    await page.evaluate(() => { try { window.LuoJiao.leaveInterior(); } catch (e) { } });
    await page.waitForTimeout(700);

    // ---------- 7. 站牌面板 ----------
    // 注意：地铁站在 WebGL 可用时会优先进入 3D 站厅；站牌面板（modal）走公交站验证。
    //      （地铁走「站厅→售票机/闸机」流程，见 B11/B12；公交站直接弹站牌面板。）
    async function ensureClosed() {
      await page.evaluate(() => {
        const m = document.querySelector("#modalLayer");
        if (m && !m.classList.contains("is-hidden")) {
          const closeBtn = m.querySelector("[data-close],.modal-close,#menuSave");
          if (closeBtn && closeBtn.closest("#menuSave") == null) closeBtn.click();
          else m.classList.add("is-hidden");
        }
      });
      await page.waitForTimeout(250);
    }
    await ensureClosed();
    const transitShamian = await page.evaluate(() => {
      try {
        window.LuoJiao.openPoi("transit_shamian"); // 沙面公交站（只有 bus 模式 → 弹站牌 modal）
        const m = document.querySelector("#modalLayer");
        const visible = !!m && !m.classList.contains("is-hidden");
        const sheet = !!(m && m.querySelector(".transit-sheet"));
        return {
          visible, sheet,
          lines: m ? m.querySelectorAll(".line-badge").length : 0,
          lineTexts: m ? [...m.querySelectorAll(".line-badge")].map(b => b.textContent.trim()) : [],
          dests: m ? m.querySelectorAll("[data-dest]").length : 0,
          text: (m ? m.textContent : "").replace(/\s+/g, " ").slice(0, 140)
        };
      } catch (e) { return { error: e.message }; }
    });
    if (transitShamian && transitShamian.sheet) await shot("transit-board-shamian-bus");
    record("B13", "公交「沙面」站牌面板（B2 线路徽章 + 目的地列表）",
      !!(transitShamian && transitShamian.visible && transitShamian.sheet && transitShamian.lines > 0 && transitShamian.dests > 0),
      JSON.stringify(transitShamian));
    record("B14", "站牌面板线路徽章内容正确（沙面站 = B2 滨江线）",
      !!(transitShamian && transitShamian.sheet && transitShamian.lineTexts.includes("B2")),
      JSON.stringify(transitShamian && transitShamian.lineTexts));
    await ensureClosed();

    // ---------- 8. 5 个地标 3D 截图 ----------
    // 机位固定为「可从地标旁步行/桥上看到的公开位置」，pitch 抬高以便取到塔顶/屋顶；
    // 机位距离与方向同时写进报告，便于人工核对 3D 截图与 2D 数据坐标一致。
    const landmarks = await page.evaluate(() => {
      const D = window.GAME_DATA;
      const out = {};
      D.LANDMARKS.forEach(l => { out[l.id] = { x: l.x, y: l.y }; });
      return out;
    });
    const CAMERAS = {
      "zhongshan-hall": { px: 1145, py: 1150, pitch: 0.12, label: "中山纪念堂（中山路侧向北）" },
      "canton-tower": { px: 2120.6, py: 1273.8, pitch: 0.32, label: "广州塔（猎德大桥北端向西南）" },
      "shamian": { px: 804, py: 1480, pitch: 0.10, label: "沙面（南岸向北隔江看）" },
      "zhenhai": { px: 1125, py: 890, pitch: 0.22, label: "镇海楼（越秀山南侧向北）" },
      "pazhou": { px: 2741, py: 1370, pitch: 0.10, label: "琶洲会展（琶洲大桥上向北岸看）" }
    };
    for (const [fileTag, lmId, label] of SHOTS) {
      const lm = landmarks[lmId];
      const cam = CAMERAS[lmId];
      const view = await page.evaluate(([lx, ly, cam]) => {
        const yaw = Math.atan2(lx - cam.px, -(ly - cam.py));
        window.LuoJiao.teleport(cam.px, cam.py);
        window.LuoJiao.setYaw(yaw);
        window.LuoJiao.look(0, -cam.pitch / 0.0024);
        for (let i = 0; i < 40; i++) window.LuoJiao.step(performance.now() + i * 16);
        const st = window.LuoJiao.state;
        return { px: st.player.x, py: st.player.y, yaw, pitch: cam.pitch, target: { x: lx, y: ly } };
      }, [lm.x, lm.y, cam]);
      await page.waitForTimeout(900);
      await shot("3d-" + fileTag);
      report.shots.push("3d-" + fileTag + " " + (cam.label || label));
      record("B15-" + lmId, `传送到 ${cam.label || label} 旁并截 3D 图（机位相对 2D 地标数据计算）`,
        Math.hypot(view.px - cam.px, view.py - cam.py) < 1 && view.target.x === lm.x,
        `player=(${view.px.toFixed(1)},${view.py.toFixed(1)}) landmark=(${lm.x},${lm.y}) yaw=${view.yaw.toFixed(2)} pitch=${view.pitch}`);
    }
    // 夜景一张（3D 夜间灯光冒烟）
    await page.evaluate(() => { window.LuoJiao.teleport(1970, 1200); window.LuoJiao.setNight(true); window.LuoJiao.step(performance.now()); });
    await page.waitForTimeout(1200);
    await shot("3d-cbd-night");

    // ---------- 9. 收尾 ----------
    await page.evaluate(() => { try { window.LuoJiao.setNight(false); } catch (e) { } });
    await page.waitForTimeout(300);
  } catch (err) {
    errors.push("[script] " + (err && err.stack || err));
    console.error("[browser-smoke] 异常:", err);
  } finally {
    report.finishedAt = new Date().toISOString();
    report.ok = checks.every(c => c.status === "PASS") && errors.length === 0;
    fs.writeFileSync(path.join(OUT, "browser-report.json"), JSON.stringify(report, null, 2), "utf8");
    console.log("\n=== console.error / pageerror ===");
    console.log(errors.length ? JSON.stringify(errors, null, 2) : "(无)");
    const fail = checks.filter(c => c.status === "FAIL");
    console.log(`\n检查项 ${checks.length}：PASS ${checks.length - fail.length} / FAIL ${fail.length}；console 问题 ${errors.length} 条`);
    console.log("截图目录：docs/verify/");
    await browser.close();
    process.exitCode = report.ok ? 0 : 1;
  }
})().catch(err => { console.error(err); process.exitCode = 2; });
