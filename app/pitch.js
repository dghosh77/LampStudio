// Equal-tempered note names, with A4 at 440 Hz.
const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export function noteName(frequency) {
  if (!Number.isFinite(frequency) || frequency <= 0) return null;
  const midi = Math.round(69 + 12 * Math.log2(frequency / 440));
  return `${NOTES[(midi % 12 + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

export function noteHue(note) {
  const match = /^([A-G]♯?)-?\d+$/.exec(note?.replace('#', '♯') ?? '');
  const pitchClass = match ? NOTES.indexOf(match[1]) : -1;
  // Circle of fifths: C, G, and D are adjacent on the color wheel.
  return pitchClass < 0 ? null : (pitchClass * 210) % 360;
}

export function estimatePitch(input, sampleRate) {
  const stride = Math.max(1, Math.round(sampleRate / 12000));
  const rate = sampleRate / stride;
  const samples = new Float32Array(Math.floor(input.length / stride));
  let sum = 0, squareSum = 0;
  for (let i = 0; i < samples.length; i++) {
    let average = 0;
    for (let j = 0; j < stride; j++) average += input[i * stride + j];
    samples[i] = average / stride;
    sum += samples[i];
    squareSum += samples[i] ** 2;
  }
  if (squareSum / samples.length - (sum / samples.length) ** 2 < 0.000025) return null;

  const minLag = Math.max(2, Math.floor(rate / 1600));
  const maxLag = Math.min(Math.ceil(rate / 55), Math.floor(samples.length / 2) - 1);
  if (maxLag <= minLag) return null;

  // YIN cumulative mean normalized difference, followed by a local minimum.
  const difference = new Float32Array(maxLag + 2);
  const window = samples.length - maxLag - 1;
  let cumulative = 0;
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    let squaredDifference = 0;
    for (let i = 0; i < window; i++) squaredDifference += (samples[i] - samples[i + lag]) ** 2;
    cumulative += squaredDifference;
    difference[lag] = cumulative ? squaredDifference * lag / cumulative : 1;
  }
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (difference[lag] >= 0.25 || difference[lag] > difference[lag - 1] || difference[lag] > difference[lag + 1]) continue;
    const [left, center, right] = difference.subarray(lag - 1, lag + 2);
    const curvature = left - 2 * center + right;
    const refinedLag = lag + (curvature ? 0.5 * (left - right) / curvature : 0);
    return rate / refinedLag;
  }
  return null;
}

function prominentFrequency(spectrum, sampleRate) {
  if (!spectrum) return null;
  const binWidth = sampleRate / (2 * spectrum.length);
  const first = Math.max(3, Math.ceil(150 / binWidth));
  const last = Math.min(spectrum.length - 4, Math.floor(1600 / binWidth));
  let best = -1;
  for (let bin = first; bin <= last; bin++) {
    const level = spectrum[bin];
    if (level < -58 || (best >= 0 && level < spectrum[best])) continue;
    if (level <= spectrum[bin - 1] || level <= spectrum[bin + 1]) continue;
    if (level - Math.max(spectrum[bin - 3], spectrum[bin + 3]) >= 10) best = bin;
  }
  if (best < 0) return null;

  // A clear peak above the mix can still be useful when there is no single period.
  const [left, center, right] = spectrum.subarray(best - 1, best + 2);
  const curvature = left - 2 * center + right;
  const offset = Number.isFinite(curvature) && curvature ? 0.5 * (left - right) / curvature : 0;
  return (best + offset) * binWidth;
}

export class PitchTracker {
  constructor() { this.reset(); }

  reset() {
    this.candidate = null;
    this.candidateAt = -Infinity;
    this.confirmed = null;
    this.confirmedAt = -Infinity;
  }

  update(now, samples, sampleRate, spectrum) {
    const frequency = estimatePitch(samples, sampleRate) ?? prominentFrequency(spectrum, sampleRate);
    const note = noteName(frequency);
    if (note) {
      // Two nearby estimates confirm a note, even across a short percussive gap.
      if (note === this.confirmed || (note === this.candidate && now - this.candidateAt < 280)) {
        this.confirmed = note;
        this.confirmedAt = now;
      }
      this.candidate = note;
      this.candidateAt = now;
    }
    return now - this.confirmedAt < 450 ? this.confirmed : null;
  }
}
