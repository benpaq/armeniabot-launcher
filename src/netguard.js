'use strict';
// Requests that can't hang for good (2026-12-22). Electron's net.fetch waits as long as the connection stays open, so a
// bot or GitHub that stopped answering in the middle (a sleeping PC, a Wi-Fi change) left "Downloading…" standing still,
// kept every later save of a game from going up, or left the update check busy until the app was restarted.
//   guardFetch(fetch)   the same fetch, but it gives up when no answer came in 60 s (more for a big upload), or when a
//                       download got nothing more for 60 s. A slow download that keeps coming is never cut off.
//                       (o.answerMs: another wait for the answer, for requests that are asked often)
//   saveBody(...)       a download into a file; a full drive or a folder that can't be written is an error the caller
//                       hears (the file stream's own error had no listener: the whole app stopped on it)
const fs = require('fs');

const ANSWER_MS = 60000, STALL_MS = 60000;
const SLOWEST_UP = 20;                       // bytes a millisecond an upload is given time for (20 KB/s)
const NO_BODY = new Set([101, 204, 205, 304]);

const sizeOf = b => (b == null ? 0 : typeof b === 'string' ? Buffer.byteLength(b) : Number(b.byteLength !== undefined ? b.byteLength : b.length) || 0);

function guardFetch(fetchImpl, { answerMs = ANSWER_MS, stallMs = STALL_MS } = {}) {
  return async function guarded(url, o = {}) {
    const { answerMs: own, signal, ...rest } = o || {};
    const ctl = new AbortController();
    if (signal) { if (signal.aborted) ctl.abort(signal.reason); else signal.addEventListener('abort', () => ctl.abort(signal.reason), { once: true }); }
    const wait = (own || answerMs) + sizeOf(rest.body) / SLOWEST_UP;
    let timer = null;
    const late = new Promise((_, no) => { timer = setTimeout(() => { const err = new Error('no answer'); no(err); ctl.abort(err); }, wait); });
    let r;
    const asked = fetchImpl(url, { ...rest, signal: ctl.signal });
    asked.catch(() => {});                   // (it ends after the timer did: heard already)
    try { r = await Promise.race([asked, late]); } finally { clearTimeout(timer); }
    if (!r.body || typeof r.body.getReader !== 'function' || NO_BODY.has(r.status)) return r;
    const from = r.body.getReader();
    const body = new ReadableStream({
      async pull(c) {
        let t = null;
        const quiet = new Promise((_, no) => { t = setTimeout(() => no(new Error('the download stopped coming in')), stallMs); });
        try {
          const { done, value } = await Promise.race([from.read(), quiet]);
          if (done) c.close(); else c.enqueue(value);
        } catch (err) { c.error(err); ctl.abort(err); } finally { clearTimeout(t); }
      },
      cancel(why) { return from.cancel(why).catch(() => {}); }
    }, { highWaterMark: 0 });
    return new Response(body, { status: r.status, statusText: r.statusText, headers: r.headers });
  };
}

const driveError = err => (err && err.code === 'ENOSPC' ? new Error('This PC\'s drive is full. Make some room and try again.')
  : new Error(`Couldn't write to this PC's drive (${(err && err.code) || (err && err.message) || 'error'}).`));

// body: a fetch answer's body; onChunk(bytes) for each piece (throw in it to stop). Resolves once the file is closed.
async function saveBody(body, to, onChunk = () => {}) {
  const out = fs.createWriteStream(to);
  let failed = null, wake = null;
  const wait = start => new Promise(res => { wake = res; if (failed) res(); else start(res); });
  out.on('error', err => { failed = err; if (wake) wake(); });
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (failed) throw driveError(failed);
      if (done) break;
      onChunk(value);
      if (!out.write(value)) await wait(res => out.once('drain', res));
      if (failed) throw driveError(failed);
    }
  } catch (err) {
    reader.cancel().catch(() => {});
    out.destroy();
    if (!failed && !out.closed) await wait(res => out.once('close', res));
    throw err;
  }
  await wait(res => out.end(res));
  if (failed) throw driveError(failed);
}

module.exports = { guardFetch, saveBody };
