"use strict";

/**
 * Personal workspace — server + database.
 * Tanpa dependency eksternal: hanya node:http, node:fs, node:sqlite (bawaan Node v22+).
 *
 *   node server.js            -> http://127.0.0.1:8765
 *   PORT=9000 node server.js  -> ganti port
 *
 * REST API:
 *   GET    /api/health
 *   GET    /api/tasks
 *   PUT    /api/tasks/:id     { title, note, status, position }  (upsert)
 *   DELETE /api/tasks/:id
 *   POST   /api/tasks/order   { columns: { todo:[id], progress:[id], done:[id] } }
 */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const ROOT = __dirname;
const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8765);
const DATA_DIR = path.join(ROOT, "data");
const DB_FILE = path.join(DATA_DIR, "workspace.db");
const STATUSES = ["todo", "progress", "done"];
const MAX_BODY = 100 * 1024;

const SEED = [
  { title: "Review Q4 design tokens", note: "Audit the colour and type scales before handoff.", status: "todo" },
  { title: "Outline onboarding email sequence", note: "Five touchpoints, warm and concise.", status: "todo" },
  { title: "Book studio time for the shoot", note: "", status: "todo" },
  { title: "Refresh the landing page hero", note: "Waiting on the final copy pass.", status: "progress" },
  { title: "Sync with the growth team", note: "Align on the launch timeline.", status: "progress" },
  { title: "Ship the analytics dashboard", note: "", status: "done" },
  { title: "Publish changelog v2.4", note: "", status: "done" }
];

/* ---------------- database ---------------- */

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_FILE);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
db.exec(`
  CREATE TABLE IF NOT EXISTS tasks (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL DEFAULT '',
    note       TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'todo',
    position   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_tasks_status_position ON tasks (status, position);
`);

const q = {
  list: db.prepare(
    "SELECT id, title, note, status, position FROM tasks ORDER BY position, created_at"
  ),
  get: db.prepare("SELECT id, title, note, status, position FROM tasks WHERE id = ?"),
  upsert: db.prepare(`
    INSERT INTO tasks (id, title, note, status, position, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      note = excluded.note,
      status = excluded.status,
      position = excluded.position,
      updated_at = datetime('now')
  `),
  remove: db.prepare("DELETE FROM tasks WHERE id = ?"),
  place: db.prepare(
    "UPDATE tasks SET status = ?, position = ?, updated_at = datetime('now') WHERE id = ?"
  ),
  count: db.prepare("SELECT COUNT(*) AS n FROM tasks")
};

seedIfEmpty();

function seedIfEmpty() {
  const flag = db.prepare("SELECT value FROM meta WHERE key = 'seeded'").get();
  if (flag) return;

  const counters = { todo: 0, progress: 0, done: 0 };
  const insert = db.prepare(
    "INSERT INTO tasks (id, title, note, status, position) VALUES (?, ?, ?, ?, ?)"
  );
  SEED.forEach(function (task) {
    insert.run(crypto.randomUUID(), task.title, task.note, task.status, counters[task.status]++);
  });
  db.prepare("INSERT INTO meta (key, value) VALUES ('seeded', '1')").run();
  console.log("[db] " + SEED.length + " sample tasks seeded");
}

/* ---------------- helpers ---------------- */

function cleanText(value, max) {
  return String(value == null ? "" : value).replace(/\s+$/, "").slice(0, max);
}
function cleanStatus(value) {
  return STATUSES.indexOf(value) > -1 ? value : "todo";
}
function cleanPosition(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}
function sendJSON(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store"
  });
  res.end(payload);
}
function readBody(req) {
  return new Promise(function (resolve, reject) {
    let raw = "";
    req.on("data", function (chunk) {
      raw += chunk;
      if (raw.length > MAX_BODY) {
        reject(Object.assign(new Error("Payload too large"), { code: 413 }));
        req.destroy();
      }
    });
    req.on("end", function () {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(Object.assign(new Error("Invalid JSON body"), { code: 400 }));
      }
    });
    req.on("error", reject);
  });
}

/* ---------------- api ---------------- */

async function handleApi(req, res, pathname) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, PUT, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const route = pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");
  const parts = route ? route.split("/") : [];

  if (parts[0] === "health" && parts.length === 1 && req.method === "GET") {
    return sendJSON(res, 200, {
      ok: true,
      database: DB_FILE,
      tasks: q.count.get().n
    });
  }

  if (parts[0] === "tasks" && parts.length === 1 && req.method === "GET") {
    return sendJSON(res, 200, { tasks: q.list.all() });
  }

  if (parts[0] === "tasks" && parts.length === 2 && req.method === "PUT") {
    const id = decodeURIComponent(parts[1]).slice(0, 64);
    if (!id) return sendJSON(res, 400, { error: "Missing task id" });

    const body = await readBody(req);
    const current = q.get.get(id);
    const title = body.title === undefined ? (current ? current.title : "") : cleanText(body.title, 200);
    const note = body.note === undefined ? (current ? current.note : "") : cleanText(body.note, 2000);
    const status = body.status === undefined ? (current ? current.status : "todo") : cleanStatus(body.status);
    const position = body.position === undefined ? (current ? current.position : 0) : cleanPosition(body.position);

    q.upsert.run(id, title, note, status, position);
    return sendJSON(res, 200, { task: q.get.get(id) });
  }

  if (parts[0] === "tasks" && parts.length === 2 && req.method === "DELETE") {
    const id = decodeURIComponent(parts[1]).slice(0, 64);
    const result = q.remove.run(id);
    return sendJSON(res, 200, { ok: true, removed: result.changes });
  }

  if (parts[0] === "tasks" && parts[1] === "order" && req.method === "POST") {
    const body = await readBody(req);
    const columns = body && body.columns;
    if (!columns || typeof columns !== "object") {
      return sendJSON(res, 400, { error: "Expected { columns: { todo: [], progress: [], done: [] } }" });
    }

    let moved = 0;
    db.exec("BEGIN");
    try {
      STATUSES.forEach(function (status) {
        const ids = Array.isArray(columns[status]) ? columns[status] : [];
        ids.slice(0, 500).forEach(function (rawId, index) {
          moved += q.place.run(status, index, String(rawId).slice(0, 64)).changes;
        });
      });
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return sendJSON(res, 200, { ok: true, updated: moved });
  }

  return sendJSON(res, 404, { error: "Unknown endpoint: " + req.method + " " + pathname });
}

/* ---------------- static files ---------------- */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};
const BLOCKED = /(^|[\\/])(data|node_modules|\.git)([\\/]|$)|(^|[\\/])server\.js$/;

function serveStatic(res, pathname) {
  let rel = "/index.html";
  try {
    rel = decodeURIComponent(pathname);
  } catch (err) {
    return sendJSON(res, 400, { error: "Malformed path" });
  }
  if (rel === "/" || rel === "") rel = "/index.html";
  if (rel.indexOf("\0") > -1) return sendJSON(res, 400, { error: "Malformed path" });

  const filePath = path.resolve(ROOT, "." + rel);
  const inside = filePath === ROOT || filePath.startsWith(ROOT + path.sep);
  if (!inside || BLOCKED.test(filePath.slice(ROOT.length))) {
    return sendJSON(res, 403, { error: "Forbidden" });
  }

  fs.stat(filePath, function (err, stat) {
    if (err || !stat.isFile()) return sendJSON(res, 404, { error: "Not found: " + rel });
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": "no-cache"
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ---------------- server ---------------- */

const server = http.createServer(function (req, res) {
  const pathname = new URL(req.url, "http://" + (req.headers.host || HOST)).pathname;

  if (pathname.indexOf("/api/") === 0 || pathname === "/api") {
    handleApi(req, res, pathname).catch(function (err) {
      console.error("[api]", err.message);
      if (res.headersSent) return res.end();
      sendJSON(res, err.code || 500, { error: err.message });
    });
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    return sendJSON(res, 405, { error: "Method not allowed" });
  }
  serveStatic(res, pathname);
});

server.listen(PORT, HOST, function () {
  console.log("Personal workspace running at http://" + HOST + ":" + PORT);
  console.log("Database: " + DB_FILE);
  console.log("Tasks in database: " + q.count.get().n);
});

server.on("error", function (err) {
  if (err.code === "EADDRINUSE") {
    console.error("Port " + PORT + " is already in use. Start with: PORT=8766 node server.js");
  } else {
    console.error("Server error:", err.message);
  }
  process.exit(1);
});

function shutdown() {
  server.close(function () {
    db.close();
    console.log("Server stopped, database closed.");
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
