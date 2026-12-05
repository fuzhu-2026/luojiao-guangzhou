#!/usr/bin/env node
/* S8 静态检查：编码（E1/M21）+ 4 个文件的关键修复标记 + 假门/旧镜像公式已移除 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.argv[2] || path.resolve(__dirname, "..", ".."));
const OUT = path.join(ROOT, "docs", "s8-scene", "after");
fs.mkdirSync(OUT, { recursive: true });
const FILES = ["js/view3d.js", "js/npcs3d.js", "js/crowd3d.js", "js/props3d.js"];
const checks = [];
function record(id, desc, pass, detail) {
  checks.push({ id, desc, status: pass ? "PASS" : "FAIL", detail: detail == null ? "" : String(detail) });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${id} ${desc}${pass ? "" : " :: " + detail}`);
}
const text = {};
const enc = [];
FILES.forEach(f => {
  const buf = fs.readFileSync(path.join(ROOT, f));
  let ok = true, err = "";
  try { new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch (e) { ok = false; err = e.message; }
  const s = buf.toString("utf8");
  const replacement = (s.match(/\uFFFD/g) || []).length;
  const nonAscii = [...s].filter(ch => ch.charCodeAt(0) > 127).length;
  text[f] = s;
  enc.push({ file: f, bytes: buf.length, utf8: ok, replacementChars: replacement, nonAsciiChars: nonAscii, error: err });
  record("E1-" + f, `${f} 为合法 UTF-8 且无 U+FFFD 替换符`, ok && replacement === 0, JSON.stringify({ bytes: buf.length, nonAscii }));
});
fs.writeFileSync(path.join(OUT, "encoding.txt"),
  "# E1 / M21 编码校验（TextDecoder('utf-8',{fatal:true})）\n" +
  JSON.stringify(enc, null, 2) + "\n", "utf8");
// 中文纹理文案（站名牌/商铺招牌/广州站招牌）
record("E1-zh", "中文 Canvas 纹理文案仍在（站名/商铺/广州站招牌），可在截图中看到中文",
  /广州站/.test(text["js/view3d.js"]) && /站名|stationNameCell|广州 · 落脚/.test(text["js/view3d.js"]) && /signTex\(/.test(text["js/props3d.js"]),
  "view3d 含 广州站/站名贴图，props3d 含商铺招牌 Canvas 纹理");

const v = text["js/view3d.js"], n = text["js/npcs3d.js"], c = text["js/crowd3d.js"], p = text["js/props3d.js"];
const has = (s, str) => s.indexOf(str) >= 0;
const not = (s, str) => s.indexOf(str) < 0;

record("M19", "props3d 车轮 Cylinder 几何轴 y→z（rotateX π/2），车身落在轮顶",
  has(p, "geo.rotateX(Math.PI / 2)") && has(p, "function wheel(") && has(p, "wheel(-0.6, 0, 0.3") && has(p, "box(0, 0.52, 0, 1.6"),
  "wheel() 轴水平 + 车身底 0.52");
record("M7-props", "props3d 已删除假门脸（店门/防盗门），真门由 view3d.buildDoors 统一放外墙",
  not(p, "防盗门") && not(p, "box(0, 0, 0, 3.0, 3.4, 0.3") && has(p, "真门脸由 view3d.buildDoors"),
  "shop/home 构建器不再造门板/墙面");
record("M6-props", "props3d faceRoad 用 atan2(dx,dz)（旧 atan2(dx,-dz) 已移除）",
  has(p, "Math.atan2(best.px - x, best.py - y)") && not(p, "Math.atan2(best.px - x, -(best.py - y))"),
  "局部 +z 对准道路");
record("M6-view", "view3d nearestRoadAngle 用 atan2(dx,dz)（旧镜像已移除）",
  has(v, "Math.atan2(best.px - x, best.py - y)") && not(v, "Math.atan2(best.px - x, -(best.py - y))"),
  "门/站体朝向");
record("M6-crowd", "crowd3d 车辆车道朝向 atan2(dx,dz)（旧 atan2(dx,-dy) 已移除）",
  has(c, "Math.atan2(seg.dx, seg.dy)") && not(c, "Math.atan2(seg.dx, -seg.dy)"),
  "南北向车辆不再倒着开");
record("M7-view", "view3d 门用射线-AABB 求交 rayRectExit + 位置/转角同法线",
  has(v, "function rayRectExit(") && has(v, "Math.atan2(hit.nx, hit.nz)"),
  "门板点=外墙出射点，rotation.y=外法线");
record("M2", "LM_TARGET_SIZE 只做 collider×≤1.5 外扩（LM_EXPAND_MAX=1.5）",
  has(v, "const LM_EXPAND_MAX = 1.5") && has(v, "Math.min(t.w, c.w * LM_EXPAND_MAX)"),
  "地标体量=collider 实际尺寸");
record("M3", "view3d 暴露 landmarkLayout()/hiddenBuildings 供 world.js 清碰撞掩膜",
  has(v, "landmarkLayout: function") && has(v, "hiddenBuildings: hiddenBuildings") && has(v, "function computeLandmarkLayout("),
  "纯数据布局，build 前可调用");
record("M8", "view3d 暴露 gateColliders() + 牌坊柱按 collider 画（resolveGatePair/buildGateArch）",
  has(v, "gateColliders: gateColliders") && has(v, "function buildGateArch(") && has(v, "function resolveGatePair("),
  "视觉=碰撞；退化时回退 gateColliders 布局");
record("M5", "水面 ShaderMaterial 接雾（uFogColor/uFogNear/uFogFar）+ 菲涅尔权重收敛",
  has(v, "uFogColor") && has(v, "uFogNear") && has(v, "smoothstep(uFogNear, uFogFar, dist)") && has(v, "fres * 0.55"),
  "远处水面随雾淡出");
record("M9", "立面图集改「一层模块」per-instance instanceTile 平铺（floors=round(h/6)）",
  has(v, "function patchTileUv(") && has(v, "instanceTile") && has(v, "WALL_TILE_H = 6") && has(v, "Math.round(bodyH / WALL_TILE_H)"),
  "层高/窗尺寸归一");
record("M10", "树冠底抬到眼高+0.8 以上（trunkH = 4.3 + crownR*0.3）",
  has(v, "const trunkH = 4.3 + crownR * 0.3") && has(v, "treeCrownBottomMin"),
  "树冠底恒 4.3 单位");
record("M11", "crowd3d 船沿 RIVER.center 采样 isWater 点 + y 高于水面",
  has(c, "function riverPath()") && has(c, "placeBoat(") && has(c, "WATER_Y + 0.08") && has(c, "M.isWater(x, z)"),
  "船位在水里");
record("M14", "大剧院双砾球心抬到 h/2（底贴地）",
  has(v, "const h1 = 14, h2 = 10") && has(v, "h1 / 2"),
  "不再埋地 6.6");
record("M15", "广州塔 bodyH=241>230、环梁 y=2.8 在基座之上、天线 4 段可见",
  has(v, "const bodyH = 241") && has(v, "ringBaseY") && has(v, "const secs = [") && has(v, "citicVisualH: 230"),
  "塔高/环梁/天线");
record("M16", "NPC 面朝最近道路 + findNearestWalkable 校正",
  has(n, "Math.atan2(road.x - x, road.y - y)") && has(n, "findNearestWalkable") && has(n, "NPC_HEIGHT"),
  "无随机朝向");
record("M17", "玩家背包在背后（z=-0.3）+ 模型身高 3.3（PLAYER_RIG_SCALE）",
  has(v, "0, 1.5, -0.3") && has(v, "PLAYER_RIG_SCALE") && has(v, "const PLAYER_MODEL_H = 2.43"),
  "第三人称能看到背包");
record("M18", "默认不投影时用假接触阴影（静态 1 个 InstancedMesh + 人流/车/船/船各 1 个）",
  has(v, "function buildStaticContactShadows(") && has(n, "function buildContactShadows(") && has(c, "pedShadow") && has(c, "carShadow"),
  "树/道具/NPC/行人/车/船脚下暗斑");
record("M20", "天空球跟随相机（skyMesh.position.copy(camera.position)）",
  has(v, "skyMesh.position.copy(camera.position)") && has(v, "followsCamera: true"),
  "地图角落不会跑出球外");

const report = { root: ROOT, finishedAt: new Date().toISOString(), checks };
report.ok = checks.every(ch => ch.status === "PASS");
fs.writeFileSync(path.join(OUT, "static-check.json"), JSON.stringify(report, null, 2), "utf8");
const fail = checks.filter(ch => ch.status === "FAIL");
console.log(`\n静态检查 ${checks.length}：PASS ${checks.length - fail.length} / FAIL ${fail.length}`);
process.exitCode = report.ok ? 0 : 1;
