(()=>{
"use strict";
const viewport=document.getElementById("scene-viewport");
if(!viewport||!window.THREE)return;
const THREE=window.THREE;
try{
 const scene=new THREE.Scene();
 scene.background=new THREE.Color(0x0b1220);
 scene.fog=new THREE.Fog(0x0b1220,38,78);
 const camera=new THREE.OrthographicCamera(-15,15,10,-10,.1,120);
 const renderer=new THREE.WebGLRenderer({antialias:true,alpha:false});
 renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
 renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
 renderer.outputEncoding=THREE.sRGBEncoding;
 renderer.domElement.className="office-3d-canvas";
 renderer.domElement.setAttribute("aria-label","مكتب PayZina ثلاثي الأبعاد. اسحب لتدوير المشهد، وضم إصبعين للتقريب أو الإبعاد، واختر موظفاً لفتح ملفه.");
 renderer.domElement.tabIndex=0;viewport.appendChild(renderer.domElement);
 const labels=document.createElement("div");labels.className="office-3d-labels";viewport.appendChild(labels);
 const hint=document.createElement("div");hint.className="office-3d-hint";hint.textContent="اسحب للتدوير • ضم إصبعين للتقريب والإبعاد • اختر موظفاً لفتح ملفه";viewport.appendChild(hint);
 const hemi=new THREE.HemisphereLight(0xffffff,0x8294a8,.65);scene.add(hemi);
 const sun=new THREE.DirectionalLight(0xffffff,1.05);sun.position.set(-12,24,15);sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);scene.add(sun);
 const mat=(color,roughness=.82)=>new THREE.MeshStandardMaterial({color,roughness});
 const wood=0x765039, blue=0x2864a8, wall=0x26384d, navy=0x101a2a, green=0x28734d;
 const box=(parent,w,h,d,color,x,y,z)=>{const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat(color));m.position.set(x,y,z);m.castShadow=true;m.receiveShadow=true;parent.add(m);return m};
 const cyl=(parent,r1,r2,h,color,x,y,z)=>{const m=new THREE.Mesh(new THREE.CylinderGeometry(r1,r2,h,20),mat(color));m.position.set(x,y,z);m.castShadow=true;m.receiveShadow=true;parent.add(m);return m};
 const sphere=(parent,r,color,x,y,z)=>{const m=new THREE.Mesh(new THREE.SphereGeometry(r,16,12),mat(color));m.position.set(x,y,z);m.castShadow=true;parent.add(m);return m};
 // Full office floor: light blue work zone and warm timber recreation / lounge zone.
 box(scene,28,.45,20,0x1b2b40,0,-.25,0);
 box(scene,28,.08,7,0x344052,0,.015,6.5);
 // Perimeter walls and dark navy skirting.
 box(scene,28,2.1,.22,wall,0,1,-10);
 box(scene,.22,2.1,20,wall,-14,1,0);
 box(scene,.22,2.1,20,wall,14,1,0);
 box(scene,28,.55,.22,navy,0,.27,10);
 // Internal partitions, windows and blue accent panels.
 box(scene,.16,1.65,8,wall,0,.82,-6);
 box(scene,9,.16,.16,wall,-9,1.05,-2);
 box(scene,9,.16,.16,wall,9,1.05,-2);
 for(let x=-11;x<=11;x+=5.5){box(scene,2.7,1.05,.08,0x7ab8ff,x,1.25,-9.86);box(scene,2.85,.12,.18,blue,x,1.85,-9.78)}
 // Main executive offices.
 const executiveOffice=(x,z,accent)=>{
   box(scene,5.5,.13,4.6,0x26384d,x,.04,z);
   box(scene,5.5,1.25,.16,accent,x, .63,z-2.25);
   box(scene,.16,1.25,4.6,accent,x-2.67,.63,z);
   box(scene,2.7,.28,1.35,wood,x,.42,z+.2);
   box(scene,2.3,.72,.14,0x6b4a32,x,.82,z-.48);
   box(scene,.9,.62,.12,navy,x,.98,z-.28);
   box(scene,.55,.1,.34,blue,x,.84,z-.25);
   cyl(scene,.28,.28,.52,navy,x,.28,z+1.18);
   sphere(scene,.42,0xe3e8ef,x,1.48,z+1.1);
 };
 executiveOffice(-9,-6,blue);
 executiveOffice(9,-6,0x6b4a32);
 // Department desk clusters in the central workspace.
 const people=[
  ["ceo","المدير التنفيذي AI",-10,-1,"#1f5fd1"],
  ["cfo","المدير المالي AI",-6,-1,"#1f5fd1"],
  ["sales","محلل المبيعات AI",-2,-1,"#1f5fd1"],
  ["inventory","مدير المخزون AI",2,-1,"#2f8f4e"],
  ["procurement","مسؤول المشتريات AI",6,-1,"#2f8f4e"],
  ["customers","مسؤول العملاء AI",10,-1,"#1f5fd1"],
  ["operations","مدير العمليات AI",-10,3,"#1f5fd1"],
  ["data","محلل البيانات AI",-6,3,"#1f5fd1"],
  ["marketing","مسؤول التسويق AI",-2,3,"#2f8f4e"],
  ["sync","مراقب المزامنة AI",2,3,"#2f8f4e"],
  ["security","مسؤول الأمن AI",6,3,"#1f5fd1"],
  ["support","الدعم التقني AI",10,3,"#1f5fd1"]
 ];
 const clickable=[],tagById=new Map(),employeeStates=new Map();
 people.forEach(([id,name,x,z,color])=>{
   const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
   box(g,1.9,.22,1.18,0x52677b,0,.72,0);
   box(g,1.72,.7,.1,0x26384d,0,.32,-.53);
   box(g,.72,.48,.08,navy,0,1.08,-.18);
   box(g,.58,.07,.38,0x4a78a8,0,.82,-.18);
   cyl(g,.22,.28,.62,navy,0,.76,.66);
   const head=sphere(g,.23,0xd9a47c,0,1.28,.72);g.userData.head=head;
   box(g,.58,.78,.14,Number(color.replace("#","0x")),0,.73,.92);
   cyl(g,.3,.3,.42,0x6b4a32,0,.23,1.65);
   const ring=new THREE.Mesh(new THREE.TorusGeometry(.72,.055,8,36),mat(green));
   ring.rotation.x=Math.PI/2;ring.position.set(0,.08,.35);g.add(ring);
   g.userData.agentId=id;g.traverse(o=>{if(o.isMesh)o.userData.agentId=id});
   clickable.push(g);employeeStates.set(id,{active:true,ring,tag:null,name});
   const tag=document.createElement("button");tag.type="button";tag.className="office-3d-label";tag.textContent=name;
   tag.setAttribute("aria-label","فتح ملف "+name);tag.addEventListener("click",()=>select(id));
   labels.append(tag);tagById.set(id,tag);employeeStates.get(id).tag=tag;
 });
 const taskStateColors={idle:green,new:0x8b5cf6,in_progress:0xe5ad54,pending_approval:0x60a5fa,failed:0xef6b73,completed:green};
 if(window.PayZinaOffice){
   window.PayZinaOffice.setAgentTaskState=(id,status)=>{
     const state=employeeStates.get(id);if(!state)return;
     state.taskStatus=Object.prototype.hasOwnProperty.call(taskStateColors,status)?status:"idle";
     state.ring.material.color.set(taskStateColors[state.taskStatus]);
     state.tag.dataset.taskState=state.taskStatus;
     state.tag.title=({idle:"لا توجد مهمة نشطة",new:"مهمة جديدة",in_progress:"قيد التنفيذ",pending_approval:"بانتظار موافقة المدير",failed:"فشلت المهمة",completed:"مهمة منتهية"})[state.taskStatus];
   };
 }
 // Recreation zone: game table, seating and floor markings.
 box(scene,5.6,.12,4.6,0x26384d,-8,.06,6.6);
 box(scene,2.6,.22,1.35,0x15803d,-8,.82,6.6);
 box(scene,2.7,.08,.08,0x9aabc0,-8,.98,6.6);
 box(scene,.07,.28,1.35,0x9aabc0,-8,.98,6.6);
 for(const x of [-10.3,-5.7])for(const z of [5.3,7.9]){box(scene,.55,.5,.55,blue,x,.25,z);box(scene,.12,.7,.12,wood,x,.6,z)}
 // Coffee lounge: wood counter, cups, tables, chairs and plants.
 box(scene,5.6,.12,4.6,0x344052,8,.06,6.6);
 box(scene,3.2,1,.72,wood,8,.52,5.1);box(scene,3.3,.12,.82,0x71849a,8,1.08,5.1);
 for(const x of [7.1,8,8.9]){cyl(scene,.13,.13,.22,0xd7e0ea,x,1.24,5.1);cyl(scene,.08,.08,.1,blue,x,1.39,5.1)}
 cyl(scene,.72,.72,.18,wood,7.1,.68,7.5);cyl(scene,.08,.08,.66,wood,7.1,.34,7.5);
 for(const x of [6.1,8.1]){cyl(scene,.26,.26,.42,blue,x,.25,7.5)}
 [[11,8],[-12,8],[-12,-1],[12,-1]].forEach(([x,z])=>{cyl(scene,.28,.34,.45,wood,x,.22,z);sphere(scene,.55,green,x,.82,z)});
 function select(id){if(window.PayZinaOffice)window.PayZinaOffice.chooseAgent(id);tagById.forEach((tag,key)=>tag.classList.toggle("selected",key===id));}
 const actions=document.querySelectorAll("[data-office-action]");
 actions.forEach(button=>button.addEventListener("click",()=>{
   const active=button.dataset.officeAction==="start";
   employeeStates.forEach(state=>{
     state.active=active;state.ring.material.color.set(state.taskStatus&&state.taskStatus!=="idle"?taskStateColors[state.taskStatus]:(active?green:0x8b93a7));
     state.tag.classList.toggle("inactive",!active);
     state.tag.title=active?"حالة العرض: يعمل":"حالة العرض: متوقف";
   });
   actions.forEach(b=>b.setAttribute("aria-pressed",String(b===button)));
 }));
 let yaw=.72,pitch=.72,zoom=1,targetX=0,targetZ=0,goalX=0,goalZ=0,goalZoom=1,drag=null,pinch=null;
 const activePointers=new Map(),raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2();
 const views={
  manager:{x:-9,z:-6,zoom:1.42},
  assistant:{x:9,z:-6,zoom:1.42},
  play:{x:-8,z:6.4,zoom:1.48},
  coffee:{x:8,z:6.4,zoom:1.48},
  all:{x:0,z:0,zoom:.9}
 };
 document.querySelectorAll("[data-office-view]").forEach(button=>button.addEventListener("click",()=>{
   const view=views[button.dataset.officeView];if(!view)return;
   goalX=view.x;goalZ=view.z;goalZoom=view.zoom;
   document.querySelectorAll("[data-office-view]").forEach(b=>b.classList.toggle("active",b===button));
 }));
 function updateCamera(){
   camera.position.set(targetX+36*Math.sin(yaw)*Math.cos(pitch),36*Math.sin(pitch),targetZ+36*Math.cos(yaw)*Math.cos(pitch));
   camera.lookAt(targetX,0,targetZ);
   const h=10/zoom;camera.left=-h*camera.aspect;camera.right=h*camera.aspect;camera.top=h;camera.bottom=-h;camera.updateProjectionMatrix();
 }
 function resize(){const w=Math.max(1,viewport.clientWidth),h=Math.max(1,viewport.clientHeight);renderer.setSize(w,h,false);camera.aspect=w/h;updateCamera();}
 function zoomBy(delta){zoom=Math.max(.58,Math.min(1.75,zoom+delta));goalZoom=zoom;updateCamera();}
 viewport.addEventListener("pointerdown",e=>{
   if(e.target.closest("button"))return;
   activePointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
   try{viewport.setPointerCapture(e.pointerId)}catch{/* Pointer capture is optional on unsupported browsers. */}
   if(activePointers.size===2){drag=null;const p=[...activePointers.values()];pinch={distance:Math.max(1,Math.hypot(p[1].x-p[0].x,p[1].y-p[0].y)),zoom};}
   else if(activePointers.size===1)drag={x:e.clientX,y:e.clientY,yaw,pitch,moved:false};
 });
 viewport.addEventListener("pointermove",e=>{
   if(!activePointers.has(e.pointerId))return;
   activePointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
   if(activePointers.size>=2){const p=[...activePointers.values()];const distance=Math.max(1,Math.hypot(p[1].x-p[0].x,p[1].y-p[0].y));if(pinch){zoom=Math.max(.58,Math.min(1.75,pinch.zoom*distance/pinch.distance));goalZoom=zoom;updateCamera()}return;}
   if(!drag)return;
   const dx=e.clientX-drag.x,dy=e.clientY-drag.y;if(Math.abs(dx)+Math.abs(dy)>4)drag.moved=true;
   yaw=drag.yaw-dx*.006;pitch=Math.max(.32,Math.min(1.28,drag.pitch+dy*.004));updateCamera();
 });
 const finishPointer=e=>{
   if(!activePointers.has(e.pointerId))return;
   const wasPinching=!!pinch;activePointers.delete(e.pointerId);
   if(wasPinching){pinch=null;drag=null;if(activePointers.size===1){const p=[...activePointers.values()][0];drag={x:p.x,y:p.y,yaw,pitch,moved:true};}return;}
   if(drag&&!drag.moved&&activePointers.size===0){
     const r=renderer.domElement.getBoundingClientRect();pointer.x=((e.clientX-r.left)/r.width)*2-1;pointer.y=-((e.clientY-r.top)/r.height)*2+1;
     raycaster.setFromCamera(pointer,camera);const hit=raycaster.intersectObjects(clickable,true)[0];
     if(hit){let obj=hit.object;while(obj&&!obj.userData.agentId)obj=obj.parent;if(obj)select(obj.userData.agentId);}
   }
   drag=null;
 };
 viewport.addEventListener("pointerup",finishPointer);
 viewport.addEventListener("pointercancel",e=>{activePointers.delete(e.pointerId);drag=null;pinch=null;});
 viewport.addEventListener("wheel",e=>{e.preventDefault();zoomBy(e.deltaY<0?.07:-.07);},{passive:false});
 renderer.domElement.addEventListener("keydown",e=>{
   if(e.key==="ArrowLeft")yaw-=.08;else if(e.key==="ArrowRight")yaw+=.08;
   else if(e.key==="ArrowUp")pitch=Math.max(.32,pitch-.06);else if(e.key==="ArrowDown")pitch=Math.min(1.28,pitch+.06);
   else if(e.key==="+"||e.key==="=")zoomBy(.08);else if(e.key==="-")zoomBy(-.08);
   else if(e.key==="0"){goalX=targetX=0;goalZ=targetZ=0;zoom=goalZoom=.9;yaw=.72;pitch=.72;}
   else return;e.preventDefault();updateCamera();
 });
 const reduceMotion=window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
 const project=(x,y,z)=>new THREE.Vector3(x,y,z).project(camera);
 function animate(){
   requestAnimationFrame(animate);
   const time=performance.now()*.001;
   if(!reduceMotion){targetX+=(goalX-targetX)*.075;targetZ+=(goalZ-targetZ)*.075;zoom+=(goalZoom-zoom)*.075;}
   updateCamera();
   clickable.forEach((g,i)=>{g.userData.head.position.y=1.28+(reduceMotion?0:Math.sin(time*1.6+i*.7)*.025);});
   renderer.render(scene,camera);
   const rect=viewport.getBoundingClientRect();
   people.forEach(([id],i)=>{
     const g=clickable[i],p=project(g.position.x,2.55,g.position.z+.8),tag=tagById.get(id);
     tag.style.left=((p.x+1)*.5*rect.width)+"px";tag.style.top=((1-p.y)*.5*rect.height)+"px";tag.style.display=p.z<1?"flex":"none";
   });
 }
 if(typeof ResizeObserver!=="undefined"){const ro=new ResizeObserver(resize);ro.observe(viewport);}else window.addEventListener("resize",resize);
 resize();document.querySelector('[data-office-view="all"]')?.classList.add("active");animate();viewport.classList.add("three-ready");
}catch(error){console.warn("PayZina 3D office:",error);viewport.querySelector(".office-3d-canvas")?.remove();viewport.querySelector(".office-3d-labels")?.remove();viewport.querySelector(".office-3d-hint")?.remove();}
})();