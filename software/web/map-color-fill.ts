import * as T from 'three';
import type {Annotation,Grid} from '../server/schema.ts';
import {inside} from '../server/planning.ts';

type Sample={x:number;y:number;r:number;g:number;b:number};

// Work on a coarser raster than LiDAR so interpolation stays bounded even on large maps.
export function collectMapColors({width,height,resolution,origin,cells}:Grid,rooms:Extract<Annotation,{kind:'room'}>[]=[]){
  const step=Math.max(.6,width*resolution/64,height*resolution/64);
  const columns=Math.ceil(width*resolution/step), rows=Math.ceil(height*resolution/step);
  const spanX=width*resolution,spanY=height*resolution;
  const floor=new Float64Array(columns*rows*6);
  const clamp=T.MathUtils.clamp;
  const declaredFloor=new Uint8Array(cells.length);
  for(const {vertices} of rooms){
    const xs=vertices.map(point=>point.x),ys=vertices.map(point=>point.y);
    const left=Math.max(0,Math.floor((Math.min(...xs)-origin.x)/resolution));
    const right=Math.min(width,Math.ceil((Math.max(...xs)-origin.x)/resolution));
    const bottom=Math.max(0,Math.floor((Math.min(...ys)-origin.y)/resolution));
    const top=Math.min(height,Math.ceil((Math.max(...ys)-origin.y)/resolution));
    for(let j=bottom;j<top;j++)for(let i=left;i<right;i++){
      const index=j*width+i;
      if(cells[index]<0&&inside({x:origin.x+(i+.5)*resolution,y:origin.y+(j+.5)*resolution},vertices))
        declaredFloor[index]=1;
    }
  }
  // Small enclosed holes in the LiDAR raster also belong to the visible floor.
  const seen=new Uint8Array(cells.length), queue=new Int32Array(cells.length);
  const maxHole=Math.floor(.75/(resolution*resolution));
  for(let start=0;start<cells.length;start++){
    if(cells[start]>=0||seen[start])continue;
    queue[0]=start;seen[start]=1;
    let tail=1,enclosed=true;
    function visit(index:number){
      if(cells[index]<0&&!seen[index]){seen[index]=1;queue[tail++]=index;}
    }
    for(let head=0;head<tail;head++){
      const index=queue[head],x=index%width,y=Math.floor(index/width);
      if(x>0)visit(index-1);else enclosed=false;
      if(x+1<width)visit(index+1);else enclosed=false;
      if(y>0)visit(index-width);else enclosed=false;
      if(y+1<height)visit(index+width);else enclosed=false;
    }
    if(enclosed&&tail<=maxHole)for(let i=0;i<tail;i++)declaredFloor[queue[i]]=1;
  }
  const isFloor=(index:number)=>cells[index]===0||declaredFloor[index]===1;

  function add(geometry:T.BufferGeometry,image:ImageData){
    const position=geometry.getAttribute('position'),uv=geometry.getAttribute('uv');
    for(let i=0;i<position.count;i+=4){
      if(position.getY(i)!==position.getY(i+3))continue;
      const x=(position.getX(i)+position.getX(i+3))/2;
      const y=-(position.getZ(i)+position.getZ(i+3))/2;
      const u=(x-origin.x)/spanX*columns,v=(y-origin.y)/spanY*rows;
      const column=clamp(Math.floor(u),0,columns-1),row=clamp(Math.floor(v),0,rows-1);
      const colPixel=clamp(Math.floor((uv.getX(i)+uv.getX(i+3))/2*image.width),0,image.width-1);
      const rowPixel=clamp(Math.floor((1-(uv.getY(i)+uv.getY(i+3))/2)*image.height),0,image.height-1);
      const pixel=4*(rowPixel*image.width+colPixel), bin=6*(row*columns+column);
      floor[bin]+=image.data[pixel];floor[bin+1]+=image.data[pixel+1];floor[bin+2]+=image.data[pixel+2];floor[bin+3]++;
      floor[bin+4]+=u-.5;floor[bin+5]+=v-.5;
    }
  }

  function samples(bins:Float64Array){
    const result:Sample[]=[];
    for(let i=0;i<bins.length;i+=6){
      const count=bins[i+3];
      if(count)result.push({x:bins[i+4]/count,y:bins[i+5]/count,
        r:bins[i]/count,g:bins[i+1]/count,b:bins[i+2]/count});
    }
    return result;
  }

  function interpolate(points:Sample[]){
    const colors=new Uint8Array(columns*rows*4);
    for(let y=0;y<rows;y++)for(let x=0;x<columns;x++){
      let total=0,r=0,g=0,b=0;
      for(const point of points){
        const dx=x-point.x,dy=y-point.y;
        const distance=.6+dx*dx+dy*dy;
        const weight=1/(distance*distance);
        total+=weight;r+=weight*point.r;g+=weight*point.g;b+=weight*point.b;
      }
      colors.set([Math.round(r/total),Math.round(g/total),Math.round(b/total),255],4*(y*columns+x));
    }
    return colors;
  }

  function build(){
    const floorSamples=samples(floor);
    if(!floorSamples.length)return null;
    const ground=interpolate(floorSamples);
    const texture=new T.DataTexture(ground,columns,rows);
    texture.colorSpace=T.SRGBColorSpace;texture.magFilter=T.LinearFilter;texture.minFilter=T.LinearFilter;
    texture.needsUpdate=true;
    const positions:number[]=[],uvs:number[]=[],indices:number[]=[];
    for(let j=0;j<height;j++)for(let i=0;i<width;){
      const start=i;
      if(!isFloor(j*width+i++))continue;
      while(i<width&&isFloor(j*width+i))i++;
      const left=origin.x+start*resolution,right=origin.x+i*resolution;
      const near=origin.y+j*resolution,far=near+resolution;
      const k=positions.length/3;
      positions.push(left,.001,-near,right,.001,-near,left,.001,-far,right,.001,-far);
      uvs.push(start/width,j/height,i/width,j/height,start/width,(j+1)/height,i/width,(j+1)/height);
      indices.push(k,k+1,k+2,k+2,k+1,k+3);
    }
    const geometry=new T.BufferGeometry();
    geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
    geometry.setAttribute('uv',new T.Float32BufferAttribute(uvs,2));geometry.setIndex(indices);
    const mesh=new T.Mesh(geometry,new T.MeshBasicMaterial({map:texture,side:T.DoubleSide}));
    return {mesh,texture};
  }
  return {add,build};
}
