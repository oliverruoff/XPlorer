import {useEffect,useRef,useState} from 'react';

const contentType='application/x-xplorer-backup';

export function BackupSettings({connected}:{connected:boolean}) {
  const [file,setFile]=useState<File|null>(null);
  const [pending,setPending]=useState(false);
  const [message,setMessage]=useState('');
  const [failed,setFailed]=useState(false);
  const picker=useRef<HTMLInputElement>(null);
  const restart=useRef<'waiting'|'disconnected'|null>(null);
  useEffect(()=>{
    if(restart.current==='waiting'&&!connected)restart.current='disconnected';
    else if(restart.current==='disconnected'&&connected){window.location.reload();return;}
  },[connected]);
  const blocked=!connected||pending;

  async function transfer(restore:boolean){
    if(restore&&(!file||!window.confirm(`Backup „${file.name}“ wiederherstellen? Das ersetzt den aktiven Datenstand und startet das Dashboard neu.`)))return;
    setPending(true);
    setFailed(false);
    setMessage(restore?'Backup wird geprüft und wiederhergestellt …':'Backup wird erstellt …');
    let restarting=false;
    try {
      const headers=new Headers();
      if(restore)headers.set('Content-Type',contentType);
      const response=await fetch(`/api/backup/${restore?'restore':'export'}`,{
        headers,method:restore?'POST':'GET',body:restore?file:null
      });
      if(!response.ok) {
        const error=await response.json().catch(()=>({}));
        throw Error(error.error??response.statusText);
      }
      if(restore){
        const result=await response.json();
        restarting=result.restarting===true;
        if(restarting)restart.current='waiting';
        setFile(null);
        if(picker.current)picker.current.value='';
        setMessage(restarting?'Backup übernommen. Das Dashboard startet neu.':'Backup übernommen. Ein Neustart aktiviert den Datenstand.');
      } else {
        const data=await response.blob();
        const url=URL.createObjectURL(data);
        const link=document.createElement('a');
        link.href=url;
        link.download=response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1]??'xplorer.xplorer-backup';
        link.click();
        window.setTimeout(()=>URL.revokeObjectURL(url),30_000);
        setMessage('Backup heruntergeladen.');
      }
    } catch(error) {
      setFailed(true);
      setMessage((error as Error).message);
    } finally {
      setPending(restarting);
    }
  }

  return <div className="settings-backup">
    <h3>Backup und Wiederherstellung</h3>
    <p className="muted">Sichert Robotereinstellungen, Maps mit Texturen, gespeicherte Orte, Skills und Erinnerungen.
      Die Datei kann Zugangsdaten enthalten. Das Raspberry-Pi-System und seine Dienstkonfiguration sind nicht Teil des Backups.</p>
    <div className="actions">
      <button type="button" disabled={blocked} onClick={()=>void transfer(false)}>Backup exportieren</button>
    </div>
    <div className="actions">
      <input ref={picker} type="file" aria-label="XPlorer-Backup-Datei" accept=".xplorer-backup" disabled={pending}
        onChange={event=>setFile(event.target.files?.[0]??null)}/>
      <button type="button" disabled={blocked||!file} onClick={()=>void transfer(true)}>Backup wiederherstellen</button>
    </div>
    {message&&<p role={failed?'alert':'status'}>{message}</p>}
  </div>;
}
