import { entityPortalUrl, formatRef, normalizeOwnerRef, normalizeRef, parseRef } from "./refs.js";
import type {
  Entity,
  EntityDetail,
  EntityRef,
  EntityRelation,
  EntitySummary,
  TeamSummary,
} from "./types.js";

/** Annotations that are useful to an AI assistant. Everything else is dropped. */
const KEPT_ANNOTATIONS = [
  "backstage.io/techdocs-ref",
  "backstage.io/view-url",
  "backstage.io/edit-url",
  "backstage.io/source-location",
];

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function compactLinks(entity: Entity): EntitySummary["links"] {
  const links = (entity.metadata.links ?? [])
    .filter((link) => Boolean(link?.url))
    .slice(0, 10)
    .map((link) => ({ url: link.url, ...(link.title ? { title: link.title } : {}) }));
  return links.length ? links : undefined;
}

function dependsOnRefs(entity: Entity): string[] {
  const fromSpec = (entity.spec?.dependsOn ?? []).map((ref) => normalizeRef(ref, "component"));
  const fromRelations = (entity.relations ?? [])
    .filter((relation) => relation.type === "dependsOn")
    .map((relation) => normalizeRef(relation.targetRef, "component"));
  return unique([...fromSpec, ...fromRelations]);
}

export function entityNamespace(entity: Entity): string {
  return entity.metadata.namespace ?? "default";
}

export function entityRefOf(entity: Entity): EntityRef {
  return { kind: entity.kind, namespace: entityNamespace(entity), name: entity.metadata.name };
}

/** Full reference string in canonical form, e.g. "component:default/artist-lookup". */
export function entityRefString(entity: Entity): string {
  return formatRef(entityRefOf(entity));
}

/** Trim a raw catalog entity down to a small summary. */
export function compactEntity(entity: Entity, publicUrl?: string): EntitySummary {
  const ref = entityRefOf(entity);
  const summary: EntitySummary = {
    ref: formatRef(ref),
    kind: entity.kind,
    name: entity.metadata.name,
    description: cleanText(entity.metadata.description),
    type: entity.spec?.type,
    lifecycle: entity.spec?.lifecycle,
    owner: entity.spec?.owner ? normalizeOwnerRef(entity.spec.owner) : undefined,
    system: entity.spec?.system ? normalizeRef(entity.spec.system, "system") : undefined,
    tags: entity.metadata.tags?.length ? entity.metadata.tags.slice(0, 12) : undefined,
    links: compactLinks(entity),
    dependsOn: dependsOnRefs(entity).length ? dependsOnRefs(entity) : undefined,
    url: publicUrl ? entityPortalUrl(publicUrl, ref) : undefined,
  };
  return dropEmpty(summary);
}

export function compactEntityDetail(entity: Entity, publicUrl?: string): EntityDetail {
  const summary = compactEntity(entity, publicUrl);
  const ref = entityRefOf(entity);

  const annotations: Record<string, string> = {};
  for (const key of KEPT_ANNOTATIONS) {
    const value = entity.metadata.annotations?.[key];
    if (value) annotations[key] = value;
  }

  const detail: EntityDetail = {
    ...summary,
    relations: (entity.relations ?? []).map((relation) => ({
      type: relation.type,
      targetRef: normalizeRef(relation.targetRef, relation.type === "ownedBy" ? "group" : "component"),
    })),
    annotations,
    docsUrl: publicUrl ? `${publicUrl}/docs/${ref.namespace}/${ref.kind.toLowerCase()}/${ref.name}` : undefined,
  };
  return dropEmpty(detail);
}

export function compactTeam(entity: Entity): TeamSummary {
  const relations: EntityRelation[] = entity.relations ?? [];
  const members = unique(
    relations.filter((r) => r.type === "hasMember").map((r) => normalizeRef(r.targetRef, "user")),
  );
  const owns = unique(
    relations.filter((r) => r.type === "ownerOf").map((r) => normalizeRef(r.targetRef, "component")),
  );
  // members and owns stay as arrays even when empty: callers count them.
  const team: TeamSummary = {
    ref: entityRefString(entity),
    name: entity.metadata.name,
    members,
    memberCount: members.length,
    owns,
    ...(cleanText(entity.metadata.description) ? { description: cleanText(entity.metadata.description) } : {}),
    ...(entity.spec?.profile?.email ? { email: entity.spec.profile.email } : {}),
    ...(entity.spec?.parent ? { parent: normalizeRef(entity.spec.parent, "group") } : {}),
  };
  return team;
}

function cleanText(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned || undefined;
}

/** Remove keys with undefined or empty-array values so JSON stays small. */
function dropEmpty<T extends object>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    if (Array.isArray(entry) && entry.length === 0) continue;
    out[key] = entry;
  }
  return out as T;
}

export { parseRef };
