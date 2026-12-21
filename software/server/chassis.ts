// STEP v102, horizontal projection of the 23 bodies in the assembly viewer.
// Coordinates are in metres from the LiDAR: x forward, y left.
export const lidarBehindAxle=.0665;
export const chassisRadius=.153;
export const clearance=.01;
export const navigationWidth=.26;
export const navigationRadius=navigationWidth/2;
const supports=[.1125,.1424,.1529,.1424,.1125,.1125,.1126,.1125,
  .1125,.1125,.1126,.1125,.1125,.1424,.1529,.1424].map((extent,index)=>{
  const angle=index*Math.PI/8;
  return {x:Math.cos(angle),y:Math.sin(angle),extent};
});

export function inChassis(x:number,y:number,margin:number,cellHalf=0,heading=0) {
  const c=Math.cos(heading),s=Math.sin(heading);
  return supports.every(axis=>axis.x*x+axis.y*y<=axis.extent+margin+
    cellHalf*(Math.abs(axis.x*c-axis.y*s)+Math.abs(axis.x*s+axis.y*c)));
}
