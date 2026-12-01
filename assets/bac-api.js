// Shared client for the BAC points & admin screens.
// - api(): JSON calls to the cafe server
// - onServerEvent(): live events (card taps, order/points changes)
// - NFC: native (inside the BAC Android app), Web NFC (Chrome on Android), or typed/USB reader
(function () {
  const base = String(window.BAC_API_BASE || "").replace(/\/+$/, "");
  const deviceName = (window.BACNative && window.BACNative.deviceName && window.BACNative.deviceName()) ||
    localStorage.getItem("bac-device-name") || "";

  async function api(method, path, body, extraHeaders) {
    const headers = { ...(extraHeaders || {}) };
    if (deviceName) headers["X-Device"] = deviceName;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await fetch(`${base}/api${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
      });
    } catch (error) {
      const err = new Error("Can't reach the cafe PC. Check the Wi-Fi / hotspot connection.");
      err.network = true;
      throw err;
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = new Error(payload?.error?.message || `Error ${response.status}`);
      err.status = response.status;
      throw err;
    }
    return payload.data;
  }

  // ----- live events -----
  const listeners = {};
  let source = null;
  let statusCallback = () => {};

  function connectEvents() {
    if (source) source.close();
    source = new EventSource(`${base}/api/events`);
    source.onopen = () => statusCallback(true);
    source.onerror = () => statusCallback(false); // EventSource reconnects by itself
    for (const type of ["tap", "orders", "points", "config", "write", "nfc-status"]) {
      source.addEventListener(type, (e) => {
        let data = null;
        try { data = JSON.parse(e.data); } catch {}
        (listeners[type] || []).forEach((fn) => fn(data));
      });
    }
  }

  function onServerEvent(type, fn) {
    (listeners[type] = listeners[type] || []).push(fn);
    if (!source) connectEvents();
  }

  function onConnectionChange(fn) {
    statusCallback = fn;
    if (!source) connectEvents();
  }

  // ----- NFC -----
  async function sendTap(uid) {
    return api("POST", "/nfc/tap", { uid, device: deviceName });
  }

  const nfc = {
    native: Boolean(window.BACNative && window.BACNative.hasNfc && window.BACNative.hasNfc()),
    webNfcAvailable: "NDEFReader" in window,
    webNfcActive: false,
    async startWebNfc(onError) {
      if (!("NDEFReader" in window)) throw new Error("This browser can't read NFC. Use the BAC app or type the card ID.");
      const reader = new window.NDEFReader();
      await reader.scan();
      nfc.webNfcActive = true;
      reader.addEventListener("reading", (event) => {
        if (event.serialNumber) sendTap(event.serialNumber).catch((e) => onError && onError(e));
      });
      reader.addEventListener("readingerror", () => onError && onError(new Error("Couldn't read that card. Try again.")));
    },
  };

  // ----- small UI helpers -----
  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function toast(message, kind) {
    let host = document.getElementById("toast-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "toast-host";
      document.body.appendChild(host);
    }
    const el = document.createElement("div");
    el.className = `toast ${kind || ""}`;
    el.textContent = message;
    host.appendChild(el);
    if (kind === "error" && window.BACNative?.vibrate) window.BACNative.vibrate(300);
    setTimeout(() => el.classList.add("hide"), 3200);
    setTimeout(() => el.remove(), 3700);
  }

  const peso = (n) => `₱${Number(n || 0).toLocaleString("en-PH")}`;
  const when = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  };

  window.BAC = { api, onServerEvent, onConnectionChange, sendTap, nfc, escapeHtml, toast, peso, when, deviceName };
})();
