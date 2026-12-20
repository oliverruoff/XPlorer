import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Color} from 'three';
import {extendGrid,mapAlignment} from '../software/server/map-extension.ts';
import {walls} from '../software/web/map-mesh.ts';

const start={x:0,y:0,heading:0};
const alignment=mapAlignment(start,start);
const grid=(cells:number[],x=0)=>({width:cells.length,height:1,resolution:.25,origin:{x,y:0},cells});

test('capture updates walls in known cells and preserves cells without measurements',()=>{
  const base=grid([0,100,100,0]);
  const result=extendGrid(base,grid([100,0,-1]),alignment);
  assert.equal(result.changed,true);
  assert.deepEqual(result.grid.cells,[100,0,100,0]);
  assert.deepEqual(base.cells,[0,100,100,0]);
  assert.equal(extendGrid(base,grid([0,100,-1]),alignment).changed,false);
});

test('3D comparison colors added and removed walls even when the map origin shifts',()=>{
  const base=grid([100,0,100]);
  const result=extendGrid(base,grid([100,0,100,-1],-.25),alignment);
  assert.deepEqual(result.grid,grid([100,0,100,100],-.25));
  const mesh=walls(result.grid,false,undefined,base);
  try {
    const positions=mesh.geometry.getAttribute('position'),colors=mesh.geometry.getAttribute('color');
    const topColors=new Set<string>();
    for(let i=0;i<positions.count;i++){
      if(positions.getY(i)===1)topColors.add(new Color(colors.getX(i),colors.getY(i),colors.getZ(i)).getHexString());
    }
    assert.deepEqual(topColors,new Set(['67f99b','ff777b','c8e3f9']));
  } finally {
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
});
