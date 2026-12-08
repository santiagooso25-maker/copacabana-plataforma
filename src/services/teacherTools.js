// Pure helpers: no requests, no storage, no changes to saved questions.
export function summarizeResults(rows) {
  const entries=Array.isArray(rows)?rows:[];
  const numeric=v=>v!==null&&v!==undefined&&String(v).trim()!==''&&Number.isFinite(Number(v))?Number(v):null;
  const mean=field=>{const values=entries.map(r=>numeric(r[field])).filter(v=>v!==null);return values.length?values.reduce((a,b)=>a+b,0)/values.length:null;};
  return {total:entries.length,examenes:new Set(entries.map(r=>r.idExamen).filter(v=>v!==null&&v!==undefined&&String(v).trim()!=='').map(String)).size,promedioNota:mean('nota20'),promedioPorcentaje:mean('porcentaje')};
}
const num=q=>String(q?.number??'').trim().replace(/^0+(?=\d)/,'');
export function samePageNumber(a,b){return Number(a?.pageNumber)===Number(b?.pageNumber)&&num(a)===num(b);}
const box=q=>q?.auditBox||q?.visualBox;
export function sameDetection(a,b){
  if(a===b)return true;
  if(!samePageNumber(a,b))return false;
  const x=box(a),y=box(b);
  if(!Array.isArray(x)||!Array.isArray(y))return false;
  // A nearby start and substantial overlap identify the same occurrence, not merely the number.
  const area=z=>Math.max(0,z[2]-z[0])*Math.max(0,z[3]-z[1]);
  const intersection=Math.max(0,Math.min(x[2],y[2])-Math.max(x[0],y[0]))*Math.max(0,Math.min(x[3],y[3])-Math.max(x[1],y[1]));
  const union=area(x)+area(y)-intersection;
  return union>0&&intersection/union>=0.85&&Math.abs(x[0]-y[0])<=10&&Math.abs(x[1]-y[1])<=10;
}
export function visibleDetections(items,discarded){return items.filter(q=>!discarded.some(d=>sameDetection(q,d)));}
export function suppressFallback(candidate,visible,discarded){return discarded.some(d=>samePageNumber(d,candidate))&&!visible.some(q=>samePageNumber(q,candidate));}
export function shortcutAction(event){
  const target=event.target;
  if(event.defaultPrevented||event.isComposing||event.repeat||event.altKey||event.shiftKey||target?.isContentEditable||target?.closest?.('input,textarea,select,a,[contenteditable],[role="textbox"],[role="dialog"],dialog[open]'))return null;
  const key=String(event.key||'').toLowerCase();
  if(event.ctrlKey||event.metaKey)return key==='enter'?'save':key==='z'?'undo':null;
  return ({arrowleft:'previous',arrowright:'next',delete:'discard',escape:'clear',a:'A',b:'B',c:'C',d:'D',e:'E'})[key]||null;
}
// A complete four- or five-option set is accepted in automatic mode.
// Explicit model settings are enforced, but mismatch is a configuration issue, not a bad crop.
export function bulkOptionCount(options,configured=0){
 if(!Array.isArray(options)||options.some(o=>!String(o?.text??'').trim()))return 0;
 const letters=options.map(o=>String(o?.letter??'')).sort().join('');
 const observed=letters==='ABCD'?4:letters==='ABCDE'?5:0;
 return observed&&(!Number(configured)||Number(configured)===observed)?observed:0;
}
export function bulkFailureNeedsReview(failure){return !failure?.configuration;}

// Publication is independent of detector coverage and template size. Only keyed
// saved questions are eligible; keep original numbers and reject actual duplicates.
export function partialPublication(saved,detected=[]){
 const rows=Array.isArray(saved)?saved:[];
 const number=q=>String(q?.questionNumber??q?.number??'').trim().replace(/^0+(?=\d)/,'');
 const eligible=rows.filter(q=>/^[A-E]$/.test(String(q.correctAnswer||'').trim().toUpperCase())&&Array.isArray(q.alternatives)&&q.alternatives.some(a=>String(a.letter||'').toUpperCase()===String(q.correctAnswer).trim().toUpperCase()));
 const ids=eligible.map(q=>String(q.id??'')); const nums=eligible.map(number);
 const conflict=ids.some(x=>!x)||nums.some(x=>!x)||new Set(ids).size!==ids.length||new Set(nums).size!==nums.length;
 const stored=new Set(rows.map(number));
 const pending=new Set(detected.map(number).filter(n=>n&&!stored.has(n))).size;
 return {eligible,excluded:rows.length-eligible.length,pending,conflict,ready:eligible.length>0&&!conflict};
}
