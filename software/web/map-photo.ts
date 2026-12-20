import * as T from 'three';
import type {Grid,Pose} from '../server/schema.ts';
import {wallFaceHeight} from './map-mesh.ts';

// Approximate pinhole model for the mounted camera, with no calibration target.
export const mapCamera={width:640,height:480,focalPixels:620,heightMeters:.16,forwardOffset:.08};
const focal=mapCamera.focalPixels/mapCamera.width,range=4;

export function photoGeometry({width,height,resolution:r,origin,cells}:Grid,pose:Pose,covered=new Set<number>()){
  const c=Math.cos(pose.heading),s=Math.sin(pose.heading);
  const cameraX=pose.x+mapCamera.forwardOffset*c,cameraY=pose.y+mapCamera.forwardOffset*s;
  const cell=(i:number,j:number)=>i>=0&&i<width&&j>=0&&j<height?cells[j*width+i]:-1;
  const column=(x:number)=>Math.floor((x-origin.x)/r), row=(y:number)=>Math.floor((y-origin.y)/r);
  const positions:number[]=[],uvs:number[]=[],indices:number[]=[];
  function surface(key:number,vertices:number[][],floor:boolean){
    if(covered.has(key))return;
    const uv=vertices.map(([px,py,h])=>{
      const a=px-cameraX,b=py-cameraY,z=a*c+b*s;
      return [.5+focal*(a*s-b*c)/z,.5+(mapCamera.focalPixels/mapCamera.height)*(h-mapCamera.heightMeters)/z];
    });
    if(uv.some(([u,v])=>u<.025||u>.975||v<.025||v>(floor?.34:.975)))return;
    covered.add(key);
    const k=positions.length/3;
    for(const [px,py,h] of vertices)positions.push(px,h,-py);
    for(const point of uv)uvs.push(...point);
    indices.push(k,k+1,k+2,k+2,k+1,k+3);
  }
  function visible(x:number,y:number){
    const dx=x-cameraX,dy=y-cameraY,depth=dx*c+dy*s;
    if(depth<.18||depth>range||Math.abs(dx*s-dy*c)>.56*depth)return false;
    const steps=Math.ceil(Math.hypot(dx,dy)/(r/2));
    for(let n=1;n<steps;n++){
      if(cell(column(cameraX+dx*n/steps),row(cameraY+dy*n/steps))!==0)return false;
    }
    return true;
  }
  const bands=12, stride=1+4*bands;
  for(let j=Math.max(0,row(cameraY-range));j<Math.min(height,row(cameraY+range)+1);j++){
    for(let i=Math.max(0,column(cameraX-range));i<Math.min(width,column(cameraX+range)+1);i++){
      const x=origin.x+i*r,y=origin.y+j*r,u=x+r,v=y+r;
      const key=(j*width+i)*stride;
      if(cell(i,j)===0&&!covered.has(key)&&visible((x+u)/2,(y+v)/2))
        surface(key,[[x,y,.002],[u,y,.002],[x,v,.002],[u,v,.002]],true);
      if(cell(i,j)<=0)continue;
      const wall=(face:number,a:number,b:number,d:number,e:number,nx:number,ny:number)=>{
        const mx=(a+d)/2,my=(b+e)/2;
        if((cameraX-mx)*nx+(cameraY-my)*ny<=0)return;
        const offset=.002;
        a+=nx*offset;b+=ny*offset;d+=nx*offset;e+=ny*offset;
        if(!visible(mx+nx*offset,my+ny*offset))return;
        for(let band=0;band<bands;band++){
          const low=wallFaceHeight*band/bands,high=wallFaceHeight*(band+1)/bands;
          surface(key+1+face*bands+band,[[a,b,low],[a,b,high],[d,e,low],[d,e,high]],false);
        }
      };
      if(cell(i-1,j)===0)wall(0,x,y,x,v,-1,0);
      if(cell(i+1,j)===0)wall(1,u,y,u,v,1,0);
      if(cell(i,j-1)===0)wall(2,x,y,u,y,0,-1);
      if(cell(i,j+1)===0)wall(3,x,v,u,v,0,1);
    }
  }
  const geometry=new T.BufferGeometry();
  geometry.setIndex(indices);
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('uv',new T.Float32BufferAttribute(uvs,2));
  return geometry;
}
