#!/usr/bin/env node
/* S8 scene baseline probe: dump landmark/collider/props/scene facts + baseline screenshots.
   Usage: node docs/scripts/s8-probe.mjs [worktreeRoot] [outDir] */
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
const OUT = path.resolve(process.argv[3] || path.join(ROOT, "docs", "s8-scene"));
const INDEX = path.join(ROOT, "index.html");
fs.mkdirSync(OUT, { recursive: true });

const errors = [];
(async () => {
  const browser = await chromium.launch({
    executablePath: CHROME, headless: true,
    args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist",
      "--allow-file-access-from-files", "--disable-features=CalculateNativeWinOcclusion"]
  });
  const page = await browser.newPage({ viewport: { width: 1560, height: 940 }, deviceScaleFactor: 1 });
  page.on("console", m => { if (m.type() === "error") errors.push("[console.error] " + m.text()); });
  page.on("pageerror", e => errors.push("[pageerror] " + e.message));

  const shot = async (name, quality = 84) => {
    const file = path.join(OUT, "baseline-" + name + ".jpg");
    await page.screenshot({ path: file, type: "jpeg", quality });
    return file;
  };

  try {
    await page.goto("file:///" + INDEX.replace(/\\/g, "/"));
    await page.waitForTimeout(2500);
    await page.click("#btnStart");
    await page.waitForTimeout(1500);
    const intro = await page.evaluate(() => { const b = document.querySelector("#introGo"); return !!b && b.offsetParent !== null; });
    if (intro) await page.click("#introGo");
    await page.waitForTimeout(2500);

    const boot = await page.evaluate(() => {
      const D = window.GAME_DATA, M = window.MapSystem, V = window.View3D, L = window.LuoJiao;
      const s = L.state;
      const colliders = M.getColliders();
      const byTag = {};
      colliders.forEach(c => {
        const t = c.tag || "untagged";
        if (!byTag[t]) byTag[t] = [];
        byTag[t].push([+c.x.toFixed(2), +c.y.toFixed(2), +c.w.toFixed(2), +c.h.toFixed(2)]);
      });
      const keepTags = ["station", "station-clock", "zhongda-gate", "zhongda-pillar-l", "zhongda-pillar-r",
        "arch-pillar-l", "arch-pillar-r", "canton-tower", "citic", "expo", "opera", "zhenhai", "sacred-heart",
        "customs", "zhongshan-hall", "ancestral", "five-rams", "haixinsha-seat", "stadium", "cbd", "baiyun-pavilion"];
      const lmColliders = {};
      keepTags.forEach(t => { if (byTag[t]) lmColliders[t] = byTag[t]; });
      const lms = (D.LANDMARKS || []).map(l => ({ id: l.id, name: l.name, x: l.x, y: l.y, footprint: l.footprint || null, draw: l.draw || null }));
      return {
        world: D.WORLD, unitsPerMeter: D.WORLD.unitsPerMeter,
        start: { x: s.player.x, y: s.player.y, yaw: s.player.facing },
        spawnInfo: {
          walkable: M.isWalkable(s.player.x, s.player.y, 0.8),
          water: M.isWater(s.player.x, s.player.y),
          nearWalk: M.findNearestWalkable ? M.findNearestWalkable(s.player.x, s.player.y, 30) : null
        },
        eyeHeight: V.eyeHeight,
        view3dStats: V.stats ? V.stats() : null,
        shadowsEnabled: V.shadowsEnabled ? V.shadowsEnabled() : null,
        bridgeCount: V.bridgeCount ? V.bridgeCount() : null,
        landmarkCount: lms.length, landmarks: lms,
        colliderCount: colliders.length,
        lmColliders,
        propPois: (D.POIS || []).filter(p => ["board", "job", "shop", "home", "view", "rest", "amenity", "charity", "final", "story"].indexOf(p.kind) >= 0).map(p => ({ id: p.id, kind: p.kind, x: p.x, y: p.y })),
        roads: (D.ROADS || []).length,
        river: {
          centerCount: D.RIVER.center.length,
          widthsHead: D.RIVER.widths.slice(0, 6),
          channels: (D.RIVER.channels || []).length,
          islands: (D.RIVER.islands || []).length
        },
        crowd: window.Crowd3D && window.Crowd3D.debugInfo ? window.Crowd3D.debugInfo() : null,
        npcCount: window.Npcs3D ? window.Npcs3D.count() : null
      };
    });
    fs.writeFileSync(path.join(OUT, "baseline-boot.json"), JSON.stringify(boot, null, 2), "utf8");

    // orientation analysis: old vs fixed formula for props faceRoad
    const orient = await page.evaluate(() => {
      const D = window.GAME_DATA;
      function roadPoint(x, y) {
        let best = null, bestD = Infinity;
        (D.ROADS || []).forEach(r => {
          for (let i = 0; i < r.pts.length - 1; i++) {
            const ax = r.pts[i][0], ay = r.pts[i][1], bx = r.pts[i + 1][0], by = r.pts[i + 1][1];
            const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
            let t = ((x - ax) * dx + (y - ay) * dy) / l2; t = Math.max(0, Math.min(1, t));
            const px = ax + dx * t, py = ay + dy * t;
            const d = (x - px) ** 2 + (y - py) ** 2;
            if (d < bestD) { bestD = d; best = { px, py, d: Math.sqrt(d) }; }
          }
        });
        return best;
      }
      function fwd(ang) { return { x: Math.sin(ang), z: Math.cos(ang) }; }
      const kinds = ["board", "job", "shop", "home", "view", "rest", "amenity", "charity", "final"];
      const rows = [];
      (D.POIS || []).forEach(p => {
        if (kinds.indexOf(p.kind) < 0) return;
        const rp = roadPoint(p.x, p.y);
        if (!rp || rp.d < 0.01) return;
        const tx = (rp.px - p.x) / rp.d, tz = (rp.py - p.y) / rp.d;
        const oldAng = Math.atan2(rp.px - p.x, -(rp.py - p.y));
        const newAng = Math.atan2(rp.px - p.x, rp.py - p.y);
        const o = fwd(oldAng), n = fwd(newAng);
        const dotOld = o.x * tx + o.z * tz, dotNew = n.x * tx + n.z * tz;
        rows.push({ id: p.id, kind: p.kind, d: +rp.d.toFixed(1), oldErr: +(Math.acos(Math.max(-1, Math.min(1, dotOld))) * 180 / Math.PI).toFixed(1), newErr: +(Math.acos(Math.max(-1, Math.min(1, dotNew))) * 180 / Math.PI).toFixed(1) });
      });
      const badOld = rows.filter(r => r.oldErr > 90);
      const badNew = rows.filter(r => r.newErr > 1);
      return { total: rows.length, badOldCount: badOld.length, badNewCount: badNew.length, badOld, badNew, rows };
    });
    fs.writeFileSync(path.join(OUT, "baseline-ori.json"), JSON.stringify(orient, null, 2), "utf8");

    // screenshots: spawn view, station close, tower, zhongda gate, beijing road, tree level, sky corner, bridge deck, opera, sha mian
    async function view(name, x, y, yaw, pitchBlocks) {
      await page.evaluate(([x, y, yaw, pb]) => {
        window.LuoJiao.teleport(x, y);
        window.LuoJiao.setYaw(yaw);
        window.LuoJiao.look(0, -pb / 0.0024);
        for (let i = 0; i < 40; i++) window.LuoJiao.step(performance.now() + i * 16);
      }, [x, y, yaw, pitchBlocks || 0]);
      await page.waitForTimeout(800);
      return shot(name);
    }
    const lm = {};
    boot.landmarks.forEach(l => { lm[l.id] = l; });
    const lookYaw = (px, py, tx, ty) => Math.atan2(tx - px, -(ty - py));
    await shot("spawn");
    // station area
    await view("station-front", 1000, 760, lookYaw(1000, 760, 1064, 702), 0.06);
    await view("station-spawn-look", 1070, 715, 0.9, 0.04);
    if (lm["canton-tower"]) await view("tower", 2120.6, 1273.8, lookYaw(2120.6, 1273.8, lm["canton-tower"].x, lm["canton-tower"].y), 0.3);
    if (lm["zhongda"]) await view("zhongda-gate", lm["zhongda"].x - 10, lm["zhongda"].y - 45, lookYaw(lm["zhongda"].x - 10, lm["zhongda"].y - 45, lm["zhongda"].x, lm["zhongda"].y), 0.02);
    if (lm["beijing-road"]) await view("beijing-road", lm["beijing-road"].x, lm["beijing-road"].y - 45, lookYaw(lm["beijing-road"].x, lm["beijing-road"].y - 45, lm["beijing-road"].x, lm["beijing-road"].y), 0.04);
    if (lm["opera"]) await view("opera", lm["opera"].x - 40, lm["opera"].y - 50, lookYaw(lm["opera"].x - 40, lm["opera"].y - 50, lm["opera"].x, lm["opera"].y), 0.1);
    if (lm["shamian"]) await view("shamian", lm["shamian"].x, lm["shamian"].y - 160, lookYaw(lm["shamian"].x, lm["shamian"].y - 160, lm["shamian"].x, lm["shamian"].y), 0.02);
    // tree/eye height test near spawn
    await view("tree-eye", 1180, 850, 0, 0.0);
    // sky corner: map corner (near west/south edge)
    await view("sky-corner", 60, 2140, 0, 0.55);
    // bridge deck (haizhu bridge)
    const bridge = await page.evaluate(() => {
      const D = window.GAME_DATA, M = window.MapSystem;
      const b = (D.BRIDGES || []).find(x => x.id === "haizhu") || (D.BRIDGES || [])[0];
      return b ? { id: b.id, x: b.x, y: b.y, angle: b.angle } : null;
    });
    if (bridge) await view("bridge-deck", bridge.x, bridge.y, 0, 0.0);
    // station sign close (metro entrance at a detail-LOD near station)
    const signShot = await page.evaluate(() => {
      const D = window.GAME_DATA;
      const st = (D.TRANSIT_STOPS || []).find(s => s.name && s.name.indexOf("公园前") >= 0) || (D.TRANSIT_STOPS || [])[0];
      const p = window.LuoJiao.state.player;
      return { stop: st ? { id: st.id, name: st.name, x: st.x, y: st.y } : null, player: { x: p.x, y: p.y } };
    });
    if (signShot.stop) {
      // stand ~20 units south of the stop, look at it
      const sx = signShot.stop.x, sy = signShot.stop.y;
      await view("station-sign", sx, sy - 24, lookYaw(sx, sy - 24, sx, sy), 0.16);
    }
    // night water / sky
    await page.evaluate(() => {
      window.LuoJiao.teleport(900, 1250); window.LuoJiao.setYaw(0); window.LuoJiao.setNight(false);
      for (let i = 0; i < 20; i++) window.LuoJiao.step(performance.now() + i * 16);
    });
    await page.waitForTimeout(800);
    await shot("river");
    await page.evaluate(() => { window.LuoJiao.teleport(2120.6, 1273.8); window.LuoJiao.setYaw(-0.6); for (let i = 0; i < 20; i++) window.LuoJiao.step(performance.now() + i * 16); });
    await page.waitForTimeout(700);
    await shot("tower-water");

    const extras = await page.evaluate(() => {
      const D = window.GAME_DATA, M = window.MapSystem;
      // door targets for POIs currently used by buildDoors
      const enterable = (D.POIS || []).filter(poi => poi.kind === "shop" || poi.kind === "home" || poi.kind === "charity" || poi.kind === "final" ||
        (poi.kind === "job" && ["teahouse", "delivery", "sorting", "expo"].indexOf(poi.jobId) >= 0));
      const colliders = M.getColliders();
      const rows = enterable.map(poi => {
        let rect = null, bestD = Infinity;
        colliders.forEach(c => {
          const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
          const d = (cx - poi.x) ** 2 + (cy - poi.y) ** 2;
          if (d < bestD) { bestD = d; rect = c; }
        });
        if (!rect || bestD > 3600) return { id: poi.id, kind: poi.kind, noRect: true };
        // old door placement (mirror + component * half width)
        let best = null, bd = Infinity;
        (D.ROADS || []).forEach(r => {
          for (let i = 0; i < r.pts.length - 1; i++) {
            const ax = r.pts[i][0], ay = r.pts[i][1], bx = r.pts[i + 1][0], by = r.pts[i + 1][1];
            const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
            let t = ((poi.x - ax) * dx + (poi.y - ay) * dy) / l2; t = Math.max(0, Math.min(1, t));
            const px = ax + dx * t, py = ay + dy * t;
            const d = (poi.x - px) ** 2 + (poi.y - py) ** 2;
            if (d < bd) { bd = d; best = { px, py }; }
          }
        });
        const ang = best ? Math.atan2(best.px - poi.x, -(best.py - poi.y)) : 0;
        const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
        const ox = cx + Math.sin(ang) * (rect.w / 2 + 0.2), oy = cy - Math.cos(ang) * (rect.h / 2 + 0.2);
        const inside = ox > rect.x && ox < rect.x + rect.w && oy > rect.y && oy < rect.y + rect.h;
        // distance from door point to rect border
        const dLeft = ox - rect.x, dRight = rect.x + rect.w - ox, dTop = oy - rect.y, dBottom = rect.y + rect.h - oy;
        const minBorder = Math.min(Math.abs(dLeft), Math.abs(dRight), Math.abs(dTop), Math.abs(dBottom));
        return { id: poi.id, kind: poi.kind, poi: [+poi.x.toFixed(1), +poi.y.toFixed(1)], rect: [+rect.x.toFixed(1), +rect.y.toFixed(1), +rect.w.toFixed(1), +rect.h.toFixed(1)], oldDoor: [+ox.toFixed(1), +oy.toFixed(1)], inside, minBorder: +minBorder.toFixed(2), bestRoadD: +Math.sqrt(bd).toFixed(1) };
      });
      return {
        enterableCount: rows.length,
        buriedInside: rows.filter(r => r.inside).length,
        farFromBorder: rows.filter(r => r.minBorder > 1.5).length,
        rows
      };
    });
    fs.writeFileSync(path.join(OUT, "baseline-doors.json"), JSON.stringify(extras, null, 2), "utf8");
    fs.writeFileSync(path.join(OUT, "baseline-errors.json"), JSON.stringify(errors, null, 2), "utf8");

    console.log(JSON.stringify({
      out: OUT,
      console: errors,
      start: boot.start, spawnInfo: boot.spawnInfo,
      stats: boot.view3dStats, shadows: boot.shadowsEnabled,
      landmarkCount: boot.landmarkCount, colliderCount: boot.colliderCount,
      orient: { total: orient.total, badOld: orient.badOldCount, badNew: orient.badNewCount },
      doors: { enterable: extras.enterableCount, buriedOld: extras.buriedInside, farOld: extras.farFromBorder },
      crowd: boot.crowd
    }, null, 2));
  } catch (err) {
    errors.push("[script] " + (err && err.stack || err));
    console.error("PROBE FAILED", err);
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(OUT, "baseline-errors.json"), JSON.stringify(errors, null, 2), "utf8");
    await browser.close();
  }
})();
