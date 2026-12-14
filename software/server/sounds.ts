import type {SoundCue} from './media-schema.ts';

type Call={pitches:number[];ms:number;gap?:number;level?:number};

const phrases:Record<SoundCue,Call[]>={
  greeting:[
    {pitches:[385,405,460,490,475],ms:520,level:.72,gap:105},
    {pitches:[420,448,522,553,526],ms:650,level:.82}
  ],
  happy:[
    {pitches:[395,410,453,529,595,585,557],ms:740,level:.87,gap:88},
    {pitches:[478,520,574,612,581],ms:470,level:.74}
  ],
  playful:[
    {pitches:[410,435,477,535,581,571,529],ms:560,level:.82,gap:118},
    {pitches:[455,464,500,562,587,550],ms:510,level:.75}
  ],
  thinking:[
    {pitches:[369,375,381,389,391,386],ms:570,level:.66,gap:150},
    {pitches:[379,383,390,405,420,416],ms:590,level:.72}
  ],
  confused:[
    {pitches:[348,350,358,375,406,452,517,584,638],ms:1350,level:.83}
  ],
  annoyed:[
    {pitches:[388,413,432,441,440,458,464],ms:495,level:.79,gap:105},
    {pitches:[402,427,445,469,482,482],ms:570,level:.85}
  ],
  angry:[
    {pitches:[350,378,416,453,488,508,510],ms:510,level:.89,gap:80},
    {pitches:[420,459,504,547,569,569,565],ms:620,level:.95}
  ],
  sad:[
    {pitches:[540,534,518,495,462,427,394,366,345],ms:1490,level:.68}
  ],
  surprised:[
    {pitches:[360,373,438,571,656,661,625,568],ms:1120,level:.86}
  ],
  success:[
    {pitches:[390,409,444,480,522,560,583,583,575],ms:1280,level:.85}
  ],
  attention:[
    {pitches:[440,465,517,553,525],ms:490,level:.87,gap:145},
    {pitches:[448,473,526,560,532],ms:540,level:.85}
  ],
  'wake-acknowledged':[
    {pitches:[408,452,437],ms:110,level:.95,gap:24},
    {pitches:[510,585,573,536],ms:168,level:.88,gap:28}
  ]
};

export const audioRate=16000;

export function wav(pcm:Buffer) {
  const header=Buffer.alloc(44);
  header.write('RIFF',0);
  header.writeUInt32LE(pcm.length+36,4);
  header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16);
  header.writeUInt16LE(1,20);
  header.writeUInt16LE(1,22);
  header.writeUInt32LE(audioRate,24);
  header.writeUInt32LE(audioRate*2,28);
  header.writeUInt16LE(2,32);
  header.writeUInt16LE(16,34);
  header.write('data',36);
  header.writeUInt32LE(pcm.length,40);
  return Buffer.concat([header,pcm]);
}

export function robotSound(cue:SoundCue) {
  const wake=cue==='wake-acknowledged';
  const attack=wake?.019:cue==='angry'?.026:.038;
  const release=wake?.065:cue==='angry'?.055:.115;
  const body=wake?-.14:cue==='angry'?.12:cue==='annoyed'?.06:0;
  const samplesPerMs=audioRate/1000;
  const leadingSamples=wake?90*samplesPerMs:0;
  const calls=phrases[cue].map(({pitches,ms,gap=0,level=1})=>({
    contour:pitches.map(Math.log2),level,length:Math.round(ms*samplesPerMs),silence:Math.round(gap*samplesPerMs)
  }));
  const pcm=Buffer.alloc(2*calls.reduce((sum,call)=>sum+call.length+call.silence,leadingSamples));
  let offset=leadingSamples*2;
  for(const {contour,level,length,silence} of calls) {
    let phase=0;
    for(let i=0;i<length;i++) {
      const t=i/(length-1);
      const position=t*(contour.length-1);
      const segment=Math.min(contour.length-2,Math.floor(position));
      const fraction=position-segment;
      // Blend pitch without breaking the oscillator phase between control points.
      const ease=.35*fraction+.65*(.5-.5*Math.cos(Math.PI*fraction));
      const arc=Math.sin(Math.PI*t);
      const flutter=.12*arc*Math.sin(2*Math.PI*5.2*i/audioRate);
      const pitch=contour[segment]+(contour[segment+1]-contour[segment])*ease+flutter/12;
      phase+=2*Math.PI*2**pitch/audioRate;
      const edge=Math.min(1,i/(attack*audioRate),(length-1-i)/(release*audioRate));
      const envelope=(.5-.5*Math.cos(Math.PI*edge))*(.82+.18*arc);
      const timbre=Math.sin(phase+(.16+body+.08*arc)*Math.sin(2*phase))
        +(.10+.04*arc)*Math.sin(2*phase)+.035*Math.sin(3*phase);
      pcm.writeInt16LE(Math.round(6500*level*envelope*timbre),offset);
      offset+=2;
    }
    offset+=2*silence;
  }
  return wav(pcm);
}
