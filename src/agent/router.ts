import type { EntityKind, ToolName } from "../tools/registry.js";
import type { ToolService } from "../tools/service.js";

export type DependencyDirection = "upstream" | "downstream" | "both";

export interface Plan {
  tool: ToolName;
  args: Record<string, unknown>;
  /** Short explanation of why this tool was chosen. Shown in the console trace. */
  reason: string;
  /** Set when the question did not name an entity and we fell back to search. */
  note?: string;
}

export interface KnownEntity {
  name: string;
  kind: string;
  ref: string;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Find the entity name mentioned in a question.
 * Matches whole words and hyphen-joined word pairs, so "artist lookup" finds "artist-lookup".
 */
export function findEntityInQuestion(question: string, known: KnownEntity[]): KnownEntity | undefined {
  const cleaned = question
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const padded = ` ${cleaned} `;
  const words = cleaned.split(" ").filter(Boolean);

  const candidates = new Set<string>();
  for (const word of words) {
    if (word.length > 1) candidates.add(word);
  }
  for (let i = 0; i < words.length - 1; i++) candidates.add(`${words[i]}-${words[i + 1]}`);
  for (let i = 0; i < words.length - 2; i++) candidates.add(`${words[i]}-${words[i + 1]}-${words[i + 2]}`);

  let best: { entity: KnownEntity; score: number } | undefined;
  for (const entity of known) {
    const name = entity.name.toLowerCase();
    if (name.length < 3) continue;
    if (!candidates.has(name) && !new RegExp(`(^|\\s)${escapeRegex(name)}($|\\s)`).test(padded)) continue;
    // Longer names are more specific. Prefer Component when two names match equally well.
    const score = name.length * 10 + (entity.kind === "Component" ? 5 : 0);
    if (!best || score > best.score) best = { entity, score };
  }
  return best?.entity;
}

export function detectKind(question: string): EntityKind {
  const text = question.toLowerCase();
  if (/\bapis?\b/.test(text)) return "API";
  if (/\bsystems?\b/.test(text)) return "System";
  if (/\b(teams?|groups?)\b/.test(text)) return "Group";
  if (/\bresources?\b/.test(text)) return "Resource";
  if (/\bdomains?\b/.test(text)) return "Domain";
  if (/\busers?\b/.test(text)) return "User";
  return "Component";
}

/** Remove question words so only the search keywords remain. */
export function extractSearchQuery(question: string): string {
  return question
    .toLowerCase()
    .replace(
      /\b(find|search|for|show|list|me|all|which|what|are|the|a|an|services?|components?|entities|entity|in|from|of|about|related|to|with|that|match|matching|please|give|tell|and|or|kind|type|any|there|do|we|have|has)\b/g,
      " ",
    )
    .replace(/[^a-z0-9.-]+/g, " ")
    .trim();
}

interface Intent {
  tool: ToolName;
  direction?: DependencyDirection;
}

export function detectIntent(question: string, hasEntity: boolean): Intent {
  const text = question.toLowerCase();

  // 1. Ownership questions.
  if (
    /\b(who\s+owns|who\s+maintains|owner\s+(of|is)|owned\s+by|maintained\s+by|maintainer(s)?\s+(of|for)|which\s+team\s+owns|team\s+(for|of|owns|is\s+behind|behind)|belongs?\s+to)\b/.test(
      text,
    )
  ) {
    return { tool: "get_owner" };
  }

  // 2. Dependency questions.
  if (/\b(depend(s|encies|ency|ing)?\b|dependencies|upstream|downstream|used\s+by|consumes?|consumers?|dependents)\b/.test(text)) {
    // "What does X depend on?" asks about upstream. "What depends on X?" asks about downstream.
    const asksWhatXDependsOn =
      /\b(does|do|did)\b[^?]*\bdepend(s)?\s+on\b/.test(text) ||
      /\bdependenc(y|ies)\s+of\b/.test(text) ||
      /\bupstream\b/.test(text);
    const asksWhoDependsOnX =
      /\b(downstream|used\s+by|what\s+uses|who\s+uses|dependents|consumers?|depends\s+on\s+(it|this))\b/.test(text) ||
      /^(what|which|who)\b[^?]*\b(depends?\s+on|uses|consumes)\b/.test(text.trim());

    let direction: DependencyDirection = "both";
    if (asksWhoDependsOnX && !asksWhatXDependsOn) direction = "downstream";
    else if (asksWhatXDependsOn) direction = "upstream";
    return { tool: "get_dependencies", direction };
  }

  // 3. Documentation questions.
  if (/\b(docs?|documentation|techdocs|readme|wiki|guide)\b/.test(text) || /\bhow\s+(do\s+i|to)\s+(use|run|deploy|set\s?up|setup|configure)\b/.test(text)) {
    return { tool: "get_techdocs" };
  }

  // 4. Team list questions.
  if (!hasEntity && /\b(teams?|groups?)\b/.test(text) && /\b(list|show|all|which|what|how\s+many|available)\b/.test(text)) {
    return { tool: "list_teams" };
  }

  // 5. Search questions. When an entity is named, only strong search words count;
  //    "What is X?" or "Show details for X" is a plain entity lookup.
  if (hasEntity) {
    // Hyphens count as word characters here, so "wayback-search" does not match "search".
    if (/(?<![a-z0-9-])(find|search|list|related|similar|like|matching|services|components|apis|entities|resources|systems|teams|groups|users|domains)(?![a-z0-9-])/.test(text)) {
      return { tool: "search_catalog" };
    }
  } else if (/\b(find|search|list|show|which|what)\b/.test(text)) {
    return { tool: "search_catalog" };
  }

  // 6. A bare entity name, or "tell me about X".
  if (hasEntity) return { tool: "get_entity" };

  return { tool: "search_catalog" };
}

function fallbackSearch(question: string, reason: string, note: string): Plan {
  const query = extractSearchQuery(question) || question;
  return {
    tool: "search_catalog",
    args: { query, kind: detectKind(question), limit: 5 },
    reason,
    note,
  };
}

/** Rule-based planner: turns a plain question into one tool call. No LLM needed. */
export async function planQuestion(service: ToolService, question: string): Promise<Plan> {
  const known = await service.knownEntities().catch(() => [] as KnownEntity[]);
  const entity = findEntityInQuestion(question, known);
  const intent = detectIntent(question, Boolean(entity));

  const ref = entity?.ref;
  const name = entity?.name ?? "that entity";

  switch (intent.tool) {
    case "list_teams":
      return { tool: "list_teams", args: {}, reason: "The question asks for the teams in the catalog." };

    case "get_owner":
      if (ref) return { tool: "get_owner", args: { ref }, reason: `Found entity "${name}" and an ownership question.` };
      return fallbackSearch(
        question,
        "Ownership question, but no entity name matched the catalog.",
        "I could not find an exact entity name in your question, so I searched the catalog instead.",
      );

    case "get_dependencies":
      if (ref) {
        return {
          tool: "get_dependencies",
          args: { ref, direction: intent.direction ?? "both" },
          reason: `Found entity "${name}" and a dependency question (${intent.direction ?? "both"}).`,
        };
      }
      return fallbackSearch(
        question,
        "Dependency question, but no entity name matched the catalog.",
        "I could not find an exact entity name in your question, so I searched the catalog instead.",
      );

    case "get_techdocs":
      if (ref) return { tool: "get_techdocs", args: { ref }, reason: `Found entity "${name}" and a documentation question.` };
      return fallbackSearch(
        question,
        "Documentation question, but no entity name matched the catalog.",
        "I could not find an exact entity name in your question, so I searched the catalog instead.",
      );

    case "get_entity":
      if (ref) return { tool: "get_entity", args: { ref }, reason: `The question names the entity "${name}".` };
      break;

    case "search_catalog":
      if (ref) {
        return {
          tool: "search_catalog",
          args: { query: name, kind: detectKind(question), limit: 5 },
          reason: `The question asks to find entities and names "${name}".`,
        };
      }
      break;
  }

  const query = extractSearchQuery(question) || question;
  return {
    tool: "search_catalog",
    args: { query, kind: detectKind(question), limit: 5 },
    reason: `No exact entity matched, so search the catalog for "${query}".`,
  };
}
