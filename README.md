# WarungAgent — Open Agentic Web prototype

An open agentic website for the **Cognizant Open Agentic Web Challenge** (Devpost),
built against the **Worldwide Agentic Web MVP Profile 0.3** (18 Nov 2026):
https://github.com/cognizant-ai-labs/agentic-web

**Deadline: 11 January 2027, 16:00 UTC** (08:00 PT / 23:00 WIB). Judging 11–18 Jan 2027;
the site must stay publicly reachable, free, through judging.

## Idea

Indonesia has millions of *warung* — small neighborhood shops run on thin margins,
WhatsApp promos, and memory. WarungAgent is a portable agent network that helps a warung
owner with four everyday jobs, in English or Bahasa Indonesia, grounded in the site's own
published sample shop data ("Warung Berkah"):

- **pricing_agent** — suggested selling price from wholesale cost (*harga kulakan*) + target margin, checked against a typical local range.
- **stock_agent** — low-stock flags, days-of-stock estimates, restock (*kulakan*) quantities.
- **promo_agent** — WhatsApp-ready promo captions in Bahasa Indonesia using real catalog prices.
- **bookkeeping_agent** — weekly *omzet* (revenue), COGS, *laba kotor* (gross profit), best sellers.

A **front agent** routes each request (multi-intent requests run several specialists, in
dependency order) and an on-page **trace** shows every delegation and site-action call.

## Architecture

Plain static files, no build step, no server, no tracking:

| File | Role |
| --- | --- |
| `index.html` / `styles.css` | Page + UI (chat, samples, trace, catalog, BYOK panel, peer-link panel) |
| `agent-manifest.json` | Machine-readable index of published networks (spec §3.3) |
| `warung_agent.network.json` | Resolved, data-only network definition (Neuro SAN data model as JSON) |
| `links.json` | Publisher-owned peer-network link bindings (empty by default) |
| `data.json` | Grounded sample shop data (catalog, stock, weekly ledger) |
| `runtime.js` | Original browser runtime: load → validate → route → site actions → trace; optional BYOK; consent-gated peer loading |
| `_spec-readonly/` | Read-only clone of the spec repo for reference. **Not part of the site — do not deploy it.** No code from it was run or copied. |

Inference is pluggable (spec Tenet Three): the built-in rule-based runtime answers from
grounded data with no key; a visitor may optionally bring their own key (BYOK) to an
OpenAI-compatible router that allows browser CORS calls. The key lives only in the tab
(sessionStorage), is sent only to the chosen router, and can be deleted from the panel.

## Spec conformance mapping (MVP Profile 0.3)

| Spec requirement | Where it is satisfied |
| --- | --- |
| §2 Portable network: Neuro SAN data model, resolved data-only artifact, no includes/substitutions | `warung_agent.network.json` — `metadata`, `llm_config`, `max_steps`, `tools[]` agents each with unique `name`, `function.description`, `instructions`, callable `tools[]`, JSON-Schema `function.parameters` |
| §2.1 Identity/metadata, front agent | Manifest `networks[0]`: `name: warung_agent`, `front_man: warung_front_agent`, `hocon: ./warung_agent.network.json` |
| §2.1 Private context deny-by-default | `sly_data` block in the network definition (empty allow lists); runtime never sends private context or the BYOK key to peers |
| §2.1/§3.1 Grounded capabilities via registered local site actions | `actions.agentTools` in manifest; six read-only actions in `runtime.js` (`get_shop_state`, `lookup_product`, `suggest_price`, `check_stock`, `draft_promo`, `summarize_ledger`) over `data.json`. MCP facade declared `available: false` (static bundle) in `agent_mcp` |
| §3.1 Parse & validate, fail closed | `validateNetwork()` in `runtime.js`: duplicate/missing agents, invalid front agent, unresolved references are rejected before answering |
| §3.1 Bounded execution | `max_steps: 12` in network; runtime caps specialist delegations and history sent to a router |
| §3.1 Observable execution | On-page agent trace (delegations, site-action calls, BYOK origin, errors) |
| §3.2 Peer loading protocol | Peer panel in `index.html` + `loadPeer()`: URL's last segment = network name, manifest fetched from site base, exact-name match required (no substitution), definition validated locally, HTTPS required except loopback |
| §3.2/§5 Consent before contact | `window.confirm` naming the destination origin + purpose before any peer fetch; remembered per origin for the session only; declining = no contact |
| §3.3 Minimum public files | `agent-manifest.json` (networks, `llm_router`, `allowed_peers`, `peer_policy`, `linking`, `deployment`, `theme`), network definition, `links.json` (`{version: 1, networks: {...}}`) |
| §3.4 CORS hosting | Deploy on a host serving `Access-Control-Allow-Origin: *` for the public JSON (GitHub Pages does); noted in manifest `deployment.cors_note` |
| §4 Pluggable inference / BYOK | Built-in grounded runtime by default; optional BYOK panel (URL + model + key), key only to the chosen router, deletable, never in URLs/manifests/prompts to peers |
| §6 Interoperability checks | Two-plus-agent network + manifest from static HTTPS hosting ✓; internal agents + grounded site actions ✓; consent-gated exact-name peer load + local validation ✓ (prototype stops at validated loading — it does not execute peer agents); invalid network / denied origin stop with visible errors ✓ |

Known prototype limits (honest list): peer networks are fetched and validated but not yet
executed in-page; no publisher-funded default LLM router (rule-based runtime instead, BYOK
optional); MCP is declared unavailable rather than served (needs an application host).

## Run locally

```sh
cd ~/workspace/hackathon/agentic-web
python3 -m http.server 8080
# open http://localhost:8080
```

(`fetch()` of the manifest/network requires HTTP — opening `index.html` via `file://` won't load the network.)

## Deploy free (GitHub Pages)

1. Create a new **public** GitHub repository, e.g. `warung-agent` (do this only when Zul approves publishing).
2. Copy the site files into the repo root — `index.html`, `styles.css`, `runtime.js`,
   `agent-manifest.json`, `warung_agent.network.json`, `links.json`, `data.json`, `README.md`.
   **Exclude `_spec-readonly/`** (reference clone, not ours to republish as the site).
3. Push to `main`. In the repo: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / (root)**.
4. Wait for the Pages URL, e.g. `https://<username>.github.io/warung-agent/`. Verify:
   the page loads, the green runtime status appears, and
   `https://<username>.github.io/warung-agent/agent-manifest.json` is publicly fetchable.
5. Peer URL for other agent sites: `https://<username>.github.io/warung-agent/warung_agent`
   (site base + network name, per spec §3.2). GitHub Pages serves public files with
   permissive CORS, so other origins can fetch the manifest and definition.
6. Keep the site up, free and unchanged in substance, through judging (11–18 Jan 2027).

Alternatives with the same static files: Netlify Drop, Cloudflare Pages, Vercel — any HTTPS
static host that allows cross-origin GET of the JSON artifacts.

## Devpost submission checklist

- [ ] Public site URL (HTTPS, works in a modern browser, free through judging)
- [ ] Text description of features (English) — adapt the "Idea" + "conformance" sections above
- [ ] Screenshots (chat answer + agent trace; agent cards; peer-consent panel)
- [ ] Public YouTube demo video **under 2 minutes**: show the project running in the browser
      **and Zul himself explaining it on camera/voice — no AI narration**; no third-party
      music/branding without permission
- [ ] Confirm the project is new / significantly updated after 11 Nov 2026 (it is: built Dec 2026)
- [ ] Optional: register early to claim Otari inference credits and wire a default router
- [ ] Submit before **11 Jan 2027, 16:00 UTC** (23:00 WIB)

## License / originality

All site code, copy, and sample data are original, written for this prototype. The spec
repo (Apache-2.0) was read for conformance only; none of its code was run or copied.
