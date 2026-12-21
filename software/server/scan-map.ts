import type {ScanSample} from './hardware.ts';
import type {Grid,Pose} from './schema.ts';

const resolution=.12;
const maxRange=10;

export function returns(scan:ScanSample) {
  return scan.ranges.flatMap((range,index)=>{
    if(range===null||range>maxRange) return [];
    const angle=(index-180)*Math.PI/180+(scan.yaw??0);
    return [{x:range*Math.cos(angle),y:range*Math.sin(angle)}];
  });
}

/** Map coordinates are centered on the laser at capture time. Occluded cells stay unknown. */
export function stationaryGrid(scan:ScanSample):Grid|null {
  const hits=returns(scan);
  if(hits.length<90) return null;
  const minX=Math.floor(Math.min(0,...hits.map(p=>p.x))/resolution)-2;
  const minY=Math.floor(Math.min(0,...hits.map(p=>p.y))/resolution)-2;
  const width=Math.ceil(Math.max(0,...hits.map(p=>p.x))/resolution)-minX+2;
  const height=Math.ceil(Math.max(0,...hits.map(p=>p.y))/resolution)-minY+2;
  const cells=new Array<number>(width*height).fill(-1);
  const index=(x:number,y:number)=>(Math.floor(y/resolution)-minY)*width+Math.floor(x/resolution)-minX;
  for(const {x,y} of hits) {
    const steps=Math.ceil(Math.hypot(x,y)/(resolution/2));
    for(let i=0;i<steps;i++) cells[index(x*i/steps,y*i/steps)]=0;
  }
  for(const {x,y} of hits) cells[index(x,y)]=100;
  return {width,height,resolution,origin:{x:minX*resolution,y:minY*resolution},cells};
}

export function scanMatcher(grid:Grid,stationaryRecovery=false) {
  const {width,height,cells,resolution:step,origin}=grid;
  if(width*height>200_000) {
    const factor=Math.ceil(Math.sqrt(width*height/200_000));
    const cols=Math.ceil(width/factor),rows=Math.ceil(height/factor);
    const coarse=new Array<number>(cols*rows).fill(-1);
    for(let i=0;i<cells.length;i++) {
      const index=Math.floor(Math.floor(i/width)/factor)*cols+Math.floor((i%width)/factor);
      coarse[index]=Math.max(coarse[index],cells[i]);
    }
    return scanMatcher({width:cols,height:rows,origin,resolution:step*factor,cells:coarse},stationaryRecovery);
  }
  const weights=new Float32Array(cells.length);
  for(let i=0;i<cells.length;i++) {
    if(cells[i]!==100) continue;
    const x=i%width,y=Math.floor(i/width);
    for(let dy=-2;dy<=2;dy++) for(let dx=-2;dx<=2;dx++) {
      if(x+dx<0||x+dx>=width||y+dy<0||y+dy>=height) continue;
      const j=i+dy*width+dx;
      weights[j]=Math.max(weights[j],1-Math.hypot(dx,dy)/3);
    }
  }
  const seedsFor=(spacing:number)=>{
    const stride=Math.max(1,Math.round(spacing/step));
    const free:number[]=[];
    for(let row=0;row<height;row+=stride)for(let col=0;col<width;col+=stride){
      const i=row*width+col;
      if(cells[i]===0)free.push(i);
    }
    return {stride,free};
  };
  const normal=seedsFor(.28),confined=seedsFor(.25);
  return (scan:ScanSample,estimate?:Pose):{pose:Pose;score:number}|null=>{
    const hits=returns(scan);
    if(hits.length<90) return null;
    // Once stopped for recovery, use all beams, including the close sides of
    // narrow openings. During normal navigation bound the work per scan.
    // At a wall or in a bay most angular bins describe a few centimetres of
    // surface. Give the longer, independent sight lines a say in global search.
    // Local odometry corrections retain their original likelihood and cost.
    const close=!estimate&&hits.filter(p=>p.x*p.x+p.y*p.y<.65**2).length>hits.length/3;
    const {stride,free}=close?confined:normal;
    const points=close?Array.from({length:48},(_,i)=>hits[Math.floor((i+.5)*hits.length/48)]):
      stationaryRecovery&&estimate?hits:hits.filter((_,index)=>index%Math.ceil(hits.length/48)===0);
    const candidates:{pose:Pose;score:number}[]=[];
    const evaluate=(x:number,y:number,heading:number,offsets:{x:number;y:number;weight:number}[],verify=false)=>{
      let score=0,total=0;
      for(const point of offsets) {
        total+=point.weight;
        const col=Math.floor(x+point.x),row=Math.floor(y+point.y);
        if(col<0||col>=width||row<0||row>=height)continue;
        // A hit behind a mapped wall is weaker evidence than a visible hit.
        const occluded=verify&&cells[Math.floor(y+point.y/2)*width+Math.floor(x+point.x/2)]!==0;
        score+=point.weight*weights[row*width+col]*(occluded?.5:1);
      }
      return {pose:{x:origin.x+x*step,y:origin.y+y*step,heading:Math.atan2(Math.sin(heading),Math.cos(heading))},score:score/total};
    };
    const rotated=(heading:number,beams=points)=>beams.map(p=>({
      weight:close?.25+.75*Math.min(1,Math.hypot(p.x,p.y)):1,
      x:(p.x*Math.cos(heading)-p.y*Math.sin(heading))/step,
      y:(p.x*Math.sin(heading)+p.y*Math.cos(heading))/step
    }));
    if(estimate) {
      // During navigation the wheel pose bounds the search; do not jump to a
      // similar-looking room or miss a match between the global search's seeds.
      const x=(estimate.x-origin.x)/step,y=(estimate.y-origin.y)/step;
      const radius=.25/step;
      let best:ReturnType<typeof evaluate>|null=null;
      for(let angle=-5;angle<=5;angle++) {
        const heading=estimate.heading+angle*Math.PI/72,offsets=rotated(heading);
        for(let row=Math.max(0,Math.floor(y-radius));row<Math.min(height,y+radius);row++) {
          for(let col=Math.max(0,Math.floor(x-radius));col<Math.min(width,x+radius);col++) {
            if(cells[row*width+col]!==0||Math.hypot(col+.5-x,row+.5-y)>radius) continue;
            const candidate=evaluate(col+.5,row+.5,heading,offsets);
            if(!best||candidate.score>best.score) best=candidate;
          }
        }
      }
      // Avoid snapping every local correction to the centre of a 5 cm cell.
      // Compare the continuous odometry estimate and refine the best grid pose.
      if(!best)return null;
      const predicted=evaluate(x,y,estimate.heading,rotated(estimate.heading));
      const seed=best.pose;
      const residual=(p:Pose)=>Math.hypot(p.x-estimate.x,p.y-estimate.y)+Math.abs(Math.atan2(Math.sin(p.heading-estimate.heading),Math.cos(p.heading-estimate.heading)));
      // Long parallel walls often admit multiple almost equivalent positions.
      // A 10 cm correction must improve the match by more than 8 points.
      const prior=stationaryRecovery?.25:.8;
      let quality=best.score-prior*residual(seed);
      for(let angle=-2;angle<=2;angle++){
        const heading=seed.heading+angle*Math.PI/360,offsets=rotated(heading);
        for(let dx=-2;dx<=2;dx++)for(let dy=-2;dy<=2;dy++){
          const u=(seed.x-origin.x)/step+dx*.25,v=(seed.y-origin.y)/step+dy*.25;
          if(u<0||u>=width||v<0||v>=height||cells[Math.floor(v)*width+Math.floor(u)]!==0||Math.hypot(u-x,v-y)>radius)continue;
          const candidate=evaluate(u,v,heading,offsets),score=candidate.score-prior*residual(candidate.pose);
          if(score>quality){quality=score;best=candidate;}
        }
      }
      if(predicted.score>=.68&&predicted.score>=quality-.012&&x>=0&&y>=0&&x<width&&y<height&&cells[Math.floor(y)*width+Math.floor(x)]===0)return predicted;
      return best.score>=.68?best:null;
    }
    for(let angle=0;angle<36;angle++) {
      const heading=angle*Math.PI/18, offsets=rotated(heading);
      for(const i of free) {
        const candidate=evaluate(i%width+.5,Math.floor(i/width)+.5,heading,offsets);
        if(candidate.score>=.42) candidates.push(candidate);
      }
    }
    const distinct=(a:Pose,b:Pose)=>Math.hypot(a.x-b.x,a.y-b.y)>.48||Math.cos(a.heading-b.heading)<.9;
    const seeds:typeof candidates=[];
    for(const candidate of candidates.sort((a,b)=>b.score-a.score)) {
      if(seeds.every(seed=>distinct(seed.pose,candidate.pose))) seeds.push(candidate);
      if(seeds.length===8) break;
    }
    const refined=seeds.map(seed=>{
      let best=seed;
      const x=(seed.pose.x-origin.x)/step,y=(seed.pose.y-origin.y)/step;
      for(let angle=-2;angle<=2;angle++) {
        const heading=seed.pose.heading+angle*Math.PI/72, offsets=rotated(heading);
        for(let dy=-stride;dy<=stride;dy++) for(let dx=-stride;dx<=stride;dx++) {
          const col=Math.floor(x)+dx,row=Math.floor(y)+dy;
          if(col<0||col>=width||row<0||row>=height||cells[row*width+col]!==0) continue;
          const candidate=evaluate(x+dx,y+dy,heading,offsets);
          if(candidate.score>best.score) best=candidate;
        }
      }
      if(!close)return best;
      const p=best.pose;
      return evaluate((p.x-origin.x)/step,(p.y-origin.y)/step,p.heading,rotated(p.heading,hits),true);
    }).sort((a,b)=>b.score-a.score);
    let best=refined[0];
    if(!best||best.score<.68||refined.some(candidate=>distinct(best.pose,candidate.pose)&&best.score-candidate.score<.09)) return null;
    if(close){
      // Only refine an already unambiguous solution. Do not give one of two
      // competing rooms an advantage by refining just that room first.
      const x=(best.pose.x-origin.x)/step,y=(best.pose.y-origin.y)/step,h=best.pose.heading;
      for(let angle=-5;angle<=5;angle++){
        const heading=h+angle*Math.PI/360,offsets=rotated(heading,hits);
        for(let dx=-3;dx<=3;dx++)for(let dy=-3;dy<=3;dy++){
          const u=x+dx/4,v=y+dy/4;
          if(u<0||u>=width||v<0||v>=height||cells[Math.floor(v)*width+Math.floor(u)]!==0)continue;
          const candidate=evaluate(u,v,heading,offsets,true);
          if(candidate.score>best.score)best=candidate;
        }
      }
    }
    return best;
  };
}
