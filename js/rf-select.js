/* ============================================================
   Rodriguez Forge: our own dropdowns.
   Upgrades every <select> on the page into a branded menu.
   The real <select> stays (hidden) so forms and code keep working.
   Skip one with data-native.
   ============================================================ */
(function () {
  if (window.RFSelect) return;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const CHEV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
  const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';
  let openOne = null;

  // Keep our menu in step when code sets select.value directly
  const d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  if (d && d.set) Object.defineProperty(HTMLSelectElement.prototype, "value", { ...d, set(v) { d.set.call(this, v); if (this._rfSync) this._rfSync(); } });
  const di = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex");
  if (di && di.set) Object.defineProperty(HTMLSelectElement.prototype, "selectedIndex", { ...di, set(v) { di.set.call(this, v); if (this._rfSync) this._rfSync(); } });

  function upgrade(sel) {
    if (sel._rfSync || sel.multiple || sel.hasAttribute("data-native") || sel.classList.contains("est-pick__native")) return;
    const wrap = document.createElement("div");
    wrap.className = "rf-sel";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "rf-sel__btn " + [...sel.classList].join(" ");
    btn.setAttribute("aria-haspopup", "listbox"); btn.setAttribute("aria-expanded", "false");
    btn.innerHTML = `<span class="rf-sel__val"></span>${CHEV}`;
    const list = document.createElement("ul");
    list.className = "rf-sel__list"; list.setAttribute("role", "listbox"); list.hidden = true;
    sel.parentNode.insertBefore(wrap, sel);
    wrap.append(sel, btn, list);
    sel.classList.add("rf-sel__native"); sel.tabIndex = -1; sel.setAttribute("aria-hidden", "true");
    if (sel.id) { const lab = document.querySelector(`label[for="${sel.id}"]`); if (lab) { lab.addEventListener("click", (e) => { e.preventDefault(); btn.focus(); }); btn.setAttribute("aria-label", lab.textContent.trim()); } }
    const val = btn.querySelector(".rf-sel__val");
    let active = -1;
    const opts = () => [...sel.options].filter((o) => !o.hidden);
    const sync = () => {
      const o = sel.options[sel.selectedIndex];
      val.textContent = o ? o.textContent : "";
      wrap.classList.toggle("is-empty", !sel.value);
      btn.disabled = sel.disabled;
    };
    const mark = () => list.querySelectorAll("li").forEach((li, i) => { li.classList.toggle("is-active", i === active); if (i === active) li.scrollIntoView({ block: "nearest" }); });
    const open = (on) => {
      if (on && openOne && openOne !== close) openOne();
      list.hidden = !on; wrap.classList.toggle("is-open", on); btn.setAttribute("aria-expanded", on ? "true" : "false");
      openOne = on ? close : null;
      if (!on) return;
      const os = opts();
      list.innerHTML = os.map((o, i) => `<li role="option" data-i="${i}" class="${o.value === sel.value ? "is-on" : ""}${o.value ? "" : " is-ph"}${o.disabled ? " is-off" : ""}" aria-selected="${o.value === sel.value}">${esc(o.textContent)}${o.value === sel.value && o.value ? CHECK : ""}</li>`).join("");
      active = Math.max(0, os.findIndex((o) => o.value === sel.value));
      // Open upward if there isn't room below
      const r = btn.getBoundingClientRect();
      wrap.classList.toggle("is-up", window.innerHeight - r.bottom < 260 && r.top > window.innerHeight - r.bottom);
      mark();
    };
    const close = () => open(false);
    const pick = (i) => {
      const o = opts()[i]; if (!o || o.disabled) return;
      const changed = sel.value !== o.value;
      sel.value = o.value;
      if (changed) { sel.dispatchEvent(new Event("input", { bubbles: true })); sel.dispatchEvent(new Event("change", { bubbles: true })); }
      sync(); close(); btn.focus();
    };
    sel._rfSync = sync;
    btn.addEventListener("click", () => open(list.hidden));
    list.addEventListener("mousedown", (e) => e.preventDefault());
    list.addEventListener("click", (e) => { const li = e.target.closest("li"); if (li) pick(+li.dataset.i); });
    btn.addEventListener("keydown", (e) => {
      const n = opts().length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (list.hidden) return open(true); active = Math.max(0, Math.min(n - 1, active + (e.key === "ArrowDown" ? 1 : -1))); mark(); }
      else if (e.key === "Enter" || e.key === " ") { if (!list.hidden) { e.preventDefault(); pick(active); } }
      else if (e.key === "Escape" && !list.hidden) { e.stopPropagation(); close(); }
      else if (e.key === "Tab") close();
      else if (e.key.length === 1 && /\S/.test(e.key)) { // jump by first letter
        const k = e.key.toLowerCase(), os = opts(), start = list.hidden ? sel.selectedIndex : active;
        for (let j = 1; j <= os.length; j++) { const i = (start + j) % os.length; if (os[i].textContent.trim().toLowerCase().startsWith(k)) { if (list.hidden) pick(i); else { active = i; mark(); } break; } }
      }
    });
    new MutationObserver(sync).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
    if (sel.form) sel.form.addEventListener("reset", () => setTimeout(sync, 0));
    sync();
  }
  function scan(root) { (root || document).querySelectorAll("select").forEach(upgrade); }
  document.addEventListener("click", (e) => { if (openOne && !e.target.closest(".rf-sel.is-open")) openOne(); });
  window.addEventListener("resize", () => openOne && openOne());
  new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.tagName === "SELECT") upgrade(n); else if (n.querySelectorAll) scan(n); } })
    .observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => scan()); else scan();
  window.RFSelect = { scan, upgrade };
})();
