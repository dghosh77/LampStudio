const add=(a,b)=>a.map((v,i)=>v+b[i]),mul=(a,s)=>a.map(v=>v*s);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=a=>mul(a,1/(Math.hypot(...a)||1));
const turnBase=(p, angle)=>[
 p[0]*Math.cos(angle)+p[2]*Math.sin(angle),
 p[1],
 -p[0]*Math.sin(angle)+p[2]*Math.cos(angle)
];
export function lampPose(tiltUs=1500,panUs=1500,limits={min:[1050,1050],max:[1950,1950]},tiltRange=null){
 tiltUs=Math.max(limits.min[0],Math.min(limits.max[0],tiltUs));panUs=Math.max(limits.min[1],Math.min(limits.max[1],panUs));
 const tiltDegrees=(tiltUs-(tiltRange?.center??1500))*(tiltRange?.degreesPerUs??.1);
 const pan=(panUs-1500)*.1*Math.PI/180,tilt=tiltDegrees*Math.PI/180;
 const rotate=p=>turnBase(p,pan);
 const base=[0,34,0], elbow=rotate([0,145,20]);
 // From the front, the upper bracket leans left/right around its hinge.
 const head=add(elbow,rotate([102*Math.sin(tilt),102*Math.cos(tilt),18]));
 const normal=rotate([-.94*Math.sin(tilt),-.94*Math.cos(tilt),.34]);
 return {base,elbow,head,normal,rotate,pan:(panUs-1500)*.1,tilt:tiltDegrees};
}
export class Lamp3D{
 constructor(canvas){this.canvas=canvas;this.reset();this.last=[1500,1500];let drag=null;
  canvas.addEventListener('pointerdown',e=>{drag=[e.clientX,e.clientY];canvas.setPointerCapture(e.pointerId);});
  canvas.addEventListener('pointermove',e=>{if(drag){this.yaw+=(e.clientX-drag[0])*.009;this.pitch=Math.max(-.1,Math.min(.8,this.pitch+(e.clientY-drag[1])*.006));drag=[e.clientX,e.clientY];}});
  for(const event of ['pointerup','pointercancel'])canvas.addEventListener(event,()=>drag=null);
  canvas.addEventListener('keydown',e=>{if(e.key.startsWith('Arrow')){e.preventDefault();this.yaw+=e.key==='ArrowLeft'?-.1:e.key==='ArrowRight'?.1:0;this.pitch=Math.max(-.1,Math.min(.8,this.pitch+(e.key==='ArrowUp'?-.1:e.key==='ArrowDown'?.1:0)));}});
 }
 reset(){this.yaw=0;this.pitch=.14;}
 draw(servos,rgb,{limits=this.limits,tiltRange=null}={}){
  servos.forEach((v,i)=>{if(Number.isFinite(v)&&v>0)this.last[i]=v;});const pose=lampPose(...this.last,limits,tiltRange),cv=this.canvas;
  const r=cv.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,2);
  const width=Math.round(r.width*dpr),height=Math.round(r.height*dpr);
  if(!width||!height)return pose;
  if(cv.width!==width||cv.height!==height){cv.width=width;cv.height=height;}
  const w=cv.width,h=cv.height,scale=Math.min(w/440,h/330),ctx=cv.getContext('2d');ctx.clearRect(0,0,w,h);
  const camera=p=>{const x=p[0]*Math.cos(this.yaw)+p[2]*Math.sin(this.yaw),z=-p[0]*Math.sin(this.yaw)+p[2]*Math.cos(this.yaw);return [x,(p[1]-130)*Math.cos(this.pitch)-z*Math.sin(this.pitch),(p[1]-130)*Math.sin(this.pitch)+z*Math.cos(this.pitch)];};
  const project=p=>{const q=camera(p);return [w/2+q[0]*scale,h*.48-q[1]*scale,q[2]];};
  const faces=[];
  const poly=(points,color)=>faces.push({points,color,z:points.reduce((a,p)=>a+camera(p)[2],0)/points.length});
  const box=(center,size,color,transform=p=>p)=>{
   const [x,y,z]=size.map(n=>n/2);
   const corners=[[-x,-y,-z],[x,-y,-z],[x,y,-z],[-x,y,-z],[-x,-y,z],[x,-y,z],[x,y,z],[-x,y,z]]
    .map(point=>transform(add(center,point)));
   const sides=[[[0,1,2,3],.72],[[4,5,6,7],1],[[0,4,5,1],.58],[[3,2,6,7],1.15],[[0,3,7,4],.84],[[1,2,6,5],.94]];
   for(const [indices,shade] of sides)poly(indices.map(i=>corners[i]),color.map(c=>Math.min(255,Math.round(c*shade))));
  };
  const cylinder=(a,b,ra,rb,baseColor=[115,118,121],n=24)=>{
   const axis=unit(add(b,mul(a,-1))),u=unit(cross(axis,Math.abs(axis[1])>.9?[1,0,0]:[0,1,0])),v=cross(axis,u);
   const ring=(p,rad,i)=>add(p,add(mul(u,Math.cos(i/n*Math.PI*2)*rad),mul(v,Math.sin(i/n*Math.PI*2)*rad)));
   for(let i=0;i<n;i++){const light=.55+.4*Math.max(0,Math.cos(i/n*Math.PI*2-.8));poly([ring(a,ra,i),ring(a,ra,i+1),ring(b,rb,i+1),ring(b,rb,i)],baseColor.map(c=>Math.round(c*light)));}
   poly(Array.from({length:n},(_,i)=>ring(b,rb,i)),baseColor);poly(Array.from({length:n},(_,i)=>ring(a,ra,i)),baseColor.map(c=>c*.5));
  };
  // Fixed base, rotating lower bracket, and independently moving upper arm.
  ctx.strokeStyle='#303030';ctx.lineWidth=1;
  for(let i=-240;i<=240;i+=40){for(const ends of [[[-240,0,i],[240,0,i]],[[i,0,-240],[i,0,240]]]){const [a,b]=ends.map(project);ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.stroke();}}
  const reach=pose.head[1]/Math.max(.1,-pose.normal[1]);
  const pool=project([pose.head[0]+pose.normal[0]*reach,1,pose.head[2]+pose.normal[2]*reach]),intensity=Math.max(...rgb)/255;
  ctx.save();ctx.translate(pool[0],pool[1]);ctx.scale(1,.35);const glow=ctx.createRadialGradient(0,0,0,0,0,100*scale);glow.addColorStop(0,`rgba(${rgb.join(',')},${intensity*.65})`);glow.addColorStop(1,'transparent');ctx.fillStyle=glow;ctx.beginPath();ctx.arc(0,0,100*scale,0,Math.PI*2);ctx.fill();ctx.restore();
  box([0,7,0],[152,14,118],[130,134,139]);
  box([0,23,0],[49,20,32],[67,72,79]); // base pan servo
  box([0,36,12],[84,7,62],[166,172,178],pose.rotate);
  box([0,91,13],[29,110,14],[163,170,178],pose.rotate);
  box([0,145,18],[46,40,32],[68,74,83],pose.rotate); // upper tilt servo
  const across=(point,z)=>add(point,pose.rotate([0,0,z]));
  cylinder(across(pose.elbow,-19),across(pose.elbow,20),12,12,[185,191,199]);
  cylinder(across(pose.elbow,15),across(pose.head,0),7,7,[166,174,183]);
  const rim=add(pose.head,mul(pose.normal,14));
  cylinder(pose.head,rim,25,30,[174,178,184]);
  cylinder(rim,add(rim,mul(pose.normal,2)),28,28,rgb);
  faces.sort((a,b)=>a.z-b.z).forEach(f=>{ctx.beginPath();f.points.forEach((p,i)=>{const q=project(p);i?ctx.lineTo(q[0],q[1]):ctx.moveTo(q[0],q[1]);});ctx.closePath();ctx.fillStyle=`rgb(${f.color.join(',')})`;ctx.fill();ctx.strokeStyle='#0002';ctx.lineWidth=.5;ctx.stroke();});
  return pose;
 }
}
