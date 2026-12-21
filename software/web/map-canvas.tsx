import {useEffect,useRef,useState} from 'react';
import type {Annotation,Grid,Pose} from '../server/schema.ts';
import {dockStart} from '../docking.ts';
import {navigationRadius} from '../server/chassis.ts';

export type MapPoint=Pick<Pose,'x'|'y'>;
export function cropMap(grid:Grid,center:MapPoint,width:number,height:number):Grid {
  const {resolution,origin}=grid;
  const left=Math.round((center.x-origin.x)/resolution-width/2);
  const bottom=Math.round((center.y-origin.y)/resolution-height/2);
  return {...grid,width,height,origin:{x:origin.x+left*resolution,y:origin.y+bottom*resolution},
    cells:Array.from({length:width*height},(_,i)=>{
      const col=left+i%width,row=bottom+Math.floor(i/width);
      return col>=0&&col<grid.width&&row>=0&&row<grid.height?grid.cells[row*grid.width+col]:-1;
    })};
}

export const mapColors={carpet:'--map-carpet',room:'--map-room','keep-out':'--map-keep-out',poi:'--map-poi',pose:'--map-place',dock:'--map-dock'};
const noPoints:MapPoint[]=[];
const noAnnotations:Annotation[]=[];

import type {Overlay} from '../server/changes.ts';
import {keys,layers} from './live-overlay.tsx';
export function MapCanvas({grid,overlay,annotations=noAnnotations,theme,thumbnail=false,fit=false,marks=noPoints,drawing,dockArrow,dockBlocked=false,path,drivingRoute=false,start,goal,arrival,robot,lastKnown=false,onPoint,onPaint,onPaintStart,onPaintEnd,cellPixels,view}:{
  grid:Grid;overlay?:Overlay|null;annotations?:Annotation[];theme:string|null;thumbnail?:boolean;fit?:boolean;
  view?:{zoom:number;x:number;y:number};
  marks?:MapPoint[];drawing?:Annotation['kind'];dockArrow?:Pose|null;dockBlocked?:boolean;path?:MapPoint[]|null;drivingRoute?:boolean;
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
    const renderedWidth=displayWidth*(view?.zoom??1);
    const dockColor=colorToken(mapColors.dock);
    const arrow=(tip:Pose,editable=false,distance?:number)=>{
      const tail=dockStart(tip,distance);
      const pixel=renderedWidth>0?width*scale/renderedWidth:1;
      const arrowPixels=Math.hypot(x(tail.x)-x(tip.x),y(tail.y)-y(tip.y));
      const unit=Math.min(pixel,arrowPixels/10);
      const wing=(angle:number)=>({x:tip.x-.125*Math.cos(angle),y:tip.y-.125*Math.sin(angle)});
      if(editable){
        const half=navigationRadius,c=Math.cos(tip.heading),s=Math.sin(tip.heading);
        const front={x:tip.x+half*c,y:tip.y+half*s};
        const back={x:tail.x-half*c,y:tail.y-half*s};
        const corner=(point:MapPoint,side:number)=>({x:point.x-side*half*s,y:point.y+side*half*c});
        context.beginPath();
        [corner(back,-1),corner(front,-1),corner(front,1),corner(back,1)]
          .forEach((point,index)=>index?context.lineTo(x(point.x),y(point.y)):context.moveTo(x(point.x),y(point.y)));
        context.closePath();
        context.fillStyle=dockBlocked?'#df6e3980':'#3585ba60';
        context.fill();
      }
      const head=[wing(tip.heading-.50),tip,wing(tip.heading+.50)];
      const shaft=[tail,{x:tip.x-.10*Math.cos(tip.heading),y:tip.y-.10*Math.sin(tip.heading)}];
      dot(tip,'#fff',editable?8*unit:4*unit,dockColor);
      line(shaft,'#fff',false,editable?10*unit:7*unit);
      line(shaft,dockColor,false,editable?6*unit:4*unit);
      context.beginPath();
      head.forEach((point,index)=>index?context.lineTo(x(point.x),y(point.y)):context.moveTo(x(point.x),y(point.y)));
      context.closePath();
      context.fillStyle=dockColor;
      context.fill();
      context.strokeStyle='#fff';
      context.lineWidth=2*unit;
      context.stroke();
      if(editable)dot(tail,dockColor,7*unit,'#fff');
    };
    for(const entry of annotations) {
      const learned=entry.kind==='carpet'&&'learned' in entry&&entry.learned===true;
      const color=colorToken(learned?'--map-learned':mapColors[entry.kind]);
      if(entry.kind==='room'||entry.kind==='keep-out'||entry.kind==='carpet') line(entry.vertices,color,true);
      if(entry.kind==='poi') dot(entry.center,color,entry.radius/resolution*scale,color+'36');
      const point=entry.kind==='room'?entry.arrival:entry.kind==='poi'?entry.center:entry.kind==='pose'?entry.pose:
        entry.kind==='dock'?entry.approach:{x:entry.vertices.reduce((sum,p)=>sum+p.x,0)/entry.vertices.length,
          y:entry.vertices.reduce((sum,p)=>sum+p.y,0)/entry.vertices.length};
      if(entry.kind!=='keep-out'&&entry.kind!=='carpet'&&entry.kind!=='dock') dot(point,color,thumbnail?2:4);
      if(learned)dot(point,color,thumbnail?2:4);
      else label(point,entry.kind==='dock'?`⚡ ${entry.name}`:entry.name,color);
    }
    if(drawing) {
      const color=colorToken(mapColors[drawing]);
      if(drawing==='room'||drawing==='keep-out'||drawing==='carpet') line(marks,color,marks.length>=3,4);
      if(drawing==='poi'&&marks.length===2) dot(marks[0],color,Math.hypot(marks[1].x-marks[0].x,marks[1].y-marks[0].y)/resolution*scale,color+'36');
      if(drawing!=='dock')marks.forEach(point=>dot(point,color,5,paper));
    }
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
      const gradient=context.createLinearGradient(-10,-8,9,8);
      gradient.addColorStop(0,lastKnown?'#737373':colorToken('--map-robot'));
      gradient.addColorStop(1,lastKnown?'#9c9c9c':colorToken('--map-robot-end'));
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
    for(const entry of annotations)if(entry.kind==='dock'){
      if(entry.finalApproach)arrow(entry.approach,false,entry.corner?.entryDistance);
      else dot(entry.approach,'#fff',4,dockColor);
    }
    if(dockArrow)arrow(dockArrow,true);
  },[grid,overlay,scale,theme,annotations,thumbnail,marks,drawing,dockArrow,dockBlocked,path,drivingRoute,start,goal,arrival,robot,lastKnown,displayWidth,view?.zoom]);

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
