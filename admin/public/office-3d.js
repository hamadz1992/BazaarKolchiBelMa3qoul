(()=>{
"use strict";
const viewport=document.getElementById("scene-viewport");
if(!viewport||!window.THREE)return;
const THREE=window.THREE;
try{
 const scene=new THREE.Scene();
 scene.background=new THREE.Color(0x151c2c);
 scene.fog=new THREE.Fog(0x151c2c,48,90);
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
 const hemi=new THREE.HemisphereLight(0xffffff,0xc7d3e6,.66);scene.add(hemi);
 const sun=new THREE.DirectionalLight(0xffffff,.5);sun.position.set(-12,24,15);sun.castShadow=true;Object.assign(sun.shadow.camera,{left:-20,right:20,top:20,bottom:-20});sun.shadow.mapSize.set(2048,2048);scene.add(sun);
 const mat=(color,roughness=.82)=>new THREE.MeshStandardMaterial({color,roughness});
 const wood=0x765039, blue=0x2864a8, wall=0x26384d, navy=0x101a2a, green=0x28734d;
 const box=(parent,w,h,d,color,x,y,z)=>{const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat(color));m.position.set(x,y,z);m.castShadow=true;m.receiveShadow=true;parent.add(m);return m};
 const cyl=(parent,r1,r2,h,color,x,y,z)=>{const m=new THREE.Mesh(new THREE.CylinderGeometry(r1,r2,h,20),mat(color));m.position.set(x,y,z);m.castShadow=true;m.receiveShadow=true;parent.add(m);return m};
 const sphere=(parent,r,color,x,y,z)=>{const m=new THREE.Mesh(new THREE.SphereGeometry(r,16,12),mat(color));m.position.set(x,y,z);m.castShadow=true;parent.add(m);return m};
 const white=0xf4f7fb, floorWhite=0xe9f3fb, timber=0xd99a62, chairBlue=0x1f5fd1, dark=0x1d2740, felt=0x15803d;
 const glass=new THREE.MeshStandardMaterial({color:0x8fc4ff,transparent:true,opacity:.28,roughness:.2,depthWrite:false});
 const pane=(w,h,d,x,y,z)=>{const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),glass);m.position.set(x,y,z);scene.add(m)};
 // Bright work floor with a warm timber lounge along the back.
 box(scene,28,.45,20,white,0,-.25,0);
 box(scene,27.6,.06,13.2,floorWhite,0,0,3.2);
 box(scene,27.6,.07,6.4,timber,0,0,-6.6);
 // White perimeter walls, navy back band and blue windows.
 box(scene,28,2.2,.3,dark,0,1.05,-10);
 box(scene,28,.14,.36,white,0,2.2,-10);
 box(scene,.3,1.5,20,white,-14,.7,0);
 box(scene,.3,.55,20,white,14,.25,0);
 box(scene,28,.55,.3,white,0,.25,10);
 for(let z=-7;z<=7;z+=3.5)box(scene,.08,.85,2.2,0x5b9cf0,-13.82,.82,z);
 const plant=(x,z)=>{cyl(scene,.3,.24,.55,0x8a5a3b,x,.3,z);sphere(scene,.6,0x2f8f4e,x,1.05,z)};
 const chair=(x,z,backZ)=>{box(scene,.55,.16,.55,chairBlue,x,.45,z);box(scene,.55,.6,.12,chairBlue,x,.8,z+backZ);cyl(scene,.07,.07,.4,dark,x,.2,z)};
 const roundTable=(x,z)=>{cyl(scene,.75,.75,.12,white,x,.78,z);cyl(scene,.09,.09,.75,dark,x,.4,z);chair(x-1.15,z,0);chair(x+1.15,z,0);chair(x,z-1.05,-.24)};
 // Manager and assistant desks in the back corners.
 [-11,11].forEach(x=>{box(scene,2.6,.2,1.2,0x8a5a3b,x,.8,-7);box(scene,2.4,.7,.12,0x6b4a32,x,.4,-6.5);box(scene,.9,.55,.08,dark,x,1.2,-7.25);chair(x,-8.1,-.24)});
 // Lounge: round tables, timber frames, game table, sofa and coffee cabinet.
 [-7,-3,1].forEach(x=>{roundTable(x,-7.6);box(scene,.12,2.6,.12,0x6b4a32,x-1.5,1.3,-9.3);box(scene,.12,2.6,.12,0x6b4a32,x+1.5,1.3,-9.3);box(scene,3.12,.12,.12,0x6b4a32,x,2.6,-9.3)});
 box(scene,2.8,.55,1.5,0x6b4a32,4.6,.35,-6);box(scene,2.6,.12,1.3,felt,4.6,.68,-6);
 box(scene,4.2,.5,1.1,chairBlue,7.6,.3,-4.4);box(scene,4.2,.85,.28,chairBlue,7.6,.8,-3.9);
 box(scene,1.3,1.6,.9,dark,8,.8,-8.8);cyl(scene,.14,.14,.26,white,8,1.75,-8.8);
 [[-13,-9],[-5,-9.2],[3,-9.2],[13,-9],[13,9],[-13,9]].forEach(([x,z])=>plant(x,z));
 // Low glass partitions between the desks.
 for(const z of [.3,5.3])for(let x=-12;x<=12;x+=4)pane(.08,1.15,3,x,.62,z);
 // Department desk clusters in the central workspace.
 const people=[
  ["ceo","المنسق AI",-10,0],
  ["cfo","المحلل المالي AI",-6,0],
  ["sales","محلل المبيعات AI",-2,0],
  ["inventory","مدير المخزون AI",2,0],
  ["procurement","مسؤول المشتريات AI",6,0],
  ["customers","مسؤول العملاء AI",10,0],
  ["operations","مدير العمليات AI",-10,5],
  ["data","محلل البيانات AI",-6,5],
  ["marketing","مسؤول التسويق AI",-2,5],
  ["sync","مراقب المزامنة AI",2,5],
  ["security","مسؤول الأمن AI",6,5],
  ["support","محلل الأخطاء AI",10,5]
 ];
 const clickable=[],tagById=new Map(),employeeStates=new Map();
 // Only roles backed by real code are shown as working.
 const working=new Set(["ceo","cfo","sync"]);
 let attention=false,running=true;
 function paint(id){
   const state=employeeStates.get(id);if(!state)return;
   const on=running&&working.has(id),alert=on&&id==="sync"&&attention;
   state.ring.material.color.set(alert?0xf5b731:on?0x22c55e:0x9aa7ba);
   state.tag.classList.toggle("alert",alert);state.tag.classList.toggle("inactive",!on);
   state.status.textContent=alert?"يحتاج تدخل":on?"يعمل":running?"غير مفعّل":"متوقف";
 }
 people.forEach(([id,name,x,z])=>{
   const g=new THREE.Group();g.position.set(x,0,z);scene.add(g);
   box(g,2,.14,1.1,white,0,.8,0);
   for(const lx of [-.9,.9])box(g,.1,.75,.9,0xc3cfdf,lx,.4,0);
   box(g,.8,.52,.08,dark,0,1.22,-.2);box(g,.08,.2,.08,dark,0,.95,-.2);
   box(g,.66,.06,.3,0x52607a,0,.9,.2);
   cyl(g,.25,.3,.7,dark,0,.85,.86);
   const head=sphere(g,.24,0xe8b48a,0,1.45,.86);g.userData.head=head;
   box(g,.66,.8,.14,chairBlue,0,.85,1.2);
   cyl(g,.07,.07,.45,dark,0,.25,1.05);
   const ring=new THREE.Mesh(new THREE.TorusGeometry(1.05,.06,8,48),mat(0x22c55e));
   ring.rotation.x=Math.PI/2;ring.position.set(0,.09,.75);g.add(ring);
   g.userData.agentId=id;g.traverse(o=>{if(o.isMesh)o.userData.agentId=id});
   clickable.push(g);
   const tag=document.createElement("button");tag.type="button";tag.className="office-3d-label";
   const title=document.createElement("span");title.textContent=name.replace(/ AI$/,"");
   const status=document.createElement("small");tag.append(status,title);
   tag.setAttribute("aria-label","فتح ملف "+name);tag.addEventListener("click",()=>select(id));
   labels.append(tag);tagById.set(id,tag);employeeStates.set(id,{ring,tag,status,name});paint(id);
 });
 function select(id){if(window.PayZinaOffice)window.PayZinaOffice.chooseAgent(id);tagById.forEach((tag,key)=>tag.classList.toggle("selected",key===id));}
 window.PayZinaOffice3D={setAttention(value){attention=!!value;paint("sync");},setSyncStatus(status){
   const state=employeeStates.get("sync");if(!state)return;
   const colors={idle:0x64748b,new:0x64748b,in_progress:0x3b82f6,pending_approval:0xf59e0b,completed:0x22c55e,failed:0xef4444};
   state.tag.classList.remove("sync-idle","sync-new","sync-in_progress","sync-pending_approval","sync-completed","sync-failed");
   state.tag.classList.add("sync-"+(colors[status]!==undefined?status:"idle"));
   state.tag.title="حالة آخر مهمة لمراقب المزامنة: "+status;
 }};

 const actions=document.querySelectorAll("[data-office-action]");
 actions.forEach(button=>button.addEventListener("click",()=>{
   running=button.dataset.officeAction==="start";
   employeeStates.forEach((state,id)=>paint(id));
   actions.forEach(b=>b.setAttribute("aria-pressed",String(b===button)));
 }));
 let yaw=.72,pitch=.72,zoom=.66,targetX=0,targetZ=0,goalX=0,goalZ=0,goalZoom=.66,drag=null,pinch=null;
 const activePointers=new Map(),raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2();
 const views={
  manager:{x:-11,z:-7,zoom:1.42},
  assistant:{x:11,z:-7,zoom:1.42},
  play:{x:4.6,z:-6,zoom:1.48},
  coffee:{x:-3,z:-7.6,zoom:1.48},
  all:{x:0,z:0,zoom:.66}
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
   else if(e.key==="0"){goalX=targetX=0;goalZ=targetZ=0;zoom=goalZoom=.66;yaw=.72;pitch=.72;}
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
     const g=clickable[i],p=project(g.position.x,people[i][3]===0?2.5:2.1,g.position.z+.8),tag=tagById.get(id);
     tag.style.left=((p.x+1)*.5*rect.width)+"px";tag.style.top=((1-p.y)*.5*rect.height)+"px";tag.style.display=p.z<1?"flex":"none";
   });
 }
 if(typeof ResizeObserver!=="undefined"){const ro=new ResizeObserver(resize);ro.observe(viewport);}else window.addEventListener("resize",resize);
 resize();document.querySelector('[data-office-view="all"]')?.classList.add("active");animate();viewport.classList.add("three-ready");
}catch(error){console.warn("PayZina 3D office:",error);viewport.querySelector(".office-3d-canvas")?.remove();viewport.querySelector(".office-3d-labels")?.remove();viewport.querySelector(".office-3d-hint")?.remove();}
})();