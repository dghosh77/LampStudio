export const FINGER_COLORS=[[0,0,0],[255,0,0],[255,0,0],[255,0,0],[0,0,0],[0,0,0]];
export const FINGER_NAMES=['Off','Steady','Slow flash','Fast flash','Off','Off'];
export function fingerRed(count, elapsedMs) {
 if(count===1)return 255;
 if(count===2)return elapsedMs%960<480 ? 255 : 0;
 if(count===3)return elapsedMs%360<150 ? 255 : 0;
 return 0;
}
const vector = (from, to) => [to.x - from.x, to.y - from.y, to.z - from.z];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = v => Math.hypot(...v);
const distance = (a, b) => length(vector(a, b));
const MIN_JOINT_COSINE = Math.cos(20 * Math.PI / 180);
const MAX_KNUCKLE_SINE = Math.sin(25 * Math.PI / 180);
const FINGER_HOLD_MS = 160;
const MAX_FRAME_GAP_MS = 250;

function isStraight(before, joint, after) {
 const incoming = vector(before, joint);
 const outgoing = vector(joint, after);
 const segmentLengths = length(incoming) * length(outgoing);
 return segmentLengths > 0 && dot(incoming, outgoing) >= MIN_JOINT_COSINE * segmentLengths;
}

export function countFingers(hands){
 if(hands.length!==1||hands[0].length!==21)return null;
 const p = hands[0];
 if (p.some(point => !point || ![point.x, point.y, point.z].every(Number.isFinite))) return null;

 const thumbSide = vector(p[17], p[5]);
 const palmNormal = cross(thumbSide, vector(p[0], p[9]));
 const palmNormalLength = length(palmNormal);
 if (palmNormalLength === 0) return null;

 let count = 0;
 for (const base of [5, 9, 13, 17]) {
  const [knuckle, middle, distal, tip] = p.slice(base, base + 4);
  if (!isStraight(knuckle, middle, distal) || !isStraight(middle, distal, tip)) continue;

  // Allow fingers to spread sideways while excluding knuckles bent into a fist.
  const firstBone = vector(knuckle, middle);
  if (Math.abs(dot(firstBone, palmNormal)) > MAX_KNUCKLE_SINE * length(firstBone) * palmNormalLength) continue;

  // The fingertip must extend beyond the knuckle along the palm, even for a side-on hand.
  const palmDirection = vector(p[0], knuckle);
  const fingerLength = distance(knuckle, middle) + distance(middle, distal) + distance(distal, tip);
  if (dot(palmDirection, vector(knuckle, tip)) > 0.72 * length(palmDirection) * fingerLength) count++;
 }

 const [thumbBase, thumbKnuckle, thumbJoint, thumbTip, indexKnuckle] = p.slice(1, 6);
 const pinkyKnuckle = p[17];
 const palmCenter = {
  x: (indexKnuckle.x + pinkyKnuckle.x) / 2,
  y: (indexKnuckle.y + pinkyKnuckle.y) / 2,
  z: (indexKnuckle.z + pinkyKnuckle.z) / 2,
 };
 const thumbLength = distance(thumbKnuckle, thumbJoint) + distance(thumbJoint, thumbTip);
 const thumbReach = distance(thumbTip, palmCenter) - distance(thumbKnuckle, palmCenter);
 const thumbTipOffset = dot(thumbSide, vector(indexKnuckle, thumbTip));
 if (isStraight(thumbBase, thumbKnuckle, thumbJoint) && isStraight(thumbKnuckle, thumbJoint, thumbTip)
     && thumbReach > 0.45 * thumbLength
     && thumbTipOffset >= -0.10 * length(thumbSide) * thumbLength) count++;
 return count;
}
export class FingerHold{
 constructor(){this.reset();}
 reset(){this.candidate=null;this.since=0;this.value=null;this.last=0;}
 update(count, now) {
  if (count === null || count !== this.candidate || now - this.last > MAX_FRAME_GAP_MS) {
   this.candidate = count;
   this.since = now;
  }
  if (count === null) return;
  if (now - this.since >= FINGER_HOLD_MS) this.value = count;
  this.last = now;
 }
 get(now){return now-this.last<900?this.value:null;}
}
