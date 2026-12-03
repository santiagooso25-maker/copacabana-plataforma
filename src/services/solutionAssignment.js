import {uniqueTextLetter} from './mixedSolutionAnalyzer.js';
import {explicitMathSignature,uniqueExplicitMathLetter} from './visualReview.js';
// Conservative, deterministic matching. No AI inference, no positional fallback.
const numberOf = value => /^\d{1,3}$/.test(String(value ?? '').trim()) ? String(Number(value)) : null;
const letterOf = value => String(value ?? '').trim().toUpperCase();
const textOf = value => String(value ?? '').normalize('NFC').replace(/\s+/g,' ').trim().toLowerCase().replace(/[.!?]+$/,'').trim();
export function planSolutionAssignments(candidates, questions, ambiguousNumbers = []) {
  const blocked = new Set(ambiguousNumbers.map(numberOf).filter(Boolean));
  const byNumber = new Map(), byCandidate = new Map();
  for (const q of questions) { const n=numberOf(q.questionNumber); if(n) byNumber.set(n,[...(byNumber.get(n)||[]),q]); }
  for (const c of candidates) { const n=numberOf(c.number); if(n) byCandidate.set(n,[...(byCandidate.get(n)||[]),c]); }
  return candidates.map(c=>{
    const n=numberOf(c.number), qs=byNumber.get(n)||[], cs=byCandidate.get(n)||[];
    const result=(state,reason,extra={})=>({state,reason,...extra});
    if(!n || c.duplicate || cs.length!==1 || blocked.has(n) || qs.length>1) return result('review','Numeración repetida o ambigua');
    if(c.reviewOnly) return result('review',c.ocr?'OCR dudoso; verifica la respuesta original':'Expresión o estructura compleja; verifica la respuesta original');
    if(c.mixed && !c.ocr && !c.letter && !c.sourceLetter && !(qs[0]?.id==='__draft__' && qs[0]?.alternatives?.length && qs[0].alternatives.every(o=>o.teacherEdited===true))) return result('review','Respuesta sin coincidencia única en el solucionario');
    if(!qs.length) return result('missing','Sin pregunta guardada coincidente');
    const q=qs[0], opts=Array.isArray(q.alternatives)?q.alternatives:[];
    const letters=opts.map(a=>letterOf(a.letter)).sort().join('');
    if((c.ocr && letters!=='ABCDE') || (letters!=='ABCD' && letters!=='ABCDE')) return result('review','Alternativas incompletas; revisar');
    let letter=letterOf(c.letter);
    if(!letter && (c.mixed || c.numberedList)){
      const normalizedOptions=opts.map(a=>({...a,letter:letterOf(a.letter)}));
      letter=c.gemini && explicitMathSignature(c.text) ? uniqueExplicitMathLetter(c.text,normalizedOptions) : uniqueTextLetter(c.text,normalizedOptions);
      if(!letter)return result('review','Respuesta textual sin coincidencia única en la pregunta guardada');
    }
    if(!letter){
      const text=textOf(c.text);
      // Do not use truncated evidence or very short/ambiguous text.
      if(text.length<5 || String(c.text||'').length>=240) return result('review','Respuesta textual insuficiente');
      const matches=opts.filter(a=>textOf(a.text)===text);
      if(matches.length!==1) return result('review','Respuesta textual sin coincidencia única');
      letter=letterOf(matches[0].letter);
    }
    if(!/^[A-E]$/.test(letter)||!letters.includes(letter)) return result('review','Clave no corresponde a las alternativas');
    const existing=letterOf(q.correctAnswer);
    if(existing===letter) return result('saved','Clave guardada',{id:q.id,letter});
    if(existing) return result('review',`Conflicto con clave guardada: ${existing}`,{id:q.id,letter});
    return result('ready','Lista para guardar',{id:q.id,letter});
  });
}

// V34.5: reuse the same safety checks before the question exists in IndexedDB.
export function ambiguousSolutionNumbers(detections = []) {
  const counts = new Map();
  for (const item of detections) {
    const n = numberOf(item.number);
    if (n) counts.set(n, (counts.get(n) || 0) + 1);
  }
  return [...counts].filter(([, count]) => count > 1).map(([n]) => n);
}

export function draftSolutionDecision(candidates, number, alternatives, savedQuestions = [], ambiguousNumbers = []) {
  const n = numberOf(number);
  const matches = (candidates || []).filter(c => n && numberOf(c.number) === n);
  if (!matches.length) return {state:'missing',reason:'Sin clave detectada para esta pregunta'};
  if (savedQuestions.some(q => numberOf(q.questionNumber) === n)) {
    return {state:'review',reason:'Ya existe una pregunta guardada con este número'};
  }
  const draft = {id:'__draft__',questionNumber:number,alternatives,correctAnswer:''};
  return planSolutionAssignments(matches, [draft], ambiguousNumbers)[0];
}
