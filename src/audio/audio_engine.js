import { registry } from '../registry.js';
import { clamp } from '../shared/math.js';

/**
 * Procedural Web Audio Synthesizer for PSX Proving Ground (A45)
 * - Safe lazy AudioContext unlock & master DynamicsCompressorNode limiter
 * - Unified outdoorBus -> indoorLPF (22 kHz outdoor -> 650 Hz indoor) -> outdoorGain -> compressor -> master
 * - Multi-layer RPM/exhaust engine synth, surface-aware tire screech/gravel, metallic impacts,
 *   spatial panning & Doppler helper, traffic horns, interior jukebox tracks, organic urban/night
 *   ambience (harsh 4150 Hz cricket beep removed), and full dispose() cleanup.
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.AudioEngine = api;
  }
})(registry, function () {
  'use strict';

  const OUTDOOR_LPF_HZ = 22000;
  const INDOOR_LPF_HZ = 650;
  const SPEED_OF_SOUND = 343.0;
  const SPATIAL_POOL_SIZE = 16;

  const ENGINE_PROFILES = {
    sedan90: {
      baseFreq: 32, freqSpan: 148, subMult: 0.5, overMult: 1.5,
      osc1Type: 'sawtooth', overType: 'sawtooth', filterQ: 3.2,
      cutoffBase: 230, cutoffSpan: 1150, exFreqBase: 135, exFreqSpan: 320,
      turbo: false, turboPitch: 1.0, clatter: 0.0
    },
    coupeGT: {
      baseFreq: 38, freqSpan: 182, subMult: 0.5, overMult: 2.0,
      osc1Type: 'sawtooth', overType: 'square', filterQ: 4.4,
      cutoffBase: 310, cutoffSpan: 1400, exFreqBase: 185, exFreqSpan: 410,
      turbo: false, turboPitch: 1.0, clatter: 0.0
    },
    rally96: {
      baseFreq: 36, freqSpan: 188, subMult: 0.5, overMult: 1.5,
      osc1Type: 'sawtooth', overType: 'sawtooth', filterQ: 3.8,
      cutoffBase: 280, cutoffSpan: 1350, exFreqBase: 165, exFreqSpan: 380,
      turbo: true, turboPitch: 1.0, clatter: 0.0
    },
    pickup4x4: {
      baseFreq: 24, freqSpan: 112, subMult: 0.5, overMult: 1.25,
      osc1Type: 'sawtooth', overType: 'triangle', filterQ: 2.6,
      cutoffBase: 195, cutoffSpan: 860, exFreqBase: 105, exFreqSpan: 240,
      turbo: false, turboPitch: 0.8, clatter: 0.14
    },
    truckT65: {
      baseFreq: 17, freqSpan: 72, subMult: 0.5, overMult: 1.33,
      osc1Type: 'sawtooth', overType: 'square', filterQ: 2.1,
      cutoffBase: 155, cutoffSpan: 620, exFreqBase: 78, exFreqSpan: 175,
      turbo: true, turboPitch: 0.68, clatter: 0.45
    },
    bus88: {
      baseFreq: 19, freqSpan: 68, subMult: 0.5, overMult: 1.25,
      osc1Type: 'sawtooth', overType: 'triangle', filterQ: 2.0,
      cutoffBase: 145, cutoffSpan: 540, exFreqBase: 72, exFreqSpan: 155,
      turbo: true, turboPitch: 0.62, clatter: 0.52
    },
    monster99: {
      baseFreq: 21, freqSpan: 108, subMult: 0.5, overMult: 1.5,
      osc1Type: 'sawtooth', overType: 'sawtooth', filterQ: 3.1,
      cutoffBase: 210, cutoffSpan: 980, exFreqBase: 92, exFreqSpan: 260,
      turbo: false, turboPitch: 0.9, clatter: 0.22
    },
    buggy04: {
      baseFreq: 46, freqSpan: 215, subMult: 0.5, overMult: 2.0,
      osc1Type: 'square', overType: 'sawtooth', filterQ: 4.8,
      cutoffBase: 360, cutoffSpan: 1520, exFreqBase: 210, exFreqSpan: 460,
      turbo: false, turboPitch: 1.15, clatter: 0.08
    }
  };

  // A45: Procedural lo-fi PSX jukebox tracks (notes in Hz, step duration in ms)
  const JUKEBOX_TRACKS = [
    {
      name: 'Diner Rhodes',
      stepMs: 360,
      wave: 'triangle',
      bass: [110.0, 110.0, 146.83, 130.81, 98.0, 98.0, 130.81, 123.47],
      lead: [329.63, 0, 392.0, 440.0, 392.0, 0, 293.66, 329.63],
    },
    {
      name: 'Midnight Drive',
      stepMs: 280,
      wave: 'sawtooth',
      bass: [82.41, 82.41, 98.0, 98.0, 110.0, 110.0, 98.0, 87.31],
      lead: [329.63, 392.0, 493.88, 392.0, 440.0, 392.0, 329.63, 0],
    },
    {
      name: 'Harbor Lounge',
      stepMs: 420,
      wave: 'sine',
      bass: [130.81, 0, 110.0, 0, 87.31, 0, 98.0, 0],
      lead: [261.63, 329.63, 392.0, 0, 349.23, 329.63, 293.66, 0],
    },
  ];

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.compressor = null;
      this.master = null;
      this.noiseBuffer = null;
      this.unlocked = false;
      this.muted = false;
      this.paused = false;
      this._prePauseGain = 0.72;
      this.lastImpactMs = 0;
      this.lastSuspMs = 0;
      this.lastBovMs = 0;
      this.lastExplosionMs = 0;
      this.lastGadgetMs = 0;

      // Active vehicle engine audio profile & BOV lift tracker
      this.profileKey = 'sedan90';
      this.prevThrottle = 0;
      this.prevRpmNorm = 0;

      // Tracked continuous sources for clean dispose()
      this._trackedSources = [];

      // Unified outdoor bus -> indoorLPF -> outdoorGain -> compressor -> master
      this.outdoorBus = null;
      this.indoorLPF = null;
      this.indoorFilter = null; // alias for backward compatibility
      this.outdoorGain = null;

      // A45 / P87: Indoor procedural convolution reverb bus & wet/dry blend
      this.indoorBus = null;
      this.indoorDryGain = null;
      this.indoorReverbSend = null;
      this.indoorReverbBus = null;
      this.indoorReverbReturn = null;
      this._irSmall = null;
      this._irLarge = null;
      this.indoorBlend = 0;
      this.indoorRoomType = 'small';
      this._blendManaged = false;

      // A45 / P88: Circular pool of 16 reusable StereoPannerNode + GainNode pairs & listener pose
      this._spatialPool = [];
      this._spatialPoolIdx = 0;
      this._listener = { x: 0, y: 0, z: 0, yaw: 0 };
      this.engPanner = null;
      this.firePanner = null;
      this.tornadoPanner = null;
      this._engPan = 0;

      // Continuous voice nodes
      this.engOsc1 = null;
      this.engOscSub = null;
      this.engOscOver = null;
      this.engFilter = null;
      this.engGain = null;

      this.exFilter = null;
      this.exGain = null;

      this.tireFilter = null;
      this.tireGain = null;

      this.steamFilter = null;
      this.steamGain = null;

      this.windFilter = null;
      this.windGain = null;

      this.turboOsc = null;
      this.turboGain = null;
      this.clatterOsc = null;
      this.clatterGain = null;

      // Realism one-shot cooldowns & lazily-initialized continuous loops
      this.lastGlassMs = 0;
      this.lastTirePopMs = 0;
      this.lastSnapMs = 0;
      this._realismInit = false;
      this.scrapeFilter = null;
      this.scrapeGain = null;
      this.scrapeLfo = null;
      this.fireRumbleFilter = null;
      this.fireRumbleGain = null;
      this.fireCrackleFilter = null;
      this.fireCrackleGain = null;
      this.nosFilter = null;
      this.nosGain = null;

      // Spatialized siren
      this.sirenOsc = null;
      this.sirenGain = null;
      this.sirenPanner = null;

      this.tornadoSrc = null;
      this.tornadoFilt = null;
      this.tornadoGain = null;

      this.lastBrickMs = 0;
      this.lastSplashMs = 0;
      this.lastHornMs = 0;
      this.lastTrafficHornMs = 0;
      this.lastFootstepMs = 0;
      this.lastDoorMs = 0;
      this.lastBodyHitMs = 0;
      this.lastNpcVoiceMs = 0;
      this.lastAlertMs = 0;

      // Ambience nodes
      this._ambInit = false;
      this.ambUrbanGain = null;
      this.ambUrbanFilter = null;
      this.ambUrbanMidGain = null;
      this.ambUrbanMidFilter = null;
      this.ambRainGain = null;
      this.ambRainFilter = null;
      this.ambCoastGain = null;
      this.ambNightGain = null;
      this.ambNightFilter = null;

      // Interior jukebox state (G03: dedicated reused StereoPannerNode + world pose)
      this._jukeboxTimer = 0;
      this._jukeboxStopTimeout = 0;
      this._jukeboxGain = null;
      this._jukeboxLp = null;
      this._jukeboxPanner = null;
      this._jukeboxPos = null;
      this._jukeboxPanner = null;
      this._jukeboxPos = null;
      this._jukeboxTrackIdx = -1;
      this._jukeboxStep = 0;
      this._noiseLoopIdx = 0;

      this.indoorState = false;
      this.spatialAtten = 1.0;
    }

    _trackSource(src) {
      if (src) this._trackedSources.push(src);
      return src;
    }

    /**
     * A45: Spatial panning & Doppler pitch helper.
     * @param {number} dist Distance in metres
     * @param {number} [pan] Stereo pan [-1, 1]
     * @param {number} [relSpeed] Closing speed in m/s (+ approaching, - receding)
     */
    _computeSpatial(dist, pan, relSpeed) {
      const d = Math.max(0, dist || 0);
      const atten = clamp(1.0 / (1.0 + Math.max(0, d - 6) * 0.045), 0.04, 1.0);
      const stereoPan = clamp(pan || 0, -1, 1);
      const doppler = clamp(1.0 + (relSpeed || 0) / SPEED_OF_SOUND, 0.78, 1.28);
      return { atten, pan: stereoPan, doppler };
    }

    /** A45 / P88: 5ms anti-click attack ramp (zero DC pops on one-shot/loop triggers). */
    _rampAttack(gainParam, peak, t, rampSec = 0.005) {
      gainParam.setValueAtTime(0.0001, t);
      gainParam.linearRampToValueAtTime(Math.max(0.0001, peak), t + rampSec);
    }

    /** A45 / P88: Update camera/listener 3D pose for on-foot spatial panning & distance attenuation. */
    setListenerPose(x, y, z, yaw) {
      this._listener.x = Number.isFinite(x) ? x : 0;
      this._listener.y = Number.isFinite(y) ? y : 0;
      this._listener.z = Number.isFinite(z) ? z : 0;
      this._listener.yaw = Number.isFinite(yaw) ? yaw : 0;
    }

    /** A45 / P88: Compute 3D distance, stereo pan, and attenuation relative to listener pose. */
    _spatialFromWorld(wx, wy, wz, maxDist = 140) {
      const dx = (wx || 0) - this._listener.x;
      const dy = (wy || 0) - this._listener.y;
      const dz = (wz || 0) - this._listener.z;
      const dist = Math.hypot(dx, dy, dz);
      const yaw = this._listener.yaw || 0;
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      const pan = dist > 0.001 ? clamp((dx * rightX + dz * rightZ) / dist, -1, 1) : 0;
      const atten = dist >= maxDist
        ? 0.0001
        : clamp(1.0 / (1.0 + Math.max(0, dist - 4) * 0.065), 0.02, 1.0);
      return { dist, pan, atten };
    }

    /** A45 / P87: Generate procedural stereo impulse response AudioBuffer for indoor reverb. */
    _createImpulseResponse(durationSec, decayPower, earlyLevel) {
      const sr = this.ctx.sampleRate || 44100;
      const len = Math.max(1, Math.floor(sr * durationSec));
      const buf = this.ctx.createBuffer(2, len, sr);
      let seed = (Math.floor(durationSec * 10000) ^ 0x5bd1e995) | 0;
      for (let ch = 0; ch < 2; ch++) {
        const data = buf.getChannelData(ch);
        let lp = 0;
        for (let i = 0; i < len; i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
          const white = ((seed >>> 8) / 8388608.0) - 1.0;
          const norm = i / len;
          const env = Math.pow(1.0 - norm, decayPower);
          // Mild high-frequency damping over the tail for warm room reflections
          lp += (white - lp) * (0.45 - 0.30 * norm);
          data[i] = lp * env * 0.55;
        }
        // Subtle early reflections
        const tap1 = Math.min(len - 1, Math.floor(sr * (0.011 + ch * 0.003)));
        const tap2 = Math.min(len - 1, Math.floor(sr * (0.024 + ch * 0.005)));
        const tap3 = Math.min(len - 1, Math.floor(sr * (0.041 + ch * 0.004)));
        data[tap1] += earlyLevel;
        data[tap2] -= earlyLevel * 0.65;
        data[tap3] += earlyLevel * 0.42;
      }
      return buf;
    }

    /** A45 / P88: Pre-allocate circular pool of 16 reusable StereoPannerNode + GainNode pairs. */
    _initSpatialPool() {
      this._spatialPool = [];
      this._spatialPoolIdx = 0;
      if (!this.ctx || !this.outdoorBus) return;
      const hasPanner = typeof this.ctx.createStereoPanner === 'function';
      for (let i = 0; i < SPATIAL_POOL_SIZE; i++) {
        const gain = this.ctx.createGain();
        gain.gain.value = 1.0;
        let panner = null;
        if (hasPanner) {
          panner = this.ctx.createStereoPanner();
          panner.pan.value = 0;
          gain.connect(panner);
          panner.connect(this.outdoorBus);
        } else {
          gain.connect(this.outdoorBus);
        }
        this._spatialPool.push({ panner, gain });
      }
    }

    /** Connects a node through a pooled StereoPannerNode + GainNode pair (zero per-collision node leak). */
    _connectSpatial(node, pan, dest, atten) {
      const target = dest || this.outdoorBus || this.compressor;
      if (this.ctx && target === this.outdoorBus && this._spatialPool.length > 0) {
        const slot = this._spatialPool[this._spatialPoolIdx];
        this._spatialPoolIdx = (this._spatialPoolIdx + 1) % this._spatialPool.length;
        const t = this.ctx.currentTime;
        if (slot.panner) {
          slot.panner.pan.setValueAtTime(clamp(pan || 0, -1, 1), t);
        }
        slot.gain.gain.setValueAtTime(clamp(atten !== undefined ? atten : 1.0, 0.0001, 1.0), t);
        node.connect(slot.gain);
        return slot.panner;
      }
      node.connect(target);
      return null;
    }

    unlock() {
      if (typeof window === 'undefined') return;
      if (this.unlocked) {
        if (this.ctx && this.ctx.state === 'suspended') {
          this.ctx.resume().catch(function () {});
        }
        return;
      }

      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;

      try {
        this.ctx = new AC();
      } catch (e) {
        return;
      }

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 8;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.16;

      this.master = this.ctx.createGain();
      this.master.gain.value = (this.muted || this.paused) ? 0.0001 : 0.72;
      this.compressor.connect(this.master);
      this.master.connect(this.ctx.destination);

      // A45: Unified outdoorBus -> indoorLPF (22 kHz outdoor -> 650 Hz indoor) -> outdoorGain -> compressor -> master
      this.outdoorBus = this.ctx.createGain();
      this.outdoorBus.gain.value = 1.0;

      this.indoorLPF = this.ctx.createBiquadFilter();
      this.indoorLPF.type = 'lowpass';
      this.indoorLPF.frequency.value = OUTDOOR_LPF_HZ;
      this.indoorLPF.Q.value = 0.7;
      this.indoorFilter = this.indoorLPF; // backward-compatible alias

      this.outdoorGain = this.ctx.createGain();
      this.outdoorGain.gain.value = 1.0;

      this.outdoorBus.connect(this.indoorLPF);
      this.indoorLPF.connect(this.outdoorGain);
      this.outdoorGain.connect(this.compressor);

      // A45 / P87: Indoor reverb bus (0.45s small room / 1.1s large hall ConvolverNode)
      this.indoorBus = this.ctx.createGain();
      this.indoorBus.gain.value = 1.0;
      this.indoorDryGain = this.ctx.createGain();
      this.indoorDryGain.gain.value = 1.0;
      this.indoorReverbSend = this.ctx.createGain();
      this.indoorReverbSend.gain.value = 0.0001;
      this.indoorReverbReturn = this.ctx.createGain();
      this.indoorReverbReturn.gain.value = 0.0001;

      this._irSmall = this._createImpulseResponse(0.45, 3.2, 0.28);
      this._irLarge = this._createImpulseResponse(1.1, 2.2, 0.42);

      this.indoorBus.connect(this.indoorDryGain);
      this.indoorDryGain.connect(this.compressor);

      if (typeof this.ctx.createConvolver === 'function') {
        this.indoorReverbBus = this.ctx.createConvolver();
        this.indoorReverbBus.buffer = this._irSmall;
        this.indoorBus.connect(this.indoorReverbSend);
        this.outdoorGain.connect(this.indoorReverbSend);
        this.indoorReverbSend.connect(this.indoorReverbBus);
        this.indoorReverbBus.connect(this.indoorReverbReturn);
        this.indoorReverbReturn.connect(this.compressor);
      }

      this._initSpatialPool();
      this._createNoiseBuffer();
      this._initContinuousLayers();
      this.unlocked = true;

      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(function () {});
      }
    }

    /**
     * A45 / P87: Smoothly crossfade outdoor->indoor acoustics across doorway transitions.
     * @param {number} blend 0 = outdoors, 1 = indoors
     * @param {'small'|'large'|string} [roomType='small'] 'small' (0.45s diner/shop/house) or 'large' (1.1s warehouse/garage)
     */
    setIndoorBlend(blend, roomType = 'small', _fromBinary = false) {
      if (!_fromBinary) this._blendManaged = true;
      const b = clamp(Number.isFinite(blend) ? blend : 0, 0, 1);
      const rtRaw = String(roomType || 'small').toLowerCase();
      const resolvedType = (rtRaw === 'large' || rtRaw === 'warehouse' || rtRaw === 'garage' || rtRaw === 'hall') ? 'large' : 'small';
      this.indoorBlend = b;
      this.indoorState = b >= 0.5;
      if (!this.unlocked || !this.ctx || !this.indoorLPF || !this.outdoorGain) {
        this.indoorRoomType = resolvedType;
        return;
      }
      const t = this.ctx.currentTime;
      if (this.indoorReverbBus && this.indoorRoomType !== resolvedType) {
        this.indoorRoomType = resolvedType;
        const targetIr = resolvedType === 'large' ? this._irLarge : this._irSmall;
        if (targetIr) this.indoorReverbBus.buffer = targetIr;
      } else {
        this.indoorRoomType = resolvedType;
      }
      // Smooth exponential LPF damping + outdoor gain attenuation
      const lpfHz = OUTDOOR_LPF_HZ * Math.pow(INDOOR_LPF_HZ / OUTDOOR_LPF_HZ, b);
      this.indoorLPF.frequency.setTargetAtTime(lpfHz, t, 0.06);
      this.outdoorGain.gain.setTargetAtTime(1.0 - 0.78 * b, t, 0.06);

      // Smooth wet/dry reverb crossfade
      if (this.indoorDryGain) {
        this.indoorDryGain.gain.setTargetAtTime(1.0 - 0.18 * b, t, 0.06);
      }
      const wetPeak = resolvedType === 'large' ? 0.48 : 0.34;
      if (this.indoorReverbSend) {
        this.indoorReverbSend.gain.setTargetAtTime(0.0001 + b * wetPeak, t, 0.06);
      }
      if (this.indoorReverbReturn) {
        this.indoorReverbReturn.gain.setTargetAtTime(0.0001 + b * 0.9, t, 0.06);
      }
    }

    setIndoor(indoor, roomType) {
      this.setIndoorBlend(indoor ? 1.0 : 0.0, roomType || this.indoorRoomType || 'small', true);
    }

    _createNoiseBuffer() {
      const sr = this.ctx.sampleRate || 44100;
      // C27: 4s noise buffer for de-correlated multi-layer looping
      const len = sr * 4;
      const buf = this.ctx.createBuffer(1, len, sr);
      const data = buf.getChannelData(0);
      let seed = 0x12345678;
      for (let i = 0; i < len; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
        data[i] = ((seed >>> 8) / 8388608.0) - 1.0;
      }
      this.noiseBuffer = buf;
    }

    _makeNoiseLoop() {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      // C27: Stagger start offset across loops so noise layers are never phase-locked at 0
      const dur = (this.noiseBuffer && this.noiseBuffer.duration) ? this.noiseBuffer.duration : 4.0;
      const offsetSec = ((this._noiseLoopIdx++) * 0.413) % dur;
      src.start(0, offsetSec);
      return this._trackSource(src);
    }

    _initContinuousLayers() {
      const ctx = this.ctx;

      // 1. Engine oscillators -> resonant lowpass -> gain -> outdoorBus
      this.engFilter = ctx.createBiquadFilter();
      this.engFilter.type = 'lowpass';
      this.engFilter.frequency.value = 280;
      this.engFilter.Q.value = 3.2;

      this.engGain = ctx.createGain();
      this.engGain.gain.value = 0.0001;

      this.engOsc1 = this._trackSource(ctx.createOscillator());
      this.engOsc1.type = 'sawtooth';
      this.engOsc1.frequency.value = 46;

      this.engOscSub = this._trackSource(ctx.createOscillator());
      this.engOscSub.type = 'triangle';
      this.engOscSub.frequency.value = 23;

      this.engOscOver = this._trackSource(ctx.createOscillator());
      this.engOscOver.type = 'sawtooth';
      this.engOscOver.frequency.value = 69;

      const subGain = ctx.createGain();
      subGain.gain.value = 0.65;
      const overGain = ctx.createGain();
      overGain.gain.value = 0.28;

      this.engOsc1.connect(this.engFilter);
      this.engOscSub.connect(subGain);
      subGain.connect(this.engFilter);
      this.engOscOver.connect(overGain);
      overGain.connect(this.engFilter);

      if (typeof ctx.createStereoPanner === 'function') {
        this.engPanner = ctx.createStereoPanner();
        this.engPanner.pan.value = 0;
        this.engPanner.connect(this.outdoorBus);
      }
      const engOut = this.engPanner || this.outdoorBus;
      this.engFilter.connect(this.engGain);
      this.engGain.connect(engOut);

      this.engOsc1.start();
      this.engOscSub.start();
      this.engOscOver.start();

      // 2. Exhaust rumble noise layer
      const exNoise = this._makeNoiseLoop();
      this.exFilter = ctx.createBiquadFilter();
      this.exFilter.type = 'bandpass';
      this.exFilter.frequency.value = 180;
      this.exFilter.Q.value = 2.4;
      this.exGain = ctx.createGain();
      this.exGain.gain.value = 0.0001;
      exNoise.connect(this.exFilter);
      this.exFilter.connect(this.exGain);
      this.exGain.connect(engOut);

      // 3. Tire screech / dirt gravel layer
      const tireNoise = this._makeNoiseLoop();
      this.tireFilter = ctx.createBiquadFilter();
      this.tireFilter.type = 'bandpass';
      this.tireFilter.frequency.value = 1150;
      this.tireFilter.Q.value = 8.5;
      this.tireGain = ctx.createGain();
      this.tireGain.gain.value = 0.0001;
      tireNoise.connect(this.tireFilter);
      this.tireFilter.connect(this.tireGain);
      this.tireGain.connect(this.outdoorBus);

      // 4. Coolant boil steam hiss layer
      const steamNoise = this._makeNoiseLoop();
      this.steamFilter = ctx.createBiquadFilter();
      this.steamFilter.type = 'highpass';
      this.steamFilter.frequency.value = 2350;
      this.steamGain = ctx.createGain();
      this.steamGain.gain.value = 0.0001;
      steamNoise.connect(this.steamFilter);
      this.steamFilter.connect(this.steamGain);
      this.steamGain.connect(this.outdoorBus);

      // 5. Subtle arena wind ambience layer
      const windNoise = this._makeNoiseLoop();
      this.windFilter = ctx.createBiquadFilter();
      this.windFilter.type = 'bandpass';
      this.windFilter.frequency.value = 340;
      this.windFilter.Q.value = 1.2;
      this.windGain = ctx.createGain();
      this.windGain.gain.value = 0.014;
      windNoise.connect(this.windFilter);
      this.windFilter.connect(this.windGain);
      this.windGain.connect(this.outdoorBus);

      // 6. Turbocharger spool whistle layer
      this.turboOsc = this._trackSource(ctx.createOscillator());
      this.turboOsc.type = 'sine';
      this.turboOsc.frequency.value = 1100;
      this.turboGain = ctx.createGain();
      this.turboGain.gain.value = 0.0001;
      this.turboOsc.connect(this.turboGain);
      this.turboGain.connect(engOut);
      this.turboOsc.start();

      // 7. Diesel / heavy mechanical valve-train clatter pulse
      this.clatterOsc = this._trackSource(ctx.createOscillator());
      this.clatterOsc.type = 'square';
      this.clatterOsc.frequency.value = 26;
      const clatterFilt = ctx.createBiquadFilter();
      clatterFilt.type = 'bandpass';
      clatterFilt.frequency.value = 540;
      clatterFilt.Q.value = 2.8;
      this.clatterGain = ctx.createGain();
      this.clatterGain.gain.value = 0.0001;
      this.clatterOsc.connect(clatterFilt);
      clatterFilt.connect(this.clatterGain);
      this.clatterGain.connect(engOut);
      this.clatterOsc.start();

      this._applyProfileToNodes();
    }

    _getProfile() {
      return ENGINE_PROFILES[this.profileKey] || ENGINE_PROFILES.sedan90;
    }

    _applyProfileToNodes() {
      if (!this.unlocked || !this.ctx) return;
      const prof = this._getProfile();
      if (this.engOsc1) this.engOsc1.type = prof.osc1Type;
      if (this.engOscOver) this.engOscOver.type = prof.overType;
      if (this.engFilter) this.engFilter.Q.setTargetAtTime(prof.filterQ, this.ctx.currentTime, 0.04);
    }

    setEngineProfile(specKey) {
      this.profileKey = ENGINE_PROFILES[specKey] ? specKey : 'sedan90';
      this._applyProfileToNodes();
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      this._prePauseGain = this.muted ? 0.0001 : 0.72;
      if (this.unlocked && this.master && this.ctx && this.ctx.state !== 'closed' && !this.paused) {
        const t = this.ctx.currentTime;
        this.master.gain.setTargetAtTime(this.muted ? 0.0001 : 0.72, t, 0.03);
      }
    }

    isMuted() {
      return this.muted;
    }

    setPaused(paused) {
      const next = Boolean(paused);
      if (this.paused === next) return;
      this.paused = next;
      if (!this.unlocked || !this.master || !this.ctx || this.ctx.state === 'closed') return;
      const t = this.ctx.currentTime;
      const gainParam = this.master.gain;
      if (typeof gainParam.cancelScheduledValues === 'function') {
        gainParam.cancelScheduledValues(t);
      }
      if (next) {
        const currentVal = typeof gainParam.value === 'number' && Number.isFinite(gainParam.value)
          ? gainParam.value
          : (this.muted ? 0.0001 : 0.72);
        this._prePauseGain = this.muted ? 0.0001 : Math.max(0.0001, currentVal > 0.001 ? currentVal : 0.72);
        gainParam.setValueAtTime(Math.max(0.0001, currentVal), t);
        gainParam.linearRampToValueAtTime(0.0001, t + 0.05);
      } else {
        const target = this.muted ? 0.0001 : (this._prePauseGain > 0.001 ? this._prePauseGain : 0.72);
        gainParam.setTargetAtTime(target, t, 0.03);
      }
    }

    isPaused() {
      return this.paused;
    }

    update(telemetry) {
      if (!this.unlocked || !this.ctx || !telemetry || this.paused) return;
      const t = this.ctx.currentTime;
      const rpm = telemetry.rpm || 0;
      const redline = telemetry.redlineRpm || 7000;
      const rpmNorm = clamp(rpm / redline, 0, 1.15);
      const throttle = clamp(telemetry.throttle || 0, 0, 1);
      const exhaustHealth = telemetry.exhaustHealth !== undefined ? telemetry.exhaustHealth : 1.0;
      const seized = Boolean(telemetry.engineSeized);

      const prof = this._getProfile();

      const baseFreq = prof.baseFreq + rpmNorm * prof.freqSpan;
      this.engOsc1.frequency.setTargetAtTime(baseFreq, t, 0.03);
      this.engOscSub.frequency.setTargetAtTime(baseFreq * prof.subMult, t, 0.03);
      this.engOscOver.frequency.setTargetAtTime(baseFreq * prof.overMult, t, 0.03);

      const raspyBoost = (1.0 - exhaustHealth) * 900;
      const cutoff = prof.cutoffBase + rpmNorm * prof.cutoffSpan + throttle * 1050 + raspyBoost;
      this.engFilter.frequency.setTargetAtTime(cutoff, t, 0.04);

      // A45 / P88: 3D pan + distance attenuation relative to listener when on foot + indoor blend
      const isOnFoot = Boolean(telemetry.onFoot);
      const isIndoor = Boolean(telemetry.indoor);
      let distToCar = Math.max(0, telemetry.listenerDist || 0);
      let engPan = 0;
      if (isOnFoot) {
        if (telemetry.carPos && typeof telemetry.carPos.x === 'number') {
          const sp = this._spatialFromWorld(telemetry.carPos.x, telemetry.carPos.y || 0, telemetry.carPos.z);
          distToCar = sp.dist;
          engPan = sp.pan;
        } else if (typeof telemetry.carX === 'number' && typeof telemetry.carZ === 'number') {
          const sp = this._spatialFromWorld(telemetry.carX, telemetry.carY || 0, telemetry.carZ);
          distToCar = sp.dist;
          engPan = sp.pan;
        } else if (typeof telemetry.listenerPan === 'number') {
          engPan = clamp(telemetry.listenerPan, -1, 1);
        }
      }
      this._engPan = engPan;
      if (this.engPanner) {
        this.engPanner.pan.setTargetAtTime(isOnFoot ? engPan : 0, t, 0.04);
      }
      const spatialAtten = isOnFoot ? (1.0 / (1.0 + distToCar * 0.14)) : 1.0;
      this.spatialAtten = spatialAtten;
      if (typeof telemetry.indoorBlend === 'number') {
        this.setIndoorBlend(telemetry.indoorBlend, telemetry.roomType || this.indoorRoomType);
      } else if (!this._blendManaged && isIndoor !== this.indoorState) {
        this.setIndoor(isIndoor, telemetry.roomType);
      }

      const engVol = seized ? 0.0001 : (0.08 + throttle * 0.11 + rpmNorm * 0.07 + (1.0 - exhaustHealth) * 0.05) * spatialAtten;
      this.engGain.gain.setTargetAtTime(Math.max(0.0001, engVol), t, 0.04);

      const exFreq = prof.exFreqBase + rpmNorm * prof.exFreqSpan + (1.0 - exhaustHealth) * 180;
      this.exFilter.frequency.setTargetAtTime(exFreq, t, 0.04);
      const exVol = seized ? 0.0001 : (0.025 + throttle * 0.055 + (1.0 - exhaustHealth) * 0.12 + prof.clatter * 0.04) * spatialAtten;
      this.exGain.gain.setTargetAtTime(Math.max(0.0001, exVol), t, 0.04);

      if (this.turboOsc && this.turboGain) {
        if (prof.turbo && !seized) {
          const boost = clamp((rpmNorm - 0.28) * (0.45 + throttle * 0.75), 0, 1);
          const tFreq = (920 + boost * 2550) * prof.turboPitch;
          this.turboOsc.frequency.setTargetAtTime(tFreq, t, 0.06);
          this.turboGain.gain.setTargetAtTime(0.0001 + boost * (this.profileKey === 'rally96' ? 0.048 : 0.028) * spatialAtten, t, 0.05);
          if (!isOnFoot && this.profileKey === 'rally96' && this.prevThrottle > 0.55 && throttle < 0.22 && this.prevRpmNorm > 0.48) {
            this._triggerBlowOffValve(this.prevRpmNorm);
          }
        } else {
          this.turboGain.gain.setTargetAtTime(0.0001, t, 0.05);
        }
      }

      if (this.clatterOsc && this.clatterGain) {
        if (prof.clatter > 0.01 && !seized) {
          this.clatterOsc.frequency.setTargetAtTime(14 + rpmNorm * 38, t, 0.04);
          this.clatterGain.gain.setTargetAtTime(Math.max(0.0001, prof.clatter * (0.055 + throttle * 0.05) * spatialAtten), t, 0.04);
        } else {
          this.clatterGain.gain.setTargetAtTime(0.0001, t, 0.04);
        }
      }
      this.prevThrottle = throttle;
      this.prevRpmNorm = rpmNorm;

      const slip = clamp(telemetry.tireSlip || 0, 0, 1);
      const speedKmh = telemetry.speedKmh || 0;
      const isDirt = telemetry.surface === 'dirt';
      if (isDirt) {
        this.tireFilter.frequency.setTargetAtTime(340 + clamp(speedKmh / 120, 0, 1) * 280, t, 0.05);
        this.tireFilter.Q.setTargetAtTime(2.2, t, 0.05);
        const dirtVol = Math.max(0.0001, ((speedKmh > 6 ? 0.035 + clamp(speedKmh / 140, 0, 1) * 0.07 : 0.0001) + slip * 0.09) * spatialAtten);
        this.tireGain.gain.setTargetAtTime(dirtVol, t, 0.05);
      } else {
        this.tireFilter.frequency.setTargetAtTime(980 + clamp(speedKmh / 140, 0, 1) * 480, t, 0.04);
        this.tireFilter.Q.setTargetAtTime(9.5, t, 0.04);
        const screechVol = Math.max(0.0001, (slip > 0.18 ? clamp((slip - 0.18) * 0.24, 0, 0.20) : 0.0001) * spatialAtten);
        this.tireGain.gain.setTargetAtTime(screechVol, t, 0.03);
      }

      const steamRate = clamp(telemetry.steamRate || 0, 0, 1);
      const steamVol = Math.max(0.0001, (steamRate > 0.01 ? 0.03 + steamRate * 0.16 : 0.0001) * spatialAtten);
      this.steamGain.gain.setTargetAtTime(steamVol, t, 0.08);

      const windFreq = 260 + clamp(speedKmh / 160, 0, 1) * 480;
      this.windFilter.frequency.setTargetAtTime(windFreq, t, 0.08);
      const windVol = isIndoor ? 0.0001 : (isOnFoot ? 0.006 : (0.012 + clamp(speedKmh / 180, 0, 1) * 0.055));
      this.windGain.gain.setTargetAtTime(windVol, t, 0.08);

      if (telemetry.suspensionImpulse && telemetry.suspensionImpulse > 1.8) {
        this.triggerSuspensionThud(telemetry.suspensionImpulse);
      }
    }

    triggerImpact(impulse, isCarToCar, pan, worldPos) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted || this.paused) return;
      const nowMs = performance.now();
      if (nowMs - this.lastImpactMs < 75) return;
      this.lastImpactMs = nowMs;

      let resolvedPan = typeof pan === 'number' ? pan : 0;
      let atten = 1.0;
      const posObj = (worldPos && typeof worldPos === 'object') ? worldPos : ((pan && typeof pan === 'object') ? pan : null);
      if (posObj && typeof posObj.x === 'number') {
        const sp = this._spatialFromWorld(posObj.x, posObj.y || 0, posObj.z || 0);
        resolvedPan = sp.pan;
        atten = sp.atten;
      }

      const t = this.ctx.currentTime;
      const intensity = clamp((impulse || 8000) / 36000, 0.12, 1.0);

      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filt = this.ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.value = isCarToCar ? 920 : 1240;
      filt.Q.value = 1.6;
      const gain = this.ctx.createGain();
      const dur = 0.09 + intensity * 0.14;
      this._rampAttack(gain.gain, 0.32 * intensity, t, 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      src.connect(filt);
      filt.connect(gain);
      this._connectSpatial(gain, resolvedPan, this.outdoorBus, atten);
      src.start(t);
      src.stop(t + dur + 0.02);

      const freqs = isCarToCar ? [168, 294, 512] : [192, 336, 585];
      for (let i = 0; i < freqs.length; i++) {
        const osc = this.ctx.createOscillator();
        osc.type = i === 0 ? 'triangle' : 'sawtooth';
        const f = freqs[i] * (0.94 + Math.random() * 0.12);
        osc.frequency.setValueAtTime(f, t);
        osc.frequency.exponentialRampToValueAtTime(f * 0.62, t + 0.16 + intensity * 0.12);

        const og = this.ctx.createGain();
        const peak = (i === 0 ? 0.24 : 0.12) * intensity;
        this._rampAttack(og.gain, peak, t, 0.005);
        og.gain.exponentialRampToValueAtTime(0.0001, t + 0.16 + intensity * 0.14);

        osc.connect(og);
        this._connectSpatial(og, resolvedPan, this.outdoorBus, atten);
        osc.start(t);
        osc.stop(t + 0.34);
      }
    }

    triggerSuspensionThud(strength) {
      if (!this.unlocked || !this.ctx || this.muted) return;
      const nowMs = performance.now();
      if (nowMs - this.lastSuspMs < 140) return;
      this.lastSuspMs = nowMs;

      const t = this.ctx.currentTime;
      const k = clamp((strength || 2.0) / 8.0, 0.15, 1.0);
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(98, t);
      osc.frequency.exponentialRampToValueAtTime(36, t + 0.095);

      const g = this.ctx.createGain();
      this._rampAttack(g.gain, 0.20 * k, t, 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.105);

      osc.connect(g);
      g.connect(this.outdoorBus);
      osc.start(t);
      osc.stop(t + 0.12);
    }

    _triggerBlowOffValve(rpmNorm) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now();
      if (nowMs - this.lastBovMs < 420) return;
      this.lastBovMs = nowMs;

      const t = this.ctx.currentTime;
      const strength = clamp(rpmNorm || 0.7, 0.35, 1.0);
      for (let i = 0; i < 3; i++) {
        const dt0 = i * 0.055;
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const filt = this.ctx.createBiquadFilter();
        filt.type = 'bandpass';
        filt.frequency.setValueAtTime(2800 - i * 320, t + dt0);
        filt.frequency.exponentialRampToValueAtTime(1350, t + dt0 + 0.05);
        filt.Q.value = 5.5;
        const g = this.ctx.createGain();
        const peak = (0.11 - i * 0.028) * strength;
        g.gain.setValueAtTime(0.0001, t + dt0);
        g.gain.linearRampToValueAtTime(peak, t + dt0 + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dt0 + 0.052);
        src.connect(filt);
        filt.connect(g);
        g.connect(this.outdoorBus);
        src.start(t + dt0);
        src.stop(t + dt0 + 0.06);
      }
    }

    playExplosion(intensity, pan) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now();
      if (nowMs - this.lastExplosionMs < 90) return;
      this.lastExplosionMs = nowMs;

      const t = this.ctx.currentTime;
      const k = clamp(intensity !== undefined ? intensity : 1.0, 0.25, 1.5);

      const sub = this.ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(96, t);
      sub.frequency.exponentialRampToValueAtTime(22, t + 0.55);
      const subG = this.ctx.createGain();
      this._rampAttack(subG.gain, 0.42 * Math.min(k, 1.2), t, 0.005);
      subG.gain.exponentialRampToValueAtTime(0.0001, t + 0.58);
      sub.connect(subG);
      this._connectSpatial(subG, pan, this.outdoorBus);
      sub.start(t);
      sub.stop(t + 0.62);

      const roar = this.ctx.createBufferSource();
      roar.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(720, t);
      lp.frequency.exponentialRampToValueAtTime(130, t + 0.72);
      const roarG = this.ctx.createGain();
      roarG.gain.setValueAtTime(0.0001, t);
      roarG.gain.linearRampToValueAtTime(0.36 * Math.min(k, 1.2), t + 0.012);
      roarG.gain.exponentialRampToValueAtTime(0.0001, t + 0.78);
      roar.connect(lp);
      lp.connect(roarG);
      this._connectSpatial(roarG, pan, this.outdoorBus);
      roar.start(t);
      roar.stop(t + 0.82);

      const crack = this.ctx.createBufferSource();
      crack.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2150;
      bp.Q.value = 1.4;
      const cG = this.ctx.createGain();
      this._rampAttack(cG.gain, 0.24 * Math.min(k, 1.2), t, 0.005);
      cG.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      crack.connect(bp);
      bp.connect(cG);
      this._connectSpatial(cG, pan, this.outdoorBus);
      crack.start(t);
      crack.stop(t + 0.25);
    }

    playGadgetThud(intensity) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now();
      if (nowMs - this.lastGadgetMs < 85) return;
      this.lastGadgetMs = nowMs;

      const t = this.ctx.currentTime;
      const k = clamp(intensity !== undefined ? intensity : 0.85, 0.2, 1.4);

      const thud = this.ctx.createOscillator();
      thud.type = 'triangle';
      thud.frequency.setValueAtTime(138, t);
      thud.frequency.exponentialRampToValueAtTime(36, t + 0.19);
      const tg = this.ctx.createGain();
      this._rampAttack(tg.gain, 0.34 * Math.min(k, 1.2), t, 0.005);
      tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      thud.connect(tg);
      tg.connect(this.outdoorBus);
      thud.start(t);
      thud.stop(t + 0.24);

      const steelFreqs = [395, 675];
      for (let i = 0; i < steelFreqs.length; i++) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(steelFreqs[i], t);
        osc.frequency.exponentialRampToValueAtTime(steelFreqs[i] * 0.78, t + 0.26);
        const og = this.ctx.createGain();
        this._rampAttack(og.gain, (i === 0 ? 0.14 : 0.08) * Math.min(k, 1.2), t, 0.005);
        og.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
        osc.connect(og);
        og.connect(this.outdoorBus);
        osc.start(t);
        osc.stop(t + 0.30);
      }
    }

    playTirePop(intensity) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now();
      if (nowMs - this.lastTirePopMs < 90) return;
      this.lastTirePopMs = nowMs;

      const t = this.ctx.currentTime;
      const k = clamp(intensity !== undefined ? intensity : 0.9, 0.25, 1.3);

      const thump = this.ctx.createOscillator();
      thump.type = 'triangle';
      thump.frequency.setValueAtTime(165, t);
      thump.frequency.exponentialRampToValueAtTime(38, t + 0.105);
      const tg = this.ctx.createGain();
      this._rampAttack(tg.gain, 0.32 * k, t, 0.005);
      tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      thump.connect(tg);
      tg.connect(this.outdoorBus);
      thump.start(t);
      thump.stop(t + 0.13);

      const hiss = this.ctx.createBufferSource();
      hiss.buffer = this.noiseBuffer;
      const filt = this.ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.setValueAtTime(1850, t);
      filt.frequency.exponentialRampToValueAtTime(1150, t + 0.22);
      filt.Q.value = 1.8;
      const hg = this.ctx.createGain();
      hg.gain.setValueAtTime(0.0001, t);
      hg.gain.linearRampToValueAtTime(0.24 * k, t + 0.008);
      hg.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      hiss.connect(filt);
      filt.connect(hg);
      hg.connect(this.outdoorBus);
      hiss.start(t);
      hiss.stop(t + 0.25);
    }

    playDriveshaftSnap() {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now();
      if (nowMs - this.lastSnapMs < 110) return;
      this.lastSnapMs = nowMs;

      const t = this.ctx.currentTime;

      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(420, t);
      osc.frequency.exponentialRampToValueAtTime(95, t + 0.11);
      const og = this.ctx.createGain();
      this._rampAttack(og.gain, 0.32, t, 0.005);
      og.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      osc.connect(og);
      og.connect(this.outdoorBus);
      osc.start(t);
      osc.stop(t + 0.15);

      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1380, t);
      bp.Q.value = 3.2;
      const ng = this.ctx.createGain();
      this._rampAttack(ng.gain, 0.26, t, 0.005);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.outdoorBus);
      src.start(t);
      src.stop(t + 0.14);
    }

    _ensureRealismLoops() {
      if (this._realismInit || !this.unlocked || !this.ctx || !this.noiseBuffer) return;
      this._realismInit = true;
      const ctx = this.ctx;

      // Layer A: Metallic scraping / bare-rim grinding -> outdoorBus
      const scrapeNoise = this._makeNoiseLoop();
      this.scrapeFilter = ctx.createBiquadFilter();
      this.scrapeFilter.type = 'bandpass';
      this.scrapeFilter.frequency.value = 2100;
      this.scrapeFilter.Q.value = 4.2;

      this.scrapeLfo = this._trackSource(ctx.createOscillator());
      this.scrapeLfo.type = 'sawtooth';
      this.scrapeLfo.frequency.value = 34;
      const scrapeLfoGain = ctx.createGain();
      scrapeLfoGain.gain.value = 480;
      this.scrapeLfo.connect(scrapeLfoGain);
      scrapeLfoGain.connect(this.scrapeFilter.frequency);
      this.scrapeLfo.start();

      this.scrapeGain = ctx.createGain();
      this.scrapeGain.gain.value = 0.0001;
      scrapeNoise.connect(this.scrapeFilter);
      this.scrapeFilter.connect(this.scrapeGain);
      this.scrapeGain.connect(this.outdoorBus);

      // Layer B: Crackling engine fire -> firePanner -> outdoorBus
      if (typeof ctx.createStereoPanner === 'function') {
        this.firePanner = ctx.createStereoPanner();
        this.firePanner.pan.value = 0;
        this.firePanner.connect(this.outdoorBus);
      }
      const fireOut = this.firePanner || this.outdoorBus;
      const fireNoise1 = this._makeNoiseLoop();
      this.fireRumbleFilter = ctx.createBiquadFilter();
      this.fireRumbleFilter.type = 'bandpass';
      this.fireRumbleFilter.frequency.value = 280;
      this.fireRumbleFilter.Q.value = 1.6;
      this.fireRumbleGain = ctx.createGain();
      this.fireRumbleGain.gain.value = 0.0001;
      fireNoise1.connect(this.fireRumbleFilter);
      this.fireRumbleFilter.connect(this.fireRumbleGain);
      this.fireRumbleGain.connect(fireOut);

      const fireNoise2 = this._makeNoiseLoop();
      this.fireCrackleFilter = ctx.createBiquadFilter();
      this.fireCrackleFilter.type = 'bandpass';
      this.fireCrackleFilter.frequency.value = 2200;
      this.fireCrackleFilter.Q.value = 2.4;
      this.fireCrackleGain = ctx.createGain();
      this.fireCrackleGain.gain.value = 0.0001;
      fireNoise2.connect(this.fireCrackleFilter);
      this.fireCrackleFilter.connect(this.fireCrackleGain);
      this.fireCrackleGain.connect(fireOut);

      // Layer C: Pressurized NOS (Nitro) jet hiss -> outdoorBus
      const nosNoise = this._makeNoiseLoop();
      this.nosFilter = ctx.createBiquadFilter();
      this.nosFilter.type = 'bandpass';
      this.nosFilter.frequency.value = 2600;
      this.nosFilter.Q.value = 1.4;
      this.nosGain = ctx.createGain();
      this.nosGain.gain.value = 0.0001;
      nosNoise.connect(this.nosFilter);
      this.nosFilter.connect(this.nosGain);
      this.nosGain.connect(this.outdoorBus);
    }

    playBackfire() {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const t = this.ctx.currentTime;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(620, t);
      bp.frequency.exponentialRampToValueAtTime(140, t + 0.14);
      bp.Q.value = 1.8;
      const g = this.ctx.createGain();
      this._rampAttack(g.gain, 0.32, t, 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.outdoorBus);
      src.start(t);
      src.stop(t + 0.18);

      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(135, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.11);
      const og = this.ctx.createGain();
      this._rampAttack(og.gain, 0.28, t, 0.005);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      osc.connect(og);
      og.connect(this.outdoorBus);
      osc.start(t);
      osc.stop(t + 0.13);
    }

    updateRealismLoops(params) {
      if (!this.unlocked || !this.ctx) return;
      const p = params || {};
      const scrape = clamp(p.scrapeIntensity || 0, 0, 1);
      const rimGrind = clamp(p.rimGrindIntensity || 0, 0, 1);
      const fire = clamp(p.fireIntensity || 0, 0, 1);
      const nos = p.nitroActive ? 1 : 0;
      const metalAmt = Math.max(scrape, rimGrind);

      if (metalAmt > 0.01 || fire > 0.01 || nos > 0) {
        this._ensureRealismLoops();
      }
      if (!this._realismInit) return;

      const t = this.ctx.currentTime;
      const atten = this.spatialAtten !== undefined ? this.spatialAtten : 1;
      const silent = this.muted || this.paused;
      if (silent || metalAmt <= 0.01) {
        this.scrapeGain.gain.setTargetAtTime(0.0001, t, 0.04);
      } else {
        const freq = 1650 + metalAmt * 1100;
        this.scrapeFilter.frequency.setTargetAtTime(freq, t, 0.04);
        this.scrapeLfo.frequency.setTargetAtTime(24 + metalAmt * 38, t, 0.05);
        this.scrapeGain.gain.setTargetAtTime(Math.max(0.0001, (0.02 + metalAmt * 0.16) * atten), t, 0.04);
      }

      if (silent || fire <= 0.01) {
        this.fireRumbleGain.gain.setTargetAtTime(0.0001, t, 0.06);
        this.fireCrackleGain.gain.setTargetAtTime(0.0001, t, 0.05);
      } else {
        let fireAtten = atten;
        let firePan = this._engPan || 0;
        if (p.firePos && typeof p.firePos.x === 'number') {
          const sp = this._spatialFromWorld(p.firePos.x, p.firePos.y || 0, p.firePos.z || 0);
          fireAtten = sp.atten;
          firePan = sp.pan;
        } else if (typeof p.firePan === 'number') {
          firePan = clamp(p.firePan, -1, 1);
        }
        if (this.firePanner) {
          this.firePanner.pan.setTargetAtTime(firePan, t, 0.05);
        }
        const pulse = 0.55 + 0.45 * Math.sin(t * 27.0) * Math.cos(t * 43.0);
        this.fireRumbleGain.gain.setTargetAtTime(Math.max(0.0001, (0.03 + fire * 0.14) * fireAtten), t, 0.06);
        this.fireCrackleGain.gain.setTargetAtTime(Math.max(0.0001, fire * 0.08 * pulse * fireAtten), t, 0.03);
      }

      if (this.nosGain) {
        if (silent || !nos) {
          this.nosGain.gain.setTargetAtTime(0.0001, t, 0.04);
        } else {
          this.nosFilter.frequency.setTargetAtTime(2400 + Math.sin(t * 18.0) * 280, t, 0.03);
          this.nosGain.gain.setTargetAtTime(Math.max(0.0001, 0.14 * atten), t, 0.03);
        }
      }
    }

    /**
     * A45: Spatialized & Doppler-shifted police/EMS siren routed through outdoorBus -> indoorLPF.
     * Backward-compatible with 2-arg calls setPoliceSiren(active, distance).
     */
    setPoliceSiren(active, distance, pan, relSpeed, worldPos) {
      if (this.paused) return;
      if (!this.unlocked || !this.ctx) return;
      const t = this.ctx.currentTime;
      if (!this.sirenOsc && active) {
        this.sirenOsc = this._trackSource(this.ctx.createOscillator());
        this.sirenOsc.type = 'sawtooth';
        const filt = this.ctx.createBiquadFilter();
        filt.type = 'bandpass';
        filt.frequency.value = 1150;
        filt.Q.value = 2.4;
        this.sirenGain = this.ctx.createGain();
        this.sirenGain.gain.value = 0.0001;
        this.sirenOsc.connect(filt);
        filt.connect(this.sirenGain);
        if (typeof this.ctx.createStereoPanner === 'function') {
          this.sirenPanner = this.ctx.createStereoPanner();
          this.sirenPanner.pan.value = 0;
          this.sirenGain.connect(this.sirenPanner);
          this.sirenPanner.connect(this.outdoorBus);
        } else {
          this.sirenGain.connect(this.outdoorBus);
        }
        this.sirenOsc.start();
      }
      if (!this.sirenOsc || !this.sirenGain) return;
      if (!active || this.muted) {
        this.sirenGain.gain.setTargetAtTime(0.0001, t, 0.06);
        return;
      }
      let distVal = distance !== undefined ? distance : 20;
      let panVal = pan;
      const posObj = (worldPos && typeof worldPos === 'object') ? worldPos : ((distance && typeof distance === 'object') ? distance : null);
      if (posObj && typeof posObj.x === 'number') {
        const w = this._spatialFromWorld(posObj.x, posObj.y || 0, posObj.z || 0);
        distVal = w.dist;
        panVal = w.pan;
      }
      const sp = this._computeSpatial(distVal, panVal, relSpeed);
      if (this.sirenPanner) {
        this.sirenPanner.pan.setTargetAtTime(sp.pan, t, 0.04);
      }
      const yelpMode = Math.floor(t / 4.2) % 2 === 1;
      const baseFreq = yelpMode
        ? 720 + Math.sin(t * 14.5) * 320
        : 640 + Math.sin(t * 2.6) * 340;
      this.sirenOsc.frequency.setTargetAtTime(baseFreq * sp.doppler, t, 0.025);
      this.sirenGain.gain.setTargetAtTime(0.085 * sp.atten, t, 0.05);
    }

    playBrickSmash(intensity) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now ? performance.now() : Date.now();
      if (nowMs - this.lastBrickMs < 75) return;
      this.lastBrickMs = nowMs;
      const t = this.ctx.currentTime;
      const amt = clamp(intensity || 0.7, 0.2, 1.0);
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(520 + amt * 340, t);
      bp.frequency.exponentialRampToValueAtTime(140, t + 0.24);
      bp.Q.value = 1.1;
      const g = this.ctx.createGain();
      this._rampAttack(g.gain, 0.28 * amt, t, 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.outdoorBus);
      src.start(t);
      src.stop(t + 0.28);
    }

    playTurboBov() {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const t = this.ctx.currentTime;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(3400, t);
      bp.frequency.exponentialRampToValueAtTime(1150, t + 0.22);
      bp.Q.value = 3.2;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.16, t + 0.025);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.outdoorBus);
      src.start(t);
      src.stop(t + 0.26);
    }

    playGlassShatter(intensity = 1.0) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      // B40: 90 ms cooldown + intensity-scaled gain
      const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      if (nowMs - this.lastGlassMs < 90) return;
      this.lastGlassMs = nowMs;
      const t = this.ctx.currentTime;
      const gainVal = Math.max(0.2, Math.min(1.2, Number.isFinite(intensity) ? intensity : 1.0)) * 0.26;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(2600, t);
      const g = this.ctx.createGain();
      this._rampAttack(g.gain, gainVal, t, 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
      src.connect(hp);
      hp.connect(g);
      g.connect(this.outdoorBus);
      src.start(t);
      src.stop(t + 0.36);
    }

    updateTornadoWind(intensity, panOrPos, dist) {
      if (this.paused) return;
      if (!this.unlocked || !this.ctx || !this.noiseBuffer) return;
      const t = this.ctx.currentTime;
      if (!this.tornadoSrc && intensity > 0.02) {
        this.tornadoSrc = this._makeNoiseLoop();
        this.tornadoFilt = this.ctx.createBiquadFilter();
        this.tornadoFilt.type = 'bandpass';
        this.tornadoFilt.frequency.value = 260;
        this.tornadoFilt.Q.value = 1.6;
        this.tornadoGain = this.ctx.createGain();
        this.tornadoGain.gain.value = 0.0001;
        this.tornadoSrc.connect(this.tornadoFilt);
        this.tornadoFilt.connect(this.tornadoGain);
        if (typeof this.ctx.createStereoPanner === 'function') {
          this.tornadoPanner = this.ctx.createStereoPanner();
          this.tornadoPanner.pan.value = 0;
          this.tornadoGain.connect(this.tornadoPanner);
          this.tornadoPanner.connect(this.outdoorBus);
        } else {
          this.tornadoGain.connect(this.outdoorBus);
        }
      }
      if (!this.tornadoGain) return;
      if (this.muted || intensity <= 0.01) {
        this.tornadoGain.gain.setTargetAtTime(0.0001, t, 0.12);
      } else {
        let amt = clamp(intensity, 0, 1);
        let tPan = 0;
        if (panOrPos && typeof panOrPos === 'object' && typeof panOrPos.x === 'number') {
          const sp = this._spatialFromWorld(panOrPos.x, panOrPos.y || 0, panOrPos.z || 0, 220);
          tPan = sp.pan;
          amt *= sp.atten;
        } else if (typeof panOrPos === 'number') {
          tPan = clamp(panOrPos, -1, 1);
          if (typeof dist === 'number') {
            amt *= this._computeSpatial(dist, tPan, 0).atten;
          }
        }
        if (this.tornadoPanner) {
          this.tornadoPanner.pan.setTargetAtTime(tPan, t, 0.06);
        }
        this.tornadoFilt.frequency.setTargetAtTime(180 + amt * 420 + Math.sin(t * 3.1) * 45, t, 0.08);
        this.tornadoGain.gain.setTargetAtTime(0.18 * amt, t, 0.10);
      }
    }

    playWaterSplash(intensity) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now ? performance.now() : Date.now();
      if (nowMs - this.lastSplashMs < 130) return;
      this.lastSplashMs = nowMs;
      const t = this.ctx.currentTime;
      const amt = clamp(intensity || 0.6, 0.15, 1.0);
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'bandpass';
      lp.frequency.setValueAtTime(1450, t);
      lp.frequency.exponentialRampToValueAtTime(380, t + 0.32);
      lp.Q.value = 0.85;
      const g = this.ctx.createGain();
      this._rampAttack(g.gain, 0.24 * amt, t, 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
      src.connect(lp);
      lp.connect(g);
      g.connect(this.outdoorBus);
      src.start(t);
      src.stop(t + 0.36);
    }

    playHorn(style) {
      if (!this.unlocked || !this.ctx || this.muted) return;
      const nowMs = performance.now ? performance.now() : Date.now();
      if (nowMs - this.lastHornMs < 220) return;
      this.lastHornMs = nowMs;
      const t = this.ctx.currentTime;
      const isHeavy = style === 'truck';
      const f1 = isHeavy ? 185 : 400;
      const f2 = isHeavy ? 233 : 500;
      const dur = isHeavy ? 0.52 : 0.36;

      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc2.type = isHeavy ? 'sawtooth' : 'square';
      osc1.frequency.setValueAtTime(f1, t);
      osc2.frequency.setValueAtTime(f2, t);

      const filt = this.ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.setValueAtTime(isHeavy ? 680 : 1280, t);
      filt.Q.setValueAtTime(1.4, t);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(isHeavy ? 0.24 : 0.19, t + 0.025);
      g.gain.setValueAtTime(isHeavy ? 0.22 : 0.17, t + dur - 0.07);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      osc1.connect(filt);
      osc2.connect(filt);
      filt.connect(g);
      g.connect(this.outdoorBus);

      osc1.start(t);
      osc2.start(t);
      osc1.stop(t + dur + 0.02);
      osc2.stop(t + dur + 0.02);
    }

    /**
     * A45: Spatialized NPC traffic horn routed through outdoorBus -> indoorLPF.
     * @param {number} dist Distance from listener in metres
     * @param {number} [pan] Stereo pan [-1, 1]
     * @param {number} [pitch] Pitch scale (default 1.0; or direct Hz if > 100)
     */
    playTrafficHorn(dist, pan, pitch) {
      if (!this.unlocked || !this.ctx || this.muted) return;
      const nowMs = performance.now ? performance.now() : Date.now();
      if (nowMs - this.lastTrafficHornMs < 180) return;
      this.lastTrafficHornMs = nowMs;

      const sp = this._computeSpatial(dist !== undefined ? dist : 16, pan, 0);
      if (sp.atten <= 0.05) return;

      const t = this.ctx.currentTime;
      const baseHz = (pitch && pitch > 100)
        ? clamp(pitch, 160, 620)
        : 410 * clamp(pitch || (0.86 + Math.random() * 0.28), 0.55, 1.45);
      const dur = 0.22 + Math.random() * 0.14;

      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc2.type = 'square';
      osc1.frequency.setValueAtTime(baseHz, t);
      osc2.frequency.setValueAtTime(baseHz * 1.25, t);

      const filt = this.ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.setValueAtTime(baseHz * 2.6, t);
      filt.Q.value = 1.5;

      const g = this.ctx.createGain();
      const peak = 0.17 * sp.atten;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.02);
      g.gain.setValueAtTime(peak * 0.9, t + dur - 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      osc1.connect(filt);
      osc2.connect(filt);
      filt.connect(g);
      this._connectSpatial(g, sp.pan, this.outdoorBus);

      osc1.start(t);
      osc2.start(t);
      osc1.stop(t + dur + 0.02);
      osc2.stop(t + dur + 0.02);
    }

    /**
     * A45: Interior jukebox procedural lo-fi track sequencer (routed cleanly to compressor,
     * unaffected by outdoor indoorLPF muffling).
     * @param {number} idx Track index (0..2)
     * @param {boolean} [active=true] Start or stop playback
     */
    _disconnectJukeboxNodes() {
      if (this._jukeboxGain) {
        try { this._jukeboxGain.disconnect(); } catch (_) {}
        this._jukeboxGain = null;
      }
      if (this._jukeboxLp) {
        try { this._jukeboxLp.disconnect(); } catch (_) {}
        this._jukeboxLp = null;
      }
      if (this._jukeboxPanner) {
        try { this._jukeboxPanner.disconnect(); } catch (_) {}
        this._jukeboxPanner = null;
      }
    }

    /**
     * G03: Per-frame 3D spatial attenuation, stereo panning, and indoor/outdoor LPF
     * for the active interior jukebox (zero per-frame allocations).
     * @param {{ x: number, y?: number, z: number } | null} jukeboxPos
     * @param {number} [indoorBlend=1.0]
     */
    updateJukeboxSpatial(jukeboxPos, indoorBlend = 1.0) {
      if (!this.unlocked || !this.ctx || !this._jukeboxGain || !this._jukeboxLp || this._jukeboxTrackIdx < 0) return;
      const pos = jukeboxPos || this._jukeboxPos;
      if (!pos || typeof pos.x !== 'number') return;

      const dx = pos.x - this._listener.x;
      const dy = (typeof pos.y === 'number' ? pos.y : this._listener.y) - this._listener.y;
      const dz = (pos.z || 0) - this._listener.z;
      const dist = Math.hypot(dx, dy, dz);

      const yaw = this._listener.yaw || 0;
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      const pan = dist > 0.05 ? clamp((dx * rightX + dz * rightZ) / dist, -1, 1) : 0;

      // Audible up to 26 m, loudest inside < 8 m, smooth quadratic rolloff beyond 8 m
      let distAtten = 0;
      if (dist <= 8.0) {
        distAtten = 1.0;
      } else if (dist < 26.0) {
        const u = (dist - 8.0) / 18.0;
        distAtten = (1.0 - u) * (1.0 - u);
      }

      // Smooth S-curve across indoorBlend: ~750 Hz muffled outdoors (< 0.5), ~4800 Hz crisp indoors (>= 0.5)
      const b = clamp(Number.isFinite(indoorBlend) ? indoorBlend : 1.0, 0, 1);
      const s = b * b * (3 - 2 * b);
      const s2 = s * s * (3 - 2 * s);
      const lpHz = 750 + (4800 - 750) * s2;
      const wallAtten = 0.45 + 0.55 * s2;

      const targetGain = this.muted ? 0.0001 : Math.max(0.0001, 0.11 * distAtten * wallAtten);
      const t = this.ctx.currentTime;
      this._jukeboxGain.gain.setTargetAtTime(targetGain, t, 0.05);
      this._jukeboxLp.frequency.setTargetAtTime(lpHz, t, 0.05);
      if (this._jukeboxPanner) {
        this._jukeboxPanner.pan.setTargetAtTime(pan, t, 0.04);
      }
    }

    playJukeboxTrack(idx, posOrActive, posArg) {
      let wantActive = true;
      let pos = null;
      if (typeof posOrActive === 'boolean') {
        wantActive = posOrActive;
        if (posArg && typeof posArg === 'object' && typeof posArg.x === 'number') pos = posArg;
      } else if (posOrActive && typeof posOrActive === 'object' && typeof posOrActive.x === 'number') {
        wantActive = true;
        pos = posOrActive;
      } else if (posOrActive === null || idx === null || (typeof idx === 'number' && idx < 0)) {
        wantActive = false;
      }

      if (wantActive && this.paused) return;
      if (!wantActive) {
        if (this._jukeboxTimer) {
          clearInterval(this._jukeboxTimer);
          this._jukeboxTimer = 0;
        }
        this._jukeboxTrackIdx = -1;
        this._jukeboxPos = null;
        if (this._jukeboxStopTimeout) {
          clearTimeout(this._jukeboxStopTimeout);
          this._jukeboxStopTimeout = 0;
        }
        if (this._jukeboxGain && this.ctx) {
          this._jukeboxGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.03);
          // C27: Delay node disconnect by 120ms after gain fade-out to avoid audio click
          this._jukeboxStopTimeout = setTimeout(() => {
            this._jukeboxStopTimeout = 0;
            this._disconnectJukeboxNodes();
          }, 120);
        } else {
          this._disconnectJukeboxNodes();
        }
        return;
      }

      if (pos) {
        if (!this._jukeboxPos) this._jukeboxPos = { x: 0, y: 0, z: 0 };
        this._jukeboxPos.x = pos.x || 0;
        this._jukeboxPos.y = typeof pos.y === 'number' ? pos.y : 0;
        this._jukeboxPos.z = pos.z || 0;
      }

      if (!this.unlocked || !this.ctx) return;
      const trackIdx = Math.abs(idx | 0) % JUKEBOX_TRACKS.length;
      if (this._jukeboxTimer && this._jukeboxTrackIdx === trackIdx) {
        if (this._jukeboxPos) this.updateJukeboxSpatial(this._jukeboxPos, this.indoorBlend);
        return;
      }

      if (this._jukeboxStopTimeout) {
        clearTimeout(this._jukeboxStopTimeout);
        this._jukeboxStopTimeout = 0;
      }
      if (this._jukeboxTimer) {
        clearInterval(this._jukeboxTimer);
        this._jukeboxTimer = 0;
      }

      // B40 / G03: Disconnect & clear previous jukebox nodes when switching tracks
      this._disconnectJukeboxNodes();

      this._jukeboxGain = this.ctx.createGain();
      this._jukeboxGain.gain.value = 0.09;
      const warmLp = this.ctx.createBiquadFilter();
      warmLp.type = 'lowpass';
      warmLp.frequency.value = this.indoorBlend >= 0.5 ? 4800 : 750;
      warmLp.Q.value = 0.8;
      this._jukeboxLp = warmLp;
      this._jukeboxGain.connect(warmLp);

      const dest = this.indoorBus || this.compressor;
      if (typeof this.ctx.createStereoPanner === 'function') {
        const panner = this.ctx.createStereoPanner();
        panner.pan.value = 0;
        this._jukeboxPanner = panner;
        warmLp.connect(panner);
        panner.connect(dest);
      } else {
        warmLp.connect(dest);
      }

      this._jukeboxTrackIdx = trackIdx;
      this._jukeboxStep = 0;
      const tr = JUKEBOX_TRACKS[trackIdx];

      const playStep = () => {
        if (!this.unlocked || !this.ctx || this.muted || this.paused || this._jukeboxTrackIdx !== trackIdx) return;
        const t = this.ctx.currentTime;
        const step = this._jukeboxStep % tr.bass.length;
        this._jukeboxStep++;
        const dur = (tr.stepMs / 1000) * 0.85;

        const bHz = tr.bass[step];
        if (bHz > 0) {
          const bo = this.ctx.createOscillator();
          bo.type = 'triangle';
          bo.frequency.setValueAtTime(bHz, t);
          const bg = this.ctx.createGain();
          bg.gain.setValueAtTime(0.0001, t);
          bg.gain.linearRampToValueAtTime(0.55, t + 0.015);
          bg.gain.exponentialRampToValueAtTime(0.001, t + dur);
          bo.connect(bg);
          bg.connect(this._jukeboxGain);
          bo.start(t);
          bo.stop(t + dur + 0.02);
        }

        const lHz = tr.lead[step];
        if (lHz > 0) {
          const lo = this.ctx.createOscillator();
          lo.type = tr.wave;
          lo.frequency.setValueAtTime(lHz, t);
          const lg = this.ctx.createGain();
          lg.gain.setValueAtTime(0.0001, t);
          lg.gain.linearRampToValueAtTime(0.28, t + 0.02);
          lg.gain.exponentialRampToValueAtTime(0.001, t + dur * 0.9);
          lo.connect(lg);
          lg.connect(this._jukeboxGain);
          lo.start(t);
          lo.stop(t + dur + 0.02);
        }
      };

      if (this._jukeboxPos) {
        this.updateJukeboxSpatial(this._jukeboxPos, this.indoorBlend);
      }
      playStep();
      this._jukeboxTimer = setInterval(playStep, tr.stepMs);
    }

    // PROP-91: Surface-aware procedural footsteps synced to on_foot stride phase
    playFootstep(surface, running) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now ? performance.now() : Date.now();
      const minGap = running ? 190 : 280;
      if (nowMs - this.lastFootstepMs < minGap) return;
      this.lastFootstepMs = nowMs;

      const t = this.ctx.currentTime;
      const surf = String(surface || 'asphalt').toLowerCase();
      const vel = running ? 1.25 : 0.82;
      const jitter = 0.9 + Math.random() * 0.2;
      const dest = this.indoorState ? (this.indoorBus || this.compressor) : this.outdoorBus;

      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filt = this.ctx.createBiquadFilter();
      let freq = 620, q = 1.6, dur = 0.065, gainPeak = 0.11 * vel, thumpFreq = 110;
      if (surf === 'grass' || surf === 'dirt' || surf === 'sand') {
        filt.type = 'bandpass';
        freq = surf === 'sand' ? 1400 : 880;
        q = 0.9; dur = 0.095; gainPeak = 0.095 * vel; thumpFreq = 75;
      } else if (surf === 'wood') {
        filt.type = 'bandpass';
        freq = 360; q = 2.6; dur = 0.075; gainPeak = 0.13 * vel; thumpFreq = 148;
      } else if (surf === 'carpet') {
        filt.type = 'lowpass';
        freq = 320; q = 0.8; dur = 0.08; gainPeak = 0.065 * vel; thumpFreq = 68;
      } else if (surf === 'tile' || surf === 'concrete') {
        filt.type = 'bandpass';
        freq = 1650; q = 2.8; dur = 0.05; gainPeak = 0.12 * vel; thumpFreq = 160;
      } else if (surf === 'water') {
        filt.type = 'bandpass';
        freq = 1200; q = 0.7; dur = 0.14; gainPeak = 0.14 * vel; thumpFreq = 90;
      } else {
        filt.type = 'bandpass';
        freq = 920; q = 1.8; dur = 0.058; gainPeak = 0.105 * vel; thumpFreq = 115;
      }
      filt.frequency.setValueAtTime(freq * jitter, t);
      filt.Q.value = q;

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gainPeak, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      src.connect(filt);
      filt.connect(g);
      g.connect(dest);
      src.start(t);
      src.stop(t + dur + 0.015);

      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(thumpFreq * jitter, t);
      osc.frequency.exponentialRampToValueAtTime(Math.max(36, thumpFreq * 0.48), t + 0.045);
      const og = this.ctx.createGain();
      this._rampAttack(og.gain, (surf === 'wood' ? 0.11 : 0.055) * vel, t, 0.005);
      og.gain.exponentialRampToValueAtTime(0.0001, t + 0.052);
      osc.connect(og);
      og.connect(dest);
      osc.start(t);
      osc.stop(t + 0.06);
    }

    // PROP-91 / Wave 4C: Procedural car, shop, house, enter, exit, locked & elevator door foley
    playDoorFoley(kind) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now ? performance.now() : Date.now();
      if (nowMs - this.lastDoorMs < 110) return;
      this.lastDoorMs = nowMs;

      const t = this.ctx.currentTime;
      const k = String(kind || 'car_close').toLowerCase();

      if (k === 'locked' || k === 'closed') {
        const clicks = [0, 0.065];
        for (let i = 0; i < clicks.length; i++) {
          const dt0 = clicks[i];
          const src = this.ctx.createBufferSource();
          src.buffer = this.noiseBuffer;
          const bp = this.ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(i === 0 ? 1850 : 1280, t + dt0);
          bp.Q.value = 5.0;
          const ng = this.ctx.createGain();
          ng.gain.setValueAtTime(0.0001, t + dt0);
          ng.gain.linearRampToValueAtTime(0.18, t + dt0 + 0.005);
          ng.gain.exponentialRampToValueAtTime(0.0001, t + dt0 + 0.048);
          src.connect(bp);
          bp.connect(ng);
          ng.connect(this.compressor);
          src.start(t + dt0);
          src.stop(t + dt0 + 0.055);
        }
        return;
      }

      if (k === 'elevator') {
        const ding = this.ctx.createOscillator();
        ding.type = 'sine';
        ding.frequency.setValueAtTime(1046.5, t + 0.01);
        const dg = this.ctx.createGain();
        dg.gain.setValueAtTime(0.0001, t + 0.01);
        dg.gain.linearRampToValueAtTime(0.11, t + 0.02);
        dg.gain.exponentialRampToValueAtTime(0.0001, t + 0.52);
        ding.connect(dg);
        dg.connect(this.compressor);
        ding.start(t + 0.01);
        ding.stop(t + 0.55);

        const slide = this.ctx.createBufferSource();
        slide.buffer = this.noiseBuffer;
        const sf = this.ctx.createBiquadFilter();
        sf.type = 'bandpass';
        sf.frequency.setValueAtTime(740, t + 0.05);
        sf.frequency.exponentialRampToValueAtTime(360, t + 0.28);
        sf.Q.value = 2.2;
        const sg = this.ctx.createGain();
        sg.gain.setValueAtTime(0.0001, t + 0.05);
        sg.gain.linearRampToValueAtTime(0.075, t + 0.09);
        sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.30);
        slide.connect(sf);
        sf.connect(sg);
        sg.connect(this.compressor);
        slide.start(t + 0.05);
        slide.stop(t + 0.32);
        return;
      }

      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      const latchFreq = (k === 'car_open' || k === 'enter') ? 1950 : (k === 'shop_door' ? 1100 : (k === 'exit' ? 860 : 420));
      bp.frequency.setValueAtTime(latchFreq, t);
      bp.Q.value = (k === 'car_open' || k === 'enter') ? 3.5 : 1.8;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime((k === 'car_close' || k === 'exit') ? 0.20 : 0.14, t + 0.008);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.compressor);
      src.start(t);
      src.stop(t + 0.14);

      if (k === 'car_close' || k === 'exit') {
        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(k === 'exit' ? 142 : 125, t + 0.015);
        osc.frequency.exponentialRampToValueAtTime(42, t + 0.12);
        const og = this.ctx.createGain();
        this._rampAttack(og.gain, k === 'exit' ? 0.18 : 0.24, t + 0.015, 0.005);
        og.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
        osc.connect(og);
        og.connect(this.compressor);
        osc.start(t + 0.015);
        osc.stop(t + 0.15);
      } else if (k === 'shop_door') {
        const chimeFreqs = [1318.5, 1760.0];
        for (let i = 0; i < chimeFreqs.length; i++) {
          const dt0 = 0.04 + i * 0.085;
          const bell = this.ctx.createOscillator();
          bell.type = 'sine';
          bell.frequency.setValueAtTime(chimeFreqs[i], t + dt0);
          const bg = this.ctx.createGain();
          bg.gain.setValueAtTime(0.0001, t + dt0);
          bg.gain.linearRampToValueAtTime(0.085, t + dt0 + 0.01);
          bg.gain.exponentialRampToValueAtTime(0.0001, t + dt0 + 0.42);
          bell.connect(bg);
          bg.connect(this.compressor);
          bell.start(t + dt0);
          bell.stop(t + dt0 + 0.45);
        }
      } else {
        const creak = this.ctx.createOscillator();
        creak.type = 'sawtooth';
        creak.frequency.setValueAtTime(240, t + 0.02);
        creak.frequency.linearRampToValueAtTime(340, t + 0.16);
        const cf = this.ctx.createBiquadFilter();
        cf.type = 'bandpass';
        cf.frequency.value = 620;
        cf.Q.value = 4.0;
        const cg = this.ctx.createGain();
        cg.gain.setValueAtTime(0.0001, t + 0.02);
        cg.gain.linearRampToValueAtTime(0.055, t + 0.06);
        cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.19);
        creak.connect(cf);
        cf.connect(cg);
        cg.connect(this.compressor);
        creak.start(t + 0.02);
        creak.stop(t + 0.21);
      }
    }

    // PROP-91: Dry damped body impact thud -> outdoorBus
    playBodyImpact(intensity) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now ? performance.now() : Date.now();
      if (nowMs - this.lastBodyHitMs < 95) return;
      this.lastBodyHitMs = nowMs;

      const t = this.ctx.currentTime;
      const amt = clamp(intensity || 0.5, 0.15, 1.0);

      const thud = this.ctx.createOscillator();
      thud.type = 'sine';
      thud.frequency.setValueAtTime(118, t);
      thud.frequency.exponentialRampToValueAtTime(42, t + 0.11);
      const tg = this.ctx.createGain();
      this._rampAttack(tg.gain, 0.24 * amt, t, 0.005);
      tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      thud.connect(tg);
      tg.connect(this.outdoorBus);
      thud.start(t);
      thud.stop(t + 0.15);

      const cloth = this.ctx.createBufferSource();
      cloth.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(380, t);
      const cg = this.ctx.createGain();
      this._rampAttack(cg.gain, 0.14 * amt, t, 0.005);
      cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
      cloth.connect(lp);
      lp.connect(cg);
      cg.connect(this.outdoorBus);
      cloth.start(t);
      cloth.stop(t + 0.11);
    }

    // PROP-91: Formant-synthesized NPC startle / hit vocal reaction -> outdoorBus
    playNpcReaction(kind, pitchScale, pan) {
      if (!this.unlocked || !this.ctx || this.muted) return;
      const nowMs = performance.now ? performance.now() : Date.now();
      if (nowMs - this.lastNpcVoiceMs < 240) return;
      this.lastNpcVoiceMs = nowMs;

      const t = this.ctx.currentTime;
      const isHit = kind === 'hit';
      const pScale = clamp(pitchScale || (0.85 + Math.random() * 0.45), 0.72, 1.45);
      const f0 = (isHit ? 195 : 230) * pScale;
      const dur = isHit ? 0.24 : 0.17;

      const glottal = this.ctx.createOscillator();
      glottal.type = 'sawtooth';
      glottal.frequency.setValueAtTime(f0, t);
      glottal.frequency.exponentialRampToValueAtTime(isHit ? f0 * 0.68 : f0 * 1.18, t + dur);

      const f1 = this.ctx.createBiquadFilter();
      f1.type = 'bandpass';
      f1.frequency.setValueAtTime((isHit ? 680 : 540) * Math.sqrt(pScale), t);
      f1.Q.value = 5.0;

      const f2 = this.ctx.createBiquadFilter();
      f2.type = 'bandpass';
      f2.frequency.setValueAtTime((isHit ? 1180 : 1780) * Math.sqrt(pScale), t);
      f2.Q.value = 6.5;

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(isHit ? 0.14 : 0.09, t + 0.02);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      glottal.connect(f1);
      glottal.connect(f2);
      f1.connect(env);
      f2.connect(env);
      this._connectSpatial(env, pan, this.outdoorBus);
      glottal.start(t);
      glottal.stop(t + dur + 0.02);
    }

    // Wave 4C: Procedural vocal bark / emergency radio alert / crisp UI cue synth
    playAlertCue(kind) {
      if (!this.unlocked || !this.ctx || this.muted) return;
      const nowMs = performance.now ? performance.now() : Date.now();
      if (nowMs - this.lastAlertMs < 140) return;
      this.lastAlertMs = nowMs;

      const t = this.ctx.currentTime;
      const k = String(kind || 'alert').toLowerCase();

      if (k === 'bark' || k === 'shout') {
        this.playNpcReaction('startle', 0.92 + Math.random() * 0.24);
        return;
      }

      if (k === 'ui_click') {
        const osc = this.ctx.createOscillator();
        osc.type = 'square';
        osc.frequency.setValueAtTime(980, t);
        osc.frequency.exponentialRampToValueAtTime(520, t + 0.032);
        const g = this.ctx.createGain();
        this._rampAttack(g.gain, 0.06, t, 0.005);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.036);
        osc.connect(g);
        g.connect(this.compressor);
        osc.start(t);
        osc.stop(t + 0.04);
        return;
      }

      const notes = (k === 'emergency' || k === '911') ? [880, 1174.66] : [659.25, 880];
      for (let i = 0; i < notes.length; i++) {
        const dt0 = i * 0.085;
        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(notes[i], t + dt0);
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = notes[i] * 1.1;
        bp.Q.value = 2.0;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t + dt0);
        g.gain.linearRampToValueAtTime(0.09, t + dt0 + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dt0 + 0.08);
        osc.connect(bp);
        bp.connect(g);
        g.connect(this.compressor);
        osc.start(t + dt0);
        osc.stop(t + dt0 + 0.09);
      }
    }

    // A45: Organic city/coastal/night/rain continuous ambience routed through unified outdoorBus
    _ensureAmbienceLoops() {
      if (this._ambInit || !this.unlocked || !this.ctx || !this.noiseBuffer) return;
      this._ambInit = true;
      const ctx = this.ctx;

      // 1a. Deep urban low-rumble bed
      const urbanSrc = this._makeNoiseLoop();
      this.ambUrbanFilter = ctx.createBiquadFilter();
      this.ambUrbanFilter.type = 'lowpass';
      this.ambUrbanFilter.frequency.value = 220;
      this.ambUrbanGain = ctx.createGain();
      this.ambUrbanGain.gain.value = 0.0001;
      urbanSrc.connect(this.ambUrbanFilter);
      this.ambUrbanFilter.connect(this.ambUrbanGain);
      this.ambUrbanGain.connect(this.outdoorBus);

      // 1b. Organic mid-band distant city air & traffic wash
      const urbanMidSrc = this._makeNoiseLoop();
      this.ambUrbanMidFilter = ctx.createBiquadFilter();
      this.ambUrbanMidFilter.type = 'bandpass';
      this.ambUrbanMidFilter.frequency.value = 480;
      this.ambUrbanMidFilter.Q.value = 0.9;
      this.ambUrbanMidGain = ctx.createGain();
      this.ambUrbanMidGain.gain.value = 0.0001;
      urbanMidSrc.connect(this.ambUrbanMidFilter);
      this.ambUrbanMidFilter.connect(this.ambUrbanMidGain);
      this.ambUrbanMidGain.connect(this.outdoorBus);

      // 2. Rain hiss layer
      const rainSrc = this._makeNoiseLoop();
      this.ambRainFilter = ctx.createBiquadFilter();
      this.ambRainFilter.type = 'bandpass';
      this.ambRainFilter.frequency.value = 1450;
      this.ambRainFilter.Q.value = 0.7;
      this.ambRainGain = ctx.createGain();
      this.ambRainGain.gain.value = 0.0001;
      rainSrc.connect(this.ambRainFilter);
      this.ambRainFilter.connect(this.ambRainGain);
      this.ambRainGain.connect(this.outdoorBus);

      // 3. Coastal surf swell
      const coastSrc = this._makeNoiseLoop();
      const coastFilt = ctx.createBiquadFilter();
      coastFilt.type = 'bandpass';
      coastFilt.frequency.value = 420;
      coastFilt.Q.value = 0.65;
      this.ambCoastGain = ctx.createGain();
      this.ambCoastGain.gain.value = 0.0001;
      coastSrc.connect(coastFilt);
      coastFilt.connect(this.ambCoastGain);
      this.ambCoastGain.connect(this.outdoorBus);

      // 4. A45: Soft filtered-noise night insect rustle (replaces harsh 4150 Hz synthetic sine beep)
      const nightSrc = this._makeNoiseLoop();
      this.ambNightFilter = ctx.createBiquadFilter();
      this.ambNightFilter.type = 'bandpass';
      this.ambNightFilter.frequency.value = 3150;
      this.ambNightFilter.Q.value = 9.0;
      this.ambNightGain = ctx.createGain();
      this.ambNightGain.gain.value = 0.0001;
      nightSrc.connect(this.ambNightFilter);
      this.ambNightFilter.connect(this.ambNightGain);
      this.ambNightGain.connect(this.outdoorBus);
    }

    updateCityAmbience(opts) {
      if (this.paused) return;
      if (!this.unlocked || !this.ctx || !opts) return;
      this._ensureAmbienceLoops();
      if (!this._ambInit) return;
      const t = this.ctx.currentTime;
      const indoor = Boolean(opts.indoor);
      const rain = clamp(opts.rainIntensity || 0, 0, 1);
      const night = clamp(opts.nightFactor || 0, 0, 1);
      const urban = clamp(opts.urbanFactor != null ? opts.urbanFactor : 0.6, 0, 1);
      const coastal = clamp(opts.coastalFactor || 0, 0, 1);
      const sheltered = Boolean(opts.sheltered);

      if (this.muted) {
        this.ambUrbanGain.gain.setTargetAtTime(0.0001, t, 0.1);
        this.ambUrbanMidGain.gain.setTargetAtTime(0.0001, t, 0.1);
        this.ambRainGain.gain.setTargetAtTime(0.0001, t, 0.1);
        this.ambCoastGain.gain.setTargetAtTime(0.0001, t, 0.1);
        this.ambNightGain.gain.setTargetAtTime(0.0001, t, 0.1);
        return;
      }

      if (typeof opts.indoorBlend === 'number') {
        this.setIndoorBlend(opts.indoorBlend, opts.roomType || this.indoorRoomType);
      } else if (opts.indoorBlend === undefined && !this._blendManaged && indoor !== this.indoorState) {
        this.setIndoor(indoor);
      }

      // Organic slow-breathing urban bed
      const breathe = 0.85 + 0.15 * Math.sin(t * 0.37);
      this.ambUrbanFilter.frequency.setTargetAtTime(indoor ? 160 : 240 + Math.sin(t * 0.23) * 35, t, 0.15);
      this.ambUrbanGain.gain.setTargetAtTime(0.0001 + urban * 0.026 * breathe * (1 - night * 0.35), t, 0.15);

      this.ambUrbanMidFilter.frequency.setTargetAtTime(440 + Math.sin(t * 0.41) * 90, t, 0.2);
      this.ambUrbanMidGain.gain.setTargetAtTime(0.0001 + urban * 0.012 * breathe * (1 - night * 0.45), t, 0.18);

      this.ambRainFilter.frequency.setTargetAtTime((indoor || sheltered) ? 520 : 1550, t, 0.12);
      this.ambRainGain.gain.setTargetAtTime(rain > 0.03 ? (rain * ((indoor || sheltered) ? 0.032 : 0.068)) : 0.0001, t, 0.12);

      const swell = 0.65 + 0.35 * Math.sin(t * 0.55);
      this.ambCoastGain.gain.setTargetAtTime(coastal > 0.05 && !indoor ? (0.032 * coastal * swell) : 0.0001, t, 0.18);

      // Gentle organic cricket cadence (filtered noise burst, never a piercing 4150 Hz sine tone)
      const phrase = Math.max(0, Math.sin(t * 1.35) - 0.35) / 0.65;
      const trill = 0.5 + 0.5 * Math.sin(t * 22.0);
      const nightVol = (!indoor && night > 0.5 && rain < 0.25)
        ? (0.0032 * (night - 0.5) * 2 * phrase * trill)
        : 0.0001;
      this.ambNightFilter.frequency.setTargetAtTime(3050 + Math.sin(t * 0.7) * 220, t, 0.12);
      this.ambNightGain.gain.setTargetAtTime(Math.max(0.0001, nightVol), t, 0.06);
    }

    /**
     * A45: Cleanly stop all continuous sources, intervals, and close the AudioContext.
     */
    dispose() {
      this.playJukeboxTrack(0, false);
      if (this._jukeboxStopTimeout) {
        clearTimeout(this._jukeboxStopTimeout);
        this._jukeboxStopTimeout = 0;
      }
      this._disconnectJukeboxNodes();

      for (let i = 0; i < this._trackedSources.length; i++) {
        const s = this._trackedSources[i];
        try { s.stop(); } catch (_) {}
        try { s.disconnect(); } catch (_) {}
      }
      this._trackedSources.length = 0;

      for (let i = 0; i < this._spatialPool.length; i++) {
        const slot = this._spatialPool[i];
        if (slot.gain) { try { slot.gain.disconnect(); } catch (_) {} }
        if (slot.panner) { try { slot.panner.disconnect(); } catch (_) {} }
      }
      this._spatialPool.length = 0;

      const nodes = [
        this.outdoorBus, this.indoorLPF, this.outdoorGain,
        this.indoorBus, this.indoorDryGain, this.indoorReverbSend,
        this.indoorReverbBus, this.indoorReverbReturn,
        this.engPanner, this.firePanner, this.tornadoPanner,
        this.compressor, this.master, this._jukeboxGain, this._jukeboxLp, this._jukeboxPanner, this.sirenPanner
      ];
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i]) {
          try { nodes[i].disconnect(); } catch (_) {}
        }
      }

      if (this.ctx) {
        try {
          if (typeof this.ctx.close === 'function' && this.ctx.state !== 'closed') {
            this.ctx.close().catch(function () {});
          }
        } catch (_) {}
      }

      this.ctx = null;
      this.compressor = null;
      this.master = null;
      this.outdoorBus = null;
      this.indoorLPF = null;
      this.indoorFilter = null;
      this.outdoorGain = null;
      this.indoorBus = null;
      this.indoorDryGain = null;
      this.indoorReverbSend = null;
      this.indoorReverbBus = null;
      this.indoorReverbReturn = null;
      this._irSmall = null;
      this._irLarge = null;
      this.engPanner = null;
      this.firePanner = null;
      this.tornadoPanner = null;
      this.noiseBuffer = null;
      this.sirenOsc = null;
      this.sirenGain = null;
      this.sirenPanner = null;
      this.tornadoSrc = null;
      this.tornadoFilt = null;
      this.tornadoGain = null;
      this._jukeboxGain = null;
      this._jukeboxLp = null;
      this.unlocked = false;
      this._realismInit = false;
      this._ambInit = false;
    }
  }

  AudioEngine.ENGINE_PROFILES = ENGINE_PROFILES;

  return AudioEngine;
});

export default registry.AudioEngine;
