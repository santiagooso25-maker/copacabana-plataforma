import { SHOW_DIAGNOSTICS } from './presentationMode';
import React, {useEffect,useRef,useState} from 'react';
import {analyzeSolutionPages,groupSolutionLines} from './services/solutionAnalyzer';
import {groupMixedSolutionLines} from './services/mixedSolutionAnalyzer';
import {getOcrSolutionPageItems} from './services/ocrPage';
import {getVisionPage,mergeVisualCandidates} from './services/geminiVision';
import {mapQuestionKey} from './services/examNavigation';
import {planSolutionAssignments} from './services/solutionAssignment';

export default function SolutionAnalysis({pdf,fileName,pdfjs,groupLines,savedQuestions,examAnalysis=[],onApply,onCandidates,visionEnabled=false,session,visionFull=true,selectedDraft=null}) {
  const [open,setOpen]=useState(true), [busy,setBusy]=useState(false), [progress,setProgress]=useState(''), [report,setReport]=useState(null), [error,setError]=useState('');
  const generation=useRef(0);
  const [applied,setApplied]=useState(null), [showAll,setShowAll]=useState(true);
  const counts=new Map();
  for(const q of examAnalysis){const n=String(Number(q.number));counts.set(n,(counts.get(n)||0)+1);}
  const ambiguousNumbers=[...counts].filter(([,count])=>count>1).map(([n])=>n);
  const latest=useRef({onApply,ambiguousNumbers,visionEnabled});
  latest.current={onApply,ambiguousNumbers,visionEnabled};
  useEffect(()=>{setReport(null);setApplied(null);setBusy(false);setError('');setProgress('');return ()=>{generation.current++;};},[pdf]);
  async function run(file) {
    const id=++generation.current;
    onCandidates?.(null);
    setOpen(true);setBusy(true);setError('');setReport(null);setApplied(null);setProgress('Abriendo documento…');
    let external=null;
    try {
      if(file)external=await pdfjs.getDocument({data:await file.arrayBuffer()}).promise;
      const doc=external||pdf, pages=[];
      for(let n=1;n<=doc.numPages;n++){
        if(id!==generation.current)return;
        setProgress(`Página ${n} de ${doc.numPages}`);
        try {
          const p=await doc.getPage(n), viewport=p.getViewport({scale:1});
          const content=await p.getTextContent();
          let items=content.items.filter(i=>i.str?.trim()).map(i=>{
            const t=pdfjs.Util.transform(viewport.transform,i.transform),height=Math.max(1,Math.hypot(t[2],t[3])),width=Math.max(1,Number(i.width)||0);
            return {text:i.str,x:t[4],top:t[5]-height,width,height,fontName:i.fontName,rotated:Math.abs(t[1])>Math.abs(t[0])};
          });
          let ocr=false;
          if(items.reduce((sum,i)=>sum+i.text.trim().length,0)<25){
            setProgress(`Página ${n} de ${doc.numPages} · OCR local del solucionario…`);
            items=await getOcrSolutionPageItems(doc,n,groupLines);ocr=true;
          }
          if(id!==generation.current)return;
          pages.push({page:n,width:viewport.width,height:viewport.height,items,ocr,lines:groupSolutionLines(items,viewport.width,groupLines),mixedLines:groupMixedSolutionLines(items,viewport.width,viewport.height,groupLines)});
        }catch(e){pages.push({page:n,width:0,lines:[],error:true});}
        await new Promise(resolve=>setTimeout(resolve,0));
      }
      if(id===generation.current){
        const result={...analyzeSolutionPages(pages,{separate:!!file}),name:file?.name||fileName,ocrPages:pages.filter(p=>p.ocr).length,visionPages:0,visionErrors:0,visionCachedPages:0};
        if(latest.current.visionEnabled){
          const visual=[];
          for(const p of pages){
            if(id!==generation.current)return;
            if(!latest.current.visionEnabled)break;
            const local=result.candidates.filter(c=>c.page===p.page);
            // In independent solutions, inspect unrecognized pages as well.
            if(!visionFull && !p.ocr&&!p.error&&local.length&&local.every(c=>!c.reviewOnly&&!c.duplicate))continue;
            if(!visionFull&&!file&&!p.ocr&&!p.error&&!local.length&&!/rpta|respuesta|clave|soluci[oó]n/i.test((p.lines||[]).map(l=>l.text).join(' ')))continue;
            setProgress(`Gemini · página ${p.page} de ${doc.numPages}…`);
            try{const v=await getVisionPage(doc,p.page,session);visual.push(...v.answers.map(a=>({...a,page:p.page})));result.visionPages++;if(v.cacheHit)result.visionCachedPages++;}
            catch(e){result.visionErrors++;setError(`Gemini: ${e.message}. Se conserva el análisis local.`);break;}
          }
          if(id!==generation.current)return;
          result.candidates=mergeVisualCandidates(result.candidates,visual);
        }
        setReport(result);
        onCandidates?.(result.candidates, {file:file||null,name:result.name});
        setProgress('Guardando claves inequívocas…');
        const {onApply:apply,ambiguousNumbers:blocked}=latest.current;
        const count=await apply(result.candidates,blocked);
        if(id===generation.current)setApplied(count);
      }
    }catch(e){if(id===generation.current)setError(e?.message||'No se pudo analizar el PDF.');}
    finally{if(external)try{await external.destroy();}catch{} if(id===generation.current){setBusy(false);setProgress('');}}
  }
  const decisions=report?planSolutionAssignments(report.candidates,savedQuestions,ambiguousNumbers):[];
  const saved=decisions.filter(d=>d.state==='saved').length;
  const review=decisions.filter(d=>d.state==='review').length;
  const missing=decisions.filter(d=>d.state==='missing').length;
  const ready=decisions.filter(d=>d.state==='ready').length;
  const pending=savedQuestions.filter(q=>!q.correctAnswer).length;
  async function applyRemaining(){
    const id=++generation.current;setBusy(true);setError('');setProgress('Guardando claves inequívocas…');
    try{const count=await onApply(report.candidates,ambiguousNumbers);if(id===generation.current)setApplied(count);}
    catch(e){if(id===generation.current)setError(e?.message||'No se pudieron guardar las claves.');}
    finally{if(id===generation.current){setBusy(false);setProgress('');}}
  }
  return <section className="solutionAnalysis">
    <div className="solutionHead"><div>{SHOW_DIAGNOSTICS && <p className="eyebrow">V36.16 · Claves automáticas, OCR y Gemini</p>}<h2>Analizar solucionario</h2>{report&&<p role="status"><strong>{saved} claves coincidentes · {review} para revisar · {pending} preguntas sin clave</strong></p>}</div><button type="button" className="secondaryButton" onClick={()=>setOpen(v=>!v)}>{open?'Ocultar':'Abrir análisis'}</button></div>
    {open&&<div className="solutionBody">
      <div className="solutionActions"><button type="button" className="primaryButton" disabled={busy} onClick={()=>run(null)}>Analizar PDF actual</button><label className="secondaryButton">Cargar solucionario (otro PDF)<input hidden type="file" accept="application/pdf,.pdf" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)run(f);}}/></label>{busy&&!report&&<button type="button" className="secondaryButton" onClick={()=>{generation.current++;setBusy(false);setProgress('');}}>Cancelar</button>}</div>
      {busy&&<p role="status">{progress}</p>}{error&&<p role="alert">{error}</p>}
      {report&&<><p><strong>{report.name}</strong></p>{SHOW_DIAGNOSTICS && <><p><strong>Formato probable:</strong> {report.formats.join(' · ')}</p><p>{report.pages.length} páginas · {report.candidates.length} respuestas candidatas · {report.candidates.filter(c=>c.letter||c.sourceLetter).length} letras identificadas · {report.needsVisual} páginas sin texto suficiente o con error · {report.ocrPages} páginas procesadas con OCR · {report.visionPages||0} revisadas con Gemini ({report.visionCachedPages||0} reutilizadas) · {report.visionErrors||0} errores visuales</p></>}
      {report.needsVisual>0&&<p className="solutionWarning">Algunas páginas siguen sin texto suficiente o tuvieron un error de lectura. Revisa el PDF original.</p>}
      <p>Usa únicamente el solucionario que corresponde al examen cargado. Las claves existentes no se reemplazan. Revisa que los recortes no incluyan la solución.</p>
      <div role="status"><strong>{applied===null?'':`${applied} clave(s) guardada(s) en este análisis · `}{saved} coincidentes · {review} para revisar · {missing} sin pregunta guardada</strong><p>{pending} pregunta(s) guardada(s) todavía sin clave.</p></div>
      {review>0&&<p className="solutionWarning">Revisa las coincidencias dudosas en la tabla y corrige las claves desde «Clave del examen».</p>}
      {missing>0&&<p>Al seleccionar una pregunta sin guardar, se marcará su clave si la coincidencia es inequívoca. Las dudas quedan para revisión.</p>}
      {ready>0&&!busy&&<button type="button" className="secondaryButton" onClick={applyRemaining}>Aplicar {ready} clave(s) pendientes</button>}
      {report.candidates.length>0&&<details open><summary>Claves y revisión ({report.candidates.length})</summary><label><input type="checkbox" checked={showAll} onChange={e=>setShowAll(e.target.checked)}/> Mostrar también las claves guardadas</label><div className="solutionTable"><table><thead><tr><th>Pregunta</th><th>Respuesta oficial</th><th>Clave</th><th>Pág.</th><th>Estado</th></tr></thead><tbody>{report.candidates.map((c,i)=>{const d=decisions[i];const item=examAnalysis.find(q=>String(Number(q.number))===String(Number(c.number)))||{number:c.number};const k=mapQuestionKey(item,report.candidates,savedQuestions,ambiguousNumbers,selectedDraft);const explicit=report.candidates.filter(x=>String(Number(x.number))===String(Number(c.number))).length===1&&!c.duplicate&&!c.reviewOnly&&!c.sourceConflict&&!ambiguousNumbers.includes(String(Number(c.number)))&&/^[A-E]$/.test(c.letter||'')?c.letter:'';const visualSuggestion=selectedDraft?.number===String(Number(c.number))?selectedDraft.visualKey:'';const key=selectedDraft?.number===String(Number(c.number))&&selectedDraft.conflict&&d.state!=="saved"?"":k?.letter||visualSuggestion||explicit;if(!showAll&&d.state==='saved')return null;return <tr key={i}><td>{c.number}</td><td>{c.letter|| (c.sourceLetter?`${c.sourceLetter} · ${c.text}`:c.text)}{SHOW_DIAGNOSTICS && <small>{c.evidenceVariants?.map(v=>`${v.gemini?'Gemini':'Local'}: ${v.letter||v.text}`).join(' · ')||c.evidence}{c.ocr?' · OCR':''}{c.gemini?' · Gemini':''}</small>}</td><td>{key?<span className="solutionKeyHighlight">{key}</span>:<span className="examKeyPending">—</span>}</td><td>{c.page}</td><td>{d.state==='saved'?`Guardada: ${d.letter}`:visualSuggestion?'Sugerida por Gemini':key?'Clave identificada':d.reason}</td></tr>})}</tbody></table></div></details>}
      {SHOW_DIAGNOSTICS && <details><summary>Diagnóstico por página</summary><div className="solutionTable"><table><thead><tr><th>Página</th><th>Patrón observado</th><th>Candidatas</th></tr></thead><tbody>{report.pages.map(p=><tr key={p.page}><td>{p.page}</td><td>{p.kind}</td><td>{p.candidates}</td></tr>)}</tbody></table></div></details>}</>}
    </div>}
  </section>;
}
