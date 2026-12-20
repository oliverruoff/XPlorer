import {phrases,robotPcm,wavBytes,type Call} from '../server/sounds.ts';
import type {SoundCue} from '../server/media-schema.ts';
import {voiceContour} from './contour.ts';

const cue=document.querySelector<HTMLSelectElement>('#cue')!;
const record=document.querySelector<HTMLButtonElement>('#record')!;
const stop=document.querySelector<HTMLButtonElement>('#stop')!;
const status=document.querySelector('#status')!;
const reference=document.querySelector<HTMLAudioElement>('#reference')!;
const original=document.querySelector<HTMLAudioElement>('#original')!;
const preview=document.querySelector<HTMLAudioElement>('#preview')!;
const pitch=document.querySelector<HTMLInputElement>('#pitch')!;
const pitchValue=document.querySelector<HTMLOutputElement>('#pitch-value')!;
const profile=document.querySelector<HTMLElement>('#profile')!;
const profileBars=document.querySelector('#profile-bars')!;
const profileEnd=document.querySelector('#profile-end')!;
const profileReset=document.querySelector<HTMLButtonElement>('#profile-reset')!;
const download=document.querySelector<HTMLAnchorElement>('#download')!;
const recipe=document.querySelector<HTMLAnchorElement>('#recipe')!;
const collect=document.querySelector<HTMLButtonElement>('#collect')!;
const exportAll=document.querySelector<HTMLButtonElement>('#export')!;
const remove=document.querySelector<HTMLButtonElement>('#remove')!;
const collection=document.querySelector('#collection')!;
const collectionStatus=document.querySelector('#collection-status')!;
type Recipe={cue:SoundCue;leadingMs:number;phrase:Call[]};
const storageKey='xplorer-sound-studio-recipes';
let saved:Recipe[]=[];
try {
  const stored:unknown=JSON.parse(localStorage.getItem(storageKey)??'[]');
  if(Array.isArray(stored)) saved=stored;
} catch {
  collectionStatus.textContent='Gespeicherte Sammlung konnte nicht geladen werden.';
}
let currentRecipe:Recipe|undefined;
let audio:AudioBuffer|undefined;
let recorder:MediaRecorder|undefined;
let contour:Call[]|undefined;
let bars:{time:number;base:number;input:HTMLInputElement;fill:HTMLSpanElement}[]=[];

function replaceUrl(previous:string,blob:Blob) {
  if(previous.startsWith('blob:')) URL.revokeObjectURL(previous);
  return URL.createObjectURL(blob);
}

for(const name of Object.keys(phrases)) cue.add(new Option(name,name));

function updateCollection() {
  collection.textContent=saved.length?saved.map(sound=>sound.cue).join(', '):'Noch keine Sounds übernommen.';
  exportAll.disabled=!saved.length;
  remove.disabled=!saved.some(sound=>sound.cue===cue.value);
}

function saveCollection(message:string) {
  updateCollection();
  try {
    localStorage.setItem(storageKey,JSON.stringify(saved));
    collectionStatus.textContent=message;
  } catch {
    collectionStatus.textContent=`${message} Die Sammlung ist nur bis zum Schließen dieser Seite verfügbar.`;
  }
}

function buildProfile(calls:Call[]) {
  let end=0;
  const spans=calls.map(call=>{
    const start=end;
    end+=call.ms+(call.gap??0);
    return {start,call};
  });
  const count=Math.max(4,Math.min(24,Math.ceil(end/65)));
  const center=phrases[cue.value as SoundCue][0].pitches[0];
  profileEnd.textContent=`${(end/1000).toFixed(2)} s`;
  profileBars.replaceChildren();
  bars=[];
  for(let i=0;i<count;i++) {
    const time=end*(i+.5)/count;
    const span=spans.find(({start,call})=>call.level!==0&&time>=start&&time<start+call.ms);
    const bar=document.createElement('div');
    bar.className='pitch-bar';
    profileBars.append(bar);
    if(!span) continue;

    const {call,start}=span;
    const index=(call.pitches.length-1)*(time-start)/call.ms;
    const left=Math.floor(index);
    const lower=Math.log2(call.pitches[left]/center);
    const upper=Math.log2(call.pitches[left+1]/center);
    const base=12*(lower+(upper-lower)*(index-left));
    const fill=document.createElement('span');
    const input=document.createElement('input');
    input.type='range';
    input.min='-20';
    input.max='20';
    input.step='0.1';
    input.value=base.toFixed(1);
    input.setAttribute('aria-label',`Tonhöhe bei ${(time/1000).toFixed(2)} Sekunden`);
    input.addEventListener('input',renderPreview);
    bar.append(fill,input);
    bars.push({time,base:Number(input.value),input,fill});
  }
  profile.hidden=!bars.length;
}

function profileShift(time:number) {
  const right=bars.findIndex(bar=>bar.time>=time);
  const shift=(bar:typeof bars[number])=>Number(bar.input.value)-bar.base;
  if(!bars.length) return 0;
  if(right===0) return shift(bars[0]);
  if(right===-1) return shift(bars[bars.length-1]);
  const a=bars[right-1], b=bars[right];
  return shift(a)+(shift(b)-shift(a))*(time-a.time)/(b.time-a.time);
}

function renderPreview() {
  const semitones=Number(pitch.value);
  pitchValue.value=`${semitones>0?'+':''}${semitones} ${Math.abs(semitones)===1?'Halbton':'Halbtöne'}`;
  if(!contour) return;
  const name=cue.value as SoundCue;
  for(const {input,fill} of bars) {
    fill.style.setProperty('--height',`${100*(Number(input.value)+20)/40}%`);
  }
  let start=0;
  const calls=contour.map(call=>{
    const pitches=call.pitches.map((hz,i)=>{
      const time=start+call.ms*i/(call.pitches.length-1);
      return Math.round(hz*2**((semitones+profileShift(time))/12)*10)/10;
    });
    start+=call.ms+(call.gap??0);
    return {...call,pitches};
  });
  const wave=new Blob([wavBytes(robotPcm(name,calls,0))],{type:'audio/wav'});
  preview.src=replaceUrl(preview.src,wave);
  download.href=replaceUrl(download.href,wave);
  download.download=`${name}.wav`;
  currentRecipe={cue:name,leadingMs:0,phrase:calls};
  const json=JSON.stringify(currentRecipe,null,2);
  recipe.href=replaceUrl(recipe.href,new Blob([json],{type:'application/json'}));
  recipe.download=`${name}.json`;
  download.hidden=recipe.hidden=false;
  collect.disabled=false;
}

async function synthesize() {
  const name=cue.value as SoundCue;
  updateCollection();
  reference.src=replaceUrl(reference.src,new Blob([wavBytes(robotPcm(name))],{type:'audio/wav'}));
  if(!audio) return;
  cue.disabled=true;
  record.disabled=true;
  pitch.disabled=true;
  profile.hidden=true;
  collect.disabled=true;
  currentRecipe=undefined;
  contour=undefined;
  download.hidden=recipe.hidden=true;
  if(preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
  preview.removeAttribute('src');
  preview.load();
  try {
    contour=await voiceContour(audio,phrases[name]);
    buildProfile(contour);
    renderPreview();
    pitch.disabled=false;
    status.textContent=`Fertig · ${audio.duration.toFixed(2)} s`;
  } catch(error) {
    status.textContent=(error as Error).message;
  } finally {
    cue.disabled=false;
    record.disabled=false;
  }
}

cue.addEventListener('change',()=>void synthesize());
pitch.addEventListener('input',renderPreview);
profileReset.addEventListener('click',()=>{
  for(const bar of bars) bar.input.value=String(bar.base);
  renderPreview();
});
collect.addEventListener('click',()=>{
  if(!currentRecipe) return;
  const sound=currentRecipe;
  saved=[...saved.filter(item=>item.cue!==sound.cue),sound];
  saveCollection(`${sound.cue} übernommen.`);
});
remove.addEventListener('click',()=>{
  saved=saved.filter(sound=>sound.cue!==cue.value);
  saveCollection(`${cue.value} entfernt.`);
});
exportAll.addEventListener('click',()=>{
  const file=new Blob([JSON.stringify({version:1,sounds:saved},null,2)],{type:'application/json'});
  const url=URL.createObjectURL(file);
  const link=document.createElement('a');
  link.href=url;
  link.download='xplorer-sound-rezepte.json';
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
});
stop.addEventListener('click',()=>recorder?.stop());
record.addEventListener('click',async()=>{
  record.disabled=true;
  cue.disabled=true;
  status.textContent='Warte auf Mikrofonfreigabe …';
  let stream:MediaStream|undefined;
  let context:AudioContext|undefined;
  try {
    if(!navigator.mediaDevices?.getUserMedia) throw new Error('Öffne das Studio über localhost, damit der Browser das Mikrofon freigibt.');
    stream=await navigator.mediaDevices.getUserMedia({audio:true});
    context=new AudioContext();
    const input=stream;
    const decoder=context;
    const capture=new MediaRecorder(input);
    const chunks:Blob[]=[];
    capture.ondataavailable=event=>chunks.push(event.data);
    capture.onstop=async()=>{
      clearTimeout(limit);
      recorder=undefined;
      stop.disabled=true;
      input.getTracks().forEach(track=>track.stop());
      try {
        const recording=new Blob(chunks,{type:capture.mimeType});
        status.textContent='Ermittle die Tonkurve …';
        audio=await decoder.decodeAudioData(await recording.arrayBuffer());
        original.src=replaceUrl(original.src,recording);
        await synthesize();
      } catch {
        status.textContent='Die Aufnahme konnte nicht gelesen werden. Versuch es noch einmal.';
      } finally {
        await decoder.close();
        cue.disabled=false;
        record.disabled=false;
      }
    };
    capture.start();
    recorder=capture;
    const limit=window.setTimeout(()=>{if(capture.state==='recording') capture.stop();},15000);
    stop.disabled=false;
    status.textContent='Aufnahme läuft · maximal 15 Sekunden';
  } catch(error) {
    stream?.getTracks().forEach(track=>track.stop());
    if(context) await context.close();
    status.textContent=`Mikrofon nicht verfügbar: ${(error as Error).message}`;
    cue.disabled=false;
    record.disabled=false;
  }
});

void synthesize();
