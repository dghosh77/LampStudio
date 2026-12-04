import {clamp, redFlashDuration, sweepBeatCount} from './core.js?v=full-sweep';

const FRAMES_PER_SECOND = 50;

function planSweeps(energy, duration, grid, minimumCycle) {
  const beat = 60 / grid.bpm;
  // Keep broad sweeps on phrase boundaries even if the track is fast or counted in double time.
  const beatsPerSweep = sweepBeatCount(beat, minimumCycle);
  const cycle = beatsPerSweep * beat;
  const positions = new Float32Array(2 * energy.length);
  for (let i = 0; i < energy.length; i++) {
    const time = i / FRAMES_PER_SECOND;
    const fade = (1 - Math.cos(Math.PI * clamp(Math.min(time / 0.6, (duration - time) / 0.45), 0, 1))) / 2;
    const phase = (time - grid.offset) * 2 * Math.PI / cycle;
    positions[2 * i] = fade * (0.90 + 0.07 * energy[i]) * Math.cos(phase);
    positions[2 * i + 1] = fade * (0.76 + 0.24 * energy[i]) * Math.sin(phase);
  }
  return positions;
}

function planFlashes(rms, floor, duration, grid) {
  if (!grid) return null;
  const beat = 60 / grid.bpm;
  const flashes = [];
  const radius = Math.floor(Math.min(0.08, beat * 0.19) * FRAMES_PER_SECOND);
  for (let time = grid.offset; time < duration; time += beat) {
    const index = Math.round(time * FRAMES_PER_SECOND);
    let strongest = 0, accent = index, audible = false;
    for (let i = Math.max(2, index - radius); i <= Math.min(rms.length - 1, index + radius); i++) {
      if (rms[i] >= floor) audible = true;
      const rise = rms[i] - rms[i - 2];
      if (rise > strongest) { strongest = rise; accent = i; }
    }
    if (audible) flashes.push((strongest > floor * 0.35 ? accent / FRAMES_PER_SECOND : time) * 1000);
  }
  return {flashes, pulseMs: redFlashDuration(beat * 1000)};
}

export function planSong(channels, sampleRate, grid) {
  if (!grid || !channels[0]?.length) return null;
  const samples = channels[0].length;
  const duration = samples / sampleRate;
  const rms = new Float32Array(Math.ceil(duration * FRAMES_PER_SECOND));
  const channelGain = 1 / channels.length;
  for (let frame = 0; frame < rms.length; frame++) {
    const first = Math.floor(frame * sampleRate / FRAMES_PER_SECOND);
    const end = Math.min(samples, Math.floor((frame + 1) * sampleRate / FRAMES_PER_SECOND));
    let power = 0, count = 0;
    for (let i = first; i < end; i += 4) {
      for (const channel of channels) power += channel[i] ** 2;
      count++;
    }
    rms[frame] = count ? Math.sqrt(power * channelGain / count) : 0;
  }
  const sorted = rms.slice().sort();
  const reference = sorted[Math.floor(0.87 * (sorted.length - 1))];
  const floor = Math.max(0.0015, 0.055 * reference);
  const energy = new Float32Array(rms.length);
  let smooth = 0;
  const amount = 1 - Math.exp(-1 / (FRAMES_PER_SECOND * 0.75));
  for (let i = 0; i < rms.length; i++) {
    const level = Math.sqrt(clamp((rms[i] - floor) / Math.max(0.008, reference - floor), 0, 1));
    smooth += (level - smooth) * amount;
    energy[i] = smooth;
  }
  return {
    smooth: planSweeps(energy, duration, grid, 4.6),
    legacy: planSweeps(energy, duration, grid, 5.0),
    ...planFlashes(rms, floor, duration, grid),
  };
}

export function sweepAt(plan, mediaMs, smooth, panRange, tiltRange) {
  const trajectory = smooth ? plan.smooth : plan.legacy;
  const frame = clamp(mediaMs * FRAMES_PER_SECOND / 1000, 0, trajectory.length / 2 - 1);
  const first = Math.floor(frame);
  const next = Math.min(first + 1, trajectory.length / 2 - 1);
  const mix = frame - first;
  const interpolate = axis => trajectory[first * 2 + axis] * (1 - mix) + trajectory[next * 2 + axis] * mix;
  const tiltTravel = Math.min(tiltRange.max - tiltRange.center, tiltRange.center - tiltRange.min);
  return [tiltRange.center + tiltTravel * interpolate(0), 1500 + panRange * interpolate(1)];
}

export function flashAt(plan, mediaMs, minimumPulse = 0) {
  if (mediaMs < 0) return 0;
  let lo = 0, hi = plan.flashes.length;
  while (lo < hi) {
    const middle = (lo + hi) >> 1;
    if (plan.flashes[middle] <= mediaMs) lo = middle + 1;
    else hi = middle;
  }
  if (!lo) return 0;
  return mediaMs - plan.flashes[lo - 1] < Math.max(plan.pulseMs, minimumPulse) ? 255 : 0;
}

export function playbackClocks(mediaMs, speakerLeadMs, packetMs, smoothBoard, fullSweepBoard = false) {
  const heard = mediaMs - speakerLeadMs;
  const servoLead = fullSweepBoard ? 150 : smoothBoard ? 125 : 220;
  return {heard, light: heard + packetMs + 12, motion: heard + packetMs + servoLead};
}
