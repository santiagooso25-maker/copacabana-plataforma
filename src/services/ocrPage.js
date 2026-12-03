// V35 pilot. All recognition happens in a browser worker; no PDF is uploaded.
// Cache coordinates in PDF viewport units, not screen pixels.
const cache = new WeakMap();
let worker = null;
let queue = Promise.resolve();

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  })]).finally(() => clearTimeout(timer));
}

async function getWorker() {
  if (worker) return worker;
  const { createWorker } = await import('tesseract.js');
  const pending = createWorker('spa+eng', 1);
  try {
    worker = await withTimeout(pending, 120000, 'No se pudo cargar el motor OCR. Comprueba tu conexión.');
    return worker;
  } catch (error) {
    pending.then(w => w.terminate()).catch(() => {});
    throw error;
  }
}

// Tesseract 6 returns TSV only when explicitly requested. Level 5 = word.
export function parseOcrTsv(tsv, scaleX, scaleY) {
  if (typeof tsv !== 'string' || !Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0) return [];
  const items = [];
  for (const row of tsv.split(/\r?\n/)) {
    const fields = row.split('\t');
    if (fields.length < 12 || fields[0] !== '5') continue;
    const [left, top, width, height, confidence] = fields.slice(6, 11).map(Number);
    const text = fields.slice(11).join('\t').replace(/\s+/g, ' ').trim();
    if (!text || ![left, top, width, height, confidence].every(Number.isFinite) || width <= 0 || height <= 0 || left < 0 || top < 0) continue;
    items.push({text, x: left * scaleX, top: top * scaleY, width: width * scaleX, height: height * scaleY, ocrConfidence: confidence, ocrLine: fields.slice(1,5).join(':')});
  }
  return items;
}

export function scaleOcrItems(items, scale) {
  return items.map(item => {
    const x = item.x * scale, top = item.top * scale;
    const width = item.width * scale, height = item.height * scale;
    return {...item, x, top, width, height, right: x + width, bottom: top + height};
  });
}

export function markOcrReview(detections) {
  return detections.map(d => ({...d, confidence: 'revisar', needsReview: true, source: 'ocr'}));
}

export function getOcrPageItems(pdf, pageNumber) {
  let pages = cache.get(pdf);
  if (!pages) { pages = new Map(); cache.set(pdf, pages); }
  if (pages.has(pageNumber)) return pages.get(pageNumber);
  const task = queue.then(async () => {
    const page = await pdf.getPage(pageNumber);
    const base = page.getViewport({scale: 1});
    const scale = Math.min(3, 2400 / Math.max(base.width, base.height));
    const viewport = page.getViewport({scale});
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    try {
      await page.render({canvasContext: canvas.getContext('2d'), viewport}).promise;
      const activeWorker = await getWorker();
      let result;
      try {
        result = await withTimeout(activeWorker.recognize(canvas, {}, {text: true, tsv: true}), 90000, 'El reconocimiento OCR tardó demasiado.');
      } catch (error) {
        worker = null;
        Promise.resolve(activeWorker.terminate()).catch(() => {});
        throw error;
      }
      if (typeof result?.data?.tsv !== 'string') throw new Error('El motor OCR no devolvió coordenadas.');
      return parseOcrTsv(result.data.tsv, 1 / scale, 1 / scale);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  });
  queue = task.catch(() => {});
  pages.set(pageNumber, task);
  task.catch(() => { if (pages.get(pageNumber) === task) pages.delete(pageNumber); });
  return task;
}

// Separate OCR pass for solution pages. The cropper and its cached results
// remain unchanged. Reuse the same serialized worker and never upload images.
const solutionCache = new WeakMap();
function sharpenForReading(canvas) {
  const ctx=canvas.getContext('2d'), {width:w,height:h}=canvas;
  const img=ctx.getImageData(0,0,w,h), d=img.data, gray=new Uint8Array(w*h);
  for(let i=0;i<gray.length;i++)gray[i]=Math.round(.299*d[4*i]+.587*d[4*i+1]+.114*d[4*i+2]);
  // Mild unsharp mask; only used for OCR, never for stored exam images.
  const horiz=new Float32Array(gray.length);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x;horiz[i]=(gray[y*w+Math.max(0,x-2)]+2*gray[y*w+Math.max(0,x-1)]+3*gray[i]+2*gray[y*w+Math.min(w-1,x+1)]+gray[y*w+Math.min(w-1,x+2)])/9;
  }
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x, blur=(horiz[Math.max(0,y-2)*w+x]+2*horiz[Math.max(0,y-1)*w+x]+3*horiz[i]+2*horiz[Math.min(h-1,y+1)*w+x]+horiz[Math.min(h-1,y+2)*w+x])/9;
    const v=Math.max(0,Math.min(255,gray[i]+1.8*(gray[i]-blur)));d[4*i]=d[4*i+1]=d[4*i+2]=v;
  }
  ctx.putImageData(img,0,0);
}
export async function getOcrSolutionPageItems(pdf,pageNumber,groupLines) {
  let pages=solutionCache.get(pdf);if(!pages){pages=new Map();solutionCache.set(pdf,pages);}
  if(pages.has(pageNumber))return pages.get(pageNumber);
  const task=(async()=>{
    const initial=await getOcrPageItems(pdf,pageNumber);
    const page=await pdf.getPage(pageNumber), base=page.getViewport({scale:1});
    const halves=[initial.filter(i=>i.x<base.width/2),initial.filter(i=>i.x>=base.width/2)];
    const heading=/^(?:pregunta|resoluci[oó]n|soluci[oó]n)\s*(?:n[.°º]?\s*)?\d{1,3}\b/i;
    if(!halves.every(items=>groupLines(items).some(l=>heading.test(l.text))))return initial;
    const run=queue.then(async()=>{
      const scale=Math.min(3,2400/Math.max(base.width,base.height)), viewport=page.getViewport({scale});
      const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
      const result=[];let activeWorker;
      try{
        await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
        activeWorker=await getWorker();
        for(let col=0;col<2;col++){
          const x=col?Math.floor(canvas.width/2):0, end=col?canvas.width:Math.floor(canvas.width/2);
          const crop=document.createElement('canvas');crop.width=end-x;crop.height=canvas.height;
          try{
            crop.getContext('2d').drawImage(canvas,x,0,crop.width,crop.height,0,0,crop.width,crop.height);
            sharpenForReading(crop);
            const recognized=await withTimeout(activeWorker.recognize(crop,{},{text:true,tsv:true}),90000,'OCR de columna tardó demasiado.');
            if(typeof recognized?.data?.tsv!=='string')throw new Error('Sin coordenadas OCR de columna.');
            result.push(...parseOcrTsv(recognized.data.tsv,1/scale,1/scale).map(i=>({...i,x:i.x+x/scale,ocrLine:`${col}:${i.ocrLine}`})));
          }finally{crop.width=0;crop.height=0;}
        }
        return result.length?result:initial;
      }catch(error){if(activeWorker){worker=null;Promise.resolve(activeWorker.terminate()).catch(()=>{});}return initial;}
      finally{canvas.width=0;canvas.height=0;}
    });queue=run.catch(()=>{});return run;
  })();pages.set(pageNumber,task);task.catch(()=>{if(pages.get(pageNumber)===task)pages.delete(pageNumber);});return task;
}
