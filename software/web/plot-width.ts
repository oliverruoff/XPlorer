import {useEffect,useRef,useState} from 'react';

export function usePlotWidth() {
  const ref=useRef<SVGSVGElement>(null);
  const [width,setWidth]=useState(492);
  useEffect(()=>{
    const element=ref.current;
    if(!element) return;
    const observer=new ResizeObserver(([entry])=>setWidth(Math.max(320,Math.round(entry.contentRect.width))));
    observer.observe(element);
    return ()=>observer.disconnect();
  },[]);
  return {ref,width};
}
