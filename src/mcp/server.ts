import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TOOL_DEFS } from "../tools/registry.js";
import { ToolError, type ToolService } from "../tools/service.js";

export const SERVER_NAME = "backstage-mcp-server";
export const SERVER_VERSION = "0.1.0";

const INSTRUCTIONS =
  "This server gives read-only access to a Backstage developer portal: services, APIs, teams, ownership, dependencies and documentation. Start with search_catalog when you do not know the exact entity name. All tools only read data.";

function toolError(error: unknown): { content: { type: "text"; text: string }[]; isError: true } {
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof ToolError ? error.code : "UPSTREAM";
  return {
    content: [{ type: "text", text: JSON.stringify({ error: message, code }) }],
    isError: true,
  };
}

/** Build a fresh MCP server for one connection. Used by stdio and by each HTTP request. */
export function createMcpServer(service: ToolService): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS },
  );

  for (const def of TOOL_DEFS) {
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: def.description,
        inputSchema: def.schema.shape,
        annotations: def.annotations,
      },
      async (args: Record<string, unknown>) => {
        try {
          const result = await service.call(def.name, args);
          return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
        } catch (error) {
          return toolError(error);
        }
      },
    );
  }

  server.registerResource(
    "services-catalog",
    "backstage://catalog/services",
    {
      title: "Service catalog",
      description: "First 20 components in the Backstage catalog as compact JSON. Read-only.",
      mimeType: "application/json",
    },
    async (uri) => {
      try {
        const result = await service.call("search_catalog", { query: "all", limit: 20 });
        return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify({ error: message }) }] };
      }
    },
  );

  server.registerPrompt(
    "explain_service",
    {
      title: "Explain a service",
      description: "Ask the assistant to explain one service: purpose, owner, dependencies and docs.",
      argsSchema: {
        service: z.string().describe('Service name or entity reference, e.g. "artist-lookup"'),
      },
    },
    async ({ service: name }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Use the backstage tools to explain the service "${name}". Cover four things: what it does, who owns it, what it depends on, and where its docs are. Cite the entity references you used.`,
          },
        },
      ],
    }),
  );

  return server;
}
