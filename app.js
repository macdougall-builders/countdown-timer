/* Countdown timer for iPad and iPhone Safari (v2, spec: ../specs/Countdown Timer v2 SPEC.md).
   Stages: yellow at 1:00 left, red blink from 0:10, red count-up after zero with one chime (no sound before zero, 2026-12-03),
   play-off music from +0:30 that swells to full volume by +1:00.
   Ryan mode: missile then a Yoda-style spoken line at 0:10, laser volley at 0:00, space march.
   Break mode: calm blue, loud chime at 1:00, three loud chimes at 0:00, "Return to your seats"
   announcement at +0:20 and every minute after; no blink, no music.
   Test switch: ?speed=60 makes one real second equal one timer minute. */
'use strict';
(() => {
  // ---------------------------------------------------------------- clock
  const params = new URLSearchParams(location.search);
  // Test speed needs both ?speed= and &test=1, and only works in a browser tab. Links saved
  // with ?speed= alone (the old test links) run in real time, and the address is cleaned so
  // a Home Screen icon saved from it is clean too (2026-12-03).
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const TEST = !standalone && params.get('test') === '1' && params.has('speed');
  if (!TEST && (params.has('speed') || params.has('from') || params.has('test'))) {
    ['speed', 'from', 'test'].forEach((k) => params.delete(k));
    const q = params.toString();
    try { history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash); } catch (e) {}
  }
  const SPEED = TEST ? Math.min(600, Math.max(1, Number(params.get('speed')) || 1)) : 1;
  const MIN = 60000;
  const T0 = Date.now();
  const vnow = () => T0 + (Date.now() - T0) * SPEED; // virtual time, real time when SPEED is 1

  const YELLOW_AT = MIN;        // yellow stage and its sound
  const BLINK_AT = 10000;       // red blink stage (Ryan: missile and spoken line)
  const MUSIC_AFTER = 30000;    // overtime before play-off starts
  const RAMP = 30000;           // quiet to full volume
  const G0 = 0.02;              // starting gain of the swell
  const LATE = 3000 * SPEED;    // a chime more than 3 real seconds late is skipped, not played

  // ---------------------------------------------------------------- dom
  const $ = (id) => document.getElementById(id);
  const body = document.body;
  const clockEl = $('clock'), measureEl = $('measure'), subEl = $('sub'), labelEl = $('label');
  const bladeEl = $('blade'), controlsEl = $('controls'), statusEl = $('status');
  const pauseBtn = $('pause'), resetBtn = $('reset'), setDisplay = $('setDisplay');
  const trackNameEl = $('trackName'), trackInput = $('trackInput'), clearTrackBtn = $('clearTrack'), trackLoadEl = $('trackLoad');

  // ---------------------------------------------------------------- state
  const saved = (() => { try { return JSON.parse(localStorage.getItem('countdown-settings')) || {}; } catch { return {}; } })();
  const MODES = ['classic', 'ryan', 'break'];
  const PRESETS = { classic: [1, 2, 3, 5, 10, 15, 20], ryan: [1, 2, 3, 5, 10, 15, 20], break: [5, 10, 15] };
  const DEFAULT_MIN = { classic: 20, ryan: 20, break: 10 };
  const wanted = params.get('mode') || saved.mode;
  let mode = MODES.includes(wanted) ? wanted : 'classic';
  const minutesByMode = Object.assign({}, DEFAULT_MIN, saved.byMode || {});
  if (saved.minutes && !saved.byMode) minutesByMode[mode] = saved.minutes; // v1 and v2 saved one shared value
  let setMinutes = clampInt(Number(params.get('min')) || minutesByMode[mode], 1, 180);

  let state = 'setup';          // setup | running | paused
  let endAt = 0, duration = 0, pausedRemaining = 0;
  let fired = {};
  let lastOverLogSec = -1, lastGainSec = -1, lastAnnounce = -1;
  const ANNOUNCE_AT = 20000;    // Break: first "Return to your seats" at +0:20
  const ANNOUNCE_EVERY = MIN;   // then every minute

  // ---------------------------------------------------------------- log
  const LOG = (window.__timerLog = []);
  function log(event, extra) {
    const entry = Object.assign({ event, clock: clockEl.textContent, mode }, extra || {});
    LOG.push(entry);
    console.log('[timer]', entry.clock, event, extra ? JSON.stringify(extra) : '');
  }

  // ---------------------------------------------------------------- format
  function clampInt(n, lo, hi) { return Math.max(lo, Math.min(hi, Math.round(n))); }
  function fmt(totalSec) {
    const h = Math.floor(totalSec / 3600), m = Math.floor((totalSec % 3600) / 60), s = totalSec % 60;
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  }
  function clockText(remaining) {
    if (remaining > 0) return fmt(Math.ceil(remaining / 1000));
    return '+' + fmt(Math.floor(-remaining / 1000));
  }

  // Size the digits from a fixed template so they don't jump as the text gets shorter.
  let fitKey = '';
  function fitClock(template) {
    const key = template + '|' + innerWidth + 'x' + innerHeight + '|' + mode + '|' + body.classList.contains('over');
    if (key === fitKey) return;
    fitKey = key;
    measureEl.textContent = template;
    measureEl.style.fontSize = '100px';
    const r = measureEl.getBoundingClientRect();
    const scale = Math.min((innerWidth * 0.94) / r.width, (innerHeight * 0.6) / r.height);
    clockEl.style.fontSize = Math.floor(100 * scale) + 'px';
  }
  function templateFor(remaining) {
    if (remaining <= 0) return '+00:00';
    return duration >= 3600 * 1000 ? '0:00:00' : '00:00';
  }

  // ---------------------------------------------------------------- audio
  let ctx = null, musicGain = null, sfxGain = null, silentEl = null;
  let musicSrc = null, musicOn = false;
  const builtIn = {};          // mode -> {music, warn, urgent} AudioBuffers
  const custom = {};           // mode -> {name, buffer | null, data | null}
  let renderPromise = null;

  function ensureCtx() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    musicGain = ctx.createGain(); musicGain.gain.value = 0; musicGain.connect(ctx.destination);
    sfxGain = ctx.createGain(); sfxGain.gain.value = 1; sfxGain.connect(ctx.destination);
    return ctx;
  }

  function silentWavUrl() {
    const n = 4000, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
    w(36, 'data'); v.setUint32(40, n, true);
    for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }

  // Call first thing in a tap handler, before any await: iOS only counts audio and speech
  // started inside the tap itself. Unlocks Web Audio, speech, and gets past the iPhone silent switch.
  // Sound rendering carries on in the background so the screen changes at once.
  function unlockAudio() {
    let session = 'unsupported';
    try {
      if (navigator.audioSession) { navigator.audioSession.type = 'playback'; session = 'playback'; }
    } catch (e) { session = 'error'; }
    unlockSpeech();
    if (!ensureCtx()) { statusEl.textContent = 'This browser has no Web Audio, so there will be no sound.'; return session; }
    if (session !== 'playback') {
      // Older iOS: a looping silent media element moves audio to the playback category,
      // which keeps Web Audio audible with the silent switch on.
      if (!silentEl) { silentEl = new Audio(silentWavUrl()); silentEl.loop = true; silentEl.setAttribute('playsinline', ''); }
      silentEl.play().catch(() => {});
    }
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    const b = ctx.createBuffer(1, 1, 22050), s = ctx.createBufferSource();
    s.buffer = b; s.connect(ctx.destination); s.start(0);
    renderAll().then(() => decodeCustom('classic')).catch((e) => console.error('[timer] render failed', e));
    return session;
  }

  function playBuffer(buffer, dest) {
    if (!ctx || !buffer) return null;
    const s = ctx.createBufferSource();
    s.buffer = buffer; s.connect(dest); s.start(0);
    return s;
  }
  function playSfx(kind) {
    const set = builtIn[mode];
    if (!ctx || !set || !set[kind]) { log('sound-unavailable', { kind }); return false; }
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    playBuffer(set[kind], sfxGain);
    return true;
  }

  // ---------------------------------------------------------------- speech (Ryan's line at 0:10)
  // An original line in Yoda's word order, spoken by the device's own voice. Not a recording.
  const YODA_LINE = 'Ten seconds left, you have. Finish, you must.';
  const hasSpeech = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
  function pickVoice() {
    const voices = hasSpeech ? speechSynthesis.getVoices() : [];
    const en = voices.filter((v) => /^en/i.test(v.lang));
    return en.find((v) => /Grandpa|Fred|Ralph|Daniel|Arthur|Gordon|Aaron/i.test(v.name)) || en[0] || voices[0] || null;
  }
  // iOS only lets a page speak after a tap, so speak an empty line on the Start tap.
  function unlockSpeech() {
    if (!hasSpeech) return;
    try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch (e) {}
  }
  function speak(line, pitch, rate, event, extra) {
    if (!hasSpeech) { log(event + '-unavailable', { reason: 'no speech synthesis' }); return; }
    const u = new SpeechSynthesisUtterance(line);
    const voice = pickVoice();
    if (voice) u.voice = voice;
    u.lang = voice ? voice.lang : 'en-US';
    u.pitch = pitch;
    u.rate = SPEED > 1 ? 2 : rate;
    u.volume = 1;
    u.onerror = (e) => log(event + '-error', { error: e.error || 'unknown' });
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    log(event, Object.assign({ voice: voice ? voice.name : 'default' }, extra || {}));
  }
  function speakYoda() { speak(YODA_LINE, 0.6, 0.78, 'yoda-line'); }
  // Break: a deliberately silly, high, brisk announcer voice.
  const SEATS_LINE = 'Return to your seats. Return to your seats. Return to your seats.';
  function speakSeats(n) { speak(SEATS_LINE, 1.8, 1.05, 'announce', { n }); }
  function stopSpeech() { if (hasSpeech) { try { speechSynthesis.cancel(); } catch (e) {} } }
  if (hasSpeech) { speechSynthesis.getVoices(); speechSynthesis.addEventListener && speechSynthesis.addEventListener('voiceschanged', () => speechSynthesis.getVoices()); }

  function targetGain(overtime) {
    const p = Math.max(0, Math.min(1, (overtime - MUSIC_AFTER) / RAMP));
    return G0 * Math.pow(1 / G0, p); // even steps in loudness, quiet to full
  }

  async function startMusic(overtime) {
    musicOn = true;
    if (!ctx) { log('music-blocked', { reason: 'audio was never unlocked' }); return; }
    await renderAll();
    if (state !== 'running' || !musicOn) return;
    const c = mode === 'classic' ? custom.classic : null; // own track is Standard only
    const buf = (c && c.buffer) || builtIn[mode].music;
    musicGain.gain.cancelScheduledValues(ctx.currentTime);
    musicGain.gain.setValueAtTime(targetGain(overtime), ctx.currentTime);
    musicSrc = ctx.createBufferSource();
    musicSrc.buffer = buf; musicSrc.loop = true;
    musicSrc.connect(musicGain); musicSrc.start(0);
    log('music-start', { track: c && c.buffer ? c.name : 'built-in ' + mode });
  }
  function updateMusicGain(overtime) {
    if (!ctx || !musicSrc) return;
    const g = targetGain(overtime);
    musicGain.gain.setTargetAtTime(g, ctx.currentTime, 0.04);
    const sec = Math.floor(overtime / 1000);
    if (sec !== lastGainSec) {
      lastGainSec = sec;
      if (overtime <= MUSIC_AFTER + RAMP + 1000) log('gain', { gain: +g.toFixed(3) });
      else if (sec % 30 === 0) log('gain-hold', { gain: +g.toFixed(3) });
    }
  }
  function stopMusic() {
    musicOn = false;
    if (!musicSrc) return;
    const s = musicSrc; musicSrc = null;
    try {
      musicGain.gain.cancelScheduledValues(ctx.currentTime);
      musicGain.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
      s.stop(ctx.currentTime + 0.5);
    } catch (e) {}
  }

  // ---------------------------------------------------------------- synthesis
  const m2f = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const RATE = 44100;

  function newOffline(seconds) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    return new OAC(2, Math.ceil(seconds * RATE), RATE);
  }
  function renderOC(oc) {
    return new Promise((resolve, reject) => {
      oc.oncomplete = (e) => resolve(e.renderedBuffer);
      const p = oc.startRendering();
      if (p && p.then) p.then(resolve, reject);
    });
  }
  function normalize(buf, peak) {
    let max = 0;
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > max) max = a; }
    }
    if (max > 0) {
      const k = peak / max;
      for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; }
    }
    return buf;
  }
  // Render seconds of sound. With loopLen, the tail past loopLen is folded onto the start so the loop is seamless.
  async function renderSound(seconds, build, loopLen) {
    const oc = newOffline(seconds);
    const out = oc.createDynamicsCompressor();
    out.threshold.value = -14; out.ratio.value = 3; out.attack.value = 0.01; out.release.value = 0.2;
    out.connect(oc.destination);
    build(oc, out);
    let buf = await renderOC(oc);
    if (loopLen) {
      const L = Math.floor(loopLen * RATE);
      const looped = oc.createBuffer ? oc.createBuffer(2, L, RATE) : new AudioBuffer({ numberOfChannels: 2, length: L, sampleRate: RATE });
      for (let c = 0; c < 2; c++) {
        const src = buf.getChannelData(c), dst = looped.getChannelData(c);
        dst.set(src.subarray(0, L));
        for (let i = L; i < src.length; i++) dst[i - L] += src[i];
      }
      buf = looped;
    }
    return normalize(buf, 0.9);
  }

  let noiseCache = null;
  function noise(oc) {
    if (noiseCache && noiseCache.sampleRate === oc.sampleRate) return noiseCache;
    const b = oc.createBuffer(1, oc.sampleRate * 2, oc.sampleRate), d = b.getChannelData(0);
    let x = 12345;
    for (let i = 0; i < d.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; d[i] = (x / 0x3fffffff) - 1; }
    return (noiseCache = b);
  }
  function env(g, t, peak, attack, hold, release) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.setValueAtTime(peak, t + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + hold + release);
  }
  function osc(oc, type, freq, t, stop, detune) {
    const o = oc.createOscillator(); o.type = type; o.frequency.value = freq;
    if (detune) o.detune.value = detune;
    o.start(t); o.stop(stop);
    return o;
  }
  function pan(oc, dest, p) {
    if (!oc.createStereoPanner) return dest;
    const s = oc.createStereoPanner(); s.pan.value = p; s.connect(dest); return s;
  }

  // instruments
  function bell(oc, dest, t, freq, vol, dur) {
    [[1, 1, 1], [2.0, 0.45, 0.7], [2.76, 0.3, 0.5], [5.4, 0.12, 0.3]].forEach(([ratio, gain, decay]) => {
      const g = oc.createGain(); g.connect(dest);
      env(g, t, vol * gain, 0.004, 0, dur * decay);
      osc(oc, 'sine', freq * ratio, t, t + dur + 0.1).connect(g);
    });
  }
  function brass(oc, dest, t, freq, dur, vol) {
    const f = oc.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(freq * 1.5, t);
    f.frequency.linearRampToValueAtTime(Math.min(freq * 7, 9000), t + 0.07);
    f.frequency.linearRampToValueAtTime(Math.min(freq * 4, 7000), t + 0.25);
    const g = oc.createGain(); f.connect(g); g.connect(dest);
    env(g, t, vol, 0.035, Math.max(0.01, dur - 0.08), 0.14);
    [-7, 0, 7].forEach((d) => osc(oc, 'sawtooth', freq, t, t + dur + 0.3, d).connect(f));
  }
  function strings(oc, dest, t, freq, dur, vol) {
    const f = oc.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1900;
    const g = oc.createGain(); f.connect(g); g.connect(dest);
    env(g, t, vol, 0.28, Math.max(0.01, dur - 0.3), 0.45);
    [-12, -4, 4, 12].forEach((d) => osc(oc, 'sawtooth', freq, t, t + dur + 0.8, d).connect(f));
  }
  function timpani(oc, dest, t, freq, vol) {
    const g = oc.createGain(); g.connect(dest); env(g, t, vol, 0.004, 0, 1.3);
    const o = osc(oc, 'sine', freq * 1.5, t, t + 1.5);
    o.frequency.setValueAtTime(freq * 1.5, t); o.frequency.exponentialRampToValueAtTime(freq, t + 0.09);
    o.connect(g);
    const n = oc.createBufferSource(); n.buffer = noise(oc);
    const nf = oc.createBiquadFilter(); nf.type = 'lowpass'; nf.frequency.value = 500;
    const ng = oc.createGain(); env(ng, t, vol * 0.5, 0.002, 0, 0.25);
    n.connect(nf); nf.connect(ng); ng.connect(dest); n.start(t); n.stop(t + 0.4);
  }
  function cymbal(oc, dest, t, vol) {
    const n = oc.createBufferSource(); n.buffer = noise(oc);
    const f = oc.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 6500;
    const g = oc.createGain(); env(g, t, vol, 0.003, 0, 1.9);
    n.connect(f); f.connect(g); g.connect(dest); n.start(t); n.stop(t + 2);
  }
  function snare(oc, dest, t, vol) {
    const n = oc.createBufferSource(); n.buffer = noise(oc);
    const f = oc.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1900; f.Q.value = 0.8;
    const g = oc.createGain(); env(g, t, vol, 0.002, 0, 0.16);
    n.connect(f); f.connect(g); g.connect(dest); n.start(t); n.stop(t + 0.3);
    const tg = oc.createGain(); env(tg, t, vol * 0.6, 0.002, 0, 0.08); tg.connect(dest);
    osc(oc, 'triangle', 185, t, t + 0.15).connect(tg);
  }
  function lead(oc, dest, t, freq, dur, vol) {
    const f = oc.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2600; f.Q.value = 2;
    const g = oc.createGain(); f.connect(g); g.connect(dest);
    env(g, t, vol, 0.02, Math.max(0.01, dur - 0.06), 0.18);
    const lfo = osc(oc, 'sine', 5.5, t, t + dur + 0.3);
    const depth = oc.createGain(); depth.gain.setValueAtTime(0, t); depth.gain.linearRampToValueAtTime(9, t + Math.min(0.35, dur));
    lfo.connect(depth);
    ['square', 'sawtooth'].forEach((type, i) => {
      const o = osc(oc, type, freq, t, t + dur + 0.3, i ? 5 : -5);
      depth.connect(o.detune); o.connect(f);
    });
  }
  function pulseBass(oc, dest, t, freq, dur, vol) {
    const f = oc.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 520; f.Q.value = 4;
    const g = oc.createGain(); f.connect(g); g.connect(dest);
    env(g, t, vol, 0.006, dur * 0.5, dur * 0.5);
    osc(oc, 'square', freq, t, t + dur + 0.1).connect(f);
  }
  function hum(oc, dest, t, dur, vol) {
    const f = oc.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 380;
    const g = oc.createGain(); g.gain.value = 0; f.connect(g); g.connect(dest);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.4);
    g.gain.setValueAtTime(vol, t + dur - 0.4); g.gain.linearRampToValueAtTime(0.0001, t + dur);
    const lfo = osc(oc, 'sine', 0.35, t, t + dur), d = oc.createGain(); d.gain.value = vol * 0.35;
    lfo.connect(d); d.connect(g.gain);
    [86, 87.3, 174].forEach((fr, i) => osc(oc, i < 2 ? 'sawtooth' : 'sine', fr, t, t + dur).connect(f));
  }
  function blaster(oc, dest, t, vol, top) {
    const g = oc.createGain(); g.connect(dest); env(g, t, vol, 0.003, 0.02, 0.24);
    const f = oc.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1400; f.Q.value = 0.9; f.connect(g);
    ['sawtooth', 'square'].forEach((type, i) => {
      const o = osc(oc, type, top / (i + 1), t, t + 0.3);
      o.frequency.setValueAtTime(top / (i + 1), t);
      o.frequency.exponentialRampToValueAtTime(120 / (i + 1), t + 0.24);
      o.connect(f);
    });
    const n = oc.createBufferSource(); n.buffer = noise(oc);
    const ng = oc.createGain(); env(ng, t, vol * 0.4, 0.001, 0, 0.05);
    n.connect(ng); ng.connect(dest); n.start(t); n.stop(t + 0.1);
  }
  // Break's loud chime: a long bright bell with its octave and fifth
  function bigChime(oc, dest, t) {
    bell(oc, dest, t, m2f(84), 0.7, 3.0);
    bell(oc, dest, t, m2f(72), 0.55, 3.2);
    bell(oc, dest, t, m2f(79), 0.35, 2.6);
  }

  // starfighter laser shot: bright zap that drops fast, with a short slap echo
  function laser(oc, dest, t, vol, top) {
    const d = oc.createDelay(0.5); d.delayTime.value = 0.09;
    const fb = oc.createGain(); fb.gain.value = 0.28; d.connect(fb); fb.connect(d);
    const g = oc.createGain(); g.connect(dest); g.connect(d); d.connect(dest);
    env(g, t, vol, 0.002, 0.03, 0.13);
    [['square', 1], ['sawtooth', 1.5], ['sine', 0.5]].forEach(([type, k]) => {
      const o = osc(oc, type, top * k, t, t + 0.2);
      o.frequency.setValueAtTime(top * k, t);
      o.frequency.exponentialRampToValueAtTime(top * k * 0.28, t + 0.16);
      o.connect(g);
    });
  }
  // missile launch: ignition thump, rising whoosh, then a boom
  function missile(oc, dest, t, vol) {
    const thump = oc.createGain(); thump.connect(dest); env(thump, t, vol * 0.9, 0.003, 0.02, 0.35);
    const to = osc(oc, 'sine', 150, t, t + 0.45); to.frequency.setValueAtTime(150, t); to.frequency.exponentialRampToValueAtTime(42, t + 0.35); to.connect(thump);
    const n = oc.createBufferSource(); n.buffer = noise(oc); n.loop = true;
    const bp = oc.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(260, t); bp.frequency.exponentialRampToValueAtTime(3400, t + 0.8);
    const wg = oc.createGain(); wg.gain.setValueAtTime(0.0001, t); wg.gain.exponentialRampToValueAtTime(vol * 0.55, t + 0.72); wg.gain.exponentialRampToValueAtTime(0.0001, t + 0.86);
    n.connect(bp); bp.connect(wg); wg.connect(dest); n.start(t); n.stop(t + 0.9);
    const eng = oc.createGain(); eng.connect(dest); env(eng, t + 0.05, vol * 0.25, 0.2, 0.45, 0.15);
    const eo = osc(oc, 'sawtooth', 70, t, t + 0.95); eo.frequency.setValueAtTime(70, t); eo.frequency.exponentialRampToValueAtTime(220, t + 0.8);
    const ef = oc.createBiquadFilter(); ef.type = 'lowpass'; ef.frequency.value = 600; eo.connect(ef); ef.connect(eng);
    const tb = t + 0.82;
    const bn = oc.createBufferSource(); bn.buffer = noise(oc);
    const bl = oc.createBiquadFilter(); bl.type = 'lowpass'; bl.frequency.setValueAtTime(1800, tb); bl.frequency.exponentialRampToValueAtTime(180, tb + 1.1);
    const bg = oc.createGain(); env(bg, tb, vol, 0.004, 0.05, 1.15);
    bn.connect(bl); bl.connect(bg); bg.connect(dest); bn.start(tb); bn.stop(tb + 1.4);
    const bo = osc(oc, 'sine', 90, tb, tb + 1.3); bo.frequency.setValueAtTime(90, tb); bo.frequency.exponentialRampToValueAtTime(30, tb + 0.9);
    const bog = oc.createGain(); env(bog, tb, vol * 0.9, 0.004, 0.05, 0.9); bo.connect(bog); bog.connect(dest);
  }

  // music: original pieces, 8 bars each, rendered once and looped
  function classicMusic(oc, out) {
    const bpm = 132, b = 60 / bpm;
    const chords = [
      { bass: 36, pad: [60, 64, 67], stab: [55, 60, 64] }, // C
      { bass: 41, pad: [60, 65, 69], stab: [53, 57, 60] }, // F
      { bass: 43, pad: [59, 62, 67], stab: [55, 59, 62] }, // G
      { bass: 36, pad: [60, 64, 67], stab: [55, 60, 64] }, // C
      { bass: 45, pad: [60, 64, 69], stab: [57, 60, 64] }, // Am
      { bass: 41, pad: [60, 65, 69], stab: [53, 57, 60] }, // F
      { bass: 43, pad: [59, 62, 67], stab: [55, 59, 62] }, // G
      { bass: 36, pad: [60, 64, 67], stab: [55, 60, 64] }, // C
    ];
    const melody = [
      [[67, 1], [72, 1], [76, 1.5], [74, 0.5]],
      [[77, 1.5], [76, 0.5], [74, 1], [72, 1]],
      [[74, 1], [67, 1], [71, 1], [74, 1]],
      [[76, 3], [67, 1]],
      [[69, 1], [72, 1], [76, 1], [81, 1]],
      [[81, 1.5], [79, 0.5], [77, 1], [81, 1]],
      [[79, 2], [77, 1], [74, 1]],
      [[72, 3], [67, 1]],
    ];
    const left = pan(oc, out, -0.25), right = pan(oc, out, 0.25);
    chords.forEach((c, bar) => {
      const t0 = bar * 4 * b;
      c.pad.forEach((m) => strings(oc, left, t0, m2f(m), 4 * b, 0.05));
      [0, 2].forEach((beat) => {
        brass(oc, out, t0 + beat * b, m2f(c.bass), b * 0.9, 0.09);
        c.stab.forEach((m) => brass(oc, right, t0 + beat * b + b, m2f(m), b * 0.45, 0.045));
      });
      brass(oc, out, t0 + b, m2f(c.bass + 7), b * 0.9, 0.06);
      brass(oc, out, t0 + 3 * b, m2f(c.bass + 7), b * 0.9, 0.06);
      timpani(oc, out, t0, m2f(c.bass), 0.32);
      snare(oc, right, t0 + b, 0.05); snare(oc, right, t0 + 3 * b, 0.05);
      if (bar === 0 || bar === 4) cymbal(oc, left, t0, 0.12);
      let tb = 0;
      melody[bar].forEach(([m, d]) => { brass(oc, out, t0 + tb * b, m2f(m), d * b * 0.95, 0.13); tb += d; });
    });
    const t8 = 7 * 4 * b;
    for (let i = 0; i < 12; i++) timpani(oc, out, t8 + 2 * b + i * (b / 6), m2f(43), 0.08 + i * 0.012);
    return 32 * b;
  }

  function ryanMusic(oc, out) {
    const bpm = 112, b = 60 / bpm;
    const chords = [
      { bass: 38, pad: [62, 65, 69] }, // Dm
      { bass: 34, pad: [62, 65, 70] }, // Bb
      { bass: 36, pad: [60, 64, 67] }, // C
      { bass: 38, pad: [62, 65, 69] }, // Dm
      { bass: 43, pad: [62, 67, 70] }, // Gm
      { bass: 34, pad: [62, 65, 70] }, // Bb
      { bass: 45, pad: [61, 64, 69] }, // A
      { bass: 38, pad: [62, 65, 69] }, // Dm
    ];
    const melody = [
      [[74, 1.5], [69, 0.5], [74, 1], [77, 1]],
      [[77, 1.5], [74, 0.5], [70, 2]],
      [[72, 1], [76, 1], [79, 1.5], [77, 0.5]],
      [[74, 3], [69, 1]],
      [[70, 1], [74, 1], [79, 1.5], [77, 0.5]],
      [[77, 1], [74, 1], [70, 1], [74, 1]],
      [[76, 1.5], [73, 0.5], [76, 1], [81, 1]],
      [[74, 4]],
    ];
    const total = 32 * b;
    hum(oc, out, 0, total + 1.5, 0.05);
    const left = pan(oc, out, -0.3), right = pan(oc, out, 0.3);
    chords.forEach((c, bar) => {
      const t0 = bar * 4 * b;
      c.pad.forEach((m) => strings(oc, left, t0, m2f(m), 4 * b, 0.045));
      for (let i = 0; i < 8; i++) {
        const m = c.bass + ((i === 2 || i === 6) ? 12 : 0);
        pulseBass(oc, out, t0 + i * b / 2, m2f(m), b / 2 * 0.85, 0.11);
      }
      timpani(oc, out, t0, m2f(c.bass), 0.3);
      timpani(oc, out, t0 + 2 * b, m2f(c.bass), 0.2);
      snare(oc, right, t0 + b, 0.045); snare(oc, right, t0 + 3 * b, 0.045); snare(oc, right, t0 + 3.5 * b, 0.03);
      if (bar === 0 || bar === 4) cymbal(oc, left, t0, 0.1);
      let tb = 0;
      melody[bar].forEach(([m, d]) => { lead(oc, out, t0 + tb * b, m2f(m), d * b * 0.95, 0.09); tb += d; });
      if (bar === 3 || bar === 7) blaster(oc, right, t0 + 3.5 * b, 0.06, 2000);
    });
    return total;
  }

  function renderAll() {
    if (renderPromise) return renderPromise;
    renderPromise = (async () => {
      const started = performance.now();
      const cLen = 32 * 60 / 132, rLen = 32 * 60 / 112;
      builtIn.classic = {
        // one bell strike at 0:00 (Standard makes no sound before zero)
        zero: await renderSound(3.0, (oc, out) => { bell(oc, out, 0, m2f(79), 0.6, 2.6); bell(oc, out, 0, m2f(67), 0.25, 2.6); }),
        ten: null,
        music: await renderSound(cLen + 2.5, classicMusic, cLen),
      };
      builtIn.ryan = {
        // laser cannon volley at 0:00
        zero: await renderSound(1.6, (oc, out) => {
          [0, 0.1, 0.2, 0.3, 0.62, 0.72, 0.82, 0.92].forEach((t, i) => laser(oc, pan(oc, out, i % 2 ? 0.4 : -0.4), t, 0.5, i % 2 ? 1500 : 1750));
        }),
        // missile launch at 0:10; the spoken line follows
        ten: await renderSound(2.4, (oc, out) => missile(oc, out, 0, 0.8)),
        music: await renderSound(rLen + 2.5, ryanMusic, rLen),
      };
      builtIn.break = {
        // one loud chime at 1:00: a big bell with its octave and fifth struck together
        yellow: await renderSound(3.6, (oc, out) => { bigChime(oc, out, 0); }),
        ten: null,
        // three loud chimes at 0:00
        zero: await renderSound(5.2, (oc, out) => { [0, 1.0, 2.0].forEach((t) => bigChime(oc, out, t)); }),
        // airport-style ding-dong before each announcement
        pa: await renderSound(2.4, (oc, out) => { bell(oc, out, 0, m2f(76), 0.6, 1.6); bell(oc, out, 0.5, m2f(72), 0.6, 1.8); }),
        music: null,
      };
      console.log('[timer] sounds rendered in', Math.round(performance.now() - started), 'ms');
    })();
    return renderPromise;
  }

  // ---------------------------------------------------------------- own track (kept on this device)
  const idb = {
    open() {
      if (this.p) return this.p;
      this.p = new Promise((res, rej) => {
        if (!window.indexedDB) return rej(new Error('no indexedDB'));
        const r = indexedDB.open('countdown-timer', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('tracks');
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      return this.p;
    },
    async op(kind, key, val) {
      const db = await this.open();
      return new Promise((res, rej) => {
        const store = db.transaction('tracks', kind === 'get' ? 'readonly' : 'readwrite').objectStore('tracks');
        const q = kind === 'get' ? store.get(key) : kind === 'put' ? store.put(val, key) : store.delete(key);
        q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
      });
    },
  };
  function decode(data) {
    return new Promise((res, rej) => {
      const p = ctx.decodeAudioData(data.slice(0), res, rej);
      if (p && p.then) p.then(res, rej);
    });
  }
  async function decodeCustom(m) {
    const c = custom[m];
    if (!c || c.buffer || !c.data || !ensureCtx()) return;
    try { c.buffer = await decode(c.data); } catch (e) { c.data = null; showTrack(); statusEl.textContent = 'That track could not be played; using the built-in music.'; }
  }
  async function loadSavedTracks() {
    try { const rec = await idb.op('get', 'track-classic'); if (rec) custom.classic = { name: rec.name, data: rec.data, buffer: null }; } catch (e) {}
    showTrack();
  }
  // Own track is Standard only (spec 2026-12-02); Ryan always plays the built-in march.
  function showTrack() {
    $('musicRow').hidden = mode === 'break'; // Break has no music
    if (mode === 'ryan') {
      trackNameEl.textContent = 'Space march (built-in)';
      trackLoadEl.hidden = true; clearTrackBtn.hidden = true;
      return;
    }
    const c = custom.classic;
    trackNameEl.textContent = c && c.data ? c.name : 'Built-in';
    trackLoadEl.hidden = false;
    clearTrackBtn.hidden = !(c && c.data);
  }
  trackInput.addEventListener('change', async () => {
    const file = trackInput.files && trackInput.files[0];
    trackInput.value = '';
    if (!file) return;
    const data = await file.arrayBuffer();
    if (mode !== 'classic') return;
    custom.classic = { name: file.name, data, buffer: null };
    showTrack();
    if (ensureCtx()) await decodeCustom('classic');
    if (custom.classic && custom.classic.data) idb.op('put', 'track-classic', { name: file.name, data }).catch(() => {});
  });
  clearTrackBtn.addEventListener('click', () => {
    delete custom.classic;
    idb.op('delete', 'track-classic').catch(() => {});
    showTrack();
  });

  // ---------------------------------------------------------------- wake lock
  let wakeLock = null;
  async function keepAwake() {
    if (!('wakeLock' in navigator)) { statusEl.textContent = 'Screen may sleep: set Auto-Lock to Never while the timer runs.'; return; }
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      statusEl.textContent = '';
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (e) {
      statusEl.textContent = 'Screen may sleep: set Auto-Lock to Never while the timer runs.';
    }
  }
  function releaseAwake() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }

  // ---------------------------------------------------------------- timer
  // One-shot events. The stage colors come from render(), so they are right even after a skip.
  const EVENTS = [
    { id: 'stage-yellow', before: YELLOW_AT, sound: 'yellow' },
    { id: 'blink-start', before: BLINK_AT, sound: 'ten' },
    { id: 'zero', before: 0, sound: 'zero' },
  ];
  const SOUND_NAMES = {
    classic: { zero: 'chime' },
    ryan: { ten: 'missile', zero: 'laser-volley' },
    break: { yellow: 'loud-chime', zero: 'three-loud-chimes' },
  };
  let yodaTimer = null;

  function start() {
    const session = unlockAudio();
    duration = setMinutes * MIN;
    // Test only (needs ?speed=): &from=8 starts with 8 seconds left, &from=-40 starts 40 seconds over.
    const from = TEST && params.has('from') ? Number(params.get('from')) : NaN;
    endAt = vnow() + (Number.isFinite(from) ? from * 1000 : duration);
    fired = {}; lastOverLogSec = -1; lastGainSec = -1; lastAnnounce = -1;
    state = 'running';
    body.dataset.screen = 'run';
    body.classList.remove('warn', 'blink', 'over');
    labelEl.textContent = mode === 'ryan' ? 'Ryan' : mode === 'break' ? 'Break' : '';
    pauseBtn.textContent = 'Pause';
    fitKey = '';
    render(duration);
    log('start', { minutes: setMinutes, speed: SPEED, audioSession: session || 'none', audio: ctx ? ctx.state : 'none' });
    if (mode === 'break') fired['blink-start'] = true; // Break has no 10-second stage
    EVENTS.forEach((ev) => {
      if (fired[ev.id]) return;
      if (ev.before > 0 && duration <= ev.before) { fired[ev.id] = true; log(ev.id + '-skipped', { reason: 'timer started at or below ' + fmt(ev.before / 1000) + ', so it starts in that stage with no sound' }); }
    });
    keepAwake();
    showControls();
    save();
  }

  function render(remaining) {
    // Stage classes first: overtime digits are bolder, so they must be measured in that weight.
    const over = remaining <= 0;
    const blink = mode !== 'break' && !over && remaining <= BLINK_AT;
    const warn = !over && !blink && remaining <= YELLOW_AT;
    body.classList.toggle('over', over);
    body.classList.toggle('blink', blink);
    body.classList.toggle('warn', warn);
    fitClock(templateFor(remaining));
    const text = clockText(remaining);
    if (clockEl.textContent !== text) clockEl.textContent = text;
    let sub;
    if (state === 'paused') sub = 'Paused';
    else if (over && mode === 'break') sub = 'Break is over';
    else if (over) sub = -remaining >= MUSIC_AFTER ? 'Play-off' : 'Over time';
    else sub = 'of ' + fmt(Math.round(duration / 1000));
    if (subEl.textContent !== sub) subEl.textContent = sub;
    const width = over ? Math.min(1, -remaining / (2 * MIN)) : Math.max(0, remaining / duration);
    bladeEl.style.width = (width * 100).toFixed(2) + '%';
  }

  function tick() {
    if (state !== 'running') return;
    const now = vnow();
    const remaining = endAt - now;
    render(remaining);
    for (const ev of EVENTS) {
      if (fired[ev.id]) continue;
      const at = endAt - ev.before;
      if (now < at) continue;
      fired[ev.id] = true;
      const lag = now - at;
      if (lag > LATE) { log(ev.id + '-missed', { lateBy: fmt(Math.round(lag / 1000)) }); continue; }
      const name = ev.sound && SOUND_NAMES[mode][ev.sound];
      const sound = name ? ev.sound : null;
      log(ev.id, { mark: ev.before ? fmt(ev.before / 1000) + ' left' : '0:00', lateByMs: Math.round(lag), sound: name || 'none' });
      if (sound) playSfx(sound);
      if (ev.id === 'blink-start' && mode === 'ryan') {
        log('missile');
        clearTimeout(yodaTimer);
        yodaTimer = setTimeout(() => { if (state === 'running') speakYoda(); }, 1200 / SPEED);
      }
    }
    if (remaining <= 0) {
      const over = -remaining;
      const sec = Math.floor(over / 1000);
      if (over < MUSIC_AFTER && sec !== lastOverLogSec && sec % 15 === 0 && sec > 0) { lastOverLogSec = sec; log('overtime'); }
      if (mode === 'break') {
        // "Return to your seats" at +0:20, then every minute. One missed while locked is skipped.
        if (over >= ANNOUNCE_AT) {
          const n = Math.floor((over - ANNOUNCE_AT) / ANNOUNCE_EVERY);
          if (n > lastAnnounce) {
            lastAnnounce = n;
            const lag = over - ANNOUNCE_AT - n * ANNOUNCE_EVERY;
            if (lag > LATE) log('announce-missed', { n: n + 1 });
            else {
              playSfx('pa');
              log('announce-chime', { n: n + 1 });
              clearTimeout(yodaTimer);
              yodaTimer = setTimeout(() => { if (state === 'running') speakSeats(n + 1); }, 1300 / SPEED);
            }
          }
        }
      } else if (over >= MUSIC_AFTER) {
        if (!musicOn) startMusic(over);
        updateMusicGain(over);
      }
    }
  }

  function pause() {
    if (state === 'running') {
      pausedRemaining = endAt - vnow();
      state = 'paused';
      stopMusic(); stopSpeech(); clearTimeout(yodaTimer);
      pauseBtn.textContent = 'Resume';
      render(pausedRemaining);
      log('pause');
    } else if (state === 'paused') {
      endAt = vnow() + pausedRemaining;
      state = 'running';
      pauseBtn.textContent = 'Pause';
      if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
      log('resume');
      tick();
    }
    showControls();
  }

  let resetArmed = null;
  function reset() {
    if (!resetArmed) {
      resetBtn.textContent = 'Tap again';
      resetArmed = setTimeout(() => { resetArmed = null; resetBtn.textContent = 'Reset'; }, 3000);
      showControls();
      return;
    }
    clearTimeout(resetArmed); resetArmed = null; resetBtn.textContent = 'Reset';
    stopMusic(); stopSpeech(); clearTimeout(yodaTimer);
    if (silentEl) silentEl.pause();
    releaseAwake();
    state = 'setup';
    body.dataset.screen = 'setup';
    body.classList.remove('warn', 'blink', 'over');
    log('reset');
  }

  let hideTimer = null;
  function showControls() {
    controlsEl.classList.remove('hidden');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (state === 'running') controlsEl.classList.add('hidden'); }, 4000);
  }

  // ---------------------------------------------------------------- setup ui
  function save() {
    minutesByMode[mode] = setMinutes;
    try { localStorage.setItem('countdown-settings', JSON.stringify({ mode, minutes: setMinutes, byMode: minutesByMode })); } catch (e) {}
  }
  function buildPresets() {
    $('presets').innerHTML = PRESETS[mode].map((m) => `<button type="button" class="preset" data-min="${m}">${m}</button>`).join('');
    document.querySelectorAll('.preset').forEach((b) => b.addEventListener('click', () => { setMinutes = Number(b.dataset.min); showSet(); save(); }));
  }
  function setMode(m, keepMinutes) {
    if (!keepMinutes) { minutesByMode[mode] = setMinutes; setMinutes = minutesByMode[m] || DEFAULT_MIN[m]; }
    mode = m;
    body.dataset.mode = m;
    document.querySelectorAll('.mode-btn').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === m)));
    buildPresets(); showSet(); showTrack(); fitKey = ''; save();
  }
  function showSet() {
    setDisplay.textContent = fmt(setMinutes * 60);
    document.querySelectorAll('.preset').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.min) === setMinutes)));
  }
  document.querySelectorAll('.mode-btn').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  document.querySelectorAll('.step').forEach((b) => b.addEventListener('click', () => { setMinutes = clampInt(setMinutes + Number(b.dataset.step), 1, 180); showSet(); save(); }));
  $('start').addEventListener('click', start);
  $('soundCheck').addEventListener('click', () => { unlockAudio(); renderAll().then(() => { playSfx(mode === 'break' ? 'yellow' : 'zero'); log('sound-check'); }); });
  pauseBtn.addEventListener('click', (e) => { e.stopPropagation(); pause(); });
  resetBtn.addEventListener('click', (e) => { e.stopPropagation(); reset(); });
  $('run').addEventListener('click', showControls);

  // iOS can suspend audio (calls, Siri); any touch brings it back.
  document.addEventListener('touchstart', () => { if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {}); }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (state === 'running' || state === 'paused') keepAwake();
    if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
    tick();
  });
  addEventListener('resize', () => { fitKey = ''; if (state !== 'setup') render(state === 'paused' ? pausedRemaining : endAt - vnow()); });

  (function frame() { tick(); requestAnimationFrame(frame); })();
  setInterval(tick, SPEED > 1 ? 10 : 250); // keeps going when frames are throttled

  // hints
  const ios = /iP(ad|hone|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  $('hint').textContent = SPEED > 1 ? `Test speed ${SPEED}x: one real second is ${SPEED} timer seconds.`
    : ios && !standalone ? 'For full screen: tap Share, then Add to Home Screen.' : '';

  // ---------------------------------------------------------------- starfield (Ryan mode)
  const canvas = $('stars'), g2 = canvas.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let stars = [];
  function sizeStars() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr;
    g2.setTransform(dpr, 0, 0, dpr, 0, 0);
    stars = Array.from({ length: Math.round((innerWidth * innerHeight) / 4200) }, () => ({ x: Math.random() * 2 - 1, y: Math.random() * 2 - 1, z: Math.random() }));
  }
  sizeStars(); addEventListener('resize', sizeStars);
  let lastT = performance.now();
  (function drawStars(t) {
    const dt = Math.min(0.05, (t - lastT) / 1000); lastT = t;
    if (mode === 'ryan') {
      const w = innerWidth, h = innerHeight, cx = w / 2, cy = h / 2;
      const speed = reduce ? 0 : body.classList.contains('over') ? 0.35 : 0.04;
      g2.fillStyle = '#000'; g2.fillRect(0, 0, w, h);
      for (const s of stars) {
        s.z -= speed * dt;
        if (s.z <= 0.02) { s.z = 1; s.x = Math.random() * 2 - 1; s.y = Math.random() * 2 - 1; }
        const px = cx + (s.x / s.z) * cx * 0.5, py = cy + (s.y / s.z) * cy * 0.5;
        if (px < 0 || px > w || py < 0 || py > h) continue;
        const r = Math.max(0.4, (1 - s.z) * 1.8);
        g2.globalAlpha = Math.min(1, 1.2 - s.z);
        g2.fillStyle = '#e8f0ff';
        g2.beginPath(); g2.arc(px, py, r, 0, Math.PI * 2); g2.fill();
      }
      g2.globalAlpha = 1;
    }
    requestAnimationFrame(drawStars);
  })(lastT);

  // A sped-up run says so on screen, so a test link can never pass for the real timer.
  if (SPEED > 1) { const tb = $('testBanner'); tb.textContent = `Test speed ${SPEED}x, not real time`; tb.hidden = false; }

  // ---------------------------------------------------------------- boot
  setMode(mode, true);
  loadSavedTracks();
  setTimeout(() => { renderAll().catch((e) => console.error('[timer] render failed', e)); }, 300);
  if (SPEED > 1) window.__sounds = builtIn; // test mode only: lets a check measure the rendered sounds
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
