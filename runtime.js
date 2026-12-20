/*
 * WarungAgent browser runtime — original implementation for the Open Agentic
 * Web MVP Profile 0.3. No third-party code.
 *
 * What it does:
 *  1. Fetches agent-manifest.json, resolves the network definition it points
 *     to, and validates the graph (unique agent names, front agent exists,
 *     every callable reference resolves) before answering anything.
 *  2. Runs the agent network in the browser: the front agent routes each
 *     request to specialist agents, which call registered local site actions
 *     grounded in this site's published data.json.
 *  3. Optionally (BYOK) sends the conversation to a visitor-selected
 *     OpenAI-compatible LLM router. The key stays in this tab's memory /
 *     sessionStorage and is only sent to that router — never to a peer site.
 *  4. Peer links: fetches another agent site's manifest only after the
 *     visitor approves contact with that exact origin. Fails closed.
 */
"use strict";

const $ = (id) => document.getElementById(id);
const rp = (n) => "Rp" + Math.round(n).toLocaleString("id-ID");
const MAX_STEPS = 12; // bounded execution, mirrors network max_steps

const state = {
  manifest: null,
  network: null,
  agents: new Map(),
  data: null,
  history: [],
  peerConsent: new Set(), // origins approved this session
};

/* ---------- validation (spec 3.1: parse and validate, fail closed) ------- */
function validateNetwork(manifest, network) {
  const errors = [];
  if (!manifest || !Array.isArray(manifest.networks) || !manifest.networks.length)
    errors.push("Manifest has no networks array.");
  const entry = manifest && manifest.networks && manifest.networks[0];
  if (entry && (!entry.name || !entry.front_man || !entry.hocon))
    errors.push("Manifest network entry must carry name, front_man and hocon.");
  if (!network || !Array.isArray(network.tools) || !network.tools.length)
    errors.push("Network definition has no tools/agents array.");
  const names = new Set();
  for (const a of (network && network.tools) || []) {
    if (!a.name) errors.push("An agent is missing its name.");
    else if (names.has(a.name)) errors.push("Duplicate agent name: " + a.name);
    names.add(a.name);
    if (!a.function || !a.function.description)
      errors.push("Agent " + a.name + " has no function description.");
  }
  if (entry && !names.has(entry.front_man))
    errors.push("Front agent '" + entry.front_man + "' is not defined in the network.");
  for (const a of (network && network.tools) || [])
    for (const ref of a.tools || [])
      if (typeof ref === "string" && !names.has(ref) && !/^https?:\/\//.test(ref))
        errors.push("Agent " + a.name + " references unknown agent/tool: " + ref);
  return errors;
}

/* ---------- registered local site actions (grounded in data.json) -------- */
function findProduct(text) {
  const t = (text || "").toLowerCase();
  const aliases = [
    ["indomie", "Indomie Goreng"], ["mie", "Indomie Goreng"],
    ["kopi", "Kopi Sachet"], ["coffee", "Kopi Sachet"],
    ["beras", "Beras 1 kg"], ["rice", "Beras 1 kg"],
    ["minyak", "Minyak Goreng 1 L"], ["oil", "Minyak Goreng 1 L"],
    ["gula", "Gula Pasir 1 kg"], ["sugar", "Gula Pasir 1 kg"],
    ["telur", "Telur Ayam (per butir)"], ["egg", "Telur Ayam (per butir)"],
    ["sabun", "Sabun Mandi"], ["soap", "Sabun Mandi"],
    ["pulsa", "Pulsa / Token Listrik"], ["token", "Pulsa / Token Listrik"],
  ];
  for (const [k, name] of aliases)
    if (t.includes(k)) return state.data.catalog.find((p) => p.name === name);
  return state.data.catalog.find((p) => t.includes(p.name.toLowerCase())) || null;
}

const siteActions = {
  get_shop_state() {
    return { shop: state.data.shop.name, products: state.data.catalog.length, currency: "IDR" };
  },
  lookup_product({ product }) {
    const p = findProduct(product);
    return p ? { ...p } : { error: "Product not in catalog: " + product };
  },
  suggest_price({ cost_idr, target_margin_pct = 20 }) {
    const raw = cost_idr / (1 - target_margin_pct / 100);
    const rounded = Math.max(100, Math.round(raw / 100) * 100);
    return { cost_idr, target_margin_pct, suggested_price_idr: rounded,
             margin_at_suggested_pct: Math.round((1 - cost_idr / rounded) * 1000) / 10 };
  },
  check_stock({ product } = {}) {
    const rows = product ? [findProduct(product)].filter(Boolean) : state.data.catalog;
    return rows.map((p) => ({
      name: p.name, stock: p.stock, reorder_point: p.reorder_point,
      avg_daily_sales: p.avg_daily_sales,
      days_left: p.avg_daily_sales ? Math.floor(p.stock / p.avg_daily_sales) : null,
      low: p.stock <= p.reorder_point,
      suggested_restock: p.stock <= p.reorder_point
        ? Math.max(p.reorder_point * 2 - p.stock, p.avg_daily_sales * 7) : 0,
    }));
  },
  draft_promo({ product, channel = "whatsapp", discount_pct = 0 }) {
    const p = findProduct(product);
    if (!p) return { error: "Product not in catalog: " + product };
    const price = Math.round((p.price_idr * (1 - discount_pct / 100)) / 100) * 100;
    const deal = discount_pct ? `diskon ${discount_pct}% jadi ${rp(price)} (dari ${rp(p.price_idr)})`
                              : `cuma ${rp(price)}`;
    return { product: p.name, channel, price_idr: price, variants: [
      `Halo tetangga! 👋 ${p.name} di Warung Berkah ${deal}. Mampir ya, stok terbatas!`,
      `PROMO HARI INI 🔥 ${p.name} ${deal}. Buruan sebelum kehabisan — langsung ke Warung Berkah!`,
    ]};
  },
  summarize_ledger() {
    const rows = state.data.ledger_week;
    const revenue = rows.reduce((s, r) => s + r.revenue_idr, 0);
    const cogs = rows.reduce((s, r) => s + r.cogs_idr, 0);
    const counts = {};
    rows.forEach((r) => (counts[r.best_seller] = (counts[r.best_seller] || 0) + 1));
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    return { days: rows.length, revenue_idr: revenue, cogs_idr: cogs,
             gross_profit_idr: revenue - cogs,
             margin_pct: Math.round(((revenue - cogs) / revenue) * 1000) / 10,
             best_seller_most_days: best,
             best_day: rows.reduce((a, b) => (b.revenue_idr > a.revenue_idr ? b : a)).day };
  },
};

/* ---------- specialist agents (rule-based orchestration) ----------------- */
function parseNumber(text, patterns) {
  for (const re of patterns) { const m = text.match(re); if (m) return parseFloat(m[1].replace(/[.,](?=\d{3}\b)/g, "").replace(",", ".")); }
  return null;
}

const specialists = {
  pricing_agent(text, trace) {
    const p = findProduct(text);
    const givenCost = parseNumber(text, [/cost(?:\s+is)?\s*(?:rp\.?\s*)?([\d.,]+)/i,
                                         /kulakan\s*(?:rp\.?\s*)?([\d.,]+)/i,
                                         /modal\s*(?:rp\.?\s*)?([\d.,]+)/i]);
    const margin = parseNumber(text, [/margin\s*([\d.,]+)\s*%/i]) || 20;
    if (!p && !givenCost)
      return "Tell me the product (and its wholesale cost / harga kulakan if you have it), e.g. “price for Indomie Goreng, cost Rp2,800”.";
    const cost = givenCost || p.cost_idr;
    trace.push(`pricing_agent → suggest_price(cost_idr=${cost}, target_margin_pct=${margin})`);
    const s = siteActions.suggest_price({ cost_idr: cost, target_margin_pct: margin });
    let out = `For ${p ? p.name : "that product"} at a cost of ${rp(cost)}, a ${margin}% margin suggests **${rp(s.suggested_price_idr)}** (actual margin ${s.margin_at_suggested_pct}%).`;
    if (p) {
      out += ` Your current price is ${rp(p.price_idr)}; the typical local range in our catalog is ${rp(p.typical_range_idr[0])}–${rp(p.typical_range_idr[1])}.`;
      if (s.suggested_price_idr > p.typical_range_idr[1])
        out += " ⚠️ That suggestion is above the typical range — consider a thinner margin so regulars (pelanggan tetap) don't drift to the minimarket.";
    }
    return out;
  },
  stock_agent(text, trace) {
    const p = findProduct(text);
    trace.push(`stock_agent → check_stock(${p ? "product=\"" + p.name + "\"" : "all"})`);
    const rows = siteActions.check_stock(p ? { product: p.name } : {});
    if (p) { const r = rows[0];
      return `**${r.name}**: ${r.stock} in stock, about ${r.days_left} day(s) at ${r.avg_daily_sales}/day.` +
        (r.low ? ` ⚠️ At/below the reorder point (${r.reorder_point}) — suggested restock (kulakan): ${r.suggested_restock} units.` : " Stock looks healthy."); }
    const low = rows.filter((r) => r.low);
    if (!low.length) return "No item is at or below its reorder point. Stok aman! ✅";
    return "Items to restock soon:\n" + low.map((r) =>
      `• **${r.name}** — ${r.stock} left (~${r.days_left} days), reorder point ${r.reorder_point}, suggested kulakan ${r.suggested_restock}`).join("\n");
  },
  promo_agent(text, trace) {
    let p = findProduct(text);
    if (!p && /most stock|stok terbanyak|paling banyak/i.test(text)) {
      const rows = siteActions.check_stock({}).filter((r) => r.name !== "Pulsa / Token Listrik");
      const top = rows.sort((a, b) => b.stock - a.stock)[0];
      p = findProduct(top.name);
      trace.push(`promo_agent ← stock_agent result: most stock = ${top.name} (${top.stock})`);
    }
    if (!p) return "Which product should we promote? Try “promo for kopi sachet” or “promo for the item with the most stock”.";
    const discount = parseNumber(text, [/diskon\s*([\d.,]+)\s*%/i, /discount\s*([\d.,]+)\s*%/i]) || 0;
    trace.push(`promo_agent → draft_promo(product="${p.name}", discount_pct=${discount})`);
    const d = siteActions.draft_promo({ product: p.name, discount_pct: discount });
    return `Here are two WhatsApp-ready captions for **${d.product}** at ${rp(d.price_idr)}:\n1. ${d.variants[0]}\n2. ${d.variants[1]}`;
  },
  bookkeeping_agent(text, trace) {
    trace.push("bookkeeping_agent → summarize_ledger(period=\"week\")");
    const s = siteActions.summarize_ledger();
    return `This recorded week (${s.days} days): omzet (revenue) **${rp(s.revenue_idr)}**, cost of goods ${rp(s.cogs_idr)}, laba kotor (gross profit) **${rp(s.gross_profit_idr)}** — a ${s.margin_pct}% margin. Best day: ${s.best_day}. Most frequent best seller: ${s.best_seller_most_days}.`;
  },
};

const ROUTES = [
  ["pricing_agent", /\b(price|pricing|harga|jual|margin|kulakan|modal|cost)\b/i],
  ["stock_agent", /\b(stock|stok|restock|inventory|persediaan|habis|running low)\b/i],
  ["promo_agent", /\b(promo|promosi|caption|whatsapp|spanduk|banner|diskon|discount)\b/i],
  ["bookkeeping_agent", /\b(omzet|revenue|laba|profit|bookkeep|catatan|keuangan|ledger|untung)\b/i],
];

function runNetwork(text) {
  const trace = [`${state.manifest.networks[0].front_man} received request`];
  const matched = ROUTES.filter(([, re]) => re.test(text)).map(([n]) => n);
  // "promo for the item with the most stock" needs stock first, then promo.
  const order = ["stock_agent", "pricing_agent", "promo_agent", "bookkeeping_agent"];
  const chosen = order.filter((n) => matched.includes(n)).slice(0, MAX_STEPS);
  if (!chosen.length) {
    trace.push("front agent: no specialist matched — answering with capabilities");
    return { trace, answer:
      "Halo! I'm the WarungAgent front agent. I can delegate to four specialists:\n" +
      "• **pricing_agent** — “What price for Indomie Goreng, cost Rp2,800?”\n" +
      "• **stock_agent** — “Which items are running low?”\n" +
      "• **promo_agent** — “Write a WhatsApp promo for kopi sachet”\n" +
      "• **bookkeeping_agent** — “Berapa omzet dan laba minggu ini?”\n" +
      "Ask in English or Bahasa Indonesia." };
  }
  const parts = [];
  for (const name of chosen) {
    trace.push(`front agent → delegates to ${name}`);
    parts.push(specialists[name](text, trace));
  }
  trace.push("front agent → combines specialist answers");
  return { trace, answer: parts.join("\n\n") };
}

/* ---------- optional BYOK LLM path --------------------------------------- */
async function runWithLLM(text, trace) {
  const base = $("byok-url").value.trim().replace(/\/$/, "");
  const model = $("byok-model").value.trim();
  const key = $("byok-key").value.trim();
  if (!base || !model || !key)
    throw new Error("BYOK needs a provider URL, model, and API key — or untick “Use my LLM” to use the built-in runtime.");
  const front = state.agents.get(state.manifest.networks[0].front_man);
  const grounded = JSON.stringify({ catalog: state.data.catalog, ledger_week: state.data.ledger_week });
  trace.push(`BYOK: sending request to visitor-selected router ${new URL(base).origin} (key goes only there)`);
  const res = await fetch(base + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({ model, temperature: 0.3, messages: [
      { role: "system", content: front.instructions + "\nGrounded site data (only source of numbers): " + grounded },
      ...state.history.slice(-6),
      { role: "user", content: text },
    ]}),
  });
  if (!res.ok) throw new Error("Router returned HTTP " + res.status + ". Check the URL, model, key, and that the router allows browser (CORS) calls.");
  const json = await res.json();
  const answer = json.choices && json.choices[0] && json.choices[0].message.content;
  if (!answer) throw new Error("Router response contained no message.");
  return answer;
}

/* ---------- peer links (spec 3.2: consent before contact) ---------------- */
async function loadPeer() {
  const out = $("peer-result");
  const raw = $("peer-url").value.trim();
  let url;
  try { url = new URL(raw); } catch { out.textContent = "Please enter a full peer network URL, e.g. https://peer.example/agents/supplier_network"; return; }
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    out.textContent = "Refused: peer sites must use HTTPS (loopback HTTP is allowed for local development)."; return;
  }
  const networkName = url.pathname.split("/").filter(Boolean).pop();
  const base = url.origin + url.pathname.slice(0, url.pathname.length - networkName.length);
  if (!state.peerConsent.has(url.origin)) {
    const ok = window.confirm(
      `Contact peer site?\n\nOrigin: ${url.origin}\nPurpose: fetch its public agent-manifest.json to load network "${networkName}" into YOUR browser.\n\nYour BYOK key is never sent to the peer. No private context (sly_data) is shared.`);
    if (!ok) { out.textContent = "Consent declined — no contact made. (Fail-closed, per spec.)"; return; }
    state.peerConsent.add(url.origin);
  }
  out.textContent = "Fetching " + base + "agent-manifest.json …";
  try {
    const res = await fetch(base + "agent-manifest.json", { credentials: "omit" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const manifest = await res.json();
    const entry = (manifest.networks || []).find((n) => n.name === networkName);
    if (!entry) { out.textContent = `Peer manifest loaded, but it publishes no network named "${networkName}" — refusing to substitute another network (spec 3.2). Published: ${(manifest.networks || []).map((n) => n.name).join(", ") || "none"}.`; return; }
    const defUrl = new URL(entry.hocon, base).href;
    const defRes = await fetch(defUrl, { credentials: "omit" });
    if (!defRes.ok) throw new Error("network definition HTTP " + defRes.status);
    const def = await defRes.json();
    const errors = validateNetwork(manifest, def);
    if (errors.length) { out.textContent = "Peer network failed validation, not run: " + errors.join(" "); return; }
    out.textContent = `✅ Peer network "${entry.name}" validated locally: front agent ${entry.front_man}, ${def.tools.length} agents/tools. It would now run in your browser under your router and limits; this prototype stops at validated loading.`;
  } catch (e) {
    out.textContent = "Could not load peer (fail-closed): " + e.message + ". The peer must serve agent-manifest.json publicly with CORS (Access-Control-Allow-Origin) for browser callers.";
  }
}

/* ---------- UI wiring ------------------------------------------------------ */
function mdLite(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;")
          .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>");
}
function addMsg(role, text) {
  const div = document.createElement("div");
  div.className = "msg " + role;
  div.innerHTML = mdLite(text);
  $("chat-log").appendChild(div);
  $("chat-log").scrollTop = $("chat-log").scrollHeight;
}
function showTrace(trace) {
  $("trace").innerHTML = trace.map((t) => "<li>" + mdLite(t) + "</li>").join("");
}

async function ask(text) {
  if (!text.trim()) return;
  addMsg("user", text);
  state.history.push({ role: "user", content: text });
  const trace = [];
  try {
    let answer;
    if ($("byok-toggle").checked) { answer = await runWithLLM(text, trace); }
    else { const r = runNetwork(text); trace.push(...r.trace); answer = r.answer; }
    addMsg("agent", answer);
    state.history.push({ role: "assistant", content: answer });
  } catch (e) {
    addMsg("agent", "⚠️ " + e.message);
    trace.push("error (fail-closed): " + e.message);
  }
  showTrace(trace);
}

async function init() {
  const status = $("runtime-status");
  try {
    const [manifest, data] = await Promise.all([
      fetch("agent-manifest.json").then((r) => r.json()),
      fetch("data.json").then((r) => r.json()),
    ]);
    const entry = manifest.networks[0];
    const network = await fetch(entry.hocon).then((r) => r.json());
    const errors = validateNetwork(manifest, network);
    if (errors.length) throw new Error("Network validation failed: " + errors.join(" "));
    state.manifest = manifest; state.network = network; state.data = data;
    network.tools.forEach((a) => state.agents.set(a.name, a));
    status.textContent = `✅ Runtime loaded network "${entry.name}" (front agent: ${entry.front_man}, ${network.tools.length} agents/tools) from agent-manifest.json — validated in your browser.`;
    renderCatalog(); renderAgents();
    addMsg("agent", "Halo, selamat datang di WarungAgent! 👋 Ask me about pricing, stock, promo copy, or the books — in English or Bahasa Indonesia. Try a sample question below.");
  } catch (e) {
    status.textContent = "⚠️ Runtime could not start: " + e.message + " (Serve this folder over HTTP, e.g. python3 -m http.server — fetch() does not work from file://.)";
  }
  $("ask-form").addEventListener("submit", (ev) => {
    ev.preventDefault(); const v = $("ask-input").value; $("ask-input").value = ""; ask(v);
  });
  document.querySelectorAll(".sample").forEach((b) =>
    b.addEventListener("click", () => ask(b.textContent.trim())));
  $("peer-load").addEventListener("click", loadPeer);
  $("byok-delete").addEventListener("click", () => {
    $("byok-key").value = ""; sessionStorage.removeItem("warungagent-byok");
    addMsg("agent", "BYOK setup deleted from this tab.");
  });
  $("byok-save").addEventListener("click", () => {
    sessionStorage.setItem("warungagent-byok", JSON.stringify({
      url: $("byok-url").value, model: $("byok-model").value, key: $("byok-key").value }));
    addMsg("agent", "BYOK setup saved for this tab session only. The key is sent only to your chosen router.");
  });
  try {
    const saved = JSON.parse(sessionStorage.getItem("warungagent-byok") || "null");
    if (saved) { $("byok-url").value = saved.url || ""; $("byok-model").value = saved.model || ""; $("byok-key").value = saved.key || ""; }
  } catch { /* ignore */ }
}

function renderCatalog() {
  $("catalog-body").innerHTML = state.data.catalog.map((p) =>
    `<tr><td>${p.name}</td><td>${rp(p.cost_idr)}</td><td>${rp(p.price_idr)}</td>` +
    `<td>${p.stock > 900 ? "—" : p.stock}</td><td>${p.stock <= p.reorder_point ? "⚠️ restock" : "ok"}</td></tr>`).join("");
}
function renderAgents() {
  $("agent-cards").innerHTML = state.network.tools
    .filter((a) => a.name.endsWith("_agent"))
    .map((a) => `<article class="card"><h3>${a.name}</h3><p>${a.function.description}</p>` +
      `<p class="calls">May call: ${(a.tools || []).join(", ") || "—"}</p></article>`).join("");
}

document.addEventListener("DOMContentLoaded", init);
