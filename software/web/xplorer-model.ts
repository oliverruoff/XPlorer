import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {toCreasedNormals} from 'three/addons/utils/BufferGeometryUtils.js';

// The STEP export has no normals. Smooth curved surfaces, but retain sharp seams.
export async function loadXPlorer(){
  const {scene}=await new GLTFLoader().loadAsync(new URL('./assets/xplorer.glb',import.meta.url).href);
  scene.traverse(mesh=>{
    if(!(mesh instanceof T.Mesh))return;
    const source=mesh.geometry;
    mesh.geometry=toCreasedNormals(source,Math.PI/5);
    if(source!==mesh.geometry)source.dispose();
    mesh.material.dispose();
    mesh.material=new T.MeshStandardMaterial({color:0xffffff,roughness:.65,side:T.DoubleSide});
  });
  return scene;
}
