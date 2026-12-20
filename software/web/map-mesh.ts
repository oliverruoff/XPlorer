import * as T from 'three';
import type {Grid} from '../server/schema.ts';

type Point={x:number;y:number};
export const wallHeight=1,wallFaceHeight=.985;
// Only the outside boundary is drawn. Interior faces between occupied cells
// would be visible through transparent surfaces, even with perfectly aligned cells.
export function walls({width,height,resolution:r,origin,cells}:Grid,light=false,fill?:(x:number,y:number,target:T.Color)=>T.Color,comparison?:Grid){
  const positions:number[]=[],colors:number[]=[],indices:number[]=[];
  const normal=[new T.Color(light?0x8791a0:0x263e5c),new T.Color(light?0xd4dae2:0x759ac3),new T.Color(light?0xffffff:0xc8e3f9)] as const;
  const added=[new T.Color(0x107448),new T.Color(0x22b964),new T.Color(0x67f99b)] as const;
  const removed=[new T.Color(0x9d2935),new T.Color(0xe34b50),new T.Color(0xff777b)] as const;
  // The merged grid keeps the original resolution and shifts by whole cells.
  const offsetX=comparison?Math.round((origin.x-comparison.origin.x)/r):0;
  const offsetY=comparison?Math.round((origin.y-comparison.origin.y)/r):0;
  function wasWall(i:number,j:number){
    const x=i+offsetX,y=j+offsetY;
    return !!comparison&&x>=0&&y>=0&&x<comparison.width&&y<comparison.height&&comparison.cells[y*comparison.width+x]>0;
  }
  function pair(x:number,z:number,y:number,top:number,lo:T.Color,hi:T.Color){
    positions.push(x,y,z,x,top,z);colors.push(...lo.toArray(),...hi.toArray());
  }
  function join(){const k=positions.length/3-4;indices.push(k,k+1,k+2,k+2,k+1,k+3);}
  const occupied=(i:number,j:number)=>i>=0&&j>=0&&i<width&&j<height&&
    (cells[j*width+i]>0||cells[j*width+i]===0&&wasWall(i,j));
  function face(x:number,z:number,u:number,v:number,[base,edge,cap]:typeof normal){
    pair(x,z,0,wallFaceHeight,base,edge);pair(u,v,0,wallFaceHeight,base,edge);join();
    pair(x,z,wallFaceHeight,wallHeight,cap,cap);pair(u,v,wallFaceHeight,wallHeight,cap,cap);join();
  }
  for(let j=0;j<height;j++)for(let i=0;i<width;i++){
    if(!occupied(i,j))continue;
    const palette=cells[j*width+i]===0?removed:comparison&&!wasWall(i,j)?added:normal;
    const x=origin.x+i*r,z=-origin.y-j*r,u=x+r,v=z-r;
    positions.push(x,wallHeight,z,x,wallHeight,v,u,wallHeight,z,u,wallHeight,v);
    for(let n=0;n<4;n++)colors.push(...palette[2].toArray());join();
    if(!occupied(i-1,j))face(x,z,x,v,palette);
    if(!occupied(i+1,j))face(u,v,u,z,palette);
    if(!occupied(i,j-1))face(u,z,x,z,palette);
    if(!occupied(i,j+1))face(x,v,u,v,palette);
  }
  if(fill){
    const color=new T.Color();
    for(let i=0;i<positions.length;i+=3){
      fill(positions[i],-positions[i+2],color);
      color.multiplyScalar(.84+.16*positions[i+1]/wallHeight).toArray(colors,i);
    }
  }
  const geometry=new T.BufferGeometry();geometry.setIndex(indices);
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  geometry.computeVertexNormals();
  const material=fill?new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide}):
    new T.MeshStandardMaterial({vertexColors:true,side:T.DoubleSide,roughness:.92});
  return new T.Mesh(geometry,material);
}

// A continuous strip with soft edges and a distance-based tail. Round only
// the displayed corners, never the navigation waypoints or measurements.
export function ribbon(trail:boolean){
  const material=new T.ShaderMaterial({transparent:true,side:T.DoubleSide,depthWrite:false,
    uniforms:{trail:{value:trail}},
    vertexShader:`varying vec2 coord;void main(){coord=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec2 coord;uniform bool trail;
    void main(){
      float d=abs(coord.x),t=coord.y;
      float body=1.-smoothstep(.42,.64,d);
      float halo=.38*(1.-smoothstep(.4,1.,d));
      vec3 color=trail?mix(vec3(.94,.21,.03),vec3(1.,.75,.28),t):vec3(.0,.76,1.);
      float alpha=trail?smoothstep(0.,.95,t):.88;
      gl_FragColor=vec4(color,min(1.,body+halo)*alpha);
      #include <colorspace_fragment>
    }`});
  material.forceSinglePass=true;
  const mesh=new T.Mesh(new T.BufferGeometry(),material);mesh.renderOrder=trail?3:2;
  function update(points:Point[]){
    const path:T.Vector2[]=[];
    for(let i=0;i<points.length;i++){
      const p=points[i],v=new T.Vector2(p.x,-p.y);
      const spacing=trail&&i!==points.length-1?.045:.001;
      if(!path.length||path.at(-1)!.distanceTo(v)>spacing)path.push(v);
    }
    if(trail){
      // Suppress tiny loops caused by the off-centre LiDAR during a pivot.
      const raw=path.slice();
      for(let i=1;i<path.length-1;i++){
        path[i]=raw[i].clone().multiplyScalar(.5).addScaledVector(raw[i-1],.25).addScaledVector(raw[i+1],.25);
      }
    }
    mesh.visible=path.length>1;if(!mesh.visible)return;
    const line=[path[0]];
    for(let i=1;i<path.length-1;i++){
      const a=path[i-1],b=path[i],c=path[i+1];
      const incoming=a.clone().sub(b).normalize(),outgoing=c.clone().sub(b).normalize();
      if(Math.abs(incoming.dot(outgoing))>.999){line.push(b);continue;}
      const r=Math.min(.11,b.distanceTo(a)*.44,b.distanceTo(c)*.44);
      const bend=new T.QuadraticBezierCurve(b.clone().addScaledVector(incoming,r),b,b.clone().addScaledVector(outgoing,r));
      line.push(...bend.getPoints(trail?3:10));
    }
    line.push(path.at(-1)!);
    const length=[0],pos:number[]=[],uv:number[]=[],index:number[]=[];
    for(let i=1;i<line.length;i++)length.push(length[i-1]+line[i].distanceTo(line[i-1]));
    const total=length.at(-1)!;
    for(let i=0;i<line.length;i++){
      const p=line[i],t=trail?Math.max(0,1-(total-length[i])/Math.min(total,2.4)):1;
      let before=i,after=i;
      while(before>0&&length[i]-length[before]<.085)before--;
      while(after<line.length-1&&length[after]-length[i]<.085)after++;
      const tangent=line[after].clone().sub(line[before]).normalize();
      const w=trail?.012+.067*t:.093;
      for(const s of [-1,1]){
        pos.push(p.x-tangent.y*w*s,trail?.019:.012,p.y+tangent.x*w*s);uv.push(s,t);
      }
      if(i){const j=i*2;index.push(j-2,j-1,j,j,j-1,j+1);}
    }
    const g=new T.BufferGeometry();g.setIndex(index);
    g.setAttribute('position',new T.Float32BufferAttribute(pos,3));g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
    mesh.geometry.dispose();mesh.geometry=g;
  }
  return {mesh,update};
}
