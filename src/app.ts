import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer, SERVER_NAME, SERVER_VERSION } from "./mcp/server.js";
import { TOOL_DEFS } from "./tools/registry.js";
import { ToolError, type ToolService } from "./tools/service.js";
import type { Agent } from "./agent/index.js";

export interface AppDeps {
  service: ToolService;
  agent: Agent;
  publicDir: string;
}

function mcpMethodNotAllowed(res: Response): void {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed. Use POST /mcp with a JSON-RPC body." },
    id: null,
  });
}

/** Create the Express app: web console, REST helpers and the MCP endpoint. */
export function createApp({ service, agent, publicDir }: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));

  // Simple CORS so browser-based MCP clients and local tools can call the API.
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version");
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id, MCP-Protocol-Version");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get("/healthz", (_req, res) => {
    res.json({
      status: "ok",
      server: SERVER_NAME,
      version: SERVER_VERSION,
      catalog: service.catalogMode === "fixtures" ? "fixtures" : service.catalogBaseUrl,
      agent: agent.modeLabel,
    });
  });

  app.get("/api/info", (_req, res) => {
    res.json({
      server: SERVER_NAME,
      version: SERVER_VERSION,
      catalogMode: service.catalogMode,
      catalogUrl: service.catalogBaseUrl,
      llmEnabled: agent.llmEnabled,
      agent: agent.modeLabel,
      mcpEndpoint: "/mcp",
      tools: TOOL_DEFS.map((def) => ({
        name: def.name,
        title: def.title,
        description: def.description,
        annotations: def.annotations,
      })),
    });
  });

  // Ask the console agent (LLM when a Groq key is set, otherwise the rule-based router).
  app.post("/api/ask", async (req: Request, res: Response) => {
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
    if (!question) {
      res.status(400).json({ error: "question is required" });
      return;
    }
    if (question.length > 500) {
      res.status(400).json({ error: "question must be 500 characters or fewer" });
      return;
    }
    const result = await agent.answer(question);
    res.json(result);
  });

  // Call one tool directly. Used by the console's tool explorer and for curl tests.
  app.post("/api/tool/:name", async (req: Request, res: Response) => {
    try {
      const result = await service.call(String(req.params.name), req.body ?? {});
      res.json({ ok: true, result });
    } catch (error) {
      if (error instanceof ToolError) {
        res.status(error.code === "NOT_FOUND" ? 404 : error.code === "INVALID_INPUT" ? 400 : 502).json({
          ok: false,
          error: error.message,
          code: error.code,
        });
        return;
      }
      throw error;
    }
  });

  // Stateless Streamable HTTP MCP endpoint. A new server + transport per request.
  app.post("/mcp", async (req: Request, res: Response) => {
    const server = createMcpServer(service);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("MCP request failed:", error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  app.get("/mcp", (_req, res) => mcpMethodNotAllowed(res));
  app.delete("/mcp", (_req, res) => mcpMethodNotAllowed(res));

  // The new catalog portal is served at "/". The older chat console lives at /console.
  app.get("/console", (_req, res) => res.redirect("/console.html"));

  app.use(express.static(publicDir));

  // JSON error handler.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = error instanceof Error ? error.message : "Unexpected error";
    console.error("Request failed:", error);
    if (!res.headersSent) res.status(500).json({ ok: false, error: message });
  });

  return app;
}
