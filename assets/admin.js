// BAC Points Admin – owner screen for rules, rewards, customers and backups.
(function () {
  const { api: rawApi, onConnectionChange, escapeHtml: esc, toast, peso, when } = window.BAC;
  const $ = (id) => document.getElementById(id);

  let pin = sessionStorage.getItem("bac-admin-pin") || "";
  let config = null;
  let currentCustomer = null;

  const api = async (method, path, body) => {
    try {
      return await rawApi(method, path, body, { "X-Admin-Pin": pin });
    } catch (error) {
      if (error.status === 401) lock();
      throw error;
    }
  };

  async function guarded(fn) {
    try {
      await fn();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  // ---------- login ----------
  function lock() {
    pin = "";
    sessionStorage.removeItem("bac-admin-pin");
    $("view-app").classList.add("hidden");
    $("view-login").classList.remove("hidden");
    $("logout").classList.add("hidden");
  }

  async function unlock(candidate) {
    const result = await rawApi("POST", "/admin/login", undefined, { "X-Admin-Pin": candidate });
    pin = candidate;
    sessionStorage.setItem("bac-admin-pin", pin);
    $("view-login").classList.add("hidden");
    $("view-app").classList.remove("hidden");
    $("logout").classList.remove("hidden");
    $("default-pin-warning").classList.toggle("hidden", !result.defaultPin);
    await loadConfig();
    setTab(result.defaultPin ? "settings" : "overview");
  }

  $("login-form").addEventListener("submit", (e) => {
    e.preventDefault();
    guarded(() => unlock($("pin").value.trim()));
    $("pin").value = "";
  });
  $("logout").onclick = lock;

  // ---------- tabs ----------
  function setTab(tab) {
    document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    for (const t of ["overview", "rules", "rewards", "customers", "activity", "settings"]) {
      $(`tab-${t}`).classList.toggle("hidden", t !== tab);
    }
    if (tab === "overview") loadStats();
    if (tab === "rules") renderRules();
    if (tab === "rewards") renderRewards();
    if (tab === "customers") searchCustomers();
    if (tab === "activity") loadActivity();
    if (tab === "settings") loadBackups();
  }

  // ---------- overview ----------
  async function loadStats() {
    await guarded(async () => {
      const s = await api("GET", "/loyalty/stats");
      const tiles = [
        ["Customers", s.customers],
        ["Active cards", s.active_cards],
        ["Points earned today", s.earned_today],
        ["Rewards redeemed today", s.redeemed_today],
        ["Unredeemed points (all customers)", s.outstanding_points],
        ["Point rule", `1 point / ${peso(config.pesosPerPoint)}`],
      ];
      $("stats").innerHTML = tiles
        .map(([label, value]) => `<div class="card"><div class="muted small">${esc(label)}</div><div style="font-size:2rem;font-weight:700">${esc(value)}</div></div>`)
        .join("");
    });
  }

  // ---------- config ----------
  async function loadConfig() {
    config = await api("GET", "/loyalty/config");
  }

  function renderRules() {
    $("ppp").value = config.pesosPerPoint;
    updatePppExample();
    $("tiers").innerHTML = config.tiers
      .map(
        (t, i) => `<tr data-i="${i}">
          <td><input data-f="name" value="${esc(t.name)}" maxlength="40" /></td>
          <td style="width:110px"><input data-f="minVisits" type="number" min="0" step="1" value="${t.minVisits}" ${i === 0 ? "disabled" : ""} /></td>
          <td style="width:100px"><input data-f="bonusRate" type="number" min="0" max="500" step="1" value="${Math.round(t.bonusRate * 100)}" /></td>
          <td><input data-f="benefits" value="${esc(t.benefits)}" maxlength="200" /></td>
          <td>${i === 0 ? "" : `<button class="btn small danger" type="button" data-del-tier="${i}">✕</button>`}</td>
        </tr>`,
      )
      .join("");
  }

  function updatePppExample() {
    const ppp = Math.max(1, Number($("ppp").value) || 1);
    $("ppp-example").textContent = `Example: a ${peso(350)} order earns ${Math.floor(350 / ppp)} point(s). Leftover pesos are not carried over.`;
  }
  $("ppp").addEventListener("input", updatePppExample);

  function readTiers() {
    return [...$("tiers").querySelectorAll("tr")].map((row, i) => {
      const get = (f) => row.querySelector(`[data-f="${f}"]`).value;
      return {
        id: config.tiers[i]?.id || `tier-${Date.now()}-${i}`,
        name: get("name").trim(),
        minVisits: i === 0 ? 0 : Number(get("minVisits")),
        bonusRate: Number(get("bonusRate")) / 100,
        benefits: get("benefits"),
      };
    });
  }

  $("add-tier").onclick = () => {
    config.tiers = readTiers();
    const last = config.tiers[config.tiers.length - 1];
    config.tiers.push({ id: `tier-${Date.now()}`, name: "", minVisits: (last?.minVisits || 0) + 10, bonusRate: last?.bonusRate || 0, benefits: "" });
    renderRules();
  };

  function renderRewards() {
    $("rewards").innerHTML = config.rewards
      .map(
        (r, i) => `<tr data-i="${i}">
          <td style="width:50px"><input data-f="active" type="checkbox" ${r.active ? "checked" : ""} style="width:22px;height:22px" /></td>
          <td><input data-f="title" value="${esc(r.title)}" maxlength="80" /></td>
          <td style="width:100px"><input data-f="points" type="number" min="1" step="1" value="${r.points}" /></td>
          <td><input data-f="description" value="${esc(r.description)}" maxlength="200" /></td>
          <td><button class="btn small danger" type="button" data-del-reward="${i}">✕</button></td>
        </tr>`,
      )
      .join("");
  }

  function readRewards() {
    return [...$("rewards").querySelectorAll("tr")].map((row, i) => ({
      id: config.rewards[i]?.id || `reward-${Date.now()}-${i}`,
      active: row.querySelector('[data-f="active"]').checked,
      title: row.querySelector('[data-f="title"]').value.trim(),
      points: Number(row.querySelector('[data-f="points"]').value),
      description: row.querySelector('[data-f="description"]').value,
    }));
  }

  $("add-reward").onclick = () => {
    config.rewards = readRewards();
    config.rewards.push({ id: `reward-${Date.now()}`, title: "", points: 10, description: "", active: true });
    renderRewards();
  };

  async function saveConfig(next, label) {
    await guarded(async () => {
      config = await api("PUT", "/loyalty/config", next);
      toast(`${label} saved`, "ok");
    });
  }

  // ---------- customers ----------
  async function searchCustomers() {
    await guarded(async () => {
      const list = await api("GET", `/customers?q=${encodeURIComponent($("cust-search").value.trim())}`);
      $("cust-results").innerHTML = list.length
        ? list
            .map(
              (c) => `<li>
                <div class="grow"><div class="title">${esc(c.name)}</div>
                <div class="muted small">${esc(c.phone || "no phone")} · ${c.points} pts · ${c.visits} visits${c.active_cards ? "" : ` · <span class="badge bad">no active card</span>`}</div></div>
                <button class="btn small" type="button" data-open="${c.id}">Open</button>
              </li>`,
            )
            .join("")
        : `<li class="muted">No customers yet. Register cards on the BAC Points app.</li>`;
    });
  }
  $("cust-search-btn").onclick = searchCustomers;
  $("cust-search").addEventListener("keydown", (e) => e.key === "Enter" && searchCustomers());

  async function openCustomer(id) {
    await guarded(async () => {
      const d = await api("GET", `/customers/${id}`);
      currentCustomer = d;
      $("cust-detail").classList.remove("hidden");
      $("cd-name").textContent = d.customer.name;
      $("cd-tier").textContent = d.tier.current.name;
      $("cd-points").textContent = d.customer.points;
      $("cd-edit-name").value = d.customer.name;
      $("cd-edit-phone").value = d.customer.phone;
      $("cd-edit-notes").value = d.customer.notes;
      $("cd-cards").innerHTML = d.cards.length
        ? d.cards
            .map(
              (c) => `<li><div class="grow"><code>${esc(c.uid)}</code><div class="muted small">added ${when(c.created_at)}</div></div>
                ${c.active ? `<span class="badge ok">active</span><button class="btn small danger" type="button" data-deactivate="${esc(c.uid)}">Disable</button>` : `<span class="badge bad">disabled</span>`}</li>`,
            )
            .join("")
        : `<li class="muted">No cards.</li>`;
      $("cd-history").innerHTML = d.history.length
        ? d.history
            .map(
              (h) => `<li><div class="grow"><div>${esc(h.note)}</div><div class="muted small">${when(h.created_at)}${h.device ? ` · ${esc(h.device)}` : ""}</div></div>
                <span class="${h.points >= 0 ? "pts-plus" : "pts-minus"}">${h.points >= 0 ? "+" : ""}${h.points}</span></li>`,
            )
            .join("")
        : `<li class="muted">No history.</li>`;
      $("cust-detail").scrollIntoView({ behavior: "smooth" });
    });
  }

  $("cd-form").addEventListener("submit", (e) => {
    e.preventDefault();
    guarded(async () => {
      await api("PATCH", `/customers/${currentCustomer.customer.id}`, {
        name: $("cd-edit-name").value,
        phone: $("cd-edit-phone").value,
        notes: $("cd-edit-notes").value,
      });
      toast("Customer saved", "ok");
      await openCustomer(currentCustomer.customer.id);
      searchCustomers();
    });
  });

  $("adjust-form").addEventListener("submit", (e) => {
    e.preventDefault();
    guarded(async () => {
      await api("POST", `/customers/${currentCustomer.customer.id}/adjust`, {
        points: Number($("adj-points").value),
        note: $("adj-note").value,
      });
      toast("Points adjusted", "ok");
      $("adj-points").value = "";
      $("adj-note").value = "";
      await openCustomer(currentCustomer.customer.id);
    });
  });

  // ---------- activity ----------
  async function loadActivity() {
    await guarded(async () => {
      const rows = await api("GET", "/loyalty/activity?limit=100");
      $("activity").innerHTML = rows.length
        ? rows
            .map(
              (h) => `<li><div class="grow"><div><b>${esc(h.customer_name)}</b> – ${esc(h.note)}</div>
                <div class="muted small">${when(h.created_at)}${h.device ? ` · ${esc(h.device)}` : ""}</div></div>
                <span class="${h.points >= 0 ? "pts-plus" : "pts-minus"}">${h.points >= 0 ? "+" : ""}${h.points}</span></li>`,
            )
            .join("")
        : `<li class="muted">Nothing yet.</li>`;
    });
  }

  // ---------- settings ----------
  $("pin-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const a = $("new-pin").value;
    const b = $("new-pin2").value;
    if (a !== b) return toast("The two PINs don't match", "error");
    guarded(async () => {
      await api("PUT", "/admin/pin", { newPin: a });
      pin = a;
      sessionStorage.setItem("bac-admin-pin", pin);
      $("new-pin").value = "";
      $("new-pin2").value = "";
      $("default-pin-warning").classList.add("hidden");
      toast("PIN changed. Don't forget it!", "ok");
    });
  });

  async function loadBackups() {
    await guarded(async () => {
      const b = await api("GET", "/admin/backups");
      $("backup-folder").textContent = b.folder;
      $("backups").innerHTML = b.backups.length
        ? b.backups.slice(0, 10).map((f) => `<li><div class="grow">${esc(f.name)}</div><span class="muted small">${Math.round(f.size / 1024)} KB · ${when(f.created_at)}</span></li>`).join("")
        : `<li class="muted">No backups yet.</li>`;
    });
  }
  $("backup-now").onclick = () =>
    guarded(async () => {
      const r = await api("POST", "/admin/backups");
      toast(`Backup saved: ${r.name}`, "ok");
      loadBackups();
    });

  // ---------- global clicks ----------
  document.addEventListener("click", (event) => {
    const t = event.target.closest("button");
    if (!t) return;
    if (t.dataset.tab) setTab(t.dataset.tab);
    if (t.dataset.open) openCustomer(t.dataset.open);
    if (t.dataset.delTier) {
      config.tiers = readTiers();
      config.tiers.splice(Number(t.dataset.delTier), 1);
      renderRules();
    }
    if (t.dataset.delReward) {
      config.rewards = readRewards();
      config.rewards.splice(Number(t.dataset.delReward), 1);
      renderRewards();
    }
    if (t.dataset.save === "rules") {
      saveConfig({ ...config, pesosPerPoint: Number($("ppp").value), tiers: readTiers() }, "Point rules").then(renderRules);
    }
    if (t.dataset.save === "rewards") {
      saveConfig({ ...config, rewards: readRewards() }, "Rewards").then(renderRewards);
    }
    if (t.dataset.deactivate) {
      if (!confirm("Disable this card? It will stop working (points stay with the customer).")) return;
      guarded(async () => {
        await api("POST", `/cards/${encodeURIComponent(t.dataset.deactivate)}/deactivate`);
        toast("Card disabled", "ok");
        openCustomer(currentCustomer.customer.id);
      });
    }
  });

  onConnectionChange((online) => {
    $("conn-dot").classList.toggle("on", online);
    $("conn-text").textContent = online ? "" : "Offline";
  });

  if (window.BACNative?.openSettings) {
    $("native-settings").classList.remove("hidden");
    $("native-settings").onclick = () => window.BACNative.openSettings();
  }

  if (pin) guarded(() => unlock(pin).catch((e) => { lock(); throw e; }));
})();
