export const driveSpeeds={
  slow:{maxDuty:90,pivotDuty:75},
  normal:{maxDuty:120,pivotDuty:90},
  fast:{maxDuty:150,pivotDuty:110}
} as const;

export type DriveSpeed=keyof typeof driveSpeeds;
export const driveSpeedOptions=['fast','normal','slow'] as const satisfies readonly DriveSpeed[];
export const defaultDriveSpeed:DriveSpeed='normal';

// Initial wheel duties measured for the bridge's balanced straight-drive profiles.
const wheelDuty={slow:[110,75],normal:[136,94],fast:[147,111]} as const;

export function manualWheelDuty(linear:number,angular:number,profile:DriveSpeed):[number,number] {
  const {maxDuty,pivotDuty}=driveSpeeds[profile];
  if(!linear) {
    if(!angular) return [0,0];
    const pivot=Math.sign(angular)*Math.max(driveSpeeds.fast.pivotDuty,pivotDuty);
    return [-pivot,pivot];
  }
  const direction=Math.sign(linear);
  if(!angular) return [direction*maxDuty,direction*maxDuty];

  const turn=Math.min(1,Math.abs(angular)/.55);
  const leftInside=angular*linear>0;
  const inside=1-.12*turn;
  const outside=1+.24*turn;
  const [left,right]=wheelDuty[profile];
  const duty=(base:number,scale:number)=>direction*Math.min(driveSpeeds.fast.maxDuty,Math.round(base*scale));
  return [duty(left,leftInside?inside:outside),duty(right,leftInside?outside:inside)];
}
