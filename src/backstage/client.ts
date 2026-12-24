import fs from "node:fs";
import { parseRef } from "./refs.js";
import type { Entity } from "./types.js";

export class BackstageError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "BackstageError";
  }
}

export interface ListEntitiesOptions {
  kind?: string;
  /** Comma-separated Backstage field selector, e.g. "kind,metadata.name,spec.owner". */
  fields?: string;
  limit?: number;
}

export interface BackstageClient {
  /** "http" when talking to a live portal, "fixtures" when reading a local file. */
  readonly mode: "http" | "fixtures";
  readonly baseUrl: string;
  listEntities(options?: ListEntitiesOptions): Promise<Entity[]>;
  getEntityByRef(ref: string): Promise<Entity | null>;
  getEntitiesByRefs(refs: string[]): Promise<(Entity | null)[]>;
}

interface CacheEntry {
  expires: number;
  value: unknown;
}

/** Small in-memory TTL cache. Keeps the portal load low and latency small. */
export class TtlCache {
  private readonly store = new Map<string, CacheEntry>();

  constructor(private readonly ttlMs: number) {}

  get<T>(key: string): T | undefined {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return hit.value as T;
  }

  set(key: string, value: unknown): void {
    if (this.ttlMs <= 0) return;
    this.store.set(key, { expires: Date.now() + this.ttlMs, value });
  }

  clear(): void {
    this.store.clear();
  }
}

export interface HttpClientOptions {
  baseUrl: string;
  catalogPath: string;
  token?: string;
  timeoutMs: number;
  cacheTtlMs: number;
  /** Retries after the first failed attempt. Only for network errors, 429 and 5xx. */
  retries?: number;
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class HttpBackstageClient implements BackstageClient {
  readonly mode = "http" as const;
  readonly baseUrl: string;
  private readonly apiBase: string;
  private readonly cache: TtlCache;
  private readonly retries: number;

  constructor(private readonly options: HttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiBase = this.baseUrl + options.catalogPath;
    this.cache = new TtlCache(options.cacheTtlMs);
    this.retries = options.retries ?? 1;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const url = this.apiBase + path;
    const cacheKey = `${init.method ?? "GET"} ${url} ${init.body ?? ""}`;
    const cached = this.cache.get<T>(cacheKey);
    if (cached !== undefined) return cached;

    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(this.options.token ? { Authorization: `Bearer ${this.options.token}` } : {}),
    };

    let lastError: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const response = await fetch(url, {
          ...init,
          headers,
          signal: AbortSignal.timeout(this.options.timeoutMs),
        });

        if (!response.ok) {
          const text = await response.text().catch(() => "");
          const error = new BackstageError(
            `Backstage API ${response.status} for ${path}${text ? `: ${text.slice(0, 200)}` : ""}`,
            response.status,
          );
          if (RETRYABLE.has(response.status) && attempt < this.retries) {
            lastError = error;
            await sleep(300 * (attempt + 1));
            continue;
          }
          throw error;
        }

        const data = (await response.json()) as T;
        this.cache.set(cacheKey, data);
        return data;
      } catch (error) {
        if (error instanceof BackstageError && !RETRYABLE.has(error.status ?? 0)) throw error;
        lastError = error;
        if (attempt < this.retries) {
          await sleep(300 * (attempt + 1));
          continue;
        }
        break;
      }
    }

    if (lastError instanceof BackstageError) throw lastError;
    const message = lastError instanceof Error ? lastError.message : String(lastError);
    throw new BackstageError(`Backstage API is not reachable (${path}): ${message}`);
  }

  async listEntities(options: ListEntitiesOptions = {}): Promise<Entity[]> {
    const params = new URLSearchParams();
    if (options.kind) params.set("filter", `kind=${options.kind}`);
    if (options.fields) params.set("fields", options.fields);
    if (options.limit) params.set("limit", String(options.limit));
    const query = params.toString();
    return this.request<Entity[]>(`/entities${query ? `?${query}` : ""}`);
  }

  async getEntityByRef(ref: string): Promise<Entity | null> {
    const parsed = parseRef(ref);
    const path = `/entities/by-name/${encodeURIComponent(parsed.kind)}/${encodeURIComponent(
      parsed.namespace,
    )}/${encodeURIComponent(parsed.name)}`;
    try {
      return await this.request<Entity>(path);
    } catch (error) {
      if (error instanceof BackstageError && error.status === 404) return null;
      throw error;
    }
  }

  async getEntitiesByRefs(refs: string[]): Promise<(Entity | null)[]> {
    if (refs.length === 0) return [];
    const normalized = refs.map((ref) => {
      const parsed = parseRef(ref);
      return `${parsed.kind.toLowerCase()}:${parsed.namespace}/${parsed.name}`;
    });
    // The catalog caps the number of refs per call, so go in chunks of 50.
    const chunks: string[][] = [];
    for (let i = 0; i < normalized.length; i += 50) chunks.push(normalized.slice(i, i + 50));

    const items: (Entity | null)[] = [];
    for (const chunk of chunks) {
      const result = await this.request<{ items: (Entity | null)[] }>("/entities/by-refs", {
        method: "POST",
        body: JSON.stringify({ entityRefs: chunk }),
      });
      items.push(...(result.items ?? []));
    }
    return items;
  }
}

/** Reads entities from a JSON file. Used for offline demos, tests and CI. */
export class FixtureBackstageClient implements BackstageClient {
  readonly mode = "fixtures" as const;
  readonly baseUrl: string;
  private readonly entities: Entity[];

  constructor(private readonly filePath: string) {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Entity[] | { entities: Entity[] };
    this.entities = Array.isArray(parsed) ? parsed : parsed.entities;
    this.baseUrl = "fixtures";
  }

  private matches(entity: Entity, ref: string): boolean {
    const parsed = parseRef(ref);
    const ns = entity.metadata.namespace ?? "default";
    return (
      entity.kind.toLowerCase() === parsed.kind.toLowerCase() &&
      ns.toLowerCase() === parsed.namespace.toLowerCase() &&
      entity.metadata.name.toLowerCase() === parsed.name.toLowerCase()
    );
  }

  async listEntities(options: ListEntitiesOptions = {}): Promise<Entity[]> {
    const filtered = options.kind
      ? this.entities.filter((e) => e.kind.toLowerCase() === options.kind!.toLowerCase())
      : this.entities;
    return options.limit ? filtered.slice(0, options.limit) : filtered;
  }

  async getEntityByRef(ref: string): Promise<Entity | null> {
    return this.entities.find((e) => this.matches(e, ref)) ?? null;
  }

  async getEntitiesByRefs(refs: string[]): Promise<(Entity | null)[]> {
    return refs.map((ref) => this.entities.find((e) => this.matches(e, ref)) ?? null);
  }
}

export function createBackstageClient(options: {
  backstageUrl: string;
  catalogPath: string;
  token?: string;
  fixtures?: string;
  timeoutMs: number;
  cacheTtlMs: number;
}): BackstageClient {
  if (options.fixtures) return new FixtureBackstageClient(options.fixtures);
  return new HttpBackstageClient({
    baseUrl: options.backstageUrl,
    catalogPath: options.catalogPath,
    token: options.token,
    timeoutMs: options.timeoutMs,
    cacheTtlMs: options.cacheTtlMs,
  });
}
