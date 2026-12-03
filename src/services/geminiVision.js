import { API_URL } from '../config/api.js';
import { explicitMathSignature, matchesFlattenedMath } from './visualReview.js';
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
    const math=explicitMathSignature(value);
    const literal=!letter && (math ? explicitMathSignature(printedValue)===math : clean(printedValue).replace(/\.$/,'').toLowerCase()===value.replace(/\.$/,'').toLowerCase());
    answers.push({number,letter,text:letter?'':value,evidence,kind:'Gemini visual',gemini:true,numberedList:!letter,reviewOnly:a.clear!==true||!(explicit||row||literal)||(!letter&&!math&&/^[+-]?\d*[a-zA-Z]\s*\d+$/.test(value))});
  }
  return {questions:safeQuestions,answers,usage:result.usage||null};
}
export function mergeVisualCandidates(local, visual) {
  const groups=new Map();
  for(const c of [...local,...visual]){const n=numberOf(c.number);if(!n)continue; if(!groups.has(n))groups.set(n,[]);groups.get(n).push(c);}
  const signature=c=>c.letter?'L:'+c.letter:'T:'+clean(c.text).normalize('NFC').toLowerCase();
  return [...groups.values()].flatMap(group=>{
    const old=group.filter(c=>!c.gemini), ai=group.filter(c=>c.gemini);
    if(!ai.length)return old;
    const native=old.filter(c=>!c.ocr&&!c.reviewOnly&&!c.duplicate);
    if(native.length===1 && old.length===1 && ai.length===1 && !ai[0].reviewOnly && signature(ai[0])===signature(native[0]))return native;
    // Only a clear visual transcription can restore an explicitly printed power.
    if(old.length===1 && ai.length===1 && old[0].numberedList && old[0].reviewOnly && !old[0].ocr && !old[0].duplicate && !old[0].letter && !ai[0].letter && !ai[0].reviewOnly && old[0].page===ai[0].page && explicitMathSignature(ai[0].text) && matchesFlattenedMath(old[0].text,ai[0].text))return [{...ai[0],mathCorroborated:true}];
    if(native.length||old.some(c=>c.duplicate)||ai.length!==1||ai[0].reviewOnly||old.some(c=>signature(c)!==signature(ai[0])))return group.map(c=>({...c,duplicate:group.length>1,reviewOnly:true}));
    return [ai[0]];
  });
}
export function getVisionPage(pdf,pageNumber,session) {
  if(session?.role!=='teacher'||!session.token)return Promise.reject(new Error('Inicia sesión como profesor.'));
  let pages=cache.get(pdf);if(!pages){pages=new Map();cache.set(pdf,pages);}
  const memoryKey=JSON.stringify([session.user?.id||session.token,pageNumber]);
  if(pages.has(memoryKey))return pages.get(memoryKey).then(result=>({...result,cacheHit:true}));
  const task=(async()=>{
    const key=await visionCacheKey(pdf,pageNumber,session).catch(()=>null);
    const cached=await readVisionCache(key);
    if(cached)return {...cached,cacheHit:true};
    const request=queue.then(async()=>{
    const page=await pdf.getPage(pageNumber), base=page.getViewport({scale:1});
    const viewport=page.getViewport({scale:Math.min(3,2200/Math.max(base.width,base.height))});
    const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
    let imagen;
    try{await page.render({canvasContext:canvas.getContext('2d'),viewport,background:'white'}).promise;imagen=canvas.toDataURL('image/jpeg',.88).split(',')[1];}finally{canvas.width=0;canvas.height=0;}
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
    queue=request.catch(()=>{});return request;
  })();
  pages.set(memoryKey,task);task.catch(()=>{if(pages.get(memoryKey)===task)pages.delete(memoryKey);});return task;
}
