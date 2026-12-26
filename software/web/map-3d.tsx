import {useEffect,useRef,useState} from 'react';
import * as T from 'three';
import {loadXPlorer} from './xplorer-model.ts';
import {routeTube,trailRibbon,walls} from './map-mesh.ts';
import {mapCamera,photoGeometry} from './map-photo.ts';
import {collectMapColors} from './map-color-fill.ts';
import {textureImage,useMapTextures} from './map-textures.ts';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {Line2} from 'three/addons/lines/Line2.js';
import {LineGeometry} from 'three/addons/lines/LineGeometry.js';
import {LineMaterial} from 'three/addons/lines/LineMaterial.js';
import type {Grid,MapTexture,Pose,Revision} from '../server/schema.ts';
import {inside} from '../server/planning.ts';
import {dockApproachDistance} from '../docking.ts';

type Point={x:number;y:number};
import type {Overlay} from '../server/changes.ts';
import {keys,layers} from './live-overlay.tsx';
type Props={onDestination?:(point:Point)=>void;compact?:boolean;overlay?:Overlay|null;light?:boolean;overview?:boolean;robotView?:boolean;followRobot?:boolean;cameraView?:boolean;compareWalls?:boolean;map:Revision;pose:Pose|null;lastKnownPose?:Pose|null;route?:Point[];trail?:Point[];textureBase?:string;liveGrid?:Grid|null;textureGrid?:Grid|null};
const world=(p:Point,h=0)=>new T.Vector3(p.x,h,-p.y);

function directionRing(){
  const radius=.48,tip=.96,angle=Math.acos(radius/tip);
  const outline=new T.Shape();
  outline.absarc(0,0,radius,angle,2*Math.PI-angle,false);
  outline.lineTo(tip,0);
  outline.closePath();
  const hole=new T.Path();
  hole.absarc(0,0,.36,0,2*Math.PI,true);
  outline.holes.push(hole);
  return new T.ShapeGeometry(outline,32);
}

function create(host:HTMLDivElement,map:Revision,renderer:T.WebGLRenderer,overview:boolean,light:boolean,compact:boolean,robotView:boolean,followRobot:boolean,cameraView:boolean,compareWalls:boolean){
  const {width,height,resolution:r,cells,origin}=map.grid;
  const fov=cameraView?T.MathUtils.radToDeg(2*Math.atan(mapCamera.height/(2*mapCamera.focalPixels))):49;
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(fov,1,.015,500);
  scene.background=new T.Color(light?0xf4f5f7:compact?0x202021:0x101a2b);
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  host.append(renderer.domElement);
  const controls=new OrbitControls(camera,renderer.domElement);
  controls.enabled=!followRobot;
  controls.maxPolarAngle=Math.PI*.48;
  controls.minDistance=.36;
  const labels:{element:HTMLSpanElement;point:T.Vector3;kind?:'pin'|'poi'}[]=[];
  const render=()=>{
    renderer.render(scene,camera);
    if(!labels.length)return;
    const w=host.clientWidth,h=host.clientHeight;
    const placed:{x:number;y:number;width:number}[]=[];
    if(bot.visible){
      const center=bot.position.clone().project(camera);
      const x=(center.x+1)*w/2,y=(1-center.y)*h/2;
      if(Math.abs(center.z)<=1)placed.push({x,y,width:28});
    }
    for(const {element,point,kind} of labels){
      const p=point.clone().project(camera);
      const x=(p.x+1)*w/2,y=(1-p.y)*h/2,width=element.offsetWidth;
      if(kind==='pin'){
        element.style.visibility=Math.abs(p.z)>1?'hidden':'visible';
        element.style.transform=`translate(${x}px,${y}px) translate(-50%,-100%)`;
        placed.push({x,y:y-8,width});
        continue;
      }
      const offsets=kind==='poi'?[-30,-51,15,36]:[0,-22,22,-44,44];
      const offset=offsets.find(d=>y+d>=9&&y+d<=h-9&&!placed.some(b=>Math.abs(b.x-x)<(width+b.width)/2+3&&Math.abs(b.y-y-d)<21));
      element.style.visibility=offset===undefined||Math.abs(p.z)>1?'hidden':'visible';
      if(offset===undefined)continue;
      placed.push({x,y:y+offset,width});
      element.style.transform=`translate(${x}px,${y+offset}px) translate(-50%,-50%)`;
    }
  };
  controls.addEventListener('change',render);
  const sun=new T.DirectionalLight(0xfffaff,2);
  sun.position.set(3,8,4);
  scene.add(sun,new T.HemisphereLight(0xe4f7ff,0x6979ae,1.8));
  const bounds=new T.Box3(),raster=new T.Group();
  scene.add(raster);
  let grid=map.grid;
  let baseFloor:T.InstancedMesh|null=null;
  let hasFloorFill=false;
  // Coalesce horizontal runs. Unknown space stays dark; obstacle heights are illustrative.
  function drawGrid({width,height,resolution:r,cells,origin}:Grid){
    raster.traverse(release);raster.clear();
    bounds.makeEmpty();
    raster.add(walls(grid,light,compareWalls?map.grid:undefined));
    const floor=new T.PlaneGeometry().rotateX(-Math.PI/2);
    const runs:T.Matrix4[]=[];
    for(let j=0;j<height;j++) for(let i=0;i<width;){
      const start=i,value=cells[j*width+i++];
      if(value<0)continue;
      while(i<width&&cells[j*width+i]===value) i++;
      const x=origin.x+start*r,z=-origin.y-j*r,w=(i-start)*r;
      bounds.expandByPoint(new T.Vector3(x,0,z));bounds.expandByPoint(new T.Vector3(x+w,0,z-r));
      if(value===0)runs.push(new T.Matrix4().makeScale(w,1,r).setPosition(x+w/2,0,z-r/2));
    }
    // Keep the base floor behind room fills even at grazing camera angles.
    const material=new T.MeshStandardMaterial({color:light?0xbcc5d1:compact?0x343435:0x233349,
      polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1});
    const mesh=new T.InstancedMesh(floor,material,runs.length);
    baseFloor=mesh;
    mesh.visible=!hasFloorFill;
    runs.forEach((m,i)=>mesh.setMatrixAt(i,m));raster.add(mesh);
  }
  drawGrid(grid);
  // Frame the annotated home rather than distant stray LiDAR returns in a replay.
  const rooms=map.annotations.filter(a=>a.kind==='room');
  for(const [index,room] of rooms.entries()){
    const hue=(210+index*137.508)%360;
    const color=`hsl(${hue}, 65%, ${light?43:68}%)`;
    const ring=[...room.vertices,room.vertices[0]].flatMap(p=>[p.x,.013,-p.y]);
    for(const [ink,linewidth,opacity,order] of [['#172231',4,.5,4],[color,2,.86,5]] as const){
      const line=new Line2(new LineGeometry().setPositions(ring),
        new LineMaterial({color:ink,linewidth,opacity,transparent:true,depthWrite:false,alphaToCoverage:true}));
      line.renderOrder=order;scene.add(line);
    }
    if(cameraView)continue;
    const center=room.vertices.reduce((sum,p)=>({x:sum.x+p.x/room.vertices.length,y:sum.y+p.y/room.vertices.length}),{x:0,y:0});
    const label=document.createElement('span');
    label.className='easy-label map-room-label';label.textContent=room.name;
    label.style.setProperty('--room-color',color);
    host.append(label);
    labels.push({element:label,point:world(inside(center,room.vertices)?center:room.arrival,.04)});
  }
  if(compact){
    const pinned=map.annotations.filter(a=>a.kind==='poi'||a.kind==='pose');
    const other=map.annotations.filter(a=>a.kind!=='room'&&a.kind!=='poi'&&a.kind!=='pose');
    for(const a of [...pinned,...other]){
      const element=document.createElement('span');
      element.className='easy-label';
      element.textContent=a.kind==='dock'?`⚡ ${a.name}`:a.name;
      host.append(element);
      const anchor='vertices' in a
        ?a.vertices.reduce((c,v)=>({x:c.x+v.x/a.vertices.length,y:c.y+v.y/a.vertices.length}),{x:0,y:0})
        :a.kind==='poi'?a.center:a.kind==='dock'?a.approach:a.pose;
      const hasPin=a.kind==='poi'||a.kind==='pose';
      const point=world(anchor,hasPin?.01:.08);
      labels.push({element,point,kind:hasPin?'poi':undefined});
      if(hasPin){
        element.classList.add('easy-poi-label');
        const pin=document.createElement('span');
        pin.className='easy-poi-pin';
        pin.setAttribute('aria-hidden','true');
        host.append(pin);
        labels.unshift({element:pin,point,kind:'pin'});
      }
    }
  }
  for(const a of map.annotations)if(a.kind==='dock'){
    const marker=new T.Group();
    marker.position.copy(world(a.approach,.035));
    marker.rotation.y=a.approach.heading;
    const red=new T.MeshBasicMaterial({color:0xf32b40,depthTest:false,depthWrite:false,side:T.DoubleSide});
    const white=new T.MeshBasicMaterial({color:0xffffff,depthTest:false,depthWrite:false,side:T.DoubleSide});
    const add=(geometry:T.BufferGeometry,material:T.Material,order:number)=>{
      const mesh=new T.Mesh(geometry,material);
      mesh.rotation.x=-Math.PI/2;
      mesh.renderOrder=order;
      marker.add(mesh);
    };
    if(a.finalApproach){
      const head=new T.Shape();
      const length=a.corner?.entryDistance??dockApproachDistance;
      head.moveTo(-length,-.025);
      head.lineTo(-.11,-.025);head.lineTo(-.11,-.072);head.lineTo(0,0);
      head.lineTo(-.11,.072);head.lineTo(-.11,.025);head.lineTo(-length,.025);
      head.closePath();
      add(new T.ShapeGeometry(head),red,12);
    }
    add(new T.CircleGeometry(.039,24),white,13);
    add(new T.CircleGeometry(.027,24),red,14);
    scene.add(marker);
  }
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
  const bot=new T.Group();bot.visible=false;scene.add(bot);
  const liveColor=light?0x2675de:0x56e5ff;
  const marker=new T.Mesh(compact?directionRing():new T.RingGeometry(.15,.18,64),new T.MeshBasicMaterial({color:liveColor}));
  if(compact){
    marker.material.depthTest=false;
    marker.renderOrder=10;
  }
  marker.rotation.x=-Math.PI/2;marker.position.y=.006;bot.add(marker);
  let disposed=false,stale=false,model:T.Group|undefined;
  function colorModel(){
    model?.traverse(mesh=>{
      if(mesh instanceof T.Mesh&&mesh.material instanceof T.MeshStandardMaterial)
        mesh.material.color.setHex(stale?0x808080:0xffffff);
    });
  }
  function release(o:T.Object3D){
    if(o instanceof T.InstancedMesh)o.dispose();
    if(o instanceof T.Mesh){o.geometry.dispose();o.material.dispose();}
  }
  void loadXPlorer().then(value=>{
    if(disposed){value.traverse(release);return;}
    model=value;colorModel();
     bot.add(model);render();host.dataset.robot='loaded';
  }).catch(()=>{if(!disposed)host.dataset.robot='error';});
  const planned=routeTube(),actual=trailRibbon();scene.add(planned.mesh,actual.mesh);
  let following=robotView||followRobot,pose:Pose|null=null,position:Pose|null=null,previous='';
  let focusPending=compact&&!robotView,focused=false;
  function view(){
    focused=false;
    const anchor=following?(robotView?position:pose):null;
    if(anchor){
      const forward=new T.Vector3(Math.cos(anchor.heading),0,-Math.sin(anchor.heading));
      if(cameraView){
        camera.position.copy(world(anchor,mapCamera.heightMeters)).addScaledVector(forward,mapCamera.forwardOffset);
        controls.target.copy(camera.position).add(forward);
        camera.lookAt(controls.target);render();return;
      }else{
        controls.target.copy(world(anchor)).addScaledVector(forward,followRobot?1.4:.38);
        camera.position.copy(world(anchor,followRobot?1.65:robotView?1.55:1.35)).addScaledVector(forward,robotView?-2.25:-.93);
      }
    }else{
      bounds.getCenter(controls.target);
      const size=bounds.getSize(new T.Vector3());
      const yaw=compact||light?.32:0;
      const width=size.x*Math.cos(yaw)+size.z*Math.sin(yaw);
      const depth=size.z*Math.cos(yaw)+size.x*Math.sin(yaw);
      const distance=Math.max(1,width/camera.aspect,depth)*(compact?1.09:overview?1.26:1.62);
      camera.far=Math.max(500,distance*3);camera.updateProjectionMatrix();
      camera.position.copy(controls.target).add(new T.Vector3(distance*.53*Math.sin(yaw),distance,distance*.53*Math.cos(yaw)));
    }
    controls.update();render();
  }
  controls.addEventListener('start',()=>{following=false;focusPending=false;focused=true;});
  let initial=true;
  const resize=new ResizeObserver(()=>{
    const w=host.clientWidth,h=host.clientHeight;if(!w||!h)return;
    renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();
    if(!focused&&(initial||compact)){
      if(!robotView&&!followRobot)following=!overview&&!!pose;
      view();
    }else render();
    initial=false;
  });resize.observe(host);
  const markers=new T.Group();scene.add(markers);
  let lastLayer='';
  return {showGrid(next:Grid){
    if(next===grid)return;
    grid=next;drawGrid(grid);render();
  },showTextures(photos:{revision:string;frame:MapTexture}[],projectionGrid:Grid){
    const covered=new Set<number>(), group=new T.Group();
    const textures:T.Texture[]=[];
    const loader=new T.ImageLoader();
    // The driving view shows only measured coverage. Fill the gaps in the finished view.
    const palette=!cameraView&&photos.length?collectMapColors(grid,rooms):null;
    let fill:ReturnType<ReturnType<typeof collectMapColors>['build']>=null;
    let paletteDirty=false;
    let active=true,next=0,inFlight=0,paint=0;
    function schedule(){
      if(active&&!disposed&&!paint)paint=requestAnimationFrame(batch);
    }
    function load(revision:string,frame:MapTexture){
      const geometry=photoGeometry(projectionGrid,frame.pose,covered);
      if(!geometry.index?.count){geometry.dispose();return;}
      const texture=new T.Texture();
      texture.colorSpace=T.SRGBColorSpace;
      textures.push(texture);
      const mesh=new T.Mesh(geometry,new T.MeshBasicMaterial({map:texture,side:T.DoubleSide,
        polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2}));
      mesh.visible=false;group.add(mesh);
      inFlight++;
      const finish=()=>{inFlight--;schedule();};
      loader.load(textureImage(revision,frame.id),image=>{
        if(!active||disposed)return;
        if(cameraView){
          texture.image=image;
        }else{
          const thumbnail=document.createElement('canvas');
          thumbnail.width=256;thumbnail.height=192;
          const context=thumbnail.getContext('2d',{willReadFrequently:!!palette});
          if(!context){finish();return;}
          context.drawImage(image,0,0,thumbnail.width,thumbnail.height);
          if(palette){
            palette.add(geometry,context.getImageData(0,0,thumbnail.width,thumbnail.height));
            paletteDirty=true;
          }
          texture.image=thumbnail;texture.generateMipmaps=false;texture.minFilter=T.LinearFilter;
        }
        texture.needsUpdate=true;mesh.visible=true;finish();
      },undefined,finish);
    }
    function batch(){
      paint=0;
      const deadline=performance.now()+5;
      while(next<photos.length&&inFlight<6&&performance.now()<deadline){
        const {revision,frame}=photos[next++];
        load(revision,frame);
      }
      if(palette&&paletteDirty&&(!fill||next===photos.length&&!inFlight)){
        paletteDirty=false;
        const updated=palette.build();
        if(updated){
          if(fill){
            group.remove(fill.mesh);release(fill.mesh);fill.texture.dispose();
          }
          fill=updated;
          group.add(fill.mesh);
          hasFloorFill=true;
          if(baseFloor)baseFloor.visible=false;
        }
      }
      render();
      if(next<photos.length&&inFlight<6)schedule();
    }
    scene.add(group);
    schedule();
    return ()=>{
      active=false;cancelAnimationFrame(paint);group.removeFromParent();group.traverse(release);
      for(const texture of textures)texture.dispose();
      fill?.texture.dispose();
      if(!disposed){
        if(fill){
          hasFloorFill=false;
          if(baseFloor)baseFloor.visible=true;
        }
        render();
      }
    };
  },view(follow:boolean){focusPending=false;following=follow;view();focused=true;},ground(x:number,y:number){
    const ray=new T.Raycaster();
    ray.setFromCamera(new T.Vector2(x,y),camera);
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
  },update(p:Pose|null,lastKnownPose:Pose|null,route:Point[]=[],trail:Point[]=[]){
    position=p??lastKnownPose;
    const lastKnown=!p&&!!position;
    const key=JSON.stringify([position,lastKnown,route,trail]);if(key===previous)return;previous=key;
    pose=p;bot.visible=!!position&&!cameraView;
    if(position){bot.position.copy(world(position));bot.rotation.y=position.heading;}
    if(stale!==lastKnown){
      stale=lastKnown;
      marker.material.color.setHex(stale?(light?0x67676b:0xa1a1a5):liveColor);
      colorModel();
    }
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
    if(focusPending&&position){
      focusPending=false;
      focused=true;
      controls.target.copy(world(position));
      camera.position.copy(controls.target).add(new T.Vector3(2.2,2.7,3.3));
      controls.update();
    }
    if(following){
      if(followRobot&&!pose){render();return;}
      if(!robotView&&!pose)following=false;
      view();
    }else render();
  },dispose(){
    disposed=true;resize.disconnect();controls.dispose();scene.traverse(release);
    labels.forEach(({element})=>element.remove());
    delete host.dataset.robot;renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();
  }};
}

export default function Map3D({map,pose,lastKnownPose=null,route,trail,overlay,overview=false,light=false,compact=false,robotView=false,cameraView=false,followRobot=cameraView,compareWalls=false,onDestination,textureBase,liveGrid,textureGrid}:Props){
  const host=useRef<HTMLDivElement>(null),scene=useRef<ReturnType<typeof create>|null>(null);
  const [failed,setFailed]=useState(false);
  const textures=useMapTextures(compareWalls?undefined:map.id), baseTextures=useMapTextures(textureBase);
  const regionX=cameraView&&pose?Math.round(pose.x/2)*2:null;
  const regionY=cameraView&&pose?Math.round(pose.y/2)*2:null;
  const [textureRegion,setTextureRegion]=useState<{x:number;y:number}|null>(null);
  useEffect(()=>{
    if(regionX!==null&&regionY!==null)setTextureRegion({x:regionX,y:regionY});
  },[regionX,regionY]);
  const destination=useRef(onDestination);
  useEffect(()=>{destination.current=onDestination;},[onDestination]);
  const picking=!!onDestination;
  useEffect(()=>{
    if(!picking)return;
    const panel=host.current!;
    let timer:number|undefined,start:PointerEvent|undefined;
    const cancel=()=>{window.clearTimeout(timer);start=undefined;};
    const down=(event:PointerEvent)=>{
      cancel();
      if(!event.isPrimary||event.button!==0||!(event.target instanceof HTMLCanvasElement))return;
      start=event;
      timer=window.setTimeout(()=>{
        const rect=panel.getBoundingClientRect();
        const point=scene.current?.ground(2*(event.clientX-rect.left)/rect.width-1,1-2*(event.clientY-rect.top)/rect.height);
        cancel();
        if(point)destination.current?.(point);
      },600);
    };
    const move=(event:PointerEvent)=>{
      if(start&&Math.hypot(event.clientX-start.clientX,event.clientY-start.clientY)>7)cancel();
    };
    const events=new AbortController(),options={signal:events.signal,capture:true};
    panel.addEventListener('pointerdown',down,options);
    window.addEventListener('pointermove',move,options);
    for(const name of ['pointerup','pointercancel','lostpointercapture','blur','wheel'])window.addEventListener(name,cancel,options);
    return ()=>{events.abort();cancel();};
  },[picking,map]);
  useEffect(()=>{
    let renderer:T.WebGLRenderer;
    try{renderer=new T.WebGLRenderer({antialias:true});}catch{setFailed(true);return;}
    const current=create(host.current!,map,renderer,overview,light,compact,robotView,followRobot,cameraView,compareWalls);scene.current=current;
    return ()=>{current.dispose();scene.current=null;};
  },[map,overview,light,compact,robotView,followRobot,cameraView,compareWalls]);
  useEffect(()=>scene.current?.showGrid(liveGrid??map.grid),[map,liveGrid,overview,light,compact,robotView,followRobot,cameraView,compareWalls]);
  useEffect(()=>scene.current?.show(overlay),[map,overlay,overview,light,compact,robotView,followRobot,cameraView,compareWalls]);
  useEffect(()=>scene.current?.update(pose,lastKnownPose,route,trail),[map,pose,lastKnownPose,route,trail,overview,light,compact,robotView,followRobot,cameraView,compareWalls]);
  useEffect(()=>{
    if(compareWalls)return;
    const taken=new Set(textures.map(frame=>frame.slot));
    const photos=textures.map(frame=>({revision:map.id,frame}));
    if(textureBase)photos.push(...baseTextures.filter(frame=>!taken.has(frame.slot)).map(frame=>({revision:textureBase,frame})));
    photos.sort((a,b)=>b.frame.receivedAt-a.frame.receivedAt);
    const visiblePhotos=cameraView?photos.filter(({frame})=>textureRegion&&
      Math.hypot(frame.pose.x-textureRegion.x,frame.pose.y-textureRegion.y)<=11):photos;
    return scene.current?.showTextures(visiblePhotos,textureGrid??map.grid);
  },[map,textures,baseTextures,textureBase,textureGrid,overview,light,compact,robotView,followRobot,cameraView,textureRegion,compareWalls]);
  return <div style={{position:'relative',flex:1,minHeight:cameraView?0:240,aspectRatio:cameraView?'4 / 3':undefined,borderRadius:cameraView?8:16,
    background:light?'#f4f5f7':compact?'#202021':'#101a2b',overflow:'hidden'}}>
    <div ref={host} style={{position:'absolute',inset:0}}/>
    <div style={{position:'absolute',top:6,left:6,display:'flex',gap:6}}>
       {failed?(compareWalls?'WebGL für die 3D-Karte nicht verfügbar.':'WebGL nicht verfügbar – bitte 2D wählen.'):followRobot?
        <small style={{color:'white',background:'#101a2bdd',padding:'2px 5px',borderRadius:4}}>
          {cameraView?(pose?'Kameraperspektive':'Warte auf Roboterposition …'):'Fahrtrichtung'}
        </small>:<><button onClick={()=>scene.current?.view(false)}>Übersicht</button>
      <button disabled={!pose} onClick={()=>scene.current?.view(true)}>Folgen</button></>}
    </div>
    {!cameraView&&<small style={{position:'absolute',bottom:5,left:8,color:'white',background:'#101a2bdd'}}>Höhen schematisch · {compareWalls?
      <><span style={{color:'#ff777b'}}>Entfernte Wände</span> · <span style={{color:'#67f99b'}}>Neue Wände</span></>:
      <><span style={{color:'#00eeff'}}>Plan</span> · <span style={{color:'#ffb444'}}>Gefahren</span></>}</small>}
  </div>;
}
