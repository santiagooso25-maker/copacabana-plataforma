import React,{useState} from 'react';
import {evaluationModels,evaluationDraft,evaluationErrors,parseQuestionRanges,templateSettings,templateStorageKey} from './services/evaluationTemplates';
export default function EvaluationTemplates({config,onApply,owner,knownNumbers=[]}) {
 const key=owner?templateStorageKey(owner):null;
 const [templates,setTemplates]=useState(()=>{try{const t=JSON.parse(key?localStorage.getItem(key)||'[]':'[]');return Array.isArray(t)?t:[];}catch{return [];}});
 const [name,setName]=useState(''); const [selected,setSelected]=useState(''); const [message,setMessage]=useState('');
 const draft=evaluationDraft(config.evaluation);
 const errors=evaluationErrors(draft); const examErrors=evaluationErrors(draft,knownNumbers).filter(e=>!errors.includes(e));
 const patchArea=(id,patch)=>update('areas',draft.areas.map(a=>a.id===id?{...a,...patch}:a));
 const newId=()=>globalThis.crypto?.randomUUID?.()||String(Date.now())+'-'+Math.random();
 const addArea=()=>update('areas',[...draft.areas,{id:newId(),name:'',range:'',inherit:true,correct:'',incorrect:'',blank:'',duration:''}]);
 const update=(field,value)=>onApply({evaluation:{...draft,[field]:value}});
 function store(next){if(!key){setMessage('No se identificó al profesor; no se guardó la plantilla.');return false;}try{localStorage.setItem(key,JSON.stringify(next));setTemplates(next);return true;}catch{setMessage('No se pudo guardar en este navegador.');return false;}}
 function save(){const title=name.trim();if(!title||errors.length){setMessage(!title?'Indica un nombre de plantilla.':errors.join(' '));return;}if(templates.some(t=>t.name.toLowerCase()===title.toLowerCase())){setMessage('Ya existe una plantilla con ese nombre.');return;}const id=globalThis.crypto?.randomUUID?.()||String(Date.now());if(store([...templates,{id,name:title,settings:templateSettings(config)}])){setSelected(id);setName('');setMessage('Plantilla guardada en este navegador.');}}
 return <section className="evaluationTemplates examConfigField full" style={{border:'1px solid #dce3ed',borderRadius:12,padding:16}}>
 <strong>Tipo de evaluación</strong><small>Configuración preliminar. Configuración preliminar. Las áreas y puntajes aún no se aplican al acceso ni a las notas del alumno.</small>
 <label className="examConfigField"><span>Modelo</span><select value={draft.model} onChange={e=>{onApply({evaluation:evaluationDraft({model:e.target.value})});setSelected('');setMessage('Modelo seleccionado. Define sus puntajes según el profesor.');}}>{evaluationModels.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
 <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(115px,1fr))',gap:8}}>{[['correct','Correcta (+)'],['incorrect','Incorrecta (−)'],['blank','En blanco']].map(([k,label])=><label key={k} className="examConfigField"><span>{label}</span><input type="number" step="any" value={draft[k]} onChange={e=>update(k,e.target.value)} placeholder="Por definir"/></label>)}</div>
 <small>UNI y San Marcos son modelos sin puntajes predefinidos hasta recibir las reglas del profesor. La calificación actual no cambia.</small>
 <label style={{display:'flex',alignItems:'center',gap:8}}><input type="checkbox" checked={draft.areasEnabled} onChange={e=>update('areasEnabled',e.target.checked)}/> Distribuir preguntas por áreas</label>
 {draft.areasEnabled&&<div style={{display:'grid',gap:10}}><small>Configura las preguntas de cada área. Los rangos pueden compartirse entre áreas; las preguntas no asignadas no se cuentan como blancas en el futuro motor de evaluación.</small>
 {draft.areas.map((a,i)=><div key={a.id} style={{border:'1px solid #dce3ed',borderRadius:10,padding:12,display:'grid',gap:8}}>
 <div style={{display:'flex',gap:8,alignItems:'end'}}><label className="examConfigField" style={{flex:1}}><span>Área {i+1}</span><input value={a.name} onChange={e=>patchArea(a.id,{name:e.target.value})} placeholder="Nombre del área"/></label><button type="button" className="secondaryButton" onClick={()=>update('areas',draft.areas.filter(x=>x.id!==a.id))}>Eliminar</button></div>
 <label className="examConfigField"><span>Preguntas habilitadas</span><input value={a.range} onChange={e=>patchArea(a.id,{range:e.target.value})} placeholder="Ej. 1-30, 41-60, 75"/></label><small>{parseQuestionRanges(a.range)?.length??0} preguntas asignadas (sin duplicados)</small>
 <label style={{display:'flex',alignItems:'center',gap:8}}><input type="checkbox" checked={a.inherit} onChange={e=>patchArea(a.id,{inherit:e.target.checked})}/> Usar puntajes generales</label>
 {!a.inherit&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(115px,1fr))',gap:8}}>{[['correct','Correcta (+)'],['incorrect','Incorrecta (−)'],['blank','En blanco']].map(([k,label])=><label key={k} className="examConfigField"><span>{label}</span><input type="number" step="any" value={a[k]} onChange={e=>patchArea(a.id,{[k]:e.target.value})}/></label>)}</div>}
 <label className="examConfigField"><span>Duración propia (minutos, opcional)</span><input type="number" min="0" step="1" value={a.duration} onChange={e=>patchArea(a.id,{duration:e.target.value})} placeholder="Usar duración general"/></label></div>)}
 <button type="button" className="secondaryButton" onClick={addArea}>+ Añadir área</button></div>}
 {examErrors.length>0&&<small role="status">{examErrors.join(' ')} (comparación con preguntas guardadas; puede faltar preparar parte del examen).</small>}
 <label className="examConfigField"><span>Plantillas guardadas</span><select value={selected} onChange={e=>{setSelected(e.target.value);const t=templates.find(x=>x.id===e.target.value);if(t){onApply(templateSettings(t.settings));setMessage('Plantilla cargada. Guarda la configuración del examen para conservarla.');}}}><option value="">Seleccionar plantilla…</option>{templates.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
 <label className="examConfigField"><span>Nombre de nueva plantilla</span><input maxLength={80} value={name} onChange={e=>setName(e.target.value)} placeholder="Ej. Simulacro semanal"/></label>
 <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button type="button" className="secondaryButton" onClick={save}>Guardar como plantilla</button><button type="button" className="secondaryButton" disabled={!selected} onClick={()=>{if(window.confirm('¿Eliminar esta plantilla local? Los exámenes configurados no cambiarán.')&&store(templates.filter(t=>t.id!==selected))){setSelected('');setMessage('Plantilla eliminada.');}}}>Eliminar plantilla</button></div>
 {message&&<small role="status">{message}</small>}
 </section>;
}
