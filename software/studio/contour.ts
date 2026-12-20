import type {Call} from '../server/sounds.ts';

const hopMs=15;
const detectionRate=8000;

function pitchAt(samples:Float32Array,start:number) {
  const window=240;
  const minLag=12;
  const maxLag=100;
  if(start+window+maxLag>samples.length) return 0;
  const correlations=new Float32Array(maxLag+2);
  for(let lag=minLag-1;lag<=maxLag+1;lag++) {
    let cross=0, left=0, right=0;
    for(let i=start;i<start+window;i++) {
      const a=samples[i], b=samples[i+lag];
      cross+=a*b;
      left+=a*a;
      right+=b*b;
    }
    correlations[lag]=cross/(Math.sqrt(left*right)||1);
  }
  const threshold=Math.max(.65,.9*Math.max(...correlations));
  for(let lag=minLag;lag<=maxLag;lag++) {
    const left=correlations[lag-1], peak=correlations[lag], right=correlations[lag+1];
    if(peak>=threshold&&peak>left&&peak>=right) {
      const offset=.5*(left-right)/(left-2*peak+right);
      return detectionRate/(lag+offset);
    }
  }
  return 0;
}

function smoothContour(pitches:number[]) {
  const known=pitches.flatMap((pitch,index)=>pitch?[{pitch,index}]:[]);
  if(!known.length) return [];

  // A tracker can briefly report a harmonic instead of the fundamental.
  for(let i=1;i<known.length;i++) {
    const previous=known[i-1];
    const current=known[i];
    const jump=current.pitch-previous.pitch;
    const octaves=Math.round(jump);
    if(current.index-previous.index<=4&&octaves&&Math.abs(jump-octaves)<.22)
      current.pitch-=octaves;
  }
  const stable=known.map((point,i)=>{
    const neighbors=known.slice(Math.max(0,i-2),i+3)
      .filter(neighbor=>Math.abs(neighbor.index-point.index)<=4)
      .map(neighbor=>neighbor.pitch).sort((a,b)=>a-b);
    return {...point,pitch:neighbors[Math.floor(neighbors.length/2)]};
  });
  let next=0;
  const filled=pitches.map((_,i)=>{
    while(next<stable.length-1&&stable[next].index<i) next++;
    const right=stable[next];
    const left=stable[Math.max(0,next-1)];
    if(i<=left.index) return left.pitch;
    if(i>=right.index) return right.pitch;
    return left.pitch+(right.pitch-left.pitch)*(i-left.index)/(right.index-left.index);
  });
  // Centered smoothing preserves the timing of the bend without stair-stepping.
  const weights=[1,2,3,4,3,2,1];
  return filled.map((_,i)=>weights.reduce((sum,weight,j)=>{
    const index=Math.max(0,Math.min(filled.length-1,i+j-3));
    return sum+weight*filled[index];
  },0)/16);
}

export async function voiceContour(audio:AudioBuffer,reference:Call[]) {
  // Keep the full recording length, including pauses. Resample only for pitch detection.
  const duration=Math.round(audio.duration*1000);
  const context=new OfflineAudioContext(1,Math.max(1,Math.ceil(audio.duration*detectionRate)),detectionRate);
  const source=context.createBufferSource();
  source.buffer=audio;
  source.connect(context.destination);
  source.start();
  const samples=(await context.startRendering()).getChannelData(0);
  const hop=hopMs*detectionRate/1000;
  const frames=Array.from({length:Math.ceil(duration/hopMs)},(_,i)=>{
    const chunk=samples.subarray(i*hop,(i+1)*hop);
    return {rms:Math.sqrt(chunk.reduce((sum,value)=>sum+value*value,0)/Math.max(1,chunk.length)),pitch:0};
  });
  const peak=Math.max(0,...frames.map(frame=>frame.rms));
  frames.forEach((frame,i)=>{
    if(frame.rms>Math.max(.001,peak*.08)) {
      const hz=pitchAt(samples,Math.max(0,Math.min(i*hop-110,samples.length-342)));
      if(hz) frame.pitch=Math.log2(hz);
    }
  });
  const contour=smoothContour(frames.map(frame=>frame.pitch));
  if(!contour.length) throw new Error('Keine klare Tonhöhe erkannt. Versuch es mit einem gesummten oder gezogenen Laut.');
  const voiced=contour.filter((_,i)=>frames[i].pitch).sort((a,b)=>a-b);
  const voiceCenter=voiced[Math.floor(voiced.length/2)];
  const target=reference.flatMap(call=>call.pitches.map(Math.log2));
  const center=target.reduce((sum,pitch)=>sum+pitch,0)/target.length;
  const range=Math.max(.16,(Math.max(...target)-Math.min(...target))/2);
  const calls:Call[]=[];
  let start=0;
  while(start<frames.length) {
    const audible=frames[start].rms>Math.max(.001,peak*.08);
    let end=start+1;
    while(end<frames.length&&(frames[end].rms>Math.max(.001,peak*.08))===audible) end++;
    const ms=Math.min(duration,end*hopMs)-start*hopMs;
    if(audible) {
      const pitches=contour.slice(start,end).map(pitch=>{
        const limit=range*1.35;
        const change=limit*Math.tanh((pitch-voiceCenter)*.8/limit);
        return Math.round(10*2**(center+change))/10;
      });
      if(pitches.length===1) pitches.push(pitches[0]);
      calls.push({pitches,ms,level:.9});
    } else if(calls.length) {
      calls[calls.length-1].gap=ms;
    } else {
      calls.push({pitches:[440,440],ms,level:0});
    }
    start=end;
  }
  return calls;
}
