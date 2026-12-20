import type {Mood} from './media-schema.ts';
import {robotPcm,wav,type Call} from './sounds.ts';

const register:Record<Mood,number>={
  greeting:2,happy:3,playful:4,thinking:-1,confused:1,annoyed:-2,
  angry:-3,sad:-5,surprised:5,success:2,attention:0,relieve:-2
};

export function speechPhrase(text:string,mood:Mood='attention',pitch=0) {
  const clauses=text.matchAll(/([^\n.!?…,;:]+)([.!?…,;:\n]*)/gu);
  const phrase:Call[]=[];
  for(const [,words,punctuation] of clauses) {
    const syllables=(words.match(/[\p{L}\p{N}]+/gu)??[]).flatMap(word=>{
      const vowels=word.toLowerCase().match(/[aeiouyäöüàáâèéêìíòóùú]+/gu);
      return (vowels??[word]).map((vowel,i)=>({vowel,stress:i===0,wordEnd:i===(vowels?.length??1)-1}));
    });
    const available=syllables.slice(0,60-phrase.length);
    if(!available.length) continue;

    const question=punctuation.includes('?');
    const emphasis=punctuation.includes('!');
    const continuation=/[,;:]/.test(punctuation);
    const last=available.length-1;
    for(const [i,{vowel,stress,wordEnd}] of available.entries()) {
      const color=/[ieyäé]/.test(vowel)?1.2:/[ouöü]/.test(vowel)?-1:0;
      const tone=register[mood]+pitch+color+(stress?1:0)-1.5*i/Math.max(1,last);
      const atEnd=i===last;
      const shape=atEnd
        ? question?[0,-.7,1.5,4.5]:emphasis?[0,3.8,1.7,-2.8]:continuation?[0,1.5,.9,.4]:[0,.8,-1.2,-2.8]
        : [-.6,stress?1.7:.6,.4,-.7];
      phrase.push({
        pitches:shape.map(offset=>480*2**((tone+offset)/12)),
        ms:(stress?125:95)+(atEnd?65:0)+(mood==='sad'?20:0),
        gap:atEnd?(continuation?100:160):wordEnd?32:8,
        level:emphasis&&atEnd?.98:mood==='sad'?.72:stress?.88:.76
      });
    }
    if(phrase.length===60) break;
  }
  const duration=phrase.reduce((ms,call)=>ms+call.ms+(call.gap??0),0);
  const speed=Math.min(1,10_000/duration);
  return phrase.map(call=>({...call,ms:Math.round(call.ms*speed),gap:Math.round((call.gap??0)*speed)}));
}

export function robotSpeech(text:string,mood:Mood='attention',pitch=0) {
  return wav(Buffer.from(robotPcm(mood,speechPhrase(text,mood,pitch),0,true)));
}
