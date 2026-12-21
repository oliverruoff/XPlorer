export const dockApproachDistance=.30;

export function dockStart(tip:{x:number;y:number;heading:number},distance=dockApproachDistance) {
  return {x:tip.x-distance*Math.cos(tip.heading),y:tip.y-distance*Math.sin(tip.heading)};
}

export function dockBearing(tip:{x:number;y:number},tail:{x:number;y:number}) {
  if(Math.hypot(tip.x-tail.x,tip.y-tail.y)>=.01) return Math.atan2(tip.y-tail.y,tip.x-tail.x);
}
