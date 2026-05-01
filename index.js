import { createServer } from "node:http";

const PORT = process.env.PORT || 3000;
const PROXY_API_KEY = process.env.PROXY_API_KEY;
const ANTHROPIC_BASE_URL = process.env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL;
const ANTHROPIC_API_KEY = process.env.AI_INTEGRATIONS_ANTHROPIC_API_KEY;

const SUPPORTED_MODELS = [
  "claude-opus-4-5",
  "claude-opus-4-1",
  "claude-sonnet-4-5",
  "claude-haiku-4-5",
  "claude-opus-4-6",
  "claude-opus-4-7",
  "claude-sonnet-4-6",
];

const ALLOWED_FIELDS = new Set([
  "model", "messages", "max_tokens", "system", "stream",
  "temperature", "top_p", "top_k", "stop_sequences", "metadata",
  "tools", "tool_choice", "thinking", "effort", "output_config",
]);

const ADAPTIVE_THINKING_MODELS = new Set(["claude-opus-4-7"]);

function mapBudgetToEffort(b) {
  if (typeof b !== "number") return "high";
  if (b <= 4096) return "low";
  if (b <= 16384) return "medium";
  return "high";
}

function cleanCacheControl(cc) {
  if (!cc || typeof cc !== "object") return cc;
  const out = {};
  for (const k of Object.keys(cc)) {
    if (k === "ephemeral" && cc[k] && typeof cc[k] === "object") {
      const { scope: _s, ...rest } = cc[k];
      if (Object.keys(rest).length) out[k] = rest;
    } else if (k !== "scope") {
      out[k] = cc[k];
    }
  }
  return out;
}

function cleanBlock(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return b;
  const out = { ...b };
  if ("cache_control" in out) {
    const cc = cleanCacheControl(out.cache_control);
    if (cc && Object.keys(cc).length) out.cache_control = cc;
    else delete out.cache_control;
  }
  return out;
}

function filterBody(raw) {
  const out = {};
  for (const k of Object.keys(raw)) {
    if (!ALLOWED_FIELDS.has(k)) continue;
    if (k === "system" && Array.isArray(raw[k])) out[k] = raw[k].map(cleanBlock);
    else if (k === "messages" && Array.isArray(raw[k])) {
      out[k] = raw[k].map((m) => {
        if (!m || typeof m !== "object") return m;
        const c = { ...m };
        if (Array.isArray(c.content)) c.content = c.content.map(cleanBlock);
        return c;
      });
    } else out[k] = raw[k];
  }
  return out;
}

function adaptThinking(body) {
  if (!ADAPTIVE_THINKING_MODELS.has(body.model)) return body;
  const t = body.thinking;
  if (!t || typeof t !== "object" || t.type !== "enabled") return body;
  const effort = mapBudgetToEffort(t.budget_tokens);
  return {
    ...body,
    thinking: { type: "adaptive" },
    output_config: { ...(body.output_config || {}), effort },
  };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    ...headers,
  });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

function checkAuth(req, res) {
  if (!PROXY_API_KEY) {
    send(res, 500, { error: { type: "server_error", message: "PROXY_API_KEY is not configured" } });
    return false;
  }
  if (req.headers.authorization !== `Bearer ${PROXY_API_KEY}`) {
    send(res, 401, { error: { type: "authentication_error", message: "Unauthorized" } });
    return false;
  }
  return true;
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

async function handleMessages(req, res) {
  if (!checkAuth(req, res)) return;
  if (!ANTHROPIC_BASE_URL || !ANTHROPIC_API_KEY) {
    return send(res, 500, { error: { type: "server_error", message: "Anthropic integration is not configured" } });
  }

  let body;
  try { body = await readJson(req); }
  catch { return send(res, 400, { error: { type: "invalid_request_error", message: "Invalid JSON" } }); }

  const filtered = adaptThinking(filterBody(body));
  const isStream = filtered.stream === true;

  const headers = {
    "content-type": "application/json",
    "x-api-key": ANTHROPIC_API_KEY,
    "anthropic-version": "2023-06-01",
  };
  const beta = req.headers["anthropic-beta"];
  if (beta) headers["anthropic-beta"] = Array.isArray(beta) ? beta.join(",") : beta;

  let upstream;
  try {
    upstream = await fetch(`${ANTHROPIC_BASE_URL}/v1/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify(filtered),
    });
  } catch (err) {
    return send(res, 500, { error: { type: "server_error", message: err.message } });
  }

  if (!upstream.ok) {
    const text = await upstream.text();
    return send(res, upstream.status, text);
  }

  if (isStream) {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      "connection": "keep-alive",
      "access-control-allow-origin": "*",
    });
    const reader = upstream.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
    res.end();
  } else {
    const text = await upstream.text();
    send(res, 200, text);
  }
}

const server = createServer(async (req, res) => {
  const url = req.url.split("?")[0];

  if (req.method === "OPTIONS") {
    return send(res, 204, "", {
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "authorization,content-type,anthropic-beta,anthropic-version",
    });
  }

  if (req.method === "GET" && url === "/api/health") {
    return send(res, 200, { status: "ok" });
  }

  if (req.method === "GET" && url === "/proxy-info") {
    const domain = (process.env.REPLIT_DOMAINS ?? "").split(",")[0]?.trim()
      || req.headers.host || "localhost";
    return send(res, 200, {
      baseUrl: domain.startsWith("http") ? domain : `https://${domain}`,
      apiKey: PROXY_API_KEY ?? "",
      models: SUPPORTED_MODELS,
    });
  }

  if (req.method === "GET" && url === "/v1/models") {
    if (!checkAuth(req, res)) return;
    return send(res, 200, {
      object: "list",
      data: SUPPORTED_MODELS.map((id) => ({
        id, object: "model", created: 0, owned_by: "anthropic",
      })),
    });
  }

  if (req.method === "POST" && url === "/v1/messages") {
    return handleMessages(req, res);
  }

  send(res, 404, { error: { type: "not_found", message: `${req.method} ${url}` } });
});

server.listen(PORT, () => {
  console.log(`proxy listening on :${PORT}`);
});
