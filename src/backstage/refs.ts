import type { EntityRef } from "./types.js";

const CANONICAL_KINDS: Record<string, string> = {
  component: "Component",
  api: "API",
  group: "Group",
  user: "User",
  resource: "Resource",
  system: "System",
  domain: "Domain",
  template: "Template",
  location: "Location",
};

export function canonicalKind(kind: string): string {
  return CANONICAL_KINDS[kind.toLowerCase()] ?? kind;
}

/**
 * Parse a Backstage entity reference. Backstage itself allows short forms:
 *   "payments"                  -> <defaultKind>:default/payments
 *   "group:team-a"              -> Group:default/team-a
 *   "backstage/maintainers"     -> Group:backstage/maintainers (owner style ref)
 *   "component:default/payments"-> Component:default/payments
 */
export function parseRef(ref: string, defaultKind = "component"): EntityRef {
  const value = ref.trim();
  if (!value) throw new Error("Entity reference is empty");

  let kind = canonicalKind(defaultKind);
  let rest = value;

  const colon = value.indexOf(":");
  if (colon !== -1) {
    kind = canonicalKind(value.slice(0, colon));
    rest = value.slice(colon + 1);
  }

  const slash = rest.indexOf("/");
  if (slash !== -1) {
    return { kind, namespace: rest.slice(0, slash) || "default", name: rest.slice(slash + 1) };
  }
  return { kind, namespace: "default", name: rest };
}

export function formatRef(ref: EntityRef): string {
  return `${ref.kind.toLowerCase()}:${ref.namespace}/${ref.name}`;
}

/** Normalize any short or long reference into lowercase "kind:namespace/name". */
export function normalizeRef(ref: string, defaultKind = "component"): string {
  return formatRef(parseRef(ref, defaultKind));
}

/** Normalize a reference that points to an owner (defaults to a Group). */
export function normalizeOwnerRef(ref: string): string {
  return normalizeRef(ref, "group");
}

/** Build the web page URL of an entity in the portal. */
export function entityPortalUrl(publicUrl: string, ref: EntityRef): string {
  return `${publicUrl}/catalog/${ref.namespace}/${ref.kind.toLowerCase()}/${ref.name}`;
}
