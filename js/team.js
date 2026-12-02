/* ============================================================
   RF Command: team login + CRM
   Login: email -> emailed code (team-auth function) -> signed in on this device.
   CRM: stats, list or board, drag to change status, swipe on phone,
   quick actions, detail drawer, notes, history, photos, shortcuts.
   ============================================================ */
(function () {
  const { sb, log, SUPABASE_URL, SUPABASE_KEY } = window.RF || {};
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => (n == null ? "" : "$" + Math.round(Number(n)).toLocaleString("en-US"));
  const kmoney = (n) => (n >= 1e6 ? "$" + (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e3 ? "$" + Math.round(n / 1e3) + "K" : "$" + Math.round(n));
  const store = { get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} } };

  const STATUS = [
    ["new", "New"], ["contacted", "Contacted"], ["walkthrough", "Walkthrough"],
    ["estimate_sent", "Estimate sent"], ["won", "Won"], ["lost", "Lost"], ["archived", "Archived"],
  ];
  const STATUS_LABEL = Object.fromEntries(STATUS);
  const STATUS_COLOR = { new: "var(--orange)", contacted: "var(--blue-hover)", walkthrough: "#8fa6ff", estimate_sent: "var(--warm-muted)", won: "var(--green)", lost: "var(--muted)", archived: "var(--steel-3)" };
  const NEXT = { new: "contacted", contacted: "walkthrough", walkthrough: "estimate_sent", estimate_sent: "won" };
  const OPEN = ["new", "contacted", "walkthrough", "estimate_sent"];
  const BOARD_COLS = ["new", "contacted", "walkthrough", "estimate_sent", "won", "lost"];
  const TIMELINE = { asap: "As soon as possible", "1-3": "1 to 3 months", "3-6": "3 to 6 months", "6plus": "6+ months", exploring: "Still deciding" };
  const PAY = { cash: "Cash or check", financing: "Payment plan or financing", assistance: "Assistance program", insurance: "Insurance claim", unsure: "Not sure yet" };
  const CONTACT = { call: "Prefers a call", text: "Prefers a text", email: "Prefers email" };

  const app = { me: null, rows: [], filter: "open", search: "", openId: null, channel: null, view: store.get("rf-view") === "board" ? "board" : "list", cursor: -1, firstPaint: true };
  const isPhone = () => window.matchMedia("(max-width: 760px)").matches;

  // ---------- Toasts (with optional Undo) ----------
  function toast(msg, kind, undo) {
    const t = document.createElement("div");
    t.className = "toast" + (kind ? " is-" + kind : "");
    t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button" class="toast__undo">Undo</button>' : ""}`;
    if (undo) t.querySelector("button").onclick = () => { undo(); t.remove(); };
    $("toasts").appendChild(t);
    setTimeout(() => { t.classList.add("is-out"); setTimeout(() => t.remove(), 300); }, undo ? 6000 : 3800);
  }

  function ago(iso) {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    if (s < 86400 * 7) return Math.floor(s / 86400) + "d ago";
    return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
  const stamp = (iso) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const telOf = (r) => (r.phone ? r.phone.replace(/[^\d+]/g, "") : "");

  // ============================================================
  // Login
  // ============================================================
  const loginMsg = $("login-msg");
  function say(msg, error) { loginMsg.textContent = msg; loginMsg.hidden = !msg; loginMsg.classList.toggle("is-error", Boolean(error)); }
  function showStep(id) { ["login-pass", "login-email", "login-code"].forEach((f) => ($(f).hidden = f !== id)); }
  function showLogin() { $("app").hidden = true; $("login").hidden = false; showStep("login-pass"); setTimeout(() => ($("email").value ? $("password") : $("email")).focus(), 50); }

  // Show / hide password buttons
  document.querySelectorAll(".pw__toggle").forEach((b) => b.addEventListener("click", () => {
    const inp = $(b.dataset.for), show = inp.type === "password";
    inp.type = show ? "text" : "password"; b.textContent = show ? "Hide" : "Show";
  }));

  // ---- Email + password (main way in) ----
  $("login-pass").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("email").value.trim().toLowerCase(), password = $("password").value;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return say("Enter your work email.", true);
    if (!password) return say("Enter your password, or get a code by email.", true);
    const btn = $("pass-signin"); btn.disabled = true; btn.textContent = "Signing in…"; say("");
    const { error } = await sb.auth.signInWithPassword({ email, password });
    btn.disabled = false; btn.textContent = "Sign in";
    if (error) { log("warn", "team.login.password.fail", error.message); $("password").value = ""; return say("That email and password didn't match. Try again, or get a code by email.", true); }
    log("ok", "team.login.password", "Signed in with password");
    boot();
  });

  // ---- Code by email (first time, or forgot password) ----
  $("use-code").addEventListener("click", () => { say(""); $("email2").value = $("email").value; showStep("login-email"); $("email2").focus(); });
  $("use-pass").addEventListener("click", () => { say(""); $("email").value = $("email2").value || $("email").value; showStep("login-pass"); $("email").focus(); });

  async function sendCode(email) {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/team-auth`, {
      method: "POST", headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY }, body: JSON.stringify({ email }),
    });
    return res.json().catch(() => ({ ok: false, message: "Couldn't reach the server." }));
  }
  $("login-email").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("email2").value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return say("Enter a valid email.", true);
    const btn = $("send-code"); btn.disabled = true; btn.textContent = "Sending…"; say("");
    const r = await sendCode(email);
    btn.disabled = false; btn.textContent = "Send code";
    log("info", "team.login.request", r.ok ? "Code requested" : "Code request failed");
    if (!r.ok) return say(r.message || "Couldn't send a code.", true);
    $("code-email").textContent = email;
    showStep("login-code");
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
    say(""); log("ok", "team.login.done", "Signed in with code"); boot();
  });
  $("code-back").addEventListener("click", () => { say(""); showStep("login-email"); $("email2").focus(); });
  $("code-resend").addEventListener("click", async () => {
    const r = await sendCode($("code-email").textContent);
    say(r.ok ? "New code sent." : r.message || "Couldn't send a code.", !r.ok);
  });

  // ---- Set or change password (after signing in) ----
  function openPassSheet(first) {
    $("pass-title").textContent = first ? "Set your password" : "Change your password";
    $("pass-why").textContent = first
      ? "Next time, sign in with your email and password. Your iPad or phone can save it and fill it with Face ID."
      : "Pick a new password. Your device will offer to update the saved one.";
    $("pass-later").textContent = first ? "Later" : "Cancel";
    $("pass-user").value = app.me ? app.me.email : "";
    $("new-password").value = ""; $("pass-msg").hidden = true;
    $("pass-sheet").hidden = false;
    setTimeout(() => $("new-password").focus(), 50);
  }

  $("pass-later").addEventListener("click", () => { $("pass-sheet").hidden = true; log("info", "team.password.later", "Skipped"); });
  $("pass-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = $("new-password").value;
    const msg = $("pass-msg");
    if (pw.length < 10) { msg.textContent = "Use at least 10 characters."; msg.hidden = false; return; }
    const btn = $("pass-save"); btn.disabled = true; btn.textContent = "Saving…";
    const { error } = await sb.auth.updateUser({ password: pw });
    btn.disabled = false; btn.textContent = "Save password";
    if (error) {
      msg.textContent = /reauth|recent/i.test(error.message) ? "For safety, sign out and back in with a code, then set your password." : "Couldn't save: " + error.message;
      msg.hidden = false; log("error", "team.password.fail", error.message); return;
    }
    await sb.rpc("mark_password_set");
    if (app.me) app.me.has_password = true;
    $("pass-sheet").hidden = true;
    toast("Password saved. Use it next time you sign in.", "ok");
    log("ok", "team.password.set", "Password set");
  });


  // ---------- Login background: grid-locked light streaks (same as the homepage hero) ----------
  (function loginStreaks() {
    const fx = $("login-fx");
    if (!fx || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const CELL = 80;
    const spawn = (row, delay) => {
      const line = document.createElement("span");
      line.className = "warp-line";
      line.style.top = row * CELL - 0.5 + "px";
      line.style.setProperty("--delay", delay + "ms");
      fx.appendChild(line);
      setTimeout(() => line.remove(), 3200 + delay);
    };
    const firePair = () => {
      if ($("login").hidden) return;
      const maxRow = Math.max(4, Math.floor((fx.clientHeight || innerHeight) * 0.85 / CELL) - 1);
      const top = 1 + Math.floor(Math.random() * Math.max(1, Math.floor(maxRow * 0.4)));
      let bot = Math.floor(maxRow * 0.55) + Math.floor(Math.random() * Math.max(1, maxRow - Math.floor(maxRow * 0.55)));
      if (bot <= top) bot = Math.min(maxRow, top + 2);
      spawn(top, 0); spawn(bot, 480);
    };
    setTimeout(firePair, 700);
    setInterval(firePair, 2600);
  })();

  // ============================================================
  // Boot
  // ============================================================
  async function boot() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return showLogin();
    const { data: me, error } = await sb.from("team_members").select("id, full_name, role, email, has_password, title, phone, avatar_path, created_at").eq("id", session.user.id).maybeSingle();
    if (error || !me) {
      await sb.auth.signOut(); showLogin(); say("This account isn't on the team. Ask an owner to add you.", true);
      log("warn", "team.login.denied", "Signed in but not on team"); return;
    }
    app.me = me;
    $("login").hidden = true; $("app").hidden = false;
    paintMe();
    sb.rpc("touch_last_seen");
    setView(app.view, true);
    await loadRows();
    subscribe();
    if (isPhone() && !store.get("rf-swipe-tip")) { $("swipe-tip").hidden = false; store.set("rf-swipe-tip", "1"); }
    const hash = location.hash.slice(1);
    if (hash === "review") { app.filter = "review"; renderPipeline(); renderList(); const rv = app.rows.filter((r) => r.review_estimate_id); if (rv.length === 1) openRequest(rv[0].id); }
    else if (hash && app.rows.some((r) => r.id === hash)) openRequest(hash);
    log("ok", "team.inbox.open", "Inbox loaded", { requests: app.rows.length, view: app.view });
    if (!me.has_password) setTimeout(() => openPassSheet(true), 600);
  }

  // ---------- Account menu ----------
  $("me-btn").addEventListener("click", (e) => { e.stopPropagation(); const m = $("me-menu"); m.hidden = !m.hidden; $("me-btn").setAttribute("aria-expanded", String(!m.hidden)); });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#me-menu")) { $("me-menu").hidden = true; $("me-btn").setAttribute("aria-expanded", "false"); }
    if (!e.target.closest("#status-pop") && !e.target.closest("[data-qa=move]")) $("status-pop").hidden = true;
  });
  $("sign-out").addEventListener("click", async () => {
    log("info", "team.signout", "Signed out");
    if (app.channel) sb.removeChannel(app.channel);
    await sb.auth.signOut(); location.hash = ""; location.reload();
  });
  $("shortcuts-btn").addEventListener("click", () => { $("me-menu").hidden = true; $("keys").hidden = false; });
  $("keys-close").addEventListener("click", () => { $("keys").hidden = true; });
  $("keys").addEventListener("click", (e) => { if (e.target.id === "keys") $("keys").hidden = true; });


  // ============================================================
  // Account: profile + team
  // ============================================================
  const ROLE = { owner: "Owner", admin: "Admin", crew: "Crew" };
  const isAdmin = () => app.me && ["owner", "admin"].includes(app.me.role);
  const initials = (n) => String(n || "?").split(" ").filter(Boolean).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  const avatarCache = {};
  async function avatarUrl(path) {
    if (!path) return null;
    if (avatarCache[path]) return avatarCache[path];
    const { data } = await sb.storage.from("avatars").createSignedUrl(path, 86400);
    return (avatarCache[path] = data ? data.signedUrl : null);
  }
  async function paintAvatar(el, person) {
    if (!el) return;
    const url = await avatarUrl(person.avatar_path);
    el.innerHTML = url ? `<img src="${esc(url)}" alt="" />` : `<span>${esc(initials(person.full_name))}</span>`;
    el.classList.toggle("has-photo", Boolean(url));
  }
  async function paintMe() {
    const me = app.me;
    $("me-name").textContent = me.full_name;
    $("me-role").textContent = [me.title, ROLE[me.role]].filter(Boolean).join(" · ");
    const url = await avatarUrl(me.avatar_path);
    $("me-btn").innerHTML = url ? `<img src="${esc(url)}" alt="" />` : `<span id="me-initials">${esc(initials(me.full_name))}</span>`;
    $("me-btn").classList.toggle("has-photo", Boolean(url));
    paintAvatar($("me-avatar-menu"), me);
    $("team-btn").hidden = !isAdmin(); $("team-tab").hidden = !isAdmin();
  }

  function openAcct(tab) {
    $("me-menu").hidden = true;
    fillProfile();
    switchTab(tab || "profile");
    $("acct-scrim").hidden = false; $("acct").hidden = false;
    requestAnimationFrame(() => $("acct").classList.add("is-open"));
    log("info", "team.account.open", tab || "profile");
  }
  function closeAcct() {
    $("acct").classList.remove("is-open"); $("acct-scrim").hidden = true;
    setTimeout(() => { $("acct").hidden = true; }, 320);
  }
  function switchTab(tab) {
    document.querySelectorAll(".acct__tab").forEach((t) => t.classList.toggle("is-on", t.dataset.tab === tab));
    $("pane-profile").hidden = tab !== "profile"; $("pane-team").hidden = tab !== "team";
    if (tab === "team") loadRoster();
  }
  $("profile-btn").addEventListener("click", () => openAcct("profile"));
  $("team-btn").addEventListener("click", () => openAcct("team"));
  $("acct-close").addEventListener("click", closeAcct);
  $("acct-scrim").addEventListener("click", closeAcct);
  document.querySelectorAll(".acct__tab").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));

  // ---------- Profile ----------
  function fillProfile() {
    const me = app.me;
    $("prof-display-name").textContent = me.full_name;
    $("prof-display-title").textContent = me.title || "Add your title";
    $("prof-role").textContent = ROLE[me.role] || me.role; $("prof-role").dataset.role = me.role;
    $("prof-since").textContent = me.created_at ? "Team since " + new Date(me.created_at).toLocaleDateString("en-US", { month: "short", year: "numeric" }) : "";
    $("prof-name").value = me.full_name || ""; $("prof-title").value = me.title || "";
    $("prof-phone").value = me.phone || ""; $("prof-email").value = me.email || "";
    $("sec-pass-state").textContent = me.has_password ? "Set. Your device can fill it in." : "Not set yet. You sign in with email codes.";
    $("sec-pass-btn").textContent = me.has_password ? "Change" : "Set password";
    $("prof-remove-photo").hidden = !me.avatar_path;
    paintAvatar($("prof-avatar"), me);
  }
  $("prof-phone").addEventListener("input", (e) => {
    const d = e.target.value.replace(/\D/g, "").replace(/^1(?=\d{10})/, "").slice(0, 10);
    e.target.value = d.length > 6 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d.length > 3 ? `(${d.slice(0, 3)}) ${d.slice(3)}` : d;
  });
  async function saveProfile(avatarPath) {
    const me = app.me;
    const name = $("prof-name").value.trim();
    if (!name) { toast("Add your name.", "error"); return false; }
    const path = avatarPath === undefined ? me.avatar_path : avatarPath;
    const { error } = await sb.rpc("update_my_profile", { p_full_name: name, p_title: $("prof-title").value.trim(), p_phone: $("prof-phone").value.trim(), p_avatar_path: path || null });
    if (error) { toast("Couldn't save: " + error.message, "error"); log("error", "team.profile.fail", error.message); return false; }
    Object.assign(me, { full_name: name, title: $("prof-title").value.trim() || null, phone: $("prof-phone").value.trim() || null, avatar_path: path || null });
    paintMe(); fillProfile();
    return true;
  }
  $("prof-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("prof-save"); btn.disabled = true; btn.textContent = "Saving…";
    const ok = await saveProfile();
    btn.disabled = false; btn.textContent = "Save profile";
    if (ok) { toast("Profile saved", "ok"); log("ok", "team.profile.save", "Profile saved"); }
  });

  // Photo: square crop to 512px on the device, then upload to your own private folder
  $("prof-file").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0]; e.target.value = "";
    if (!f) return;
    const holder = $("prof-avatar"); holder.classList.add("is-busy");
    try {
      const blob = await squareCrop(f, 512);
      const path = `${app.me.id}/${Date.now()}.jpg`;
      const up = await sb.storage.from("avatars").upload(path, blob, { contentType: "image/jpeg" });
      if (up.error) throw up.error;
      const old = app.me.avatar_path;
      if (await saveProfile(path)) {
        if (old) sb.storage.from("avatars").remove([old]);
        toast("Photo updated", "ok"); log("ok", "team.profile.photo", "Photo updated");
      }
    } catch (err) { toast("Couldn't upload photo: " + (err.message || err), "error"); log("error", "team.profile.photo.fail", String(err.message || err)); }
    holder.classList.remove("is-busy");
  });
  $("prof-remove-photo").addEventListener("click", async () => {
    const old = app.me.avatar_path;
    if (await saveProfile(null)) { if (old) sb.storage.from("avatars").remove([old]); toast("Photo removed"); }
  });
  function squareCrop(file, size) {
    return new Promise((resolve, reject) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        const s = Math.min(img.width, img.height), c = document.createElement("canvas");
        c.width = c.height = size;
        c.getContext("2d").drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        c.toBlob((b) => { URL.revokeObjectURL(url); b ? resolve(b) : reject(new Error("Couldn't read that image")); }, "image/jpeg", 0.88);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Couldn't read that image")); };
      img.src = url;
    });
  }
  $("sec-pass-btn").addEventListener("click", () => openPassSheet(!app.me.has_password));
  $("sec-signout").addEventListener("click", () => $("sign-out").click());

  // ---------- Team (owners and admins) ----------
  async function loadRoster() {
    $("roster").innerHTML = '<span class="skel"></span>';
    const { data, error } = await sb.from("team_roster").select("*").order("active", { ascending: false }).order("full_name");
    if (error) { $("roster").innerHTML = `<p class="muted">Couldn't load the team.</p>`; return; }
    $("roster-count").textContent = `· ${data.filter((p) => p.active).length} active`;
    $("roster").innerHTML = data.map((p, i) => {
      const me = p.email === app.me.email;
      const status = !p.active ? ["Removed", "off"] : !p.has_signed_in ? ["Invited, hasn't signed in", "wait"] : ["Active" + (p.last_seen_at ? " · seen " + ago(p.last_seen_at) : ""), "on"];
      return `<div class="person${p.active ? "" : " is-off"}" style="--i:${i}">
        <span class="avatar avatar--md" data-av="${esc(p.avatar_path || "")}" data-name="${esc(p.full_name)}"></span>
        <div class="person__id"><b>${esc(p.full_name)}${me ? ' <em>you</em>' : ""}</b><span>${esc([p.title, p.email].filter(Boolean).join(" · "))}</span>
          <span class="person__status s-${status[1]}"><i></i>${esc(status[0])}</span></div>
        <span class="role-pill" data-role="${esc(p.role)}">${esc(ROLE[p.role] || p.role)}</span>
        ${me ? "" : `<button type="button" class="btn btn-ghost btn-sm person__act" data-email="${esc(p.email)}" data-active="${p.active}">${p.active ? "Remove" : "Restore"}</button>`}
      </div>`;
    }).join("");
    $("roster").querySelectorAll("[data-av]").forEach((el) => paintAvatar(el, { avatar_path: el.dataset.av || null, full_name: el.dataset.name }));
  }
  $("roster").addEventListener("click", async (e) => {
    const b = e.target.closest(".person__act"); if (!b) return;
    const active = b.dataset.active === "true";
    if (active && b.dataset.confirm !== "1") { b.dataset.confirm = "1"; b.textContent = "Tap again to remove"; b.classList.add("is-danger"); setTimeout(() => { if (b.isConnected) { b.dataset.confirm = ""; b.textContent = "Remove"; b.classList.remove("is-danger"); } }, 4000); return; }
    const { error } = await sb.rpc("set_member_active", { p_email: b.dataset.email, p_active: !active });
    if (error) return toast(error.message, "error");
    toast(active ? "Removed. They can't sign in anymore." : "Restored", "ok");
    log("ok", "team.member." + (active ? "remove" : "restore"), b.dataset.email);
    loadRoster();
  });
  $("invite-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("inv-name").value.trim(), email = $("inv-email").value.trim().toLowerCase(), role = $("inv-role").value;
    if (!name) return toast("Add their name.", "error");
    if (!/^[^@\s]+@rodriguezforge\.com$/.test(email)) return toast("Use their @rodriguezforge.com email.", "error");
    if (role === "owner" && app.me.role !== "owner") return toast("Only an owner can add an owner.", "error");
    const btn = $("inv-save"); btn.disabled = true;
    const { error } = await sb.from("team_invites").insert({ email, full_name: name, title: $("inv-title").value.trim() || null, role });
    btn.disabled = false;
    if (error) return toast(/duplicate|unique/i.test(error.message) ? "That email is already on the team." : "Couldn't add: " + error.message, "error");
    toast(`${name.split(" ")[0]} added. They can sign in with an email code now.`, "ok");
    log("ok", "team.member.add", email, { role });
    e.target.reset(); loadRoster();
  });

  // ============================================================
  // Data
  // ============================================================
  async function loadRows() {
    const { data, error } = await sb.from("inbox_requests").select("*").order("created_at", { ascending: false }).limit(500);
    if (error) { toast("Couldn't load requests: " + error.message, "error"); log("error", "team.inbox.load", error.message); return; }
    app.rows = data || [];
    renderAll();
  }
  function subscribe() {
    app.channel = sb.channel("inbox")
      .on("postgres_changes", { event: "*", schema: "public", table: "requests" }, async (p) => {
        await loadRows();
        if (p.eventType === "INSERT") {
          const r = app.rows.find((x) => x.id === p.new.id);
          toast(`New request${r ? " from " + r.full_name : ""}`, "ok");
          flash(p.new.id);
        }
        if (app.openId && p.new && p.new.id === app.openId) renderDetailHeader();
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "estimates" }, async (p) => {
        if (p.new && p.new.status === "review" && (!p.old || p.old.status !== "review")) {
          await loadRows();
          const r = app.rows.find((x) => x.id === p.new.request_id);
          toast(`Estimate to review${r ? ": " + r.full_name : ""}`, "ok");
          if (r) flash(r.id);
        }
      })
      .subscribe((status) => $("live").classList.toggle("is-on", status === "SUBSCRIBED"));
  }
  function flash(id) { requestAnimationFrame(() => document.querySelectorAll(`[data-id="${id}"]`).forEach((el) => { el.classList.add("is-flash"); setTimeout(() => el.classList.remove("is-flash"), 1600); })); }

  function renderAll() { renderStats(); renderPipeline(); renderList(); renderBoard(); app.firstPaint = false; }

  // ============================================================
  // Stats strip
  // ============================================================
  function renderStats() {
    const now = Date.now(), week = now - 7 * 864e5;
    const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
    const mid = (r) => (Number(r.ballpark_low || 0) + Number(r.ballpark_high || 0)) / 2;
    const open = app.rows.filter((r) => OPEN.includes(r.status));
    const newWeek = app.rows.filter((r) => new Date(r.created_at).getTime() > week).length;
    const unread = app.rows.filter((r) => !r.viewed_at && r.status !== "archived").length;
    const wonMonth = app.rows.filter((r) => r.status === "won" && new Date(r.updated_at || r.created_at) >= monthStart);
    const pipeline = open.reduce((a, r) => a + mid(r), 0);
    const tiles = [
      ["New this week", newWeek, unread ? `${unread} unread` : "All caught up", unread ? "var(--orange)" : "var(--muted)", "new"],
      ["Open leads", open.length, "Not won or lost yet", "var(--blue-hover)", "open"],
      ["Pipeline value", pipeline ? kmoney(pipeline) : "$0", "Middle of open ballparks", "var(--warm)", "open"],
      ["Won this month", wonMonth.length, wonMonth.length ? kmoney(wonMonth.reduce((a, r) => a + mid(r), 0)) + " in work" : "Let's go get one", "var(--green)", "won"],
    ];
    $("stats").innerHTML = tiles.map(([k, v, s, c, f]) => `<button type="button" class="stat" data-f="${f}" style="--c:${c}"><span class="stat__k">${k}</span><b class="stat__v">${esc(v)}</b><span class="stat__s">${esc(s)}</span></button>`).join("");
  }
  $("stats").addEventListener("click", (e) => { const b = e.target.closest("[data-f]"); if (!b) return; app.filter = b.dataset.f; if (app.view === "board") setView("list"); renderPipeline(); renderList(); });

  // ============================================================
  // View switch
  // ============================================================
  function setView(v, quiet) {
    app.view = v; store.set("rf-view", v);
    document.querySelectorAll(".views__btn").forEach((b) => { const on = b.dataset.view === v; b.classList.toggle("is-on", on); b.setAttribute("aria-selected", String(on)); });
    $("app").classList.toggle("is-board", v === "board");
    $("board").hidden = v !== "board";
    if (v === "board") renderBoard();
    if (!quiet) log("info", "team.view", v);
  }
  document.querySelectorAll(".views__btn").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));

  // ============================================================
  // Pipeline + list
  // ============================================================
  function filtered() {
    const q = app.search.toLowerCase();
    return app.rows.filter((r) => {
      if (app.filter === "review") { if (!r.review_estimate_id) return false; }
      else if (app.filter === "open" && !OPEN.includes(r.status)) return false;
      else if (app.filter !== "open" && app.filter !== "all" && r.status !== app.filter) return false;
      if (!q) return true;
      return hay(r).includes(q);
    });
  }
  const hay = (r) => [r.full_name, r.phone, String(r.phone || "").replace(/\D/g, ""), r.email, r.town_name, r.county, r.address, r.job_name, r.tier_name, r.finish_name, r.message, STATUS_LABEL[r.status]].map((v) => String(v || "")).join(" ").toLowerCase();
  function searchHit(r) {
    const q = app.search.toLowerCase();
    return !q || hay(r).includes(q);
  }

  function renderPipeline() {
    const count = (s) => app.rows.filter((r) => r.status === s).length;
    const nReview = app.rows.filter((r) => r.review_estimate_id).length;
    const items = [...(nReview || app.filter === "review" ? [["review", "To review", nReview, "var(--orange)"]] : []), ["open", "Open", app.rows.filter((r) => OPEN.includes(r.status)).length, "var(--white)"],
      ...STATUS.map(([k, l]) => [k, l, count(k), STATUS_COLOR[k]]), ["all", "All", app.rows.length, "var(--muted)"]];
    $("pipeline").innerHTML = items.map(([k, l, n, c]) => `<button type="button" class="pipe${app.filter === k ? " is-on" : ""}" data-f="${k}" style="--c:${c}"><i></i>${l}<b>${n}</b></button>`).join("");
    const cur = items.find((i) => i[0] === app.filter);
    $("list-title").textContent = cur ? (cur[0] === "open" ? "Open requests" : cur[0] === "review" ? "Estimates waiting on you" : cur[1]) : "Requests";
  }
  $("pipeline").addEventListener("click", (e) => { const b = e.target.closest("[data-f]"); if (!b) return; app.filter = b.dataset.f; app.cursor = -1; renderPipeline(); renderList(); });
  $("search").addEventListener("input", () => {
    app.search = $("search").value.trim(); app.cursor = -1;
    if (app.search && app.filter !== "all") { app.filter = "all"; renderPipeline(); }
    renderList(); renderBoard();
    const n = app.search ? app.rows.filter((r) => hay(r).includes(app.search.toLowerCase())).length : 0;
    $("search-count").hidden = !app.search; $("search-count").textContent = n + (n === 1 ? " match" : " matches");
  });

  function hl(text) {
    const s = esc(text); const q = app.search.trim();
    if (!q) return s;
    const re = new RegExp("(" + esc(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "ig");
    return s.replace(re, "<mark>$1</mark>");
  }
  function sizeOf(r) { return r.tier_name || (r.size_value ? Number(r.size_value).toLocaleString() + " sq ft" : ""); }

  function quickActions(r) {
    const tel = telOf(r);
    const next = NEXT[r.status];
    return `<div class="qa">
      ${tel ? `<a class="qa__btn" href="tel:${esc(tel)}" data-qa="call" title="Call">${icon("phone")}</a><a class="qa__btn" href="sms:${esc(tel)}" data-qa="text" title="Text">${icon("msg")}</a>` : ""}
      ${next ? `<button type="button" class="qa__btn qa__next" data-qa="next" title="Move to ${esc(STATUS_LABEL[next])}">${icon("arrow")}<span>${esc(STATUS_LABEL[next])}</span></button>` : ""}
      <button type="button" class="qa__btn" data-qa="move" title="Change status">${icon("dots")}</button>
    </div>`;
  }

  function cardHTML(r, i, compact) {
    const meta = [r.town_name || r.county, sizeOf(r), r.ballpark_low ? `${money(r.ballpark_low)} to ${money(r.ballpark_high)}` : ""].filter(Boolean).join(" · ");
    return `<div class="card${r.viewed_at ? "" : " is-unread"}${r.id === app.openId ? " is-on" : ""}${app.firstPaint ? " is-enter" : ""}" data-id="${r.id}" tabindex="0" role="button" style="--i:${Math.min(i, 12)}">
      <div class="card__swipe card__swipe--next">${icon("arrow")}<span>${esc(STATUS_LABEL[NEXT[r.status]] || "")}</span></div>
      <div class="card__swipe card__swipe--arch">${icon("archive")}<span>Archive</span></div>
      <div class="card__face">
        <div class="card__top">${r.viewed_at ? "" : '<span class="card__dot" title="New"></span>'}<span class="card__job">${esc(r.job_name || "Request")}</span>${compact ? "" : `<span class="pill s-${r.status}">${esc(STATUS_LABEL[r.status] || r.status)}</span>`}<span class="card__when">${ago(r.created_at)}</span></div>
        <div class="card__name">${hl(r.full_name)}</div>
        ${r.review_estimate_id ? `<div class="card__review">${icon("check")}<span><b>Review ${money(r.review_total)}</b>${r.review_by ? " from " + esc(String(r.review_by).split(" ")[0]) : ""}${r.review_at ? " · " + ago(r.review_at) : ""}</span></div>` : ""}
        <div class="card__meta">${hl(meta)}</div>
        ${r.message && !compact ? `<div class="card__msg">${hl(r.message)}</div>` : ""}
        ${quickActions(r)}
      </div>
    </div>`;
  }

  function renderList() {
    const rows = filtered();
    const nReview = app.rows.filter((r) => r.review_estimate_id).length;
    const banner = nReview && app.filter !== "review" ? `<button type="button" class="review-banner" data-review-all>${icon("check")}<span><b>${nReview} estimate${nReview === 1 ? "" : "s"} waiting on you.</b> Sent from the field. Check and send.</span>${icon("arrow")}</button>` : "";
    if (!rows.length) {
      $("list").innerHTML = banner + `<div class="list__empty">${app.filter === "review" ? "Nothing waiting on you. Estimates Albert sends from the field show up here." : app.rows.length ? "Nothing here." : "No requests yet. When someone sends one from the estimate page, it shows up here."}</div>`;
      return;
    }
    $("list").innerHTML = banner + rows.map((r, i) => cardHTML(r, i)).join("");
    if (app.cursor >= 0) markCursor();
  }

  // ============================================================
  // Board (drag a card to another column)
  // ============================================================
  function renderBoard() {
    if (app.view !== "board") return;
    $("board").innerHTML = BOARD_COLS.map((s) => {
      const rows = app.rows.filter((r) => r.status === s && searchHit(r));
      const val = rows.reduce((a, r) => a + (Number(r.ballpark_low || 0) + Number(r.ballpark_high || 0)) / 2, 0);
      return `<div class="col" data-col="${s}" style="--c:${STATUS_COLOR[s]}">
        <div class="col__head"><i></i><span>${esc(STATUS_LABEL[s])}</span><b>${rows.length}</b>${val ? `<em>${kmoney(val)}</em>` : ""}</div>
        <div class="col__body">${rows.map((r, i) => cardHTML(r, i, true)).join("") || '<p class="col__empty">Drop here</p>'}</div>
      </div>`;
    }).join("");
  }

  // ---------- Pointer handling: tap to open, drag on board, swipe on phone list ----------
  let drag = null;
  function onPointerDown(e) {
    const card = e.target.closest(".card");
    if (!card || e.button > 0 || e.target.closest(".qa")) return;
    drag = { card, id: card.dataset.id, x0: e.clientX, y0: e.clientY, mode: null, pointer: e.pointerType, timer: null, moved: false };
    if (app.view === "board" && e.pointerType !== "mouse") {
      drag.timer = setTimeout(() => { if (drag && !drag.moved) startBoardDrag(e); }, 280); // long press on touch
    }
  }
  function onPointerMove(e) {
    if (!drag) return;
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.mode) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      drag.moved = true; clearTimeout(drag.timer);
      if (app.view === "board" && drag.pointer === "mouse") startBoardDrag(e);
      else if (app.view === "list" && drag.pointer !== "mouse" && Math.abs(dx) > Math.abs(dy) * 1.3) { drag.mode = "swipe"; drag.card.classList.add("is-swiping"); }
      else { drag = null; return; }
    }
    if (drag.mode === "swipe") {
      e.preventDefault();
      const r = app.rows.find((x) => x.id === drag.id);
      const lim = NEXT[r && r.status] ? 140 : 0;
      const x = Math.max(-140, Math.min(lim, dx));
      drag.dx = x;
      drag.card.querySelector(".card__face").style.transform = `translateX(${x}px)`;
      drag.card.classList.toggle("is-swipe-next", x > 80);
      drag.card.classList.toggle("is-swipe-arch", x < -80);
    } else if (drag.mode === "board") {
      e.preventDefault();
      drag.ghost.style.transform = `translate(${e.clientX - drag.offX}px, ${e.clientY - drag.offY}px) rotate(2deg)`;
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const col = under && under.closest(".col");
      document.querySelectorAll(".col").forEach((c) => c.classList.toggle("is-over", c === col));
      drag.overCol = col ? col.dataset.col : null;
      // auto scroll the board sideways near the edges
      const b = $("board"), rb = b.getBoundingClientRect();
      if (e.clientX > rb.right - 40) b.scrollLeft += 14; else if (e.clientX < rb.left + 40) b.scrollLeft -= 14;
    }
  }
  function startBoardDrag(e) {
    if (!drag) return;
    drag.mode = "board";
    const rect = drag.card.getBoundingClientRect();
    drag.offX = (e.clientX || drag.x0) - rect.left; drag.offY = (e.clientY || drag.y0) - rect.top;
    const g = drag.card.cloneNode(true);
    g.classList.add("ghost"); g.style.width = rect.width + "px";
    g.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
    document.body.appendChild(g); drag.ghost = g;
    drag.card.classList.add("is-dragging");
    document.body.classList.add("is-dragging");
    if (navigator.vibrate) navigator.vibrate(12);
  }
  function onPointerUp(e) {
    if (!drag) return;
    clearTimeout(drag.timer);
    const d = drag; drag = null;
    if (d.mode === "swipe") {
      const face = d.card.querySelector(".card__face");
      face.style.transition = "transform .25s var(--ease)"; face.style.transform = "";
      setTimeout(() => { face.style.transition = ""; d.card.classList.remove("is-swiping", "is-swipe-next", "is-swipe-arch"); }, 260);
      const r = app.rows.find((x) => x.id === d.id);
      if (d.dx > 80 && r && NEXT[r.status]) setStatus(d.id, NEXT[r.status], { undo: true, via: "swipe" });
      else if (d.dx < -80) setStatus(d.id, "archived", { undo: true, via: "swipe" });
      return;
    }
    if (d.mode === "board") {
      d.ghost.remove(); d.card.classList.remove("is-dragging"); document.body.classList.remove("is-dragging");
      document.querySelectorAll(".col").forEach((c) => c.classList.remove("is-over"));
      const r = app.rows.find((x) => x.id === d.id);
      if (d.overCol && r && r.status !== d.overCol) setStatus(d.id, d.overCol, { undo: true, via: "drag" });
      return;
    }
    if (!d.moved && e.type === "pointerup") openRequest(d.id);
  }
  ["list", "board"].forEach((id) => $(id).addEventListener("pointerdown", onPointerDown));
  window.addEventListener("pointermove", onPointerMove, { passive: false });
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", (e) => { if (drag && drag.mode === "board") onPointerUp(e); else { if (drag) clearTimeout(drag.timer); drag = null; } });
  document.addEventListener("contextmenu", (e) => { if (e.target.closest(".board .card")) e.preventDefault(); });

  // ---------- Quick actions ----------
  function onQuick(e) {
    const btn = e.target.closest("[data-qa]"); if (!btn) return;
    const card = btn.closest("[data-id]"); const id = card && card.dataset.id; if (!id) return;
    const r = app.rows.find((x) => x.id === id);
    const kind = btn.dataset.qa;
    if (kind === "call" || kind === "text") { log("info", "team.contact." + kind, "Quick action", null, id); return; }
    e.preventDefault(); e.stopPropagation();
    if (kind === "next" && r && NEXT[r.status]) setStatus(id, NEXT[r.status], { undo: true, via: "quick" });
    if (kind === "move") openStatusPop(btn, id);
  }
  ["list", "board"].forEach((id) => $(id).addEventListener("click", onQuick));
  ["list", "board"].forEach((id) => $(id).addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.classList.contains("card")) openRequest(e.target.dataset.id); }));

  function openStatusPop(anchor, id) {
    const r = app.rows.find((x) => x.id === id); if (!r) return;
    const pop = $("status-pop");
    pop.innerHTML = STATUS.map(([k, l]) => `<button type="button" role="menuitem" data-s="${k}" style="--c:${STATUS_COLOR[k]}" class="${r.status === k ? "is-on" : ""}"><i></i>${l}</button>`).join("");
    pop.hidden = false;
    const a = anchor.getBoundingClientRect(), pw = 200, ph = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(window.innerWidth - pw - 8, a.right - pw)) + "px";
    pop.style.top = (a.bottom + ph + 8 > window.innerHeight ? a.top - ph - 6 : a.bottom + 6) + "px";
    pop.onclick = (e) => { const b = e.target.closest("[data-s]"); if (!b) return; pop.hidden = true; setStatus(id, b.dataset.s, { undo: true, via: "menu" }); };
  }

  // ============================================================
  // Status changes (shared by detail, swipe, drag, menu, keys)
  // ============================================================
  async function setStatus(id, s, opts = {}) {
    const r = app.rows.find((x) => x.id === id); if (!r || r.status === s) return;
    const prev = r.status;
    r.status = s; r.updated_at = new Date().toISOString();
    renderAll(); if (app.openId === id) renderDetailHeader();
    flash(id);
    const { error } = await sb.from("requests").update({ status: s }).eq("id", id);
    if (error) {
      r.status = prev; renderAll(); if (app.openId === id) renderDetailHeader();
      toast("Couldn't change status: " + error.message, "error"); log("error", "team.status.fail", error.message, { to: s }, id);
      return;
    }
    log("ok", "team.status.change", `${prev} to ${s}`, { from: prev, to: s, via: opts.via || "detail" }, id);
    toast(`${r.full_name.split(" ")[0]}: ${STATUS_LABEL[s]}`, "ok", opts.undo ? () => setStatus(id, prev, { via: "undo" }) : null);
    if (app.openId === id) loadTimeline(r);
  }

  // ============================================================
  // Detail (side panel on desktop, drawer on board, full screen on phone)
  // ============================================================
  const row = () => app.rows.find((r) => r.id === app.openId);

  async function openRequest(id) {
    app.openId = id;
    history.replaceState(null, "", "#" + id);
    $("app").classList.add("is-detail");
    $("scrim").hidden = !(app.view === "board" || isPhone());
    document.querySelectorAll(".card").forEach((c) => c.classList.toggle("is-on", c.dataset.id === id));
    const r = row(); if (!r) return;
    $("detail-empty").hidden = true;
    const body = $("detail-body"); body.hidden = false;
    body.classList.remove("is-in"); void body.offsetWidth; body.classList.add("is-in");
    $("detail").scrollTop = 0;

    const where = [r.town_name, r.county ? r.county + " County" : null, r.in_city_limits === true ? "inside city limits" : r.in_city_limits === false ? "outside city limits" : null].filter(Boolean).join(" · ");
    const mapUrl = r.address ? "https://maps.apple.com/?q=" + encodeURIComponent(r.address) : "";
    const tel = telOf(r);

    body.innerHTML = `
      <div class="d-bar">
        <button type="button" class="back" id="back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>Back</button>
        <button type="button" class="d-close" id="d-close" aria-label="Close">×</button>
      </div>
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
          ${r.email ? `<button type="button" class="btn btn-ghost btn-sm" id="to-convo" data-act="email">${icon("mail")}Email</button>` : ""}
          ${r.address ? `<a class="btn btn-ghost btn-sm" href="${mapUrl}" target="_blank" rel="noopener" data-act="map">${icon("pin")}Map</a>` : ""}
        </div>
      </div>

      <div class="panel">
        <span class="label">Project</span>
        <dl class="facts">
          <div class="facts__wide"><dt>Ballpark shown</dt><dd class="range">${r.ballpark_low ? `${money(r.ballpark_low)} to ${money(r.ballpark_high)}` : "Not calculated"}</dd></div>
          <div><dt>Project</dt><dd>${esc(r.job_name || "Not given")}</dd></div>
          <div><dt>Size</dt><dd>${esc(sizeOf(r) || "Not given")}</dd></div>
          <div><dt>Finish</dt><dd>${esc(r.finish_name || "Not given")}</dd></div>
          <div><dt>Where</dt><dd>${esc(where || "Not given")}${r.distance_miles != null ? `<br><span class="muted">${r.distance_miles} mi from Eloy</span>` : ""}</dd></div>
          <div><dt>Address</dt><dd>${r.address ? `<a href="${mapUrl}" target="_blank" rel="noopener">${esc(r.address)}</a>` : "Not given"}</dd></div>
          <div><dt>Start</dt><dd>${esc(TIMELINE[r.timeline] || "Not given")}</dd></div>
          <div><dt>Paying with</dt><dd>${esc(PAY[r.payment_plan] || "Not given")}</dd></div>
        </dl>
      </div>

      ${r.message ? `<div class="panel"><span class="label">Their message</span><p class="message">${esc(r.message)}</p></div>` : ""}
      <div class="panel" id="photos-panel" ${r.photo_count ? "" : "hidden"}><span class="label">Photos</span><div class="photos" id="photos">${Array.from({ length: r.photo_count || 0 }, () => '<span class="ph-skel"></span>').join("")}</div></div>

      <div class="panel docs" id="docs-panel">
        <div class="panel__top"><span class="label">Estimates and invoices</span>
          <button type="button" class="btn btn-primary btn-sm" id="new-est">${icon("plus")}Build estimate</button></div>
        <div id="docs"><span class="skel"></span></div>
      </div>

      <div class="panel convo" id="convo-panel">
        <span class="label">Conversation</span>
        <div class="thread" id="thread"><span class="skel"></span></div>
        ${r.email ? `<form class="compose" id="compose">
          <div class="compose__tpl" id="tpls"><button type="button" class="tpl-ai" id="c-suggest" title="AI writes the next email for where this job stands. Type rough notes first and it builds around them.">${icon("spark")}<span>Suggest</span></button>${TEMPLATES.map((t, i) => `<button type="button" data-t="${i}">${esc(t.label)}</button>`).join("")}</div>
          <div class="ai-why" id="c-why" hidden></div>
          <input class="input" id="c-subject" placeholder="Subject" aria-label="Subject" maxlength="200" />
          <textarea class="input" id="c-body" data-dictate="message" placeholder="Write to ${esc(String(r.full_name || "the client").split(" ")[0])}..." aria-label="Message"></textarea>
          <div class="compose__row"><span class="muted compose__to">To ${esc(r.email)}. Replies come to team@rodriguezforge.com.</span>
          <button class="btn btn-primary btn-sm" type="submit" id="c-send">${icon("send")}Send</button></div>
        </form>` : `<p class="muted" style="font-size:.88rem">No email on file for this client. Call or text instead.</p>`}
      </div>

      <div class="panel">
        <span class="label">Team notes</span>
        <div class="notes" id="notes"><span class="skel"></span></div>
        <form class="note-form" id="note-form">
          <textarea class="input" id="note-text" data-dictate="note" placeholder="Called, left voicemail. Walkthrough Tuesday 9am." aria-label="Add a note"></textarea>
          <button class="btn btn-primary btn-sm" type="submit">Add note</button>
        </form>
      </div>

      <div class="panel"><span class="label">History</span><div class="timeline" id="timeline"><span class="skel"></span></div></div>
      <button type="button" class="link" id="mark-unread" style="justify-self:start">Mark as unread</button>`;

    renderDetailHeader();
    $("back").addEventListener("click", closeDetail);
    $("d-close").addEventListener("click", closeDetail);
    body.querySelectorAll("[data-act]").forEach((a) => a.addEventListener("click", () => log("info", "team.contact." + a.dataset.act, "Contact tapped", null, r.id)));
    $("note-form").addEventListener("submit", addNote);
    $("note-text").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("note-form").requestSubmit(); });
    $("mark-unread").addEventListener("click", markUnread);
    $("new-est").addEventListener("click", () => openBuilder(r, null));
    if ($("to-convo")) $("to-convo").addEventListener("click", () => { $("convo-panel").scrollIntoView({ behavior: "smooth", block: "start" }); setTimeout(() => $("c-body").focus(), 350); });
    if ($("compose")) {
      $("compose").addEventListener("submit", sendReply);
      $("c-suggest").addEventListener("click", () => suggestReply(r));
      $("tpls").addEventListener("click", (e) => { const b = e.target.closest("[data-t]"); if (!b) return; const t = TEMPLATES[b.dataset.t]; const f = (x) => x.replace(/\{first\}/g, String(r.full_name || "").split(" ")[0] || "there").replace(/\{project\}/g, (r.job_name || "project").toLowerCase()).replace(/\{me\}/g, (app.me.full_name || "").split(" ")[0]); $("c-subject").value = f(t.subject); $("c-body").value = f(t.body); $("c-body").focus(); });
      $("c-body").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("compose").requestSubmit(); });
    }

    if (!r.viewed_at) {
      const now = new Date().toISOString();
      r.viewed_at = now; renderStats(); document.querySelectorAll(`[data-id="${r.id}"]`).forEach((c) => { c.classList.remove("is-unread"); const d = c.querySelector(".card__dot"); if (d) d.remove(); });
      const { error } = await sb.from("requests").update({ viewed_at: now }).eq("id", r.id);
      if (error) log("error", "team.request.view", error.message, null, r.id);
    }
    log("info", "team.request.open", "Request opened", null, r.id);
    loadPhotos(r); loadNotes(r); loadTimeline(r); loadDocs(r); loadThread(r);
  }

  function renderDetailHeader() {
    const r = row(); if (!r || !$("d-head")) return;
    const next = NEXT[r.status];
    $("d-head").innerHTML = `
      <span class="eyebrow">Request #${esc(r.id.slice(0, 6).toUpperCase())} · ${ago(r.created_at)}</span>
      <h1>${esc(r.job_name || "Request")}${r.town_name ? " in " + esc(r.town_name) : ""}</h1>
      <div class="d-sub"><span>Received ${esc(stamp(r.created_at))}</span></div>
      <div class="d-actions">${next ? `<button type="button" class="btn btn-primary next-step" id="next-step" style="--c:${STATUS_COLOR[next]}">${icon("arrow")}Move to ${esc(STATUS_LABEL[next])}</button>` : ""}
      <button type="button" class="btn btn-ghost d-build" id="d-build">${icon("doc")}Estimate Builder</button></div>
      <div class="statusbar" id="statusbar">${STATUS.map(([k, l]) => `<button type="button" data-s="${k}" style="--c:${STATUS_COLOR[k]}" class="${r.status === k ? "is-on" : ""}">${l}</button>`).join("")}</div>`;
    $("statusbar").addEventListener("click", (e) => { const b = e.target.closest("[data-s]"); if (b) setStatus(r.id, b.dataset.s, { via: "detail" }); });
    if (next) $("next-step").addEventListener("click", () => setStatus(r.id, next, { undo: true, via: "next" }));
    $("d-build").addEventListener("click", () => openBuilder(r, null));
  }

  function closeDetail() {
    app.openId = null; history.replaceState(null, "", location.pathname);
    $("app").classList.remove("is-detail"); $("scrim").hidden = true;
    $("detail-body").hidden = true; $("detail-empty").hidden = false;
    document.querySelectorAll(".card.is-on").forEach((c) => c.classList.remove("is-on"));
  }
  $("scrim").addEventListener("click", closeDetail);

  async function markUnread() {
    const r = row(); if (!r) return;
    const { error } = await sb.from("requests").update({ viewed_at: null }).eq("id", r.id);
    if (error) return toast("Couldn't update: " + error.message, "error");
    r.viewed_at = null; toast("Marked as unread"); closeDetail(); renderAll();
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
    loadNotes(r);
  }

  // ---------- History ----------
  async function loadTimeline(r) {
    const [ev, msgs] = await Promise.all([
      sb.from("request_events").select("kind, from_value, to_value, created_at, team_members(full_name)").eq("request_id", r.id),
      sb.from("request_messages").select("kind, to_email, status, error, created_at").eq("request_id", r.id),
    ]);
    if (app.openId !== r.id) return;
    const items = [{ at: r.created_at, c: "var(--orange)", t: r.source === "team" ? "Project added by the team" : r.source === "contact" ? "Message from the contact page" : "Request received from the website", s: r.photo_count ? `${r.photo_count} photo${r.photo_count > 1 ? "s" : ""} attached` : "" }];
    (msgs.data || []).forEach((m) => items.push({
      at: m.created_at, c: m.status === "failed" ? "var(--orange)" : "var(--blue)", fail: m.status === "failed",
      t: m.kind === "team_alert" ? "Team alert emailed" : m.kind === "confirmation" ? "Confirmation emailed to client" : m.kind === "estimate" ? "Estimate emailed to client" : m.kind === "invoice" ? "Invoice emailed to client" : "Email sent to client",
      s: m.status === "failed" ? "Failed: " + (m.error || "unknown") : m.to_email,
    }));
    (ev.data || []).forEach((e) => {
      if (e.kind !== "status") return;
      items.push({ at: e.created_at, c: STATUS_COLOR[e.to_value], t: `${STATUS_LABEL[e.from_value] || e.from_value} → ${STATUS_LABEL[e.to_value] || e.to_value}`, s: e.team_members ? "by " + e.team_members.full_name : "" });
    });
    items.sort((a, b) => new Date(b.at) - new Date(a.at));
    $("timeline").innerHTML = items.map((i) => `<div class="tl${i.fail ? " is-fail" : ""}" style="--c:${i.c}"><i></i><div><b>${esc(i.t)}</b><span>${esc(stamp(i.at))}${i.s ? " · " + esc(i.s) : ""}</span></div></div>`).join("");
  }

  // ---------- Conversation (email the client from here) ----------
  const TEMPLATES = [
    { label: "Follow up", subject: "Your {project} with Rodriguez Forge", body: "Hi {first},\n\nThanks for reaching out about your {project}. I'd like to learn a little more and set up a time to come see the space. What days and times work best for you this week?\n\nThank you," },
    { label: "Walkthrough", subject: "Walkthrough for your {project}", body: "Hi {first},\n\nThis confirms our walkthrough for your {project}. We'll take measurements and talk through what you have in mind. If anything changes, just reply to this email.\n\nSee you then," },
    { label: "Estimate questions", subject: "About your estimate", body: "Hi {first},\n\nJust checking in on the estimate we sent. Happy to walk through any line, adjust the scope, or talk about scheduling. Let me know what you think.\n\nThank you," },
    { label: "Thank you", subject: "Thank you from Rodriguez Forge", body: "Hi {first},\n\nThank you for choosing Rodriguez Forge. It was a pleasure working on your {project}. If you need anything at all, just reply here.\n\nThank you again," },
  ];
  async function loadThread(r) {
    const { data, error } = await sb.from("request_messages").select("id, direction, kind, subject, body, status, error, created_at, to_email, attachments, team_members:created_by(full_name)").eq("request_id", r.id).in("kind", ["reply", "estimate", "invoice", "confirmation"]).order("created_at");
    if (app.openId !== r.id || !$("thread")) return;
    if (error) { $("thread").innerHTML = `<p class="muted">Couldn't load messages.</p>`; return; }
    const KIND = { reply: "Email", estimate: "Estimate", invoice: "Invoice", confirmation: "Auto confirmation" };
    $("thread").innerHTML = (data || []).map((m) => {
      const who = m.kind === "confirmation" ? "Website" : m.team_members ? m.team_members.full_name : "Team";
      const files = (m.attachments || []).map((a) => `<button type="button" class="att" data-path="${esc(a.path)}">${icon("doc")}${esc(a.name)}</button>`).join("");
      const text = String(m.body || "").replace(/\n\n(?:[^\n]*\n){0,3}Rodriguez Forge LLC, Eloy, Arizona\s*$/, "");
      return `<details class="msg${m.status === "failed" ? " is-fail" : ""}${m.direction === "in" ? " is-in" : ""}" ${m.kind === "confirmation" ? "" : "open"}>
        <summary><b>${esc(m.subject || KIND[m.kind])}</b><span>${esc(KIND[m.kind])} · ${esc(who)} · ${esc(stamp(m.created_at))}${m.status === "failed" ? " · Failed" : ""}</span></summary>
        <div class="msg__body">${esc(text)}</div>${files ? `<div class="msg__files">${files}</div>` : ""}</details>`;
    }).join("") || `<p class="muted" style="font-size:.88rem">No emails yet. Pick a starter below or write your own.</p>`;
    $("thread").onclick = async (e) => {
      const b = e.target.closest("[data-path]"); if (!b) return;
      const w = window.open("", "_blank");
      const { data: u, error: ue } = await sb.storage.from("documents").createSignedUrl(b.dataset.path, 600);
      if (ue) { if (w) w.close(); return toast("Couldn't open the PDF", "error"); }
      if (w) w.location = u.signedUrl; else location.href = u.signedUrl;
    };
  }
  async function callSend(payload) {
    const { data: { session } } = await sb.auth.getSession();
    const res = await fetch(SUPABASE_URL + "/functions/v1/send-message", {
      method: "POST", headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: "Bearer " + (session ? session.access_token : "") },
      body: JSON.stringify(payload),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || j.msg || "Couldn't send (" + res.status + ")");
    return j;
  }
  // ---------- AI: suggest the next email ----------
  const daysAgo = (d) => (d ? Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 864e5)) : null);
  async function jobContext(r) {
    const [ms, es, iv] = await Promise.all([
      sb.from("request_messages").select("kind, subject, body, created_at, status").eq("request_id", r.id).in("kind", ["reply", "estimate", "invoice", "confirmation"]).order("created_at", { ascending: false }).limit(4),
      sb.from("estimates").select("number, title, total, deposit_pct, status, sent_at, valid_days").eq("request_id", r.id).order("version", { ascending: false }).limit(1),
      sb.from("invoices").select("number, kind, amount, status, due_at, paid_at").eq("request_id", r.id).order("issued_at", { ascending: false }).limit(3),
    ]);
    const e = (es.data || [])[0];
    return {
      client_first_name: String(r.full_name || "").split(" ")[0] || null,
      project: r.job_name || null, finish: r.finish_name || null, town: r.town_name || null,
      stage: STATUS_LABEL[r.status] || r.status, came_from: r.source === "team" ? "added by our team" : r.source === "contact" ? "contact page" : "website estimate request",
      request_received_days_ago: daysAgo(r.created_at), client_timeline: r.timeline || null, client_paying_with: r.payment_plan || null,
      client_message: r.message ? String(r.message).slice(0, 1200) : null,
      website_ballpark: r.ballpark_low ? `${money(r.ballpark_low)} to ${money(r.ballpark_high)}` : null,
      latest_estimate: e ? { number: e.number, title: e.title, total: money(e.total), status: e.status, sent_days_ago: daysAgo(e.sent_at), deposit_pct: e.deposit_pct, valid_days: e.valid_days } : null,
      invoices: (iv.data || []).map((x) => ({ number: x.number, kind: x.kind, amount: money(x.amount), status: x.status, due: x.due_at })),
      recent_emails_newest_first: (ms.data || []).map((m) => ({ kind: m.kind, subject: m.subject, days_ago: daysAgo(m.created_at), text: String(m.body || "").slice(0, 400) })),
      from: { first_name: String(app.me.full_name || "").split(" ")[0] || null, title: app.me.title || null },
    };
  }
  async function suggestReply(r) {
    if (!window.RFAI) return toast("AI didn't load. Refresh the page.", "error");
    const btn = $("c-suggest"), why = $("c-why"), notes = $("c-body").value.trim();
    const prev = { subject: $("c-subject").value, body: $("c-body").value };
    btn.disabled = true; btn.classList.add("is-busy"); btn.querySelector("span").textContent = "Writing";
    try {
      const out = await window.RFAI.draft({ request_id: r.id, context: await jobContext(r), notes, purpose: "reply" });
      if (app.openId !== r.id) return;
      $("c-subject").value = out.subject || prev.subject;
      $("c-body").value = out.body;
      $("c-body").dispatchEvent(new Event("input", { bubbles: true }));
      why.innerHTML = `${icon("spark")}<span>${esc(out.why || "Suggested for where this job stands.")} Edit anything before sending.</span><button type="button" class="link" id="c-undo-ai">Undo</button>`;
      why.hidden = false;
      $("c-undo-ai").onclick = () => { $("c-subject").value = prev.subject; $("c-body").value = prev.body; why.hidden = true; };
      log("ok", "team.ai.suggest", "Email suggested", { had_notes: Boolean(notes) }, r.id);
    } catch (err) {
      toast(/api key/i.test(err.message) ? "AI key needs updating in Supabase" : err.message, "error");
      log("error", "team.ai.suggest", err.message, null, r.id);
    }
    btn.disabled = false; btn.classList.remove("is-busy"); btn.querySelector("span").textContent = "Suggest";
  }

  async function sendReply(e) {
    e.preventDefault();
    const r = row(); if (!r) return;
    const subject = $("c-subject").value.trim(), body = $("c-body").value.trim();
    if (!subject || !body) return toast("Add a subject and a message", "error");
    const btn = $("c-send"); btn.disabled = true; btn.lastChild.textContent = "Sending";
    try {
      await callSend({ request_id: r.id, kind: "reply", subject, body });
      $("c-subject").value = ""; $("c-body").value = ""; $("c-why").hidden = true;
      toast("Sent to " + r.email, "ok"); log("ok", "team.reply.sent", "Reply sent", null, r.id);
      if (r.status === "new") { r.status = "contacted"; renderAll(); renderDetailHeader(); }
      loadThread(r); loadTimeline(r);
    } catch (err) { toast(err.message, "error"); log("error", "team.reply.fail", err.message, null, r.id); }
    btn.disabled = false; btn.lastChild.textContent = "Send";
  }

  // ---------- Estimates and invoices on the request ----------
  async function loadDocs(r) {
    const [es, inv] = await Promise.all([
      sb.from("estimates").select("id, number, version, status, total, created_at, sent_at, pdf_path").eq("request_id", r.id).order("version", { ascending: false }),
      sb.from("invoices").select("id, number, kind, amount, status, issued_at, due_at, paid_at, pdf_path").eq("request_id", r.id).order("issued_at", { ascending: false }),
    ]);
    if (app.openId !== r.id || !$("docs")) return;
    const ES = { draft: "Draft", review: "Waiting on your review", confirmed: "Approved", sent: "Sent", accepted: "Accepted", declined: "Declined" };
    const IS = { draft: "Not sent", sent: "Sent", paid: "Paid", void: "Void" };
    const IK = { deposit: "Deposit", progress: "Progress", final: "Final", full: "Full" };
    const e1 = (es.data || []).map((x) => `<div class="doc" data-est="${x.id}"><span class="doc__ic">${icon("doc")}</span><div><b>${esc(x.number || "Estimate")}</b><span>${money(x.total)} · ${esc(ES[x.status] || x.status)}${x.sent_at ? " " + esc(stamp(x.sent_at)) : ""}</span></div>
      <div class="doc__act">${x.pdf_path ? `<button type="button" class="link" data-pdf="${esc(x.pdf_path)}">PDF</button>` : ""}<button type="button" class="btn btn-ghost btn-sm" data-open="${x.id}">Open</button></div></div>`).join("");
    const i1 = (inv.data || []).map((x) => `<div class="doc is-inv${x.status === "paid" ? " is-paid" : ""}"><span class="doc__ic">${icon("cash")}</span><div><b>${esc(x.number)}</b><span>${esc(IK[x.kind] || "")} · ${money(x.amount)} · ${esc(IS[x.status] || x.status)}${x.status === "paid" && x.paid_at ? " " + esc(stamp(x.paid_at)) : x.due_at ? " · due " + esc(new Date(x.due_at + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })) : ""}</span></div>
      <div class="doc__act">${x.pdf_path ? `<button type="button" class="link" data-pdf="${esc(x.pdf_path)}">PDF</button>` : ""}${x.status === "sent" || x.status === "draft" ? `<button type="button" class="btn btn-ghost btn-sm" data-paid="${x.id}">Mark paid</button>` : ""}</div></div>`).join("");
    $("docs").innerHTML = e1 + i1 || `<p class="muted" style="font-size:.88rem">No estimate yet. Build one at the walkthrough: measure rooms, pick the work, and send a PDF estimate and invoice.</p>`;
    $("docs").onclick = async (e) => {
      const o = e.target.closest("[data-open]"); if (o) return openBuilder(r, o.dataset.open);
      const p = e.target.closest("[data-pdf]");
      if (p) { const w = window.open("", "_blank"); const { data: u, error: ue } = await sb.storage.from("documents").createSignedUrl(p.dataset.pdf, 600); if (ue) { if (w) w.close(); return toast("Couldn't open the PDF", "error"); } if (w) w.location = u.signedUrl; else location.href = u.signedUrl; return; }
      const pd = e.target.closest("[data-paid]");
      if (pd) {
        if (pd.dataset.sure !== "1") { pd.dataset.sure = "1"; pd.textContent = "Tap to confirm"; setTimeout(() => { if (pd.isConnected) { pd.dataset.sure = ""; pd.textContent = "Mark paid"; } }, 3000); return; }
        const { error } = await sb.from("invoices").update({ status: "paid", paid_at: new Date().toISOString() }).eq("id", pd.dataset.paid);
        if (error) return toast("Couldn't update: " + error.message, "error");
        toast("Invoice marked paid", "ok"); log("ok", "team.invoice.paid", "Invoice marked paid", null, r.id); loadDocs(r);
      }
    };
  }
  function openBuilder(r, estimateId) {
    if (!window.RFBuilder) return toast("Estimate Builder didn't load. Refresh the page.", "error");
    window.RFBuilder.open({ request: r, estimateId, me: app.me, onChange: () => { if (app.openId === r.id) { loadDocs(r); loadThread(r); loadTimeline(r); } loadRows(); } });
  }
  window.RFTeam = { toast, esc, icon, stamp, log, openRequest: (id) => openRequest(id), reload: () => loadRows(), me: () => app.me };
  // Review banner on the list
  $("list").addEventListener("click", (e) => { if (e.target.closest("[data-review-all]")) { app.filter = "review"; app.cursor = -1; renderPipeline(); renderList(); } }, true);

  // ---------- New project (added by the team, no website emails) ----------
  let npLists = false;
  async function openNewProject() {
    $("np").reset(); $("np-err").hidden = true;
    document.querySelectorAll("#np-status button").forEach((b, i) => b.classList.toggle("is-on", i === 0));
    $("np-scrim").hidden = false; $("np").hidden = false; requestAnimationFrame(() => $("np").classList.add("is-open"));
    setTimeout(() => $("np-name").focus(), 60);
    if (!npLists) {
      const [t, j] = await Promise.all([sb.from("towns").select("id, name").eq("active", true).order("sort_order"), sb.from("job_types").select("slug, name").eq("active", true).order("sort_order")]);
      (t.data || []).forEach((x) => $("np-town").insertAdjacentHTML("beforeend", `<option value="${x.id}">${esc(x.name)}</option>`));
      (j.data || []).forEach((x) => $("np-job").insertAdjacentHTML("beforeend", `<option value="${esc(x.slug)}">${esc(x.name)}</option>`));
      npLists = true;
    }
  }
  function closeNewProject() { $("np").classList.remove("is-open"); $("np").hidden = true; $("np-scrim").hidden = true; }
  async function saveNewProject(build) {
    const err = (m) => { $("np-err").textContent = m; $("np-err").hidden = false; };
    $("np-err").hidden = true;
    const name = $("np-name").value.trim(), phone = $("np-phone").value.trim(), email = $("np-email").value.trim();
    if (!name) return err("Add the client's name.");
    if (phone && phone.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "").length !== 10) return err("Phone number needs 10 digits.");
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err("That email doesn't look right.");
    const btns = [$("np-save"), $("np-build")]; btns.forEach((b) => (b.disabled = true));
    const status = document.querySelector("#np-status .is-on").dataset.s;
    const { data: id, error } = await sb.rpc("create_project", { p: { full_name: name, phone, email, address: $("np-address").value, town_id: $("np-town").value, job_type: $("np-job").value, status, message: $("np-msg").value } });
    btns.forEach((b) => (b.disabled = false));
    if (error) { log("error", "team.project.create", error.message); return err("Couldn't save: " + error.message); }
    log("ok", "team.project.create", "Project added by team", { status }, id);
    closeNewProject(); toast("Project saved", "ok");
    if (!OPEN.includes(status) && app.filter === "open") app.filter = "all";
    await loadRows();
    openRequest(id);
    if (build) { const r = row(); if (r) openBuilder(r, null); }
  }
  $("new-project").addEventListener("click", openNewProject);
  $("np-scrim").addEventListener("click", closeNewProject);
  document.querySelectorAll("[data-np-close]").forEach((b) => b.addEventListener("click", closeNewProject));
  $("np-status").addEventListener("click", (e) => { const b = e.target.closest("[data-s]"); if (b) document.querySelectorAll("#np-status button").forEach((x) => x.classList.toggle("is-on", x === b)); });
  $("np").addEventListener("submit", (e) => { e.preventDefault(); saveNewProject(false); });
  $("np-build").addEventListener("click", () => saveNewProject(true));
  $("np-phone").addEventListener("input", () => { const d = $("np-phone").value.replace(/\D/g, "").slice(0, 10); $("np-phone").value = d.length > 6 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d.length > 3 ? `(${d.slice(0, 3)}) ${d.slice(3)}` : d; });

  // ============================================================
  // Keyboard shortcuts (desktop)
  // ============================================================
  function visibleCards() { return Array.from(document.querySelectorAll(app.view === "board" ? "#board .card" : "#list .card")); }
  function markCursor() {
    const cards = visibleCards();
    cards.forEach((c, i) => c.classList.toggle("is-cursor", i === app.cursor));
    const c = cards[app.cursor]; if (c) c.scrollIntoView({ block: "nearest" });
  }
  document.addEventListener("keydown", (e) => {
    if ($("app").hidden || document.body.classList.contains("bld-open")) return;
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    if (e.key === "Escape") {
      if (!$("lightbox").hidden) { $("lightbox").hidden = true; return; }
      if (!$("keys").hidden) { $("keys").hidden = true; return; }
      if (!$("np").hidden) { closeNewProject(); return; }
      if (!$("pass-sheet").hidden) { $("pass-sheet").hidden = true; return; }
      if (!$("acct").hidden) { closeAcct(); return; }
      if (!$("status-pop").hidden) { $("status-pop").hidden = true; return; }
      if (typing) { document.activeElement.blur(); return; }
      if (app.openId) closeDetail();
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    const cards = visibleCards();
    if (e.key === "/") { e.preventDefault(); $("search").focus(); return; }
    if (e.key === "?") { $("keys").hidden = false; return; }
    if (e.key.toLowerCase() === "l") return setView("list");
    if (e.key.toLowerCase() === "b") return setView("board");
    if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); app.cursor = Math.min(cards.length - 1, app.cursor + 1); markCursor(); if (app.openId && !isPhone()) openRequest(cards[app.cursor].dataset.id); return; }
    if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); app.cursor = Math.max(0, app.cursor - 1); markCursor(); if (app.openId && !isPhone()) openRequest(cards[app.cursor].dataset.id); return; }
    if (e.key === "Enter" && cards[app.cursor]) { openRequest(cards[app.cursor].dataset.id); return; }
    const target = app.openId || (cards[app.cursor] && cards[app.cursor].dataset.id);
    if (!target) return;
    if (/^[1-7]$/.test(e.key)) { setStatus(target, STATUS[Number(e.key) - 1][0], { undo: true, via: "key" }); return; }
    if (e.key.toLowerCase() === "n") { const r = app.rows.find((x) => x.id === target); if (r && NEXT[r.status]) setStatus(target, NEXT[r.status], { undo: true, via: "key" }); }
  });

  // ---------- Icons ----------
  function icon(n) {
    const p = {
      phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',
      msg: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
      mail: '<path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M22 6l-10 7L2 6"/>',
      pin: '<path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
      arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
      dots: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
      archive: '<path d="M21 8v13H3V8M1 3h22v5H1zM10 12h4"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      send: '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>',
      doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
      check: '<path d="M20 6L9 17l-5-5"/>',
      spark: '<path d="M12 3l1.8 4.7 4.7 1.8-4.7 1.8L12 16l-1.8-4.7-4.7-1.8 4.7-1.8z"/><path d="M19 15l.8 2.2 2.2.8-2.2.8L19 21l-.8-2.2-2.2-.8 2.2-.8z"/>',
      cash: '<rect x="2" y="6" width="20" height="12" rx="1"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
    }[n];
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
  }

  // Refresh "x minutes ago" every minute
  setInterval(() => { if (!$("app").hidden && !drag) { renderList(); renderBoard(); } }, 60000);

  if (!sb) { document.body.innerHTML = "<p style='padding:2rem'>Couldn't load. Check your connection and refresh.</p>"; return; }
  sb.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT") showLogin(); });
  boot();
})();
