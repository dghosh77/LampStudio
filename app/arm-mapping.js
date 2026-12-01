export const RIGHT_ARM=[12,14,16];
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const TILT_ZERO_US = 1000;
const TILT_FULL_US = 1750;
const TILT_DEGREES_PER_US = 135 / (TILT_FULL_US - TILT_ZERO_US);
const CAMERA_TILT_GAIN = 4;
export function cameraTiltRange(boardRanges) {
 const min = Math.max(TILT_ZERO_US, boardRanges?.min[0] ?? TILT_ZERO_US);
 const max = Math.min(TILT_FULL_US, boardRanges?.max[0] ?? TILT_FULL_US);
 return {min, max, center: Math.round((min + max) / 2), degreesPerUs: TILT_DEGREES_PER_US};
}
export function cameraTiltDegrees(pulse) {
 return clamp((pulse - TILT_ZERO_US) * TILT_DEGREES_PER_US, 0, 135);
}
export function armObservation(poses,aspect=4/3){
 if(poses.length!==1)return null;
 const p=poses[0];
 const visible=point=>point&&Number.isFinite(point.x)&&Number.isFinite(point.y)&&(point.visibility??0)>=.43&&point.x>=0&&point.x<=1&&point.y>=0&&point.y<=1;
 const shoulder=p[12],wrist=p[16];
 if(!visible(shoulder)||!visible(wrist))return null;
 const dx=(shoulder.x-wrist.x)*aspect, dy=shoulder.y-wrist.y;
 const length=Math.hypot(dx,dy);
 const left=p[11];
 const width=visible(left) ? Math.hypot((left.x-shoulder.x)*aspect,left.y-shoulder.y) : 0;
 if(length<Math.max(.035,width*.12))return null;
 const armAngle=Math.atan2(dy,Math.abs(dx))*180/Math.PI;
 const scale=width>=.06&&width<=.8 ? width : Math.max(.08,length/1.6);
 return {x:dx/scale,y:dy/scale,armAngle,confidence:Math.min(shoulder.visibility,wrist.visibility),points:p};
}
export class ArmMapper{
 constructor(){this.reset();}
 reset(){this.center=null;this.filtered=null;this.filteredTilt=null;this.tiltVelocity=0;}
 calibrate(observation){this.center={x:observation.x,y:observation.y,armAngle:observation.armAngle};this.filtered=[1500,1500];this.filteredTilt=null;this.tiltVelocity=0;}
 tiltAngle(observation,invert=false){
  if(!this.center||!Number.isFinite(observation?.armAngle)||!Number.isFinite(this.center.armAngle))return null;
  return (observation.armAngle-this.center.armAngle)*(invert?-1:1);
 }
 map(observation,{range=300,invertPan=false,invertTilt=false,maxRange=450,tiltOnly=false,tiltRange=cameraTiltRange(),dt=0.05}={}){
  if(!this.center||!observation)return null;
  range=clamp(range,0,Math.min(900,maxRange));
  if(tiltOnly){
   const angle=this.tiltAngle(observation,invertTilt);
   if(angle===null)return null;
   const {min,max,center}=tiltRange;
   const delta=Math.abs(angle)<.6 ? 0 : angle*CAMERA_TILT_GAIN/TILT_DEGREES_PER_US;
   const target=clamp(center+delta,min,max);
   const previous=clamp(this.filteredTilt??center,min,max);
   const maxSpeed=observation.confidence<.65 ? 480 : 760;
   const speed=clamp((target-previous)*7,-maxSpeed,maxSpeed);
   this.tiltVelocity+=clamp(speed-this.tiltVelocity,-2400*dt,2400*dt);
   const next=previous+this.tiltVelocity*dt;
   this.filteredTilt=clamp(next,min,max);
   if(this.filteredTilt!==next)this.tiltVelocity=0;
   return [Math.round(this.filteredTilt),1500];
  }
  const delta=[(observation.y-this.center.y)*(invertTilt?-1:1),(observation.x-this.center.x)*(invertPan?-1:1)];
  const targets=delta.map(v=>1500+(Math.abs(v)<.025?0:clamp(v/.45,-1,1))*range);
  const alpha=observation.confidence<.7?.16:.24;
  this.filtered=targets.map((v,i)=>this.filtered[i]+alpha*(v-this.filtered[i]));
  return this.filtered.map(v=>Math.round(clamp(v,1500-range,1500+range)));
 }
}
