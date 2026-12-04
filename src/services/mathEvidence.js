import {explicitMathSignature} from './visualReview.js';
// A structural comparison, not a symbolic solver. Preserve signs, case,
// interval boundaries and operator order; never infer a lost radical.
export function mathSignature(value) {
  const power=explicitMathSignature(value); if(power)return power;
  let s=String(value??'').normalize('NFC').trim().replace(/[−–—]/g,'-').replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g,m=>'^'+[...m].map(c=>'0123456789-+'['⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺'.indexOf(c)]).join('')).replace(/π/g,'pi').replace(/\\pi\b/g,'pi').replace(/√\s*([0-9]+)(?![\d.])/g,'sqrt($1)').replace(/√\s*\(([^()]+)\)/g,'sqrt($1)').replace(/\\sqrt\{([^{}]+)\}/g,'sqrt($1)').replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g,'($1)/($2)').replace(/\^\{([+-]?\d+)\}|\^\(([+-]?\d+)\)/g,(_,a,b)=>'^'+(a??b)).replace(/\s+/g,'');
  if(!/(?:sqrt\(|pi|\/|\^)/.test(s)||!/^[0-9A-Za-z+*/^().,\-]+$/.test(s)||/[A-Za-z]\d/.test(s))return '';
  // Parentheses around a single atom are redundant, except sqrt arguments.
  s=s.replace(/(^|[+*/-])\(([0-9]+|[a-zA-Z])\)(?=$|[+*/^-])/g,'$1$2').replace(/^\(([a-zA-Z]+)\)(?=\/)/,'$1');
  let depth=0;for(const ch of s){if(ch==='(')depth++;if(ch===')'&&--depth<0)return ''; }if(depth)return '';
  return s;
}
const raw=v=>String(v??'').normalize('NFC').replace(/[−–—]/g,'-').replace(/π/g,'pi').replace(/\s+/g,'');
export function flattenedAgreement(local, visual){
  const v=mathSignature(visual);if(!v)return false;
  const l=raw(local);if(mathSignature(local))return mathSignature(local)===v;
  // Only strip symbols known to be lost in the native text layer.
  return l===v.replace(/sqrt\(([^()]+)\)/g,'$1').replace(/[\/^()]/g,'');
}
export function withLocalEvidence(visual,local){
  const ls=Array.isArray(local)?local:[];
  return visual.map(o=>{const matches=ls.filter(l=>l.letter===o.letter);return matches.length===1?{...o,localText:matches[0].text,visualText:o.text}:{...o,visualText:o.text};});
}
export function uniqueMathEvidenceLetter(value,options,localValue){
  const sig=mathSignature(value);if(!sig||!['ABCD','ABCDE'].includes(options.map(o=>o.letter).sort().join(''))||options.some(o=>!String(o.text??'').trim()))return '';
  const matches=options.filter(o=>mathSignature(o.text)===sig);
  if(matches.length!==1)return '';
  const winner=matches[0];
  if(options.some(o=>o!==winner && flattenedAgreement(o.text,value)))return '';
  if(localValue!=null && options.every(o=>typeof o.localText==='string'&&o.localText.trim())){
    const localMatches=options.filter(o=>raw(o.localText)===raw(localValue));
    if(localMatches.length && (localMatches.length!==1 || localMatches[0]!==winner))return '';
  }
  return winner.letter;
}

// A fraction's native extraction may place the denominator first. Permit a
// second comparison only when the raw glyphs agree, without inventing signs.
export function canCompareReorderedFraction(local,visual){
  const v=mathSignature(visual), l=raw(local);
  if(!v||!v.includes('/')||mathSignature(local)||!/^[A-Za-z0-9+.-]+$/.test(l)||/[√^]/.test(String(local)))return false;
  const flattened=v.replace(/[()/]/g,'');
  return /^[A-Za-z0-9+.-]+$/.test(flattened)&&[...l].sort().join('')===[...flattened].sort().join('');
}
