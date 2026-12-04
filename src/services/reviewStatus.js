// Display status only: never relax the independent bulk-save validation.
export function reviewStatus(item,key,{saved=false,checked=false,options=null,conflict=false}={}) {
  if(saved && key?.state==='saved' && key.letter) return 'saved';
  const letters=(options ? options.map(o=>o.letter) : item.detectedLetters||item.alternatives?.map(o=>o.letter)||[]).slice().sort().join('');
  const complete=['ABCD','ABCDE'].includes(letters) && (!options || options.every(o=>String(o.text||'').trim()));
  const cropOK=complete && !conflict && (checked || (!item.needsReview && !item.missingLetters?.length && item.visualComparison!=='conflict' && item.printedHeading!==false));
  if(!cropOK) return 'crop';
  if(!key?.letter || !['ready','saved'].includes(key.state)) return 'key';
  return saved?'saved':'ready';
}
export const reviewLabels={saved:'Guardada',ready:'Lista',crop:'Revisar recorte',key:'Falta clave'};
