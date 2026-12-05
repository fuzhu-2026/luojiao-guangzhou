/* =========================================================
   落脚广州 · 游戏主逻辑
   一个年轻人来到广州，在珠江两岸找活路、吃饭、睡觉，
   然后想办法留下来。
   ========================================================= */
(function () {
  "use strict";

  const D = window.GAME_DATA;
  const M = window.MapSystem;
  const SAVE_KEY = "luojiao_guangzhou_save_v1";
  const DAY_MINUTES = 1440;
  const FAIL_THRESHOLD = 20;
  // Player movement is simulated at a real 1.5 m/s. The map uses 2 units per
  // metre, so a 150 m street (300 units) takes exactly 100 real seconds.
  const UNITS_PER_METER = D.WORLD.unitsPerMeter || 2;
  const WALK_SPEED_MPS = D.WORLD.walkSpeedMps || 1.5;
  const WALK_SPEED = WALK_SPEED_MPS * UNITS_PER_METER;
  const RUN_SPEED_MPS = 3.6; // 奔跑速度（米/秒），步行 1.5 m/s 保持不变
  const RUN_STAMINA_PER_SEC = 0.42; // 奔跑体力消耗（点/秒）
  const RUN_MIN_STAMINA = 10; // 体力低于此值不能奔跑
  // The world clock is lightly accelerated (6x real time) so days remain
  // playable; walking itself is never time-compressed.
  const TIME_SCALE = 0.1;
  // Interaction is arm's-length plus a little breathing room (about 6 m).
  const INTERACT_RANGE = 6 * UNITS_PER_METER;
  const UI_REFERENCE_ZOOM = 1.16;
  const JOB_PAY_MULTIPLIER = 0.75;
  const PLAYER_SPRITE_HEIGHT = 41.5;
  const START_POS = { x: 1070, y: 715 }; // 广州站前广场（新真实地图投影）

  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
  const pad2 = (n) => String(Math.floor(n)).padStart(2, "0");

  let state = null;
  let cam = { x: START_POS.x, y: START_POS.y, zoom: 1, targetZoom: 1 };
  let keys = new Set();
  let touchVector = { x: 0, y: 0 };
  let gameStarted = false;
  let worldVisible = false;
  let endingOpen = false;
  let modalOpen = false;
  let modalDismissible = true;
  let modalCleanup = null;
  let dialogueOpen = false;
  let dialogueConfig = null;
  let transitioning = false;
  let currentNearest = null;
  let movePath = [];
  let pendingPoiId = null;
  let walkRouteTotal = 0;
  let walkRouteTarget = null;
  let lastFrame = performance.now();
  let uiAccumulator = 0;
  let saveAccumulator = 0;
  let storyCheckAccumulator = 0;
  let eventTimer = 78;
  let eventCooldown = 0;
  // Opportunities are not an endless tap. These cooldowns are game minutes.
  const STREET_EVENT_COOLDOWNS = {
    rain: 240, food: 240, heat: 360, kindness: 1440,
    accident: 360, song: 360, tourist: 480
  };
  let rainWarned = false;
  let activeMini = null;
  let miniToken = 0;
  let dialogueToken = 0;
  let typingTimer = null;
  let typingGuard = null;
  let typingText = "";
  let typingIndex = 0;
  let typeDone = true;
  let typeDoneCallback = null;
  let dustTimer = 0;
  let particleId = 0;
  let minimapExpanded = false;
  let startedAt = Date.now();
  let isLoading = false;
  let lastHudSignature = "";
  let lastChips = "";
  let rainDrops = [];
  let dustParticles = [];
  let clickStart = null;
  let joystickPointer = null;
  let lastFrameTime = performance.now();
  let lastWeatherToastDay = 0;
  let titleConfirmOpen = false;

  // ---------------------------------------------------------
  // First-person view state (3D main world)
  // viewYaw: 0 = 朝北(-Z)，+yaw 转向 +X(东)
  // 换算：viewYaw = facing + PI/2；facing = viewYaw - PI/2
  // ---------------------------------------------------------
  let viewYaw = 0;
  let viewPitch = 0;
  let viewLocked = false;
  let lookDrag = null;
  let fpsEverLocked = false;
  let lastUnlockAt = -1e9;
  let view3dAttempted = false;
  const isTouchDevice = ("ontouchstart" in window) || (navigator.maxTouchPoints > 0);
  const VIEW_PITCH_LIMIT = 1.45;

  // 奔跑状态（不写入存档，读档默认步行）
  let runHeld = false;
  let runToggle = false;
  let lastWTap = -1e9;
  let wReleased = true;
  let isRunningNow = false;
  let currentSpeedMps = WALK_SPEED_MPS;
  let runExhaustToastAt = -1e9;
  let thirdPerson = false;

  // 跳跃与蹲下（垂直状态不入存档，读档默认站立）
  const JUMP_V0 = 8.4;        // 起跳速度（单位/秒），跳高约0.5m
  const GRAVITY = 28;         // 重力（单位/秒²）
  const CROUCH_EYE_DROP = 1.3; // 蹲下眼高降低（约0.65m）
  const CROUCH_SPEED_MUL = 0.5;
  let jumpY = 0, jumpVy = 0, airborne = false;
  let crouchToggle = false, crouchHeld = false;
  function isCrouching() { return (crouchToggle || crouchHeld) && !airborne; }
  function tryJump() {
    if (!isWorldActive() || airborne) return;
    if (isCrouching()) { crouchToggle = false; crouchHeld = false; syncCrouchBtn(); }
    if (state.stamina < 2) { showToast("没力气跳", "先歇一歇。", "info", 1800); return; }
    airborne = true;
    jumpVy = JUMP_V0;
    state.stamina = clamp(state.stamina - 1.5, 0, maxStamina());
    if (window.Audio3D) Audio3D.play("jump");
  }
  function updateVertical(dt) {
    if (!airborne) { jumpY = 0; return; }
    jumpVy -= GRAVITY * dt;
    jumpY += jumpVy * dt;
    if (jumpY <= 0) {
      jumpY = 0; jumpVy = 0; airborne = false;
      if (window.Audio3D) Audio3D.play("land");
    }
  }
  function syncCrouchBtn() {
    const b = dom.btnTouchCrouch;
    if (b) {
      b.classList.toggle("is-on", isCrouching());
      b.setAttribute("aria-pressed", isCrouching() ? "true" : "false");
    }
  }

  // 手账全图缩放/平移状态（相对适配视口的倍率）
  let jmZoom = 1;
  let jmPanX = 0;
  let jmPanY = 0;
  let jmFitScale = 1;
  let jmCanvasRef = null;
  const JM_ZOOM_MIN = 0.6;
  const JM_ZOOM_MAX = 4;
  const JM_LOCATE_ZOOM = 1.8; // 定位时至少放大到这个倍率，玩家周围的路网看得清

  // 实时位置（最近地标/街道 + 城区）：节流计算，HUD 小条与手账信息条共用同一份缓存。
  // 位置没变时直接复用，位置变了才按 LOC_INFO_STALE_MS 节流重算，避免每帧遍历路网。
  const LOC_INFO_STALE_MS = 450;
  let locInfo = { x: NaN, y: NaN, name: "", kind: "", district: "", districtLabel: "" };
  let locComputedAt = -1e9;
  let hudLocSig = "";
  let journalLocSig = "";
  let jmPlayerSprite = null;
  let jmPlayerSpriteDpr = 0;

  // 3D 室内状态
  let interiorMode = false;
  let interiorPoi = null;
  let interiorReturn = null;
  let interiorPos = { x: 0, y: 0 };
  let interiorHotspot = null;
  let interiorWalkPhase = 0;

  const dom = {};

  // ---------------------------------------------------------
  // Data lookups
  // ---------------------------------------------------------
  const POI_BY_ID = {};
  D.POIS.forEach(p => { POI_BY_ID[p.id] = p; });
  const JOB_POIS = {};
  D.POIS.forEach(p => { if (p.kind === "job") JOB_POIS[p.jobId] = p; });
  const DISCOVERY_BY_ID = {};
  D.DISCOVERIES.forEach(x => { DISCOVERY_BY_ID[x.id] = x; });
  const TOTAL_DISCOVERIES = D.DISCOVERIES.length;
  const TRANSIT_STOP_BY_ID = {};
  D.TRANSIT_STOPS.forEach(s => { TRANSIT_STOP_BY_ID[s.id] = s; });
  const TRANSIT_LINE_BY_ID = {};
  D.TRANSIT_LINES.forEach(l => { TRANSIT_LINE_BY_ID[l.id] = l; });
  const transitNetworkCache = {};

  // ---------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------
  function money(n) { return "¥" + Math.max(0, Math.round(n)); }
  function timeString(minutes) {
    const m = ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
    return `${pad2(Math.floor(m / 60))}:${pad2(Math.floor(m % 60))}`;
  }
  function durationString(mins) {
    const h = Math.floor(mins / 60);
    const m = Math.round(mins % 60);
    if (h && m) return `${h} 小时 ${m} 分钟`;
    if (h) return `${h} 小时`;
    return `${m} 分钟`;
  }
  function distanceMeters(units) {
    const safeUnits = Math.max(0, finiteNumber(units, 0));
    // W1：优先用 MapSystem.toMeters（按真实经纬度投影反算真实米，1180 单位 ≈ 7.89 km）；
    // 旧版世界模块没有该接口时回退旧算法，保证 S7/S9 可分别合并。
    if (window.MapSystem && typeof window.MapSystem.toMeters === "function") {
      const meters = Number(window.MapSystem.toMeters(safeUnits));
      if (Number.isFinite(meters)) return Math.max(0, meters);
    }
    return safeUnits / UNITS_PER_METER;
  }
  function formatDistance(units) {
    const m = distanceMeters(units);
    if (m >= 1000) return `${(m / 1000).toFixed(1)} km`;
    if (m >= 100) return `${Math.round(m)} m`;
    if (m >= 10) return `${Math.round(m)} m`;
    return `${m.toFixed(1)} m`;
  }
  function formatWalkTime(units) {
    let seconds = NaN;
    if (window.MapSystem && typeof window.MapSystem.walkTimeSeconds === "function") {
      seconds = Number(window.MapSystem.walkTimeSeconds(Math.max(0, finiteNumber(units, 0))));
    }
    if (!Number.isFinite(seconds)) seconds = distanceMeters(units) / WALK_SPEED_MPS;
    seconds = Math.max(1, Math.round(seconds));
    if (seconds >= 3600) {
      const h = Math.floor(seconds / 3600);
      const m = Math.round((seconds % 3600) / 60);
      return `${h} 小时 ${m} 分`;
    }
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    if (m <= 0) return `${s} 秒`;
    if (s === 0) return `${m} 分钟`;
    return `${m} 分 ${s} 秒`;
  }
  function pathRemainingDistance() {
    if (!state || !movePath.length) return 0;
    let d = dist(state.player.x, state.player.y, movePath[0].x, movePath[0].y);
    for (let i = 1; i < movePath.length; i++) {
      d += dist(movePath[i - 1].x, movePath[i - 1].y, movePath[i].x, movePath[i].y);
    }
    return d;
  }
  function weatherData() {
    return D.WEATHERS[state.weather] || D.WEATHERS.sunny;
  }
  function illnessData() {
    return state.illness ? D.ILLNESSES[state.illness.id] : null;
  }
  function maxStamina() {
    const ill = illnessData();
    return ill && ill.staminaMax ? ill.staminaMax : 100;
  }
  function uniqueJobCount() {
    if (!state) return 0;
    return Object.keys(state.jobsDone).filter(k => state.jobsDone[k] > 0).length;
  }
  function totalJobShifts() {
    if (!state) return 0;
    return Object.values(state.jobsDone).reduce((a, b) => a + b, 0);
  }
  function discoveredCount() {
    return state ? Object.keys(state.discovered).length : 0;
  }
  function hasItem(id) {
    return !!(state && state.inventory[id] > 0);
  }
  function hasFlag(name) { return !!(state && state.flags[name]); }
  function setFlag(name, value) {
    if (!state) return;
    state.flags[name] = value === undefined ? true : value;
  }
  function clampPlayer() {
    if (!state) return;
    state.player.x = clamp(state.player.x, 28, D.WORLD.w - 28);
    state.player.y = clamp(state.player.y, 28, D.WORLD.h - 28);
  }
  function escapeHTML(s) {
    return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function isWorldActive() {
    return !!(
      gameStarted && worldVisible && state && state.phase === "playing" &&
      !modalOpen && !dialogueOpen && !transitioning && !endingOpen && !isLoading
    );
  }
  function isTimeFlowing() { return isWorldActive(); }
  function nearestOpenJob() {
    if (!state) return null;
    let best = null;
    let bestScore = Infinity;
    Object.keys(state.knownJobs || {}).forEach(id => {
      const job = D.JOBS[id];
      if (!job) return;
      if (job.requires && !state.flags[job.requires]) return;
      const poi = JOB_POIS[id];
      if (!poi) return;
      const open = isJobOpenNow(job);
      const score = dist(state.player.x, state.player.y, poi.x, poi.y) + (open ? 0 : 9000);
      if (score < bestScore) { bestScore = score; best = poi; }
    });
    return best;
  }
  function isJobOpenNow(job) {
    if (!job) return false;
    const m = ((state.minuteOfDay % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
    return m >= job.schedule[0] && m <= job.schedule[1] - 6;
  }
  function nextJobOpening(job) {
    if (!job) return 0;
    const m = ((state.minuteOfDay % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
    if (m >= job.schedule[0] && m < job.schedule[1]) return 0;
    if (m < job.schedule[0]) return job.schedule[0] - m;
    return DAY_MINUTES - m + job.schedule[0];
  }

  // ---------------------------------------------------------
  // State
  // ---------------------------------------------------------
  function freshState() {
    return {
      version: 1,
      started: false,
      phase: "playing",
      day: 1,
      minuteOfDay: 8 * 60 + 5,
      money: 420,
      hp: 100,
      hunger: 75,
      stamina: 88,
      illness: null,
      inventory: { water: 1, bun: 1 },
      flags: {},
      jobsDone: {},
      jobDaily: {},
      knownJobs: {},
      discovered: {},
      stage: 0,
      weather: "sunny",
      rainExposure: 0,
      activeDelivery: null,
      ending: null,
      stats: {
        meals: 0,
        illnesses: 0,
        jobs: 0,
        totalEarned: 0,
        spent: 0,
        distance: 0,
        failedJobs: 0
      },
      player: { x: START_POS.x, y: START_POS.y, facing: 0.9, walkPhase: 0, moving: false },
      createdAt: Date.now(),
      lastSaveAt: 0,
      playSeconds: 0,
      settings: { music: 0.6, sfx: 0.8, muted: false, shadows: false, voice: true }
    };
  }

  function finiteNumber(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  // 跑腿单的读档迁移与防御：旧档没有 deadlineAbs（只有旧的 deadline 字段），
  // 不迁移会得到 NaN 剩余时间 → 永不超时 / 送达时 money += NaN → 之后所有商品免费。
  function migrateActiveDelivery(ad, day, minuteOfDay) {
    if (!ad || typeof ad !== "object" || !Array.isArray(ad.stops)) return null;
    const safeDay = Math.max(1, finiteNumber(day, 1));
    const safeMinute = clamp(finiteNumber(minuteOfDay, 8 * 60), 0, DAY_MINUTES - 0.1);
    const nowAbs = safeDay * DAY_MINUTES + safeMinute;
    let deadlineAbs = finiteNumber(ad.deadlineAbs, NaN);
    if (!Number.isFinite(deadlineAbs)) {
      const legacy = finiteNumber(ad.deadline, NaN);
      if (Number.isFinite(legacy)) {
        // 旧字段 deadline 存的是"当天第几分钟"的截止时刻；超过一天的值按绝对分钟处理
        deadlineAbs = legacy > DAY_MINUTES ? legacy : safeDay * DAY_MINUTES + legacy;
      } else {
        deadlineAbs = nowAbs + 220;
      }
    }
    // 旧档迁移后若已过期，给 10 分钟缓冲，避免一读档就弹"超时"并丢单
    if (!(deadlineAbs > nowAbs)) deadlineAbs = nowAbs + 10;
    const stops = [];
    ad.stops.forEach((stop, index) => {
      if (!stop || typeof stop !== "object") return;
      const x = finiteNumber(stop.x, NaN);
      const y = finiteNumber(stop.y, NaN);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      stops.push({
        x,
        y,
        label: typeof stop.label === "string" && stop.label ? stop.label : `送货点 ${index + 1}`,
        index: finiteNumber(stop.index, index + 1),
        done: !!stop.done,
        returnToStation: !!stop.returnToStation
      });
    });
    if (!stops.length) return null;
    return {
      jobId: typeof ad.jobId === "string" && ad.jobId ? ad.jobId : "delivery",
      deadlineAbs,
      stops,
      deliveries: Math.max(0, Math.floor(finiteNumber(ad.deliveries, 0))),
      startedDay: Math.max(1, Math.floor(finiteNumber(ad.startedDay, safeDay)))
    };
  }

  function hydrateState(raw) {
    const base = freshState();
    const s = raw && typeof raw === "object" ? raw : {};
    const merged = Object.assign({}, base, s);
    merged.flags = Object.assign({}, base.flags, s.flags || {});
    merged.inventory = Object.assign({}, base.inventory, s.inventory || {});
    merged.jobsDone = Object.assign({}, s.jobsDone || {});
    merged.jobDaily = Object.assign({}, s.jobDaily || {});
    merged.knownJobs = Object.assign({}, s.knownJobs || {});
    merged.discovered = Object.assign({}, s.discovered || {});
    merged.stats = Object.assign({}, base.stats, s.stats || {});
    merged.player = Object.assign({}, base.player, s.player || {});
    merged.settings = Object.assign({}, base.settings, s.settings || {});
    delete merged.player.stamina;
    delete merged.player.hp;
    delete merged.player.hunger;
    merged.day = Math.max(1, finiteNumber(merged.day, 1));
    merged.minuteOfDay = clamp(finiteNumber(merged.minuteOfDay, 8 * 60), 0, DAY_MINUTES - 0.1);
    // 数值字段统一走 finiteNumber：坏档里的 NaN/Infinity 不能渗进 money/hp（否则 HUD/结局显示 NaN、商品免费）
    merged.money = Math.max(0, finiteNumber(merged.money, 0));
    merged.hp = clamp(finiteNumber(merged.hp, 100), 1, 100);
    merged.hunger = clamp(finiteNumber(merged.hunger, 0), 0, 100);
    merged.stamina = clamp(finiteNumber(merged.stamina, 0), 0, 100);
    merged.rainExposure = Math.max(0, finiteNumber(merged.rainExposure, 0));
    merged.weather = D.WEATHERS[merged.weather] ? merged.weather : "sunny";
    merged.stage = clamp(Math.floor(finiteNumber(merged.stage, 0)), 0, 9);
    merged.phase = merged.phase === "won" || merged.phase === "lost" ? merged.phase : "playing";
    // 结局标记：胜利结局必须在档，刷新/重进才能重放结局而不是重复付钱
    merged.ending = (merged.ending && typeof merged.ending === "object" && merged.ending.success)
      ? {
        success: true,
        reason: typeof merged.ending.reason === "string" && merged.ending.reason ? merged.ending.reason : "文明路 · 小档口",
        day: Math.max(1, Math.floor(finiteNumber(merged.ending.day, merged.day))),
        at: finiteNumber(merged.ending.at, Date.now())
      }
      : null;
    merged.activeDelivery = migrateActiveDelivery(merged.activeDelivery, merged.day, merged.minuteOfDay);
    // 病症 id 白名单校验：坏档的非法 id 会让 HUD 读 D.ILLNESSES[id] 抛 TypeError
    if (merged.illness && !D.ILLNESSES[merged.illness && merged.illness.id]) merged.illness = null;
    return merged;
  }

  // ---------------------------------------------------------
  // DOM ready
  // ---------------------------------------------------------
  function init() {
    cacheDom();
    bindEvents();
    resizeCanvas();
    refreshTitleSave();
    requestAnimationFrame(loop);
  }

  function cacheDom() {
    [
      "titleScreen", "gameShell", "loadingScreen", "worldCanvas", "minimapCanvas",
      "clockDay", "clockWeather", "clockTime", "clockMoney",
      "questTag", "questTitle", "questDesc", "questProgressBar", "questProgressText",
      "discoveryCount", "districtLabel",
      "hpFill", "hpNum", "hungerFill", "hungerNum", "staminaFill", "staminaNum",
      "statusChips", "criticalVignette", "interactionHint", "interactText",
      "deliveryHud", "deliveryTime", "deliveryTarget", "walkHud", "walkRemaining",
      "questTravel",
      "screenEdgeHint", "toastStack", "modalLayer", "modalContent",
      "dialogueLayer", "dialoguePortrait", "dialogueName", "dialogueRole", "dialogueText", "dialogueOptions",
      "btnDialogueClose", "transition", "endingScreen", "endingArt", "endingKicker", "endingTitle",
      "endingText", "endingStats", "endingSeal", "btnQuestOpen", "btnMapOpen", "btnStart", "btnContinue",
      "saveMeta", "btnTitleGuide", "touchControls", "joystick", "joystickKnob", "btnTouchInteract",
      "btnEndingRestart", "btnEndingTitle", "cinematicBars",
      "view3dCanvas", "fpsCrosshair", "fpsHint", "interiorExit", "btnTouchJump", "btnTouchCrouch",
      "hudLocChip", "hudLocName", "hudLocDistrict"
    ].forEach(id => { dom[id] = $(id); });
    dom.ctx = dom.worldCanvas.getContext("2d");
    dom.rainLayer = $("rainCanvasLayer");
    dom.questPanel = $("questPanel");
    dom.statusCard = $("statusCard");
    dom.canvasMini = dom.minimapCanvas.getContext("2d");
    dom.controlHint = document.querySelector(".control-hint");
    dom.dialogueScrim = document.querySelector(".dialogue-scrim");
    dom.modalScrim = document.querySelector(".modal-scrim");
    dom.transitionKicker = $("transitionKicker");
    dom.transitionTitle = $("transitionTitle");
    dom.transitionText = $("transitionText");
    dom.introButton = null;
  }

  function bindEvents() {
    dom.btnStart.addEventListener("click", requestNewRun);
    dom.btnContinue.addEventListener("click", continueRun);
    if (dom.btnTitleGuide) dom.btnTitleGuide.addEventListener("click", () => openHelpModal());
    dom.btnQuestOpen.addEventListener("click", () => openJournal("quest"));
    dom.questPanel.addEventListener("click", (e) => {
      if (!state || e.target.closest("button")) return;
      openJournal("quest");
    });
    dom.btnMapOpen.addEventListener("click", () => openJournal("map"));
    const mapExpand = $("minimapExpand");
    if (mapExpand) {
      mapExpand.addEventListener("click", (e) => {
        e.stopPropagation();
        setMinimapExpanded(!minimapExpanded);
      });
    }
    dom.minimapCanvas.addEventListener("click", () => openJournal("map"));
    dom.minimapCanvas.style.cursor = "pointer";
    document.querySelectorAll(".tool-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const tool = btn.dataset.tool;
        if (tool === "journal") openJournal("quest");
        else if (tool === "bag") openBag();
        else if (tool === "help") openHelpModal();
        else if (tool === "menu") openMenuModal();
      });
    });
    dom.interactionHint.addEventListener("click", interactNearest);
    dom.btnTouchInteract.addEventListener("click", interactNearest);
    if (dom.btnTouchJump) {
      dom.btnTouchJump.addEventListener("pointerdown", (e) => { e.preventDefault(); tryJump(); });
    }
    if (dom.btnTouchCrouch) {
      dom.btnTouchCrouch.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        crouchToggle = !crouchToggle;
        syncCrouchBtn();
      });
    }
    dom.btnDialogueClose.addEventListener("click", () => endDialogue());
    dom.modalScrim.addEventListener("click", () => { if (modalDismissible) closeModal(); });
    dom.dialogueText.addEventListener("click", () => {
      if (!typeDone) finishTyping();
    });
    dom.window = window;

    window.addEventListener("resize", onResize);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", () => { keys.clear(); stopTouchJoystick(); runHeld = false; crouchHeld = false; syncCrouchBtn(); });
    document.addEventListener("visibilitychange", () => {
      lastFrame = performance.now();
      keys.clear();
      runHeld = false;
      crouchHeld = false;
      syncCrouchBtn();
      if (window.Audio3D) Audio3D.setPaused(document.hidden);
    });
    dom.worldCanvas.addEventListener("wheel", onWheel, { passive: false });
    dom.worldCanvas.addEventListener("pointerdown", onPointerDown);
    dom.worldCanvas.addEventListener("pointerup", onPointerUp);
    dom.worldCanvas.addEventListener("pointermove", onPointerMove);
    dom.worldCanvas.addEventListener("pointercancel", () => { clickStart = null; lookDrag = null; });
    dom.worldCanvas.addEventListener("contextmenu", e => e.preventDefault());
    document.addEventListener("pointerlockchange", onPointerLockChange);
    document.addEventListener("pointerlockerror", () => {
      // 环境不支持指针锁定时静默回退：按住画面拖动同样可以环顾
      console.warn("[FPS] 指针锁定不可用，使用拖动环顾回退。");
    });
    document.addEventListener("mousemove", onMouseLook);
    window.addEventListener("blur", () => { lookDrag = null; runHeld = false; });
    if (window.Interior3D && dom.view3dCanvas) {
      try { Interior3D.init(dom.view3dCanvas); } catch (err) { console.error("室内渲染器初始化失败，回退旧箱庭。", err); }
    }
    if (dom.interiorExit) dom.interiorExit.addEventListener("click", () => leaveInterior());
    bindJoystick();

    dom.btnEndingRestart.addEventListener("click", () => {
      dom.endingScreen.classList.add("is-hidden");
      endingOpen = false;
      beginNewGame();
    });
    dom.btnEndingTitle.addEventListener("click", () => {
      dom.endingScreen.classList.add("is-hidden");
      endingOpen = false;
      showTitle();
    });

    // A single delegated close button handler for generated modals.
    dom.modalContent.addEventListener("click", (e) => {
      const close = e.target.closest("[data-close]");
      if (close) closeModal();
    });
  }

  function onResize() {
    resizeCanvas();
    if (!gameStarted) return;
    updateCamera(0.016, true);
    if (modalOpen) {
      const largeMap = $("journalMapCanvas");
      if (largeMap && largeMap.offsetParent) renderJournalMap(largeMap);
    }
  }

  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    dom.worldCanvas.width = Math.round(w * dpr);
    dom.worldCanvas.height = Math.round(h * dpr);
    dom.worldCanvas.style.width = w + "px";
    dom.worldCanvas.style.height = h + "px";
    dom.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    dom.ctx.imageSmoothingEnabled = true;
    dom.ctx.imageSmoothingQuality = "high";
    if (window.View3D && View3D.isReady()) View3D.resize(w, h);
    if (window.Interior3D && Interior3D.isReady()) Interior3D.resize(w, h);
    initRainDrops();
  }

  // ---------------------------------------------------------
  // First-person helpers (3D main world)
  // ---------------------------------------------------------
  function fpActive() {
    return !!(window.View3D && View3D.isReady());
  }

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function syncYawFromFacing() {
    if (!state) return;
    viewYaw = (state.player.facing || 0) + Math.PI / 2;
    viewPitch = 0;
  }

  // 开局视线：在存档朝向附近选一个看得最远的方向，避免面壁。
  function pickOpenViewYaw() {
    if (!state) return;
    const p = state.player;
    const base = (p.facing || 0) + Math.PI / 2;
    let best = base;
    let bestScore = -1;
    for (let k = -6; k <= 6; k++) {
      const yaw = base + k * 0.26;
      const fx = Math.sin(yaw);
      const fy = -Math.cos(yaw);
      let open = 0;
      for (let s = 6; s <= 150; s += 6) {
        if (!M.isWalkable(p.x + fx * s, p.y + fy * s, 1)) break;
        open = s;
      }
      const score = open - Math.abs(k) * 3;
      if (score > bestScore) { bestScore = score; best = yaw; }
    }
    viewYaw = best;
    viewPitch = 0;
    p.facing = viewYaw - Math.PI / 2;
  }

  function applyLook(dx, dy) {
    viewYaw += dx * 0.0024;
    viewPitch = clamp(viewPitch - dy * 0.0024, -VIEW_PITCH_LIMIT, VIEW_PITCH_LIMIT);
    if (state) state.player.facing = viewYaw - Math.PI / 2;
  }

  function releasePointerLock() {
    lookDrag = null;
    if (document.pointerLockElement && document.exitPointerLock) {
      try { document.exitPointerLock(); } catch (err) { /* noop */ }
    }
  }

  function requestLock() {
    const el = dom.worldCanvas;
    if (!el || !el.requestPointerLock) return;
    try {
      const p = el.requestPointerLock();
      if (p && typeof p.catch === "function") p.catch(() => { /* 用户可再次点击 */ });
    } catch (err) { /* noop */ }
  }

  function onPointerLockChange() {
    const locked = document.pointerLockElement === dom.worldCanvas;
    if (viewLocked && !locked) lastUnlockAt = performance.now();
    viewLocked = locked;
    if (locked) fpsEverLocked = true;
    if (dom.gameShell) dom.gameShell.classList.toggle("fps-locked", locked);
    if (!locked) lookDrag = null;
    updateFpsUi();
  }

  function onMouseLook(e) {
    if (!viewLocked || !fpActive() || !isWorldActive()) return;
    applyLook(e.movementX || 0, e.movementY || 0);
  }

  function ensureView3D() {
    if (view3dAttempted) return fpActive();
    view3dAttempted = true;
    if (!window.View3D || !dom.view3dCanvas) return false;
    try {
      if (!View3D.init(dom.view3dCanvas)) return false;
      View3D.resize(window.innerWidth, window.innerHeight);
      if (!View3D.build()) return false;
      return true;
    } catch (err) {
      console.error("3D 视图初始化失败，回退 2D 俯视。", err);
      return false;
    }
  }

  function updateFpsUi() {
    if (!dom.fpsCrosshair || !dom.fpsHint) return;
    const active = fpActive() && gameStarted && worldVisible && !endingOpen;
    const overlayOpen = modalOpen || dialogueOpen || transitioning;
    const hintBusy = dom.interactionHint && !dom.interactionHint.classList.contains("is-hidden");
    if (dom.controlHint) dom.controlHint.classList.toggle("is-hidden", interiorMode);
    dom.fpsCrosshair.classList.toggle("is-hidden", !(active && !overlayOpen));
    if (!active || overlayOpen || hintBusy) {
      dom.fpsHint.classList.add("is-hidden");
      return;
    }
    if (interiorMode) {
      dom.fpsHint.textContent = isTouchDevice
        ? "拖动环顾 · 摇杆走动 · 跳/蹲按钮 · 对准柜台按互动 · 右上离开"
        : "WASD 走动 · 空格跳 · C 蹲 · 对准柜台/床按 E · Esc 离开";
      dom.fpsHint.classList.remove("is-hidden");
      return;
    }
    if (isTouchDevice) {
      dom.fpsHint.textContent = "拖动环顾 · 左摇杆移动（推满奔跑） · 右下互动/跳/蹲";
      dom.fpsHint.classList.remove("is-hidden");
    } else if (viewLocked) {
      dom.fpsHint.classList.add("is-hidden");
    } else {
      dom.fpsHint.textContent = fpsEverLocked
        ? "点击画面继续环顾 · WASD 移动 · Shift 奔跑 · 空格跳 · C 蹲 · E 互动"
        : "点击画面锁定鼠标 · WASD 移动 · Shift 奔跑 · 空格跳 · C 蹲 · E 互动";
      dom.fpsHint.classList.remove("is-hidden");
    }
  }

  // ---------------------------------------------------------
  // 3D 室内：进入 / 退出 / 移动 / 互动
  // ---------------------------------------------------------
  function interiorAvailable() {
    return fpActive() && window.Interior3D && Interior3D.isReady();
  }

  function enterInterior(poi) {
    if (!interiorAvailable() || !poi || interiorMode) return false;
    const info = Interior3D.enter(poi);
    if (!info) return false;
    interiorMode = true;
    interiorPoi = poi;
    interiorReturn = { x: state.player.x, y: state.player.y, yaw: viewYaw };
    interiorPos = { x: info.spawn.x, y: info.spawn.y };
    interiorWalkPhase = 0;
    viewYaw = 0; // 进门朝屋内（-Z）；门在 +Z 身后
    viewPitch = 0;
    jumpY = 0; jumpVy = 0; airborne = false;
    crouchToggle = false; crouchHeld = false; syncCrouchBtn();
    cancelWalk();
    movePath = [];
    if (fpActive()) View3D.setRoute([]);
    Interior3D.resize(window.innerWidth, window.innerHeight);
    if (dom.interiorExit) dom.interiorExit.classList.remove("is-hidden");
    if (window.Audio3D) { Audio3D.play("open"); Audio3D.setScene({ interior: true }); }
    updateFpsUi();
    updateHUD(true);
    showToast(poi.name, "走进去看看。对准柜台或床按 E。", "info", 2600);
    return true;
  }

  function leaveInterior() {
    if (!interiorMode) return;
    if (window.Interior3D) Interior3D.leave();
    interiorMode = false;
    interiorHotspot = null;
    if (interiorReturn && state) {
      // 回到门口，并确保不被卡住
      const spot = M.findNearestWalkable(interiorReturn.x, interiorReturn.y, 60);
      if (spot) { state.player.x = spot.x; state.player.y = spot.y; }
      else { state.player.x = interiorReturn.x; state.player.y = interiorReturn.y; }
      viewYaw = interiorReturn.yaw;
      state.player.facing = viewYaw - Math.PI / 2;
    }
    interiorReturn = null;
    interiorPoi = null;
    viewPitch = 0;
    if (dom.interiorExit) dom.interiorExit.classList.add("is-hidden");
    if (window.Audio3D) { Audio3D.play("close"); Audio3D.setScene({ interior: false }); }
    snapCamera();
    updateFpsUi();
    updateHUD(true);
  }

  function updateInteriorMovement(dt) {
    if (!interiorMode || !window.Interior3D) return;
    let ix = 0;
    let iy = 0;
    if (keys.has("w") || keys.has("arrowup")) iy -= 1;
    if (keys.has("s") || keys.has("arrowdown")) iy += 1;
    if (keys.has("a") || keys.has("arrowleft")) ix -= 1;
    if (keys.has("d") || keys.has("arrowright")) ix += 1;
    if (touchVector.x || touchVector.y) {
      ix = touchVector.x;
      iy = touchVector.y;
    }
    const mag = Math.hypot(ix, iy);
    const p = state.player;
    if (mag > 0.08) {
      ix /= mag;
      iy /= mag;
      const forward = -iy;
      const strafe = ix;
      const fx = Math.sin(viewYaw), fy = -Math.cos(viewYaw);
      const rx = Math.cos(viewYaw), ry = Math.sin(viewYaw);
      const spd = WALK_SPEED * (isCrouching() ? CROUCH_SPEED_MUL : 1);
      const dx = (fx * forward + rx * strafe) * spd * dt;
      const dy = (fy * forward + ry * strafe) * spd * dt;
      const moved = Interior3D.tryMove(interiorPos, dx, dy);
      p.moving = moved;
      if (moved) {
        interiorWalkPhase += dt * 4.5;
        p.walkPhase = interiorWalkPhase;
        if (window.Audio3D) Audio3D.play("step", false);
        state.stats.distance += WALK_SPEED * dt;
      }
      // 走出门自动回到街面
      if (Interior3D.isInside() && interiorPos.y > Interior3D.roomDepth / 2 + 0.6) {
        leaveInterior();
        return;
      }
    } else {
      p.moving = false;
    }
    p.facing = viewYaw - Math.PI / 2;
    // 准星热点
    const h = Interior3D.hotspotAt(interiorPos, viewYaw);
    if ((h && h.id) !== (interiorHotspot && interiorHotspot.id)) {
      interiorHotspot = h;
      updateInteriorHint();
    }
  }

  function updateInteriorHint() {
    if (!dom.interactionHint) return;
    if (!interiorMode || !interiorHotspot || modalOpen || dialogueOpen) {
      dom.interactionHint.classList.add("is-hidden");
      updateFpsUi();
      return;
    }
    dom.interactText.textContent = interiorHotspot.action === "exit" ? "出门回到街面" : `${interiorHotspot.label} · E 互动`;
    dom.interactionHint.classList.remove("is-hidden");
    updateFpsUi();
  }

  function interactInterior() {
    if (!interiorMode) return;
    const h = interiorHotspot || (window.Interior3D ? Interior3D.hotspotAt(interiorPos, viewYaw) : null);
    if (!h) {
      showToast("没什么可互动的", "走近柜台、床或门口试试。", "info", 2200);
      return;
    }
    const poi = interiorPoi;
    if (h.action === "exit") { leaveInterior(); return; }
    if (h.action === "shop" && poi && poi.shopId) { openShop(poi.shopId); return; }
    if (h.action === "sleep") { openHomeRest(); return; }
    if (h.action === "clinic" && poi && poi.shopId) { openShop(poi.shopId); return; }
    if (h.action === "job" && poi) { handleJobPoi(poi); return; }
    if (h.action === "charity") { openCharity(); return; }
    if (h.action === "final") { openFinalStall(); return; }
    if (h.action === "metro_ticket") { openMetroTicket(); return; }
    if (h.action === "metro_gate_in") { metroGateIn(); return; }
    if (h.action === "metro_gate_out") { metroGateOut(); return; }
    if (h.action === "metro_board") { metroBoard(); return; }
  }

  // ---------------------------------------------------------
  // 地铁完整流程：买票 → 进站 → 候车乘车 → 下车 → 出站
  // ---------------------------------------------------------
  let metroTicket = null; // { destId, fare, minutes }
  function enterMetroStation(poi) {
    const info = Interior3D.enterMetro(poi);
    if (!info) return false;
    interiorMode = true;
    interiorPoi = poi;
    interiorReturn = { x: state.player.x, y: state.player.y, yaw: viewYaw };
    interiorPos = { x: info.spawn.x, y: info.spawn.y };
    interiorWalkPhase = 0;
    viewYaw = 0; viewPitch = 0;
    metroTicket = null;
    Interior3D.setMetroState({ ticket: false, entered: false, boarded: false, arrived: false });
    cancelWalk(); movePath = [];
    if (fpActive()) View3D.setRoute([]);
    Interior3D.resize(window.innerWidth, window.innerHeight);
    if (dom.interiorExit) dom.interiorExit.classList.remove("is-hidden");
    if (window.Audio3D) { Audio3D.play("open"); Audio3D.setScene({ interior: true }); }
    updateFpsUi(); updateHUD(true);
    showToast(poi.short + " 站", "先到售票机买票，再过闸进站。", "info", 3000);
    return true;
  }

  function openMetroTicket() {
    const poi = interiorPoi;
    const stop = poi ? TRANSIT_STOP_BY_ID[poi.transitStopId] : null;
    if (!stop) return;
    const routes = computeTransitRoutes("metro", stop.id);
    const mode = D.TRANSIT_MODES.metro;
    const open = transitModeOpen(mode);
    const cards = routes.map(r => {
      const aff = state.money >= r.fare;
      const dis = !open || !aff;
      return `<button class="transit-dest ${dis ? "is-disabled" : ""}" data-mdest="${r.stop.id}" ${dis ? "disabled" : ""}>
        <span class="transit-dest-main"><span class="transit-dest-name">${escapeHTML(r.stop.name)}</span>
        <span class="transit-dest-lines">${r.lines.map(l => lineBadgeHtml(l)).join(" → ") || "接驳"}</span></span>
        <span class="transit-dest-meta"><b>${r.minutes} 分钟</b><small>¥${r.fare}</small></span><span class="transit-go">›</span></button>`;
    }).join("");
    openModal(`
      <div class="modal-sheet transit-sheet">
        ${modalHead("地铁 · 售票机", stop.name + " 站", open ? "选择目的站购票" : "已收车 " + mode.openLabel)}
        <div class="modal-body">
          <div class="transit-service-head"><span class="transit-wallet">现金 <b>${money(state.money)}</b></span></div>
          <div class="transit-grid">${cards || '<div class="transit-empty">暂无班次</div>'}</div>
          <div class="modal-actions"><button class="btn btn-ghost" data-close>不买</button></div>
        </div>
      </div>`, {
      className: "transit-modal",
      onMount: (root) => {
        root.querySelectorAll("[data-mdest]").forEach(btn => {
          btn.addEventListener("click", () => {
            if (btn.disabled) return;
            const r = routes.find(x => x.stop.id === btn.dataset.mdest);
            if (!r) return;
            if (state.money < r.fare) { showToast("钱不够", "先赚一点再买票。", "info"); return; }
            state.money -= r.fare; state.stats.spent += r.fare;
            metroTicket = { destId: r.stop.id, fare: r.fare, minutes: r.minutes };
            Interior3D.setMetroState({ ticket: true });
            if (window.Audio3D) Audio3D.play("coin");
            saveGame(true); updateHUD(true);
            closeModal(true);
            showToast("已购票", "到 " + r.stop.name + " · ¥" + r.fare + "。去过闸进站。", "success", 3000);
          });
        });
      }
    });
  }

  function metroGateIn() {
    const ms = Interior3D.getMetroState();
    if (ms.entered) { showToast("已进站", "到站台候车。", "info", 2000); return; }
    if (!ms.ticket) { showToast("请先买票", "到售票机购票后再过闸。", "info", 2600); return; }
    Interior3D.setMetroState({ entered: true });
    if (window.Audio3D) Audio3D.play("metroBeep");
    showToast("闸机开启", "进站成功，到站台候车。", "success", 2400);
  }

  function metroGateOut() {
    const ms = Interior3D.getMetroState();
    if (!ms.arrived) { showToast("还没到站", "先乘车到目的站。", "info", 2200); return; }
    const dest = TRANSIT_STOP_BY_ID[metroTicket ? metroTicket.destId : (interiorPoi && interiorPoi.transitStopId)];
    leaveInterior();
    if (dest && state) {
      const exit = M.findNearestReachable(dest.x, dest.y, 100) || M.findNearestWalkable(dest.x, dest.y, 80) || { x: dest.x, y: dest.y };
      // 沿出口朝向偏移，避免落在闸机/站体碰撞内
      const fx = Math.sin(viewYaw), fy = -Math.cos(viewYaw);
      let px = exit.x + fx * 4, py = exit.y + fy * 4;
      if (!M.isWalkable(px, py, 0.8)) { const alt = M.findNearestWalkable(exit.x, exit.y, 60); if (alt) { px = alt.x; py = alt.y; } }
      state.player.x = px; state.player.y = py;
      syncYawFromFacing(); cancelWalk(); updateCamera(0.016, true);
      if (window.Audio3D) Audio3D.play("busDing");
      showToast("出站 · " + dest.name, "已出闸，按 1.5 m/s 步行前往目的地。", "info", 4000);
      saveGame(true);
    }
    metroTicket = null;
  }

  function metroBoard() {
    const ms = Interior3D.getMetroState();
    if (!ms.entered) { showToast("请先过闸进站", "买票后过闸才能到站台。", "info", 2600); return; }
    if (ms.boarded) { showToast("已在车上", "等待到站。", "info", 2000); return; }
    if (!metroTicket) { showToast("没有车票", "先买票。", "info", 2200); return; }
    Interior3D.setMetroState({ boarded: true });
    const dest = TRANSIT_STOP_BY_ID[metroTicket.destId];
    const mins = metroTicket.minutes;
    const fromName = interiorPoi ? interiorPoi.short : "";
    closeModal(true);
    timeSkip({
      kicker: "地铁 · 乘车",
      title: fromName + " → " + (dest ? dest.name : ""),
      text: "列车进站，屏蔽门打开。你上车找了个位置。车程约 " + mins + " 分钟。",
      minutes: mins,
      before: () => { if (window.Audio3D) Audio3D.play("metroBeep"); },
      after: () => {
        Interior3D.setMetroState({ arrived: true });
        // 下车：穿过屏蔽门回到站厅，置于出站闸机旁
        interiorPos.x = 1.5; interiorPos.y = 5.5;
        viewYaw = 0;
        if (window.Audio3D) Audio3D.play("busDing");
      },
      onDone: () => {
        showToast("到站 · " + (dest ? dest.name : ""), "下车后到出站闸机出闸。", "info", 3600);
      }
    });
  }

  // ---------------------------------------------------------
  // New run / save / title
  // ---------------------------------------------------------
  function requestNewRun() {
    if (isLoading) return;
    let save = readSave();
    if (save && !titleConfirmOpen) {
      titleConfirmOpen = true;
      openModal(
        `<div class="modal-sheet menu-panel" style="max-width:480px;margin:auto;">
          ${modalHead("旧日手账", "上次的人生还在", "你要从第一页重新写起，还是接着过下去？", true)}
          <div class="modal-body">
            <div class="menu-save-state">${escapeHTML(saveMetaText(save))}<br>重新开始会盖掉这份存档。</div>
            <div class="modal-actions">
              <button class="btn" id="newCancel">先不开始</button>
              <button class="btn btn-ghost" id="newContinue">继续上次</button>
              <button class="btn btn-primary" id="newConfirm">翻到第一页</button>
            </div>
          </div>
        </div>`,
        {
          onMount: (root) => {
            root.querySelector("#newCancel").addEventListener("click", () => { titleConfirmOpen = false; closeModal(); });
            root.querySelector("#newContinue").addEventListener("click", () => { titleConfirmOpen = false; closeModal(); continueRun(); });
            root.querySelector("#newConfirm").addEventListener("click", () => { titleConfirmOpen = false; closeModal(); beginNewGame(); });
          },
          onClose: () => { titleConfirmOpen = false; }
        }
      );
      return;
    }
    beginNewGame();
  }

  function beginNewGame() {
    if (isLoading) return;
    state = freshState();
    beginGameSession(true);
  }

  function continueRun() {
    if (isLoading) return;
    const save = readSave();
    if (!save) {
      showToast("找不到上次的存档", "info");
      return;
    }
    state = hydrateState(save);
    beginGameSession(false);
  }

  function beginGameSession(isNew) {
    if (window.Audio3D) {
      Audio3D.unlock();
      const st = state.settings || {};
      Audio3D.setVolumes(st.music, st.sfx, !!st.muted);
      Audio3D.setVoiceEnabled(st.voice !== false);
    }
    isLoading = true;
    worldVisible = true;
    gameStarted = true;
    endingOpen = false;
    modalOpen = false;
    dialogueOpen = false;
    transitioning = false;
    movePath = [];
    pendingPoiId = null;
    keys.clear();
    dom.modalLayer.classList.add("is-hidden");
    dom.dialogueLayer.classList.add("is-hidden");
    dom.endingScreen.classList.add("is-hidden");
    dom.titleScreen.classList.add("is-hidden");
    dom.gameShell.classList.remove("is-hidden");
    dom.loadingScreen.classList.remove("is-hidden");
    if (dom.toastStack) dom.toastStack.innerHTML = "";
    const loadingText = dom.loadingScreen.querySelector("p");
    if (loadingText) loadingText.textContent = "正在铺开羊城地图…";
    setTimeout(() => {
      try {
        M.build();
      } catch (err) {
        console.error("Map build failed", err);
      }
      prepareWorldPositions();
      M.ensurePoiAccess();
      resizeCanvas();
      ensureView3D();
      if (fpActive() && state.settings) View3D.setShadows(!!state.settings.shadows);
      if (window.Crowd3D) Crowd3D.setCenter(state.player.x, state.player.y);
      if (fpActive()) pickOpenViewYaw(); else syncYawFromFacing();
      if (fpActive()) View3D.setRoute([]);
      updateFpsUi();
      cam.x = state.player.x;
      cam.y = state.player.y;
      cam.zoom = chooseDefaultZoom();
      cam.targetZoom = cam.zoom;
      updateCamera(0.016, true);
      isLoading = false;
      dom.loadingScreen.classList.add("is-hidden");
      lastFrame = performance.now();
      eventTimer = 85 + Math.random() * 40;
      lastHudSignature = "";
      lastChips = "";
      updateHUD(true);
      drawScene(performance.now());
      if (isNew) {
        openIntro();
      } else if ((state.ending && state.ending.success) || state.flags.stallRented) {
        gameActiveRefresh();
        // 存档里已经是"租下档口"的胜利结局：刷新/重进直接重放结局，
        // 不再回到街面，也不会再要求付一次 ¥2500。
        const reason = (state.ending && state.ending.reason) || "文明路 · 小档口";
        state.phase = "playing";
        window.setTimeout(() => {
          if (state && !endingOpen) endGame(true, reason);
        }, 120);
      } else {
        gameActiveRefresh();
        const savedDelivery = state.activeDelivery ? " · 注意手上的跑腿单" : "";
        showToast(`第 ${state.day} 天，继续生活`, `${D.WEATHERS[state.weather].name} · ${timeString(state.minuteOfDay)}${savedDelivery}`, "info");
        setFlag("returnedToGame", true);
        saveGame(true);
      }
    }, 80);
  }

  function gameActiveRefresh() {
    lastFrame = performance.now();
    keys.clear();
    cancelWalk();
    updateCamera(0.016, true);
  }

  function prepareWorldPositions() {
    if (!state) return;
    const p = state.player;
    if (!M.isWalkable(p.x, p.y)) {
      const safe = M.findNearestWalkable(p.x, p.y, 180);
      if (safe) {
        p.x = safe.x;
        p.y = safe.y;
      }
    }
    if (M.markReachable(p.x, p.y) === 0) {
      const safe = M.findNearestWalkable(p.x, p.y, 220);
      if (safe) {
        p.x = safe.x;
        p.y = safe.y;
        M.markReachable(p.x, p.y);
      }
    }
    // Move interaction markers into the walkable component connected to the
    // player. The illustrated landmark stays put; the marker becomes the door.
    D.POIS.forEach(poi => {
      if (poi.kind === "transit") return;
      const safe = M.findNearestReachable(poi.x, poi.y, 130);
      if (safe && Math.hypot(safe.x - poi.x, safe.y - poi.y) <= 52) {
        poi.x = safe.x;
        poi.y = safe.y;
      }
    });
    if (state.activeDelivery && Array.isArray(state.activeDelivery.stops)) {
      state.activeDelivery.stops.forEach(stop => {
        const safe = M.findNearestReachable(stop.x, stop.y, 90);
        if (safe) { stop.x = safe.x; stop.y = safe.y; }
      });
    }
    // Transit stops sit on painted roads. If one is cut off, move its marker
    // to the nearest reachable road point as well.
    D.POIS.forEach(poi => {
      if (poi.kind !== "transit") return;
      // Keep station markers aligned with the printed transit lines whenever
      // the stop itself is already accessible.
      if (M.isWalkable(poi.x, poi.y)) return;
      const safe = M.findNearestReachable(poi.x, poi.y, 90);
      if (safe && Math.hypot(safe.x - poi.x, safe.y - poi.y) > 0.5) {
        poi.x = safe.x;
        poi.y = safe.y;
      }
    });
  }

  function chooseDefaultZoom() {
    // Enlarge the map itself, rather than turning the player into a dot.
    if (window.innerWidth < 760) return 2.4;
    if (window.innerWidth < 1150) return 2.7;
    return 3.0;
  }

  function screenUiScale() {
    return UI_REFERENCE_ZOOM / (cam.zoom || UI_REFERENCE_ZOOM);
  }

  function setMinimapExpanded(expanded) {
    minimapExpanded = !!expanded;
    const panel = $("minimapPanel");
    const hud = document.querySelector(".hud-top-right");
    const button = $("minimapExpand");
    if (panel) panel.classList.toggle("is-expanded", minimapExpanded);
    if (hud) hud.classList.toggle("is-expanded", minimapExpanded);
    if (button) {
      button.textContent = minimapExpanded ? "×" : "+";
      button.title = minimapExpanded ? "收起地图" : "放大地图";
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-expanded", minimapExpanded ? "true" : "false");
    }
  }

  // The player is a reading-first avatar on the city map. Interiors use the
  // room-scale dioramas below, so this marker stays legible at every zoom.
  function playerScreenHeight() {
    return window.innerWidth < 760 ? 30 : 38;
  }

  function playerBodyScale() {
    return playerScreenHeight() / (PLAYER_SPRITE_HEIGHT * cam.zoom);
  }

  function saveMetaText(save) {
    if (!save) return "";
    const day = save.day || 1;
    const cash = save.money || 0;
    return `第 ${day} 天 · ${money(cash)} · ${save.stats ? (save.stats.jobs || 0) : 0} 次出工`;
  }

  function readSave() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || !data.day) return null;
      return data;
    } catch (err) {
      return null;
    }
  }

  function saveGame(silent) {
    if (!state || !gameStarted || endingOpen) return;
    try {
      state.lastSaveAt = Date.now();
      localStorage.setItem(SAVE_KEY, JSON.stringify(state));
      if (!silent) {
        showToast("进度已写入城市手账", `第 ${state.day} 天 · ${timeString(state.minuteOfDay)}`, "info");
        if (modalOpen && $("menuSaveState")) {
          $("menuSaveState").innerHTML = `<b>刚刚已保存</b><br>${timeString(state.minuteOfDay)} · ${money(state.money)}`;
        }
      }
      refreshTitleSave();
    } catch (err) {
      if (!silent) showToast("保存失败", "浏览器可能禁用了本地存储。", "danger");
    }
  }

  function refreshTitleSave() {
    const save = readSave();
    if (save) {
      dom.btnContinue.classList.remove("is-hidden");
      const meta = saveMetaText(save);
      dom.saveMeta.textContent = meta;
      dom.btnStart.innerHTML = `<span>重新开始</span><svg><use href="#i-arrow"/></svg>`;
    } else {
      dom.btnContinue.classList.add("is-hidden");
      dom.saveMeta.textContent = "";
      dom.btnStart.innerHTML = `<span>开始谋生</span><svg><use href="#i-arrow"/></svg>`;
    }
  }

  function showTitle() {
    gameStarted = false;
    worldVisible = false;
    endingOpen = false;
    isLoading = false;
    keys.clear();
    movePath = [];
    if (interiorMode) leaveInterior();
    releasePointerLock();
    updateFpsUi();
    closeModal(true);
    endDialogue(true);
    dom.endingScreen.classList.add("is-hidden");
    dom.gameShell.classList.add("is-hidden");
    dom.titleScreen.classList.remove("is-hidden");
    dom.loadingScreen.classList.add("is-hidden");
    dom.transition.classList.remove("active");
    if (dom.toastStack) dom.toastStack.innerHTML = "";
    refreshTitleSave();
  }

  // ---------------------------------------------------------
  // Main loop
  // ---------------------------------------------------------
  function loop(now) {
    requestAnimationFrame(loop);
    const rawDt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    if (!gameStarted || !worldVisible) {
      lastFrame = now;
      return;
    }
    M.updateAmbient(rawDt);
    if (isWorldActive()) {
      updateGame(rawDt);
    }
    updateCamera(rawDt);
    drawScene(now);
    uiAccumulator += rawDt;
    if (uiAccumulator >= 0.1) {
      uiAccumulator = 0;
      updateHUD();
    }
    saveAccumulator += rawDt;
    if (saveAccumulator >= 22) {
      saveAccumulator = 0;
      if (isWorldActive() && state) saveGame(true);
    }
    lastFrameDt = rawDt;
  }

  function updateGame(dt) {
    if (!state || state.phase !== "playing") return;
    state.playSeconds += dt;
    advanceGameTime(dt * TIME_SCALE);
    if (!state || state.phase !== "playing") return;

    updateMovement(dt);
    state.stamina = clamp(state.stamina, 0, maxStamina());
    updateProximity();
    updateRainExposure(dt);
    updateRandomEvents(dt);
    storyCheckAccumulator += dt;
    if (storyCheckAccumulator > 1.0) {
      storyCheckAccumulator = 0;
      checkStoryProgress();
      checkFailure();
    }
    if (state && state.activeDelivery) {
      updateDelivery();
    }
    updateDust(dt);
  }

  function advanceGameTime(mins, opts) {
    if (!state || state.phase !== "playing" || mins <= 0) return;
    opts = opts || {};
    let remaining = mins;
    let guard = 0;
    while (remaining > 0.0001 && guard++ < 200) {
      const toMidnight = DAY_MINUTES - state.minuteOfDay;
      const step = Math.min(remaining, Math.max(0, toMidnight));
      applyPassiveTime(step, opts);
      state.minuteOfDay += step;
      remaining -= step;
      if (state.minuteOfDay >= DAY_MINUTES - 0.0001) {
        state.minuteOfDay = 0;
        state.day += 1;
        onNewDay();
      }
      if (!state || state.phase !== "playing") break;
      if (step <= 0.0001) {
        state.minuteOfDay = 0;
        state.day += 1;
        onNewDay();
      }
    }
  }

  // 被动时间结算：大段时长（睡觉/上工/等开门/乘车）不能当成一个瞬间结算。
  // 统一拆成 ≤10 分钟的子步逐段结算饥饿/疾病/回血；每个子步内再按"饱食归零时刻"
  // 精确分段——归零前不计饿伤，归零后只对剩余时长计 5.2/h，避免一次大步长直接秒杀。
  const PASSIVE_STEP_MINUTES = 10;
  function applyPassiveTime(mins, opts) {
    if (!state || state.phase !== "playing" || mins <= 0) return;
    opts = opts || {};
    let remaining = mins;
    let guard = 0;
    // advanceGameTime 已按午夜切段，正常最多几十个子步；guard 仅防御坏参数
    while (remaining > 0.0001 && state && state.phase === "playing" && guard++ < 1000) {
      const step = Math.min(remaining, PASSIVE_STEP_MINUTES);
      applyPassiveStep(step, opts);
      remaining -= step;
    }
    // 整段结算完再判定生死：先把这段时间的伤害/回血算完整（落地血量可复算），
    // 再由规则判定是否 <=20 倒下；避免大段时长在子步中间就截断数值。
    if (state && state.phase === "playing" && state.hp <= FAIL_THRESHOLD) {
      endGame(false, "生命耗尽");
    }
  }

  function applyPassiveStep(mins, opts) {
    if (!state || mins <= 0) return;
    opts = opts || {};
    const ill = illnessData();
    let hungerRate = 5.4;
    if (ill && ill.hungerRate) hungerRate *= ill.hungerRate;
    if (opts.sleeping) hungerRate *= 0.42;
    const beforeHunger = state.hunger;
    // 本子步内处于"饱食已归零"状态的分钟数
    let starveMinutes = 0;
    if (beforeHunger > 0 && hungerRate > 0) {
      const minutesToZero = (beforeHunger / hungerRate) * 60;
      starveMinutes = Math.max(0, mins - minutesToZero);
    } else if (beforeHunger <= 0) {
      starveMinutes = mins;
    }
    state.hunger = clamp(state.hunger - hungerRate * (mins / 60), 0, 100);

    let damage = 5.2 * (starveMinutes / 60);
    if (ill) damage += ill.hpPerHour * (mins / 60) * (opts.sleeping ? 0.58 : 1);
    if (damage > 0) {
      state.hp = clamp(state.hp - damage, 0, 100);
    }
    if (beforeHunger > 0 && state.hunger <= 0 && !state.flags.hungerWarned && !opts.quiet) {
      state.flags.hungerWarned = true;
      showToast("肚子空了", "饱食归零会持续扣生命。先找点东西吃吧。", "danger");
    }
    if (state.hunger > 18 && state.flags.hungerWarned) {
      state.flags.hungerWarned = false;
    }
  }

  // 预估一段被动时间会掉多少血（与 applyPassiveStep 同口径，用于"等到开工/开门"前的生命保护）
  function passiveHpLossEstimate(mins, opts) {
    if (!state || !(mins > 0)) return 0;
    opts = opts || {};
    const ill = illnessData();
    let hungerRate = 5.4;
    if (ill && ill.hungerRate) hungerRate *= ill.hungerRate;
    if (opts.sleeping) hungerRate *= 0.42;
    let starveMinutes = 0;
    if (state.hunger > 0 && hungerRate > 0) {
      starveMinutes = Math.max(0, mins - (state.hunger / hungerRate) * 60);
    } else {
      starveMinutes = mins;
    }
    let damage = 5.2 * (starveMinutes / 60);
    if (ill) damage += ill.hpPerHour * (mins / 60) * (opts.sleeping ? 0.58 : 1);
    return damage;
  }

  // 等待类 timeSkip 的生命保护：预计会倒下时先弹确认，避免"等到开工"直接等死
  function guardedWait(waitMinutes, startFn, waitOpts) {
    if (!state) return;
    const loss = passiveHpLossEstimate(waitMinutes, waitOpts || {});
    const projected = state.hp - loss;
    if (projected > FAIL_THRESHOLD) {
      startFn();
      return;
    }
    const waitLabel = durationString(waitMinutes);
    openModal(`
      <div class="modal-sheet menu-panel">
        ${modalHead("等一下", "身体未必撑得住", "不吃不喝地干等，你现在这个状态很危险。")}
        <div class="modal-body">
          <p class="intro-quote">要等 ${escapeHTML(waitLabel)}。按现在的饱食与病情，这段时间大约会掉 ${Math.round(loss)} 点生命，等完只剩 ${Math.max(0, Math.round(projected))} 点。<small>生命跌到 20 就会倒下。先吃点东西、看看病，或者换一天再来。</small></p>
          <div class="modal-actions">
            <button class="btn" data-close>先不去</button>
            <button class="btn btn-primary" id="forceWait">硬撑等下去</button>
          </div>
        </div>
      </div>`, {
      onMount: (root) => {
        const forceBtn = root.querySelector("#forceWait");
        if (forceBtn) forceBtn.addEventListener("click", () => { closeModal(true); startFn(); });
      }
    });
  }

  function onNewDay() {
    if (!state) return;
    const roll = Math.random();
    if (state.day === 2) state.weather = "rain";
    else if (state.day === 3) state.weather = "sunny";
    else if (roll < 0.2) state.weather = "rain";
    else if (roll < 0.44) state.weather = "cloudy";
    else state.weather = "sunny";
    state.flags.hungerWarned = false;
    state.flags.dailyWarned = false;
    showToast(`第 ${state.day} 天`, `${weatherData().name} · ${weatherData().temp}。${state.weather === "rain" ? "记得带伞。" : "广州醒得很早。"}`, "info");
    saveGame(true);
    if (state.weather === "rain") {
      showToast("落雨了", "没有伞的话，淋雨会增加感冒的风险。", "info");
    }
  }

  function updateCamera(dt, snap) {
    if (!state) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    cam.zoom = snap ? cam.targetZoom : lerp(cam.zoom, cam.targetZoom, 1 - Math.exp(-dt * 7));
    const viewW = w / cam.zoom;
    const viewH = h / cam.zoom;
    let tx = state.player.x;
    let ty = state.player.y;
    if (viewW >= D.WORLD.w) tx = D.WORLD.w / 2;
    else tx = clamp(tx, viewW / 2 + 16, D.WORLD.w - viewW / 2 - 16);
    if (viewH >= D.WORLD.h) ty = D.WORLD.h / 2;
    else ty = clamp(ty, viewH / 2 + 12, D.WORLD.h - viewH / 2 - 12);
    const k = snap ? 1 : 1 - Math.exp(-dt * 5.2);
    cam.x = lerp(cam.x, tx, k);
    cam.y = lerp(cam.y, ty, k);
  }

  function snapCamera() {
    if (!state) return;
    updateCamera(0.016, true);
  }

  // ---------------------------------------------------------
  // Movement
  // ---------------------------------------------------------
  function cancelWalk() {
    movePath = [];
    pendingPoiId = null;
    walkRouteTotal = 0;
    walkRouteTarget = null;
    if (state) state.player.moving = false;
    if (dom.walkHud) dom.walkHud.classList.add("is-hidden");
    if (fpActive()) View3D.setRoute([]);
  }

  function updateMovement(dt) {
    if (!state || state.phase !== "playing") return;
    updateVertical(dt);
    if (interiorMode) { updateInteriorMovement(dt); return; }
    const p = state.player;
    let ix = 0;
    let iy = 0;
    if (keys.has("w") || keys.has("arrowup")) iy -= 1;
    if (keys.has("s") || keys.has("arrowdown")) iy += 1;
    if (keys.has("a") || keys.has("arrowleft")) ix -= 1;
    if (keys.has("d") || keys.has("arrowright")) ix += 1;
    if (touchVector.x || touchVector.y) {
      ix = touchVector.x;
      iy = touchVector.y;
    }
    const rawMag = Math.hypot(ix, iy);
    const magnitude = rawMag;
    const movingByKeyboard = magnitude > 0.08;
    if (movingByKeyboard) {
      const wasAutoWalking = movePath.length > 0;
      cancelWalk();
      if (wasAutoWalking) updateInteractionHint();
      ix /= magnitude;
      iy /= magnitude;
      if (fpActive()) {
        // ix = 右平移，iy = 前进(摇杆上推为负)；按视线方向换算到世界坐标
        const forward = -iy;
        const strafe = ix;
        const fx = Math.sin(viewYaw), fy = -Math.cos(viewYaw);
        const rx = Math.cos(viewYaw), ry = Math.sin(viewYaw);
        ix = fx * forward + rx * strafe;
        iy = fy * forward + ry * strafe;
      }
      // 奔跑判定：Shift / 双击W切换 / 摇杆外圈；体力不足或空腹自动退回步行
      const joystickOuter = (touchVector.x || touchVector.y) && rawMag > 0.92;
      const crouching = isCrouching();
      const wantRun = !crouching && (runHeld || runToggle || joystickOuter);
      const canRun = state.stamina >= RUN_MIN_STAMINA && state.hunger > 0;
      const running = wantRun && canRun;
      if (wantRun && !canRun && performance.now() - runExhaustToastAt > 9000) {
        runExhaustToastAt = performance.now();
        showToast("跑不动了", state.hunger <= 0 ? "肚子空空，先吃点东西再跑。" : "体力不足，先走一阵歇一歇。", "info", 2600);
      }
      isRunningNow = running;
      const speed = getMoveSpeed(running) * (crouching ? CROUCH_SPEED_MUL : 1);
      currentSpeedMps = speed / UNITS_PER_METER;
      const moved = tryMovePlayer(ix * speed * dt, iy * speed * dt);
      if (!fpActive()) p.facing = Math.atan2(iy, ix);
      p.moving = moved;
      if (moved) {
        p.walkPhase += dt * (running ? 7.4 : 4.5);
        if (window.Audio3D) Audio3D.play("step", running);
        state.stats.distance += speed * dt;
        state.stamina = clamp(state.stamina - dt * (running ? RUN_STAMINA_PER_SEC : 0.025), 0, maxStamina());
        dustTimer -= dt;
        if (dustTimer <= 0) {
          spawnDust(p.x, p.y);
          dustTimer = running ? 1.1 : 2.4;
        }
      }
      clickStart = null;
      return;
    }
    isRunningNow = false;
    currentSpeedMps = getMoveSpeed(false) / UNITS_PER_METER;

    if (movePath.length > 0) {
      const target = movePath[0];
      const dx = target.x - p.x;
      const dy = target.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d < 1.6) {
        movePath.shift();
        if (movePath.length === 0) {
          p.moving = false;
          const poi = pendingPoiId ? POI_BY_ID[pendingPoiId] : null;
          pendingPoiId = null;
          walkRouteTotal = 0;
          walkRouteTarget = null;
          if (fpActive()) View3D.setRoute([]);
          if (dom.walkHud) dom.walkHud.classList.add("is-hidden");
          if (poi && poiVisible(poi) && dist(p.x, p.y, poi.x, poi.y) <= INTERACT_RANGE + 2) {
            window.setTimeout(() => { if (isWorldActive()) handlePoi(poi); }, 120);
          } else if (poi) {
            showToast("到了附近", "再靠近一点就能互动。", "info");
          }
          updateInteractionHint();
        }
        return;
      }
      ix = dx / d;
      iy = dy / d;
      const speed = getMoveSpeed();
      const moved = tryMovePlayer(ix * speed * dt, iy * speed * dt);
      p.facing = Math.atan2(iy, ix);
      if (fpActive()) {
        const desired = Math.atan2(dx, -dy);
        viewYaw += wrapAngle(desired - viewYaw) * Math.min(1, dt * 3.2);
        viewPitch = lerp(viewPitch, 0, Math.min(1, dt * 2));
        p.facing = viewYaw - Math.PI / 2;
      }
      p.moving = moved;
      if (moved) {
        p.walkPhase += dt * 4.5;
        if (window.Audio3D) Audio3D.play("step", false);
        state.stats.distance += speed * dt;
        state.stamina = clamp(state.stamina - dt * 0.025, 0, maxStamina());
      } else {
        // Sidewalk furniture or a sharp corner: nudge along one axis once.
        const slid = tryMovePlayer(ix * speed * dt * 0.7, 0) || tryMovePlayer(0, iy * speed * dt * 0.7);
        if (!slid) {
          cancelWalk();
          showToast("路被挡住了", "换一条路，或者用地图重新选目的地。", "info");
        }
      }
      return;
    }

    p.moving = false;
  }

  function getMoveSpeed(running) {
    let s = running ? RUN_SPEED_MPS * UNITS_PER_METER : WALK_SPEED;
    if (state.illness) {
      const ill = D.ILLNESSES[state.illness.id];
      if (ill && ill.speed) s *= ill.speed;
    }
    if (state.hunger <= 0) s *= 0.74;
    if (state.weather === "rain") s *= 0.93;
    return s;
  }

  function tryMovePlayer(dx, dy) {
    const p = state.player;
    let moved = false;
    const nx = clamp(p.x + dx, 27, D.WORLD.w - 27);
    const ny = clamp(p.y + dy, 27, D.WORLD.h - 27);
    if (M.isWalkable(nx, p.y)) {
      p.x = nx;
      moved = true;
    }
    if (M.isWalkable(p.x, ny)) {
      p.y = ny;
      moved = true;
    }
    return moved;
  }

  function setMoveTarget(worldX, worldY, poi) {
    if (!state || state.phase !== "playing") return;
    if (interiorMode) return;
    if (M.isWater(worldX, worldY)) {
      showToast("前面是珠江", "过江要走桥。", "info");
      return;
    }
    const target = {
      x: clamp(worldX, 30, D.WORLD.w - 30),
      y: clamp(worldY, 30, D.WORLD.h - 30)
    };
    const approach = M.findNearestWalkable(target.x, target.y, poi ? 140 : 120);
    if (!approach) {
      showToast("这条路到不了", "建筑物挡得太密，从旁边绕一绕。", "info");
      return;
    }
    const route = M.findPath(state.player.x, state.player.y, approach.x, approach.y);
    if (!route || !route.points || !route.points.length) {
      showToast("找不到能走的路", "试着点击附近的道路或路口。", "info");
      return;
    }
    movePath = route.points.map(pt => ({ x: pt.x, y: pt.y }));
    // Drop a leading point that is basically under our feet.
    while (movePath.length > 1 && dist(state.player.x, state.player.y, movePath[0].x, movePath[0].y) < 0.6) {
      movePath.shift();
    }
    pendingPoiId = poi ? poi.id : null;
    walkRouteTotal = pathRemainingDistance();
    walkRouteTarget = poi ? poi.short || poi.name : "目的地";
    if (fpActive()) View3D.setRoute(movePath);
    state.player.moving = false;
    keys.clear();
    stopTouchJoystick();
    if (dom.walkHud) dom.walkHud.classList.remove("is-hidden");
    if (dom.interactionHint) dom.interactionHint.classList.add("is-hidden");
    clickStart = null;
    updateHUD(true);
  }

  function walkTowardPoi(poi) {
    if (!poi) return;
    if (dist(state.player.x, state.player.y, poi.x, poi.y) <= INTERACT_RANGE) {
      handlePoi(poi);
      return;
    }
    setMoveTarget(poi.x, poi.y, poi);
  }

  // ---------------------------------------------------------
  // Interaction detection
  // ---------------------------------------------------------
  function poiVisible(poi) {
    if (!poi) return false;
    if (poi.requiresFlag && !state.flags[poi.requiresFlag]) return false;
    if (poi.id === "scam_agent" && state.flags.scamResolved) return false;
    if (poi.kind === "job" && poi.jobId === "photo") {
      // Seen only once the lead exists, unless the player is standing there.
      if (!state.flags.photo_lead) {
        return dist(state.player.x, state.player.y, poi.x, poi.y) < 130;
      }
    }
    return true;
  }

  // ---------------------------------------------------------
  // POI 空间分桶（按距离预筛 / 缓存）
  // updateNearest 每帧、updateProximity 每帧、3D/2D POI 标记每帧都要遍历全部
  // POI（136 个），其中绝大多数离玩家很远。按 96 世界单位分桶后，只查邻近
  // 若干桶；结果按原始索引升序返回，保证绘制/判定顺序与原实现一致。
  // 网格在首次查询时构建（此时 prepareWorldPositions 已把 POI 移到可达点）。
  // ---------------------------------------------------------
  const POI_GRID_CELL = 96;
  let poiGrid = null;
  let poiGridCols = 0;
  let poiGridRows = 0;
  let poiIndexById = null;
  const poiQueryScratch = [];

  function ensurePoiGrid() {
    if (poiGrid) return poiGrid;
    const cols = Math.ceil(D.WORLD.w / POI_GRID_CELL) + 1;
    const rows = Math.ceil(D.WORLD.h / POI_GRID_CELL) + 1;
    const grid = new Array(cols * rows);
    poiIndexById = Object.create(null);
    D.POIS.forEach((poi, idx) => {
      const gx = Math.max(0, Math.min(cols - 1, Math.floor(poi.x / POI_GRID_CELL)));
      const gy = Math.max(0, Math.min(rows - 1, Math.floor(poi.y / POI_GRID_CELL)));
      const key = gy * cols + gx;
      if (!grid[key]) grid[key] = [];
      grid[key].push(idx);
      if (poi.id) poiIndexById[poi.id] = idx;
    });
    poiGrid = grid;
    poiGridCols = cols;
    poiGridRows = rows;
    return grid;
  }

  // 返回 (x,y) 半径 range 内的 POI 原始索引（升序）。返回内部复用数组，调用方只读。
  function queryPoiGrid(x, y, range) {
    ensurePoiGrid();
    const out = poiQueryScratch;
    out.length = 0;
    const r = Math.max(0, range);
    const x0 = Math.max(0, Math.floor((x - r) / POI_GRID_CELL));
    const x1 = Math.min(poiGridCols - 1, Math.floor((x + r) / POI_GRID_CELL));
    const y0 = Math.max(0, Math.floor((y - r) / POI_GRID_CELL));
    const y1 = Math.min(poiGridRows - 1, Math.floor((y + r) / POI_GRID_CELL));
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        const list = poiGrid[gy * poiGridCols + gx];
        if (!list) continue;
        for (let i = 0; i < list.length; i++) out.push(list[i]);
      }
    }
    if (out.length > 1) out.sort((a, b) => a - b);
    return out;
  }

  function findNearestPoi(range) {
    if (!state) return null;
    const px = state.player.x;
    const py = state.player.y;
    let bestD = range || INTERACT_RANGE;
    let best = null;
    const idxs = queryPoiGrid(px, py, bestD);
    for (let k = 0; k < idxs.length; k++) {
      const poi = D.POIS[idxs[k]];
      if (!poiVisible(poi)) continue;
      const d = dist(px, py, poi.x, poi.y);
      if (d < bestD) { bestD = d; best = poi; }
    }
    return best;
  }

  function updateNearest() {
    if (interiorMode) { updateInteriorHint(); return; }
    if (!state || !isWorldActive()) {
      if (currentNearest) {
        currentNearest = null;
        updateInteractionHint();
      }
      return;
    }
    const nearest = findNearestPoi(INTERACT_RANGE);
    if ((nearest && nearest.id) !== (currentNearest && currentNearest.id)) {
      currentNearest = nearest;
      updateInteractionHint();
    }
  }

  function interactNearest() {
    if (!isWorldActive()) return;
    if (interiorMode) { interactInterior(); return; }
    const near = findNearestPoi(INTERACT_RANGE);
    if (!near) {
      showToast("四周没什么可互动的", "再走近一点看看。", "info");
      return;
    }
    currentNearest = near;
    handlePoi(near);
  }

  function interactionVerb(poi) {
    if (!poi) return "";
    if (poi.kind === "job") {
      const job = D.JOBS[poi.jobId];
      return job ? `和 ${job.giver} 聊聊` : "看看";
    }
    if (poi.kind === "shop") return "进店看看";
    if (poi.kind === "transit") return "进站乘车";
    if (poi.kind === "home") return "回去歇一歇";
    if (poi.kind === "board") return "看看招工信息";
    if (poi.kind === "charity") return "去讨一碗热粥";
    if (poi.kind === "rest") return "坐下歇一会儿";
    if (poi.kind === "final") return "问问这个档口";
    if (poi.kind === "scam") return "听听他怎么说";
    if (poi.kind === "view") return "看看";
    if (poi.kind === "amenity") return "用一下";
    return `和 ${poi.name.replace(/^.*·\s*/, "")} 聊聊`;
  }

  function updateInteractionHint() {
    if (interiorMode) { updateInteriorHint(); return; }
    if (!currentNearest || !isWorldActive() || movePath.length > 0) {
      dom.interactionHint.classList.add("is-hidden");
      updateFpsUi();
      return;
    }
    dom.interactText.textContent = interactionVerb(currentNearest);
    dom.interactionHint.classList.remove("is-hidden");
    updateFpsUi();
  }

  // ---------------------------------------------------------
  // Proximity: discoveries and job leads
  // ---------------------------------------------------------
  function updateProximity() {
    if (!state) return;
    const px = state.player.x;
    const py = state.player.y;

    D.DISCOVERIES.forEach(d => {
      if (state.discovered[d.id]) return;
      if (dist(px, py, d.x, d.y) < d.r * 0.5) {
        discover(d);
      }
    });

    // 活路发现：只检查 84 单位内的 POI（空间分桶预筛，原实现每帧遍历全部 POI）
    const jobIdxs = queryPoiGrid(px, py, 84);
    for (let k = 0; k < jobIdxs.length; k++) {
      const poi = D.POIS[jobIdxs[k]];
      if (poi.kind !== "job") continue;
      const job = D.JOBS[poi.jobId];
      if (!job || state.knownJobs[poi.jobId]) continue;
      if (job.requires && !state.flags[job.requires]) continue;
      if (dist(px, py, poi.x, poi.y) < 84) {
        state.knownJobs[poi.jobId] = true;
        const tone = job.id === "sorting" ? "work" : "money";
        showToast(`发现活路 · ${job.name}`, `${job.place} · ${job.scheduleLabel}`, tone);
        updateHUD(true);
      }
    }
    updateNearest();
  }

  function discover(d) {
    if (state.discovered[d.id]) return;
    state.discovered[d.id] = true;
    const count = discoveredCount();
    showToast(`城市切片 · ${d.name}`, d.place, "discovery", 6200);
    state.stamina = clamp(state.stamina + 3, 0, maxStamina());
    updateHUD(true);
    saveGame(true);
    if (count === 5) showToast("你开始认得这座城", "再走走，城市会给你更多答案。", "info");
    if (count === 8) showToast("见闻 · 足够多了", "你已经能凭记忆画出半个广州。", "info");
    if (count === TOTAL_DISCOVERIES) showToast("全城见闻", "十四处城市切片，都收进了你的手账。", "discovery");
  }

  // ---------------------------------------------------------
  // Rain & weather
  // ---------------------------------------------------------
  function initRainDrops() {
    rainDrops = [];
    const w = window.innerWidth;
    const h = window.innerHeight;
    const count = w < 760 ? 120 : 230;
    for (let i = 0; i < count; i++) {
      rainDrops.push({
        x: Math.random() * w * 1.15 - w * 0.1,
        y: Math.random() * h,
        len: 11 + Math.random() * 23,
        speed: 620 + Math.random() * 480,
        alpha: 0.3 + Math.random() * 0.32
      });
    }
  }

  function updateRainExposure(dt) {
    if (!state) return;
    const raining = state.weather === "rain";
    if (!raining) {
      state.rainExposure = Math.max(0, state.rainExposure - dt * 1.3);
      rainWarned = false;
      return;
    }
    const moving = state.player.moving;
    if (!moving) return;
    if (hasItem("umbrella")) {
      state.rainExposure = Math.max(0, state.rainExposure - dt * 0.8);
      return;
    }
    state.rainExposure += dt;
    if (state.rainExposure > 18 && !rainWarned) {
      rainWarned = true;
      showToast("衣衫湿了", "再淋下去要着凉。可以买把伞，或找地方躲雨。", "danger");
    }
    if (state.rainExposure > 42) {
      state.rainExposure = 0;
      if (!state.illness && Math.random() < 0.45) {
        fallIll("cold", "你在雨里走了太久，回到骑楼下时已经开始打喷嚏。");
      } else if (state.illness) {
        showToast("湿冷钻进骨头", "病还没好，别再淋雨了。", "danger");
        damagePlayer(3, "淋雨");
      }
    }
  }

  function drawRain(ctx, dt) {
    if (!state || state.weather !== "rain") return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.save();
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, "rgba(44,65,72,.22)");
    grad.addColorStop(0.5, "rgba(52,70,75,.11)");
    grad.addColorStop(1, "rgba(31,55,61,.23)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(229,240,236,.85)";
    ctx.lineWidth = 1.15;
    ctx.lineCap = "round";
    rainDrops.forEach(drop => {
      drop.y += drop.speed * dt;
      drop.x += drop.speed * dt * 0.16;
      if (drop.y > h + 20) {
        drop.y = -30 - Math.random() * 100;
        drop.x = Math.random() * w * 1.15 - w * 0.1;
      }
      if (drop.x > w + 30) drop.x = -30;
      ctx.globalAlpha = drop.alpha;
      ctx.beginPath();
      ctx.moveTo(drop.x, drop.y);
      ctx.lineTo(drop.x - drop.len * 0.18, drop.y + drop.len);
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
    // sheet of rain and humid haze
    const mist = ctx.createLinearGradient(0, h * 0.58, 0, h);
    mist.addColorStop(0, "rgba(216,226,215,0)");
    mist.addColorStop(0.7, "rgba(216,228,222,.055)");
    mist.addColorStop(1, "rgba(216,228,222,.12)");
    ctx.fillStyle = mist;
    ctx.fillRect(0, h * 0.58, w, h * 0.42);
    // a handful of tiny splashes near the bottom edge
    for (let i = 0; i < 18; i++) {
      const sx = ((i * 173 + Math.floor(performance.now() / 90)) % w);
      const sy = h - 18 - ((i * 41) % 42);
      ctx.strokeStyle = "rgba(223,235,228,.16)";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.ellipse(sx, sy, 4 + (i % 2) * 3, 1.1, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------
  // Random street events (choices are added in the story section)
  // ---------------------------------------------------------
  function updateRandomEvents(dt) {
    if (!state || !isWorldActive()) return;
    if (state.activeDelivery) return;
    if (eventCooldown > 0) {
      eventCooldown -= dt;
      return;
    }
    eventTimer -= dt;
    if (eventTimer > 0) return;
    eventTimer = 85 + Math.random() * 100;
    eventCooldown = 45;
    triggerRandomEvent();
  }

  function checkFailure() {
    if (!state || state.phase !== "playing") return;
    if (state.hp <= FAIL_THRESHOLD) {
      endGame(false, "生命耗尽");
    }
  }

  function damagePlayer(amount, reason) {
    if (!state || state.phase !== "playing") return;
    state.hp = clamp(state.hp - amount, 0, 100);
    if (reason) showToast("受伤了", `${reason} · 生命 −${Math.round(amount)}`, "danger");
    checkFailure();
    updateHUD(true);
  }

  function fallIll(id, reason) {
    if (!state || !D.ILLNESSES[id]) return;
    if (state.illness && state.illness.id === id) {
      damagePlayer(2, "病情反复");
      return;
    }
    if (state.illness) {
      const current = D.ILLNESSES[state.illness.id];
      const next = D.ILLNESSES[id];
      if (next.severity <= current.severity) {
        damagePlayer(2, "身体更虚弱了");
        return;
      }
    }
    state.illness = { id, caughtDay: state.day };
    state.stats.illnesses += 1;
    state.stamina = Math.min(state.stamina, maxStamina());
    showToast(`你病了 · ${D.ILLNESSES[id].name}`, `${D.ILLNESSES[id].desc} ${D.ILLNESSES[id].hint}`, "danger", 7000);
    if (reason) showToast("身体在报警", reason, "danger");
    updateHUD(true);
    saveGame(true);
  }

  function cureIllness(silent) {
    if (!state || !state.illness) return;
    const name = D.ILLNESSES[state.illness.id].name;
    state.illness = null;
    state.stamina = clamp(state.stamina + 8, 0, maxStamina());
    state.hp = clamp(state.hp + 6, 0, 100);
    if (!silent) showToast("病好了", `${name}已经退下去了。下次注意身体。`, "info");
    updateHUD(true);
    saveGame(true);
  }

  // ---------------------------------------------------------
  // HUD
  // ---------------------------------------------------------
  // 屏幕边缘任务指引（updateHUD 全量与「值未变」快速路径共用）
  let edgeHintArrow = null;
  let edgeHintSmall = null;
  function updateScreenEdgeHint() {
    if (!state || !dom.screenEdgeHint) return;
    const targetPoi = getQuestTargetPoi();
    const edge = getEdgeHintPosition(targetPoi);
    const hint = dom.screenEdgeHint;
    if (edge) {
      if (hint.__hudEdgeHidden !== false) {
        hint.classList.remove("is-hidden");
        hint.__hudEdgeHidden = false;
      }
      const left = edge.x + "px";
      const top = edge.y + "px";
      if (hint.__hudEdgeLeft !== left) { hint.__hudEdgeLeft = left; hint.style.left = left; }
      if (hint.__hudEdgeTop !== top) { hint.__hudEdgeTop = top; hint.style.top = top; }
      if (!edgeHintArrow) edgeHintArrow = hint.querySelector("span");
      if (edgeHintArrow) {
        const rot = `rotate(${edge.angle + Math.PI / 2}rad)`;
        if (edgeHintArrow.__hudRot !== rot) { edgeHintArrow.__hudRot = rot; edgeHintArrow.style.transform = rot; }
      }
      if (!edgeHintSmall) edgeHintSmall = hint.querySelector("small");
      if (edgeHintSmall) {
        const label = targetPoi.short || targetPoi.name;
        if (edgeHintSmall.__hudText !== label) { edgeHintSmall.__hudText = label; edgeHintSmall.textContent = label; }
      }
    } else if (hint.__hudEdgeHidden !== true) {
      hint.classList.add("is-hidden");
      hint.__hudEdgeHidden = true;
    }
  }

  function updateHUD(force) {
    if (!state) return;
    updateNearest();
    // 值签名：只有签名变化（或 force）才做整轮 HUD 写入；未变化时只刷新
    // 随位置/朝向连续变化的轻量项。updateHUD 由主循环每 0.1s 调用一次，
    // 原来即使玩家站着不动也每 100ms 重写约 15 个 DOM 文本/样式。
    const signature = [
      state.day, Math.floor(state.minuteOfDay), Math.round(state.money), Math.round(state.hp),
      Math.round(state.hunger), Math.round(state.stamina), state.illness ? state.illness.id : "",
      state.stage, uniqueJobCount(), discoveredCount(), state.weather, state.minuteOfDay < 1 ? "x" : "",
      state.player.moving ? (isRunningNow ? "r" : "w") : "s", currentSpeedMps.toFixed(1),
      Math.round(state.player.x), Math.round(state.player.y),
      state.activeDelivery ? Math.ceil(remainingDeliveryMinutes(state.activeDelivery)) : ""
    ].join("|");
    if (!force && signature === lastHudSignature) {
      refreshHudLocation();
      updateInteractionHint();
      updateScreenEdgeHint();
      return;
    }
    lastHudSignature = signature;
    const weather = weatherData();
    dom.clockDay.textContent = `第 ${state.day} 天`;
    dom.clockWeather.textContent = weather.name;
    dom.clockWeather.title = `${weather.name} · ${weather.temp}`;
    dom.clockTime.textContent = timeString(state.minuteOfDay);
    dom.clockMoney.textContent = Math.round(state.money);
    dom.clockMoney.parentElement.title = `现金 ${money(state.money)} · 已赚 ${money(state.stats.totalEarned)}`;

    const hp = clamp(state.hp, 0, 100);
    const hunger = clamp(state.hunger, 0, 100);
    const stamina = clamp(state.stamina, 0, 100);
    dom.hpFill.style.width = hp + "%";
    dom.hungerFill.style.width = hunger + "%";
    dom.staminaFill.style.width = stamina + "%";
    dom.hpNum.textContent = Math.ceil(hp);
    dom.hungerNum.textContent = Math.ceil(hunger);
    dom.staminaNum.textContent = Math.ceil(state.stamina);
    dom.hpFill.classList.toggle("critical", hp <= 30);
    dom.hpFill.classList.toggle("low", hp > 30 && hp <= 55);
    dom.hungerFill.classList.toggle("critical", hunger <= 0);
    dom.hungerFill.classList.toggle("low", hunger > 0 && hunger <= 22);
    dom.staminaFill.classList.toggle("critical", stamina <= 8);
    dom.staminaFill.classList.toggle("low", stamina > 8 && stamina <= 25);
    dom.criticalVignette.classList.toggle("active", hp <= 32 || (hunger <= 0 && hp < 55));

    const chips = buildStatusChips();
    if (chips !== lastChips) {
      dom.statusChips.innerHTML = chips;
      lastChips = chips;
    }

    dom.discoveryCount.textContent = `见闻 ${discoveredCount()} / ${TOTAL_DISCOVERIES}`;
    dom.districtLabel.textContent = M.getDistrict(state.player.x, state.player.y);
    refreshHudLocation();
    renderQuest();
    renderDeliveryHud();
    renderWalkHud();
    updateScreenEdgeHint();
    updateInteractionHint();
    if (dom.deliveryHud && !state.activeDelivery) dom.deliveryHud.classList.add("is-hidden");
  }

  function buildStatusChips() {
    let html = "";
    if (state.player.moving && !interiorMode) {
      html += isRunningNow
        ? `<div class="status-chip good"><svg><use href="#i-bolt"/></svg>奔跑<small>${currentSpeedMps.toFixed(1)} m/s</small></div>`
        : `<div class="status-chip"><svg><use href="#i-bolt"/></svg>步行<small>${currentSpeedMps.toFixed(1)} m/s</small></div>`;
    }
    if (state.illness) {
      const ill = D.ILLNESSES[state.illness.id];
      html += `<div class="status-chip" title="${escapeHTML(ill.hint)}"><svg><use href="#i-med"/></svg>${ill.name}<small>${Math.round(ill.hpPerHour * 10) / 10} HP/时</small></div>`;
    }
    if (state.hunger <= 0) {
      html += `<div class="status-chip"><svg><use href="#i-bowl"/></svg>饥饿<small>持续掉血</small></div>`;
    } else if (state.hunger < 20) {
      html += `<div class="status-chip"><svg><use href="#i-bowl"/></svg>肚子饿<small>该吃点东西了</small></div>`;
    }
    if (state.stamina < 15) {
      html += `<div class="status-chip"><svg><use href="#i-bolt"/></svg>疲惫<small>回住处睡觉</small></div>`;
    }
    if (state.weather === "rain" && hasItem("umbrella")) {
      html += `<div class="status-chip good"><svg><use href="#i-leaf"/></svg>带伞<small>不怕落雨</small></div>`;
    }
    if (state.activeDelivery) {
      html += `<div class="status-chip good"><svg><use href="#i-work"/></svg>跑腿中<small>剩 ${Math.max(0, Math.ceil(remainingDeliveryMinutes(state.activeDelivery)))} 分钟</small></div>`;
    }
    return html;
  }

  function renderQuest() {
    if (!state) return;
    const info = getQuestInfo();
    dom.questTag.textContent = info.tag;
    dom.questTitle.textContent = info.title;
    dom.questDesc.textContent = info.desc;
    const pct = Math.round(info.progress * 100);
    dom.questProgressBar.style.width = pct + "%";
    dom.questProgressText.textContent = info.progressText;
    const target = getQuestTargetPoi();
    if (target && dom.questTravel) {
      const d = dist(state.player.x, state.player.y, target.x, target.y);
      const secs = Math.max(1, Math.round(distanceMeters(d) / Math.max(0.5, currentSpeedMps)));
      const tStr = secs >= 60 ? `${Math.floor(secs / 60)} 分 ${secs % 60} 秒` : `${secs} 秒`;
      // "可乘车"提示按玩法距离（世界单位）判定，避免 W1 真实米显示让 150 米阈值失效
      const farByGameplay = d > 150 * UNITS_PER_METER;
      dom.questTravel.textContent = `目标约 ${formatDistance(d)} · 按当前速度约 ${tStr}${farByGameplay ? " · 可乘车" : ""} · Shift 奔跑`;
    } else if (dom.questTravel) {
      dom.questTravel.textContent = "广州，慢慢行。";
    }
  }

  function renderWalkHud() {
    if (!dom.walkHud) return;
    const active = state && movePath.length > 0 && !state.activeDelivery;
    if (!active) {
      dom.walkHud.classList.add("is-hidden");
      return;
    }
    const remaining = pathRemainingDistance();
    dom.walkHud.classList.remove("is-hidden");
    if (dom.walkRemaining) {
      const secs = Math.max(1, Math.round(distanceMeters(remaining) / Math.max(0.5, currentSpeedMps)));
      const timeStr = secs >= 60 ? `${Math.floor(secs / 60)} 分 ${secs % 60} 秒` : `${secs} 秒`;
      dom.walkRemaining.textContent = `${walkRouteTarget || "目的地"} · 剩余 ${formatDistance(remaining)} · 按当前速度约 ${timeStr}`;
    }
  }

  function getQuestInfo() {
    if (state.stage === 0) {
      return {
        tag: "第一章 · 落脚",
        title: "去石牌村找陈姨",
        desc: "沿路标往石牌村走；也可在广州站公交站乘 B1 直达。",
        progress: hasFlag("lodged") ? 1 : 0,
        progressText: hasFlag("lodged") ? "已落脚" : "0 / 1",
        target: POI_BY_ID.chenyi
      };
    }
    if (state.stage === 1) {
      const uj = uniqueJobCount();
      const cash = state.money;
      const done = uj >= 3 && cash >= 500;
      return {
        tag: "第二章 · 谋生",
        title: done ? "在广州站住了脚" : (uj === 0 ? "先找到一条活路" : "把日子撑起来"),
        desc: done
          ? "你找到了不止一种谋生的方法。再攒一些钱，就能想一想以后。"
          : "沿街的“招”字里藏着活路。先去招工栏，或者和街坊聊聊；同时把存款攒到 ¥500。",
        progress: clamp((Math.min(uj, 3) / 3 * 0.55) + (Math.min(cash, 500) / 500 * 0.45), 0, 1),
        progressText: `活路 ${Math.min(uj, 3)}/3 · 存款 ${money(Math.min(cash, 500))}/500`,
        target: getStageOneTarget()
      };
    }
    if (state.stage >= 2) {
      const uj = uniqueJobCount();
      const dc = discoveredCount();
      const cash = state.money;
      const can = uj >= 4 && dc >= 8 && cash >= 2500;
      return {
        tag: "第三章 · 扎根",
        title: can ? "去文明路，租下那个档口" : "攒够钱，在这座城留下",
        desc: "文明路有一间六平方米的小档口在放租。顶手费、押金和牌照加起来要 ¥2500，还要四种活路和八处见闻，才算真正准备好了。",
        progress: clamp((Math.min(uj, 4) / 4 * .3) + (Math.min(dc, 8) / 8 * .3) + (Math.min(cash, 2500) / 2500 * .4), 0, 1),
        progressText: `活路 ${Math.min(uj, 4)}/4 · 见闻 ${Math.min(dc, 8)}/8 · 存款 ${money(Math.min(cash, 2500))}/2500`,
        target: POI_BY_ID.final_stall
      };
    }
    return {
      tag: "尾声",
      title: "故事还在继续",
      desc: "",
      progress: 1,
      progressText: "",
      target: null
    };
  }

  function getStageOneTarget() {
    if (!state.flags.boardRead) return POI_BY_ID.station_board;
    const open = nearestOpenJob();
    if (open) return open;
    let nearest = null;
    let nd = Infinity;
    Object.keys(state.knownJobs).forEach(id => {
      const job = D.JOBS[id];
      if (!job) return;
      if (job.requires && !state.flags[job.requires]) return;
      const poi = JOB_POIS[id];
      if (!poi) return;
      const d = dist(state.player.x, state.player.y, poi.x, poi.y);
      if (d < nd) { nd = d; nearest = poi; }
    });
    return nearest || POI_BY_ID.station_board;
  }

  function getQuestTargetPoi() {
    if (!state) return null;
    return getQuestInfo().target || null;
  }

  function getEdgeHintPosition(poi) {
    if (!poi || !state) return null;
    const w = window.innerWidth;
    const h = window.innerHeight;
    let sx;
    let sy;
    if (fpActive()) {
      const pr = View3D.project(poi.x, 8, poi.y);
      if (pr.front && pr.visible) {
        const marginX0 = Math.min(104, w * 0.12);
        const top0 = Math.min(160, h * 0.2);
        const bottom0 = Math.min(112, h * 0.15);
        if (pr.x > marginX0 && pr.x < w - marginX0 && pr.y > top0 && pr.y < h - bottom0) return null;
      }
      if (pr.front) {
        sx = pr.x;
        sy = pr.y;
      } else {
        // 目标在身后：按相对视线的方位把指引放到左/右边缘
        const dx = poi.x - state.player.x;
        const dy = poi.y - state.player.y;
        const rel = wrapAngle(Math.atan2(dx, -dy) - viewYaw);
        sx = rel >= 0 ? w + 200 : -200;
        sy = h / 2;
      }
    } else {
      sx = (poi.x - cam.x) * cam.zoom + w / 2;
      sy = (poi.y - cam.y) * cam.zoom + h / 2;
    }
    const marginX = Math.min(104, w * 0.12);
    const top = Math.min(160, h * 0.2);
    const bottom = Math.min(112, h * 0.15);
    if (sx > marginX && sx < w - marginX && sy > top && sy < h - bottom) return null;
    const cx = w / 2;
    const cy = h / 2;
    const angle = Math.atan2(sy - cy, sx - cx);
    // point on an inner rectangle
    const rx = w / 2 - marginX;
    const ry = h / 2 - Math.max(top, bottom);
    const denom = Math.sqrt((Math.cos(angle) / rx) ** 2 + (Math.sin(angle) / ry) ** 2) || 1;
    const x = cx + Math.cos(angle) / denom;
    const y = cy + Math.sin(angle) / denom;
    return { x: clamp(x, marginX, w - marginX), y: clamp(y, top, h - bottom), angle };
  }

  // ---------------------------------------------------------
  // Delivery HUD (logic appended below with jobs)
  // ---------------------------------------------------------
  function renderDeliveryHud() {
    if (!state) return;
    if (!state.activeDelivery) {
      dom.deliveryHud.classList.add("is-hidden");
      return;
    }
    const ad = state.activeDelivery;
    // 用 remainingDeliveryMinutes（基于 deadlineAbs），旧字段 ad.deadline 已不存在，会显示 NaN
    const remaining = Math.max(0, Math.ceil(remainingDeliveryMinutes(ad)));
    const next = ad.stops.find(s => !s.done);
    dom.deliveryHud.classList.remove("is-hidden");
    dom.deliveryTime.textContent = `${remaining} 分钟`;
    dom.deliveryTarget.textContent = next
      ? (next.returnToStation ? `回站点交付 · ${next.label}` : `送往 ${next.label}`)
      : "回到跑腿站交付";
    dom.deliveryHud.style.borderColor = remaining < 15 ? "rgba(207,94,66,.7)" : "rgba(231, 208, 159, .35)";
  }

  // ---------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------
  function drawScene(now) {
    if (!state || !gameStarted) return;
    const ctx = dom.ctx;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const timeInfo = getTimeInfo();
    if (window.Audio3D) {
      Audio3D.setScene({
        night: timeInfo.night,
        rain: state.weather === "rain",
        nearWater: M.isRiverChannel(state.player.x, state.player.y),
        interior: interiorMode
      });
    }
    if (interiorMode && window.Interior3D && Interior3D.isInside()) {
      Interior3D.render(interiorPos, viewYaw, viewPitch, {
        moving: state.player.moving,
        walkPhase: interiorWalkPhase,
        night: timeInfo.night,
        jumpY: jumpY,
        crouch: isCrouching()
      });
      if (interiorMode) {
        drawInteriorHotspotMarkers(ctx);
        drawCornerHaze(ctx, w, h, timeInfo);
        updateFpsUi();
        return;
      }
      // 室内渲染失败已回退：继续走街景路径
    }
    if (fpActive()) {
      // 3D 主世界 + 透明 2D 覆盖层
      const beacons = [];
      const questTarget = getQuestTargetPoi();
      if (questTarget) beacons.push({ x: questTarget.x, y: questTarget.y, color: 0xe0b25e });
      if (state.activeDelivery) {
        const next = state.activeDelivery.stops.find(s => !s.done && (!s.returnToStation || state.activeDelivery.deliveries >= 3));
        if (next && (!questTarget || next.x !== questTarget.x || next.y !== questTarget.y)) {
          beacons.push({ x: next.x, y: next.y, color: 0xd06a4a });
        }
      }
      View3D.render(state.player, viewYaw, viewPitch, timeInfo, {
        moving: state.player.moving,
        walkPhase: state.player.walkPhase,
        running: isRunningNow,
        weather: state.weather,
        dt: lastFrameDt,
        thirdPerson: thirdPerson,
        jumpY: jumpY,
        crouch: isCrouching(),
        beacons: beacons
      });
      // 渲染中若发生上下文丢失等错误，立即改走 2D 路径
      if (fpActive()) {
        drawTimeTint(ctx, w, h, timeInfo);
        drawFpsPoiMarkers(ctx, now, timeInfo);
        drawFpsDeliveryMarkers(ctx, now);
        if (state.weather === "rain") drawRain(ctx, lastFrameDt || 0.016);
        drawCornerHaze(ctx, w, h, timeInfo);
        updateFpsUi();
        return;
      }
    }

    M.drawWorld(ctx, cam, cam.zoom, timeInfo, w, h);
    drawTimeTint(ctx, w, h, timeInfo);
    M.drawNightGlow(ctx, cam, cam.zoom, w, h, timeInfo.night);

    // world-space dynamic layer
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);
    drawWalkRoute(ctx);
    drawQuestBeacon(ctx, now, timeInfo);
    drawDeliveryMarkers(ctx, now);
    drawPoiMarkers(ctx, now, timeInfo);
    drawDust(ctx);
    drawPlayer(ctx, now, timeInfo);
    ctx.restore();

    if (state.weather === "rain") drawRain(ctx, lastFrameDt || 0.016);
    drawCornerHaze(ctx, w, h, timeInfo);
  }

  // ---------------------------------------------------------
  // 3D screen-space overlays (POI / delivery markers)
  // ---------------------------------------------------------
  function drawInteriorHotspotMarkers(ctx) {
    if (!window.Interior3D) return;
    const h = interiorHotspot;
    if (!h) return;
    const pr = Interior3D.project(h.x, h.y + 0.6, h.z);
    if (!pr.front || !pr.visible) return;
    ctx.save();
    ctx.translate(pr.x, pr.y);
    const pulse = 1 + Math.sin(performance.now() / 300) * 0.08;
    ctx.strokeStyle = "rgba(224,178,94,.9)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, 10 * pulse, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "rgba(249,243,231,.95)";
    ctx.font = '600 11px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = "center";
    const label = h.action === "exit" ? "出门 · E" : `${h.label} · E`;
    const tw = ctx.measureText(label).width + 16;
    rrPath(ctx, -tw / 2, -32, tw, 20, 4);
    ctx.fillStyle = "rgba(35,51,41,.72)";
    ctx.fill();
    ctx.fillStyle = "rgba(249,243,231,.96)";
    ctx.fillText(label, 0, -18);
    ctx.restore();
  }

  function drawFpsPoiMarkers(ctx, now, timeInfo) {
    const t = now / 1000;
    const target = getQuestTargetPoi();
    const p = state.player;
    // 空间分桶预筛（原实现每帧遍历全部 136 个 POI）：普通标记有效距离 ≤220，
    // 任务目标单独放宽到 1200；按原始索引升序处理，绘制先后顺序不变。
    const idxs = queryPoiGrid(p.x, p.y, 230);
    if (target && target.id && poiIndexById) {
      const ti = poiIndexById[target.id];
      if (ti !== undefined && idxs.indexOf(ti) < 0) {
        idxs.push(ti);
        idxs.sort((a, b) => a - b);
      }
    }
    for (let k = 0; k < idxs.length; k++) {
      const poi = D.POIS[idxs[k]];
      if (!poi) continue;
      if (!poiVisible(poi)) continue;
      const d = dist(p.x, p.y, poi.x, poi.y);
      const job = poi.kind === "job" ? D.JOBS[poi.jobId] : null;
      const known = !job || !!state.knownJobs[job.id];
      const locked = job && job.requires && !state.flags[job.requires];
      const isNearest = currentNearest && currentNearest.id === poi.id;
      const isTarget = target && target.id === poi.id;
      // 普通 POI 只画视野前方近处；任务目标放宽
      const range = isTarget ? 1200 : (isNearest ? 220 : 160);
      if (d > range) continue;
      if (poi.kind === "transit" && !isNearest && !isTarget && d > 120) continue;
      const pr = View3D.project(poi.x, 8, poi.y);
      if (!pr.front || !pr.visible) continue;
      if (!known && !isNearest && !isTarget && poi.kind === "job") {
        ctx.save();
        ctx.globalAlpha = 0.32;
        ctx.strokeStyle = "#6e7d69";
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(pr.x, pr.y - 26, 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
        continue;
      }
      const fade = isTarget || isNearest ? 1 : clamp(1.3 - d / range, 0.3, 1);
      ctx.save();
      ctx.translate(pr.x, pr.y);
      ctx.globalAlpha = fade;
      drawOnePoiMarker(ctx, { x: 0, y: 0, kind: poi.kind, tone: poi.tone, icon: poi.icon, name: poi.name, short: poi.short }, job, known, locked, isNearest, isTarget, d, t, timeInfo);
      ctx.restore();
    }
    if (state.activeDelivery) {
      const next = state.activeDelivery.stops.find(s => !s.done);
      if (next) {
        const pr = View3D.project(next.x, 14, next.y);
        if (pr.front && pr.visible) {
          ctx.save();
          ctx.fillStyle = "rgba(172,71,50,.95)";
          ctx.font = '600 11px "Songti SC","SimSun",serif';
          ctx.textAlign = "center";
          ctx.fillText("下一单", pr.x, pr.y - 40);
          ctx.restore();
        }
      }
    }
  }

  function drawFpsDeliveryMarkers(ctx, now) {
    if (!state || !state.activeDelivery) return;
    const ad = state.activeDelivery;
    const t = now / 1000;
    ad.stops.forEach((stop, i) => {
      if (stop.done) return;
      if (stop.returnToStation && ad.deliveries < 3) return;
      const current = ad.stops.findIndex(s => !s.done && (!s.returnToStation || ad.deliveries >= 3)) === i;
      const d = dist(state.player.x, state.player.y, stop.x, stop.y);
      if (d > (current ? 1200 : 220)) return;
      const pr = View3D.project(stop.x, 6, stop.y);
      if (!pr.front || !pr.visible) return;
      ctx.save();
      ctx.translate(pr.x, pr.y);
      const r = current ? 17 + Math.sin(t * 3) * 1.5 : 12;
      ctx.fillStyle = "rgba(173,71,50,.16)";
      ctx.beginPath(); ctx.arc(0, 0, r + 10, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "rgba(247,240,226,.96)";
      ctx.strokeStyle = "#a84632";
      ctx.lineWidth = current ? 2 : 1;
      ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#9a3d2c";
      ctx.font = '700 12px "Songti SC","SimSun",serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(stop.returnToStation ? "回" : String(i + 1), 0, 0.5);
      ctx.fillStyle = "rgba(247,241,228,.94)";
      ctx.font = '500 9px "PingFang SC","Microsoft YaHei",sans-serif';
      const label = stop.returnToStation ? "回跑腿站" : stop.label;
      const tw = ctx.measureText(label).width + 14;
      rrPath(ctx, -tw / 2, r + 7, tw, 18, 3);
      ctx.fill();
      ctx.fillStyle = "#554a37";
      ctx.fillText(label, 0, r + 16);
      ctx.restore();
    });
  }

  let lastFrameDt = 0.016;

  function getTimeInfo() {
    const m = state ? ((state.minuteOfDay % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES : 480;
    const h = m / 60;
    let night = 0;
    if (h >= 20 || h < 5) night = 1;
    else if (h >= 17) night = (h - 17) / 3;
    else if (h < 7) night = 1 - (h - 5) / 2;
    let warmth = 0;
    if (h >= 17 && h < 20) warmth = 1 - Math.abs(h - 18.3) / 1.7;
    else if (h >= 5 && h < 8) warmth = 1 - Math.abs(h - 6.4) / 1.4;
    return { minutes: m, hour: h, night: clamp(night, 0, 1), warmth: clamp(warmth, 0, 1) };
  }

  function drawTimeTint(ctx, w, h, t) {
    ctx.save();
    if (t.night > 0.01) {
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = `rgba(23,39,61,${0.22 + t.night * 0.52})`;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = `rgba(18,37,58,${t.night * 0.2})`;
      ctx.fillRect(0, 0, w, h);
      const nv = ctx.createRadialGradient(w * 0.5, h * 0.46, Math.min(w, h) * 0.1, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
      nv.addColorStop(0, "rgba(9,20,26,0)");
      nv.addColorStop(1, `rgba(4,13,18,${t.night * 0.3})`);
      ctx.fillStyle = nv;
      ctx.fillRect(0, 0, w, h);
    }
    if (t.warmth > 0.01) {
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, `rgba(209,127,79,${t.warmth * 0.15})`);
      grad.addColorStop(0.55, `rgba(224,159,92,${t.warmth * 0.055})`);
      grad.addColorStop(1, "rgba(145,85,57,0)");
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }
    if (state.weather === "rain") {
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "rgba(76,98,102,.08)";
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  }

  function drawCornerHaze(ctx, w, h, t) {
    // Top and bottom soft fades so HUD text stays legible.
    ctx.save();
    let g = ctx.createLinearGradient(0, 0, 0, h * 0.23);
    g.addColorStop(0, `rgba(27,44,35,${0.16 + t.night * 0.12})`);
    g.addColorStop(1, "rgba(27,44,35,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h * 0.23);
    g = ctx.createLinearGradient(0, h * 0.78, 0, h);
    g.addColorStop(0, "rgba(27,44,35,0)");
    g.addColorStop(1, `rgba(27,44,35,${0.18 + t.night * 0.14})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, h * 0.78, w, h * 0.22);
    ctx.restore();
  }

  function drawWalkRoute(ctx) {
    if (!state || !movePath.length) return;
    ctx.save();
    ctx.strokeStyle = "rgba(59, 79, 64, .38)";
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(state.player.x, state.player.y);
    for (let i = 0; i < movePath.length; i++) ctx.lineTo(movePath[i].x, movePath[i].y);
    ctx.stroke();
    ctx.strokeStyle = "rgba(224, 186, 109, .92)";
    ctx.lineWidth = 1.05;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.moveTo(state.player.x, state.player.y);
    for (let i = 0; i < movePath.length; i++) ctx.lineTo(movePath[i].x, movePath[i].y);
    ctx.stroke();
    ctx.setLineDash([]);
    const end = movePath[movePath.length - 1];
    ctx.fillStyle = "rgba(168, 71, 50, .9)";
    ctx.strokeStyle = "rgba(249, 241, 225, .9)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(end.x, end.y, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawQuestBeacon(ctx, now, timeInfo) {
    const target = getQuestTargetPoi();
    if (!target) return;
    const visible = isOnScreen(target.x, target.y, 180);
    if (!visible) return;
    const distance = dist(state.player.x, state.player.y, target.x, target.y);
    const t = now / 1000;
    ctx.save();
    const ui = screenUiScale();
    ctx.translate(target.x, target.y);
    ctx.scale(ui, ui);
    ctx.translate(-target.x, -target.y);
    const baseY = target.y - 12;
    const grad = ctx.createLinearGradient(target.x, baseY - 150, target.x, baseY + 18);
    grad.addColorStop(0, "rgba(224,178,94,0)");
    grad.addColorStop(0.5, "rgba(224,178,94,.18)");
    grad.addColorStop(1, "rgba(224,178,94,.05)");
    ctx.fillStyle = grad;
    if (distance > 150) ctx.fillRect(target.x - 16, baseY - 150, 32, 170);
    ctx.strokeStyle = "rgba(172,112,49,.42)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 7]);
    ctx.beginPath();
    ctx.arc(target.x, target.y + 1, 20 + Math.sin(t * 2.2) * 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    if (distance > 150) {
      ctx.fillStyle = "rgba(173,71,50,.88)";
      ctx.beginPath();
      const bob = Math.sin(t * 2.4) * 3;
      const ly = baseY - 158 + bob;
      ctx.moveTo(target.x, ly - 12);
      ctx.lineTo(target.x + 9, ly);
      ctx.lineTo(target.x, ly + 12);
      ctx.lineTo(target.x - 9, ly);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#f8efdb";
      ctx.font = '600 10px "Songti SC","SimSun",serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("往", target.x, ly + 0.5);
      if (distance < 300) {
        ctx.font = '500 9px "PingFang SC","Microsoft YaHei",sans-serif';
        const label = target.short || target.name;
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = "rgba(246,239,224,.94)";
        rrPath(ctx, target.x - tw / 2 - 7, baseY - 182 - 12, tw + 14, 18, 9);
        ctx.fill();
        ctx.strokeStyle = "rgba(81,91,69,.35)";
        ctx.lineWidth = 0.7;
        ctx.stroke();
        ctx.fillStyle = "#52614f";
        ctx.fillText(label, target.x, baseY - 183 - 3);
      }
    }
    ctx.restore();
  }

  function drawPoiMarkers(ctx, now, timeInfo) {
    const t = now / 1000;
    const target = getQuestTargetPoi();
    // 空间分桶预筛（原实现每帧遍历全部 POI，再用屏幕坐标过滤）：
    // 屏幕可见范围对应的世界半径之外不可能被绘制，直接不遍历。
    const pp = state.player;
    const viewR = Math.hypot(window.innerWidth, window.innerHeight) / 2 / Math.max(0.2, cam.zoom) + 220;
    const idxs = queryPoiGrid(pp.x, pp.y, viewR);
    for (let k = 0; k < idxs.length; k++) {
      const poi = D.POIS[idxs[k]];
      if (!poi) continue;
      if (!poiVisible(poi)) continue;
      if (!isOnScreen(poi.x, poi.y, 200)) continue;
      const job = poi.kind === "job" ? D.JOBS[poi.jobId] : null;
      const known = !job || !!state.knownJobs[job.id];
      const locked = job && job.requires && !state.flags[job.requires];
      const d = dist(state.player.x, state.player.y, poi.x, poi.y);
      const isNearest = currentNearest && currentNearest.id === poi.id;
      const isTarget = target && target.id === poi.id;
      if (poi.kind === "transit" && !isNearest && !isTarget && d > 120) {
        // Distant stops live on the printed transit overlay; only nearby
        // entrances need a full floating marker.
        continue;
      }
      const ui = screenUiScale();
      ctx.save();
      ctx.translate(poi.x, poi.y);
      ctx.scale(ui, ui);
      ctx.translate(-poi.x, -poi.y);
      if (!known && !isNearest && !isTarget && poi.kind === "job") {
        // A faint possibility, not a full marker — exploration is the point.
        ctx.save();
        ctx.globalAlpha = 0.32;
        ctx.strokeStyle = "#6e7d69";
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(poi.x, poi.y - 22, 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
        ctx.restore();
        continue;
      }
      drawOnePoiMarker(ctx, poi, job, known, locked, isNearest, isTarget, d, t, timeInfo);
      ctx.restore();
    }
    // edges of delivery route
    if (state.activeDelivery) {
      const next = state.activeDelivery.stops.find(s => !s.done);
      if (next) {
        ctx.save();
        ctx.fillStyle = "rgba(172,71,50,.95)";
        ctx.font = '600 11px "Songti SC","SimSun",serif';
        ctx.textAlign = "center";
        ctx.fillText("下一单", next.x, next.y - 78);
        ctx.restore();
      }
    }
  }

  function drawOnePoiMarker(ctx, poi, job, known, locked, isNearest, isTarget, distance, t, timeInfo) {
    const tone = poi.tone || "paper";
    const colors = {
      paper: "#536455", gold: "#9b762f", warm: "#a45f45", red: "#a74030",
      green: "#476b56", ink: "#33443a", blue: "#386369"
    };
    const color = colors[tone] || colors.paper;
    const baseY = poi.y - 27;
    const bob = Math.sin(t * 2 + (poi.x + poi.y) * 0.01) * 1.2;
    const markerY = baseY - 13 + bob;
    ctx.save();
    // ground shadow
    ctx.fillStyle = "rgba(49,58,44,.16)";
    ctx.beginPath();
    ctx.ellipse(poi.x, poi.y + 2, 14, 4.5, 0, 0, Math.PI * 2);
    ctx.fill();

    if (isTarget) {
      ctx.strokeStyle = "rgba(178,118,50,.7)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(poi.x, poi.y + 1, 24 + Math.sin(t * 2.3) * 2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "rgba(178,118,50,.3)";
      ctx.beginPath();
      ctx.arc(poi.x, poi.y + 1, 30 + Math.sin(t * 2.3 + 1) * 3, 0, Math.PI * 2);
      ctx.stroke();
    }

    // little pointer stem
    ctx.strokeStyle = `rgba(63,75,59,.38)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(poi.x, markerY + 10);
    ctx.lineTo(poi.x, poi.y - 2);
    ctx.stroke();

    // marker disc
    const r = isNearest || isTarget ? 15 : (poi.kind === "transit" ? 10 : 13);
    if (isNearest || isTarget) {
      const glow = ctx.createRadialGradient(poi.x, markerY, 3, poi.x, markerY, r * 2.4);
      glow.addColorStop(0, isTarget ? "rgba(220,169,91,.24)" : "rgba(245,237,218,.42)");
      glow.addColorStop(1, "rgba(245,237,218,0)");
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(poi.x, markerY, r * 2.4, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = locked ? "rgba(240,233,219,.84)" : "rgba(249,243,231,.97)";
    ctx.strokeStyle = color;
    ctx.lineWidth = isNearest || isTarget ? 2 : 1.3;
    ctx.beginPath();
    ctx.arc(poi.x, markerY, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // inner ring
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.36;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.arc(poi.x, markerY, r - 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;

    // icon char
    ctx.fillStyle = color;
    ctx.font = `700 ${isTarget ? 13 : 12}px "Songti SC","STSong","SimSun",serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const glyph = locked ? "？" : (job && !known ? "?" : (poi.icon || "·"));
    ctx.fillText(glyph, poi.x, markerY + 0.5);

    // tiny schedule dot
    if (job) {
      const open = isJobOpenNow(job);
      ctx.fillStyle = open ? "#6d8e6a" : "rgba(97,91,72,.38)";
      ctx.beginPath();
      ctx.arc(poi.x + r - 1.5, markerY - r + 2, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // label
    const showLabel = isNearest || isTarget || (poi.kind === "transit" && distance < 75);
    if (showLabel) {
      const label = poi.kind === "job" && job ? (locked ? poi.name : `${job.name} · ${job.scheduleLabel}`) : poi.name;
      ctx.font = '500 9px "PingFang SC","Microsoft YaHei",sans-serif';
      const tw = Math.min(220, ctx.measureText(label).width);
      const lw = tw + 16;
      const lx = poi.x - lw / 2;
      // Put the active label above the pin so it does not sit on top of the
      // true-scale player standing at its base.
      const labelAbove = isNearest || isTarget;
      const ly = labelAbove ? markerY - r - 29 : markerY + r + 8;
      ctx.fillStyle = "rgba(247,241,229,.94)";
      rrPath(ctx, lx, ly, lw, 19, 3);
      ctx.fill();
      ctx.strokeStyle = "rgba(63,77,60,.3)";
      ctx.lineWidth = 0.7;
      ctx.stroke();
      ctx.fillStyle = "#435342";
      ctx.textAlign = "center";
      ctx.fillText(label, poi.x, ly + 10.2, 210);
      if (isNearest) {
        ctx.fillStyle = color;
        ctx.fillRect(lx + 5, ly + 7, 2, 5);
      }
      if (locked) {
        ctx.fillStyle = "rgba(119,92,58,.8)";
        ctx.font = '400 8px "PingFang SC","Microsoft YaHei",sans-serif';
        ctx.fillText("需要门路", poi.x, labelAbove ? ly - 6 : ly + 31);
      }
    }
    ctx.restore();
  }

  function drawPlayer(ctx, now, timeInfo) {
    const p = state.player;
    if (!p) return;
    const t = now / 1000;
    const moving = p.moving;
    const phase = p.walkPhase;
    const bob = moving ? Math.sin(phase * 2) * 1.2 : Math.sin(t * 1.5) * 0.5;
    const facing = p.facing || 0;
    const fx = Math.cos(facing);
    const fy = Math.sin(facing);
    const left = fx < -0.2;
    const right = fx > 0.2;
    const up = fy < -0.45;
    const down = fy > 0.45;

    ctx.save();
    ctx.translate(p.x, p.y);

    // A screen-sized locator stays readable even though the actual figure is
    // only 1.8 m tall on a metre-accurate map.
    const ui = screenUiScale();
    ctx.save();
    ctx.scale(ui, ui);
    const locator = ctx.createRadialGradient(0, 1, 2, 0, 1, 20);
    locator.addColorStop(0, "rgba(232,192,111,.35)");
    locator.addColorStop(0.55, "rgba(232,192,111,.13)");
    locator.addColorStop(1, "rgba(232,192,111,0)");
    ctx.fillStyle = locator;
    ctx.beginPath();
    ctx.ellipse(0, 1, 20, 11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(169,111,50,.8)";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.ellipse(0, 1, 12, 5.6, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(250,241,220,.72)";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.ellipse(0, 1, 8.5, 3.8, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    const bodyScale = playerBodyScale();
    ctx.scale(bodyScale, bodyScale);
    // shadow
    ctx.fillStyle = "rgba(35,43,32,.26)";
    ctx.beginPath();
    ctx.ellipse(1, 2, 13, 5.4, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.translate(0, bob);

    // legs
    const legSwing = moving ? Math.sin(phase) * 4.4 : 0;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#33443e";
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    ctx.moveTo(-3.2, -13);
    ctx.lineTo(-4.2 + legSwing, -1);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(3.2, -13);
    ctx.lineTo(4.2 - legSwing, -1);
    ctx.stroke();
    // shoes
    ctx.fillStyle = "#ece1c9";
    ctx.beginPath(); ctx.ellipse(-4.4 + legSwing, -0.2, 3.1, 1.8, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(4.4 - legSwing, -0.2, 3.1, 1.8, 0, 0, Math.PI * 2); ctx.fill();

    // backpack (behind)
    if (!down) {
      ctx.fillStyle = "#7d6044";
      rrPath(ctx, -7 + fx * 2, -27 - (up ? 0 : 1), 14, 15, 4);
      ctx.fill();
      ctx.strokeStyle = "rgba(55,47,34,.35)";
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.strokeStyle = "rgba(233,218,188,.35)";
      ctx.beginPath(); ctx.moveTo(-5 + fx * 2, -24); ctx.lineTo(5 + fx * 2, -24); ctx.stroke();
    }

    // torso jacket
    ctx.fillStyle = "#446d5c";
    ctx.beginPath();
    ctx.moveTo(-7.5, -27);
    ctx.quadraticCurveTo(-9, -17, -7, -11.5);
    ctx.quadraticCurveTo(0, -9, 7, -11.5);
    ctx.quadraticCurveTo(9, -17, 7.5, -27);
    ctx.quadraticCurveTo(0, -29.5, -7.5, -27);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(35,54,45,.5)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
    // jacket highlights and zipper
    ctx.strokeStyle = "rgba(198,217,191,.35)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(-5.4, -25); ctx.lineTo(-3.8, -14); ctx.stroke();
    ctx.strokeStyle = "rgba(32,48,40,.45)";
    ctx.beginPath(); ctx.moveTo(0, -26); ctx.lineTo(0, -13); ctx.stroke();
    // scarf/collar
    ctx.fillStyle = "#b3503b";
    ctx.beginPath();
    ctx.ellipse(0, -27, 5.5, 2.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(2.5, -26);
    ctx.lineTo(5, -20);
    ctx.lineTo(3, -19.5);
    ctx.lineTo(0.8, -25);
    ctx.closePath();
    ctx.fill();

    // arms
    const armSwing = moving ? Math.sin(phase + Math.PI) * 3.4 : 0;
    ctx.strokeStyle = "#3b5e50";
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.moveTo(-6.8, -23);
    ctx.lineTo(-9 + armSwing, -14);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(6.8, -23);
    ctx.lineTo(9 - armSwing, -14);
    ctx.stroke();
    ctx.fillStyle = "#c39b79";
    ctx.beginPath(); ctx.arc(-9 + armSwing, -13.4, 1.8, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(9 - armSwing, -13.4, 1.8, 0, Math.PI * 2); ctx.fill();

    // head
    const headX = fx * 1.6;
    const headY = -34.5;
    ctx.fillStyle = "#d5ae87";
    ctx.beginPath(); ctx.arc(headX, headY, 7.1, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "rgba(71,53,39,.32)";
    ctx.lineWidth = 0.7;
    ctx.stroke();
    // hair
    ctx.fillStyle = "#29322c";
    ctx.beginPath();
    if (up) {
      ctx.arc(headX, headY, 7.4, 0, Math.PI * 2);
    } else {
      ctx.arc(headX, headY - 0.8, 7.4, Math.PI * 1.04, Math.PI * 1.96);
      ctx.quadraticCurveTo(headX + 5.2, headY - 1, headX + 4.7, headY + 2.5);
      ctx.quadraticCurveTo(headX + 1, headY - 0.6, headX - 2.5, headY + 1.7);
      ctx.quadraticCurveTo(headX - 5.6, headY + 2.2, headX - 6.9, headY + 0.4);
      ctx.closePath();
    }
    ctx.fill();
    if (!up) {
      // fringe
      ctx.fillStyle = "#29322c";
      ctx.beginPath();
      ctx.moveTo(headX - 6.2, headY - 2.2);
      ctx.quadraticCurveTo(headX - 2.4, headY - 5.8, headX + 1.8, headY - 3);
      ctx.quadraticCurveTo(headX - 1, headY - 1.6, headX - 3.8, headY - 0.2);
      ctx.closePath();
      ctx.fill();
      // face features, offset by direction
      const eyeBaseY = headY + 0.5;
      const eyeOffset = down ? 0 : -0.2;
      ctx.fillStyle = "#483a2e";
      const eyeSpread = left || right ? 1.8 : 2.5;
      const eyeShift = left ? -1.2 : right ? 1.2 : 0;
      ctx.beginPath(); ctx.arc(headX + eyeShift - eyeSpread, eyeBaseY + eyeOffset, 0.85, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(headX + eyeShift + eyeSpread, eyeBaseY + eyeOffset, 0.85, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "rgba(137,87,65,.5)";
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(headX + eyeShift - 1.3, headY + 3.2);
      ctx.quadraticCurveTo(headX + eyeShift, headY + 3.8, headX + eyeShift + 1.3, headY + 3.2);
      ctx.stroke();
    }
    // shoulder strap
    ctx.strokeStyle = "rgba(94,68,44,.8)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(-5, -27);
    ctx.lineTo(2.5, -12);
    ctx.stroke();
    ctx.restore();

    // umbrella in the rain
    if (state.weather === "rain" && hasItem("umbrella")) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(bodyScale, bodyScale);
      ctx.translate(0, -34);
      ctx.strokeStyle = "#395343";
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(0, -11); ctx.lineTo(0, 9); ctx.stroke();
      const canopy = ctx.createLinearGradient(-20, -22, 20, -10);
      canopy.addColorStop(0, "rgba(164,79,57,.94)");
      canopy.addColorStop(1, "rgba(126,55,43,.94)");
      ctx.fillStyle = canopy;
      ctx.beginPath();
      ctx.arc(0, -11, 22, Math.PI, 0);
      ctx.quadraticCurveTo(10, -5, 0, -8);
      ctx.quadraticCurveTo(-10, -5, -22, -11);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "rgba(250,238,216,.28)";
      ctx.lineWidth = 0.7;
      for (let i = -2; i <= 2; i++) {
        ctx.beginPath();
        ctx.moveTo(0, -11);
        ctx.lineTo(i * 10, -11 - Math.sqrt(Math.max(1, 21 * 21 - (i * 10) ** 2)));
        ctx.stroke();
      }
      ctx.restore();
    }

    // A screen-sized paper label makes the true-scale figure findable while
    // keeping the body itself at 1.8 metres.
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(ui, ui);
    const nameBob = Math.sin(t * 1.5) * 0.7;
    ctx.font = '600 8px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const labelW = 25;
    ctx.fillStyle = "rgba(249,242,228,.94)";
    ctx.strokeStyle = "rgba(71,87,65,.4)";
    ctx.lineWidth = 0.7;
    rrPath(ctx, -labelW / 2, -50 + nameBob, labelW, 13, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "rgba(45,63,48,.9)";
    ctx.fillText("阿远", 0, -43.2 + nameBob);
    // little pointer to the actual body
    ctx.fillStyle = "rgba(249,242,228,.94)";
    ctx.beginPath();
    ctx.moveTo(-2.6, -38 + nameBob);
    ctx.lineTo(2.6, -38 + nameBob);
    ctx.lineTo(0, -34.6 + nameBob);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function spawnDust(x, y) {
    dustParticles.push({
      id: particleId++,
      x: x + (Math.random() - 0.5) * 3,
      y: y + 0.7,
      vx: (Math.random() - 0.5) * 4,
      vy: -1.5 - Math.random() * 2.5,
      life: 0.5 + Math.random() * 0.3,
      max: 0.8,
      r: 0.35 + Math.random() * 0.8
    });
  }

  function updateDust(dt) {
    dustParticles.forEach(p => {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 16 * dt;
      p.vx *= 0.96;
    });
    dustParticles = dustParticles.filter(p => p.life > 0);
  }

  function drawDust(ctx) {
    ctx.save();
    dustParticles.forEach(p => {
      ctx.globalAlpha = clamp(p.life / p.max, 0, 1) * 0.28;
      ctx.fillStyle = "#5d5442";
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();
  }

  function rrPath(ctx, x, y, w, h, r) {
    const rad = Math.min(r || 0, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function isOnScreen(wx, wy, pad) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const sx = (wx - cam.x) * cam.zoom + w / 2;
    const sy = (wy - cam.y) * cam.zoom + h / 2;
    return sx > -pad && sx < w + pad && sy > -pad && sy < h + pad;
  }

  // Delivery markers are drawn by the job system if active.
  function drawDeliveryMarkers(ctx, now) {
    if (!state || !state.activeDelivery) return;
    const ad = state.activeDelivery;
    const t = now / 1000;
    ad.stops.forEach((stop, i) => {
      if (stop.done) return;
      if (stop.returnToStation && ad.deliveries < 3) return;
      const current = ad.stops.findIndex(s => !s.done && (!s.returnToStation || ad.deliveries >= 3)) === i;
      if (!isOnScreen(stop.x, stop.y, 120)) return;
      ctx.save();
      const ui = screenUiScale();
      ctx.translate(stop.x, stop.y);
      ctx.scale(ui, ui);
      ctx.translate(-stop.x, -stop.y);
      const r = current ? 17 + Math.sin(t * 3) * 1.5 : 12;
      ctx.fillStyle = "rgba(173,71,50,.16)";
      ctx.beginPath(); ctx.arc(stop.x, stop.y, r + 10, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "rgba(247,240,226,.96)";
      ctx.strokeStyle = "#a84632";
      ctx.lineWidth = current ? 2 : 1;
      ctx.beginPath(); ctx.arc(stop.x, stop.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#9a3d2c";
      ctx.font = '700 12px "Songti SC","SimSun",serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(stop.returnToStation ? "回" : String(i + 1), stop.x, stop.y + 0.5);
      ctx.fillStyle = "rgba(247,241,228,.94)";
      ctx.font = '500 9px "PingFang SC","Microsoft YaHei",sans-serif';
      const label = stop.returnToStation ? "回跑腿站" : stop.label;
      const tw = ctx.measureText(label).width + 14;
      rrPath(ctx, stop.x - tw / 2, stop.y + r + 7, tw, 18, 3);
      ctx.fill();
      ctx.fillStyle = "#554a37";
      ctx.fillText(label, stop.x, stop.y + r + 16);
      ctx.restore();
    });
  }

  // ---------------------------------------------------------
  // Interaction event handlers
  // ---------------------------------------------------------
  function onKeyDown(e) {
    if (e && e.repeat) {
      if (dialogueOpen || modalOpen) return;
    }
    if (!e) return;
    const key = (e.key || "").toLowerCase();
    if (dialogueOpen) {
      if (key === "escape") {
        endDialogue();
        e.preventDefault();
        return;
      }
      if (!typeDone && (key === " " || key === "enter" || /^[1-4]$/.test(key))) {
        finishTyping();
        e.preventDefault();
        return;
      }
      if (/^[1-4]$/.test(key)) {
        const btn = dom.dialogueOptions.querySelectorAll(".dialogue-option")[Number(key) - 1];
        if (btn && !btn.disabled) btn.click();
        e.preventDefault();
      }
      return;
    }
    if (modalOpen) {
      if (key === "escape" && modalDismissible) {
        closeModal();
        e.preventDefault();
      }
      return;
    }
    if (key === "escape" && interiorMode) {
      leaveInterior();
      e.preventDefault();
      return;
    }
    if (key === "escape" && viewLocked) {
      // 本次 Esc 只释放鼠标；下一次 Esc 才打开菜单
      releasePointerLock();
      e.preventDefault();
      return;
    }
    if (key === "escape" && fpActive() && performance.now() - lastUnlockAt < 400) {
      // 浏览器自身用 Esc 解除了锁定：同一次按键不再打开菜单
      e.preventDefault();
      return;
    }
    if (key === "escape" && minimapExpanded) {
      setMinimapExpanded(false);
      e.preventDefault();
      return;
    }
    if (!isWorldActive()) return;
    if (key === "v" && !interiorMode) {
      thirdPerson = !thirdPerson;
      showToast(thirdPerson ? "第三人称" : "第一人称", thirdPerson ? "按 V 回到第一人称。" : "低头可以看见自己。", "info", 2000);
      e.preventDefault();
      return;
    }
    if (key === "shift") {
      runHeld = true;
      return;
    }
    if (key === " " || key === "spacebar") {
      if (!e.repeat) tryJump();
      e.preventDefault();
      return;
    }
    if (key === "c" && !e.repeat) {
      crouchToggle = !crouchToggle;
      syncCrouchBtn();
      e.preventDefault();
      return;
    }
    if (key === "control") {
      crouchHeld = true;
      syncCrouchBtn();
      return;
    }
    if (interiorMode) {
      if (key === "e" || key === "enter") {
        interactInterior();
        e.preventDefault();
        return;
      }
      if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(key)) {
        keys.add(key);
        e.preventDefault();
      }
      return;
    }
    if (key === "e" || key === "enter") {
      interactNearest();
      e.preventDefault();
      return;
    }
    if (key === "m") {
      openJournal("quest");
      e.preventDefault();
      return;
    }
    if (key === "b") {
      openBag();
      e.preventDefault();
      return;
    }
    if (key === "h" || key === "?") {
      openHelpModal();
      e.preventDefault();
      return;
    }
    if (key === "escape") {
      openMenuModal();
      e.preventDefault();
      return;
    }
    if (key === "+" || key === "=") {
      cam.targetZoom = clamp(cam.targetZoom + 0.12, 1.15, 4.5);
      e.preventDefault();
      return;
    }
    if (key === "-" || key === "_") {
      cam.targetZoom = clamp(cam.targetZoom - 0.12, 1.15, 4.5);
      e.preventDefault();
      return;
    }
    if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(key)) {
      if (key === "w" && !e.repeat) {
        const now = performance.now();
        const gap = now - lastWTap;
        if (wReleased && gap > 0 && gap < 300) runToggle = !runToggle;
        lastWTap = now;
        wReleased = false;
      }
      keys.add(key);
      e.preventDefault();
    }
  }

  function onKeyUp(e) {
    if (!e) return;
    const key = (e.key || "").toLowerCase();
    keys.delete(key);
    if (key === "shift") runHeld = false;
    if (key === "w") wReleased = true;
    if (key === "control") { crouchHeld = false; syncCrouchBtn(); }
  }

  function onWheel(e) {
    if (!isWorldActive()) return;
    e.preventDefault();
    if (fpActive() || interiorMode) return;
    const delta = e.deltaY > 0 ? -0.08 : 0.08;
    cam.targetZoom = clamp(cam.targetZoom + delta, 1.15, 4.5);
  }

  function onPointerDown(e) {
    if (!isWorldActive()) return;
    if (e.button !== undefined && e.button !== 0) return;
    clickStart = { x: e.clientX, y: e.clientY, id: e.pointerId };
    if (fpActive() && !viewLocked && e.pointerType !== "mouse") {
      lookDrag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      try { dom.worldCanvas.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
    }
  }

  function onPointerUp(e) {
    if (lookDrag && lookDrag.id === e.pointerId) lookDrag = null;
    if (!isWorldActive() || !clickStart) return;
    const start = clickStart;
    clickStart = null;
    if (start.id !== undefined && e.pointerId !== undefined && start.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 9) return;
    if (fpActive()) {
      // 主画布点击 = 锁定鼠标（触屏不依赖 Pointer Lock）
      if (!viewLocked && e.pointerType === "mouse") requestLock();
      return;
    }
    handleCanvasClick(e.clientX, e.clientY);
  }

  function onPointerMove(e) {
    if (!state || !isWorldActive()) {
      dom.worldCanvas.style.cursor = "default";
      return;
    }
    if (fpActive()) {
      if (lookDrag && lookDrag.id === e.pointerId) {
        applyLook((e.clientX - lookDrag.x) * 1.7, (e.clientY - lookDrag.y) * 1.7);
        lookDrag.x = e.clientX;
        lookDrag.y = e.clientY;
      }
      dom.worldCanvas.style.cursor = viewLocked ? "none" : "default";
      return;
    }
    const rect = dom.worldCanvas.getBoundingClientRect();
    const wx = cam.x + (e.clientX - rect.left - window.innerWidth / 2) / cam.zoom;
    const wy = cam.y + (e.clientY - rect.top - window.innerHeight / 2) / cam.zoom;
    const ui = screenUiScale();
    const hit = 30 / cam.zoom;
    let hover = false;
    for (const poi of D.POIS) {
      if (!poiVisible(poi)) continue;
      if (dist(wx, wy, poi.x, poi.y - 40 * ui) < hit) { hover = true; break; }
    }
    dom.worldCanvas.style.cursor = hover ? "pointer" : "default";
  }

  function handleCanvasClick(clientX, clientY) {
    if (!state || !isWorldActive()) return;
    const rect = dom.worldCanvas.getBoundingClientRect();
    const wx = cam.x + (clientX - rect.left - window.innerWidth / 2) / cam.zoom;
    const wy = cam.y + (clientY - rect.top - window.innerHeight / 2) / cam.zoom;
    let chosen = null;
    let best = (window.innerWidth < 760 ? 36 : 30) / cam.zoom;
    const ui = screenUiScale();
    D.POIS.forEach(poi => {
      if (!poiVisible(poi)) return;
      const d = dist(wx, wy, poi.x, poi.y - 40 * ui);
      if (d < best) { best = d; chosen = poi; }
    });
    if (chosen) {
      if (dist(state.player.x, state.player.y, chosen.x, chosen.y) <= INTERACT_RANGE) {
        handlePoi(chosen);
      } else {
        walkTowardPoi(chosen);
      }
      return;
    }
    if (M.isWater(wx, wy)) {
      showToast("前面是珠江", "过江要走桥，或者沿着岸边走。", "info");
      return;
    }
    setMoveTarget(wx, wy, null);
  }

  function bindJoystick() {
    if (!dom.joystick) return;
    const knob = dom.joystickKnob;
    const radius = 33;
    const reset = () => {
      touchVector = { x: 0, y: 0 };
      joystickPointer = null;
      if (knob) knob.style.transform = "translate(0,0)";
    };
    dom.joystick.addEventListener("pointerdown", (e) => {
      if (!isWorldActive()) return;
      e.preventDefault();
      joystickPointer = e.pointerId;
      dom.joystick.setPointerCapture(e.pointerId);
      moveJoystick(e);
    });
    dom.joystick.addEventListener("pointermove", (e) => {
      if (joystickPointer === e.pointerId) moveJoystick(e);
    });
    dom.joystick.addEventListener("pointerup", reset);
    dom.joystick.addEventListener("pointercancel", reset);
    function moveJoystick(e) {
      const rect = dom.joystick.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      let dx = e.clientX - cx;
      let dy = e.clientY - cy;
      const d = Math.hypot(dx, dy);
      if (d > radius) {
        dx = dx / d * radius;
        dy = dy / d * radius;
      }
      const len = Math.hypot(dx, dy);
      touchVector = { x: dx / radius, y: dy / radius };
      if (len < 6) touchVector = { x: 0, y: 0 };
      knob.style.transform = `translate(${dx}px,${dy}px)`;
    }
  }

  function stopTouchJoystick() {
    touchVector = { x: 0, y: 0 };
    if (dom.joystickKnob) dom.joystickKnob.style.transform = "translate(0,0)";
  }

  // =========================================================
  // Toasts
  // =========================================================
  function showToast(title, body, type, duration) {
    if (!dom.toastStack) return;
    type = type || "info";
    duration = duration || 4000;
    if (window.Audio3D) {
      if (type === "danger") Audio3D.play("warn");
      else if (type === "discovery") Audio3D.play("discover");
      else if (type === "money") Audio3D.play("coin");
      else if (type === "success") Audio3D.play("quest");
      else if (type === "work") Audio3D.play("ui");
    }
    const maxToasts = window.innerWidth < 760 ? 2 : 4;
    while (dom.toastStack.children.length >= maxToasts) {
      dom.toastStack.removeChild(dom.toastStack.firstElementChild);
    }
    const icons = {
      info: "i-leaf", danger: "i-heart", money: "i-coin", discovery: "i-spark",
      work: "i-work", success: "i-spark"
    };
    const el = document.createElement("div");
    el.className = "toast " + type;
    el.innerHTML = `<svg><use href="#${icons[type] || "i-leaf"}"/></svg><div><strong>${escapeHTML(title)}</strong>${body ? `<em>${escapeHTML(body)}</em>` : ""}</div>`;
    dom.toastStack.appendChild(el);
    const timeout = window.setTimeout(() => {
      el.classList.add("leaving");
      window.setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 320);
    }, duration);
    el._timeout = timeout;
  }

  // =========================================================
  // Modal helpers
  // =========================================================
  function modalHead(kicker, title, sub, showClose) {
    return `<div class="modal-head">
      <div class="modal-head-text">
        <p class="modal-kicker">${escapeHTML(kicker)}</p>
        <h2 class="modal-title">${escapeHTML(title)}</h2>
        ${sub ? `<p class="modal-sub">${escapeHTML(sub)}</p>` : ""}
      </div>
      ${showClose === false ? "" : `<button class="modal-close" data-close aria-label="关闭"><svg><use href="#i-close"/></svg></button>`}
    </div>`;
  }

  function openModal(html, options) {
    options = options || {};
    // If there is already a modal, close it without invoking state-changing actions.
    if (modalOpen) {
      if (modalCleanup) {
        try { modalCleanup(); } catch (err) { console.warn(err); }
      }
      modalCleanup = null;
    }
    if (options.beforeOpen) options.beforeOpen();
    releasePointerLock();
    keys.clear();
    if (state) { state.player.moving = false; movePath = []; pendingPoiId = null; }
    if (fpActive()) View3D.setRoute([]);
    modalDismissible = options.dismissible !== false;
    stopTouchJoystick();
    dom.modalContent.className = "modal-content " + (options.className || "");
    dom.modalContent.innerHTML = html;
    dom.modalLayer.classList.remove("is-hidden");
    modalOpen = true;
    if (window.Audio3D) Audio3D.play("ui");
    modalCleanup = options.onClose || null;
    dom.modalContent.scrollTop = 0;
    currentNearest = null;
    updateInteractionHint();
    updateFpsUi();
    if (options.onMount || dom.modalContent.querySelector(".diorama-canvas")) {
      const mountRoot = dom.modalContent.firstElementChild;
      requestAnimationFrame(() => {
        // 弹窗内容可能已被新的弹窗替换：旧挂载回调直接跳过
        if (!modalOpen || dom.modalContent.firstElementChild !== mountRoot) return;
        try { drawDioramas(dom.modalContent); } catch (err) { console.warn("Diorama draw failed", err); }
        if (options.onMount) {
          try { options.onMount(dom.modalContent); } catch (err) {
            const kicker = dom.modalContent.querySelector(".modal-kicker");
            console.error("Modal mount failed [" + (kicker ? kicker.textContent : "?") + "]", err && err.stack || err);
          }
        }
      });
    }
  }

  function closeModal(silent) {
    if (!modalOpen) return;
    if (!silent && window.Audio3D) Audio3D.play("close");
    jmCancelPendingRender();
    const cleanup = modalCleanup;
    modalCleanup = null;
    modalOpen = false;
    modalDismissible = true;
    dom.modalLayer.classList.add("is-hidden");
    dom.modalContent.innerHTML = "";
    dom.modalContent.className = "modal-content";
    activeMini = null;
    if (cleanup) {
      try { cleanup(); } catch (err) { console.warn(err); }
    }
    lastFrame = performance.now();
    if (!silent && state) {
      currentNearest = findNearestPoi(INTERACT_RANGE);
      updateInteractionHint();
      updateHUD(true);
    }
    updateFpsUi();
  }

  // =========================================================
  // Dialogue
  // =========================================================
  function startDialogue(config) {
    if (!config) return;
    if (modalOpen) closeModal(true);
    dialogueToken += 1;
    const myToken = dialogueToken;
    dialogueConfig = config;
    dialogueOpen = true;
    releasePointerLock();
    keys.clear();
    if (state) { state.player.moving = false; movePath = []; pendingPoiId = null; }
    if (fpActive()) View3D.setRoute([]);
    stopTouchJoystick();
    const speaker = config.speaker || { name: "阿远", role: "一个刚到广州的年轻人", initial: "我", tone: "ink" };
    const initial = speaker.initial || speaker.name.slice(0, 1);
    dom.dialogueName.textContent = speaker.name;
    dom.dialogueRole.textContent = speaker.role || "";
    dom.dialoguePortrait.innerHTML = `<span>${escapeHTML(initial)}</span>`;
    const wrap = dom.dialoguePortrait.closest(".portrait-wrap");
    if (wrap) wrap.dataset.tone = speaker.tone || "ink";
    dom.btnDialogueClose.style.display = config.hideClose ? "none" : "";
    dom.dialogueOptions.innerHTML = "";
    dom.dialogueLayer.classList.remove("is-hidden");
    currentNearest = null;
    updateInteractionHint();
    updateFpsUi();
    const text = config.text || "";
    if (window.Audio3D) Audio3D.speak(text, speaker);
    dom.dialogueText.textContent = "";
    dom.dialogueText.classList.add("is-typing");
    dom.dialogueOptions.style.opacity = "0";
    dom.dialogueOptions.style.pointerEvents = "none";
    typeDone = false;
    typingText = text;
    typingIndex = 0;
    if (typingGuard) window.clearTimeout(typingGuard);
    typeDoneCallback = () => {
      if (dialogueToken !== myToken) return;
      typeDone = true;
      if (typingTimer) window.clearTimeout(typingTimer);
      if (typingGuard) window.clearTimeout(typingGuard);
      typingTimer = null;
      typingGuard = null;
      dom.dialogueText.textContent = typingText;
      dom.dialogueText.classList.remove("is-typing");
      dom.dialogueOptions.style.opacity = "";
      dom.dialogueOptions.style.pointerEvents = "";
      buildDialogueOptions(config);
    };
    if (text.length === 0) {
      typeDoneCallback();
      return;
    }
    typingGuard = window.setTimeout(() => {
      if (dialogueToken === myToken && !typeDone) finishTyping();
    }, 1900);
    const tick = () => {
      if (dialogueToken !== myToken || !dialogueOpen) return;
      const stepSize = text.length > 150 ? 3 : text.length > 70 ? 2 : 1;
      typingIndex += stepSize + (Math.random() < 0.25 ? 1 : 0);
      if (typingIndex >= text.length) {
        typeDoneCallback();
        return;
      }
      dom.dialogueText.textContent = text.slice(0, typingIndex);
      const ch = text[typingIndex - 1] || "";
      const delay = /[。！？…]/.test(ch) ? 28 : /[，、：；]/.test(ch) ? 15 : 8;
      typingTimer = window.setTimeout(tick, delay);
    };
    typingTimer = window.setTimeout(tick, 30);
  }

  function finishTyping() {
    if (typeDone) return;
    if (typingTimer) window.clearTimeout(typingTimer);
    if (typingGuard) window.clearTimeout(typingGuard);
    typingTimer = null;
    typingGuard = null;
    if (typeDoneCallback) typeDoneCallback();
  }

  function buildDialogueOptions(config) {
    dom.dialogueOptions.innerHTML = "";
    let options = config.options;
    if (!options || !options.length) {
      options = [{ label: "……", tag: "" }];
    }
    options.forEach((opt, index) => {
      if (!opt) return;
      const btn = document.createElement("button");
      const locked = typeof opt.disabled === "function" ? opt.disabled() : !!opt.disabled;
      btn.className = "dialogue-option" + (locked ? " locked" : "") + (opt.danger ? " danger" : "");
      btn.disabled = !!locked;
      btn.innerHTML = `<span class="option-no">${index + 1}</span><span>${escapeHTML(opt.label)}</span>${opt.tag ? `<span class="option-tag">${escapeHTML(opt.tag)}</span>` : ""}`;
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        let result;
        const configBeforeClick = dialogueConfig;
        try {
          result = opt.action ? opt.action() : undefined;
        } catch (err) {
          console.error("Dialogue action failed", err);
        }
        if (!dialogueOpen) return;
        if (dialogueConfig !== configBeforeClick) return;
        if (result && result._dialogue) {
          startDialogue(result);
          return;
        }
        if (result === false) return;
        if (opt.next) {
          startDialogue(opt.next);
          return;
        }
        endDialogue();
      });
      dom.dialogueOptions.appendChild(btn);
    });
  }

  function endDialogue(silent) {
    if (!dialogueOpen) return;
    if (window.Audio3D) Audio3D.stopSpeech();
    const config = dialogueConfig;
    dialogueOpen = false;
    dialogueConfig = null;
    dialogueToken += 1;
    if (typingTimer) window.clearTimeout(typingTimer);
    if (typingGuard) window.clearTimeout(typingGuard);
    typingTimer = null;
    typingGuard = null;
    typeDone = true;
    dom.dialogueLayer.classList.add("is-hidden");
    dom.dialogueOptions.innerHTML = "";
    lastFrame = performance.now();
    updateFpsUi();
    if (!silent && config && config.onClose) {
      try { config.onClose(); } catch (err) { console.error(err); }
    }
  }

  function dialogueLine(speaker, text, options, onClose) {
    return { _dialogue: true, speaker, text, options, onClose };
  }

  // =========================================================
  // Intro
  // =========================================================
  function openIntro() {
    state.started = false;
    const html = `
      <div class="intro-hero">
        <p class="intro-chapter">第一章 · 落脚</p>
        <h2>广州站，<br>早上八点</h2>
        <p class="intro-date">第一日 · 晴 · 29°C · 人潮正在散去</p>
      </div>
      <div class="intro-body">
        <div class="intro-scroll">
          <p class="intro-prose">你叫阿远，二十三岁，粤北小城人。阿妈在镇上开早餐店，你从小帮手，最拿手的是拉肠粉。现在，全部家当装在一只旧登山包里：两件换洗衣物、一件阿妈织的旧毛衣、一部屏幕裂了角的手机，还有 <strong>四百二十块钱</strong>。</p>
          <p class="intro-prose" style="margin-top:14px;">绿皮火车坐了一夜。站前广场上，有人拖着箱子跑，有人举着“住宿”的纸牌，有人在电话里大声讲着你听不太懂的粤语。城市像一台刚启动的机器，而你还不知道自己的位置在哪里。</p>
          <div class="intro-quote">“先落脚，再讲以后。”<small>—— 你在火车上对自己说</small></div>
          <div class="intro-stats">
            <div class="intro-stat"><span>现金</span><b>¥420</b></div>
            <div class="intro-stat"><span>生命</span><b>100</b></div>
            <div class="intro-stat"><span>需要</span><b>一个床位</b></div>
            <div class="intro-stat"><span>口袋里的纸条</span><b>“石牌村，陈姨”</b></div>
          </div>
          <p class="modal-note">生存规则：饱食归零会持续扣生命；淋雨、吃坏东西、熬夜会生病；病要花钱治。生命跌到 <b>20</b> 就会倒下。城市按真实步速运转：步行 <b>1.5 m/s</b>；路远时，找“铁 / 巴”站牌乘公交或地铁。</p>
        </div>
        <div class="intro-actions">
          <span class="intro-page">01 / 01 · 故事从这里开始</span>
          <button class="btn btn-primary btn-large" id="introGo"><span>走下站台</span><svg><use href="#i-arrow"/></svg></button>
        </div>
      </div>`;
    openModal(html, {
      className: "intro-modal",
      dismissible: false,
      onMount: (root) => {
        const go = root.querySelector("#introGo");
        if (go) go.addEventListener("click", finishIntro);
      }
    });
  }

  function finishIntro() {
    closeModal(true);
    state.started = true;
    state.phase = "playing";
    lastFrame = performance.now();
    saveGame(true);
    showToast("第一章 · 落脚", "去石牌村找陈姨；也可到广州站公交站乘 B1 直达。", "info", 6500);
    window.setTimeout(() => {
      if (isWorldActive()) {
        showToast("地图已放大 · 步行 1.5 m/s", "镜头拉近，人物保留可读大小。跟着脚下的金色光环和“阿远”名牌走；点击地图会绕开建筑，路远就找 铁 / 巴 站牌。", "info", 7200);
      }
    }, 4800);
  }

  // =========================================================
  // Help / menu
  // =========================================================
  function openHelpModal() {
    const html = `
      <div class="modal-sheet">
        ${modalHead("生存指南", "在广州，先学会活下去", "这是一座节奏很快的城，但它会给愿意慢慢走的人留位置。")}
        <div class="modal-body">
          <div class="help-grid">
            <div class="help-block">
              <h4><svg><use href="#i-heart"/></svg>三样东西</h4>
              <p><b>生命</b>：低于或等于 20 即失败。疾病与饥饿会持续扣血。</p>
              <p><b>饱食</b>：随时间下降，归零后持续掉血。去食店或行囊里吃东西。</p>
              <p><b>体力</b>：工作会消耗。回石牌村的住处睡一觉，或在长椅歇脚。</p>
            </div>
            <div class="help-block">
              <h4><svg><use href="#i-med"/></svg>疾病与恢复</h4>
              <p>淋雨、吃坏肚子、暴晒和熬夜都可能生病。买对症的药，或者去医院、诊所。病不会自己好，带病睡觉还会继续扣血。</p>
            </div>
            <div class="help-block">
              <h4><svg><use href="#i-coin"/></svg>怎么赚钱</h4>
              <p>留意地图上的圆形标记和“？”；和街坊聊天、看招工栏、走进没去过的街区，会发现不同的工作。工作有营业时间、体力要求，也有每日班次上限。</p>
              <p>街头的免费食物、问路、卖唱等机遇有短时冷却，短期内不会一直重复。</p>
            </div>
            <div class="help-block">
              <h4><svg><use href="#i-map"/></svg>认识这座城</h4>
              <p>走到地标附近会自动收集“城市切片”。见闻会进入手账，也是第三章的条件之一。第一次到的地方，值得停下来看看。</p>
            </div>
            <div class="help-block wide">
              <h4><svg><use href="#i-pin"/></svg>走路与乘车</h4>
              <p>全城步行固定为 <b>1.5 m/s</b>（游戏内移动速度，手感不变）。地图按真实经纬度压缩约 <b>1:10</b> 绘制，任务和手账上的距离一律显示为真实米/公里；镜头拉近、建筑和道路按米数放大，主地图人物保留可读大小。</p>
              <p>进入店铺、医院、住处或室内工作点时，会先看到一间<b>箱庭内景</b>：柜台、店员、门和“你”都在同一张剖面图里，再在下方办理具体事情。</p>
              <p>点击地面会自动绕开建筑，过江只走桥。地铁“铁”和公交“巴”站牌按 <kbd>E</kbd> 进站，车费从现金扣，车程会跳过站间步行。</p>
            </div>
            <div class="help-block wide">
              <h4><svg><use href="#i-work"/></svg>键位</h4>
              <div class="key-row"><span>步行（固定 1.5 m/s）</span><span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></span></div>
              <div class="key-row"><span>奔跑（约 3.6 m/s，耗体力）</span><span><kbd>Shift</kbd> 或双击 <kbd>W</kbd></span></div>
              <div class="key-row"><span>跳跃 / 蹲下（蹲下慢走）</span><span><kbd>空格</kbd><kbd>C</kbd> 或按住 <kbd>Ctrl</kbd></span></div>
              <div class="key-row"><span>交谈 / 互动 / 进站 / 上工</span><span><kbd>E</kbd></span></div>
              <div class="key-row"><span>城市手账（任务、见闻、全图）</span><span><kbd>M</kbd></span></div>
              <div class="key-row"><span>行囊 / 指南 / 菜单</span><span><kbd>B</kbd><kbd>H</kbd><kbd>Esc</kbd></span></div>
              <div class="key-row"><span>点击地图：自动避开建筑寻路；过江走桥。</span><span>鼠标 / 触屏</span></div>
            </div>
            <div class="help-warning"><b>记住：</b>赚钱是为了生活，不是反过来。先吃饭，再生病之前看医生，钱不够的时候，同福路有一间施粥铺。生命跌到 20，这一趟就结束了。</div>
          </div>
          <div class="modal-actions"><button class="btn btn-primary" data-close>知道了</button></div>
        </div>
      </div>`;
    openModal(html);
  }

  function openMenuModal() {
    if (!state) return;
    const html = `
      <div class="modal-sheet menu-panel">
        ${modalHead("暂停 · 歇一会儿", "城市还在转", `第 ${state.day} 天 · ${timeString(state.minuteOfDay)} · ${money(state.money)}`)}
        <div class="modal-body">
          <div class="menu-list">
            <button class="menu-btn" id="menuJournal"><span><svg><use href="#i-book"/></svg>城市手账</span><small>任务 · 见闻 · 全图</small></button>
            <button class="menu-btn" id="menuBag"><span><svg><use href="#i-bag"/></svg>打开行囊</span><small>食物、药与工具</small></button>
            <button class="menu-btn" id="menuHelp"><span><svg><use href="#i-help"/></svg>生存指南</span><small>规则与键位</small></button>
            <button class="menu-btn" id="menuSave"><span><svg><use href="#i-save"/></svg>保存进度</span><small>自动保存已开启</small></button>
            <button class="menu-btn" id="menuTitle"><span><svg><use href="#i-arrow"/></svg>保存并回到封面</span><small>下次继续上回</small></button>
          </div>
          <div class="menu-audio">
            <div class="menu-audio-row"><span>音乐</span><input type="range" id="menuMusic" min="0" max="100" value="${Math.round((state.settings ? state.settings.music : 0.6) * 100)}"></div>
            <div class="menu-audio-row"><span>音效</span><input type="range" id="menuSfx" min="0" max="100" value="${Math.round((state.settings ? state.settings.sfx : 0.8) * 100)}"></div>
            <label class="menu-audio-mute"><input type="checkbox" id="menuMute" ${state.settings && state.settings.muted ? "checked" : ""}> 静音</label>
            <label class="menu-audio-mute"><input type="checkbox" id="menuShadows" ${state.settings && state.settings.shadows ? "checked" : ""}> 光影（轻量阴影，低配可关）</label>
            <label class="menu-audio-mute"><input type="checkbox" id="menuVoice" ${state.settings && state.settings.voice !== false ? "checked" : ""}> 对话配音（中文语音）</label>
          </div>
          <div class="menu-save-state" id="menuSaveState">最近自动保存：${state.lastSaveAt ? new Date(state.lastSaveAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : "尚未保存"}<br>生命 ≤ 20 时游戏结束。请量力而行。</div>
        </div>
      </div>`;
    openModal(html, {
      onMount: (root) => {
        const closeAnd = (fn) => { closeModal(true); window.setTimeout(fn, 80); };
        root.querySelector("#menuJournal").addEventListener("click", () => closeAnd(() => openJournal("quest")));
        root.querySelector("#menuBag").addEventListener("click", () => closeAnd(() => openBag()));
        root.querySelector("#menuHelp").addEventListener("click", () => closeAnd(() => openHelpModal()));
        root.querySelector("#menuSave").addEventListener("click", () => saveGame(false));
        root.querySelector("#menuTitle").addEventListener("click", () => {
          saveGame(true);
          closeModal(true);
          showTitle();
        });
        const applyAudio = () => {
          const m = root.querySelector("#menuMusic");
          const s = root.querySelector("#menuSfx");
          const mu = root.querySelector("#menuMute");
          state.settings = state.settings || { music: 0.6, sfx: 0.8, muted: false };
          state.settings.music = (m ? Number(m.value) : 60) / 100;
          state.settings.sfx = (s ? Number(s.value) : 80) / 100;
          state.settings.muted = mu ? mu.checked : false;
          if (window.Audio3D) {
            Audio3D.unlock();
            Audio3D.setVolumes(state.settings.music, state.settings.sfx, state.settings.muted);
          }
          saveGame(true);
        };
        ["#menuMusic", "#menuSfx"].forEach(sel => {
          const el = root.querySelector(sel);
          if (el) el.addEventListener("input", applyAudio);
        });
        const mute = root.querySelector("#menuMute");
        if (mute) mute.addEventListener("change", applyAudio);
        const shadows = root.querySelector("#menuShadows");
        if (shadows) shadows.addEventListener("change", () => {
          state.settings = state.settings || {};
          state.settings.shadows = shadows.checked;
          if (fpActive()) View3D.setShadows(shadows.checked);
          saveGame(true);
        });
        const voice = root.querySelector("#menuVoice");
        if (voice) voice.addEventListener("change", () => {
          state.settings = state.settings || {};
          state.settings.voice = voice.checked;
          if (window.Audio3D) Audio3D.setVoiceEnabled(voice.checked);
          saveGame(true);
        });
      }
    });
  }

  // =========================================================
  // Time skip
  // =========================================================
  function timeSkip(config) {
    if (!state || transitioning) return;
    closeModal(true);
    if (dialogueOpen) endDialogue(true);
    transitioning = true;
    keys.clear();
    state.player.moving = false;
    stopTouchJoystick();
    releasePointerLock();
    updateFpsUi();
    dom.transitionKicker.textContent = config.kicker || "时间过去";
    dom.transitionTitle.textContent = config.title || "片刻之后";
    dom.transitionText.textContent = config.text || "";
    dom.transition.classList.add("active");
    const midTimer = window.setTimeout(() => {
      if (!state) return;
      if (config.before) config.before();
      if (state.phase === "playing") {
        advanceGameTime(config.minutes || 0, config.gameTimeOptions || {});
      }
      if (state.phase === "playing" && config.after) config.after();
      updateHUD(true);
      if (state.phase !== "playing") {
        transitioning = false;
        dom.transition.classList.remove("active");
      }
    }, 650);
    const endTimer = window.setTimeout(() => {
      dom.transition.classList.remove("active");
      transitioning = false;
      lastFrame = performance.now();
      if (state && state.phase === "playing" && config.onDone) config.onDone();
      updateHUD(true);
      updateFpsUi();
    }, config.duration || 1950);
    if (config.cleanupStore) config.cleanupStore.push(midTimer, endTimer);
  }

  // =========================================================
  // Endings
  // =========================================================
  function endGame(success, reason) {
    if (!state || endingOpen) return;
    endingOpen = true;
    if (window.Audio3D) Audio3D.play(success ? "win" : "lose");
    state.phase = success ? "won" : "lost";
    closeModal(true);
    endDialogue(true);
    transitioning = false;
    dom.transition.classList.remove("active");
    dom.modalLayer.classList.add("is-hidden");
    dom.dialogueLayer.classList.add("is-hidden");
    keys.clear();
    state.player.moving = false;
    if (interiorMode) leaveInterior();
    releasePointerLock();
    updateFpsUi();
    // 胜利结局保留存档（stallRented + ending 标记在档）：刷新/重进看到的是结局而不是"继续生活"，
    // 也不会因为存档被删而丢失"已经付过 ¥2500"的事实。失败结局仍按旧行为清档。
    const keepEndingSave = success && !!(state.flags && state.flags.stallRented);
    try {
      if (keepEndingSave) localStorage.setItem(SAVE_KEY, JSON.stringify(state));
      else localStorage.removeItem(SAVE_KEY);
    } catch (err) { /* noop */ }
    dom.endingScreen.classList.toggle("failure", !success);
    dom.endingScreen.classList.remove("is-hidden");
    dom.endingArt.innerHTML = endingArtSvg(success);
    const dc = discoveredCount();
    const jobs = uniqueJobCount();
    const totalEarned = state.stats.totalEarned;
    if (success) {
      dom.endingKicker.textContent = "CHAPTER THREE · 扎根";
      dom.endingTitle.innerHTML = "你在这座城，<br>有了一个位置";
      dom.endingSeal.textContent = "穗";
      const extra = dc >= 12 ? "你已经能分清老城的骑楼和新城的玻璃，能在巷子里找到最好吃的肠粉，也学会了在下雨前收衣服。" : dc >= 8 ? "你走过珠江两岸，认识了几条街，也有了几个会打招呼的人。" : "你还有很多地方没去，但你已经不再是那个在站前广场上发呆的人了。";
      dom.endingText.textContent = `文明路那间六平方米的小铺，卷闸门拉开时发出很响的一声。你把它擦干净，摆上几张折叠桌，在门口挂了一块手写的牌子：今日有肠粉。\n\n${extra}\n\n广州没有因为你来而改变，但从此以后，这座城市里有一盏灯，是你点亮的。`;
      dom.endingText.innerHTML = escapeHTML(dom.endingText.textContent).replace(/\n/g, "<br>");
    } else {
      dom.endingKicker.textContent = "THE CITY KEEPS MOVING";
      dom.endingTitle.innerHTML = "你没能<br>撑过这一段";
      dom.endingSeal.textContent = "歇";
      const cause = state.illness ? `病来得很慢，也很实在。你一直想着“再撑一撑”“再赚一点”，直到身体先替你做了决定。` : state.hunger <= 0 ? "你已经很久没吃过一顿正经饭了。城市的灯还是那么亮，只是离你越来越远。" : "你倒在人来人往的街头。路过的外卖车按了两下喇叭，又匆匆骑远。";
      dom.endingText.textContent = `${cause}\n\n在广州，停下并不是失败。真正要紧的，是在下一次听见身体的声音之前，先照顾好自己。\n\n也许你会再来一次。广州每天都有人来，也每天都有人离开。`;
      dom.endingText.innerHTML = escapeHTML(dom.endingText.textContent).replace(/\n/g, "<br>");
    }
    const stats = [
      ["生存", `${state.day} 天`],
      ["赚到", money(totalEarned)],
      ["出工", `${totalJobShifts()} 次 · ${jobs} 种`],
      ["见闻", `${dc} / ${TOTAL_DISCOVERIES}`]
    ];
    dom.endingStats.innerHTML = stats.map(([a, b]) => `<div class="ending-stat"><span>${a}</span><b>${escapeHTML(b)}</b></div>`).join("");
    dom.endingScreen.querySelector(".ending-actions").style.display = "";
    lastFrame = performance.now();
    updateHUD(true);
  }

  function endingArtSvg(success) {
    const rain = success ? "" : Array.from({ length: 38 }, (_, i) => {
      const x = 40 + (i * 137) % 1360;
      const y = 40 + (i * 91) % 760;
      return `<line x1="${x}" y1="${y}" x2="${x - 10}" y2="${y + 44}" stroke="rgba(203,180,158,.12)" stroke-width="1"/>`;
    }).join("");
    return `<svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="endSky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="${success ? "#263f35" : "#312521"}"/>
          <stop offset=".58" stop-color="${success ? "#16291f" : "#211a18"}"/>
          <stop offset="1" stop-color="${success ? "#0e1a14" : "#140f0d"}"/>
        </linearGradient>
        <radialGradient id="endMoon" cx=".5" cy=".5" r=".5">
          <stop offset="0" stop-color="${success ? "#e0bd7b" : "#b96850"}" stop-opacity=".8"/>
          <stop offset="1" stop-color="${success ? "#e0bd7b" : "#b96850"}" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="endRiver" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="${success ? "#34554c" : "#3b302b"}"/>
          <stop offset="1" stop-color="${success ? "#172822" : "#191311"}"/>
        </linearGradient>
      </defs>
      <rect width="1440" height="900" fill="url(#endSky)"/>
      <circle cx="${success ? 1020 : 800}" cy="${success ? 218 : 260}" r="150" fill="url(#endMoon)"/>
      <circle cx="${success ? 1020 : 800}" cy="${success ? 218 : 260}" r="${success ? 68 : 48}" fill="${success ? "#d5b06c" : "#a9523d"}" opacity=".55"/>
      <g fill="${success ? "#0b1711" : "#100d0b"}" opacity=".9">
        <path d="M0 606h95v-87h42v87h48V512h72v94h60V569h94v37h48V488h36v118h52v-71h93v71h56V545h112v61h34V466h39v140h50v-89h105v89h47V505h42v101h84v-64h99v64h46v-41h55v41h60v294H0Z"/>
      </g>
      <g fill="${success ? "#d6b97d" : "#b77355"}" opacity=".38">
        ${Array.from({ length: 44 }, (_, i) => {
          const x = 76 + (i * 79) % 1290;
          const y = 492 + (i * 37) % 125;
          return `<rect x="${x}" y="${y}" width="${i % 6 === 0 ? 4 : 2.4}" height="${i % 5 === 0 ? 4 : 2}" opacity="${0.25 + (i % 5) * 0.08}"/>`;
        }).join("")}
      </g>
      <g fill="none" stroke="${success ? "#a9b9a0" : "#8d8172"}" stroke-width="2" opacity=".5">
        <path d="M1125 594V312m0 0c-13-62-18-144-6-214 38 38 55 127 56 214m-50 3c22-60 27-151 3-215"/>
        <path d="M1136 356c19-45 23-102 5-155M1126 425c21-51 30-105 12-166M1122 504c21-44 27-96 13-151" opacity=".35"/>
        <ellipse cx="1136" cy="380" rx="28" ry="8"/>
        <ellipse cx="1136" cy="458" rx="18" ry="5"/>
        <path d="M1136 90v-34"/>
      </g>
      <path d="M0 716c160-31 300 15 460-2 150-16 260-40 416-16 140 22 267 27 564-11v213H0Z" fill="url(#endRiver)"/>
      <g fill="none" stroke="${success ? "#aabcab" : "#a79987"}" opacity=".18">
        <path d="M90 762c100-12 180 14 294 4M445 795c150-13 246 13 372 2M900 770c120-9 218 12 370-2M1130 830c100-9 190 9 270-2"/>
        <path d="M250 852c85-9 150 8 228 0M730 846c88-8 147 9 230-1"/>
      </g>
      <g stroke="${success ? "#b6c3ad" : "#9d8874"}" stroke-width="2" fill="none" opacity=".4">
        <path d="M0 740c56-6 100-22 140-43 38 22 77 37 129 42"/>
        <path d="M142 710v-31M214 702v-25M175 746v-35M262 729v-31"/>
      </g>
      <g transform="translate(214 694) scale(.8)" fill="none" stroke="${success ? "#c6cbb2" : "#a19482"}" stroke-width="2" opacity=".36">
        <path d="M0 28c54-31 122-32 188-6l69-9-42 24 42 9-68 2c-67 23-134 18-189-4Z"/>
        <path d="M67 14V-28M139 8V-35"/>
        <path d="M67-28l54 16-54 13M139-35l58 18-58 14"/>
      </g>
      ${rain}
      <g opacity=".22" fill="none" stroke="${success ? "#d1c09b" : "#ba8c75"}">
        <circle cx="720" cy="316" r="108" stroke-dasharray="2 10"/>
        <circle cx="720" cy="316" r="134" stroke-dasharray="1 15" opacity=".5"/>
      </g>
    </svg>`;
  }

  // =========================================================
  // World interaction routing
  // =========================================================
  function handlePoi(poi) {
    if (poi) openPoiInteraction(poi);
  }

  function openPoiInteraction(poi) {
    if (!poi || !state || !isWorldActive()) return;
    // 优先进入 3D 室内（ WebGL 失败时自动回退旧箱庭面板）
    if (interiorAvailable() && Interior3D.roomTypeForPoi(poi)) {
      if (enterInterior(poi)) return;
    }
    if (poi.kind === "shop") return openShop(poi.shopId);
    if (poi.kind === "board") return openJobBoardModal();
    if (poi.kind === "transit") {
      const stop = TRANSIT_STOP_BY_ID[poi.transitStopId];
      if (stop && stop.modes.includes("metro") && interiorAvailable() && Interior3D.enterMetro) {
        // 地铁+公交合并站：先让玩家选"进地铁站厅"还是"等公交"，
        // 否则合并站只会进地铁厅，公交票在 3D 主路径下无处可买。
        const busStop = stop.modes.includes("bus") && computeTransitRoutes("bus", stop.id).length > 0;
        if (busStop) { openTransitModeChoice(poi, stop); return; }
        if (enterMetroStation(poi)) return;
      }
      return openTransitStop(poi.transitStopId);
    }
    if (poi.kind === "job") return handleJobPoi(poi);
    if (poi.kind === "story") {
      if (poi.story === "xiaomin") return talkXiaomin();
      if (poi.story === "shamian_uncle") return talkUncle();
      return;
    }
    if (poi.kind === "home") return openHomeRest();
    if (poi.kind === "rest") return openBenchRest();
    if (poi.kind === "charity") return openCharity();
    if (poi.kind === "scam") return triggerScam();
    if (poi.kind === "final") return openFinalStall();
    if (poi.kind === "view") return openViewPoi(poi);
    if (poi.kind === "amenity") return openAmenity(poi);
    if (poi.id === "chenyi") return talkChenYi();
  }

  // 新增街头设施：ATM / 公厕 等轻量交互
  function openViewPoi(poi) {
    if (poi.view === "atm") {
      const bal = state ? state.money : 0;
      openModal(`
        <div class="modal-kicker">银行 ATM</div>
        <h2 class="modal-title">自助柜员机</h2>
        <p class="modal-lede">屏幕亮着，键盘有点油。你查了查余额。</p>
        <div class="kv-grid"><div class="kv"><span>当前余额</span><b>${money(bal)}</b></div></div>
        <p class="modal-note">钱要花在刀刃上：吃饭、住宿、看病。攒够第一笔，再去文明路问档口。</p>
        <div class="modal-actions"><button class="btn primary" data-close>退卡离开</button></div>
      `);
      return;
    }
    showToast(poi.name, "看了看，没什么特别的。", "info", 2200);
  }

  function openAmenity(poi) {
    if (poi.amenity === "toilet") {
      if (!state) return;
      // 每日 1 次 + 10 分钟冷却：不能再靠连按把体力从 10 刷到 58（flag 随存档持久化）
      if (Number(state.flags.toiletUsedDay) === state.day) {
        showToast("今天用过了", `公厕每天只开放一次。第 ${state.day} 天已经洗过脸了，明天再来。`, "info", 3000);
        return;
      }
      state.flags.toiletUsedDay = state.day;
      advanceGameTime(10);
      if (!state || state.phase !== "playing") return;
      state.stamina = clamp(state.stamina + 4, 0, maxStamina());
      saveGame(true);
      updateHUD(true);
      if (window.Audio3D) Audio3D.play("drip");
      showToast("公共厕所", "洗了把脸，清爽一点。体力 +4 · 花了 10 分钟。", "success", 3000);
      return;
    }
    showToast(poi.name, "用了一下。", "info", 2000);
  }

  // =========================================================
  // The landlord, or: how to get a bed in Shipai Village
  // =========================================================
  function talkChenYi() {
    if (!state) return;
    const chenyi = { name: "陈姨", role: "石牌村房东 · 街坊", initial: "陈", tone: "warm" };
    if (!hasFlag("lodged")) {
      const canPay = state.money >= 150;
      startDialogue({
        speaker: chenyi,
        text: "陈姨把塑料凳往门口一挪，先上下打量了你一遍。\n“后生仔，搵边个？”",
        options: [
          {
            label: "“陈姨，我系阿妈介绍嚟嘅。想租个床位。”",
            action: () => startDialogue({
              speaker: chenyi,
              text: "她接过你手里那张写着地址的纸条，眯着眼看了看，语气松下来。\n“哦，阿珍个仔。床位有，二楼靠窗。押金一百五，包水电，住几日都得。”",
              options: [
                {
                  label: "先租七日，交押金。",
                  tag: "−¥150",
                  disabled: !canPay,
                  action: () => {
                    if (state.money < 150) {
                      showToast("钱不够", "先赚到 150 元押金再说。", "danger");
                      return false;
                    }
                    state.money -= 150;
                    state.stats.spent += 150;
                    setFlag("lodged", true);
                    setFlag("chapter1Done", true);
                    state.stage = Math.max(state.stage, 1);
                    updateHUD(true);
                    saveGame(true);
                    return dialogueLine(chenyi, "陈姨把一把系着红绳的钥匙放到你手心。\n“二楼最入面嗰间，铁架床。夜晚唔好开咁大声，隔壁阿姨要上早班。\n广州呢度，冇人欠你，也冇人会赶你走。肯做，就有得食。”", [
                      {
                        label: "“多谢陈姨。我先搬行李上去。”",
                        action: () => {
                          window.setTimeout(() => {
                            if (!dialogueOpen) return;
                            showToast("第二章 · 谋生", "先找三条活路。去招工栏看看，或者和街坊聊聊。", "work", 6500);
                          }, 350);
                          endDialogue(true);
                          window.setTimeout(() => {
                            showToast("第二章 · 谋生", "你有地方住了。接下来，找几条活路。", "work", 6500);
                          }, 650);
                          return false;
                        }
                      },
                      {
                        label: "“呢附近有冇工可以做？”",
                        tag: "情报",
                        action: () => {
                          state.knownJobs.teahouse = true;
                          state.knownJobs.delivery = true;
                          setFlag("chenyiGaveLeads", true);
                          saveGame(true);
                          updateHUD(true);
                          return dialogueLine(chenyi, "“有，梗有。你行出巷口，左边陶陶居早市缺人，右边跑腿站成日招人。\n再唔系，去火车站睇下招工栏。记住，先问清楚，唔好乱交钱。”", [
                            {
                              label: "记低咗，听日开始返工。",
                              action: () => {
                                closeDialogueToGame();
                              }
                            }
                          ]);
                        }
                      }
                    ]);
                  }
                },
                {
                  label: "“押金可唔可以再少啲？”",
                  action: () => dialogueLine(chenyi, "陈姨笑了一声，没生气，也没松口。\n“后生仔，我呢度已经系全石牌最平。你出去问问，边度有一百五蚊住七日？\n先落脚，钱慢慢搵。最紧要唔好瞓街。”", [
                    {
                      label: "“明白，我交。”",
                      tag: "−¥150",
                      disabled: !canPay,
                      action: () => {
                        if (state.money < 150) {
                          showToast("钱不够", "先赚到 150 元押金再说。", "danger");
                          return false;
                        }
                        state.money -= 150;
                        state.stats.spent += 150;
                        setFlag("lodged", true);
                        setFlag("chapter1Done", true);
                        state.stage = Math.max(state.stage, 1);
                        updateHUD(true);
                        saveGame(true);
                        endDialogue(true);
                        window.setTimeout(() => {
                          showToast("第二章 · 谋生", "你有地方住了。接下来，找几条活路。", "work", 6500);
                        }, 450);
                        return false;
                      }
                    },
                    { label: "“我再谂下。”", action: () => { endDialogue(); return false; } }
                  ])
                },
                { label: "“我再看看。”", action: () => { endDialogue(); return false; } }
              ]
            })
          },
          {
            label: "“听说这里有个床位？”",
            action: () => startDialogue({
              speaker: chenyi,
              text: "“床位有。一百五押金，住七日。你先睇下环境，唔啱就算。”\n她朝巷子里抬了抬下巴。握手楼之间只漏下一线天，晾衣杆上挂着校服和外卖服。",
              options: [
                {
                  label: canPay ? "“我租。”" : "“我钱唔够，先去搵工。”",
                  tag: canPay ? "−¥150" : "",
                  action: canPay ? () => {
                    state.money -= 150;
                    state.stats.spent += 150;
                    setFlag("lodged", true);
                    setFlag("chapter1Done", true);
                    state.stage = Math.max(state.stage, 1);
                    updateHUD(true);
                    saveGame(true);
                    return dialogueLine(chenyi, "陈姨把钥匙递给你。\n“二楼靠窗，铁架床。夜晚细声啲，隔壁阿姨要上早班。\n广州呢度，冇人欠你，也冇人会赶你走。肯做，就有得食。”", [
                      {
                        label: "“多谢陈姨。”",
                        action: () => {
                          endDialogue(true);
                          window.setTimeout(() => {
                            showToast("第二章 · 谋生", "你有地方住了。接下来，找几条活路。", "work", 6500);
                          }, 450);
                          return false;
                        }
                      }
                    ]);
                  } : () => {
                    showToast("押金不够", "先找些活干，凑够 ¥150。", "info");
                    state.knownJobs.teahouse = true;
                    state.knownJobs.delivery = true;
                    endDialogue(true);
                    return false;
                  }
                },
                { label: "“我再考虑一下。”", action: () => { endDialogue(); return false; } }
              ]
            })
          },
          { label: "“唔好意思，我认错人。”", action: () => { endDialogue(); return false; } }
        ]
      });
    } else {
      const lines = state.illness
        ? "“面色咁差，病咗就唔好死撑。药房喺巷口，医院喺中山一路。钱冇咗可以再搵，命冇咗就咩都冇。”"
        : state.stage >= 2
          ? "“听讲你想租文明路个铺位？有出息。不过顶手费唔平，慢慢储，唔好急。”"
          : "“今日有冇出工？广州唔会饿死肯做嘅人，但都会累坏人。记得食饭。”";
      startDialogue({
        speaker: chenyi,
        text: `陈姨坐在门口择菜，头也没抬。\n${lines}`,
        options: [
          {
            label: "“我想返房瞓一阵。”",
            action: () => { endDialogue(true); window.setTimeout(openHomeRest, 100); return false; }
          },
          {
            label: "“附近边度有工？”",
            tag: "情报",
            action: () => {
              state.knownJobs.teahouse = true;
              state.knownJobs.delivery = true;
              updateHUD(true);
              return dialogueLine(chenyi, "“陶陶居、跑腿站、天河货运场都缺人。\n仲有，琶洲展会请翻译，但你要有门路先得。唔好净系睇门口，行入啲。”", [
                {
                  label: "“知道啦。”",
                  action: () => { endDialogue(); return false; }
                }
              ]);
            }
          },
          { label: "“没什么，我出去了。”", action: () => { endDialogue(); return false; } }
        ]
      });
    }
  }

  function closeDialogueToGame() {
    endDialogue();
    window.setTimeout(() => {
      if (state) {
        currentNearest = findNearestPoi(INTERACT_RANGE);
        updateInteractionHint();
      }
    }, 200);
  }

  // =========================================================
  // Xiaomin at the English corner
  // =========================================================
  function talkXiaomin() {
    const xiaomin = { name: "小敏", role: "中山大学学生 · 英语角", initial: "敏", tone: "blue" };
    if (hasFlag("expo_lead")) {
      startDialogue({
        speaker: xiaomin,
        text: "小敏坐在草坪边的石阶上背单词，看到你便挥了挥手。\n“梁主管说你去过琶洲了？怎么样，‘顶硬上’顶得住吗？”",
        options: [
          {
            label: "“顶得住。下次请你饮茶。”",
            action: () => dialogueLine(xiaomin, "“记住啊，讲话慢一点、清楚一点，比口音重要。\n广州人听唔明，会再问一次，唔会笑你。”", [
              { label: "“多谢你。”", action: () => { endDialogue(); return false; } }
            ])
          },
          { label: "“我再练练英文。”", action: () => { endDialogue(); return false; } }
        ]
      });
      return;
    }
    startDialogue({
      speaker: xiaomin,
      text: "英语角在榕树下面，几个学生围坐成一圈。小敏把一张写满句子的纸递给你。\n“同学，帮我看一句？‘Where is the exhibition hall?’ 这句点翻译先自然？”",
      options: [
        {
          label: "“展览馆在哪里？”",
          tag: "试试",
          action: () => {
            setFlag("expo_lead", true);
            state.knownJobs.expo = true;
            updateHUD(true);
            saveGame(true);
            return dialogueLine(xiaomin, "“对！就系咁。你英文唔差啊。”\n她笑了，从包里翻出一张 volunteer 证，“琶洲广交会缺临时翻译，日薪两百几。你听日去三号馆找梁主管，话系小敏介绍嘅。”", [
              {
                label: "接过志愿者证。",
                tag: "获得门路",
                action: () => {
                  endDialogue(true);
                  showToast("门路 · 琶洲展会翻译", "三号馆 · 梁主管。09:00–17:00，报酬很高。", "work", 6500);
                  return false;
                }
              }
            ]);
          }
        },
        {
          label: "“这杯茶多少钱？”",
          tag: "好像不太对",
          action: () => {
            setFlag("expo_lead", true);
            state.knownJobs.expo = true;
            updateHUD(true);
            saveGame(true);
            return dialogueLine(xiaomin, "小敏笑到趴在膝盖上。\n“唔紧要，肯开口已经赢一半。呢张证你拿去，琶洲三号馆，稳梁主管。唔好怕讲错，最多畀人笑两下。”", [
              {
                label: "“好，我去试试。”",
                tag: "获得门路",
                action: () => {
                  endDialogue(true);
                  showToast("门路 · 琶洲展会翻译", "三号馆 · 梁主管。09:00–17:00，报酬很高。", "work", 6500);
                  return false;
                }
              }
            ]);
          }
        },
        {
          label: "“我英文唔好……”",
          action: () => {
            setFlag("expo_lead", true);
            state.knownJobs.expo = true;
            updateHUD(true);
            saveGame(true);
            return dialogueLine(xiaomin, "“咁就更加要去啊。怕讲错，先至要讲。\n拿住呢张志愿者证，去琶洲三号馆找梁主管。唔得返嚟再算，试都唔试就好可惜。”", [
              {
                label: "“多谢你。我去。”",
                tag: "获得门路",
                action: () => {
                  endDialogue(true);
                  showToast("门路 · 琶洲展会翻译", "三号馆 · 梁主管。09:00–17:00，报酬很高。", "work", 6500);
                  return false;
                }
              }
            ]);
          }
        }
      ]
    });
  }

  // =========================================================
  // Uncle with the erhu in Shamian
  // =========================================================
  function talkUncle() {
    const uncle = { name: "拉二胡的阿伯", role: "沙面岛 · 老街坊", initial: "伯", tone: "warm" };
    if (!hasFlag("uncleMet")) {
      setFlag("uncleMet", true);
      state.inventory.candy = (state.inventory.candy || 0) + 1;
      state.knownJobs.busking = true;
      state.stamina = clamp(state.stamina + 7, 0, maxStamina());
      updateHUD(true);
      saveGame(true);
      startDialogue({
        speaker: uncle,
        text: "沙面的榕树下，阿伯拉着一把旧二胡。调子有点走音，但很慢，很稳。\n他停下弓，看了看你脚上的鞋。\n“后生仔，刚来广州？”\n你点了点头。",
        options: [
          {
            label: "“您拉的什么曲子？”",
            action: () => dialogueLine(uncle, "“《平湖秋月》。我后生嗰阵，喺茶楼做嘢，晚晚听。\n依家兴电子音乐咯，不过旧嘢都有人听。”\n他从口袋摸出一颗陈皮糖塞给你。\n“花城广场晚上有人弹吉他。你识唔识唱歌？识就过去问下，夜晚嘅广州，肯畀钱听歌嘅人唔少。”", [
              {
                label: "“我去睇下。多谢阿伯。”",
                action: () => {
                  endDialogue(true);
                  showToast("发现活路 · 街头卖唱", "花城广场 · 18:00 之后。借阿乐的吉他试一试。", "work", 6000);
                  return false;
                }
              }
            ])
          },
          {
            label: "“广州是不是很难留下来？”",
            action: () => dialogueLine(uncle, "“难。边度都难。\n不过广州有样好：你今日穷，唔代表听日仲穷。最紧要唔好同自己斗气。\n饿就食饭，病就睇医生。留得条命，先有以后。”", [
              {
                label: "“我记住啦。”",
                action: () => {
                  endDialogue(true);
                  showToast("阿伯给了你一颗陈皮糖", "已放进行囊。有些话不用花钱，但很顶用。", "info");
                  return false;
                }
              }
            ])
          },
          { label: "“我还要去找活干，先走了。”", action: () => { endDialogue(); return false; } }
        ]
      });
    } else {
      startDialogue({
        speaker: uncle,
        text: "阿伯正在给二胡调弦，见到你，指了指旁边的石凳。\n“坐阵啦。面色唔同咗，有工开未？”",
        options: [
          {
            label: "“有啲眉目啦。”",
            action: () => dialogueLine(uncle, "“好。记住，搵食还搵食，唔好搵命搏。\n后生仔最容易觉得自己捱得住，其实身体好老实。”", [
              { label: "“得闲再听您拉琴。”", action: () => { endDialogue(); return false; } }
            ])
          },
          { label: "“我赶时间，下次再坐。”", action: () => { endDialogue(); return false; } }
        ]
      });
    }
  }

  // =========================================================
  // Job board
  // =========================================================
  function openJobBoardModal() {
    if (!state) return;
    const firstTime = !state.flags.boardRead;
    if (firstTime) {
      state.flags.boardRead = true;
      state.knownJobs.teahouse = true;
      state.knownJobs.delivery = true;
      updateHUD(true);
      saveGame(true);
    }
    const rows = D.JOB_BOARD_LEADS.map(lead => {
      const known = !!state.knownJobs[lead.jobId];
      return `<div class="delivery-stop">
        <span class="stop-dot">${known ? "✓" : "工"}</span>
        <div><b>${escapeHTML(lead.text)}</b><small>${escapeHTML(lead.detail)} · ${escapeHTML(lead.pay)}</small></div>
      </div>`;
    }).join("");
    const html = `
      <div class="modal-sheet">
        ${modalHead("街角情报", "招工信息栏", "玻璃橱窗里贴着一张一张红纸，雨水把边角泡得发软。")}
        <div class="modal-body">
          <div class="delivery-brief">
            <div>
              <div class="delivery-list">${rows}</div>
              <p class="modal-note">${firstTime ? "你用手机拍下了两张招工启事。地图上对应的位置已经被标了出来。" : "还是那几张启事。老板们似乎不急着换人。"}</p>
            </div>
            <div class="delivery-rules">
              <p><strong>找活提示</strong></p>
              <p>沿着老街走，留意“？”和有颜色的圆形标记。和店里的人聊一句，往往就知道缺不缺人。</p>
              <p>工作有固定时段。去早了、去晚了，门口都只会在风里摇。</p>
              <p>别忘了吃饭。饿着肚子上工，赚来的钱最后可能都要交给医院。</p>
            </div>
          </div>
          <div class="modal-actions">
            <button class="btn btn-ghost" id="boardOpenMap">打开全图</button>
            <button class="btn btn-primary" data-close>记下了</button>
          </div>
        </div>
      </div>`;
    openModal(html, {
      onMount: (root) => {
        const mapBtn = root.querySelector("#boardOpenMap");
        if (mapBtn) mapBtn.addEventListener("click", () => openJournal("map"));
      }
    });
    if (firstTime) {
      window.setTimeout(() => showToast("两条活路已经记下", "陶陶居早班 · 石牌跑腿站。去和店里的人聊聊。", "money", 5200), 500);
    }
  }

  // =========================================================
  // Public transport
  // =========================================================
  function transitModeOpen(mode) {
    if (!state || !mode) return false;
    const m = state.minuteOfDay;
    return m >= mode.open[0] && m < mode.open[1];
  }

  function buildTransitNetwork(modeId) {
    if (transitNetworkCache[modeId]) return transitNetworkCache[modeId];
    const mode = D.TRANSIT_MODES[modeId];
    if (!mode) return null;
    const lines = D.TRANSIT_LINES.filter(l => l.mode === modeId);
    const states = [];
    const adjacency = [];
    const occurrences = {};
    lines.forEach(line => {
      occurrences[line.id] = [];
      line.stops.forEach(stopId => {
        const stop = TRANSIT_STOP_BY_ID[stopId];
        if (!stop) return;
        const idx = states.length;
        states.push({ stopId, lineId: line.id, mode: modeId });
        adjacency.push([]);
        occurrences[line.id].push(idx);
      });
    });
    const addEdge = (from, to, minutes, meters, type, lineId) => {
      adjacency[from].push({ to, minutes, meters, type, lineId });
    };
    Object.keys(occurrences).forEach(lineId => {
      const arr = occurrences[lineId];
      for (let i = 0; i < arr.length - 1; i++) {
        const a = states[arr[i]].stopId;
        const b = states[arr[i + 1]].stopId;
        const sa = TRANSIT_STOP_BY_ID[a];
        const sb = TRANSIT_STOP_BY_ID[b];
        const meters = Math.hypot(sa.x - sb.x, sa.y - sb.y) / UNITS_PER_METER;
        const mins = Math.max(0.6, meters / (mode.speedMps * 60) + 0.35);
        addEdge(arr[i], arr[i + 1], mins, meters, "ride", lineId);
        addEdge(arr[i + 1], arr[i], mins, meters, "ride", lineId);
      }
    });
    const byStop = {};
    states.forEach((s, i) => {
      if (!byStop[s.stopId]) byStop[s.stopId] = [];
      byStop[s.stopId].push(i);
    });
    Object.values(byStop).forEach(group => {
      for (let i = 0; i < group.length; i++) {
        for (let j = 0; j < group.length; j++) {
          if (i === j) continue;
          if (states[group[i]].lineId === states[group[j]].lineId) continue;
          addEdge(group[i], group[j], mode.transferMin, 0, "transfer", states[group[j]].lineId);
        }
      }
    });
    const net = { modeId, mode, lines, states, adjacency, byStop };
    transitNetworkCache[modeId] = net;
    return net;
  }

  function computeTransitRoutes(modeId, fromStopId) {
    const net = buildTransitNetwork(modeId);
    if (!net) return [];
    const starts = net.byStop[fromStopId] || [];
    if (!starts.length) return [];
    const n = net.states.length;
    const dist = new Array(n).fill(Infinity);
    const prev = new Array(n).fill(-1);
    const prevEdge = new Array(n).fill(null);
    const visited = new Array(n).fill(false);
    starts.forEach(i => { dist[i] = 0; });
    for (let iter = 0; iter < n; iter++) {
      let best = -1;
      for (let i = 0; i < n; i++) {
        if (!visited[i] && dist[i] < Infinity && (best < 0 || dist[i] < dist[best])) best = i;
      }
      if (best < 0) break;
      visited[best] = true;
      net.adjacency[best].forEach(edge => {
        const nd = dist[best] + edge.minutes;
        if (nd < dist[edge.to]) {
          dist[edge.to] = nd;
          prev[edge.to] = best;
          prevEdge[edge.to] = edge;
        }
      });
    }
    const destMap = {};
    for (let i = 0; i < n; i++) {
      const stopId = net.states[i].stopId;
      if (stopId === fromStopId) continue;
      if (!destMap[stopId] || dist[i] < destMap[stopId].dist) {
        destMap[stopId] = { index: i, dist: dist[i] };
      }
    }
    const routes = [];
    Object.keys(destMap).forEach(stopId => {
      const entry = destMap[stopId];
      if (!isFinite(entry.dist)) return;
      const path = [];
      let cur = entry.index;
      let guard = 0;
      while (cur !== -1 && guard++ < 100) {
        path.push(cur);
        cur = prev[cur];
      }
      path.reverse();
      if (!path.length) return;
      const lines = [];
      path.forEach(idx => {
        const lineId = net.states[idx].lineId;
        if (!lines.length || lines[lines.length - 1] !== lineId) lines.push(lineId);
      });
      let meters = 0;
      for (let i = 1; i < path.length; i++) {
        const edge = prevEdge[path[i]];
        if (edge && edge.type === "ride") meters += edge.meters;
      }
      const lineObjects = lines.map(id => TRANSIT_LINE_BY_ID[id]).filter(Boolean);
      const waitMin = net.mode.waitMin;
      const minutes = Math.max(3, Math.ceil(waitMin + entry.dist));
      // 票价由 TRANSIT_MODES 票价参数驱动：起步价 + 按公里跳价；fareStep 为 0（公交）即 baseFare 一口价
      const km = meters / 1000;
      const fare = (net.mode.fareStep > 0 && net.mode.fareKm > 0)
        ? net.mode.baseFare + Math.floor(km / net.mode.fareKm) * net.mode.fareStep
        : net.mode.baseFare;
      const fromIndex = starts[0];
      const startingLine = net.states[fromIndex].lineId;
      // If a state from a different starting line was chosen, the path's first
      // line is still represented correctly by path[0].
      routes.push({
        modeId,
        fromStopId,
        toStopId: stopId,
        stop: TRANSIT_STOP_BY_ID[stopId],
        minutes,
        fare,
        meters,
        lines: lineObjects,
        transfers: Math.max(0, lineObjects.length - 1),
        boardingLine: TRANSIT_LINE_BY_ID[net.states[path[0]].lineId] || null,
        waitMin,
        rideMin: Math.max(0, minutes - waitMin)
      });
    });
    routes.sort((a, b) => a.minutes - b.minutes);
    return routes;
  }

  function lineBadgeHtml(line) {
    if (!line) return "";
    return `<span class="line-badge" style="--line-color:${line.color}">${escapeHTML(line.short)}</span>`;
  }

  function openTransitStop(stopId, modePref) {
    if (!state) return;
    const stop = TRANSIT_STOP_BY_ID[stopId];
    if (!stop) return;
    const availableModes = stop.modes.filter(id => buildTransitNetwork(id) && (buildTransitNetwork(id).byStop[stop.id] || []).length);
    if (!availableModes.length) return;
    const selectedMode = availableModes.includes(modePref) ? modePref : availableModes[0];
    const mode = D.TRANSIT_MODES[selectedMode];
    const net = buildTransitNetwork(selectedMode);
    const open = transitModeOpen(mode);
    const routes = computeTransitRoutes(selectedMode, stop.id);
    const target = getQuestTargetPoi();
    let nearestTargetStop = null;
    if (target) {
      let best = Infinity;
      D.TRANSIT_STOPS.forEach(s => {
        const d = dist(s.x, s.y, target.x, target.y);
        if (d < best) { best = d; nearestTargetStop = s.id; }
      });
    }
    const stationLines = D.TRANSIT_LINES.filter(l => l.mode === selectedMode && l.stops.includes(stop.id));
    const lineChips = stationLines.map(l => lineBadgeHtml(l)).join("");
    const modeTabs = availableModes.length > 1
      ? `<div class="transit-tabs">${availableModes.map(id => {
          const m = D.TRANSIT_MODES[id];
          return `<button class="transit-tab ${id === selectedMode ? "active" : ""}" data-mode="${id}">${escapeHTML(m.name)}</button>`;
        }).join("")}</div>`
      : "";
    const cards = routes.map(route => {
      const affordable = state.money >= route.fare;
      const disabled = !open || !affordable;
      const near = nearestTargetStop === route.stop.id;
      const lineHtml = route.lines.map(l => lineBadgeHtml(l)).join(" → ");
      return `<button class="transit-dest ${disabled ? "is-disabled" : ""}" data-dest="${route.stop.id}" ${disabled ? "disabled" : ""}>
        <span class="transit-dest-main">
          <span class="transit-dest-name">${escapeHTML(route.stop.name)}${near ? `<em>近目标</em>` : ""}</span>
          <span class="transit-dest-lines">${lineHtml || "接驳"}</span>
        </span>
        <span class="transit-dest-meta">
          <b>${route.minutes} 分钟</b>
          <small>¥${route.fare}${route.transfers ? ` · 换乘 ${route.transfers} 次` : " · 直达"}</small>
        </span>
        <span class="transit-go">›</span>
      </button>`;
    }).join("");
    const closedNote = open ? "" : `<div class="job-warning"><svg><use href="#i-clock"/></svg><span>${escapeHTML(mode.name)}已收车。服务时间 ${escapeHTML(mode.openLabel)}。可以先走走，或等明早再搭车。</span></div>`;
    const html = `
      <div class="modal-sheet transit-sheet">
        ${modalHead("公共交通 · 羊城通", stop.name.endsWith("站") ? stop.name : `${stop.name}站`, `${open ? "现在可以乘车" : "当前不在服务时间"} · 到站后仍需步行`)}
        <div class="modal-body">
          ${modeTabs}
          <div class="transit-service-head">
            <div class="transit-line-chips">${lineChips}</div>
            <span><kbd>候车</kbd> 约 ${mode.waitMin} 分钟</span>
            <span><kbd>时间</kbd> ${escapeHTML(mode.openLabel)}</span>
            <span class="transit-wallet">现金 <b>${money(state.money)}</b></span>
          </div>
          ${closedNote}
          <div class="transit-grid" data-mode-list="${selectedMode}">
            ${cards || `<div class="transit-empty">这个方向暂时没有可搭乘的班次。</div>`}
          </div>
          <p class="modal-note">公交与地铁会跳过站与站之间的步行时间；出站后仍按 1.5 m/s 步行。标着“近目标”的车站，离当前任务最近。</p>
          <div class="modal-actions"><button class="btn btn-ghost" data-close>先不坐</button></div>
        </div>
      </div>`;
    openModal(html, {
      className: "transit-modal",
      dismissible: true,
      onMount: (root) => {
        root.querySelectorAll(".transit-tab").forEach(tab => {
          tab.addEventListener("click", () => openTransitStop(stop.id, tab.dataset.mode));
        });
        root.querySelectorAll("[data-dest]").forEach(btn => {
          btn.addEventListener("click", () => {
            if (btn.disabled) return;
            const route = routes.find(r => r.stop.id === btn.dataset.dest);
            if (route) rideTransit(stop, route, selectedMode);
          });
        });
      }
    });
  }

  // 合并站（地铁+公交同站）入口选择：地铁走 3D 站厅，公交复用 openTransitStop 的公交页签
  function openTransitModeChoice(poi, stop) {
    if (!state || !poi || !stop) return;
    const busOpen = transitModeOpen(D.TRANSIT_MODES.bus);
    const metroOpen = transitModeOpen(D.TRANSIT_MODES.metro);
    openModal(`
      <div class="modal-sheet menu-panel">
        ${modalHead("公共交通", stop.name, "这一站地铁和公交都停。")}
        <div class="modal-body">
          <p class="intro-quote">往地下走是地铁站厅，自助售票机在闸机前面；站牌下等的是公交，上车再投币。<small>地铁 ${escapeHTML(D.TRANSIT_MODES.metro.openLabel)} · 公交 ${escapeHTML(D.TRANSIT_MODES.bus.openLabel)}</small></p>
          <p class="modal-note">选择一种走法。两边都能买到去目的地的票。</p>
          <div class="modal-actions" style="flex-wrap:wrap;">
            <button class="btn btn-ghost" data-close>先不坐</button>
            <button class="btn" id="chooseBus" ${busOpen ? "" : "disabled"}>等公交 · ${busOpen ? "有班次" : "已收车"}</button>
            <button class="btn btn-primary" id="chooseMetro" ${metroOpen ? "" : "disabled"}>进地铁站厅${metroOpen ? "" : " · 已收车"}</button>
          </div>
        </div>
      </div>`, {
      className: "transit-modal",
      onMount: (root) => {
        const busBtn = root.querySelector("#chooseBus");
        if (busBtn) busBtn.addEventListener("click", () => {
          closeModal(true);
          openTransitStop(stop.id, "bus");
        });
        const metroBtn = root.querySelector("#chooseMetro");
        if (metroBtn) metroBtn.addEventListener("click", () => {
          closeModal(true);
          if (!enterMetroStation(poi)) openTransitStop(stop.id);
        });
      }
    });
  }

  function rideTransit(stop, route, modeId) {
    if (!state || !route) return;
    const mode = D.TRANSIT_MODES[modeId];
    if (!transitModeOpen(mode)) {
      showToast("已收车", `${mode.name}的服务时间是 ${mode.openLabel}。`, "info");
      return;
    }
    if (state.money < route.fare) {
      showToast("车费不够", "先想办法赚一点。", "info");
      return;
    }
    // 跑腿有单时先确认转场时间不会吃掉交付剩余时间（转场期间 isWorldActive 为 false，玩家无预警）
    if (state.activeDelivery) {
      const buffer = 15;
      const remaining = remainingDeliveryMinutes(state.activeDelivery);
      if (remaining <= route.minutes + buffer) {
        showToast("赶不上交单", `坐这班车要 ${route.minutes} 分钟，跑腿单只剩 ${Math.max(0, Math.ceil(remaining))} 分钟，别冒这个险。`, "info");
        return;
      }
    }
    if (transitioning) return;
    const fromName = stop.name;
    const toName = route.stop.name;
    const summaryLines = route.lines.map(l => l.name).join(" → ");
    timeSkip({
      kicker: `公共交通 · ${mode.name}`,
      title: `${fromName} → ${toName}`,
      text: `${summaryLines} · 候车 ${mode.waitMin} 分钟 · 车程约 ${Math.max(1, route.minutes - mode.waitMin)} 分钟 · 票价 ¥${route.fare}`,
      minutes: route.minutes,
      before: () => {
        state.money -= route.fare;
        state.stats.spent += route.fare;
        state.flags.lastTransit = modeId;
        if (window.Audio3D) Audio3D.play(modeId === "metro" ? "metroBeep" : "busDing");
        saveGame(true);
      },
      after: () => {
        const dest = TRANSIT_STOP_BY_ID[route.toStopId];
        const exit = M.findNearestReachable(dest.x, dest.y, 100) || M.findNearestWalkable(dest.x, dest.y, 80) || { x: dest.x, y: dest.y };
        state.player.x = exit.x;
        state.player.y = exit.y;
        state.player.facing = 0.9;
        syncYawFromFacing();
        cancelWalk();
        updateCamera(0.016, true);
        saveGame(true);
      },
      onDone: () => {
        const dest = TRANSIT_STOP_BY_ID[route.toStopId];
        if (window.Audio3D) Audio3D.play("busDing");
        showToast(`到达 ${dest.name}`, `车费 ¥${route.fare} · 出站后按 1.5 m/s 步行前往目的地。`, "info", 4800);
      }
    });
  }

  // =========================================================
  // Jobs, offers, and minigame entry
  // =========================================================
  function handleJobPoi(poi) {
    if (!state || !poi || !poi.jobId) return;
    if (state.activeDelivery) {
      showToast("手上有单", "先把跑腿单送完，再接新的工作。", "info");
      return;
    }
    const job = D.JOBS[poi.jobId];
    if (!job) return;
    if (job.requires && !state.flags[job.requires]) {
      if (job.id === "photo") return talkAsen();
      showLockedJobNotice(job);
      return;
    }
    openJobOffer(job);
  }

  function showLockedJobNotice(job) {
    const speaker = { name: job.giver, role: job.role, initial: job.giver.slice(0, 1), tone: job.id === "expo" ? "blue" : "ink" };
    startDialogue({
      speaker,
      text: job.lockedText || "这份工作还需要一点门路。",
      options: [
        {
          label: "“哪里能找到门路？”",
          action: () => dialogueLine(speaker, job.id === "expo"
            ? "“琶洲的展会要的是能开口的人。中山大学有个英语角，去那里看看，也许有人能帮你。”"
            : "“多走走，先弄清楚这座城。等你知道了哪里好看、哪里有人，再来找我。”", [
            { label: "“我去试试。”", action: () => { endDialogue(); return false; } }
          ])
        },
        { label: "“打扰了。”", action: () => { endDialogue(); return false; } }
      ]
    });
  }

  function jobShiftsToday(jobId) {
    if (!state || !state.jobDaily) return 0;
    const rec = state.jobDaily[jobId];
    return rec && rec.day === state.day ? rec.count : 0;
  }

  function jobDailyLimit(job) {
    return job && job.dailyLimit ? job.dailyLimit : 99;
  }

  function recordJobShift(job) {
    if (!state || !job) return;
    if (!state.jobDaily) state.jobDaily = {};
    const rec = state.jobDaily[job.id];
    if (!rec || rec.day !== state.day) {
      state.jobDaily[job.id] = { day: state.day, count: 1 };
    } else {
      rec.count += 1;
    }
  }

  function openJobOffer(job) {
    if (!state) return;
    if (state.activeDelivery) {
      showToast("手上有单", "先把跑腿单送完。", "info");
      return;
    }
    const open = isJobOpenNow(job);
    const wait = nextJobOpening(job);
    const staminaOk = state.stamina >= job.staminaCost;
    const hungerOk = state.hunger >= 8;
    const affordableWait = wait > 0 && wait <= 600;
    const shiftsToday = jobShiftsToday(job.id);
    const dailyLimit = jobDailyLimit(job);
    const shiftsLeft = Math.max(0, dailyLimit - shiftsToday);
    const dailyDone = shiftsLeft <= 0;
    const startDisabled = !open || !staminaOk || !hungerOk || dailyDone;
    let unavailable = "";
    if (dailyDone) unavailable = `今天这份活已经做到上限（${dailyLimit} 班）。明天再来，或者先去做别的。`;
    else if (!open) unavailable = `现在不在营业时段。今天是 ${job.scheduleLabel}。`;
    else if (!staminaOk) unavailable = `体力不足。这份工作需要 ${job.staminaCost} 点体力，你现在只有 ${Math.ceil(state.stamina)} 点。`;
    else if (!hungerOk) unavailable = "肚子太空了。先吃点东西再上工，不然会晕。";
    const visualGlyph = job.icon || "工";
    const risk = job.warning ? `<div class="job-warning"><svg><use href="#i-help"/></svg><span>${escapeHTML(job.warning)}</span></div>` : "";
    const diorama = interiorMode ? "" : dioramaHtml(dioramaThemeForJob(job.id), job.place);
    const html = `
      <div class="modal-sheet">
        ${modalHead(`活路 · ${job.place}`, job.name, `${job.giver} · ${job.role}`, true)}
        <div class="modal-body">
          ${diorama}
          <div class="job-offer">
            <div class="job-visual">
              <div class="job-visual-icon"><span style="font-family:var(--font-kai);font-size:30px;">${escapeHTML(visualGlyph)}</span></div>
              <div class="job-visual-caption">${escapeHTML(job.line)}<small>${escapeHTML(job.place)}</small></div>
            </div>
            <div class="job-detail">
              <h3>${escapeHTML(job.name)}</h3>
              <p class="job-giver">${escapeHTML(job.giver)} · ${escapeHTML(job.role)}</p>
              <p class="job-desc">${escapeHTML(job.desc)}</p>
              <div class="job-terms">
                <div class="job-term"><span>上工时间</span><b>${escapeHTML(job.scheduleLabel)}</b></div>
                <div class="job-term"><span>工时</span><b>约 ${durationString(job.duration)}</b></div>
                <div class="job-term"><span>体力消耗</span><b>−${job.staminaCost}</b></div>
                <div class="job-term"><span>报酬</span><b class="gold">${escapeHTML(job.payRange)}</b></div>
                <div class="job-term"><span>今日班次</span><b>${shiftsToday} / ${dailyLimit}${shiftsLeft > 0 ? ` · 还可 ${shiftsLeft} 班` : " · 已满"}</b></div>
                <div class="job-term"><span>包餐</span><b>${escapeHTML(job.perk)}</b></div>
                <div class="job-term"><span>怎么玩</span><b>${escapeHTML(job.short)}</b></div>
              </div>
              ${risk}
              ${unavailable ? `<div class="job-warning"><svg><use href="#i-clock"/></svg><span>${escapeHTML(unavailable)}</span></div>` : ""}
              <div class="job-actions">
                <button class="btn btn-ghost" data-close>再想想</button>
                ${!open && affordableWait && !dailyDone ? `<button class="btn" id="jobWait">等到开工（${durationString(wait)}）</button>` : ""}
                <button class="btn btn-primary" id="jobStart" ${startDisabled ? "disabled" : ""}>${dailyDone ? "今日已做满" : open ? "上工" : "尚未营业"}</button>
              </div>
              <p class="modal-note">${job.requires ? "这份工作有额外的门路要求，但你已经拿到了。" : ""}</p>
            </div>
          </div>
        </div>
      </div>`;
    openModal(html, {
      onMount: (root) => {
        root.querySelector("#jobStart").addEventListener("click", () => {
          if (startDisabled) return;
          closeModal(true);
          if (job.minigame === "delivery") beginDelivery(job);
          else startJobMinigame(job);
          saveGame(true);
        });
        const waitBtn = root.querySelector("#jobWait");
        if (waitBtn) {
          waitBtn.addEventListener("click", () => {
            closeModal(true);
            // 等开工前先预估饿伤/病情：会等死时先确认，不能"为了上工先等死"
            guardedWait(wait, () => {
              timeSkip({
                kicker: "等一等",
                title: `${job.place} · 门口`,
                text: `你在附近消磨了一会儿。${wait > 60 ? "广州的日头慢慢移过骑楼。" : "开门的时间快到了。"}`,
                minutes: wait,
                onDone: () => {
                  if (state && state.phase === "playing") openJobOffer(job);
                }
              });
            });
          });
        }
      }
    });
  }

  function talkAsen() {
    const asen = { name: "阿森", role: "自由摄影师 · 江边", initial: "森", tone: "blue" };
    if (hasFlag("photo_lead")) return openJobOffer(D.JOBS.photo);
    startDialogue({
      speaker: asen,
      text: "阿森把三脚架收了一半，见你在他旁边站了很久，便抬起头。\n“你也觉得这里好看？”\n他指了指江面，又指了指广州塔。“每天几百人来拍同一张照片，但每一张都不一样。”",
      options: [
        {
          label: "“我想找份工。你这里缺人吗？”",
          action: () => {
            setFlag("photo_lead", true);
            state.knownJobs.photo = true;
            updateHUD(true);
            saveGame(true);
            return dialogueLine(asen, "“帮我按快门，客人摆姿势，你负责等光。\n不用会摄影，先学会看人。今天可以试一次。”", [
              {
                label: "“好，我试试。”",
                tag: "开始试工",
                action: () => {
                  endDialogue(true);
                  window.setTimeout(() => openJobOffer(D.JOBS.photo), 160);
                  return false;
                }
              }
            ]);
          }
        },
        {
          label: "“相机很贵吧？”",
          action: () => dialogueLine(asen, "“贵。不过贵嘅唔系相机，系你肯唔肯企喺度等。”\n他看了看你的鞋，“想搵食？我今日缺个帮手。试唔试？”", [
            {
              label: "“试。”",
              action: () => {
                setFlag("photo_lead", true);
                state.knownJobs.photo = true;
                updateHUD(true);
                saveGame(true);
                endDialogue(true);
                window.setTimeout(() => openJobOffer(D.JOBS.photo), 160);
                return false;
              }
            },
            { label: "“我再想想。”", action: () => { endDialogue(); return false; } }
          ])
        },
        { label: "“只是看看。”", action: () => { endDialogue(); return false; } }
      ]
    });
  }

  // =========================================================
  // Shops / clinic
  // =========================================================
  function shopIsOpen(shop) {
    if (!shop || !state) return false;
    const [start, end] = shop.hours;
    const m = state.minuteOfDay;
    return m >= start && m < end;
  }

  function minutesUntilShopOpen(shop) {
    if (!shop || !state) return 0;
    const [start] = shop.hours;
    const m = state.minuteOfDay;
    if (m < start) return start - m;
    return DAY_MINUTES - m + start;
  }

  function dioramaThemeForShop(shop) {
    if (!shop) return null;
    if (shop.type === "clinic") return "clinic";
    if (shop.type === "food") return "food";
    if (shop.id === "pharmacy") return "pharmacy";
    return "goods";
  }

  function dioramaThemeForJob(jobId) {
    return ({ teahouse: "tea", delivery: "delivery", sorting: "sorting", expo: "expo" })[jobId] || null;
  }

  function dioramaHtml(theme, caption) {
    if (!theme) return "";
    return `<div class="diorama-wrap">
      <canvas class="diorama-canvas" data-theme="${escapeHTML(theme)}" aria-label="箱庭内景：${escapeHTML(caption)}"></canvas>
      <span class="diorama-tag">箱庭 · 内景</span>
      <span class="diorama-caption">${escapeHTML(caption)}</span>
      <button class="diorama-exit" data-close>街面 ↗</button>
    </div>`;
  }

  function drawDioramas(root) {
    if (!root) return;
    root.querySelectorAll(".diorama-canvas").forEach(canvas => drawDioramaCanvas(canvas));
  }

  function drawDioramaCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = rect.width;
    const H = rect.height;
    const theme = canvas.dataset.theme || "goods";
    const P = {
      goods: { wall: "#ddd0b9", floor: "#b79a72", accent: "#9c5b3f", light: "#f6ddb1" },
      pharmacy: { wall: "#d8d2bd", floor: "#a99170", accent: "#6f8468", light: "#f2e3be" },
      food: { wall: "#e2d3b8", floor: "#b58a60", accent: "#a44732", light: "#f7d7a0" },
      clinic: { wall: "#d7ddce", floor: "#aeb8a4", accent: "#7b9b8c", light: "#e8f0dc" },
      home: { wall: "#d8cbb5", floor: "#ae8b69", accent: "#aa5c49", light: "#f2d9ad" },
      tea: { wall: "#d6c9ae", floor: "#a97f58", accent: "#8b5b3d", light: "#f0cf95" },
      delivery: { wall: "#d9d0bc", floor: "#a99a7d", accent: "#6d7f64", light: "#e8ddc1" },
      sorting: { wall: "#cfd2c2", floor: "#979c89", accent: "#b5833d", light: "#e7e2cd" },
      expo: { wall: "#d9d9ca", floor: "#9da99d", accent: "#456d72", light: "#e6eee4" }
    }[theme] || { wall: "#ddd0b9", floor: "#b79a72", accent: "#9c5b3f", light: "#f6ddb1" };

    const bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, "#e9dfcb");
    bg.addColorStop(1, "#c8bca7");
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);

    const poly = (pts, fill, stroke, width) => {
      g.beginPath();
      pts.forEach((p, i) => { if (i === 0) g.moveTo(p[0], p[1]); else g.lineTo(p[0], p[1]); });
      g.closePath();
      if (fill) { g.fillStyle = fill; g.fill(); }
      if (stroke) { g.strokeStyle = stroke; g.lineWidth = width || 1; g.stroke(); }
    };

    // Cutaway room: a little paper diorama with two side walls and a wood floor.
    const backL = W * 0.28;
    const backR = W * 0.72;
    const backTop = H * 0.12;
    const backBottom = H * 0.56;
    const frontL = W * 0.06;
    const frontR = W * 0.94;
    const frontBottom = H * 0.94;
    poly([[0, 0], [W, 0], [W, H], [0, H]], "rgba(74,63,47,.1)");
    poly([[backL, backBottom], [backR, backBottom], [backR, backTop], [backL, backTop]], P.wall, "rgba(81,70,53,.24)", 1);
    poly([[frontL, frontBottom], [backL, backBottom], [backL, backTop], [frontL, H * 0.31]], P.wall, "rgba(81,70,53,.2)", 1);
    poly([[frontR, frontBottom], [backR, backBottom], [backR, backTop], [frontR, H * 0.31]], P.wall, "rgba(81,70,53,.2)", 1);
    poly([[frontL, frontBottom], [frontR, frontBottom], [backR, backBottom], [backL, backBottom]], P.floor, "rgba(81,70,53,.25)", 1);
    // floorboards
    g.strokeStyle = "rgba(83,63,42,.18)";
    g.lineWidth = 0.8;
    for (let i = 1; i < 7; i++) {
      const t = i / 7;
      g.beginPath();
      g.moveTo(frontL + (backL - frontL) * t, frontBottom + (backBottom - frontBottom) * t);
      g.lineTo(frontR + (backR - frontR) * t, frontBottom + (backBottom - frontBottom) * t);
      g.stroke();
    }
    // back-wall skirting
    g.fillStyle = "rgba(83,68,48,.2)";
    g.fillRect(backL, backBottom - 4, backR - backL, 4);

    // Warm light from a paper lamp.
    const lamp = g.createRadialGradient(W * 0.62, H * 0.22, 2, W * 0.62, H * 0.22, W * 0.34);
    lamp.addColorStop(0, "rgba(255,233,184,.72)");
    lamp.addColorStop(1, "rgba(255,233,184,0)");
    g.fillStyle = lamp;
    g.fillRect(0, 0, W, H);

    // Window / shutter on the back wall
    g.fillStyle = "rgba(249,240,220,.55)";
    g.fillRect(W * 0.33, H * 0.2, W * 0.1, H * 0.16);
    g.strokeStyle = "rgba(82,74,56,.34)";
    g.lineWidth = 1;
    g.strokeRect(W * 0.33, H * 0.2, W * 0.1, H * 0.16);
    g.beginPath();
    g.moveTo(W * 0.38, H * 0.2); g.lineTo(W * 0.38, H * 0.36);
    g.moveTo(W * 0.33, H * 0.28); g.lineTo(W * 0.43, H * 0.28);
    g.stroke();

    const miniPerson = (x, y, h, coat, scarf, label, labelColor) => {
      const head = h * 0.17;
      g.save();
      g.fillStyle = "rgba(38,43,32,.22)";
      g.beginPath(); g.ellipse(x + h * 0.06, y + 2, h * 0.18, h * 0.055, 0, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "#35453b";
      g.lineWidth = Math.max(1.2, h * 0.085);
      g.lineCap = "round";
      g.beginPath(); g.moveTo(x, y - h * 0.1); g.lineTo(x - h * 0.045, y); g.moveTo(x, y - h * 0.1); g.lineTo(x + h * 0.045, y); g.stroke();
      g.fillStyle = coat;
      g.beginPath();
      g.moveTo(x - h * 0.15, y - h * 0.62);
      g.quadraticCurveTo(x - h * 0.2, y - h * 0.24, x - h * 0.1, y - h * 0.12);
      g.lineTo(x + h * 0.1, y - h * 0.12);
      g.quadraticCurveTo(x + h * 0.2, y - h * 0.24, x + h * 0.15, y - h * 0.62);
      g.closePath(); g.fill();
      g.fillStyle = scarf;
      g.fillRect(x - h * 0.11, y - h * 0.64, h * 0.22, h * 0.045);
      g.fillStyle = "#d4ac87";
      g.beginPath(); g.arc(x, y - h * 0.76, head, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#2c3630";
      g.beginPath(); g.arc(x, y - h * 0.79, head * 1.02, Math.PI * 1.02, Math.PI * 1.98); g.fill();
      g.restore();
      if (label) {
        g.save();
        g.font = '500 8px "PingFang SC","Microsoft YaHei",sans-serif';
        g.textAlign = "center";
        const tw = g.measureText(label).width + 8;
        g.fillStyle = labelColor || "rgba(248,241,228,.94)";
        rrPath(g, x - tw / 2, y + 4, tw, 13, 5);
        g.fill();
        g.fillStyle = "#435342";
        g.fillText(label, x, y + 13.5);
        g.restore();
      }
    };

    // Common counter/shelves vary slightly by type.
    const counterY = H * 0.66;
    const counterL = W * 0.36;
    const counterR = W * 0.64;
    if (!["home", "clinic", "sorting"].includes(theme)) {
      g.fillStyle = "rgba(69,53,37,.18)";
      rrPath(g, counterL + 5, counterY + 8, counterR - counterL, H * 0.16, 3);
      g.fill();
      g.fillStyle = "#8c6a4c";
      rrPath(g, counterL, counterY, counterR - counterL, H * 0.16, 3);
      g.fill();
      g.fillStyle = "#c7ad89";
      rrPath(g, counterL, counterY, counterR - counterL, H * 0.06, 2);
      g.fill();
      g.strokeStyle = "rgba(63,48,34,.38)";
      g.lineWidth = 1;
      g.strokeRect(counterL, counterY, counterR - counterL, H * 0.16);
    }

    if (theme === "goods" || theme === "pharmacy" || theme === "tea" || theme === "delivery" || theme === "food") {
      // back shelves
      g.fillStyle = "rgba(112,86,57,.82)";
      g.fillRect(W * 0.42, H * 0.28, W * 0.16, H * 0.22);
      g.fillStyle = "rgba(250,239,215,.44)";
      for (let r = 0; r < 3; r++) {
        g.fillRect(W * 0.425, H * (0.3 + r * 0.065), W * 0.15, 1.4);
        for (let c = 0; c < 5; c++) {
          g.fillStyle = ["#b96a4d", "#71836a", "#c49a57", "#7e8e94"][(r + c) % 4];
          g.fillRect(W * (0.432 + c * 0.026), H * (0.275 + r * 0.065), W * 0.013, H * 0.038);
        }
      }
    }
    if (theme === "food" || theme === "tea") {
      // steam bowls
      g.fillStyle = "rgba(246,231,200,.9)";
      g.beginPath(); g.ellipse(W * 0.46, counterY - 1, W * 0.035, 4, 0, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "rgba(255,244,220,.64)";
      g.lineWidth = 1.2;
      for (let i = -1; i <= 1; i++) {
        g.beginPath();
        g.moveTo(W * 0.46 + i * 5, counterY - 4);
        g.quadraticCurveTo(W * 0.46 + i * 8, counterY - 14, W * 0.46 + i * 4, counterY - 23);
        g.stroke();
      }
    }
    if (theme === "home") {
      // bed and desk replace the counter
      g.fillStyle = "#8d634a";
      rrPath(g, W * 0.31, H * 0.62, W * 0.24, H * 0.22, 3);
      g.fill();
      g.fillStyle = "#e1d3b8";
      rrPath(g, W * 0.33, H * 0.64, W * 0.2, H * 0.16, 4);
      g.fill();
      g.fillStyle = "#c36a55";
      g.fillRect(W * 0.34, H * 0.665, W * 0.08, H * 0.045);
      g.fillStyle = "#76583f";
      g.fillRect(W * 0.61, H * 0.62, W * 0.13, H * 0.035);
      g.fillRect(W * 0.62, H * 0.62, 3, H * 0.16);
      g.fillRect(W * 0.71, H * 0.62, 3, H * 0.16);
      g.fillStyle = "rgba(248,217,157,.9)";
      g.beginPath(); g.arc(W * 0.67, H * 0.59, 4, 0, Math.PI * 2); g.fill();
    } else if (theme === "clinic") {
      g.fillStyle = "#e6e4d4";
      rrPath(g, W * 0.3, H * 0.62, W * 0.22, H * 0.2, 3);
      g.fill();
      g.fillStyle = "#98aaa0";
      g.fillRect(W * 0.62, H * 0.57, W * 0.12, H * 0.03);
      g.fillRect(W * 0.64, H * 0.57, 2, H * 0.19);
      g.fillRect(W * 0.72, H * 0.57, 2, H * 0.19);
      g.fillStyle = "#b95643";
      g.fillRect(W * 0.67, H * 0.46, 3, 12);
      g.fillRect(W * 0.655, H * 0.475, 12, 3);
    } else if (theme === "sorting") {
      g.fillStyle = "#6c7568";
      g.fillRect(W * 0.28, H * 0.62, W * 0.48, H * 0.06);
      g.fillStyle = "#555d52";
      for (let i = 0; i < 4; i++) g.fillRect(W * (0.3 + i * 0.115), H * 0.68, 3, H * 0.15);
      for (let i = 0; i < 4; i++) {
        g.fillStyle = ["#b18b5b", "#c3a77e", "#967752"][i % 3];
        rrPath(g, W * (0.3 + i * 0.11), H * 0.55, 16, 12, 2);
        g.fill();
      }
    } else if (theme === "expo") {
      g.fillStyle = "rgba(69,109,114,.2)";
      g.fillRect(W * 0.36, H * 0.22, W * 0.28, H * 0.26);
      g.strokeStyle = "rgba(69,109,114,.55)";
      g.strokeRect(W * 0.36, H * 0.22, W * 0.28, H * 0.26);
      g.fillStyle = "#456d72";
      g.fillRect(W * 0.4, H * 0.54, W * 0.2, H * 0.06);
      g.fillStyle = "#f1e7d0";
      g.font = '600 8px "PingFang SC","Microsoft YaHei",sans-serif';
      g.textAlign = "center";
      g.fillText("CANTON FAIR", W * 0.5, H * 0.29);
    } else if (theme === "delivery") {
      for (let i = 0; i < 3; i++) {
        g.fillStyle = ["#b18b5b", "#c8ad83", "#9d7d58"][i];
        rrPath(g, W * (0.28 + i * 0.05), H * (0.69 - i * 0.03), 22, 16 + i * 4, 2);
        g.fill();
      }
    }

    // door on the right
    g.fillStyle = "rgba(72,59,44,.6)";
    g.fillRect(W * 0.73, H * 0.28, W * 0.08, H * 0.28);
    g.strokeStyle = "rgba(248,235,210,.35)";
    g.strokeRect(W * 0.74, H * 0.29, W * 0.06, H * 0.26);
    g.fillStyle = "rgba(249,240,220,.8)";
    g.beginPath(); g.arc(W * 0.785, H * 0.43, 1.6, 0, Math.PI * 2); g.fill();

    // people: player and attendant. These are props in a true-size diorama.
    const personH = Math.max(24, Math.min(42, H * 0.23));
    miniPerson(W * 0.46, H * 0.85, personH, "#446d5c", "#b3503b", "你");
    const attendantX = theme === "home" ? W * 0.67 : W * 0.58;
    const attendantY = theme === "home" ? H * 0.7 : counterY - 2;
    miniPerson(attendantX, attendantY, personH * 0.93, P.accent, "#e3c08b", theme === "home" ? "陈姨" : "店员");

    // small map-style labels
    g.save();
    g.font = '500 8px "PingFang SC","Microsoft YaHei",sans-serif';
    g.textAlign = "center";
    const label = (text, x, y) => {
      const tw = g.measureText(text).width + 10;
      g.fillStyle = "rgba(249,242,228,.92)";
      rrPath(g, x - tw / 2, y - 7, tw, 14, 6);
      g.fill();
      g.strokeStyle = "rgba(70,86,66,.25)";
      g.lineWidth = 0.7;
      g.stroke();
      g.fillStyle = "rgba(54,72,58,.8)";
      g.fillText(text, x, y + 3.5);
    };
    if (theme !== "home" && theme !== "clinic" && theme !== "sorting") label("柜台", W * 0.5, counterY - 12);
    if (theme === "home") label("窗", W * 0.38, H * 0.17);
    label("门", W * 0.77, H * 0.8);

    // paper box frame and soft vignette
    g.strokeStyle = "rgba(62,77,61,.28)";
    g.lineWidth = 1;
    g.strokeRect(0.5, 0.5, W - 1, H - 1);
    const vignette = g.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.2, W * 0.5, H * 0.5, Math.max(W, H) * 0.72);
    vignette.addColorStop(0, "rgba(45,45,33,0)");
    vignette.addColorStop(1, "rgba(45,45,33,.2)");
    g.fillStyle = vignette;
    g.fillRect(0, 0, W, H);
  }

  function openShop(shopId, options) {
    options = options || {};
    if (!state) return;
    const shop = D.SHOPS[shopId];
    if (!shop) return;
    if (!shopIsOpen(shop)) {
      const wait = minutesUntilShopOpen(shop);
      const canWait = wait <= 240;
      const html = `
        <div class="modal-sheet menu-panel">
          ${modalHead("门口", shop.name, `${shop.hoursLabel} · 现在还没有开门`)}
          <div class="modal-body">
            <p class="intro-quote">${escapeHTML(shop.subtitle)}<small>铁闸拉着，里面还有一盏灯没关。</small></p>
            <p class="modal-note">距离下次开门还有大约 ${durationString(wait)}。${canWait ? "可以在门口等一会儿。" : "还有很久，不如先去逛逛。"}</p>
            <div class="modal-actions">
              <button class="btn" data-close>先走</button>
              ${canWait ? `<button class="btn btn-primary" id="shopWait">等到开门</button>` : ""}
            </div>
          </div>
        </div>`;
      openModal(html, {
        onMount: (root) => {
          const waitBtn = root.querySelector("#shopWait");
          if (waitBtn) waitBtn.addEventListener("click", () => {
            closeModal(true);
            // 等开门前同样做生命保护：4 小时不吃不喝也可能等死
            guardedWait(wait, () => {
              timeSkip({
                kicker: "等开门",
                title: shop.name,
                text: "你在门口站了一会儿，看完了一条街的人来人往。",
                minutes: wait,
                onDone: () => { if (state && state.phase === "playing") openShop(shopId); }
              });
            });
          });
        }
      });
      return;
    }
    const body = buildShopBody(shop);
    const diorama = interiorMode ? "" : dioramaHtml(dioramaThemeForShop(shop), shop.name);
    const html = `
      <div class="modal-sheet">
        ${modalHead(shop.type === "clinic" ? "身体要紧" : "街坊铺头", shop.name, shop.subtitle, true)}
        <div class="modal-body" id="shopBody">${diorama}${body}</div>
      </div>`;
    openModal(html, {
      className: options.className || "",
      onMount: (root) => {
        root.querySelectorAll("[data-buy]").forEach(btn => {
          btn.addEventListener("click", () => buyItem(btn.dataset.buy, shop.id));
        });
        root.querySelectorAll("[data-eat]").forEach(btn => {
          btn.addEventListener("click", () => eatAtShop(btn.dataset.eat, shop.id));
        });
        const treat = root.querySelector("#clinicTreat");
        if (treat) treat.addEventListener("click", () => clinicTreat(shop.id, false));
        const volunteer = root.querySelector("#clinicVolunteer");
        if (volunteer) volunteer.addEventListener("click", () => clinicTreat(shop.id, true));
      }
    });
    if (options.keepScroll) {
      requestAnimationFrame(() => {
        const bodyEl = $("shopBody");
        if (bodyEl) bodyEl.parentElement.scrollTop = options.scroll || 0;
      });
    }
  }

  function refreshShop(shopId) {
    if (!modalOpen) return;
    const scroll = dom.modalContent.scrollTop;
    openShop(shopId, { scroll, keepScroll: true });
  }

  function buildShopBody(shop) {
    if (shop.type === "clinic") return buildClinicBody(shop);
    const rows = shop.stock.map(itemId => {
      const item = D.ITEMS[itemId];
      if (!item) return "";
      const have = state.inventory[itemId] || 0;
      const disabled = state.money < item.price;
      const soldOutTool = item.kind === "tool" && have > 0;
      return `<div class="shop-item">
        <div class="shop-item-icon">${escapeHTML(item.icon)}</div>
        <div class="shop-item-info"><b>${escapeHTML(item.name)}${shop.type === "goods" && have ? ` ×${have}` : ""}</b><span>${escapeHTML(item.desc)}</span></div>
        ${shop.type === "food"
          ? `<button class="shop-item-buy" data-eat="${item.id}" ${disabled ? "disabled" : ""}>${money(item.price)}<small>来一份</small></button>`
          : `<button class="shop-item-buy" data-buy="${item.id}" ${disabled || soldOutTool ? "disabled" : ""}>${money(item.price)}<small>${soldOutTool ? "已有" : "买"}</small></button>`}
      </div>`;
    }).join("");
    return `<div class="shop-wallet"><span>你的现金</span><b>${money(state.money)}</b></div>
      <div class="shop-grid">${rows}</div>
      <p class="modal-note">${escapeHTML(shop.note)} · 营业时间 ${escapeHTML(shop.hoursLabel)} · 吃东西会花掉一些时间。</p>
      <div class="modal-actions"><button class="btn btn-ghost" data-close>先不买</button><button class="btn btn-primary" data-close>离开</button></div>`;
  }

  function buildClinicBody(shop) {
    const isHospital = shop.id === "hospital";
    const cost = isHospital ? 150 : 80;
    const heal = isHospital ? 55 : 30;
    const mins = isHospital ? 90 : 60;
    const ill = illnessData();
    const canVolunteer = !state.flags["volunteered_" + state.day] && state.money < cost && (!!ill || state.hp < 50);
    const need = !!ill || state.hp < 95;
    return `<div class="shop-wallet"><span>你的现金</span><b>${money(state.money)}</b></div>
      <div class="heal-service">
        <div>
          <h4>${isHospital ? "急诊处理" : "中医门诊"}</h4>
          <p>${ill ? `当前病症：${ill.name}。${ill.desc}` : "你暂时没有明显病症。"}<br>治疗后：病症痊愈，生命 +${heal}，约 ${durationString(mins)}。</p>
        </div>
        <button class="btn btn-primary" id="clinicTreat" ${!need || state.money < cost ? "disabled" : ""}>${money(cost)} · 治疗</button>
      </div>
      ${canVolunteer ? `<div class="heal-service" style="border-color:rgba(184,73,52,.32);background:rgba(184,73,52,.04);">
        <div><h4>实在拿不出钱</h4><p>医院有社区义工名额。帮工三小时，抵这笔诊金。身体会累，但病会好。</p></div>
        <button class="btn" id="clinicVolunteer">做义工抵诊金</button>
      </div>` : ""}
      <p class="modal-note">买药更便宜，但要对症。小病拖成大病，代价会更高。</p>
      <div class="modal-actions"><button class="btn btn-ghost" data-close>先不治</button><button class="btn btn-primary" data-close>离开</button></div>`;
  }

  function buyItem(itemId, shopId) {
    if (!state) return;
    const item = D.ITEMS[itemId];
    if (!item) return;
    if (state.money < item.price) { showToast("钱不够", "先想办法赚一点。", "info"); return; }
    if (item.kind === "tool" && (state.inventory[itemId] || 0) > 0) {
      showToast("已经有一把了", "包里那把还能用。", "info");
      return;
    }
    state.money -= item.price;
    state.stats.spent += item.price;
    state.inventory[itemId] = (state.inventory[itemId] || 0) + 1;
    updateHUD(true);
    saveGame(true);
    showToast(`买到 ${item.name}`, `${money(item.price)} · 已放进行囊（B）`, "money", 3200);
    if (window.Audio3D) Audio3D.play("buy");
    refreshShop(shopId);
  }

  function eatAtShop(itemId, shopId) {
    if (!state) return;
    const item = D.ITEMS[itemId];
    if (!item) return;
    if (state.money < item.price) { showToast("钱不够", "先看看别家。", "info"); return; }
    state.money -= item.price;
    state.stats.spent += item.price;
    state.stats.meals += 1;
    applyConsumable(item);
    advanceGameTime(14);
    updateHUD(true);
    saveGame(true);
    const recovered = [];
    if (item.hunger) recovered.push(`饱食 +${item.hunger}`);
    if (item.hp) recovered.push(`生命 +${item.hp}`);
    if (item.stamina) recovered.push(`体力 +${item.stamina}`);
    if (item.cures) recovered.push(`治好了${D.ILLNESSES[item.cures].name}`);
    showToast(`吃了一碗${item.name}`, recovered.join(" · ") || "胃里暖了一点。", "money", 3200);
    if (window.Audio3D) Audio3D.play("eat");
    refreshShop(shopId);
    checkFailure();
  }

  function applyConsumable(item) {
    if (!state || !item) return;
    if (item.hunger) state.hunger = clamp(state.hunger + item.hunger, 0, 100);
    if (item.hp) state.hp = clamp(state.hp + item.hp, 0, 100);
    if (item.stamina) state.stamina = clamp(state.stamina + item.stamina, 0, maxStamina());
    if (item.cures && state.illness && state.illness.id === item.cures) cureIllness(true);
    else if (item.cures && !state.illness) {
      // It still has a gentle restorative effect.
      state.hp = clamp(state.hp + 1, 0, 100);
    }
    state.flags.hungerWarned = state.hunger <= 0;
    updateHUD(true);
  }

  function clinicTreat(shopId, volunteer) {
    if (!state) return;
    if (window.Audio3D) Audio3D.play("heal");
    const isHospital = shopId === "hospital";
    const cost = isHospital ? 150 : 80;
    const heal = isHospital ? 55 : 30;
    const mins = isHospital ? 90 : 60;
    if (volunteer) {
      if (state.flags["volunteered_" + state.day]) return;
      if (!state.illness && state.hp >= 50) return;
      closeModal(true);
      timeSkip({
        kicker: "得到帮助",
        title: "社区义工 · 三小时",
        text: "你帮着搬药箱、指路、把轮椅推回走廊尽头。护士最后给你端来一杯温水。",
        minutes: 180,
        // 先结算治疗与回血，再走三小时：否则 hp<50/带病的人会在 advanceGameTime 里先倒下，
        // after 被 phase!=="playing" 拦住，治病和回血都不执行（专门坑没钱看病的人）。
        before: () => {
          if (state.illness) cureIllness(true);
          state.hp = clamp(state.hp + 22, 0, 100);
          state.hunger = clamp(state.hunger - 8, 0, 100);
          state.flags["volunteered_" + state.day] = true;
          updateHUD(true);
          saveGame(true);
        },
        onDone: () => {
          showToast("病好了", "虽然很累，但总算没有硬撑下去。", "info", 4500);
        }
      });
      return;
    }
    if (!state.illness && state.hp >= 95) { showToast("身体没什么大碍", "别乱花这个钱。", "info"); return; }
    if (state.money < cost) { showToast("诊金不够", "医院不是善堂，但社区义工会帮你。", "info"); return; }
    state.money -= cost;
    state.stats.spent += cost;
    if (state.illness) cureIllness(true);
    state.hp = clamp(state.hp + heal, 0, 100);
    advanceGameTime(mins);
    updateHUD(true);
    saveGame(true);
    showToast("治疗结束", `花费 ${money(cost)} · 生命恢复到 ${Math.ceil(state.hp)}`, "info", 4200);
    refreshShop(shopId);
    checkFailure();
  }

  // =========================================================
  // Bag
  // =========================================================
  function openBag() {
    if (!state) return;
    const entries = Object.keys(state.inventory).filter(id => state.inventory[id] > 0 && D.ITEMS[id]);
    const items = entries.map(id => {
      const item = D.ITEMS[id];
      const count = state.inventory[id];
      const usable = item.kind === "food" || item.kind === "med";
      return `<div class="inv-item">
        <em>×${count}</em>
        <div class="inv-item-icon">${escapeHTML(item.icon)}</div>
        <b>${escapeHTML(item.name)}</b>
        <span>${escapeHTML(item.desc)}</span>
        ${usable ? `<button data-use="${item.id}">使用</button>` : ""}
      </div>`;
    }).join("");
    const ill = illnessData();
    const html = `
      <div class="modal-sheet">
        ${modalHead("随身行李", "行囊", "一只旧背包，装着你在这里全部的家当。")}
        <div class="modal-body">
          <div class="inventory-wallet">
            <div><span>现金</span><b>${money(state.money)}</b></div>
            <div><span>生命</span><b>${Math.ceil(state.hp)} / 100</b></div>
            <div><span>饱食</span><b>${Math.ceil(state.hunger)} / 100</b></div>
            <div><span>体力</span><b>${Math.ceil(state.stamina)} / ${maxStamina()}</b></div>
          </div>
          ${ill ? `<div class="job-warning"><svg><use href="#i-med"/></svg><span>你现在患有「${ill.name}」。${escapeHTML(ill.hint)}</span></div>` : ""}
          <div class="inv-section-title">随身物品<small>食物和药随时可用</small></div>
          <div class="inventory-grid">${items || `<div class="inventory-empty">行囊是空的。去便利店或者食店买点东西吧。</div>`}</div>
          <div class="inv-section-title">常驻状态<small>自动生效</small></div>
          <div class="buff-list">
            ${hasItem("umbrella") ? `<span class="buff-pill">折叠伞 · 下雨自动撑伞</span>` : `<span class="buff-pill" style="opacity:.55;">没有伞 · 下雨会淋湿</span>`}
            ${hasFlag("lodged") ? `<span class="buff-pill">石牌村床位 · 可回住处睡觉</span>` : `<span class="buff-pill" style="opacity:.55;">尚未找到住处</span>`}
            ${hasFlag("expo_lead") ? `<span class="buff-pill">琶洲志愿者证</span>` : ""}
          </div>
          <p class="modal-note">吃东西会花一点时间。生病时，吃对药或者去医院，别硬撑。</p>
          <div class="modal-actions"><button class="btn btn-primary" data-close>收好行李</button></div>
        </div>
      </div>`;
    openModal(html, {
      onMount: (root) => {
        root.querySelectorAll("[data-use]").forEach(btn => {
          btn.addEventListener("click", () => useItem(btn.dataset.use));
        });
      }
    });
  }

  function useItem(itemId) {
    if (!state) return;
    const item = D.ITEMS[itemId];
    if (!item || !state.inventory[itemId]) return;
    if (item.kind === "med") {
      if (!state.illness) { showToast("现在用不上", "没有对应的病症，先收着。", "info"); return; }
      if (state.illness.id !== item.cures) {
        showToast("药不对症", `你现在的病是「${D.ILLNESSES[state.illness.id].name}」。`, "danger");
        return;
      }
      state.inventory[itemId] -= 1;
      cureIllness(false);
      state.hp = clamp(state.hp + 7, 0, 100);
      advanceGameTime(8);
      updateHUD(true);
      saveGame(true);
      showToast(`吃了${item.name}`, "药力慢慢上来，身体松了一点。", "info", 3600);
      refreshBag();
      return;
    }
    if (item.kind === "food") {
      state.inventory[itemId] -= 1;
      state.stats.meals += 1;
      applyConsumable(item);
      advanceGameTime(9);
      updateHUD(true);
      saveGame(true);
      const bits = [];
      if (item.hunger) bits.push(`饱食 +${item.hunger}`);
      if (item.hp) bits.push(`生命 +${item.hp}`);
      if (item.stamina) bits.push(`体力 +${item.stamina}`);
      showToast(`吃了${item.name}`, bits.join(" · "), "money", 3200);
      refreshBag();
      return;
    }
    if (item.kind === "tool") {
      showToast(item.name, item.id === "umbrella" ? "下雨时会自动撑开。" : "会一直放在行囊里。", "info");
    }
  }

  function refreshBag() {
    if (!modalOpen) return;
    const scroll = dom.modalContent.scrollTop;
    openBag();
    requestAnimationFrame(() => { if (dom.modalContent) dom.modalContent.scrollTop = scroll; });
  }

  // =========================================================
  // Journal: quests, discoveries, map
  // =========================================================
  function openJournal(tab) {
    if (!state) return;
    const active = tab || "quest";
    const html = `
      <div class="modal-sheet">
        ${modalHead("城市手账", "落脚广州", `第 ${state.day} 天 · 见闻 ${discoveredCount()} / ${TOTAL_DISCOVERIES} · 活路 ${uniqueJobCount()} 种`)}
        <div class="modal-body">
          <div class="journal-tabs">
            <button class="journal-tab" data-tab="quest">任务<span>${state.stage >= 2 ? 1 : 2}</span></button>
            <button class="journal-tab" data-tab="discovery">见闻<span>${discoveredCount()}</span></button>
            <button class="journal-tab" data-tab="map">全图</button>
          </div>
          <div id="journalBody"></div>
        </div>
      </div>`;
    openModal(html, {
      onMount: (root) => {
        root.querySelectorAll(".journal-tab").forEach(btn => {
          btn.addEventListener("click", () => {
            root.querySelectorAll(".journal-tab").forEach(b => b.classList.toggle("active", b === btn));
            renderJournalTab(root, btn.dataset.tab);
          });
        });
        root.querySelector(`.journal-tab[data-tab="${active}"]`)?.click();
      }
    });
  }

  function renderJournalTab(root, tab) {
    const body = root.querySelector("#journalBody");
    if (!body) return;
    if (tab === "quest") body.innerHTML = questJournalHtml();
    else if (tab === "discovery") body.innerHTML = discoveryJournalHtml();
    else {
      jmZoom = 1; jmPanX = 0; jmPanY = 0;
      journalLocSig = ""; // 信息条 DOM 是新建的，清掉签名确保首次必定写入
      body.innerHTML = `<div class="journal-map-wrap">
          <canvas id="journalMapCanvas"></canvas>
          <div class="jm-controls">
            <button class="jm-btn jm-locate" id="jmLocate" title="定位到当前位置">定位</button>
            <button class="jm-btn" id="jmZoomIn" title="放大">＋</button>
            <button class="jm-btn" id="jmZoomOut" title="缩小">－</button>
            <button class="jm-btn jm-reset" id="jmReset" title="复位">复位</button>
            <span class="jm-zoom-label">100%</span>
          </div>
        </div>
        <div class="journal-loc paper-panel" id="journalLoc" role="status" aria-live="polite">
          <span class="journal-loc-kicker">当前位置</span>
          <svg class="journal-loc-icon"><use href="#i-pin"/></svg>
          <b id="journalLocName">—</b>
          <span id="journalLocDistrict"></span>
          <span class="journal-loc-coord" id="journalLocCoord"></span>
        </div>
        <div class="journal-map-hint"><span>点击设目的地 · 滚轮/双指缩放 · 拖拽平移 · 双击复位 · 定位回到你</span><span class="legend-inline"><span><i class="legend-dot"></i>你</span><span><i class="legend-dot gold"></i>活路</span><span><i class="legend-dot green"></i>生活</span><span><i class="legend-line metro"></i>地铁</span><span><i class="legend-line bus"></i>公交</span></span></div>`;
      const canvas = body.querySelector("#journalMapCanvas");
      if (canvas) {
        requestAnimationFrame(() => {
          if (!document.body.contains(canvas)) return;
          jmCanvasRef = canvas;
          bindJournalMapControls(canvas, body);
          // 进入全图默认定位到玩家当前位置一次
          jmLocatePlayer(true);
        });
      }
    }
  }

  // ---------------------------------------------------------
  // 手账全图：缩放 / 平移 / 点击目的地
  // ---------------------------------------------------------
  // 手账大图拖拽合帧：pointermove 可能一帧内触发多次，原实现每个事件都同步
  // 重绘整张大图（拖拽 30 次移动 = 30 次重绘 + 主线程阻塞）；改为每帧最多重绘一次。
  let jmRenderRaf = 0;
  function jmRequestRender() {
    if (!jmCanvasRef || !document.body.contains(jmCanvasRef)) return;
    if (jmRenderRaf) return;
    jmRenderRaf = requestAnimationFrame(() => {
      jmRenderRaf = 0;
      if (!jmCanvasRef || !document.body.contains(jmCanvasRef)) return;
      renderJournalMap(jmCanvasRef);
    });
  }
  function jmCancelPendingRender() {
    if (jmRenderRaf) {
      cancelAnimationFrame(jmRenderRaf);
      jmRenderRaf = 0;
    }
  }

  function jmClampPan() {
    if (!jmCanvasRef) return;
    const rect = jmCanvasRef.getBoundingClientRect();
    const cw = Math.max(240, rect.width);
    const ch = Math.max(200, rect.height);
    const scale = jmFitScale * jmZoom;
    const dw = D.WORLD.w * scale;
    const dh = D.WORLD.h * scale;
    // 至少保留 60px 地图在视口内，防止拖丢
    const mx = Math.max(0, (dw - cw) / 2) + Math.max(60, cw * 0.3);
    const my = Math.max(0, (dh - ch) / 2) + Math.max(60, ch * 0.3);
    jmPanX = clamp(jmPanX, -mx, mx);
    jmPanY = clamp(jmPanY, -my, my);
  }

  function jmZoomAt(clientX, clientY, factor) {
    if (!jmCanvasRef) return;
    const rect = jmCanvasRef.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const cw = Math.max(240, rect.width);
    const ch = Math.max(200, rect.height);
    const oldScale = jmFitScale * jmZoom;
    const oldOx = (cw - D.WORLD.w * oldScale) / 2 + jmPanX;
    const oldOy = (ch - D.WORLD.h * oldScale) / 2 + jmPanY;
    // 光标下的世界坐标保持不动
    const wx = (px - oldOx) / oldScale;
    const wy = (py - oldOy) / oldScale;
    jmZoom = clamp(jmZoom * factor, JM_ZOOM_MIN, JM_ZOOM_MAX);
    const newScale = jmFitScale * jmZoom;
    jmPanX = px - wx * newScale - (cw - D.WORLD.w * newScale) / 2;
    jmPanY = py - wy * newScale - (ch - D.WORLD.h * newScale) / 2;
    jmClampPan();
    jmRequestRender();
  }

  function jmResetView() {
    jmZoom = 1; jmPanX = 0; jmPanY = 0;
    jmRequestRender();
  }

  // ---------------------------------------------------------
  // 实时位置：最近地标 / 街道 + 城区
  // （手账信息条与 HUD 小条共用；节流计算、复用返回对象，绘制路径不产生每帧分配）
  // ---------------------------------------------------------
  function pointSegmentDist2(px, py, ax, ay, bx, by) {
    const vx = bx - ax, vy = by - ay;
    const wx = px - ax, wy = py - ay;
    const len2 = vx * vx + vy * vy;
    let t = len2 > 0 ? (wx * vx + wy * vy) / len2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const dx = px - (ax + vx * t), dy = py - (ay + vy * t);
    return dx * dx + dy * dy;
  }

  // 结果写入模块级 locInfo 并返回同一对象（调用方只读，不要长期持有）
  function computeLocationInfo(x, y) {
    let bestD2 = Infinity;
    let bestName = "广州街头";
    let bestKind = "landmark";
    for (let i = 0; i < D.LANDMARKS.length; i++) {
      const lm = D.LANDMARKS[i];
      if (!lm.name) continue;
      const dx = x - lm.x, dy = y - lm.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { bestD2 = d2; bestName = lm.name; bestKind = "landmark"; }
    }
    for (let i = 0; i < D.ROADS.length; i++) {
      const road = D.ROADS[i];
      const pts = road.pts;
      if (!pts || pts.length < 2) continue;
      for (let j = 1; j < pts.length; j++) {
        const d2 = pointSegmentDist2(x, y, pts[j - 1][0], pts[j - 1][1], pts[j][0], pts[j][1]);
        if (d2 < bestD2) { bestD2 = d2; bestName = road.name; bestKind = "road"; }
      }
    }
    let districtName = "广州";
    if (M.isRiverChannel && M.isRiverChannel(x, y)) {
      districtName = "珠江";
    } else {
      let bestDD = Infinity;
      for (let i = 0; i < D.DISTRICTS.length; i++) {
        const d = D.DISTRICTS[i];
        const dx = x - d.x, dy = y - d.y;
        const dd = dx * dx + dy * dy;
        if (dd < bestDD) { bestDD = dd; districtName = d.name; }
      }
    }
    locInfo.x = x;
    locInfo.y = y;
    locInfo.name = bestName;
    locInfo.kind = bestKind;
    locInfo.district = districtName;
    locInfo.districtLabel = bestKind === "road" ? "街道" : "地标";
    return locInfo;
  }

  // force=true：位置变化时跳过节流（进入手账时立即取最新位置）
  function getLocationInfo(force) {
    if (!state) return locInfo;
    const px = state.player.x, py = state.player.y;
    if (locInfo.x === px && locInfo.y === py) return locInfo;
    const now = performance.now();
    if (!force && now - locComputedAt < LOC_INFO_STALE_MS) return locInfo;
    locComputedAt = now;
    return computeLocationInfo(px, py);
  }

  // HUD 小条：只在“名字 / 城区”变化时写 DOM
  function refreshHudLocation() {
    if (!state || !dom.hudLocName) return;
    const info = getLocationInfo(false);
    const sig = info.name + "|" + info.district;
    if (sig === hudLocSig) return;
    hudLocSig = sig;
    dom.hudLocName.textContent = info.name;
    if (dom.hudLocDistrict) dom.hudLocDistrict.textContent = info.district ? "· " + info.district : "";
    if (dom.hudLocChip) {
      dom.hudLocChip.title = `当前位置：${info.name} · ${info.district} · 坐标 ${Math.round(info.x)}, ${Math.round(info.y)}`;
    }
  }

  // 手账全图信息条：最近地标/街道 · 城区 · 手账坐标
  function refreshJournalLocation() {
    if (!state) return;
    const root = document.getElementById("journalLoc");
    if (!root) return;
    const info = getLocationInfo(true);
    const cx = Math.round(info.x), cy = Math.round(info.y);
    const sig = info.name + "|" + info.district + "|" + cx + "|" + cy;
    if (sig === journalLocSig) return;
    journalLocSig = sig;
    const nameEl = document.getElementById("journalLocName");
    const districtEl = document.getElementById("journalLocDistrict");
    const coordEl = document.getElementById("journalLocCoord");
    if (nameEl) nameEl.textContent = info.name;
    if (districtEl) districtEl.textContent = info.district ? "· " + info.district : "";
    if (coordEl) coordEl.textContent = `坐标 ${cx}, ${cy}`;
  }

  // ---------------------------------------------------------
  // 手账全图玩家实时标记
  // 金色三角（朝向 state.player.facing）+ 扇形视野 + 两层同心圆呼吸光环。
  // 标记缓存为离屏 sprite：只在 dpr 变化时重建一次，缩放/平移重绘时零渐变分配。
  // ---------------------------------------------------------
  const JM_PLAYER_GOLD = "#cf9f3a";
  function getJournalPlayerSprite(dpr) {
    if (jmPlayerSprite && jmPlayerSpriteDpr === dpr) return jmPlayerSprite;
    const S = 96; // sprite 逻辑尺寸（CSS px），中心即玩家位置
    const cv = document.createElement("canvas");
    cv.width = Math.round(S * dpr);
    cv.height = Math.round(S * dpr);
    const c = cv.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cx = S / 2, cy = S / 2; // 扇形 / 三角朝向：本地 -y 方向（使用时整体旋转）
    // 呼吸光环第一层：外圈大范围淡金渐变
    const haloOuter = c.createRadialGradient(cx, cy, 3, cx, cy, 20);
    haloOuter.addColorStop(0, "rgba(207,159,58,.36)");
    haloOuter.addColorStop(0.55, "rgba(207,159,58,.14)");
    haloOuter.addColorStop(1, "rgba(207,159,58,0)");
    c.fillStyle = haloOuter;
    c.beginPath(); c.arc(cx, cy, 20, 0, Math.PI * 2); c.fill();
    // 呼吸光环第二层：内圈更亮的小圆渐变 + 一道静态描边
    const haloInner = c.createRadialGradient(cx, cy, 1.5, cx, cy, 11);
    haloInner.addColorStop(0, "rgba(234,196,98,.46)");
    haloInner.addColorStop(0.7, "rgba(234,196,98,.16)");
    haloInner.addColorStop(1, "rgba(234,196,98,0)");
    c.fillStyle = haloInner;
    c.beginPath(); c.arc(cx, cy, 11, 0, Math.PI * 2); c.fill();
    c.strokeStyle = "rgba(170,129,42,.5)";
    c.lineWidth = 1;
    c.beginPath(); c.arc(cx, cy, 12.5, 0, Math.PI * 2); c.stroke();
    // 扇形视野（朝向正前方，半角约 34°）
    const fanR = 36, fanHalf = 0.6;
    const fan = c.createRadialGradient(cx, cy, 2, cx, cy, fanR);
    fan.addColorStop(0, "rgba(224,183,86,.46)");
    fan.addColorStop(0.55, "rgba(224,183,86,.19)");
    fan.addColorStop(1, "rgba(224,183,86,0)");
    c.fillStyle = fan;
    c.beginPath();
    c.moveTo(cx, cy);
    c.arc(cx, cy, fanR, -Math.PI / 2 - fanHalf, -Math.PI / 2 + fanHalf);
    c.closePath();
    c.fill();
    c.strokeStyle = "rgba(170,129,42,.3)";
    c.lineWidth = 0.8;
    c.beginPath();
    c.moveTo(cx, cy);
    c.arc(cx, cy, fanR - 1, -Math.PI / 2 - fanHalf, -Math.PI / 2 + fanHalf);
    c.closePath();
    c.stroke();
    // 三角下的纸色底片，压住手绘底图保证可读
    c.save();
    c.shadowColor = "rgba(58,44,14,.32)";
    c.shadowBlur = 3;
    c.shadowOffsetY = 1;
    c.fillStyle = "rgba(250,244,228,.94)";
    c.beginPath(); c.arc(cx, cy, 7.4, 0, Math.PI * 2); c.fill();
    c.restore();
    c.strokeStyle = "rgba(126,92,26,.65)";
    c.lineWidth = 1;
    c.beginPath(); c.arc(cx, cy, 7.4, 0, Math.PI * 2); c.stroke();
    // 金色三角：纸白外描边 + 深金内描边，压在手绘底图上仍然清楚
    c.beginPath();
    c.moveTo(cx, cy - 9);
    c.lineTo(cx + 6, cy + 6.4);
    c.lineTo(cx, cy + 3.8);
    c.lineTo(cx - 6, cy + 6.4);
    c.closePath();
    const tri = c.createLinearGradient(cx, cy - 9, cx, cy + 6.4);
    tri.addColorStop(0, "#e6bd5f");
    tri.addColorStop(0.55, JM_PLAYER_GOLD);
    tri.addColorStop(1, "#bd8c2c");
    c.fillStyle = tri;
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = "rgba(252,246,232,.92)";
    c.stroke();
    c.lineWidth = 0.9;
    c.strokeStyle = "rgba(120,86,20,.85)";
    c.stroke();
    c.fillStyle = "rgba(255,247,220,.92)";
    c.beginPath(); c.arc(cx, cy + 0.5, 1.3, 0, Math.PI * 2); c.fill();
    jmPlayerSprite = cv;
    jmPlayerSpriteDpr = dpr;
    return cv;
  }

  // 只在地图打开、renderJournalMap 重绘时调用；位置由世界坐标经 toLocal 换算
  function drawJournalPlayerMarker(g, toLocal) {
    if (!state || !state.player) return;
    const p = state.player;
    const pos = toLocal(p.x, p.y);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const sprite = getJournalPlayerSprite(dpr);
    const S = 96;
    g.save();
    g.translate(pos.x, pos.y);
    // facing：0 = 朝东(+x)，PI/2 = 朝南(+y)；sprite 默认朝上（-y）
    g.rotate((p.facing || 0) + Math.PI / 2);
    g.drawImage(sprite, -S / 2, -S / 2, S, S);
    g.restore();
    // 名字
    g.save();
    g.font = '600 8px "PingFang SC","Microsoft YaHei",sans-serif';
    g.textAlign = "left";
    g.textBaseline = "middle";
    g.strokeStyle = "rgba(249,243,231,.95)";
    g.lineWidth = 3;
    g.strokeText("阿远", pos.x + 8, pos.y + 11);
    g.fillStyle = "rgba(58,74,52,.92)";
    g.fillText("阿远", pos.x + 8, pos.y + 11);
    g.restore();
  }

  // 把全图视图居中到玩家当前位置（进入全图时自动调用一次，定位按钮可重复调用）
  function jmLocatePlayer(initial) {
    if (!state) return;
    const canvas = jmCanvasRef;
    if (!canvas || !document.body.contains(canvas)) return;
    const rect = canvas.getBoundingClientRect();
    const cw = Math.max(240, rect.width);
    const ch = Math.max(200, rect.height);
    jmFitScale = Math.min(cw / D.WORLD.w, ch / D.WORLD.h);
    if (initial || jmZoom < JM_LOCATE_ZOOM) jmZoom = JM_LOCATE_ZOOM;
    const scale = jmFitScale * jmZoom;
    jmPanX = cw / 2 - state.player.x * scale - (cw - D.WORLD.w * scale) / 2;
    jmPanY = ch / 2 - state.player.y * scale - (ch - D.WORLD.h * scale) / 2;
    jmClampPan();
    jmRequestRender();
  }

  function bindJournalMapControls(canvas, body) {
    const wrap = canvas.parentElement;
    wrap.style.touchAction = "none";
    canvas.style.touchAction = "none";
    canvas.style.cursor = "grab";

    const zoomIn = body.querySelector("#jmZoomIn");
    const zoomOut = body.querySelector("#jmZoomOut");
    const reset = body.querySelector("#jmReset");
    const locate = body.querySelector("#jmLocate");
    const center = () => {
      const r = canvas.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };
    if (zoomIn) zoomIn.addEventListener("click", () => { const c = center(); jmZoomAt(c.x, c.y, 1.3); });
    if (zoomOut) zoomOut.addEventListener("click", () => { const c = center(); jmZoomAt(c.x, c.y, 1 / 1.3); });
    if (reset) reset.addEventListener("click", jmResetView);
    if (locate) locate.addEventListener("click", () => jmLocatePlayer(false));

    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      e.stopPropagation();
      jmZoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.16 : 1 / 1.16);
    }, { passive: false });

    canvas.addEventListener("dblclick", (e) => {
      e.preventDefault();
      jmResetView();
    });

    // 指针：单指拖拽平移，双指捏合缩放
    const pointers = new Map();
    let pinchDist = 0;
    let dragMoved = 0;
    let suppressClick = false;

    canvas.addEventListener("pointerdown", (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
      if (pointers.size === 2) {
        const pts = [...pointers.values()];
        pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
      dragMoved = 0;
      canvas.style.cursor = "grabbing";
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!pointers.has(e.pointerId)) return;
      const prev = pointers.get(e.pointerId);
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        dragMoved += Math.abs(dx) + Math.abs(dy);
        jmPanX += dx;
        jmPanY += dy;
        jmClampPan();
        jmRequestRender();
      } else if (pointers.size === 2) {
        const pts = [...pointers.values()];
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (pinchDist > 0 && d > 0) {
          const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
          jmZoomAt(mid.x, mid.y, d / pinchDist);
        }
        pinchDist = d;
        dragMoved += 10;
      }
    });

    const endPointer = (e) => {
      pointers.delete(e.pointerId);
      pinchDist = 0;
      if (dragMoved > 8) suppressClick = true;
      if (pointers.size === 0) canvas.style.cursor = "grab";
    };
    canvas.addEventListener("pointerup", endPointer);
    canvas.addEventListener("pointercancel", endPointer);

    canvas.addEventListener("click", (e) => {
      if (suppressClick) { suppressClick = false; return; }
      const world = M.journalCanvasToWorld(canvas, e.clientX, e.clientY);
      if (!world) return;
      if (M.isWater(world.x, world.y)) { showToast("前面是珠江", "在地图上选陆地，过江会自动走桥。", "info"); return; }
      let chosen = null;
      let best = 58;
      D.POIS.forEach(poi => {
        if (!poiVisible(poi)) return;
        const d = dist(world.x, world.y, poi.x, poi.y);
        if (d < best) { best = d; chosen = poi; }
      });
      closeModal(true);
      if (chosen) {
        window.setTimeout(() => { if (isWorldActive()) walkTowardPoi(chosen); }, 100);
        showToast("目的地已标好", chosen.name, "info", 2800);
      } else {
        setMoveTarget(world.x, world.y, null);
        showToast("目的地已标好", "沿着路走过去。过江会自动选最近的桥。", "info", 3000);
      }
    });
  }

  function questJournalHtml() {
    const uj = uniqueJobCount();
    const dc = discoveredCount();
    const stage = state.stage;
    const check = (done) => `<span class="obj-check ${done ? "done" : ""}">✓</span>`;
    return `
      <div class="journal-quest ${stage === 0 ? "current" : "done"}">
        <div class="chapter">第一章 · 落脚</div>
        <h3>在广州，先有一张床</h3>
        <p>拿着阿妈写的纸条，去石牌村找陈姨。押金 150 元，七日床位，包水电。</p>
        <div class="obj">${check(!!state.flags.lodged)} 找到陈姨并租下床位</div>
        <div class="obj">${check(!!state.flags.boardRead)} 看过一次招工栏</div>
      </div>
      <div class="journal-quest ${stage === 1 ? "current" : stage > 1 ? "done" : ""}">
        <div class="chapter">第二章 · 谋生</div>
        <h3>找到三条活路，存下 ¥500</h3>
        <p>广州不会主动把工作递到你手上。走进街区，和铺头的人说话，留意地图上的“？”和圆形标记。</p>
        <div class="obj">${check(uj >= 3)} 做过至少 3 种不同的工作 <b style="margin-left:auto;color:var(--ink-faint);font-weight:400;">${Math.min(uj, 3)} / 3</b></div>
        <div class="obj">${check(state.money >= 500)} 存款达到 ¥500 <b style="margin-left:auto;color:var(--ink-faint);font-weight:400;">${money(Math.min(state.money, 500))} / 500</b></div>
      </div>
      <div class="journal-quest ${stage >= 2 ? "current" : ""}">
        <div class="chapter">第三章 · 扎根</div>
        <h3>文明路，一间六平方米的档口</h3>
        <p>顶手费、押金和牌照加起来要 ¥2500。房东说，年轻人想清楚再来，不急着收你的钱。</p>
        <div class="obj">${check(uj >= 4)} 做过 4 种不同的工作 <b style="margin-left:auto;color:var(--ink-faint);font-weight:400;">${Math.min(uj, 4)} / 4</b></div>
        <div class="obj">${check(dc >= 8)} 收集 8 处城市见闻 <b style="margin-left:auto;color:var(--ink-faint);font-weight:400;">${Math.min(dc, 8)} / 8</b></div>
        <div class="obj">${check(state.money >= 2500)} 存到 ¥2500 <b style="margin-left:auto;color:var(--ink-faint);font-weight:400;">${money(Math.min(state.money, 2500))} / 2500</b></div>
      </div>
      <div class="journal-quest">
        <div class="chapter">生存记录</div>
        <h3>第 ${state.day} 天，你还在</h3>
        <p>做过 ${totalJobShifts()} 次工，赚过 ${money(state.stats.totalEarned)}，病过 ${state.stats.illnesses} 次。</p>
      </div>`;
  }

  function discoveryJournalHtml() {
    const cards = D.DISCOVERIES.map((d, i) => {
      const found = !!state.discovered[d.id];
      return `<div class="discovery-card ${found ? "" : "unknown"}">
        <span class="disc-no">${String(i + 1).padStart(2, "0")}</span>
        <h4>${found ? escapeHTML(d.name) : "？？？"}</h4>
        <p>${found ? escapeHTML(d.text) : "还没走到那里。城市把它藏着，等你自己发现。"}</p>
        <div class="disc-place">${escapeHTML(d.place)}</div>
      </div>`;
    }).join("");
    return `<div class="delivery-rules" style="margin-bottom:14px;"><p><strong>城市切片</strong> · 走到地标附近会自动收集。第一次看见和第一百次看见，不是一回事。</p></div>
      <div class="discovery-grid">${cards}</div>`;
  }

  function renderJournalMap(canvas) {
    if (!canvas || !state) return;
    jmCanvasRef = canvas;
    const rect = canvas.getBoundingClientRect();
    const cw = Math.max(240, rect.width);
    const ch = Math.max(200, rect.height);
    jmFitScale = Math.min(cw / D.WORLD.w, ch / D.WORLD.h);
    const scale = jmFitScale * jmZoom;
    const ox = (cw - D.WORLD.w * scale) / 2 + jmPanX;
    const oy = (ch - D.WORLD.h * scale) / 2 + jmPanY;
    const info = M.drawJournalMapBase(canvas, { scale, ox, oy });
    if (!info) return;
    const zoomLabel = canvas.parentElement && canvas.parentElement.querySelector(".jm-zoom-label");
    if (zoomLabel) zoomLabel.textContent = Math.round(jmZoom * 100) + "%";
    const g = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const toLocal = (x, y) => ({ x: info.x + x * info.scale, y: info.y + y * info.scale });
    const target = getQuestTargetPoi();

    // faint district names on the large map
    g.save();
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = '500 12px "STKaiti","KaiTi","Songti SC",serif';
    D.DISTRICTS.forEach(d => {
      if (d.id === "baiyun") return;
      const p = toLocal(d.x, d.y);
      g.fillStyle = "rgba(54,78,60,.16)";
      g.fillText(d.name, p.x, p.y);
    });
    g.font = '400 7px "Helvetica Neue",sans-serif';
    const riverPoint = toLocal(1650, 1327);
    g.fillStyle = "rgba(55,84,77,.3)";
    g.fillText("珠 江  PEARL RIVER", riverPoint.x + 82, riverPoint.y);
    g.restore();

    // discovered places as little red dots
    D.DISCOVERIES.forEach(d => {
      if (!state.discovered[d.id]) return;
      const p = toLocal(d.x, d.y);
      g.fillStyle = "rgba(167,65,47,.76)";
      g.beginPath(); g.arc(p.x, p.y, 2, 0, Math.PI * 2); g.fill();
    });

    // major place names, larger than the miniature base labels
    g.save();
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = '500 8px "PingFang SC","Microsoft YaHei",sans-serif';
    D.LANDMARKS.forEach(lm => {
      if (!lm.name || lm.draw === "bridge") return;
      if (["baiyun", "liuhua-lake", "tianhe-stadium", "zhongda"].includes(lm.id)) return;
      const p = toLocal(lm.x, lm.y + (lm.labelY || 34));
      g.strokeStyle = "rgba(248,242,230,.9)";
      g.lineWidth = 3;
      g.strokeText(lm.name, p.x, p.y);
      g.fillStyle = "rgba(53,73,58,.7)";
      g.fillText(lm.name, p.x, p.y);
    });
    g.restore();

    // all interactable points
    D.POIS.forEach(poi => {
      if (!poiVisible(poi)) return;
      const p = toLocal(poi.x, poi.y);
      const job = poi.kind === "job" ? D.JOBS[poi.jobId] : null;
      const known = !job || state.knownJobs[job.id];
      const isTarget = target && target.id === poi.id;
      let col = "#526653";
      if (job) col = known ? "#a47b32" : "#8b8a74";
      if (poi.kind === "final") col = "#a74431";
      if (poi.kind === "transit") col = poi.hasMetro ? "#426c70" : "#8b7445";
      g.fillStyle = "rgba(248,242,229,.94)";
      g.strokeStyle = col;
      g.lineWidth = isTarget ? 2 : 1;
      g.beginPath(); g.arc(p.x, p.y, isTarget ? 5.2 : 3.4, 0, Math.PI * 2); g.fill(); g.stroke();
      if (isTarget) {
        g.strokeStyle = "rgba(169,68,48,.6)";
        g.lineWidth = 1;
        g.beginPath(); g.arc(p.x, p.y, 9, 0, Math.PI * 2); g.stroke();
      }
    });

    // labels for the useful points
    g.font = '500 8px "PingFang SC","Microsoft YaHei",sans-serif';
    g.textAlign = "left";
    g.textBaseline = "middle";
    D.POIS.forEach(poi => {
      if (!poiVisible(poi)) return;
      const job = poi.kind === "job" ? D.JOBS[poi.jobId] : null;
      if (job && !state.knownJobs[job.id]) return;
      if (!["job", "home", "final", "board"].includes(poi.kind)) return;
      if (job && poi.kind === "job" && !state.knownJobs[job.id]) return;
      const p = toLocal(poi.x, poi.y);
      const text = job ? job.name : poi.short || poi.name;
      g.strokeStyle = "rgba(249,243,231,.92)";
      g.lineWidth = 3;
      g.strokeText(text, p.x + 8, p.y + 1);
      g.fillStyle = "#455441";
      g.fillText(text, p.x + 8, p.y + 1);
    });

    // active delivery stops
    if (state.activeDelivery) {
      const ad = state.activeDelivery;
      ad.stops.forEach((stop, i) => {
        if (stop.done) return;
        if (stop.returnToStation && ad.deliveries < 3) return;
        const p = toLocal(stop.x, stop.y);
        g.fillStyle = "rgba(249,241,227,.95)";
        g.strokeStyle = "#a74632";
        g.lineWidth = 1.2;
        g.beginPath(); g.arc(p.x, p.y, 3.4, 0, Math.PI * 2); g.fill(); g.stroke();
        g.fillStyle = "#9a3d2c";
        g.font = '600 7px "PingFang SC","Microsoft YaHei",sans-serif';
        g.textAlign = "center";
        g.fillText(stop.returnToStation ? "回" : String(i + 1), p.x, p.y + 0.5);
      });
    }

    // 玩家实时位置（金色三角 + 朝向扇形 + 呼吸光环；世界坐标经 toLocal 换算，随缩放/平移正确）
    drawJournalPlayerMarker(g, toLocal);

    // 当前位置信息条：最近地标/街道 · 城区 · 手账坐标
    refreshJournalLocation();
  }

  // =========================================================
  // Home, rest, charity
  // =========================================================
  function openHomeRest() {
    if (!state) return;
    if (!hasFlag("lodged")) {
      startDialogue({
        speaker: { name: "陈姨", role: "石牌村房东", initial: "陈", tone: "warm" },
        text: "楼道里的灯坏了一盏。你还没有租下床位。",
        options: [{ label: "下楼去找陈姨", action: () => { endDialogue(true); window.setTimeout(talkChenYi, 100); return false; } }]
      });
      return;
    }
    if (state.activeDelivery) {
      showToast("手上有单", "先把跑腿单送完，再回来睡觉。", "info");
      return;
    }
    const m = state.minuteOfDay;
    const overnight = m >= 18 * 60 || m < 5 * 60;
    const toMorning = m < 390 ? 390 - m : DAY_MINUTES - m + 390;
    const nap = 90;
    const fee = 10;
    const ill = illnessData();
    const html = `
      <div class="modal-sheet menu-panel">
        ${modalHead("石牌村 · 二楼", "那间有铁架床的小房", `第 ${state.day} 天 · ${timeString(m)} · 一晚水电 ¥${fee}`)}
        <div class="modal-body">
          ${interiorMode ? "" : dioramaHtml("home", "石牌村 · 出租屋")}
          <p class="intro-quote">窗外是另一栋楼的墙，晾衣杆上滴着水。你把背包放在床脚，终于可以暂时不用想下一站在哪里。<small>隔壁电视机的声音透过薄墙传过来。</small></p>
          <div class="inventory-wallet">
            <div><span>体力</span><b>${Math.ceil(state.stamina)} / ${maxStamina()}</b></div>
            <div><span>生命</span><b>${Math.ceil(state.hp)} / 100</b></div>
            <div><span>饱食</span><b>${Math.ceil(state.hunger)} / 100</b></div>
          </div>
          ${ill ? `<div class="job-warning"><svg><use href="#i-med"/></svg><span>你正在生病。睡觉会让身体恢复体力，但病不会自己好，病情还会继续消耗生命。先吃药或看医生会更稳妥。</span></div>` : ""}
          <p class="modal-note">${overnight ? "睡到明早 06:30。醒来时体力会恢复，生命也会好一些。" : "现在还是白天。可以午睡 90 分钟，恢复一部分体力。"} ${state.money < fee ? "陈姨说过，实在没有钱就先欠着。" : ""}</p>
          <div class="modal-actions">
            <button class="btn" data-close>还不困</button>
            <button class="btn btn-primary" id="doSleep">${overnight ? "睡到明早" : "午睡 90 分钟"}</button>
          </div>
        </div>
      </div>`;
    openModal(html, {
      onMount: (root) => {
        root.querySelector("#doSleep").addEventListener("click", () => {
          const minutes = overnight ? toMorning : nap;
          const payFee = overnight && state.money >= fee;
          timeSkip({
            kicker: overnight ? "夜色落下来" : "偷一会儿闲",
            title: overnight ? "广州 · 深夜" : "午后 · 石牌村",
            text: overnight ? "握手楼之间的灯一盏一盏熄灭。你听着隔壁的电视声，慢慢睡着了。" : "风扇吱呀吱呀地转。你闭上眼，城市的噪音退到很远。",
            minutes,
            gameTimeOptions: { sleeping: true },
            before: () => {
              if (payFee) {
                state.money -= fee;
                state.stats.spent += fee;
              }
            },
            after: () => {
              state.stamina = maxStamina();
              state.hp = clamp(state.hp + (state.illness ? 5 : 15), 0, 100);
              state.flags.hungerWarned = false;
              saveGame(true);
            },
            onDone: () => {
              showToast(overnight ? "天亮了" : "睡醒了", overnight ? `第 ${state.day} 天 · ${timeString(state.minuteOfDay)} · 体力恢复。记得吃早餐。` : "体力恢复了一些，外面的日头还在。", "info", 4200);
            }
          });
        });
      }
    });
  }

  function openBenchRest() {
    if (!state) return;
    if (state.activeDelivery) { showToast("手上有单", "先把跑腿单送完。", "info"); return; }
    const html = `
      <div class="modal-sheet menu-panel">
        ${modalHead("街边", "坐下来，听一会儿城市", "长椅是免费的，但广州的风不一定。")}
        <div class="modal-body">
          <p class="intro-quote">树荫底下有一张旧长椅。卖甘蔗的推车从面前经过，远处有人用粤语吵架，又很快笑了起来。<small>你可以歇一会儿，但这里终究不是家。</small></p>
          <div class="delivery-rules">
            <p><strong>坐一会儿</strong> · 1 小时 · 体力 +15 · 饱食会继续下降</p>
            <p><strong>蜷着睡一觉</strong> · 2 小时 · 体力 +36 · 有 30% 概率着凉</p>
          </div>
          <div class="modal-actions">
            <button class="btn" data-close>不坐了</button>
            <button class="btn" id="benchSit">坐一会儿</button>
            <button class="btn btn-primary" id="benchSleep">睡一觉</button>
          </div>
        </div>
      </div>`;
    openModal(html, {
      onMount: (root) => {
        root.querySelector("#benchSit").addEventListener("click", () => {
          timeSkip({
            kicker: "歇一阵",
            title: "树荫底下",
            text: "你靠着椅背闭了闭眼。城市的声音一会儿近，一会儿远。",
            minutes: 60,
            gameTimeOptions: { sleeping: true },
            after: () => {
              state.stamina = clamp(state.stamina + 15, 0, maxStamina());
              state.hp = clamp(state.hp + 2, 0, 100);
              saveGame(true);
            },
            onDone: () => showToast("歇了一会儿", "体力 +15。继续走吧。", "info")
          });
        });
        root.querySelector("#benchSleep").addEventListener("click", () => {
          timeSkip({
            kicker: "蜷一觉",
            title: "公园长椅",
            text: "风从江那边吹过来。你把外套裹紧，睡得很浅。",
            minutes: 120,
            gameTimeOptions: { sleeping: true },
            after: () => {
              state.stamina = clamp(state.stamina + 36, 0, maxStamina());
              state.hp = clamp(state.hp + 5, 0, 100);
              if ((state.weather === "rain" || state.minuteOfDay < 360 || state.minuteOfDay > 1200) && !state.illness && Math.random() < 0.3) {
                fallIll("cold", "在长椅上睡了一觉，醒来时喉咙发紧。");
              }
              saveGame(true);
            },
            onDone: () => showToast("睡醒了", "骨头有点酸，但至少有力气继续走了。", "info")
          });
        });
      }
    });
  }

  function openCharity() {
    if (!state) return;
    const xiang = { name: "芳姨", role: "同福路施粥铺 · 义工", initial: "芳", tone: "warm" };
    const now = state.minuteOfDay;
    const service = (now >= 600 && now <= 840) || (now >= 1020 && now <= 1200);
    if (!service) {
      startDialogue({
        speaker: xiang,
        text: "施粥铺的卷闸门拉了一半。芳姨正在里头洗碗，抬头看见你。\n“后生仔，还未到派粥时间啊。十点到两点，五点到八点。肚饿就先坐阵，饮杯水。”",
        options: [{ label: "“我等一阵再来。”", action: () => { endDialogue(); return false; } }]
      });
      return;
    }
    if (state.flags.lastCharityDay === state.day) {
      startDialogue({
        speaker: xiang,
        text: "“今日嘅粥派完啦。你听日早点来。”\n她看了看你，又压低声音，“如果真系唔够钱，去中山一院问下社区义工。唔好硬撑。”",
        options: [{ label: "“多谢芳姨。”", action: () => { endDialogue(); return false; } }]
      });
      return;
    }
    startDialogue({
      speaker: xiang,
      text: "同福路的骑楼下摆着两张折叠桌。芳姨给你盛了一碗艇仔粥，粥面上浮着几粒花生。\n“坐低食啦。唔使你钱。”",
      options: [
        {
          label: "接过粥，坐下来吃。",
          action: () => {
            state.flags.lastCharityDay = state.day;
            state.hunger = clamp(state.hunger + 32, 0, 100);
            state.hp = clamp(state.hp + 3, 0, 100);
            state.stats.meals += 1;
            advanceGameTime(18);
            updateHUD(true);
            saveGame(true);
            return dialogueLine(xiang, "“慢慢食，唔好急。\n广州呢座城，饿唔死肯行路嘅人。最怕系你唔肯开口。”", [
              {
                label: "“知道了。听日见。”",
                action: () => { endDialogue(); return false; }
              }
            ]);
          }
        },
        {
          label: "“我能帮点什么吗？”",
          tag: "善意",
          action: () => {
            state.flags.lastCharityDay = state.day;
            state.hunger = clamp(state.hunger + 32, 0, 100);
            state.hp = clamp(state.hp + 4, 0, 100);
            state.stats.meals += 1;
            advanceGameTime(35);
            updateHUD(true);
            saveGame(true);
            return dialogueLine(xiang, "“帮我派完呢桶粥先啦。手快啲，后面仲有人排。”\n你站在骑楼下，一勺一勺地分粥。有人对你说谢谢，有人什么都没说。\n忙完，你才发现自己还没吃。芳姨给你留了一碗。", [
              {
                label: "喝完最后一口粥。",
                action: () => { endDialogue(true); showToast("帮人也是帮自己", "饱食 +32 · 生命 +4", "info"); return false; }
              }
            ]);
          }
        }
      ]
    });
  }

  // =========================================================
  // The scam near the station
  // =========================================================
  function triggerScam() {
    if (!state || state.flags.scamResolved) return;
    const agent = { name: "招聘中介", role: "广州站 · 站前广场", initial: "介", tone: "ink" };
    startDialogue({
      speaker: agent,
      text: "一个穿白衬衫的男人举着塑封工牌，把你拦在站前广场。\n“靓仔，找工作？办公室文员，包吃住，月薪八千。今日最后两个名额。”\n他往你手里塞了一张没有公章的表格。",
      options: [
        {
          label: "“要先交钱吗？”",
          action: () => dialogueLine(agent, "“就一百蚊服装费，入职后退返畀你。你睇下，咁多人排队！”\n他指了指远处几个人，他们看起来也像刚到广州的年轻人。", [
            {
              label: "交 ¥100 服装费。",
              tag: "有风险",
              disabled: state.money < 100,
              action: () => {
                state.money -= 100;
                state.stats.spent += 100;
                state.flags.scamResolved = true;
                updateHUD(true);
                saveGame(true);
                return dialogueLine({ name: "你", role: "站前广场", initial: "我", tone: "ink" }, "男人收了钱，让你在原地等“主管”来接。\n你从中午等到傍晚，塑封工牌在太阳底下反光，像一块很薄的糖纸。\n手机打过去，已经是空号。\n\n你蹲在广场边，把那张表格折成很小的一块。一百块，买了一个教训：先交钱的工，都不是工。", [
                  {
                    label: "把表格丢进垃圾桶。",
                    action: () => { endDialogue(true); showToast("吃一堑，长一智", "被骗了 ¥100。以后记住：先交钱的工，大多不是工。", "danger", 5600); return false; }
                  }
                ]);
              }
            },
            {
              label: "“我先睇下劳动合同。”",
              action: () => {
                state.flags.scamResolved = true;
                saveGame(true);
                return dialogueLine(agent, "男人脸色一变，把表格抽回去。\n“合同？入职先签啦，你当自己系边个？”\n他骂骂咧咧地走开，去拦下一个拖行李箱的年轻人。\n\n你把手机放回口袋，忽然觉得自己没那么好骗了。", [
                  { label: "转身走进人潮。", action: () => { endDialogue(); return false; } }
                ]);
              }
            }
          ])
        },
        {
          label: "“唔该，我赶时间。”",
          action: () => {
            state.flags.scamResolved = true;
            saveGame(true);
            return dialogueLine(agent, "“赶时间？赶住去边啊？广州车站大把机会，你唔听就罢。”\n他转身寻找下一个目标。你松了口气。", [
              { label: "快步离开。", action: () => { endDialogue(); return false; } }
            ]);
          }
        }
      ]
    });
  }

  // =========================================================
  // The little shop on Wenming Road
  // =========================================================
  function openFinalStall() {
    if (!state) return;
    // 已经租下（含旧档/刷新前落档）：不再走付款流程，直接进结局
    if (state.flags.stallRented) { endGame(true, "文明路 · 小档口"); return; }
    const aunt = { name: "芬姐", role: "文明路 · 档口房东", initial: "芬", tone: "warm" };
    if (state.stage < 2) {
      startDialogue({
        speaker: aunt,
        text: "玻璃门上贴着一张红纸：“小档口放租，顶手费面议。”\n芬姐正在里面对账，看见你，把老花镜推上去。\n“后生仔，睇铺啊？你喺广州住定未？做开咩啊？”\n你一时答不上来。",
        options: [
          {
            label: "“我刚开始。等我准备好再来。”",
            action: () => dialogueLine(aunt, "“好啊。唔急。铺位又唔会走。\n广州呢度，最紧要有准备。你去睇多啲、做多啲，先知自己系咪真系想开档。”", [
              { label: "“多谢芬姐。”", action: () => { endDialogue(); return false; } }
            ])
          }
        ]
      });
      return;
    }
    const uj = uniqueJobCount();
    const dc = discoveredCount();
    const can = uj >= 4 && dc >= 8 && state.money >= 2500;
    if (!can) {
      startDialogue({
        speaker: aunt,
        text: `芬姐把计算器转到你面前，上面亮着“2500”。\n“顶手费、押金、牌照，一共两千五。我唔系逼你，但呢笔钱唔可以欠。\n仲有——你做过几多种工？成个广州你行熟未？开档唔系只系识整肠粉就得。”\n\n你看了看自己的手账：活路 ${uj}/4 · 见闻 ${dc}/8 · 存款 ${money(state.money)}/2500。`,
        options: [
          {
            label: "“我会凑齐，也会行熟呢座城。”",
            action: () => dialogueLine(aunt, "“好。等你准备好，我仲喺度。\n唔好为咗2500蚊，连饭都唔食。条数，我帮你记低咗。”", [
              { label: "记下这间铺子的位置。", action: () => { endDialogue(true); showToast("目标已记下", "文明路 · 小档口。活路 4 种 · 见闻 8 处 · 存款 ¥2500。", "info", 5000); return false; } }
            ])
          },
          {
            label: "“我先返去储钱。”",
            action: () => { endDialogue(); return false; }
          }
        ]
      });
      return;
    }
    startDialogue({
      speaker: aunt,
      text: "芬姐把钥匙放在桌上，又压上一张手写的收据。\n“想清楚未？六平方米，朝早好晒，落雨会渗水。但门口对流，路过嘅人多。\n签咗就唔好后悔。”",
      options: [
        {
          label: "“我签。我想喺度开一间肠粉铺。”",
          tag: "−¥2500",
          action: () => settleFinalRent()
        },
        {
          label: "“再让我谂一晚。”",
          action: () => { endDialogue(); return false; }
        }
      ]
    });
  }

  // ¥2500 档口：即时结算（扣钱/落档/结局全部当场完成），3 秒过渡动画不再参与状态推进。
  // 先 saveGame 再 endGame(true)：即使付款后 1 秒内刷新/重进，存档里 stallRented+ending 都在，
  // 既不会重复扣钱，也不会丢结局。
  function settleFinalRent() {
    if (!state || state.phase !== "playing") return false;
    if (state.flags.stallRented) {
      // 旧档里已经付过钱（或刷新前已落档）：直接进结局，不再要求付第二次
      endGame(true, "文明路 · 小档口");
      return false;
    }
    if (state.money < 2500) return false;
    state.money -= 2500;
    state.stats.spent += 2500;
    setFlag("stallRented", true);
    state.ending = { success: true, reason: "文明路 · 小档口", day: state.day, at: Date.now() };
    updateHUD(true);
    saveGame(true);
    endGame(true, "文明路 · 小档口");
    return false;
  }

  // =========================================================
  // Mini-game utilities and payouts
  // =========================================================
  function makeMiniToken(job, type) {
    const token = ++miniToken;
    activeMini = { token, job, type };
    return token;
  }
  function miniAlive(token) {
    return !!(activeMini && activeMini.token === token && modalOpen && state && state.phase === "playing");
  }
  function miniProgressDots(total, current) {
    return Array.from({ length: total }, (_, i) => `<i class="${i < current ? "done" : i === current ? "now" : ""}"></i>`).join("");
  }
  function closeMiniBecauseOfLoss(token) {
    return !miniAlive(token);
  }

  function startJobMinigame(job) {
    if (!state || !job) return;
    if (job.minigame === "dimsum") startDimsum(job);
    else if (job.minigame === "timing") startTimingJob(job);
    else if (job.minigame === "quiz") startExpoQuiz(job);
    else if (job.minigame === "sorting") startSorting(job);
    else if (job.minigame === "delivery") beginDelivery(job);
  }

  // ---------------------------------------------------------
  // 1. Tea house: remember the dim sum order
  // ---------------------------------------------------------
  function startDimsum(job) {
    const token = makeMiniToken(job, "dimsum");
    const timers = [];
    let round = 0;
    let successes = 0;
    let sequence = [];
    let input = [];
    let locked = true;
    let roundActive = false;
    // 退出成本记录：真正开始上工后中途关掉，也计班次与体力/工时成本
    let started = false;
    let completed = false;
    const dims = [
      { name: "虾饺", code: "虾" },
      { name: "烧卖", code: "卖" },
      { name: "叉烧包", code: "包" },
      { name: "凤爪", code: "爪" }
    ];
    const lengths = [3, 4, 4];
    const later = (fn, ms) => {
      const id = window.setTimeout(() => {
        if (miniAlive(token)) fn();
      }, ms);
      timers.push(id);
      return id;
    };
    const html = `
      <div class="modal-sheet">
        ${modalHead(job.place, "茶楼早班 · 点心单", "珍姐把单子拍在台面上：“两笼虾饺、一笼烧卖……记住先啊。”")}
        <div class="modal-body">
          <div class="mini-head">
            <h3>听单，出笼</h3>
            <p>珍姐会依次报出四笼点心。绿灯亮起后，按同样的顺序点一遍。</p>
            <div class="mini-progress" id="dsProgress">${miniProgressDots(3, 0)}</div>
          </div>
          <div class="mini-panel">
            <div class="mini-ready" id="dsReady">
              <div class="big-glyph">蒸</div>
              <p>三轮点心单，越到后面越长。<br><strong>看清楚再动手，手快不等于手稳。</strong></p>
              <button class="btn btn-primary" id="dsStart">开始上工</button>
            </div>
            <div id="dsGame" class="is-hidden">
              <div class="dimsum-order" id="dsOrder"></div>
              <div class="dimsum-grid" id="dsGrid">
                ${dims.map((d, i) => `<button class="dimsum-token" data-index="${i}" disabled>${d.name}<span>${d.code}</span></button>`).join("")}
              </div>
              <p class="mini-hint" id="dsHint">等着听单…</p>
            </div>
          </div>
          <div class="modal-actions"><button class="btn" data-close>唔做啦，走人</button></div>
        </div>
      </div>`;
    openModal(html, {
      onClose: () => {
        timers.forEach(t => clearTimeout(t));
        if (started && !completed) abandonJob(job);
      }
    });
    const root = dom.modalContent;
    const startBtn = root.querySelector("#dsStart");
    const ready = root.querySelector("#dsReady");
    const game = root.querySelector("#dsGame");
    const grid = root.querySelector("#dsGrid");
    const orderLabel = root.querySelector("#dsOrder");
    const hint = root.querySelector("#dsHint");
    const progress = root.querySelector("#dsProgress");
    const tokenButtons = [...grid.querySelectorAll(".dimsum-token")];
    tokenButtons.forEach(btn => {
      btn.addEventListener("click", () => onPick(Number(btn.dataset.index)));
    });
    startBtn.addEventListener("click", () => {
      if (!miniAlive(token)) return;
      started = true;
      ready.classList.add("is-hidden");
      game.classList.remove("is-hidden");
      round = 0;
      startRound();
    });
    function startRound() {
      if (!miniAlive(token)) return;
      input = [];
      sequence = [];
      const len = lengths[round];
      for (let i = 0; i < len; i++) sequence.push(Math.floor(Math.random() * dims.length));
      roundActive = true;
      locked = true;
      tokenButtons.forEach(b => { b.disabled = true; b.classList.remove("lit", "wrong"); });
      orderLabel.innerHTML = `第 <b>${round + 1}</b> / 3 轮 · 听清楚`;
      hint.textContent = "看单……";
      progress.innerHTML = miniProgressDots(3, round);
      let step = 0;
      const flashNext = () => {
        if (!miniAlive(token)) return;
        if (step >= sequence.length) {
          locked = false;
          tokenButtons.forEach(b => { b.disabled = false; });
          hint.textContent = "轮到你了，按顺序点出来。";
          return;
        }
        const idx = sequence[step];
        tokenButtons[idx].classList.add("lit");
        later(() => {
          tokenButtons[idx].classList.remove("lit");
          step += 1;
          later(flashNext, 170);
        }, 540);
      };
      later(flashNext, 280);
    }
    function onPick(index) {
      if (!miniAlive(token) || !roundActive || locked) return;
      tokenButtons[index].classList.add("lit");
      later(() => tokenButtons[index]?.classList.remove("lit"), 160);
      const expected = sequence[input.length];
      if (index !== expected) {
        tokenButtons[index].classList.add("wrong");
        locked = true;
        roundActive = false;
        tokenButtons.forEach(b => { b.disabled = true; });
        hint.textContent = "珍姐皱了下眉：“错咗一笼。算啦，下一张单。”";
        later(() => endRound(false), 900);
        return;
      }
      input.push(index);
      if (input.length === sequence.length) {
        locked = true;
        roundActive = false;
        tokenButtons.forEach(b => { b.disabled = true; });
        successes += 1;
        hint.textContent = "对了！蒸笼盖一揭，热气扑上来。";
        later(() => endRound(true), 750);
      } else {
        hint.textContent = "继续，下一笼。";
      }
    }
    function endRound(success) {
      if (!miniAlive(token)) return;
      round += 1;
      progress.innerHTML = miniProgressDots(3, round);
      if (round >= 3) finishDimsum();
      else later(startRound, 300);
    }
    function finishDimsum() {
      if (!miniAlive(token)) return;
      completed = true;
      const mult = 0.55 + successes * 0.26;
      const pay = Math.max(70, Math.round((job.basePay * mult) / 5) * 5);
      const grade = successes === 3 ? "利落" : successes === 2 ? "上手" : successes === 1 ? "生手" : "手忙脚乱";
      const title = successes >= 2 ? "早市最忙的两个小时，你熬下来了。" : "蒸笼没打翻，已经算赢。";
      finishJob(job, {
        pay,
        grade,
        title,
        note: `记住了 ${successes} / 3 轮点心单。珍姐往你手里塞了两个叉烧包：“食咗先走。”`,
        score: successes,
        maxScore: 3
      });
    }
  }

  // ---------------------------------------------------------
  // 2. Ritmo — street singing / photography
  // ---------------------------------------------------------
  function startTimingJob(job) {
    const token = makeMiniToken(job, "timing");
    const isBusking = job.id === "busking";
    const totalRounds = 3;
    let raf = null;
    let running = false;
    let round = 0;
    let score = 0;
    let pos = 0;
    let dir = 1;
    let speed = 0.55;
    let zoneCenter = 0.5;
    let zoneHalf = 0.09;
    let lastTime = 0;
    let hitLocked = false;
    const timers = [];
    // 退出成本记录：开唱/举相机后中途退出也计班次与成本
    let started = false;
    let completed = false;
    const later = (fn, ms) => { const id = window.setTimeout(() => { if (miniAlive(token)) fn(); }, ms); timers.push(id); return id; };
    const activeGlyph = isBusking ? "唱" : "拍";
    const heading = isBusking ? "跟住拍子，唱畀条街听" : "等一束落喺人身上嘅光";
    const instruction = isBusking
      ? "指针经过金色区域时，按下按钮。三拍定输赢，唱得合拍，琴盒里的钱会更多。"
      : "光线扫过画面的瞬间按下快门。三张照片，选最合拍的那一张。";
    const html = `
      <div class="modal-sheet">
        ${modalHead(job.place, job.name, `${job.giver} · ${job.role}`)}
        <div class="modal-body">
          <div class="mini-head">
            <h3>${heading}</h3>
            <p>${instruction}</p>
            <div class="mini-progress" id="tProgress">${miniProgressDots(totalRounds, 0)}</div>
          </div>
          <div class="mini-panel">
            <div class="mini-ready" id="tReady">
              <div class="big-glyph">${activeGlyph}</div>
              <p>${isBusking ? "阿乐把吉他递给你，指了指琴盒：“三首，唔好停。”<br><strong>金色越窄，赏钱越多。</strong>" : "阿森把相机挂到你脖子上：“不要拍塔，拍在塔下面的人。”<br><strong>快门要对准光。</strong>"}</p>
              <button class="btn btn-primary" id="tStart">${isBusking ? "开唱" : "举起相机"}</button>
            </div>
            <div id="tGame" class="is-hidden">
              <div class="timing-wrap">
                <div class="timing-labels"><span>慢一拍</span><span>啱拍子</span><span>快一拍</span></div>
                <div class="timing-track" id="timingTrack">
                  <div class="timing-zone" id="timingZone"></div>
                  <div class="timing-zone perfect" id="timingPerfect"></div>
                  <div class="timing-pointer" id="timingPointer"></div>
                  <div class="timing-flash" id="timingFlash"></div>
                </div>
                <div class="timing-meta"><span>第 <b id="tRound">1</b> / 3 拍</span><span id="tScore">状态：稳住</span></div>
                <button class="timing-hit-btn" id="tHit">${isBusking ? "跟住拍子，开唱" : "按下快门"}</button>
                <div class="timing-verdict" id="tVerdict"></div>
                <p class="mini-hint">也可以用空格键。指针在金色区域里时按下去。</p>
              </div>
            </div>
          </div>
          <div class="modal-actions"><button class="btn" data-close>算了，不做了</button></div>
        </div>
      </div>`;
    openModal(html, {
      onClose: () => {
        running = false;
        if (raf) cancelAnimationFrame(raf);
        timers.forEach(t => clearTimeout(t));
        document.removeEventListener("keydown", onSpace);
        if (started && !completed) abandonJob(job);
      }
    });
    const root = dom.modalContent;
    const track = root.querySelector("#timingTrack");
    const zone = root.querySelector("#timingZone");
    const perfect = root.querySelector("#timingPerfect");
    const pointer = root.querySelector("#timingPointer");
    const hit = root.querySelector("#tHit");
    const verdict = root.querySelector("#tVerdict");
    const roundEl = root.querySelector("#tRound");
    const scoreEl = root.querySelector("#tScore");
    const progressEl = root.querySelector("#tProgress");
    root.querySelector("#tStart").addEventListener("click", () => {
      started = true;
      root.querySelector("#tReady").classList.add("is-hidden");
      root.querySelector("#tGame").classList.remove("is-hidden");
      round = 0;
      beginRound();
    });
    hit.addEventListener("click", hitNow);
    document.addEventListener("keydown", onSpace);
    function onSpace(e) {
      if (e.code === "Space" && miniAlive(token) && !hit.disabled) {
        e.preventDefault();
        hitNow();
      }
    }
    function beginRound() {
      if (!miniAlive(token)) return;
      if (round >= totalRounds) { finishTiming(); return; }
      hitLocked = false;
      running = true;
      pos = 0;
      dir = 1;
      speed = 0.46 + round * 0.075;
      const margin = 0.18;
      zoneCenter = margin + Math.random() * (1 - margin * 2);
      zoneHalf = isBusking ? 0.095 : 0.085;
      perfect.style.left = `${(zoneCenter - 0.027) * 100}%`;
      perfect.style.width = `${0.054 * 100}%`;
      zone.style.left = `${(zoneCenter - zoneHalf) * 100}%`;
      zone.style.width = `${zoneHalf * 2 * 100}%`;
      hit.disabled = false;
      hit.textContent = isBusking ? "跟住拍子，开唱" : "按下快门";
      verdict.textContent = "";
      roundEl.textContent = String(round + 1);
      progressEl.innerHTML = miniProgressDots(totalRounds, round);
      scoreEl.textContent = round === 0 ? "状态：稳住" : `已得 ${score.toFixed(1)} 分`;
      lastTime = performance.now();
      raf = requestAnimationFrame(animate);
    }
    function animate(now) {
      if (!miniAlive(token)) return;
      if (!running) return;
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      pos += dir * speed * dt;
      if (pos > 1) { pos = 1; dir = -1; }
      if (pos < 0) { pos = 0; dir = 1; }
      pointer.style.left = `${pos * 100}%`;
      raf = requestAnimationFrame(animate);
    }
    function hitNow() {
      if (!miniAlive(token) || !running || hitLocked) return;
      hitLocked = true;
      running = false;
      hit.disabled = true;
      if (raf) cancelAnimationFrame(raf);
      const distance = Math.abs(pos - zoneCenter);
      let points = 0;
      let text = "";
      let css = "";
      if (distance <= 0.027) { points = 2; text = isBusking ? "正中拍子！路人抬起头。" : "就是这一束光！"; css = "perfect"; }
      else if (distance <= 0.085) { points = 1.2; text = isBusking ? "几好，啱晒feel。" : "差一点点，也算抓住。"; css = "good"; }
      else if (distance <= 0.15) { points = 0.5; text = isBusking ? "有啲赶，但总算唱到。" : "快门有点迟。"; css = "ok"; }
      else { points = 0; text = isBusking ? "走音了。台下有人笑。" : "错过咗。"; }
      score += points;
      verdict.textContent = text;
      verdict.style.color = points >= 1.2 ? "var(--green-deep)" : points > 0 ? "var(--ink-soft)" : "var(--red-deep)";
      scoreEl.textContent = `已得 ${score.toFixed(1)} 分`;
      later(() => {
        round += 1;
        if (round >= totalRounds) finishTiming();
        else beginRound();
      }, 950);
    }
    function finishTiming() {
      if (!miniAlive(token)) return;
      completed = true;
      if (raf) cancelAnimationFrame(raf);
      let base;
      let mult;
      let pay;
      let grade;
      let title;
      if (isBusking) {
        base = job.basePay;
        mult = 0.55 + (score / 6) * 0.85;
        const tip = score >= 5.2 ? 18 : score >= 3.6 ? 8 : 0;
        pay = Math.max(50, Math.round((base * mult + tip) / 5) * 5);
        grade = score >= 5.2 ? "满堂彩" : score >= 3.4 ? "有人肯停" : score >= 1.5 ? "唱完三首" : "走音了";
        title = score >= 3.4 ? "琴盒里多了几张皱巴巴的纸币。" : "唱得不怎么样，但你没有停下来。";
      } else {
        base = job.basePay + discoveredCount() * 8;
        mult = 0.7 + (score / 6) * 0.6;
        pay = Math.max(100, Math.min(260, Math.round((base * mult) / 5) * 5));
        grade = score >= 5.2 ? "决定性瞬间" : score >= 3.4 ? "有几张能看" : "废片居多";
        title = score >= 3.4 ? "阿森翻了翻照片，挑出两张留了下来。" : "大部分都糊了。阿森说，明天再来。";
      }
      finishJob(job, {
        pay,
        grade,
        title,
        note: isBusking
          ? `三拍中，你拿到了 ${score.toFixed(1)} 分。${score >= 5.2 ? "路人往琴盒里放了钱。" : "风把歌声吹散在广场上。"}`
          : `三张照片，得到 ${score.toFixed(1)} 分。见闻 ${discoveredCount()} 处让阿森更愿意多给你一点。`,
        score,
        maxScore: 6
      });
    }
  }

  // ---------------------------------------------------------
  // 3. Canton Fair: translation under pressure
  // ---------------------------------------------------------
  const EXPO_QUESTIONS = [
    { en: "Where is the Canton Fair complex?", correct: "请问广交会展馆在哪里？", wrong: ["请问洗手间在哪里？", "请问现在几点？", "您要喝杯茶吗？"] },
    { en: "Could you please scan your badge here?", correct: "请在这里刷一下您的证件。", wrong: ["请在这里签个名。", "您的展位在二楼。", "请把名片留在这里。"] },
    { en: "The meeting room is on the second floor.", correct: "会议室在二楼。", wrong: ["餐厅在二楼。", "洗手间在地下一层。", "出口在另一边。"] },
    { en: "I'm looking for Hall 3.2.", correct: "我在找 3.2 号馆。", wrong: ["我在找 3 号门。", "我想要一张地图。", "你们几点关门？"] },
    { en: "Would you like a cup of tea?", correct: "您要喝杯茶吗？", wrong: ["您要开发票吗？", "您要不要叫车？", "这是您的行李吗？"] },
    { en: "Please leave your business card at the reception.", correct: "请在前台留下您的名片。", wrong: ["请在前台付款。", "请把行李寄存在这里。", "请在合同上签字。"] }
  ];

  function startExpoQuiz(job) {
    const token = makeMiniToken(job, "quiz");
    const questions = shuffleArray(EXPO_QUESTIONS.slice()).slice(0, 4).map(q => {
      const opts = shuffleArray([q.correct, ...q.wrong]).map(text => ({ text, ok: text === q.correct }));
      return { prompt: q.en, options: opts };
    });
    let current = 0;
    let correct = 0;
    let lock = false;
    const timers = [];
    // 展馆题面一打开就已经随机生成，退出即算放弃这一班（防止反复退出重开刷到熟题）
    let started = true;
    let completed = false;
    const later = (fn, ms) => { const id = window.setTimeout(() => { if (miniAlive(token)) fn(); }, ms); timers.push(id); return id; };
    const html = `
      <div class="modal-sheet">
        ${modalHead(job.place, "琶洲 · 三号馆", `${job.giver} · ${job.role}`)}
        <div class="modal-body">
          <div class="mini-head">
            <h3>“Nice to meet you.”</h3>
            <p>把客商的话，准确地转成中文。意思到了，比口音漂亮更重要。</p>
            <div class="mini-progress" id="qProgress">${miniProgressDots(4, 0)}</div>
          </div>
          <div class="mini-panel">
            <div class="quiz-box">
              <p class="quiz-en" id="qPrompt">—</p>
              <p class="quiz-zh">这句话，中文怎么说？</p>
              <div class="quiz-options" id="qOptions"></div>
              <div class="quiz-feedback" id="qFeedback">按你的第一反应选。</div>
            </div>
          </div>
          <div class="modal-actions"><button class="btn" data-close>临阵脱逃</button></div>
        </div>
      </div>`;
    openModal(html, {
      onClose: () => {
        timers.forEach(t => clearTimeout(t));
        if (started && !completed) abandonJob(job);
      }
    });
    const root = dom.modalContent;
    const progress = root.querySelector("#qProgress");
    const prompt = root.querySelector("#qPrompt");
    const optionsEl = root.querySelector("#qOptions");
    const feedback = root.querySelector("#qFeedback");
    renderQuestion();
    function renderQuestion() {
      if (!miniAlive(token)) return;
      if (current >= questions.length) return finishQuiz();
      lock = false;
      const q = questions[current];
      prompt.textContent = `“${q.prompt}”`;
      progress.innerHTML = miniProgressDots(4, current);
      feedback.textContent = `正在回答第 ${current + 1} 题。`;
      optionsEl.innerHTML = q.options.map((o, i) => `<button class="quiz-option" data-i="${i}"><b>${"ABCD"[i]}</b>${escapeHTML(o.text)}</button>`).join("");
      optionsEl.querySelectorAll(".quiz-option").forEach(btn => {
        btn.addEventListener("click", () => {
          if (!miniAlive(token) || lock) return;
          lock = true;
          const chosen = q.options[Number(btn.dataset.i)];
          if (chosen.ok) {
            correct += 1;
            btn.classList.add("correct");
            feedback.textContent = "对，就是这个意思。";
          } else {
            btn.classList.add("wrong");
            feedback.textContent = `不太对——“${q.options.find(o => o.ok).text}”才是正确的。`;
          }
          optionsEl.querySelectorAll(".quiz-option").forEach((b, i) => {
            b.disabled = true;
            if (q.options[i].ok) b.classList.add("correct");
          });
          later(() => {
            current += 1;
            renderQuestion();
          }, 1100);
        });
      });
    }
    function finishQuiz() {
      completed = true;
      const mult = 0.78 + correct * 0.11;
      const bonus = correct === 4 ? 20 : 0;
      const pay = Math.min(300, Math.max(180, Math.round((job.basePay * mult + bonus) / 5) * 5));
      const grade = correct === 4 ? "对答如流" : correct === 3 ? "够用" : correct === 2 ? "手忙脚乱" : "鸡同鸭讲";
      const title = correct >= 3 ? "客商听懂了，笑着和你握了握手。" : "有几句话绕晕了，但你也算撑完了这场。";
      finishJob(job, {
        pay,
        grade,
        title,
        note: `四句展会英语，你答对了 ${correct} 句。${correct >= 3 ? "梁主管在名单上记下了你的名字。" : "梁主管说，下次还可以来练。"}`,
        score: correct,
        maxScore: 4
      });
    }
  }

  // ---------------------------------------------------------
  // 4. Night logistics: sort parcels to the right district
  // ---------------------------------------------------------
  function startSorting(job) {
    const token = makeMiniToken(job, "sorting");
    const parcels = shuffleArray([
      { district: "天河", address: "体育西路 103 号" },
      { district: "天河", address: "石牌东路 27 号" },
      { district: "越秀", address: "北京路 168 号" },
      { district: "越秀", address: "环市东路 370 号" },
      { district: "海珠", address: "江南大道中 214 号" },
      { district: "海珠", address: "新港西路 135 号" },
      { district: "荔湾", address: "上下九路 90 号" },
      { district: "荔湾", address: "恩宁路 99 号" },
      { district: "天河", address: "天河路 208 号" },
      { district: "海珠", address: "阅江西路 222 号" }
    ]).slice(0, 8);
    const zones = ["天河", "越秀", "海珠", "荔湾"];
    let current = 0;
    let correct = 0;
    let responded = false;
    let raf = null;
    let roundStart = 0;
    let timers = [];
    // 退出成本记录：戴上手套开始分拣后中途退出也计班次与成本
    let started = false;
    let completed = false;
    const later = (fn, ms) => { const id = window.setTimeout(() => { if (miniAlive(token)) fn(); }, ms); timers.push(id); return id; };
    const html = `
      <div class="modal-sheet">
        ${modalHead(job.place, "天河货运场 · 夜班", `${job.giver} · ${job.role}`)}
        <div class="modal-body">
          <div class="mini-head">
            <h3>睇清楚地址再扫</h3>
            <p>传送带上会来八个包裹。看地址里的区，在倒计时结束前把它扫进对应货道。</p>
            <div class="mini-progress" id="sProgress">${miniProgressDots(8, 0)}</div>
          </div>
          <div class="mini-panel">
            <div class="mini-ready" id="sReady">
              <div class="big-glyph">拣</div>
              <p>强哥把扫码枪塞给你，传送带已经开始转。<br><strong>错一件，明早整条线都会乱。</strong></p>
              <button class="btn btn-primary" id="sStart">戴上手套</button>
            </div>
            <div id="sGame" class="is-hidden">
              <div class="sort-wrap">
                <div class="sort-meta"><span>包裹 <b id="sCount">1</b> / 8</span><span id="sStatus">扫描地址…</span></div>
                <div class="sort-parcel">
                  <span class="sort-stamp">易碎</span>
                  <b id="sAddress">—</b>
                  <small>请送往对应行政区货道</small>
                  <div class="sort-timer"><i id="sTimer"></i></div>
                </div>
                <div class="sort-bins" id="sBins">
                  ${zones.map(z => `<button class="sort-bin" data-zone="${z}"><b>${z}</b><span>货道 · ${z}区</span></button>`).join("")}
                </div>
                <p class="mini-hint" id="sHint">手快，眼准，别把天河塞进越秀。</p>
              </div>
            </div>
          </div>
          <div class="modal-actions"><button class="btn" data-close>顶唔顺，走人</button></div>
        </div>
      </div>`;
    openModal(html, {
      onClose: () => {
        if (raf) cancelAnimationFrame(raf);
        timers.forEach(t => clearTimeout(t));
        if (started && !completed) abandonJob(job);
      }
    });
    const root = dom.modalContent;
    const addressEl = root.querySelector("#sAddress");
    const countEl = root.querySelector("#sCount");
    const statusEl = root.querySelector("#sStatus");
    const hint = root.querySelector("#sHint");
    const timer = root.querySelector("#sTimer");
    const progress = root.querySelector("#sProgress");
    const bins = [...root.querySelectorAll(".sort-bin")];
    bins.forEach(btn => btn.addEventListener("click", () => chooseZone(btn.dataset.zone)));
    root.querySelector("#sStart").addEventListener("click", () => {
      started = true;
      root.querySelector("#sReady").classList.add("is-hidden");
      root.querySelector("#sGame").classList.remove("is-hidden");
      beginParcel();
    });
    function beginParcel() {
      if (!miniAlive(token)) return;
      if (current >= parcels.length) return finishSorting();
      responded = false;
      const p = parcels[current];
      addressEl.textContent = `${p.district}区 · ${p.address}`;
      countEl.textContent = String(current + 1);
      statusEl.textContent = "扫描地址…";
      progress.innerHTML = miniProgressDots(8, current);
      hint.textContent = "手快，眼准。";
      bins.forEach(b => { b.disabled = false; b.classList.remove("right", "wrong"); });
      timer.style.transition = "none";
      timer.style.width = "100%";
      // flush layout so the timer animation restarts cleanly
      void timer.offsetWidth;
      const duration = 4300;
      timer.style.transition = `width ${duration}ms linear`;
      requestAnimationFrame(() => { timer.style.width = "0%"; });
      roundStart = performance.now();
      const tick = (now) => {
        if (!miniAlive(token) || responded) return;
        const left = duration - (now - roundStart);
        if (left <= 0) {
          timedOut();
          return;
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }
    function chooseZone(zone) {
      if (!miniAlive(token) || responded) return;
      responded = true;
      if (raf) cancelAnimationFrame(raf);
      bins.forEach(b => { b.disabled = true; b.classList.remove("right", "wrong"); });
      const currentParcel = parcels[current];
      const chosenBtn = bins.find(b => b.dataset.zone === zone);
      const rightBtn = bins.find(b => b.dataset.zone === currentParcel.district);
      if (zone === currentParcel.district) {
        correct += 1;
        chosenBtn?.classList.add("right");
        statusEl.textContent = "扫对了，走下一件。";
        hint.textContent = "好，继续。";
      } else {
        chosenBtn?.classList.add("wrong");
        rightBtn?.classList.add("right");
        statusEl.textContent = `错了，这件是${currentParcel.district}区。`;
        hint.textContent = "强哥在旁边啧了一声。";
      }
      later(() => {
        current += 1;
        beginParcel();
      }, 560);
    }
    function timedOut() {
      if (!miniAlive(token) || responded) return;
      responded = true;
      if (raf) cancelAnimationFrame(raf);
      const rightBtn = bins.find(b => b.dataset.zone === parcels[current].district);
      rightBtn?.classList.add("right");
      bins.forEach(b => { b.disabled = true; });
      statusEl.textContent = "超时，包裹堆到地上了。";
      hint.textContent = "下一件。别再发呆。";
      later(() => {
        current += 1;
        beginParcel();
      }, 620);
    }
    function finishSorting() {
      completed = true;
      const mult = 0.5 + (correct / 8) * 0.85;
      const perfect = correct === 8 ? 20 : 0;
      const pay = Math.max(100, Math.min(260, Math.round((job.basePay * mult + perfect) / 5) * 5));
      const grade = correct === 8 ? "一件不错" : correct >= 6 ? "眼明手快" : correct >= 4 ? "勉强跟上" : "错到傻";
      const title = correct >= 6 ? "收工的时候，强哥拍了拍你的肩膀。" : "传送带终于停了。你觉得自己也跟着停了一下。";
      finishJob(job, {
        pay,
        grade,
        title,
        note: `八件包裹，分对了 ${correct} 件。${perfect ? "强哥多给了二十块奖金。" : "有几件明天要重扫。"}`,
        score: correct,
        maxScore: 8
      });
    }
  }

  function shuffleArray(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // ---------------------------------------------------------
  // Job completion
  // ---------------------------------------------------------
  // 小游戏中途退出：也计入班次与体力/工时成本（防止"退出重开刷随机题面/失败零成本"）。
  // 只扣一半工时（人确实到了、干到一半走了），但体力/饱食与当日班次按整班计。
  function abandonJob(job) {
    if (!state || state.phase !== "playing" || !job) return;
    activeMini = null;
    miniToken += 1;
    recordJobShift(job);
    state.stats.failedJobs = (state.stats.failedJobs || 0) + 1;
    advanceGameTime(Math.max(5, Math.round((job.duration || 60) * 0.5)));
    if (!state || state.phase !== "playing") return;
    state.stamina = clamp(state.stamina - (job.staminaCost || 0), 0, maxStamina());
    state.hunger = clamp(state.hunger - (job.hungerCost || 0), 0, 100);
    state.player.moving = false;
    updateHUD(true);
    saveGame(true);
    showToast("半途走了", `${job.place}这一班算半个工：今日班次已计入，体力 −${job.staminaCost || 0}、饱食 −${job.hungerCost || 0}。`, "danger", 4600);
  }

  function finishJob(job, result) {
    if (!state || state.phase !== "playing") return;
    activeMini = null;
    miniToken += 1;
    if (modalOpen) closeModal(true);
    // 班次计数在工作完成后才入账，中途退出（data-close）不再白耗当日班次
    recordJobShift(job);
    const pay = Math.max(0, Math.round(((result.pay || 0) * JOB_PAY_MULTIPLIER) / 5) * 5);
    if (!result.skipDuration) advanceGameTime(job.duration);
    if (!state || state.phase !== "playing") return;
    if (!result.skipCosts) {
      state.stamina = clamp(state.stamina - job.staminaCost, 0, maxStamina());
      state.hunger = clamp(state.hunger - job.hungerCost, 0, 100);
    }
    if (job.id === "teahouse") state.hunger = clamp(state.hunger + 18, 0, 100);
    state.money += pay;
    state.stats.totalEarned += pay;
    state.stats.jobs += 1;
    state.jobsDone[job.id] = (state.jobsDone[job.id] || 0) + 1;
    state.knownJobs[job.id] = true;
    updateHUD(true);
    saveGame(true);

    // risk of illness from an exhausting shift
    let risk = result.risk || null;
    if (!risk && !result.skipRisk) risk = rollJobIllness(job);
    if (risk && !state.illness) {
      fallIll(risk.id, risk.reason);
      result.note = (result.note ? result.note + " " : "") + risk.outcome;
    }

    if (state.phase !== "playing") return;
    showJobResult(job, {
      pay,
      grade: result.grade || "完成",
      title: result.title || "这一班，算是接下来了。",
      note: result.note || "",
      score: result.score,
      maxScore: result.maxScore,
      duration: result.skipDuration ? "跑腿期间" : durationString(job.duration)
    });
    if (totalJobShifts() === 1) {
      window.setTimeout(() => showToast("第一笔工钱", "在广州，靠自己赚到的第一笔钱。", "money", 4800), 1300);
    }
  }

  function rollJobIllness(job) {
    if (state.illness) return null;
    if (job.id === "delivery" && state.weather === "rain" && !hasItem("umbrella") && Math.random() < 0.42) {
      return { id: "cold", reason: "你在雨里跑了几趟，衣服湿透了。", outcome: "湿衣服贴在背上，回站点时已经开始打喷嚏。" };
    }
    if (job.id === "sorting" && (state.stamina < 18 || state.hunger < 25) && Math.random() < 0.3) {
      return { id: "gastro", reason: "熬夜、冷掉的盒饭、灌下去的功能饮料。", outcome: "收工后胃里一阵翻搅，你在路边蹲了很久。" };
    }
    if (job.id === "busking" && state.stamina < 12 && Math.random() < 0.2) {
      return { id: "cold", reason: "江边的夜风吹了太久。", outcome: "回家的路上，你开始觉得喉咙发紧。" };
    }
    if (job.id === "photo" && state.weather === "rain" && !hasItem("umbrella") && Math.random() < 0.3) {
      return { id: "cold", reason: "在雨里护着相机跑了一下午。", outcome: "相机没湿，人湿了。" };
    }
    return null;
  }

  function showJobResult(job, data) {
    const scoreLine = (data.score !== undefined && data.maxScore) ? `<p class="modal-note">得分 ${data.score} / ${data.maxScore} · 工时 ${data.duration} · 体力 −${job.staminaCost}</p>` : `<p class="modal-note">工时 ${data.duration} · 体力 −${job.staminaCost}</p>`;
    const html = `
      <div class="modal-sheet">
        ${modalHead(`收工 · ${job.place}`, data.title, `${job.giver} · ${job.role}`, false)}
        <div class="modal-body">
          <div class="mini-result">
            <div class="result-grade">${escapeHTML(data.grade)}</div>
            <p>${escapeHTML(data.note || "你把手上的活干完了。广州的钟，没有因为谁停下来。")}</p>
            <div class="payout"><small>今次工钱</small> ${money(data.pay)}</div>
          </div>
          ${scoreLine}
          <p class="modal-note">钱已经放进口袋。生命 ${Math.ceil(state.hp)} · 饱食 ${Math.ceil(state.hunger)} · 体力 ${Math.ceil(state.stamina)}</p>
          <div class="modal-actions"><button class="btn btn-primary" id="jobResultDone">收下工钱</button></div>
        </div>
      </div>`;
    openModal(html, {
      className: "result-modal",
      onMount: (root) => {
        root.querySelector("#jobResultDone").addEventListener("click", () => {
          closeModal(true);
          window.setTimeout(() => {
            if (state && state.phase === "playing" && isWorldActive()) checkStoryProgress();
          }, 180);
        });
      }
    });
  }

  // ---------------------------------------------------------
  // 5. Delivery — a real errand across the map
  // ---------------------------------------------------------
  function absoluteGameMinutes() {
    return state.day * DAY_MINUTES + state.minuteOfDay;
  }
  function remainingDeliveryMinutes(ad) {
    if (!ad) return 0;
    const deadlineAbs = finiteNumber(ad.deadlineAbs, NaN);
    const remaining = deadlineAbs - absoluteGameMinutes();
    return Number.isFinite(remaining) ? remaining : 0;
  }
  function nextDeliveryStop(ad) {
    if (!ad) return null;
    const drop = ad.stops.find(s => !s.done && !s.returnToStation);
    if (drop) return drop;
    return ad.stops.find(s => !s.done && s.returnToStation) || null;
  }

  function beginDelivery(job) {
    if (!state) return;
    const stopsPool = [
      { x: 1194, y: 1197, label: "北京路 168 号" },
      { x: 2020, y: 1231, label: "花城广场 · 写字楼" },
      { x: 1661, y: 1549, label: "中山大学 · 南门" },
      { x: 2044, y: 1429, label: "广州塔 · 西广场" },
      { x: 2214, y: 1005, label: "石牌村 · 巷口" },
      { x: 1126, y: 876, label: "越秀公园 · 东门" },
      { x: 1109, y: 1418, label: "同福路 · 骑楼" },
      { x: 2077, y: 905, label: "天河体育中心" }
    ];
    const pool = shuffleArray(stopsPool.slice());
    const chosen = [];
    // Keep the route from becoming a straight line: at least one from each bank.
    const north = pool.filter(p => p.y < 1300).slice(0, 2);
    const south = pool.filter(p => p.y > 1300).slice(0, 1);
    chosen.push(...north, ...south);
    if (chosen.length < 3) chosen.push(...pool.slice(0, 3 - chosen.length));
    const stops = chosen.slice(0, 3).map((s, i) => {
      const safe = M.findNearestReachable(s.x, s.y, 80) || M.findNearestWalkable(s.x, s.y, 80);
      return { ...s, x: safe ? safe.x : s.x, y: safe ? safe.y : s.y, index: i + 1, done: false, returnToStation: false };
    });
    const station = JOB_POIS.delivery;
    stops.push({ x: station.x, y: station.y, label: "石牌村跑腿站", done: false, returnToStation: true });
    const deadlineAbs = absoluteGameMinutes() + 220;
    state.stamina = clamp(state.stamina - job.staminaCost, 0, maxStamina());
    state.hunger = clamp(state.hunger - job.hungerCost, 0, 100);
    state.activeDelivery = {
      jobId: job.id,
      deadlineAbs,
      stops,
      deliveries: 0,
      startedDay: state.day
    };
    updateHUD(true);
    saveGame(true);
    showToast("接单了 · 三份跑腿", "地图上会标出三个地址，送完后回石牌村跑腿站。", "work", 5200);
    const hint = document.querySelector(".control-hint");
    if (hint) hint.style.opacity = "0.4";
  }

  function updateDelivery() {
    if (!state || !state.activeDelivery) return;
    const ad = state.activeDelivery;
    const remaining = remainingDeliveryMinutes(ad);
    if (remaining <= 0) {
      failDelivery();
      return;
    }
    const next = nextDeliveryStop(ad);
    if (!next) return;
    const d = dist(state.player.x, state.player.y, next.x, next.y);
    if (d <= 9) {
      if (next.returnToStation) {
        finishDelivery();
        return;
      }
      next.done = true;
      ad.deliveries += 1;
      state.stamina = clamp(state.stamina - 2, 0, maxStamina());
      updateHUD(true);
      saveGame(true);
      if (ad.deliveries >= 3) {
        showToast("三份都送到了", "回石牌村跑腿站交单，拿工钱。", "money", 5000);
      } else {
        showToast(`送达 ${ad.deliveries} / 3`, `下一单：${nextDeliveryStop(ad)?.label || "回站点"}`, "money", 3200);
      }
    }
  }

  function finishDelivery() {
    if (!state || !state.activeDelivery) return;
    const ad = state.activeDelivery;
    const remaining = Math.max(0, Math.ceil(remainingDeliveryMinutes(ad)));
    const pay = Math.max(110, Math.min(230, Math.round((110 + remaining * 1.4) / 5) * 5));
    state.activeDelivery = null;
    updateHUD(true);
    const risk = (state.weather === "rain" && !hasItem("umbrella") && Math.random() < 0.34)
      ? { id: "cold", reason: "雨里跑单，衣服湿了又被风吹干。", outcome: "最后一单送完，你站在电梯里连续打了三个喷嚏。" }
      : null;
    finishJob(D.JOBS.delivery, {
      pay,
      grade: remaining > 55 ? "快过风" : remaining > 25 ? "准时" : "赶上了",
      title: remaining > 55 ? "整条路线跑得比手机地图还熟。" : "最后一份跑腿单，在日落之前送到了。",
      note: `三份全部送达，还剩 ${remaining} 分钟。${remaining > 55 ? "老周多看了你一眼，说明天还来。" : "电梯等了很久，但客人没有给差评。"}`,
      skipDuration: true,
      skipCosts: true,
      skipRisk: true,
      risk
    });
  }

  function failDelivery() {
    if (!state || !state.activeDelivery) return;
    const delivered = state.activeDelivery.deliveries || 0;
    const tip = delivered > 0 ? 25 : 0;
    state.activeDelivery = null;
    state.stats.failedJobs += 1;
    if (tip > 0) {
      state.money += tip;
      state.stats.totalEarned += tip;
    }
    updateHUD(true);
    saveGame(true);
    const html = `
      <div class="modal-sheet menu-panel">
        ${modalHead("超时", "这一单，超时了", "手机响了两声，随后安静下来。")}
        <div class="modal-body">
          <p class="intro-quote">系统自动取消了订单。老周没有骂你，只发来一句：“人冇事就好，下次早啲出门。”<small>${delivered > 0 ? `已经送到的 ${delivered} 单，站点给你垫了 ¥${tip} 辛苦费。` : "这一趟没有工钱，但至少你认得了路。"}</small></p>
          <div class="modal-actions"><button class="btn btn-primary" data-close>回去再说</button></div>
        </div>
      </div>`;
    openModal(html, {
      onClose: () => {
        if (state && state.phase === "playing") {
          const hint = document.querySelector(".control-hint");
          if (hint) hint.style.opacity = "";
        }
      }
    });
    showToast("跑腿超时", delivered > 0 ? `送到 ${delivered} 单，拿了 ¥${tip} 辛苦费。` : "这一趟白跑了。下次规划好路线。", "danger", 5000);
  }

  // =========================================================
  // Chapter progression
  // =========================================================
  function checkStoryProgress() {
    if (!state || state.phase !== "playing" || endingOpen) return;
    if (modalOpen || dialogueOpen || transitioning) return;
    if (state.stage === 1 && uniqueJobCount() >= 3 && state.money >= 500 && !state.flags.chapter2Triggered) {
      state.stage = 2;
      state.flags.chapter2Triggered = true;
      state.flags.chapter2CallPending = true;
      updateHUD(true);
      saveGame(true);
      window.setTimeout(startChapterTwoCall, 360);
      return;
    }
    if (state.flags.chapter2CallPending && state.stage >= 2 && !state.flags.chapter2CallSeen) {
      startChapterTwoCall();
    }
  }

  function startChapterTwoCall() {
    if (!state || state.phase !== "playing" || endingOpen) return;
    if (dialogueOpen || modalOpen || transitioning) return;
    if (state.flags.chapter2CallSeen) return;
    state.flags.chapter2CallPending = false;
    state.flags.chapter2CallSeen = true;
    if (!state.inventory.lapmei) state.inventory.lapmei = 1;
    saveGame(true);
    const mom = { name: "阿妈", role: "从老家打来的电话", initial: "妈", tone: "warm" };
    startDialogue({
      speaker: mom,
      text: "电话响的时候，你正蹲在骑楼底下吃一碗肠粉。\n“阿远，食饭未？你阿爸话你打电话都唔打一个……”\n那头有电视机的声音，还有汤煲滚的咕嘟声。",
      options: [
        {
          label: "“妈，我喺广州搵到工了。”",
          action: () => dialogueLine(mom, "电话那头安静了两秒。\n“真嘅？做咩工？辛唔辛苦？有冇按时食饭？”\n你一条一条答，答到后面，自己也笑了。\n“好啦好啦，得闲返来。我托同乡带咗啲腊味畀你，记得蒸熟先食。”", [
            {
              label: "“知道啦。你哋保重身体。”",
              action: () => {
                endDialogue(true);
                window.setTimeout(() => showToast("第三章 · 扎根", "你开始想一件更长久的事：在文明路，租一个自己的小档口。", "work", 7000), 250);
                showToast("收到家里的腊味", "已放进行囊（B）。有些力气，是吃一口家里的味道才有的。", "info", 5600);
                return false;
              }
            }
          ])
        },
        {
          label: "“食咗啦，唔使担心。”",
          action: () => dialogueLine(mom, "“你由细到大都系咁讲。饿就食，病就睇医生，唔好死撑。”\n她顿了顿，“我托同乡带咗啲腊味畀你。你一个人喺外省，唔好净系食外卖。”\n你嗯了一声，没敢说今天只吃了一顿。", [
            {
              label: "“得闲我返来饮汤。”",
              action: () => {
                endDialogue(true);
                window.setTimeout(() => showToast("第三章 · 扎根", "你开始想一件更长久的事：在文明路，租一个自己的小档口。", "work", 7000), 250);
                showToast("收到家里的腊味", "已放进行囊（B）。有些力气，是吃一口家里的味道才有的。", "info", 5600);
                return false;
              }
            }
          ])
        }
      ]
    });
  }

  // =========================================================
  // Street events
  // =========================================================
  function openStreetEvent(event) {
    if (!state) return;
    state.flags.lastStreetEvent = event.id;
    state.flags.streetEventCount = (state.flags.streetEventCount || 0) + 1;
    if (!state.flags.opportunityNext) state.flags.opportunityNext = {};
    state.flags.opportunityNext[event.id] = absoluteGameMinutes() + (STREET_EVENT_COOLDOWNS[event.id] || 240);
    const options = event.options.map((opt, eIdx) => {
      const disabled = typeof opt.disabled === "function" ? opt.disabled() : !!opt.disabled;
      return `<button class="event-option ${disabled ? "locked" : ""}" data-eidx="${eIdx}" ${disabled ? "disabled" : ""}>
        <b>${String(eIdx + 1).padStart(2, "0")}</b>
        <span>${escapeHTML(opt.label)}</span>
        ${opt.tag ? `<em>${escapeHTML(opt.tag)}</em>` : ""}
      </button>`;
    }).join("");
    const html = `
      <div class="modal-sheet menu-panel" style="max-width:590px;margin:auto;">
        ${modalHead(event.kicker || "街头偶遇", event.title, "", false)}
        <div class="modal-body">
          <div class="street-event">
            <div class="street-glyph">${escapeHTML(event.glyph || "遇")}</div>
            <div class="street-copy">
              <span>${escapeHTML(event.flavor || "广州 · 街边")}</span>
              <p>${escapeHTML(event.text)}</p>
            </div>
          </div>
          <div class="event-options">${options}</div>
          <p class="modal-note">${escapeHTML(event.note || "街上的事不会等你。做完选择，时间会继续向前。")}</p>
        </div>
      </div>`;
    openModal(html, {
      dismissible: false,
      onMount: (root) => {
        root.querySelectorAll(".event-option").forEach(btn => {
          btn.addEventListener("click", () => {
            if (btn.disabled) return;
            const option = event.options[Number(btn.dataset.eidx)];
            closeModal(true);
            window.setTimeout(() => {
              if (state && state.phase === "playing") {
                try { option.action(); } catch (err) { console.error(err); }
                updateHUD(true);
                saveGame(true);
              }
            }, 80);
          });
        });
      }
    });
  }

  function triggerRandomEvent() {
    if (!state || !isWorldActive() || state.phase !== "playing") return;
    const hour = state.minuteOfDay / 60;
    const nowAbs = absoluteGameMinutes();
    const ready = (id) => {
      const next = state.flags.opportunityNext && state.flags.opportunityNext[id];
      return !next || nowAbs >= next;
    };
    const candidates = [];
    if (state.weather !== "rain" && !hasItem("umbrella") && state.flags.lastStreetEvent !== "rain" && ready("rain")) candidates.push("rain");
    if (state.hunger < 68 && state.flags.lastStreetEvent !== "food" && ready("food")) candidates.push("food");
    if (hour > 10.5 && hour < 16.2 && state.stamina < 68 && state.flags.lastStreetEvent !== "heat" && ready("heat")) candidates.push("heat");
    if ((state.hunger < 35 || state.money < 55 || state.hp < 48) && state.flags.kindnessDay !== state.day && ready("kindness")) candidates.push("kindness");
    if (state.hp > 55 && !state.illness && state.flags.lastStreetEvent !== "accident" && ready("accident")) candidates.push("accident");
    if ((hour >= 18 || hour < 7) && ready("song")) candidates.push("song");
    if (ready("tourist")) candidates.push("tourist");
    if (!candidates.length) return;
    const id = candidates[Math.floor(Math.random() * candidates.length)];
    if (id === "rain") openRainEvent();
    else if (id === "food") openFoodEvent();
    else if (id === "heat") openHeatEvent();
    else if (id === "kindness") openKindnessEvent();
    else if (id === "accident") openAccidentEvent();
    else if (id === "song") openSongEvent();
    else openTouristEvent();
  }

  function streetTimePass(mins) {
    if (minutesSafe(mins)) advanceGameTime(mins, { quiet: true });
  }
  function minutesSafe(n) { return typeof n === "number" && n > 0; }

  function openRainEvent() {
    state.weather = "rain";
    state.rainExposure = 0;
    rainWarned = false;
    updateHUD(true);
    saveGame(true);
    openStreetEvent({
      id: "rain",
      kicker: "天色变了",
      title: "一场过云雨",
      glyph: "雨",
      flavor: "越秀 · 骑楼底下",
      text: "天忽然暗下来，雨点砸在铁皮雨棚上，噼里啪啦。你刚好没带伞。这场雨看起来很急，也很长。",
      options: [
        {
          label: "在骑楼下等雨小一点",
          tag: "30 分钟",
          action: () => {
            streetTimePass(30);
            state.stamina = clamp(state.stamina + 4, 0, maxStamina());
            showToast("雨小了一些", "你在骑楼下看完了半条街的雨。", "info");
          }
        },
        {
          label: "在路边摊买把折叠伞",
          tag: "−¥25",
          disabled: state.money < 25,
          action: () => {
            state.money -= 25;
            state.stats.spent += 25;
            state.inventory.umbrella = (state.inventory.umbrella || 0) + 1;
            streetTimePass(8);
            rainWarned = false;
            showToast("买到一把折叠伞", "以后下雨会自动撑开。", "money", 4000);
          }
        },
        {
          label: "把包抱在胸前，冒雨继续走",
          tag: "有风险",
          action: () => {
            state.stamina = clamp(state.stamina - 8, 0, maxStamina());
            streetTimePass(15);
            if (!state.illness && Math.random() < 0.4) {
              fallIll("cold", "雨水顺着后颈流进衣服里，你打了个寒战。");
            } else {
              showToast("湿透了", "至少路还在脚下。", "info");
            }
          }
        }
      ],
      note: "广州的雨来得快，去得也快。但湿衣服不会马上干。"
    });
  }

  function openFoodEvent() {
    openStreetEvent({
      id: "food",
      kicker: "街边香气",
      title: "一碗牛杂",
      glyph: "食",
      flavor: "老城 · 骑楼下的小推车",
      text: "推车上的牛杂在汤里翻滚，萝卜吸饱了颜色。老板娘用剪刀咔嚓咔嚓剪着，香气一直飘到马路对面。你的肚子很不争气地叫了一声。",
      options: [
        {
          label: "来一碗，多加萝卜",
          tag: "−¥8",
          disabled: state.money < 8,
          action: () => {
            state.money -= 8;
            state.stats.spent += 8;
            state.stats.meals += 1;
            state.hunger = clamp(state.hunger + 30, 0, 100);
            streetTimePass(15);
            if (!state.illness && Math.random() < 0.23) {
              fallIll("gastro", "那碗牛杂的汤底，可能从早上一直滚到了现在。");
            } else {
              showToast("吃完一碗牛杂", "饱食 +30。萝卜比肉还好吃。", "money");
            }
          }
        },
        {
          label: "在旁边买一个热菠萝包",
          tag: "−¥6",
          disabled: state.money < 6,
          action: () => {
            state.money -= 6;
            state.stats.spent += 6;
            state.stats.meals += 1;
            state.hunger = clamp(state.hunger + 17, 0, 100);
            streetTimePass(6);
            showToast("菠萝包还热着", "饱食 +17。酥皮掉了一身。", "money");
          }
        },
        { label: "吞口水，走开", action: () => { state.hunger = clamp(state.hunger - 2, 0, 100); showToast("肚子又叫了一声", "再忍忍。", "info"); } }
      ],
      note: "便宜、香、快。卫生是另一回事。身体好的时候，也未必捱得住。"
    });
  }

  function openHeatEvent() {
    openStreetEvent({
      id: "heat",
      kicker: "日头很猛",
      title: "正午的广州",
      glyph: "暑",
      flavor: "路边 · 没有树荫",
      text: "太阳把柏油路晒得发软。你走得有点发晕，喉咙干得像一条被拧过的毛巾。路边的士多门口摆着一冰柜饮料。",
      options: [
        {
          label: "买瓶冰水，站在门口喝完",
          tag: "−¥3",
          disabled: state.money < 3,
          action: () => {
            state.money -= 3;
            state.stats.spent += 3;
            state.stamina = clamp(state.stamina + 14, 0, maxStamina());
            state.hunger = clamp(state.hunger + 3, 0, 100);
            streetTimePass(5);
            showToast("冰水下肚", "体力 +14。广州的夏天，水比什么都实在。", "money");
          }
        },
        {
          label: "在大榕树下坐一阵",
          tag: "45 分钟",
          action: () => {
            streetTimePass(45);
            state.stamina = clamp(state.stamina + 16, 0, maxStamina());
            showToast("在树荫下歇了一阵", "体力 +16。蝉声很吵，但风是凉的。", "info");
          }
        },
        {
          label: "咬咬牙，赶路要紧",
          tag: "有风险",
          action: () => {
            state.stamina = clamp(state.stamina - 6, 0, maxStamina());
            streetTimePass(10);
            if (!state.illness && Math.random() < 0.38) {
              fallIll("heat", "你眼前一白，扶着栏杆站了很久。");
            } else {
              showToast("撑过去了", "额头全是汗，但路还认得。", "info");
            }
          }
        }
      ],
      note: "中暑不是小事。头晕的时候，找阴凉地方坐下，不要逞强。"
    });
  }

  function openKindnessEvent() {
    if (state.flags.kindnessDay === state.day) return;
    openStreetEvent({
      id: "kindness",
      kicker: "街坊",
      title: "“后生仔，食咗未？”",
      glyph: "善",
      flavor: "巷口 · 一个小食摊",
      text: "阿婆把一碟刚蒸好的肠粉推到折叠桌的边上。\n“唔使钱。睇你行到身水身汗，食咗先啦。广州饿坏人，会被人笑的。”",
      options: [
        {
          label: "坐下来，把肠粉吃完",
          action: () => {
            state.flags.kindnessDay = state.day;
            state.stats.meals += 1;
            state.hunger = clamp(state.hunger + 33, 0, 100);
            state.hp = clamp(state.hp + 3, 0, 100);
            streetTimePass(14);
            showToast("吃了一份免费的肠粉", "饱食 +33 · 生命 +3。有些善意不用还，只要记住。", "info", 4600);
          }
        },
        {
          label: "说自己还不饿，把肠粉留给别人",
          action: () => {
            state.flags.kindnessDay = state.day;
            state.hp = clamp(state.hp + 2, 0, 100);
            showToast("阿婆摇了摇头，笑了", "她说：“后生仔，面子唔值钱，命值钱。”", "info");
          }
        }
      ],
      note: "如果实在撑不下去，同福路还有一间施粥铺。开口求助，不丢人。"
    });
  }

  function openAccidentEvent() {
    openStreetEvent({
      id: "accident",
      kicker: "差一点",
      title: "擦身而过的电动车",
      glyph: "险",
      flavor: "马路边 · 人行道",
      text: "一辆电动车从骑楼底下窜出来，车尾的外卖箱擦过你的手臂。你本能地往旁边一闪，脚踝撞在石阶边缘，一阵火辣辣的疼。",
      options: [
        {
          label: "坐在台阶上揉一揉",
          tag: "−4 生命",
          action: () => {
            damagePlayer(4, "脚踝撞到石阶");
            streetTimePass(15);
            if (!state.illness && Math.random() < 0.28) fallIll("injury", "脚踝肿了一点，走路开始一瘸一拐。");
            showToast("坐下揉了一会儿", "痛感慢慢散开，但走路还是有点别扭。", "info");
          }
        },
        {
          label: "去士多买瓶冰水敷一下",
          tag: "−¥3",
          disabled: state.money < 3,
          action: () => {
            state.money -= 3;
            state.stats.spent += 3;
            damagePlayer(2, "脚踝撞到石阶");
            streetTimePass(8);
            showToast("用冰水敷了敷", "应该不会肿得太厉害。", "info");
          }
        },
        {
          label: "忍着疼继续走",
          tag: "有风险",
          action: () => {
            damagePlayer(6, "硬撑着走路");
            if (!state.illness && Math.random() < 0.55) fallIll("injury", "脚踝肿了起来，每走一步都疼。");
            else showToast("还能走", "你活动了一下脚腕，继续赶路。", "info");
          }
        }
      ],
      note: "受伤后走路会变慢。云南白药贴，或者去诊所，都比硬撑便宜。"
    });
  }

  function openSongEvent() {
    openStreetEvent({
      id: "song",
      kicker: "街声",
      title: "骑楼下的私伙局",
      glyph: "曲",
      flavor: "老城 · 骑楼底下",
      text: "几位阿公阿婆在骑楼下唱粤曲。二胡、扬琴、还有一个走调的小音箱。路过的人有的停下，有的继续赶路。\n你忽然不想走得那么快。",
      options: [
        {
          label: "站在人群后面听完这一折",
          tag: "20 分钟",
          action: () => {
            streetTimePass(20);
            state.stamina = clamp(state.stamina + 8, 0, maxStamina());
            state.hp = clamp(state.hp + 1, 0, 100);
            showToast("听完了一折粤曲", "没听懂词，但心里松了一点。体力 +8。", "info");
          }
        },
        {
          label: "拍张照片，继续赶路",
          action: () => {
            showToast("拍下了一个下午", "手账里多了一点声音，虽然它不能播放。", "info");
          }
        }
      ],
      note: "有的休息不恢复体力，只恢复继续走的理由。"
    });
  }

  function openTouristEvent() {
    openStreetEvent({
      id: "tourist",
      kicker: "问路",
      title: "“Excuse me, where is …?”",
      glyph: "路",
      flavor: "北京路 · 步行街口",
      text: "一对拖着行李箱的游客举着手机地图，拦住你。他们想去陈家祠，但地图上的蓝色小点一直在原地打转。\n你其实也才来没多久。",
      options: [
        {
          label: "帮他们找到地铁口，指清方向",
          tag: "15 分钟",
          action: () => {
            streetTimePass(15);
            if (!state.inventory.water) state.inventory.water = 1;
            else state.stamina = clamp(state.stamina + 5, 0, maxStamina());
            showToast("他们塞给你一瓶水", "“Thank you! Guangzhou is great.” 你突然觉得，自己也算半个广州人了。", "info", 4800);
          }
        },
        {
          label: "打开自己的手账，帮他们一起找",
          tag: "15 分钟",
          action: () => {
            streetTimePass(15);
            state.stamina = clamp(state.stamina + 6, 0, maxStamina());
            showToast("你居然真的认得路了", "帮人的时候，自己也把这座城又记了一遍。", "info");
          }
        },
        { label: "摆摆手，说自己也不熟", action: () => { showToast("你快步走开", "你确实也还在找路。", "info"); } }
      ],
      note: "认识一座城，是从能替别人指路开始的。"
    });
  }

  // =========================================================
  // Fix-ups and hooks for the core loop
  // =========================================================
  // Delivery targets override the quest arrow so the player can follow the next drop.
  const _baseGetQuestTargetPoi = getQuestTargetPoi;
  getQuestTargetPoi = function () {
    if (state && state.activeDelivery) {
      const next = nextDeliveryStop(state.activeDelivery);
      if (next) {
        return {
          id: "__delivery_next",
          name: next.label,
          short: next.returnToStation ? "回跑腿站" : "下一单",
          x: next.x,
          y: next.y
        };
      }
    }
    return _baseGetQuestTargetPoi();
  };

  const _baseRenderDeliveryHud = renderDeliveryHud;
  renderDeliveryHud = function () {
    if (!state) return;
    if (!state.activeDelivery) {
      dom.deliveryHud.classList.add("is-hidden");
      return;
    }
    const ad = state.activeDelivery;
    const remaining = Math.max(0, Math.ceil(remainingDeliveryMinutes(ad)));
    const next = nextDeliveryStop(ad);
    dom.deliveryHud.classList.remove("is-hidden");
    dom.deliveryTime.textContent = `${remaining} 分钟`;
    dom.deliveryTarget.textContent = next
      ? (next.returnToStation ? "回站点交付 · 石牌村跑腿站" : `送往 ${next.label}`)
      : "回到跑腿站交付";
    dom.deliveryHud.style.borderColor = remaining < 15 ? "rgba(207,94,66,.7)" : "rgba(231, 208, 159, .35)";
  };

  // Pull the minimap into each HUD refresh.
  const _baseUpdateHUD = updateHUD;
  updateHUD = function (force) {
    _baseUpdateHUD(force);
    if (state && gameStarted) {
      M.drawMinimap(dom.minimapCanvas, state, state.player, cam, cam.zoom, getQuestTargetPoi(), fpActive() ? viewYaw : undefined);
    }
  };

  // Starting a delivery means the old hint should fade; finishing restores it.
  const _baseFinishDelivery = finishDelivery;
  finishDelivery = function () {
    const hint = document.querySelector(".control-hint");
    if (hint) hint.style.opacity = "";
    _baseFinishDelivery();
  };

  // Re-route Chen Yi before the generic story branch.
  const _baseOpenPoiInteraction = openPoiInteraction;
  openPoiInteraction = function (poi) {
    if (!poi) return;
    if (poi.id === "chenyi") return talkChenYi();
    _baseOpenPoiInteraction(poi);
  };

  // Toast layer sits above panels so feedback is visible while shopping.
  // (CSS handles the z-index.)

  // =========================================================
  // Debug surface
  // =========================================================
  window.__LUOJIAO_DEBUG__ = {
    event: () => triggerRandomEvent(),
    discoverAll: () => {
      if (!state) return;
      D.DISCOVERIES.forEach(d => { state.discovered[d.id] = true; });
      updateHUD(true); saveGame(true);
    },
    unlockJobs: () => {
      if (!state) return;
      Object.keys(D.JOBS).forEach(id => { state.knownJobs[id] = true; });
      setFlag("expo_lead", true);
      setFlag("photo_lead", true);
      updateHUD(true); saveGame(true);
    },
    money: (n) => { if (!state) return; state.money = n; updateHUD(true); drawScene(performance.now()); },
    finishStageTwo: () => {
      if (!state) return;
      state.stage = 2;
      setFlag("chapter2Triggered", true);
      updateHUD(true); saveGame(true);
    },
    win: () => endGame(true),
    lose: () => endGame(false, "测试结局"),
    choose: (index) => {
      const btns = dom.dialogueOptions.querySelectorAll(".dialogue-option");
      if (btns[index]) btns[index].click();
    }
  };

  // expose useful debugging and hook surface after all sections load
  window.LuoJiao = {
    get state() { return state; },
    get camera() { return cam; },
    save: () => saveGame(false),
    advance: (mins) => { advanceGameTime(mins); updateHUD(true); drawScene(performance.now()); },
    addMoney: (n) => { if (!state) return; state.money += n; state.stats.totalEarned += Math.max(0, n); updateHUD(true); },
    heal: () => { if (!state) return; state.hp = 100; state.illness = null; state.hunger = 100; state.stamina = 100; updateHUD(true); },
    teleport: (x, y) => { if (!state) return; state.player.x = x; state.player.y = y; if (window.Crowd3D) Crowd3D.setCenter(x, y); syncYawFromFacing(); snapCamera(); updateProximity(); updateHUD(true); },
    setYaw: (yaw) => { viewYaw = yaw; viewPitch = 0; if (state) state.player.facing = yaw - Math.PI / 2; },
    fps: () => ({ ready: fpActive(), yaw: viewYaw, pitch: viewPitch, locked: viewLocked, interior: interiorMode, interiorPoi: interiorPoi ? interiorPoi.id : null, interiorPos: { x: interiorPos.x, y: interiorPos.y }, hotspot: interiorHotspot ? interiorHotspot.id : null }),
    enterInterior: (id) => enterInterior(POI_BY_ID[id]),
    leaveInterior: () => leaveInterior(),
    run: () => ({ running: isRunningNow, speedMps: currentSpeedMps, held: runHeld, toggle: runToggle }),
    debug: () => ({ keys: [...keys], touch: { x: touchVector.x, y: touchVector.y }, interior: interiorMode, illness: state ? !!state.illness : null, hunger: state ? state.hunger : null, weather: state ? state.weather : null, walkSpeed: WALK_SPEED, runSpeed: RUN_SPEED_MPS * UNITS_PER_METER }),
    crowd: () => (window.Crowd3D ? Crowd3D.counts() : null),
    npcCount: () => (window.Npcs3D ? Npcs3D.count() : 0),
    audio: () => (window.Audio3D ? { ready: Audio3D.isReady(), vol: Audio3D.getVolumes() } : null),
    setNight: (v) => { if (state) state.minuteOfDay = v ? 22 * 60 : 10 * 60; },
    setRain: (v) => { if (state) state.weather = v ? "rain" : "sunny"; },
    setInteriorPos: (x, y) => { if (interiorMode) { interiorPos.x = x; interiorPos.y = y; } },
    vertical: () => ({ jumpY: jumpY, airborne: airborne, crouch: isCrouching() }),
    jump: () => tryJump(),
    setCrouch: (v) => { crouchToggle = !!v; syncCrouchBtn(); },
    metroState: () => (window.Interior3D ? Interior3D.getMetroState() : {}),
    interiorInfo: () => ({ mode: interiorMode, poi: interiorPoi ? interiorPoi.id : null, pos: { x: interiorPos.x, y: interiorPos.y } }),
    setRunToggle: (v) => { runToggle = !!v; },
    // 纯步进：不经过自注册 rAF 的 loop，避免每次调用裂变出一条并发主循环
    step: (t) => {
      const now = typeof t === "number" ? t : performance.now();
      if (!gameStarted || !worldVisible) { lastFrame = now; return; }
      const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
      lastFrame = now;
      M.updateAmbient(dt);
      if (isWorldActive()) updateGame(dt);
      updateCamera(dt);
      drawScene(now);
      lastFrameDt = dt;
    },
    look: (dx, dy) => applyLook(dx, dy),
    openPoi: (id) => { const p = POI_BY_ID[id]; if (p) handlePoi(p); },
    beginNewGame,
    continueRun,
    showTitle
  };

  init();
})();
