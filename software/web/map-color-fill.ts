import * as T from 'three';
import type {Grid} from '../server/schema.ts';

type Sample={x:number;y:number;r:number;g:number;b:number};

// Work on a coarser raster than LiDAR so interpolation stays bounded even on large maps.
export function collectMapColors({width,height,resolution,origin,cells}:Grid){
  const step=Math.max(.6,width*resolution/64,height*resolution/64);
  const columns=Math.ceil(width*resolution/step), rows=Math.ceil(height*resolution/step);
  const spanX=width*resolution,spanY=height*resolution;
  const floor=new Float64Array(columns*rows*6),wall=new Float64Array(floor.length);
  const clamp=T.MathUtils.clamp;

  function add(geometry:T.BufferGeometry,image:ImageData){
    const position=geometry.getAttribute('position'),uv=geometry.getAttribute('uv');
    for(let i=0;i<position.count;i+=4){
      const x=(position.getX(i)+position.getX(i+3))/2;
      const y=-(position.getZ(i)+position.getZ(i+3))/2;
      const u=(x-origin.x)/spanX*columns,v=(y-origin.y)/spanY*rows;
      const column=clamp(Math.floor(u),0,columns-1),row=clamp(Math.floor(v),0,rows-1);
      const colPixel=clamp(Math.floor((uv.getX(i)+uv.getX(i+3))/2*image.width),0,image.width-1);
      const rowPixel=clamp(Math.floor((1-(uv.getY(i)+uv.getY(i+3))/2)*image.height),0,image.height-1);
      const pixel=4*(rowPixel*image.width+colPixel), bin=6*(row*columns+column);
      const sums=position.getY(i)===position.getY(i+3)?floor:wall;
      sums[bin]+=image.data[pixel];sums[bin+1]+=image.data[pixel+1];sums[bin+2]+=image.data[pixel+2];sums[bin+3]++;
      sums[bin+4]+=u-.5;sums[bin+5]+=v-.5;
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
    const floorSamples=samples(floor),wallSamples=samples(wall);
    if(!floorSamples.length&&!wallSamples.length)return null;
    const ground=interpolate(floorSamples.length?floorSamples:wallSamples);
    const sides=wallSamples.length&&floorSamples.length?interpolate(wallSamples):ground;
    const texture=new T.DataTexture(ground,columns,rows);
    texture.colorSpace=T.SRGBColorSpace;texture.magFilter=T.LinearFilter;texture.minFilter=T.LinearFilter;
    texture.needsUpdate=true;
    const positions:number[]=[],uvs:number[]=[],indices:number[]=[];
    for(let j=0;j<height;j++)for(let i=0;i<width;){
      const start=i;
      if(cells[j*width+i++]!==0)continue;
      while(i<width&&cells[j*width+i]===0)i++;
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
    function wallColor(x:number,y:number,target:T.Color){
      const u=clamp((x-origin.x)/spanX*columns-.5,0,columns-1);
      const v=clamp((y-origin.y)/spanY*rows-.5,0,rows-1);
      const col=Math.floor(u),row=Math.floor(v),right=Math.min(col+1,columns-1),above=Math.min(row+1,rows-1);
      function channel(offset:number){
        const near=T.MathUtils.lerp(sides[4*(row*columns+col)+offset],sides[4*(row*columns+right)+offset],u-col);
        const far=T.MathUtils.lerp(sides[4*(above*columns+col)+offset],sides[4*(above*columns+right)+offset],u-col);
        return T.MathUtils.lerp(near,far,v-row)/255;
      }
      return target.setRGB(channel(0),channel(1),channel(2),T.SRGBColorSpace);
    }
    return {mesh,texture,wallColor};
  }
  return {add,build};
}
