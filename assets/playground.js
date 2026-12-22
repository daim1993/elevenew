import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { SSAOPass } from "three/addons/postprocessing/SSAOPass.js";
import * as CANNON from "cannon-es";

/* Elevé — the cube playground. Loaded only when its section is about to be seen
   (see index.html), drawn only while it is on screen, and lighter on phones. */
const wrap = document.getElementById("cubeWrap");
const asset = f => new URL(f, import.meta.url).href;
const CUBE_SFX = asset("audio/cube.wav");
const MODELS = [{ uri: asset("models/lamp.glb"), count: 3 },{ uri: asset("models/side-table.glb"), count: 2 },{ uri: asset("models/side-table-b.glb"), count: 2 }];
const COARSE = matchMedia("(pointer: coarse)").matches;
if (wrap) start();

function start(){
  if (wrap.clientWidth < 10){
    const ro = new ResizeObserver(() => { if (wrap.clientWidth > 10){ ro.disconnect(); boot(); } });
    ro.observe(wrap);
  } else { boot(); }
}

function boot(){
  let W = wrap.clientWidth, H = wrap.clientHeight;

  const renderer = new THREE.WebGLRenderer({ antialias:true, alpha:true });
  renderer.setPixelRatio(Math.min(COARSE ? 1.5 : 2, window.devicePixelRatio||1));
  renderer.setSize(W, H);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  wrap.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;


  const ARENA = 13;             // half-width of the floor
  const DEPTH = 2.8;            // half-depth of the play box
  const camera = new THREE.PerspectiveCamera(50, W/H, 0.1, 160);
  const frameView = () => { const z = 26 * Math.max(1, 1.25 / Math.min(2.4, W/H)); camera.position.set(0, 7, Math.min(40, z)); camera.lookAt(0, 3.4, 0); }; frameView();

  scene.add(new THREE.HemisphereLight(0xffffff, 0xc9d2f5, 0.85));
  const key = new THREE.DirectionalLight(0xffffff, 1.5);
  key.position.set(5, 11, 8);
  key.castShadow = true;
  key.shadow.mapSize.set(1024,1024);
  key.shadow.camera.near = 1; key.shadow.camera.far = 40;
  key.shadow.camera.left=-20; key.shadow.camera.right=20; key.shadow.camera.top=20; key.shadow.camera.bottom=-20;
  key.shadow.bias = -0.0005;
  scene.add(key);

  // invisible shadow-catching floor
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 60),
    new THREE.ShadowMaterial({ opacity:0.22 })
  );
  floor.rotation.x = -Math.PI/2;
  floor.receiveShadow = true;
  scene.add(floor);

  // ambient occlusion via SSAO post-processing
  let composer = null;
  if (!COARSE) try {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const ssao = new SSAOPass(scene, camera, W, H);
    ssao.kernelRadius = 0.7; ssao.minDistance = 0.0015; ssao.maxDistance = 0.1;
    composer.addPass(ssao);
    composer.addPass(new OutputPass()); // tone mapping + sRGB; without it everything came out nearly black
  } catch (err) { composer = null; }

  // physics
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -16, 0) });
  world.allowSleep = true;

  /* wood-tap collision sound (uploaded sample, pitch varies with impact speed) */
  var sctx=null, lastStone=0, cbuf=null, cbufLoading=false;
  function ensureCtx(){ if(!sctx){ try{ sctx=new (window.AudioContext||window.webkitAudioContext)(); }catch(e){} } if(sctx&&sctx.state==="suspended") sctx.resume(); loadBuf(); }
  function loadBuf(){ if(cbuf||cbufLoading||!sctx) return; cbufLoading=true; fetch(CUBE_SFX).then(function(r){return r.arrayBuffer();}).then(function(b){return sctx.decodeAudioData(b);}).then(function(buf){cbuf=buf;}).catch(function(){cbufLoading=false;}); }
  window.addEventListener("pointerdown",ensureCtx,true);
  function stone(v){
    if(v<4.5) return;
    if(window.__sfx && window.__sfx.isMuted && window.__sfx.isMuted()) return;
    var now=performance.now(); if(now-lastStone<38) return; lastStone=now;
    ensureCtx(); if(!cbuf) return;
    try{
      var spd=Math.min(1,(v-4.5)/11);                                  // 0 = light .. 1 = heavy slam
      var src=sctx.createBufferSource(); src.buffer=cbuf;
      // softer = higher/lighter, stronger = deeper/heavier; + random variation
      src.playbackRate.value=0.92 - spd*0.5 + (Math.random()*0.1-0.05);  // deep overall
      var vol=0.08 + Math.pow(spd,0.8)*0.5 + Math.random()*0.03;          // quieter
      var g=sctx.createGain(); g.gain.value=Math.min(0.7, vol);
      // a touch of low-end weight on the hardest hits
      if(spd>0.55){ var lp=sctx.createBiquadFilter(); lp.type="lowpass"; lp.frequency.value=1200+(1-spd)*2000; src.connect(lp); lp.connect(g); }
      else { src.connect(g); }
      g.connect(sctx.destination); src.start();
    }catch(e){}
  }
  function attachStone(b){ b.addEventListener("collide",function(e){ var v=e.contact?Math.abs(e.contact.getImpactVelocityAlongNormal()):0; stone(v); }); }
  world.solver.iterations = 12;
  const mat = new CANNON.Material("box");
  world.defaultContactMaterial = new CANNON.ContactMaterial(mat, mat, { friction:0.45, restitution:0.06 });
  world.addContactMaterial(world.defaultContactMaterial);

  function staticBox(hx,hy,hz,x,y,z){
    const b = new CANNON.Body({ type:CANNON.Body.STATIC, shape:new CANNON.Box(new CANNON.Vec3(hx,hy,hz)), material:mat });
    b.position.set(x,y,z); world.addBody(b); return b;
  }
  staticBox(40,1,40, 0,-1,0);             // ground (top at y=0)
  staticBox(1,20,8, -ARENA-1, 10, 0);     // left wall
  staticBox(1,20,8,  ARENA+1, 10, 0);     // right wall
  staticBox(8,20,1, 0,10, -DEPTH-1);      // back wall
  staticBox(8,20,1, 0,10,  DEPTH+1);      // front wall

  const tints = [0xeef0f3, 0xd2d6db, 0xc0c4ca, 0xe4e7ea, 0xaab0b8];
  const cubes = [];
  for (let i=0;i<(COARSE?22:46);i++){
    const s = 0.9 + Math.random()*0.9;
    const geo = new RoundedBoxGeometry(s, s, s, 2, s*0.01);
    const m = new THREE.MeshPhysicalMaterial({
      color: tints[i % tints.length],
      metalness: 0, roughness: 0.96,
      clearcoat: 0, envMapIntensity: 0
    });
    const mesh = new THREE.Mesh(geo, m);
    mesh.castShadow = true; mesh.receiveShadow = true;
    scene.add(mesh);

    const x = (Math.random()*2-1) * (ARENA-1.6);
    const z = (Math.random()*2-1) * (DEPTH-0.7);
    const y = 4 + i*0.8;
    const body = new CANNON.Body({
      mass: s*s*s,
      shape: new CANNON.Box(new CANNON.Vec3(s/2, s/2, s/2)),
      material: mat,
      position: new CANNON.Vec3(x, y, z),
      angularDamping: 0.25, linearDamping: 0.02,
      allowSleep:true, sleepSpeedLimit:0.25, sleepTimeLimit:0.6
    });
    body.quaternion.setFromEuler((Math.random()-0.5)*0.9,(Math.random()-0.5)*0.9,(Math.random()-0.5)*0.9);
    world.addBody(body);
    mesh.userData.body = body;
    attachStone(body); cubes.push({ mesh, body, s });
  }

  // ---- load uploaded chair model and drop a few into the scene ----
  {
    new GLTFLoader().load(asset("models/chair.glb"), function(gltf){
      var proto = gltf.scene;
      proto.traverse(function(o){ if(o.isMesh){ o.castShadow=true; o.receiveShadow=true; o.material=new THREE.MeshStandardMaterial({color:0x8b8f97, roughness:0.85, metalness:0}); } });
      var nChairs=6;
      for (let i=0;i<nChairs;i++){
        var chair=proto.clone(true);
        var b0=new THREE.Box3().setFromObject(chair), sz0=new THREE.Vector3(); b0.getSize(sz0);
        var sc=2.1/Math.max(sz0.x,sz0.y,sz0.z); chair.scale.setScalar(sc);
        var b1=new THREE.Box3().setFromObject(chair), c1=new THREE.Vector3(), sz1=new THREE.Vector3(); b1.getCenter(c1); b1.getSize(sz1);
        chair.position.sub(c1);
        var holder=new THREE.Group(); holder.add(chair);
        var x=(Math.random()*2-1)*(ARENA-2.2), z=(Math.random()*2-1)*(DEPTH-0.9), y=7+i*1.6;
        holder.position.set(x,y,z); scene.add(holder);
        var body=new CANNON.Body({
          mass: Math.max(0.6, sz1.x*sz1.y*sz1.z*6),
          shape: new CANNON.Box(new CANNON.Vec3(sz1.x/2, sz1.y/2, sz1.z/2)),
          material: mat, position: new CANNON.Vec3(x,y,z),
          angularDamping:0.3, linearDamping:0.03, allowSleep:true, sleepSpeedLimit:0.25, sleepTimeLimit:0.6
        });
        body.quaternion.setFromEuler((Math.random()-0.5)*0.9,(Math.random()-0.5)*0.9,(Math.random()-0.5)*0.9);
        world.addBody(body); attachStone(body); holder.userData.body=body; cubes.push({ mesh:holder, body:body, s:Math.max(sz1.x,sz1.y,sz1.z) });
      }
    }, undefined, function(err){ /* model failed to load -> ignore */ });
  }

  if (!COARSE){
    var gl2=new GLTFLoader();
    MODELS.forEach(function(md){
      gl2.load(md.uri, function(gltf){
        var proto=gltf.scene;
        proto.traverse(function(o){ if(o.isMesh){ o.castShadow=true; o.receiveShadow=true; o.material=new THREE.MeshStandardMaterial({color:0x8b8f97, roughness:0.85, metalness:0}); } });
        var n=md.count||2;
        for (let i=0;i<n;i++){
          var obj=proto.clone(true);
          var b0=new THREE.Box3().setFromObject(obj), sz0=new THREE.Vector3(); b0.getSize(sz0);
          var sc=2.1/Math.max(sz0.x,sz0.y,sz0.z); obj.scale.setScalar(sc);
          var b1=new THREE.Box3().setFromObject(obj), c1=new THREE.Vector3(), sz1=new THREE.Vector3(); b1.getCenter(c1); b1.getSize(sz1);
          obj.position.sub(c1);
          var holder=new THREE.Group(); holder.add(obj);
          var x=(Math.random()*2-1)*(ARENA-2.2), z=(Math.random()*2-1)*(DEPTH-0.9), y=8+i*1.7;
          holder.position.set(x,y,z); scene.add(holder);
          var body=new CANNON.Body({ mass:Math.max(0.5, sz1.x*sz1.y*sz1.z*6), shape:new CANNON.Box(new CANNON.Vec3(sz1.x/2,sz1.y/2,sz1.z/2)), material:mat, position:new CANNON.Vec3(x,y,z), angularDamping:0.3, linearDamping:0.03, allowSleep:true, sleepSpeedLimit:0.25, sleepTimeLimit:0.6 });
          body.quaternion.setFromEuler((Math.random()-0.5)*0.9,(Math.random()-0.5)*0.9,(Math.random()-0.5)*0.9);
          world.addBody(body); attachStone(body); holder.userData.body=body; cubes.push({ mesh:holder, body:body, s:Math.max(sz1.x,sz1.y,sz1.z) });
        }
      }, undefined, function(){});
    });
  }

  // dragging via ray → z=0 plane, velocity "tractor"
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const dragPlane = new THREE.Plane();
  const camDir = new THREE.Vector3();
  const hitPt = new THREE.Vector3();
  let dragBody = null;
  const target = new THREE.Vector3();

  function setNDC(e){
    const r = renderer.domElement.getBoundingClientRect();
    ndc.x = ((e.clientX - r.left)/r.width)*2 - 1;
    ndc.y = -((e.clientY - r.top)/r.height)*2 + 1;
  }
  function onDown(e){
    setNDC(e);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(cubes.map(c=>c.mesh), true);
    if (hits.length){
      var o=hits[0].object; while(o && !o.userData.body) o=o.parent;
      if(!o){ return; }
      dragBody = o.userData.body;
      dragBody.wakeUp();
      wrap.classList.add("grabbing");
      camera.getWorldDirection(camDir);
      dragPlane.setFromNormalAndCoplanarPoint(camDir.clone().negate(), hits[0].point);
      target.copy(hits[0].point);
      e.preventDefault();
    }
  }
  function onMove(e){
    if (!dragBody) return;
    setNDC(e);
    raycaster.setFromCamera(ndc, camera);
    if (raycaster.ray.intersectPlane(dragPlane, hitPt)){ target.copy(hitPt); }
    e.preventDefault();
  }
  function onUp(){ dragBody = null; wrap.classList.remove("grabbing"); }

  const el = renderer.domElement;
  if (COARSE) el.style.touchAction = "pan-y"; // the page still scrolls when a thumb lands on the cubes
  el.addEventListener("pointerdown", onDown);
  window.addEventListener("pointermove", onMove, { passive:false });
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);

  const clock = new THREE.Clock();
  var __cubeLoad=document.getElementById("cubeLoad");
  function animate(){
    if(__cubeLoad){ var _el=__cubeLoad; __cubeLoad=false; _el.style.opacity="0"; setTimeout(function(){ _el.remove(); },500); }
    const dt = Math.min(1/30, clock.getDelta());
    if (dragBody){
      dragBody.wakeUp();
      const p = dragBody.position;
      dragBody.velocity.set((target.x - p.x)*14, (target.y - p.y)*14, (target.z - p.z)*14);
      const av = dragBody.angularVelocity; av.set(av.x*0.6, av.y*0.6, av.z*0.6);
    }
    world.step(1/60, dt, 4);
    for (const c of cubes){
      c.mesh.position.copy(c.body.position);
      c.mesh.quaternion.copy(c.body.quaternion);
    }
    if (composer) composer.render(); else renderer.render(scene, camera);
    raf = visible ? requestAnimationFrame(animate) : 0;
  }
  let raf = 0, visible = true;
  const run = v => { visible = v && !document.hidden; if (visible && !raf){ clock.getDelta(); raf = requestAnimationFrame(animate); } };
  let onScreen = true;
  new IntersectionObserver(es => { onScreen = es[0].isIntersecting; run(onScreen); }).observe(wrap);
  document.addEventListener("visibilitychange", () => run(onScreen));
  raf = requestAnimationFrame(animate);

  window.addEventListener("resize", () => {
    W = wrap.clientWidth; H = wrap.clientHeight;
    if (W < 10) return;
    renderer.setSize(W, H);
    if (composer) composer.setSize(W, H);
    camera.aspect = W/H; frameView(); camera.updateProjectionMatrix();
  });
}
