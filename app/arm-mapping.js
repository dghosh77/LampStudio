export const RIGHT_ARM=[12,14,16];
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const TILT_ZERO_US = 1000;
const TILT_FULL_US = 1750;
const TILT_DEGREES_PER_US = 135 / (TILT_FULL_US - TILT_ZERO_US);
const CAMERA_TILT_GAIN = 1.65;
export function cameraTiltRange(boardRanges) {
 const min = Math.max(TILT_ZERO_US, boardRanges?.min[0] ?? TILT_ZERO_US);
 const max = Math.min(TILT_FULL_US, boardRanges?.max[0] ?? TILT_FULL_US);
 return {min, max, center: Math.round((min + max) / 2), degreesPerUs: TILT_DEGREES_PER_US};
}
export function cameraTiltDegrees(pulse) {
 return clamp((pulse - TILT_ZERO_US) * TILT_DEGREES_PER_US, 0, 135);
}
export function armObservation(poses, aspect = 4/3) {
 const visible = point => point && point.visibility >= .43
  && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
 if (poses.length !== 1 || !Number.isFinite(aspect) || aspect <= 0) return null;
 const [shoulder, elbow, wrist] = RIGHT_ARM.map(index => poses[0][index]);
 if (![shoulder, elbow, wrist].every(visible)) return null;
 // Use the mirrored camera coordinates so wrist movement to screen right is positive.
 const upperX = (elbow.x - shoulder.x) * aspect, upperY = elbow.y - shoulder.y;
 const forearmX = (elbow.x - wrist.x) * aspect, forearmY = elbow.y - wrist.y;
 const length = Math.hypot(upperX, upperY) * Math.hypot(forearmX, forearmY);
 if (Math.min(Math.hypot(upperX, upperY), Math.hypot(forearmX, forearmY)) < .035) return null;
 const elbowAngle = Math.acos(clamp((upperX * forearmX + upperY * forearmY) / length, -1, 1)) * 180 / Math.PI;
 const armAngle = Math.atan2(forearmX, forearmY) * 180 / Math.PI;
 return {armAngle, elbowAngle, confidence: Math.min(shoulder.visibility, elbow.visibility, wrist.visibility)};
}

export function neutralArmPose(observation) {
 return Boolean(observation && observation.confidence >= .60
  && Math.abs(observation.elbowAngle - 90) <= 25 && Math.abs(observation.armAngle) <= 35);
}

export class ArmMapper {
 constructor() { this.reset(); }
 reset() { this.center = null; this.filteredTilt = null; }
 calibrate(observation) {
  if (!neutralArmPose(observation)) return false;
  this.center = observation.armAngle;
  this.filteredTilt = null;
  return true;
 }
 tiltAngle(observation, invert = false) {
  if (this.center === null || !observation) return null;
  const angle = (observation.armAngle - this.center + 540) % 360 - 180;
  return invert ? -angle : angle;
 }
 tiltTarget(observation, {invertTilt = false, tiltRange = cameraTiltRange()} = {}) {
  const {min, max, center} = tiltRange;
  const angle = this.tiltAngle(observation, invertTilt) ?? 0;
  const delta = Math.sign(angle) * Math.max(0, Math.abs(angle) - 1.5);
  const target = clamp(center + delta * CAMERA_TILT_GAIN / TILT_DEGREES_PER_US, min, max);
  const previous = clamp(this.filteredTilt ?? center, min, max);
  const blend = observation?.confidence >= .65 ? .32 : .22;
  this.filteredTilt = previous + clamp(blend * (target - previous), -24, 24);
  return Math.round(this.filteredTilt);
 }
}
