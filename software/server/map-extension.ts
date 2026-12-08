import type {Grid,Pose} from './schema.ts';

export function mapAlignment(start:Pose,reference:Pose) {
  const angle=start.heading-reference.heading;
  const c=Math.cos(angle),s=Math.sin(angle);
  return {
    toMap(x:number,y:number) {
      const dx=x-reference.x,dy=y-reference.y;
      return {x:start.x+c*dx-s*dy,y:start.y+s*dx+c*dy};
    },
    toCapture(x:number,y:number) {
      const dx=x-start.x,dy=y-start.y;
      return {x:reference.x+c*dx+s*dy,y:reference.y-s*dx+c*dy};
    },
    angle
  };
}

export function extendGrid(base:Grid,capture:Grid,alignment:ReturnType<typeof mapAlignment>) {
  const {resolution,origin}=base;
  const bounds=[0,capture.width].flatMap(col=>[0,capture.height].map(row=>
    alignment.toMap(capture.origin.x+col*capture.resolution,capture.origin.y+row*capture.resolution)));
  const xs=bounds.map(({x})=>(x-origin.x)/resolution);
  const ys=bounds.map(({y})=>(y-origin.y)/resolution);
  const left=Math.min(0,Math.floor(Math.min(...xs)+1e-6));
  const bottom=Math.min(0,Math.floor(Math.min(...ys)+1e-6));
  const width=Math.max(base.width,Math.ceil(Math.max(...xs)-1e-6))-left;
  const height=Math.max(base.height,Math.ceil(Math.max(...ys)-1e-6))-bottom;
  if(width*height>1_000_000) throw new Error('Die erweiterte Karte ist zu groß.');
  const cells=new Array<number>(width*height).fill(-1);
  let added=false;
  for(let row=0;row<height;row++) {
    for(let col=0;col<width;col++) {
      const x=col+left,y=row+bottom;
      const index=row*width+col;
      if(x>=0&&x<base.width&&y>=0&&y<base.height) {
        cells[index]=base.cells[y*base.width+x];
        if(cells[index]!==-1) continue;
      }
      const point=alignment.toCapture(origin.x+(x+.5)*resolution,origin.y+(y+.5)*resolution);
      const cx=Math.floor((point.x-capture.origin.x)/capture.resolution);
      const cy=Math.floor((point.y-capture.origin.y)/capture.resolution);
      if(cx>=0&&cx<capture.width&&cy>=0&&cy<capture.height) {
        cells[index]=capture.cells[cy*capture.width+cx];
        if(cells[index]!==-1) added=true;
      }
    }
  }
  return {grid:{width,height,resolution,origin:{x:origin.x+left*resolution,y:origin.y+bottom*resolution},cells},added};
}
