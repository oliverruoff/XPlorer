import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {soundCues} from '../software/server/media-schema.ts';
import {audioRate,robotSound,wav} from '../software/server/sounds.ts';

const directory=resolve(process.argv[2]??'data/sound-preview');
mkdirSync(directory,{recursive:true});
const silence=Buffer.alloc(audioRate*2*.65);
const parts:Buffer[]=[];
let time=0;
for(const cue of soundCues) {
  const file=robotSound(cue);
  const pcm=file.subarray(44);
  if(parts.length) parts.push(silence);
  parts.push(pcm);
  writeFileSync(resolve(directory,cue+'.wav'),file);
  console.log(`${time.toFixed(2)} s  ${cue}`);
  time+=(pcm.length+silence.length)/(audioRate*2);
}
writeFileSync(resolve(directory,'xplorer-alle-klaenge.wav'),wav(Buffer.concat(parts)));
console.log(directory);
