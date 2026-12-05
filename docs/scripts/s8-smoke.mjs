#!/usr/bin/env node
/* S8 quick smoke: load game, collect console errors, dump debugScene, screenshot spawn. */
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
const OUT = path.join(ROOT, "docs", "s8-scene", "after");
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({
    executablePath: CHROME, headless: true,
    args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist",
      "--allow-file-access-from-files", "--disable-features=CalculateNativeWinOcclusion"]
  });
  const page = await browser.newPage({ viewport: { width: 1560, height: 940 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("console", m => { if (m.type() === "error") errors.push("[console.error] " + m.text()); });
  page.on("pageerror", e => errors.push("[pageerror] " + e.message + "\n" + (e.stack || "").split("\n").slice(0, 4).join("\n")));
  try {
    await page.goto("file:///" + path.join(ROOT, "index.html").replace(/\\/g, "/"));
    await page.waitForTimeout(2500);
    await page.click("#btnStart");
    await page.waitForTimeout(1400);
    const intro = await page.evaluate(() => { const b = document.querySelector("#introGo"); return !!b && b.offsetParent !== null; });
    if (intro) await page.click("#introGo");
    await page.waitForTimeout(2600);
    const ready = await page.evaluate(() => !!(window.View3D && window.View3D.isReady && window.View3D.isReady()));
    console.log("View3D ready:", ready, "errors:", errors.length);
    if (!ready) { console.log(JSON.stringify(errors, null, 2)); process.exitCode = 1; }
    const dbg = await page.evaluate(() => window.View3D.debugScene ? window.View3D.debugScene() : null);
    fs.writeFileSync(path.join(OUT, "verify-debug.json"), JSON.stringify({ ready, errors, debug: dbg }, null, 2), "utf8");
    await page.screenshot({ path: path.join(OUT, "quick-spawn.jpg"), type: "jpeg", quality: 84 });
    console.log(JSON.stringify({
      ready, errors: errors.slice(0, 6),
      eye: dbg && dbg.eyeHeight,
      station: dbg && dbg.station,
      trees: dbg && dbg.trees,
      tower: dbg && dbg.tower,
      shadows: dbg && dbg.shadows,
      playerModel: dbg && dbg.playerModel,
      npcModel: dbg && dbg.npcModel,
      crowd: dbg && dbg.crowd && { pedScale: dbg.crowd.pedScale, pedHeight: dbg.crowd.pedHeight, boats: dbg.crowd.boats },
      npcs: dbg && dbg.npcs && { count: dbg.npcs.count, height: dbg.npcs.height, badOrient: dbg.npcs.badOrient, unwalkable: dbg.npcs.unwalkable },
      doors: dbg && dbg.doors && dbg.doors.length,
      landmarks: dbg && dbg.landmarks && dbg.landmarks.length
    }, null, 1));
  } catch (err) {
    console.error("SMOKE FAIL", err);
    console.log(JSON.stringify(errors, null, 2));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
