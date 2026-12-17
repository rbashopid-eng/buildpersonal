/**
 * Cloudflare Worker untuk aplikasi "Today".
 * Versi Worker dari API di server.js (setup lokal tetap jalan terpisah).
 *
 * Binding: env.DB -> Cloudflare D1
 * Endpoint (sama persis dengan server.js):
 *   GET    /api/health
 *   GET    /api/tasks
 *   PUT    /api/tasks/:id     { title, note, status, position }  (upsert)
 *   DELETE /api/tasks/:id
 *   POST   /api/tasks/order   { columns: { todo:[id], progress:[id], done:[id] } }
 */

const STATUSES = ["todo", "progress", "done"];
const MAX_BODY = 100 * 1024;
const BATCH_LIMIT = 100; // jumlah statement per panggilan env.DB.batch()

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store"
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

function cleanText(value, max) {
  return String(value == null ? "" : value).replace(/\s+$/, "").slice(0, max);
}

function cleanStatus(value) {
  return STATUSES.includes(value) ? value : "todo";
}

function cleanPosition(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function cleanId(value) {
  return decodeURIComponent(value).slice(0, 64);
}

async function readBody(request) {
  const raw = await request.text();
  if (!raw) return {};
  if (raw.length > MAX_BODY) throw new HttpError(413, "Payload too large");
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new HttpError(400, "Invalid JSON body");
  }
}

const SELECT_COLUMNS = "SELECT id, title, note, status, position FROM tasks";

async function getTask(env, id) {
  return env.DB.prepare(`${SELECT_COLUMNS} WHERE id = ?`).bind(id).first();
}

async function handleApi(request, env, pathname) {
  const method = request.method;
  const parts = pathname
    .replace(/^\/api\/?/, "")
    .replace(/\/$/, "")
    .split("/")
    .filter(Boolean);

  // GET /api/health
  if (parts.length === 1 && parts[0] === "health" && method === "GET") {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM tasks").first();
    return json({ ok: true, database: "cloudflare-d1", tasks: row ? row.n : 0 });
  }

  // GET /api/tasks
  if (parts.length === 1 && parts[0] === "tasks" && method === "GET") {
    const result = await env.DB.prepare(`${SELECT_COLUMNS} ORDER BY position, created_at`).all();
    return json({ tasks: result.results || [] });
  }

  // POST /api/tasks/order
  if (parts.length === 2 && parts[0] === "tasks" && parts[1] === "order" && method === "POST") {
    const body = await readBody(request);
    const columns = body ? body.columns : null;
    if (!columns || typeof columns !== "object") {
      throw new HttpError(400, "Expected { columns: { todo: [], progress: [], done: [] } }");
    }

    const statements = [];
    STATUSES.forEach((status) => {
      const ids = Array.isArray(columns[status]) ? columns[status] : [];
      ids.slice(0, 500).forEach((rawId, index) => {
        statements.push(
          env.DB.prepare(
            "UPDATE tasks SET status = ?, position = ?, updated_at = datetime('now') WHERE id = ?"
          ).bind(status, index, String(rawId).slice(0, 64))
        );
      });
    });

    let updated = 0;
    for (let i = 0; i < statements.length; i += BATCH_LIMIT) {
      const results = await env.DB.batch(statements.slice(i, i + BATCH_LIMIT));
      results.forEach((result) => {
        updated += result.meta ? result.meta.changes || 0 : 0;
      });
    }
    return json({ ok: true, updated });
  }

  // PUT /api/tasks/:id  dan  DELETE /api/tasks/:id
  if (parts.length === 2 && parts[0] === "tasks" && (method === "PUT" || method === "DELETE")) {
    const id = cleanId(parts[1]);
    if (!id) throw new HttpError(400, "Missing task id");

    if (method === "DELETE") {
      const result = await env.DB.prepare("DELETE FROM tasks WHERE id = ?").bind(id).run();
      return json({ ok: true, removed: result.meta ? result.meta.changes || 0 : 0 });
    }

    const body = await readBody(request);
    const current = await getTask(env, id);
    const title = body.title === undefined ? (current ? current.title : "") : cleanText(body.title, 200);
    const note = body.note === undefined ? (current ? current.note : "") : cleanText(body.note, 2000);
    const status = body.status === undefined ? (current ? current.status : "todo") : cleanStatus(body.status);
    const position =
      body.position === undefined ? (current ? current.position : 0) : cleanPosition(body.position);

    await env.DB.prepare(
      `INSERT INTO tasks (id, title, note, status, position, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         note = excluded.note,
         status = excluded.status,
         position = excluded.position,
         updated_at = datetime('now')`
    )
      .bind(id, title, note, status, position)
      .run();

    return json({ task: await getTask(env, id) });
  }

  throw new HttpError(404, `Unknown endpoint: ${method} ${pathname}`);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: HEADERS });
    }

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url.pathname);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        return json({ error: err.message || "Internal error" }, status);
      }
    }

    // Aset statis biasanya sudah dilayani sebelum sampai ke sini;
    // baris ini hanya jaring pengaman kalau asset routing dimatikan.
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return json({ error: "Not found" }, 404);
  }
};
