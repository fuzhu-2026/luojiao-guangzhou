/* =========================================================
   落脚广州 · 世界数据（真实广州 2015–2017 地理装配版）
   ---------------------------------------------------------
   本文件不再手写地图坐标：地理元素全部由 window.GEO /
   window.GEO_WATER / window.GEO_TRANSIT 中的真实 WGS84 经纬度
   经 GEO.project(lat, lng) 投影生成（详见 docs/map-reset-spec.md）。

   比例换算（规格 §1）：
   - 单位换算用 GEO.UNITS_PER_REAL_METER ≈ 0.14955 单位/米
     （3200 世界单位 / 21.4km 经度跨度）。任务书早期给出的
     0.1872 对应旧 17.1km 地图框，现 BOX 已放宽到
     113.190–113.399（21.4km），故统一使用 GEO 导出的常量，
     保证 footprint/路宽/河宽与投影后的地标位置同一比例。
   - 世界坐标 1 单位 ≈ 6.69 米；WORLD.unitsPerMeter=2 只用于
     角色步速等玩法换算，不用于地图距离（规格 §1）。
   - 手工点位（POIS/DISCOVERIES）一律「真实地标锚点 + 真实米数
     偏移」生成：先取锚点经纬度，再按东/南方向的实际米数偏移，
     最后投影，避免手调坐标随地图框变化漂移。

   共享契约（data / world2d / three-d 三代理，改动需三方同步）：
   RIVER = {
     name,
     center: [[x, y], ...],              // 投影后河道中心线
     widths: [世界单位, ...],            // 与 center 等长的河面宽
     width: 均值, thickness: 均值,       // 世界单位（兼容旧字段）
     channels: [{ name, width, thickness, center, widths }],
     islands: [{ id, name, pts: [[x, y], ...] }]  // pts 为闭合环（首尾相同）
   }
   BRIDGES = [{
     id, name, x, y, angle,              // angle：度，正北 0° 顺时针，0–180 走向轴线
     aligned,                            // 是否按「两岸连接点中点/连线方向」完成对齐（S1）
     align?: { north:{x,y,roadId,roadName}, south:{...} }, // 推导桥心/桥轴的南北两岸道路点
     heads?: { north:[x,y], south:[x,y] },                 // 桥面两端（与 world.js 桥长公式一致）
     connect?: { north:{x,y,roadId,roadName,d,isEndpoint}, south:{...} }, // 桥头最近道路接入点
     approach?: { north:[[x,y],[x,y]]|null, south:... }    // 桥头→接入点的短引道折线（world2d/3d 可直接画）
   }]

   数据层微调（S1，不改 geo.js 源数据）：
   - 滨江路东延：补齐真实滨江东路—阅江中路缺失段（广州大桥南—猎德大桥南—阅江路起点），
     使猎德大桥南桥头有道路可接；
   - 康王路南端收回六二三路北侧，避免新建模的沙基涌把道路末端泡进水里。

   阶段二（P2）装配并保留的既有内容：
   ITEMS / SHOPS / JOBS / JOB_BOARD_LEADS / ILLNESSES / WEATHERS /
   ACHIEVEMENT_LINES 的文案与结构原样保留，仅 POIS / DISCOVERIES
   的点位按真实地标重新锚定。
   ========================================================= */
(function () {
  "use strict";

  const GEO = window.GEO;
  const GEO_WATER = window.GEO_WATER;
  const GEO_TRANSIT = window.GEO_TRANSIT;
  if (!GEO || !GEO_WATER || !GEO_TRANSIT) {
    throw new Error("data.js: 缺少地理数据依赖，请确认 index.html 中 geo.js / geo-water.js / geo-transit.js 先于 data.js 加载");
  }

  // ---------------------------------------------------------
  // 投影与比例换算工具
  // ---------------------------------------------------------
  const UPM = GEO.UNITS_PER_REAL_METER; // ≈ 0.14955 世界单位/米
  const round1 = v => Math.round(v * 10) / 10;
  // [lat,lng] → [x,y]（世界坐标，保留 1 位小数，约 0.7 米精度）
  function project(lat, lng) {
    const p = GEO.project(lat, lng);
    return [round1(p.x), round1(p.y)];
  }
  // [lat,lng] → { x, y }
  function projectPoint(lat, lng) {
    const p = GEO.project(lat, lng);
    return { x: round1(p.x), y: round1(p.y) };
  }
  // 真实地标锚点 + 真实米数偏移（eastM 向东，southM 向南为正）
  function anchored(anchorId, eastM, southM) {
    const a = ANCHORS[anchorId];
    if (!a) throw new Error("data.js: 未知地标锚点 " + anchorId);
    const p = GEO.project(a[0], a[1]);
    return { x: round1(p.x + (eastM || 0) * UPM), y: round1(p.y + (southM || 0) * UPM) };
  }
  // 地标锚点表：真实经纬度（GEO.LANDMARKS 提供的不重复维护）
  const ANCHORS = {};
  GEO.LANDMARKS.forEach(lm => { ANCHORS[lm.id] = [lm.lat, lm.lng]; });
  Object.assign(ANCHORS, {
    // 以下为 POIS/DISCOVERIES 需要、但不在 26 地标表里的真实地点
    wenming: [23.1205, 113.2695],       // 文明路（文明路档口）
    tianhefreight: [23.1320, 113.3450], // 天河货运场（夜间分拣）
    zhongshanyi: [23.1283, 113.2865],   // 中山一院 · 中山二路
    tongfu: [23.1080, 113.2600],        // 同福中路（施粥铺）
    yanjiangdong: [23.1150, 113.2820],  // 沿江东路（江边长椅）
    zhongshan7: [23.1252, 113.2496],    // 中山七路（西关中医诊所）
    jiangnanxi: [23.1000, 113.2685]     // 江南西（水果档）
  });

  const WORLD = {
    w: 3200,
    h: 2200,
    // 2 world units = 1 gameplay metre（仅用于角色步速等换算；
    // 地图真实比例见文件头的 UNITS_PER_REAL_METER ≈ 0.14955 单位/米）
    unitsPerMeter: 2,
    walkSpeedMps: 1.5,
    playerRadius: 0.8
  };

  // ---------------------------------------------------------
  // 珠江主河道（GEO_WATER.RIVER / CHANNELS / ISLANDS 投影换算）
  // ---------------------------------------------------------
  const RIVER = (function buildRiver() {
    const src = GEO_WATER.RIVER;
    const center = src.center.map(c => project(c[0], c[1]));
    if (center.length !== src.widths.length) {
      throw new Error("data.js: GEO_WATER.RIVER.center 与 widths 长度不一致");
    }
    const widths = src.widths.map(w => round1(w * UPM));
    const meanWidth = round1(widths.reduce((a, b) => a + b, 0) / widths.length);

    // 二沙岛南/北航道：同样换算后并入 RIVER.channels
    const channels = GEO_WATER.CHANNELS.map(ch => {
      const chWidths = ch.widths.map(w => round1(w * UPM));
      const chMean = round1(chWidths.reduce((a, b) => a + b, 0) / chWidths.length);
      return {
        name: ch.name,
        width: chMean,
        thickness: chMean,
        center: ch.center.map(c => project(c[0], c[1])),
        widths: chWidths
      };
    });

    // 江心洲多边形（二沙岛 / 沙面 / 海心沙）：投影为闭合环（首尾点相同）
    const islands = GEO_WATER.ISLANDS.map(island => {
      const pts = island.polygon.map(c => project(c[0], c[1]));
      pts.push(pts[0].slice());
      return { id: island.id, name: island.name, pts };
    });

    return {
      name: src.name,
      center: center,
      widths: widths,
      width: meanWidth,
      thickness: meanWidth,
      channels: channels,
      islands: islands
    };
  })();

  // 跨江桥：见下方「跨江桥对齐（S1）」段——桥心/桥轴要由投影后的 ROADS 后处理得到，
  // 因此 BRIDGES 的装配移到 ROADS 定义之后（原始桥位 GEO_WATER.BRIDGES 保留在 geo-water.js）。

  // ---------------------------------------------------------
  // 数据层水域探测（供接入巷道/道路接线在水域前止步）
  // 与 world.js isWater 同口径：主河道 + 分汊航道（扣掉江心洲），另加公园湖圆。
  // 不含桥面（数据层不需要：桥面只影响通行，不影响"这条线是否跨水"）。
  // ---------------------------------------------------------
  const WATER_LINES = [{ center: RIVER.center, widths: RIVER.widths }]
    .concat(RIVER.channels.map(ch => ({ center: ch.center, widths: ch.widths })));
  function pointInRing(x, y, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], yi = pts[i][1];
      const xj = pts[j][0], yj = pts[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function onIslandData(x, y) {
    return RIVER.islands.some(isl => pointInRing(x, y, isl.pts));
  }
  function inWaterData(x, y) {
    if (onIslandData(x, y)) return false;
    for (const line of WATER_LINES) {
      for (let i = 0; i < line.center.length - 1; i++) {
        const a = line.center[i], b = line.center[i + 1];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy || 1;
        let t = ((x - a[0]) * dx + (y - a[1]) * dy) / l2;
        t = Math.max(0, Math.min(1, t));
        const half = (line.widths[i] + (line.widths[i + 1] - line.widths[i]) * t) / 2;
        if (Math.hypot(x - (a[0] + dx * t), y - (a[1] + dy * t)) <= half) return true;
      }
    }
    return false;
  }
  // 公园湖圆（PARKS 在文件后段才装配，这里先留可填充的引用：
  // 道路接线/巷道在装配过程中就要做「不穿湖」判断）。
  let LAKE_CIRCLES = [];
  function inLakeData(x, y) {
    for (const lk of LAKE_CIRCLES) {
      const dx = (x - lk.x) / lk.rx, dy = (y - lk.y) / lk.ry;
      if (dx * dx + dy * dy <= 1) return true;
    }
    return false;
  }
  // 线段是否跨水（每 2 世界单位采样；端点在水里也算）
  function segmentCrossesWaterData(ax, ay, bx, by) {
    const len = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(len / 2));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
      if (inWaterData(x, y) || inLakeData(x, y)) return true;
    }
    return false;
  }
  // 提前投影公园湖圆：PARKS 在文件后段才装配，但道路接线/接入巷道在装配过程中
  // 就要判断"这条线会不会穿湖"，所以先用 GEO.PARKS[].lakes（真实经纬度）铺一份。
  LAKE_CIRCLES = (GEO.PARKS || []).reduce((list, p) => list.concat((p.lakes || []).map(lk => {
    const c = projectPoint(lk.lat, lk.lng);
    return { name: lk.name, x: c.x, y: c.y, rx: round1(lk.rx * UPM), ry: round1(lk.ry * UPM) };
  })), []);
  const ROADS = GEO.ROADS.map(r => ({
    id: r.id,
    name: r.name,
    w: round1(r.w * UPM),
    major: !!r.major,
    pts: r.pts.map(p => project(p[0], p[1]))
  }));

  // ---------------------------------------------------------
  // 跨江桥对齐（S1 / task-17）：桥心 = 南北两岸连接道路点中点，桥轴 = 两点连线方向。
  //   1) 先按 geo-water 真实桥位 + angle 求出桥面两端（公式与 world.js
  //      buildBridgeGeometry 一致，仅用于求桥头坐标，不重复绘制）；
  //   2) 在南北两岸分别找离桥头最近的道路点（限定该桥真正连接的道路，见
  //      BRIDGE_LINK_ROADS；两岸判定用 RIVER 主中心线法向）；
  //   3) 两岸都找到且约束通过（桥心在水带内、位移≤200、桥轴与真实轴差≤45°）时，
  //      用「中点 + 连线方向」替换桥心/桥轴；否则保留真实桥位；
  //   4) 输出 approach（桥头→道路接入点的短引道折线，world2d/3d 可直接绘制）与
  //      connect/heads 字段，供 S2/S3 使用。桥头到道路接入点距离均 ≤20 世界单位。
  //   注：世界坐标 1 单位 ≈ 6.7 m，20 单位 ≈ 134 m（图面概化误差容忍度）。
  // ---------------------------------------------------------
  // data 层路面微调：滨江路东延（真实滨江东路—阅江中路，2015 年已存在）。
  // geo.js 的 ROADS 只到中大北门（x≈1684），猎德大桥南桥头因此无路可接；
  // 在 data 层复制折线并补齐南岸缺失段（不改 geo.js 源数据）。
  (function extendBinjiangRoad() {
    const road = ROADS.find(r => r.id === "binjiang");
    if (!road) return;
    const last = road.pts[road.pts.length - 1];
    if (Math.hypot(last[0] - 2417.6, last[1] - 1410.0) < 20) return; // 已补过
    // 沿南岸 y≈1405–1412 向东：广州大桥南 — 猎德大桥南 — 接阅江路起点（世界坐标）
    [[1850.0, 1407.0], [2125.0, 1407.5], [2417.6, 1410.0]].forEach(p => {
      road.pts.push([round1(p[0]), round1(p[1])]);
    });
  })();

  // data 层路面微调：康王路南端收回六二三路北侧（真实道路终点）。
  // geo.js 折线末端比真实路口多伸约 13 单位，新建模的沙基涌会把该末端泡进水里；
  // 在此复制折线并收短（不改 geo.js 源数据）。
  (function trimKangwangEnd() {
    const road = ROADS.find(r => r.id === "kangwang");
    if (!road) return;
    const last = road.pts[road.pts.length - 1];
    if (last[1] > 1347) last[1] = 1347.0; // 沙基涌水带北缘约 y=1350
  })();

  // ---------------------------------------------------------
  // W6 路网连通：geo.js 的 38 条路是真实走向的近似折线，很多真实路口在数据上
  // 差 5–100 单位，导致 13 个连通域 / 55 个断头端点（审计 W6）。
  // 这里按「真实路口 + 短接线」把主城区路网接成单连通，不新增路条、不改路名：
  //   1) 白云大道南端 → 广园中路（真实白云山南门路口，约 100 单位缺段）；
  //   2) 工业大道北端 → 滨江西路（经宝岗大道走廊，约 270 单位缺段）；
  //   3) 其余端点与最近道路距离 ≤60 单位的，补一条短接线（不跨江/不穿湖）。
  // 接线只往现有折线两端加点，ROADS 仍是 38 条，2015–17 真实路名/走向不变。
  // ---------------------------------------------------------
  function nearestPointOnRoads(x, y, onlyIds) {
    let best = null;
    ROADS.forEach(road => {
      if (onlyIds && onlyIds.indexOf(road.id) < 0) return;
      const pts = road.pts;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy || 1;
        let t = ((x - a[0]) * dx + (y - a[1]) * dy) / l2;
        t = Math.max(0, Math.min(1, t));
        const px = a[0] + dx * t, py = a[1] + dy * t;
        const d = Math.hypot(x - px, y - py);
        if (!best || d < best.d) best = { d, x: round1(px), y: round1(py), roadId: road.id, roadName: road.name };
      }
    });
    return best;
  }
  (function connectRoadNetwork() {
    const MAX_GAP = 60;
    // 显式接线（真实路口缺段太长，自动阈值兜不住）：在 anchor 附近找目标路上的接入点
    const explicit = [
      { id: "baiyun", end: "tail", only: ["guangyuan"], anchor: [1560, 640], max: 240 }, // 白云大道南 → 广园中路
      { id: "gongye", end: "head", only: ["binjiang"], anchor: [1010, 1400], max: 420 }  // 工业大道北 → 滨江西路
    ];
    explicit.forEach(spec => {
      const road = ROADS.find(r => r.id === spec.id);
      if (!road || road.pts.length < 2) return;
      const isHead = spec.end === "head";
      const ep = isHead ? road.pts[0] : road.pts[road.pts.length - 1];
      const near = nearestPointOnRoads(spec.anchor[0], spec.anchor[1], spec.only);
      if (!near || near.d > spec.max || near.d < 3) return;
      if (segmentCrossesWaterData(ep[0], ep[1], near.x, near.y)) return;
      appendRoadEnd(road, isHead, [[near.x, near.y]]);
    });
    // 通用短接线：最多 2 轮，把 ≤60 单位的端点缺口逐轮接上
    for (let pass = 0; pass < 2; pass++) {
      let changed = 0;
      ROADS.forEach(road => {
        if (!road.pts || road.pts.length < 2) return;
        [["head", road.pts[0]], ["tail", road.pts[road.pts.length - 1]]].forEach(([end, ep]) => {
          let near = null;
          ROADS.forEach(r2 => {
            if (r2.id === road.id) return;
            const n = nearestPointOnRoads(ep[0], ep[1], [r2.id]);
            if (n && (!near || n.d < near.d)) near = n;
          });
          if (!near || near.d > MAX_GAP || near.d < 3) return;
          if (segmentCrossesWaterData(ep[0], ep[1], near.x, near.y)) return;
          appendRoadEnd(road, end === "head", [[near.x, near.y]]);
          changed++;
        });
      });
      if (!changed) break;
    }
    function appendRoadEnd(road, atHead, ptsToAdd) {
      if (atHead) road.pts = ptsToAdd.concat(road.pts);
      else road.pts = road.pts.concat(ptsToAdd);
    }
  })();

  const BRIDGES = (function buildAlignedBridges() {
    const riverCenter = RIVER.center;
    const riverWidths = RIVER.widths;
    // 每座桥真实连接的两岸道路（按 data 中真实路网与任务书提示整理）。
    // 只收该桥真正落岸的道路：例如海珠桥北岸接沿江路而非西侧 230 m 外的解放路。
    const BRIDGE_LINK_ROADS = {
      renmin: { north: ["yanjiang", "renmin"], south: ["binjiang"] },
      jiefang: { north: ["yanjiang", "jiefang"], south: ["binjiang", "jiefang"] },
      haizhu: { north: ["yanjiang", "qiyi"], south: ["qiyi", "jiangnandadao", "binjiang"] },
      jiangwan: { north: ["yanjiang", "dashaotou"], south: ["binjiang", "jiangnandadao"] },
      haiyin: { north: ["yanjiang", "dashaotou"], south: ["binjiang", "jiangnandadao"] },
      guangzhou: { north: ["guangzhoudadao", "linjiang"], south: ["guangzhoudadao"] },
      liede: { north: ["liede", "linjiang", "xiancun"], south: ["binjiang", "yuejiang"] },
      pazhou: { north: ["huangpu"], south: ["yuejiang", "xingang"] }
    };
    const roadById = new Map(ROADS.map(r => [r.id, r]));

    // 点到 RIVER 主中心线的最近点（含局部半宽 / 切向 / 法向，法向正方向 ≈ 北岸）
    function nearestMain(x, y) {
      let best = null;
      for (let i = 0; i < riverCenter.length - 1; i++) {
        const a = riverCenter[i], b = riverCenter[i + 1];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy || 1;
        let t = ((x - a[0]) * dx + (y - a[1]) * dy) / l2;
        t = Math.max(0, Math.min(1, t));
        const px = a[0] + dx * t, py = a[1] + dy * t;
        const d = Math.hypot(x - px, y - py);
        const half = (riverWidths[i] + (riverWidths[i + 1] - riverWidths[i]) * t) / 2;
        if (!best || d - half < best.d - best.half) {
          const len = Math.hypot(dx, dy) || 1;
          best = { d, half, px, py, ux: dx / len, uy: dy / len, nx: dy / len, ny: -dx / len };
        }
      }
      return best;
    }
    // 岸侧：+1 北岸（主中心线法向一侧），-1 南岸
    function sideOf(x, y) {
      const near = nearestMain(x, y);
      if (!near) return 0;
      return (x - near.px) * near.nx + (y - near.py) * near.ny >= 0 ? 1 : -1;
    }
    // 离 (x,y) 最近的道路点（限定岸侧；onlyIds 指定该桥连接道路，未提供则全路网回退）
    function nearestRoadPoint(x, y, sideSign, onlyIds) {
      let best = null;
      const roads = onlyIds ? onlyIds.map(id => roadById.get(id)).filter(Boolean) : ROADS;
      roads.forEach(road => {
        const pts = road.pts;
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1];
          const dx = b[0] - a[0], dy = b[1] - a[1];
          const l2 = dx * dx + dy * dy || 1;
          let t = ((x - a[0]) * dx + (y - a[1]) * dy) / l2;
          t = Math.max(0, Math.min(1, t));
          const px = a[0] + dx * t, py = a[1] + dy * t;
          const d = Math.hypot(x - px, y - py);
          if (best && d >= best.d) continue;
          if (sideSign && sideOf(px, py) !== sideSign) continue;
          best = {
            d, x: px, y: py, roadId: road.id, roadName: road.name,
            isEndpoint: (i === 0 && t < 0.001) || (i === pts.length - 2 && t > 0.999)
          };
        }
      });
      return best;
    }
    // world.js buildBridgeGeometry 的桥长公式镜像（仅用于求桥头位置）
    function bridgeSpan(cx, cy, angle) {
      const near = nearestMain(cx, cy);
      if (!near) return null;
      const rad = angle * Math.PI / 180;
      const ux = Math.sin(rad), uy = -Math.cos(rad);
      const dot = Math.abs(ux * near.nx + uy * near.ny);
      const len = Math.max(2 * near.half + 30, Math.min(2 * near.half + 260, (2 * near.half) / Math.max(0.42, dot) + 46));
      const halfLen = len / 2;
      const a = { x: cx + ux * halfLen, y: cy + uy * halfLen };
      const b = { x: cx - ux * halfLen, y: cy - uy * halfLen };
      return {
        len, halfLen, near,
        north: a.y <= b.y ? a : b,
        south: a.y <= b.y ? b : a
      };
    }
    // 北岸连接点 → 南岸连接点 的走向轴线（度，北起顺时针，0–180）
    function axisAngle(north, south) {
      let deg = Math.atan2(south.x - north.x, -(south.y - north.y)) * 180 / Math.PI;
      deg = (deg + 360) % 360;
      return deg > 180 ? deg - 180 : deg;
    }
    function angleDiff(a, b) {
      const d = Math.abs(a - b) % 180;
      return Math.min(d, 180 - d);
    }

    return GEO_WATER.BRIDGES.map(src => {
      const p = projectPoint(src.lat, src.lng);
      let x = p.x, y = p.y, angle = src.angle;
      let aligned = false;
      let basis = null; // 推导桥心/桥轴所用的南北两岸道路连接点
      const span0 = bridgeSpan(x, y, angle);
      if (span0) {
        const hint = BRIDGE_LINK_ROADS[src.id] || {};
        let cn = nearestRoadPoint(span0.north.x, span0.north.y, 1, hint.north);
        let cs = nearestRoadPoint(span0.south.x, span0.south.y, -1, hint.south);
        if (!cn || cn.d > 400) cn = nearestRoadPoint(span0.north.x, span0.north.y, 1, null);
        if (!cs || cs.d > 400) cs = nearestRoadPoint(span0.south.x, span0.south.y, -1, null);
        if (cn && cs && cn.d <= 400 && cs.d <= 400) {
          basis = {
            north: { x: round1(cn.x), y: round1(cn.y), roadId: cn.roadId, roadName: cn.roadName },
            south: { x: round1(cs.x), y: round1(cs.y), roadId: cs.roadId, roadName: cs.roadName }
          };
          const mx = round1((cn.x + cs.x) / 2);
          const my = round1((cn.y + cs.y) / 2);
          const axis = round1(axisAngle({ x: cn.x, y: cn.y }, { x: cs.x, y: cs.y }));
          const near = nearestMain(mx, my);
          const moved = Math.hypot(mx - x, my - y);
          const inWater = near && near.d <= near.half - 0.5;
          if (inWater && moved <= 200 && angleDiff(axis, src.angle) <= 45) {
            x = mx; y = my; angle = axis;
            aligned = true;
          }
        }
      }
      const out = { id: src.id, name: src.name, x: round1(x), y: round1(y), angle: round1(angle), aligned };
      if (basis) out.align = basis;
      const span = bridgeSpan(out.x, out.y, out.angle);
      if (span) {
        out.heads = {
          north: [round1(span.north.x), round1(span.north.y)],
          south: [round1(span.south.x), round1(span.south.y)]
        };
        out.connect = {};
        out.approach = {};
        [["north", span.north], ["south", span.south]].forEach(([key, head]) => {
          const c = nearestRoadPoint(head.x, head.y, key === "north" ? 1 : -1, null);
          if (!c || c.d > 400) { out.connect[key] = null; out.approach[key] = null; return; }
          out.connect[key] = {
            roadId: c.roadId, roadName: c.roadName,
            x: round1(c.x), y: round1(c.y), d: round1(c.d), isEndpoint: c.isEndpoint
          };
          out.approach[key] = c.d > 0.6
            ? [[round1(head.x), round1(head.y)], [round1(c.x), round1(c.y)]]
            : null; // 桥头已贴合道路，无需引道
        });
      }
      return out;
    });
  })();

  // 自动巷道由文件末尾 buildAccessLanes() 生成（W5 起限长/避水），初始为空
  const MINOR_LANES = [];

  // ---------------------------------------------------------
  // W4 海心沙人行桥：海心沙是江心岛（2010 年建成的海心沙桥连接二沙岛东端），
  // 旧数据里没有这条人行连接，导航网格把它切成孤岛（买票到海心沙后 findPath
  // 恒为 null、出站落点漂到北岸）。这里从两岛多边形取最近的一对岸点，
  // 加一条 10 单位宽的人行桥（deck:true：world.js 把它当作「水面上的桥面」，
  // isWater 返回 false，碰撞走廊与导航网格随之贯通）。
  // ---------------------------------------------------------
  (function addHaixinshaFootbridge() {
    const ersha = RIVER.islands.find(i => i.id === "ersha");
    const haixinsha = RIVER.islands.find(i => i.id === "haixinsha");
    if (!ersha || !haixinsha) return;
    let best = null;
    ersha.pts.forEach(a => {
      haixinsha.pts.forEach(b => {
        const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (!best || d < best.d) best = { d, a, b };
      });
    });
    if (!best || best.d > 80) return;
    MINOR_LANES.push({
      w: 10,
      deck: true,
      name: "海心沙人行桥",
      pts: [[round1(best.a[0]), round1(best.a[1])], [round1(best.b[0]), round1(best.b[1])]]
    });
  })();

  // ---------------------------------------------------------
  // 公园 / 湖泊 / 校园（GEO.PARKS 椭圆，rx/ry 米 × 0.14955）
  // id 沿用旧 id（ersha/shamian/baiyun/tianhe/zhujiang/haizhu-lake/zhongda），
  // 供 world.js 的跳过/绘制池判断继续生效。
  // ---------------------------------------------------------
  const PARK_ID_ALIAS = {
    baiyunshan: "baiyun",
    shamianpark: "shamian",
    tianhegongyuan: "tianhe",
    zhujianggongyuan: "zhujiang",
    haizhuhu: "haizhu-lake",
    "zhongda-campus": "zhongda"
  };
  const PARKS = GEO.PARKS.map(p => {
    const c = projectPoint(p.lat, p.lng);
    const out = {
      id: PARK_ID_ALIAS[p.id] || p.id,
      name: p.name,
      type: p.type,
      x: c.x,
      y: c.y,
      rx: round1(p.rx * UPM),
      ry: round1(p.ry * UPM)
    };
    // W3：水域公园的「湖」显式列出（真实中心 + 真实半径米），world.js 的 2D 绘制 /
    // isWater / 3D 水面统一读这里；无 lakes 的公园不产生水面（不再用整块公园椭圆当湖）。
    if (Array.isArray(p.lakes) && p.lakes.length) {
      out.lakes = p.lakes.map(lk => {
        const lc = projectPoint(lk.lat, lk.lng);
        return {
          name: lk.name || p.name,
          x: lc.x,
          y: lc.y,
          rx: round1(lk.rx * UPM),
          ry: round1(lk.ry * UPM)
        };
      });
    }
    return out;
  });

  // ---------------------------------------------------------
  // 城区（GEO.DISTRICTS 投影 + 最近城区判定 DISTRICTS_AT）
  // ---------------------------------------------------------
  const DISTRICTS = GEO.DISTRICTS.map(d => {
    const c = projectPoint(d.lat, d.lng);
    return { id: d.id, name: d.name, x: c.x, y: c.y, size: d.size };
  });
  const DISTRICT_LABELS = {
    yuexiu: "越秀 · 老城",
    liwan: "荔湾 · 西关",
    haizhu: "海珠 · 江南",
    tianhe: "天河 · 石牌",
    baiyun: "白云 · 白云山",
    huangpu: "黄埔 · 东圃"
  };
  // 简化判定：取欧氏距离最近的城区（保留旧数据 test(x,y) 签名）
  function nearestDistrictId(x, y) {
    let bestId = DISTRICTS[0] ? DISTRICTS[0].id : "yuexiu";
    let bestD = Infinity;
    for (let i = 0; i < DISTRICTS.length; i++) {
      const d = DISTRICTS[i];
      const dx = x - d.x, dy = y - d.y;
      const dd = dx * dx + dy * dy;
      if (dd < bestD) { bestD = dd; bestId = d.id; }
    }
    return bestId;
  }
  const DISTRICTS_AT = DISTRICTS.map(d => ({
    id: d.id,
    label: DISTRICT_LABELS[d.id] || d.name,
    test: (x, y) => nearestDistrictId(x, y) === d.id
  }));

  // ---------------------------------------------------------
  // 地标（GEO.LANDMARKS 逐点投影；footprint 为真实米数 × 0.14955）
  // draw 键沿用 world.js drawFns；桥 landmark 用 "bridge" 占位不绘制。
  // ---------------------------------------------------------
  const LANDMARK_SUBS = {
    station: "GUANGZHOU RAILWAY STATION",
    "chen-clan": "陈氏书院",
    "canton-tower": "小蛮腰 · 600m",
    baiyun: "摩星岭 382m",
    zhenhai: "越秀山 · 五层楼"
  };
  const LANDMARKS = GEO.LANDMARKS.map(lm => {
    const c = projectPoint(lm.lat, lm.lng);
    const out = { id: lm.id, name: lm.name };
    if (LANDMARK_SUBS[lm.id]) out.sub = LANDMARK_SUBS[lm.id];
    out.x = c.x;
    out.y = c.y;
    out.labelY = lm.labelY || 0;
    out.draw = lm.draw;
    out.footprint = lm.footprint
      ? { w: round1(lm.footprint.w * UPM), h: round1(lm.footprint.h * UPM) }
      : null;
    return out;
  });

  // ---------------------------------------------------------
  // 城市见闻（14 处；x/y 锚定真实地标位置 + 真实米数偏移）
  // r 为旧版世界单位半径，直接沿用（手账圆点大小与触发距离手感不变）。
  // ---------------------------------------------------------
  const DISCOVERIES = [
    {
      id: "d_station", name: "广州站", place: "越秀 · 环市西路", ...anchored("station", 100, 40), r: 150,
      text: "钟楼上的绿瓦被晨光擦亮。你随着人潮走出站台，听见广播用普通话和粤语各说了一遍：请看好随身物品。"
    },
    {
      id: "d_liuhua", name: "流花湖的早晨", place: "荔湾 · 流花湖公园", ...anchored("liuhua-lake", -195, -33), r: 135,
      text: "阿公阿婆在湖边打太极，收音机里放着粤剧。城市还没完全醒来，水面先替它呼吸。"
    },
    {
      id: "d_chenclan", name: "陈家祠的灰塑", place: "荔湾 · 中山七路", ...anchored("chen-clan", 40, 30), r: 125,
      text: "屋脊上挤满了人物、花鸟和瑞兽，一百多年了，还是热热闹闹。你仰头看了很久，差点忘记自己还要找地方住。"
    },
    {
      id: "d_yongqing", name: "永庆坊的麻石巷", place: "荔湾 · 恩宁路", ...anchored("yongqing", 40, 20), r: 110,
      text: "麻石路被脚步磨得发亮，趟栊门半开，里面飘出煲汤的香气。旧屋没有被推平，它们学会了和新的日子一起过。"
    },
    {
      id: "d_shamian", name: "沙面的榕树", place: "荔湾 · 沙面岛", ...anchored("shamian", 0, -20), r: 115,
      text: "榕树把整条街都抱在怀里。洋楼、红砖和骑楼下乘凉的人，像三本不同的书被放在同一个书架上。"
    },
    {
      id: "d_yuexiu", name: "五羊石像", place: "越秀 · 越秀公园", ...anchored("yuexiu-park", 30, 30), r: 125,
      text: "五只石羊望着同一个方向。传说它们衔来稻穗，让这里不再荒凉。你摸了摸口袋，里面只有车票和一点零钱。"
    },
    {
      id: "d_zhongshan", name: "蓝琉璃瓦", place: "越秀 · 中山纪念堂", ...anchored("zhongshan-hall", 60, 40), r: 110,
      text: "八角形的屋顶像一把撑开的伞。有人在大树下唱《漫步人生路》，跑调了，但很开心。"
    },
    {
      id: "d_beijing", name: "千年古道", place: "越秀 · 北京路", ...anchored("beijing-road", 30, 40), r: 105,
      text: "玻璃罩下面，宋朝的路压着明朝的路，明朝的路又压着民国的路。你站在上面，突然觉得自己的脚印也算数。"
    },
    {
      id: "d_shipai", name: "石牌村的握手楼", place: "天河 · 石牌村", ...anchored("shipai", 60, 60), r: 130,
      text: "楼与楼之间只留一线天，电线像蜘蛛网。巷口贴着招租、通厕所和办证的小广告；巷尾有人在煲饭。这座城市把最难的部分，藏在最热闹的地方。"
    },
    {
      id: "d_huacheng", name: "花城广场的风", place: "天河 · 花城广场", ...anchored("huacheng", 40, 30), r: 120,
      text: "写字楼的玻璃幕墙映着天空，广场上的风大得能把人的心事吹散。你看见有人在弹吉他，脚边放着一顶琴盒。"
    },
    {
      id: "d_tower", name: "广州塔的灯", place: "海珠 · 阅江西路", ...anchored("canton-tower", -40, 60), r: 140,
      text: "人们叫它小蛮腰。天还没黑，塔顶已经亮起一层淡淡的光。仰头太久，脖子会酸，很像仰望一座城市的感觉。"
    },
    {
      id: "d_baiyun", name: "白云山的云", place: "白云 · 摩星岭", ...anchored("baiyun", 20, 60), r: 145,
      text: "爬到半山腰就爬不动了。回头看，整座城泡在湿润的白气里，高楼只剩下模糊的尖。原来广州也会显得很小。"
    },
    {
      id: "d_zhongda", name: "中大的草坪", place: "海珠 · 中山大学", ...anchored("zhongda", -60, 30), r: 125,
      text: "红砖楼、榕树、草坪上背单词的年轻人。你在校门外站了一会儿，没进去，又觉得好像可以进去。"
    },
    {
      id: "d_pazhou", name: "琶洲的万国旗", place: "海珠 · 琶洲会展", ...anchored("pazhou", -160, 80), r: 145,
      text: "展馆的屋顶像一片一片白色的船帆。这里每年有无数人从世界各地来，谈生意、换名片、说一句‘Nice to meet you’。"
    }
  ];

  const ITEMS = {
    water: { id: "water", name: "矿泉水", icon: "水", kind: "food", price: 3, hunger: 4, stamina: 8, desc: "最便宜的补给。拧开就喝。" },
    bun: { id: "bun", name: "菠萝包", icon: "包", kind: "food", price: 6, hunger: 16, stamina: 4, desc: "酥皮掉了一袋子，管饱。" },
    ricebox: { id: "ricebox", name: "叉烧饭", icon: "饭", kind: "food", price: 20, hunger: 42, hp: 3, desc: "蜜汁叉烧配白饭。吃完才有力气继续。" },
    congee: { id: "congee", name: "艇仔粥", icon: "粥", kind: "food", price: 12, hunger: 28, hp: 5, desc: "鱼片、花生、油条碎。热的一碗，胃会记得。" },
    changfen: { id: "changfen", name: "斋肠粉", icon: "肠", kind: "food", price: 8, hunger: 24, desc: "米浆薄薄一层，酱油是灵魂。" },
    wonton: { id: "wonton", name: "鲜虾云吞面", icon: "面", kind: "food", price: 16, hunger: 38, hp: 2, desc: "竹升面弹牙，汤底有大地鱼的香。" },
    milktea: { id: "milktea", name: "冻柠茶", icon: "茶", kind: "food", price: 10, hunger: 8, stamina: 17, desc: "茶味很浓，冰很多。广州夏天的续命水。" },
    herbal: { id: "herbal", name: "廿四味", icon: "凉", kind: "food", price: 7, hunger: 5, stamina: 6, cures: "heat", desc: "苦得皱眉头，但阿妈说对身体好。" },
    energy: { id: "energy", name: "功能饮料", icon: "力", kind: "food", price: 8, hunger: 2, stamina: 28, desc: "甜得发腻，熬夜的人需要它。" },
    cold_med: { id: "cold_med", name: "感冒灵", icon: "药", kind: "med", price: 25, cures: "cold", desc: "冲剂。喝完会困，最好找个地方睡一觉。" },
    stomach_med: { id: "stomach_med", name: "腹可安", icon: "药", kind: "med", price: 30, cures: "gastro", desc: "吃坏肚子的时候，它比什么都亲。" },
    heat_med: { id: "heat_med", name: "藿香正气水", icon: "药", kind: "med", price: 18, cures: "heat", desc: "味道冲，但在广东的夏天很管用。" },
    injury_med: { id: "injury_med", name: "云南白药贴", icon: "贴", kind: "med", price: 28, cures: "injury", desc: "贴上去凉凉的。别逞强，走路慢一点。" },
    umbrella: { id: "umbrella", name: "折叠伞", icon: "伞", kind: "tool", price: 25, desc: "亚热带城市的必需品。下雨时自动使用。" },
    lapmei: { id: "lapmei", name: "家里的腊味", icon: "家", kind: "food", price: 0, hunger: 30, hp: 8, desc: "阿妈塞进包里的腊肠。蒸熟以后，整间屋都是家的味道。" },
    candy: { id: "candy", name: "陈皮糖", icon: "糖", kind: "food", price: 2, hunger: 3, stamina: 3, desc: "收银台旁边顺手拿的。含一颗，口里有点回甘。" },
    fruit: { id: "fruit", name: "当造水果", icon: "果", kind: "food", price: 5, hunger: 10, stamina: 5, desc: "档主切好的荔枝/黄皮/番石榴，甜得很实在。" }
  };

  const SHOPS = {
    convenience_station: {
      id: "convenience_station", name: "24小时便利店", subtitle: "通宵亮着的白灯，是夜归人的灯塔。", type: "goods",
      hours: [0, 1440], hoursLabel: "24 小时",
      stock: ["water", "bun", "ricebox", "candy", "energy", "cold_med", "umbrella"],
      note: "买了的东西会放进行囊（B）。"
    },
    convenience_shipai: {
      id: "convenience_shipai", name: "巷口士多", subtitle: "老板在看赛马，猫睡在收银台上。", type: "goods",
      hours: [420, 1440], hoursLabel: "07:00–24:00",
      stock: ["water", "bun", "candy", "energy", "herbal", "stomach_med", "umbrella"],
      note: "买了的东西会放进行囊（B）。"
    },
    convenience_bj: {
      id: "convenience_bj", name: "北京路便利店", subtitle: "游客很多，店员已经学会三种口音的‘欢迎光临’。", type: "goods",
      hours: [0, 1440], hoursLabel: "24 小时",
      stock: ["water", "bun", "ricebox", "energy", "cold_med", "umbrella"],
      note: "买了的东西会放进行囊（B）。"
    },
    changfen: {
      id: "changfen", name: "阿明肠粉", subtitle: "抽屉一拉，白汽腾起。阿明做肠粉二十年，手比钟还准。", type: "food",
      hours: [360, 840], hoursLabel: "06:00–14:00",
      stock: ["changfen", "congee", "water", "herbal"],
      note: "坐下吃一顿会花一点时间，但能立刻恢复饱食。"
    },
    wonton: {
      id: "wonton", name: "西关面家", subtitle: "竹升面在案板上发出很轻的‘啪、啪’声。", type: "food",
      hours: [420, 1320], hoursLabel: "07:00–22:00",
      stock: ["wonton", "congee", "water", "milktea"],
      note: "坐下吃一顿会花一点时间，但能立刻恢复饱食。"
    },
    dessert: {
      id: "dessert", name: "骑楼糖水铺", subtitle: "双皮奶、绿豆沙，还有一台永远在播粤语残片的电视。", type: "food",
      hours: [720, 1440], hoursLabel: "12:00–24:00",
      stock: ["congee", "milktea", "herbal", "candy"],
      note: "夜里也开着，适合收工后坐一会儿。"
    },
    pharmacy: {
      id: "pharmacy", name: "采芝林药房", subtitle: "药柜从地板顶到天花板，空气里有甘草和陈皮味。", type: "goods",
      hours: [480, 1320], hoursLabel: "08:00–22:00",
      stock: ["cold_med", "stomach_med", "heat_med", "injury_med", "herbal", "water"],
      note: "对症下药。药可以收进行囊，随时使用。"
    },
    hospital: {
      id: "hospital", name: "中山一院 · 急诊", subtitle: "消毒水味，长椅，叫号屏。在这里，钱和命一样具体。", type: "clinic",
      hours: [0, 1440], hoursLabel: "24 小时急诊",
      stock: [],
      note: "门诊会花掉一笔钱，但能让你重新站起来。"
    },
    clinic: {
      id: "clinic", name: "西关中医诊所", subtitle: "老中医把完脉，会先叹一口气，再慢慢开方。", type: "clinic",
      hours: [480, 1260], hoursLabel: "08:00–21:00",
      stock: [],
      note: "比大医院便宜一些，也能治好现在的病。"
    },
    herbal_shop: {
      id: "herbal_shop", name: "街边凉茶铺", subtitle: "铜葫芦、大瓷碗，廿四味苦得皱眉，阿婆说‘饮咗先讲’。", type: "food",
      hours: [480, 1380], hoursLabel: "08:00–23:00",
      stock: ["herbal", "milktea", "water", "heat_med"],
      note: "站在铺口饮一碗，暑气消一半。"
    },
    newsstand: {
      id: "newsstand", name: "报刊亭", subtitle: "杂志、地图、电话卡，老板记得每个熟客买哪份报。", type: "goods",
      hours: [420, 1320], hoursLabel: "07:00–22:00",
      stock: ["water", "candy", "energy"],
      note: "顺手买瓶水，或者问问路。"
    },
    bakery: {
      id: "bakery", name: "饼家 · 菠萝包", subtitle: "出炉的菠萝包酥皮掉渣，鸡尾包和蛋挞排排坐。", type: "food",
      hours: [420, 1260], hoursLabel: "07:00–21:00",
      stock: ["bun", "candy", "milktea", "water"],
      note: "热乎的菠萝包，管饱又便宜。"
    },
    fruit_stand: {
      id: "fruit_stand", name: "水果档", subtitle: "当造的荔枝、黄皮、番石榴，档主帮你切好装袋。", type: "food",
      hours: [480, 1320], hoursLabel: "08:00–22:00",
      stock: ["fruit", "water"],
      note: "吃点水果，补充体力。"
    }
  };

  const JOBS = {
    teahouse: {
      id: "teahouse", name: "茶楼早班", place: "陶陶居 · 上下九", giver: "珍姐", role: "点心部领班",
      icon: "蒸", seal: "茶", minigame: "dimsum",
      schedule: [360, 630], scheduleLabel: "06:00–10:30", duration: 90,
      staminaCost: 18, hungerCost: 16, basePay: 120, payRange: "¥50–115", dailyLimit: 1,
      desc: "推点心车、记单、给客人添茶。早市最忙的两个小时，茶楼像一台不肯停的蒸汽机。",
      line: "“醒目啲，虾饺要趁热。做唔切就畀人食咗先啦。”",
      perk: "包一餐点心（饱食 +18）",
      warning: "早班要站很久，空着肚子来会头晕。",
      short: "记住客人点的四笼点心，跟着珍姐的节奏走。"
    },
    delivery: {
      id: "delivery", name: "同城跑腿", place: "石牌村 · 跑腿站", giver: "老周", role: "站点站长",
      icon: "递", seal: "跑", minigame: "delivery",
      schedule: [600, 1260], scheduleLabel: "10:00–21:00", duration: 75,
      staminaCost: 25, hungerCost: 15, basePay: 110, payRange: "¥30–175", dailyLimit: 2,
      desc: "接单、取件、上楼、说一句‘多谢帮衬’。附近街坊的短途单靠一双脚，城市在手机地图里缩成一格一格。",
      line: "“记住，超时一单扣三蚊。行路睇车，命紧要过单。”",
      perk: "跑完三单，按剩余时间额外奖励",
      warning: "雨天跑腿容易着凉；体力不足时接不了单。",
      short: "在限时内把三份物件送到地图上的地址。"
    },
    busking: {
      id: "busking", name: "街头卖唱", place: "花城广场 · 下沉广场", giver: "阿乐", role: "地下歌手",
      icon: "唱", seal: "歌", minigame: "timing",
      schedule: [1080, 1380], scheduleLabel: "18:00–23:00", duration: 75,
      staminaCost: 16, hungerCost: 12, basePay: 90, payRange: "¥35–110", dailyLimit: 1,
      desc: "借阿乐的吉他，在广场边唱三首老歌。行人脚步很快，但总有人会为了某一句停下来。",
      line: "“唔使唱得几好，啱feel就得。广州夜晚的风，会帮你。”",
      perk: "唱得合拍，琴盒里的钱会更多",
      warning: "唱到喉咙哑，饱食和体力都会下降。",
      short: "在三个节拍点上按下开唱，抓住路人的耳朵。"
    },
    sorting: {
      id: "sorting", name: "夜间分拣", place: "天河货运场", giver: "强哥", role: "夜班组长",
      icon: "拣", seal: "夜", minigame: "sorting",
      schedule: [1200, 1438], scheduleLabel: "20:00–23:58", duration: 120,
      staminaCost: 30, hungerCost: 20, basePay: 190, payRange: "¥75–190", dailyLimit: 1,
      desc: "把一车又一车的包裹按区扫进不同货道。凌晨的仓库没有窗，只有传送带和纸箱摩擦的声音。",
      line: "“睇清楚地址再扫，错一件，第二日成条线都乱。撑到收工，我请你食宵夜。”",
      perk: "夜班工资高，完成越快奖金越多",
      warning: "熬夜伤身，收工后可能肠胃不舒服。",
      short: "在倒计时内把包裹分到正确的区。"
    },
    expo: {
      id: "expo", name: "展会翻译", place: "琶洲 · 广交会展馆", giver: "梁主管", role: "展会项目主管",
      icon: "译", seal: "译", minigame: "quiz",
      schedule: [540, 1020], scheduleLabel: "09:00–17:00", duration: 150,
      staminaCost: 15, hungerCost: 20, basePay: 230, payRange: "¥130–225", dailyLimit: 1,
      desc: "替外国客商问路、换名片、确认展位号。你的英语是在镇上的中学学的，但此刻必须够用。",
      line: "“不用怕说错，敢开口比口音重要。你负责把意思带到就行。”",
      perk: "报酬高，还能认识不同地方的人",
      warning: "需要先在中大英语角拿到介绍。会展中心很大，记得穿舒服的鞋。",
      requires: "expo_lead",
      lockedText: "梁主管正在布展。她需要一位能开口讲英语的临时翻译——你还没有可以证明自己的门路。去中山大学转转，也许会有收获。",
      short: "听懂三句展会英语，替客商找到答案。"
    },
    photo: {
      id: "photo", name: "城市跟拍", place: "广州塔 · 江边", giver: "阿森", role: "自由摄影师",
      icon: "拍", seal: "影", minigame: "timing",
      schedule: [540, 1140], scheduleLabel: "09:00–19:00", duration: 60,
      staminaCost: 12, hungerCost: 10, basePay: 120, payRange: "¥75–195", dailyLimit: 1,
      desc: "帮游客在广州塔下拍照。阿森说，构图不是把塔放进去，而是把人和这座城放在一起。",
      line: "“等光落到她肩膀上先按快门。景是死的，人是活的。”",
      perk: "见闻越多，你越知道哪里好看；报酬随见闻增加",
      warning: "需要阿森引荐；江边风大，注意别感冒。",
      requires: "photo_lead",
      lockedText: "阿森正在收三脚架。他看了你一眼：“你对这座城市熟吗？”你还答不上来。多走走，先去认识广州。",
      short: "抓准光线按下快门，把人物和城市框在一起。"
    }
  };

  // ---------------------------------------------------------
  // 城市交互点（全部由「真实地标锚点 + 真实米数偏移」生成）
  // 括号注释：锚点 @ 向东米 / 向南米。旧 POIS 的空间关系尽量保留，
  // 但距离改为真实尺度（1 世界单位 ≈ 6.69 米）。
  // ---------------------------------------------------------
  const POIS = [
    { id: "station_board", name: "招工信息栏", short: "招工栏", icon: "招", kind: "board", ...anchored("station", 40, 90), tone: "paper" },
    { id: "convenience_station", name: "24小时便利店", short: "便利店", icon: "便", kind: "shop", shopId: "convenience_station", ...anchored("station", 200, 30), tone: "gold" },
    { id: "scam_agent", name: "招工中介", short: "中介", icon: "介", kind: "scam", ...anchored("station", 250, -80), tone: "ink" },
    { id: "chenyi", name: "陈姨", short: "陈姨", icon: "陈", kind: "story", ...anchored("shipai", 150, 110), tone: "warm" },
    { id: "home", name: "石牌村的住处", short: "住处", icon: "家", kind: "home", ...anchored("shipai", -130, -110), tone: "green", requiresFlag: "lodged" },
    { id: "delivery_station", name: "跑腿站 · 老周", short: "跑腿站", icon: "递", kind: "job", jobId: "delivery", ...anchored("shipai", 300, 20) },
    { id: "teahouse", name: "陶陶居 · 珍姐", short: "陶陶居", icon: "茶", kind: "job", jobId: "teahouse", ...anchored("shangxiajiu", 50, -40) },
    { id: "huacheng_musician", name: "阿乐的琴盒", short: "卖唱", icon: "唱", kind: "job", jobId: "busking", ...anchored("huacheng", -60, 60) },
    { id: "sorting_depot", name: "天河货运场 · 强哥", short: "货运场", icon: "拣", kind: "job", jobId: "sorting", ...anchored("tianhefreight", 0, 60) },
    { id: "expo_booth", name: "琶洲 · 梁主管", short: "琶洲展馆", icon: "译", kind: "job", jobId: "expo", ...anchored("pazhou", -120, -40) },
    { id: "tower_photographer", name: "摄影师阿森", short: "江边跟拍", icon: "拍", kind: "job", jobId: "photo", ...anchored("canton-tower", -150, -80) },
    { id: "xiao_min", name: "英语角 · 小敏", short: "英语角", icon: "英", kind: "story", story: "xiaomin", ...anchored("zhongda", -240, 60), tone: "blue" },
    { id: "uncle_shamian", name: "拉二胡的阿伯", short: "阿伯", icon: "胡", kind: "story", story: "shamian_uncle", ...anchored("shamian", 10, -20), tone: "warm" },
    { id: "charity", name: "同福路施粥铺", short: "施粥铺", icon: "粥", kind: "charity", ...anchored("tongfu", 60, 30), tone: "warm" },
    { id: "bench_yuexiu", name: "越秀公园长椅", short: "长椅", icon: "歇", kind: "rest", ...anchored("yuexiu-park", -150, 140), tone: "green" },
    { id: "bench_river", name: "江边长椅", short: "江边", icon: "歇", kind: "rest", ...anchored("yanjiangdong", 0, 0), tone: "green" },
    { id: "pharmacy_xiaguan", name: "采芝林药房", short: "药房", icon: "药", kind: "shop", shopId: "pharmacy", ...anchored("shangxiajiu", 150, 80), tone: "red" },
    { id: "wonton_shop", name: "西关面家", short: "面家", icon: "面", kind: "shop", shopId: "wonton", ...anchored("shangxiajiu", 240, 30), tone: "gold" },
    { id: "dessert_shop", name: "骑楼糖水铺", short: "糖水", icon: "糖", kind: "shop", shopId: "dessert", ...anchored("shangxiajiu", -120, 90), tone: "gold" },
    { id: "changfen_shop", name: "阿明肠粉", short: "肠粉", icon: "肠", kind: "shop", shopId: "changfen", ...anchored("shipai", -80, 260), tone: "gold" },
    { id: "convenience_shipai", name: "巷口士多", short: "士多", icon: "便", kind: "shop", shopId: "convenience_shipai", ...anchored("shipai", 300, 240), tone: "gold" },
    { id: "convenience_bj", name: "北京路便利店", short: "便利店", icon: "便", kind: "shop", shopId: "convenience_bj", ...anchored("beijing-road", 150, 60), tone: "gold" },
    { id: "hospital", name: "中山一院", short: "医院", icon: "医", kind: "shop", shopId: "hospital", ...anchored("zhongshanyi", 0, 40), tone: "green" },
    { id: "clinic", name: "西关中医诊所", short: "诊所", icon: "医", kind: "shop", shopId: "clinic", ...anchored("zhongshan7", -40, 60), tone: "green" },
    { id: "final_stall", name: "文明路 · 招租档口", short: "招租", icon: "租", kind: "final", ...anchored("wenming", 40, 20), tone: "red" },
    // ---- 新增交互点：更密的休息/招工/街头设施 ----
    { id: "bench_liuhua", name: "流花湖畔长椅", short: "长椅", icon: "歇", kind: "rest", ...anchored("liuhua-lake", 325, -33), tone: "green" },
    { id: "bench_huacheng", name: "花城广场长椅", short: "长椅", icon: "歇", kind: "rest", ...anchored("huacheng", 120, -30), tone: "green" },
    { id: "bench_zhongda", name: "中大草坪长椅", short: "长椅", icon: "歇", kind: "rest", ...anchored("zhongda", 40, 120), tone: "green" },
    { id: "bench_baiyun", name: "白云山亭长椅", short: "长椅", icon: "歇", kind: "rest", ...anchored("baiyun", -80, 220), tone: "green" },
    { id: "board_shipai", name: "石牌村招工栏", short: "招工栏", icon: "招", kind: "board", ...anchored("shipai", 70, -50), tone: "paper" },
    { id: "board_tianhe", name: "天河人才市场栏", short: "招工栏", icon: "招", kind: "board", ...anchored("tianhe-stadium", 180, -220), tone: "paper" },
    { id: "herbal_shop", name: "街边凉茶铺", short: "凉茶", icon: "凉", kind: "shop", shopId: "herbal_shop", ...anchored("beijing-road", -50, 120), tone: "red" },
    { id: "newsstand", name: "报刊亭", short: "报刊", icon: "报", kind: "shop", shopId: "newsstand", ...anchored("beijing-road", 260, -60), tone: "paper" },
    { id: "bakery", name: "饼家 · 菠萝包", short: "饼家", icon: "包", kind: "shop", shopId: "bakery", ...anchored("shangxiajiu", 110, -140), tone: "gold" },
    { id: "fruit_stand", name: "水果档", short: "水果", icon: "果", kind: "shop", shopId: "fruit_stand", ...anchored("jiangnanxi", -60, 60), tone: "gold" },
    { id: "atm", name: "银行 ATM", short: "ATM", icon: "银", kind: "view", view: "atm", ...anchored("citic", 40, -80), tone: "blue" },
    { id: "toilet", name: "公共厕所", short: "厕所", icon: "厕", kind: "amenity", amenity: "toilet", ...anchored("yuexiu-park", -120, -160), tone: "green" }
  ];

  const JOB_BOARD_LEADS = [
    { jobId: "teahouse", text: "陶陶居早班 · 急招帮工", detail: "上下九 · 06:00–10:30 · 日结", pay: "¥90 左右" },
    { jobId: "delivery", text: "石牌跑腿站 · 招帮工", detail: "街坊短途单 · 按单计酬", pay: "¥80 左右" }
  ];

  // ---------------------------------------------------------
  // 公共交通（GEO_TRANSIT 投影）
  // 距离按世界坐标计算；unitsPerMeter 仍用于步速等玩法换算。
  // ---------------------------------------------------------
  const TRANSIT_MODES = GEO_TRANSIT.MODES;

  // 出画布两站删除（规格：4 号线黄村 113.4016 出东框、6 号线植物园 23.1922 出北框）
  const OOB_TRANSIT_STOP_IDS = ["huangcun", "zhiwuyuan"];
  const oobStopSet = new Set(OOB_TRANSIT_STOP_IDS);

  const TRANSIT_STOPS = GEO_TRANSIT.STOPS
    .filter(stop => !oobStopSet.has(stop.id))
    .map(stop => {
      const p = projectPoint(stop.lat, stop.lng);
      return { id: stop.id, name: stop.name, x: p.x, y: p.y, modes: stop.modes.slice() };
    });

  // 线路：保留真实站序/官方线路色，仅剔除出画布站（连同 stops 引用）
  const TRANSIT_LINES = GEO_TRANSIT.LINES.map(line => ({
    id: line.id,
    name: line.name,
    short: line.short,
    mode: line.mode,
    color: line.color,
    stops: line.stops.filter(id => !oobStopSet.has(id))
  }));

  // Every stop is also an interactable POI. A single stop marker serves all
  // modes and lines that stop there.
  TRANSIT_STOPS.forEach(stop => {
    const hasMetro = stop.modes.includes("metro");
    const hasBus = stop.modes.includes("bus");
    const suffix = hasMetro && hasBus ? " · 公交/地铁" : hasMetro ? " · 地铁站" : " · 公交站";
    POIS.push({
      id: "transit_" + stop.id,
      name: stop.name + suffix,
      short: stop.name,
      icon: hasMetro && hasBus ? "站" : hasMetro ? "铁" : "巴",
      kind: "transit",
      transitStopId: stop.id,
      x: stop.x,
      y: stop.y,
      tone: hasMetro ? "blue" : "gold",
      hasMetro,
      hasBus
    });
  });

  // ---------------------------------------------------------
  // 道路接入：给 POI/站点拉「到最近道路」的接入巷道。
  // W5 修复（审计：131 条、总长 77.6 km、最长 553 单位、6 条跨江）：
  //   · 长度上限 MAX_ACCESS_LANE_LEN=60 世界单位（≈400 m），超限不再拉长巷，
  //     交由 world.js 的 walkable 装配把该 POI 回退到最近路侧（W12）；
  //   · 跨水/跨湖的巷道直接丢弃（江对岸的"最近路"不是可接入的路）；
  //   · 只保留「最近一条」接入，不再做第二遍强制拉线。
  // 建筑避让由 world.js 在生成楼体 collider 后用 pruneAccessLanes() 复核。
  // ---------------------------------------------------------
  const MAX_ACCESS_LANE_LEN = 60;
  (function buildAccessLanes() {
    const segs = [];
    ROADS.forEach(r => {
      const half = (r.w * (r.major ? 0.82 : 0.9)) / 2;
      for (let i = 0; i < r.pts.length - 1; i++)
        segs.push({ ax: r.pts[i][0], ay: r.pts[i][1], bx: r.pts[i + 1][0], by: r.pts[i + 1][1], half });
    });
    MINOR_LANES.forEach(r => {
      for (let i = 0; i < r.pts.length - 1; i++)
        segs.push({ ax: r.pts[i][0], ay: r.pts[i][1], bx: r.pts[i + 1][0], by: r.pts[i + 1][1], half: r.w / 2 });
    });
    function nearest(x, y) {
      let best = null, bd = Infinity;
      for (const s of segs) {
        const dx = s.bx - s.ax, dy = s.by - s.ay;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len, uy = dy / len;
        let t = ((x - s.ax) * ux + (y - s.ay) * uy);
        const tc = Math.max(0, Math.min(len, t));
        const px = s.ax + ux * tc, py = s.ay + uy * tc;
        const actual = Math.hypot(x - px, y - py);
        if (actual < bd) { bd = actual; best = { px, py, d: actual, half: s.half }; }
      }
      return best;
    }
    const seen = new Set();
    POIS.forEach(p => {
      if (seen.has(p.id)) return;
      seen.add(p.id);
      const n = nearest(p.x, p.y);
      if (!n) return;
      if (n.d - n.half <= 2) return;                    // 已贴着道路走廊
      if (n.d > MAX_ACCESS_LANE_LEN) return;            // 超限：交给 W12 walkable 装配回退
      if (segmentCrossesWaterData(p.x, p.y, n.px, n.py)) return; // 不跨江/湖接入
      MINOR_LANES.push({ w: 6, pts: [[p.x, p.y], [n.px, n.py]] });
    });
  })();

  const ILLNESSES = {
    cold: {
      id: "cold", name: "感冒", icon: "冷", severity: 1, hpPerHour: 2.4,
      desc: "鼻塞、发冷，走两步就累。", hint: "感冒灵，或者去医院。",
      staminaMax: 72, causes: "淋雨、在雨里跑单、夜里吹风"
    },
    gastro: {
      id: "gastro", name: "肠胃炎", icon: "胃", severity: 2, hpPerHour: 4.2,
      desc: "肚子一阵阵地绞痛，闻到油味就想吐。", hint: "腹可安，或者去诊所。",
      hungerRate: 1.7, staminaMax: 70, causes: "吃了不干净的东西、通宵后乱吃宵夜"
    },
    heat: {
      id: "heat", name: "中暑", icon: "暑", severity: 2, hpPerHour: 3.6,
      desc: "太阳晒得人发晕，衣服黏在背上。", hint: "藿香正气水，找个阴凉处休息。",
      staminaMax: 55, causes: "正午暴晒、没喝水、体力透支"
    },
    injury: {
      id: "injury", name: "脚踝扭伤", icon: "伤", severity: 1, hpPerHour: 1.3,
      desc: "每走一步都疼，速度慢了下来。", hint: "云南白药贴，或者慢慢养。",
      staminaMax: 82, speed: 0.65, causes: "匆忙赶路、被人群挤倒"
    }
  };

  const WEATHERS = {
    sunny: { id: "sunny", name: "晴", temp: "29°C", icon: "sun", rain: false },
    cloudy: { id: "cloudy", name: "多云", temp: "27°C", icon: "cloud", rain: false },
    rain: { id: "rain", name: "阵雨", temp: "25°C", icon: "rain", rain: true }
  };

  const ACHIEVEMENT_LINES = {
    firstJob: "第一笔工钱",
    sevenDiscoveries: "半个广州人"
  };

  window.GAME_DATA = {
    WORLD, RIVER, BRIDGES, DISTRICTS, DISTRICTS_AT, PARKS, ROADS, MINOR_LANES,
    LANDMARKS, DISCOVERIES, ITEMS, SHOPS, JOBS, POIS, JOB_BOARD_LEADS,
    TRANSIT_MODES, TRANSIT_STOPS, TRANSIT_LINES,
    ILLNESSES, WEATHERS, ACHIEVEMENT_LINES
  };
})();
