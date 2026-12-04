import {explicitMathSignature} from './visualReview.js';
// V35.1: independent answer lists, only when a response heading and a dense
// sequence of numbered rows are present. Never interpret a formula as a scalar.
const clean = s => String(s ?? '').normalize('NFC').replace(/\s+/g,' ').trim();
const fold = s => clean(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const row = /^(\d{1,3})\s*[.)]\s*(.*)$/;
const safeValue = s => /^(?:[+-]?\d+(?:[.,]\d+)?|[VF]{2,8}|[A-Z]{2,5})$/.test(s);
export function numberedAnswerList(pages) {
  const candidates=[], summaries=[];
  for(const p of pages){
    if(p.error || p.ocr || !p.items?.length)continue;
    const items=p.items.filter(i=>clean(i.text)&&!i.rotated);
    const title=items.some(i=>/^(?:respuestas(?: correctas)?|listado de respuestas|tabla de respuestas)\s*:?$/.test(fold(i.text))&&i.top<p.height*.25);
    if(!title || items.some(i=>/^(?:pregunta|resolucion|solucion)\s*\d+\b/.test(fold(i.text))))continue;
    const markers=items.filter(i=>row.test(clean(i.text))).map(i=>({...i,match:clean(i.text).match(row)}));
    // Align number anchors by x; no guessing across columns or unrelated rows.
    const groups=[];
    for(const m of markers.sort((a,b)=>a.x-b.x)){
      let g=groups.find(g=>Math.abs(g.x-m.x)<=5);if(!g){g={x:m.x,rows:[]};groups.push(g);}g.rows.push(m);
    }
    const columns=groups.filter(g=>g.rows.length>=4).sort((a,b)=>a.x-b.x);
    const all=columns.flatMap(g=>g.rows.map(m=>Number(m.match[1]))).sort((a,b)=>a-b);
    if(all.length<6 || new Set(all).size!==all.length || all.some((n,i)=>i&&n!==all[i-1]+1))continue;
    const start=candidates.length;
    for(const [idx,g] of columns.entries()){
      const rows=g.rows.sort((a,b)=>a.top-b.top), limit=columns[idx+1]?.x??p.width;
      for(const [j,m] of rows.entries()){
        const h=m.height||10, prev=rows[j-1], next=rows[j+1];
        const lo=Math.max(m.top-h*.65,prev? (prev.top+m.top)/2 : -Infinity);
        const hi=Math.min(m.top+h*1.35,next? (next.top+m.top)/2+h*.35 : Infinity);
        const others=items.filter(i=>i!==m && i.x>=m.x+m.width-1.5 && i.x<limit-3 && i.top>=lo && i.top<hi && Math.abs(i.top-m.top)<h*1.1 && rows.every(other=>other===m || Math.abs(i.top-m.top)<=Math.abs(i.top-other.top)));
        const ordered=others.sort((a,b)=>a.x-b.x||a.top-b.top);
        const value=clean([m.match[2],...ordered.map(i=>i.text)].join(' '));
        // Stacked glyphs, private-use characters, superscripts, radicals and
        // multiple tokens are kept as evidence only; no automatic key.
        const geometry=ordered.every(i=>Math.abs(i.top-m.top)<=h*.24 && i.height>=h*.72 && i.height<=h*1.35);
        // Recover a simple printed power only with baseline and size evidence.
        const baseIndex=ordered.findIndex(i=>/[A-Za-z]$/.test(clean(i.text)));
        const base=ordered[baseIndex], prefix=ordered.slice(0,Math.max(0,baseIndex)), exponent=ordered.slice(baseIndex+1);
        const baseText=prefix.map(i=>clean(i.text)).join('')+clean(base?.text);
        const expText=exponent.map(i=>clean(i.text)).join('').replace(/[−–—]/g,'-');
        const baseLine=base ? base.top+base.height : 0;
        const nativePower=!clean(m.match[2]) && base && /^[+-]?\d*[A-Za-z]$/.test(baseText) && exponent.length>0 && /^[+-]?\d+$/.test(expText) &&
          Math.abs(baseLine-(m.top+h))<=h*.35 && prefix.every((i,k)=>{
            const next=ordered[k+1];
            return /^[+-]?\d+$/.test(clean(i.text)) && Math.abs(i.top+i.height-baseLine)<=base.height*.15 && Math.abs(i.height-base.height)<=base.height*.15 && Math.abs(next.x-i.x-i.width)<=base.height*.25;
          }) && exponent.every((i,k)=>{
            const prev=k?exponent[k-1]:base;
            const rise=baseLine-(i.top+i.height);
            return i.height>=base.height*.45 && i.height<=base.height*.86 && rise>=base.height*.2 && rise<=base.height*.85 && Math.abs(i.x-(prev.x+prev.width))<=base.height*.35;
          }) ? explicitMathSignature(baseText+'^'+expText) : '';
        const reviewOnly=!nativePower && (!safeValue(value)||!geometry);
        candidates.push({number:String(Number(m.match[1])),letter:'',text:nativePower||value,mathGeometry:Boolean(nativePower),page:p.page,kind:'Lista numerada de respuestas',evidence:`${m.match[1]}. ${value}`,numberedList:true,reviewOnly});
      }
    }
    summaries.push({page:p.page,chars:items.reduce((n,i)=>n+clean(i.text).length,0),kind:'Lista numerada de respuestas',candidates:candidates.length-start});
  }
  if(!candidates.length)return null;
  const counts=new Map();for(const c of candidates)counts.set(c.number,(counts.get(c.number)||0)+1);
  return {formats:['Lista numerada de respuestas'],candidates:candidates.map(c=>({...c,duplicate:counts.get(c.number)>1})),pages:summaries};
}
