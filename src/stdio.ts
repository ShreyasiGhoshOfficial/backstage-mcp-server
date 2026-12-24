#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createBackstageClient } from "./backstage/client.js";
import { loadConfig, loadEnvFile } from "./config.js";
import { createMcpServer, SERVER_NAME, SERVER_VERSION } from "./mcp/server.js";
import { ToolService } from "./tools/service.js";

/**
 * Stdio entry point. Claude Desktop, VS Code and other local MCP clients start this process
 * and talk JSON-RPC over stdin/stdout. Logs go to stderr only.
 */
async function main(): Promise<void> {
  loadEnvFile();
  const config = loadConfig();
  const client = createBackstageClient({
    backstageUrl: config.backstageUrl,
    catalogPath: config.catalogPath,
    token: config.token,
    fixtures: config.fixtures,
    timeoutMs: config.requestTimeoutMs,
    cacheTtlMs: config.cacheTtlMs,
  });
  const service = new ToolService(client, config.publicUrl);
  const server = createMcpServer(service);
  await server.connect(new StdioServerTransport());
  console.error(
    `[${SERVER_NAME} ${SERVER_VERSION}] ready on stdio (catalog source: ${
      config.fixtures ? `fixtures ${config.fixtures}` : config.backstageUrl
    })`,
  );
}

main().catch((error) => {
  console.error("Failed to start backstage-mcp-server:", error);
  process.exit(1);
});
