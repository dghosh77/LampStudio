import {countFingers,FingerHold,FINGER_COLORS,FINGER_NAMES,RAINBOW_FINGERS} from './fingers.js?v=forearm-tilt';
import {armObservation,ArmMapper,neutralArmPose,RIGHT_ARM} from './arm-mapping.js?v=forearm-tilt';
export class ArmVision{
 constructor({video,canvas,status,onLoss}){
  Object.assign(this,{video,canvas,status,onLoss});this.fingerHold=new FingerHold();this.fingersEnabled=false;this.rainbowFingers=false;this.mapper=new ArmMapper();this.observation=null;this.timestamp=0;this.neutralSince=null;this.neutralAngle=null;this.running=false;this.generation=0;this.busy=false;
 }
 async start(){
  await this.stop();const generation=++this.generation;this.status('Loading camera…');
  try{
   this.worker=new Worker(new URL('./pose-worker.js',import.meta.url));
   await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Pose model load timed out')),30000);
    this.cancelLoading=()=>{clearTimeout(timer);reject(new DOMException('Camera start cancelled','AbortError'));};
    this.worker.onerror=e=>{clearTimeout(timer);reject(new Error(e.message||'Pose worker failed'));};
    this.worker.onmessage=({data})=>{if(data.type==='ready'){clearTimeout(timer);this.cancelLoading=null;resolve();}else if(data.type==='error'){clearTimeout(timer);reject(new Error(data.message));}};
    this.worker.postMessage({type:'init'});
   });
   if(generation!==this.generation)return;
   this.status('Allow camera access.');
   const stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:'user',width:{ideal:480},height:{ideal:360},frameRate:{ideal:20,max:24}}});
   if(generation!==this.generation){stream.getTracks().forEach(t=>t.stop());return;}
   this.stream=stream;this.video.srcObject=stream;await this.video.play();
   this.worker.onmessage=({data})=>{
    this.busy=false;
    if(data.type==='error'){this.status(data.message);this.onLoss();this.stop();return;}
    if(data.type!=='pose')return;
    const observation=armObservation(data.poses,this.video.videoWidth/this.video.videoHeight);
    // Keep the last usable angle through brief occlusions.
    if(observation){this.observation=observation;this.timestamp=data.timestamp;}
    else if(data.poses.length>1){this.observation=null;this.timestamp=0;}
    if (!neutralArmPose(observation)) {
      this.neutralSince = null;
      this.neutralAngle = null;
    } else if (this.neutralSince === null || Math.abs(observation.armAngle - this.neutralAngle) > 7) {
      this.neutralSince = data.timestamp;
      this.neutralAngle = observation.armAngle;
    }
    this.fingerHold.update(countFingers(data.hands||[]),data.timestamp);
    this.draw(data.poses);
    if(this.fingersEnabled)this.drawHand(data.handPoints||[],this.fingerHold.get(data.timestamp));
    this.status(observation?`Right elbow ${Math.round(observation.elbowAngle)}°`:data.poses.length>1?'One person at a time.':'Keep your right shoulder, elbow, and wrist in view.');
   };
   this.worker.onerror=()=>{this.status('Tracking stopped: worker error.');this.onLoss();this.stop();};
   stream.getVideoTracks()[0].addEventListener('ended',()=>{this.onLoss();this.stop();this.status('Camera disconnected.');});
   this.running=true;this.busy=false;let lastVideo=-1;
   this.timer=setInterval(async()=>{
    if(!this.running||this.busy||this.video.readyState<2||this.video.currentTime===lastVideo)return;
    lastVideo=this.video.currentTime;this.busy=true;const timestamp=performance.now();
    try{const bitmap=await createImageBitmap(this.video);if(!this.running||generation!==this.generation){bitmap.close();return;}this.worker.postMessage({type:'frame',bitmap,timestamp,fingers:this.fingersEnabled},[bitmap]);}
    catch{this.busy=false;this.onLoss();this.stop();this.status('Camera frame unavailable.');}
   },66);
  }catch(error){if(generation===this.generation){await this.stop();this.status(`Camera unavailable: ${error.message}`);}throw error;}
 }
 fresh(now=performance.now()){return this.running&&this.observation&&now-this.timestamp<750;}
 calibrate(){
  return this.fresh() && this.neutralSince !== null && this.timestamp - this.neutralSince >= 240
   && this.mapper.calibrate(this.observation);
 }
 tiltTarget(options){return this.mapper.tiltTarget(this.fresh() ? this.observation : null,options);}
 async stop(){
  this.generation++;const cancel=this.cancelLoading;this.cancelLoading=null;cancel?.();this.running=false;clearInterval(this.timer);this.worker?.terminate();this.worker=null;
  this.stream?.getTracks().forEach(t=>t.stop());this.stream=null;this.video.srcObject=null;
  this.observation=null;this.fingerHold.reset();this.mapper.reset();this.timestamp=0;this.neutralSince=null;this.neutralAngle=null;this.busy=false;
  this.canvas.getContext('2d').clearRect(0,0,this.canvas.width,this.canvas.height);
 }
 displayX(x, width) {
  const mirrored = this.video.parentElement.dataset.mirrored === 'true';
  return (mirrored ? 1 - x : x) * width;
 }
 drawHand(hands,fingerCount){
  if(hands.length!==1)return;const ctx=this.canvas.getContext('2d'),w=this.canvas.width,h=this.canvas.height;
  const p=hands[0],index=fingerCount??0;
  const color=this.rainbowFingers ? RAINBOW_FINGERS[index].rgb : FINGER_COLORS[index];
  const name=this.rainbowFingers ? RAINBOW_FINGERS[index].name : FINGER_NAMES[index];
  const hex='#'+color.map(v=>v.toString(16).padStart(2,'0')).join('');
  ctx.lineCap='round';ctx.lineJoin='round';ctx.strokeStyle='#fff';ctx.lineWidth=Math.max(2,w/240);
  for(const chain of [[0,1,2,3,4],[0,5,6,7,8],[5,9,10,11,12],[9,13,14,15,16],[13,17,18,19,20],[17,0]]){ctx.beginPath();chain.forEach((j,i)=>i?ctx.lineTo(this.displayX(p[j].x,w),p[j].y*h):ctx.moveTo(this.displayX(p[j].x,w),p[j].y*h));ctx.stroke();}
  for(const i of [4,8,12,16,20]){ctx.beginPath();ctx.arc(this.displayX(p[i].x,w),p[i].y*h,Math.max(5,w/100),0,Math.PI*2);ctx.fillStyle=hex;ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.stroke();}
  const anchor=p[0],label=fingerCount===null?'Hand':`${fingerCount} · ${name}`;
  ctx.font=`600 ${Math.max(13,w/34)}px system-ui`;ctx.textAlign='center';ctx.textBaseline='bottom';ctx.lineWidth=4;ctx.strokeStyle='#111';ctx.strokeText(label,this.displayX(anchor.x,w),anchor.y*h-12);ctx.fillStyle='#fff';ctx.fillText(label,this.displayX(anchor.x,w),anchor.y*h-12);
 }
 draw(poses){
  const canvas=this.canvas,w=this.video.videoWidth,h=this.video.videoHeight;canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d');ctx.clearRect(0,0,w,h);
  if(poses.length!==1)return;
  const points=poses[0],visible=points.filter(p=>p.visibility>=.65);
  if(visible.length){const xs=visible.map(p=>this.displayX(p.x,w)),ys=visible.map(p=>p.y*h);const x=Math.max(0,Math.min(...xs)-18),y=Math.max(0,Math.min(...ys)-18);ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.strokeRect(x,y,Math.min(w-x,Math.max(...xs)-x+18),Math.min(h-y,Math.max(...ys)-y+18));}
  const arm=RIGHT_ARM.map(i=>points[i]);if(arm.some(p=>!p||p.visibility<.65))return;
  ctx.strokeStyle='#fff';ctx.lineWidth=5;ctx.beginPath();arm.forEach((p,i)=>{i?ctx.lineTo(this.displayX(p.x,w),p.y*h):ctx.moveTo(this.displayX(p.x,w),p.y*h);});ctx.stroke();
  for(const p of arm){ctx.beginPath();ctx.arc(this.displayX(p.x,w),p.y*h,7,0,Math.PI*2);ctx.fillStyle='#111';ctx.fill();ctx.stroke();}
 }
}
