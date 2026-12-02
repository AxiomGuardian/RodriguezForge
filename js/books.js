/* ============================================================
   RF Command: Receipts, Price Book, Pings
   Receipts: drop a stack of receipt photos, AI reads each one,
             you pick the job and file it. Prices update from them.
   Price Book: every price, where it came from, and when.
   Pings: Albert taps Ping Isaac in the app, it shows up here live.
   ============================================================ */
(function () {
  const { sb, log, SUPABASE_URL, SUPABASE_KEY } = window.RF || {};
  if (!sb) return;
  const $ = (id) => document.getElementById(id);
  const T = () => window.RFTeam || {};
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => (n == null || n === "" ? "" : "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const toast = (m, k) => T().toast && T().toast(m, k);
  const icon = (n) => (T().icon ? T().icon(n) : "");
  const day = (d) => (d ? new Date(String(d).length === 10 ? d + "T12:00" : d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
  const ago = (d) => { const s = (Date.now() - new Date(d)) / 1000; if (s < 60) return "just now"; if (s < 3600) return Math.floor(s / 60) + " min ago"; if (s < 86400) return Math.floor(s / 3600) + " hr ago"; return day(d); };
  async function token() { const { data: { session } } = await sb.auth.getSession(); return session ? session.access_token : ""; }
  async function fn(name, body) {
    const res = await fetch(SUPABASE_URL + "/functions/v1/" + name, { method: "POST", headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: "Bearer " + (await token()) }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || "Didn't work (" + res.status + ")");
    return j;
  }
  function sheet(id, title, wide) {
    let el = $(id);
    if (el) return el;
    const scrim = document.createElement("div"); scrim.className = "bld-sheet-scrim"; scrim.id = id + "-scrim"; scrim.hidden = true;
    el = document.createElement("div"); el.className = "bld-sheet lf" + (wide ? " lf--wide" : ""); el.id = id; el.hidden = true;
    el.setAttribute("role", "dialog"); el.setAttribute("aria-label", title);
    el.innerHTML = `<div class="sheet__head"><h2>${esc(title)}</h2><button type="button" class="pick__x" data-x aria-label="Close">×</button></div><div class="sheet__body" data-body></div>`;
    document.body.append(scrim, el);
    const close = () => { el.classList.remove("is-open"); el.hidden = true; scrim.hidden = true; };
    scrim.addEventListener("click", close);
    el.querySelector("[data-x]").addEventListener("click", close);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !el.hidden) close(); });
    el._close = close;
    return el;
  }
  function show(el) { const scrim = $(el.id + "-scrim"); scrim.hidden = false; el.hidden = false; requestAnimationFrame(() => el.classList.add("is-open")); }

  // ================= RECEIPTS =================
  const R = { rows: [], jobs: [], urls: {}, tab: "todo", busy: 0, open: new Set() };
  async function openReceipts() {
    const el = sheet("rc", "Receipts", true);
    const body = el.querySelector("[data-body]");
    if (!body.dataset.ready) {
      body.dataset.ready = "1";
      body.innerHTML = `
        <label class="rc-drop" id="rc-drop">
          <input type="file" id="rc-files" accept="image/*" multiple hidden />
          <span class="rc-drop__ic">${icon("doc")}</span>
          <b>Drop receipt photos here, or tap to pick</b>
          <span>Pick a whole stack at once. Write the client's name on a receipt before the photo and it files itself.</span>
        </label>
        <p class="muted rc-progress" id="rc-progress" hidden></p>
        <div class="rc-bar">
          <div class="seg" id="rc-tabs"><button type="button" data-t="todo" class="is-on">To file</button><button type="button" data-t="filed">Filed</button></div>
          <button type="button" class="btn btn-primary btn-sm" id="rc-all" hidden>${icon("check")}<span>File all ready</span></button>
        </div>
        <div id="rc-list" class="rc-list"></div>`;
      const drop = $("rc-drop");
      $("rc-files").addEventListener("change", (e) => { addFiles([...e.target.files]); e.target.value = ""; });
      ["dragover", "dragenter"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("is-over"); }));
      ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, () => drop.classList.remove("is-over")));
      drop.addEventListener("drop", (e) => { e.preventDefault(); addFiles([...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"))); });
      $("rc-tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-t]"); if (!b) return; R.tab = b.dataset.t; $("rc-tabs").querySelectorAll("button").forEach((x) => x.classList.toggle("is-on", x === b)); renderReceipts(); });
      $("rc-list").addEventListener("click", onReceiptClick);
      $("rc-list").addEventListener("change", (e) => { const s = e.target.closest("[data-job]"); if (s) { const r = R.rows.find((x) => x.id === s.dataset.job); if (r) r.request_id = s.value || null; } });
      $("rc-all").addEventListener("click", fileAll);
    }
    show(el);
    await loadReceipts();
    log && log("info", "receipts.open", "Receipts opened", { count: R.rows.length });
  }
  async function loadReceipts() {
    const [rc, jobs] = await Promise.all([
      sb.from("receipts").select("*").order("created_at", { ascending: false }).limit(200),
      sb.from("requests").select("id, address, status, clients(full_name)").in("status", ["new", "contacted", "walkthrough", "estimate_sent", "won"]).order("created_at", { ascending: false }).limit(200),
    ]);
    if (rc.error) { $("rc-list").innerHTML = `<p class="muted">Couldn't load receipts: ${esc(rc.error.message)}</p>`; return; }
    R.rows = rc.data || []; R.jobs = jobs.data || [];
    const paths = R.rows.map((r) => r.storage_path).filter((p) => !R.urls[p]);
    if (paths.length) {
      const { data } = await sb.storage.from("receipts").createSignedUrls(paths, 3600);
      (data || []).forEach((x) => { if (x.signedUrl) R.urls[x.path] = x.signedUrl; });
    }
    badge("rc-count", R.rows.filter((r) => r.status === "read").length);
    renderReceipts();
  }
  function jobOptions(sel) {
    return `<option value="">Pick the job</option>` + R.jobs.map((j) => `<option value="${j.id}"${j.id === sel ? " selected" : ""}>${esc((j.clients && j.clients.full_name) || "Client")}${j.address ? " · " + esc(j.address) : ""}</option>`).join("");
  }
  function renderReceipts() {
    const todo = R.tab === "todo";
    const rows = R.rows.filter((r) => (todo ? r.status !== "filed" && r.status !== "skipped" : r.status === "filed"));
    $("rc-all").hidden = !todo || !rows.some((r) => r.status === "read" && r.request_id);
    if (!rows.length) { $("rc-list").innerHTML = `<p class="muted lf-empty">${todo ? "Nothing to file. Drop receipt photos above, or scan them with the RF Field app." : "No filed receipts yet."}</p>`; return; }
    $("rc-list").innerHTML = rows.map((r) => {
      const items = Array.isArray(r.items) ? r.items : [];
      const matched = items.filter((i) => i.price_item_id).length;
      const st = { new: "Waiting", reading: "Reading", read: "Ready to file", error: "Couldn't read", filed: "Filed", skipped: "Skipped" }[r.status] || r.status;
      return `<div class="rc" data-id="${r.id}">
        <a class="rc__img" href="${esc(R.urls[r.storage_path] || "#")}" target="_blank" rel="noopener">${R.urls[r.storage_path] ? `<img src="${esc(R.urls[r.storage_path])}" alt="Receipt" loading="lazy" />` : ""}</a>
        <div class="rc__main">
          <div class="rc__top"><b>${esc(r.store || (r.status === "reading" || r.status === "new" ? "Reading..." : "Receipt"))}</b><span class="rc__st rc__st--${r.status}">${st}</span></div>
          <div class="rc__meta">${esc([day(r.purchased_on), r.store_location, r.payment].filter(Boolean).join(" · "))}</div>
          ${r.total != null ? `<div class="rc__total">${money(r.total)}${r.tax != null ? `<span> incl. ${money(r.tax)} tax</span>` : ""}</div>` : ""}
          ${r.handwritten ? `<div class="rc__hw">Written on it: "${esc(r.handwritten)}"</div>` : ""}
          ${r.error ? `<div class="rc__err">${esc(r.error)}</div>` : ""}
          ${items.length ? `<button type="button" class="link rc__toggle" data-a="items">${items.length} item${items.length === 1 ? "" : "s"}${matched ? `, ${matched} in your price book` : ""}</button>
            <div class="rc__items" ${R.open.has(r.id) ? "" : "hidden"}>${items.map((i) => `<div class="rc__item${i.price_item_id ? " is-match" : ""}"><span>${esc(i.description)}</span><span>${i.qty != null ? esc(i.qty) + " × " : ""}${money(i.unit_price)}</span><span>${money(i.total)}</span></div>`).join("")}</div>` : ""}
          ${r.status === "read" ? `<div class="rc__file">
              <select class="input" data-job="${r.id}" aria-label="Job">${jobOptions(r.request_id)}</select>
              ${r.suggested_reason ? `<span class="rc__why">${icon("spark")}${esc(r.suggested_reason)}</span>` : ""}
              <label class="rc__chk"><input type="checkbox" data-prices="${r.id}" ${matched ? "checked" : "disabled"} /> Update price book${matched ? ` (${matched})` : ""}</label>
              <div class="rc__act"><button type="button" class="btn btn-primary btn-sm" data-a="file">${icon("check")}<span>File it</span></button><button type="button" class="link" data-a="skip">Skip</button></div>
            </div>` : ""}
          ${r.status === "error" ? `<div class="rc__act"><button type="button" class="btn btn-ghost btn-sm" data-a="again">Read again</button><button type="button" class="link" data-a="skip">Skip</button></div>` : ""}
          ${r.status === "filed" ? `<div class="rc__meta">Filed ${esc(ago(r.filed_at))}${r.request_id ? ` to <a href="#" data-a="job">${esc(jobName(r.request_id))}</a>` : ""}</div>` : ""}
        </div>
      </div>`;
    }).join("");
  }
  const jobName = (id) => { const j = R.jobs.find((x) => x.id === id); return j ? (j.clients && j.clients.full_name) || "the job" : "the job"; };
  async function onReceiptClick(e) {
    const b = e.target.closest("[data-a]"); if (!b) return;
    const card = b.closest(".rc"), id = card.dataset.id, r = R.rows.find((x) => x.id === id); if (!r) return;
    const a = b.dataset.a;
    if (a === "items") { R.open.has(id) ? R.open.delete(id) : R.open.add(id); card.querySelector(".rc__items").hidden = !R.open.has(id); return; }
    if (a === "job") { e.preventDefault(); $("rc")._close(); return T().openRequest && T().openRequest(r.request_id); }
    if (a === "again") { r.status = "reading"; renderReceipts(); try { await fn("read-receipt", { receipt_id: id }); } catch (err) { toast(err.message, "error"); } return loadReceipts(); }
    if (a === "skip") { await sb.from("receipts").update({ status: "skipped" }).eq("id", id); r.status = "skipped"; return renderReceipts(); }
    if (a === "file") {
      const job = card.querySelector("[data-job]").value || null;
      const prices = card.querySelector("[data-prices]") && card.querySelector("[data-prices]").checked;
      if (!job && !confirm("File without a job? It will only update prices.")) return;
      b.disabled = true;
      const { data, error } = await sb.rpc("file_receipt", { p_receipt: id, p_request: job, p_update_prices: Boolean(prices) });
      if (error) { b.disabled = false; return toast("Couldn't file: " + error.message, "error"); }
      toast(`Filed${data.prices_updated ? `, ${data.prices_updated} price${data.prices_updated === 1 ? "" : "s"} updated` : ""}`, "ok");
      log && log("ok", "receipts.file", "Receipt filed", { total: r.total, prices: data.prices_updated }, job);
      await loadReceipts();
    }
  }
  async function fileAll() {
    const ready = R.rows.filter((r) => r.status === "read" && r.request_id);
    let n = 0, p = 0;
    for (const r of ready) {
      const chk = document.querySelector(`[data-prices="${r.id}"]`);
      const { data, error } = await sb.rpc("file_receipt", { p_receipt: r.id, p_request: r.request_id, p_update_prices: chk ? chk.checked : true });
      if (!error) { n++; p += data.prices_updated || 0; }
    }
    toast(`Filed ${n} receipt${n === 1 ? "" : "s"}${p ? `, ${p} prices updated` : ""}`, "ok");
    await loadReceipts();
  }
  // Shrink to a clean JPEG (also turns iPhone HEIC into JPEG in Safari)
  function toJpeg(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const max = 2000, s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas"); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        c.toBlob((b) => { URL.revokeObjectURL(url); resolve(b || file); }, "image/jpeg", 0.82);
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }
  async function addFiles(files) {
    if (!files.length) return;
    const me = (T().me && T().me()) || {};
    const batch = crypto.randomUUID();
    const prog = $("rc-progress");
    let done = 0, failed = 0;
    const say = () => { prog.hidden = false; prog.textContent = `Reading ${done} of ${files.length}${failed ? `, ${failed} had a problem` : ""}...`; };
    say(); R.tab = "todo";
    const queue = files.slice();
    async function worker() {
      while (queue.length) {
        const f = queue.shift();
        try {
          const blob = await toJpeg(f);
          const path = `${me.id || "team"}/${crypto.randomUUID()}.jpg`;
          const up = await sb.storage.from("receipts").upload(path, blob, { contentType: "image/jpeg" });
          if (up.error) throw up.error;
          const ins = await sb.from("receipts").insert({ storage_path: path, batch_id: batch }).select("id").single();
          if (ins.error) throw ins.error;
          loadReceipts();
          await fn("read-receipt", { receipt_id: ins.data.id });
        } catch (err) { failed++; log && log("error", "receipts.read", err.message || String(err)); }
        done++; say();
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    prog.textContent = `Done. Read ${files.length - failed} of ${files.length}.${failed ? " Retake the ones that failed, flat and in good light." : ""}`;
    log && log("ok", "receipts.batch", "Receipt batch read", { count: files.length, failed });
    await loadReceipts();
  }

  // ================= PRICE BOOK =================
  const P = { rows: [], q: "" };
  async function openPrices() {
    const el = sheet("pb", "Price Book", true);
    const body = el.querySelector("[data-body]");
    if (!body.dataset.ready) {
      body.dataset.ready = "1";
      body.innerHTML = `
        <p class="muted" style="font-size:.88rem;margin:0 0 .8rem">Every price the estimates use. Receipts you file update these on their own. Orange ones are still samples, so check those first.</p>
        <div class="pb-top"><input class="input" id="pb-q" placeholder="Search: drywall, concrete, paint..." /><button type="button" class="btn btn-ghost btn-sm" id="pb-add-t">${icon("plus")}<span>Add item</span></button></div>
        <div class="pb-add" id="pb-add" hidden>
          <input class="input" id="pb-a-name" placeholder="Item name, like 5/8 in drywall 4x8" />
          <div class="sheet__two"><input class="input" id="pb-a-unit" placeholder="Unit (ea, sheet, sqft, gal)" /><input class="input num" id="pb-a-cost" inputmode="decimal" placeholder="Price" /></div>
          <div class="sheet__two"><input class="input" id="pb-a-trade" placeholder="Trade (drywall, framing...)" /><button type="button" class="btn btn-primary btn-sm" id="pb-a-save">Save</button></div>
        </div>
        <div id="pb-list" class="pb-list"></div>`;
      $("pb-q").addEventListener("input", (e) => { P.q = e.target.value.toLowerCase(); renderPrices(); });
      $("pb-add-t").addEventListener("click", () => { $("pb-add").hidden = !$("pb-add").hidden; });
      $("pb-a-save").addEventListener("click", addPrice);
      $("pb-list").addEventListener("change", onPriceChange);
    }
    show(el);
    await loadPrices();
  }
  async function loadPrices() {
    const { data, error } = await sb.from("price_items").select("*").eq("active", true).order("trade").order("name");
    if (error) { $("pb-list").innerHTML = `<p class="muted">${esc(error.message)}</p>`; return; }
    P.rows = data || []; renderPrices();
  }
  function source(r) {
    if (r.source_kind === "receipt") return `<span class="src src--receipt">From your receipt · ${esc(r.supplier || "")} · ${esc(day(r.last_checked))}</span>`;
    if (r.source_kind === "manual") return `<span class="src src--manual">Set by you · ${esc(day(r.last_checked))}</span>`;
    if (r.source_kind === "research") return `<span class="src src--research">${r.source_url ? `<a href="${esc(r.source_url)}" target="_blank" rel="noopener">Store price</a>` : "Store price"} · ${esc(r.supplier || "")} · ${esc(day(r.last_checked))}</span>`;
    return `<span class="src src--sample">Sample, check this</span>`;
  }
  function renderPrices() {
    const rows = P.rows.filter((r) => !P.q || (r.name + " " + r.trade).toLowerCase().includes(P.q));
    let trade = "";
    $("pb-list").innerHTML = rows.map((r) => {
      const head = r.trade !== trade ? `<div class="pb-trade">${esc(r.trade)}</div>` : ""; trade = r.trade;
      return head + `<div class="pb-row${r.source_kind === "sample" ? " is-sample" : ""}" data-id="${r.id}">
        <div class="pb-row__main"><b>${esc(r.name)}</b>${source(r)}${r.price_low != null && r.price_high != null && r.price_low !== r.price_high ? `<span class="pb-range">Range ${money(r.price_low)} to ${money(r.price_high)}</span>` : ""}${r.notes ? `<span class="pb-note">${esc(r.notes)}</span>` : ""}</div>
        <label class="pb-price"><span>$</span><input class="input num" inputmode="decimal" value="${Number(r.unit_cost).toFixed(2)}" data-cost="${r.id}" aria-label="Price for ${esc(r.name)}" /><span class="pb-unit">/ ${esc(r.unit)}</span></label>
      </div>`;
    }).join("") || `<p class="muted lf-empty">Nothing matches.</p>`;
  }
  async function onPriceChange(e) {
    const inp = e.target.closest("[data-cost]"); if (!inp) return;
    const v = Number(String(inp.value).replace(/[$,]/g, ""));
    const r = P.rows.find((x) => x.id === inp.dataset.cost);
    if (!Number.isFinite(v) || v < 0) { inp.value = Number(r.unit_cost).toFixed(2); return toast("That price doesn't look right", "error"); }
    const { error } = await sb.rpc("set_price", { p_item: r.id, p_cost: v, p_store: r.supplier, p_note: null });
    if (error) return toast("Couldn't save: " + error.message, "error");
    toast(`${r.name}: ${money(v)}`, "ok");
    log && log("ok", "prices.set", "Price changed", { item: r.name, from: r.unit_cost, to: v });
    await loadPrices();
  }
  async function addPrice() {
    const name = $("pb-a-name").value.trim(), unit = $("pb-a-unit").value.trim() || "ea", cost = Number($("pb-a-cost").value), trade = $("pb-a-trade").value.trim().toLowerCase() || "general";
    if (!name || !Number.isFinite(cost)) return toast("Add a name and a price", "error");
    const { error } = await sb.from("price_items").insert({ name, unit, unit_cost: cost, trade, supplier: "Home Depot", source_kind: "manual", is_sample: false, last_checked: new Date().toISOString().slice(0, 10) });
    if (error) return toast("Couldn't add: " + error.message, "error");
    ["pb-a-name", "pb-a-unit", "pb-a-cost", "pb-a-trade"].forEach((i) => ($(i).value = ""));
    toast("Added to the price book", "ok"); await loadPrices();
  }

  // ================= PINGS =================
  const KIND = { call_me: "Call me when you can", look: "Take a look at this job", question: "Question on a job", done: "Done at the job", note: "Note" };
  const G = { rows: [] };
  async function openPings() {
    const el = sheet("pg", "Pings", false);
    const body = el.querySelector("[data-body]");
    if (!body.dataset.ready) {
      body.dataset.ready = "1";
      body.innerHTML = `<p class="muted" style="font-size:.88rem;margin:0 0 .8rem">When Albert taps Ping Isaac in the app, it shows up here, on your phone, and in your email.</p><div id="pg-list" class="pg-list"></div>`;
      $("pg-list").addEventListener("click", onPingClick);
    }
    show(el);
    await loadPings(true);
  }
  async function loadPings(markRead) {
    const me = (T().me && T().me()) || {};
    if (!me.id) return;
    const { data } = await sb.from("pings").select("*, from:team_members!pings_from_member_fkey(full_name), job:requests(id, address, clients(full_name))").eq("to_member", me.id).order("created_at", { ascending: false }).limit(40);
    G.rows = data || [];
    const unread = G.rows.filter((p) => !p.read_at);
    badge("pg-count", unread.length);
    if ($("pg-list")) {
      $("pg-list").innerHTML = G.rows.length ? G.rows.map((p) => `<div class="pg${p.read_at ? "" : " is-new"}" data-id="${p.id}">
        <div class="pg__top"><b>${esc(String((p.from && p.from.full_name) || "Team").split(" ")[0])}: ${esc(KIND[p.kind] || "Note")}</b><span>${esc(ago(p.created_at))}</span></div>
        ${p.message ? `<p>${esc(p.message)}</p>` : ""}
        ${p.job ? `<button type="button" class="link" data-a="job" data-job="${p.job.id}">${esc([(p.job.clients && p.job.clients.full_name), p.job.address].filter(Boolean).join(" · "))}</button>` : ""}
        <div class="pg__reply"><input class="input" placeholder="Reply to ${esc(String((p.from && p.from.full_name) || "").split(" ")[0])}..." data-reply="${p.id}" maxlength="500" /><button type="button" class="btn btn-ghost btn-sm" data-a="reply">${icon("send")}</button></div>
      </div>`).join("") : `<p class="muted lf-empty">No pings yet.</p>`;
    }
    if (markRead && unread.length) { await sb.from("pings").update({ read_at: new Date().toISOString() }).in("id", unread.map((p) => p.id)); badge("pg-count", 0); }
  }
  async function onPingClick(e) {
    const b = e.target.closest("[data-a]"); if (!b) return;
    const card = b.closest(".pg"), p = G.rows.find((x) => x.id === card.dataset.id); if (!p) return;
    if (b.dataset.a === "job") { $("pg")._close(); return T().openRequest && T().openRequest(b.dataset.job); }
    if (b.dataset.a === "reply") {
      const inp = card.querySelector("[data-reply]"), msg = inp.value.trim();
      if (!msg) return inp.focus();
      b.disabled = true;
      try { await fn("ping", { kind: "note", message: msg, request_id: p.request_id, to: p.from_member }); inp.value = ""; toast("Sent", "ok"); } catch (err) { toast(err.message, "error"); }
      b.disabled = false;
    }
  }

  // ================= shared =================
  function badge(id, n) { const b = $(id); if (b) { b.textContent = n; b.hidden = !n; } }
  const bind = (id, f) => { const b = $(id); if (b) b.addEventListener("click", f); };
  bind("open-receipts", openReceipts);
  bind("open-prices", openPrices);
  bind("open-pings", openPings);

  // Live: pings and receipts
  let live = false;
  async function startLive() {
    const me = (T().me && T().me()) || {};
    if (!me.id || live) return;
    live = true;
    await loadPings(false);
    sb.from("receipts").select("id", { count: "exact", head: true }).eq("status", "read").then(({ count }) => badge("rc-count", count || 0));
    sb.channel("rf-books")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "pings", filter: `to_member=eq.${me.id}` }, async (ev) => {
        const p = ev.new || {};
        const { data: who } = await sb.from("team_members").select("full_name").eq("id", p.from_member).maybeSingle();
        const title = `${String((who && who.full_name) || "Team").split(" ")[0]}: ${KIND[p.kind] || "Note"}`;
        toast(title + (p.message ? ` · ${p.message}` : ""), "ok");
        try { if ("Notification" in window && Notification.permission === "granted") { const n = new Notification(title, { body: p.message || "Open RF Command", tag: p.id }); n.onclick = () => { window.focus(); if (p.request_id && T().openRequest) T().openRequest(p.request_id); }; } } catch (_) { /* */ }
        await loadPings(false);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "receipts" }, () => {
        if ($("rc") && !$("rc").hidden) loadReceipts();
        else sb.from("receipts").select("id", { count: "exact", head: true }).eq("status", "read").then(({ count }) => badge("rc-count", count || 0));
      })
      .subscribe();
    // Ask once for desktop alerts, only after a click (browsers require it)
    const ask = () => { try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission(); } catch (_) { /* */ } document.removeEventListener("click", ask); };
    document.addEventListener("click", ask);
  }
  const wait = setInterval(() => { if (T().me && T().me()) { clearInterval(wait); startLive(); } }, 800);
  window.RFBooks = { openReceipts, openPrices, openPings };
})();
