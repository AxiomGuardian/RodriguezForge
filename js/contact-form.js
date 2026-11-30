/* ============================================================
   Rodriguez Forge: Contact page form -> CRM inbox + team email alert
   Same pipeline as the estimate page (submit_request), marked source "contact".
   ============================================================ */
(function () {
  const form = document.getElementById("project-form");
  if (!form || !window.RF || !window.RF.sb) return;
  const { sb, log } = window.RF;
  const LOADED = Date.now();
  const card = form.closest(".form-card");
  const success = card && card.querySelector(".form-success");
  const $ = (id) => document.getElementById(id);

  // Map the contact page's project choices to the CRM's project types
  const JOB = { "new-construction": "new_construction", remodel: "remodel", addition: "addition", repair: "repair" };
  const TIMELINE = { asap: "asap", "1-3": "1-3", "3-6": "3-6", "6plus": "6plus", exploring: "exploring" };

  // Bot trap field, invisible to people
  const hp = document.createElement("div");
  hp.setAttribute("aria-hidden", "true");
  hp.style.cssText = "position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden";
  hp.innerHTML = '<label>Leave this empty<input type="text" name="website" tabindex="-1" autocomplete="off"></label>';
  form.appendChild(hp);

  // Error line above the button
  const err = document.createElement("p");
  err.setAttribute("role", "alert");
  err.hidden = true;
  err.style.cssText = "margin:0 0 1rem;padding:.75rem 1rem;border-left:2px solid #e36b2c;background:rgba(227,107,44,.12);font-size:.92rem";
  form.querySelector('button[type="submit"]').before(err);
  const fail = (m) => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: "center", behavior: "smooth" }); };

  // Phone formats as you type
  const phone = $("phone");
  phone.setAttribute("inputmode", "tel");
  phone.setAttribute("placeholder", "(520) 555-1234");
  const digits = (v) => { let d = String(v).replace(/\D/g, ""); if (d.length === 11 && d[0] === "1") d = d.slice(1); return d; };
  phone.addEventListener("input", () => {
    const d = digits(phone.value).slice(0, 10);
    phone.value = d.length > 6 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d.length > 3 ? `(${d.slice(0, 3)}) ${d.slice(3)}` : d;
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    err.hidden = true;
    const name = $("name").value.trim(), ph = phone.value.trim(), email = $("email").value.trim(), msg = $("message").value.trim();
    if (!name) return fail("Please add your name.");
    if (!ph && !email) return fail("Add a phone number or email so we can reach you.");
    if (ph && digits(ph).length !== 10) return fail("Phone number needs 10 digits, like (520) 555-1234.");
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail("That email doesn't look right.");
    if (!msg) return fail("Tell us a little about the project.");

    const btn = form.querySelector('button[type="submit"]');
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = "Sending…";
    const loc = $("location").value.trim();
    const payload = {
      full_name: name, phone: ph, email, preferred_contact: ph ? "call" : "email",
      job_type: JOB[$("project-type").value] || "", timeline: TIMELINE[$("timeline").value] || "",
      address: loc, message: (loc ? "Location: " + loc + "\n\n" : "") + msg + ($("project-type").value === "other" ? "\n\n(Project type: other / not sure)" : ""),
      source: "contact", website: form.querySelector('[name="website"]').value, elapsed_ms: Date.now() - LOADED,
    };
    log("info", "contact.submit.start", "Contact form submitting", { job: payload.job_type });
    const { data, error } = await sb.rpc("submit_request", { p: payload });
    btn.disabled = false; btn.textContent = label;
    if (error) {
      log("error", "contact.submit.fail", error.message);
      const known = /Too many|Phone number|Email looks|Name is|Phone or email/.test(error.message);
      return fail(known ? error.message : "Something went wrong sending that. Please call us instead.");
    }
    if (data) log("ok", "contact.submit.done", "Contact request saved", null, data);
    form.reset();
    form.hidden = true;
    if (success) {
      success.textContent = `Thank you, ${name.split(" ")[0]}. We got your message and will reach out soon, usually within one business day.`;
      success.classList.add("is-visible");
      success.style.display = "block";
      success.focus();
    }
  });
})();
