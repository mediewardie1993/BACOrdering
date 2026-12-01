// BAC Points – counter screen. Works on the PC (cards tapped on the phone appear here)
// and on the phone itself (inside the BAC Points app, or Chrome).
(function () {
  const { api, onServerEvent, onConnectionChange, nfc, escapeHtml: esc, toast, peso, when } = window.BAC;
  const $ = (id) => document.getElementById(id);

  const state = {
    view: "idle",
    uid: null, // card currently shown
    profile: null, // customer profile
    tab: "rewards",
    busy: false,
  };

  // ---------- views ----------
  function show(view) {
    state.view = view;
    for (const v of ["idle", "new", "customer"]) $(`view-${v}`).classList.toggle("hidden", v !== view);
    window.scrollTo({ top: 0 });
  }

  function reset() {
    state.uid = null;
    state.profile = null;
    $("search-results").innerHTML = "";
    $("search-input").value = "";
    $("amount").value = "";
    $("amount-preview").textContent = "";
    show("idle");
  }

  function setTab(tab) {
    state.tab = tab;
    document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    for (const t of ["rewards", "earn", "history"]) $(`tab-${t}`).classList.toggle("hidden", t !== tab);
    if (tab === "earn") loadOrders();
    if (tab === "history") loadHistory();
  }

  function confirmBox(title, text) {
    const dialog = $("confirm-dialog");
    $("confirm-title").textContent = title;
    $("confirm-text").textContent = text;
    dialog.showModal();
    return new Promise((resolve) => {
      dialog.querySelectorAll("button").forEach((btn) => {
        btn.onclick = () => {
          dialog.close();
          resolve(btn.value === "ok");
        };
      });
    });
  }

  async function guarded(fn) {
    if (state.busy) return;
    state.busy = true;
    try {
      await fn();
    } catch (error) {
      toast(error.message, "error");
    } finally {
      state.busy = false;
    }
  }

  // ---------- card handling ----------
  function handleTap(result) {
    if (!result) return;
    if (!result.registered) {
      state.uid = result.uid;
      $("new-uid").textContent = result.uid;
      $("reg-name").value = "";
      $("reg-phone").value = "";
      $("link-results").innerHTML = "";
      setNewTab("register");
      show("new");
      setTimeout(() => $("reg-name").focus(), 50);
      return;
    }
    if (!result.active) {
      toast(`This card was deactivated${result.ownerName ? ` (was ${result.ownerName})` : ""}. Use the customer's new card.`, "error");
      return;
    }
    state.uid = result.uid;
    renderCustomer(result);
  }

  async function lookupUid(uid) {
    await guarded(async () => {
      // Send through the server so every open screen shows the same customer.
      const result = await api("POST", "/nfc/tap", { uid });
      handleTap(result);
    });
  }

  async function openCustomer(id) {
    await guarded(async () => {
      const detail = await api("GET", `/customers/${id}`);
      state.uid = detail.cards.find((c) => c.active)?.uid || null;
      renderCustomer(detail);
    });
  }

  async function refreshCustomer() {
    if (!state.profile) return;
    const detail = await api("GET", `/customers/${state.profile.customer.id}`);
    renderCustomer(detail, true);
  }

  // ---------- render customer ----------
  function renderCustomer(profile, keepTab) {
    state.profile = profile;
    const c = profile.customer;
    $("c-name").textContent = c.name;
    $("c-tier").textContent = profile.tier.current.name;
    $("c-tier-next").textContent = profile.tier.next
      ? `${profile.tier.visitsToNext} more visit${profile.tier.visitsToNext === 1 ? "" : "s"} to ${profile.tier.next.name}`
      : "Top tier";
    $("c-points").textContent = c.points;
    $("ppp").textContent = peso(profile.pesosPerPoint);
    $("c-stats").textContent = `${c.visits} visit${c.visits === 1 ? "" : "s"} · ${peso(c.total_spent)} spent · member since ${when(c.created_at)}`;

    $("redeemable").innerHTML = profile.redeemable.length
      ? profile.redeemable
          .map(
            (r) => `<li>
              <div class="grow"><div class="title">${esc(r.title)}</div><div class="muted small">${esc(r.description)}</div></div>
              <span class="badge ok">${r.points} pts</span>
              <button class="btn primary small" type="button" data-redeem="${esc(r.id)}">Redeem</button>
            </li>`,
          )
          .join("")
      : `<li class="muted">No rewards yet – keep earning!</li>`;

    $("upcoming").innerHTML = profile.upcoming.length
      ? profile.upcoming
          .map((r) => {
            const pct = Math.min(100, Math.round((c.points / r.points) * 100));
            return `<li>
              <div class="grow">
                <div class="title">🔒 ${esc(r.title)} <span class="muted small">(${r.points} pts)</span></div>
                <div class="muted small">${r.pointsNeeded} more point${r.pointsNeeded === 1 ? "" : "s"} – about ${peso(r.pesosNeeded)} more</div>
                <div class="progress"><span style="width:${pct}%"></span></div>
              </div>
            </li>`;
          })
          .join("")
      : `<li class="muted">All rewards unlocked 🎉</li>`;

    show("customer");
    if (!keepTab) setTab("rewards");
    else if (state.tab === "earn") loadOrders();
    else if (state.tab === "history") loadHistory();
  }

  async function loadOrders() {
    const list = $("orders");
    try {
      const orders = await api("GET", "/loyalty/claimable-orders");
      list.innerHTML = orders.length
        ? orders
            .map((o) => {
              const pts = Math.floor(o.total / (state.profile?.pesosPerPoint || 100));
              return `<li>
                <div class="grow">
                  <div class="title">${esc(o.order_number)} · ${peso(o.total)}</div>
                  <div class="muted small">${esc(o.customer_name)} · ${esc(o.service_mode)} · ${when(o.created_at)}</div>
                </div>
                ${
                  o.paid
                    ? `<span class="badge ok">Paid</span><button class="btn primary small" type="button" data-earn-order="${esc(o.id)}" data-label="${esc(o.order_number)}" data-total="${o.total}">+${pts} pts</button>`
                    : `<button class="btn small" type="button" data-mark-paid="${esc(o.id)}">Mark paid</button>`
                }
              </li>`;
            })
            .join("")
        : `<li class="muted">No unclaimed orders today. Use the counter sale box below.</li>`;
    } catch (error) {
      list.innerHTML = `<li class="muted">${esc(error.message)}</li>`;
    }
  }

  async function loadHistory() {
    if (!state.profile) return;
    const list = $("history");
    try {
      const detail = await api("GET", `/customers/${state.profile.customer.id}`);
      list.innerHTML = detail.history.length
        ? detail.history
            .map(
              (h) => `<li>
                <div class="grow"><div>${esc(h.note)}</div><div class="muted small">${when(h.created_at)}${h.device ? ` · ${esc(h.device)}` : ""}</div></div>
                <span class="${h.points >= 0 ? "pts-plus" : "pts-minus"}">${h.points >= 0 ? "+" : ""}${h.points}</span>
              </li>`,
            )
            .join("")
        : `<li class="muted">No history yet.</li>`;
    } catch (error) {
      list.innerHTML = `<li class="muted">${esc(error.message)}</li>`;
    }
  }

  // ---------- actions ----------
  async function redeem(rewardId) {
    const reward = state.profile.redeemable.find((r) => r.id === rewardId);
    if (!reward) return;
    const ok = await confirmBox(`Redeem "${reward.title}"?`, `${reward.points} points will be taken from ${state.profile.customer.name}.`);
    if (!ok) return;
    await guarded(async () => {
      const result = await api("POST", `/customers/${state.profile.customer.id}/redeem`, { rewardId });
      toast(`✅ ${reward.title} redeemed. ${result.customer.points} points left.`, "ok");
      renderCustomer(result, true);
    });
  }

  async function earnFromOrder(orderId, label) {
    await guarded(async () => {
      const result = await api("POST", `/customers/${state.profile.customer.id}/earn`, { orderId });
      toast(`+${result.earned.total} point${result.earned.total === 1 ? "" : "s"} for ${label}${result.earned.bonus ? ` (incl. ${result.earned.bonus} bonus)` : ""}`, "ok");
      renderCustomer(result, true);
    });
  }

  async function earnFromAmount(amount) {
    await guarded(async () => {
      const result = await api("POST", `/customers/${state.profile.customer.id}/earn`, { amount });
      toast(`+${result.earned.total} point${result.earned.total === 1 ? "" : "s"} for ${peso(amount)}`, "ok");
      $("amount").value = "";
      $("amount-preview").textContent = "";
      renderCustomer(result, true);
    });
  }

  let previewTimer;
  function previewAmount() {
    clearTimeout(previewTimer);
    const amount = Number($("amount").value);
    if (!amount || !state.profile) {
      $("amount-preview").textContent = "";
      return;
    }
    previewTimer = setTimeout(async () => {
      try {
        const p = await api("GET", `/customers/${state.profile.customer.id}/preview?amount=${amount}`);
        $("amount-preview").textContent = `Will add ${p.total} point${p.total === 1 ? "" : "s"}${p.bonus ? ` (${p.base} + ${p.bonus} ${p.tierName} bonus)` : ""}.`;
      } catch {
        $("amount-preview").textContent = "";
      }
    }, 200);
  }

  function customerListHtml(customers, attr) {
    return customers.length
      ? customers
          .map(
            (c) => `<li>
              <div class="grow"><div class="title">${esc(c.name)}</div><div class="muted small">${esc(c.phone || "no phone")} · ${c.points} pts${c.active_cards ? "" : " · no active card"}</div></div>
              <button class="btn small" type="button" ${attr}="${c.id}">Select</button>
            </li>`,
          )
          .join("")
      : `<li class="muted">No customers found.</li>`;
  }

  async function search(inputId, resultsId, attr) {
    const term = $(inputId).value.trim();
    try {
      const customers = await api("GET", `/customers?q=${encodeURIComponent(term)}`);
      $(resultsId).innerHTML = customerListHtml(customers, attr);
    } catch (error) {
      toast(error.message, "error");
    }
  }

  function setNewTab(tab) {
    document.querySelectorAll("[data-newtab]").forEach((b) => b.classList.toggle("active", b.dataset.newtab === tab));
    $("register-form").classList.toggle("hidden", tab !== "register");
    $("link-panel").classList.toggle("hidden", tab !== "link");
  }

  // ---------- wire up ----------
  document.addEventListener("click", async (event) => {
    const t = event.target.closest("button");
    if (!t) return;
    if (t.dataset.tab) setTab(t.dataset.tab);
    if (t.dataset.newtab) setNewTab(t.dataset.newtab);
    if (t.dataset.action === "done") reset();
    if (t.dataset.redeem) redeem(t.dataset.redeem);
    if (t.dataset.earnOrder) earnFromOrder(t.dataset.earnOrder, t.dataset.label);
    if (t.dataset.markPaid) {
      await guarded(async () => {
        await api("PATCH", `/orders/${encodeURIComponent(t.dataset.markPaid)}/paid`, { paid: true });
        await loadOrders();
      });
    }
    if (t.dataset.openCustomer) openCustomer(t.dataset.openCustomer);
    if (t.dataset.linkCustomer) {
      const customerId = t.dataset.linkCustomer;
      const ok = await confirmBox("Move points to this card?", "The customer's old card will stop working.");
      if (!ok) return;
      await guarded(async () => {
        const result = await api("POST", `/customers/${customerId}/cards`, { uid: state.uid, replaceOld: true });
        toast(`Card linked to ${result.customer.name}`, "ok");
        renderCustomer(result);
      });
    }
  });

  $("search-btn").onclick = () => search("search-input", "search-results", "data-open-customer");
  $("search-input").addEventListener("keydown", (e) => e.key === "Enter" && $("search-btn").click());
  $("link-search-btn").onclick = () => search("link-search", "link-results", "data-link-customer");
  $("link-search").addEventListener("keydown", (e) => e.key === "Enter" && $("link-search-btn").click());

  $("manual-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const uid = $("manual-uid").value.trim();
    if (uid) lookupUid(uid);
    $("manual-uid").value = "";
  });

  $("register-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    await guarded(async () => {
      const result = await api("POST", "/customers", { name: $("reg-name").value, phone: $("reg-phone").value, cardUid: state.uid });
      toast(`Welcome, ${result.customer.name}! Card registered.`, "ok");
      renderCustomer(result);
    });
  });

  $("amount-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const amount = Math.round(Number($("amount").value));
    if (!amount || amount <= 0) return toast("Enter the amount paid", "error");
    earnFromAmount(amount);
  });
  $("amount").addEventListener("input", previewAmount);

  // Live events from the server
  onConnectionChange((online) => {
    $("conn-dot").classList.toggle("on", online);
    $("conn-text").textContent = online ? "Connected" : "Offline – reconnecting…";
  });
  onServerEvent("tap", (tap) => {
    // Don't interrupt someone typing a new customer's name.
    if (state.view === "new" && document.activeElement?.tagName === "INPUT" && tap.uid !== state.uid) {
      toast("Another card was tapped – finish or cancel this registration first.");
      return;
    }
    handleTap(tap);
  });
  onServerEvent("points", (evt) => {
    if (state.profile && evt?.customerId === state.profile.customer.id) refreshCustomer().catch(() => {});
  });
  onServerEvent("orders", () => state.view === "customer" && state.tab === "earn" && loadOrders());

  // ---------- NFC sources ----------
  // 1) BAC Points phone app (native NFC), 2) USB reader on the PC (helper posts taps to the server),
  // 3) "keyboard" USB readers that type the card number, 4) Chrome Web NFC on Android.
  let pcReaderOnline = false;
  function updateHint() {
    if (nfc.native) $("tap-hint").textContent = "Hold the card against the back of this phone.";
    else if (pcReaderOnline) $("tap-hint").textContent = "Place the card on the USB card reader.";
    else if (nfc.webNfcAvailable) $("tap-hint").textContent = "Press the button below, then hold the card against the back of the phone.";
    else $("tap-hint").textContent = "Tap the card on the USB reader or the BAC Points phone – the customer appears here automatically.";
  }

  if (nfc.native) {
    $("native-settings").classList.remove("hidden");
    $("native-settings").onclick = () => window.BACNative.openSettings();
  } else if (nfc.webNfcAvailable) {
    $("webnfc-start").classList.remove("hidden");
    $("webnfc-start").onclick = async () => {
      try {
        await nfc.startWebNfc((err) => toast(err.message, "error"));
        $("webnfc-start").classList.add("hidden");
        $("tap-hint").textContent = "Scanning – hold the card against the back of the phone.";
      } catch (error) {
        toast(error.message, "error");
      }
    };
  }

  // Keyboard-style USB readers: fast digits/letters followed by Enter, while no text box is focused.
  let keyBuffer = "";
  let keyStarted = 0;
  let keyLast = 0;
  document.addEventListener("keydown", (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.ctrlKey || e.altKey || e.metaKey) return;
    const now = Date.now();
    if (now - keyLast > 120) {
      keyBuffer = "";
      keyStarted = now;
    }
    keyLast = now;
    if (e.key === "Enter") {
      const typedFast = keyBuffer.length >= 4 && (now - keyStarted) / keyBuffer.length < 60;
      if (typedFast) {
        e.preventDefault();
        lookupUid(keyBuffer);
      }
      keyBuffer = "";
      return;
    }
    if (/^[0-9a-zA-Z]$/.test(e.key)) keyBuffer += e.key;
  });

  // ---------- NFC writer (phone app or USB reader) ----------
  const canWriteNative = Boolean(window.BACNative?.canWrite && window.BACNative.canWrite());
  const newCardNumber = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(4));
    return "BAC" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  };
  let writing = false;
  let writingVia = null; // "phone" | "pc"
  function stopWriting(message) {
    if (writing && writingVia === "phone") window.BACNative?.cancelWrite?.();
    if (writing && writingVia === "pc") api("POST", "/nfc/write/cancel").catch(() => {});
    writing = false;
    writingVia = null;
    $("write-start").textContent = "Write to card";
    $("write-status").textContent = message || "";
  }
  function showWriter() {
    const show = canWriteNative || pcReaderOnline;
    const box = $("writer-card");
    if (show && box.classList.contains("hidden")) {
      box.classList.remove("hidden");
      if (!$("write-id").value) $("write-id").value = newCardNumber();
    } else if (!show) {
      box.classList.add("hidden");
    }
  }
  $("write-new-id").onclick = () => ($("write-id").value = newCardNumber());
  $("write-start").onclick = async () => {
    if (writing) return stopWriting("Cancelled.");
    const id = $("write-id").value.trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
    if (id.length < 4) return toast("Card number must be at least 4 letters/numbers", "error");
    if (canWriteNative) {
      if (!window.BACNative.startWrite(id)) return toast("Can't write – is NFC on?", "error");
      writingVia = "phone";
      $("write-status").textContent = `Hold the card against the back of the phone to write ${id}…`;
    } else {
      try {
        await api("POST", "/nfc/write", { cardNumber: id });
      } catch (error) {
        return toast(error.message, "error");
      }
      writingVia = "pc";
      $("write-status").textContent = `Place the card on the USB reader to write ${id}…`;
    }
    writing = true;
    $("write-start").textContent = "Cancel";
  };

  window.bacOnWriteResult = (ok, detail) => {
    writing = false; // finished – nothing to cancel
    if (ok) {
      stopWriting(`✅ Written: ${detail}. Lift the card off and tap it again to register it.`);
      toast(`Card written (${detail}). Tap it again to register.`, "ok");
      $("write-id").value = newCardNumber();
    } else {
      stopWriting(`❌ ${detail}`);
      toast(detail, "error");
    }
  };
  onServerEvent("write", (r) => {
    if (writingVia === "pc" || !canWriteNative) window.bacOnWriteResult(r.ok, r.message);
  });

  async function refreshNfcStatus() {
    try {
      const status = await api("GET", "/nfc/status");
      pcReaderOnline = status.pcReaderOnline;
    } catch {
      pcReaderOnline = false;
    }
    updateHint();
    showWriter();
  }
  onServerEvent("nfc-status", (status) => {
    pcReaderOnline = Boolean(status?.pcReaderOnline);
    updateHint();
    showWriter();
  });
  refreshNfcStatus();
  setInterval(refreshNfcStatus, 10000);

  // Hook for the native app (if it ever calls into the page directly)
  window.bacOnCardTapped = (tap) => handleTap(tap);
})();
