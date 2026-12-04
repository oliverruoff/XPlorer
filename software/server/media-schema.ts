import {z} from 'zod';

export const moods=['greeting','happy','playful','thinking','confused','annoyed','angry','sad','surprised','success','attention'] as const;
export type Mood=(typeof moods)[number];
export const soundCues=[...moods,'wake-acknowledged'] as const;
export type SoundCue=(typeof soundCues)[number];
export const mediaSchemas={
  'get-media-capabilities':z.object({}),
  'express-mood':z.object({mood:z.enum(moods)}),
  'take-photo':z.object({}),
  'analyze-photo':z.object({id:z.uuid(),question:z.string().trim().min(1).max(500)}),
  'record-audio':z.object({seconds:z.number().int().min(1).max(10)}),
  'transcribe-audio':z.object({id:z.uuid()}),
  'play-audio':z.object({id:z.uuid()}),
  'list-media':z.object({}),
  'delete-media':z.object({id:z.uuid()})
};
export type MediaTool=keyof typeof mediaSchemas;
