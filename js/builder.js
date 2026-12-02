/* ============================================================
   RF Command: Estimate Builder
   Talk it through and AI builds it by phase, or walk it room by room.
   Field estimates from Albert land here for review before they go out.
   One tap builds a branded PDF estimate and invoice and emails both.
   ============================================================ */
(function () {
  const { sb, log, SUPABASE_URL, SUPABASE_KEY } = window.RF || {};
  if (!sb) return;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const num = (v) => { const n = parseFloat(String(v ?? "").replace(/[^0-9.\-]/g, "")); return Number.isFinite(n) ? n : 0; };
  const usd = (n) => "$" + r2(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const usd0 = (n) => "$" + Math.round(Number(n) || 0).toLocaleString("en-US");
  const qfmt = (n) => (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
  const toast = (m, k) => window.RFTeam && window.RFTeam.toast(m, k);
  const icon = (n) => (window.RFTeam ? window.RFTeam.icon(n) : "");
  const dateLong = (d) => d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const timeShort = (d) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

  const KIND = { material: "Material", labor: "Labor", other: "Other" };
  const MEASURE = { floor: "Floor", walls: "Walls", ceiling: "Ceiling", perimeter: "Trim", count: "Count" };
  const S = { book: null, open: false };

  // ---------- Price book, labor rates, work recipes (loaded once) ----------
  async function loadBook() {
    if (S.book) return S.book;
    const [p, l, a, d, b, jt] = await Promise.all([
      sb.from("price_items").select("id, name, trade, unit, unit_cost, supplier, is_sample").eq("active", true).order("trade").order("name"),
      sb.from("labor_rates").select("id, role, hourly_rate, is_sample").order("hourly_rate", { ascending: false }),
      sb.from("assemblies").select("*").eq("active", true).order("sort_order"),
      sb.from("app_settings").select("value").eq("key", "estimate_defaults").maybeSingle(),
      sb.from("app_settings").select("value").eq("key", "business_info").maybeSingle(),
      sb.from("job_types").select("slug, name").eq("active", true).order("sort_order"),
    ]);
    if (p.error || l.error || a.error) throw new Error((p.error || l.error || a.error).message);
    S.book = {
      prices: p.data || [], labor: l.data || [], assemblies: a.data || [], jobs: (jt && jt.data) || [],
      defaults: Object.assign({ markup_pct: 20, tax_pct: 0, deposit_pct: 30, valid_days: 30, invoice_due_days: 15, payment_terms: "" }, (d.data && d.data.value) || {}),
      biz: Object.assign({ name: "Rodriguez Forge LLC", city: "Eloy, Arizona", phone: "", email: "team@rodriguezforge.com", website: "rodriguezforge.com", license: "" }, (b.data && b.data.value) || {}),
    };
    return S.book;
  }
  const priceByName = (n) => S.book.prices.find((p) => p.name === n);
  const rateOf = (role) => { const x = S.book.labor.find((l) => l.role === role); return x ? Number(x.hourly_rate) : 0; };

  // ---------- Measurements ----------
  function measures(rm) {
    const L = num(rm.l), W = num(rm.w), H = num(rm.h) || 8, d = num(rm.doors), w = num(rm.windows);
    const floor = num(rm.floor_override) || L * W;
    const per = L && W ? 2 * (L + W) : floor ? 4 * Math.sqrt(floor) : 0;
    return {
      floor, ceiling: floor,
      walls: Math.max(0, per * H - d * 21 - w * 15),
      perimeter: Math.max(0, per - d * 3),
      doors: d, windows: w, outlets: num(rm.outlets),
    };
  }
  function measureFor(asm, rm) {
    const m = measures(rm);
    if (asm.measure !== "count") return m[asm.measure] || 0;
    if (asm.slug.includes("door")) return m.doors || 1;
    if (asm.slug.includes("outlet")) return m.outlets || 1;
    return 1;
  }
  // Lines a recipe produces for a room
  function recipeLines(asm, rm) {
    const m = measureFor(asm, rm);
    const q = m * (1 + Number(asm.waste_pct || 0) / 100);
    const out = [];
    (asm.materials || []).forEach((mt, i) => {
      const p = priceByName(mt.item);
      let qty = q * Number(mt.per_unit || 0);
      qty = qty > 0 ? Math.ceil(qty - 1e-9) : 0;
      out.push({ key: asm.slug + ":m" + i, kind: "material", description: p ? p.name : mt.item, qty, unit: p ? p.unit : "ea", cost: p ? Number(p.unit_cost) : 0, price_item_id: p ? p.id : null, trade: asm.trade });
    });
    const hrs = Math.max(m > 0 ? 0.25 : 0, Math.ceil(m * Number(asm.labor_hours_per_unit) * 4 - 1e-9) / 4);
    out.push({ key: asm.slug + ":l", kind: "labor", description: asm.name + " labor", qty: hrs, unit: "hr", cost: rateOf(asm.labor_role), labor_role: asm.labor_role, trade: asm.trade });
    return out;
  }

  // ---------- Totals ----------
  function lineCost(it) { return r2(num(it.qty) * num(it.cost)); }
  function totals() {
    const e = S.est, m = 1 + num(e.markup_pct) / 100;
    let mat = 0, lab = 0, oth = 0, sell = 0;
    S.items.forEach((it) => {
      const c = lineCost(it);
      if (it.kind === "labor") lab += c; else if (it.kind === "other") oth += c; else mat += c;
      sell += r2(c * m);
    });
    const cost = r2(mat + lab + oth);
    const subtotal = r2(sell + num(e.permit_cost) + num(e.travel_cost) - num(e.discount));
    const tax = r2(subtotal * num(e.tax_pct) / 100);
    const total = r2(subtotal + tax);
    const deposit = r2(total * num(e.deposit_pct) / 100);
    const profit = r2(total - tax - cost - num(e.permit_cost) - num(e.travel_cost));
    return { mat: r2(mat), lab: r2(lab), oth: r2(oth), cost, sell: r2(sell), subtotal, tax, total, deposit, profit, m };
  }
  const sellPrice = (it) => r2(lineCost(it) * (1 + num(S.est.markup_pct) / 100));

  // ============================================================
  // Open / close
  // ============================================================
  async function open({ request, estimateId, me, onChange }) {
    S.req = request; S.me = me; S.onChange = onChange; S.pendingInv = null;
    mountShell();
    document.body.classList.add("bld-open");
    $("bld").hidden = false; requestAnimationFrame(() => $("bld").classList.add("is-open"));
    $("bld-main").innerHTML = `<div class="bld-card"><span class="skel"></span><span class="skel" style="width:40%;margin-top:.6rem"></span></div>`;
    try {
      await loadBook();
      let est = null, items = [];
      const q = sb.from("estimates").select("*").eq("request_id", request.id);
      const { data } = estimateId ? await q.eq("id", estimateId).maybeSingle() : { data: null };
      est = data;
      if (est) {
        const { data: its, error } = await sb.from("estimate_items").select("*").eq("estimate_id", est.id).order("sort_order");
        if (error) throw new Error(error.message);
        items = (its || []).map((x) => ({
          id: x.id, kind: x.kind || "material", room: x.room || null, description: x.description, unit: x.unit,
          qty: x.kind === "labor" ? Number(x.labor_hours) : Number(x.quantity), cost: x.kind === "labor" ? Number(x.labor_rate) : Number(x.material_unit_cost),
          labor_role: x.labor_role, price_item_id: x.price_item_id, trade: x.trade, sort: x.sort_order,
          assembly: x.assembly ? x.assembly.split("|")[0] : null, key: x.assembly ? x.assembly.split("|")[1] || null : null,
        }));
      }
      const d = S.book.defaults;
      S.saved = Boolean(est);
      S.est = est ? { ...est, rooms: Array.isArray(est.rooms) ? est.rooms : [] } : {
        id: uid(), number: null, status: "draft", request_id: request.id,
        title: [request.job_name, request.town_name ? "in " + request.town_name : ""].filter(Boolean).join(" ") || "Project estimate",
        scope_summary: "", notes: "",
        rooms: [{ id: uid(), name: "Room 1", l: "", w: "", h: "8", doors: "", windows: "", outlets: "", work: [], manual: [] }],
        markup_pct: d.markup_pct, tax_pct: d.tax_pct, deposit_pct: d.deposit_pct, valid_days: d.valid_days, discount: 0, permit_cost: 0, travel_cost: 0,
      };
      S.est.rooms.forEach((rm) => { rm.work = rm.work || []; rm.manual = rm.manual || []; });
      S.items = items;
      S.reviewBy = null;
      if (est && est.submitted_by) { const { data: tm } = await sb.from("team_members").select("full_name").eq("id", est.submitted_by).maybeSingle(); S.reviewBy = tm ? String(tm.full_name || "").split(" ")[0] : null; }
      render();
      log("info", "builder.open", est ? "Estimate opened" : "New estimate started", { number: S.est.number }, request.id);
    } catch (err) {
      $("bld-main").innerHTML = `<div class="bld-card"><p>Couldn't load the Estimate Builder: ${esc(err.message)}</p></div>`;
      log("error", "builder.load", err.message, null, request.id);
    }
  }
  async function close() {
    if (S.dirty) await saveNow();
    $("bld").classList.remove("is-open");
    document.body.classList.remove("bld-open");
    setTimeout(() => { $("bld").hidden = true; }, 220);
    closePick(); closeSheet();
    if (S.onChange) S.onChange();
  }

  // ============================================================
  // Rendering
  // ============================================================
  function mountShell() {
    if ($("bld")) return;
    const el = document.createElement("div");
    el.className = "bld"; el.id = "bld"; el.hidden = true;
    el.setAttribute("role", "dialog"); el.setAttribute("aria-label", "Estimate Builder");
    el.innerHTML = `
      <header class="bld__top">
        <button type="button" class="back" id="bld-close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>Done</button>
        <div class="bld__title" id="bld-title"></div>
        <span class="bld__save" id="bld-save"></span>
        <button type="button" class="btn btn-ghost btn-sm" data-act="save-draft" id="bld-draft">${icon("check")}<span>Save draft</span></button>
        <button type="button" class="btn btn-ghost btn-sm" id="bld-preview">${icon("doc")}<span>Preview</span></button>
        <button type="button" class="btn btn-primary btn-sm" id="bld-send">${icon("send")}<span>Send</span></button>
      </header>
      <div class="bld__body">
        <section class="bld__main" id="bld-main"></section>
        <aside class="bld__side" id="bld-side"></aside>
      </div>
      <div class="bld-pick" id="bld-pick" hidden></div>
      <div class="bld-sheet-scrim" id="bld-sheet-scrim" hidden></div>
      <div class="bld-sheet" id="bld-sheet" hidden></div>`;
    document.body.appendChild(el);
    $("bld-close").addEventListener("click", close);
    $("bld-preview").addEventListener("click", preview);
    $("bld-send").addEventListener("click", openSend);
    $("bld-sheet-scrim").addEventListener("click", closeSheet);
    el.addEventListener("input", onInput);
    el.addEventListener("change", onInput);
    el.addEventListener("click", onClick);
    el.addEventListener("focusin", (e) => { if (e.target.matches("input.num, input[inputmode=decimal]")) setTimeout(() => e.target.select && e.target.select(), 0); });
    document.addEventListener("keydown", (e) => {
      if (!document.body.classList.contains("bld-open")) return;
      if (e.key === "Escape") { e.preventDefault(); if (!$("bld-pick").hidden) return closePick(); if (!$("bld-sheet").hidden) return closeSheet(); close(); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); saveNow(); }
    });
  }

  function render() {
    const r = S.req, e = S.est;
    $("bld-title").innerHTML = `<span class="eyebrow">${esc(e.number || "New estimate")} · ${esc({ draft: "Draft", review: "Waiting on your review", sent: "Sent", accepted: "Accepted", declined: "Declined", confirmed: "Approved" }[e.status] || e.status)}</span>
      <h1>${esc(r.full_name || "Client")}</h1>`;
    const sent = e.status === "sent";
    const phases = e.rooms.some((rm) => rm.kind === "phase");
    $("bld-main").innerHTML = `
      ${sent ? `<div class="bld-note">This estimate was already sent. Changes save to it. Tap Send again to share the update.</div>` : ""}
      ${reviewHTML()}
      <div class="bld-card talk">
        <button type="button" class="talk__btn" data-act="talk"><span class="talk__mic">${MIC}</span><span><b>${e.transcript ? "Talk it through again" : "Talk it through"}</b><i>Say the job like you'd explain it to Albert. AI builds the phases, lines, notes and price.</i></span></button>
        ${e.transcript ? `<details class="talk__said"><summary>What was said</summary><p>${esc(e.transcript)}</p></details>` : ""}
      </div>
      <div class="bld-card">
        <span class="label">Scope</span>
        <div class="ttl">
          <input class="input bld-title-in" data-f="title" id="bld-ttl" value="${esc(e.title || "")}" placeholder="Pick a type or type your own" maxlength="160" aria-label="Estimate title" autocomplete="off" />
          <button type="button" class="ttl__btn" data-act="ttl" aria-label="Choose project type"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></button>
          <div class="ttl__menu" id="ttl-menu" hidden></div>
        </div>
        <textarea class="input" data-f="scope_summary" data-dictate="scope" rows="4" placeholder="What's included. Example: Remove carpet in 3 bedrooms, install LVP, new baseboard, paint walls and ceilings." aria-label="Scope summary">${esc(e.scope_summary || "")}</textarea>
      </div>
      <div id="bld-rooms">${e.rooms.map(groupHTML).join("")}</div>
      <button type="button" class="bld-add-room" data-act="add-room">${icon("plus")}${phases ? "Add phase" : "Add room or area"}</button>
      <div class="bld-card" data-room-wrap="">
        <div class="room__head"><span class="label">Whole job</span><span class="muted room__hint">Dumpster, permits, fixtures, anything not tied to one room</span></div>
        <div class="lines" data-lines="">${linesHTML(null)}</div>
        <button type="button" class="bld-add-line" data-act="add-line" data-room="">${icon("plus")}Add item</button>
      </div>
      <div class="bld-card">
        <span class="label">Notes on the estimate</span>
        <textarea class="input" data-f="notes" data-dictate="notes" rows="4" placeholder="Exclusions, schedule, what the client provides. Example: Client picks tile. Price assumes no subfloor repair." aria-label="Notes">${esc(e.notes || "")}</textarea>
      </div>`;
    renderSide();
    paintSave();
  }

  const MIC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/></svg>';
  const groupHTML = (rm) => (rm.kind === "phase" ? phaseHTML(rm) : roomHTML(rm));
  function phaseSums(id) {
    const m = 1 + num(S.est.markup_pct) / 100;
    let mat = 0, lab = 0;
    S.items.filter((it) => it.room === id).forEach((it) => { const c = lineCost(it) * m; if (it.kind === "labor") lab += c; else mat += c; });
    return { mat, lab };
  }
  function phaseSumHTML(id) {
    const t = phaseSums(id), all = t.mat + t.lab || 1;
    return `<span class="phase__bar"><i style="width:${(t.mat / all) * 100}%"></i><b style="width:${(t.lab / all) * 100}%"></b></span>
      <span class="phase__nums"><span><i class="dot dot--m"></i>Materials <b>${usd0(t.mat)}</b></span><span><i class="dot dot--l"></i>Labor <b>${usd0(t.lab)}</b></span><span>Total <b>${usd0(t.mat + t.lab)}</b></span></span>`;
  }
  function phaseHTML(rm) {
    return `<div class="bld-card room phase" data-room-wrap="${rm.id}">
      <div class="room__head">
        <input class="input room__name" data-rf="name" value="${esc(rm.name)}" aria-label="Phase name" maxlength="60" />
        <button type="button" class="room__x" data-act="del-room" data-room="${rm.id}" aria-label="Remove phase">×</button>
      </div>
      <div class="phase__sum" data-psum="${rm.id}">${phaseSumHTML(rm.id)}</div>
      <div class="lines" data-lines="${rm.id}">${linesHTML(rm.id)}</div>
      <button type="button" class="bld-add-line" data-act="add-line" data-room="${rm.id}">${icon("plus")}Add item</button>
    </div>`;
  }
  function paintPhaseSums() { document.querySelectorAll("[data-psum]").forEach((el) => { el.innerHTML = phaseSumHTML(el.dataset.psum); }); }
  function reviewHTML() {
    const e = S.est; if (e.status !== "review" && !(e.source === "field" && e.status === "draft")) return "";
    const x = (e.measurements && !Array.isArray(e.measurements)) ? e.measurements : {};
    const who = S.reviewBy || "Albert";
    const when = e.submitted_at ? new Date(e.submitted_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
    const qs = (x.questions || []).filter(Boolean), ck = (x.ai_prices || []).filter(Boolean);
    return `<div class="bld-card review">
      <div class="review__top"><span class="review__ic">${icon("check")}</span><div>
        <b>${e.status === "review" ? `${esc(who)} sent this from the field${when ? " · " + esc(when) : ""}` : "Built in the field, not sent to you yet"}</b>
        <span>${e.ballpark_low ? `Ballpark shown on site: ${usd0(e.ballpark_low)} to ${usd0(e.ballpark_high)}. ` : ""}Check it, change anything, then Send it to the client.</span></div>
        ${e.status === "review" ? `<button type="button" class="btn btn-ghost btn-sm" data-act="approve">${icon("check")}<span>Looks good</span></button>` : ""}
      </div>
      ${e.review_note ? `<p class="review__note">"${esc(e.review_note)}"</p>` : ""}
      ${ck.length ? `<p class="review__list"><b>AI guessed these prices, check them:</b> ${ck.map(esc).join(", ")}</p>` : ""}
      ${qs.length ? `<p class="review__list"><b>Confirm with the client:</b> ${qs.map(esc).join(" · ")}</p>` : ""}
    </div>`;
  }

  function roomHTML(rm) {
    const m = measures(rm);
    const f = (k, label, ph) => `<label class="dim"><span>${label}</span><input class="input num" inputmode="decimal" data-rf="${k}" value="${esc(rm[k] ?? "")}" placeholder="${ph}" /></label>`;
    return `<div class="bld-card room" data-room-wrap="${rm.id}">
      <div class="room__head">
        <input class="input room__name" data-rf="name" value="${esc(rm.name)}" aria-label="Room name" maxlength="60" />
        <button type="button" class="room__x" data-act="del-room" data-room="${rm.id}" aria-label="Remove room">×</button>
      </div>
      <div class="room__dims">${f("l", "Length ft", "")}${f("w", "Width ft", "")}${f("h", "Height ft", "8")}${f("doors", "Doors", "0")}${f("windows", "Windows", "0")}${f("outlets", "Outlets", "0")}</div>
      <div class="room__calc" data-calc="${rm.id}">${calcHTML(m)}</div>
      <div class="room__work">${S.book.assemblies.map((a) => `<button type="button" class="chip${rm.work.includes(a.slug) ? " is-on" : ""}" data-act="work" data-slug="${a.slug}" data-room="${rm.id}">${rm.work.includes(a.slug) ? "✓ " : "+ "}${esc(a.name)}</button>`).join("")}</div>
      <div class="lines" data-lines="${rm.id}">${linesHTML(rm.id)}</div>
      <button type="button" class="bld-add-line" data-act="add-line" data-room="${rm.id}">${icon("plus")}Add item</button>
    </div>`;
  }
  function calcHTML(m) {
    const b = (k, v, u) => `<span><b>${qfmt(v)}</b> ${u}<i>${k}</i></span>`;
    return b("Floor", m.floor, "sq ft") + b("Walls", m.walls, "sq ft") + b("Ceiling", m.ceiling, "sq ft") + b("Trim", m.perimeter, "lf");
  }
  function linesHTML(roomId) {
    const list = S.items.filter((it) => (it.room || null) === roomId);
    if (!list.length) return `<p class="lines__empty">${roomId ? "Tap the work above, or add an item from the price book." : "Nothing here yet."}</p>`;
    return `<div class="line line--head"><span></span><span>Item</span><span>Qty</span><span>Unit</span><span>Cost</span><span>Total</span><span></span></div>` + list.map(lineHTML).join("");
  }
  function lineHTML(it) {
    const lab = it.kind === "labor";
    return `<div class="line" data-id="${it.id}">
      <span class="tag tag--${it.kind}" title="${KIND[it.kind]}">${lab ? "L" : it.kind === "other" ? "O" : "M"}</span>
      <input class="input line__desc" data-lf="description" value="${esc(it.description)}" aria-label="Item" />
      <label class="line__q"><span>${lab ? "Hours" : "Qty"}</span><input class="input num" inputmode="decimal" data-lf="qty" value="${esc(qfmt(num(it.qty)))}" aria-label="${lab ? "Hours" : "Quantity"}" /></label>
      <label class="line__u"><span>Unit</span><input class="input" data-lf="unit" value="${esc(it.unit)}" aria-label="Unit" ${lab ? "readonly" : ""} /></label>
      <label class="line__c"><span>${lab ? "Rate" : "Each"}</span><input class="input num" inputmode="decimal" data-lf="cost" value="${esc(r2(it.cost).toFixed(2))}" aria-label="${lab ? "Hourly rate" : "Unit cost"}" /></label>
      <span class="line__t" data-t="${it.id}">${usd(lineCost(it))}</span>
      <button type="button" class="line__x" data-act="del-line" data-id="${it.id}" aria-label="Remove">×</button>
    </div>`;
  }
  function renderSide() {
    const t = totals(), e = S.est;
    const pf = (k, label, suffix) => `<label class="tot__in"><span>${label}</span><span class="tot__field">${suffix === "$" ? "<i>$</i>" : ""}<input class="input num" inputmode="decimal" data-f="${k}" value="${esc(num(e[k]))}" />${suffix === "%" ? "<i>%</i>" : ""}</span></label>`;
    const sample = S.items.some((it) => { const p = it.price_item_id && S.book.prices.find((x) => x.id === it.price_item_id); return p && p.is_sample; });
    $("bld-side").innerHTML = `<div class="bld-card tot">
      <span class="label">Totals</span>
      <div class="tot__row"><span>Materials</span><b data-k="mat">${usd(t.mat)}</b></div>
      <div class="tot__row"><span>Labor</span><b data-k="lab">${usd(t.lab)}</b></div>
      ${t.oth ? `<div class="tot__row"><span>Other</span><b data-k="oth">${usd(t.oth)}</b></div>` : ""}
      <div class="tot__row is-sub"><span>Your cost</span><b data-k="cost">${usd(t.cost)}</b></div>
      ${pf("markup_pct", "Markup", "%")}
      ${pf("permit_cost", "Permit and fees", "$")}
      ${pf("travel_cost", "Travel and disposal", "$")}
      ${pf("discount", "Discount", "$")}
      ${pf("tax_pct", "Tax", "%")}
      <div class="tot__grand"><span>Client total</span><b data-k="total">${usd(t.total)}</b></div>
      <div class="tot__row"><span>Gross profit</span><b data-k="profit" class="${t.profit < 0 ? "is-neg" : "is-pos"}">${usd(t.profit)}</b></div>
      ${pf("deposit_pct", "Deposit to start", "%")}
      <div class="tot__row"><span>Deposit amount</span><b data-k="deposit">${usd(t.deposit)}</b></div>
      ${pf("valid_days", "Valid for (days)", "")}
      ${sample ? `<p class="tot__warn">Some prices are samples. Check them against your supplier before sending.</p>` : ""}
      <p class="tot__hint">The client sees line prices with markup included. Your cost and profit stay private.</p>
    </div>`;
  }
  function refreshNumbers() {
    const t = totals();
    Object.entries({ mat: t.mat, lab: t.lab, oth: t.oth, cost: t.cost, total: t.total, profit: t.profit, deposit: t.deposit }).forEach(([k, v]) => {
      const el = document.querySelector(`#bld-side [data-k="${k}"]`); if (el) el.textContent = usd(v);
    });
    const p = document.querySelector('#bld-side [data-k="profit"]'); if (p) p.className = t.profit < 0 ? "is-neg" : "is-pos";
    paintPhaseSums();
  }
  function rerenderLines(roomId) {
    const box = document.querySelector(`[data-lines="${roomId || ""}"]`);
    if (box) box.innerHTML = linesHTML(roomId);
  }
  function rerenderRoom(roomId) {
    const rm = S.est.rooms.find((x) => x.id === roomId);
    const el = document.querySelector(`[data-room-wrap="${roomId}"]`);
    if (rm && el) { const tmp = document.createElement("div"); tmp.innerHTML = groupHTML(rm); el.replaceWith(tmp.firstElementChild); }
  }

  // ============================================================
  // Editing
  // ============================================================
  function onInput(e) {
    const t = e.target;
    if (t.closest("#bld-sheet") || t.closest("#bld-pick")) return;
    if (t.dataset.f) {
      S.est[t.dataset.f] = t.classList.contains("num") ? num(t.value) : t.value;
      if (t.classList.contains("num")) refreshNumbers();
      return dirty();
    }
    const wrap = t.closest("[data-room-wrap]");
    if (t.dataset.rf && wrap) {
      const rm = S.est.rooms.find((x) => x.id === wrap.dataset.roomWrap); if (!rm) return;
      rm[t.dataset.rf] = t.value;
      if (t.dataset.rf !== "name") {
        $$calc(rm);
        if (e.type === "change" || e.type === "input") resyncRecipes(rm);
      }
      return dirty();
    }
    const line = t.closest(".line[data-id]");
    if (t.dataset.lf && line) {
      const it = S.items.find((x) => x.id === line.dataset.id); if (!it) return;
      const k = t.dataset.lf;
      it[k] = k === "qty" || k === "cost" ? num(t.value) : t.value;
      if (k === "qty" || k === "cost") {
        const rm = it.room && S.est.rooms.find((x) => x.id === it.room);
        if (rm && it.assembly && !rm.manual.includes(it.id)) rm.manual.push(it.id); // stop auto-updating this line
        const tt = document.querySelector(`[data-t="${it.id}"]`); if (tt) tt.textContent = usd(lineCost(it));
        refreshNumbers();
      }
      dirty();
    }
  }
  function $$calc(rm) { const c = document.querySelector(`[data-calc="${rm.id}"]`); if (c) c.innerHTML = calcHTML(measures(rm)); }

  // When measurements change, recipe lines follow (unless you typed over them)
  function resyncRecipes(rm) {
    let changed = false;
    rm.work.forEach((slug) => {
      const asm = S.book.assemblies.find((a) => a.slug === slug); if (!asm) return;
      recipeLines(asm, rm).forEach((nl) => {
        const it = S.items.find((x) => x.room === rm.id && x.assembly === slug && x.key === nl.key);
        if (!it || rm.manual.includes(it.id)) return;
        if (num(it.qty) !== nl.qty) {
          it.qty = nl.qty; changed = true;
          const row = document.querySelector(`.line[data-id="${it.id}"]`);
          if (row) {
            const q = row.querySelector('[data-lf="qty"]'); if (q && document.activeElement !== q) q.value = qfmt(nl.qty);
            const tt = row.querySelector(`[data-t]`); if (tt) tt.textContent = usd(lineCost(it));
          }
        }
      });
    });
    if (changed) refreshNumbers();
  }

  function onClick(e) {
    const b = e.target.closest("[data-act]"); if (!b || b.closest("#bld-sheet") || b.closest("#bld-pick")) return;
    const act = b.dataset.act;
    if (act === "ttl") return toggleTitleMenu();
    if (act === "ttl-pick") {
      const i = $("bld-ttl"); i.value = b.dataset.v; S.est.title = b.dataset.v; $("ttl-menu").hidden = true; dirty();
      i.focus(); i.setSelectionRange(i.value.length, i.value.length); return;
    }
    if (act === "save-draft") { S.dirty = true; return saveNow().then((ok) => ok !== false && toast(`Draft saved as ${S.est.number}. Find it on the request any time.`, "ok")); }
    if (act === "talk") return openTalk();
    if (act === "approve") return approve(b);
    if (act === "add-room") {
      const ph = S.est.rooms.some((x) => x.kind === "phase");
      const rm = ph ? { id: uid(), name: "New phase", kind: "phase", work: [], manual: [] } : { id: uid(), name: "Room " + (S.est.rooms.length + 1), l: "", w: "", h: "8", doors: "", windows: "", outlets: "", work: [], manual: [] };
      S.est.rooms.push(rm);
      const tmp = document.createElement("div"); tmp.innerHTML = groupHTML(rm);
      $("bld-rooms").appendChild(tmp.firstElementChild);
      const n = document.querySelector(`[data-room-wrap="${rm.id}"] .room__name`); n.focus(); n.select();
      n.closest(".room").scrollIntoView({ behavior: "smooth", block: "center" });
      return dirty();
    }
    if (act === "del-room") {
      const id = b.dataset.room;
      if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Remove?"; b.classList.add("is-sure"); setTimeout(() => { if (b.isConnected) { b.dataset.sure = ""; b.textContent = "×"; b.classList.remove("is-sure"); } }, 2500); return; }
      S.est.rooms = S.est.rooms.filter((x) => x.id !== id);
      S.items = S.items.filter((x) => x.room !== id);
      document.querySelector(`[data-room-wrap="${id}"]`).remove();
      refreshNumbers(); return dirty();
    }
    if (act === "work") {
      const rm = S.est.rooms.find((x) => x.id === b.dataset.room), slug = b.dataset.slug;
      const asm = S.book.assemblies.find((a) => a.slug === slug); if (!rm || !asm) return;
      if (rm.work.includes(slug)) {
        rm.work = rm.work.filter((s) => s !== slug);
        S.items = S.items.filter((x) => !(x.room === rm.id && x.assembly === slug));
      } else {
        if (asm.measure !== "count" && !measureFor(asm, rm)) toast(`Add the room's length and width so ${asm.name.toLowerCase()} can be measured`);
        rm.work.push(slug);
        recipeLines(asm, rm).forEach((nl, i) => S.items.push({ id: uid(), room: rm.id, assembly: slug, sort: (asm.sort_order || 50) * 10 + i, ...nl }));
      }
      rerenderRoom(rm.id); refreshNumbers(); renderSideSampleCheck();
      return dirty();
    }
    if (act === "del-line") {
      S.items = S.items.filter((x) => x.id !== b.dataset.id);
      const row = b.closest(".line"), roomId = row.closest("[data-lines]").dataset.lines || null;
      rerenderLines(roomId); refreshNumbers(); return dirty();
    }
    if (act === "add-line") return openPick(b.dataset.room || null, b);
  }
  function renderSideSampleCheck() { renderSide(); }

  // Project type menu (pick one, or type your own)
  function toggleTitleMenu() {
    const m = $("ttl-menu");
    if (!m.hidden) { m.hidden = true; return; }
    const town = S.req.town_name ? " in " + S.req.town_name : "";
    const types = (S.book.jobs && S.book.jobs.length ? S.book.jobs.map((j) => j.name) : ["New Construction", "Remodel", "Addition", "Repairs & Upgrades"]);
    const opts = [];
    types.forEach((t) => { opts.push(t); if (town) opts.push(t + town); });
    m.innerHTML = opts.map((o) => `<button type="button" data-act="ttl-pick" data-v="${esc(o)}">${esc(o)}</button>`).join("") + `<p>Or type your own, like "Kitchen remodel".</p>`;
    m.hidden = false;
  }
  document.addEventListener("click", (e) => { const m = $("ttl-menu"); if (m && !m.hidden && !e.target.closest(".ttl")) m.hidden = true; });

  // ---------- Talk it through: AI builds the estimate ----------
  function openTalk() {
    const e = S.est, sh = $("bld-sheet");
    const has = S.items.length > 0;
    const JT = [["", "Let AI decide"], ["repair", "Repair"], ["remodel", "Remodel"], ["addition", "Addition"], ["new_construction", "New build"]];
    const cur = S.req.job_type || "";
    sh.innerHTML = `<div class="sheet__head"><h2>Talk it through</h2><button type="button" class="pick__x" data-close aria-label="Close">×</button></div>
      <div class="sheet__body">
        <p class="muted" style="font-size:.9rem">Tap the mic and say the job. Size, what's included, what's not, what the client wants. AI builds the phases with materials and labor, the notes and the price.</p>
        <span class="field-label">The job</span>
        <textarea class="input" id="t-text" data-dictate="scope" rows="7" placeholder="Example: 800 square foot addition on the back, slab, one bedroom and a full bath, roof matches the house, they want nice tile. They already have a mini split.">${esc(e.transcript || "")}</textarea>
        <span class="field-label">Type of job</span>
        <div class="seg seg--wrap" id="t-type">${JT.map(([k, l]) => `<button type="button" data-k="${k}" class="${k === cur ? "is-on" : ""}">${l}</button>`).join("")}</div>
        <div class="sheet__two" style="margin-top:.2rem"><label><span class="field-label">Size (sq ft, if you know it)</span><input class="input num" inputmode="numeric" id="t-size" value="${esc(S.req.size_value || "")}" placeholder="800" /></label><span></span></div>
        ${has ? `<p class="bld-note" style="margin-top:1rem">This replaces the lines on this estimate with a fresh build.</p>` : ""}
        <p class="login__msg is-error" id="t-err" hidden></p>
      </div>
      <div class="sheet__foot"><button type="button" class="link" data-close>Cancel</button><button type="button" class="btn btn-primary" id="t-go">${icon("spark")}<span>Build it</span></button></div>`;
    if (!sh.querySelector("#t-type .is-on")) sh.querySelector("#t-type button").classList.add("is-on");
    $("bld-sheet-scrim").hidden = false; sh.hidden = false; requestAnimationFrame(() => sh.classList.add("is-open"));
    sh.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeSheet));
    sh.querySelector("#t-type").addEventListener("click", (ev) => { const b = ev.target.closest("[data-k]"); if (!b) return; sh.querySelectorAll("#t-type button").forEach((x) => x.classList.toggle("is-on", x === b)); });
    $("t-go").addEventListener("click", buildFromTalk);
    setTimeout(() => $("t-text").focus(), 60);
  }
  async function buildFromTalk() {
    const btn = $("t-go"), err = $("t-err");
    const transcript = $("t-text").value.trim();
    const fail = (m) => { err.textContent = m; err.hidden = false; btn.disabled = false; btn.lastChild.textContent = "Build it"; };
    err.hidden = true;
    if (transcript.length < 8) return fail("Say or type the job first.");
    btn.disabled = true; btn.lastChild.textContent = "Building";
    try {
      if (S.dirty) await saveNow();
      const { data: { session } } = await sb.auth.getSession();
      const reuse = S.saved && ["draft", "review", "confirmed"].includes(S.est.status);
      const res = await fetch(SUPABASE_URL + "/functions/v1/field-estimate", {
        method: "POST", headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: "Bearer " + (session ? session.access_token : "") },
        body: JSON.stringify({ action: "build", request_id: S.req.id, estimate_id: reuse ? S.est.id : null, transcript, job_type: (document.querySelector("#t-type .is-on") || {}).dataset?.k || null, size_sqft: num($("t-size").value) || null }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Couldn't build (" + res.status + ")");
      closeSheet();
      log("ok", "builder.talk", "Estimate built from talk", { number: j.number, total: j.total, mode: j.mode }, S.req.id);
      toast(`Built ${j.number}: ${usd0(j.total)}. Check it over.`, "ok");
      S.dirty = false;
      await open({ request: S.req, estimateId: j.estimate_id, me: S.me, onChange: S.onChange });
    } catch (e2) { log("error", "builder.talk", e2.message, null, S.req.id); fail(e2.message); }
  }
  async function approve(b) {
    b.disabled = true;
    await saveNow();
    const { error } = await sb.rpc("review_estimate", { p_estimate: S.est.id, p_action: "approve", p_note: null });
    if (error) { b.disabled = false; return toast("Couldn't approve: " + error.message, "error"); }
    S.est.status = "confirmed"; render();
    toast("Approved. Tap Send when you're ready to email it.", "ok");
    log("ok", "builder.approve", "Field estimate approved", { number: S.est.number }, S.req.id);
    if (S.onChange) S.onChange();
  }

  // ---------- Price book picker ----------
  function openPick(roomId, anchor) {
    const pk = $("bld-pick");
    S.pickRoom = roomId;
    pk.innerHTML = `<div class="pick__head"><input class="input" id="pick-q" placeholder="Search materials or labor" autocomplete="off" /><button type="button" class="pick__x" id="pick-x" aria-label="Close">×</button></div>
      <div class="pick__list" id="pick-list"></div>`;
    pk.hidden = false;
    const fill = () => {
      const q = $("pick-q").value.trim().toLowerCase();
      const words = q.split(/\s+/).filter(Boolean);
      const hit = (s) => words.every((w) => s.toLowerCase().includes(w));
      const mats = S.book.prices.filter((p) => !q || hit(p.name + " " + p.trade)).slice(0, 40);
      const labs = S.book.labor.filter((l) => !q || hit(l.role + " labor")).slice(0, 10);
      $("pick-list").innerHTML =
        `<button type="button" class="pick__row is-custom" data-custom="material"><b>${q ? `Add "${esc($("pick-q").value.trim())}"` : "Custom material or item"}</b><span>Type your own price</span></button>
         <button type="button" class="pick__row is-custom" data-custom="labor"><b>${q ? `"${esc($("pick-q").value.trim())}" as labor` : "Custom labor"}</b><span>Hours times a rate</span></button>` +
        (labs.length ? `<div class="pick__grp">Labor</div>` + labs.map((l) => `<button type="button" class="pick__row" data-lab="${l.id}"><b>${esc(l.role)}</b><span>${usd(l.hourly_rate)}/hr${l.is_sample ? " · sample" : ""}</span></button>`).join("") : "") +
        (mats.length ? `<div class="pick__grp">Price book</div>` + mats.map((p) => `<button type="button" class="pick__row" data-price="${p.id}"><b>${esc(p.name)}</b><span>${usd(p.unit_cost)} / ${esc(p.unit)} · ${esc(p.trade)}${p.is_sample ? " · sample" : ""}</span></button>`).join("") : "");
    };
    fill();
    $("pick-q").addEventListener("input", fill);
    $("pick-q").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); const f = $("pick-list").querySelector(".pick__row:not(.is-custom)") || $("pick-list").querySelector(".pick__row"); if (f) f.click(); } });
    $("pick-x").addEventListener("click", closePick);
    $("pick-list").addEventListener("click", (e) => {
      const b = e.target.closest(".pick__row"); if (!b) return;
      const q = $("pick-q").value.trim();
      let it;
      if (b.dataset.price) { const p = S.book.prices.find((x) => x.id === b.dataset.price); it = { kind: "material", description: p.name, qty: 1, unit: p.unit, cost: Number(p.unit_cost), price_item_id: p.id, trade: p.trade }; }
      else if (b.dataset.lab) { const l = S.book.labor.find((x) => x.id === b.dataset.lab); it = { kind: "labor", description: l.role + " labor", qty: 1, unit: "hr", cost: Number(l.hourly_rate), labor_role: l.role, trade: "general" }; }
      else if (b.dataset.custom === "labor") it = { kind: "labor", description: q || "Labor", qty: 1, unit: "hr", cost: rateOf("Carpenter") || 40, labor_role: null, trade: "general" };
      else it = { kind: "material", description: q || "Item", qty: 1, unit: "ea", cost: 0, trade: "general" };
      it.id = uid(); it.room = S.pickRoom; it.sort = 900 + S.items.length;
      S.items.push(it);
      closePick(); rerenderLines(S.pickRoom); refreshNumbers(); renderSide(); dirty();
      const row = document.querySelector(`.line[data-id="${it.id}"]`);
      if (row) { row.classList.add("is-new"); const f = row.querySelector(b.dataset.custom === "material" && !q ? '[data-lf="description"]' : b.dataset.custom ? '[data-lf="cost"]' : '[data-lf="qty"]'); if (f) f.focus(); }
    });
    setTimeout(() => $("pick-q").focus(), 30);
  }
  function closePick() { const p = $("bld-pick"); if (p) { p.hidden = true; p.innerHTML = ""; } }

  // ============================================================
  // Saving (automatic)
  // ============================================================
  function dirty() { S.dirty = true; paintSave("Unsaved"); clearTimeout(S.saveTimer); S.saveTimer = setTimeout(saveNow, 1200); }
  function paintSave(state) {
    const el = $("bld-save"); if (!el) return;
    const s = state || (S.saved ? "Saved" : "New draft");
    el.textContent = s; el.className = "bld__save" + (s === "Saved" ? " is-ok" : s.startsWith("Couldn't") ? " is-err" : "");
  }
  function payload() {
    const t = totals(), e = S.est;
    return {
      id: e.id, request_id: S.req.id, title: e.title, scope_summary: e.scope_summary, notes: e.notes, rooms: e.rooms,
      mode: e.rooms.some((rm) => rm.kind === "phase") ? "phases" : (e.mode === "repair" ? "repair" : "rooms"),
      markup_pct: num(e.markup_pct), tax_pct: num(e.tax_pct), deposit_pct: num(e.deposit_pct), discount: num(e.discount),
      permit_cost: num(e.permit_cost), travel_cost: num(e.travel_cost), valid_days: Math.max(1, Math.round(num(e.valid_days) || 30)),
      materials_total: t.mat, labor_total: t.lab, subtotal: t.subtotal, total: t.total,
      items: S.items.map((it, i) => ({
        id: it.id, kind: it.kind, trade: it.trade || "general", room: it.room, description: it.description, unit: it.unit || "ea",
        quantity: num(it.qty), material_unit_cost: it.kind === "labor" ? 0 : num(it.cost),
        labor_hours: it.kind === "labor" ? num(it.qty) : 0, labor_rate: it.kind === "labor" ? num(it.cost) : 0,
        labor_role: it.labor_role || null, price_item_id: it.price_item_id || null, assembly: it.assembly ? it.assembly + "|" + (it.key || "") : null,
        sort_order: it.sort != null ? it.sort : i,
      })),
    };
  }
  async function saveNow() {
    clearTimeout(S.saveTimer);
    if (S.saving) { S.again = true; return S.saving; }
    if (!S.dirty) return;
    S.dirty = false; paintSave("Saving");
    S.saving = (async () => {
      const { data, error } = await sb.rpc("save_estimate", { p: payload() });
      if (error) {
        S.dirty = true; paintSave("Couldn't save. Retrying");
        log("error", "builder.save", error.message, null, S.req.id);
        S.saveTimer = setTimeout(saveNow, 5000);
        return false;
      }
      const first = !S.est.number;
      S.est.number = data.number; S.est.version = data.version; S.est.status = data.status; S.saved = true;
      if (first) { const eb = document.querySelector("#bld-title .eyebrow"); if (eb) eb.textContent = data.number + " · Draft"; log("ok", "builder.created", "Estimate created", { number: data.number }, S.req.id); }
      paintSave(S.dirty ? "Unsaved" : "Saved");
      return true;
    })();
    const ok = await S.saving; S.saving = null;
    if (S.again) { S.again = false; if (S.dirty) return saveNow(); }
    return ok;
  }


  // ============================================================
  // PDFs
  // ============================================================
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Couldn't load the PDF tool. Check your connection.")); document.head.appendChild(s); });
  }
  async function pdfLib() {
    if (!(window.jspdf && window.jspdf.jsPDF)) await loadScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js");
    if (!window.jspdf.jsPDF.API.autoTable) await loadScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js");
    if (!S.logo) {
      const load = (src) => new Promise((res) => { const im = new Image(); im.onload = () => { const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext("2d").drawImage(im, 0, 0); res({ data: c.toDataURL("image/jpeg", 0.92), r: im.naturalHeight / im.naturalWidth }); }; im.onerror = () => res(null); im.src = src; });
      const [e, w] = await Promise.all([load("assets/pdf/emblem.jpg?v=1"), load("assets/pdf/wordmark.jpg?v=1")]);
      if (e && w) S.logo = { emblem: e.data, er: e.r, word: w.data, wr: w.r };
    }
    return window.jspdf.jsPDF;
  }
  const C = { black: [10, 10, 10], ink: [31, 31, 31], gray: [110, 106, 100], light: [138, 133, 128], rule: [228, 222, 212], warm: [248, 245, 240], blue: [65, 105, 225], orange: [227, 107, 44] };

  function pdfHeader(doc, kind, number, lines) {
    const W = doc.internal.pageSize.getWidth();
    doc.setFillColor(...C.black); doc.rect(0, 0, W, 92, "F");
    doc.setFillColor(...C.orange); doc.rect(0, 92, W, 3, "F");
    if (S.logo) {
      // Official logo: emblem + RODRIGUEZ FORGE / LLC wordmark
      doc.addImage(S.logo.emblem, "JPEG", 40, 16, 72, 72 * S.logo.er);
      const ww = 200;
      doc.addImage(S.logo.word, "JPEG", 124, 30, ww, ww * S.logo.wr);
      doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(...C.light);
      doc.text(S.book.biz.city.toUpperCase(), 124, 30 + ww * S.logo.wr + 14, { charSpace: 2.2 });
    } else {
      doc.setFont("helvetica", "bold"); doc.setFontSize(21); doc.setTextColor(255, 255, 255);
      doc.text("RODRIGUEZ", 44, 46, { charSpace: 1.5 });
      const w1 = doc.getTextWidth("RODRIGUEZ") + 9 * 1.5 + 8;
      doc.setTextColor(...C.blue); doc.text("FORGE", 44 + w1, 46, { charSpace: 1.5 });
      doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(...C.light);
      doc.text(S.book.biz.city.toUpperCase(), 44, 62, { charSpace: 2 });
    }
    doc.setFont("helvetica", "bold"); doc.setFontSize(20); doc.setTextColor(255, 255, 255);
    doc.text(kind, W - 44, 42, { align: "right", charSpace: 2 });
    doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(200, 194, 184);
    [number, ...lines].forEach((t, i) => doc.text(t, W - 44, 58 + i * 12, { align: "right" }));
  }
  function pdfFooter(doc) {
    const n = doc.getNumberOfPages(), W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), b = S.book.biz;
    const bits = [b.name, b.phone, b.email, b.website, b.license ? "ROC " + b.license.replace(/^ROC\s*/i, "") : ""].filter(Boolean).join("   ·   ");
    for (let i = 1; i <= n; i++) {
      doc.setPage(i);
      doc.setDrawColor(...C.rule); doc.setLineWidth(0.6); doc.line(44, H - 40, W - 44, H - 40);
      doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(...C.light);
      doc.text(bits, 44, H - 26);
      doc.text(`Page ${i} of ${n}`, W - 44, H - 26, { align: "right" });
    }
  }
  function infoBlock(doc, y, left, right) {
    const W = doc.internal.pageSize.getWidth(), mid = W / 2 + 10;
    const col = (x, title, rows) => {
      doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(...C.blue); doc.text(title.toUpperCase(), x, y, { charSpace: 1.5 });
      let yy = y + 15;
      rows.filter((r) => r && r[1]).forEach(([strong, t]) => {
        doc.setFont("helvetica", strong ? "bold" : "normal"); doc.setFontSize(strong ? 11 : 9.5); doc.setTextColor(...(strong ? C.black : C.ink));
        const wrapped = doc.splitTextToSize(String(t), W / 2 - 64);
        doc.text(wrapped, x, yy); yy += wrapped.length * (strong ? 14 : 12.5);
      });
      return yy;
    };
    return Math.max(col(44, left[0], left[1]), col(mid, right[0], right[1]));
  }
  function roomName(id) { const rm = S.est.rooms.find((x) => x.id === id); return rm ? rm.name : "Whole job"; }
  function groupedRows(filterKinds, withQty) {
    const groups = [];
    const ids = [...S.est.rooms.map((r) => r.id), null];
    ids.forEach((id) => {
      const list = S.items.filter((it) => (it.room || null) === id && filterKinds.includes(it.kind) && lineCost(it) !== 0);
      if (!list.length) return;
      groups.push([{ content: roomName(id).toUpperCase(), colSpan: 4, styles: { fontStyle: "bold", fontSize: 8, textColor: C.blue, fillColor: C.warm, cellPadding: { top: 6, bottom: 5, left: 8, right: 8 } } }]);
      list.forEach((it) => {
        const lab = it.kind === "labor";
        groups.push([it.description, lab || !withQty ? "" : qfmt(num(it.qty)), lab ? "Labor" : it.unit, usd(sellPrice(it))]);
      });
    });
    return groups;
  }
  function table(doc, startY, rows) {
    doc.autoTable({
      startY, head: [["Description", "Qty", "Unit", "Amount"]], body: rows, theme: "plain", margin: { left: 44, right: 44, bottom: 56 },
      styles: { font: "helvetica", fontSize: 9, textColor: C.ink, cellPadding: { top: 5, bottom: 5, left: 8, right: 8 }, lineColor: C.rule, lineWidth: { bottom: 0.5 } },
      headStyles: { fontStyle: "bold", fontSize: 7.5, textColor: [255, 255, 255], fillColor: C.black, cellPadding: { top: 7, bottom: 7, left: 8, right: 8 } },
      columnStyles: { 0: { cellWidth: "auto" }, 1: { cellWidth: 46, halign: "right" }, 2: { cellWidth: 52 }, 3: { cellWidth: 82, halign: "right" } },
      didParseCell: (d) => { if (d.section === "head" && (d.column.index === 1 || d.column.index === 3)) d.cell.styles.halign = "right"; },
    });
    return doc.lastAutoTable.finalY;
  }
  function totalsBox(doc, y, rows, grand, after) {
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), x = W - 44 - 230;
    if (y + rows.length * 16 + 70 > H - 60) { doc.addPage(); y = 60; }
    y += 18;
    rows.forEach(([k, v]) => {
      doc.setFont("helvetica", "normal"); doc.setFontSize(9.5); doc.setTextColor(...C.gray); doc.text(k, x, y);
      doc.setTextColor(...C.ink); doc.text(v, W - 44, y, { align: "right" }); y += 16;
    });
    doc.setFillColor(...C.black); doc.rect(x - 10, y - 6, 240, 38, "F");
    doc.setFillColor(...C.orange); doc.rect(x - 10, y - 6, 3, 38, "F");
    doc.setFont("helvetica", "bold"); doc.setFontSize(8); doc.setTextColor(...C.orange); doc.text(grand[0].toUpperCase(), x + 4, y + 17, { charSpace: 1.5 });
    doc.setFontSize(15); doc.setTextColor(255, 255, 255); doc.text(grand[1], W - 54, y + 18, { align: "right" });
    y += 46;
    (after || []).forEach(([k, v]) => {
      y += 6; doc.setFont("helvetica", "bold"); doc.setFontSize(9.5); doc.setTextColor(...C.ink); doc.text(k, x, y);
      doc.text(v, W - 44, y, { align: "right" }); y += 10;
    });
    return y;
  }
  function paragraph(doc, y, title, text) {
    if (!text) return y;
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
    doc.setFont("helvetica", "normal"); doc.setFontSize(9.5);
    const lines = doc.splitTextToSize(String(text), W - 88);
    if (y + 30 + lines.length * 12 > H - 60) { doc.addPage(); y = 60; }
    doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(...C.blue); doc.text(title.toUpperCase(), 44, y, { charSpace: 1.5 });
    doc.setFont("helvetica", "normal"); doc.setFontSize(9.5); doc.setTextColor(...C.ink); doc.text(lines, 44, y + 14, { lineHeightFactor: 1.35 });
    return y + 22 + lines.length * 12.8;
  }
  function preparedBy() { const m = S.me || {}; return [m.full_name, m.title, m.phone].filter(Boolean).join(", "); }

  // Clean names instead of random codes: "Rodriguez-Forge-Estimate-EST-2026-0003-Jose.pdf"
  function docName(kind, number) {
    const who = String(S.req.full_name || "").trim().replace(/[^A-Za-z0-9 ]+/g, "").split(/\s+/).filter(Boolean).join("-");
    return ["Rodriguez-Forge", kind, number || "Draft", who].filter(Boolean).join("-") + ".pdf";
  }
  function nameDoc(doc, kind, number) {
    const title = `Rodriguez Forge ${kind} ${number || "Draft"}${S.req.full_name ? " for " + S.req.full_name : ""}`;
    doc.setProperties({ title, subject: (S.est.title || "") + "", author: "Rodriguez Forge LLC", creator: "RF Command" });
    try { doc.viewerPreferences({ DisplayDocTitle: true }); } catch (_) {}
  }

  async function estimatePDF() {
    const jsPDF = await pdfLib();
    const doc = new jsPDF({ unit: "pt", format: "letter" });
    const r = S.req, e = S.est, t = totals(), now = new Date();
    const valid = new Date(now.getTime() + num(e.valid_days || 30) * 864e5);
    nameDoc(doc, "Estimate", e.number);
    pdfHeader(doc, "ESTIMATE", e.number || "Draft", [dateLong(now), "Valid until " + dateLong(valid)]);
    let y = infoBlock(doc, 128,
      ["Prepared for", [[true, r.full_name], [false, r.address], [false, r.phone], [false, r.email]]],
      ["Project", [[true, e.title || r.job_name || "Project"], [false, [r.town_name, r.county ? r.county + " County" : ""].filter(Boolean).join(", ")], [false, preparedBy() ? "Prepared by " + preparedBy() : ""]]]);
    y = paragraph(doc, y + 8, "Scope of work", e.scope_summary);
    y = table(doc, y + 6, groupedRows(["material", "labor", "other"], true));
    const rows = [["Work subtotal", usd(t.sell)]];
    if (num(e.permit_cost)) rows.push(["Permits and fees", usd(e.permit_cost)]);
    if (num(e.travel_cost)) rows.push(["Travel and disposal", usd(e.travel_cost)]);
    if (num(e.discount)) rows.push(["Discount", "-" + usd(e.discount)]);
    if (num(e.tax_pct)) rows.push([`Tax (${num(e.tax_pct)}%)`, usd(t.tax)]);
    y = totalsBox(doc, y, rows, ["Estimate total", usd(t.total)], num(e.deposit_pct) ? [[`Deposit to start (${num(e.deposit_pct)}%)`, usd(t.deposit)]] : []);
    y = paragraph(doc, y + 10, "Notes", e.notes);
    y = paragraph(doc, y + 4, "Terms", `This estimate is valid for ${num(e.valid_days) || 30} days. Prices are based on the measurements and scope above. Changes to the scope, hidden damage, or material price changes may change the final price, and we will always talk with you first.${num(e.deposit_pct) ? ` A ${num(e.deposit_pct)}% deposit is due to schedule the work.` : ""}`);
    // Signature
    const H = doc.internal.pageSize.getHeight(), W = doc.internal.pageSize.getWidth();
    if (y + 70 > H - 60) { doc.addPage(); y = 70; }
    y += 34;
    doc.setDrawColor(...C.ink); doc.setLineWidth(0.7);
    doc.line(44, y, 300, y); doc.line(340, y, W - 44, y);
    doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...C.gray);
    doc.text("Accepted by (client signature)", 44, y + 12); doc.text("Date", 340, y + 12);
    pdfFooter(doc);
    return doc.output("blob");
  }

  async function invoicePDF(inv) {
    const jsPDF = await pdfLib();
    const doc = new jsPDF({ unit: "pt", format: "letter" });
    const r = S.req, e = S.est, t = totals(), issued = new Date(inv.issued_at || Date.now());
    const due = inv.due_at ? new Date(inv.due_at + "T12:00:00") : null;
    nameDoc(doc, "Invoice", inv.number);
    pdfHeader(doc, "INVOICE", inv.number, ["Issued " + dateLong(issued) + " at " + timeShort(issued), due ? "Due " + dateLong(due) : "Due on receipt"]);
    let y = infoBlock(doc, 128,
      ["Bill to", [[true, r.full_name], [false, r.address], [false, r.phone], [false, r.email]]],
      ["Project", [[true, e.title || r.job_name || "Project"], [false, "Estimate " + (e.number || "")], [false, [r.town_name, r.county ? r.county + " County" : ""].filter(Boolean).join(", ")]]]);
    doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(...C.blue); doc.text("MATERIALS", 44, y + 14, { charSpace: 1.5 });
    y = table(doc, y + 22, groupedRows(["material", "other"], true));
    const labRows = groupedRows(["labor"], false);
    if (labRows.length) {
      doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(...C.blue);
      if (y + 60 > doc.internal.pageSize.getHeight() - 60) { doc.addPage(); y = 50; }
      doc.text("LABOR", 44, y + 22, { charSpace: 1.5 });
      y = table(doc, y + 30, labRows);
    }
    const KINDL = { deposit: `Deposit (${num(e.deposit_pct)}% of project)`, full: "Full project amount", final: "Final balance", progress: "Progress payment" };
    const rows = [["Work subtotal", usd(t.sell)]];
    if (num(e.permit_cost)) rows.push(["Permits and fees", usd(e.permit_cost)]);
    if (num(e.travel_cost)) rows.push(["Travel and disposal", usd(e.travel_cost)]);
    if (num(e.discount)) rows.push(["Discount", "-" + usd(e.discount)]);
    if (num(e.tax_pct)) rows.push([`Tax (${num(e.tax_pct)}%)`, usd(t.tax)]);
    rows.push(["Project total", usd(t.total)]);
    if (inv.prior > 0) rows.push(["Paid or invoiced before", "-" + usd(inv.prior)]);
    rows.push(["This invoice", KINDL[inv.kind] || "Payment"]);
    y = totalsBox(doc, y, rows, ["Amount due", usd(inv.amount)]);
    y = paragraph(doc, y + 10, "How to pay", S.book.defaults.payment_terms || "Cash, check, or bank transfer to Rodriguez Forge LLC.");
    if (inv.notes) y = paragraph(doc, y + 4, "Notes", inv.notes);
    doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.setTextColor(...C.black);
    doc.text("Thank you for your business.", 44, Math.min(y + 18, doc.internal.pageSize.getHeight() - 60));
    pdfFooter(doc);
    return doc.output("blob");
  }

  async function preview() {
    const w = window.open("", "_blank");
    try {
      await saveNow();
      const blob = await estimatePDF();
      const url = URL.createObjectURL(new File([blob], docName("Estimate", S.est.number), { type: "application/pdf" }));
      if (w) w.location = url; else location.href = url;
      log("info", "builder.preview", "Estimate PDF previewed", null, S.req.id);
    } catch (err) { if (w) w.close(); toast(err.message, "error"); }
  }

  // ============================================================
  // Send estimate + invoice
  // ============================================================
  async function priorInvoiced() {
    const { data } = await sb.from("invoices").select("amount, status").eq("estimate_id", S.est.id).neq("status", "void");
    return r2((data || []).reduce((a, x) => a + Number(x.amount), 0));
  }
  async function openSend() {
    if (!S.items.length) return toast("Add some work before sending", "error");
    if (!S.req.email) return toast("This client has no email on file. Add one first.", "error");
    await saveNow();
    const t = totals(), e = S.est, d = S.book.defaults;
    const prior = await priorInvoiced();
    const remaining = r2(t.total - prior);
    const first = String(S.req.full_name || "").split(" ")[0] || "there";
    const opts = [];
    if (!prior && num(e.deposit_pct) > 0) opts.push(["deposit", `Deposit ${num(e.deposit_pct)}%`, t.deposit]);
    if (!prior) opts.push(["full", "Full amount", t.total]);
    if (prior && remaining > 0) opts.push(["final", "Remaining balance", remaining]);
    opts.push(["progress", "Custom amount", ""]);
    S.sendPrior = prior;
    const sh = $("bld-sheet");
    sh.innerHTML = `<div class="sheet__head"><h2>Send to ${esc(first)}</h2><button type="button" class="pick__x" data-close aria-label="Close">×</button></div>
      <div class="sheet__body">
        <div class="seg" id="s-what" role="radiogroup">
          <button type="button" data-w="both" class="is-on">Estimate + invoice</button>
          <button type="button" data-w="est">Estimate only</button>
          <button type="button" data-w="inv">Invoice only</button>
        </div>
        <div id="s-inv">
          <span class="field-label">Invoice for</span>
          <div class="seg seg--wrap" id="s-kind">${opts.map(([k, l, v], i) => `<button type="button" data-k="${k}" data-v="${v}" class="${i === 0 ? "is-on" : ""}">${esc(l)}${v !== "" ? `<b>${usd(v)}</b>` : ""}</button>`).join("")}</div>
          <div class="sheet__two">
            <label><span class="field-label">Amount</span><input class="input num" inputmode="decimal" id="s-amt" value="${opts[0][2] !== "" ? r2(opts[0][2]).toFixed(2) : ""}" /></label>
            <label><span class="field-label">Due in (days)</span><input class="input num" inputmode="numeric" id="s-due" value="${num(d.invoice_due_days) || 15}" /></label>
          </div>
          ${prior ? `<p class="muted" style="font-size:.85rem;margin-top:.5rem">Already invoiced on this estimate: ${usd(prior)}</p>` : ""}
        </div>
        <span class="field-label">Subject</span>
        <input class="input" id="s-subj" maxlength="200" value="${esc(`Your estimate from Rodriguez Forge: ${e.title || "project"}`)}" />
        <div class="s-msghead"><span class="field-label">Message</span><button type="button" class="tpl-ai" id="s-suggest" title="AI writes this email for you. Type rough notes first and it builds around them.">${icon("spark")}<span>Suggest</span></button></div>
        <div class="ai-why" id="s-why" hidden></div>
        <textarea class="input" id="s-body" data-dictate="message" rows="6">${esc(`Hi ${first},\n\nThank you for having us out. Attached is your estimate for ${(e.title || "the project")}, along with the invoice for the deposit to get you on the schedule.\n\nIf you have any questions or want to change anything, just reply to this email or give me a call.\n\nThank you,`)}</textarea>
        <p class="muted" style="font-size:.85rem;margin-top:.6rem">Sends to ${esc(S.req.email)} with the PDFs attached. A copy is saved on this request.</p>
        <p class="login__msg is-error" id="s-err" hidden></p>
      </div>
      <div class="sheet__foot"><button type="button" class="link" data-close>Cancel</button><button type="button" class="btn btn-primary" id="s-go">${icon("send")}<span>Send now</span></button></div>`;
    $("bld-sheet-scrim").hidden = false; sh.hidden = false; requestAnimationFrame(() => sh.classList.add("is-open"));
    const what = () => sh.querySelector("#s-what .is-on").dataset.w;
    const bodyFor = (w) => {
      const tl = (e.title || "the project");
      const k = sh.querySelector("#s-kind .is-on"), kind = k ? k.dataset.k : "deposit";
      const invTxt = { deposit: "the invoice for the deposit to get you on the schedule", full: "the invoice for the project", final: "the invoice for the remaining balance", progress: "an invoice for the next payment" }[kind];
      const line = w === "both" ? `Attached is your estimate for ${tl}, along with ${invTxt}.` : w === "est" ? `Attached is your estimate for ${tl}.` : `Attached is ${invTxt} for ${tl}.`;
      return `Hi ${first},\n\nThank you for having us out. ${line}\n\nIf you have any questions or want to change anything, just reply to this email or give me a call.\n\nThank you,`;
    };
    let touched = false;
    $("s-body").addEventListener("input", () => { touched = true; });
    const sync = () => {
      const w = what();
      $("s-inv").hidden = w === "est";
      $("s-subj").value = w === "inv" ? `Invoice from Rodriguez Forge: ${e.title || "project"}` : `Your estimate from Rodriguez Forge: ${e.title || "project"}`;
      if (!touched) $("s-body").value = bodyFor(w);
    };
    sh.querySelector("#s-what").addEventListener("click", (ev) => { const b = ev.target.closest("[data-w]"); if (!b) return; sh.querySelectorAll("#s-what button").forEach((x) => x.classList.toggle("is-on", x === b)); sync(); });
    sh.querySelector("#s-kind").addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-k]"); if (!b) return;
      sh.querySelectorAll("#s-kind button").forEach((x) => x.classList.toggle("is-on", x === b));
      $("s-amt").value = b.dataset.v !== "" ? r2(b.dataset.v).toFixed(2) : ""; if (b.dataset.v === "") $("s-amt").focus();
      sync();
    });
    sh.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeSheet));
    $("s-suggest").addEventListener("click", async () => {
      if (!window.RFAI) return toast("AI didn't load. Refresh the page.", "error");
      const b = $("s-suggest"), w = what(), k = sh.querySelector("#s-kind .is-on");
      const prev = { subject: $("s-subj").value, body: $("s-body").value };
      const notes = touched ? $("s-body").value.trim() : "";
      b.disabled = true; b.querySelector("span").textContent = "Writing";
      try {
        const t2 = totals(), r = S.req;
        const ctx = {
          client_first_name: first, project: e.title || r.job_name, town: r.town_name || null, scope: e.scope_summary || null, notes_on_estimate: e.notes || null,
          sending: w === "both" ? "estimate and invoice attached as PDFs" : w === "est" ? "estimate attached as a PDF" : "invoice attached as a PDF",
          estimate: { number: e.number, total: usd(t2.total), deposit_pct: num(e.deposit_pct), deposit: usd(t2.deposit), valid_days: num(e.valid_days) || 30, already_sent_before: e.status === "sent" },
          invoice: w !== "est" ? { for: k ? k.textContent.replace(/\$.*$/, "").trim() : null, amount: usd(num($("s-amt").value)), due_in_days: num($("s-due").value) } : null,
          client_message: r.message ? String(r.message).slice(0, 800) : null,
          from: { first_name: String((S.me || {}).full_name || "").split(" ")[0] || null },
        };
        const out = await window.RFAI.draft({ request_id: r.id, context: ctx, notes, purpose: w === "inv" ? "invoice" : "estimate" });
        $("s-subj").value = out.subject || prev.subject; $("s-body").value = out.body; touched = true;
        const why = $("s-why");
        why.innerHTML = `${icon("spark")}<span>${esc(out.why || "Written for this estimate.")} Edit anything before sending.</span><button type="button" class="link" id="s-undo-ai">Undo</button>`;
        why.hidden = false;
        $("s-undo-ai").onclick = () => { $("s-subj").value = prev.subject; $("s-body").value = prev.body; why.hidden = true; };
        log("ok", "builder.ai.suggest", "Email suggested", { what: w, had_notes: Boolean(notes) }, r.id);
      } catch (err) { toast(/api key/i.test(err.message) ? "AI key needs updating in Supabase" : err.message, "error"); }
      b.disabled = false; b.querySelector("span").textContent = "Suggest";
    });
    sync();
    $("s-go").addEventListener("click", () => doSend({ what: what(), kind: (sh.querySelector("#s-kind .is-on") || {}).dataset?.k || "deposit" }));
  }
  function closeSheet() { const s = $("bld-sheet"); if (!s) return; s.classList.remove("is-open"); s.hidden = true; $("bld-sheet-scrim").hidden = true; }

  async function upload(path, blob) {
    const { error } = await sb.storage.from("documents").upload(path, blob, { contentType: "application/pdf", upsert: true });
    if (error) throw new Error("Couldn't save the PDF: " + error.message);
  }
  async function doSend({ what, kind }) {
    const err = $("s-err"), btn = $("s-go");
    const fail = (m) => { err.textContent = m; err.hidden = false; btn.disabled = false; btn.lastChild.textContent = "Send now"; };
    err.hidden = true;
    const subject = $("s-subj").value.trim(), body = $("s-body").value.trim();
    if (!subject || !body) return fail("Add a subject and a message.");
    const wantInv = what !== "est", wantEst = what !== "inv";
    const amount = r2(num($("s-amt").value)), dueDays = Math.max(0, Math.round(num($("s-due").value)));
    if (wantInv && amount <= 0) return fail("Invoice amount needs to be more than $0.");
    btn.disabled = true; btn.lastChild.textContent = "Saving";
    try {
      const ok = await saveNow();
      if (ok === false || S.dirty) throw new Error("Couldn't save the estimate. Check your connection.");
      const files = [];
      if (wantEst) {
        btn.lastChild.textContent = "Building estimate";
        const path = `${S.req.id}/${docName("Estimate", S.est.number)}`;
        await upload(path, await estimatePDF());
        await sb.from("estimates").update({ pdf_path: path }).eq("id", S.est.id);
        files.push(path);
      }
      let inv = null;
      if (wantInv) {
        btn.lastChild.textContent = "Building invoice";
        const due = new Date(Date.now() + dueDays * 864e5);
        const dueStr = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
        const p = S.pendingInv;
        if (p && p.amount === amount && p.kind === kind) inv = p; // retry after a failed send: reuse the same invoice number
        else {
          const { data, error } = await sb.rpc("create_invoice", { p_estimate: S.est.id, p_kind: kind, p_amount: amount, p_due: dueStr, p_notes: null });
          if (error) throw new Error(error.message);
          inv = { id: data.id, number: data.number, issued_at: data.issued_at, amount, kind, due_at: dueStr, prior: S.sendPrior };
          S.pendingInv = inv;
        }
        const path = `${S.req.id}/${docName("Invoice", inv.number)}`;
        await upload(path, await invoicePDF(inv));
        await sb.from("invoices").update({ pdf_path: path }).eq("id", inv.id);
        files.push(path);
      }
      btn.lastChild.textContent = "Sending";
      const { data: { session } } = await sb.auth.getSession();
      const res = await fetch(SUPABASE_URL + "/functions/v1/send-message", {
        method: "POST", headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: "Bearer " + (session ? session.access_token : "") },
        body: JSON.stringify({ request_id: S.req.id, kind: wantEst ? "estimate" : "invoice", subject, body, estimate_id: wantEst ? S.est.id : null, invoice_id: inv ? inv.id : null, attachments: files }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Couldn't send (" + res.status + ")");
      S.pendingInv = null;
      if (wantEst) { S.est.status = "sent"; const eb = document.querySelector("#bld-title .eyebrow"); if (eb) eb.textContent = S.est.number + " · Sent"; }
      closeSheet();
      toast(`Sent to ${S.req.email}`, "ok");
      log("ok", "builder.sent", "Estimate/invoice emailed", { what, estimate: S.est.number, invoice: inv && inv.number, amount: inv && inv.amount }, S.req.id);
      if (S.onChange) S.onChange();
    } catch (e2) {
      log("error", "builder.send", e2.message, { what }, S.req.id);
      fail(e2.message);
    }
  }

  window.RFBuilder = { open, _S: S, _totals: totals, _measures: measures };
})();
