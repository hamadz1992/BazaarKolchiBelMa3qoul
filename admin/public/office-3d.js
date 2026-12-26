(()=>{
"use strict";
const viewport=document.getElementById("scene-viewport");
if(!viewport||!window.THREE)return; // Keep the existing isometric scene as a fallback.
const THREE=window.THREE;
try{
 const scene=new THREE.Scene();scene.background=new THREE.Color(0x142338);scene.fog=new THREE.Fog(0x142338,30,62);
 const camera=new THREE.OrthographicCamera(-15,15,10,-10,.1,100);camera.position.set(22,25,24);camera.lookAt(0,0,0);
 const renderer=new THREE.WebGLRenderer({antialias:true,alpha:false});renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
 renderer.domElement.className="office-3d-canvas";renderer.domElement.setAttribute("aria-label","مشهد ثلاثي الأبعاد لمكتب PayZina. اسحب لتدوير الكاميرا، أو استخدم الأسهم ومفاتيح زائد وناقص. اضغط على الموظف لاختيار ملفه.");renderer.domElement.tabIndex=0;
 viewport.appendChild(renderer.domElement);
 const labels=document.createElement("div");labels.className="office-3d-labels";viewport.appendChild(labels);
 const hint=document.createElement("div");hint.className="office-3d-hint";hint.textContent="اسحب بإصبع واحد للتدوير • ضم إصبعين للتقريب أو باعد بينهما للإبعاد • اختر موظفاً لفتح ملفه";viewport.appendChild(hint);
 scene.add(new THREE.HemisphereLight(0xdceaff,0x536176,2.0));
 const sun=new THREE.DirectionalLight(0xffe5bd,2.2);sun.position.set(-10,22,14);sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);scene.add(sun);
 const mat=(color,roughness=.8)=>new THREE.MeshStandardMaterial({color,roughness});
 const floor= new THREE.Mesh(new THREE.BoxGeometry(26,.45,18),mat(0x33485d));floor.position.y=-.25;floor.receiveShadow=true;scene.add(floor);
 const grid=new THREE.GridHelper(26,26,0x62758a,0x465c72);grid.position.y=.01;scene.add(grid);
 const addBox=(parent,w,h,d,color,x,y,z,material=null)=>{const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),material||mat(color));m.position.set(x,y,z);m.castShadow=true;m.receiveShadow=true;parent.add(m);return m};
 const addCylinder=(parent,r1,r2,h,color,x,y,z)=>{const m=new THREE.Mesh(new THREE.CylinderGeometry(r1,r2,h,18),mat(color));m.position.set(x,y,z);m.castShadow=true;parent.add(m);return m};
 const wall=0x71869a;
 // Perimeter walls and internal room dividers
 addBox(scene,26,2.4,.25,wall,0,1.05,-9);
 addBox(scene,.25,2.4,18,wall,-13,1.05,0);
 addBox(scene,.25,2.4,18,wall,13,1.05,0);
 addBox(scene,26,1.4,.25,0x273b50,0,.65,9);
 // Department floor zones
 const zones=[[-8,-4,8,8,0x43566a],[1,-4,10,8,0x3d5861],[-8,4,8,8,0x4b5363],[1,4,10,8,0x40536a]];
 zones.forEach(([x,z,w,d,c])=>{const p=new THREE.Mesh(new THREE.BoxGeometry(w,.08,d),mat(c));p.position.set(x,.02,z);scene.add(p)});
 // CEO desk and meeting room
 addBox(scene,3.2,.35,1.5,0x8d7048,-9,.35,-6);
 addBox(scene,2.4,.9,.15,0x5b4935,-9,.8,-6.65);
 addBox(scene,.9,.65,.12,0x17283b,-9,1,-6.3);
 const table=addCylinder(scene,1.65,.9,.28,0x8fb4ae,1,.35,-6);table.scale.z=.72;
 for(let i=0;i<6;i++){const a=i*Math.PI/3;addCylinder(scene,.28,.28,.65,0x263b50,1+Math.cos(a)*2,.36,-6+Math.sin(a)*1.45)}
 // Plants and lounge
 [[-11,7],[11,-7],[-11,-1],[11,7]].forEach(([x,z])=>{addCylinder(scene,.42,.5,.65,0x9b704b,x,.32,z);const leaves=new THREE.Mesh(new THREE.IcosahedronGeometry(.75,1),mat(0x3c9467));leaves.position.set(x,1.25,z);leaves.castShadow=true;scene.add(leaves)});
 addBox(scene,4,.5,1.1,0x347c70,7,.35,6);addBox(scene,4,.7,.22,0x245d57,7,.85,6.5);
 const people=[
  ["ceo","المدير التنفيذي AI",-8,-2,"#d9b56e"],["cfo","المدير المالي AI",-10,1,"#72a6d9"],["sales","محلل المبيعات AI",-6,1,"#72a6d9"],
  ["inventory","مدير المخزون AI",-3,-2,"#7db99a"],["procurement","مسؤول المشتريات AI",0,-2,"#7db99a"],
  ["customers","مسؤول العملاء AI",3,-2,"#c49bd9"],["operations","مدير العمليات AI",6,-2,"#c49bd9"],
  ["data","محلل البيانات AI",9,-2,"#c49bd9"],["marketing","مسؤول التسويق AI",3,2,"#d99a8b"],
  ["sync","مراقب المزامنة AI",6,2,"#72c5c7"],["security","مسؤول الأمن AI",9,2,"#d9b56e"],["support","الدعم التقني AI",0,2,"#72c5c7"]
 ];
 const clickable=[];const tagById=new Map();
 people.forEach(([id,name,x,z,color])=>{
  const group=new THREE.Group();group.position.set(x,0,z);scene.add(group);
  addBox(group,2.15,.25,1.35,0x8b6946,0,.72,0);
  addBox(group,2,.85,.12,0x526a7b,0,.3,-.63);
  addBox(group,.85,.55,.1,0x17283b,0,1.12,-.2);
  addBox(group,.7,.08,.48,0x263b50,0,.82,-.2);
  // Stylized employee: torso, head, and desk-side chair
  addCylinder(group,.23,.29,.65,0x263b50,0,.78,.78);
  const head=new THREE.Mesh(new THREE.SphereGeometry(.25,18,14),mat(0xd6a47c));head.position.set(0,1.3,.8);head.castShadow=true;group.add(head);
  addBox(group,.62,.66,.16,Number(color.replace("#","0x")),0,.78,1.02);
  addCylinder(group,.32,.32,.45,0x37475a,0,.25,1.9);
  const marker=new THREE.Mesh(new THREE.TorusGeometry(.78,.045,8,32),mat(0x46c58a));marker.rotation.x=Math.PI/2;marker.position.set(0,.08,.55);group.add(marker);
  group.userData.agentId=id;group.traverse(o=>{if(o.isMesh)o.userData.agentId=id});clickable.push(group);
  const tag=document.createElement("button");tag.type="button";tag.className="office-3d-label";tag.textContent=name;tag.setAttribute("aria-label","فتح ملف "+name);tag.addEventListener("click",()=>select(id));labels.append(tag);tagById.set(id,tag);
 });
 function select(id){if(window.PayZinaOffice)window.PayZinaOffice.chooseAgent(id);tagById.forEach((tag,key)=>tag.classList.toggle("selected",key===id));}
 const raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2();
 let yaw=.72,pitch=.72,zoom=1,targetX=0,targetZ=0,drag=null;const activePointers=new Map();let pinch=null;
 function updateCamera(){const radius=34;camera.position.set(targetX+radius*Math.sin(yaw)*Math.cos(pitch),radius*Math.sin(pitch),targetZ+radius*Math.cos(yaw)*Math.cos(pitch));camera.lookAt(targetX,0,targetZ);const h=10/zoom;camera.left=-h*camera.aspect;camera.right=h*camera.aspect;camera.top=h;camera.bottom=-h;camera.updateProjectionMatrix();}
 function resize(){const w=Math.max(1,viewport.clientWidth),h=Math.max(1,viewport.clientHeight);renderer.setSize(w,h,false);camera.aspect=w/h;updateCamera();}
 function zoomBy(delta){zoom=Math.max(.62,Math.min(1.65,zoom+delta));updateCamera();}
 viewport.addEventListener("pointerdown",e=>{
  if(e.target.closest("button"))return;
  activePointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  viewport.setPointerCapture(e.pointerId);
  if(activePointers.size===2){
   drag=null;
   const pts=[...activePointers.values()];
   pinch={distance:Math.hypot(pts[1].x-pts[0].x,pts[1].y-pts[0].y),zoom};
  }else if(activePointers.size===1){
   drag={x:e.clientX,y:e.clientY,yaw,pitch,moved:false};
  }
 });
 viewport.addEventListener("pointermove",e=>{
  if(!activePointers.has(e.pointerId))return;
  activePointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(activePointers.size>=2){
   const pts=[...activePointers.values()];
   const distance=Math.max(1,Math.hypot(pts[1].x-pts[0].x,pts[1].y-pts[0].y));
   if(pinch){zoom=Math.max(.62,Math.min(1.65,pinch.zoom*distance/pinch.distance));updateCamera()}
   return;
  }
  if(!drag)return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if(Math.abs(dx)+Math.abs(dy)>4)drag.moved=true;
  yaw=drag.yaw-dx*.006;pitch=Math.max(.35,Math.min(1.25,drag.pitch+dy*.004));updateCamera();
 });
 const finishPointer=e=>{
  if(!activePointers.has(e.pointerId))return;
  const wasPinching=!!pinch;
  activePointers.delete(e.pointerId);
  if(wasPinching){pinch=null;drag=null;if(activePointers.size===1){const p=[...activePointers.values()][0];drag={x:p.x,y:p.y,yaw,pitch,moved:true}};return}
  if(!drag){return}
  if(!drag.moved&&activePointers.size===0){
   const r=renderer.domElement.getBoundingClientRect();pointer.x=((e.clientX-r.left)/r.width)*2-1;pointer.y=-((e.clientY-r.top)/r.height)*2+1;
   raycaster.setFromCamera(pointer,camera);const hit=raycaster.intersectObjects(clickable,true)[0];
   if(hit){let obj=hit.object;while(obj&&!obj.userData.agentId)obj=obj.parent;if(obj)select(obj.userData.agentId)}
  }
  drag=null;
 };
 viewport.addEventListener("pointerup",finishPointer);
 viewport.addEventListener("pointercancel",e=>{activePointers.delete(e.pointerId);drag=null;pinch=null});
 viewport.addEventListener("wheel",e=>{e.preventDefault();zoomBy(e.deltaY<0?.07:-.07)},{passive:false});
 renderer.domElement.addEventListener("keydown",e=>{if(e.key==="ArrowLeft"){yaw-=.08}else if(e.key==="ArrowRight"){yaw+=.08}else if(e.key==="ArrowUp"){pitch=Math.max(.35,pitch-.06)}else if(e.key==="ArrowDown"){pitch=Math.min(1.25,pitch+.06)}else if(e.key==="+"||e.key==="="){zoomBy(.08)}else if(e.key==="-"){zoomBy(-.08)}else if(e.key==="0"){yaw=.72;pitch=.72;zoom=1;targetX=0;targetZ=0}else{return}e.preventDefault();updateCamera()});
 function animate(){requestAnimationFrame(animate);const time=performance.now()*.001;clickable.forEach((g,i)=>{const bob=reduceMotion?0:Math.sin(time*1.6+i*.7)*.025;g.children[5].position.y=1.3+bob});renderer.render(scene,camera);
  people.forEach(([id],i)=>{const g=clickable[i],p=new THREE.Vector3(g.position.x,2.55,g.position.z+.8).project(camera);const rect=viewport.getBoundingClientRect();const tag=tagById.get(id);tag.style.left=((p.x+1)*.5*rect.width)+"px";tag.style.top=((1-p.y)*.5*rect.height)+"px";tag.style.display=p.z<1?"flex":"none";});
 }
 if(typeof ResizeObserver!=="undefined"){const ro=new ResizeObserver(resize);ro.observe(viewport)}else{window.addEventListener("resize",resize)}resize();const reduceMotion=window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;animate();viewport.classList.add("three-ready");
}catch(error){console.warn("PayZina 3D office fallback:",error);const canvas=viewport.querySelector(".office-3d-canvas");const labels=viewport.querySelector(".office-3d-labels");const hint=viewport.querySelector(".office-3d-hint");canvas?.remove();labels?.remove();hint?.remove();}
})();