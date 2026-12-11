export async function fetchWithBackoff(url, options, maxRetries = 3) {
  let attempt = 1;
  let delay = 2000;

  while (attempt <= maxRetries + 1) {
    let response;
    try {
      // BUG-04 FIX: Catch raw network errors (e.g. DNS failure, CORS, offline)
      response = await fetch(url, options);
    } catch (fetchErr) {
      if (fetchErr && (fetchErr.name === 'AbortError' || (fetchErr.message && fetchErr.message.includes('aborted')))) {
        throw fetchErr;
      }
      const errDetail = fetchErr && fetchErr.message ? fetchErr.message : String(fetchErr);
      if (attempt > maxRetries) {
        throw new Error(`Network connection completely failed: ${errDetail}`);
      }
      console.warn(`[UTP Network] Fetch failed on attempt ${attempt} (${errDetail}). Retrying in ${delay}ms...`);
      await new Promise(res => setTimeout(res, delay));
      attempt++;
      delay *= 2;
      continue;
    }

    if (response.status === 429 && attempt <= maxRetries) {
      const retryAfter = response.headers && response.headers.get ? response.headers.get('retry-after') : null;
      let waitMs = delay;
      if (retryAfter) {
        const sec = parseInt(retryAfter, 10);
        if (!isNaN(sec) && sec >= 0) waitMs = Math.min(sec * 1000, 30000);
      }
      console.warn(`[UTP Network] Rate limit hit (429) on attempt ${attempt}. Retrying in ${waitMs}ms...`);
      await new Promise(res => setTimeout(res, waitMs));
      attempt++;
      delay *= 2;
    } else {
      if (!response.ok) {
        let errDetail = '';
        try {
          const clone = typeof response.clone === 'function' ? response.clone() : null;
          try {
            const errData = await response.json();
            if (errData && errData.error) {
              errDetail = typeof errData.error === 'string' ? errData.error : (errData.error.message || JSON.stringify(errData.error));
            } else if (errData && errData.message) {
              errDetail = errData.message;
            }
          } catch (_) {
            if (clone) {
              const text = await clone.text();
              if (text && text.trim()) {
                errDetail = text.substring(0, 250).replace(/\s+/g, ' ').trim();
              }
            }
          }
        } catch (_) {}
        const msg = errDetail ? `HTTP ${response.status}: ${errDetail}` : `HTTP Error: ${response.status} ${response.statusText || ''}`.trim();
        throw new Error(msg);
      }
      return response;
    }
  }
}
