/* ============================================================
   RF Command: team login + inbox
   Login: email -> code (sent by the team-auth function) -> signed in,
   and Supabase keeps the session on this device.
   Inbox: pipeline, request list, detail, status, notes, history, photos.
   ============================================================ */
(function () {
  const { sb, log, SUPABASE_URL, SUPABASE_KEY } = window.RF || {};
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => (n == null ? "" : "$" + Math.round(Number(n)).toLocaleString("en-US"));

  const STATUS = [
    ["new", "New"], ["contacted", "Contacted"], ["walkthrough", "Walkthrough"],
    ["estimate_sent", "Estimate sent"], ["won", "Won"], ["lost", "Lost"], ["archived", "Archived"],
  ];
  const STATUS_LABEL = Object.fromEntries(STATUS);
  const STATUS_COLOR = { new: "var(--orange)", contacted: "var(--blue-hover)", walkthrough: "#8fa6ff", estimate_sent: "var(--warm-muted)", won: "var(--green)", lost: "var(--muted)", archived: "var(--steel-3)" };
  const TIMELINE = { asap: "As soon as possible", "1-3": "1 to 3 months", "3-6": "3 to 6 months", "6plus": "6+ months", exploring: "Still deciding" };
  const PAY = { cash: "Cash or check", financing: "Payment plan or financing", assistance: "Assistance program", insurance: "Insurance claim", unsure: "Not sure yet" };
  const CONTACT = { call: "Prefers a call", text: "Prefers a text", email: "Prefers email" };

  const app = { me: null, rows: [], filter: "open", search: "", openId: null, channel: null };

  // ---------- Toasts ----------
  function toast(msg, kind) {
    const t = document.createElement("div");
    t.className = "toast" + (kind ? " is-" + kind : "");
    t.textContent = msg;
    $("toasts").appendChild(t);
    setTimeout(() => t.remove(), 4200);
  }

  // ---------- Time ----------
  function ago(iso) {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    if (s < 86400 * 7) return Math.floor(s / 86400) + "d ago";
    return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
  const stamp = (iso) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  // ============================================================
  // Login
  // ============================================================
  const loginMsg = $("login-msg");
  function say(msg, error) { loginMsg.textContent = msg; loginMsg.hidden = !msg; loginMsg.classList.toggle("is-error", Boolean(error)); }
  function showLogin() { $("app").hidden = true; $("login").hidden = false; $("login-email").hidden = false; $("login-code").hidden = true; setTimeout(() => $("email").focus(), 50); }

  async function sendCode(email) {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/team-auth`, {
      method: "POST", headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY },
      body: JSON.stringify({ email }),
    });
    return res.json().catch(() => ({ ok: false, message: "Couldn't reach the server." }));
  }

  $("login-email").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("email").value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return say("Enter a valid email.", true);
    const btn = $("send-code"); btn.disabled = true; btn.textContent = "Sending…"; say("");
    const r = await sendCode(email);
    btn.disabled = false; btn.textContent = "Send code";
    log("info", "team.login.request", r.ok ? "Code requested" : "Code request failed");
    if (!r.ok) return say(r.message || "Couldn't send a code.", true);
    $("code-email").textContent = email;
    $("login-email").hidden = true; $("login-code").hidden = false;
    say("If that email is on the team, the code is on its way. Check spam if you don't see it.");
    setTimeout(() => $("code").focus(), 50);
  });

  $("code").addEventListener("input", () => {
    const v = $("code").value.replace(/\D/g, "").slice(0, 8);
    $("code").value = v;
    if (v.length === 8) $("login-code").requestSubmit();
  });

  $("login-code").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("code-email").textContent, token = $("code").value.trim();
    if (token.length < 6) return say("Enter the full code from the email.", true);
    const btn = $("verify-code"); btn.disabled = true; btn.textContent = "Signing in…";
    const { error } = await sb.auth.verifyOtp({ email, token, type: "email" });
    btn.disabled = false; btn.textContent = "Sign in";
    if (error) { log("warn", "team.login.fail", error.message); $("code").value = ""; return say("That code didn't work. It may have expired. Send a new one.", true); }
    say("");
    log("ok", "team.login.done", "Signed in");
    boot();
  });
  $("code-back").addEventListener("click", () => { say(""); $("login-code").hidden = true; $("login-email").hidden = false; $("email").focus(); });
  $("code-resend").addEventListener("click", async () => {
    const r = await sendCode($("code-email").textContent);
    say(r.ok ? "New code sent." : r.message || "Couldn't send a code.", !r.ok);
  });

  // ============================================================
  // Boot
  // ============================================================
  async function boot() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return showLogin();
    const { data: me, error } = await sb.from("team_members").select("id, full_name, role, email").eq("id", session.user.id).maybeSingle();
    if (error || !me) {
      await sb.auth.signOut();
      showLogin(); say("This account isn't on the team. Ask an owner to add you.", true);
      log("warn", "team.login.denied", "Signed in but not on team");
      return;
    }
    app.me = me;
    $("login").hidden = true; $("app").hidden = false;
    $("me-initials").textContent = me.full_name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase();
    $("me-name").textContent = me.full_name; $("me-role").textContent = me.role;
    await loadRows();
    subscribe();
    const hash = location.hash.slice(1);
    if (hash && app.rows.some((r) => r.id === hash)) openRequest(hash);
    log("ok", "team.inbox.open", "Inbox loaded", { requests: app.rows.length });
  }

  // ---------- Account menu ----------
  $("me-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    const m = $("me-menu"); m.hidden = !m.hidden; $("me-btn").setAttribute("aria-expanded", String(!m.hidden));
  });
  document.addEventListener("click", () => { $("me-menu").hidden = true; $("me-btn").setAttribute("aria-expanded", "false"); });
  $("sign-out").addEventListener("click", async () => {
    log("info", "team.signout", "Signed out");
    if (app.channel) sb.removeChannel(app.channel);
    await sb.auth.signOut();
    location.hash = ""; location.reload();
  });

  // ============================================================
  // Data
  // ============================================================
  async function loadRows() {
    const { data, error } = await sb.from("inbox_requests").select("*").order("created_at", { ascending: false }).limit(500);
    if (error) { toast("Couldn't load requests: " + error.message, "error"); log("error", "team.inbox.load", error.message); return; }
    app.rows = data || [];
    renderPipeline(); renderList();
  }

  function subscribe() {
    app.channel = sb.channel("inbox")
      .on("postgres_changes", { event: "*", schema: "public", table: "requests" }, async (p) => {
        await loadRows();
        if (p.eventType === "INSERT") {
          const r = app.rows.find((x) => x.id === p.new.id);
          toast(`New request${r ? " from " + r.full_name : ""}`, "ok");
        }
        if (app.openId && p.new && p.new.id === app.openId && p.eventType === "UPDATE") renderDetailHeader();
      })
      .subscribe((status) => $("live").classList.toggle("is-on", status === "SUBSCRIBED"));
  }

  // ============================================================
  // Pipeline + list
  // ============================================================
  const OPEN = ["new", "contacted", "walkthrough", "estimate_sent"];
  function filtered() {
    const q = app.search.toLowerCase();
    return app.rows.filter((r) => {
      if (app.filter === "open" && !OPEN.includes(r.status)) return false;
      if (app.filter !== "open" && app.filter !== "all" && r.status !== app.filter) return false;
      if (!q) return true;
      return [r.full_name, r.phone, r.email, r.town_name, r.address, r.job_name].some((v) => String(v || "").toLowerCase().includes(q));
    });
  }

  function renderPipeline() {
    const count = (s) => app.rows.filter((r) => r.status === s).length;
    const items = [["open", "Open", app.rows.filter((r) => OPEN.includes(r.status)).length, "var(--white)"],
      ...STATUS.map(([k, l]) => [k, l, count(k), STATUS_COLOR[k]]), ["all", "All", app.rows.length, "var(--muted)"]];
    $("pipeline").innerHTML = items.map(([k, l, n, c]) =>
      `<button type="button" class="pipe${app.filter === k ? " is-on" : ""}" data-f="${k}" style="--c:${c}"><i></i>${l}<b>${n}</b></button>`).join("");
    const cur = items.find((i) => i[0] === app.filter);
    $("list-title").textContent = cur ? (cur[0] === "open" ? "Open requests" : cur[1]) : "Requests";
  }
  $("pipeline").addEventListener("click", (e) => {
    const b = e.target.closest("[data-f]"); if (!b) return;
    app.filter = b.dataset.f; renderPipeline(); renderList();
  });
  $("search").addEventListener("input", () => { app.search = $("search").value.trim(); renderList(); });

  function renderList() {
    const rows = filtered();
    if (!rows.length) {
      $("list").innerHTML = `<div class="list__empty">${app.rows.length ? "Nothing here." : "No requests yet. When someone sends one from the estimate page, it shows up here."}</div>`;
      return;
    }
    $("list").innerHTML = rows.map((r) => {
      const size = r.tier_name || (r.size_value ? Number(r.size_value).toLocaleString() + " sq ft" : "");
      const meta = [r.town_name || r.county, size, r.ballpark_low ? `${money(r.ballpark_low)} to ${money(r.ballpark_high)}` : ""].filter(Boolean).join(" · ");
      return `<button type="button" class="card${r.viewed_at ? "" : " is-unread"}${r.id === app.openId ? " is-on" : ""}" data-id="${r.id}">
        <div class="card__top">${r.viewed_at ? "" : '<span class="card__dot" title="New"></span>'}<span class="card__job">${esc(r.job_name || "Request")}</span><span class="pill s-${r.status}">${esc(STATUS_LABEL[r.status] || r.status)}</span><span class="card__when">${ago(r.created_at)}</span></div>
        <div class="card__name">${esc(r.full_name)}</div>
        <div class="card__meta">${esc(meta)}</div>
        ${r.message ? `<div class="card__msg">${esc(r.message)}</div>` : ""}
      </button>`;
    }).join("");
  }
  $("list").addEventListener("click", (e) => { const c = e.target.closest("[data-id]"); if (c) openRequest(c.dataset.id); });

  // ============================================================
  // Detail
  // ============================================================
  const row = () => app.rows.find((r) => r.id === app.openId);

  async function openRequest(id) {
    app.openId = id;
    history.replaceState(null, "", "#" + id);
    $("app").classList.add("is-detail");
    renderList();
    const r = row(); if (!r) return;
    $("detail-empty").hidden = true;
    const body = $("detail-body"); body.hidden = false;
    $("detail").scrollTop = 0;

    const size = r.tier_name || (r.size_value ? Number(r.size_value).toLocaleString() + " sq ft" : "Not given");
    const where = [r.town_name, r.county ? r.county + " County" : null, r.in_city_limits === true ? "inside city limits" : r.in_city_limits === false ? "outside city limits" : null].filter(Boolean).join(" · ");
    const mapUrl = r.address ? "https://maps.apple.com/?q=" + encodeURIComponent(r.address) : "";
    const tel = r.phone ? r.phone.replace(/[^\d+]/g, "") : "";

    body.innerHTML = `
      <button type="button" class="back" id="back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>All requests</button>
      <div class="d-head" id="d-head"></div>

      <div class="panel client">
        <span class="label">Client</span>
        <div>
          <div class="client__name">${esc(r.full_name)}</div>
          <div class="client__lines">
            ${r.phone ? `<span>${esc(r.phone)}</span>` : ""}${r.email ? `<span>${esc(r.email)}</span>` : ""}
            ${r.preferred_contact ? `<span class="pref">${esc(CONTACT[r.preferred_contact] || "")}</span>` : ""}
          </div>
        </div>
        <div class="client__actions">
          ${tel ? `<a class="btn btn-primary btn-sm" href="tel:${esc(tel)}" data-act="call">${icon("phone")}Call</a><a class="btn btn-ghost btn-sm" href="sms:${esc(tel)}" data-act="text">${icon("msg")}Text</a>` : ""}
          ${r.email ? `<a class="btn btn-ghost btn-sm" href="mailto:${esc(r.email)}?subject=${encodeURIComponent("Your " + (r.job_name || "project") + " estimate request")}" data-act="email">${icon("mail")}Email</a>` : ""}
        </div>
      </div>

      <div class="panel">
        <span class="label">Project</span>
        <dl class="facts">
          <div><dt>Ballpark shown</dt><dd class="range">${r.ballpark_low ? `${money(r.ballpark_low)} to ${money(r.ballpark_high)}` : "Not calculated"}</dd></div>
          <div><dt>Project</dt><dd>${esc(r.job_name || "Not given")}</dd></div>
          <div><dt>Size</dt><dd>${esc(size)}</dd></div>
          <div><dt>Finish</dt><dd>${esc(r.finish_name || "Not given")}</dd></div>
          <div><dt>Where</dt><dd>${esc(where || "Not given")}${r.distance_miles != null ? `<br><span class="muted">${r.distance_miles} mi from Eloy</span>` : ""}</dd></div>
          <div><dt>Address</dt><dd>${r.address ? `<a href="${mapUrl}" target="_blank" rel="noopener">${esc(r.address)}</a>` : "Not given"}</dd></div>
          <div><dt>Start</dt><dd>${esc(TIMELINE[r.timeline] || "Not given")}</dd></div>
          <div><dt>Paying with</dt><dd>${esc(PAY[r.payment_plan] || "Not given")}</dd></div>
        </dl>
      </div>

      ${r.message ? `<div class="panel"><span class="label">Their message</span><p class="message">${esc(r.message)}</p></div>` : ""}
      <div class="panel" id="photos-panel" ${r.photo_count ? "" : "hidden"}><span class="label">Photos</span><div class="photos" id="photos"></div></div>

      <div class="panel">
        <span class="label">Team notes</span>
        <div class="notes" id="notes"></div>
        <form class="note-form" id="note-form">
          <textarea class="input" id="note-text" placeholder="Called, left voicemail. Walkthrough Tuesday 9am." aria-label="Add a note"></textarea>
          <button class="btn btn-primary btn-sm" type="submit">Add note</button>
        </form>
      </div>

      <div class="panel"><span class="label">History</span><div class="timeline" id="timeline"></div></div>
      <button type="button" class="link" id="mark-unread" style="justify-self:start">Mark as unread</button>`;

    renderDetailHeader();
    $("back").addEventListener("click", closeDetail);
    body.querySelectorAll("[data-act]").forEach((a) => a.addEventListener("click", () => log("info", "team.contact." + a.dataset.act, "Contact tapped", null, r.id)));
    $("note-form").addEventListener("submit", addNote);
    $("mark-unread").addEventListener("click", markUnread);

    if (!r.viewed_at) {
      const now = new Date().toISOString();
      r.viewed_at = now; renderList();
      const { error } = await sb.from("requests").update({ viewed_at: now }).eq("id", r.id);
      if (error) log("error", "team.request.view", error.message, null, r.id);
    }
    log("info", "team.request.open", "Request opened", null, r.id);
    loadPhotos(r); loadNotes(r); loadTimeline(r);
  }

  function renderDetailHeader() {
    const r = row(); if (!r || !$("d-head")) return;
    $("d-head").innerHTML = `
      <span class="eyebrow">Request #${esc(r.id.slice(0, 6).toUpperCase())}</span>
      <h1>${esc(r.job_name || "Request")}${r.town_name ? " in " + esc(r.town_name) : ""}</h1>
      <div class="d-sub"><span>Received ${esc(stamp(r.created_at))}</span><span>${ago(r.created_at)}</span></div>
      <div class="statusbar" id="statusbar">${STATUS.map(([k, l]) => `<button type="button" data-s="${k}" style="--c:${STATUS_COLOR[k]}" class="${r.status === k ? "is-on" : ""}">${l}</button>`).join("")}</div>`;
    $("statusbar").addEventListener("click", (e) => { const b = e.target.closest("[data-s]"); if (b) setStatus(b.dataset.s); });
  }

  function closeDetail() {
    app.openId = null; history.replaceState(null, "", location.pathname);
    $("app").classList.remove("is-detail");
    $("detail-body").hidden = true; $("detail-empty").hidden = false;
    renderList();
  }

  async function setStatus(s) {
    const r = row(); if (!r || r.status === s) return;
    const prev = r.status;
    r.status = s; renderDetailHeader(); renderPipeline(); renderList();
    const { error } = await sb.from("requests").update({ status: s }).eq("id", r.id);
    if (error) {
      r.status = prev; renderDetailHeader(); renderPipeline(); renderList();
      toast("Couldn't change status: " + error.message, "error"); log("error", "team.status.fail", error.message, { to: s }, r.id);
      return;
    }
    toast(`Marked ${STATUS_LABEL[s]}`, "ok");
    log("ok", "team.status.change", `${prev} to ${s}`, { from: prev, to: s }, r.id);
    loadTimeline(r);
  }

  async function markUnread() {
    const r = row(); if (!r) return;
    const { error } = await sb.from("requests").update({ viewed_at: null }).eq("id", r.id);
    if (error) return toast("Couldn't update: " + error.message, "error");
    r.viewed_at = null; toast("Marked as unread"); closeDetail();
  }

  // ---------- Photos ----------
  async function loadPhotos(r) {
    if (!r.photo_count) return;
    const { data, error } = await sb.from("request_photos").select("storage_path").eq("request_id", r.id).order("created_at");
    if (error || !data || !data.length) return;
    const { data: urls, error: uErr } = await sb.storage.from("request-photos").createSignedUrls(data.map((p) => p.storage_path), 3600);
    if (uErr) { log("error", "team.photos.sign", uErr.message, null, r.id); return; }
    if (app.openId !== r.id) return;
    $("photos").innerHTML = urls.filter((u) => u.signedUrl).map((u) => `<button type="button" data-src="${esc(u.signedUrl)}"><img src="${esc(u.signedUrl)}" alt="Client photo" loading="lazy" /></button>`).join("");
    $("photos").onclick = (e) => { const b = e.target.closest("[data-src]"); if (b) openLightbox(b.dataset.src); };
  }
  function openLightbox(src) { const lb = $("lightbox"); lb.querySelector("img").src = src; lb.hidden = false; }
  $("lightbox").addEventListener("click", () => { $("lightbox").hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { $("lightbox").hidden = true; } });

  // ---------- Notes ----------
  async function loadNotes(r) {
    const { data, error } = await sb.from("request_notes").select("id, body, created_at, team_members(full_name)").eq("request_id", r.id).order("created_at");
    if (app.openId !== r.id) return;
    if (error) { $("notes").innerHTML = `<p class="muted">Couldn't load notes.</p>`; return; }
    $("notes").innerHTML = (data || []).map((n) => `<div class="note"><div class="note__by">${esc(n.team_members ? n.team_members.full_name : "Team")} · ${esc(stamp(n.created_at))}</div><div class="note__text">${esc(n.body)}</div></div>`).join("")
      || `<p class="muted" style="font-size:.88rem">No notes yet. Log calls, walkthrough times, and what the client said.</p>`;
  }
  async function addNote(e) {
    e.preventDefault();
    const r = row(), text = $("note-text").value.trim();
    if (!r || !text) return;
    const btn = e.target.querySelector("button"); btn.disabled = true;
    const { error } = await sb.from("request_notes").insert({ request_id: r.id, body: text });
    btn.disabled = false;
    if (error) { toast("Couldn't save note: " + error.message, "error"); log("error", "team.note.fail", error.message, null, r.id); return; }
    $("note-text").value = ""; toast("Note saved", "ok"); log("ok", "team.note.add", "Note added", null, r.id);
    r.note_count = (r.note_count || 0) + 1;
    loadNotes(r);
  }

  // ---------- History: received, emails, status changes ----------
  async function loadTimeline(r) {
    const [ev, msgs] = await Promise.all([
      sb.from("request_events").select("kind, from_value, to_value, created_at, team_members(full_name)").eq("request_id", r.id),
      sb.from("request_messages").select("kind, to_email, status, error, created_at").eq("request_id", r.id),
    ]);
    if (app.openId !== r.id) return;
    const items = [{ at: r.created_at, c: "var(--orange)", t: "Request received from the website", s: r.photo_count ? `${r.photo_count} photo${r.photo_count > 1 ? "s" : ""} attached` : "" }];
    (msgs.data || []).forEach((m) => items.push({
      at: m.created_at, c: m.status === "failed" ? "var(--orange)" : "var(--blue)", fail: m.status === "failed",
      t: m.kind === "team_alert" ? "Team alert emailed" : m.kind === "confirmation" ? "Confirmation emailed to client" : "Email sent",
      s: m.status === "failed" ? "Failed: " + (m.error || "unknown") : m.to_email,
    }));
    (ev.data || []).forEach((e) => {
      if (e.kind !== "status") return;
      items.push({ at: e.created_at, c: STATUS_COLOR[e.to_value], t: `${STATUS_LABEL[e.from_value] || e.from_value} → ${STATUS_LABEL[e.to_value] || e.to_value}`, s: e.team_members ? "by " + e.team_members.full_name : "" });
    });
    items.sort((a, b) => new Date(b.at) - new Date(a.at));
    $("timeline").innerHTML = items.map((i) => `<div class="tl${i.fail ? " is-fail" : ""}" style="--c:${i.c}"><i></i><div><b>${esc(i.t)}</b><span>${esc(stamp(i.at))}${i.s ? " · " + esc(i.s) : ""}</span></div></div>`).join("");
  }

  // ---------- Icons ----------
  function icon(n) {
    const p = {
      phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',
      msg: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
      mail: '<path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M22 6l-10 7L2 6"/>',
    }[n];
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
  }

  // ---------- Start ----------
  if (!sb) { document.body.innerHTML = "<p style='padding:2rem'>Couldn't load. Check your connection and refresh.</p>"; return; }
  sb.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT") showLogin(); });
  boot();
})();
