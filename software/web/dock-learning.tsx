import type {DockStation,Revision} from '../server/schema.ts';

export type LearnedDock={revision:string;station:DockStation};

export function existingDock(map:Revision,name:string) {
  return map.annotations.some(a=>a.kind==='dock'&&a.name.toLowerCase()===name.trim().toLowerCase());
}

export function DockLearning({charging,pending,replace}:{charging:boolean;pending:boolean;replace:boolean}){
  return <section className="dock-learning">
    <strong>{pending?'Ecke wird vermessen …':charging?'Ladekontakt erkannt':'Ladekontakt erforderlich'}</strong>
    <p role="status">{pending?'Bitte den Roboter stehen lassen. Er prüft die Position und misst beide Wände.':
      'Stelle den Roboter zum Laden in die Ecke. Der LiDAR ermittelt die Position, die Richtung und den Platz für die Anfahrt. Der Roboter bleibt stehen.'}</p>
    {replace&&<small>Die bisherige Ladestation mit diesem Namen wird in einer neuen Kartenversion aktualisiert.</small>}
  </section>;
}
