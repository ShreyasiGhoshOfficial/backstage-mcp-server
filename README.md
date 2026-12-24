# backstage-mcp-server

**Live app:** <https://backstage-mcp-server.onrender.com> · **MCP endpoint:** `https://backstage-mcp-server.onrender.com/mcp`

A Backstage-style developer portal with an AI assistant, backed by a read-only [MCP](https://modelcontextprotocol.io) server. The portal shows the software catalog. The assistant answers questions from real catalog data. AI clients such as Claude Desktop, VS Code and Cursor can call the same tools over MCP.

![Backstage Developer Portal](docs/screenshot-portal.png)

*The portal home: catalog overview, services list and the AI assistant panel.*

![AI assistant answer](docs/screenshot-ai.png)

*The assistant answers from catalog tools and shows only the answer.*

## What it does

- **Backstage-style portal** at `/`: home overview, catalog table with kind filters, search and paging, entity pages (overview, dependencies, TechDocs), teams, docs, templates and light/dark themes.
- **AI assistant** in the portal: ask about services, owners, dependencies or docs in plain English. The panel shows only the answer.
- **Read-only MCP server**: 6 catalog tools, one catalog resource and an `explain_service` prompt. No writes.
- **Two transports**: stdio for local MCP clients and stateless Streamable HTTP at `/mcp` for hosted clients.
- **Developer console** at `/console`: the same assistant with the full tool trace and raw JSON.
- **Free to run**: works with the public Backstage demo catalog, with your own Backstage instance, or offline from fixtures.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    WEB[Web portal<br/>+ classic console]
    AI[MCP clients<br/>Claude Desktop · VS Code · Cursor]
  end

  subgraph App["backstage-mcp-server (Node + TypeScript)"]
    HTTP[Express app<br/>/ · /api/* · /mcp]
    AGENT[Agent<br/>LLM tool loop or rule router]
    MCP[MCP server<br/>tools · resource · prompt]
    SVC[ToolService<br/>6 catalog tools]
    CLIENT[Catalog client<br/>auth · retry · cache]
  end

  BS[(Backstage Catalog API)]
  FIX[(Offline fixtures)]
  GROQ[(Groq API<br/>optional)]

  WEB -->|POST /api/ask, /api/tool/*| HTTP
  AI -->|POST /mcp| HTTP
  AI -->|stdio| MCP
  HTTP --> AGENT
  HTTP --> MCP
  AGENT --> SVC
  MCP --> SVC
  AGENT -.-> GROQ
  SVC --> CLIENT
  CLIENT -->|live catalog| BS
  CLIENT -->|no network| FIX
```

### How it works

1. The portal sends a question to `/api/ask`. MCP clients call `/mcp` or the stdio process with JSON-RPC.
2. The agent picks a tool: an LLM tool-calling loop when `GROQ_API_KEY` is set, or a built-in rule-based router when no key is set or the LLM fails.
3. `ToolService` validates the arguments with Zod and runs the tool. MCP, the agent and the portal all use this one path.
4. The catalog client calls the Backstage Catalog API with an optional token, a 10 s timeout, one retry and a 60 s in-memory cache. Offline mode reads `fixtures/entities.json` instead.
5. Raw entities are trimmed to small JSON before they reach the LLM or the browser. This reduces tokens and wrong answers.
6. The answer goes back to the user. The portal shows only the answer. `/console` also shows the tool call, timing and raw JSON.

### Project structure

```text
src/
  http.ts, app.ts        Express app: portal, REST helpers, /mcp, /console
  stdio.ts               stdio MCP entry point
  agent/                 LLM loop, rule router, answer formatting
  mcp/                   MCP server: tools, resource, prompt
  tools/                 tool definitions (Zod) + tool logic
  backstage/             catalog client, cache, ref parsing, trimming
public/index.html        Backstage-style portal
public/console.html      chat console with the tool trace
fixtures/entities.json   demo catalog for offline use
tests/, eval/            unit + MCP tests, router evaluation set
Dockerfile, render.yaml  deploy config
```

## MCP tools

| Tool | Input | Returns |
| --- | --- | --- |
| `search_catalog` | `query`, `kind?`, `limit?`, `offset?` | Scored matches with total count and paging. `kind: "All"` searches every kind |
| `get_entity` | `ref` or bare name | Description, type, lifecycle, owner, system, tags, links, relations, portal URL |
| `get_owner` | `ref` | Owning team: email, parent, members, all owned entities |
| `get_dependencies` | `ref`, `direction?` | Upstream (depends on) and downstream (used by) entities |
| `get_techdocs` | `ref` | TechDocs URL, `techdocs-ref` annotation, repository links |
| `list_teams` | – | All teams with member count, parent and owned entities |

Plus the resource `backstage://catalog/services` (first 20 components as JSON) and the prompt `explain_service(service)`. All tools are read-only.

## Run locally

```bash
npm install
cp .env.example .env      # defaults use the public demo catalog
npm run dev               # http://localhost:3000
```

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the portal, REST API and `/mcp` with reload |
| `npm test` | 42 unit and MCP integration tests against offline fixtures |
| `npm run eval` | 24-question router evaluation |
| `npm run build && npm start` | Build and run production output |
| `npm run start:stdio` | Run the MCP server over stdio |
| `npm run fixtures` | Refresh `fixtures/entities.json` from the demo portal |

### Connect an MCP client

- **HTTP:** point the client at `https://backstage-mcp-server.onrender.com/mcp` (or `http://localhost:3000/mcp`). Stateless Streamable HTTP.
- **stdio:** in `claude_desktop_config.json`:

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

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `BACKSTAGE_URL` | `https://demo.backstage.io` | Backstage portal base URL |
| `BACKSTAGE_CATALOG_PATH` | `/api/catalog` | Catalog API path |
| `BACKSTAGE_TOKEN` | – | Bearer token for non-public portals |
| `BACKSTAGE_PUBLIC_URL` | same as `BACKSTAGE_URL` | Base URL for entity and TechDocs links |
| `BACKSTAGE_FIXTURES` | – | Local JSON file for offline mode |
| `GROQ_API_KEY` | – | Enables the LLM agent (free Groq tier works) |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | LLM model |
| `PORT` | `3000` | HTTP port |

Without `GROQ_API_KEY` (or when the LLM call fails), the rule-based router answers, so the portal and MCP tools always work.

## Deploy

- **Render (free):** New → Blueprint → pick this repo. `render.yaml` and `Dockerfile` are ready. Add `GROQ_API_KEY` in the dashboard or an environment group. Health check: `/healthz`.
- **Docker:** `docker build -t backstage-mcp-server . && docker run -p 3000:3000 backstage-mcp-server`

The free Render instance sleeps after 15 minutes idle. The first request can take 30–60 s to wake it.

## License

MIT. Demo catalog data comes from [backstage/backstage](https://github.com/backstage/backstage) examples (Apache-2.0).
