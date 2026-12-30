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

// A citation records provenance, never attests to the accuracy of a measurement.
// Only identifiers already supplied in this request count. No extra fetches.
export function sourceEvidence({text,delivery='',pageClaims=[],illustrationAccepted=false,measurements}) {
  const positive=s=>s
    .replace(/(?:非|并非|没有|未经|无|未|不是|不代表|不要|无需|不要求|不涉及)(?:考古|实际|真实)?实测/g,'')
    .replace(/实测\s*(?:了)?(?:帧率|性能|耗时|加载|截图|浏览器|操作|播放|通过|多端|双端|窄屏|桌面|手机|交互|网页|FPS)/gi,'');
  const required=!illustrationAccepted && /实测|测绘|measured dimensions/i.test(positive(text)) && !/示意即可|允许推定/.test(text);
  if (!required && !/瓷|断面|剖面|文物|器物|实测|测绘|尺寸|考古|measured/i.test(text+pageClaims.join('')) && !/实测(?:尺寸|数据|剖面)|考古实测/.test(delivery)) return;
  const claims=[delivery,...pageClaims].map(positive);
  const measured=claims.filter(s=>/实测|测绘|measured dimensions/i.test(s));
  const sources=text.match(/https:\/\/[^\s，。；、"<>]+|(?:馆藏号|编号|DOI)[:： ]*[A-Za-z0-9./_-]{3,}/gi)||[];
  const illustrative=claims.some(s=>/推定|示意|推测|illustrative/i.test(s));
  const claimed=measured.flatMap(dimensions);
  const match=[...(measurements?.values()||[])].find(m=>claimed.length && measured.every(s=>s.includes(m.source)) && claimed.every(v=>m.values.includes(v)));
  const measurement=match && {source:match.source,value:claimed[0],values:[...new Set(claimed)].slice(0,32)};
  const unsupported=!measurement && measured.some(s=>!sources.some(id=>s.includes(id)));
  if (!required && !measured.length && !illustrative) return;
  const grade=unsupported || required && !measured.length && illustrative ? 'conflict' :
    required || measured.length ? 'unknown' : 'observed';
  return {label:'资料标注',measurement,group:'delivery',grade,kind:measured.length?'实测声明':illustrative?'推定或示意':'缺测',
    issues:grade==='observed'?[]:['实测声明需附本次提供的可核对出处；改为推定或示意须用户确认。']};
}

export function recordSourceChoice(plan,questions,answers) {
  for (const answer of answers) {
    const q=questions.find(q=>q.id===answer.questionId);
    const choice=answer.otherText || q?.options.find(o=>o.id===answer.optionId)?.label || '';
    if (!/实测|推定|示意|测绘/.test(q?.question||'')) continue;
    if (/拒绝|不(?:同意|接受|允许|采用|要)|必须实测|坚持实测/.test(choice)) plan.illustrationAccepted=false;
    else if (/^(?:先用示意版交付(?:（推荐）)?|(?:同意|接受|允许|可以|采用|改用|使用|按)?(?:使用|改用|采用)?(?:推定|示意)(?:图|尺寸|剖面|方案|数据|即可)?)[。！]?$/.test(choice.trim())) plan.illustrationAccepted=true;
  }
}

function dimensions(text) {
  return (text.match(/\d+(?:\.\d+)?\s*(?:毫米|厘米|公分|米|mm\b|cm\b|m\b)/gi)||[]).map(value=>value.replace(/\s+/g,'').toLowerCase());
}

// Use only measurements already returned through an authorized read_file.
// Never attach the file or unrelated lines to a second model request.
export function recordMeasurement(plan,source,content,stamp) {
  if (!stamp || typeof source!=='string' || !plan.text.includes(source) || !/实测|测绘|measured/i.test(plan.text) ||
    plan.files?.has(source) || !/^[\p{L}\d._/-]+\.(?:txt|csv|json|md)$/iu.test(source)) return;
  const values=dimensions(content.split('\n').slice(1).join('\n'));
  if (values?.length) (plan.measurements??=new Map()).set(source,{source,stamp,values:[...new Set(values)].slice(0,32)});
}

export function confirmMeasurement(evidence,review) {
  if (!evidence?.measurement || !review || review.source!==evidence.measurement.source ||
      review.value!==evidence.measurement.value || review.match!==true || typeof review.reason!=='string' || review.reason.trim().length<2) return false;
  evidence.grade='verified';
  evidence.issues=[];
  return true;
}
