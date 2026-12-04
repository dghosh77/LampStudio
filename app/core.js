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
export function controlFrame(previewRgb, positions, limits=null) {
  // Keep the preview's brightness envelope and drive only the working red channel.
  const red = Math.round(clamp(Math.max(...previewRgb), 0, 255));
  const servos = positions.map((n,i) => Math.round(clamp(n, limits?.min[i]??1050, limits?.max[i]??1950)));
  return `CONTROL,${red},0,0,${servos.join(',')}`;
}

function hueRgb(hueDegrees, level) {
  const h = (hueDegrees % 360 + 360) % 360 / 60;
  const v = level;
  const x = v * (1 - Math.abs(h % 2 - 1));
  return [[v,x,0],[x,v,0],[0,v,x],[0,x,v],[x,0,v],[v,0,x]][Math.floor(h)].map(Math.round);
}

// Interpolate from cool blues through green and yellow to orange, red, and pink.
// Unwrapped degrees keep the transition through red on the intended path.
const SONG_PALETTE = [[0, 233], [0.24, 198], [0.42, 152], [0.55, 100],
  [0.65, 52], [0.75, 22], [0.83, 0], [0.94, -30], [1, -48]];

function songHue(activity) {
  const index = SONG_PALETTE.findIndex(([point]) => activity <= point);
  if (index === 0) return SONG_PALETTE[0][1];
  const [start, first] = SONG_PALETTE[index - 1];
  const [end, next] = SONG_PALETTE[index];
  return first + (next - first) * (activity - start) / (end - start);
}

export class SongRainbow {
  constructor() { this.reset(); }

  reset() {
    this.last = null;
    this.energy = 0;
    this.recentPeak = 85;
    this.brightness = 0;
    this.hue = 225;
    this.tone = 0.5;
    this.accent = 0;
  }

  update(now, [bass, mid, treble], onBeat, bpm = null) {
    const dt = this.last === null ? 0.04 : clamp((now - this.last) / 1000, 0, 0.12);
    this.last = now;
    const approach = (value, target, seconds) => value + (target - value) * (1 - Math.exp(-dt / seconds));
    const input = Math.max(bass, mid, treble);
    this.energy = approach(this.energy, input, input > this.energy ? 0.26 : 0.68);
    this.recentPeak = Math.max(85, this.energy, this.recentPeak * Math.exp(-dt / 12));
    this.accent = approach(this.accent, Number(onBeat), onBeat ? 0.12 : 0.44);

    if (input > 12) {
      // Compensate for the smaller levels typical of upper bands.
      const tone = (0.48 * mid + 1.85 * treble) / (0.72 * bass + 1.15 * mid + 1.85 * treble);
      this.tone = approach(this.tone, tone, 0.55);
      const relative = clamp((this.energy / this.recentPeak - 0.35) / 0.65, 0, 1);
      const absolute = clamp((this.energy - 25) / 100, 0, 1);
      const pace = bpm ? clamp((bpm - 76) / 54, 0, 1) : 0.62;
      const energy = (0.55 * relative + 0.45 * absolute + 0.14 * this.accent - 0.16) / 0.8;
      const activity = clamp(energy * (0.43 + 0.62 * pace), 0, 1);
      const toneOffset = (0.45 - this.tone) * (16 + 44 * activity);
      this.hue = approach(this.hue, songHue(activity) + toneOffset, 0.65);
    }
    this.brightness = Math.round(clamp((this.energy - 12) * (2.15 + 0.55 * this.accent), 0, 255));
  }

  rgb(level = this.brightness) {
    return hueRgb(this.hue, level);
  }
}

export function redFlashDuration(beatMs) {
  return clamp(0.8 * beatMs - 120, 95, 480);
}

export class BeatRed {
  constructor() { this.reset(); }
  reset() {
    this.pulses = [];
    this.lastPulse = -Infinity;
    this.gridBeat = null;
    this.lastTime = -Infinity;
  }
  update(timeMs, beat, peak, grid, bpm = null) {
    if (timeMs < this.lastTime) this.reset();
    this.lastTime = timeMs;
    const period = 60000 / (grid?.bpm || bpm || 120);
    const index = grid ? Math.floor((timeMs - grid.offset * 1000) / period) : null;
    const nextGridBeat = this.gridBeat !== null && index !== this.gridBeat;
    this.gridBeat = index;
    this.pulses = this.pulses.filter(pulse => pulse.until >= timeMs - 1000);
    const gap = timeMs - this.lastPulse;
    if (peak < 15 || gap < period * 0.55) return;
    // Use quieter sections' beat grid if no strong onset drives the flash.
    if (!beat && !(nextGridBeat && gap >= period * 0.94)) return;
    this.pulses.push({at: timeMs, until: timeMs + redFlashDuration(period)});
    this.lastPulse = timeMs;
  }
  levelAt(timeMs) {
    return this.pulses.some(pulse => pulse.at <= timeMs && timeMs < pulse.until) ? 255 : 0;
  }
}

export function limitServoFrame(previous, target) {
  const maxStep = [25, 36];
  return target.map((value, i) => {
    const delta = value - previous[i];
    return Math.abs(delta) < 3 ? previous[i] : previous[i] + clamp(delta, -maxStep[i], maxStep[i]);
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

export class MusicMotion {
  constructor() { this.reset(); }
  reset() {
    this.time = null;
    this.beatTime = null;
    this.beatPeriod = null;
    this.phase = 0;
    this.sectionEnergy = 0;
    this.tiltAccent = 0;
    this.tiltDirection = 1;
    this.beatsOnSide = 0;
    this.sideStarted = 0;
    this.tilt = 0;
  }
  step(time, onset, bands, panRange, hold, grid, tiltRange) {
    if (this.time === null || time < this.time || time - this.time > 0.5) {
      this.reset();
      this.time = time;
    }
    const dt = time - this.time;
    this.time = time;
    const [bass, mid, treble] = bands;
    const energy = Math.sqrt(clamp((0.72 * bass + 0.23 * mid + 0.05 * treble - 14) / 150, 0, 1));
    this.sectionEnergy += (energy - this.sectionEnergy) * (1 - Math.exp(-dt / 0.65));
    if (onset) {
      const gap = this.beatTime === null ? 0 : time - this.beatTime;
      if (gap >= 0.28 && gap <= 1.15) {
        this.beatPeriod = this.beatPeriod === null ? gap : this.beatPeriod + (gap - this.beatPeriod) * 0.22;
      }
      this.beatTime = time;
      // Two beats per side give the loaded servo time to cross its center.
      if (!this.beatsOnSide) this.sideStarted = time;
      if (this.beatsOnSide >= 2 && time - this.sideStarted >= 0.52) {
        this.tiltDirection *= -1;
        this.beatsOnSide = 0;
        this.sideStarted = time;
      }
      this.beatsOnSide++;
      this.tiltAccent = clamp(energy + 0.45 * (energy - this.sectionEnergy), 0, 1);
    }
    const period = grid ? 60 / grid.bpm : this.beatPeriod;
    const bpm = period ? 60 / period : null;
    // The playhead keeps the sweep locked to the track through pauses and seeking.
    if (grid) this.phase = (time - grid.offset) * 2 * Math.PI / (8 * period);
    else if (period) this.phase = (this.phase + dt * 2 * Math.PI / (8 * period)) % (2 * Math.PI);
    // Vary the speed at the center by up to 5% while preserving the beat and endpoints.
    const tempoBias = clamp(((bpm ?? 150) - 150) / 50, -1, 1);
    const panPhase = this.phase + 0.025 * tempoBias * Math.sin(2 * this.phase);
    const pan = panRange * Math.sin(panPhase);
    // Short beat accents sit above a smaller lean driven by the current section.
    const pulseDuration = clamp(Math.max(hold / 1000, (period ?? 0.5) * 0.96), 0.18, 0.65);
    const afterBeat = this.beatTime !== null;
    const release = afterBeat ? clamp(3 * (1 - (time - this.beatTime) / pulseDuration), 0, 1) : 0;
    const accent = this.tiltAccent * release;
    const lean = afterBeat ? 0.24 * (0.45 * energy + 0.55 * this.sectionEnergy) : 0;
    const travel = tiltRange.max - tiltRange.center;
    const target = travel * this.tiltDirection * clamp(accent + lean, 0, 1);
    this.tilt += (target - this.tilt) * (1 - Math.exp(-dt / 0.09));
    return {positions: [Math.round(tiltRange.center + this.tilt), Math.round(1500 + pan)], bpm};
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
