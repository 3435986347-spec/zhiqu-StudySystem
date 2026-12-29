import fs from 'node:fs';
import path from 'node:path';
import { analyzePng } from './tools/preview.js';
import { runHookEvent } from './hooks.js';

const privateWork = /(?:不|别|勿|拒绝|禁止|严禁|不可|不要|不能|不得|不准|不允许|不许).{0,8}(?:发|传|联网|上网|网络)|(?:no|never|don't|do not|cannot|without).{0,12}(?:send|upload|internet|network|share)|离线|禁止联网|不得联网|不要联网|不联网|私有|隐私|保密|不外传|不要外传|offline|private|confidential|do not (?:upload|use the internet)/i;
const subject = [['寺庙|寺院','Chinese temple'],['雪松','Cedrus'],['火星车','Mars rover'],['连杆','Linkage (mechanical)'],['地形','Terrain']];
const image = (type,bytes)=>({ type:'image_url',image_url:{url:'data:image/'+type+';base64,'+bytes.toString('base64')} });

// Public lookup is opt-in and uses a fixed dictionary. No project string, file,
// prompt, or model-selected host is ever passed to the remote endpoint.
async function publicPhoto(topic,signal,request) {
  const url=new URL('https://en.wikipedia.org/api/rest_v1/page/summary/'+encodeURIComponent(topic));
  const read=async url=>{
    const response=await request(url,{signal:AbortSignal.any ? AbortSignal.any([signal,AbortSignal.timeout(6500)].filter(Boolean)) : signal,
      redirect:'error',headers:{'User-Agent':'Zhiqu-CLI/1 (https://zhiqustudy.com)'}});
    if (!response.ok) throw new Error('unavailable');
    const chunks=[];
    let length=0;
    for await (const chunk of response.body) {
      if ((length+=chunk.length)>600000) throw new Error('too large');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  };
  const meta=JSON.parse((await read(url)).toString());
  const src=new URL(meta.thumbnail.source);
  if (src.origin!=='https://upload.wikimedia.org' || src.username || src.password || src.search) return;
  const bytes=await read(src);
  const type=bytes[0]===255 && bytes[1]===216 ? 'jpeg' : analyzePng(bytes)?'png':null;
  if (type) return {source:src.href, image:image(type,bytes)};
}

export async function sceneReferences(ctx,plan,signal) {
  const refs=[];
  if (!['ask','auto'].includes(ctx.mode) || ctx.execReadOnly || ctx.local.hosted || ctx.local.allowedTools) return refs;
  const auth=plan.networkPrompt ?? plan.text;
  const offline=privateWork.test(plan.text);
  // Require a direct grant for reference images. An upload of an unrelated
  // deliverable (or a filename elsewhere in the prompt) grants no access.
  const canSend=!offline && ctx.model?.vision!==false &&
    /(?:^|[，。！？、,;；!\n])\s*(?:(?:允许|可以|可)(?:发送|上传)(?:本地)?参考(?:图(?:片)?|照片)(?:给模型)?|send (?:the )?reference images? to (?:the )?model)\s*(?=$|[，。！、,;；!\n])/i.test(auth);
  const guard=ctx.local.guard;
  for (const match of auth.matchAll(/(?:^|[\s@"'`（(])([\p{L}\d_./-]+\.(?:png|jpe?g))\b/giu)) {
    if (refs.length===3) break;
    const source=match[1];
    const clause=auth.slice(0,match.index+1).split(/[，。！？,;；!\n]/).at(-1);
    if (!/(?:参考|参照|对照|reference)\s*(?:图(?:片)?|照片|images?)?\s*[:：@`"'（( ]*$/i.test(clause)) continue;
    if (path.win32.isAbsolute(source) || /(^|\/)(?:\.git|\.zhiqu|\.\.)(\/|$)/.test(source)) continue;
    const candidate=guard.resolveReference?.(source);
    if (!candidate?.path) continue;
    if (ctx.hooks?.length && (await runHookEvent(ctx.hooks,'PreToolUse',{name:'read_file',args:{path:source},root:ctx.root})).deny) continue;
    try {
      const stat=fs.lstatSync(candidate.path);
      if (!stat.isFile() || stat.size>1000000) continue;
      const bytes=fs.readFileSync(candidate.path);
      const png=bytes.length>24 && bytes.readUInt32BE(16)*bytes.readUInt32BE(20)<=4000000 && analyzePng(bytes);
      const type=png?'png':bytes[0]===255 && bytes[1]===216?'jpeg':null;
      if (type) refs.push({source, ...(canSend ? {image:image(type,bytes)} : {localOnly:true,analysis:png || undefined})});
    } catch { /* missing is unknown */ }
  }
  if (ctx.mode==='auto' && !offline && ctx.local.sandboxNetwork==='on' && ctx.model?.vision!==false &&
      /允许联网|联网(?:搜索|查找|查询)|use the internet/i.test(auth) && /参考|参照|对照|照片|reference/i.test(auth)) {
    const topic=subject.find(([pattern])=>new RegExp(pattern).test(auth))?.[1];
    if (topic && (!ctx.hooks?.length || !(await runHookEvent(ctx.hooks,'PreToolUse',{name:'web_fetch',args:{topic},root:ctx.root})).deny)) {
      try {
        const ref=await publicPhoto(topic,signal,ctx.sceneRequest || fetch);
        if (ref) refs.push(ref);
      } catch { signal?.throwIfAborted(); }
    }
  }
  return refs;
}
