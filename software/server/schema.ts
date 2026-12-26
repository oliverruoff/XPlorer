import {z} from 'zod';
import type {DockReference} from './dock-reference.ts';

export const name = z.string().trim().min(1).max(80);
export const point = z.object({x:z.number().min(-100).max(100),y:z.number().min(-100).max(100)});
export const pose = point.extend({heading:z.number().min(-Math.PI).max(Math.PI)});
export const polygon = z.array(point).min(3).max(100).refine(vertices =>
  Math.abs(vertices.reduce((area, p, i) => {
    const next = vertices[(i + 1) % vertices.length];
    return area + p.x * next.y - p.y * next.x;
  }, 0)) > 0.0001, 'Polygon needs a nonzero area');
export const annotation = z.discriminatedUnion('kind', [
  z.object({kind:z.literal('room'), name, vertices:polygon, arrival:pose}),
  z.object({kind:z.literal('keep-out'), name, vertices:polygon}),
  z.object({kind:z.literal('carpet'), name, vertices:polygon}),
  z.object({kind:z.literal('poi'), name, center:point, radius:z.number().min(.05).max(5)}),
  z.object({kind:z.literal('pose'), name, pose}),
  z.object({kind:z.literal('dock'), name, approach:pose, finalApproach:z.literal(true).optional()})
]);
export const dockingSettings=z.object({
  lowBatteryEnabled:z.boolean(),batteryPercent:z.int().min(1).max(100),
  idleEnabled:z.boolean(),idleMinutes:z.int().min(1).max(1440)
});
export type DockingSettings=z.infer<typeof dockingSettings>;
export const defaultDocking:DockingSettings={lowBatteryEnabled:false,batteryPercent:20,idleEnabled:false,idleMinutes:10};
export const chargingSettings=z.object({
  netChargeAmps:z.number().min(.01).max(5),
  detectUnderLoad:z.boolean(),
  currentDropAmps:z.number().min(.05).max(5),
  voltageRise:z.number().min(.05).max(2),
  confirmSeconds:z.number().min(1).max(8),
  relieveSound:z.boolean()
});
export type ChargingSettings=z.infer<typeof chargingSettings>;
export const defaultCharging:ChargingSettings={
  netChargeAmps:.02,detectUnderLoad:true,currentDropAmps:.25,voltageRise:.25,confirmSeconds:1.8,relieveSound:true
};
export const segment = z.object({distance:z.number().min(-2).max(2), turn:z.number().min(-Math.PI).max(Math.PI)});
export const schemas = {
  'stop-robot':z.object({}),
  'list-places':z.object({floor:name.optional()}),
  'list-movements':z.object({}),
  'get-job':z.object({id:z.uuid()}),
  'get-lidar-scan':z.object({}),
  'get-robot-status':z.object({}),
  'relocalize':z.object({floor:name.optional(),hint:pose.optional()}),
  'drive-distance':z.object({distance:z.number().min(-2).max(2)}),
  'gesture':z.object({gesture:z.enum(['nod','shake','look-left','look-right']),intent:z.enum(['reaction','request'])}),
  'navigate-to':z.object({name,revision:z.uuid().optional(),waitForRoute:z.boolean().optional()}),
  'navigate-point':point.extend({revision:z.uuid(),waitForRoute:z.boolean().optional()}),
  'get-map':z.object({floor:name.optional(),at:point.optional()}),
  'create-poi':z.object({name,floor:name.optional(),center:point.optional(),radius:z.number().min(.05).max(5).default(.15)}),
  'delete-poi':z.object({name,floor:name.optional()}),
  'remember-position':z.union([
    z.object({name,revision:z.uuid(),dock:pose}),
    z.object({name,revision:z.uuid().optional(),dock:z.never().optional()})
  ]),
  'remember-movement':z.object({name,replace:z.boolean().optional()}),
  'replay-movement':z.object({name}),
  'teach-movement':z.object({action:z.enum(['start','save','cancel','status']),name:name.optional(),replace:z.boolean().optional()}),
  'edit-movement':z.object({action:z.enum(['rename','delete']),name,newName:name.optional()}),
  'create-zone':z.object({zone:annotation.refine(a => a.kind==='room'||a.kind==='keep-out')}),
  'dock':z.object({name:name.optional(),revision:z.uuid().optional(),recoveryPose:pose.optional(),recoveryBackoff:z.boolean().optional()}),
  'set-wake-word':z.object({word:name})
};
export type ToolName = keyof typeof schemas;
export type Pose = z.infer<typeof pose>;
// Calibration is produced only from live hardware. Never accept wall geometry
// or cell exemptions in an annotation submitted by a dashboard client.
type DrawnAnnotation=z.infer<typeof annotation>;
export type DockRecording={
  start:Pose;
  steps:import('./movement.ts').MotorStep[];
  trace:{ms:number;pose:Pose}[];
};
export type DockStation=Extract<DrawnAnnotation,{kind:'dock'}>&{corner?:DockReference;recording?:DockRecording};
export type Annotation=Exclude<DrawnAnnotation,{kind:'dock'}>|DockStation;
export type Segment = z.infer<typeof segment>;
export type Mode = 'remote'|'autonomous'|'setup';
export type Grid = {width:number;height:number;resolution:number;origin:{x:number;y:number};cells:number[]};
export type Revision = {id:string;floor:string;grid:Grid;annotations:Annotation[]};
export type MapTexture = {id:string;slot:string;pose:Pose;receivedAt:number};

export const reasoningLevels=['off','minimal','low','medium','high','xhigh','max'] as const;
export const chatSettings=z.object({
  model:z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9._:-]+$/),
  reasoning:z.enum(reasoningLevels)
});
export type ChatSettings=z.infer<typeof chatSettings>;
export const defaultChat:ChatSettings={model:'gpt-6.2-sol',reasoning:'medium'};

export const companionSettings=z.object({
  personality:z.string().trim().max(500),
  greeting:z.boolean(),
  lowBattery:z.number().int().min(5).max(40),
  motionDistanceCm:z.number().int().min(30).max(120).default(40),
  noProgressSeconds:z.number().int().min(5).max(120).default(22)
});
export type CompanionSettings=z.infer<typeof companionSettings>;
export const defaultCompanion:CompanionSettings={personality:'Friendly and brief.',greeting:false,lowBattery:20,motionDistanceCm:40,noProgressSeconds:22};
