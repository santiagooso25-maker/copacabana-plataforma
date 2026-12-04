export const isTransientVisionError = error => /\bHTTP\s+(?:502|503|504)\b/i.test(String(error?.message||error));
// Requests remain serialized by the caller. Do not retry quota/auth errors.
export async function retryVision(run,{isCurrent=()=>true,sleep=ms=>new Promise(r=>setTimeout(r,ms)),delays=[2000,5000]}={}) {
  for(let attempt=0;;attempt++) {
    if(!isCurrent()) return null;
    try { return await run(); }
    catch(error) {
      if(!isTransientVisionError(error)||attempt>=delays.length||!isCurrent()) throw error;
      await sleep(delays[attempt]);
    }
  }
}
