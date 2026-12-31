// Synthesised SFX, ambient desert wind and adaptive Hijaz-flavoured score using Web Audio API only.
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.volume = 0.65;
    this.musicOn = true;
    this.battle = 0; // 0 calm .. 1 heavy siege
    this._lastSfx = {};
    this._step = 0;
    this._nextNoteTime = 0;
    try {
      const raw = localStorage.getItem('cotl_audio');
      if (raw) {
        const p = JSON.parse(raw);
        if (typeof p.muted === 'boolean') this.muted = p.muted;
        if (typeof p.volume === 'number') this.volume = Math.max(0, Math.min(1, p.volume));
        if (typeof p.musicOn === 'boolean') this.musicOn = p.musicOn;
      }
    } catch (_) {}
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(this.ctx.destination);

    this.sfxBus = this.ctx.createGain();
    this.sfxBus.gain.value = 0.85;
    this.sfxBus.connect(this.master);

    this.musicBus = this.ctx.createGain();
    this.musicBus.gain.value = this.musicOn ? 0.32 : 0;
    this.musicBus.connect(this.master);

    // pre-generate noise buffer
    const sr = this.ctx.sampleRate;
    this.noiseBuf = this.ctx.createBuffer(1, sr * 2, sr);
    const d = this.noiseBuf.getChannelData(0);
    let s = 12345;
    for (let i = 0; i < d.length; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      d[i] = (s / 4294967296) * 2 - 1;
    }

    // Wind ambience (looped filtered noise)
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.055;
    const windFilter = this.ctx.createBiquadFilter();
    windFilter.type = 'bandpass'; windFilter.frequency.value = 340; windFilter.Q.value = 0.8;
    const wind = this.ctx.createBufferSource();
    wind.buffer = this.noiseBuf; wind.loop = true;
    wind.connect(windFilter); windFilter.connect(this.windGain); this.windGain.connect(this.master);
    wind.start();
    this.windFilter = windFilter;

    this._nextNoteTime = this.ctx.currentTime + 0.2;
    this._musicTimer = setInterval(() => this._scheduleMusic(), 120);
  }

  saveSettings() {
    try { localStorage.setItem('cotl_audio', JSON.stringify({ muted: this.muted, volume: this.volume, musicOn: this.musicOn })); } catch (_) {}
  }

  setMuted(m) {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : this.volume, this.ctx.currentTime, 0.04);
    this.saveSettings();
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master && this.ctx && !this.muted) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.04);
    this.saveSettings();
  }

  setMusicOn(on) {
    this.musicOn = on;
    if (this.musicBus && this.ctx) this.musicBus.gain.setTargetAtTime(on ? 0.32 : 0, this.ctx.currentTime, 0.2);
    this.saveSettings();
  }

  _gate(name, minGap) {
    if (!this.ctx || this.muted) return false;
    const t = this.ctx.currentTime;
    if (this._lastSfx[name] !== undefined && t - this._lastSfx[name] < minGap) return false;
    this._lastSfx[name] = t;
    return true;
  }

  tone(freq, dur, type = 'triangle', gain = 0.15, slideTo = null, delay = 0, dest = null) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(dest || this.sfxBus);
    o.start(t); o.stop(t + dur + 0.03);
  }

  noise(dur, freq = 1200, q = 1.0, gain = 0.15, type = 'bandpass', delay = 0, dest = null) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.playbackRate.value = 0.85 + Math.random() * 0.3;
    const f = this.ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(dest || this.sfxBus);
    src.start(t, Math.random() * 1.2, dur + 0.05);
  }

  play(name, volScale = 1) {
    if (!this.ctx || this.muted) return;
    switch (name) {
      case 'click':
        if (this._gate('click', 0.04)) { this.tone(620, 0.05, 'triangle', 0.08 * volScale, 420); this.noise(0.03, 2400, 2, 0.04); }
        break;
      case 'select':
        if (this._gate('select', 0.08)) { this.tone(440, 0.08, 'triangle', 0.08); this.tone(660, 0.09, 'triangle', 0.06, null, 0.04); }
        break;
      case 'build':
        if (this._gate('build', 0.12)) {
          this.noise(0.22, 320, 1.2, 0.25, 'lowpass');
          this.tone(130, 0.2, 'sine', 0.22, 65);
          this.tone(980, 0.08, 'triangle', 0.06, 700, 0.09);
        }
        break;
      case 'wall':
        if (this._gate('wall', 0.06)) { this.noise(0.11, 480, 1.4, 0.15, 'lowpass'); this.tone(170, 0.09, 'sine', 0.12, 90); }
        break;
      case 'coin':
        if (this._gate('coin', 0.07)) { this.tone(1320, 0.09, 'sine', 0.09); this.tone(1760, 0.14, 'sine', 0.08, null, 0.05); }
        break;
      case 'bow':
        if (this._gate('bow', 0.07)) { this.tone(210, 0.07, 'sawtooth', 0.035 * volScale, 90); this.noise(0.11, 2600, 2, 0.05 * volScale, 'bandpass', 0.01); }
        break;
      case 'crossbow':
        if (this._gate('xbow', 0.09)) { this.noise(0.06, 1600, 3, 0.11 * volScale); this.tone(140, 0.09, 'square', 0.05, 70); }
        break;
      case 'sword':
        if (this._gate('sword', 0.09)) {
          this.noise(0.08, 3400, 4, 0.1 * volScale, 'highpass');
          this.tone(1850 + Math.random() * 400, 0.11, 'triangle', 0.05 * volScale, 1100);
        }
        break;
      case 'catapult':
        if (this._gate('cat', 0.2)) { this.noise(0.35, 380, 1.2, 0.22, 'lowpass'); this.tone(95, 0.3, 'sine', 0.2, 45); }
        break;
      case 'boom':
        if (this._gate('boom', 0.14)) { this.noise(0.55, 220, 0.9, 0.32 * volScale, 'lowpass'); this.tone(70, 0.42, 'sine', 0.26 * volScale, 32); }
        break;
      case 'horn':
        if (this._gate('horn', 1.5)) {
          for (const [f, d, del] of [[220, 0.35, 0], [277.2, 0.35, 0.32], [329.6, 0.85, 0.64]]) {
            this.tone(f, d, 'sawtooth', 0.08, null, del);
            this.tone(f * 0.5, d, 'triangle', 0.1, null, del);
          }
        }
        break;
      case 'fanfare':
        if (this._gate('fan', 2)) {
          const seq = [[293.7, 0.18, 0], [370, 0.18, 0.18], [440, 0.18, 0.36], [587.3, 0.7, 0.54]];
          for (const [f, d, del] of seq) { this.tone(f, d, 'triangle', 0.14, null, del); this.tone(f * 0.5, d, 'sawtooth', 0.04, null, del); }
        }
        break;
      case 'defeat':
        if (this._gate('defeat', 2)) {
          const seq = [[293.7, 0.5, 0], [277.2, 0.5, 0.45], [261.6, 0.5, 0.9], [220, 1.4, 1.35]];
          for (const [f, d, del] of seq) this.tone(f, d, 'sawtooth', 0.07, null, del);
        }
        break;
      case 'demolish':
        if (this._gate('dem', 0.2)) { this.noise(0.4, 280, 1, 0.22, 'lowpass'); }
        break;
      case 'voice':
        if (this._gate('voice', 0.25)) {
          const base = 190 + Math.random() * 40;
          this.tone(base, 0.07, 'sawtooth', 0.035, base * 1.25);
          this.tone(base * 1.25, 0.1, 'sawtooth', 0.03, base * 0.95, 0.07);
        }
        break;
    }
  }

  // Karplus-Strong plucked string (oud-like timbre) rendered into a cached buffer
  _getPluck(freq) {
    this._pluckCache = this._pluckCache || new Map();
    const key = Math.round(freq);
    if (this._pluckCache.has(key)) return this._pluckCache.get(key);
    const sr = this.ctx.sampleRate, len = Math.floor(sr * 1.4);
    const buf = this.ctx.createBuffer(1, len, sr);
    const out = buf.getChannelData(0);
    const period = Math.floor(sr / freq);
    const ring = new Float32Array(period);
    let s = key * 17 + 3;
    for (let i = 0; i < period; i++) { s = (s * 1664525 + 1013904223) >>> 0; ring[i] = (s / 4294967296) * 2 - 1; }
    let idx = 0, prev = 0;
    for (let i = 0; i < len; i++) {
      const cur = ring[idx];
      const val = (cur + prev) * 0.496;
      prev = cur;
      ring[idx] = val;
      idx = (idx + 1) % period;
      out[i] = cur * Math.exp(-i / (sr * 0.9));
    }
    this._pluckCache.set(key, buf);
    return buf;
  }

  _playPluck(freq, t, gain = 0.2) {
    if (!this.ctx) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this._getPluck(freq);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.35);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 2800;
    src.connect(lp); lp.connect(g); g.connect(this.musicBus);
    src.start(t);
  }

  _drum(t, low = true, gain = 0.25) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(low ? 130 : 240, t);
    o.frequency.exponentialRampToValueAtTime(low ? 52 : 120, t + 0.14);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(g); g.connect(this.musicBus);
    o.start(t); o.stop(t + 0.24);
  }

  _scheduleMusic() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    // Hijaz on D: D Eb F# G A Bb C D
    const scale = [146.83, 155.56, 185.0, 196.0, 220.0, 233.08, 261.63, 293.66, 311.13, 369.99];
    const bpm = this.battle > 0.35 ? 104 : 74;
    const stepDur = 60 / bpm / 2;
    if (this.windFilter) {
      this.windFilter.frequency.setTargetAtTime(300 + Math.sin(this.ctx.currentTime * 0.17) * 110, this.ctx.currentTime, 0.4);
    }
    while (this._nextNoteTime < this.ctx.currentTime + 0.35) {
      const t = this._nextNoteTime;
      const s = this._step % 32;
      if (this.musicOn && !this.muted) {
        // Oud phrases on a sparse pattern
        if (s % 2 === 0 || this.battle > 0.4) {
          const phrase = [0, -1, 2, 1, 0, -1, 3, 2, 4, 3, 2, -1, 1, 0, 3, 4];
          const idx = phrase[((this._step >> 1) % phrase.length + phrase.length) % phrase.length];
          if (s % 4 !== 3 || this.battle > 0.3) {
            const f = idx >= 0 ? scale[idx] : null;
            if (f) this._playPluck(f, t, 0.22);
          }
        }
        // Drone fifth every bar
        if (s === 0) {
          this._playPluck(scale[0] * 0.5, t, 0.28);
          this._playPluck(scale[4] * 0.5, t + 0.02, 0.16);
        }
        // Percussion intensifies in battle
        const drumSteps = this.battle > 0.35 ? [0, 3, 6, 8, 11, 14] : [0, 6, 8, 14];
        if (drumSteps.includes(s % 16)) this._drum(t, s % 4 === 0, this.battle > 0.35 ? 0.3 : 0.16);
      }
      this._nextNoteTime += stepDur;
      this._step++;
    }
  }
}
