/* =========================================================
   落脚广州 · 人流车流（InstancedMesh，轻量AI，LOD三档）
   行人沿可通行区慢走/停留/转弯；车辆沿道路右侧行驶；
   夜间人少车开灯；雨天行人打伞。不加入碰撞、不撞玩家。
   ========================================================= */
(function () {
  "use strict";
  const D = window.GAME_DATA;
  const M = window.MapSystem;
  const T = window.THREE;

  const MAX_PED = 300, MAX_CAR = 120;
  let scene = null;
  let pedBody = null, pedHead = null, pedHair = null, pedArmL = null, pedArmR = null, pedLegL = null, pedLegR = null, pedUmb = null;
  const pedParts = () => [pedBody, pedHead, pedHair, pedArmL, pedArmR, pedLegL, pedLegR];
  let carBody = null, carTop = null, carLight = null;
  let boatMesh = null, birdMesh = null;
  let peds = [], cars = [], boats = [], birds = [];
  let lanes = [];
  let night = 0, rain = false;
  let activePed = 200, activeCar = 60;

  function hash(n) { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
  const _lm = new T.Matrix4(), _pm = new T.Matrix4(), _off = new T.Matrix4(), _rot = new T.Matrix4();
  const _lq = new T.Quaternion(), _lp = new T.Vector3(), _ls = new T.Vector3(1, 1, 1);
  const XAXIS = new T.Vector3(1, 0, 0);
  function setLimb(mesh, i, px, py, pz, ang, ox, oy, swingX) {
    _lq.setFromAxisAngle(YAXIS, ang);
    _lp.set(px, py, pz);
    _pm.compose(_lp, _lq, _ls);
    _off.makeTranslation(ox, oy, 0);
    _rot.makeRotationX(swingX);
    _lm.copy(_pm).multiply(_off).multiply(_rot);
    mesh.setMatrixAt(i, _lm);
  }
  const tmpM = new T.Matrix4();
  const tmpQ = new T.Quaternion();
  const tmpP = new T.Vector3();
  const tmpS = new T.Vector3();
  const tmpC = new T.Color();
  const YAXIS = new T.Vector3(0, 1, 0);

  function buildLanes() {
    lanes = [];
    const add = (pts, w, major) => {
      // 累积长度
      let total = 0; const segs = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1];
        const len = Math.hypot(dx, dy);
        segs.push({ ax: pts[i][0], ay: pts[i][1], dx, dy, len, start: total });
        total += len;
      }
      lanes.push({ segs, total, w, major });
    };
    (D.ROADS || []).forEach(r => add(r.pts, r.w, r.major));
    (D.MINOR_LANES || []).forEach(r => add(r.pts, r.w, false));
  }

  function lanePoint(lane, s, offset) {
    s = ((s % lane.total) + lane.total) % lane.total;
    let seg = lane.segs[lane.segs.length - 1];
    for (const sg of lane.segs) { if (s <= sg.start + sg.len) { seg = sg; break; } }
    const t = (s - seg.start) / (seg.len || 1);
    const nx = -seg.dy / (seg.len || 1), ny = seg.dx / (seg.len || 1);
    return {
      x: seg.ax + seg.dx * t + nx * offset,
      y: seg.ay + seg.dy * t + ny * offset,
      ang: Math.atan2(seg.dx, -seg.dy)
    };
  }

  let spawnCenter = { x: 526, y: 582 };
  // 行人只在陆地：可走且不在河道（桥面虽可走但两侧是水面）
  function pedWalkable(x, y, r) {
    return M.isWalkable(x, y, r) && !M.isRiverChannel(x, y);
  }
  function spawnPed(i) {
    // 大部分偏置在玩家附近，保证街道人气；其余散布全图
    const local = i % 3 !== 0;
    for (let tries = 0; tries < 14; tries++) {
      let x, y;
      if (local) {
        x = spawnCenter.x + (hash(i * 7.3 + tries) - 0.5) * 500;
        y = spawnCenter.y + (hash(i * 3.1 + tries + 99) - 0.5) * 400;
      } else {
        x = 60 + hash(i * 7.3 + tries) * (D.WORLD.w - 120);
        y = 380 + hash(i * 3.1 + tries + 99) * 1650;
      }
      if (x > 30 && x < D.WORLD.w - 30 && y > 30 && y < D.WORLD.h - 30 && pedWalkable(x, y, 1)) {
        return { x, y, ang: hash(i * 5.7) * Math.PI * 2, speed: 1.2 + hash(i * 9.1) * 1.2, state: 0, timer: hash(i) * 4, phase: hash(i * 2.2) * 6.28, hue: hash(i * 4.4) };
      }
    }
    let fx = spawnCenter.x, fy = spawnCenter.y;
    if (M.findNearestWalkable) {
      for (let k = 0; k < 8; k++) {
        const cand = M.findNearestWalkable(spawnCenter.x + (k - 4) * 30, spawnCenter.y + 40, 80);
        if (cand && !M.isRiverChannel(cand.x, cand.y)) { fx = cand.x; fy = cand.y; break; }
      }
    }
    return { x: fx, y: fy, ang: 0, speed: 1.4, state: 0, timer: 2, phase: 0, hue: 0.5 };
  }

  function build(targetScene, player) {
    scene = targetScene;
    if (!scene || !T) return;
    if (player) spawnCenter = { x: player.x, y: player.y };
    buildLanes();

    // 行人：分部位人形（躯干/头/发/双臂/双腿）+ 伞
    const lam = (c) => new T.MeshLambertMaterial({ color: c });
    const torsoGeo = new T.BoxGeometry(0.5, 0.75, 0.3); torsoGeo.translate(0, 1.25, 0);
    pedBody = new T.InstancedMesh(torsoGeo, lam(0xffffff), MAX_PED);
    const headGeo = new T.SphereGeometry(0.2, 8, 6); headGeo.translate(0, 1.78, 0);
    pedHead = new T.InstancedMesh(headGeo, lam(0xd8b48c), MAX_PED);
    const hairGeo = new T.SphereGeometry(0.21, 8, 6, 0, Math.PI * 2, 0, Math.PI * 0.5); hairGeo.translate(0, 1.8, 0);
    pedHair = new T.InstancedMesh(hairGeo, lam(0x2a2622), MAX_PED);
    const armGeo = new T.BoxGeometry(0.14, 0.7, 0.18); armGeo.translate(0, -0.35, 0);
    pedArmL = new T.InstancedMesh(armGeo, lam(0xffffff), MAX_PED);
    pedArmR = new T.InstancedMesh(armGeo, lam(0xffffff), MAX_PED);
    const legGeo = new T.BoxGeometry(0.18, 0.9, 0.22); legGeo.translate(0, -0.45, 0);
    pedLegL = new T.InstancedMesh(legGeo, lam(0x3a4a5e), MAX_PED);
    pedLegR = new T.InstancedMesh(legGeo, lam(0x3a4a5e), MAX_PED);
    const umbGeo = new T.ConeGeometry(0.7, 0.35, 8); umbGeo.translate(0, 2.1, 0);
    pedUmb = new T.InstancedMesh(umbGeo, lam(0x3f6c83), MAX_PED);
    pedParts().forEach(m => { m.frustumCulled = false; scene.add(m); });
    scene.add(pedUmb); pedUmb.frustumCulled = false;
    peds = [];
    for (let i = 0; i < MAX_PED; i++) {
      peds.push(spawnPed(i));
      const c = tmpC.setHSL(peds[i].hue, 0.4, 0.45);
      pedBody.setColorAt(i, c); pedArmL.setColorAt(i, c); pedArmR.setColorAt(i, c);
    }
    pedBody.instanceColor.needsUpdate = true;
    pedArmL.instanceColor.needsUpdate = true;
    pedArmR.instanceColor.needsUpdate = true;

    // 车辆：车身 + 顶 + 灯
    const carGeo = new T.BoxGeometry(1.8, 1.0, 4.0);
    carGeo.translate(0, 0.6, 0);
    carBody = new T.InstancedMesh(carGeo, new T.MeshLambertMaterial({ color: 0xffffff }), MAX_CAR);
    const topGeo = new T.BoxGeometry(1.6, 0.7, 2.0);
    topGeo.translate(0, 1.4, -0.2);
    carTop = new T.InstancedMesh(topGeo, new T.MeshLambertMaterial({ color: 0x9fb4c4 }), MAX_CAR);
    const lightGeo = new T.BoxGeometry(1.6, 0.2, 0.1);
    lightGeo.translate(0, 0.6, 2.0);
    carLight = new T.InstancedMesh(lightGeo, new T.MeshBasicMaterial({ color: 0xfff2d8 }), MAX_CAR);
    carBody.frustumCulled = false; carTop.frustumCulled = false; carLight.frustumCulled = false;
    scene.add(carBody); scene.add(carTop); scene.add(carLight);
    cars = [];
    for (let i = 0; i < MAX_CAR; i++) {
      const lane = lanes[i % lanes.length];
      const type = hash(i * 6.6);
      let color = 0xb8bcb4;
      if (type < 0.25) color = 0x5f887e; // 出租绿
      else if (type < 0.4) color = 0xb68a35; // 公交
      else if (type < 0.55) color = 0x8a8272; // 货车
      cars.push({ lane, s: hash(i * 3.3) * lane.total, speed: (lane.major ? 10 : 7) + hash(i * 8.8) * 6, dir: i % 2 === 0 ? 1 : -1, color });
      carBody.setColorAt(i, tmpC.set(color));
    }
    carBody.instanceColor.needsUpdate = true;

    // 船
    const boatGeo = new T.BoxGeometry(1.6, 0.6, 4.0);
    boatGeo.translate(0, 0.3, 0);
    boatMesh = new T.InstancedMesh(boatGeo, new T.MeshLambertMaterial({ color: 0x8a6f4d }), 6);
    boatMesh.frustumCulled = false;
    scene.add(boatMesh);
    boats = [];
    for (let i = 0; i < 6; i++) boats.push({ x: 300 + i * 450, y: 1240, speed: 1.5 + hash(i) * 1.5, dir: i % 2 === 0 ? 1 : -1 });

    // 鸟
    const birdGeo = new T.ConeGeometry(0.3, 0.8, 4);
    birdGeo.rotateX(Math.PI / 2);
    birdMesh = new T.InstancedMesh(birdGeo, new T.MeshLambertMaterial({ color: 0x4a4f48 }), 12);
    birdMesh.frustumCulled = false;
    scene.add(birdMesh);
    birds = [];
    for (let i = 0; i < 12; i++) birds.push({ x: 1000 + hash(i) * 1200, y: 400 + hash(i * 3) * 400, h: 20 + hash(i * 7) * 15, ang: hash(i * 5) * 6.28, speed: 3 + hash(i * 9) * 3 });
  }

  function setDensity(n, r) {
    night = n; rain = r;
    activePed = Math.round(n > 0.6 ? 45 : (r ? 90 : 220));
    activeCar = Math.round(n > 0.6 ? 30 : 70);
  }

  function update(dt, player, t) {
    if (!scene || !pedBody) return;
    spawnCenter = { x: player.x, y: player.y };
    // 行人
    for (let i = 0; i < MAX_PED; i++) {
      let p = peds[i];
      // 非激活行人先隐藏再 continue：避免夜间仍每帧 respawn + 重染色
      if (i >= activePed) {
        tmpM.makeScale(0, 0, 0);
        pedParts().forEach(m => m.setMatrixAt(i, tmpM));
        pedUmb.setMatrixAt(i, tmpM);
        continue;
      }
      // 过远的行人 respawn 到玩家附近，保持街道人气
      if (Math.hypot(p.x - player.x, p.y - player.y) > 600) {
        p = spawnPed(i);
        peds[i] = p;
        const rc = tmpC.setHSL(p.hue, 0.4, 0.45);
        pedBody.setColorAt(i, rc); pedArmL.setColorAt(i, rc); pedArmR.setColorAt(i, rc);
        pedBody.instanceColor.needsUpdate = true;
        pedArmL.instanceColor.needsUpdate = true;
        pedArmR.instanceColor.needsUpdate = true;
      }
      p.timer -= dt;
      if (p.timer <= 0) {
        p.state = p.state === 0 ? 1 : 0;
        p.timer = p.state === 0 ? 2 + hash(i + t) * 4 : 1 + hash(i * 2 + t) * 2;
        if (p.state === 0) p.ang += (hash(i * 3 + t) - 0.5) * 2;
      }
      if (p.state === 0) {
        const nx = p.x + Math.sin(p.ang) * p.speed * dt;
        const ny = p.y - Math.cos(p.ang) * p.speed * dt;
        if (pedWalkable(nx, ny, 0.6)) { p.x = nx; p.y = ny; }
        else p.ang += Math.PI * 0.5;
        // 避让玩家（只允许可走位移，防止入水/穿楼）
        const dx = p.x - player.x, dy = p.y - player.y;
        const d = Math.hypot(dx, dy);
        if (d < 3 && d > 0.01) {
          const nx = p.x + dx / d * dt * 2, ny = p.y + dy / d * dt * 2;
          if (pedWalkable(nx, ny, 0.6)) { p.x = nx; p.y = ny; }
        }
      }
      const walking = p.state === 0;
      const bob = walking ? Math.sin(t * 6 + p.phase) * 0.05 : 0;
      const swing = walking ? Math.sin(t * 6 + p.phase) * 0.5 : 0;
      tmpQ.setFromAxisAngle(YAXIS, p.ang);
      tmpP.set(p.x, bob, p.y); tmpS.set(1, 1, 1);
      tmpM.compose(tmpP, tmpQ, tmpS);
      pedBody.setMatrixAt(i, tmpM);
      pedHead.setMatrixAt(i, tmpM);
      pedHair.setMatrixAt(i, tmpM);
      setLimb(pedArmL, i, p.x, bob, p.y, p.ang, -0.32, 1.6, -swing * 0.8);
      setLimb(pedArmR, i, p.x, bob, p.y, p.ang, 0.32, 1.6, swing * 0.8);
      setLimb(pedLegL, i, p.x, bob, p.y, p.ang, -0.13, 0.9, swing);
      setLimb(pedLegR, i, p.x, bob, p.y, p.ang, 0.13, 0.9, -swing);
      if (rain) { pedUmb.setMatrixAt(i, tmpM); }
      else { tmpM.makeScale(0, 0, 0); pedUmb.setMatrixAt(i, tmpM); }
    }
    pedParts().forEach(m => { m.instanceMatrix.needsUpdate = true; });
    pedUmb.instanceMatrix.needsUpdate = true;

    // 车辆
    for (let i = 0; i < MAX_CAR; i++) {
      const c = cars[i];
      if (i >= activeCar) {
        tmpM.makeScale(0, 0, 0);
        carBody.setMatrixAt(i, tmpM); carTop.setMatrixAt(i, tmpM); carLight.setMatrixAt(i, tmpM);
        continue;
      }
      // 到玩家前减速
      const pt = lanePoint(c.lane, c.s, c.dir * c.lane.w * 0.25);
      const d = Math.hypot(pt.x - player.x, pt.y - player.y);
      const slow = d < 12 ? 0.3 : 1;
      c.s += c.speed * c.dir * slow * dt;
      const p2 = lanePoint(c.lane, c.s, c.dir * c.lane.w * 0.25);
      tmpQ.setFromAxisAngle(YAXIS, p2.ang + (c.dir < 0 ? Math.PI : 0));
      tmpP.set(p2.x, 0, p2.y); tmpS.set(1, 1, 1);
      tmpM.compose(tmpP, tmpQ, tmpS);
      carBody.setMatrixAt(i, tmpM);
      carTop.setMatrixAt(i, tmpM);
      if (night > 0.4) carLight.setMatrixAt(i, tmpM);
      else { tmpM.makeScale(0, 0, 0); carLight.setMatrixAt(i, tmpM); }
    }
    carBody.instanceMatrix.needsUpdate = true;
    carTop.instanceMatrix.needsUpdate = true;
    carLight.instanceMatrix.needsUpdate = true;

    // 船
    for (let i = 0; i < boats.length; i++) {
      const b = boats[i];
      b.x += b.speed * b.dir * dt;
      if (b.x < 100 || b.x > D.WORLD.w - 100) b.dir *= -1;
      tmpQ.setFromAxisAngle(YAXIS, b.dir > 0 ? Math.PI / 2 : -Math.PI / 2);
      tmpP.set(b.x, 0.2, b.y); tmpS.set(1, 1, 1);
      tmpM.compose(tmpP, tmpQ, tmpS);
      boatMesh.setMatrixAt(i, tmpM);
    }
    boatMesh.instanceMatrix.needsUpdate = true;

    // 鸟（白天）
    for (let i = 0; i < birds.length; i++) {
      const b = birds[i];
      if (night > 0.5) { tmpM.makeScale(0, 0, 0); birdMesh.setMatrixAt(i, tmpM); continue; }
      b.ang += dt * 0.3;
      b.x += Math.sin(b.ang) * b.speed * dt;
      b.y -= Math.cos(b.ang) * b.speed * dt;
      tmpQ.setFromAxisAngle(YAXIS, b.ang);
      tmpP.set(b.x, b.h + Math.sin(t * 2 + i) * 1.5, b.y); tmpS.set(1, 1, 1);
      tmpM.compose(tmpP, tmpQ, tmpS);
      birdMesh.setMatrixAt(i, tmpM);
    }
    birdMesh.instanceMatrix.needsUpdate = true;
  }

  function debugInfo() {
    const m = new T.Matrix4();
    const p = new T.Vector3();
    const out = { peds: [], cars: [] };
    if (pedBody) {
      for (let i = 0; i < 5; i++) {
        pedBody.getMatrixAt(i, m);
        p.setFromMatrixPosition(m);
        out.peds.push({ x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1), scale: +m.elements[0].toFixed(2) });
      }
    }
    if (carBody) {
      for (let i = 0; i < 5; i++) {
        carBody.getMatrixAt(i, m);
        p.setFromMatrixPosition(m);
        out.cars.push({ x: +p.x.toFixed(1), z: +p.z.toFixed(1), scale: +m.elements[0].toFixed(2) });
      }
    }
    return out;
  }

  function setCenter(x, y) {
    spawnCenter = { x, y };
    if (pedBody) {
      for (let i = 0; i < MAX_PED; i++) {
        peds[i] = spawnPed(i);
        pedBody.setColorAt(i, tmpC.setHSL(peds[i].hue, 0.4, 0.45));
      }
      pedBody.instanceColor.needsUpdate = true;
    }
  }

  window.Crowd3D = { build, update, setDensity, setCenter, counts: () => ({ ped: activePed, car: activeCar }), debugInfo };
})();