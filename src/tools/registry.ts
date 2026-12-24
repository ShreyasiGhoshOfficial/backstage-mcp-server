import { z } from "zod";

export const ENTITY_KINDS = [
  "Component",
  "API",
  "Resource",
  "System",
  "Domain",
  "Group",
  "User",
] as const;

export type EntityKind = (typeof ENTITY_KINDS)[number];

/** Kinds that search_catalog accepts. "All" searches every kind in one call. */
export const SEARCH_KINDS = [...ENTITY_KINDS, "All"] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export const TOOL_NAMES = [
  "search_catalog",
  "get_entity",
  "get_owner",
  "get_dependencies",
  "get_techdocs",
  "list_teams",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

/** Every tool is read-only. The hints tell MCP clients that it is safe to call them. */
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export const searchCatalogSchema = z.object({
  query: z
    .string()
    .min(1)
    .describe('Words to search for, for example "artist", "payments service" or "billing api".'),
  kind: z
    .enum(SEARCH_KINDS)
    .optional()
    .describe('Entity kind to search. Defaults to Component. Use Group to search for teams, or All to search every kind.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe("Maximum number of results per page. Defaults to 5."),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Number of top matches to skip. Use it with limit to page: page 2 is offset = limit. Defaults to 0."),
});

export const getEntitySchema = z.object({
  ref: z
    .string()
    .min(1)
    .describe(
      'Entity reference or name, for example "artist-lookup" or "component:default/artist-lookup".',
    ),
});

export const getOwnerSchema = z.object({
  ref: z
    .string()
    .min(1)
    .describe('Entity reference or name, for example "artist-lookup".'),
});

export const getDependenciesSchema = z.object({
  ref: z
    .string()
    .min(1)
    .describe('Entity reference or name, for example "artist-lookup".'),
  direction: z
    .enum(["upstream", "downstream", "both"])
    .optional()
    .describe(
      'Which side to return. "upstream" = what this entity depends on. "downstream" = what depends on this entity. Defaults to "both".',
    ),
});

export const getTechdocsSchema = z.object({
  ref: z
    .string()
    .min(1)
    .describe('Entity reference or name, for example "artist-lookup".'),
});

export const listTeamsSchema = z.object({});

export interface ToolDefinition {
  name: ToolName;
  title: string;
  description: string;
  schema: z.ZodObject<z.ZodRawShape>;
  annotations: typeof READ_ONLY;
}

export const TOOL_DEFS: ToolDefinition[] = [
  {
    name: "search_catalog",
    title: "Search the software catalog",
    description:
      "Search the Backstage catalog for services, APIs, resources, systems, domains, teams or users by name, description, tag or owner. Use this when you do not know the exact entity name. Returns short summaries, the total match count, and supports paging with limit + offset.",
    schema: searchCatalogSchema,
    annotations: READ_ONLY,
  },
  {
    name: "get_entity",
    title: "Get entity details",
    description:
      "Get details of one catalog entity: description, type, lifecycle, owner, system, tags, links, dependencies, relations and the portal URL.",
    schema: getEntitySchema,
    annotations: READ_ONLY,
  },
  {
    name: "get_owner",
    title: "Get the owning team",
    description:
      "Find the team (Group) that owns an entity. Returns the team name, description, email, parent team, members and the entities it owns.",
    schema: getOwnerSchema,
    annotations: READ_ONLY,
  },
  {
    name: "get_dependencies",
    title: "Get dependencies",
    description:
      "Get what an entity depends on (upstream) and which entities depend on it (downstream). Useful for impact analysis before a change.",
    schema: getDependenciesSchema,
    annotations: READ_ONLY,
  },
  {
    name: "get_techdocs",
    title: "Get documentation links",
    description:
      "Get the TechDocs documentation link and source links (repository, view URL) for an entity.",
    schema: getTechdocsSchema,
    annotations: READ_ONLY,
  },
  {
    name: "list_teams",
    title: "List teams",
    description:
      "List all teams (Groups) in the catalog with their description, parent team, member count and owned entities.",
    schema: listTeamsSchema,
    annotations: READ_ONLY,
  },
];

export function findToolDef(name: string): ToolDefinition | undefined {
  return TOOL_DEFS.find((def) => def.name === name);
}

/** JSON Schema for a tool, for LLM providers that use function calling. */
export function toolJsonSchema(def: ToolDefinition): Record<string, unknown> {
  const schema = z.toJSONSchema(def.schema) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}
