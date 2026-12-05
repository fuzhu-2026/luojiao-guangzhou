/* =========================================================
   落脚广州 · 3D 室内模块
   店铺 / 食店 / 医院 / 出租屋 / 茶楼 / 跑腿站等实体房间。
   独立小场景，进入/退出不重建城市。
   坐标：室内局部坐标，2 单位 = 1 米；门在 +Z 墙中央。
   ========================================================= */
(function () {
  "use strict";

  const D = window.GAME_DATA;
  const T = window.THREE;
  const EYE = 3.36; // 1.68m

  // 同一画布只允许一个 WebGLRenderer：先创建者登记实例，后创建者复用。
  // Interior3D 在绑定阶段先 init，View3D.init 稍后对同一 canvas 的第二次
  // new WebGLRenderer(...) 从这里拿回同一实例，避免两个 renderer 的
  // GL 状态/程序缓存互相踩踏。复用时不动属主已设好的像素比/编码/阴影。
  const sharedRenderers = T ? new Map() : null;
  if (T && !T.__LJSharedRenderer) {
    const NativeRenderer = T.WebGLRenderer;
    const SharedRenderer = function (options) {
      const cv = options && options.canvas;
      if (cv && sharedRenderers.has(cv)) return sharedRenderers.get(cv);
      const inst = new NativeRenderer(options);
      if (cv) sharedRenderers.set(cv, inst);
      return inst;
    };
    SharedRenderer.prototype = NativeRenderer.prototype;
    T.WebGLRenderer = SharedRenderer;
    T.__LJSharedRenderer = true;
  }

  let renderer = null;
  let scene = null;
  let camera = null;
  let ready = false;
  let failed = false;
  let current = null;      // 当前房间数据
  let projVec = null;
  let raycaster = null;
  let centerNdc = null;

  // ---------------------------------------------------------
  // 初始化
  // ---------------------------------------------------------
  function init(canvas) {
    if (ready || failed) return ready;
    if (!T || !canvas) { failed = true; return false; }
    try {
      renderer = new T.WebGLRenderer({ canvas: canvas, antialias: true, alpha: false });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.outputEncoding = T.sRGBEncoding;
      renderer.shadowMap.enabled = false;
      scene = new T.Scene();
      scene.background = new T.Color(0x1c2733);
      camera = new T.PerspectiveCamera(72, 1, 0.3, 200);
      camera.rotation.order = "YXZ";
      projVec = new T.Vector3();
      raycaster = new T.Raycaster();
      centerNdc = new T.Vector2(0, 0);
      canvas.addEventListener("webglcontextlost", (e) => {
        e.preventDefault();
        ready = false;
        failed = true;
        console.error("[Interior3D] WebGL 上下文丢失，回退旧箱庭。");
      }, false);
      ready = true;
      return true;
    } catch (err) {
      failed = true;
      console.error("[Interior3D] 初始化失败，回退旧箱庭。", err);
      return false;
    }
  }

  function resize(w, h) {
    if (!renderer || !camera) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(Math.max(1, w), Math.max(1, h), false);
    camera.aspect = Math.max(1, w) / Math.max(1, h);
    camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------
  // 纹理小工具
  // ---------------------------------------------------------
  function hash(n) {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  }

  function canvasTexture(w, h, painter) {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    painter(c.getContext("2d"), w, h);
    const tex = new T.CanvasTexture(c);
    tex.encoding = T.sRGBEncoding;
    tex.anisotropy = 4;
    return tex;
  }

  function floorTexture(kind) {
    return canvasTexture(256, 256, (g, w, h) => {
      if (kind === "tile") {
        g.fillStyle = "#cfc8b6";
        g.fillRect(0, 0, w, h);
        g.strokeStyle = "rgba(90,82,64,.35)";
        g.lineWidth = 2;
        for (let i = 0; i <= 4; i++) {
          g.beginPath(); g.moveTo(i * 64, 0); g.lineTo(i * 64, h); g.stroke();
          g.beginPath(); g.moveTo(0, i * 64); g.lineTo(w, i * 64); g.stroke();
        }
        for (let i = 0; i < 260; i++) {
          g.fillStyle = `rgba(96,88,68,${0.03 + hash(i) * 0.05})`;
          g.fillRect(hash(i * 3.1) * w, hash(i * 5.7) * h, 2, 2);
        }
      } else if (kind === "wood") {
        g.fillStyle = "#a5835d";
        g.fillRect(0, 0, w, h);
        for (let i = 0; i < 8; i++) {
          g.fillStyle = `rgba(${120 + hash(i) * 40},${86 + hash(i * 2) * 30},52,.5)`;
          g.fillRect(0, i * 32, w, 30);
          g.fillStyle = "rgba(60,44,28,.4)";
          g.fillRect(0, i * 32 + 30, w, 2);
          g.fillStyle = "rgba(60,44,28,.25)";
          g.fillRect(hash(i * 7.3) * w, i * 32, 2, 30);
        }
      } else { // concrete
        g.fillStyle = "#b3ada0";
        g.fillRect(0, 0, w, h);
        for (let i = 0; i < 700; i++) {
          g.fillStyle = `rgba(80,76,66,${0.03 + hash(i * 1.7) * 0.06})`;
          g.fillRect(hash(i * 3.1) * w, hash(i * 5.7) * h, 1.6, 1.6);
        }
        g.strokeStyle = "rgba(80,76,66,.25)";
        g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(0, 128); g.lineTo(w, 128); g.stroke();
        g.beginPath(); g.moveTo(128, 0); g.lineTo(128, h); g.stroke();
      }
    });
  }

  function signTexture(text, bg, fg, w, h) {
    return canvasTexture(w || 256, h || 96, (g, cw, ch) => {
      g.fillStyle = bg || "#3a4a3e";
      g.fillRect(0, 0, cw, ch);
      g.strokeStyle = "rgba(246,241,228,.4)";
      g.lineWidth = 4;
      g.strokeRect(3, 3, cw - 6, ch - 6);
      g.fillStyle = fg || "#f6f1e4";
      g.font = `600 ${Math.floor(ch * 0.46)}px "PingFang SC","Microsoft YaHei",sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(text, cw / 2, ch / 2);
    });
  }

  // 窗外天光 + 对面楼廓（用于窗玻璃后面，避免实心色块/纯黑）
  function windowViewTexture() {
    return canvasTexture(256, 128, (g, w, h) => {
      const sky = g.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, "#dfe7ea");
      sky.addColorStop(0.55, "#cfd8d2");
      sky.addColorStop(1, "#b7b9a8");
      g.fillStyle = sky;
      g.fillRect(0, 0, w, h);
      // 远处楼廓
      for (let i = 0; i < 9; i++) {
        const bw = 18 + hash(i * 3.3) * 26;
        const bh = 34 + hash(i * 7.1 + 2) * 52;
        const x = (i * 31 + hash(i) * 10) % w;
        g.fillStyle = `rgba(${120 + Math.floor(hash(i) * 26)},${124 + Math.floor(hash(i * 2) * 20)},${118 + Math.floor(hash(i * 3) * 18)},.85)`;
        g.fillRect(x, h - bh, bw, bh);
        for (let r = 0; r < 3; r++) {
          g.fillStyle = "rgba(248,242,220,.5)";
          g.fillRect(x + 4 + r * 7, h - bh + 8 + (r % 2) * 12, 3, 4);
        }
      }
    });
  }

  // 门洞外的街景承接面：暖色的骑楼/街道/天光，避免转身看门是一整块黑
  function streetBackdropTexture() {
    return canvasTexture(512, 256, (g, w, h) => {
      // 先铺满整张画布：CanvasTexture 未绘制区域的 RGB=0，会透过门洞渲染成黑条
      g.fillStyle = "#dfe7e8";
      g.fillRect(0, 0, w, h);
      const sky = g.createLinearGradient(0, 0, 0, h * 0.72);
      sky.addColorStop(0, "#d9e3e6");
      sky.addColorStop(0.7, "#e9e2cf");
      sky.addColorStop(1, "#efe6d2");
      g.fillStyle = sky;
      g.fillRect(0, 0, w, h * 0.72);
      // 骑楼立面
      const buildings = [
        { x: 8, w: 120, h: 150, c: "#c9b48f" },
        { x: 138, w: 88, h: 118, c: "#d6c3a2" },
        { x: 236, w: 140, h: 168, c: "#bfae8c" },
        { x: 386, w: 112, h: 136, c: "#d2bf9c" }
      ];
      buildings.forEach((b, i) => {
        g.fillStyle = b.c;
        g.fillRect(b.x, h - b.h, b.w, b.h);
        g.fillStyle = "rgba(90,74,52,.5)";
        for (let y = h - b.h + 16; y < h - 26; y += 26) {
          for (let x = b.x + 12; x < b.x + b.w - 16; x += 24) g.fillRect(x, y, 10, 13);
        }
        g.fillStyle = "#7d6a4f";
        g.fillRect(b.x, h - 26, b.w, 10);
        g.fillStyle = i % 2 ? "#9c6a4c" : "#5f7a68";
        g.fillRect(b.x - 2, h - b.h - 6, b.w + 4, 8);
      });
      // 街面
      const road = g.createLinearGradient(0, h * 0.78, 0, h);
      road.addColorStop(0, "#b9b3a3");
      road.addColorStop(1, "#9d9889");
      g.fillStyle = road;
      g.fillRect(0, h * 0.78, w, h * 0.22);
      g.fillStyle = "rgba(250,247,236,.45)";
      for (let x = 18; x < w; x += 58) g.fillRect(x, h * 0.86, 26, 3);
      // 行道树
      [60, 300, 470].forEach((x, i) => {
        g.fillStyle = "#6f6a54";
        g.fillRect(x, h * 0.7, 6, 34);
        g.fillStyle = i % 2 ? "#7c8f66" : "#6b8060";
        g.beginPath(); g.arc(x + 3, h * 0.68, 20, 0, Math.PI * 2); g.fill();
      });
    });
  }

  // ---------------------------------------------------------
  // 家具积木（全部实体几何，不用外部模型）
  // ---------------------------------------------------------
  function box(room, x, y, z, w, h, d, color, opts) {
    opts = opts || {};
    const mat = new T.MeshLambertMaterial({ color: color });
    if (opts.emissive) {
      mat.emissive = new T.Color(opts.emissive);
      mat.emissiveIntensity = opts.emissiveIntensity === undefined ? 0.6 : opts.emissiveIntensity;
    }
    const m = new T.Mesh(new T.BoxGeometry(w, h, d), mat);
    m.position.set(x, y + h / 2, z);
    room.group.add(m);
    if (opts.collide !== false) room.colliders.push({ x: x - w / 2, y: z - d / 2, w: w, h: d });
    return m;
  }

  function cyl(room, x, y, z, r, h, color, opts) {
    opts = opts || {};
    const m = new T.Mesh(new T.CylinderGeometry(r, r, h, 12), new T.MeshLambertMaterial({ color: color }));
    m.position.set(x, y + h / 2, z);
    room.group.add(m);
    if (opts.collide !== false) room.colliders.push({ x: x - r, y: z - r, w: r * 2, h: r * 2 });
    return m;
  }

  // 货架：框架 + 层板 + 商品箱
  function shelf(room, x, z, w, d, h, seed) {
    box(room, x, 0, z, w, h, d, 0x8a8272, { collide: true });
    const levels = 3;
    for (let i = 1; i <= levels; i++) {
      const y = (h / (levels + 1)) * i;
      box(room, x, y, z, w + 0.3, 0.18, d + 0.3, 0xb5ad99, { collide: false });
      const n = Math.floor(w / 1.6);
      for (let k = 0; k < n; k++) {
        const r = hash(seed + i * 13 + k * 7);
        if (r < 0.25) continue;
        const tones = [0xc46a4a, 0x5f887e, 0xb68a35, 0x8b6f47, 0x6b8161];
        const bw = 0.9 + r * 0.5;
        box(room, x - w / 2 + 0.9 + k * 1.6, y + 0.18, z, bw, 0.9 + r * 0.7, d * 0.7, tones[Math.floor(r * tones.length)], { collide: false });
      }
    }
  }

  // 收银台 / 柜台 + 老板
  function counter(room, x, z, w, opts) {
    opts = opts || {};
    box(room, x, 0, z, w, 2.0, 1.8, opts.color || 0x9a8a6c);
    box(room, x, 2.0, z, w + 0.3, 0.16, 2.0, 0xd8d0bc, { collide: false });
    if (opts.register) {
      box(room, x + w * 0.25, 2.16, z, 0.9, 0.6, 0.7, 0x4a4f48, { collide: false });
    }
    if (opts.owner) {
      person(room, x, z - 1.6, opts.ownerTone || 0x5f887e);
    }
    room.hotspots.push({
      id: opts.hotspotId || "counter",
      label: opts.label || "柜台",
      x: x, y: 2.6, z: z,
      range: opts.range || 6.5,
      action: opts.action || "shop"
    });
  }

  function person(room, x, z, tone) {
    cyl(room, x, 0, z, 0.55, 2.3, tone, { collide: true });
    const head = new T.Mesh(new T.SphereGeometry(0.42, 10, 8), new T.MeshLambertMaterial({ color: 0xd8b48c }));
    head.position.set(x, 2.75, z);
    room.group.add(head);
  }

  // 方桌 + 凳
  function table(room, x, z, w, d, withSeats) {
    box(room, x, 1.4, z, w, 0.16, d, 0xa5835d);
    box(room, x, 0, z, 0.5, 1.4, 0.5, 0x6d5a42);
    if (withSeats) {
      [[-1, 0], [1, 0], [0, -1], [0, 1]].forEach(o => {
        const sx = x + o[0] * (w / 2 + 0.9);
        const sz = z + o[1] * (d / 2 + 0.9);
        if (Math.abs(sx) > room.w / 2 - 1 || Math.abs(sz) > room.d / 2 - 1) return;
        cyl(room, sx, 0, sz, 0.45, 0.95, 0x8b6f47);
      });
    }
  }

  // 圆桌（茶楼）
  function roundTable(room, x, z, r) {
    cyl(room, x, 1.35, z, r, 0.16, 0xb08a6e, { collide: false });
    cyl(room, x, 0, z, 0.4, 1.35, 0x6d5a42);
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 2.5) {
      cyl(room, x + Math.cos(a) * (r + 0.8), 0, z + Math.sin(a) * (r + 0.8), 0.42, 0.95, 0x8b6f47);
    }
  }

  // 床（铁架床 / 病床）
  function bed(room, x, z, w, d, hospital) {
    const frame = hospital ? 0xd8d8d2 : 0x5a5f58;
    box(room, x, 0.5, z, w, 0.5, d, frame);
    box(room, x, 1.0, z, w - 0.2, 0.4, d - 0.2, hospital ? 0xe8e8e2 : 0x8a9b78, { collide: false });
    box(room, x, 1.4, z - d / 2 + 0.5, w - 0.4, 0.25, 0.9, 0xf0ece0, { collide: false });
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(o => {
      box(room, x + o[0] * (w / 2 - 0.15), 0, z + o[1] * (d / 2 - 0.15), 0.18, hospital ? 1.5 : 1.9, 0.18, frame, { collide: false });
    });
    room.hotspots.push({ id: "bed", label: hospital ? "病床" : "床", x: x, y: 1.8, z: z, range: 5.5, action: hospital ? "clinic" : "sleep" });
  }

  // 冰柜
  function fridge(room, x, z, w) {
    box(room, x, 0, z, w, 3.4, 1.6, 0xdde3e0);
    box(room, x, 1.0, z + 0.82, w - 0.3, 1.8, 0.06, 0x9fb4c4, { collide: false, emissive: 0x334455, emissiveIntensity: 0.25 });
  }

  // 灶台 + 蒸笼
  function stove(room, x, z, w) {
    box(room, x, 0, z, w, 1.7, 1.8, 0x7a7f76);
    box(room, x, 1.7, z, w + 0.2, 0.14, 2.0, 0xb8bcb4, { collide: false });
    for (let i = 0; i < 3; i++) {
      cyl(room, x - w / 3 + i * (w / 3), 1.84, z, 0.55, 0.5, 0xc9b28a, { collide: false });
      cyl(room, x - w / 3 + i * (w / 3), 2.34, z, 0.55, 0.4, 0xd8c49c, { collide: false });
    }
  }

  // 药柜
  function medCabinet(room, x, z, w) {
    box(room, x, 0, z, w, 4.4, 1.1, 0x7a6a52);
    for (let i = 1; i <= 4; i++) {
      box(room, x, i * 0.95, z + 0.56, w - 0.3, 0.12, 0.06, 0xd8d0bc, { collide: false });
      for (let k = 0; k < Math.floor(w / 1.2); k++) {
        box(room, x - w / 2 + 0.7 + k * 1.2, i * 0.95 + 0.12, z + 0.3, 0.7, 0.55, 0.5, 0xc9c2ae, { collide: false });
      }
    }
  }

  // 传送带（货运场）
  function conveyor(room, x, z, len) {
    box(room, x, 1.0, z, len, 0.3, 1.4, 0x4a4f48);
    box(room, x, 0, z - 0.5, len, 1.0, 0.2, 0x6d726a, { collide: false });
    box(room, x, 0, z + 0.5, len, 1.0, 0.2, 0x6d726a, { collide: false });
    for (let i = 0; i < Math.floor(len / 3); i++) {
      const r = hash(i * 9.7 + 3);
      box(room, x - len / 2 + 1.5 + i * 3, 1.3, z, 1.4, 1.0 + r * 0.6, 1.1, 0xb08a6e, { collide: false });
    }
  }

  // ---------------------------------------------------------
  // 房间类型布局
  // ---------------------------------------------------------
  const ROOM_DEFS = {
    convenience: { w: 18, d: 14, floor: "tile", wall: 0xe2dbc8, sign: "士多 · 便利店", build: (room) => {
      shelf(room, -5.5, -3, 6, 1.4, 4.2, 11);
      shelf(room, 5.5, -3, 6, 1.4, 4.2, 23);
      shelf(room, 0, -5.6, 8, 1.2, 4.2, 37);
      fridge(room, -7.6, 2.5, 2.2);
      fridge(room, 7.6, 2.5, 2.2);
      counter(room, 3.2, 3.6, 5.4, { register: true, owner: true, ownerTone: 0x5f887e, label: "收银台", action: "shop" });
      box(room, -4, 0, 4.6, 2.2, 1.1, 1.6, 0xb08a6e); // 商品箱
      box(room, -4.4, 1.1, 4.4, 1.4, 0.9, 1.2, 0xc46a4a, { collide: false });
    } },
    eatery: { w: 16, d: 14, floor: "tile", wall: 0xe8dcc2, sign: "食店", build: (room) => {
      stove(room, -4.5, -5.4, 6);
      counter(room, -4.5, -2.6, 6, { owner: true, ownerTone: 0xb68a35, label: "老板 · 点单", action: "shop" });
      table(room, 3.4, -2.5, 2.6, 2.6, true);
      table(room, 3.4, 2.8, 2.6, 2.6, true);
      table(room, -3.2, 3.4, 2.6, 2.6, true);
      // 吊灯
      [[3.4, -2.5], [3.4, 2.8], [-3.2, 3.4]].forEach(p => {
        const lamp = new T.Mesh(new T.ConeGeometry(0.6, 0.6, 10, 1, true), new T.MeshLambertMaterial({ color: 0xc46a4a, side: T.DoubleSide }));
        lamp.position.set(p[0], 4.6, p[1]);
        room.group.add(lamp);
        const bulb = new T.Mesh(new T.SphereGeometry(0.18, 8, 6), new T.MeshBasicMaterial({ color: 0xffe9b8 }));
        bulb.position.set(p[0], 4.4, p[1]);
        room.group.add(bulb);
      });
    } },
    dessert: { w: 15, d: 13, floor: "tile", wall: 0xe6d8c0, sign: "糖水铺", build: (room) => {
      counter(room, -3.8, -4.6, 5.5, { owner: true, ownerTone: 0x8b6f47, label: "糖水档 · 点单", action: "shop" });
      cyl(room, -3.8, 2.1, -4.6, 0.7, 1.0, 0xd8d0bc, { collide: false }); // 保温桶
      table(room, 3.2, -2.2, 2.4, 2.4, true);
      table(room, 3.2, 3.0, 2.4, 2.4, true);
      table(room, -3.4, 3.2, 2.4, 2.4, true);
      box(room, 6.2, 1.2, -4.8, 1.8, 1.4, 0.5, 0x3a3f38, { collide: false }); // 电视
    } },
    pharmacy: { w: 16, d: 13, floor: "tile", wall: 0xdfe3d8, sign: "药房", build: (room) => {
      medCabinet(room, -4.5, -5.6, 7);
      medCabinet(room, 4.5, -5.6, 7);
      medCabinet(room, -7.2, 0, 1.2);
      counter(room, 2.8, 2.8, 5.6, { register: true, owner: true, ownerTone: 0x6b8161, label: "药房柜台", action: "shop" });
      box(room, -3.5, 0, 3.8, 3.2, 1.6, 1.2, 0xb5c4b0); // 玻璃柜台
    } },
    hospital: { w: 22, d: 16, floor: "tile", wall: 0xe4e8e4, sign: "急诊", build: (room) => {
      bed(room, -7, -4, 2.4, 4.4, true);
      bed(room, -7, 2, 2.4, 4.4, true);
      bed(room, -2.5, -4, 2.4, 4.4, true);
      box(room, 3.5, 0, -5.8, 6, 2.0, 1.6, 0xd8dcd4); // 问诊桌
      person(room, 3.5, -4.2, 0xe8e8e2);
      room.hotspots.push({ id: "desk", label: "问诊台", x: 3.5, y: 2.6, z: -5.8, range: 6.5, action: "clinic" });
      medCabinet(room, 8.5, -5.8, 4);
      // 长椅
      box(room, 5.5, 0, 3.8, 5, 0.9, 1.2, 0x9fb4ae);
      box(room, 5.5, 0.9, 4.3, 5, 1.0, 0.25, 0x9fb4ae, { collide: false });
      // 叫号屏
      box(room, 0, 3.6, -7.6, 3.4, 1.4, 0.2, 0x2a3330, { collide: false, emissive: 0x334455, emissiveIntensity: 0.5 });
    } },
    clinic: { w: 15, d: 12, floor: "wood", wall: 0xe2d8c2, sign: "中医诊所", build: (room) => {
      medCabinet(room, -4.2, -5.2, 6.5);
      table(room, 3.2, -3.2, 3.0, 1.8, false);
      person(room, 3.2, -4.6, 0x5a5f58);
      room.hotspots.push({ id: "desk", label: "问诊桌", x: 3.2, y: 2.2, z: -3.2, range: 6, action: "clinic" });
      cyl(room, 3.2, 1.56, -3.2, 0.3, 0.2, 0xd8d0bc, { collide: false }); // 脉枕
      bed(room, -4.5, 2.8, 2.2, 4.0, true);
      box(room, 5.8, 0, 3.4, 1.6, 2.6, 1.0, 0x7a6a52); // 药柜
    } },
    home: { w: 12, d: 11, floor: "concrete", wall: 0xd8d2c2, sign: "出租屋", build: (room) => {
      bed(room, -3.4, -2.2, 2.2, 4.2, false);
      table(room, 3.2, -3.4, 2.6, 1.4, false);
      box(room, 3.2, 1.56, -3.4, 0.9, 0.6, 0.6, 0x4a4f48, { collide: false }); // 旧电视/收音机
      cyl(room, 3.2, 0, -1.6, 0.45, 0.95, 0x8b6f47);
      // 出租屋不再自己加一扇窗：通用窗（后墙）已经有一扇，避免双窗错位穿插
      // 晾衣杆
      box(room, -2.5, 4.2, 2.8, 4.5, 0.1, 0.1, 0x8a8272, { collide: false });
      [[-3.6, 0xc46a4a], [-2.2, 0x5f887e], [-1.0, 0xd8d0bc]].forEach(c => {
        box(room, c[0], 3.0, 2.8, 0.8, 1.2, 0.06, c[1], { collide: false });
      });
      box(room, 4.6, 0, 3.2, 1.4, 1.0, 1.0, 0xb08a6e); // 行李
    } },
    teahouse: { w: 24, d: 18, floor: "tile", wall: 0xe8dcc2, sign: "茶楼", build: (room) => {
      roundTable(room, -6.5, -4, 1.7);
      roundTable(room, 0, -4, 1.7);
      roundTable(room, 6.5, -4, 1.7);
      roundTable(room, -6.5, 3, 1.7);
      roundTable(room, 6.5, 3, 1.7);
      // I2：点心部柜台原本宽 6、正对 3.2 宽门洞后 2.45，把入口封死；老板又硬编码在
      // 柜台 -Z 侧 1.6，正好杵在出生点正前方。现在把柜台收到左前侧、避开门的正中视线。
      counter(room, -7, 6.2, 5, { owner: true, ownerTone: 0xc46a4a, label: "点心部 · 珍姐", action: "job" });
      // 点心车
      box(room, -2.5, 0.8, 1.5, 1.8, 1.4, 1.2, 0xb8bcb4);
      cyl(room, -2.5, 2.2, 1.5, 0.5, 0.4, 0xc9b28a, { collide: false });
      cyl(room, -2.5, 2.6, 1.5, 0.5, 0.4, 0xd8c49c, { collide: false });
      // 卡座
      box(room, 10.6, 0, -1, 1.6, 2.2, 8, 0x8b6f47);
    } },
    delivery: { w: 16, d: 13, floor: "concrete", wall: 0xd8d8cc, sign: "跑腿站", build: (room) => {
      counter(room, -3.5, -4.4, 5.5, { owner: true, ownerTone: 0xb68a35, label: "站长 · 老周", action: "job" });
      shelf(room, 5.5, -3.5, 5, 1.4, 4.0, 51);
      shelf(room, 5.5, 1.5, 5, 1.4, 4.0, 67);
      box(room, -5.5, 0, 3.4, 2.4, 1.2, 1.8, 0xb08a6e);
      box(room, -5.2, 1.2, 3.2, 1.6, 0.9, 1.4, 0x5f887e, { collide: false });
      box(room, -1.5, 0, 4.4, 1.8, 1.0, 1.4, 0xc46a4a);
    } },
    depot: { w: 28, d: 18, floor: "concrete", wall: 0xd2d2c6, sign: "货运分拣场", build: (room) => {
      conveyor(room, 0, -3, 18);
      conveyor(room, 0, 3, 18);
      counter(room, -10, -6.5, 5, { owner: true, ownerTone: 0x6b8161, label: "分拣台 · 强哥", action: "job" });
      shelf(room, 10.5, -6, 6, 1.6, 4.6, 81);
      for (let i = 0; i < 6; i++) {
        const r = hash(i * 4.3 + 9);
        box(room, -11 + i * 2.2, 0, 6.6, 1.6, 1.2 + r, 1.4, 0xb08a6e);
      }
    } },
    expo: { w: 30, d: 20, floor: "tile", wall: 0xe0e2dc, sign: "琶洲展馆", build: (room) => {
      counter(room, 0, -7, 7, { owner: true, ownerTone: 0x3f6c83, label: "展位 · 梁主管", action: "job" });
      [[-10, -2], [10, -2], [-10, 5], [10, 5]].forEach((p, i) => {
        box(room, p[0], 0, p[1], 5, 2.6, 2.4, [0x5f887e, 0xb68a35, 0xc46a4a, 0x3f6c83][i]);
        box(room, p[0], 2.6, p[1] - 1.1, 5, 1.6, 0.2, 0xf0ece0, { collide: false });
      });
      // 桁架
      box(room, 0, 5.6, 0, 26, 0.3, 0.3, 0x8a8f88, { collide: false });
    } },
    charity: { w: 14, d: 12, floor: "concrete", wall: 0xe2d8c2, sign: "施粥铺", build: (room) => {
      stove(room, -3.5, -4.4, 5);
      counter(room, -3.5, -1.8, 5, { owner: true, ownerTone: 0xc46a4a, label: "粥档 · 芳姨", action: "charity" });
      cyl(room, -3.5, 2.1, -4.4, 0.8, 1.0, 0xd8d0bc, { collide: false });
      table(room, 3.4, 0.5, 2.6, 2.6, true);
      table(room, 3.4, 4.0, 2.6, 2.6, true);
    } },
    stall: { w: 12, d: 10, floor: "concrete", wall: 0xd8ccb4, sign: "招租档口", build: (room) => {
      counter(room, 0, -3.2, 6, { owner: true, ownerTone: 0x8b6f47, label: "档口 · 芬姐", action: "final" });
      box(room, -4.2, 0, 2.6, 2.0, 1.4, 1.4, 0xb08a6e);
      box(room, 4.2, 0, 2.6, 2.0, 1.0, 1.4, 0x9a8a6c);
      // 卷帘门（半开）
      box(room, 0, 4.4, 4.9, 8, 1.2, 0.2, 0x8a8f88, { collide: false });
    } }
  };

  // 每个房间显式出生点（室内局部坐标；门在 +Z 中央，进门朝 -Z）。
  // 以前统一用 {x:0, y:d/2-2.2}，便利店/药房/茶楼/跑腿站/货运场正好落在柜台碰撞盒里，
  // 进门一步也走不了。这里给每间房写死一个空位，enter() 里再做 walkable 校验与就近回退。
  const ROOM_SPAWNS = {
    convenience: { x: -2.2, y: 4.8 },
    eatery: { x: 0, y: 4.8 },
    dessert: { x: 0, y: 4.3 },
    pharmacy: { x: 0, y: 5.0 },
    hospital: { x: 0, y: 5.8 },
    clinic: { x: 0, y: 3.8 },
    home: { x: 0, y: 3.3 },
    teahouse: { x: 0, y: 6.8 },
    delivery: { x: 2.5, y: 4.3 },
    depot: { x: 3, y: 6.8 },
    expo: { x: 0, y: 7.8 },
    charity: { x: 0, y: 3.8 },
    stall: { x: 0, y: 2.8 }
  };

  // 门洞外的街景承接（I6）：门外一块街景板 + 地坪，避免转身看门是一整块黑
  function addStreetBackdrop(group, room, width, depth) {
    const mat = new T.MeshBasicMaterial({ map: streetBackdropTexture() });
    room.streetMat = mat;
    const backdrop = new T.Mesh(new T.PlaneGeometry(Math.max(18, width + 6), 9), mat);
    backdrop.position.set(0, 4.2, depth / 2 + 2.2);
    backdrop.rotation.y = Math.PI;
    group.add(backdrop);
    const apron = new T.Mesh(new T.PlaneGeometry(width + 4, 5), new T.MeshLambertMaterial({ color: 0x9a9384 }));
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(0, 0.005, depth / 2 + 1.8);
    group.add(apron);
  }

  function roomTypeForPoi(poi) {
    if (!poi) return null;
    if (poi.kind === "shop") {
      const shop = D.SHOPS[poi.shopId];
      if (!shop) return null;
      if (shop.type === "clinic") return shop.id === "hospital" ? "hospital" : "clinic";
      if (shop.type === "food") {
        if (shop.id === "dessert") return "dessert";
        return "eatery";
      }
      if (shop.id === "pharmacy") return "pharmacy";
      return "convenience";
    }
    if (poi.kind === "home") return "home";
    if (poi.kind === "charity") return "charity";
    if (poi.kind === "final") return "stall";
    if (poi.kind === "job") {
      if (poi.jobId === "teahouse") return "teahouse";
      if (poi.jobId === "delivery") return "delivery";
      if (poi.jobId === "sorting") return "depot";
      if (poi.jobId === "expo") return "expo";
      return null; // 卖唱/跟拍是街头工作，不进室内
    }
    return null;
  }

  // ---------------------------------------------------------
  // 建房
  // ---------------------------------------------------------
  function buildRoom(type, poi) {
    const def = ROOM_DEFS[type];
    const group = new T.Group();
    const room = {
      type: type, poi: poi, group: group,
      w: def.w, d: def.d,
      colliders: [], hotspots: [],
      nightMats: [], lampLights: []
    };

    // 地板
    const floorTex = floorTexture(def.floor);
    floorTex.wrapS = T.RepeatWrapping;
    floorTex.wrapT = T.RepeatWrapping;
    floorTex.repeat.set(def.w / 8, def.d / 8);
    const floor = new T.Mesh(new T.PlaneGeometry(def.w, def.d), new T.MeshLambertMaterial({ map: floorTex }));
    floor.rotation.x = -Math.PI / 2;
    group.add(floor);

    // 天花板
    const ceil = new T.Mesh(new T.PlaneGeometry(def.w, def.d), new T.MeshLambertMaterial({ color: 0xe8e2d2 }));
    ceil.rotation.x = Math.PI / 2;
    ceil.position.y = 5.6;
    group.add(ceil);

    // 墙（门在 +Z 中央，宽 3.2）
    const wallMat = new T.MeshLambertMaterial({ color: def.wall });
    const wallH = 5.6;
    const doorW = 3.2;
    const mkWall = (x, z, w, d) => {
      const m = new T.Mesh(new T.BoxGeometry(w, wallH, d), wallMat);
      m.position.set(x, wallH / 2, z);
      group.add(m);
      return m;
    };
    mkWall(0, -def.d / 2, def.w, 0.3);                       // 后墙
    mkWall(-def.w / 2, 0, 0.3, def.d);                       // 左墙
    mkWall(def.w / 2, 0, 0.3, def.d);                        // 右墙
    const sideW = (def.w - doorW) / 2;
    mkWall(-(doorW / 2 + sideW / 2), def.d / 2, sideW, 0.3); // 前墙左段
    mkWall(doorW / 2 + sideW / 2, def.d / 2, sideW, 0.3);    // 前墙右段
    const lintel = new T.Mesh(new T.BoxGeometry(doorW, 1.6, 0.3), wallMat);
    lintel.position.set(0, wallH - 0.8, def.d / 2);
    group.add(lintel);
    // 门框
    const frameMat = new T.MeshLambertMaterial({ color: 0x6d5a42 });
    [-1, 1].forEach(s => {
      const post = new T.Mesh(new T.BoxGeometry(0.24, 4.6, 0.4), frameMat);
      post.position.set(s * doorW / 2, 2.3, def.d / 2);
      group.add(post);
    });

    // 门热点（走出去）
    room.hotspots.push({ id: "door", label: "出门", x: 0, y: 2.4, z: def.d / 2 - 0.6, range: 4.5, action: "exit" });
    // 门洞外的街景承接（I6）：以前转身看门是一整块黑
    addStreetBackdrop(group, room, def.w, def.d);

    // 招牌（门内侧上方）
    const signTex = signTexture(def.sign, "#3a4a3e", "#f6f1e4");
    const signMat = new T.MeshLambertMaterial({ map: signTex, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: 0 });
    room.nightMats.push(signMat);
    const sign = new T.Mesh(new T.BoxGeometry(4.6, 1.2, 0.16), signMat);
    sign.position.set(0, 4.7, def.d / 2 - 0.3);
    sign.rotation.y = Math.PI;
    group.add(sign);

    // 窗（后墙）：透明玻璃 + 窗框 + 窗外天光楼廓（I5：以前是凸出墙面的实心不透明方块）
    const winW = Math.min(6, def.w * 0.4);
    const winX = def.w * 0.22;
    const viewMat = new T.MeshBasicMaterial({ map: windowViewTexture() });
    room.windowViewMat = viewMat;
    const view = new T.Mesh(new T.PlaneGeometry(winW + 0.4, 2.4), viewMat);
    view.position.set(winX, 3.1, -def.d / 2 + 0.16);
    group.add(view);
    const winMat = new T.MeshLambertMaterial({
      color: 0xbfd4d2,
      transparent: true,
      opacity: 0.26,
      emissive: 0x2a3d46,
      emissiveIntensity: 0.2,
      depthWrite: false
    });
    room.windowMat = winMat;
    const win = new T.Mesh(new T.BoxGeometry(winW, 2.0, 0.06), winMat);
    win.position.set(winX, 3.1, -def.d / 2 + 0.2);
    group.add(win);
    // 窗框：四边 + 中梃
    const winFrameMat = new T.MeshLambertMaterial({ color: 0x6d5a42 });
    [
      [winX, 3.1 + 1.05, -def.d / 2 + 0.22, winW + 0.24, 0.14, 0.1],
      [winX, 3.1 - 1.05, -def.d / 2 + 0.22, winW + 0.24, 0.14, 0.1],
      [winX - winW / 2 - 0.06, 3.1, -def.d / 2 + 0.22, 0.14, 2.2, 0.1],
      [winX + winW / 2 + 0.06, 3.1, -def.d / 2 + 0.22, 0.14, 2.2, 0.1],
      [winX, 3.1, -def.d / 2 + 0.22, 0.08, 2.0, 0.08]
    ].forEach(b => {
      const bar = new T.Mesh(new T.BoxGeometry(b[3], b[4], b[5]), winFrameMat);
      bar.position.set(b[0], b[1], b[2]);
      group.add(bar);
    });

    // 家具布局
    def.build(room);

    // 灯：顶灯 + 夜间点光
    const lampMat = new T.MeshBasicMaterial({ color: 0xfff2d8 });
    const lamp = new T.Mesh(new T.BoxGeometry(Math.min(6, def.w * 0.4), 0.12, 0.8), lampMat);
    lamp.position.set(0, wallH - 0.2, 0);
    group.add(lamp);
    room.lampMat = lampMat;
    const pt = new T.PointLight(0xffe9c4, 0.0, 40, 2);
    pt.position.set(0, wallH - 1, 0);
    group.add(pt);
    room.pointLight = pt;

    // 环境光
    const hemi = new T.HemisphereLight(0xf6efdd, 0x8a8272, 0.85);
    group.add(hemi);
    room.hemi = hemi;

    return room;
  }

  // ---------------------------------------------------------
  // 地铁站厅：售票机 / 闸机 / 站台 / 屏蔽门 / 列车
  // ---------------------------------------------------------
  function buildMetroHall(poi) {
    const w = 26, d = 40;
    const group = new T.Group();
    const room = { type: "metro", poi: poi, group: group, w: w, d: d, colliders: [], hotspots: [], nightMats: [], lampLights: [] };
    const lam = (c) => new T.MeshLambertMaterial({ color: c });
    const box = (x, y, z, bw, bh, bd, c, collide) => {
      const m = new T.Mesh(new T.BoxGeometry(bw, bh, bd), lam(c));
      m.position.set(x, y + bh / 2, z); group.add(m);
      if (collide) room.colliders.push({ x: x - bw / 2, y: z - bd / 2, w: bw, h: bd });
      return m;
    };
    // 地板/天花
    const ft = floorTexture("tile"); ft.wrapS = ft.wrapT = T.RepeatWrapping; ft.repeat.set(w / 8, d / 8);
    const floor = new T.Mesh(new T.PlaneGeometry(w, d), new T.MeshLambertMaterial({ map: ft }));
    floor.rotation.x = -Math.PI / 2; group.add(floor);
    const ceil = new T.Mesh(new T.PlaneGeometry(w, d), lam(0xdfe3e0));
    ceil.rotation.x = Math.PI / 2; ceil.position.y = 5.6; group.add(ceil);
    // 墙（入口 +Z 中央）
    const wallMat = lam(0xe4e8e4); const wallH = 5.6; const doorW = 3.2;
    const mkWall = (x, z, bw, bd) => { const m = new T.Mesh(new T.BoxGeometry(bw, wallH, bd), wallMat); m.position.set(x, wallH / 2, z); group.add(m); return m; };
    mkWall(0, -d / 2, w, 0.3); mkWall(-w / 2, 0, 0.3, d); mkWall(w / 2, 0, 0.3, d);
    const sideW = (w - doorW) / 2;
    mkWall(-(doorW / 2 + sideW / 2), d / 2, sideW, 0.3); mkWall(doorW / 2 + sideW / 2, d / 2, sideW, 0.3);
    const lintel = new T.Mesh(new T.BoxGeometry(doorW, 1.6, 0.3), wallMat); lintel.position.set(0, wallH - 0.8, d / 2); group.add(lintel);
    room.hotspots.push({ id: "door", label: "出站口", x: 0, y: 2.4, z: d / 2 - 0.6, range: 4.5, action: "exit" });
    // 出站口外的街景承接（I6）
    addStreetBackdrop(group, room, w, d);
    // 站名牌
    const stopName = (poi && poi.short) || "地铁";
    const st = signTexture(stopName + " 站", "#2f4a44", "#f6f1e4");
    const sm = new T.MeshLambertMaterial({ map: st, emissive: 0xffffff, emissiveMap: st, emissiveIntensity: 0 });
    room.nightMats.push(sm);
    const sign = new T.Mesh(new T.BoxGeometry(6, 1.4, 0.16), sm);
    sign.position.set(0, 4.6, d / 2 - 0.3); sign.rotation.y = Math.PI; group.add(sign);
    // 售票机（入口左）
    box(-8, 0, 14, 2.4, 2.6, 1.2, 0x3f6c83, true);
    box(-8, 1.4, 14.65, 1.6, 1.0, 0.1, 0x9fb4c4, false);
    room.hotspots.push({ id: "ticket", label: "售票机", x: -8, y: 2.2, z: 14, range: 5, action: "metro_ticket" });
    // 闸机（z=8 一排，中间留通道）
    const gateXs = [-10, -6, 6, 10];
    gateXs.forEach(gx => box(gx, 0, 8, 2.4, 1.2, 1.6, 0x8a8f88, true));
    // 通道两侧矮栏（留宽通道）
    box(-3.4, 0, 8, 0.4, 1.1, 1.6, 0xb68a35, true);
    box(3.4, 0, 8, 0.4, 1.1, 1.6, 0xb68a35, true);
    room.hotspots.push({ id: "gate_in", label: "进站闸机", x: -1.5, y: 1.6, z: 8, range: 3.5, action: "metro_gate_in" });
    room.hotspots.push({ id: "gate_out", label: "出站闸机", x: 1.5, y: 1.6, z: 8, range: 3.5, action: "metro_gate_out" });
    // 站台（z<-4）黄色安全线
    box(0, 0.02, -4, w - 2, 0.06, 0.5, 0xb68a35, false);
    // 屏蔽门（z=-8）+ 轨道沟 + 列车
    box(0, 0, -8, w - 2, 2.6, 0.3, 0x9fb4c4, true);
    const train = box(0, 0.2, -12, 20, 3.0, 3.0, 0xd8dcd4, false);
    box(0, 1.2, -10.4, 18, 1.0, 0.1, 0x3a4a5e, false); // 车窗带
    room.train = train;
    room.hotspots.push({ id: "platform", label: "候车/上车", x: 0, y: 1.6, z: -6, range: 5, action: "metro_board" });
    // 灯
    const lampMat = new T.MeshBasicMaterial({ color: 0xfff2d8 });
    const lamp = new T.Mesh(new T.BoxGeometry(10, 0.12, 0.8), lampMat);
    lamp.position.set(0, 5.4, 4); group.add(lamp);
    room.lampMat = lampMat;
    const pt = new T.PointLight(0xffe9c4, 0.5, 60, 2); pt.position.set(0, 4.6, 0); group.add(pt);
    room.pointLight = pt;
    const hemi = new T.HemisphereLight(0xf6efdd, 0x8a8272, 0.8); group.add(hemi);
    room.hemi = hemi;
    room.windowMat = null;
    return room;
  }

  // I1：出生点 walkable 校验 + 最近空位回退。
  // enter() 以前固定 spawn={x:0,y:d/2-2.2}，便利店/药房/茶楼/跑腿站/货运场的出生点
  // 正好在柜台 AABB 里，进门一步也走不了。现在每间房有显式 spawn，再在这里兜底。
  function findSafeSpawn(preferred) {
    if (!current) return preferred;
    const p = preferred || { x: 0, y: current.d / 2 - 2.2 };
    if (walkable(p.x, p.y)) return { x: p.x, y: p.y };
    const limitX = Math.max(0.5, current.w / 2 - 1.1);
    const limitY = Math.max(0.5, current.d / 2 - 0.9);
    const clampToRoom = (v, limit) => Math.min(limit, Math.max(-limit, v));
    for (let radius = 0.5; radius <= Math.max(current.w, current.d); radius += 0.5) {
      for (let a = 0; a < Math.PI * 2 - 0.0001; a += Math.PI / 12) {
        const x = clampToRoom(p.x + Math.cos(a) * radius, limitX);
        const y = clampToRoom(p.y + Math.sin(a) * radius, limitY);
        if (walkable(x, y)) return { x, y };
      }
    }
    const fallback = { x: 0, y: clampToRoom(current.d / 2 - 1.2, limitY) };
    return walkable(fallback.x, fallback.y) ? fallback : { x: p.x, y: p.y };
  }

  function enterMetro(poi) {
    if (!ready) return null;
    try {
      leave();
      current = buildMetroHall(poi);
      scene.add(current.group);
      return { spawn: findSafeSpawn({ x: 0, y: current.d / 2 - 2.2 }), w: current.w, d: current.d, type: "metro" };
    } catch (err) {
      console.error("[Interior3D] 地铁站厅构建失败", err);
      current = null;
      return null;
    }
  }

  // ---------------------------------------------------------
  // 进入 / 退出
  // ---------------------------------------------------------
  function enter(poi) {
    if (!ready) return null;
    const type = roomTypeForPoi(poi);
    if (!type) return null;
    try {
      leave();
      current = buildRoom(type, poi);
      scene.add(current.group);
      const preferred = ROOM_SPAWNS[type] || { x: 0, y: current.d / 2 - 2.2 };
      return {
        spawn: findSafeSpawn(preferred),
        w: current.w, d: current.d,
        type: type
      };
    } catch (err) {
      console.error("[Interior3D] 建房失败，回退旧箱庭。", err);
      current = null;
      return null;
    }
  }

  function leave() {
    if (current && scene) {
      scene.remove(current.group);
      current.group.traverse(o => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          if (o.material.map) o.material.map.dispose();
          o.material.dispose();
        }
      });
    }
    current = null;
  }

  function isInside() { return !!current; }

  // ---------------------------------------------------------
  // 碰撞（室内局部坐标，玩家半径 0.7）
  // ---------------------------------------------------------
  function walkable(x, y) {
    if (!current) return false;
    const r = 0.7;
    const hw = current.w / 2 - 0.4;
    const hd = current.d / 2 - 0.4;
    if (x < -hw || x > hw || y < -hd || y > hd) {
      // 门口允许探出一点
      if (!(Math.abs(x) < 1.4 && y > hd - 0.2 && y < hd + 1.2)) return false;
    }
    for (const c of current.colliders) {
      if (x + r > c.x && x - r < c.x + c.w && y + r > c.y && y - r < c.y + c.h) return false;
    }
    // 地铁：闸机线未过闸（entered）前双向不可越过，持票也须走闸机热点，
    // 防止绕到站台后 metroBoard 因未 entered 拒登车卡死；屏蔽门需已登车
    if (current.type === "metro") {
      const ms = current.metroState || {};
      const inGap = Math.abs(x) < 3.2;
      if (inGap && y > 7.0 && y < 9.0 && !ms.entered) return false;
      if (y < -7.0 && !ms.boarded) return false;
    }
    return true;
  }

  function tryMove(pos, dx, dy) {
    let moved = false;
    if (walkable(pos.x + dx, pos.y)) { pos.x += dx; moved = true; }
    if (walkable(pos.x, pos.y + dy)) { pos.y += dy; moved = true; }
    return moved;
  }

  // ---------------------------------------------------------
  // 准星热点
  // ---------------------------------------------------------
  function hotspotAt(pos, yaw) {
    if (!current) return null;
    let best = null;
    let bestScore = Infinity;
    const fx = Math.sin(yaw), fy = -Math.cos(yaw);
    current.hotspots.forEach(h => {
      const dx = h.x - pos.x;
      const dy = h.z - pos.y;
      const d = Math.hypot(dx, dy);
      if (d > h.range) return;
      const dot = (dx * fx + dy * fy) / (d || 1);
      // I3：以前 d≤2.2 完全不看朝向，而门固定在出生点身后 1.6，导致 13 间房有 10 间
      // 出生点准星直接选中"出门"，按 E 当场走出去。现在所有热点都要求大致朝向；
      // "出门"要求更正对（约 ±65°），并带一点距离罚分，只有确实更近且正对时才压过室内目标。
      const minDot = h.action === "exit" ? 0.42 : 0.2;
      if (dot < minDot) return;
      const score = d - dot * 1.5 + (h.action === "exit" ? 0.9 : 0);
      if (score < bestScore) { bestScore = score; best = h; }
    });
    return best;
  }

  // ---------------------------------------------------------
  // 渲染
  // ---------------------------------------------------------
  function render(pos, yaw, pitch, opts) {
    if (!ready || !current) return;
    opts = opts || {};
    const bob = opts.moving ? Math.sin((opts.walkPhase || 0) * 2.1) * 0.12 : 0;
    const eyeDrop = opts.crouch ? 1.3 : 0;
    camera.position.set(pos.x, EYE - eyeDrop + (opts.jumpY || 0) + bob, pos.y);
    camera.rotation.set(Math.max(-1.1, Math.min(1.1, pitch || 0)), -yaw, 0);
    camera.updateMatrixWorld();
    const night = opts.night || 0;
    // 晚上开灯，白天略暗的室内靠窗光
    current.pointLight.intensity = 0.35 + night * 0.75;
    current.hemi.intensity = 0.7 - night * 0.35;
    current.lampMat.color.setHex(night > 0.3 ? 0xfff2d8 : 0xd8d2c2);
    current.nightMats.forEach(m => { m.emissiveIntensity = night * 0.9; });
    // 窗外/门洞外的街景：夜里压暗，白天透亮
    if (current.windowViewMat) {
      current.windowViewMat.color.setHex(night > 0.5 ? 0x55616e : 0xffffff);
    }
    if (current.windowMat) {
      current.windowMat.emissive.setHex(night > 0.5 ? 0x16222f : 0x9fb4c4);
      current.windowMat.emissiveIntensity = night > 0.5 ? 0.5 : 0.2;
    }
    if (current.streetMat) {
      current.streetMat.color.setHex(night > 0.5 ? 0x4d5866 : 0xffffff);
    }
    try {
      renderer.render(scene, camera);
    } catch (err) {
      ready = false;
      failed = true;
      console.error("[Interior3D] 渲染失败，回退旧箱庭。", err);
    }
  }

  function project(x, y, z) {
    if (!ready || !camera) return { x: 0, y: 0, front: false, visible: false };
    projVec.set(x, y, z).project(camera);
    const front = projVec.z > -1 && projVec.z < 1;
    const w = renderer.domElement.clientWidth || window.innerWidth;
    const h = renderer.domElement.clientHeight || window.innerHeight;
    const sx = (projVec.x + 1) / 2 * w;
    const sy = (1 - projVec.y) / 2 * h;
    return { x: sx, y: sy, front: front, visible: front && sx > -60 && sx < w + 60 && sy > -60 && sy < h + 60 };
  }

  window.Interior3D = {
    init: init,
    resize: resize,
    enter: enter,
    enterMetro: enterMetro,
    leave: leave,
    isInside: isInside,
    walkable: walkable,
    tryMove: tryMove,
    findSafeSpawn: (point) => findSafeSpawn(point),
    hotspotAt: hotspotAt,
    render: render,
    project: project,
    roomTypeForPoi: roomTypeForPoi,
    setMetroState: (s) => { if (current) current.metroState = Object.assign({}, current.metroState, s); },
    getMetroState: () => (current ? (current.metroState || {}) : {}),
    isReady: function () { return ready && !failed; },
    get roomDepth() { return current ? current.d : 0; }
  };
})();