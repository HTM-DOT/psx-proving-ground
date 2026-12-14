import { registry } from '../registry.js';
import { clamp } from '../shared/math.js';

/**
 * Procedural Web Audio Synthesizer for PSX Proving Ground
 * Safe lazy AudioContext unlock, master DynamicsCompressorNode limiter,
 * multi-layer RPM/exhaust engine synth, surface-aware tire screech/gravel,
 * metallic crash impact resonators, suspension bottom-out thuds, coolant steam hiss,
 * and subtle speed-linked wind ambience.
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.AudioEngine = api;
  }
})(registry, function () {
  'use strict';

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

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.compressor = null;
      this.master = null;
      this.noiseBuffer = null;
      this.unlocked = false;
      this.muted = false;
      this.lastImpactMs = 0;
      this.lastSuspMs = 0;
      this.lastBovMs = 0;
      this.lastExplosionMs = 0;
      this.lastGadgetMs = 0;

      // Active vehicle engine audio profile & BOV lift tracker
      this.profileKey = 'sedan90';
      this.prevThrottle = 0;
      this.prevRpmNorm = 0;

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
      this.sirenOsc = null;
      this.sirenGain = null;
      this.lastBrickMs = 0;
      this.lastSplashMs = 0;
      this.lastHornMs = 0;
      this.lastFootstepMs = 0;
      this.lastDoorMs = 0;
      this.lastBodyHitMs = 0;
      this.lastNpcVoiceMs = 0;
      this.lastAlertMs = 0;
      this.indoorFilter = null;
      this.outdoorGain = null;
      this.ambIndoorFilter = null;
      this._ambInit = false;
      this.ambUrbanGain = null;
      this.ambUrbanFilter = null;
      this.ambRainGain = null;
      this.ambRainFilter = null;
      this.ambCoastGain = null;
      this.ambNightGain = null;
      this.ambNightOsc = null;
      this.indoorState = false;
      this.spatialAtten = 1.0;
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
      this.master.gain.value = this.muted ? 0.0001 : 0.72;
      this.compressor.connect(this.master);
      this.master.connect(this.ctx.destination);

      // PROP-90: Outdoor/vehicle bus with indoor low-pass muffling (420 Hz, 0.15 gain indoors)
      this.indoorFilter = this.ctx.createBiquadFilter();
      this.indoorFilter.type = 'lowpass';
      this.indoorFilter.frequency.value = 18000;
      this.indoorFilter.Q.value = 0.7;
      this.outdoorGain = this.ctx.createGain();
      this.outdoorGain.gain.value = 1.0;
      this.indoorFilter.connect(this.outdoorGain);
      this.outdoorGain.connect(this.compressor);

      this._createNoiseBuffer();
      this._initContinuousLayers();
      this.unlocked = true;

      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(function () {});
      }
    }

    _createNoiseBuffer() {
      const sr = this.ctx.sampleRate || 44100;
      const len = sr * 2;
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
      src.start();
      return src;
    }

    _initContinuousLayers() {
      const ctx = this.ctx;

      // 1. Engine oscillators -> resonant lowpass -> gain
      this.engFilter = ctx.createBiquadFilter();
      this.engFilter.type = 'lowpass';
      this.engFilter.frequency.value = 280;
      this.engFilter.Q.value = 3.2;

      this.engGain = ctx.createGain();
      this.engGain.gain.value = 0.0001;

      this.engOsc1 = ctx.createOscillator();
      this.engOsc1.type = 'sawtooth';
      this.engOsc1.frequency.value = 46;

      this.engOscSub = ctx.createOscillator();
      this.engOscSub.type = 'triangle';
      this.engOscSub.frequency.value = 23;

      this.engOscOver = ctx.createOscillator();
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

      this.engFilter.connect(this.engGain);
      this.engGain.connect(this.indoorFilter);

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
      this.exGain.connect(this.indoorFilter);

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
      this.tireGain.connect(this.indoorFilter);

      // 4. Coolant boil steam hiss layer
      const steamNoise = this._makeNoiseLoop();
      this.steamFilter = ctx.createBiquadFilter();
      this.steamFilter.type = 'highpass';
      this.steamFilter.frequency.value = 2350;
      this.steamGain = ctx.createGain();
      this.steamGain.gain.value = 0.0001;
      steamNoise.connect(this.steamFilter);
      this.steamFilter.connect(this.steamGain);
      this.steamGain.connect(this.indoorFilter);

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
      this.windGain.connect(this.indoorFilter);

      // 6. Turbocharger spool whistle layer (rally96 & diesel truckT65)
      this.turboOsc = ctx.createOscillator();
      this.turboOsc.type = 'sine';
      this.turboOsc.frequency.value = 1100;
      this.turboGain = ctx.createGain();
      this.turboGain.gain.value = 0.0001;
      this.turboOsc.connect(this.turboGain);
      this.turboGain.connect(this.indoorFilter);
      this.turboOsc.start();

      // 7. Diesel / heavy mechanical valve-train clatter pulse
      this.clatterOsc = ctx.createOscillator();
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
      this.clatterGain.connect(this.indoorFilter);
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
      if (this.unlocked && this.master && this.ctx) {
        const t = this.ctx.currentTime;
        this.master.gain.setTargetAtTime(this.muted ? 0.0001 : 0.72, t, 0.03);
      }
    }

    isMuted() {
      return this.muted;
    }

    update(telemetry) {
      if (!this.unlocked || !this.ctx || !telemetry) return;
      const t = this.ctx.currentTime;
      const rpm = telemetry.rpm || 0;
      const redline = telemetry.redlineRpm || 7000;
      const rpmNorm = clamp(rpm / redline, 0, 1.15);
      const throttle = clamp(telemetry.throttle || 0, 0, 1);
      const exhaustHealth = telemetry.exhaustHealth !== undefined ? telemetry.exhaustHealth : 1.0;
      const seized = Boolean(telemetry.engineSeized);

      const prof = this._getProfile();

      // Engine harmonic voice tailored by active vehicle profile
      const baseFreq = prof.baseFreq + rpmNorm * prof.freqSpan;
      this.engOsc1.frequency.setTargetAtTime(baseFreq, t, 0.03);
      this.engOscSub.frequency.setTargetAtTime(baseFreq * prof.subMult, t, 0.03);
      this.engOscOver.frequency.setTargetAtTime(baseFreq * prof.overMult, t, 0.03);

      const raspyBoost = (1.0 - exhaustHealth) * 900;
      const cutoff = prof.cutoffBase + rpmNorm * prof.cutoffSpan + throttle * 1050 + raspyBoost;
      this.engFilter.frequency.setTargetAtTime(cutoff, t, 0.04);

      // PROP-90: 3D distance attenuation when on foot + indoor low-pass (420 Hz, 0.15 gain)
      const isOnFoot = Boolean(telemetry.onFoot);
      const isIndoor = Boolean(telemetry.indoor);
      const distToCar = Math.max(0, telemetry.listenerDist || 0);
      const spatialAtten = isOnFoot ? (1.0 / (1.0 + distToCar * 0.14)) : 1.0;
      this.indoorState = isIndoor;
      this.spatialAtten = spatialAtten;
      if (this.indoorFilter && this.outdoorGain) {
        this.indoorFilter.frequency.setTargetAtTime(isIndoor ? 420 : 18000, t, 0.08);
        this.outdoorGain.gain.setTargetAtTime(isIndoor ? 0.15 : 1.0, t, 0.08);
      }

      const engVol = seized ? 0.0001 : (0.08 + throttle * 0.11 + rpmNorm * 0.07 + (1.0 - exhaustHealth) * 0.05) * spatialAtten;
      this.engGain.gain.setTargetAtTime(Math.max(0.0001, engVol), t, 0.04);

      // Exhaust rumble noise (louder & raspier when exhaust damaged)
      const exFreq = prof.exFreqBase + rpmNorm * prof.exFreqSpan + (1.0 - exhaustHealth) * 180;
      this.exFilter.frequency.setTargetAtTime(exFreq, t, 0.04);
      const exVol = seized ? 0.0001 : (0.025 + throttle * 0.055 + (1.0 - exhaustHealth) * 0.12 + prof.clatter * 0.04) * spatialAtten;
      this.exGain.gain.setTargetAtTime(Math.max(0.0001, exVol), t, 0.04);

      // Turbo spool whistle & blow-off valve chirp on throttle lift (rally96 & truckT65/bus88)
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

      // Diesel / utility mechanical clatter layer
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

      // Tire screech / dirt gravel rumble
      const slip = clamp(telemetry.tireSlip || 0, 0, 1);
      const speedKmh = telemetry.speedKmh || 0;
      const isDirt = telemetry.surface === 'dirt';
      if (isDirt) {
        this.tireFilter.frequency.setTargetAtTime(340 + clamp(speedKmh / 120, 0, 1) * 280, t, 0.05);
        this.tireFilter.Q.setTargetAtTime(2.2, t, 0.05);
        const dirtVol = (speedKmh > 6 ? 0.035 + clamp(speedKmh / 140, 0, 1) * 0.07 : 0.0001) + slip * 0.09;
        this.tireGain.gain.setTargetAtTime(dirtVol, t, 0.05);
      } else {
        this.tireFilter.frequency.setTargetAtTime(980 + clamp(speedKmh / 140, 0, 1) * 480, t, 0.04);
        this.tireFilter.Q.setTargetAtTime(9.5, t, 0.04);
        const screechVol = slip > 0.18 ? clamp((slip - 0.18) * 0.24, 0, 0.20) : 0.0001;
        this.tireGain.gain.setTargetAtTime(screechVol, t, 0.03);
      }

      // Coolant steam hiss (>105°C)
      const steamRate = clamp(telemetry.steamRate || 0, 0, 1);
      this.steamGain.gain.setTargetAtTime(steamRate > 0.01 ? 0.03 + steamRate * 0.16 : 0.0001, t, 0.08);

      // Subtle cabin/arena wind bed (attenuated when on foot or indoors)
      const windFreq = 260 + clamp(speedKmh / 160, 0, 1) * 480;
      this.windFilter.frequency.setTargetAtTime(windFreq, t, 0.08);
      const windVol = isIndoor ? 0.0001 : (isOnFoot ? 0.006 : (0.012 + clamp(speedKmh / 180, 0, 1) * 0.055));
      this.windGain.gain.setTargetAtTime(windVol, t, 0.08);

      // Suspension bottom-out / creak trigger
      if (telemetry.suspensionImpulse && telemetry.suspensionImpulse > 1.8) {
        this.triggerSuspensionThud(telemetry.suspensionImpulse);
      }
    }

    triggerImpact(impulse, isCarToCar) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now();
      if (nowMs - this.lastImpactMs < 75) return;
      this.lastImpactMs = nowMs;

      const t = this.ctx.currentTime;
      const intensity = clamp((impulse || 8000) / 36000, 0.12, 1.0);

      // 1. Metallic crunch noise burst
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filt = this.ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.value = isCarToCar ? 920 : 1240;
      filt.Q.value = 1.6;
      const gain = this.ctx.createGain();
      const dur = 0.09 + intensity * 0.14;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.32 * intensity, t + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      src.connect(filt);
      filt.connect(gain);
      gain.connect(this.compressor);
      src.start(t);
      src.stop(t + dur + 0.02);

      // 2. Three damped inharmonic sheet-metal resonator oscillators
      const freqs = isCarToCar ? [168, 294, 512] : [192, 336, 585];
      for (let i = 0; i < freqs.length; i++) {
        const osc = this.ctx.createOscillator();
        osc.type = i === 0 ? 'triangle' : 'sawtooth';
        const f = freqs[i] * (0.94 + Math.random() * 0.12);
        osc.frequency.setValueAtTime(f, t);
        osc.frequency.exponentialRampToValueAtTime(f * 0.62, t + 0.16 + intensity * 0.12);

        const og = this.ctx.createGain();
        const peak = (i === 0 ? 0.24 : 0.12) * intensity;
        og.gain.setValueAtTime(peak, t);
        og.gain.exponentialRampToValueAtTime(0.0001, t + 0.16 + intensity * 0.14);

        osc.connect(og);
        og.connect(this.compressor);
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
      g.gain.setValueAtTime(0.20 * k, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.105);

      osc.connect(g);
      g.connect(this.compressor);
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
      // 3-pulse rally turbo flutter chirp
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
        g.connect(this.compressor);
        src.start(t + dt0);
        src.stop(t + dt0 + 0.06);
      }
    }

    playExplosion(intensity) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now();
      if (nowMs - this.lastExplosionMs < 90) return;
      this.lastExplosionMs = nowMs;

      const t = this.ctx.currentTime;
      const k = clamp(intensity !== undefined ? intensity : 1.0, 0.25, 1.5);

      // 1. Sub-bass shockwave boom
      const sub = this.ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(96, t);
      sub.frequency.exponentialRampToValueAtTime(22, t + 0.55);
      const subG = this.ctx.createGain();
      subG.gain.setValueAtTime(0.42 * Math.min(k, 1.2), t);
      subG.gain.exponentialRampToValueAtTime(0.0001, t + 0.58);
      sub.connect(subG);
      subG.connect(this.compressor);
      sub.start(t);
      sub.stop(t + 0.62);

      // 2. Low-passed explosion roar
      const roar = this.ctx.createBufferSource();
      roar.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(720, t);
      lp.frequency.exponentialRampToValueAtTime(130, t + 0.72);
      const roarG = this.ctx.createGain();
      roarG.gain.setValueAtTime(0.001, t);
      roarG.gain.linearRampToValueAtTime(0.36 * Math.min(k, 1.2), t + 0.012);
      roarG.gain.exponentialRampToValueAtTime(0.0001, t + 0.78);
      roar.connect(lp);
      lp.connect(roarG);
      roarG.connect(this.compressor);
      roar.start(t);
      roar.stop(t + 0.82);

      // 3. Sharp shrapnel crackle
      const crack = this.ctx.createBufferSource();
      crack.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2150;
      bp.Q.value = 1.4;
      const cG = this.ctx.createGain();
      cG.gain.setValueAtTime(0.24 * Math.min(k, 1.2), t);
      cG.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      crack.connect(bp);
      bp.connect(cG);
      cG.connect(this.compressor);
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

      // Heavy hydraulic/pendulum low thud
      const thud = this.ctx.createOscillator();
      thud.type = 'triangle';
      thud.frequency.setValueAtTime(138, t);
      thud.frequency.exponentialRampToValueAtTime(36, t + 0.19);
      const tg = this.ctx.createGain();
      tg.gain.setValueAtTime(0.34 * Math.min(k, 1.2), t);
      tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      thud.connect(tg);
      tg.connect(this.compressor);
      thud.start(t);
      thud.stop(t + 0.24);

      // Industrial steel ring harmonics
      const steelFreqs = [395, 675];
      for (let i = 0; i < steelFreqs.length; i++) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(steelFreqs[i], t);
        osc.frequency.exponentialRampToValueAtTime(steelFreqs[i] * 0.78, t + 0.26);
        const og = this.ctx.createGain();
        og.gain.setValueAtTime((i === 0 ? 0.14 : 0.08) * Math.min(k, 1.2), t);
        og.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
        osc.connect(og);
        og.connect(this.compressor);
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

      // 1. Sharp low-mid pneumatic blowout thump
      const thump = this.ctx.createOscillator();
      thump.type = 'triangle';
      thump.frequency.setValueAtTime(165, t);
      thump.frequency.exponentialRampToValueAtTime(38, t + 0.105);
      const tg = this.ctx.createGain();
      tg.gain.setValueAtTime(0.32 * k, t);
      tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      thump.connect(tg);
      tg.connect(this.compressor);
      thump.start(t);
      thump.stop(t + 0.13);

      // 2. Brief escaping pressurized air hiss (1800 Hz bandpass decaying over 0.22s)
      const hiss = this.ctx.createBufferSource();
      hiss.buffer = this.noiseBuffer;
      const filt = this.ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.setValueAtTime(1850, t);
      filt.frequency.exponentialRampToValueAtTime(1150, t + 0.22);
      filt.Q.value = 1.8;
      const hg = this.ctx.createGain();
      hg.gain.setValueAtTime(0.001, t);
      hg.gain.linearRampToValueAtTime(0.24 * k, t + 0.008);
      hg.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      hiss.connect(filt);
      filt.connect(hg);
      hg.connect(this.compressor);
      hiss.start(t);
      hiss.stop(t + 0.25);
    }

    playDriveshaftSnap() {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const nowMs = performance.now();
      if (nowMs - this.lastSnapMs < 110) return;
      this.lastSnapMs = nowMs;

      const t = this.ctx.currentTime;

      // 1. Heavy metallic snap pitch drop (420 -> 95 Hz)
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(420, t);
      osc.frequency.exponentialRampToValueAtTime(95, t + 0.11);
      const og = this.ctx.createGain();
      og.gain.setValueAtTime(0.32, t);
      og.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      osc.connect(og);
      og.connect(this.compressor);
      osc.start(t);
      osc.stop(t + 0.15);

      // 2. Metallic bandpass shear crunch
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1380, t);
      bp.Q.value = 3.2;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.26, t);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.compressor);
      src.start(t);
      src.stop(t + 0.14);
    }

    _ensureRealismLoops() {
      if (this._realismInit || !this.unlocked || !this.ctx || !this.noiseBuffer) return;
      this._realismInit = true;
      const ctx = this.ctx;

      // Layer A: Metallic scraping / bare-rim grinding (1600-2800 Hz bandpass + gritty LFO)
      const scrapeNoise = this._makeNoiseLoop();
      this.scrapeFilter = ctx.createBiquadFilter();
      this.scrapeFilter.type = 'bandpass';
      this.scrapeFilter.frequency.value = 2100;
      this.scrapeFilter.Q.value = 4.2;

      this.scrapeLfo = ctx.createOscillator();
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
      this.scrapeGain.connect(this.compressor);

      // Layer B: Crackling engine fire (low-mid rumble 280 Hz + rapid crackle bandpass)
      const fireNoise1 = this._makeNoiseLoop();
      this.fireRumbleFilter = ctx.createBiquadFilter();
      this.fireRumbleFilter.type = 'bandpass';
      this.fireRumbleFilter.frequency.value = 280;
      this.fireRumbleFilter.Q.value = 1.6;
      this.fireRumbleGain = ctx.createGain();
      this.fireRumbleGain.gain.value = 0.0001;
      fireNoise1.connect(this.fireRumbleFilter);
      this.fireRumbleFilter.connect(this.fireRumbleGain);
      this.fireRumbleGain.connect(this.compressor);

      const fireNoise2 = this._makeNoiseLoop();
      this.fireCrackleFilter = ctx.createBiquadFilter();
      this.fireCrackleFilter.type = 'bandpass';
      this.fireCrackleFilter.frequency.value = 2200;
      this.fireCrackleFilter.Q.value = 2.4;
      this.fireCrackleGain = ctx.createGain();
      this.fireCrackleGain.gain.value = 0.0001;
      fireNoise2.connect(this.fireCrackleFilter);
      this.fireCrackleFilter.connect(this.fireCrackleGain);
      this.fireCrackleGain.connect(this.compressor);

      // Layer C: Pressurized NOS (Nitro) jet hiss + high whine
      const nosNoise = this._makeNoiseLoop();
      this.nosFilter = ctx.createBiquadFilter();
      this.nosFilter.type = 'bandpass';
      this.nosFilter.frequency.value = 2600;
      this.nosFilter.Q.value = 1.4;
      this.nosGain = ctx.createGain();
      this.nosGain.gain.value = 0.0001;
      nosNoise.connect(this.nosFilter);
      this.nosFilter.connect(this.nosGain);
      this.nosGain.connect(this.compressor);
    }

    playBackfire() {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const t = this.ctx.currentTime;
      // Sharp exhaust crack + low bass pop
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(620, t);
      bp.frequency.exponentialRampToValueAtTime(140, t + 0.14);
      bp.Q.value = 1.8;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.32, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.compressor);
      src.start(t);
      src.stop(t + 0.18);

      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(135, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.11);
      const og = this.ctx.createGain();
      og.gain.setValueAtTime(0.28, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      osc.connect(og);
      og.connect(this.compressor);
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
      if (this.muted || metalAmt <= 0.01) {
        this.scrapeGain.gain.setTargetAtTime(0.0001, t, 0.04);
      } else {
        const freq = 1650 + metalAmt * 1100;
        this.scrapeFilter.frequency.setTargetAtTime(freq, t, 0.04);
        this.scrapeLfo.frequency.setTargetAtTime(24 + metalAmt * 38, t, 0.05);
        this.scrapeGain.gain.setTargetAtTime(0.02 + metalAmt * 0.16, t, 0.04);
      }

      if (this.muted || fire <= 0.01) {
        this.fireRumbleGain.gain.setTargetAtTime(0.0001, t, 0.06);
        this.fireCrackleGain.gain.setTargetAtTime(0.0001, t, 0.05);
      } else {
        const pulse = 0.55 + 0.45 * Math.sin(t * 27.0) * Math.cos(t * 43.0);
        this.fireRumbleGain.gain.setTargetAtTime(0.03 + fire * 0.14, t, 0.06);
        this.fireCrackleGain.gain.setTargetAtTime(fire * 0.08 * pulse, t, 0.03);
      }

      if (this.nosGain) {
        if (this.muted || !nos) {
          this.nosGain.gain.setTargetAtTime(0.0001, t, 0.04);
        } else {
          this.nosFilter.frequency.setTargetAtTime(2400 + Math.sin(t * 18.0) * 280, t, 0.03);
          this.nosGain.gain.setTargetAtTime(0.14, t, 0.03);
        }
      }
    }

    setPoliceSiren(active, distance) {
      if (!this.unlocked || !this.ctx) return;
      const t = this.ctx.currentTime;
      if (!this.sirenOsc && active) {
        this.sirenOsc = this.ctx.createOscillator();
        this.sirenOsc.type = 'sawtooth';
        const filt = this.ctx.createBiquadFilter();
        filt.type = 'bandpass';
        filt.frequency.value = 1150;
        filt.Q.value = 2.4;
        this.sirenGain = this.ctx.createGain();
        this.sirenGain.gain.value = 0.0001;
        this.sirenOsc.connect(filt);
        filt.connect(this.sirenGain);
        this.sirenGain.connect(this.compressor);
        this.sirenOsc.start();
      }
      if (!this.sirenOsc || !this.sirenGain) return;
      if (!active || this.muted) {
        this.sirenGain.gain.setTargetAtTime(0.0001, t, 0.06);
        return;
      }
      const d = Math.max(4, distance || 20);
      const atten = clamp(1.0 - (d - 8) / 85, 0.05, 1.0);
      // Alternating wail & yelp siren modulation
      const yelpMode = Math.floor(t / 4.2) % 2 === 1;
      const freq = yelpMode
        ? 720 + Math.sin(t * 14.5) * 320
        : 640 + Math.sin(t * 2.6) * 340;
      this.sirenOsc.frequency.setTargetAtTime(freq, t, 0.025);
      this.sirenGain.gain.setTargetAtTime(0.085 * atten, t, 0.05);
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
      g.gain.setValueAtTime(0.28 * amt, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.compressor);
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
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.16, t + 0.025);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.compressor);
      src.start(t);
      src.stop(t + 0.26);
    }

    playGlassShatter() {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer || this.muted) return;
      const t = this.ctx.currentTime;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(2600, t);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.26, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
      src.connect(hp);
      hp.connect(g);
      g.connect(this.compressor);
      src.start(t);
      src.stop(t + 0.36);
    }

    updateTornadoWind(intensity) {
      if (!this.unlocked || !this.ctx || !this.noiseBuffer) return;
      const t = this.ctx.currentTime;
      if (!this.tornadoSrc && intensity > 0.02) {
        this.tornadoSrc = this.ctx.createBufferSource();
        this.tornadoSrc.buffer = this.noiseBuffer;
        this.tornadoSrc.loop = true;
        this.tornadoFilt = this.ctx.createBiquadFilter();
        this.tornadoFilt.type = 'bandpass';
        this.tornadoFilt.frequency.value = 260;
        this.tornadoFilt.Q.value = 1.6;
        this.tornadoGain = this.ctx.createGain();
        this.tornadoGain.gain.value = 0.0001;
        this.tornadoSrc.connect(this.tornadoFilt);
        this.tornadoFilt.connect(this.tornadoGain);
        this.tornadoGain.connect(this.compressor);
        this.tornadoSrc.start();
      }
      if (!this.tornadoGain) return;
      if (this.muted || intensity <= 0.01) {
        this.tornadoGain.gain.setTargetAtTime(0.0001, t, 0.12);
      } else {
        const amt = clamp(intensity, 0, 1);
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
      g.gain.setValueAtTime(0.24 * amt, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
      src.connect(lp);
      lp.connect(g);
      g.connect(this.compressor);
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
      g.connect(this.compressor);

      osc1.start(t);
      osc2.start(t);
      osc1.stop(t + dur + 0.02);
      osc2.stop(t + dur + 0.02);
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
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(gainPeak, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      src.connect(filt);
      filt.connect(g);
      g.connect(this.compressor);
      src.start(t);
      src.stop(t + dur + 0.015);

      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(thumpFreq * jitter, t);
      osc.frequency.exponentialRampToValueAtTime(Math.max(36, thumpFreq * 0.48), t + 0.045);
      const og = this.ctx.createGain();
      og.gain.setValueAtTime((surf === 'wood' ? 0.11 : 0.055) * vel, t);
      og.gain.exponentialRampToValueAtTime(0.0001, t + 0.052);
      osc.connect(og);
      og.connect(this.compressor);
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
        // Double metallic latch rattle click (clearly signals locked/closed door)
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
          ng.gain.setValueAtTime(0.001, t + dt0);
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
        // Warm metallic elevator ding + soft pneumatic slide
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
        sg.gain.setValueAtTime(0.001, t + 0.05);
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
      ng.gain.setValueAtTime(0.001, t);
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
        og.gain.setValueAtTime(k === 'exit' ? 0.18 : 0.24, t + 0.015);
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
        // enter / house_door / car_open hinge creak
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

    // PROP-91: Dry damped body impact thud (replaces brick smash when colliding with pedestrians)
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
      tg.gain.setValueAtTime(0.24 * amt, t);
      tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      thud.connect(tg);
      tg.connect(this.compressor);
      thud.start(t);
      thud.stop(t + 0.15);

      const cloth = this.ctx.createBufferSource();
      cloth.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(380, t);
      const cg = this.ctx.createGain();
      cg.gain.setValueAtTime(0.14 * amt, t);
      cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
      cloth.connect(lp);
      lp.connect(cg);
      cg.connect(this.compressor);
      cloth.start(t);
      cloth.stop(t + 0.11);
    }

    // PROP-91: Formant-synthesized NPC startle / hit vocal reaction
    playNpcReaction(kind, pitchScale) {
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
      env.connect(this.compressor);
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
        g.gain.setValueAtTime(0.06, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.036);
        osc.connect(g);
        g.connect(this.compressor);
        osc.start(t);
        osc.stop(t + 0.04);
        return;
      }

      // Subtle two-tone PSX radio dispatch / emergency alert cue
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

    // PROP-91: Living city/coastal/night/rain continuous ambience layer
    _ensureAmbienceLoops() {
      if (this._ambInit || !this.unlocked || !this.ctx || !this.noiseBuffer) return;
      this._ambInit = true;
      const ctx = this.ctx;

      // Dedicated indoor low-pass bus for all city/weather ambience layers
      this.ambIndoorFilter = ctx.createBiquadFilter();
      this.ambIndoorFilter.type = 'lowpass';
      this.ambIndoorFilter.frequency.value = 16000;
      this.ambIndoorFilter.Q.value = 0.7;
      this.ambIndoorFilter.connect(this.compressor);

      const urbanSrc = this._makeNoiseLoop();
      this.ambUrbanFilter = ctx.createBiquadFilter();
      this.ambUrbanFilter.type = 'lowpass';
      this.ambUrbanFilter.frequency.value = 220;
      this.ambUrbanGain = ctx.createGain();
      this.ambUrbanGain.gain.value = 0.0001;
      urbanSrc.connect(this.ambUrbanFilter);
      this.ambUrbanFilter.connect(this.ambUrbanGain);
      this.ambUrbanGain.connect(this.ambIndoorFilter);

      const rainSrc = this._makeNoiseLoop();
      this.ambRainFilter = ctx.createBiquadFilter();
      this.ambRainFilter.type = 'bandpass';
      this.ambRainFilter.frequency.value = 1450;
      this.ambRainFilter.Q.value = 0.7;
      this.ambRainGain = ctx.createGain();
      this.ambRainGain.gain.value = 0.0001;
      rainSrc.connect(this.ambRainFilter);
      this.ambRainFilter.connect(this.ambRainGain);
      this.ambRainGain.connect(this.ambIndoorFilter);

      const coastSrc = this._makeNoiseLoop();
      const coastFilt = ctx.createBiquadFilter();
      coastFilt.type = 'bandpass';
      coastFilt.frequency.value = 420;
      coastFilt.Q.value = 0.65;
      this.ambCoastGain = ctx.createGain();
      this.ambCoastGain.gain.value = 0.0001;
      coastSrc.connect(coastFilt);
      coastFilt.connect(this.ambCoastGain);
      this.ambCoastGain.connect(this.ambIndoorFilter);

      this.ambNightOsc = ctx.createOscillator();
      this.ambNightOsc.type = 'sine';
      this.ambNightOsc.frequency.value = 4150;
      this.ambNightGain = ctx.createGain();
      this.ambNightGain.gain.value = 0.0001;
      this.ambNightOsc.connect(this.ambNightGain);
      this.ambNightGain.connect(this.ambIndoorFilter);
      this.ambNightOsc.start();
    }

    updateCityAmbience(opts) {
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
        this.ambRainGain.gain.setTargetAtTime(0.0001, t, 0.1);
        this.ambCoastGain.gain.setTargetAtTime(0.0001, t, 0.1);
        this.ambNightGain.gain.setTargetAtTime(0.0001, t, 0.1);
        return;
      }

      if (this.ambIndoorFilter) {
        this.ambIndoorFilter.frequency.setTargetAtTime(indoor ? 380 : 16000, t, 0.12);
      }
      if (this.indoorFilter && this.outdoorGain && indoor !== this.indoorState) {
        this.indoorState = indoor;
        this.indoorFilter.frequency.setTargetAtTime(indoor ? 420 : 18000, t, 0.08);
        this.outdoorGain.gain.setTargetAtTime(indoor ? 0.15 : 1.0, t, 0.08);
      }
      this.ambUrbanFilter.frequency.setTargetAtTime(indoor ? 130 : 240, t, 0.15);
      this.ambUrbanGain.gain.setTargetAtTime(0.0001 + urban * (indoor ? 0.008 : 0.028) * (1 - night * 0.35), t, 0.15);

      this.ambRainFilter.frequency.setTargetAtTime((indoor || sheltered) ? 480 : 1550, t, 0.12);
      this.ambRainGain.gain.setTargetAtTime(rain > 0.03 ? (rain * ((indoor || sheltered) ? 0.022 : 0.068)) : 0.0001, t, 0.12);

      const swell = 0.65 + 0.35 * Math.sin(t * 0.55);
      this.ambCoastGain.gain.setTargetAtTime(coastal > 0.05 && !indoor ? (0.032 * coastal * swell) : 0.0001, t, 0.18);

      const chirp = (Math.sin(t * 28) > 0.35 && Math.sin(t * 2.4) > 0.2) ? 1.0 : 0.0;
      const nightVol = (!indoor && night > 0.5 && rain < 0.25) ? (0.0045 * (night - 0.5) * 2 * chirp) : 0.0001;
      this.ambNightGain.gain.setTargetAtTime(Math.max(0.0001, nightVol), t, 0.04);
    }
  }

  AudioEngine.ENGINE_PROFILES = ENGINE_PROFILES;

  return AudioEngine;
});

export default registry.AudioEngine;
