/** A parsed Backstage entity reference: kind:namespace/name. */
export interface EntityRef {
  kind: string;
  namespace: string;
  name: string;
}

export interface EntityLink {
  url: string;
  title?: string;
  icon?: string;
}

export interface EntityRelation {
  type: string;
  targetRef: string;
}

/** Shape of an entity returned by the Backstage catalog API. Only the fields we use. */
export interface Entity {
  kind: string;
  metadata: {
    name: string;
    namespace?: string;
    description?: string;
    title?: string;
    tags?: string[];
    links?: EntityLink[];
    annotations?: Record<string, string>;
  };
  spec?: {
    type?: string;
    lifecycle?: string;
    owner?: string;
    system?: string;
    dependsOn?: string[];
    members?: string[];
    parent?: string;
    profile?: { displayName?: string; email?: string };
    [key: string]: unknown;
  };
  relations?: EntityRelation[];
}

/** Small, token-friendly view of an entity. This is what MCP clients receive. */
export interface EntitySummary {
  ref: string;
  kind: string;
  name: string;
  description?: string;
  type?: string;
  lifecycle?: string;
  owner?: string;
  system?: string;
  tags?: string[];
  links?: EntityLink[];
  dependsOn?: string[];
  url?: string;
}

export interface EntityDetail extends EntitySummary {
  relations: EntityRelation[];
  annotations: Record<string, string>;
  docsUrl?: string;
}

export interface TeamSummary {
  ref: string;
  name: string;
  description?: string;
  email?: string;
  parent?: string;
  members: string[];
  memberCount: number;
  owns: string[];
}

export interface RefWithDescription {
  ref: string;
  name: string;
  kind: string;
  description?: string;
}
