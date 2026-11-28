// Begin Again Cafe - local server.
// Serves the ordering app + staff board and stores all data in a local SQLite file.
// Requires Node.js 22.13+ (uses the built-in node:sqlite module, no npm install needed).

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = __dirname;
const DATA_DIR = process.env.BAC_DATA_DIR || path.join(ROOT, "data");
const DB_PATH = path.join(DATA_DIR, "bac.db");

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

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

  -- Kept temporarily so the current app keeps working; replaced by the NFC points system in step 4.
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
`);

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const ORDER_STATUSES = new Set(["new", "preparing", "ready", "issue", "completed", "cancelled"]);
const SETTING_KEYS = new Set(["featured_drink", "redeemables", "oatmilk_surcharge"]);

const parseJSON = (text, fallback) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

const toInt = (value) => Math.max(0, Math.round(Number(value) || 0));

function orderRow(row) {
  return row ? { ...row, items: parseJSON(row.items, []) } : null;
}

function accountRow(row) {
  return row
    ? {
        ...row,
        requires_password: Boolean(row.requires_password),
        milestones_reached: parseJSON(row.milestones_reached, []),
      }
    : null;
}

const stmt = {
  menuAll: db.prepare("SELECT id, name, category, price FROM menu_items ORDER BY category, name"),
  menuUpsert: db.prepare(`
    INSERT INTO menu_items (id, name, category, price) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, category = excluded.category,
      price = excluded.price, updated_at = ${NOW}`),
  menuOne: db.prepare("SELECT id, name, category, price FROM menu_items WHERE id = ?"),

  settingGet: db.prepare("SELECT value FROM app_settings WHERE key = ?"),
  settingSet: db.prepare(`
    INSERT INTO app_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = ${NOW}`),

  ordersAll: db.prepare("SELECT * FROM orders ORDER BY created_at DESC LIMIT 500"),
  orderOne: db.prepare("SELECT * FROM orders WHERE id = ?"),
  orderUpsert: db.prepare(`
    INSERT INTO orders (id, order_number, customer_name, service_mode, customer_phone, order_notes,
      items, subtotal, service_fee, total, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET order_number = excluded.order_number,
      customer_name = excluded.customer_name, service_mode = excluded.service_mode,
      customer_phone = excluded.customer_phone, order_notes = excluded.order_notes,
      items = excluded.items, subtotal = excluded.subtotal, service_fee = excluded.service_fee,
      total = excluded.total, status = excluded.status, updated_at = ${NOW}`),
  orderStatus: db.prepare(`UPDATE orders SET status = ?, updated_at = ${NOW} WHERE id = ?`),

  accountOne: db.prepare("SELECT * FROM loyalty_accounts WHERE username = ?"),
  accountInsert: db.prepare(`
    INSERT INTO loyalty_accounts (username, display_name, requires_password, password_hash, points,
      order_count, bonus_carry, milestones_reached, last_updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  accountUpdate: db.prepare(`
    UPDATE loyalty_accounts SET display_name = ?, requires_password = ?, points = ?, order_count = ?,
      bonus_carry = ?, milestones_reached = ?, last_updated = ?,
      password_hash = CASE WHEN ? THEN ? ELSE password_hash END
    WHERE username = ?`),
};

// ---------- API ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new HttpError(413, "Request too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (!chunks.length) return resolve({});
      const parsed = parseJSON(Buffer.concat(chunks).toString("utf8"), undefined);
      if (parsed === undefined) return reject(new HttpError(400, "Invalid JSON"));
      resolve(parsed);
    });
    request.on("error", reject);
  });
}

async function handleApi(request, url) {
  const method = request.method;
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const [resource, id, sub] = parts;

  if (resource === "health" && method === "GET") {
    return { ok: true };
  }

  if (resource === "menu") {
    if (method === "GET" && !id) return stmt.menuAll.all();
    if (method === "PUT" && id) {
      const body = await readBody(request);
      if (!body.name || !body.category) throw new HttpError(400, "name and category are required");
      stmt.menuUpsert.run(id, String(body.name), String(body.category), toInt(body.price));
      return stmt.menuOne.get(id);
    }
  }

  if (resource === "settings" && id && SETTING_KEYS.has(id)) {
    if (method === "GET") {
      const row = stmt.settingGet.get(id);
      return row ? parseJSON(row.value, null) : null;
    }
    if (method === "PUT") {
      const body = await readBody(request);
      stmt.settingSet.run(id, JSON.stringify(body.value ?? null));
      return body.value ?? null;
    }
  }

  if (resource === "orders") {
    if (method === "GET" && !id) return stmt.ordersAll.all().map(orderRow);
    if (method === "GET" && id) return orderRow(stmt.orderOne.get(id));
    if (method === "PUT" && id && !sub) {
      const o = await readBody(request);
      const status = ORDER_STATUSES.has(o.status) ? o.status : "new";
      stmt.orderUpsert.run(
        id,
        String(o.order_number || ""),
        String(o.customer_name || "Guest"),
        String(o.service_mode || ""),
        String(o.customer_phone || ""),
        String(o.order_notes || ""),
        JSON.stringify(Array.isArray(o.items) ? o.items : []),
        toInt(o.subtotal),
        toInt(o.service_fee),
        toInt(o.total),
        status,
      );
      return orderRow(stmt.orderOne.get(id));
    }
    if (method === "PATCH" && id && sub === "status") {
      const body = await readBody(request);
      if (!ORDER_STATUSES.has(body.status)) throw new HttpError(400, "Invalid status");
      const result = stmt.orderStatus.run(body.status, id);
      if (!result.changes) throw new HttpError(404, "Order not found");
      return orderRow(stmt.orderOne.get(id));
    }
  }

  if (resource === "accounts") {
    if (method === "GET" && id) return accountRow(stmt.accountOne.get(id.trim()));
    if ((method === "POST" && !id) || (method === "PUT" && id)) {
      const a = await readBody(request);
      const username = String(id || a.username || "").trim();
      if (!username) throw new HttpError(400, "username is required");
      const existing = stmt.accountOne.get(username);
      const milestones = JSON.stringify(Array.isArray(a.milestones_reached) ? a.milestones_reached : []);
      const lastUpdated = a.last_updated || new Date().toISOString();
      if (method === "POST") {
        if (existing) throw new HttpError(409, "Account already exists");
        stmt.accountInsert.run(
          username,
          String(a.display_name || username),
          a.requires_password === false ? 0 : 1,
          a.password_hash || null,
          toInt(a.points),
          toInt(a.order_count),
          Number(a.bonus_carry) || 0,
          milestones,
          lastUpdated,
        );
      } else if (existing) {
        const hasHash = Object.prototype.hasOwnProperty.call(a, "password_hash");
        stmt.accountUpdate.run(
          String(a.display_name || username),
          a.requires_password === false ? 0 : 1,
          toInt(a.points),
          toInt(a.order_count),
          Number(a.bonus_carry) || 0,
          milestones,
          lastUpdated,
          hasHash ? 1 : 0,
          hasHash ? a.password_hash : null,
          username,
        );
      } else {
        stmt.accountInsert.run(
          username,
          String(a.display_name || username),
          a.requires_password === false ? 0 : 1,
          a.password_hash || null,
          toInt(a.points),
          toInt(a.order_count),
          Number(a.bonus_carry) || 0,
          milestones,
          lastUpdated,
        );
      }
      return accountRow(stmt.accountOne.get(username));
    }
  }

  throw new HttpError(404, "Unknown API route");
}

// ---------- Static files ----------

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
};

// Never serve the database or other private folders.
const BLOCKED_PREFIXES = ["/data", "/.git", "/.idea", "/node_modules"];

function serveStatic(url, response) {
  let requestPath = decodeURIComponent(url.pathname);
  if (requestPath === "/") requestPath = "/index.html";

  const filePath = path.resolve(ROOT, "." + path.posix.normalize(requestPath));
  const relative = "/" + path.relative(ROOT, filePath).split(path.sep).join("/");
  if (!filePath.startsWith(ROOT + path.sep) || BLOCKED_PREFIXES.some((p) => relative === p || relative.startsWith(p + "/"))) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(error.code === "ENOENT" || error.code === "EISDIR" ? 404 : 500);
      response.end(error.code === "ENOENT" || error.code === "EISDIR" ? "Not found" : "Server error");
      return;
    }
    response.writeHead(200, {
      "Content-Type": contentTypes[path.extname(filePath).toLowerCase()] || "application/octet-stream",
    });
    response.end(data);
  });
}

// ---------- Server ----------

const server = http.createServer(async (request, response) => {
  let url;
  try {
    url = new URL(request.url, "http://localhost");
  } catch {
    response.writeHead(400);
    response.end("Bad request");
    return;
  }

  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    // Allow the APK (which may load its pages from the phone itself) to call this server.
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (request.method === "OPTIONS") {
      response.writeHead(204);
      response.end();
      return;
    }
    try {
      const data = await handleApi(request, url);
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ data: data ?? null }));
    } catch (error) {
      const status = error.status || 500;
      if (status === 500) console.error(error);
      response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: { message: status === 500 ? "Server error" : error.message } }));
    }
    return;
  }

  serveStatic(url, response);
});

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((net) => net && net.family === "IPv4" && !net.internal)
    .map((net) => net.address);
}

server.listen(PORT, HOST, () => {
  console.log("Begin Again Cafe server is running.");
  console.log(`  On this PC:     http://localhost:${PORT}/mobile.html  (staff: /staff.html)`);
  for (const address of lanAddresses()) {
    console.log(`  On cafe Wi-Fi:  http://${address}:${PORT}/mobile.html`);
  }
  console.log(`  Data file:      ${DB_PATH}`);
});

function shutdown() {
  server.close();
  try {
    db.close();
  } catch {}
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
