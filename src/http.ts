import { pathToFileURL } from "node:url";
import { createApp } from "./app.js";
import { Agent } from "./agent/index.js";
import { createBackstageClient } from "./backstage/client.js";
import { loadConfig, loadEnvFile, type AppConfig } from "./config.js";
import { SERVER_NAME, SERVER_VERSION } from "./mcp/server.js";
import { ToolService } from "./tools/service.js";

export interface RunningApp {
  app: ReturnType<typeof createApp>;
  service: ToolService;
  agent: Agent;
  config: AppConfig;
}

/** Build the service, agent and Express app. Tests use this without listening. */
export function buildApp(config: AppConfig = loadConfig()): RunningApp {
  const client = createBackstageClient({
    backstageUrl: config.backstageUrl,
    catalogPath: config.catalogPath,
    token: config.token,
    fixtures: config.fixtures,
    timeoutMs: config.requestTimeoutMs,
    cacheTtlMs: config.cacheTtlMs,
  });
  const service = new ToolService(client, config.publicUrl);
  const agent = new Agent(service, config);
  const app = createApp({ service, agent, publicDir: config.publicDir });
  return { app, service, agent, config };
}

async function main(): Promise<void> {
  loadEnvFile();
  const { app, service, agent, config } = buildApp(loadConfig());

  // Fail fast with a clear message when the catalog source is not usable.
  if (config.fixtures) {
    console.log(`[${SERVER_NAME}] catalog source: fixtures (${config.fixtures})`);
  } else {
    try {
      const teams = await service.call("search_catalog", { query: "all", kind: "Component", limit: 1 });
      console.log(
        `[${SERVER_NAME}] catalog source: ${config.backstageUrl} (reachable, ${(teams as { total: number }).total} components)`,
      );
    } catch (error) {
      console.warn(
        `[${SERVER_NAME}] WARN: Backstage at ${config.backstageUrl} is not reachable yet: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  console.log(`[${SERVER_NAME}] agent: ${agent.modeLabel}`);

  app.listen(config.port, "0.0.0.0", () => {
    console.log(`[${SERVER_NAME} ${SERVER_VERSION}] console:  http://localhost:${config.port}`);
    console.log(`[${SERVER_NAME} ${SERVER_VERSION}] MCP (HTTP): http://localhost:${config.port}/mcp`);
  });
}

// Start only when this file is the entry point (not when imported by tests).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("Failed to start the server:", error);
    process.exit(1);
  });
}
