/* =========================================================
   落脚广州 · 交互点实体物件
   每个可交互 POI 都有看得见的物件：公告栏/折叠桌/长椅/招牌立牌/
   信箱/工作工具等。坐标与 POI 一致，不加入碰撞、不压通行区。
   注意：店铺/住处的「门脸」不在这里造——view3d.buildDoors 会用
   射线-AABB 求交把门板/雨棚统一放到建筑外墙上，避免同店两扇假门。
   ========================================================= */
(function () {
  "use strict";
  const D = window.GAME_DATA;
  const M = window.MapSystem;
  const T = window.THREE;
  let scene = null;
  let group = null;

  function hash(n) { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }

  function box(x, y, z, w, h, d, color, ry) {
    const m = new T.Mesh(new T.BoxGeometry(w, h, d), new T.MeshLambertMaterial({ color: color }));
    m.position.set(x, y + h / 2, z);
    if (ry) m.rotation.y = ry;
    return m;
  }
  function cyl(x, y, z, r, h, color) {
    const m = new T.Mesh(new T.CylinderGeometry(r, r, h, 10), new T.MeshLambertMaterial({ color: color }));
    m.position.set(x, y + h / 2, z);
    return m;
  }
  // 车轮：几何轴由 y 转到 z（横轴），轮心抬到半径高度，避免「平放的鼓」+ 车身悬空。
  function wheel(x, z, r, color, width) {
    const geo = new T.CylinderGeometry(r, r, width || 0.16, 12);
    geo.rotateX(Math.PI / 2); // 圆柱轴 y → z
    const m = new T.Mesh(geo, new T.MeshLambertMaterial({ color: color }));
    m.position.set(x, r, z);
    return m;
  }

  function signTex(text, bg, fg) {
    const c = document.createElement("canvas");
    c.width = 128; c.height = 64;
    const g = c.getContext("2d");
    g.fillStyle = bg; g.fillRect(0, 0, 128, 64);
    g.fillStyle = fg;
    g.font = '600 26px "PingFang SC","Microsoft YaHei",sans-serif';
    g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(text, 64, 32);
    const t = new T.CanvasTexture(c);
    t.encoding = T.sRGBEncoding;
    return t;
  }

  // 朝向最近道路：局部 +z 对准道路点 → yaw = atan2(dx, dz)。
  // （旧实现 atan2(dx,-dz) 沿 x 轴镜像，南北向 POI 会背对马路。对照 npcs3d 的转身公式。）
  function faceRoad(x, y) {
    let best = null, bestD = Infinity;
    (D.ROADS || []).forEach(r => {
      for (let i = 0; i < r.pts.length - 1; i++) {
        const ax = r.pts[i][0], ay = r.pts[i][1], bx = r.pts[i + 1][0], by = r.pts[i + 1][1];
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
        let t = ((x - ax) * dx + (y - ay) * dy) / l2; t = Math.max(0, Math.min(1, t));
        const px = ax + dx * t, py = ay + dy * t;
        const d = (x - px) ** 2 + (y - py) ** 2;
        if (d < bestD) { bestD = d; best = { px, py }; }
      }
    });
    if (!best) return 0;
    return Math.atan2(best.px - x, best.py - y);
  }

  const BUILDERS = {
    board(g) { // 招工信息栏
      g.add(box(-1.2, 0, 0, 0.2, 3.2, 0.2, 0x6d5a42));
      g.add(box(1.2, 0, 0, 0.2, 3.2, 0.2, 0x6d5a42));
      g.add(box(0, 1.4, 0, 3.2, 2.2, 0.15, 0x8a6f4d));
      g.add(box(0, 3.6, 0, 3.4, 0.3, 0.3, 0x6d5a42));
      // 招工贴纸
      for (let i = 0; i < 4; i++) {
        g.add(box(-1.1 + (i % 2) * 1.2, 1.7 + Math.floor(i / 2) * 0.9, 0.1, 0.9, 0.7, 0.02, [0xf0ece0, 0xe8d8b0, 0xf0ece0, 0xd8e0d0][i]));
      }
    },
    scam(g) { // 中介折叠桌
      g.add(box(0, 1.0, 0, 2.4, 0.12, 1.2, 0xa5835d));
      g.add(box(-1, 0, -0.4, 0.12, 1.0, 0.12, 0x6d5a42));
      g.add(box(1, 0, -0.4, 0.12, 1.0, 0.12, 0x6d5a42));
      g.add(box(-1, 0, 0.4, 0.12, 1.0, 0.12, 0x6d5a42));
      g.add(box(1, 0, 0.4, 0.12, 1.0, 0.12, 0x6d5a42));
      g.add(box(0.6, 1.12, 0, 0.5, 0.2, 0.35, 0x3a4a3e)); // 名片盒
      g.add(cyl(-1.6, 0, 0.8, 0.35, 0.8, 0x8b6f47)); // 小板凳
    },
    charity(g) { // 义工桌 + 募捐箱
      g.add(box(0, 1.0, 0, 2.6, 0.14, 1.3, 0xa5835d));
      g.add(box(-1.1, 0, 0, 0.14, 1.0, 1.1, 0x6d5a42));
      g.add(box(1.1, 0, 0, 0.14, 1.0, 1.1, 0x6d5a42));
      g.add(box(0.7, 1.14, 0, 0.7, 0.6, 0.5, 0xc46a4a)); // 募捐箱
      g.add(cyl(0, 1.14, -0.3, 0.4, 0.5, 0xd8d0bc)); // 粥桶
    },
    rest(g) { // 长椅 + 树荫
      g.add(box(0, 0.8, 0, 3.0, 0.14, 0.9, 0x8b6f47));
      g.add(box(0, 1.0, -0.4, 3.0, 0.8, 0.12, 0x8b6f47));
      g.add(box(-1.3, 0, 0, 0.14, 0.8, 0.8, 0x5a5f58));
      g.add(box(1.3, 0, 0, 0.14, 0.8, 0.8, 0x5a5f58));
      // 树：树冠底抬到眼高 + 0.8 以上（树干同步加高，树冠仍与树干相接）
      g.add(cyl(2.4, 0, -1.4, 0.3, 5.2, 0x7a6a52));
      const crown = new T.Mesh(new T.IcosahedronGeometry(2.0, 1), new T.MeshLambertMaterial({ color: 0x6f876c }));
      crown.position.set(2.4, 6.2, -1.4);
      g.add(crown);
    },
    home(g) { // 握手楼门口：信箱 + 门牌（真门脸由 view3d.buildDoors 统一建在建筑外墙）
      g.add(box(0, 0, 0, 2.2, 0.12, 0.8, 0x9a8a6c)); // 门口台阶
      g.add(box(1.0, 0.12, 0, 0.7, 1.1, 0.35, 0x4a5f58)); // 信箱
      for (let i = 0; i < 3; i++) g.add(box(1.0, 0.25 + i * 0.3, 0.18, 0.5, 0.16, 0.03, 0x2a3330));
      g.add(box(-1.45, 0, 0.1, 0.12, 2.3, 0.12, 0x6d5a42));
      g.add(box(-0.35, 0, 0.1, 0.12, 2.3, 0.12, 0x6d5a42));
      g.add(box(-0.9, 2.05, 0.1, 1.4, 0.5, 0.1, 0x6d5a42)); // 门牌
    },
    shop(g, poi) { // 店铺招牌立牌 + 门口堆放（真门脸/雨棚由 view3d.buildDoors 统一建）
      g.add(box(-1.55, 0, 0, 0.12, 3.7, 0.12, 0x6d5a42));
      g.add(box(1.55, 0, 0, 0.12, 3.7, 0.12, 0x6d5a42));
      g.add(box(0, 3.35, 0, 3.3, 0.12, 0.14, 0x6d5a42));
      const shop = D.SHOPS[poi.shopId];
      const tex = signTex(shop ? shop.name.slice(0, 4) : "店铺", "#3a4a3e", "#f6f1e4");
      const sign = new T.Mesh(new T.BoxGeometry(3.0, 0.8, 0.12), new T.MeshLambertMaterial({ map: tex }));
      sign.position.set(0, 3.0, 0);
      g.add(sign);
      g.add(box(-2.0, 0, 0.8, 0.8, 0.8, 0.8, 0xb08a6e)); // 门口堆放
      g.add(box(-2.0, 0.8, 0.9, 0.6, 0.55, 0.6, 0x9a8a6c));
    },
    job(g, poi) {
      const id = poi.jobId;
      if (id === "delivery") { // 电动车（车轮轴水平、车身落在轮顶）
        g.add(wheel(-0.6, 0, 0.3, 0x2a3330, 0.18));
        g.add(wheel(0.6, 0, 0.3, 0x2a3330, 0.18));
        g.add(box(0, 0.52, 0, 1.6, 0.5, 0.6, 0x3f6c83));
        g.add(box(0.5, 1.02, 0, 0.5, 0.5, 0.5, 0xb08a6e)); // 外卖箱
        g.add(box(-0.5, 1.02, 0, 0.18, 0.35, 0.5, 0x2a3330)); // 车把
      } else if (id === "sorting") { // 手推车
        g.add(wheel(-0.7, -0.4, 0.25, 0x2a3330, 0.16));
        g.add(wheel(0.7, -0.4, 0.25, 0x2a3330, 0.16));
        g.add(box(0, 0.5, 0, 1.8, 0.2, 1.0, 0x8a8272));
        g.add(box(0, 0.7, 0, 1.2, 0.8, 0.8, 0xb08a6e));
      } else if (id === "teahouse") { // 蒸笼车
        g.add(wheel(-0.5, 0, 0.22, 0x2a3330, 0.14));
        g.add(wheel(0.5, 0, 0.22, 0x2a3330, 0.14));
        g.add(box(0, 0.44, 0, 1.4, 0.8, 1.0, 0xb8bcb4));
        for (let i = 0; i < 3; i++) g.add(cyl(0, 1.24 + i * 0.4, 0, 0.5, 0.35, 0xc9b28a));
      } else if (id === "expo") { // 展位
        g.add(box(0, 0, 0, 3.0, 2.4, 1.2, 0x3f6c83));
        g.add(box(0, 2.4, -0.5, 3.0, 1.2, 0.15, 0xf0ece0));
      } else if (id === "busking") { // 音箱 + 吉他架
        g.add(box(-0.8, 0, 0, 0.8, 1.0, 0.6, 0x2a3330));
        g.add(box(0.6, 0.6, 0, 0.5, 1.2, 0.2, 0x8b6f47)); // 吉他
        g.add(cyl(0.6, 0, 0, 0.1, 0.6, 0x6d5a42));
      } else if (id === "photo") { // 相机架
        g.add(cyl(0, 0, 0, 0.08, 2.4, 0x4a4f48));
        g.add(box(0, 2.4, 0, 0.5, 0.4, 0.4, 0x2a3330));
        g.add(cyl(0, 2.4, 0.3, 0.15, 0.3, 0x1a1f1c));
      } else {
        g.add(box(0, 0.8, 0, 1.6, 0.8, 1.0, 0x8a8272));
      }
    },
    view(g, poi) { // ATM 机
      g.add(box(0, 0, 0, 1.2, 2.2, 0.6, 0x3f6c83));
      g.add(box(0, 1.4, 0.32, 0.8, 0.6, 0.06, 0x9fb4c4)); // 屏幕
      g.add(box(0, 0.9, 0.32, 0.7, 0.3, 0.06, 0x2a3330)); // 键盘
    },
    amenity(g, poi) { // 公共厕所指示牌 + 小屋
      g.add(box(0, 0, 0, 2.4, 2.6, 2.0, 0xb5ad99));
      g.add(box(0, 2.6, 0, 2.6, 0.2, 2.2, 0x6d5a42));
      g.add(box(0, 1.2, 1.02, 0.9, 1.6, 0.06, 0x4a5f58)); // 门
      const tex = signTex("WC", "#3a4a3e", "#f6f1e4");
      const sign = new T.Mesh(new T.BoxGeometry(1.0, 0.5, 0.08), new T.MeshLambertMaterial({ map: tex }));
      sign.position.set(0, 2.2, 1.05);
      g.add(sign);
    }
  };

  // 假接触阴影落点（view3d 汇总成一个 InstancedMesh 暗斑，低成本消除“漂浮感”）
  const shadowSpots = [];
  const SHADOW_R = { board: 1.9, scam: 1.9, charity: 1.8, rest: 2.0, home: 1.5, shop: 2.0, job: 1.5,
    view: 1.1, amenity: 1.8, final: 2.0 };
  const placements = [];

  function build(targetScene) {
    scene = targetScene;
    if (!scene || !T) return;
    group = new T.Group();
    shadowSpots.length = 0;
    placements.length = 0;
    (D.POIS || []).forEach(poi => {
      let kind = poi.kind;
      if (kind === "transit" || kind === "story" || kind === "board" && false) { /* transit 已有站体 */ }
      let builder = BUILDERS[kind];
      if (kind === "story") return; // 剧情 NPC 由 npcs3d 负责
      if (kind === "transit") return;
      if (!builder) return;
      const g = new T.Group();
      builder(g, poi);
      const ang = faceRoad(poi.x, poi.y);
      g.position.set(poi.x, 0, poi.y);
      g.rotation.y = ang;
      group.add(g);
      shadowSpots.push({ x: poi.x, y: poi.y, r: SHADOW_R[kind] || 1.4 });
      placements.push({ id: poi.id, kind: kind, x: poi.x, y: poi.y, yaw: ang });
    });
    scene.add(group);
  }

  window.Props3D = {
    build: build,
    shadowSpots: () => shadowSpots,
    // 调试/验证：每个 POI 物件的朝向（局部 +z 应指向最近道路点）
    placements: () => placements
  };
})();
