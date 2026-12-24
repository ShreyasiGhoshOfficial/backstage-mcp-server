import type { BackstageClient } from "../backstage/client.js";
import { normalizeRef, parseRef } from "../backstage/refs.js";
import {
  compactEntity,
  compactEntityDetail,
  compactTeam,
  entityRefString,
  entityRefOf,
} from "../backstage/trim.js";
import type {
  Entity,
  EntityDetail,
  RefWithDescription,
  TeamSummary,
} from "../backstage/types.js";
import {
  SEARCH_KINDS,
  TOOL_DEFS,
  findToolDef,
  type EntityKind,
  type SearchKind,
  type ToolName,
} from "./registry.js";

export type ToolErrorCode = "NOT_FOUND" | "INVALID_INPUT" | "UPSTREAM";

export class ToolError extends Error {
  constructor(
    public readonly code: ToolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

/** Fields requested from Backstage. Smaller payloads mean lower latency and fewer tokens. */
const SEARCH_FIELDS = "kind,metadata.name,metadata.namespace,metadata.description,metadata.tags,spec.owner,spec.type,spec.lifecycle";
const CATALOG_LITE_FIELDS = "kind,metadata.name,metadata.namespace,metadata.description,spec,relations";
const GROUP_FIELDS = "kind,metadata.name,metadata.namespace,metadata.description,spec,relations";

export const STOP_WORDS = new Set([
  "a", "an", "and", "any", "are", "about", "all", "at", "be", "by", "can", "do", "does", "for",
  "from", "give", "how", "i", "in", "is", "it", "me", "my", "of", "on", "or", "our", "please",
  "show", "tell", "that", "the", "their", "them", "these", "this", "to", "what", "which", "who",
  "with", "service", "services", "entity", "entities", "catalog", "backstage", "component",
  "components", "details", "info", "information", "know", "need", "find", "list", "search",
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9.-]+/)
    .map((token) => token.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

/** Relevance score of one entity for a search query. 0 means "no match". */
export function scoreEntity(query: string, entity: Entity): number {
  const tokens = tokenize(query);
  if (tokens.length === 0) return 0;

  const name = entity.metadata.name.toLowerCase();
  const description = (entity.metadata.description ?? "").toLowerCase();
  const tags = (entity.metadata.tags ?? []).map((tag) => tag.toLowerCase());
  const owner = (entity.spec?.owner ?? "").toLowerCase();
  const type = (entity.spec?.type ?? "").toLowerCase();

  let score = 0;
  if (name === query.trim().toLowerCase()) score += 100;

  for (const token of tokens) {
    if (name === token) score += 80;
    else if (name.startsWith(token)) score += 45;
    else if (name.includes(token)) score += 35;

    if (description.includes(token)) score += 15;
    if (tags.some((tag) => tag === token || tag.includes(token))) score += 12;
    if (owner.includes(token)) score += 10;
    if (type.includes(token)) score += 8;
  }
  return score;
}

export interface SearchResult {
  query: string;
  kind: EntityKind;
  total: number;
  results: EntityDetail[] | ReturnType<typeof compactEntity>[];
}

export class ToolService {
  constructor(
    private readonly client: BackstageClient,
    private readonly publicUrl?: string,
  ) {}

  get catalogMode(): string {
    return this.client.mode;
  }

  get catalogBaseUrl(): string {
    return this.client.baseUrl;
  }

  // ---------------------------------------------------------------------------
  // Dispatch (used by the MCP server, the agent and the console API)
  // ---------------------------------------------------------------------------

  async call(name: string, rawArgs: unknown): Promise<unknown> {
    const def = findToolDef(name);
    if (!def) {
      throw new ToolError("INVALID_INPUT", `Unknown tool "${name}". Available tools: ${TOOL_DEFS.map((d) => d.name).join(", ")}`);
    }

    const parsed = def.schema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ToolError("INVALID_INPUT", `Invalid input for ${name}: ${issue.path.join(".") || "input"} ${issue.message}`);
    }

    const args = parsed.data as Record<string, unknown>;
    try {
      switch (def.name) {
        case "search_catalog":
          return await this.searchCatalog(
            args as { query: string; kind?: SearchKind; limit?: number; offset?: number },
          );
        case "get_entity":
          return await this.getEntity(args as { ref: string });
        case "get_owner":
          return await this.getOwner(args as { ref: string });
        case "get_dependencies":
          return await this.getDependencies(args as { ref: string; direction?: "upstream" | "downstream" | "both" });
        case "get_techdocs":
          return await this.getTechdocs(args as { ref: string });
        case "list_teams":
          return await this.listTeams();
      }
    } catch (error) {
      if (error instanceof ToolError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new ToolError("UPSTREAM", `Backstage request failed: ${message}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Catalog helpers
  // ---------------------------------------------------------------------------

  /** Light view of the full catalog. Cached by the Backstage client. */
  async catalogLite(): Promise<Entity[]> {
    return this.client.listEntities({ fields: CATALOG_LITE_FIELDS });
  }

  /** Names and kinds of all entities. The router uses this to find entity names in a question. */
  async knownEntities(): Promise<{ name: string; kind: string; ref: string }[]> {
    const entities = await this.catalogLite();
    return entities.map((entity) => ({
      name: entity.metadata.name,
      kind: entity.kind,
      ref: entityRefString(entity),
    }));
  }

  /**
   * Resolve a name or reference to a real entity.
   * "artist-lookup" tries Component first, then scans the catalog by name.
   */
  async resolveEntity(refInput: string): Promise<Entity> {
    const value = refInput.trim();
    if (!value) throw new ToolError("INVALID_INPUT", "Entity reference is empty.");

    if (value.includes(":")) {
      const entity = await this.client.getEntityByRef(value);
      if (!entity) throw new ToolError("NOT_FOUND", `Entity "${value}" was not found in the catalog.`);
      return entity;
    }

    const asComponent = await this.client.getEntityByRef(`component:default/${value}`);
    if (asComponent) return asComponent;

    const lower = value.toLowerCase();
    const slug = lower.replace(/\s+/g, "-");
    const catalog = await this.catalogLite();
    const matches = catalog.filter((entity) => {
      const name = entity.metadata.name.toLowerCase();
      return name === lower || name === slug;
    });

    const entity = matches.find((item) => item.kind === "Component") ?? matches[0];
    if (!entity) throw new ToolError("NOT_FOUND", `Entity "${value}" was not found in the catalog.`);
    return entity;
  }

  private toRefWithDescription(entity: Entity): RefWithDescription {
    return {
      ref: entityRefString(entity),
      name: entity.metadata.name,
      kind: entity.kind,
      description: entity.metadata.description?.replace(/\s+/g, " ").trim() || undefined,
    };
  }

  // ---------------------------------------------------------------------------
  // Tools
  // ---------------------------------------------------------------------------

  async searchCatalog(input: { query: string; kind?: SearchKind; limit?: number; offset?: number }): Promise<{
    query: string;
    kind: SearchKind;
    total: number;
    offset: number;
    limit: number;
    results: ReturnType<typeof compactEntity>[];
  }> {
    const kind = (input.kind ?? "Component") as SearchKind;
    if (!SEARCH_KINDS.includes(kind)) {
      throw new ToolError("INVALID_INPUT", `Unsupported kind "${kind}".`);
    }
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 5), 1), 20);
    const offset = Math.max(Math.trunc(input.offset ?? 0), 0);

    // kind "All" sends no kind filter, so one call covers every kind in the catalog.
    const entities = await this.client.listEntities({
      ...(kind === "All" ? {} : { kind }),
      fields: SEARCH_FIELDS,
      limit: 1000,
    });
    // A query with only stop words (e.g. "all") means: list entities of this kind, sorted by name.
    const hasKeywords = tokenize(input.query).length > 0;
    const scored = entities
      .map((entity) => ({ entity, score: hasKeywords ? scoreEntity(input.query, entity) : 1 }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.entity.metadata.name.localeCompare(b.entity.metadata.name));

    const results = scored
      .slice(offset, offset + limit)
      .map((item) => compactEntity(item.entity, this.publicUrl));
    return { query: input.query, kind, total: scored.length, offset, limit, results };
  }

  async getEntity(input: { ref: string }): Promise<EntityDetail> {
    const entity = await this.resolveEntity(input.ref);
    return compactEntityDetail(entity, this.publicUrl);
  }

  async getOwner(input: { ref: string }): Promise<{
    entity: { ref: string; name: string; kind: string };
    owner: TeamSummary | null;
    note?: string;
  }> {
    const entity = await this.resolveEntity(input.ref);
    const entityInfo = { ref: entityRefString(entity), name: entity.metadata.name, kind: entity.kind };

    const ownerFromRelation = (entity.relations ?? []).find((relation) => relation.type === "ownedBy")?.targetRef;
    const ownerRefRaw = ownerFromRelation ?? entity.spec?.owner;
    if (!ownerRefRaw) {
      return { entity: entityInfo, owner: null, note: `${entity.metadata.name} has no owner set in the catalog.` };
    }

    const parsed = parseRef(ownerRefRaw, "group");
    const ownerRef = normalizeRef(ownerRefRaw, "group");
    const ownerEntity = await this.client.getEntityByRef(ownerRef);
    if (!ownerEntity) {
      return {
        entity: entityInfo,
        owner: null,
        note: `The catalog says the owner is ${formatOwnerRef(parsed.namespace, parsed.name)}, but that team entity was not found.`,
      };
    }
    return { entity: entityInfo, owner: compactTeam(ownerEntity) };
  }

  async getDependencies(input: {
    ref: string;
    direction?: "upstream" | "downstream" | "both";
  }): Promise<{
    entity: { ref: string; name: string; kind: string };
    direction: "upstream" | "downstream" | "both";
    upstream: RefWithDescription[];
    downstream: RefWithDescription[];
  }> {
    const direction = input.direction ?? "both";
    const entity = await this.resolveEntity(input.ref);
    const entityRef = entityRefString(entity);
    const entityInfo = { ref: entityRef, name: entity.metadata.name, kind: entity.kind };

    // Upstream: what this entity depends on.
    const upstreamRefs = [
      ...(entity.spec?.dependsOn ?? []).map((ref) => normalizeRef(ref, "component")),
      ...(entity.relations ?? [])
        .filter((relation) => relation.type === "dependsOn")
        .map((relation) => normalizeRef(relation.targetRef, "component")),
    ].filter((ref, index, all) => all.indexOf(ref) === index);

    const upstreamEntities = await this.client.getEntitiesByRefs(upstreamRefs);
    const upstream: RefWithDescription[] = upstreamRefs.map((ref, index) => {
      const found = upstreamEntities[index];
      if (found) return this.toRefWithDescription(found);
      const parsed = parseRef(ref);
      return { ref, name: parsed.name, kind: parsed.kind };
    });

    // Downstream: which entities list this entity as a dependency.
    const catalog = await this.catalogLite();
    const downstream: RefWithDescription[] = catalog
      .filter((candidate) => entityRefString(candidate) !== entityRef)
      .filter((candidate) => {
        const refs = [
          ...(candidate.spec?.dependsOn ?? []).map((ref) => normalizeRef(ref, "component")),
          ...(candidate.relations ?? [])
            .filter((relation) => relation.type === "dependsOn")
            .map((relation) => normalizeRef(relation.targetRef, "component")),
        ];
        return refs.includes(entityRef);
      })
      .map((candidate) => this.toRefWithDescription(candidate));

    return { entity: entityInfo, direction, upstream, downstream };
  }

  async getTechdocs(input: { ref: string }): Promise<{
    entity: { ref: string; name: string; kind: string };
    docsUrl?: string;
    techdocsRef?: string;
    viewUrl?: string;
    sourceLocation?: string;
    note?: string;
  }> {
    const entity = await this.resolveEntity(input.ref);
    const annotations = entity.metadata.annotations ?? {};
    const ref = entityRefOf(entity);
    const docsUrl = this.publicUrl
      ? `${this.publicUrl}/docs/${ref.namespace}/${ref.kind.toLowerCase()}/${ref.name}`
      : undefined;
    const result = {
      entity: { ref: entityRefString(entity), name: entity.metadata.name, kind: entity.kind },
      docsUrl,
      techdocsRef: annotations["backstage.io/techdocs-ref"],
      viewUrl: annotations["backstage.io/view-url"],
      sourceLocation: annotations["backstage.io/source-location"],
      note: annotations["backstage.io/techdocs-ref"]
        ? undefined
        : "No backstage.io/techdocs-ref annotation is set. TechDocs may not be published for this entity.",
    };
    return result;
  }

  async listTeams(): Promise<{ total: number; teams: TeamSummary[] }> {
    const groups = await this.client.listEntities({ kind: "Group", fields: GROUP_FIELDS, limit: 500 });
    const teams = groups
      .map((group) => compactTeam(group))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { total: teams.length, teams };
  }
}

function formatOwnerRef(namespace: string, name: string): string {
  return `group:${namespace}/${name}`;
}

export type { ToolName };
