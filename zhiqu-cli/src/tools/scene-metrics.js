// These functions also run in the page's main world. Renderer/scene values are
// diagnostic only. Visibility and pixels are sampled separately by the harness.
// Local-space diagnostics. Bound every scan and leave unavailable channels absent.
export function surfaceStats(g,group) {
  const {position,normal,uv}=g.attributes || {};
  if (!position?.array || !Number.isInteger(position.count)) return;
  const read=(attr,i,n=3)=>{
    if (!Number.isInteger(i)||i<0||i>=position.count||!attr?.array||attr.isInterleavedBufferAttribute||attr.normalized) return;
    const values=Array.from({length:n},(_,j)=>attr.array[i*n+j]);
    if (values.every(Number.isFinite)) return values;
  };
  const sub=(a,b)=>a.map((x,i)=>x-b[i]);
  const len=v=>Math.hypot(...v);
  const angle=(a,b)=>Math.acos(Math.max(-1,Math.min(1,a.reduce((sum,v,i)=>sum+v*b[i],0)/len(a)/len(b))))*180/Math.PI;
  const result={};
  if (Array.isArray(g.userData?.seams)) for (const pair of g.userData.seams.slice(0,512)) {
    if (!pair || pair.cut || pair.periodic) continue;
    const {a,b}=pair;
    if (!read(position,a)||!read(position,b)) continue;
    const seam=result.seam??={};
    seam.gap=Math.max(seam.gap||0,len(sub(read(position,a),read(position,b))));
    const na=read(normal,a),nb=read(normal,b),ua=read(uv,a,2),ub=read(uv,b,2);
    if (na&&nb&&len(na)&&len(nb)) seam.normalDegrees=Math.max(seam.normalDegrees||0,angle(na,nb));
    if (ua&&ub) seam.uv=Math.max(seam.uv||0,len(sub(ua,ub)));
  }
  if (!group && Array.isArray(g.groups) && g.groups.length) {
    result.groups=g.groups.slice(0,8).filter(x=>Number.isInteger(x.start)&&x.start>=0&&Number.isInteger(x.count)&&x.count>0)
      .map(x=>({materialIndex:Number(x.materialIndex),...surfaceStats(g,x)}));
    return result;
  }
  const edges=new Map(), incident=new Map();
  let skinny=0,fan=0,fold=0,curved=false,first;
  const start=group?.start||0;
  const count=Math.min(g.index?.count??position.count,start+Math.min(group?.count??6144,6144));
  for (let i=start;i+2<count;i+=3) {
    const points=[0,1,2].map(j=>read(position,g.index?g.index.array?.[i+j]:i+j));
    if (!points.every(Boolean)) continue;
    const [a,b,c]=points,u=sub(b,a),v=sub(c,a);
    const cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
    if (!len(cross)) continue;
    first??=cross;
    const tilt=angle(first,cross);
    if (tilt>1&&tilt<179) curved=true;
    if (Math.max(len(u),len(v),len(sub(c,b)))**2/len(cross)>20) skinny++;
    const ids=points.map(p=>p.join(','));
    ids.forEach((id,j)=>{
      const key=[id,ids[(j+1)%3]].sort().join('|');
      if (edges.has(key)) fold=Math.max(fold,angle(edges.get(key),cross));
      edges.set(key,cross);
      const n=(incident.get(id)||0)+1;
      incident.set(id,n);
      fan=Math.max(fan,n);
    });
  }
  if (curved) Object.assign(result,{skinny,fan,fold});
  return result;
}

export function inventory(scene) {
  if (!scene) return null;
  const geometries = new Set(), materials = new Set(), parts = new Map();
  let triangles = 0, instances = 0, meshes = 0;
  const stack = [[scene, '']];
  let visited = 0, sampled=0;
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
      if (type==='BufferGeometry' && sampled++<48) {
        const surface=surfaceStats(g);
        if (surface) {
          part.surface??=surface;
          const risks=surface.groups||[surface];
          for (const risk of risks) {
            if (risk.skinny) part.skinny=(part.skinny||0)+risk.skinny;
            if (risk.fold>35) part.fold=Math.max(part.fold||0,risk.fold);
            if (risk.fan>=4&&risk.fan<=12&&risk.fold>20) part.fan=true;
          }
          if (surface.seam) part.surface.seam=surface.seam;
        }
      }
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
      if (stats?.parts.some(p=>!p.name.replaceAll('/','') && (p.skinny||p.fold||p.fan))) issues.push(o.name+' 附近有匿名曲面风险，归属未知，需近景复核');
      if (/枝|松|pine|branch/i.test(o.visible+o.name) && stats?.parts.some(p=>/Cone/.test(p.type) && p.count>=3)) issues.push(o.name+' 场景有重复圆锥，归属未知，需近景复核分枝');
      continue;
    }
    if (parts.some(p=>p.skinny)) issues.push(o.name+' 狭长三角形');
    if (parts.some(p=>p.fold>35)) issues.push(o.name+' 折角风险');
    if (parts.some(p=>p.fan)) issues.push(o.name+' 粗扇形，近景复核');
    if (parts.some(p=>p.surface?.seam?.gap>1e-5 || p.surface?.seam?.normalDegrees>12 || p.surface?.seam?.uv>.02)) issues.push(o.name+' 接缝间距、法线或 UV 跳变，需核对比例');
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
      const valid = {scene:'v=>v?.isScene===true',camera:'v=>v?.isCamera===true && !v.isArrayCamera && (v.position?.length?.()??1)>0',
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
  return async (names,fast=false) => {
    const args = ['scene','camera','renderer'].map(k=>refs[k]?{objectId:refs[k]}:{value:null});
    const {result} = await cdp.call('Runtime.callFunctionOn',{objectId:receiver,returnByValue:true,
      functionDeclaration:'function(scene,camera,renderer,names,fast){const surfaceStats='+surfaceStats.toString()+';const inventory='+inventory.toString()+';return ('+readRenderer.toString()+')(scene,camera,renderer,names,fast)}',
      arguments:[...args,{value:names},{value:fast}]},4000);
    return result.value || null;
  };
}

export function readRenderer(scene,camera,renderer,names,fast) {
  const stats = renderer?.info?.render;
  const canvas = renderer?.domElement || document.querySelector('canvas');
  const pieces=[],pieceMeshes=[];
  const stack=scene?[scene]:[];
  let visited=0;
  while (stack.length && ++visited<=5000 && pieces.length<64) {
    const node=stack.pop();
    if (node.visible===false) continue;
    for (const child of node.children || []) stack.push(child);
    if (node.userData?.pieceId==null && !/碎片|瓷片|残片|shard|piece/i.test(node.name)) continue;
    const m=node.matrixWorld?.elements;
    const xyz=m?[m[12],m[13],m[14]]:[node.position?.x,node.position?.y,node.position?.z];
    if (!xyz.every(Number.isFinite)) continue;
    const item={id:String(node.id??node.name).slice(0,40),xyz};
    if (camera && globalThis.THREE?.Vector3 && canvas) {
      const p=new THREE.Vector3(...xyz).project(camera), r=canvas.getBoundingClientRect();
      if (Math.abs(p.z)<=1) item.screen=[r.x+(p.x+1)*r.width/2,r.y+(1-p.y)*r.height/2];
    }
    pieces.push(item);
    if (node.isMesh&&node.geometry) pieceMeshes.push(node);
  }
  const boxes = [];
  if (scene && camera && globalThis.THREE?.Box3 && canvas) {
    const rect = canvas.getBoundingClientRect();
    for (const name of names) {
      const obj = scene.getObjectByName?.(name);
      const estimated=!obj && name===names[0] && pieceMeshes.length>=2;
      if (!obj && !estimated) continue;
      // Clone bounds before projection. Do not move the camera or update the scene.
      const bounds = new THREE.Box3();
      const include=child=>{
        if (!child.isMesh) return;
        const g = child.isInstancedMesh ? child : child.geometry;
        const box = g.boundingBox?.clone() || (g.attributes?.position && new THREE.Box3().setFromBufferAttribute(g.attributes.position));
        if (box) bounds.union(box.applyMatrix4(child.matrixWorld));
      };
      if (estimated) pieceMeshes.forEach(include);
      else obj.traverseVisible(include);
      if (bounds.isEmpty()) continue;
      const points = [];
      for (const x of [bounds.min.x,bounds.max.x]) for (const y of [bounds.min.y,bounds.max.y]) for (const z of [bounds.min.z,bounds.max.z]) {
        const p = new THREE.Vector3(x,y,z).project(camera);
        points.push([rect.x+(p.x+1)*rect.width/2,rect.y+(1-p.y)*rect.height/2,p.z]);
      }
      if (points.flat().every(Number.isFinite)) boxes.push({name,points,estimated});
    }
  }
  return { pieces, inventory:fast?null:inventory(scene), camera:camera?.position?.toArray?.() || null, boxes,
    submitted: stats && Number.isFinite(stats.triangles) && Number.isFinite(stats.calls)
      ? { triangles:stats.triangles,calls:stats.calls,frame:stats.frame } : null };
}

// Executed in an isolated world, independent of the page's hit-test methods.
export function visibility(boxes) {
  return boxes.map(({name,points,estimated})=>{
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
    return { name, estimated, heightRatio:(bottom-top)/innerHeight,widthRatio:(right-left)/innerWidth,
      offset:[(left+right)/2/innerWidth-.5,(top+bottom)/2/innerHeight-.5],
      occlusion:visible+blocked?blocked/(visible+blocked):null, box:[left,top,right,bottom].map(Math.round), visible, blocked,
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
