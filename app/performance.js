import {BeatRed, beatsPerTiltSide, clamp, panCycleSeconds, tiltDepth} from './core.js?v=rainbow-wheel';

const FRAMES_PER_SECOND = 50;
const TILT_TRAVEL_US = 375;

function percentile(values, fraction) {
  const sorted = values.slice().sort();
  return sorted[Math.floor(fraction * (sorted.length - 1))];
}

function analyzeFrames(channels, sampleRate) {
  const frameCount = Math.ceil(channels[0].length * FRAMES_PER_SECOND / sampleRate);
  const rms = new Float32Array(frameCount);
  const bass = new Float32Array(frameCount);
  const stride = 4;
  const lowState = channels.map(() => 0);
  const filter = 1 - Math.exp(-2 * Math.PI * 150 * stride / sampleRate);
  for (let frame = 0; frame < frameCount; frame++) {
    const first = Math.floor(frame * sampleRate / FRAMES_PER_SECOND);
    const end = Math.min(channels[0].length, Math.floor((frame + 1) * sampleRate / FRAMES_PER_SECOND));
    let power = 0, lowPower = 0, count = 0;
    for (let i = first; i < end; i += stride) {
      for (let c = 0; c < channels.length; c++) {
        const sample = channels[c][i];
        lowState[c] += filter * (sample - lowState[c]);
        power += sample ** 2;
        lowPower += lowState[c] ** 2;
        count++;
      }
    }
    rms[frame] = count ? Math.sqrt(power / count) : 0;
    bass[frame] = count ? Math.sqrt(lowPower / count) : 0;
  }
  return {rms, bass};
}

function followBeats(rms, bass, floor, reference, grid) {
  const beat = 60 / grid.bpm;
  const hop = FRAMES_PER_SECOND;
  const active = i => rms[i] >= floor;
  const onset = rms.map((value, i) => i < 2 || !active(i) ? 0 :
    0.62 * Math.max(0, Math.log((bass[i] + floor) / (bass[i - 2] + floor))) +
    0.38 * Math.max(0, Math.log((value + floor) / (rms[i - 2] + floor))));
  const prominence = Math.max(0.075, 0.52 * percentile(onset, 0.89));
  const radius = Math.min(0.14, beat * 0.27);
  const accents = [];
  const markers = [];
  let correction = 0;
  for (let tick = grid.offset - beat; tick <= rms.length / hop + beat; tick += beat) {
    const guess = tick + correction;
    let best = -1;
    let score = 0;
    for (let i = Math.max(2, Math.ceil((guess - radius) * hop));
         i <= Math.min(rms.length - 1, Math.floor((guess + radius) * hop)); i++) {
      const weighted = onset[i] * (1 - 0.38 * Math.abs(i / hop - guess) / radius);
      if (weighted > score) { score = weighted; best = i; }
    }
    if (score >= prominence) {
      const time = best / hop;
      correction += 0.29 * (time - guess);
      const strength = clamp(0.50 * rms[best] / reference + 0.50 * score / (2.8 * prominence), 0, 1);
      accents.push({time, strength});
    }
    markers.push(tick + correction);
  }
  return {markers, accents, prominence};
}

export function planSong(channels, sampleRate, grid) {
  if (!grid || !channels[0]?.length) return null;
  const duration = channels[0].length / sampleRate;
  const {rms, bass} = analyzeFrames(channels, sampleRate);
  const reference = Math.max(0.002, percentile(rms, 0.85));
  const floor = Math.max(0.0015, 0.06 * reference);
  const {markers, accents, prominence} = followBeats(rms, bass, floor, reference, grid);
  const beat = 60 / grid.bpm;
  const side = beatsPerTiltSide(beat);
  const cycle = panCycleSeconds(beat, 500);
  const density = clamp(accents.length * beat / duration, 0, 1);
  const bassShare = clamp(percentile(bass, 0.80) / reference, 0, 1);
  // Sparse, gentle tracks use less travel even when their recordings are loud.
  const trackSwing = clamp(0.27 + 0.36 * density + 0.22 * bassShare + 0.15 * clamp(prominence, 0, 1), 0, 1);
  const trajectory = new Float32Array(2 * rms.length);
  const red = new Uint8Array(rms.length);
  const light = new BeatRed();
  let marker = 0;
  let nextAccent = 0;
  let section = 0;
  let recentAttack = 0;
  let lastAccentAt = -Infinity;
  let recentGap = beat;
  let tiltGap = beat;
  for (let i = 0; i < rms.length; i++) {
    const time = i / FRAMES_PER_SECOND;
    while (marker + 1 < markers.length - 1 && time >= markers[marker + 1]) marker++;
    const markerGap = markers[marker + 1] - markers[marker];
    const beatPosition = marker + clamp((time - markers[marker]) / markerGap, 0, 1);
    const accent = accents[nextAccent];
    const hit = accent !== undefined && accent.time <= time + 0.0001;
    if (hit) {
      const gap = accent.time - lastAccentAt;
      if (gap >= 0.24 && gap <= Math.min(1.15, 2.35 * beat)) recentGap = gap;
      lastAccentAt = accent.time;
      nextAccent++;
    }
    const localGap = time - lastAccentAt <= 3 * beat ? 0.67 * recentGap + 0.33 * markerGap : markerGap;
    tiltGap += 0.033 * (localGap - tiltGap);
    const energy = rms[i] >= floor ? clamp(rms[i] / reference, 0, 1) : 0;
    recentAttack = hit ? Math.max(recentAttack, accent.strength) : recentAttack * 0.978;
    const activity = Math.sqrt(energy) * (0.69 + 0.31 * recentAttack);
    section += (activity - section) * 0.022;
    const fade = 0.5 * (1 - Math.cos(Math.PI * clamp(Math.min(time / 0.6, (duration - time) / 0.45), 0, 1)));
    const depth = tiltDepth(beat, side, TILT_TRAVEL_US * trackSwing * section, tiltGap) / TILT_TRAVEL_US;
    trajectory[2 * i] = fade * depth * Math.cos(Math.PI * beatPosition / side);
    trajectory[2 * i + 1] = fade * (0.65 + 0.35 * trackSwing) * (0.55 + 0.45 * section)
      * Math.sin((time - grid.offset) * 2 * Math.PI / cycle);
    const timeMs = time * 1000;
    light.update(timeMs, hit, hit ? accent.strength : 0, energy, grid.bpm, rms[i] >= floor);
    red[i] = light.levelAt(timeMs);
  }
  return {trajectory, red, accents, trackSwing, beatsPerSide: side};
}

export function sweepAt(plan, mediaMs, panRange, tiltRange) {
  const trajectory = plan.trajectory;
  const frame = clamp(mediaMs * FRAMES_PER_SECOND / 1000, 0, trajectory.length / 2 - 1);
  const first = Math.floor(frame);
  const next = Math.min(first + 1, trajectory.length / 2 - 1);
  const mix = frame - first;
  const interpolate = axis => trajectory[first * 2 + axis] * (1 - mix) + trajectory[next * 2 + axis] * mix;
  const tiltTravel = Math.min(tiltRange.max - tiltRange.center, tiltRange.center - tiltRange.min);
  return [tiltRange.center + tiltTravel * interpolate(0), 1500 + panRange * interpolate(1)];
}

export function redAt(plan, mediaMs) {
  if (mediaMs < 0) return 0;
  return plan.red[Math.floor(mediaMs * FRAMES_PER_SECOND / 1000)] ?? 0;
}

export function playbackClocks(mediaMs, speakerLeadMs, packetMs, smoothBoard, fullSweepBoard = false, tracked = false) {
  const heard = mediaMs - speakerLeadMs;
  const servoLead = tracked ? 95 : fullSweepBoard ? 230 : smoothBoard ? 300 : 330;
  return {heard, light: heard + packetMs + 12, motion: heard + packetMs + servoLead};
}
