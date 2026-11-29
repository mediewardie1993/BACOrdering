// Database setup and migrations (SQLite file via Node's built-in node:sqlite).
const fs = require("fs");
const path = require("path");

// Hide Node's "SQLite is experimental" warning so the server window stays clean.
const originalEmit = process.emitWarning;
process.emitWarning = function (warning, ...args) {
  const text = typeof warning === "string" ? warning : warning?.message || "";
  if (/SQLite is an experimental feature/i.test(text)) return;
  return originalEmit.call(process, warning, ...args);
};
const { DatabaseSync } = require("node:sqlite");

function openDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, "bac.db");
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;

    CREATE TABLE IF NOT EXISTS menu_items (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      price INTEGER NOT NULL CHECK (price >= 0),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      order_number TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      service_mode TEXT NOT NULL,
      customer_phone TEXT NOT NULL DEFAULT '',
      order_notes TEXT NOT NULL DEFAULT '',
      items TEXT NOT NULL DEFAULT '[]',
      subtotal INTEGER NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
      service_fee INTEGER NOT NULL DEFAULT 0 CHECK (service_fee >= 0),
      total INTEGER NOT NULL DEFAULT 0 CHECK (total >= 0),
      status TEXT NOT NULL DEFAULT 'new'
        CHECK (status IN ('new','preparing','ready','issue','completed','cancelled')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS orders_created_at_idx ON orders (created_at DESC);

    -- Daily order number counter ("BAC-001" resets every day).
    CREATE TABLE IF NOT EXISTS order_counters (
      day TEXT PRIMARY KEY,
      last INTEGER NOT NULL DEFAULT 0
    );

    -- Legacy online accounts (old app). Not used by the NFC points system.
    CREATE TABLE IF NOT EXISTS loyalty_accounts (
      username TEXT PRIMARY KEY COLLATE NOCASE,
      display_name TEXT NOT NULL,
      requires_password INTEGER NOT NULL DEFAULT 1,
      password_hash TEXT,
      points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
      order_count INTEGER NOT NULL DEFAULT 0 CHECK (order_count >= 0),
      bonus_carry REAL NOT NULL DEFAULT 0,
      milestones_reached TEXT NOT NULL DEFAULT '[]',
      last_updated TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    -- NFC points system
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
      bonus_carry REAL NOT NULL DEFAULT 0,
      visits INTEGER NOT NULL DEFAULT 0,
      total_spent INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS cards (
      uid TEXT PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      deactivated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS cards_customer_idx ON cards (customer_id);

    CREATE TABLE IF NOT EXISTS points_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      type TEXT NOT NULL CHECK (type IN ('earn','redeem','adjust')),
      points INTEGER NOT NULL,
      amount INTEGER NOT NULL DEFAULT 0,
      order_id TEXT,
      reward_title TEXT,
      note TEXT NOT NULL DEFAULT '',
      device TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS ledger_customer_idx ON points_ledger (customer_id, created_at DESC);
    -- One order can only ever earn points once.
    CREATE UNIQUE INDEX IF NOT EXISTS ledger_order_once ON points_ledger (order_id)
      WHERE order_id IS NOT NULL AND type = 'earn';
  `);

  // Column migrations for orders (added after the first local version).
  const orderColumns = new Set(db.prepare("PRAGMA table_info(orders)").all().map((c) => c.name));
  if (!orderColumns.has("paid")) db.exec("ALTER TABLE orders ADD COLUMN paid INTEGER NOT NULL DEFAULT 0");
  if (!orderColumns.has("paid_at")) db.exec("ALTER TABLE orders ADD COLUMN paid_at TEXT");

  return { db, dbPath };
}

module.exports = { openDatabase };
