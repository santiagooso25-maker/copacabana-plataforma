// V37.3: local sequence validation, not a new OCR engine.
export const questionId = value => /^\d{1,3}$/.test(String(value??'').trim()) && Number(value)>0 ? Number(value) : 0;
export function sequenceReport(items,expected=0){
  const counts=new Map();for(const q of items){const n=questionId(q.number);if(n)counts.set(n,(counts.get(n)||0)+1);}
  const configured=questionId(expected), max=configured||Math.max(0,...counts.keys());
  return {expected:max,configured:Boolean(configured),unique:counts.size,missing:Array.from({length:max},(_,i)=>i+1).filter(n=>!counts.has(n)),duplicates:[...counts].filter(([,c])=>c>1).map(([n])=>n),outOfRange:[...counts.keys()].filter(n=>n>max)};
}
// Bare headings at the two outer column margins, not arbitrary numbers in prose.
export function marginAnchors(items,width,height){
  const candidates=[];
  for(const i of items){
    const match=String(i.text||'').trim().match(/^(\d{1,3})\.(?:\s+\S.*)?$/);if(!match||!questionId(match[1]))continue;
    const x=i.x/width,lane=x>=.015&&x<=.14?'left':x>=.50&&x<=.65?'right':null;if(!lane)continue;
    const attached=/^\d{1,3}\.\s+\S/.test(i.text),next=items.some(j=>j!==i&&j.x>=i.x+i.width-3&&j.x<=i.x+i.width+width*.065&&Math.abs(j.top-i.top)<=Math.max(4,i.height*.65)&&/[\p{L}]/u.test(j.text));
    if(!attached&&!next)continue;
    const a={number:questionId(match[1]),x:i.x/width*1000,y:(i.top+i.height*.5)/height*1000,lane};
    if(!candidates.some(b=>b.number===a.number&&b.lane===a.lane&&Math.abs(b.y-a.y)<8))candidates.push(a);
  }
  // A repeated margin and ascending sequence corroborate that these are headings.
  return candidates.filter(a=>candidates.some(b=>b!==a&&b.lane===a.lane&&Math.abs(b.x-a.x)<20&&Math.abs(b.number-a.number)<=12&&(b.number-a.number)*(b.y-a.y)>0));
}
export function cropBox(c,w,h){return c?[1000*c.y/h,1000*c.x/w,1000*(c.y+c.height)/h,1000*(c.x+c.width)/w]:null;}
export function inside(box,a){return Array.isArray(box)&&a.x>=box[1]-3&&a.x<=box[3]+3&&a.y>=box[0]-3&&a.y<=box[2]+3;}
export function groupedNumbers(items,anchors){return items.filter(q=>anchors.some(a=>a.number!==questionId(q.number)&&inside(q.auditBox||q.visualBox,a))).map(q=>questionId(q.number));}
export function auditPlan(items,pages,expected){
  const report=sequenceReport(items,expected),wanted=new Map();
  function add(page,n){if(!pages.has(page))return;if(!wanted.has(page))wanted.set(page,new Set());if(n)wanted.get(page).add(n);}
  for(const [page,meta] of pages){const own=items.filter(q=>q.pageNumber===page);for(const n of groupedNumbers(own,meta.anchors))add(page,n);for(const a of meta.anchors)if(!own.some(q=>questionId(q.number)===a.number))add(page,a.number);}
  for(const n of [...report.missing,...report.duplicates]){
    const anchored=[...pages].filter(([,m])=>m.anchors.some(a=>a.number===n));
    if(anchored.length){for(const [p] of anchored)add(p,n);continue;}
    const same=items.filter(q=>questionId(q.number)===n);if(same.length){for(const q of same)add(q.pageNumber,n);continue;}
    const lower=items.filter(q=>questionId(q.number)<n&&questionId(q.number)>0).sort((a,b)=>questionId(b.number)-questionId(a.number))[0],upper=items.filter(q=>questionId(q.number)>n).sort((a,b)=>questionId(a.number)-questionId(b.number))[0];
    const lo=lower?.pageNumber??Math.max(1,(upper?.pageNumber??1)-1),hi=upper?.pageNumber??Math.min(Math.max(1,...pages.keys()),lo+1);
    for(let p=Math.min(lo,hi);p<=Math.max(lo,hi);p++)add(p,n);
  }
  return {report,pages:[...wanted].map(([page,ns])=>({page,numbers:[...ns].sort((a,b)=>a-b)})).sort((a,b)=>a.page-b.page)};
}
export function mergeAuditPage(existing,visual,anchors,wanted,expected=0,optionCount=0){
  const result=existing.map(q=>({...q})), grouped=new Set(groupedNumbers(result,anchors)), requested=new Set(wanted), max=questionId(expected);
  for(const q of result)if(grouped.has(questionId(q.number))){q.needsReview=true;q.confidence='revisar';}
  for(const v of visual){
    const n=questionId(v.number),letters=v.options?.map(o=>o.letter).sort().join('');if(!n||(max&&n>max)||!['ABCD','ABCDE'].includes(letters)||(optionCount&&letters.length!==optionCount)||v.options.some(o=>!String(o.text||'').trim())||!Array.isArray(v.box)||v.box.length!==4||!v.box.every(x=>Number.isFinite(x)&&x>=0&&x<=1000)||v.box[2]<=v.box[0]||v.box[3]<=v.box[1])continue;
    const own=result.filter(q=>questionId(q.number)===n);if(own.length>1)continue;
    if(own.length&&!own[0].needsReview&&!grouped.has(n))continue;
    if(!requested.has(n)&&!grouped.has(n))continue;
    const heads=anchors.filter(a=>inside(v.box,a));
    if(heads.some(a=>a.number!==n)|| (anchors.some(a=>a.number===n)&&!heads.some(a=>a.number===n)))continue;
    // Do not silently promote AI geometry to bulk save. Keep it editable and reviewable.
    const entry={...own[0],number:String(n),alternatives:v.options,detectedLetters:v.options.map(o=>o.letter),missingLetters:[],needsReview:true,confidence:'revisar',source:'gemini',visualBox:v.box,auditBox:v.box,auditRecovered:true};
    if(own.length)result[result.indexOf(own[0])]=entry;else result.push(entry);
  }
  return result;
}
export function completeOptions(options,expected=5){return options?.map(o=>o.letter).sort().join('')===(Number(expected)===4?'ABCD':'ABCDE')&&options.every(o=>String(o.text||'').trim());}

// A cover that explicitly contains the student instructions and grading table, not an ordinary question page.
export function instructionOnlyPage(items){const text=items.map(i=>i.text||"").join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase();return /INSTRUCCIONES\s+PARA\s+EL\s+ESTUDIANTE/.test(text)&&/SISTEMA\s+DE\s+CALIFICACION/.test(text)&&!/\b[ABCD]\s*\)/.test(text);}
