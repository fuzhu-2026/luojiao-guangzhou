/* =========================================================
   落脚广州 · NPC 实体
   有名字的角色都要能看见：工作 giver / 店铺店员 / 剧情 speaker。
   站在对应 POI 旁，面朝街道，玩家靠近转身面向玩家，空闲动画。
   不加入碰撞；交互仍走原有 handlePoi / startDialogue。
   ========================================================= */
(function () {
  "use strict";
  const D = window.GAME_DATA;
  const M = window.MapSystem;
  const T = window.THREE;
  let scene = null;
  let npcs = [];
  let shadowMesh = null;
  const placements = [];

  // 人体尺度统一（M1）：全场景 unitsPerMeter=2 → 1.65m 的人 = 3.3 世界单位高。
  // makeNpc 原始模型头顶 2.6 单位，整体放大到 3.3 后与玩家眼高 3.36 / 行人 3.3 一致。
  const UPM = (D && D.WORLD && D.WORLD.unitsPerMeter) || 2;
  const NPC_HEIGHT = 1.65 * UPM;      // 3.3
  const NPC_MODEL_H = 2.6;            // 原模型头顶高度（头 y=2.3 + 半径 0.3）
  const NPC_SCALE = NPC_HEIGHT / NPC_MODEL_H;

  function hash(n) { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }

  // 最近道路点与 POI/ NPC 的朝向（局部 +z 对准道路）：yaw = atan2(dx, dz)
  function nearestRoadPoint(x, y) {
    let best = null, bestD = Infinity;
    (D.ROADS || []).forEach(r => {
      const pts = r.pts || [];
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i][0], ay = pts[i][1], bx = pts[i + 1][0], by = pts[i + 1][1];
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
        let t = ((x - ax) * dx + (y - ay) * dy) / l2;
        t = Math.max(0, Math.min(1, t));
        const px = ax + dx * t, py = ay + dy * t;
        const d = (x - px) ** 2 + (y - py) ** 2;
        if (d < bestD) { bestD = d; best = { x: px, y: py }; }
      }
    });
    return best;
  }

  // NPC 注册表：name / role / poi / 衣服色 / 道具
  function buildRegistry() {
    const reg = [];
    const poiById = {};
    (D.POIS || []).forEach(p => { poiById[p.id] = p; });
    // 工作 giver
    (D.POIS || []).forEach(p => {
      if (p.kind !== "job") return;
      const job = D.JOBS[p.jobId];
      if (!job) return;
      let prop = null, coat = 0x5f887e;
      if (p.jobId === "teahouse") { coat = 0xc46a4a; prop = "apron"; }
      if (p.jobId === "delivery") { coat = 0xb68a35; prop = "cap"; }
      if (p.jobId === "sorting") { coat = 0x6b8161; prop = "vest"; }
      if (p.jobId === "expo") { coat = 0x3f6c83; prop = "badge"; }
      if (p.jobId === "busking") { coat = 0x8b6f47; prop = "guitar"; }
      if (p.jobId === "photo") { coat = 0x4a5f68; prop = "camera"; }
      reg.push({ name: job.giver, role: job.role, x: p.x, y: p.y, coat, prop, seed: hash(p.x + p.y) });
    });
    // 店铺店员
    (D.POIS || []).forEach(p => {
      if (p.kind !== "shop") return;
      const shop = D.SHOPS[p.shopId];
      if (!shop) return;
      let name = "店员", coat = 0x5f887e, prop = "apron";
      if (shop.type === "clinic") { name = shop.id === "hospital" ? "医生" : "老中医"; coat = 0xe8e8e2; prop = "whitecoat"; }
      else if (shop.id === "changfen") { name = "阿明"; coat = 0xb68a35; }
      else if (shop.id === "pharmacy") { name = "掌柜"; coat = 0x6b8161; }
      reg.push({ name, role: shop.name, x: p.x, y: p.y, coat, prop, seed: hash(p.x * 3 + p.y) });
    });
    // 剧情 speaker
    const story = [
      { name: "陈姨", role: "石牌村房东", poi: "chenyi", coat: 0xa45f45, prop: "apron" },
      { name: "小敏", role: "中大英语角", poi: "xiao_min", coat: 0x3f6c83, prop: "book" },
      { name: "拉二胡的阿伯", role: "沙面老街坊", poi: "uncle_shamian", coat: 0x8b6f47, prop: "erhu" },
      { name: "招聘中介", role: "站前广场", poi: "scam_agent", coat: 0x4a4f48, prop: "case" },
      { name: "芳姨", role: "施粥铺义工", poi: "charity", coat: 0xc46a4a, prop: "apron" },
      { name: "芬姐", role: "文明路档口房东", poi: "final_stall", coat: 0xa45f45, prop: "apron" }
    ];
    story.forEach(s => {
      const p = poiById[s.poi];
      if (!p) return;
      reg.push({ name: s.name, role: s.role, x: p.x, y: p.y, coat: s.coat, prop: s.prop, seed: hash(p.x + p.y * 7) });
    });
    return reg;
  }

  function makeNpc(def) {
    const g = new T.Group();
    const skin = 0xd8b48c;
    const pants = [0x3a4a5e, 0x4a4f48, 0x5a5f58, 0x6d5a42][Math.floor(def.seed * 4)];
    // 腿（髋部枢轴，便于摆腿）
    const legGeo = new T.BoxGeometry(0.28, 1.0, 0.3); legGeo.translate(0, -0.5, 0);
    const legL = new T.Mesh(legGeo, new T.MeshLambertMaterial({ color: pants }));
    legL.position.set(-0.18, 1.0, 0);
    const legR = new T.Mesh(legGeo, new T.MeshLambertMaterial({ color: pants }));
    legR.position.set(0.18, 1.0, 0);
    g.add(legL); g.add(legR);
    // 鞋
    const shoeGeo = new T.BoxGeometry(0.3, 0.12, 0.4);
    const shoeL = new T.Mesh(shoeGeo, new T.MeshLambertMaterial({ color: 0x2a2622 }));
    shoeL.position.set(-0.18, 0.06, -0.05); g.add(shoeL);
    const shoeR = shoeL.clone(); shoeR.position.x = 0.18; g.add(shoeR);
    // 躯干
    const torso = new T.Mesh(new T.BoxGeometry(0.7, 1.0, 0.4), new T.MeshLambertMaterial({ color: def.coat }));
    torso.position.y = 1.5;
    g.add(torso);
    // 手臂（肩部枢轴）
    const armGeo = new T.BoxGeometry(0.2, 0.9, 0.24); armGeo.translate(0, -0.45, 0);
    const armL = new T.Mesh(armGeo, new T.MeshLambertMaterial({ color: def.coat }));
    armL.position.set(-0.48, 1.95, 0);
    const armR = new T.Mesh(armGeo, new T.MeshLambertMaterial({ color: def.coat }));
    armR.position.set(0.48, 1.95, 0);
    g.add(armL); g.add(armR);
    // 头
    const head = new T.Mesh(new T.SphereGeometry(0.3, 10, 8), new T.MeshLambertMaterial({ color: skin }));
    head.position.y = 2.3;
    g.add(head);
    // 头发
    const hair = new T.Mesh(new T.SphereGeometry(0.31, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.5), new T.MeshLambertMaterial({ color: 0x2a2622 }));
    hair.position.y = 2.34;
    g.add(hair);
    // 道具
    if (def.prop === "apron") {
      const ap = new T.Mesh(new T.BoxGeometry(0.55, 0.8, 0.06), new T.MeshLambertMaterial({ color: 0xf0ece0 }));
      ap.position.set(0, 1.3, 0.24); g.add(ap);
    } else if (def.prop === "whitecoat") {
      const wc = new T.Mesh(new T.BoxGeometry(0.76, 1.1, 0.46), new T.MeshLambertMaterial({ color: 0xf4f4f0 }));
      wc.position.y = 1.45; g.add(wc);
    } else if (def.prop === "guitar") {
      const gb = new T.Mesh(new T.BoxGeometry(0.5, 0.7, 0.15), new T.MeshLambertMaterial({ color: 0x8b6f47 }));
      gb.position.set(0.3, 1.4, -0.3); gb.rotation.z = 0.4; g.add(gb);
      const gn = new T.Mesh(new T.BoxGeometry(0.1, 0.7, 0.1), new T.MeshLambertMaterial({ color: 0x6d5a42 }));
      gn.position.set(0.5, 1.9, -0.3); gn.rotation.z = 0.4; g.add(gn);
    } else if (def.prop === "camera") {
      const cam = new T.Mesh(new T.BoxGeometry(0.3, 0.2, 0.2), new T.MeshLambertMaterial({ color: 0x2a3330 }));
      cam.position.set(0, 1.6, 0.3); g.add(cam);
    } else if (def.prop === "erhu") {
      const er = new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 1.0, 8), new T.MeshLambertMaterial({ color: 0x6d5a42 }));
      er.position.set(0.4, 1.3, 0.2); g.add(er);
    } else if (def.prop === "book") {
      const bk = new T.Mesh(new T.BoxGeometry(0.3, 0.4, 0.06), new T.MeshLambertMaterial({ color: 0x3f6c83 }));
      bk.position.set(0.3, 1.5, 0.25); g.add(bk);
    } else if (def.prop === "cap") {
      const cp = new T.Mesh(new T.CylinderGeometry(0.32, 0.32, 0.12, 10), new T.MeshLambertMaterial({ color: 0xb68a35 }));
      cp.position.y = 2.55; g.add(cp);
    } else if (def.prop === "case") {
      const cs = new T.Mesh(new T.BoxGeometry(0.5, 0.4, 0.15), new T.MeshLambertMaterial({ color: 0x4a4f48 }));
      cs.position.set(0.5, 0.9, 0); g.add(cs);
    }
    g.userData = { def, legL, legR, armL, armR, phase: def.seed * 6.28 };
    g.scale.setScalar(NPC_SCALE); // 2.6 → 3.3 单位高（1.65m）
    return g;
  }

  function build(targetScene) {
    scene = targetScene;
    if (!scene || !T) return;
    npcs = [];
    placements.length = 0;
    const defs = buildRegistry();
    defs.forEach(def => {
      // 站在 POI 旁偏移一点，不压住交互点；若落进碰撞盒/水里则回到最近可行走点
      const ox = (def.seed - 0.5) * 4;
      const oy = (hash(def.seed * 9) - 0.5) * 4;
      let x = def.x + ox, y = def.y + oy;
      // 与玩家同一碰撞半径 0.8 判定（NPC 不参与碰撞，不需要更宽的 1.2）
      const bad = (M && M.isWalkable && !M.isWalkable(x, y, 0.8)) || (M && M.isWater && M.isWater(x, y));
      if (bad && M && M.findNearestWalkable) {
        const cand = M.findNearestWalkable(x, y, 12);
        if (cand) { x = cand.x; y = cand.y; }
      }
      const g = makeNpc(def);
      g.position.set(x, 0, y);
      // 面朝最近道路（旧实现 hash(seed)*2π 随机 → 9/25 背对街道）
      const road = nearestRoadPoint(x, y);
      g.rotation.y = road ? Math.atan2(road.x - x, road.y - y) : 0;
      scene.add(g);
      npcs.push(g);
      placements.push({ name: def.name, role: def.role, x: x, y: y, yaw: g.rotation.y, road: road });
    });
    buildContactShadows();
  }

  // 假接触阴影（M18）：NPC 位置固定，一次性 InstancedMesh 即可，1 draw call。
  function buildContactShadows() {
    if (!T || !npcs.length) return;
    const geo = new T.CircleGeometry(0.85, 14);
    geo.rotateX(-Math.PI / 2);
    const mat = new T.MeshBasicMaterial({ color: 0x1c1a16, transparent: true, opacity: 0.24, depthWrite: false });
    shadowMesh = new T.InstancedMesh(geo, mat, npcs.length);
    shadowMesh.frustumCulled = false;
    shadowMesh.renderOrder = 1;
    const m = new T.Matrix4(), p = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3(1, 1, 0.7);
    npcs.forEach((g, i) => {
      p.set(g.position.x, 0.035, g.position.z);
      m.compose(p, q, s);
      shadowMesh.setMatrixAt(i, m);
    });
    shadowMesh.instanceMatrix.needsUpdate = true;
    scene.add(shadowMesh);
  }

  // 每帧：靠近转身面向玩家 + 空闲摆臂
  function update(player, t) {
    if (!npcs.length) return;
    npcs.forEach(g => {
      const u = g.userData;
      const dx = player.x - g.position.x;
      const dz = player.y - g.position.z;
      const d = Math.hypot(dx, dz);
      if (d < 14) {
        const target = Math.atan2(dx, dz);
        let diff = target - g.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        g.rotation.y += diff * 0.08;
      }
      const sway = Math.sin(t * 1.5 + u.phase) * 0.12;
      u.armL.rotation.x = sway;
      u.armR.rotation.x = -sway;
      const step = Math.sin(t * 1.5 + u.phase) * 0.08;
      u.legL.rotation.x = step;
      u.legR.rotation.x = -step;
    });
  }

  window.Npcs3D = {
    build: build,
    update: update,
    count: () => npcs.length,
    // 调试/验证：身高、朝向最近道路误差、位置可行走性
    debug: function () {
      const rows = placements.map(p => {
        let roadErr = null;
        if (p.road) {
          const tx = (p.road.x - p.x), tz = (p.road.y - p.y);
          const tl = Math.hypot(tx, tz) || 1;
          const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
          const dot = (fx * tx + fz * tz) / tl;
          roadErr = +(Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI).toFixed(1);
        }
        return {
          name: p.name, x: +p.x.toFixed(1), y: +p.y.toFixed(1),
          yaw: +p.yaw.toFixed(2), roadErr: roadErr,
          walkable: M && M.isWalkable ? M.isWalkable(p.x, p.y, 0.8) : null,
          water: M && M.isWater ? M.isWater(p.x, p.y) : null
        };
      });
      const badOrient = rows.filter(r => r.roadErr != null && r.roadErr > 90).length;
      const unwalkable = rows.filter(r => r.walkable === false || r.water === true).length;
      const badRoadErr = rows.filter(r => r.roadErr != null && r.roadErr > 15).length;
      return {
        count: npcs.length,
        scale: +NPC_SCALE.toFixed(3),
        height: +(NPC_MODEL_H * NPC_SCALE).toFixed(2),
        badOrient: badOrient, badRoadErr: badRoadErr, unwalkable: unwalkable,
        rows: rows
      };
    }
  };
})();
