import {useEffect,useRef} from 'react';
import type {Annotation,Grid,Pose} from '../server/schema.ts';

export type MapPoint=Pick<Pose,'x'|'y'>;
export const mapColors={room:'--map-room','keep-out':'--map-keep-out',poi:'--map-poi',pose:'--map-place',dock:'--map-place'};
const noPoints:MapPoint[]=[];
const noAnnotations:Annotation[]=[];

export function MapCanvas({grid,annotations=noAnnotations,theme,thumbnail=false,marks=noPoints,drawing,path,start,goal,arrival,robot,onPoint}:{
  grid:Grid;annotations?:Annotation[];theme:string|null;thumbnail?:boolean;
  marks?:MapPoint[];drawing?:Annotation['kind'];path?:MapPoint[]|null;
  start?:MapPoint|null;goal?:MapPoint|null;arrival?:MapPoint|null;robot?:Pose|null;onPoint?:(point:MapPoint)=>void;
}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const background=useRef<HTMLCanvasElement|null>(null);
  const scale=thumbnail?4:Math.max(4,Math.min(20,Math.floor(1080/Math.max(grid.width,grid.height))));
  const {width,height,resolution,origin,cells}=grid;
  const x=(value:number)=>(value-origin.x)/resolution*scale;
  const y=(value:number)=>(height-(value-origin.y)/resolution)*scale;

  useEffect(()=>{
    const node=canvas.current!;
    const raster=document.createElement('canvas');
    raster.width=node.width;
    raster.height=node.height;
    const context=raster.getContext('2d')!;
    const palette=getComputedStyle(node);
    const colors=['--map-unknown','--map-free','--map-wall'].map(name=>palette.getPropertyValue(name));
    for(let i=0;i<cells.length;i++) {
      context.fillStyle=colors[cells[i]<0?0:cells[i]===0?1:2];
      context.fillRect(i%width*scale,(height-1-Math.floor(i/width))*scale,scale,scale);
    }
    background.current=raster;
  },[grid,scale,theme]);

  useEffect(()=>{
    const context=canvas.current!.getContext('2d')!;
    const palette=getComputedStyle(canvas.current!);
    const colorToken=(name:string)=>palette.getPropertyValue(name).trim();
    const routeColor=colorToken('--map-route');
    const paper=colorToken('--map-free');
    const robotColor=colorToken('--map-robot');
    context.drawImage(background.current!,0,0);
    context.lineJoin='round';
    context.lineCap='round';
    const line=(points:MapPoint[],color:string,closed=false,weight=3)=>{
      if(!points.length) return;
      context.beginPath();
      points.forEach((point,index)=>index?context.lineTo(x(point.x),y(point.y)):context.moveTo(x(point.x),y(point.y)));
      if(closed) {
        context.closePath();
        context.fillStyle=color+'36';
        context.fill();
      }
      context.strokeStyle=color;
      context.lineWidth=weight;
      context.stroke();
    };
    const dot=(point:MapPoint,color:string,radius:number,fill=color)=>{
      context.beginPath();
      context.arc(x(point.x),y(point.y),radius,0,Math.PI*2);
      context.fillStyle=fill;
      context.fill();
      context.strokeStyle=color;
      context.lineWidth=2;
      context.stroke();
    };
    const label=(point:MapPoint,name:string,color:string)=>{
      if(thumbnail) return;
      const labelX=Math.min(x(point.x)+10,canvas.current!.width-10);
      const labelY=Math.max(16,y(point.y)-8);
      context.textAlign=labelX>canvas.current!.width*.72?'right':'left';
      context.font='600 17px system-ui';
      context.lineWidth=5;
      context.strokeStyle=paper;
      context.strokeText(name,labelX,labelY);
      context.fillStyle=color;
      context.fillText(name,labelX,labelY);
    };
    for(const entry of annotations) {
      const color=colorToken(mapColors[entry.kind]);
      if(entry.kind==='room'||entry.kind==='keep-out') line(entry.vertices,color,true);
      if(entry.kind==='poi') dot(entry.center,color,entry.radius/resolution*scale,color+'36');
      const point=entry.kind==='room'?entry.arrival:entry.kind==='poi'?entry.center:entry.kind==='pose'?entry.pose:
        entry.kind==='dock'?entry.approach:{x:entry.vertices.reduce((sum,p)=>sum+p.x,0)/entry.vertices.length,
          y:entry.vertices.reduce((sum,p)=>sum+p.y,0)/entry.vertices.length};
      if(entry.kind!=='keep-out') dot(point,color,thumbnail?2:4);
      label(point,entry.name,color);
    }
    if(drawing) {
      const color=colorToken(mapColors[drawing]);
      if(drawing==='room'||drawing==='keep-out') line(marks,color,marks.length>=3,4);
      if(drawing==='poi'&&marks.length===2) dot(marks[0],color,Math.hypot(marks[1].x-marks[0].x,marks[1].y-marks[0].y)/resolution*scale,color+'36');
      marks.forEach(point=>dot(point,color,5,paper));
    }
    if(robot) {
      dot(robot,robotColor,7,paper);
      line([robot,{x:robot.x+.23*Math.cos(robot.heading),y:robot.y+.23*Math.sin(robot.heading)}],robotColor);
    }
    if(path?.length) {
      line(path,paper,false,8);
      line(path,routeColor,false,5);
    }
    if(arrival) { const color=colorToken(mapColors.room);dot(arrival,color,7,paper);label(arrival,'Navigationsziel',color); }
    if(start) { dot(start,routeColor,7,paper);label(start,'Start',routeColor); }
    if(goal) { dot(goal,routeColor,7);label(goal,'Ziel',routeColor); }
  },[grid,scale,theme,annotations,thumbnail,marks,drawing,path,start,goal,arrival,robot]);

  return <canvas aria-hidden={thumbnail||undefined} aria-label={thumbnail?undefined:'Kartenfläche'} className={onPoint?'map-interactive':undefined}
    style={thumbnail?undefined:{width:`min(100%, ${width*scale}px, ${510*width/height}px)`}}
    ref={canvas} width={width*scale} height={height*scale} onClick={onPoint&&((event)=>{
      const rect=event.currentTarget.getBoundingClientRect();
      onPoint({x:origin.x+(event.clientX-rect.left)/rect.width*width*resolution,
        y:origin.y+(1-(event.clientY-rect.top)/rect.height)*height*resolution});
    })}/>;
}
