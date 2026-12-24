import fs from "node:fs";

export interface AppConfig {
  backstageUrl: string;
  catalogPath: string;
  publicUrl: string;
  token?: string;
  fixtures?: string;
  port: number;
  cacheTtlMs: number;
  requestTimeoutMs: number;
  groqApiKey?: string;
  groqModel: string;
  groqBaseUrl: string;
  publicDir: string;
}

export function loadEnvFile(): void {
  const file = ".env";
  try {
    if (fs.existsSync(file) && typeof process.loadEnvFile === "function") {
      process.loadEnvFile(file);
    }
  } catch {
    // Real values come from the process environment.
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
    groqModel: env.GROQ_MODEL || "openai/gpt-oss-120b",
    groqBaseUrl: trimSlash(env.GROQ_BASE_URL || "https://api.groq.com/openai/v1"),
    publicDir: env.PUBLIC_DIR || new URL("../public", import.meta.url).pathname,
  };
}
