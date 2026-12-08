import type {Grid} from '../server/schema.ts';

export function paintGrid(grid:Grid,from:{x:number;y:number},to:{x:number;y:number},size:number,value:-1|0|100):Grid {
  const cells=[...grid.cells],{resolution,origin,width,height}=grid;
  const col=(x:number)=>Math.floor((x-origin.x)/resolution);
  const row=(y:number)=>Math.floor((y-origin.y)/resolution);
  const x0=col(from.x),y0=row(from.y),x1=col(to.x),y1=row(to.y);
  const steps=Math.max(1,Math.abs(x1-x0),Math.abs(y1-y0));
  const radius=Math.floor(size/2);
  for(let i=0;i<=steps;i++) {
    const x=Math.round(x0+(x1-x0)*i/steps),y=Math.round(y0+(y1-y0)*i/steps);
    for(let dy=-radius;dy<=radius;dy++) for(let dx=-radius;dx<=radius;dx++) {
      if(x+dx>=0&&x+dx<width&&y+dy>=0&&y+dy<height) cells[(y+dy)*width+x+dx]=value;
    }
  }
  return {...grid,cells};
}
