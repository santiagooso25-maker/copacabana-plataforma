import {mathSignature,uniqueMathEvidenceLetter} from './mathEvidence.js';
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
    if(c.sourceConflict && !c.dualComparison) return result('review','Extracciones distintas; verifica la respuesta original');
    if(c.reviewOnly && !c.dualComparison) return result('review',c.ocr?'OCR dudoso; verifica la respuesta original':'Expresión o estructura compleja; verifica la respuesta original');
    if(!qs.length) return result('missing','Sin pregunta guardada coincidente');
    const q=qs[0], opts=Array.isArray(q.alternatives)?q.alternatives:[];
    const letters=opts.map(a=>letterOf(a.letter)).sort().join('');
    if((c.ocr && letters!=='ABCDE') || (letters!=='ABCD' && letters!=='ABCDE')) return result('review','Alternativas incompletas; revisar');
    const draftEdited=Math.max(opts.length,0)>0 && q?.id==='__draft__' && opts.every(o=>o.teacherEdited===true);
    const mathLikeEvidence=Boolean(mathSignature(c.text) || c.mathCorroborated || c.dualComparison);
    if(c.mixed && !c.ocr && !c.letter && !c.sourceLetter && !draftEdited && !mathLikeEvidence) return result('review','Respuesta sin coincidencia única en el solucionario');
    // V36.13: una respuesta matemática puede ser válida aunque la clave
    // no venga explícita en el solucionario, siempre que coincida de forma única
    // con las alternativas de la pregunta guardada o del borrador actual.
    let letter=letterOf(c.letter);
    if(c.dualComparison){
      const [local,visual]=c.evidenceVariants||[];
      const normalizedOptions=opts.map(a=>({...a,letter:letterOf(a.letter)}));
      const visualLetter=uniqueMathEvidenceLetter(visual?.text,normalizedOptions,local?.text);
      // Reordered/lost glyphs require independent, unique exact native match.
      const localLetter=uniqueTextLetter(local?.text,normalizedOptions.map(o=>({...o,text:o.localText||''})));
      if(!visualLetter || visualLetter!==localLetter) return result('review','Extracciones distintas; verifica la respuesta original');
      letter=visualLetter;
    }
    if(!letter && (c.mixed || c.numberedList)){
      const normalizedOptions=opts.map(a=>({...a,letter:letterOf(a.letter)}));
      letter=(c.gemini || c.mathGeometry) && mathSignature(c.text) ? uniqueMathEvidenceLetter(c.text,normalizedOptions,c.localText) : uniqueTextLetter(c.text,normalizedOptions);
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

// A repeated detection is not necessarily a repeated printed heading. Only an
// individually anchored crop can relax the map-level guard; bulk remains strict.
export function selectedSolutionEvidence(candidates,number,alternatives,printedNumbers,blockedNumbers=[]){
  const n=numberOf(number), rows=(candidates||[]).filter(c=>numberOf(c.number)===n);
  if(!n||printedNumbers.length!==1||printedNumbers[0]!==n||!rows.length)return null;
  const pages=new Set(rows.map(c=>c.page));
  if(pages.size!==1||!Number.isInteger(rows[0].page))return null;
  // Never resolve two incompatible official answers. Multiple agreeing readings
  // on the same page may be verified visually, but not used for bulk assignment.
  const opts=(alternatives||[]).map(o=>({...o,letter:letterOf(o.letter)}));
  const hits=rows.map(c=>{
    if(c.sourceConflict||c.reviewOnly)return '';
    if(c.letter)return /^[A-E]$/.test(c.letter)&&opts.some(o=>o.letter===c.letter)?c.letter:'';
    return mathSignature(c.text)?uniqueMathEvidenceLetter(c.text,opts,c.localText):uniqueTextLetter(c.text,opts);
  });
  const letters=new Set(hits.filter(Boolean));
  if(letters.size>1)return null;
  const explicit=rows.filter(c=>c.letter).map(c=>c.letter);
  if(new Set(explicit).size>1)return null;
  if(rows.length>1 && (hits.some(l=>!l)||letters.size!==1))return null;
  const row=rows[0];
  const decision=hits.every(Boolean)&&letters.size===1&&rows.every(c=>!c.duplicate&&!c.sourceConflict)?{state:'ready',letter:[...letters][0],reason:'Coincidencia individual con el solucionario'}:null;
  return {row,decision};
}
