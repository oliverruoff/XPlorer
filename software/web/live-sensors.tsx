import React,{useEffect,useRef,useState} from 'react';
import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import type {ScanSample} from '../server/hardware.ts';

const centre=240;
const plotRadius=210;
const scanAngle=(index:number,yaw:number|null)=>(index-180)*Math.PI/180+(yaw??0);

function createLidarScene(host:HTMLDivElement,renderer:T.WebGLRenderer){
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(49,1,.01,40);
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  host.append(renderer.domElement);
  const controls=new OrbitControls(camera,renderer.domElement);
  controls.maxPolarAngle=Math.PI*.48;
  controls.minDistance=.2;
  controls.maxDistance=15;
  // Robot forward is +X; put the camera behind it, looking along the scan plane.
  camera.position.set(-1.25,1.1,0);
  controls.update();

  const grid=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({transparent:true,opacity:.22}));
  const positions=new T.BufferAttribute(new Float32Array(360*3),3).setUsage(T.DynamicDrawUsage);
  const cloud=new T.Points(new T.BufferGeometry().setAttribute('position',positions),
    new T.PointsMaterial({size:4,sizeAttenuation:false}));
  cloud.frustumCulled=false;
  const arrow=new T.Shape([new T.Vector2(.11,0),new T.Vector2(-.055,.052),
    new T.Vector2(-.032,0),new T.Vector2(-.055,-.052)]);
  const robot=new T.Mesh(new T.ShapeGeometry(arrow).rotateX(-Math.PI/2),new T.MeshBasicMaterial({color:0x239dd0}));
  robot.position.y=.016;
  scene.add(grid,cloud,robot);

  const render=()=>renderer.render(scene,camera);
  controls.addEventListener('change',render);
  const resize=new ResizeObserver(()=>{
    const w=host.clientWidth,h=host.clientHeight;
    if(!w||!h)return;
    renderer.setSize(w,h);
    camera.aspect=w/h;
    camera.zoom=Math.min(1,camera.aspect);
    camera.updateProjectionMatrix();
    render();
  });
  resize.observe(host);
  let spacing=0;
  return {update(scan:ScanSample|null,radius:number,ringStep:number){
    const color=getComputedStyle(host).color;
    grid.material.color.setStyle(color);
    cloud.material.color.copy(grid.material.color);
    if(spacing!==ringStep/radius){
      spacing=ringStep/radius;
      const lines=[-1,0,0,1,0,0,0,0,-1,0,0,1];
      for(let ring=1;ring<=Math.floor(radius/ringStep);ring++){
        const r=ring*spacing;
        for(let i=0;i<64;i++){
          const a=i*Math.PI/32,b=(i+1)*Math.PI/32;
          lines.push(r*Math.cos(a),0,r*Math.sin(a),r*Math.cos(b),0,r*Math.sin(b));
        }
      }
      grid.geometry.dispose();
      grid.geometry=new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(lines,3));
    }
    let count=0;
    scan?.ranges.forEach((range,index)=>{
      if(range===null)return;
      const angle=scanAngle(index,scan.yaw),distance=range/radius;
      positions.setXYZ(count++,distance*Math.cos(angle),.012,-distance*Math.sin(angle));
    });
    positions.needsUpdate=true;
    cloud.geometry.setDrawRange(0,count);
    robot.visible=!!scan;
    render();
  },dispose(){
    resize.disconnect();controls.dispose();
    for(const object of [grid,cloud,robot]){
      object.geometry.dispose();object.material.dispose();
    }
    renderer.dispose();renderer.domElement.remove();
  }};
}

export function LidarView({scan,unavailable='Awaiting LiDAR'}:{scan:ScanSample|null;unavailable?:string}) {
  const farthest=scan?.ranges.reduce<number>((max,range)=>Math.max(max,range??0),0)??0;
  const targetRadius=farthest>0?Math.max(.5,Math.ceil(farthest*1.08*4)/4):null;
  const [heldRadius,setHeldRadius]=useState<number|null>(null);
  const host=useRef<HTMLDivElement>(null),scene=useRef<ReturnType<typeof createLidarScene>|null>(null);
  const [fallback,setFallback]=useState(false);
  useEffect(()=>{
    let renderer:T.WebGLRenderer;
    try{renderer=new T.WebGLRenderer({antialias:true,alpha:true});}catch{setFallback(true);return;}
    const current=createLidarScene(host.current!,renderer);
    scene.current=current;
    return ()=>{current.dispose();scene.current=null;};
  },[]);
  useEffect(()=>{
    // Show farther returns immediately. Wait briefly before zooming back in.
    if(targetRadius===null||heldRadius===null||targetRadius>heldRadius) {
      setHeldRadius(targetRadius);
      return;
    }
    if(targetRadius===heldRadius) return;
    const timeout=setTimeout(()=>setHeldRadius(targetRadius),800);
    return ()=>clearTimeout(timeout);
  },[targetRadius,heldRadius]);

  const radius=targetRadius===null?5:Math.max(targetRadius,heldRadius??0);
  const ringStep=radius<=1?.25:radius<=2?.5:radius<=5?1:radius<=10?2:2.5;
  useEffect(()=>scene.current?.update(scan,radius,ringStep),[scan,radius,ringStep]);
  const units=plotRadius/radius;
  const ringRadii=Array.from({length:Math.floor(radius/ringStep)},(_,index)=>(index+1)*ringStep);
  const points=fallback?scan?.ranges.flatMap((range,index)=>{
    if(range===null) return [];
    const angle=scanAngle(index,scan.yaw);
    return [`M${(centre+range*units*Math.cos(angle)).toFixed(1)} ${(centre-range*units*Math.sin(angle)).toFixed(1)}h.01`];
  }).join(' '):undefined;
  const label=scan?`Live LiDAR point cloud, ${radius} m radius`:unavailable;
  return <div className="sensor-frame lidar-frame">
    {fallback?<svg viewBox="0 0 480 480" role="img" aria-label={label}>
      <g fill="none" stroke="currentColor" opacity=".14">
        {ringRadii.map(distance=><circle key={distance} cx={centre} cy={centre} r={distance*units}/>)}
        <path d="M30 240h420M240 30v420"/>
      </g>
      <path d={points} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"/>
      <circle cx={centre} cy={centre} r="5" fill="currentColor"/>
    </svg>:<div ref={host} style={{position:'absolute',inset:0}} role="img" aria-label={label}/>}
    <span className="sensor-state">{!scan?unavailable:!farthest?'No LiDAR returns':
      `${scan.yaw===null?'Laser frame · ':''}${ringStep} m per ring`}</span>
  </div>;
}
