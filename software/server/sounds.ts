import type {SoundCue} from './media-schema.ts';
import recipes from './sound-recipes.json' with {type:'json'};

export type Call={pitches:number[];ms:number;gap?:number;level?:number};

export const phrases:Record<SoundCue,Call[]>={
  ...Object.fromEntries(recipes.sounds.map(({cue,phrase})=>[cue,phrase])) as Record<Exclude<SoundCue,'wake-acknowledged'>,Call[]>,
  'wake-acknowledged':[
    {pitches:[408,452,437],ms:145,level:.95,gap:29},
    {pitches:[510,585,573,536],ms:215,level:.88,gap:20}
  ]
};

export const audioRate=16000;

export function wav(pcm:Buffer) {
  return Buffer.from(wavBytes(pcm));
}

export function wavBytes(pcm:Uint8Array) {
  const bytes=new Uint8Array(44+pcm.length);
  const header=new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('RIFF'),0);
  bytes.set(new TextEncoder().encode('WAVEfmt '),8);
  bytes.set(new TextEncoder().encode('data'),36);
  header.setUint32(4,pcm.length+36,true);
  header.setUint32(16,16,true);
  header.setUint16(20,1,true);
  header.setUint16(22,1,true);
  header.setUint32(24,audioRate,true);
  header.setUint32(28,audioRate*2,true);
  header.setUint16(32,2,true);
  header.setUint16(34,16,true);
  header.setUint32(40,pcm.length,true);
  bytes.set(pcm,44);
  return bytes;
}

export function robotSound(cue:SoundCue) {
  return wav(Buffer.from(robotPcm(cue)));
}

export function robotPcm(cue:SoundCue,phrase=phrases[cue],leadingMs=cue==='wake-acknowledged'?90:0,syllabic=false) {
  const wake=cue==='wake-acknowledged';
  const attack=syllabic?.016:cue==='relieve'?.14:wake||cue==='greeting'?.019:cue==='angry'?.026:.038;
  const release=syllabic?.045:cue==='relieve'?.46:cue==='greeting'?.06:wake?.085:cue==='angry'?.055:.115;
  const body=wake?-.14:cue==='angry'?.12:cue==='annoyed'?.06:0;
  const samplesPerMs=audioRate/1000;
  const leadingSamples=Math.round(leadingMs*samplesPerMs);
  const calls=phrase.map(({pitches,ms,gap=0,level=1})=>({
    contour:pitches.map(Math.log2),level,length:Math.round(ms*samplesPerMs),silence:Math.round(gap*samplesPerMs)
  }));
  const pcm=new Uint8Array(2*calls.reduce((sum,call)=>sum+call.length+call.silence,leadingSamples));
  const samples=new DataView(pcm.buffer);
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
      samples.setInt16(offset,Math.round(6500*level*envelope*timbre),true);
      offset+=2;
    }
    offset+=2*silence;
  }
  return pcm;
}
