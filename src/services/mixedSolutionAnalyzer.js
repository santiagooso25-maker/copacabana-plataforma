// V34.4: explicit question/resolution blocks. Never uses the nearest number
// or guesses a solution. Geometry is independent of the question cropper.
const clean = s => String(s ?? '').normalize('NFC').replace(/\s+/g,' ').trim();
const fold = s => clean(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const heading = /^(pregunta|resolucion|solucion)\s*(?:n\s*[.°ºo]*\s*)?[:#.-]?\s*(\d{1,3})\b/;
const answer = /^(?:(?:la\s+)?(?:rpta\.?|respuesta)\s+es\b\s*[:=.-]?\s*|(?:clave|respuesta(?: correcta)?|rpta\.?)\s*[:=]\s*)(.*)$/i;
const option = /^([A-E])\s*\)\s*(.*)$/;
const noise = s => /^(?:solucionario\s*[-–—]|trilce(?:\s+academia)?$|academia$|[¡!]tu mejor opcion[!¡]?|prohibida su venta$)/.test(fold(s));
const section = s => /^(?:texto\s*(?:\d+|[ab])\b|habilidad\b)/.test(fold(s));
// Preserve mathematical distinctions: no accent removal, no NFKC, no fuzzy
// matching, no stripping internal punctuation or decimal separators.
export function comparableAnswer(s) {
  const value=clean(s).replace(/[‐‑‒–—−]/g,'-').replace(/\s*-\s*/g,'-').replace(/[“”]/g,'"').replace(/[‘’]/g,"'").toLowerCase().replace(/\.$/,'').trim();
  // Only for Roman-numeral matching lists, comma and dash are separators.
  if(/^[ivx]+[a-e](?:\s*[,;-]\s*[ivx]+[a-e])+$/.test(value))return value.replace(/\s*[,;-]\s*/g,',');
  return value;
}
export function uniqueTextLetter(text, options) {
  const value=comparableAnswer(text);
  if(!value || /[\u0000-\u001f\ufffd]/.test(value))return '';
  const letters=options.map(o=>o.letter).sort().join('');
  if(!['ABCD','ABCDE'].includes(letters)||options.some(o=>!comparableAnswer(o.text)))return '';
  const matches=options.filter(o=>comparableAnswer(o.text)===value);
  return matches.length===1?matches[0].letter:'';
}
export function groupMixedSolutionLines(items,width,height,groupLines) {
  const usable=items.filter(i=>!i.rotated && i.top>=height*.055 && i.top<height*.955 && !noise(i.text));
  const first=groupLines(usable);
  // A right-aligned Rpta. is NOT a column anchor. Only named headings are.
  const rightLines=groupLines(usable.filter(i=>i.x>=width/2));
  const two=[...first,...rightLines].some(l=>heading.test(fold(l.text))&&l.x>=width*.48&&l.x<width*.70);
  const sort=ls=>ls.sort((a,b)=>a.top-b.top||a.x-b.x);
  if(!two)return sort(first).map(l=>({...l,column:0}));
  return [0,1].flatMap(column=>sort(groupLines(usable.filter(i=>column===0?i.x<width/2:i.x>=width/2))).map(l=>({...l,column})));
}
function sameFont(a,b) {
  const af=new Set((a.sourceItems||[]).map(i=>i.fontName).filter(Boolean));
  const bf=new Set((b.sourceItems||[]).map(i=>i.fontName).filter(Boolean));
  return !af.size||!bf.size||[...bf].some(f=>af.has(f));
}
function continuation(prev,next,mode) {
  if(!prev||prev.column!==next.column||!sameFont(prev,next))return false;
  const h=Math.max(1,prev.height||9,next.height||9), dy=next.top-prev.top;
  if(dy<=0||dy>h*1.65)return false;
  if(mode==='answer')return Math.abs(next.right-prev.right)<=h*1.7||Math.abs(next.x-prev.x)<=h*1.1;
  return next.x>=prev.x-h*.35 && next.x<=prev.x+h*4;
}
export function analyzeMixedSolutionPages(pages) {
  const qs=new Map(), resolutions=new Map();
  for(const p of pages)for(const l of p.mixedLines||[]){const m=fold(l.text).match(heading);if(!m)continue;const map=m[1]==='pregunta'?qs:resolutions;const n=String(Number(m[2]));map.set(n,(map.get(n)||0)+1);}
  if(![...qs.keys()].some(n=>resolutions.has(n)))return null;
  const blocks=new Map(), candidates=[], summaries=[];
  let active=null, currentOption=null, pending=null, prev=null;
  const flush=()=>{if(pending){candidates.push(pending);pending=null;}};
  for(const p of pages){
    const lines=p.mixedLines||[], chars=lines.reduce((n,l)=>n+clean(l.text).length,0);
    const info={page:p.page,chars,kind:'Sin patrón claro',candidates:0};summaries.push(info);
    if(p.error||chars<25){flush();active=null;currentOption=null;prev=null;info.kind=p.error?'Error de lectura':'Sin texto suficiente / posible escaneo';continue;}
    let qCount=0,rCount=0;
    prev=null;
    for(const l of lines){
      const raw=clean(l.text), s=fold(raw);
      if(!raw||noise(raw))continue;
      const m=s.match(heading), a=raw.match(answer), o=raw.match(option)||(p.ocr?raw.match(/^([A-E])\s*\)\s*(.*)$/i):null);
      if(pending){
        if(!m&&!a&&!o&&!section(raw)&&continuation(prev,l,'answer')){pending.text=clean(`${pending.text} ${raw}`);if(p.ocr)pending.reviewOnly=true;pending.evidence=`Rpta.: ${pending.text}`;prev=l;continue;}
        flush();
      }
      if(m){
        const number=String(Number(m[2]));currentOption=null;
        if(m[1]==='pregunta'){
          qCount++;active={number,kind:'question',options:[],ocr:!!p.ocr};
          if(!blocks.has(number))blocks.set(number,active);
        }else{rCount++;active={number,kind:'resolution',ocr:!!p.ocr,confidence:Math.min(...(l.sourceItems||[]).map(i=>i.ocrConfidence??100))};}
        prev=l;continue;
      }
      if(section(raw)){active=null;currentOption=null;prev=l;continue;}
      if(a && active?.kind==='resolution'){
        const isLetter=/^clave\s*[:=]/i.test(raw)&&/^\(?[A-E]\)?[.)]?$/i.test(clean(a[1]));
        pending={number:active.number,letter:isLetter?clean(a[1]).match(/[A-E]/i)[0].toUpperCase():'',text:isLetter?'':clean(a[1]),page:p.page,kind:'Resolución numerada',evidence:raw,mixed:true,ocr:!!p.ocr,reviewOnly:!!p.ocr&&(isLetter||active.confidence<75||!(l.sourceItems||[]).length||(l.sourceItems||[]).some(i=>!Number.isFinite(i.ocrConfidence)||i.ocrConfidence<75)||!(/^(?:[+-]?\d+(?:[.,]\d+)?|[VF]{2,8})$/.test(clean(a[1]))))};
        if(isLetter)flush();
        prev=l;continue;
      }
      if(active?.kind==='question'){
        if(o){currentOption={letter:o[1].toUpperCase(),text:clean(o[2]),...(p.ocr?{ocrConfidence:Math.min(...(l.sourceItems||[]).map(i=>i.ocrConfidence??0))}:{})};active.options.push(currentOption);}
        else if(currentOption&&continuation(prev,l,'option'))currentOption.text=clean(`${currentOption.text} ${raw}`);
        else currentOption=null;
      }
      prev=l;
    }
    flush();
    info.kind=[qCount?'Preguntas numeradas':'',rCount?'Resoluciones numeradas':''].filter(Boolean).join(' · ')||info.kind;
  }
  const counts=new Map();for(const c of candidates)counts.set(c.number,(counts.get(c.number)||0)+1);
  for(const c of candidates){
    const n=c.number,opts=blocks.get(n)?.options||[];
    c.duplicate=counts.get(n)>1||qs.get(n)>1||resolutions.get(n)>1;
    c.sourceLetter=c.letter||(!c.duplicate && (!c.ocr||opts.map(o=>o.letter).sort().join('')==='ABCDE')?uniqueTextLetter(c.text,opts):'');
    // The source letter is informational for textual answers. The saved exam
    // can have different option ordering; assignment compares its own text.
    c.sourceOptions=opts;
    if(c.ocr && c.sourceLetter && opts.some(o=>o.ocrConfidence<65))c.reviewOnly=true;
    const info=summaries.find(p=>p.page===c.page);if(info)info.candidates++;
  }
  return {formats:['Preguntas y resoluciones numeradas','Respuestas del solucionario'],pages:summaries,candidates,needsVisual:summaries.filter(p=>p.chars<25||p.kind==='Error de lectura').length};
}
