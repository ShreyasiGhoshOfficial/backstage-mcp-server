# backstage-mcp-server

An [MCP](https://modelcontextprotocol.io) server that exposes a **Backstage developer portal** to AI assistants. Ask "Who owns artist-lookup?" or "What does it depend on?" and the assistant calls a real catalog tool, not a guess.

- **6 read-only MCP tools** over tools, a catalog **resource** and an `explain_service` **prompt**
- **Two transports:** stdio (Claude Desktop, VS Code, Cursor) and stateless Streamable HTTP (`/mcp`)
- **Backstage-style web portal** at `/`: catalog table with filters and paging, entity pages (overview, dependencies, docs, TechDocs), teams, docs, and an AI assistant panel that shows only the answer (tool trace and raw JSON stay in the classic console at `/console`)
- **Classic chat console** at `/console`
- **No paid tools:** works with the public Backstage demo, with a local Backstage, or fully offline from fixtures
- **Evidence:** 42 unit and integration tests, 24-question router eval, live demo catalog

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    CD[Claude Desktop / VS Code / Cursor]
    WEB[Web console<br/>public/index.html]
    CURL[curl / any MCP client]
  end

  subgraph Server["backstage-mcp-server (Node + TypeScript)"]
    STDIO[stdio transport<br/>src/stdio.ts]
    HTTP[Express app<br/>src/http.ts]
    AGENT[Agent<br/>LLM loop or rule router]
    MCP[MCP server<br/>tools + resource + prompt]
    SVC[ToolService<br/>search, entity, owner,<br/>dependencies, docs, teams]
    TRIM[Trim + reference helpers]
    CLIENT[Backstage client<br/>fetch + auth + retry + TTL cache]
  end

  BS[(Backstage Catalog API<br/>/api/catalog/entities)]
  FIX[(fixtures/entities.json<br/>offline mode)]
  GROQ[(Groq API<br/>optional)]

  CD -->|JSON-RPC over stdin/stdout| STDIO
  CURL -->|POST /mcp JSON-RPC| HTTP
  WEB -->|POST /api/ask| HTTP
  HTTP --> AGENT
  AGENT -.->|GROQ_API_KEY set| GROQ
  HTTP -->|POST /mcp| MCP
  STDIO --> MCP
  AGENT --> SVC
  MCP --> SVC
  SVC --> TRIM
  SVC --> CLIENT
  CLIENT -->|HTTP JSON| BS
  CLIENT -->|no network| FIX
```

### How one question flows

```text
"Who owns artist-lookup?"
        │
        ▼  (console) POST /api/ask
Agent  ── LLM tool loop (Groq)  or  rule-based router ──►  tool: get_owner {ref: "artist-lookup"}
        │
        ▼  ToolService.call("get_owner", …)   ← same path as MCP tools/call
MCP tool handler (Zod validation) ─► resolveEntity ─► GET /api/catalog/entities/by-name/Component/default/artist-lookup
        │                                         └──► GET /api/catalog/entities/by-name/Group/default/team-a
        ▼
compact JSON  ──►  readable answer + trace panel (tool, args, duration, raw JSON)
```

## MCP tools

| Tool | Input | Returns |
| --- | --- | --- |
| `search_catalog` | `query`, `kind?`, `limit?`, `offset?` | Scored matches (name, type, description, owner), plus `total`, `offset` and `limit`. `kind: "All"` searches every kind. Page with `limit` + `offset` |
| `get_entity` | `ref` or bare name | Description, type, lifecycle, owner, system, tags, links, relations, portal URL |
| `get_owner` | `ref` | Owning team: name, email, parent, members, all owned entities |
| `get_dependencies` | `ref`, `direction?` (`upstream`/`downstream`/`both`) | What it depends on and what depends on it |
| `get_techdocs` | `ref` | TechDocs URL, `techdocs-ref` annotation, repository links |
| `list_teams` | – | All Groups with member count, parent and owned entities |

Plus:

- **Resource** `backstage://catalog/services` – first 20 components as compact JSON
- **Prompt** `explain_service(service)` – reusable "explain this service" template

All tools are read-only (`readOnlyHint: true`), so an MCP client can call them without asking for confirmation.

## What the Backstage API calls look like

| Need | Backstage call |
| --- | --- |
| Search by kind | `GET /api/catalog/entities?filter=kind=Component&fields=…&limit=1000` (then score locally) |
| Entity by reference | `GET /api/catalog/entities/by-name/Component/default/artist-lookup` |
| Resolve many refs | `POST /api/catalog/entities/by-refs` `{"entityRefs":["resource:default/artists-db"]}` |
| Owner / members / owns | From the entity `relations` (`ownedBy`, `hasMember`, `ownerOf`) |
| Dependency direction | `spec.dependsOn` + `relations[type=dependsOn]`; downstream = catalog scan for refs that point to the entity |

**Paging:** `search_catalog` returns `{ total, offset, limit, results }`. Ask for `limit: 20, offset: 20` to get page 2. The portal uses the same tool with 20 rows per page.

**Token control:** the server never returns raw entities. It requests only needed `fields`, trims to a compact summary, drops empty values, and keeps only 4 useful annotations. A raw entity is often 3–5× bigger than the reply.

**Reference handling:** `artist-lookup`, `Resource:artists-db`, `group:team-a` and `backstage/maintainers` all normalize to `kind:namespace/name`.

**Resilience:** 10 s timeout, one retry on network errors / 429 / 5xx, in-memory 60 s cache, 404 → `null`, and tool errors returned as data (`{ error, code }`, `isError: true`) instead of thrown faults.

## Screenshots

![Console with a question and tool trace](docs/screenshot-answer.png)

## Quick start

```bash
npm install
cp .env.example .env      # defaults use the public demo catalog
npm run dev               # http://localhost:3000  (console + /mcp)
```

Open http://localhost:3000, click a sample question, and watch the right panel show the tool call, timing and raw JSON.

Other commands:

```bash
npm test                  # 40 unit + MCP integration tests (offline fixtures)
npm run eval              # 24-question router evaluation (offline fixtures)
npm run build && npm start
npm run start:stdio       # stdio mode for Claude Desktop
npm run fixtures          # refresh fixtures/entities.json from the demo portal
```

### Connect Claude Desktop (stdio)

`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "backstage": {
      "command": "node",
      "args": ["/absolute/path/to/backstage-mcp-server/dist/stdio.js"],
      "env": {
        "BACKSTAGE_URL": "https://demo.backstage.io",
        "BACKSTAGE_PUBLIC_URL": "https://demo.backstage.io"
      }
    }
  }
}
```

### Connect an HTTP MCP client

Point the client at `http://localhost:3000/mcp` (Streamable HTTP, stateless). Or test with curl:

```bash
curl -s -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

### REST helpers (used by the console)

| Endpoint | Purpose |
| --- | --- |
| `GET /` | Backstage-style portal (catalog, entities, teams, docs, AI panel) |
| `GET /console` | Classic chat console with the trace panel |
| `GET /healthz` | Status, catalog source, agent mode |
| `GET /api/info` | Server info + registered tools |
| `POST /api/ask` `{ "question": "…" }` | Agent answer + tool trace |
| `POST /api/tool/:name` `{ …args }` | Call one tool directly |
| `POST /mcp` | MCP Streamable HTTP endpoint |

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `BACKSTAGE_URL` | `https://demo.backstage.io` | Backstage portal base URL |
| `BACKSTAGE_CATALOG_PATH` | `/api/catalog` | Catalog API path |
| `BACKSTAGE_TOKEN` | – | Bearer token for non-public portals |
| `BACKSTAGE_PUBLIC_URL` | same as `BACKSTAGE_URL` | Base URL for entity and TechDocs links |
| `BACKSTAGE_FIXTURES` | – | Local JSON file; offline mode, no network calls |
| `GROQ_API_KEY` | – | Enables the LLM agent in the console (free tier works) |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | Model for the LLM agent (free Groq plan). Pick another model from console.groq.com/docs/models if needed |
| `PORT` | `3000` | HTTP port |
| `CACHE_TTL_SECONDS` | `60` | Catalog read cache TTL |
| `REQUEST_TIMEOUT_MS` | `10000` | Backstage request timeout |

The console agent uses Groq when `GROQ_API_KEY` is set. Without a key it uses the **rule-based router**: it finds the entity name in the question, detects the intent (owner, dependencies, docs, search, teams, detail) and calls one tool. If the LLM call fails, the router answers and the response gets `mode: "router-fallback"` with a notice.

## Deploy

**Render (free):** push this repo to GitHub → Render → **New → Blueprint** → pick the repo. `render.yaml` + `Dockerfile` are ready. Add `GROQ_API_KEY` in the dashboard only if you want the LLM agent. Health check path is `/healthz`.

**Any Docker host:**

```bash
docker build -t backstage-mcp-server .
docker run -p 3000:3000 -e BACKSTAGE_URL=https://demo.backstage.io backstage-mcp-server
```

After deploy, your live URLs are:

- `https://<your-service>.onrender.com` – web console
- `https://<your-service>.onrender.com/mcp` – MCP endpoint
- `https://<your-service>.onrender.com/healthz` – health

## Evaluation

`npm run eval` runs the 24 questions in `eval/questions.jsonl` through the router against the offline fixtures:

```text
Cases:               24
Tool accuracy:       24/24 (100.0%)
Entity hit rate:     21/21 (100.0%)
Average latency:     1.3 ms   (rule router, no LLM, cache warm)
```

`npm test` covers references, trimming, search scoring, all 6 tools, router planning, agent end-to-end, and the MCP server over an in-memory transport (tools/list, tools/call, error result, resource, prompt).

Try also `npm run eval` after you add a new question. A new failing case is a good bug report.

## Build phases

| Phase | What it creates | How it works |
| --- | --- | --- |
| 1. Catalog access | `src/config.ts`, `src/backstage/{refs,client,trim,types}.ts` | Fetch wrapper with auth, timeout, retry and TTL cache. Two clients: HTTP (live portal) and fixtures (offline). Reference parser and trimmer produce small summaries. |
| 2. Tools | `src/tools/{registry,service}.ts` | Zod schemas describe each tool once. `ToolService` holds the logic for the 6 tools and one `call(name, args)` dispatcher used by MCP, the agent and REST. |
| 3. MCP server | `src/mcp/server.ts`, `src/stdio.ts` | Registers tools, resource and prompt on `McpServer`. Errors become `isError` text content. `stdio.ts` runs it for Claude Desktop. |
| 4. Web + HTTP | `src/app.ts`, `src/http.ts`, `src/agent/*`, `public/index.html` | Express serves the console, REST helpers and a stateless `/mcp` (new server + transport per request). Agent picks tools (LLM loop or rule router) and the console renders answers plus the tool trace. |
| 5. Tests + eval | `tests/*.test.ts`, `eval/questions.jsonl`, `scripts/eval.ts` | Vitest with fixtures. MCP integration test uses the SDK `InMemoryTransport`. Eval script prints tool accuracy, entity hit rate and latency. |
| 6. Ship | `Dockerfile`, `render.yaml`, `.github/workflows/ci.yml`, `fixtures/entities.json` | Multi-stage image, Render blueprint, CI (typecheck → test → eval → build → docker build), and a committed demo catalog for offline runs. |

## Repository layout

```text
src/
  config.ts              env config + .env loader
  http.ts                entry: builds app, starts Express
  app.ts                 routes: /, /healthz, /api/*, /mcp, static
  stdio.ts               entry: stdio MCP server
  backstage/
    refs.ts              parse/normalize entity references
    trim.ts              raw entity → compact summary/detail/team
    client.ts            HTTP + fixtures clients, TTL cache, backstage errors
    types.ts             entity and summary types
  tools/
    registry.ts          6 tool definitions with Zod schemas + annotations
    service.ts           tool logic + call() dispatcher
  mcp/
    server.ts            McpServer: tools, resource, prompt
  agent/
    index.ts             Agent: LLM with router fallback, trace steps
    router.ts            entity finder, intent detection, planner
    format.ts            tool result → readable answer + step summary
    llm.ts               optional Groq tool-calling loop
public/index.html        zero-build Backstage-style portal (calls /api/tool/* and /api/ask)
public/console.html      classic chat console with the trace panel
fixtures/entities.json   58 demo entities (offline mode, tests, CI)
eval/questions.jsonl     24 labelled questions
scripts/                 fetch-fixtures.ts, eval.ts
tests/                   40 tests (refs, service, router, MCP)
```

## Design notes (good interview answers)

- **Why read-only v1?** An MCP server that writes needs auth, per-tool policy and approval. Read tools are safe to auto-approve and already show the full protocol path. Write tools are the next step.
- **Why stateless HTTP?** With `sessionIdGenerator: undefined`, every request creates a server and transport. Any instance can answer any request behind a plain load balancer.
- **Why trim responses?** MCP responses go into the LLM context. Small, typed JSON lowers cost and reduces wrong answers.
- **Why a rule-based router too?** It makes the demo and tests deterministic and free, and it is the fallback when the LLM or network fails.
- **Next steps:** write tools (e.g. `create_incident_ticket`) behind an approval step and audit log; OAuth/Bearer passthrough of the portal user; a hosted MCP gateway; a LangGraph "IDP Copilot" using this server as its tool source.

## License

MIT. Demo catalog data from [backstage/backstage](https://github.com/backstage/backstage) examples (Apache-2.0).
