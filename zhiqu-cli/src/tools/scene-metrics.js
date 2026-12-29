// These functions also run in the page's main world. Renderer/scene values are
// diagnostic only. Visibility and pixels are sampled separately by the harness.
export function inventory(scene) {
  if (!scene) return null;
  const geometries = new Set(), materials = new Set(), parts = new Map();
  let triangles = 0, instances = 0, meshes = 0;
  const stack = [[scene, '']];
  let visited = 0;
  while (stack.length) {
    if (++visited > 50000) return null;
    const [node, parent] = stack.pop();
    if (!node || node.visible === false) continue;
    const name = (parent + '/' + (node.name || '')).slice(0,100);
    for (const child of node.children || []) stack.push([child,name]);
    if (!node.isMesh || node.material?.visible === false) continue;
    const g = node.geometry;
    const count = g?.index?.count ?? g?.attributes?.position?.count;
    const n = node.isInstancedMesh ? node.count : 1;
    if (!Number.isFinite(count) || !Number.isFinite(n)) return null;
    if (!n) continue;
    geometries.add(g);
    for (const mat of [].concat(node.material || [])) if (mat?.visible !== false) materials.add(mat);
    const tris = Math.floor(count/3)*n;
    triangles += tris;
    meshes++;
    if (node.isInstancedMesh) instances += n;
    const type = String(g.type || 'unknown').slice(0,40);
    const key = name + type;
    if (parts.size < 96 || parts.has(key)) {
      const part = parts.get(key) || {name,type,count:0,triangles:0};
      part.count += n;
      part.triangles += tris;
      parts.set(key, part);
    }
  }
  return { triangles, instances, meshes, geometries:geometries.size, materials:materials.size,
    parts:[...parts.values()].sort((a,b)=>b.triangles-a.triangles).slice(0,32) };
}

export function suspicions(stats, objects) {
  const issues = [];
  for (const o of objects || []) {
    if (o.role === 'background' || o.distance === 'far') continue;
    const parts = (stats?.parts || []).filter(p => p.name.includes(o.name));
    if (!parts.length) {
      if (/枝|松|pine|branch/i.test(o.visible+o.name) && stats?.parts.some(p=>/Cone/.test(p.type) && p.count>=3)) issues.push(o.name+' 场景有重复圆锥，归属未知，需近景复核分枝');
      continue;
    }
    const repeated = parts.some(p => /Cone|Cylinder|Sphere|Box/.test(p.type) && p.count >= 3);
    if (repeated && /枝|松|pine|branch/i.test(o.visible + o.name)) issues.push(o.name+' 重复轮廓，近景复核分枝、雪层整壳覆盖与露出的枝缘');
    if (repeated && /连接|支撑|承托|连杆|轴|檐/.test(o.parts + o.visible)) issues.push(o.name+' 侧视复核关键连接件与承托关系');
  }
  return issues;
}

// Reuse live Three.js objects even when the application kept them inside a closure.
// Query once per fresh target, never execute a selector or script supplied by a model.
export async function sceneReader(cdp, contextId) {
  const refs = {};
  for (const [name,klass] of [['scene','Scene'],['camera','PerspectiveCamera'],['renderer','WebGLRenderer']]) {
    try {
      const valid = {scene:'v=>v?.isScene===true',camera:'v=>v?.isCamera===true',
        renderer:'v=>v?.info?.render && v.domElement?.isConnected===true'}[name];
      const { result } = await cdp.call('Runtime.evaluate',{ contextId,
        expression:'('+valid+')(globalThis.'+name+') ? globalThis.'+name+' : globalThis.THREE?.'+klass+'?.prototype', objectGroup:'audit' },2000);
      if (!result.objectId) continue;
      const {result:isProto} = await cdp.call('Runtime.callFunctionOn',{objectId:result.objectId,
        functionDeclaration:'function(){return this===this.constructor?.prototype}',returnByValue:true});
      if (!isProto.value) refs[name]=result.objectId;
      else {
        const {objects} = await cdp.call('Runtime.queryObjects',{prototypeObjectId:result.objectId,objectGroup:'audit'},4000);
        const {result:single} = await cdp.call('Runtime.callFunctionOn',{objectId:objects.objectId,
          functionDeclaration:'function(){const valid=this.filter('+valid+');return valid.length===1 ? valid[0] : null}',objectGroup:'audit'});
        refs[name]=single.objectId;
      }
    } catch { /* unavailable */ }
  }
  const receiver = refs.scene || refs.renderer;
  if (!receiver) return async()=>null;
  return async names => {
    const args = ['scene','camera','renderer'].map(k=>refs[k]?{objectId:refs[k]}:{value:null});
    const {result} = await cdp.call('Runtime.callFunctionOn',{objectId:receiver,returnByValue:true,
      functionDeclaration:'function(scene,camera,renderer,names){const inventory='+inventory.toString()+';return ('+readRenderer.toString()+')(scene,camera,renderer,names)}',
      arguments:[...args,{value:names}]},4000);
    return result.value || null;
  };
}

function readRenderer(scene,camera,renderer,names) {
  const stats = renderer?.info?.render;
  const canvas = renderer?.domElement || document.querySelector('canvas');
  const boxes = [];
  if (scene && camera && globalThis.THREE?.Box3 && canvas) {
    const rect = canvas.getBoundingClientRect();
    for (const name of names) {
      const obj = scene.getObjectByName?.(name);
      if (!obj) continue;
      // Clone bounds before projection. Do not move the camera or update the scene.
      const bounds = new THREE.Box3();
      obj.traverseVisible(child => {
        if (!child.isMesh) return;
        const g = child.isInstancedMesh ? child : child.geometry;
        const box = g.boundingBox?.clone() || (g.attributes?.position && new THREE.Box3().setFromBufferAttribute(g.attributes.position));
        if (box) bounds.union(box.applyMatrix4(child.matrixWorld));
      });
      if (bounds.isEmpty()) continue;
      const points = [];
      for (const x of [bounds.min.x,bounds.max.x]) for (const y of [bounds.min.y,bounds.max.y]) for (const z of [bounds.min.z,bounds.max.z]) {
        const p = new THREE.Vector3(x,y,z).project(camera);
        points.push([rect.x+(p.x+1)*rect.width/2,rect.y+(1-p.y)*rect.height/2,p.z]);
      }
      boxes.push({name,points});
    }
  }
  return { inventory:inventory(scene), camera:camera?.position?.toArray?.() || null, boxes,
    submitted: stats && Number.isFinite(stats.triangles) && Number.isFinite(stats.calls)
      ? { triangles:stats.triangles,calls:stats.calls,frame:stats.frame } : null };
}

// Executed in an isolated world, independent of the page's hit-test methods.
export function visibility(boxes) {
  return boxes.map(({name,points})=>{
    const xs = points.map(p=>p[0]), ys = points.map(p=>p[1]);
    const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
    let visible=0,blocked=0;
    if (!points.every(p=>p[2]<-1) && !points.every(p=>p[2]>1)) {
      for (let i=0;i<5;i++) for (let j=0;j<5;j++) {
        const x=left+(right-left)*(i+.5)/5, y=top+(bottom-top)*(j+.5)/5;
        if (x<0 || x>=innerWidth || y<0 || y>=innerHeight) continue;
        const stack=document.elementsFromPoint(x,y);
        const depth=stack.findIndex(e=>e.tagName==='CANVAS');
        if (depth===0) visible++;
        if (depth>0) blocked++;
      }
    }
    return { name, box:[left,top,right,bottom].map(Math.round), visible, blocked,
      clipped:left<0||top<0||right>innerWidth||bottom>innerHeight };
  });
}

export function frameTimes() {
  return new Promise(resolve=>{
    const samples=[];
    const next=t=>{
      samples.push(t);
      if (samples.length<13) return requestAnimationFrame(next);
      const sorted=samples.slice(1).map((v,i)=>v-samples[i]).sort((a,b)=>a-b);
      resolve({ median:(sorted[5]+sorted[6])/2,p95:sorted.at(-1),samples:sorted.length });
    };
    requestAnimationFrame(next);
  });
}
