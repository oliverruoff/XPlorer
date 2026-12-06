import assert from 'node:assert/strict';
import {test} from 'node:test';
import {scanMatcher,stationaryGrid} from '../software/server/scan-map.ts';

const room=[[-2,-1.7],[.7,-1.7],[.7,-1],[2.5,-1],[2.5,2],[-2,2]];

function sample(x=0,y=0,heading=0,vertices=room) {
  return {yaw:null,observedAt:Date.now(),ranges:Array.from({length:360},(_,index)=>{
    const angle=(index-180)*Math.PI/180+heading;
    const dx=Math.cos(angle),dy=Math.sin(angle);
    const distances=vertices.map(([ax,ay],i)=>{
      const [bx,by]=vertices[(i+1)%vertices.length], sx=bx-ax,sy=by-ay;
      const determinant=dx*sy-dy*sx;
      const ray=((ax-x)*sy-(ay-y)*sx)/determinant;
      const segment=((ax-x)*dy-(ay-y)*dx)/determinant;
      return ray>0&&segment>=0&&segment<=1?ray:Infinity;
    });
    const distance=Math.min(...distances);
    return Number.isFinite(distance)?distance:null;
  })};
}

test('stationary capture preserves unknown cells and can match after carrying and rotating',()=>{
  const grid=stationaryGrid(sample());
  assert.ok(grid);
  assert.ok(grid.cells.includes(-1));
  assert.ok(grid.cells.includes(0));
  assert.ok(grid.cells.includes(100));
  const result=scanMatcher(grid)(sample(.55,.45,.5));
  assert.ok(result);
  assert.ok(Math.hypot(result.pose.x-.55,result.pose.y-.45)<.2);
  assert.ok(Math.abs(result.pose.heading-.5)<.2);
});

test('missing returns and symmetric headings do not produce a location',()=>{
  const symmetric=[[-2,-2],[2,-2],[2,2],[-2,2]];
  const scan=sample(0,0,0,symmetric);
  assert.equal(stationaryGrid({...scan,ranges:Array(360).fill(null)}),null);
  const grid=stationaryGrid(scan);
  assert.ok(grid);
  assert.equal(scanMatcher(grid)(scan),null);
});
