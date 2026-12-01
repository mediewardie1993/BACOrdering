// NFC loyalty points: rules, customers, cards, earning and redeeming.
const crypto = require("crypto");

const DEFAULT_CONFIG = {
  pesosPerPoint: 100,
  tiers: [
    { id: "new-user", name: "New User", minVisits: 0, bonusRate: 0, benefits: "Standard points" },
    { id: "regular", name: "Regular", minVisits: 3, bonusRate: 0.05, benefits: "5% bonus points" },
    { id: "silver", name: "Silver", minVisits: 10, bonusRate: 0.1, benefits: "10% bonus points" },
    { id: "gold", name: "Gold", minVisits: 20, bonusRate: 0.15, benefits: "15% bonus points" },
    { id: "platinum", name: "Platinum", minVisits: 50, bonusRate: 0.2, benefits: "20% bonus points" },
  ],
  rewards: [
    { id: "reward-1", title: "Free add-on", points: 5, description: "Low-cost perk for returning customers.", active: true },
    { id: "reward-2", title: "Free size upgrade", points: 10, description: "Boost value without giving away a whole drink.", active: true },
    { id: "reward-3", title: "P20 off", points: 15, description: "Small discount that protects margin.", active: true },
    { id: "reward-4", title: "Premium drink or combo upgrade", points: 20, description: "Best used for loyal regulars.", active: true },
  ],
};

const DEFAULT_ADMIN_PIN = "1234";

class LoyaltyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function normalizeUid(uid) {
  // Accept "04:A3:9F", "04 a3 9f", "04a39f" -> "04A39F"
  const cleaned = String(uid || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (cleaned.length < 4 || cleaned.length > 64) throw new LoyaltyError(400, "Invalid card ID");
  // Keyboard-style USB readers type 4-byte card IDs as a 10-digit decimal number
  // (e.g. "2774586374"). Convert it to hex like the phone reads it ("A560D406").
  if (/^\d{10}$/.test(cleaned) && Number(cleaned) <= 0xffffffff) {
    return Number(cleaned).toString(16).toUpperCase().padStart(8, "0");
  }
  return cleaned;
}

// Same 4-byte card read in the other byte order (some readers reverse it).
function reversedUid(uid) {
  return /^[0-9A-F]{8}$/.test(uid) ? uid.match(/../g).reverse().join("") : null;
}

function sanitizeConfig(input) {
  const pesosPerPoint = Math.round(Number(input?.pesosPerPoint));
  if (!Number.isFinite(pesosPerPoint) || pesosPerPoint < 1 || pesosPerPoint > 100000) {
    throw new LoyaltyError(400, "Pesos per point must be between 1 and 100000");
  }

  const tiersIn = Array.isArray(input?.tiers) ? input.tiers : [];
  if (!tiersIn.length) throw new LoyaltyError(400, "At least one tier is required");
  const tiers = tiersIn
    .map((t, i) => ({
      id: String(t.id || `tier-${i + 1}`).slice(0, 40),
      name: String(t.name || "").trim().slice(0, 40),
      minVisits: Math.max(0, Math.round(Number(t.minVisits) || 0)),
      bonusRate: Math.min(5, Math.max(0, Number(t.bonusRate) || 0)),
      benefits: String(t.benefits || "").slice(0, 200),
    }))
    .sort((a, b) => a.minVisits - b.minVisits);
  if (tiers.some((t) => !t.name)) throw new LoyaltyError(400, "Every tier needs a name");
  tiers[0].minVisits = 0;

  const rewardsIn = Array.isArray(input?.rewards) ? input.rewards : [];
  const rewards = rewardsIn.map((r, i) => ({
    id: String(r.id || `reward-${Date.now()}-${i}`).slice(0, 60),
    title: String(r.title || "").trim().slice(0, 80),
    points: Math.max(1, Math.round(Number(r.points) || 0)),
    description: String(r.description || "").slice(0, 200),
    active: r.active !== false,
  }));
  if (rewards.some((r) => !r.title)) throw new LoyaltyError(400, "Every reward needs a title");
  if (new Set(rewards.map((r) => r.id)).size !== rewards.length) throw new LoyaltyError(400, "Duplicate reward IDs");

  return { pesosPerPoint, tiers, rewards };
}

function hashPin(pin, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(pin), salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPin(pin, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(String(pin || ""), salt, 32);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function createLoyalty(db) {
  const getSetting = db.prepare("SELECT value FROM app_settings WHERE key = ?");
  const setSetting = db.prepare(`
    INSERT INTO app_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);

  const q = {
    customer: db.prepare("SELECT * FROM customers WHERE id = ?"),
    cardByUid: db.prepare("SELECT * FROM cards WHERE uid = ?"),
    cardsOf: db.prepare("SELECT uid, active, created_at, deactivated_at FROM cards WHERE customer_id = ? ORDER BY created_at DESC"),
    insertCustomer: db.prepare("INSERT INTO customers (name, phone, notes) VALUES (?, ?, ?)"),
    updateCustomer: db.prepare(`UPDATE customers SET name = ?, phone = ?, notes = ?,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`),
    insertCard: db.prepare("INSERT INTO cards (uid, customer_id) VALUES (?, ?)"),
    reactivateCard: db.prepare("UPDATE cards SET active = 1, deactivated_at = NULL WHERE uid = ?"),
    deactivateCardsOf: db.prepare(`UPDATE cards SET active = 0,
      deactivated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE customer_id = ? AND active = 1`),
    deactivateCard: db.prepare(`UPDATE cards SET active = 0,
      deactivated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid = ?`),
    search: db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM cards WHERE customer_id = c.id AND active = 1) AS active_cards
      FROM customers c WHERE c.name LIKE ? OR c.phone LIKE ? ORDER BY c.updated_at DESC LIMIT 50`),
    recent: db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM cards WHERE customer_id = c.id AND active = 1) AS active_cards
      FROM customers c ORDER BY c.updated_at DESC LIMIT 50`),
    ledgerOf: db.prepare("SELECT * FROM points_ledger WHERE customer_id = ? ORDER BY id DESC LIMIT ?"),
    ledgerRecent: db.prepare(`SELECT l.*, c.name AS customer_name FROM points_ledger l
      JOIN customers c ON c.id = l.customer_id ORDER BY l.id DESC LIMIT ?`),
    applyPoints: db.prepare(`UPDATE customers SET points = ?, bonus_carry = ?, visits = ?, total_spent = ?,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`),
    insertLedger: db.prepare(`INSERT INTO points_ledger (customer_id, type, points, amount, order_id, reward_title, note, device)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    order: db.prepare("SELECT * FROM orders WHERE id = ?"),
    orderClaimed: db.prepare(`SELECT l.customer_id, c.name FROM points_ledger l JOIN customers c ON c.id = l.customer_id
      WHERE l.order_id = ? AND l.type = 'earn'`),
    claimable: db.prepare(`SELECT o.id, o.order_number, o.customer_name, o.service_mode, o.total, o.status, o.paid, o.created_at
      FROM orders o
      WHERE o.created_at >= ? AND o.status != 'cancelled'
        AND NOT EXISTS (SELECT 1 FROM points_ledger l WHERE l.order_id = o.id AND l.type = 'earn')
      ORDER BY o.created_at DESC LIMIT 100`),
    stats: db.prepare(`SELECT
      (SELECT COUNT(*) FROM customers) AS customers,
      (SELECT COUNT(*) FROM cards WHERE active = 1) AS active_cards,
      (SELECT COALESCE(SUM(points),0) FROM customers) AS outstanding_points,
      (SELECT COALESCE(SUM(points),0) FROM points_ledger WHERE type='earn' AND created_at >= ?) AS earned_today,
      (SELECT COUNT(*) FROM points_ledger WHERE type='redeem' AND created_at >= ?) AS redeemed_today`),
  };

  // Find a card by ID, also trying the reversed byte order so the USB reader and the phone agree.
  function findCard(uid) {
    const card = q.cardByUid.get(uid);
    if (card) return card;
    const reversed = reversedUid(uid);
    return reversed ? q.cardByUid.get(reversed) : undefined;
  }

  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  // ----- config & admin pin -----

  function getConfig() {
    const row = getSetting.get("loyalty_config");
    if (!row) return structuredClone(DEFAULT_CONFIG);
    try {
      return sanitizeConfig(JSON.parse(row.value));
    } catch {
      return structuredClone(DEFAULT_CONFIG);
    }
  }

  function saveConfig(input) {
    const config = sanitizeConfig(input);
    setSetting.run("loyalty_config", JSON.stringify(config));
    return config;
  }

  function adminPinHash() {
    const row = getSetting.get("admin_pin");
    if (row) return JSON.parse(row.value);
    const hashed = hashPin(DEFAULT_ADMIN_PIN);
    setSetting.run("admin_pin", JSON.stringify(hashed));
    return hashed;
  }

  function checkAdminPin(pin) {
    return verifyPin(pin, adminPinHash());
  }

  function isDefaultPin() {
    return verifyPin(DEFAULT_ADMIN_PIN, adminPinHash());
  }

  function changeAdminPin(newPin) {
    if (!/^\d{4,8}$/.test(String(newPin || ""))) throw new LoyaltyError(400, "PIN must be 4 to 8 digits");
    setSetting.run("admin_pin", JSON.stringify(hashPin(newPin)));
  }

  // ----- helpers -----

  function tierFor(visits, config) {
    let current = config.tiers[0];
    for (const tier of config.tiers) if (visits >= tier.minVisits) current = tier;
    const next = config.tiers.find((t) => t.minVisits > visits) || null;
    return { current, next, visitsToNext: next ? next.minVisits - visits : 0 };
  }

  function profile(customerId, config = getConfig()) {
    const customer = q.customer.get(customerId);
    if (!customer) return null;
    const tier = tierFor(customer.visits, config);
    const active = config.rewards.filter((r) => r.active);
    const redeemable = active.filter((r) => r.points <= customer.points).sort((a, b) => a.points - b.points);
    const upcoming = active
      .filter((r) => r.points > customer.points)
      .sort((a, b) => a.points - b.points)
      .map((r) => {
        const pointsNeeded = r.points - customer.points;
        return { ...r, pointsNeeded, pesosNeeded: pointsNeeded * config.pesosPerPoint };
      });
    return {
      customer: { ...customer, bonus_carry: Math.round(customer.bonus_carry * 1000) / 1000 },
      cards: q.cardsOf.all(customerId),
      tier,
      redeemable,
      upcoming,
      pesosPerPoint: config.pesosPerPoint,
    };
  }

  function requireCustomer(id) {
    const customer = q.customer.get(Number(id));
    if (!customer) throw new LoyaltyError(404, "Customer not found");
    return customer;
  }

  // ----- public operations -----

  function lookupCard(uid) {
    const normalized = normalizeUid(uid);
    const card = findCard(normalized);
    if (!card) return { uid: normalized, registered: false };
    if (!card.active) {
      const owner = q.customer.get(card.customer_id);
      return { uid: card.uid, registered: true, active: false, ownerName: owner?.name || "" };
    }
    return { uid: card.uid, registered: true, active: true, ...profile(card.customer_id) };
  }

  function registerCustomer({ name, phone, notes, cardUid }) {
    const cleanName = String(name || "").trim().slice(0, 80);
    if (!cleanName) throw new LoyaltyError(400, "Customer name is required");
    const uid = cardUid ? normalizeUid(cardUid) : null;
    return transaction(() => {
      if (uid && findCard(uid)) throw new LoyaltyError(409, "This card is already registered");
      const { lastInsertRowid } = q.insertCustomer.run(cleanName, String(phone || "").trim().slice(0, 30), String(notes || "").slice(0, 500));
      if (uid) q.insertCard.run(uid, Number(lastInsertRowid));
      return profile(Number(lastInsertRowid));
    });
  }

  function updateCustomer(id, { name, phone, notes }) {
    const customer = requireCustomer(id);
    const cleanName = String(name ?? customer.name).trim().slice(0, 80);
    if (!cleanName) throw new LoyaltyError(400, "Customer name is required");
    q.updateCustomer.run(cleanName, String(phone ?? customer.phone).trim().slice(0, 30), String(notes ?? customer.notes).slice(0, 500), customer.id);
    return profile(customer.id);
  }

  // Link a card to a customer. replaceOld = deactivate their other cards (lost card).
  function assignCard(id, cardUid, replaceOld) {
    const customer = requireCustomer(id);
    const uid = normalizeUid(cardUid);
    return transaction(() => {
      const existing = findCard(uid);
      if (existing && existing.customer_id !== customer.id) {
        throw new LoyaltyError(409, "This card belongs to another customer");
      }
      if (replaceOld) q.deactivateCardsOf.run(customer.id);
      if (existing) q.reactivateCard.run(existing.uid);
      else q.insertCard.run(uid, customer.id);
      return profile(customer.id);
    });
  }

  function deactivateCard(cardUid) {
    const uid = normalizeUid(cardUid);
    const card = findCard(uid);
    if (!card) throw new LoyaltyError(404, "Card not found");
    q.deactivateCard.run(card.uid);
    return profile(card.customer_id);
  }

  function calculateEarn(customer, amount, config) {
    const base = Math.floor(amount / config.pesosPerPoint);
    const visitsAfter = customer.visits + 1;
    const { current } = tierFor(customer.visits, config);
    let carry = customer.bonus_carry + base * current.bonusRate;
    const bonus = Math.floor(carry + 1e-9);
    carry = Math.max(0, carry - bonus);
    return { base, bonus, total: base + bonus, carry, visitsAfter, tierName: current.name };
  }

  function previewEarn(id, amount) {
    const customer = requireCustomer(id);
    const value = Math.round(Number(amount));
    if (!Number.isFinite(value) || value <= 0) throw new LoyaltyError(400, "Enter an amount");
    return calculateEarn(customer, value, getConfig());
  }

  function earn(id, { orderId, amount, note, device }) {
    const config = getConfig();
    return transaction(() => {
      const customer = requireCustomer(id);
      let value;
      let order = null;
      if (orderId) {
        order = q.order.get(String(orderId));
        if (!order) throw new LoyaltyError(404, "Order not found");
        if (order.status === "cancelled") throw new LoyaltyError(400, "Cancelled orders can't earn points");
        if (!order.paid) throw new LoyaltyError(400, "Mark the order as paid first");
        const claimed = q.orderClaimed.get(order.id);
        if (claimed) throw new LoyaltyError(409, `Points for ${order.order_number} were already given to ${claimed.name}`);
        value = order.total;
      } else {
        value = Math.round(Number(amount));
        if (!Number.isFinite(value) || value <= 0 || value > 1_000_000) throw new LoyaltyError(400, "Enter a valid amount");
      }

      const result = calculateEarn(customer, value, config);
      q.applyPoints.run(customer.points + result.total, result.carry, result.visitsAfter, customer.total_spent + value, customer.id);
      const label = order ? `Order ${order.order_number}` : "Counter sale";
      const bonusText = result.bonus ? ` (+${result.bonus} ${result.tierName} bonus)` : "";
      q.insertLedger.run(customer.id, "earn", result.total, value, order ? order.id : null, null,
        `${label}: ₱${value}${bonusText}${note ? ` – ${String(note).slice(0, 200)}` : ""}`, String(device || "").slice(0, 60));
      return { earned: result, ...profile(customer.id, config) };
    });
  }

  function redeem(id, { rewardId, device }) {
    const config = getConfig();
    return transaction(() => {
      const customer = requireCustomer(id);
      const reward = config.rewards.find((r) => r.id === rewardId && r.active);
      if (!reward) throw new LoyaltyError(404, "Reward not found");
      if (customer.points < reward.points) {
        throw new LoyaltyError(400, `Not enough points (needs ${reward.points}, has ${customer.points})`);
      }
      q.applyPoints.run(customer.points - reward.points, customer.bonus_carry, customer.visits, customer.total_spent, customer.id);
      q.insertLedger.run(customer.id, "redeem", -reward.points, 0, null, reward.title, `Redeemed: ${reward.title}`, String(device || "").slice(0, 60));
      return { redeemed: reward, ...profile(customer.id, config) };
    });
  }

  function adjust(id, { points, note, device }) {
    const delta = Math.round(Number(points));
    if (!Number.isFinite(delta) || delta === 0) throw new LoyaltyError(400, "Enter a non-zero number of points");
    const reason = String(note || "").trim();
    if (!reason) throw new LoyaltyError(400, "A reason is required for adjustments");
    return transaction(() => {
      const customer = requireCustomer(id);
      const next = customer.points + delta;
      if (next < 0) throw new LoyaltyError(400, "Points can't go below zero");
      q.applyPoints.run(next, customer.bonus_carry, customer.visits, customer.total_spent, customer.id);
      q.insertLedger.run(customer.id, "adjust", delta, 0, null, null, `Adjustment: ${reason.slice(0, 200)}`, String(device || "").slice(0, 60));
      return profile(customer.id);
    });
  }

  function searchCustomers(term) {
    const t = String(term || "").trim();
    return t ? q.search.all(`%${t}%`, `%${t}%`) : q.recent.all();
  }

  function customerDetail(id) {
    requireCustomer(id);
    return { ...profile(Number(id)), history: q.ledgerOf.all(Number(id), 100) };
  }

  function startOfToday() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }

  function claimableOrders() {
    return q.claimable.all(startOfToday());
  }

  function recentActivity(limit = 50) {
    return q.ledgerRecent.all(Math.min(200, Math.max(1, Number(limit) || 50)));
  }

  function stats() {
    const since = startOfToday();
    return q.stats.get(since, since);
  }

  return {
    getConfig,
    saveConfig,
    checkAdminPin,
    isDefaultPin,
    changeAdminPin,
    lookupCard,
    registerCustomer,
    updateCustomer,
    assignCard,
    deactivateCard,
    previewEarn,
    earn,
    redeem,
    adjust,
    searchCustomers,
    customerDetail,
    claimableOrders,
    recentActivity,
    stats,
  };
}

module.exports = { createLoyalty, LoyaltyError, normalizeUid, DEFAULT_CONFIG };
