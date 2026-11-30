export const RIGHT_ARM=[12,14,16];
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
export function armObservation(poses,aspect=4/3){
 if(poses.length!==1)return null;
 const p=poses[0],ids=[11,12,16];
 if(ids.some(i=>!p[i]||!Number.isFinite(p[i].x)||!Number.isFinite(p[i].y)||(p[i].visibility??0)<.5||p[i].x<0||p[i].x>1||p[i].y<0||p[i].y>1))return null;
 const shoulder=p[12],wrist=p[16];
 const width=Math.hypot((p[11].x-shoulder.x)*aspect,p[11].y-shoulder.y);
 if(width<.06||width>.8)return null;
 const dx=(shoulder.x-wrist.x)*aspect, dy=shoulder.y-wrist.y;
 if(Math.hypot(dx,dy)<width*.15)return null;
 const armAngle=Math.atan2(dy,Math.abs(dx))*180/Math.PI;
 return {x:dx/width,y:dy/width,armAngle,confidence:Math.min(...ids.map(i=>p[i].visibility)),points:p};
}
export class ArmMapper{
 constructor(){this.reset();}
 reset(){this.center=null;this.filtered=null;}
 calibrate(observation){this.center={x:observation.x,y:observation.y,armAngle:observation.armAngle};this.filtered=[1500,1500];}
 tiltAngle(observation,invert=false){
  if(!this.center||!Number.isFinite(observation?.armAngle)||!Number.isFinite(this.center.armAngle))return null;
  return (observation.armAngle-this.center.armAngle)*(invert?-1:1);
 }
 map(observation,{range=300,invertPan=false,invertTilt=false,maxRange=450,tiltOnly=false}={}){
  if(!this.center||!observation)return null;
  range=clamp(range,0,Math.min(900,maxRange));
  if(tiltOnly){
   const angle=this.tiltAngle(observation,invertTilt);
   if(angle===null)return null;
   // The preview uses 0.1 degree per microsecond around neutral.
   const target=1500+clamp(Math.abs(angle)<1?0:angle*10,-range,range);
   const alpha=observation.confidence<.7?.2:.35;
   this.filtered=[this.filtered[0]+alpha*(target-this.filtered[0]),1500];
   return [Math.round(this.filtered[0]),1500];
  }
  const delta=[(observation.y-this.center.y)*(invertTilt?-1:1),(observation.x-this.center.x)*(invertPan?-1:1)];
  const targets=delta.map(v=>1500+(Math.abs(v)<.025?0:clamp(v/.45,-1,1))*range);
  const alpha=observation.confidence<.7?.16:.24;
  this.filtered=targets.map((v,i)=>this.filtered[i]+alpha*(v-this.filtered[i]));
  return this.filtered.map(v=>Math.round(clamp(v,1500-range,1500+range)));
 }
}
