import {numberedAnswerList} from './numberedAnswers.js';
import {analyzeMixedSolutionPages} from './mixedSolutionAnalyzer.js';
// V34.1: análisis heurístico, exclusivamente local y de solo lectura.
const clean = s => String(s || '').normalize('NFKC').replace(/[\u00a0\t]/g, ' ').replace(/\s+/g, ' ').trim();
const fold = s => clean(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const numbered = /^(?:resolucion|solucion)\s*(?:n\s*[.°ºo]*\s*)?[:#.-]?\s*(\d{1,3})\b/;
const question = /^(?:pregunta\s*(?:n\s*[.°ºo]*\s*)?[:#.-]?\s*(\d{1,3})\b|(\d{1,3})\s*[.)-]\s+\S)/;
const explicit = /^(?:(?:la\s+)?(?:rpta\.?|respuesta)\s+es\b\s*[:=.-]?\s*|(?:clave|respuesta(?: correcta)?|rpta\.?)\s*[:=]\s*)(.+)$/i;
const solution = /^(?:solucionario|solucion|resolucion)\b/;
const tableHeading = /^(?:cuadro|tabla|listado)\s+(?:de\s+)?(?:claves|respuestas)\b|^(?:claves|respuestas correctas)\s*:?$/;
const pair = /(?:^|\s)(\d{1,3})\s*[.)\-:]\s*([A-E])(?=\s|$)/gi;
function pairsIn(s) {
  const matches = [...s.matchAll(pair)];
  return matches.length && !s.replace(pair, '').trim() ? matches : [];
}
// Los bloques de dos columnas se recorren por columna, no por altura global.
function orderedLines(page) {
  const lines = page.lines.filter(l => clean(l.text));
  const half = page.width / 2;
  const anchors = lines.filter(l => numbered.test(fold(l.text)) || question.test(fold(l.text)));
  const left = anchors.some(l => l.x < half - 25 && l.right <= half + 12);
  const right = anchors.some(l => l.x >= half - 5);
  const keyRight = lines.some(l => l.x >= half && explicit.test(clean(l.text)));
  const keyLeft = lines.some(l => l.x < half && l.right <= half + 12 && explicit.test(clean(l.text)));
  const two = (left && right) || (right && keyLeft) || (left && keyRight) || (keyLeft && keyRight);
  const byTop = (a,b) => a.top - b.top || a.x - b.x;
  if (!two) return [...lines].sort(byTop);
  const wide = lines.filter(l => l.x < half - 20 && l.right > half + 20 && /^(?:solucionario|cuadro de claves|tabla de claves)\b/.test(fold(l.text)));
  const rest = lines.filter(l => !wide.includes(l));
  // Encabezados anchos no deben mezclar los bloques de respuesta.
  return [...wide.sort(byTop), ...rest.filter(l=>l.x<half).sort(byTop), ...rest.filter(l=>l.x>=half).sort(byTop)];
}
export function analyzeSolutionPages(pages, {separate=false}={}) {
  const mixed=analyzeMixedSolutionPages(pages);
  if(separate && !mixed){
    const list=numberedAnswerList(pages);
    if(list){
      const summaries=pages.map(p=>list.pages.find(s=>s.page===p.page)||{page:p.page,chars:p.lines.reduce((n,l)=>n+clean(l.text).length,0),kind:p.error?'Error de lectura':'Sin listado reconocido',candidates:0});
      return {...list,pages:summaries,needsVisual:summaries.filter(p=>p.chars<25||p.kind==='Error de lectura').length};
    }
  }
  if(mixed)return mixed;
  const candidates=[], summaries=[];
  let active=null, seenQuestion=false, seenResolution=false, interleaved=false, table=false, textual=false, tableMode=false, afterQuestions=false;
  const add=(number, value, page, kind, evidence)=> {
    const letter = clean(value).match(/^\(?([A-E])\)?[.)]?$/i)?.[1]?.toUpperCase() || '';
    if (!letter) textual=true;
    candidates.push({number:String(Number(number)),letter,text:letter?'':clean(value).slice(0,240),page,kind,evidence:clean(evidence).slice(0,240),ocr:pages.find(p=>p.page===page)?.ocr||false,reviewOnly:!!pages.find(p=>p.page===page)?.ocr});
  };
  for(const p of pages) {
    const chars=p.lines.reduce((n,l)=>n+clean(l.text).length,0);
    const info={page:p.page,chars,kind:'Sin patrón claro',candidates:0};
    if(p.error || chars<25) {info.kind=p.error?'Error de lectura':'Sin texto suficiente / posible escaneo'; summaries.push(info); active=null;tableMode=false;continue;}
    const start=candidates.length;
    let qCount=0,rCount=0,sCount=0,tCount=0;
    const lines=orderedLines(p);
    const tablePairs=lines.reduce((n,l)=>n+pairsIn(clean(l.text)).length,0);
    for(const l of lines) {
      const raw=clean(l.text), s=fold(raw);
      if(tableHeading.test(s)){tableMode=true;active=null;continue;}
      const pairs=pairsIn(raw);
      if(pairs.length && (tableMode || tablePairs>=3)) {
        for(const m of pairs) add(m[1],m[2],p.page,'Tabla de claves',raw);
        table=true;tCount+=pairs.length;active=null;continue;
      }
      const r=s.match(numbered);
      if(r){ if(seenQuestion) afterQuestions=true;seenResolution=true;rCount++;active={number:r[1],kind:'Resolución numerada',solution:true};tableMode=false;continue; }
      const q=s.match(question);
      // Los números dentro de una resolución pueden ser pasos de cálculo.
      if(q && (!active?.solution || /^pregunta\b/.test(s) || (active.kind==='Pregunta intercalada' && active.closed))) {
        seenQuestion=true;qCount++;active={number:q[1]||q[2],kind:'Pregunta intercalada',solution:false,closed:false};tableMode=false;continue;
      }
      if(solution.test(s)) {
        sCount++;
        if(active?.kind==='Pregunta intercalada' && !active.closed && !/^solucionario\s+del\b/.test(s)) {active.solution=true;interleaved=true;}
        else if(/^solucionario\b/.test(s)){active=null; if(seenQuestion)afterQuestions=true;}
        continue;
      }
      const k=raw.match(explicit) || (active?.solution ? raw.match(/\bclave\s*[:=]\s*(\(?[A-E]\)?[.)]?)$/i) : null);
      if(k && active && !active.closed && (active.solution || active.kind==='Pregunta intercalada')) {
        // Solo extraemos evidencia explícita; no resolvemos ejercicios.
        if(active.kind==='Pregunta intercalada')interleaved=true;
        add(active.number,k[1],p.page,active.kind,raw);active.closed=true;
      } else if(k && active?.closed) {
        // Si aparecen dos claves en una resolución, mostrar ambas para revisión.
        add(active.number,k[1],p.page,active.kind,raw);
      }
    }
    info.candidates=candidates.length-start;
    info.kind=[qCount?'Preguntas posibles':'',rCount?'Resoluciones numeradas':'',tCount?'Tabla de claves':'',sCount?'Marcadores de solución':'',info.candidates?'Claves candidatas':''].filter(Boolean).join(' · ')||info.kind;
    summaries.push(info);
  }
  const formats=[];
  if(interleaved)formats.push('Solucionario posiblemente intercalado');
  if(seenResolution)formats.push(separate?'Solucionario independiente (resoluciones numeradas)':afterQuestions?'Solucionario posiblemente al final':'Resoluciones numeradas');
  if(table)formats.push('Tabla o listado de claves');
  if(textual)formats.push('Respuestas expresadas en texto');
  if(!formats.length && seenQuestion)formats.push('Preguntas sin solucionario reconocido');
  if(!formats.length)formats.push('Formato no identificado');
  const counts=new Map();for(const c of candidates)counts.set(c.number,(counts.get(c.number)||0)+1);
  return {formats,pages:summaries,candidates:candidates.map(c=>({...c,duplicate:counts.get(c.number)>1})),needsVisual:summaries.filter(p=>p.chars<25 || p.kind==='Error de lectura').length};
}

// Evita que la agrupación de renglones una una clave de la columna izquierda
// con el inicio de la resolución derecha. No altera el detector del recortador.
export function groupSolutionLines(items,width,groupLines) {
  const half=width/2;
  const left=items.filter(i=>i.x<half),right=items.filter(i=>i.x>=half);
  const marker=i=>/^(?:resoluci[oó]n|pregunta|clave\s*:)/i.test(clean(i.text));
  const two=left.some(marker)&&right.some(marker);
  if(!two)return groupLines(items);
  const wide=left.filter(i=>i.x<half-20&&i.x+i.width>half+20);
  return [...groupLines(wide),...groupLines(left.filter(i=>!wide.includes(i))),...groupLines(right)];
}
