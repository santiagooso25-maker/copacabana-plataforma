import {mathSignature, flattenedAgreement, canCompareReorderedFraction} from './mathEvidence.js';
const normalized = v => String(v??'').normalize('NFC').replace(/[−–—]/g,'-').replace(/\s+/g,'').trim();
const letters = opts => (opts||[]).map(o=>o.letter).sort().join('');
function compatible(a,b) {
  const x=a.visualText||a.text, y=b.visualText||b.text;
  if(!normalized(x)||!normalized(y))return false;
  const sx=mathSignature(x),sy=mathSignature(y);
  if(sx&&sy)return sx===sy;
  if(normalized(x)===normalized(y))return true;
  return !!sx && (flattenedAgreement(y,x)||canCompareReorderedFraction(y,x)||normalized(a.localText)===normalized(y));
}
function overlap(a,b){if(!a||!b)return 0;const w=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x)),h=Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));return w*h/Math.max(1,a.width*a.height,b.width*b.height);}
export function reusableKey(record,context){
  if(!record||!context||record.pdf!==context.pdf||record.report!==context.report||record.page!==context.page||record.number!==context.number||record.selection!==context.selection||!context.valid||context.edited||context.blocks||overlap(record.crop,context.crop)<.65)return null;
  if(context.printedNumbers.length!==1||context.printedNumbers[0]!==String(Number(context.number)))return null;
  const old=record.options||[],now=context.options||[];
  if(!['ABCD','ABCDE'].includes(letters(old))||letters(old)!==letters(now)||!old.some(o=>o.letter===record.letter))return null;
  // Require unique correspondence for every alternative, not merely the winner.
  for(const o of old){const hits=now.filter(n=>compatible(o,n));if(hits.length!==1||hits[0].letter!==o.letter)return null;}
  return record;
}
export function reconcileKeys(local,visual){
  const l=local?.state==='ready'?local.letter:'',v=visual?.letter||'';
  return l&&v&&l!==v?{letter:'',conflict:true}:{letter:l||v,conflict:false};
}

// Restore visual notation only when every native option has a unique, same-letter
// match. Do not overwrite a contradictory explicit expression or missing option.
export function enrichCropOptions(record,context){
  if(!record||!context||record.pdf!==context.pdf||record.page!==context.page||record.number!==context.number||record.selection!==context.selection||context.edited||context.blocks||overlap(record.crop,context.crop)<.65)return context.options;
  if(context.printedNumbers.length!==1||context.printedNumbers[0]!==String(Number(context.number)))return context.options;
  const old=record.options||[],now=context.options||[];
  if(!['ABCD','ABCDE'].includes(letters(old))||letters(old)!==letters(now))return now;
  return now.map(n=>{const hits=old.filter(o=>compatible(o,n));const o=hits.length===1&&hits[0].letter===n.letter?hits[0]:null;
    if(!o||!o.visualText||now.filter(a=>compatible(o,a)).length!==1)return n;
    return {...n,localText:n.text,visualText:o.visualText,text:o.visualText};
  });
}
