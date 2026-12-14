type Snapshot={job:{action:string;status:string}|null;telemetry:{battery:number|null;charging:boolean|null}};
export function mood({job,telemetry:t}:Snapshot,low:number){
  const trip=job && ['navigate-to','navigate-point','dock'].includes(job.action);
  if(trip && job.status==='blocked')return 'puzzled';
  if(trip && job.status==='localization required')return 'lost';
  if(t.charging)return 'charging';
  if(t.battery!==null && t.battery<=low)return 'sleepy';
  if(trip && job.status==='paused')return 'patient';
  if(trip && job.status==='running')return 'focused';
  return 'curious';
}
export function thought(feeling:ReturnType<typeof mood>,hour:number){
  return {
    puzzled:'🤔 Meine letzte Route war blockiert. Plan B?',
    lost:'🧭 Ich brauche Hilfe beim Orientieren.',
    charging:'🔋 Ich gönne mir einen Schluck Strom.',
    sleepy:'🥱 Mir geht der Saft aus. Zeit zum Laden!',
    patient:'⏸️ Ich warte auf dein Zeichen.',
    focused:'🧐 Jetzt zählen die Zentimeter.',
    curious:hour<6||hour>=22?'🌙 Auch noch wach?':hour<11?'☀️ Guten Morgen! Was erkunden wir heute?':'👀 Was stellen wir heute an?'
  }[feeling];
}
