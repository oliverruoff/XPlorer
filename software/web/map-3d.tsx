import {useEffect,useRef,useState} from 'react';
import * as T from 'three';
import {loadXPlorer} from './xplorer-model.ts';
import {ribbon,walls} from './map-mesh.ts';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import type {Pose,Revision} from '../server/schema.ts';

type Point={x:number;y:number};
import type {Overlay} from '../server/changes.ts';
import {keys,layers} from './live-overlay.tsx';
type Props={onPoint?:(point:Point)=>void;compact?:boolean;overlay?:Overlay|null;light?:boolean;overview?:boolean;map:Revision;pose:Pose|null;route?:Point[];trail?:Point[]};
const world=(p:Point,h=0)=>new T.Vector3(p.x,h,-p.y);

function create(host:HTMLDivElement,map:Revision,renderer:T.WebGLRenderer,overview:boolean,light:boolean,compact:boolean){
  const {width,height,resolution:r,cells,origin}=map.grid;
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(49,1,.015,500);
  scene.background=new T.Color(light?0xf4f5f7:0x101a2b);
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  host.append(renderer.domElement);
  const controls=new OrbitControls(camera,renderer.domElement);
  controls.maxPolarAngle=Math.PI*.48;
  controls.minDistance=.36;
  const render=()=>renderer.render(scene,camera);
  controls.addEventListener('change',render);
  const sun=new T.DirectionalLight(0xfffaff,2);
  sun.position.set(3,8,4);
  scene.add(sun,new T.HemisphereLight(0xe4f7ff,0x6979ae,1.8));
  const floor=new T.PlaneGeometry().rotateX(-Math.PI/2);
  const bounds=new T.Box3();
  // Coalesce horizontal runs. Unknown space stays dark; obstacle heights are illustrative.
  scene.add(walls(map.grid,light));
  {
    const runs:T.Matrix4[]=[];
    for(let j=0;j<height;j++) for(let i=0;i<width;){
      const start=i,value=cells[j*width+i++];
      if(value<0)continue;
      while(i<width&&cells[j*width+i]===value) i++;
      const x=origin.x+start*r,z=-origin.y-j*r,w=(i-start)*r;
      bounds.expandByPoint(new T.Vector3(x,0,z));bounds.expandByPoint(new T.Vector3(x+w,0,z-r));
      if(value===0)runs.push(new T.Matrix4().makeScale(w,1,r).setPosition(x+w/2,0,z-r/2));
    }
    const mesh=new T.InstancedMesh(floor,new T.MeshStandardMaterial({color:light?0xbcc5d1:0x233349}),runs.length);
    runs.forEach((m,i)=>mesh.setMatrixAt(i,m));scene.add(mesh);
  }
  // Frame the annotated home rather than distant stray LiDAR returns in a replay.
  const rooms=map.annotations.filter(a=>a.kind==='room');
  if(overview&&rooms.length){
    bounds.setFromPoints(rooms.flatMap(room=>room.vertices.map(v=>world(v))));
    bounds.expandByScalar(.25);
  }
  for(const a of map.annotations) if(a.kind==='keep-out'||a.kind==='carpet'){
    const shape=new T.Shape(a.vertices.map(p=>new T.Vector2(p.x,p.y)));
    const learned=a.kind==='carpet'&&'learned' in a&&a.learned===true;
    const zone=new T.Mesh(new T.ShapeGeometry(shape),new T.MeshBasicMaterial({color:learned?0xffbd38:a.kind==='carpet'?0x756196:0xff6040,side:T.DoubleSide}));
    zone.rotation.x=-Math.PI/2;zone.position.y=learned?.004:a.kind==='carpet'?.003:.006;scene.add(zone);
  }
  const bot=new T.Group();scene.add(bot);
  const marker=new T.Mesh(new T.RingGeometry(.15,.18,64),new T.MeshBasicMaterial({color:light?0x2675de:0x56e5ff}));
  if(compact){
    marker.geometry.dispose();
    marker.geometry=new T.RingGeometry(.33,.48,64);
    marker.material.depthTest=false;
    marker.renderOrder=10;
  }
  marker.rotation.x=-Math.PI/2;marker.position.y=.006;bot.add(marker);
  let disposed=false;
  function release(o:T.Object3D){
    if(o instanceof T.InstancedMesh)o.dispose();
    if(o instanceof T.Mesh){o.geometry.dispose();o.material.dispose();}
  }
  void loadXPlorer().then(model=>{
    if(disposed){model.traverse(release);return;}
    bot.add(model);render();host.dataset.robot='loaded';
  }).catch(()=>{if(!disposed)host.dataset.robot='error';});
  const planned=ribbon(false),actual=ribbon(true);scene.add(planned.mesh,actual.mesh);
  let following=false,pose:Pose|null=null,previous='';
  function view(follow:boolean){
    following=follow&&!!pose;
    if(following&&pose){
      const forward=new T.Vector3(Math.cos(pose.heading),0,-Math.sin(pose.heading));
      controls.target.copy(world(pose)).addScaledVector(forward,.38);
      camera.position.copy(world(pose,.64)).addScaledVector(forward,-.93);
    }else{
      bounds.getCenter(controls.target);
      const size=bounds.getSize(new T.Vector3());
      const yaw=light?.32:0;
      const width=size.x*Math.cos(yaw)+size.z*Math.sin(yaw);
      const depth=size.z*Math.cos(yaw)+size.x*Math.sin(yaw);
      const distance=Math.max(1,width/camera.aspect,depth)*(compact?1.09:overview?1.26:1.62);
      camera.far=Math.max(500,distance*3);camera.updateProjectionMatrix();
      camera.position.copy(controls.target).add(new T.Vector3(distance*.53*Math.sin(yaw),distance,distance*.53*Math.cos(yaw)));
    }
    controls.update();render();
  }
  controls.addEventListener('start',()=>{following=false;});
  let initial=true;
  const resize=new ResizeObserver(()=>{
    const w=host.clientWidth,h=host.clientHeight;if(!w||!h)return;
    renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();
    if(initial){initial=false;view(!overview&&!!pose);}else render();
  });resize.observe(host);
  const markers=new T.Group();scene.add(markers);
  let lastLayer='';
  return {view,pick(x:number,y:number){
    const rect=renderer.domElement.getBoundingClientRect();
    const ray=new T.Raycaster();
    ray.setFromCamera(new T.Vector2(2*(x-rect.left)/rect.width-1,1-2*(y-rect.top)/rect.height),camera);
    const hit=ray.ray.intersectPlane(new T.Plane(new T.Vector3(0,1,0),0),new T.Vector3());
    return hit?{x:hit.x,y:-hit.z}:null;
  },show(layer?:Overlay|null){
    const signature=JSON.stringify(layer??null);
    if(signature===lastLayer)return;
    lastLayer=signature;markers.traverse(release);markers.clear();
    if(layer)for(const key of keys){
      const ids=layer[key];if(!ids.length)continue;
      const mesh=new T.InstancedMesh(new T.BoxGeometry(r,.16,r),new T.MeshBasicMaterial({color:layers[key][0],depthTest:false,depthWrite:false}),ids.length);
      mesh.renderOrder=10;
      ids.forEach((i,n)=>mesh.setMatrixAt(n,new T.Matrix4().makeTranslation(origin.x+(i%width+.5)*r,.09,-origin.y-(Math.floor(i/width)+.5)*r)));
      markers.add(mesh);
    }
    render();
  },update(p:Pose|null,route:Point[]=[],trail:Point[]=[]){
    const key=JSON.stringify([p,route,trail]);if(key===previous)return;previous=key;
    pose=p;bot.visible=!!p;
    if(p){bot.position.copy(world(p));bot.rotation.y=p.heading;}
    // Clip the plan behind the robot so it cannot shine through the fading trail.
    let next=0,nearest=Infinity;
    if(p&&trail.length>1)for(let i=1;i<route.length;i++){
      const a=route[i-1],b=route[i],dx=b.x-a.x,dy=b.y-a.y;
      const t=T.MathUtils.clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1),0,1);
      const d=Math.hypot(a.x+t*dx-p.x,a.y+t*dy-p.y);
      if(d<nearest){nearest=d;next=i;}
    }
    planned.update(next&&p?[p,...route.slice(next)]:route);
    actual.update(trail);
    if(following)view(!!pose);else render();
  },dispose(){
    disposed=true;resize.disconnect();controls.dispose();scene.traverse(release);
    delete host.dataset.robot;renderer.dispose();renderer.domElement.remove();
  }};
}

export default function Map3D({map,pose,onPoint,route,trail,overlay,overview=false,light=false,compact=false}:Props){
  const host=useRef<HTMLDivElement>(null),scene=useRef<ReturnType<typeof create>|null>(null);
  const [failed,setFailed]=useState(false);
  const pick=useRef(onPoint);
  useEffect(()=>{pick.current=onPoint;},[onPoint]);
  useEffect(()=>{
    const el=host.current!;
    let timer:number|undefined;
    let x=0,y=0;
    const cancel=()=>window.clearTimeout(timer);
    function start(e:PointerEvent){
      cancel();
      if(!pick.current||!e.isPrimary||e.button!==0)return;
      x=e.clientX;y=e.clientY;
      timer=window.setTimeout(()=>{
        const point=scene.current?.pick(x,y);
        if(point)pick.current?.(point);
      },600);
    }
    function move(e:PointerEvent){if(Math.hypot(e.clientX-x,e.clientY-y)>8)cancel();}
    const events=new AbortController();
    const options={signal:events.signal,capture:true};
    el.addEventListener('pointerdown',start,options);
    window.addEventListener('pointermove',move,options);
    for(const name of ['pointerup','pointercancel','blur','wheel','lostpointercapture'])window.addEventListener(name,cancel,options);
    return ()=>{cancel();events.abort();};
  },[map]);
  useEffect(()=>{
    let renderer:T.WebGLRenderer;
    try{renderer=new T.WebGLRenderer({antialias:true});}catch{setFailed(true);return;}
    const current=create(host.current!,map,renderer,overview,light,compact);scene.current=current;
    return ()=>{current.dispose();scene.current=null;};
  },[map,overview,light,compact]);
  useEffect(()=>scene.current?.show(overlay),[map,overlay,overview,light]);
  useEffect(()=>scene.current?.update(pose,route,trail),[map,pose,route,trail,overview,light,compact]);
  return <div style={{position:'relative',flex:1,minHeight:240,borderRadius:16,background:light?'#f4f5f7':'#101a2b',overflow:'hidden'}}>
    <div ref={host} onContextMenu={e=>e.preventDefault()} style={{position:'absolute',inset:0,userSelect:'none',WebkitTouchCallout:'none'}}/>
    <div style={{position:'absolute',top:6,left:6,display:'flex',gap:6}}>
      {failed?'WebGL nicht verfügbar – bitte 2D wählen.':<><button onClick={()=>scene.current?.view(false)}>Übersicht</button>
      <button disabled={!pose} onClick={()=>scene.current?.view(true)}>Folgen</button></>}
    </div>
    <small style={{position:'absolute',bottom:5,left:8,color:'white',background:'#101a2bdd'}}>Höhen schematisch · <span style={{color:'#00eeff'}}>Plan</span> · <span style={{color:'#ffb444'}}>Gefahren</span></small>
  </div>;
}
