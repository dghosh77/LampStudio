import {noteHue} from './pitch.js?v=note-colors';

export const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
export function clock(seconds) {
  if (!Number.isFinite(seconds)) return '0:00';
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}
export function bandLevels(db, sampleRate, fftSize, brightness = 1) {
  return [[20, 250], [250, 2000], [2000, 8000]].map(([lo, hi]) => {
    const start = Math.max(1, Math.ceil(lo * fftSize / sampleRate));
    const end = Math.min(db.length, Math.ceil(hi * fftSize / sampleRate));
    let power = 0;
    for (let i = start; i < end; i++) power += Number.isFinite(db[i]) ? 10 ** (db[i] / 10) : 0;
    const rms = Math.sqrt(power / Math.max(1, end - start));
    return Math.round(clamp(Math.sqrt(rms * 8) * 255, 0, 255) * clamp(brightness, 0, 1));
  });
}
export class BeatDetector {
  constructor() { this.reset(); }
  reset() { this.average = 0; this.last = -1000; this.count = 0; this.previous = 0; }
  update(level, now, sensitivity = 50, minimumGapMs = 280) {
    if (now < this.last) this.reset();
    const threshold = 1.2 - clamp(sensitivity, 0, 100) / 100 * .3;
    const hit = level > Math.max(22, this.average * threshold) && level > this.previous + Math.max(2,this.average*.025) && now - this.last > minimumGapMs;
    this.average = this.average * .96 + level * .04;
    this.previous = level;
    if (!hit) return 0;
    this.last = now;
    return (++this.count - 1) % 4 + 1;
  }
}
export function controlFrame(previewRgb, positions, limits=null, compact=false, tracked=false) {
  // Keep the preview's brightness envelope and drive only the working red channel.
  const red = Math.round(clamp(Math.max(...previewRgb), 0, 255));
  const servos = positions.map((n,i) => Math.round(clamp(n, limits?.min[i]??1050, limits?.max[i]??1950)));
  return tracked ? `S,${red},${servos.join(',')}` : compact ? `C,${red},${servos.join(',')}` : `CONTROL,${red},0,0,${servos.join(',')}`;
}

export function devLedFrame(levels, positions, limits, tracked = false) {
  const hex = (value, width) => Math.round(value).toString(16).toUpperCase().padStart(width, '0');
  const rgb = levels.map(value => hex(clamp(value, 0, 255), 2)).join('');
  const [tilt, pan] = positions.map((value, i) => hex(clamp(value, limits.min[i], limits.max[i]), 3));
  return `${tracked ? 'T' : 'L'},${rgb},${tilt},${pan}`;
}

// Keep one dominant color through short variations in the music.
class HeldChoice {
  constructor() {
    this.value = null;
    this.candidate = null;
    this.changedAt = 0;
    this.candidateAt = 0;
  }
  update(time, candidate) {
    if (candidate === null || candidate === this.value) {
      this.candidate = null;
    } else if (this.value === null) {
      this.value = candidate;
      this.changedAt = time;
    } else if (candidate !== this.candidate) {
      this.candidate = candidate;
      this.candidateAt = time;
    } else if (time - this.changedAt >= 4200 && time - this.candidateAt >= 1650) {
      this.value = candidate;
      this.changedAt = time;
      this.candidate = null;
    }
    return this.value;
  }
}

export class ThreeLedMusic {
  constructor() { this.reset(); }
  reset() {
    this.last = null;
    this.peaks = [48, 40, 34];
    this.levels = [0, 0, 0];
    this.sectionLevels = [0, 0, 0];
    this.weights = [1, 1, 1];
    this.dominant = new HeldChoice();
    this.history = [];
  }
  update(time, bands) {
    if (this.last !== null && (time < this.last || time - this.last > 500)) this.reset();
    const dt = this.last === null ? 20 : clamp(time - this.last, 0, 80);
    this.last = time;
    const floors = [16, 13, 11];
    const sectionBlend = 1 - Math.exp(-dt / 1100);
    for (let i = 0; i < 3; i++) {
      const level = Math.max(0, bands[i] - floors[i]);
      this.peaks[i] = Math.max(28, level, this.peaks[i] * Math.exp(-dt / 4000));
      const target = 255 * (level / this.peaks[i]) ** 1.55;
      const response = target > this.levels[i] ? 46 : 175;
      this.levels[i] += (target - this.levels[i]) * (1 - Math.exp(-dt / response));
      this.sectionLevels[i] += (target - this.sectionLevels[i]) * sectionBlend;
    }
    const strongest = this.sectionLevels.indexOf(Math.max(...this.sectionLevels));
    const baseline = this.dominant.value === null ? 0 : this.sectionLevels[this.dominant.value];
    const candidate = this.sectionLevels[strongest] >= Math.max(12, baseline + 18) ? strongest : null;
    const dominant = this.dominant.update(time, candidate);
    const crossfade = 1 - Math.exp(-dt / 600);
    const levels = this.levels.map((value, i) => {
      const weight = dominant === null || i === dominant ? 1 : 0.46;
      this.weights[i] += (weight - this.weights[i]) * crossfade;
      const scaled = value * this.weights[i];
      return scaled < 3 ? 0 : Math.round(scaled);
    });
    this.history.push({time, levels});
    while (this.history.length > 1 && this.history[1].time <= time - 1000) this.history.shift();
  }
  levelsAt(time) {
    for (let i = this.history.length - 1; i >= 0; i--) {
      if (this.history[i].time <= time) return this.history[i].levels;
    }
    return [0, 0, 0];
  }
}

function hueRgb(hueDegrees, level, saturation = 1) {
  const h = (hueDegrees % 360 + 360) % 360 / 60;
  const v = level;
  const x = v * (1 - Math.abs(h % 2 - 1));
  return [[v,x,0],[x,v,0],[0,v,x],[0,x,v],[x,0,v],[v,0,x]][Math.floor(h)]
    .map(channel => Math.round(v + (channel - v) * saturation));
}

export class SongRainbow {
  constructor() { this.reset(); }

  reset() {
    this.last = null;
    this.energy = 0;
    this.brightness = 0;
    this.hue = null;
    this.targetHue = null;
    this.saturation = 0.58;
    this.accent = 0;
  }

  update(now, bands, onBeat, note = null) {
    if (this.last !== null && (now < this.last || now - this.last > 2000)) this.reset();
    const dt = this.last === null ? 0.04 : clamp((now - this.last) / 1000, 0, 0.12);
    this.last = now;
    const approach = (value, target, seconds) => value + (target - value) * (1 - Math.exp(-dt / seconds));
    const input = Math.max(...bands);
    this.energy = approach(this.energy, input, input > this.energy ? 0.26 : 0.68);
    this.accent = approach(this.accent, Number(onBeat), onBeat ? 0.12 : 0.44);

    // Keep heading toward the most recent confirmed note through drum hits.
    this.targetHue = noteHue(note) ?? this.targetHue;
    if (this.hue === null) this.hue = this.targetHue;
    else {
      const delta = ((this.targetHue - this.hue + 540) % 360) - 180;
      const move = approach(0, delta, 0.47);
      this.hue = (this.hue + clamp(move, -120 * dt, 120 * dt) + 360) % 360;
    }
    const saturation = clamp(0.52 + 0.45 * this.energy / 255 + 0.12 * this.accent, 0.52, 1);
    this.saturation = approach(this.saturation, saturation, 0.54);
    this.brightness = Math.round(clamp((this.energy - 12) * (2.15 + 0.55 * this.accent), 0, 255));
  }

  rgb(level = this.brightness) {
    return this.hue === null ? [level, level, level] : hueRgb(this.hue, level, this.saturation);
  }
}

function redCalm(beatMs, energy) {
  return Math.max(clamp((beatMs - 340) / 430, 0, 1), clamp((0.58 - energy) / 0.46, 0, 1));
}

export function redBeat(beatMs, hit, energy, previousHit, gapMs) {
  const drop = previousHit >= 0 && hit >= 0.74 && energy < 0.52
    && (hit - previousHit >= 0.20 || gapMs >= 1.55 * beatMs);
  if (drop) return {duration: clamp(beatMs * 0.24, 80, 145), peak: 255};
  const calm = redCalm(beatMs, energy);
  const quick = clamp(0.32 * beatMs, 95, 240);
  const longFlash = clamp(0.76 * beatMs, 225, 690);
  return {duration: quick + (longFlash - quick) * calm,
    peak: Math.round(190 + 65 * clamp(hit / 0.69, 0, 1))};
}

export class BeatRed {
  constructor() { this.reset(); }
  reset() {
    this.pulses = [];
    this.lastPulse = -Infinity;
    this.lastAudible = -Infinity;
    this.lastTime = null;
    this.lastHit = -1;
    this.beatMs = 500;
    this.energy = 0;
  }
  update(timeMs, beat, hit, level, bpm, audible) {
    if (this.lastTime !== null && timeMs < this.lastTime) this.reset();
    const elapsed = this.lastTime === null ? 20 : timeMs - this.lastTime;
    this.lastTime = timeMs;
    this.beatMs = 60000 / (bpm || 120);
    if (audible) this.lastAudible = timeMs;
    const oldest = timeMs - 1600;
    while (this.pulses.length && this.pulses[0].at < oldest) this.pulses.shift();
    const gap = timeMs - this.lastPulse;
    if (beat && audible && gap >= Math.min(180, 0.52 * this.beatMs)) {
      this.pulses.push({at: timeMs, ...redBeat(this.beatMs, hit, this.energy, this.lastHit, gap)});
      this.lastPulse = timeMs;
      this.lastHit = hit;
    }
    this.energy += (level - this.energy) * (1 - Math.exp(-elapsed / 620));
  }
  levelAt(timeMs) {
    if (timeMs < 0) return 0;
    const quiet = timeMs - this.lastAudible;
    const calm = redCalm(this.beatMs, this.energy);
    const sustain = 62 * calm * calm * (1 - clamp((quiet - 220) / 270, 0, 1));
    const hold = sustain >= 8 ? sustain : 0;
    if (quiet >= 490) return 0;
    const pulse = this.pulses.findLast(p => p.at <= timeMs);
    if (!pulse || timeMs - pulse.at >= pulse.duration) return Math.round(hold);
    const release = clamp(((timeMs - pulse.at) / pulse.duration - 0.34) / 0.66, 0, 1);
    return Math.round(hold + (pulse.peak - hold) * (1 + Math.cos(Math.PI * release)) / 2);
  }
}

export function limitServoFrame(previous, target, elapsedMs = 40) {
  const seconds = clamp(elapsedMs, 20, 75) / 1000;
  const maxRate = [420, 600];
  return target.map((value, i) => {
    const delta = value - previous[i];
    const step = maxRate[i] * seconds;
    return Math.abs(delta) < 1 ? previous[i] : previous[i] + clamp(delta, -step, step);
  });
}

export function estimateBeatGrid(samples, sampleRate) {
  const hop = Math.max(1, Math.round(sampleRate / 100));
  const rate = sampleRate / hop;
  const length = Math.min(Math.floor(samples.length / hop), Math.round(rate * 180));
  if (length < rate * 5) return null;
  const energy = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    let power = 0;
    for (let j = i * hop; j < (i + 1) * hop; j += 4) power += samples[j] ** 2;
    energy[i] = Math.log1p(2800 * power / hop);
  }
  const onsets = energy.slice(2).map((value, i) => Math.max(0, value - energy[i]));
  const mean = onsets.reduce((sum, value) => sum + value, 0) / onsets.length;
  const centered = onsets.map(value => value - mean);
  const variance = centered.reduce((sum, value) => sum + value ** 2, 0) / centered.length;
  if (variance < 1e-7) return null;
  const correlation = lag => {
    let sum = 0;
    for (let i = lag; i < centered.length; i++) sum += centered[i] * centered[i - lag];
    return sum / ((centered.length - lag) * variance);
  };
  const score = lag => correlation(lag) + 0.5 * correlation(2 * lag) + 0.2 * correlation(3 * lag);
  let bestLag = 0;
  let best = 0;
  for (let lag = Math.round(60 * rate / 200); lag <= Math.round(60 * rate / 65); lag++) {
    const weight = score(lag);
    if (weight > best) { best = weight; bestLag = lag; }
  }
  if (best < 0.16) return null;
  const left = score(bestLag - 1), right = score(bestLag + 1);
  const curvature = left - 2 * best + right;
  const correction = curvature < 0 ? clamp(0.5 * (left - right) / curvature, -0.5, 0.5) : 0;
  const period = (bestLag + correction) / rate;
  let x = 0, y = 0;
  for (let i = 0; i < Math.min(onsets.length, rate * 25); i++) {
    const angle = 2 * Math.PI * (i + 2) / (rate * period);
    x += Math.cos(angle) * onsets[i];
    y += Math.sin(angle) * onsets[i];
  }
  const offset = ((Math.atan2(y, x) / (2 * Math.PI) + 1) % 1) * period;
  return {bpm: 60 / period, offset};
}

export function panCycleSeconds(beatSeconds, panRange) {
  const speedLimit = 700 * 0.94;
  const accelerationLimit = 1800 * 0.86;
  return Math.max(6 + 4 * beatSeconds, 2 * Math.PI * panRange / speedLimit,
    2 * Math.PI * Math.sqrt(panRange / accelerationLimit));
}

export function beatsPerTiltSide(beatSeconds) {
  return beatSeconds >= 0.54 ? 2 : 4;
}

export function tiltDepth(beatSeconds, beatsPerSide, requestedUs, gapSeconds = beatSeconds) {
  const rate = Math.PI / (beatSeconds * beatsPerSide);
  const width = 0.36 + 0.79 * clamp((gapSeconds - 0.28) / 0.54, 0, 1);
  return Math.min(requestedUs * width, 375, 610 / rate, 1430 / (rate * rate));
}

export class MusicMotion {
  constructor() { this.reset(); }
  reset() {
    this.time = null;
    this.beatTime = null;
    this.beatPeriod = null;
    this.phase = 0;
    this.sweepCycle = null;
    this.fade = 0;
    this.tiltBeatPhase = 0;
    this.tiltCorrection = 0;
    this.tiltGap = null;
    this.tiltSide = null;
    this.section = 0;
  }
  step(time, onset, bands, panRange, grid, tiltRange) {
    if (this.time === null || time < this.time || time - this.time > 0.5) {
      this.reset();
      this.time = time;
    }
    const dt = time - this.time;
    this.time = time;
    const [bass, mid, treble] = bands;
    const energy = Math.sqrt(clamp((0.72 * bass + 0.23 * mid + 0.05 * treble - 14) / 150, 0, 1));
    if (onset) {
      const gap = this.beatTime === null ? 0 : time - this.beatTime;
      if (gap >= 0.28 && gap <= 1.15) {
        this.beatPeriod = this.beatPeriod === null ? gap : this.beatPeriod + (gap - this.beatPeriod) * 0.22;
      }
      this.beatTime = time;
      this.tiltCorrection = Math.round(this.tiltBeatPhase) - this.tiltBeatPhase;
    }
    const elapsedSinceBeat = this.beatTime === null ? Infinity : time - this.beatTime;
    const period = grid ? 60 / grid.bpm : (elapsedSinceBeat < 3 * this.beatPeriod ? this.beatPeriod : null);
    const bpm = period ? 60 / period : null;
    this.fade += ((period ? 1 : 0) - this.fade) * (1 - Math.exp(-dt / 0.35));
    // Keep the sweep continuous when the tempo estimate changes.
    if (period) {
      const cycle = panCycleSeconds(period, panRange);
      this.sweepCycle ??= cycle;
      this.sweepCycle += (cycle - this.sweepCycle) * (1 - Math.exp(-dt / 0.75));
      this.phase = (this.phase + dt * 2 * Math.PI / this.sweepCycle) % (2 * Math.PI);
    }
    const pan = panRange * this.fade * Math.sin(this.phase);
    const tiltTravel = Math.min(tiltRange.max - tiltRange.center, tiltRange.center - tiltRange.min);
    this.section += (energy - this.section) * (1 - Math.exp(-dt / 0.7));
    const beatSeconds = period ?? 0.5;
    if (period && this.tiltSide === null) this.tiltSide = beatsPerTiltSide(period);
    const side = this.tiltSide ?? beatsPerTiltSide(beatSeconds);
    const detectedGap = this.beatPeriod ?? beatSeconds;
    this.tiltGap ??= detectedGap;
    this.tiltGap += (detectedGap - this.tiltGap) * (1 - Math.exp(-dt / 0.6));
    const correction = clamp(this.tiltCorrection * dt * 1.6, -0.13 * dt / beatSeconds, 0.13 * dt / beatSeconds);
    this.tiltCorrection -= correction;
    this.tiltBeatPhase += dt / beatSeconds + correction;
    const tilt = this.fade * tiltDepth(beatSeconds, side, tiltTravel * (0.28 + 0.67 * this.section), this.tiltGap)
      * Math.cos(Math.PI * this.tiltBeatPhase / side);
    return {positions: [Math.round(tiltRange.center + tilt), Math.round(1500 + pan)], bpm};
  }
}

// Mirrors firmware control logic for disconnected preview only.
export class OutputEngine {
  constructor() { this.reset(); }
  reset() { this.average=0; this.previous=0; this.lastBeat=-10000; this.count=0; this.pulse=[-10000,-10000]; this.energy=[0,0]; this.direction=1;this.period=500; this.position=[1500,1500]; this.velocity=[0,0]; this.last=0; this.strength=0; }
  step(raw, now, config, manual=false, requested=[1500,1500], motion=false, color=raw) {
    const dt=Math.min(100, Math.max(0, now-this.last)); this.last=now;
    if (!manual) {
      const threshold=1.2-config.sensitivity*.003;
      this.strength=Math.round(clamp(raw[0]/Math.max(22,this.average*threshold)*50,0,100));
      if(raw[0]>Math.max(22,this.average*threshold)&&raw[0]>this.previous+Math.max(2,this.average*.025)&&now-this.lastBeat>=config.gap){if(this.count)this.period=clamp((now-this.lastBeat)*.5+this.period*.5,300,1200);this.direction=this.count++%2===0?1:-1;this.pulse=[now,now];this.energy=[clamp(raw[0]/200,.25,1)*.6,clamp(raw[0]/160,.5,1)];this.lastBeat=now;}
      this.average=this.average*.96+raw[0]*.04;this.previous=raw[0];
    } else this.strength=0;
    for(let i=0;i<2;i++) {
      const target=manual?clamp(requested[i],1500-config.amount,1500+config.amount):now-this.pulse[i]<Math.max(config.hold+100,this.period*1.3)?1500+(i===0?1:this.direction)*config.amount*this.energy[i]:1500;
      if(motion){
        const delta=target-this.position[i],seconds=dt/1000;
        if(manual){this.velocity[i]=0;this.position[i]+=clamp(delta,-config.slew*seconds,config.slew*seconds);}
        else {
          const speed=config.slew,desired=clamp(delta*8,-speed,speed);
          this.velocity[i]+=clamp(desired-this.velocity[i],-6*speed*seconds,6*speed*seconds);
          this.position[i]=clamp(this.position[i]+this.velocity[i]*seconds,1500-config.amount,1500+config.amount);
        }
      }
    }
    return {rgb:color.map(v=>Math.floor((v*config.brightness+50)/100)), servos:motion?[...this.position]:[0,0], strength:this.strength};
  }
}

// Saturated hue from dominant musical pitch; amplitude controls value, not RGB mixing.
export function musicColor(db, sampleRate, fftSize, bands) {
 const peak=Math.max(...bands);
 if(peak<8)return [0,0,0];
 let best=-Infinity, frequency=220;
 for(let i=Math.ceil(150*fftSize/sampleRate);i<Math.min(db.length,Math.floor(4000*fftSize/sampleRate));i++){
  if(db[i]>best){best=db[i];frequency=i*sampleRate/fftSize;}
 }
 if(!Number.isFinite(best))return [0,0,0];
 const energy=clamp((peak-55)/110,0,1);
 const pitch=clamp(Math.log2(frequency/150)/4,0,1);
 const hue=165+120*energy+45*pitch;
 const v=Math.round(255*Math.min(1,Math.pow(peak/160,.45)));
 return hueRgb(hue,v);
}

// Hold a phrase-level hue, then travel around the color wheel slowly.
export class CalmColor {
 constructor(){this.reset();}
 reset(){this.hue=0;this.target=0;this.value=0;this.last=null;this.window=0;this.votes=Array(12).fill(0);this.initialized=false;}
 step(rgb,now){
  const dt=this.last===null?0:clamp((now-this.last)/1000,0,.1);this.last=now;
  const max=Math.max(...rgb),min=Math.min(...rgb),d=max-min;
  if(max>0&&d>0){
   const i=rgb.indexOf(max);let h=(i===0?(rgb[1]-rgb[2])/d:i===1?2+(rgb[2]-rgb[0])/d:4+(rgb[0]-rgb[1])/d)*60;
   h=(h+360)%360;
   if(!this.initialized){this.hue=this.target=h;this.window=now;this.initialized=true;}
   this.votes[Math.round(h/30)%12]+=max*dt;
  }
  if(now-this.window>=1800){
   if(Math.max(...this.votes)>0)this.target=this.votes.indexOf(Math.max(...this.votes))*30;
   this.votes.fill(0);this.window=now;
  }
  const delta=((this.target-this.hue+540)%360)-180;
  this.hue=(this.hue+clamp(delta,-24*dt,24*dt)+360)%360;
  this.value+=(max-this.value)*(1-Math.exp(-dt/(max>this.value ? .65 : 1.2)));
  return hueRgb(this.hue,this.value);
 }
}
