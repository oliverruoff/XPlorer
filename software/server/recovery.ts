import {randomUUID} from 'node:crypto';
import type {Pose} from './schema.ts';

export type Decision='retry'|'left'|'right'|'stop';
export type Incident={error:string;pose:Pose;goal:Pose;revision:string};
export type Help=(incident:Incident,signal:AbortSignal)=>Promise<Decision>;

export const recoveryInstructions=[
  'Dein Ziel ist, den ursprünglichen Navigationsauftrag möglichst abzuschließen.',
  'Untersuche die Situation selbst: Nutze bei Bedarf den aktuellen Roboterstatus, LiDAR, Karte, Fahrauftrag und bei Bildunterstützung die Kamera. Vergleiche die aktuellen Beobachtungen mit dem Fehler und wähle den sinnvollsten nächsten Schritt. Ein altes Hindernisprotokoll allein ist kein Grund aufzugeben.',
  'Wähle retry, wenn ein vorübergehender oder unbestätigter Kartenblocker vorliegen kann und kein konkreter Grund gegen eine erneute Prüfung spricht. retry ist keine Fahrfreigabe: Der Regler prüft im Stand zwei neue Messungen, bestätigt die Position und plant zum ursprünglichen Ziel. Er fährt erst bei sicherem Weg.',
  'Bei einer konkreten lokalen Blockade wähle left oder right, wenn die Daten eine plausible freie Seite zeigen. Das ist ein kurzer geplanter Ausweichversuch relativ zum Roboter, danach wird das ursprüngliche Ziel neu geplant. Jede Bewegung bleibt an Karten- und LiDAR-Prüfungen gebunden.',
  'Eine Meldung „Zielbereich blockiert“ beweist kein Hindernis direkt am Roboter. Unklare oder fehlende Messwerte beweisen keinen freien Weg, sind für sich allein aber kein Grund, eine erneute Prüfung im Stand abzulehnen.',
  'Wähle stop bei einem konkreten Grund gegen eine Fortsetzung, etwa unsicherer Position, Sensorfehler oder einer bestätigten Blockade ohne plausiblen Ausweg. Nutze keine anderen Fahrbefehle.'
].join('\n');

// A connected terminal must keep polling. One outstanding request, no queued drives.
export class Recovery {
  private seen=-Infinity;
  private pending?:{event:Incident&{id:string};finish:(choice:Decision)=>void};
  get connected(){return performance.now()-this.seen<=3500;}
  poll(){this.seen=performance.now();return this.pending?.event??null;}
  disconnect(){this.seen=-Infinity;this.pending?.finish('stop');}
  decide(id:string,choice:Decision){
    if(this.pending?.event.id!==id)return false;
    this.pending.finish(choice);return true;
  }
  ask:Help=(incident,signal)=>{
    if(signal.aborted||!this.connected||this.pending)return Promise.resolve('stop');
    return new Promise<Decision>(resolve=>{
      const stop=()=>finish('stop');
      const timer=setTimeout(stop,45000);
      const finish=(choice:Decision)=>{
        clearTimeout(timer);signal.removeEventListener('abort',stop);this.pending=undefined;resolve(choice);
      };
      this.pending={event:{...incident,id:randomUUID()},finish};
      signal.addEventListener('abort',stop,{once:true});
    });
  };
}
