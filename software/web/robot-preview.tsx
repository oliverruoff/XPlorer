import {useEffect,useRef,useState} from 'react';
import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {loadXPlorer} from './xplorer-model.ts';

import {useRobotName} from './robot-name.ts';
export default function RobotPreview(){
  const robotName=useRobotName();
  const host=useRef<HTMLDivElement>(null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const el=host.current!;
    let renderer:T.WebGLRenderer;
    try{renderer=new T.WebGLRenderer({antialias:true,alpha:true});}catch{setFailed(true);return;}
    renderer.setPixelRatio(Math.min(devicePixelRatio,2));
    el.append(renderer.domElement);
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.01,5);
    camera.position.set(-.82,.52,.52);
    const controls=new OrbitControls(camera,renderer.domElement);
    controls.target.y=.1;controls.enableZoom=false;controls.enablePan=false;
    controls.maxPolarAngle=Math.PI*.48;controls.update();
    const key=new T.DirectionalLight(0xfffaf3,1.72);
    key.position.set(-5,12,4);
    scene.add(key,new T.HemisphereLight(0xf8fbff,0xd4ddf1,1.52));
    const render=()=>renderer.render(scene,camera);
    controls.addEventListener('change',render);
    const resize=new ResizeObserver(()=>{
      const w=el.clientWidth,h=el.clientHeight;if(!w||!h)return;
      const unit=.17/Math.min(w,h);
      Object.assign(camera,{left:-unit*w,right:unit*w,top:unit*h,bottom:-unit*h});
      camera.updateProjectionMatrix();renderer.setSize(w,h);render();
    });resize.observe(el);
    let disposed=false;
    function release(o:T.Object3D){if(o instanceof T.Mesh){o.geometry.dispose();o.material.dispose();}}
    void loadXPlorer().then(model=>{
      if(disposed){model.traverse(release);return;}
      scene.add(model);render();el.dataset.robot='loaded';
    }).catch(()=>{if(!disposed)setFailed(true);});
    return ()=>{disposed=true;resize.disconnect();controls.dispose();scene.traverse(release);renderer.dispose();renderer.domElement.remove();};
  },[]);
  return <div ref={host} className="robot-preview" role="img" aria-label={`${robotName} · zum Drehen ziehen`}>{failed&&'3D nicht verfügbar'}</div>;
}
