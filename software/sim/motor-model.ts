// Straight commands are regulated speed profiles, NOT raw PWM. The bridge
// averages the absolute calibration scales when converting encoder rates.
export const metresPerTick=(.0000864+.0000840)/2;
const ticks=new Map([[108,1260],[144,2040],[180,2340]]);
export type Load='floor'|'resistance'|'lip';

// Illustrative load cases, not measurements. Static drag exceeds rolling
// drag. A small lip can be crossed by momentum or the existing fast profile.
export function heldByLoad(load:Load,duty:number,speed:number){
  if(load==='lip')return speed<.155&&duty<180;
  return load==='resistance'&&speed<.025&&duty<144;
}

export function straightSpeed(command:number){
  const rate=ticks.get(Math.abs(command));
  if(rate===undefined)throw new Error('Unsupported balanced drive profile');
  return Math.sign(command)*rate*metresPerTick;
}

// 10 ms integration. Separate powered and coasting response. Neither time
// constant is calibrated; preserve a dead stop on a mechanically locked wheel.
export function motorStep(speed:number,target:number){
  const tau=target===0?.04:.065;
  return speed+(target-speed)*(1-Math.exp(-.01/tau));
}
