import {retryVision} from './visionRetry.js';
import {comparableAnswer} from './mixedSolutionAnalyzer.js';
import { API_URL } from '../config/api.js';
import { explicitMathSignature, matchesFlattenedMath } from './visualReview.js';
import {mathSignature,flattenedAgreement,canCompareReorderedFraction} from './mathEvidence.js';
import { visionCacheKey, readVisionCache, writeVisionCache } from './visionCache.js';
const cache = new WeakMap();
let queue = Promise.resolve(), lastRequest = 0;
const numberOf = v => /^\d{1,3}$/.test(String(v??'').trim()) && Number(v)>0 ? String(Number(v)) : '';
const clean = v => typeof v==='string' ? v.trim().replace(/\s+/g,' ').slice(0,500) : '';
export function normalizeVision(result) {
  const questions=[], answers=[];
  for(const q of result.questions||[]) {
    const number=numberOf(q?.number), b=q?.box;
    if(!number||!Array.isArray(b)||b.length!==4||!b.every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1000)||b[2]-b[0]<15||b[3]-b[1]<15||q.complete!==true||q.containsSolution!==false)continue;
    const options=Array.isArray(q.options)?q.options.map(o=>({letter:clean(o?.letter).toUpperCase(),text:clean(o?.text)})):[];
    const letters=options.map(o=>o.letter).sort().join('');
    if(!['ABCD','ABCDE'].includes(letters))continue;
    questions.push({number,box:b,options,hasFigure:q.hasFigure===true});
  }
  const counts=new Map();for(const q of questions)counts.set(q.number,(counts.get(q.number)||0)+1);
  const safeQuestions=questions.filter(q=>counts.get(q.number)===1 && !questions.some(other=>other!==q && Math.min(q.box[2],other.box[2])-Math.max(q.box[0],other.box[0])>5 && Math.min(q.box[3],other.box[3])-Math.max(q.box[1],other.box[1])>5));
  for(const a of result.answers||[]) {
    const number=numberOf(a?.number), value=clean(a?.value), evidence=clean(a?.evidence);
    if(!number||!value||!evidence||!['letter','text'].includes(a.type))continue;
    const letter=a.type==='letter'?value.toUpperCase():'';
    if(a.type==='letter'&&!/^[A-E]$/.test(letter))continue;
    // Explicit letter must appear in the quoted evidence, not be inferred from a value.
    const explicit=letter && new RegExp('(?:clave|respuesta|rpta\\.?)\\s*(?:correcta\\s*)?[:=.-]?\\s*\\(?'+letter+'\\)?(?:\\s|[.)]|$)','i').test(evidence);
    // A numbered table row such as 01. C is also explicit evidence.
    const row=letter && new RegExp('^0*'+number+'\\s*[.):\\-]\\s*'+letter+'[.)]?$', 'i').test(evidence);
    const printedValue=evidence.match(/(?:clave|respuesta(?: correcta)?|rpta\.?)\s*(?:es\s*)?[:=.-]?\s*(.+)$/i)?.[1] || evidence.match(new RegExp('^0*'+number+'\\s*[.):\\-]\\s*(.+)$'))?.[1];
    const math=mathSignature(value);
    const literal=!letter && (math ? mathSignature(printedValue)===math : clean(printedValue).replace(/\.$/,'').toLowerCase()===value.replace(/\.$/,'').toLowerCase());
    answers.push({number,letter,text:letter?'':value,evidence,kind:'Gemini visual',gemini:true,numberedList:!letter,reviewOnly:a.clear!==true||!(explicit||row||literal)||(!letter&&!math&&/^[+-]?\d*[a-zA-Z]\s*\d+$/.test(value))});
  }
  return {questions:safeQuestions,answers,usage:result.usage||null};
}
export function mergeVisualCandidates(local, visual) {
  const groups=new Map();
  for(const c of [...local,...visual]){const n=numberOf(c.number);if(!n)continue; if(!groups.has(n))groups.set(n,[]);groups.get(n).push(c);}
  const signature=c=>c.letter?'L:'+c.letter:mathSignature(c.text)?'M:'+mathSignature(c.text):'T:'+comparableAnswer(c.text);
  return [...groups.values()].flatMap(group=>{
    const old=group.filter(c=>!c.gemini), ai=group.filter(c=>c.gemini);
    if(!ai.length)return old;
    const native=old.filter(c=>!c.ocr&&!c.reviewOnly&&!c.duplicate);
    if(native.length===1 && old.length===1 && ai.length===1 && !ai[0].reviewOnly && old[0].page===ai[0].page && signature(ai[0])===signature(native[0]))return native;
    // Genuine duplicate rows, different pages, or multiple visual readings remain blocked.
    if(old.length>1||ai.length>1||old.some(c=>c.duplicate))return group.map(c=>({...c,duplicate:true,reviewOnly:true}));
    if(!old.length)return ai;
    const l=old[0], v=ai[0];
    if(l.page!==v.page)return group.map(c=>({...c,duplicate:true,reviewOnly:true}));
    const evidenceVariants=[l,v];
    if(!v.reviewOnly && signature(l)===signature(v))return [{...l,...v,sourceLetter:l.sourceLetter||v.sourceLetter,sourceOptions:l.sourceOptions||v.sourceOptions,evidenceVariants}];
    if(l.numberedList && l.reviewOnly && !l.ocr && !l.letter && !v.letter && !v.reviewOnly && (matchesFlattenedMath(l.text,v.text)||flattenedAgreement(l.text,v.text)))return [{...v,mathCorroborated:true,evidenceVariants,localText:l.text}];
    // Same printed row but not demonstrably equivalent: one row, still review.
    return [{...l,reviewOnly:true,sourceConflict:true,evidenceVariants, ...(l.numberedList && l.reviewOnly && !l.ocr && !l.letter && !v.letter && !v.reviewOnly && canCompareReorderedFraction(l.text,v.text) ? {dualComparison:true} : {})}];
  });
}
export function getVisionPage(pdf,pageNumber,session,{audit=false}={}) {
  if(session?.role!=='teacher'||!session.token)return Promise.reject(new Error('Inicia sesión como profesor.'));
  let pages=cache.get(pdf);if(!pages){pages=new Map();cache.set(pdf,pages);}
  const memoryKey=JSON.stringify([session.user?.id||session.token,pageNumber,audit?"sequence-audit":"normal"]);
  if(pages.has(memoryKey))return pages.get(memoryKey).then(result=>({...result,cacheHit:true}));
  const task=(async()=>{
    const baseKey=await visionCacheKey(pdf,pageNumber,session).catch(()=>null);
    const key=baseKey&&audit?JSON.stringify([baseKey,"sequence-audit-v37.3"]):baseKey;
    const cached=await readVisionCache(key);
    if(cached)return {...cached,cacheHit:true};
    const request=queue.then(async()=>{
    const page=await pdf.getPage(pageNumber), base=page.getViewport({scale:1});
    const viewport=page.getViewport({scale:Math.min(3,2200/Math.max(base.width,base.height))});
    const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
    let imagen;
    try{await page.render({canvasContext:canvas.getContext('2d'),viewport,background:'white'}).promise;imagen=canvas.toDataURL('image/jpeg',.88).split(',')[1];}finally{canvas.width=0;canvas.height=0;}
    return retryVision(async()=>{
    await new Promise(r=>setTimeout(r,Math.max(0,5200-(Date.now()-lastRequest))));lastRequest=Date.now();
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),90000);
    try{
      const response=await fetch(API_URL,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({accion:'visionGemini',token:session.token,imagen}),redirect:'follow',signal:controller.signal});
      if(!response.ok)throw new Error('API HTTP '+response.status);
      const result=await response.json();if(!result.ok)throw new Error(result.mensaje||'Gemini no disponible.');
      const normalized=normalizeVision(result);
      await writeVisionCache(key,normalized);
      return normalized;
    }finally{clearTimeout(timer);}
    });
    });
    queue=request.catch(()=>{});return request;
  })();
  pages.set(memoryKey,task);task.catch(()=>{if(pages.get(memoryKey)===task)pages.delete(memoryKey);});return task;
}

// V36.16: separate comparison cache, scoped to the exact question image and official PDF.
const comparisonCache = new Map();
async function jpegFromBlob(blob) {
  const bitmap=await createImageBitmap(blob), canvas=document.createElement('canvas');
  try {const scale=Math.min(1,1800/Math.max(bitmap.width,bitmap.height));canvas.width=Math.ceil(bitmap.width*scale);canvas.height=Math.ceil(bitmap.height*scale);const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);return canvas.toDataURL('image/jpeg',.88).split(',')[1];}
  finally {bitmap.close();canvas.width=0;canvas.height=0;}
}
export function validateKeyComparison(result, number, options, official=null) {
  const m=result?.comparison;
  if(!m||String(m.number)!==String(number)||m.clear!==true||m.unique!==true||!m.officialEvidence?.trim()||!m.optionEvidence?.trim()||!/^[A-E]$/.test(m.letter||''))return '';
  if(!['ABCD','ABCDE'].includes(options.map(o=>o.letter).sort().join(''))||options.some(o=>!String(o.text||'').trim()))return '';
  const equivalent=(a,b)=>{const x=mathSignature(a),y=mathSignature(b);return x||y?Boolean(x&&y&&x===y):comparableAnswer(a)===comparableAnswer(b);};
  const officialNumber=String(m.officialEvidence).match(/^\s*(?:(?:pregunta|resoluci[oó]n|respuesta|clave)\s*(?:n[.°º]*\s*)?)?0*(\d{1,3})\s*[.):\-]/i);
  if(!officialNumber||Number(officialNumber[1])!==Number(number))return '';
  if(official?.letter && official.letter!==m.letter)return '';
  const printed=String(m.officialEvidence).slice(officialNumber[0].length).replace(/^\s*(?:rpta\.?|respuesta|clave)\s*[:=.-]\s*/i,'').trim();
  const sig=mathSignature(printed), optionSig=mathSignature(m.optionEvidence);
  if(!printed || !(equivalent(printed,m.optionEvidence)||(/^[A-E]$/.test(printed)&&printed===m.letter)))return '';
  if(official && !official.reviewOnly && official.text && !official.sourceConflict){const a=mathSignature(official.text);if(a&&sig&&a!==sig)return '';if(!a&&!sig&&!equivalent(official.text,printed))return '';if(!a&&sig&&!flattenedAgreement(official.text,printed)&&!canCompareReorderedFraction(official.text,printed))return '';if(a&&!sig&&!/^[A-E]$/.test(printed))return '';} 
  const match=options.filter(o=>equivalent(o.visualText||o.text,m.optionEvidence)|| (optionSig && !mathSignature(o.visualText||o.text) && (flattenedAgreement(o.visualText||o.text,m.optionEvidence)||canCompareReorderedFraction(o.visualText||o.text,m.optionEvidence))));
  return match.length===1&&match[0].letter===m.letter?m.letter:'';
}
export async function compareOfficialKey({pdf,solutionFile,solutionPage,previewBlob,number,options,official,session,pdfjs,isCurrent=()=>true}) {
  if(session?.role!=='teacher'||!session.token||!isCurrent())return '';
  const hash=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
  const examKey=await visionCacheKey(pdf,0,session).catch(()=>null);
  const docKey=solutionFile?await hash(await solutionFile.arrayBuffer()):await visionCacheKey(pdf,solutionPage,session);
  const key=docKey&&examKey?JSON.stringify(["official-key-v36.18",examKey,docKey,solutionPage,number,await hash(await previewBlob.arrayBuffer()),options,official]):null;
  if(key&&comparisonCache.has(key))return comparisonCache.get(key);
  const persisted=await readVisionCache(key);
  if(persisted?.comparison && isCurrent()){const letter=validateKeyComparison({comparison:persisted.comparison},number,options,official);if(letter)return letter;}
  if(!isCurrent())return "";
  const job=queue.then(async()=>{
    if(!isCurrent())return '';
    let external,canvas;
    try {
      if(solutionFile)external=await pdfjs.getDocument({data:await solutionFile.arrayBuffer()}).promise;
      const page=await (external||pdf).getPage(solutionPage),base=page.getViewport({scale:1}),viewport=page.getViewport({scale:Math.min(3,2200/Math.max(base.width,base.height))});
      canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
      await page.render({canvasContext:canvas.getContext('2d'),viewport,background:'white'}).promise;
      const imagen=await jpegFromBlob(previewBlob), solucion=canvas.toDataURL('image/jpeg',.88).split(',')[1];
      return (await retryVision(async()=>{
      await new Promise(r=>setTimeout(r,Math.max(0,5200-(Date.now()-lastRequest))));if(!isCurrent())return '';lastRequest=Date.now();
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),90000);
      try {const response=await fetch(API_URL,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({accion:'visionGemini',modo:'compararClave',token:session.token,imagen,solucion,numero:String(number)}),redirect:'follow',signal:controller.signal});if(!response.ok)throw new Error('API HTTP '+response.status);const data=await response.json();if(!data.ok)throw new Error(data.mensaje||'Gemini no disponible');if(!Object.prototype.hasOwnProperty.call(data,'comparison'))throw new Error('Actualiza GeminiVision.gs para comparar claves');const letter=validateKeyComparison(data,number,options,official);if(key&&isCurrent()){if(comparisonCache.size>=500)comparisonCache.delete(comparisonCache.keys().next().value);if(letter){comparisonCache.set(key,letter);await writeVisionCache(key,{questions:[],answers:[],comparison:data.comparison});}}return letter;}
      finally{clearTimeout(timer);}
      },{isCurrent}))||"";
    }finally{if(canvas){canvas.width=0;canvas.height=0;}if(external)await external.destroy().catch(()=>{});}
  });queue=job.catch(()=>{});return job;
}
