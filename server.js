// Begin Again Cafe - local server.
// Serves the ordering app, staff board, points app and admin app, and stores
// everything in a local SQLite file. Requires Node.js 22.13+ (built-in node:sqlite).

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
process.title = "BAC Cafe Server";
const { openDatabase } = require("./lib/db");
const { createLoyalty, LoyaltyError } = require("./lib/loyalty");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = __dirname;
const DATA_DIR = process.env.BAC_DATA_DIR || path.join(ROOT, "data");
const BACKUP_DIR = process.env.BAC_BACKUP_DIR || path.join(DATA_DIR, "backups");
const BACKUPS_TO_KEEP = 30;
const VERSION = require("./package.json").version;

const { db, dbPath } = openDatabase(DATA_DIR);
const loyalty = createLoyalty(db);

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
  return row ? { ...row, items: parseJSON(row.items, []), paid: Boolean(row.paid) } : null;
}

function accountRow(row) {
  return row
    ? { ...row, requires_password: Boolean(row.requires_password), milestones_reached: parseJSON(row.milestones_reached, []) }
    : null;
}

function localDay(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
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
  orderInsert: db.prepare(`
    INSERT INTO orders (id, order_number, customer_name, service_mode, customer_phone, order_notes,
      items, subtotal, service_fee, total, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  orderUpdate: db.prepare(`
    UPDATE orders SET customer_name = ?, service_mode = ?, customer_phone = ?, order_notes = ?,
      items = ?, subtotal = ?, service_fee = ?, total = ?, status = ?, updated_at = ${NOW}
    WHERE id = ?`),
  orderStatus: db.prepare(`UPDATE orders SET status = ?, updated_at = ${NOW} WHERE id = ?`),
  orderPaid: db.prepare(`UPDATE orders SET paid = ?, paid_at = CASE WHEN ? THEN ${NOW} ELSE NULL END,
    updated_at = ${NOW} WHERE id = ?`),
  nextOrderNumber: db.prepare(`
    INSERT INTO order_counters (day, last) VALUES (?, 1)
    ON CONFLICT(day) DO UPDATE SET last = last + 1
    RETURNING last`),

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

// ---------- Live events (Server-Sent Events) ----------
// Phones post NFC taps here; every open points screen (PC or phone) receives them instantly.

const eventClients = new Set();
let lastTap = null;

// USB NFC reader on this PC (reported by installer/nfc-reader.ps1) and a pending "write a card" job.
let pcReader = null;
let writeJob = null;
const WRITE_JOB_TTL = 60 * 1000;

function activeWriteJob() {
  if (writeJob && Date.now() - writeJob.createdAt > WRITE_JOB_TTL) writeJob = null;
  return writeJob;
}

function nfcStatus() {
  const online = Boolean(pcReader && Date.now() - pcReader.lastSeen < 10000);
  return {
    pcReaderOnline: online && pcReader.readers.length > 0,
    helperRunning: online,
    readers: online ? pcReader.readers : [],
    writeJob: activeWriteJob(),
  };
}

function broadcast(type, data) {
  const message = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of eventClients) client.write(message);
}

setInterval(() => {
  for (const client of eventClients) client.write(": keep-alive\n\n");
}, 25000).unref();

// ---------- Backups ----------

function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => /^bac-\d{4}-\d{2}-\d{2}(-\d{6})?\.db$/.test(f))
    .sort()
    .reverse()
    .map((name) => {
      const stat = fs.statSync(path.join(BACKUP_DIR, name));
      return { name, size: stat.size, created_at: stat.mtime.toISOString() };
    });
}

function runBackup(tag) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const name = `bac-${localDay()}${tag ? `-${tag}` : ""}.db`;
  const target = path.join(BACKUP_DIR, name);
  if (fs.existsSync(target)) fs.unlinkSync(target);
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  for (const old of listBackups().slice(BACKUPS_TO_KEEP)) {
    fs.unlinkSync(path.join(BACKUP_DIR, old.name));
  }
  return { name, path: target };
}

function dailyBackup() {
  try {
    const today = `bac-${localDay()}.db`;
    if (!fs.existsSync(path.join(BACKUP_DIR, today))) {
      const { path: where } = runBackup();
      console.log(`Daily backup saved: ${where}`);
    }
  } catch (error) {
    console.error("Backup failed:", error.message);
  }
}

// ---------- API helpers ----------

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
      if (parsed === undefined || parsed === null || typeof parsed !== "object") {
        return reject(new HttpError(400, "Invalid JSON"));
      }
      resolve(parsed);
    });
    request.on("error", reject);
  });
}

// Simple lockout against guessing the admin PIN: 5 wrong tries -> 5 minute wait.
const pinFailures = new Map();
function requireAdmin(request) {
  const ip = request.socket.remoteAddress || "unknown";
  const entry = pinFailures.get(ip) || { count: 0, until: 0 };
  if (entry.until > Date.now()) {
    throw new HttpError(429, "Too many wrong PINs. Try again in a few minutes.");
  }
  const pin = request.headers["x-admin-pin"];
  if (!pin || !loyalty.checkAdminPin(pin)) {
    entry.count += 1;
    if (entry.count >= 5) {
      entry.until = Date.now() + 5 * 60 * 1000;
      entry.count = 0;
    }
    pinFailures.set(ip, entry);
    throw new HttpError(401, "Wrong admin PIN");
  }
  pinFailures.delete(ip);
}

function deviceName(request, body) {
  return String(body?.device || request.headers["x-device"] || request.socket.remoteAddress || "").slice(0, 60);
}

// ---------- API routes ----------

async function handleApi(request, response, url) {
  const method = request.method;
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const [resource, id, sub] = parts;

  if (resource === "health" && method === "GET") {
    return { ok: true, app: "begin-again-cafe", version: VERSION, name: os.hostname(), addresses: lanAddresses().map((a) => `http://${a}:${PORT}`) };
  }

  // Live event stream
  if (resource === "events" && method === "GET") {
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });
    response.write(": connected\n\n");
    eventClients.add(response);
    request.on("close", () => eventClients.delete(response));
    return undefined; // response handled here
  }

  // ----- NFC -----
  if (resource === "nfc" && id === "tap" && method === "POST") {
    const body = await readBody(request);
    const result = loyalty.lookupCard(body.uid);
    lastTap = { ...result, device: deviceName(request, body), at: new Date().toISOString(), seq: (lastTap?.seq || 0) + 1 };
    broadcast("tap", lastTap);
    return lastTap;
  }
  if (resource === "nfc" && id === "last" && method === "GET") {
    return lastTap;
  }
  // USB reader helper (installer/nfc-reader.ps1) reports in every few seconds and picks up write jobs.
  if (resource === "nfc" && id === "reader-status" && method === "POST") {
    const body = await readBody(request);
    const wasOnline = nfcStatus().pcReaderOnline;
    pcReader = {
      device: String(body.device || "PC reader").slice(0, 60),
      readers: Array.isArray(body.readers) ? body.readers.map((r) => String(r).slice(0, 120)).slice(0, 8) : [],
      lastSeen: Date.now(),
    };
    if (nfcStatus().pcReaderOnline !== wasOnline) broadcast("nfc-status", nfcStatus());
    return { writeJob: activeWriteJob() };
  }
  if (resource === "nfc" && id === "status" && method === "GET") {
    return nfcStatus();
  }
  if (resource === "nfc" && id === "write" && !sub && method === "POST") {
    const body = await readBody(request);
    const cardNumber = String(body.cardNumber || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
    if (cardNumber.length < 4 || cardNumber.length > 32) throw new HttpError(400, "Card number must be 4-32 letters/numbers");
    if (!nfcStatus().pcReaderOnline) throw new HttpError(409, "No USB card reader is connected to the PC");
    writeJob = { id: `w${Date.now()}`, cardNumber, createdAt: Date.now() };
    broadcast("nfc-status", nfcStatus());
    return writeJob;
  }
  if (resource === "nfc" && id === "write" && sub === "cancel" && method === "POST") {
    writeJob = null;
    broadcast("nfc-status", nfcStatus());
    return { ok: true };
  }
  if (resource === "nfc" && id === "write-result" && method === "POST") {
    const body = await readBody(request);
    if (writeJob && body.jobId === writeJob.id) writeJob = null;
    const result = { ok: Boolean(body.ok), message: String(body.message || "").slice(0, 200), cardNumber: String(body.cardNumber || "") };
    broadcast("write", result);
    return { ok: true };
  }

  // ----- Cards -----
  if (resource === "cards" && id && !sub && method === "GET") {
    return loyalty.lookupCard(id);
  }
  if (resource === "cards" && id && sub === "deactivate" && method === "POST") {
    requireAdmin(request);
    const result = loyalty.deactivateCard(id);
    broadcast("points", { customerId: result.customer.id });
    return result;
  }

  // ----- Customers -----
  if (resource === "customers") {
    if (!id && method === "GET") return loyalty.searchCustomers(url.searchParams.get("q"));
    if (!id && method === "POST") {
      const body = await readBody(request);
      const result = loyalty.registerCustomer(body);
      broadcast("points", { customerId: result.customer.id });
      return result;
    }
    if (id && !sub && method === "GET") return loyalty.customerDetail(id);
    if (id && !sub && method === "PATCH") {
      requireAdmin(request);
      return loyalty.updateCustomer(id, await readBody(request));
    }
    if (id && sub === "cards" && method === "POST") {
      const body = await readBody(request);
      const result = loyalty.assignCard(id, body.uid, body.replaceOld !== false);
      broadcast("points", { customerId: result.customer.id });
      return result;
    }
    if (id && sub === "preview" && method === "GET") {
      return loyalty.previewEarn(id, url.searchParams.get("amount"));
    }
    if (id && sub === "earn" && method === "POST") {
      const body = await readBody(request);
      const result = loyalty.earn(id, { ...body, device: deviceName(request, body) });
      broadcast("points", { customerId: result.customer.id, orderId: body.orderId || null });
      return result;
    }
    if (id && sub === "redeem" && method === "POST") {
      const body = await readBody(request);
      const result = loyalty.redeem(id, { ...body, device: deviceName(request, body) });
      broadcast("points", { customerId: result.customer.id });
      return result;
    }
    if (id && sub === "adjust" && method === "POST") {
      requireAdmin(request);
      const body = await readBody(request);
      const result = loyalty.adjust(id, { ...body, device: deviceName(request, body) });
      broadcast("points", { customerId: result.customer.id });
      return result;
    }
  }

  // ----- Loyalty settings -----
  if (resource === "loyalty") {
    if (id === "config" && method === "GET") return loyalty.getConfig();
    if (id === "config" && method === "PUT") {
      requireAdmin(request);
      const config = loyalty.saveConfig(await readBody(request));
      broadcast("config", {});
      return config;
    }
    if (id === "claimable-orders" && method === "GET") return loyalty.claimableOrders();
    if (id === "activity" && method === "GET") return loyalty.recentActivity(url.searchParams.get("limit"));
    if (id === "stats" && method === "GET") return loyalty.stats();
  }

  // ----- Admin -----
  if (resource === "admin") {
    if (id === "login" && method === "POST") {
      requireAdmin(request);
      return { ok: true, defaultPin: loyalty.isDefaultPin() };
    }
    if (id === "pin" && method === "PUT") {
      requireAdmin(request);
      const body = await readBody(request);
      loyalty.changeAdminPin(body.newPin);
      return { ok: true };
    }
    if (id === "backups" && method === "GET") {
      requireAdmin(request);
      return { folder: BACKUP_DIR, database: dbPath, backups: listBackups() };
    }
    if (id === "backups" && method === "POST") {
      requireAdmin(request);
      const now = new Date();
      const tag = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, "0")).join("");
      return runBackup(tag);
    }
  }

  // ----- Menu & app settings (ordering app) -----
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

  // ----- Orders -----
  if (resource === "orders") {
    if (method === "GET" && !id) return stmt.ordersAll.all().map(orderRow);
    if (method === "GET" && id && !sub) return orderRow(stmt.orderOne.get(id));
    if (method === "PUT" && id && !sub) {
      const o = await readBody(request);
      const status = ORDER_STATUSES.has(o.status) ? o.status : "new";
      const fields = [
        String(o.customer_name || "Guest").slice(0, 80),
        String(o.service_mode || "").slice(0, 80),
        String(o.customer_phone || "").slice(0, 30),
        String(o.order_notes || "").slice(0, 500),
        JSON.stringify(Array.isArray(o.items) ? o.items : []),
        toInt(o.subtotal),
        toInt(o.service_fee),
        toInt(o.total),
        status,
      ];
      if (stmt.orderOne.get(id)) {
        stmt.orderUpdate.run(...fields, id);
      } else {
        // The PC hands out order numbers so two phones never get the same one.
        const { last } = stmt.nextOrderNumber.get(localDay());
        stmt.orderInsert.run(id, `BAC-${String(last).padStart(3, "0")}`, ...fields);
      }
      broadcast("orders", { id });
      return orderRow(stmt.orderOne.get(id));
    }
    if (method === "PATCH" && id && sub === "status") {
      const body = await readBody(request);
      if (!ORDER_STATUSES.has(body.status)) throw new HttpError(400, "Invalid status");
      const result = stmt.orderStatus.run(body.status, id);
      if (!result.changes) throw new HttpError(404, "Order not found");
      broadcast("orders", { id });
      return orderRow(stmt.orderOne.get(id));
    }
    if (method === "PATCH" && id && sub === "paid") {
      const body = await readBody(request);
      const paid = body.paid !== false ? 1 : 0;
      const result = stmt.orderPaid.run(paid, paid, id);
      if (!result.changes) throw new HttpError(404, "Order not found");
      broadcast("orders", { id });
      return orderRow(stmt.orderOne.get(id));
    }
  }

  // ----- Legacy online accounts (old customer app) -----
  if (resource === "accounts") {
    if (method === "GET" && id) return accountRow(stmt.accountOne.get(id.trim()));
    if ((method === "POST" && !id) || (method === "PUT" && id)) {
      const a = await readBody(request);
      const username = String(id || a.username || "").trim();
      if (!username) throw new HttpError(400, "username is required");
      const existing = stmt.accountOne.get(username);
      const milestones = JSON.stringify(Array.isArray(a.milestones_reached) ? a.milestones_reached : []);
      const lastUpdated = a.last_updated || new Date().toISOString();
      const insertArgs = [
        username,
        String(a.display_name || username),
        a.requires_password === false ? 0 : 1,
        a.password_hash || null,
        toInt(a.points),
        toInt(a.order_count),
        Number(a.bonus_carry) || 0,
        milestones,
        lastUpdated,
      ];
      if (method === "POST") {
        if (existing) throw new HttpError(409, "Account already exists");
        stmt.accountInsert.run(...insertArgs);
      } else if (existing) {
        const hasHash = Object.prototype.hasOwnProperty.call(a, "password_hash");
        stmt.accountUpdate.run(
          insertArgs[1], insertArgs[2], insertArgs[4], insertArgs[5], insertArgs[6], milestones, lastUpdated,
          hasHash ? 1 : 0, hasHash ? a.password_hash : null, username,
        );
      } else {
        stmt.accountInsert.run(...insertArgs);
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
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".apk": "application/vnd.android.package-archive",
};

// Never serve the database, source tooling or build folders.
const BLOCKED_PREFIXES = ["/data", "/.git", "/.idea", "/node_modules", "/lib", "/android", "/installer", "/runtime"];

function serveStatic(url, response) {
  let requestPath;
  try {
    requestPath = decodeURIComponent(url.pathname);
  } catch {
    response.writeHead(400);
    response.end("Bad request");
    return;
  }
  if (requestPath === "/") requestPath = "/index.html";

  const filePath = path.resolve(ROOT, "." + path.posix.normalize(requestPath));
  const relative = "/" + path.relative(ROOT, filePath).split(path.sep).join("/");
  const blocked =
    !filePath.startsWith(ROOT + path.sep) ||
    BLOCKED_PREFIXES.some((p) => relative.toLowerCase() === p || relative.toLowerCase().startsWith(p + "/")) ||
    /\.(db|db-wal|db-shm|bat|ps1|nsi)$/i.test(relative);
  if (blocked) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      const notFound = error.code === "ENOENT" || error.code === "EISDIR";
      response.writeHead(notFound ? 404 : 500);
      response.end(notFound ? "Not found" : "Server error");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    response.writeHead(200, {
      "Content-Type": contentTypes[ext] || "application/octet-stream",
      "Cache-Control": ext === ".html" || ext === ".js" || ext === ".css" ? "no-cache" : "max-age=3600",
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
    // The APKs load pages from this server, but allow cross-origin calls too.
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Pin, X-Device");
    if (request.method === "OPTIONS") {
      response.writeHead(204);
      response.end();
      return;
    }
    try {
      const data = await handleApi(request, response, url);
      if (response.headersSent) return; // event stream
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      response.end(JSON.stringify({ data: data ?? null }));
    } catch (error) {
      const status = error instanceof HttpError || error instanceof LoyaltyError ? error.status : 500;
      if (status === 500) console.error(error);
      if (response.headersSent) return;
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

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. Is the BAC server already running?`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Begin Again Cafe server v${VERSION} is running.`);
  console.log("");
  console.log(`  On this PC:   http://localhost:${PORT}/            (menu of all screens)`);
  for (const address of lanAddresses()) {
    console.log(`  On Wi-Fi:     http://${address}:${PORT}/`);
  }
  console.log("");
  console.log(`  Data file:    ${dbPath}`);
  console.log(`  Backups:      ${BACKUP_DIR}`);
  console.log("");
  console.log("  Keep this window open while the cafe is open. Close it to stop the server.");
  dailyBackup();
  setInterval(dailyBackup, 60 * 60 * 1000).unref();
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
