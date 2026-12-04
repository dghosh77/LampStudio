export const FINGER_COLORS=[[0,0,0],[255,0,0],[255,0,0],[255,0,0],[0,0,0],[0,0,0]];
export const FINGER_NAMES=['Off','Steady','Slow flash','Fast flash','Off','Off'];
export const RAINBOW_FINGERS = [
 {name: 'Off', rgb: [0, 0, 0]},
 {name: 'Blue', rgb: [36, 116, 255]},
 {name: 'Purple', rgb: [143, 65, 255]},
 {name: 'Green', rgb: [24, 210, 107]},
 {name: 'Orange', rgb: [255, 123, 30]},
 {name: 'Pink', rgb: [255, 64, 156]},
];
export function fingerRed(count, elapsedMs) {
 if(count===1)return 255;
 if(count===2)return elapsedMs%960<480 ? 255 : 0;
 if(count===3)return elapsedMs%360<150 ? 255 : 0;
 return 0;
}
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,(a.z||0)-(b.z||0));
function straight(a,b,c){const u=[a.x-b.x,a.y-b.y,(a.z||0)-(b.z||0)],v=[c.x-b.x,c.y-b.y,(c.z||0)-(b.z||0)];return u.reduce((s,n,i)=>s+n*v[i],0)/(Math.hypot(...u)*Math.hypot(...v)||1)<-.55;}
export function countFingers(hands){
 if(hands.length!==1||hands[0].length!==21)return null;
 const p=hands[0];if(p.some(v=>!Number.isFinite(v.x)||!Number.isFinite(v.y)))return null;
 let count=0;
 for(const base of [5,9,13,17])if(straight(p[base],p[base+1],p[base+3])&&distance(p[base+3],p[0])>distance(p[base+1],p[0])*1.08)count++;
 if(straight(p[2],p[3],p[4])&&distance(p[4],p[5])>distance(p[3],p[5])*1.1)count++;
 return count;
}
export class FingerHold{
 constructor(){this.reset();}
 reset(){this.candidate=null;this.since=0;this.value=null;this.last=0;}
 update(count,now){if(count===null)return;if(count!==this.candidate){this.candidate=count;this.since=now;}if(now-this.since>=160)this.value=count;this.last=now;}
 get(now){return now-this.last<900?this.value:null;}
}
