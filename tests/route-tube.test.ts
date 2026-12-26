import assert from 'node:assert/strict';
import test from 'node:test';
import {Box3} from 'three';
import {routeTube} from '../software/web/map-mesh.ts';

test('planned route stays 30 cm above ground with a 15 cm diameter through turns and replans',()=>{
  const tube=routeTube();
  const start={x:1,y:2};
  tube.update([start,start,{x:3,y:2},{x:3,y:4}]);
  const bounds=()=>new Box3().setFromObject(tube.mesh);
  const box=bounds();
  assert.ok(Math.abs(box.min.y-.225)<1e-6&&Math.abs(box.max.y-.375)<1e-6);
  assert.ok(Math.abs(box.min.x-.925)<1e-6&&Math.abs(box.min.z+4.075)<1e-6);
  tube.update([{x:5,y:1},{x:6,y:1}]);
  assert.ok(Math.abs(bounds().min.x-4.925)<1e-6);
  tube.update([start,start]);
  assert.equal(tube.mesh.visible,false);
  tube.update([]);
  assert.equal(tube.mesh.visible,false);
});
