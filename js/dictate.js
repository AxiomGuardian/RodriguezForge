/* ============================================================
   RF Command: Dictate + Polish with AI for any text box.
   Add data-dictate="scope|notes|message|note" to a <textarea>.
   Mic (bottom right): speak, words are typed in (added to what's there).
   Sparkle: AI rewrites it clean and professional. Undo puts it back.
   Speech: Deepgram live (short-lived key from deepgram-token).
   Fallback: the browser's own speech recognition.
   ============================================================ */
(function () {
  const { sb, log, SUPABASE_URL, SUPABASE_KEY } = window.RF || {};
  if (!sb) return;
  const toast = (m, k) => (window.RFTeam ? window.RFTeam.toast(m, k) : console.log(m));
  const MIC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v4"/></svg>';
  const STOP = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>';
  const SPARK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg>';
  const UNDO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/></svg>';
  const S = { on: null }; // the active session

  async function authHeaders() {
    const { data: { session } } = await sb.auth.getSession();
    return { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: "Bearer " + (session ? session.access_token : "") };
  }
  async function callFn(name, body) {
    const res = await fetch(SUPABASE_URL + "/functions/v1/" + name, { method: "POST", headers: await authHeaders(), body: JSON.stringify(body || {}) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || name + " failed (" + res.status + ")");
    return j;
  }

  // ---------- Speech key, fetched ahead of time so the mic starts instantly ----------
  const TK = { tok: null, at: 0, p: null };
  const fresh = () => TK.tok && Date.now() - TK.at < (TK.tok.mode === "bearer" ? 40000 : 240000);
  function getToken() {
    if (fresh()) { const t = TK.tok; TK.tok = null; warmSoon(); return Promise.resolve(t); } // one key per session, fresh one ready for next time
    if (TK.p) return TK.p;
    TK.p = callFn("deepgram-token").then((t) => { TK.p = null; return t; }).catch((e) => { TK.p = null; throw e; });
    return TK.p;
  }
  let warmTimer = null;
  function warm() {
    if (TK.p || fresh() || document.hidden || !document.querySelector(".dict")) return;
    TK.p = callFn("deepgram-token").then((t) => { TK.tok = t; TK.at = Date.now(); TK.p = null; }).catch(() => { TK.p = null; });
  }
  function warmSoon() { clearTimeout(warmTimer); warmTimer = setTimeout(warm, 1500); }
  setInterval(warm, 60000); // keep a fresh key ready while a page with dictation is open
  document.addEventListener("visibilitychange", () => { if (!document.hidden) warmSoon(); });
  document.addEventListener("focusin", (e) => { if (e.target.matches && e.target.matches("textarea[data-dictate]")) warm(); });
  document.addEventListener("pointerover", (e) => { if (e.target.closest && e.target.closest(".dict")) warm(); }, { passive: true });

  // ---------- Enhance text boxes ----------
  function enhance(ta) {
    if (ta.dataset.dictReady) return;
    ta.dataset.dictReady = "1";
    const wrap = document.createElement("div");
    wrap.className = "dict";
    ta.parentNode.insertBefore(wrap, ta);
    wrap.appendChild(ta);
    wrap.insertAdjacentHTML("beforeend", `
      <div class="dict__wave" aria-hidden="true"><span class="dict__bars">${"<i></i>".repeat(14)}</span><b class="dict__live">Listening</b></div>
      <div class="dict__bar">
        <button type="button" class="dict__btn dict__undo" hidden title="Undo" aria-label="Undo">${UNDO}</button>
        <button type="button" class="dict__btn dict__ai" title="Polish with AI" aria-label="Polish with AI">${SPARK}<span>Polish</span></button>
        <button type="button" class="dict__btn dict__mic" title="Dictate" aria-label="Dictate">${MIC}</button>
      </div>`);
    warmSoon();
    const st = { undo: [] };
    wrap._st = st;
    wrap.querySelector(".dict__mic").addEventListener("click", () => toggle(wrap));
    wrap.querySelector(".dict__ai").addEventListener("click", () => polish(wrap));
    wrap.querySelector(".dict__undo").addEventListener("click", () => {
      const prev = st.undo.pop(); if (prev == null) return;
      setText(wrap, prev, true);
      wrap.querySelector(".dict__undo").hidden = !st.undo.length;
    });
  }
  function scan(root) { (root || document).querySelectorAll("textarea[data-dictate]").forEach(enhance); }
  new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.matches && n.matches("textarea[data-dictate]")) enhance(n); else if (n.querySelector) scan(n); } })
    .observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", () => scan());
  scan();

  function snapshot(wrap) { const ta = wrap.querySelector("textarea"); wrap._st.undo.push(ta.value); if (wrap._st.undo.length > 20) wrap._st.undo.shift(); wrap.querySelector(".dict__undo").hidden = false; }
  function setText(wrap, text) {
    const ta = wrap.querySelector("textarea");
    ta.value = text;
    ta.dispatchEvent(new Event("input", { bubbles: true })); // lets autosave pick it up
    ta.scrollTop = ta.scrollHeight;
  }
  const join = (a, b) => [String(a || "").trimEnd(), String(b || "").trim()].filter(Boolean).join(a && /[.!?:]$/.test(String(a).trim()) ? " " : a ? " " : "");

  // ---------- Polish with AI ----------
  async function polish(wrap) {
    const ta = wrap.querySelector("textarea"), btn = wrap.querySelector(".dict__ai");
    if (S.on && S.on.wrap === wrap) return;
    const text = ta.value.trim();
    if (!text) { toast("Say or type something first, then tap Polish"); return; }
    btn.disabled = true; wrap.classList.add("is-polish"); btn.querySelector("span").textContent = "Polishing";
    try {
      const j = await callFn("polish-text", { text, kind: ta.dataset.dictate, mode: "polish" });
      snapshot(wrap); setText(wrap, j.text);
      toast("Cleaned up. Tap undo to put it back.", "ok");
      if (log) log("ok", "dictate.polish", "Text polished", { kind: ta.dataset.dictate, model: j.model });
    } catch (e) {
      toast(/api key/i.test(e.message) ? "Polish is off right now: the AI key needs to be updated in Supabase. Your text is unchanged." : e.message, "error");
      if (log) log("error", "dictate.polish", e.message);
    }
    btn.disabled = false; wrap.classList.remove("is-polish"); btn.querySelector("span").textContent = "Polish";
  }

  // ---------- Dictation ----------
  async function toggle(wrap) {
    if (S.on) { const same = S.on.wrap === wrap; stop(); if (same) return; }
    start(wrap);
  }
  async function start(wrap) {
    const ta = wrap.querySelector("textarea"), mic = wrap.querySelector(".dict__mic");
    const s = { wrap, base: ta.value, final: "", stopped: false, queue: [], tStart: performance.now() };
    S.on = s;
    // iPad/iPhone: the audio engine must be created and started inside the tap itself, before any waiting
    const AC = window.AudioContext || window.webkitAudioContext;
    try { s.ctx = new AC(); if (s.ctx.resume) s.ctx.resume(); } catch (_) {}
    // Show it's on immediately, and fetch the speech key at the same time as the mic
    wrap.classList.add("is-rec", "is-connecting"); mic.innerHTML = STOP; mic.setAttribute("aria-label", "Stop");
    const tokP = getToken();
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (_) {
      S.on = null; wrap.classList.remove("is-rec", "is-connecting"); mic.innerHTML = MIC;
      try { s.ctx && s.ctx.close(); } catch (_) {}
      toast("Allow the microphone to dictate. On iPad: Settings, Safari, Microphone, Allow.", "error"); return;
    }
    if (s.stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
    s.stream = stream;
    snapshot(wrap);
    if (!s.ctx) s.ctx = new AC();
    if (s.ctx.state === "suspended" && s.ctx.resume) { try { await s.ctx.resume(); } catch (_) {} }
    const src = s.ctx.createMediaStreamSource(stream);
    s.analyser = s.ctx.createAnalyser(); s.analyser.fftSize = 128; src.connect(s.analyser);
    const bars = wrap.querySelectorAll(".dict__bars i"), buf = new Uint8Array(s.analyser.frequencyBinCount);
    const draw = () => { s.analyser.getByteFrequencyData(buf); bars.forEach((b, i) => { let a = 0; for (let k = 0; k < 3; k++) a += buf[i * 3 + k + 1] || 0; b.style.height = 3 + Math.min(1, (a / 3 / 255) * 1.6) * 15 + "px"; }); s.raf = requestAnimationFrame(draw); };
    draw();
    // Record from this moment. Anything said while connecting is held and sent once connected.
    s.proc = s.ctx.createScriptProcessor(2048, 1, 1);
    s.proc.onaudioprocess = (e) => {
      const f = e.inputBuffer.getChannelData(0), out = new Int16Array(f.length);
      for (let i = 0; i < f.length; i++) { const x = Math.max(-1, Math.min(1, f[i])); out[i] = x < 0 ? x * 0x8000 : x * 0x7fff; }
      if (s.ws && s.ws.readyState === 1) s.ws.send(out.buffer);
      else if (s.queue && s.queue.length < 600) s.queue.push(out.buffer);
    };
    src.connect(s.proc); s.proc.connect(s.ctx.destination);
    try {
      const tok = await tokP;
      if (s.stopped) return;
      openSocket(s, tok, src);
    } catch (e) {
      if (log) log("warn", "dictate.token", e.message);
      wrap.classList.remove("is-connecting");
      browserSpeech(s);
    }
  }
  function openSocket(s, tok, src) {
    const rate = s.ctx.sampleRate;
    const url = `wss://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&punctuate=true&interim_results=true&endpointing=200&encoding=linear16&sample_rate=${rate}&channels=1`;
    const ws = new WebSocket(url, [tok.mode === "bearer" ? "bearer" : "token", tok.access_token]);
    s.ws = ws; ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      (s.queue || []).forEach((b) => ws.send(b)); s.queue = null; // send what was said while connecting
      s.live = true; s.wrap.classList.remove("is-connecting");
      if (log) log("info", "dictate.live", "Dictation connected", { ms: Math.round(performance.now() - (s.tStart || 0)) });
    };
    ws.onmessage = (m) => {
      try {
        const d = JSON.parse(m.data);
        const t = d.channel && d.channel.alternatives && d.channel.alternatives[0] && d.channel.alternatives[0].transcript;
        if (!t && !d.is_final) return;
        if (d.is_final) { if (t) s.final = join(s.final, t); setText(s.wrap, join(s.base, s.final)); }
        else setText(s.wrap, join(s.base, join(s.final, t))); // words appear as you talk, then settle
      } catch (_) {}
    };
    ws.onerror = () => {};
    ws.onclose = () => { if (!s.live && !s.stopped) { TK.tok = null; s.wrap.classList.remove("is-connecting"); browserSpeech(s); } };
  }
  // Fallback: the browser's own recognizer, then AI adds punctuation
  function browserSpeech(s) {
    const R = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!R) { toast("Dictation isn't available right now. Try again in a minute.", "error"); stop(); return; }
    const r = new R(); s.rec = r;
    r.lang = "en-US"; r.continuous = true; r.interimResults = false;
    r.onresult = (e) => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) { s.final = join(s.final, e.results[i][0].transcript); setText(s.wrap, join(s.base, s.final)); } };
    r.onend = () => { if (!s.stopped) try { r.start(); } catch (_) {} };
    s.fallback = true; s.queue = null;
    try { r.start(); } catch (_) {}
  }
  function stop() {
    const s = S.on; if (!s) return;
    S.on = null; s.stopped = true;
    const wrap = s.wrap, mic = wrap.querySelector(".dict__mic");
    wrap.classList.remove("is-rec", "is-connecting"); wrap.classList.add("is-finish"); mic.innerHTML = MIC; mic.setAttribute("aria-label", "Dictate");
    const cleanup = () => {
      try { if (s.proc) { s.proc.disconnect(); s.proc.onaudioprocess = null; } } catch (_) {}
      try { if (s.ws && s.ws.readyState < 2) s.ws.close(); } catch (_) {}
      try { if (s.rec) { s.rec.onend = null; s.rec.stop(); } } catch (_) {}
      if (s.stream) s.stream.getTracks().forEach((t) => t.stop());
      cancelAnimationFrame(s.raf);
      try { s.ctx && s.ctx.close(); } catch (_) {}
      wrap.classList.remove("is-finish");
      wrap.querySelectorAll(".dict__bars i").forEach((b) => (b.style.height = ""));
    };
    if (s.ws && s.ws.readyState === 1) { try { s.ws.send(JSON.stringify({ type: "CloseStream" })); } catch (_) {} setTimeout(cleanup, 700); }
    else cleanup();
    if (s.fallback && s.final) {
      callFn("polish-text", { text: s.final, mode: "punctuate" }).then((j) => setText(wrap, join(s.base, j.text))).catch(() => {});
    }
    if (log) log("info", "dictate.done", "Dictation finished", { chars: s.final.length, via: s.fallback ? "browser" : "deepgram" });
  }
  window.RFDictate = { scan, stop };
  // Suggest an email: { context, notes, purpose, request_id } -> { subject, body, why }
  window.RFAI = { draft: (p) => callFn("polish-text", Object.assign({ mode: "draft" }, p)) };
})();
