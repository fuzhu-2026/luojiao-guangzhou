/* =========================================================
   落脚广州 · 程序化音频（Web Audio，全部实时合成，无音频文件）
   环境音循环 / 原创五声音阶 BGM / 事件音效 / 音量管理
   ========================================================= */
(function () {
  "use strict";

  let ctx = null;
  let master = null, musicBus = null, sfxBus = null, ambBus = null;
  let started = false;
  let muted = false;
  let musicVol = 0.6, sfxVol = 0.8;
  let interior = false;
  let night = 0, rain = false, nearWater = false;
  let ambNodes = [];
  let bgmTimer = null, bgmMode = "day", bgmGain = null;
  let lastStepAt = 0;

  function ensure() {
    if (ctx) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 1;
      master.connect(ctx.destination);
      musicBus = ctx.createGain(); musicBus.gain.value = musicVol * 0.5; musicBus.connect(master);
      sfxBus = ctx.createGain(); sfxBus.gain.value = sfxVol; sfxBus.connect(master);
      ambBus = ctx.createGain(); ambBus.gain.value = sfxVol * 0.5; ambBus.connect(master);
      return true;
    } catch (err) {
      console.warn("[Audio3D] 初始化失败", err);
      return false;
    }
  }

  // 首次用户手势时调用
  function unlock() {
    if (!ensure()) return;
    if (ctx.state === "suspended") ctx.resume();
    if (!started) {
      started = true;
      buildAmbience();
      startBgm();
    }
  }

  function setPaused(paused) {
    if (!ctx) return;
    if (paused) { if (ctx.state === "running") ctx.suspend(); }
    else if (started && ctx.state === "suspended") ctx.resume();
  }

  function setVolumes(m, s, mu) {
    if (typeof m === "number") musicVol = Math.max(0, Math.min(1, m));
    if (typeof s === "number") sfxVol = Math.max(0, Math.min(1, s));
    if (typeof mu === "boolean") muted = mu;
    if (!ctx) return;
    master.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, 0.05);
    musicBus.gain.setTargetAtTime(musicVol * 0.5, ctx.currentTime, 0.05);
    sfxBus.gain.setTargetAtTime(sfxVol, ctx.currentTime, 0.05);
    ambBus.gain.setTargetAtTime(sfxVol * 0.5 * (interior ? 0.35 : 1), ctx.currentTime, 0.1);
  }

  function getVolumes() { return { music: musicVol, sfx: sfxVol, muted: muted }; }

  function setScene(opts) {
    opts = opts || {};
    night = opts.night || 0;
    rain = !!opts.rain;
    nearWater = !!opts.nearWater;
    const newInterior = !!opts.interior;
    if (newInterior !== interior) {
      interior = newInterior;
      if (ctx) ambBus.gain.setTargetAtTime(sfxVol * 0.5 * (interior ? 0.35 : 1), ctx.currentTime, 0.2);
    }
    const mode = night > 0.6 ? "night" : (night > 0.25 ? "dusk" : "day");
    if (mode !== bgmMode) { bgmMode = mode; }
    updateAmbienceLevels();
  }

  // ---------------------------------------------------------
  // 噪声缓冲
  // ---------------------------------------------------------
  let noiseBuf = null;
  function noise() {
    if (noiseBuf) return noiseBuf;
    const len = ctx.sampleRate * 2;
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return noiseBuf;
  }

  function loopNoise(filterType, freq, q, gain, dest) {
    const src = ctx.createBufferSource();
    src.buffer = noise(); src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = filterType; f.frequency.value = freq; f.Q.value = q || 0.8;
    const g = ctx.createGain(); g.gain.value = gain;
    src.connect(f); f.connect(g); g.connect(dest || ambBus);
    src.start();
    return { src, f, g };
  }

  // ---------------------------------------------------------
  // 环境音：城市底噪 / 车流 / 人声 / 风 / 鸟 / 雨 / 水
  // ---------------------------------------------------------
  let amb = {};
  function buildAmbience() {
    amb.hum = loopNoise("lowpass", 120, 0.7, 0.05);
    amb.traffic = loopNoise("bandpass", 400, 0.5, 0.03);
    amb.murmur = loopNoise("bandpass", 900, 1.2, 0.015);
    amb.wind = loopNoise("lowpass", 300, 0.5, 0.02);
    amb.rain = loopNoise("highpass", 1800, 0.7, 0.0);
    amb.water = loopNoise("lowpass", 500, 0.9, 0.0);
    // 鸟鸣：周期短啁啾
    amb.birdTimer = window.setInterval(() => {
      if (!ctx || ctx.state !== "running" || rain || night > 0.4 || interior) return;
      if (Math.random() < 0.5) chirp();
    }, 2600);
    // 雷声：雨天周期
    amb.thunderTimer = window.setInterval(() => {
      if (!ctx || ctx.state !== "running" || !rain || interior) return;
      if (Math.random() < 0.35) thunder();
    }, 9000);
    updateAmbienceLevels();
  }

  function updateAmbienceLevels() {
    if (!ctx || !amb.hum) return;
    const t = ctx.currentTime;
    const day = 1 - night;
    amb.hum.g.gain.setTargetAtTime(0.04 + day * 0.02, t, 0.5);
    amb.traffic.g.gain.setTargetAtTime((0.02 + day * 0.03) * (interior ? 0.4 : 1), t, 0.5);
    amb.murmur.g.gain.setTargetAtTime((0.008 + day * 0.02) * (interior ? 0.3 : 1), t, 0.5);
    amb.wind.g.gain.setTargetAtTime(0.015 + night * 0.01, t, 0.5);
    amb.rain.g.gain.setTargetAtTime(rain && !interior ? 0.06 : (rain ? 0.02 : 0), t, 0.8);
    amb.water.g.gain.setTargetAtTime(nearWater && !interior ? 0.04 : 0, t, 0.8);
  }

  function chirp() {
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(2400 + Math.random() * 800, t);
    o.frequency.exponentialRampToValueAtTime(3200 + Math.random() * 600, t + 0.08);
    o.frequency.exponentialRampToValueAtTime(2200, t + 0.16);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.03, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    o.connect(g); g.connect(ambBus);
    o.start(t); o.stop(t + 0.22);
  }

  function thunder() {
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noise();
    const f = ctx.createBiquadFilter();
    f.type = "lowpass"; f.frequency.setValueAtTime(300, t);
    f.frequency.exponentialRampToValueAtTime(60, t + 1.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.12, t + 0.1);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.8);
    src.connect(f); f.connect(g); g.connect(ambBus);
    src.start(t); src.stop(t + 2);
  }

  // ---------------------------------------------------------
  // 原创 BGM：五声音阶，白天/黄昏/深夜三模式，淡入淡出
  // ---------------------------------------------------------
  const SCALE_DAY = [0, 2, 4, 7, 9, 12, 14, 16];      // 宫商角徵羽
  const SCALE_DUSK = [0, 3, 5, 7, 10, 12];           // 慢板小调
  const SCALE_NIGHT = [0, 5, 7, 12];                 // 空灵
  let bgmStep = 0;

  function startBgm() {
    if (bgmTimer) return;
    bgmGain = ctx.createGain();
    bgmGain.gain.value = 0.5;
    bgmGain.connect(musicBus);
    // 简单延迟混响
    const delay = ctx.createDelay(0.6);
    delay.delayTime.value = 0.28;
    const fb = ctx.createGain(); fb.gain.value = 0.3;
    const wet = ctx.createGain(); wet.gain.value = 0.25;
    bgmGain.connect(delay); delay.connect(fb); fb.connect(delay);
    delay.connect(wet); wet.connect(musicBus);
    bgmTimer = window.setInterval(scheduleBgm, 280);
  }

  function scheduleBgm() {
    if (!ctx || ctx.state !== "running") return;
    const t = ctx.currentTime;
    const mode = bgmMode;
    const scale = mode === "night" ? SCALE_NIGHT : mode === "dusk" ? SCALE_DUSK : SCALE_DAY;
    const base = mode === "night" ? 220 : mode === "dusk" ? 196 : 262;
    const prob = mode === "night" ? 0.35 : mode === "dusk" ? 0.5 : 0.7;
    bgmStep++;
    if (Math.random() < prob) {
      const deg = scale[Math.floor(Math.random() * scale.length)];
      const freq = base * Math.pow(2, deg / 12);
      pluck(freq, t, mode === "night" ? 0.05 : 0.07, mode === "day" ? "triangle" : "sine");
    }
    // 低音每 8 步
    if (bgmStep % 8 === 0) {
      const deg = scale[Math.floor(Math.random() * 3)];
      pluck(base * Math.pow(2, deg / 12) / 2, t, 0.05, "sine", 1.2);
    }
  }

  function pluck(freq, t, vol, type, dur) {
    const o = ctx.createOscillator();
    o.type = type || "triangle";
    o.frequency.value = freq;
    const g = ctx.createGain();
    const d = dur || 0.6;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g); g.connect(bgmGain);
    o.start(t); o.stop(t + d + 0.05);
  }

  // ---------------------------------------------------------
  // 音效
  // ---------------------------------------------------------
  function blip(freq, dur, vol, type, slideTo) {
    if (!ctx || ctx.state !== "running") return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = type || "sine";
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(sfxBus);
    o.start(t); o.stop(t + dur + 0.05);
  }

  function noiseBurst(dur, vol, filterType, freq) {
    if (!ctx || ctx.state !== "running") return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noise();
    const f = ctx.createBiquadFilter();
    f.type = filterType || "lowpass"; f.frequency.value = freq || 800;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(sfxBus);
    src.start(t); src.stop(t + dur + 0.05);
  }

  const SFX = {
    step(run) {
      const now = performance.now();
      const interval = run ? 260 : 420;
      if (now - lastStepAt < interval) return;
      lastStepAt = now;
      noiseBurst(run ? 0.09 : 0.07, run ? 0.05 : 0.035, "lowpass", run ? 500 : 350);
    },
    ui() { blip(660, 0.08, 0.04, "sine"); },
    open() { noiseBurst(0.18, 0.05, "lowpass", 600); blip(220, 0.15, 0.03, "sine", 160); },
    close() { noiseBurst(0.12, 0.04, "lowpass", 400); blip(180, 0.12, 0.03, "sine", 120); },
    coin() { blip(1320, 0.09, 0.05, "square"); setTimeout(() => blip(1760, 0.12, 0.05, "square"), 70); },
    buy() { blip(880, 0.08, 0.04, "sine"); setTimeout(() => blip(1100, 0.1, 0.04, "sine"), 60); },
    eat() { noiseBurst(0.1, 0.03, "lowpass", 300); setTimeout(() => noiseBurst(0.1, 0.03, "lowpass", 250), 120); },
    heal() { blip(520, 0.15, 0.04, "sine", 780); setTimeout(() => blip(780, 0.2, 0.04, "sine", 1040), 120); },
    cough() { noiseBurst(0.12, 0.05, "bandpass", 300); setTimeout(() => noiseBurst(0.1, 0.04, "bandpass", 250), 150); },
    quest() { blip(660, 0.12, 0.05, "triangle"); setTimeout(() => blip(880, 0.12, 0.05, "triangle"), 110); setTimeout(() => blip(1320, 0.2, 0.05, "triangle"), 220); },
    fail() { blip(330, 0.2, 0.05, "sine", 220); setTimeout(() => blip(220, 0.3, 0.05, "sine", 150), 180); },
    discover() { blip(1040, 0.1, 0.04, "sine"); setTimeout(() => blip(1560, 0.15, 0.04, "sine"), 90); },
    warn() { blip(440, 0.12, 0.05, "square", 330); },
    busDing() { blip(1560, 0.15, 0.05, "sine"); setTimeout(() => blip(1240, 0.2, 0.05, "sine"), 160); },
    metroBeep() { blip(2000, 0.08, 0.04, "square"); },
    tower() { blip(520, 0.4, 0.04, "sine", 1040); },
    win() { [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => blip(f, 0.3, 0.06, "triangle"), i * 160)); },
    lose() { [392, 330, 262, 196].forEach((f, i) => setTimeout(() => blip(f, 0.4, 0.05, "sine"), i * 200)); },
    drip() { blip(1800, 0.05, 0.02, "sine", 900); },
    jump() { noiseBurst(0.08, 0.03, "lowpass", 500); blip(240, 0.1, 0.025, "sine", 380); },
    land() { noiseBurst(0.1, 0.055, "lowpass", 300); }
  };

  function play(name, arg) {
    if (!ctx || ctx.state !== "running" || muted) return;
    const fn = SFX[name];
    if (fn) fn(arg);
  }

  // ---------------------------------------------------------
  // 对话配音：speechSynthesis 中文语音，按角色音高/语速；
  // 无中文语音时回退为音节咕哝（Animal Crossing 式）。
  // ---------------------------------------------------------
  let voiceEnabled = true;
  let zhVoice = null;
  let voiceChecked = false;
  function pickVoice() {
    if (voiceChecked) return zhVoice;
    voiceChecked = true;
    if (!("speechSynthesis" in window)) return null;
    const vs = window.speechSynthesis.getVoices();
    zhVoice = vs.find(v => /zh|CMN|Chinese/i.test(v.lang)) || null;
    return zhVoice;
  }
  if ("speechSynthesis" in window) {
    window.speechSynthesis.onvoiceschanged = () => { voiceChecked = false; pickVoice(); };
  }
  function setVoiceEnabled(on) { voiceEnabled = !!on; if (!on) stopSpeech(); }
  function stopSpeech() {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }
  function speak(text, speaker) {
    if (!voiceEnabled || muted || !text) return;
    const name = (speaker && speaker.name) || "";
    // 角色音高/语速（确定性哈希）
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    const pitch = 0.8 + (h % 50) / 100;      // 0.8–1.3
    const rate = 0.95 + ((h >> 3) % 20) / 100; // 0.95–1.15
    const v = pickVoice();
    if (v && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.voice = v; u.lang = v.lang;
      u.pitch = pitch; u.rate = rate;
      u.volume = Math.min(1, sfxVol);
      window.speechSynthesis.speak(u);
    } else {
      gibberish(text, pitch);
    }
  }
  function gibberish(text, pitch) {
    if (!ctx || ctx.state !== "running") return;
    const n = Math.min(14, Math.max(4, Math.floor(text.length / 3)));
    const t0 = ctx.currentTime;
    for (let i = 0; i < n; i++) {
      const t = t0 + i * 0.09;
      const o = ctx.createOscillator();
      o.type = "triangle";
      const f = 220 * pitch * (1 + ((i * 7) % 5) * 0.12);
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.8, t + 0.07);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.05 * sfxVol, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      o.connect(g); g.connect(sfxBus);
      o.start(t); o.stop(t + 0.09);
    }
  }

  window.Audio3D = {
    unlock, setPaused, setVolumes, getVolumes, setScene, play,
    speak, stopSpeech, setVoiceEnabled,
    isReady: () => !!ctx && started
  };
})();