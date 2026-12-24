import fs from "node:fs";

export interface AppConfig {
  /** Base URL of the Backstage portal, e.g. https://demo.backstage.io */
  backstageUrl: string;
  /** Path of the catalog API under the portal URL. */
  catalogPath: string;
  /** Public portal URL used to build clickable links for entities. */
  publicUrl: string;
  /** Optional Backstage bearer token. */
  token?: string;
  /** Optional local JSON file. When set, the server never calls Backstage. */
  fixtures?: string;
  /** Port for the HTTP server (web console + /mcp). */
  port: number;
  /** Cache TTL for catalog reads. */
  cacheTtlMs: number;
  /** Per-request timeout for Backstage calls. */
  requestTimeoutMs: number;
  /** Optional Groq API key. When set, the console uses an LLM agent. */
  groqApiKey?: string;
  groqModel: string;
  groqBaseUrl: string;
  /** Directory that holds the web console. */
  publicDir: string;
}

/** Load a local .env file if present. Never fails if the file is missing. */
export function loadEnvFile(): void {
  const file = ".env";
  try {
    if (fs.existsSync(file) && typeof process.loadEnvFile === "function") {
      process.loadEnvFile(file);
    }
  } catch {
    // Ignore a broken .env file. Real values come from the real environment.
  }
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function num(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const backstageUrl = trimSlash(env.BACKSTAGE_URL || "https://demo.backstage.io");
  const publicUrl = trimSlash(env.BACKSTAGE_PUBLIC_URL || backstageUrl);
  const catalogPath = "/" + (env.BACKSTAGE_CATALOG_PATH || "/api/catalog").replace(/^\/+|\/+$/g, "");

  return {
    backstageUrl,
    catalogPath,
    publicUrl,
    token: env.BACKSTAGE_TOKEN || undefined,
    fixtures: env.BACKSTAGE_FIXTURES || undefined,
    port: num(env.PORT, 3000),
    cacheTtlMs: num(env.CACHE_TTL_SECONDS, 60) * 1000,
    requestTimeoutMs: num(env.REQUEST_TIMEOUT_MS, 10_000),
    groqApiKey: env.GROQ_API_KEY || undefined,
    // Free Groq plan model. Llama 3.3 70B Versatile was shut down for free accounts in Aug 2026.
    groqModel: env.GROQ_MODEL || "openai/gpt-oss-120b",
    groqBaseUrl: trimSlash(env.GROQ_BASE_URL || "https://api.groq.com/openai/v1"),
    publicDir: env.PUBLIC_DIR || new URL("../public", import.meta.url).pathname,
  };
}
