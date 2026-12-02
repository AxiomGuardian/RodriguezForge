/* ============================================================
   RF Command: Lead Finder
   Paste a permit list (county or city report, copied table, CSV).
   AI pulls out each permit, scores it 1 to 5 for us, and saves it.
   Best leads on top. One tap turns a lead into a job in the inbox.
   ============================================================ */
(function () {
  const { sb, log, SUPABASE_URL, SUPABASE_KEY } = window.RF || {};
  if (!sb) return;
  const $ = (id) => document.getElementById(id);
  const T = () => window.RFTeam || {};
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => (n == null ? "" : "$" + Math.round(Number(n)).toLocaleString("en-US"));
  const toast = (m, k) => T().toast && T().toast(m, k);
  const icon = (n) => (T().icon ? T().icon(n) : "");
  const S = { tab: "new", rows: [] };

  function mount() {
    if ($("lf")) return;
    const scrim = document.createElement("div"); scrim.className = "bld-sheet-scrim"; scrim.id = "lf-scrim"; scrim.hidden = true;
    const el = document.createElement("div"); el.className = "bld-sheet lf"; el.id = "lf"; el.hidden = true;
    el.setAttribute("role", "dialog"); el.setAttribute("aria-label", "Lead Finder");
    el.innerHTML = `
      <div class="sheet__head"><h2>Lead Finder</h2><button type="button" class="pick__x" data-lf-close aria-label="Close">×</button></div>
      <div class="sheet__body">
        <details class="lf-find" id="lf-find">
          <summary>${icon("plus")}<span>Find new leads</span></summary>
          <p class="muted" style="font-size:.88rem;margin:.6rem 0 0">Open the county or city permit report, copy the rows, and paste them here. Owner-builder additions and remodels near Eloy score highest.</p>
          <textarea class="input" id="lf-text" rows="6" placeholder="Paste permit rows here. Example: 24-1234 | 11/18/2026 | 1234 W Frontier St, Eloy | Residential addition | 600 sf | $145,000 | Owner builder"></textarea>
          <div class="lf-find__row">
            <select class="input" id="lf-src" aria-label="Where the list came from">
              <option value="pinal-county">Pinal County</option><option value="eloy">City of Eloy</option><option value="casa-grande">Casa Grande</option><option value="coolidge">Coolidge</option><option value="other">Other</option>
            </select>
            <button type="button" class="btn btn-primary" id="lf-go">${icon("spark")}<span>Find leads</span></button>
          </div>
          <p class="login__msg" id="lf-msg" hidden></p>
          <button type="button" class="link" id="lf-add-toggle" style="margin-top:.6rem">Or add one lead by hand</button>
          <div class="lf-add" id="lf-add" hidden>
            <input class="input" id="lf-a-addr" placeholder="Address" maxlength="300" />
            <div class="sheet__two"><input class="input" id="lf-a-owner" placeholder="Owner name" maxlength="120" /><input class="input" id="lf-a-phone" placeholder="Phone" inputmode="tel" maxlength="40" /></div>
            <input class="input" id="lf-a-what" placeholder="What they want (addition, remodel, repair)" maxlength="300" />
            <button type="button" class="btn btn-ghost btn-sm" id="lf-a-save">${icon("check")}<span>Save lead</span></button>
          </div>
        </details>
        <div class="seg lf-tabs" id="lf-tabs">
          <button type="button" data-t="new" class="is-on">New</button><button type="button" data-t="contacted">Contacted</button><button type="button" data-t="converted">Jobs</button><button type="button" data-t="skip">Skipped</button>
        </div>
        <div id="lf-list" class="lf-list"></div>
      </div>`;
    document.body.append(scrim, el);
    scrim.addEventListener("click", close);
    el.querySelectorAll("[data-lf-close]").forEach((b) => b.addEventListener("click", close));
    $("lf-tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-t]"); if (!b) return; S.tab = b.dataset.t; $("lf-tabs").querySelectorAll("button").forEach((x) => x.classList.toggle("is-on", x === b)); render(); });
    $("lf-go").addEventListener("click", find);
    $("lf-add-toggle").addEventListener("click", () => { $("lf-add").hidden = !$("lf-add").hidden; if (!$("lf-add").hidden) $("lf-a-addr").focus(); });
    $("lf-a-save").addEventListener("click", addOne);
    $("lf-list").addEventListener("click", onAct);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("lf").hidden) close(); });
  }
  async function open() {
    mount();
    $("lf-scrim").hidden = false; $("lf").hidden = false; requestAnimationFrame(() => $("lf").classList.add("is-open"));
    await load();
    if (!S.rows.length) $("lf-find").open = true;
    log && log("info", "leads.open", "Lead Finder opened", { leads: S.rows.length });
  }
  function close() { const el = $("lf"); if (!el) return; el.classList.remove("is-open"); el.hidden = true; $("lf-scrim").hidden = true; }

  async function load() {
    const { data, error } = await sb.from("leads").select("*").order("score", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).limit(300);
    if (error) { $("lf-list").innerHTML = `<p class="muted">Couldn't load leads: ${esc(error.message)}</p>`; return; }
    S.rows = data || [];
    const n = S.rows.filter((r) => r.status === "new").length;
    const badge = $("leads-count"); if (badge) { badge.textContent = n; badge.hidden = !n; }
    render();
  }
  function render() {
    const rows = S.rows.filter((r) => r.status === S.tab);
    if (!rows.length) { $("lf-list").innerHTML = `<p class="muted lf-empty">${S.tab === "new" ? "No new leads. Paste a permit list above to find some." : "Nothing here yet."}</p>`; return; }
    $("lf-list").innerHTML = rows.map((r) => `<div class="lead" data-id="${r.id}">
      <span class="lead__score s${r.score || 0}" title="Score ${r.score || "?"} of 5">${r.score || "?"}</span>
      <div class="lead__main">
        <b>${esc(r.address || "No address")}</b>
        <span class="lead__meta">${esc([r.kind, r.town, r.valuation ? money(r.valuation) : "", r.issued_on ? new Date(r.issued_on + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""].filter(Boolean).join(" · "))}</span>
        ${r.description ? `<span class="lead__desc">${esc(r.description)}</span>` : ""}
        <span class="lead__who">${esc([r.owner_name ? "Owner: " + r.owner_name : "", r.contractor ? "Contractor: " + r.contractor : ""].filter(Boolean).join(" · "))}</span>
        ${r.reason ? `<span class="lead__why">${icon("spark")}${esc(r.reason)}</span>` : ""}
      </div>
      <div class="lead__act">
        ${r.status === "converted" && r.request_id ? `<button type="button" class="btn btn-ghost btn-sm" data-a="open">Open job</button>` : `<button type="button" class="btn btn-primary btn-sm" data-a="job">${icon("plus")}<span>Make it a job</span></button>`}
        ${r.status === "new" ? `<button type="button" class="link" data-a="contacted">Contacted</button><button type="button" class="link" data-a="skip">Skip</button>` : r.status !== "converted" ? `<button type="button" class="link" data-a="new">Move back</button>` : ""}
        ${r.address ? `<a class="link" target="_blank" rel="noopener" href="https://maps.apple.com/?q=${encodeURIComponent(r.address)}">Map</a>` : ""}
      </div>
    </div>`).join("");
  }
  async function onAct(e) {
    const b = e.target.closest("[data-a]"); if (!b) return;
    const id = b.closest(".lead").dataset.id, r = S.rows.find((x) => x.id === id); if (!r) return;
    const a = b.dataset.a;
    if (a === "open") { close(); return T().openRequest && T().openRequest(r.request_id); }
    if (a === "job") {
      b.disabled = true;
      const { data, error } = await sb.rpc("convert_lead", { p_lead: id });
      if (error) { b.disabled = false; return toast("Couldn't make the job: " + error.message, "error"); }
      log && log("ok", "leads.convert", "Lead turned into a job", { score: r.score }, data);
      toast("Lead is now a job in your inbox", "ok");
      close(); if (T().reload) await T().reload(); if (T().openRequest) T().openRequest(data);
      return;
    }
    const { error } = await sb.from("leads").update({ status: a }).eq("id", id);
    if (error) return toast("Couldn't update: " + error.message, "error");
    r.status = a; render();
    const n = S.rows.filter((x) => x.status === "new").length; const badge = $("leads-count"); if (badge) { badge.textContent = n; badge.hidden = !n; }
  }
  async function find() {
    const text = $("lf-text").value.trim(), msg = $("lf-msg"), btn = $("lf-go");
    const say = (m, err) => { msg.textContent = m; msg.hidden = !m; msg.classList.toggle("is-error", Boolean(err)); };
    if (text.length < 20) return say("Paste the permit rows first.", true);
    btn.disabled = true; btn.lastChild.textContent = "Reading"; say("");
    try {
      const { data: { session } } = await sb.auth.getSession();
      const res = await fetch(SUPABASE_URL + "/functions/v1/lead-finder", { method: "POST", headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: "Bearer " + (session ? session.access_token : "") }, body: JSON.stringify({ text, source: $("lf-src").value }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Couldn't read that (" + res.status + ")");
      say(`Found ${j.found}. Added ${j.added} new${j.skipped ? `, ${j.skipped} already here` : ""}. ${j.top ? j.top + " look like strong leads." : ""}`);
      $("lf-text").value = "";
      log && log("ok", "leads.find", "Permit list read", j);
      S.tab = "new"; $("lf-tabs").querySelectorAll("button").forEach((x) => x.classList.toggle("is-on", x.dataset.t === "new"));
      await load();
    } catch (err) { say(err.message, true); log && log("error", "leads.find", err.message); }
    btn.disabled = false; btn.lastChild.textContent = "Find leads";
  }
  async function addOne() {
    const address = $("lf-a-addr").value.trim(), what = $("lf-a-what").value.trim();
    if (!address && !$("lf-a-owner").value.trim()) return toast("Add an address or a name", "error");
    const { error } = await sb.from("leads").insert({ source: "manual", address: address || null, owner_name: $("lf-a-owner").value.trim() || null, owner_phone: $("lf-a-phone").value.trim() || null, kind: what || null, description: what || null, score: 4, reason: "Added by hand" });
    if (error) return toast("Couldn't save: " + error.message, "error");
    ["lf-a-addr", "lf-a-owner", "lf-a-phone", "lf-a-what"].forEach((i) => ($(i).value = ""));
    toast("Lead saved", "ok"); await load();
  }

  const btn = document.getElementById("open-leads");
  if (btn) btn.addEventListener("click", open);
  // Quiet count on the button once signed in
  sb.auth.getSession().then(({ data }) => { if (data && data.session) sb.from("leads").select("id", { count: "exact", head: true }).eq("status", "new").then(({ count }) => { const b = $("leads-count"); if (b && count) { b.textContent = count; b.hidden = false; } }); });
  window.RFLeads = { open };
})();
