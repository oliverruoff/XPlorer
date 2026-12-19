export function DeletePosition({name,disabled,onDelete}:{name:string;disabled:boolean;onDelete:()=>void}){
  const label=`Position „${name}“ löschen`;
  return <button type="button" className="position-delete" aria-label={label} title={label} disabled={disabled}
    onClick={()=>{if(window.confirm(`${label}?`))onDelete();}}>
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>
    </svg>
  </button>;
}
