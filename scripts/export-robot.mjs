// Bake the assembled STEP viewer, including its procedural electronics and wiring, into one draw call.
import {chromium} from 'playwright';
import {readFile,writeFile} from 'node:fs/promises';
import * as T from 'three';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';
import {MeshoptSimplifier as simplify} from 'three/addons/libs/meshopt_simplifier.module.js';
const html=await readFile('docs/assembly/XPlorer-Konstruktionsverzeichnis.html','utf8');
const browser=await chromium.launch({args:['--enable-unsafe-swiftshader']});
const positions=[],colors=[],indices=[];
await simplify.ready;
try{
  const page=await browser.newPage();
  page.on('pageerror',console.error);
  await page.evaluate(()=>{window.requestAnimationFrame=()=>0;});
  await page.setContent(html.replace('window.xplorer.crossings=()=>{',`window.assembly={Ks,di,nf};window.xplorer.crossings=()=>{`));
  await page.waitForFunction(()=>window.assembly!==undefined,null,{timeout:8000,polling:50});
  await page.exposeFunction('batch',parts=>parts.forEach(({p,i,c})=>{
    const data=new Float32Array(p),idx=new Uint32Array(i);
    const [reduced]=simplify.simplify(idx,data,3,Math.max(12,Math.floor(i.length*.055/3)*3),.015,['Permissive']);
    const used=new Map();
    for(const n of reduced){
      if(!used.has(n)){
        used.set(n,positions.length/3);
        // Forward CAD -Y, up +Z, left +X. Origin at the LiDAR.
        positions.push(-p[n*3+1]/1000,p[n*3+2]/1000,-p[n*3]/1000);
        colors.push(...c.map(x=>Math.round(Math.min(1,x)*255)));
      }
      indices.push(used.get(n));
    }
  }));
  await page.evaluate(async()=>{
    const parts=[];
    const {Ks,di,nf}=window.assembly;nf(0);
    for(const root of [...Ks.map(k=>k.group),...di.map(w=>w.mesh)]){
      root.updateWorldMatrix(true,true);
      for(const m of root.children.length?root.children:[root]){
        if(!m.isMesh||!m.visible||m.material.map||!m.material.color||m.material.opacity<.45)continue;
        const g=m.geometry.clone().applyMatrix4(m.matrixWorld),pos=g.attributes.position;
        if(parts.length===40)await window.batch(parts.splice(0));
        parts.push({p:Array.from(pos.array),i:g.index?Array.from(g.index.array):Array.from({length:pos.count},(_,i)=>i),c:m.material.color.toArray()});
      }
    }
    await window.batch(parts);
  });
}finally{await browser.close();}
const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(positions,3));
g.setAttribute('color',new T.Uint8BufferAttribute(colors,3,true));g.setIndex(indices);g.computeBoundingBox();
console.log(g.boundingBox,indices.length/3,'triangles');g.translate(0,-g.boundingBox.min.y,0);
const mesh=new T.Mesh(g,new T.MeshStandardMaterial({vertexColors:true,flatShading:true,side:T.DoubleSide}));
mesh.name='XPlorer STEP v102';
globalThis.FileReader=class {async readAsArrayBuffer(blob){this.result=await blob.arrayBuffer();this.onloadend();}};
const glb=await new GLTFExporter().parseAsync(mesh,{binary:true});
await writeFile('software/web/assets/xplorer.glb',Buffer.from(glb));
