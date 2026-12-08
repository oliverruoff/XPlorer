import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {paintGrid} from '../software/web/grid-brush.ts';
import {createApp} from '../software/server/app.ts';

test('brush interpolates strokes, clips at edges, and leaves original grids intact',()=>{
  const grid={width:10,height:10,resolution:.1,origin:{x:0,y:0},cells:Array(100).fill(-1)};
  const painted=paintGrid(grid,{x:.05,y:.05},{x:.95,y:.95},1,0);
  for(let i=0;i<10;i++) assert.equal(painted.cells[i*10+i],0);
  assert.ok(grid.cells.every(value=>value===-1));
  const edge=paintGrid(grid,{x:0,y:0},{x:0,y:0},3,100);
  assert.equal(edge.cells.filter(value=>value===100).length,4);
  assert.equal(edge.cells.length,100);
});

test('editing the active raster publishes a new active revision and refreshes robot state',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-grid-editor-'));
  const {app,robot}=await createApp({directory,token:'local-testing-token',simulated:true,provider:'simulator'});
  try {
    robot.store.createFloor('test');
    const base=robot.store.saveDraft('test',{width:10,height:10,resolution:.1,origin:{x:0,y:0},cells:Array(100).fill(0)},
      [{kind:'poi',name:'test',center:{x:.5,y:.5},radius:.1}]);
    robot.store.activate('test',base.id);
    robot.revision=base.id;
    robot.floor=base.floor;
    robot.pose={x:.5,y:.5,heading:0};
    const updates=robot.state().mapUpdates;
    const login=await app.inject({method:'POST',url:'/api/login',payload:{token:'local-testing-token'}});
    const cookie=String(login.headers['set-cookie']).split(';')[0];
    const edit=(changes:unknown)=>app.inject({method:'POST',url:'/api/map/edit',headers:{cookie},
      payload:{id:base.id,annotations:base.annotations,changes}});
    const result=await edit([[5,100],[6,-1]]);
    assert.equal(result.statusCode,200,result.body);
    const updated=result.json();
    assert.notEqual(updated.id,base.id);
    assert.deepEqual(updated.annotations,base.annotations);
    assert.deepEqual({...updated.grid,cells:[]},{...base.grid,cells:[]});
    assert.equal(updated.grid.cells[5],100);
    assert.equal(updated.grid.cells[6],-1);
    assert.equal(robot.store.revision(base.id).grid.cells[5],0);
    assert.equal(robot.store.floors().find(row=>row.name==='test')?.active,updated.id);
    assert.equal(robot.revision,updated.id);
    assert.equal(robot.state().mapUpdates,updates+1);
    assert.deepEqual(robot.pose,{x:.5,y:.5,heading:0});
    const inactive=await edit([[7,100]]);
    assert.equal(inactive.statusCode,200);
    assert.equal(robot.store.floors().find(row=>row.name==='test')?.active,updated.id);
    robot.drive('test',.1,0);
    const duringDrive=await app.inject({method:'POST',url:'/api/map/edit',headers:{cookie},
      payload:{id:updated.id,annotations:base.annotations,changes:[[8,100]]}});
    assert.ok(duringDrive.statusCode>=400);
    assert.equal(robot.store.floors().find(row=>row.name==='test')?.active,updated.id);
    robot.release('test');
    for(const changes of [[[100,100]],[[-1,0]],[[1,50]],[[1.5,0]]]) {
      assert.ok((await edit(changes)).statusCode>=400);
    }
  } finally {
    await app.close();
    rmSync(directory,{recursive:true,force:true});
  }
});
