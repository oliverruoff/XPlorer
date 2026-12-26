export const driveSpeeds={
  slow:{maxDuty:108,pivotDuty:90},
  normal:{maxDuty:144,pivotDuty:108},
  fast:{maxDuty:180,pivotDuty:132}
} as const;

export type DriveSpeed=keyof typeof driveSpeeds;
export const driveSpeedOptions=['fast','normal','slow'] as const satisfies readonly DriveSpeed[];
export const defaultDriveSpeed:DriveSpeed='normal';

// Keep both wheels within the selected profile, preserving the turn radius.
export function joystickWheelDuty(linear:number,angular:number,speed:DriveSpeed='slow'):[number,number] {
  const {maxDuty,pivotDuty}=driveSpeeds[speed];
  const forward=linear/.12*maxDuty,turn=angular/.55*pivotDuty;
  const scale=Math.max(1,(Math.abs(forward)+Math.abs(turn))/maxDuty);
  return [Math.round((forward-turn)/scale),Math.round((forward+turn)/scale)];
}

// Initial wheel duties measured for the bridge's balanced straight-drive profiles.
const wheelDuty={slow:[132,90],normal:[163,113],fast:[176,133]} as const;

export function pivotWheelDuty(angular:number,magnitude:number=driveSpeeds.fast.pivotDuty):[number,number] {
  if(!angular) return [0,0];
  const duty=Math.sign(angular)*Math.min(driveSpeeds.fast.maxDuty,magnitude);
  return [-duty,duty];
}

export function manualWheelDuty(linear:number,angular:number,profile:DriveSpeed,legacy=false):[number,number] {
  const {maxDuty}=driveSpeeds[profile];
  if(!linear) return pivotWheelDuty(angular);
  const direction=Math.sign(linear);
  if(!angular) return [direction*maxDuty,direction*maxDuty];

  const turn=Math.min(1,Math.abs(angular)/.55);
  // Steering chooses the inside wheel regardless of travel direction.
  // In reverse, the rear leads into the turn and the nose swings outward.
  const leftInside=angular>0;
  if(!legacy){
    // Velocity setpoints already account for the differences between motors.
    // Keep the outside wheel at the selected speed and mirror the inside wheel.
    const outside=direction*maxDuty;
    const inside=direction*Math.round(maxDuty*(1-.28*turn));
    return leftInside?[inside,outside]:[outside,inside];
  }
  const inside=1-.12*turn;
  const outside=1+.24*turn;
  const [left,right]=wheelDuty[profile];
  const duty=(base:number,scale:number)=>direction*Math.min(driveSpeeds.fast.maxDuty,Math.round(base*scale));
  return [duty(left,leftInside?inside:outside),duty(right,leftInside?outside:inside)];
}
