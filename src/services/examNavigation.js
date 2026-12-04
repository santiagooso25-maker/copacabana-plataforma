import {draftSolutionDecision} from './solutionAssignment.js';

const numberOf = value => /^\d{1,3}$/.test(String(value ?? '').trim()) ? String(Number(value)) : null;
export function nextUnsavedDetection(items, saved, approvedNumber, originPage) {
  const approved=numberOf(approvedNumber);
  if(approved===null) return null;
  const done=new Set(saved.map(q=>numberOf(q.questionNumber)));
  done.add(approved);
  const counts=new Map();
  for(const item of items){const n=numberOf(item.number);if(n!==null)counts.set(n,(counts.get(n)||0)+1);}
  const ordered=items.filter(i=>numberOf(i.number)!==null && Number(i.number)>Number(approved) && i.pageNumber>=originPage && !done.has(numberOf(i.number)) && counts.get(numberOf(i.number))===1).sort((a,b)=>Number(a.number)-Number(b.number)||a.pageNumber-b.pageNumber);
  return ordered[0]||null;
}

export function mapQuestionKey(item, candidates, saved, blockedNumbers, selectedDraft=null) {
  const n=numberOf(item.number);
  if(n===null || blockedNumbers.some(v=>numberOf(v)===n)) return {state:'review',letter:''};
  const rows=saved.filter(q=>numberOf(q.questionNumber)===n);
  if(rows.length>1)return {state:'review',letter:''};
  const existing=String(rows[0]?.correctAnswer||'').trim().toUpperCase();
  if(/^[A-E]$/.test(existing))return {state:'saved',letter:existing};
  if(!candidates)return null;
  const alternatives=selectedDraft?.number===n ? selectedDraft.alternatives : rows[0]?.alternatives?.length ? rows[0].alternatives : item.keyAlternatives||item.alternatives||[];
  const decision=draftSolutionDecision(candidates,n,alternatives,[],blockedNumbers);
  return decision.state==='ready' ? {state:'ready',letter:decision.letter} : {state:decision.state,letter:''};
}
