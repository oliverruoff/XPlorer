import {useEffect,useRef,useState} from 'react';
import type {Annotation,Grid,Pose} from '../server/schema.ts';

export type MapPoint=Pick<Pose,'x'|'y'>;
export const mapColors={carpet:'--map-carpet',room:'--map-room','keep-out':'--map-keep-out',poi:'--map-poi',pose:'--map-place',dock:'--map-place'};
const noPoints:MapPoint[]=[];
const noAnnotations:Annotation[]=[];

import type {Overlay} from '../server/changes.ts';
import {keys,layers} from './live-overlay.tsx';
export function MapCanvas({grid,overlay,annotations=noAnnotations,theme,thumbnail=false,fit=false,marks=noPoints,drawing,path,drivingRoute=false,start,goal,arrival,robot,lastKnown=false,onPoint,onPaint,onPaintStart,onPaintEnd,cellPixels,view}:{
  grid:Grid;overlay?:Overlay|null;annotations?:Annotation[];theme:string|null;thumbnail?:boolean;fit?:boolean;
  view?:{zoom:number;x:number;y:number};
  marks?:MapPoint[];drawing?:Annotation['kind'];path?:MapPoint[]|null;drivingRoute?:boolean;
  start?:MapPoint|null;goal?:MapPoint|null;arrival?:MapPoint|null;robot?:Pose|null;lastKnown?:boolean;onPoint?:(point:MapPoint)=>void;
  onPaint?:(point:MapPoint)=>void;onPaintStart?:()=>void;onPaintEnd?:()=>void;
  cellPixels?:number;
}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const background=useRef<HTMLCanvasElement|null>(null);
  const painting=useRef<number|null>(null);
  const [displayWidth,setDisplayWidth]=useState(0);
  const scale=thumbnail?4:Math.max(4,Math.min(20,Math.floor(1080/Math.max(grid.width,grid.height))));
  const {width,height,resolution,origin,cells}=grid;
  const x=(value:number)=>(value-origin.x)/resolution*scale;
  const y=(value:number)=>(height-(value-origin.y)/resolution)*scale;

  useEffect(()=>{
    if(thumbnail) return;
    const observer=new ResizeObserver(([entry])=>setDisplayWidth(entry.contentRect.width));
    observer.observe(canvas.current!);
    return ()=>observer.disconnect();
  },[thumbnail]);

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
    const routeColor=drivingRoute?'#e33545':colorToken('--map-route');
    const paper=colorToken('--map-free');
    context.drawImage(background.current!,0,0);
    if(overlay)for(const key of keys){
      context.fillStyle=layers[key][0];
      for(const i of overlay[key])context.fillRect(i%width*scale,(height-1-Math.floor(i/width))*scale,scale,scale);
    }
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
      if(x(point.x)<0||x(point.x)>width*scale||y(point.y)<0||y(point.y)>height*scale)return;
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
      const learned=entry.kind==='carpet'&&'learned' in entry&&entry.learned===true;
      const color=colorToken(learned?'--map-learned':mapColors[entry.kind]);
      if(entry.kind==='room'||entry.kind==='keep-out'||entry.kind==='carpet') line(entry.vertices,color,true);
      if(entry.kind==='poi') dot(entry.center,color,entry.radius/resolution*scale,color+'36');
      const point=entry.kind==='room'?entry.arrival:entry.kind==='poi'?entry.center:entry.kind==='pose'?entry.pose:
        entry.kind==='dock'?entry.approach:{x:entry.vertices.reduce((sum,p)=>sum+p.x,0)/entry.vertices.length,
          y:entry.vertices.reduce((sum,p)=>sum+p.y,0)/entry.vertices.length};
      if(entry.kind!=='keep-out'&&entry.kind!=='carpet') dot(point,color,thumbnail?2:4);
      if(learned)dot(point,color,thumbnail?2:4);
      else label(point,entry.name,color);
    }
    if(drawing) {
      const color=colorToken(mapColors[drawing]);
      if(drawing==='room'||drawing==='keep-out'||drawing==='carpet') line(marks,color,marks.length>=3,4);
      if(drawing==='poi'&&marks.length===2) dot(marks[0],color,Math.hypot(marks[1].x-marks[0].x,marks[1].y-marks[0].y)/resolution*scale,color+'36');
      marks.forEach(point=>dot(point,color,5,paper));
    }
    const renderedWidth=displayWidth*(view?.zoom??1);
    if(path?.length) {
      const factor=drivingRoute&&renderedWidth>0?width*scale/renderedWidth:1;
      line(path,paper,false,drivingRoute?5*factor:8);
      line(path,routeColor,false,drivingRoute?3*factor:5);
    }
    if(arrival) { const color=colorToken(mapColors.room);dot(arrival,color,7,paper);label(arrival,'Navigationsziel',color); }
    if(start) { dot(start,routeColor,7,paper);label(start,'Start',routeColor); }
    if(goal) { dot(goal,routeColor,drivingRoute&&renderedWidth?6*width*scale/renderedWidth:7);label(goal,'Ziel',routeColor); }
    if(robot) {
      context.save();
      context.translate(x(robot.x),y(robot.y));
      context.rotate(-robot.heading);
      const size=renderedWidth>0?14*width*scale/renderedWidth:14;
      context.scale(size/11,size/11);
      context.globalAlpha=lastKnown?.55:1;
      const gradient=context.createLinearGradient(-10,-8,9,8);
      gradient.addColorStop(0,colorToken('--map-robot'));
      gradient.addColorStop(1,colorToken('--map-robot-end'));
      // The flat side of the chassis and the arrow both face forward.
      context.beginPath();
      context.arc(0,0,10,Math.PI/2,Math.PI*1.5);
      context.lineTo(9,-10);
      context.lineTo(9,10);
      context.closePath();
      context.fillStyle=gradient;
      context.fill();
      context.strokeStyle='#fff';
      context.lineWidth=2.8;
      context.stroke();
      context.lineWidth=1.6;
      context.beginPath();
      context.moveTo(-5,0);
      context.lineTo(5,0);
      context.moveTo(1,-4);
      context.lineTo(5,0);
      context.lineTo(1,4);
      context.stroke();
      context.restore();
    }
  },[grid,overlay,scale,theme,annotations,thumbnail,marks,drawing,path,drivingRoute,start,goal,arrival,robot,lastKnown,displayWidth,view?.zoom]);

  const pointerPoint=(event:React.PointerEvent<HTMLCanvasElement>)=>{
    const rect=event.currentTarget.getBoundingClientRect();
    return {x:origin.x+(event.clientX-rect.left)/rect.width*width*resolution,
      y:origin.y+(1-(event.clientY-rect.top)/rect.height)*height*resolution};
  };
  const endPaint=(event:React.PointerEvent<HTMLCanvasElement>)=>{
    if(painting.current!==event.pointerId) return;
    painting.current=null;
    onPaintEnd?.();
  };
  return <canvas aria-hidden={thumbnail||undefined} aria-label={thumbnail?undefined:'Kartenfläche'} className={onPoint||onPaint?'map-interactive':undefined}
    style={thumbnail?undefined:{width:`min(100%, ${width*scale}px, ${fit?`${100*width/height}cqh`:`${510*width/height}px`})`,
      transform:view?`translate(${view.x}px, ${view.y}px) scale(${view.zoom})`:undefined,
      ...(cellPixels?{width:width*cellPixels,height:height*cellPixels,maxWidth:'none',maxHeight:'none',flexShrink:0,imageRendering:'pixelated' as const}:{}),
      touchAction:onPaint?'none':undefined,cursor:onPaint?'crosshair':undefined}}
    onPointerDown={onPaint?(event)=>{
      if(event.button!==0||painting.current!==null) return;
      event.preventDefault();
      painting.current=event.pointerId;
      event.currentTarget.setPointerCapture(event.pointerId);
      onPaintStart?.();
      onPaint(pointerPoint(event));
    }:undefined}
    onPointerMove={onPaint?(event)=>{if(painting.current===event.pointerId) onPaint(pointerPoint(event));}:undefined}
    onPointerUp={endPaint} onPointerCancel={endPaint} onLostPointerCapture={endPaint}
    ref={canvas} width={width*scale} height={height*scale} onClick={onPoint&&((event)=>{
      const rect=event.currentTarget.getBoundingClientRect();
      onPoint({x:origin.x+(event.clientX-rect.left)/rect.width*width*resolution,
        y:origin.y+(1-(event.clientY-rect.top)/rect.height)*height*resolution});
    })}/>;
}
