// Separate database: never migrate or modify saved exams/questions.
const DB = 'copacabana_vision_cache_v1';
const TTL = 30 * 24 * 60 * 60 * 1000;
const MAX = 500;
const hashes = new WeakMap();
export async function visionCacheKey(pdf, page, session) {
  if (!session?.user?.id || !globalThis.crypto?.subtle) return null;
  if (!hashes.has(pdf)) hashes.set(pdf, (async()=> {
    const digest = await crypto.subtle.digest('SHA-256', await pdf.getData());
    return Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,'0')).join('');
  })().catch(()=>null));
  const hash = await hashes.get(pdf);
  return hash ? JSON.stringify(['gemini-3.5-flash-lite','prompt-v36.6',String(session.user.id),hash,page]) : null;
}
function open() {
  return new Promise((resolve,reject)=>{
    if (!globalThis.indexedDB) return reject(new Error('IndexedDB unavailable'));
    const req=indexedDB.open(DB,1);
    req.onupgradeneeded=()=>{req.result.createObjectStore('pages',{keyPath:'key'});};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);req.onblocked=()=>reject(new Error('Cache blocked'));
  });
}
export async function readVisionCache(key) {
  if(!key) return null;
  let db;
  try {
    db=await open();
    const row=await new Promise((resolve,reject)=>{const r=db.transaction('pages').objectStore('pages').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    if(!row||Date.now()-row.time>TTL||!Array.isArray(row.value?.questions)||!Array.isArray(row.value?.answers)) return null;
    return row.value;
  } catch (_) {return null;} finally {db?.close();}
}
export async function writeVisionCache(key,value) {
  if(!key) return;
  let db;
  try {
    db=await open();
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('pages','readwrite'), store=tx.objectStore('pages');
      store.put({key,time:Date.now(),value});
      const r=store.getAll();r.onsuccess=()=>{const rows=r.result.sort((a,b)=>b.time-a.time);rows.forEach((row,i)=>{if(i>=MAX||Date.now()-row.time>TTL)store.delete(row.key);});};
      tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
    });
  } catch (_) {} finally {db?.close();}
}
