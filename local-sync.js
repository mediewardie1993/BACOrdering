// Talks to the local cafe server (server.js) instead of Supabase.
// Exposes the same functions the app already uses via window.bacSupabase,
// so mobile.js and staff.js work unchanged.
//
// API base: same server the page was loaded from. If the page is opened from
// somewhere else (e.g. inside the APK), set window.BAC_API_BASE before this
// script, e.g. "http://192.168.1.10:3000".
(function () {
  const base = String(window.BAC_API_BASE || "").replace(/\/+$/, "");

  async function request(method, path, body) {
    try {
      const response = await fetch(`${base}/api${path}`, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        return { data: null, error: payload.error || { message: `Server responded ${response.status}` } };
      }
      return { data: payload.data ?? null, error: null };
    } catch (error) {
      return { data: null, error: { message: `Cannot reach the cafe server (${error.message})` } };
    }
  }

  const enc = encodeURIComponent;

  const loadSetting = (key) => request("GET", `/settings/${key}`);
  const saveSetting = (key, value) => request("PUT", `/settings/${key}`, { value });

  function accountPayload(account, includeHash) {
    const payload = {
      username: account.username,
      display_name: account.displayName || account.username,
      requires_password: account.requiresPassword !== false,
      points: Number(account.points || 0),
      order_count: Number(account.orderCount || 0),
      bonus_carry: Number(account.bonusCarry || 0),
      milestones_reached: Array.isArray(account.milestonesReached) ? account.milestonesReached : [],
      last_updated: account.lastUpdated || new Date().toISOString(),
    };
    if (includeHash) payload.password_hash = account.passwordHash || null;
    return payload;
  }

  const api = {
    enabled: true,
    client: null,

    loadMenuConfig: () => request("GET", "/menu"),
    saveMenuItemPrice: (item) =>
      request("PUT", `/menu/${enc(item.id)}`, { name: item.name, category: item.category, price: item.price }),

    loadFeaturedDrink: () => loadSetting("featured_drink"),
    saveFeaturedDrink: (value) => saveSetting("featured_drink", value),
    loadRedeemables: () => loadSetting("redeemables"),
    saveRedeemables: (value) => saveSetting("redeemables", value),

    async loadOatmilkSurcharge() {
      const { data, error } = await loadSetting("oatmilk_surcharge");
      return { data: Number(data?.amount ?? data ?? 0), error };
    },
    async saveOatmilkSurcharge(amount) {
      const { data, error } = await saveSetting("oatmilk_surcharge", { amount: Number(amount || 0) });
      return { data: Number(data?.amount ?? data ?? 0), error };
    },

    loadOrders: () => request("GET", "/orders"),
    loadOrderById: (orderId) =>
      orderId ? request("GET", `/orders/${enc(orderId)}`) : Promise.resolve({ data: null, error: null }),
    createOrder: (order) =>
      request("PUT", `/orders/${enc(order.id)}`, {
        order_number: order.orderNumber,
        customer_name: order.customer.name,
        service_mode: order.customer.serviceMode,
        customer_phone: order.customer.phone || "",
        order_notes: order.customer.notes || "",
        items: order.items,
        subtotal: order.subtotal,
        service_fee: order.serviceFee,
        total: order.total,
        status: order.status || "new",
      }),
    updateOrderStatus: (orderId, status) =>
      orderId
        ? request("PATCH", `/orders/${enc(orderId)}/status`, { status })
        : Promise.resolve({ data: null, error: null }),

    setOrderPaid: (orderId, paid) =>
      orderId
        ? request("PATCH", `/orders/${enc(orderId)}/paid`, { paid: paid !== false })
        : Promise.resolve({ data: null, error: null }),

    // Temporary: replaced by the NFC points system later.
    loadAccount: (username) =>
      username
        ? request("GET", `/accounts/${enc(String(username).trim())}`)
        : Promise.resolve({ data: null, error: null }),
    createAccount: (account) =>
      account?.username
        ? request("POST", "/accounts", { ...accountPayload(account, true) })
        : Promise.resolve({ data: null, error: null }),
    saveAccount: (account) =>
      account?.username
        ? request(
            "PUT",
            `/accounts/${enc(account.username)}`,
            accountPayload(account, Object.prototype.hasOwnProperty.call(account, "passwordHash")),
          )
        : Promise.resolve({ data: null, error: null }),
  };

  window.bacSupabase = api; // name kept so existing app code works unchanged
  window.bacStore = api;
})();
