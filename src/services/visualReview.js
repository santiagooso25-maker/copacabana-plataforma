// V36.3: visual enhancements are opt-in. No network or mutation here.
const numberOf = n => String(Number(n));
const supers = {'⁰':'0','¹':'1','²':'2','³':'3','⁴':'4','⁵':'5','⁶':'6','⁷':'7','⁸':'8','⁹':'9','⁻':'-','⁺':'+'};
// Narrow grammar: explicitly marked powers of individual variables, optionally
// signed sums of monomials. Do not guess exponents from flat PDF text.
export function explicitMathSignature(value) {
  const s=String(value??'').normalize('NFC').trim().replace(/[−–—]/g,'-')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g,m=>'^'+[...m].map(c=>supers[c]).join(''))
    .replace(/\^\{([+-]?\d+)\}|\^\(([+-]?\d+)\)/g,(_,a,b)=>'^'+(a??b)).replace(/\s+/g,'');
  if(!/\^/.test(s)||! /^[+-]?(?:\d+|\d*[a-zA-Z](?:\^[+-]?\d+)?)(?:[+-](?:\d+|\d*[a-zA-Z](?:\^[+-]?\d+)?))*$/.test(s))return '';
  return s;
}
export function matchesFlattenedMath(local, visual) {
  const v=explicitMathSignature(visual);
  const raw=String(local??'').normalize('NFC').trim().replace(/[−–—]/g,'-').replace(/\s+/g,'');
  return !!v && (explicitMathSignature(local)===v || (!/[\^⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]/.test(raw)&&raw===v.replace(/\^/g,'')));
}
export function uniqueExplicitMathLetter(value, options) {
  const sig=explicitMathSignature(value);
  if(!sig||!['ABCD','ABCDE'].includes(options.map(o=>o.letter).sort().join(''))||options.some(o=>!String(o.text??'').trim()))return '';
  const matches=options.filter(o=>explicitMathSignature(o.text)===sig);
  // A flat competitor could be the same formula or an extraction error.
  if(matches.length!==1||options.some(o=>o!==matches[0]&&matchesFlattenedMath(o.text,value)))return '';
  return matches[0].letter;
}
export function shouldReviewExamPage({enabled,full=false,usedOcr=false,detections=[]}) {
  return !!enabled && (usedOcr || !detections.length || detections.some(d=>d.needsReview || d.missingLetters?.length || !["ABCD","ABCDE"].includes((d.detectedLetters||d.alternatives?.map(a=>a.letter)||[]).slice().sort().join(""))) || full);
}
function normalizedCrop(c,w,h){return c&&w>0&&h>0?[1000*c.y/h,1000*c.x/w,1000*(c.y+c.height)/h,1000*(c.x+c.width)/w]:null;}
function intersection(a,b){return Math.max(0,Math.min(a[2],b[2])-Math.max(a[0],b[0]))*Math.max(0,Math.min(a[3],b[3])-Math.max(a[1],b[1]));}
function area(a){return Math.max(0,a[2]-a[0])*Math.max(0,a[3]-a[1]);}
export function compareVisualCrop(local,q,width,height,others=[]) {
  const a=normalizedCrop(local?.crop,width,height), b=q?.box;
  if(!a||!Array.isArray(b)||b.length!==4)return 'unknown';
  const overlap=intersection(a,b), iou=overlap/(area(a)+area(b)-overlap||1);
  const displacement=Math.max(...a.map((v,i)=>Math.abs(v-b[i])));
  if(iou>=.80&&displacement<=35)return 'aligned';
  // A contradictory box remains a review flag, never silently replaces a crop.
  if(iou<.35||others.some(d=>{const c=normalizedCrop(d.crop,width,height);return c&&intersection(b,c)/Math.max(1,area(c))>.12;}))return 'conflict';
  return 'different';
}
// A verified wide native question must not shrink to a partial visual box.
// Require a numbered resolution boundary, matching complete options and
// meaningful overlap. Do not override unrelated or vertically displaced boxes.
export function preferWideNativeCrop(local,q,width,height) {
  if(!local || local.needsReview || local.column!=='single' || !local.boundedByResolution) return false;
  const letters=local.detectedLetters?.join('');
  if(!['ABCD','ABCDE'].includes(letters) || letters!==q.options?.map(o=>o.letter).sort().join('')) return false;
  const a=normalizedCrop(local.crop,width,height), b=q.box;
  if(!a || !Array.isArray(b) || b.length!==4 || a[3]-a[1]<720 || b[3]-b[1]>(a[3]-a[1])*.85) return false;
  const vOverlap=Math.max(0,Math.min(a[2],b[2])-Math.max(a[0],b[0]));
  return Math.abs(a[0]-b[0])<=100 && vOverlap>=.65*(a[2]-a[0]) && intersection(a,b)>=.75*area(b);
}
export function mergeVisualDetections(local,visual,width,height) {
  const result=[...local];
  for(const q of visual){
    const same=result.filter(d=>numberOf(d.number)===q.number);
    if(same.length>1)continue;
    const old=same[0];
    const comparison=old?compareVisualCrop(old,q,width,height,local.filter(d=>d!==old)):'new';
    if(old&&!old.needsReview&&(comparison==='aligned'||preferWideNativeCrop(old,q,width,height)||(old.independentLanes&&old.detectedLetters?.join('')===q.options.map(o=>o.letter).sort().join(''))))continue;
    if(old&&comparison==='conflict'&&!old.needsReview){
      result[result.indexOf(old)]={...old,needsReview:true,confidence:'revisar',visualComparison:'conflict'};
      continue;
    }
    // Visual geometry never enters the bulk-save path. Local page suggestions
    // remain available, and the teacher explicitly opens/approves the visual crop.
    const entry={number:old?.number||q.number,alternatives:q.options,detectedLetters:q.options.map(o=>o.letter),missingLetters:[],confidence:'revisar',needsReview:true,source:'gemini',visualBox:q.box,visualComparison:comparison,column:old?.column};
    if(old)result[result.indexOf(old)]=entry;else result.push(entry);
  }
  return result;
}
