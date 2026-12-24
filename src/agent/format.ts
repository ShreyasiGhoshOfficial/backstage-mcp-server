import type { Plan } from "./router.js";
import type { RefWithDescription, TeamSummary } from "../backstage/types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

function listRefs(refs: RefWithDescription[]): string {
  return refs
    .map((item) => `- \`${item.ref}\`${item.description ? ` — ${item.description}` : ""}`)
    .join("\n");
}

function formatTeam(team: TeamSummary): string {
  const lines = [`- **${team.name}** (\`${team.ref}\`)${team.description ? ` — ${team.description}` : ""}`];
  const facts: string[] = [];
  facts.push(`${team.memberCount} member${team.memberCount === 1 ? "" : "s"}`);
  facts.push(`owns ${team.owns.length} entit${team.owns.length === 1 ? "y" : "ies"}`);
  if (team.parent) facts.push(`parent: \`${team.parent}\``);
  if (team.email) facts.push(`email: ${team.email}`);
  lines.push(`  ${facts.join(" · ")}`);
  return lines.join("\n");
}

/** Turn a tool result into a short, readable answer for the chat console. */
export function formatAnswer(plan: Plan, data: any): string {
  const note = plan.note ? `_${plan.note}_\n\n` : "";

  switch (plan.tool) {
    case "search_catalog": {
      const results: any[] = data?.results ?? [];
      if (results.length === 0) {
        return `${note}No **${data?.kind ?? "Component"}** entities matched **"${data?.query}"**. Try different words, or ask "list all teams".`;
      }
      const header = `Found **${data.total}** ${data.kind}${data.total === 1 ? "" : "s"} for **"${data.query}"**${data.total > results.length ? ` (showing ${results.length})` : ""}:`;
      const rows = results.map((item) => {
        const meta = [item.kind.toLowerCase(), item.type].filter(Boolean).join(", ");
        const owner = item.owner ? ` · owner: \`${item.owner}\`` : "";
        return `- **${item.name}** (${meta}) — ${item.description ?? "No description"}${owner}`;
      });
      return `${note}${header}\n\n${rows.join("\n")}`;
    }

    case "get_entity": {
      const lines: string[] = [];
      const meta = [data.kind, data.type].filter(Boolean).join(", ");
      lines.push(`**${data.name}** (\`${data.ref}\`) — ${meta}`);
      if (data.description) lines.push("", data.description);
      lines.push("");
      if (data.lifecycle) lines.push(`- Lifecycle: ${data.lifecycle}`);
      if (data.owner) lines.push(`- Owner: \`${data.owner}\``);
      if (data.system) lines.push(`- System: \`${data.system}\``);
      if (data.tags?.length) lines.push(`- Tags: ${data.tags.join(", ")}`);
      if (data.dependsOn?.length) lines.push(`- Depends on: ${data.dependsOn.map((ref: string) => `\`${ref}\``).join(", ")}`);
      if (data.url) lines.push(`- Portal: ${data.url}`);
      if (data.docsUrl) lines.push(`- Docs: ${data.docsUrl}`);
      else if (data.techdocsRef) lines.push(`- TechDocs: ${data.techdocsRef}`);
      if (data.links?.length) {
        lines.push("", "Links:");
        for (const link of data.links.slice(0, 6)) lines.push(`- ${link.title ? `${link.title}: ` : ""}${link.url}`);
      }
      if (data.relations?.length) {
        lines.push("", "Relations:");
        for (const relation of data.relations) lines.push(`- ${relation.type} → \`${relation.targetRef}\``);
      }
      return `${note}${lines.join("\n")}`;
    }

    case "get_owner": {
      const owner: TeamSummary | null = data?.owner ?? null;
      if (!owner) {
        return `${note}**${data.entity.name}** has no team owner in the catalog.${data.note ? ` ${data.note}` : ""}`;
      }
      const lines = [
        `**${data.entity.name}** (\`${data.entity.ref}\`) is owned by team **${owner.name}** (\`${owner.ref}\`)${owner.description ? ` — ${owner.description}` : ""}.`,
      ];
      const facts: string[] = [];
      if (owner.email) facts.push(`email: ${owner.email}`);
      if (owner.parent) facts.push(`parent team: \`${owner.parent}\``);
      if (facts.length) lines.push("", facts.join(" · "));
      if (owner.members.length) {
        lines.push("", `Members (${owner.memberCount}): ${owner.members.map((m) => `\`${m}\``).join(", ")}`);
      }
      if (owner.owns.length) {
        lines.push("", `Also owns (${owner.owns.length}): ${owner.owns.map((ref) => `\`${ref}\``).join(", ")}`);
      }
      return `${note}${lines.join("\n")}`;
    }

    case "get_dependencies": {
      const lines = [`Dependencies of **${data.entity.name}** (\`${data.entity.ref}\`):`, ""];
      if (data.direction !== "downstream") {
        lines.push(`**Depends on (upstream)** — ${data.upstream.length}${data.upstream.length ? ":" : "."}`);
        if (data.upstream.length) lines.push(listRefs(data.upstream));
        lines.push("");
      }
      if (data.direction !== "upstream") {
        lines.push(`**Used by (downstream)** — ${data.downstream.length}${data.downstream.length ? ":" : "."}`);
        if (data.downstream.length) {
          lines.push(listRefs(data.downstream));
        } else {
          lines.push("No entity in the catalog declares a dependency on it.");
        }
      }
      return `${note}${lines.join("\n").trim()}`;
    }

    case "get_techdocs": {
      const lines = [`Documentation for **${data.entity.name}** (\`${data.entity.ref}\`):`, ""];
      if (data.docsUrl) lines.push(`- TechDocs: ${data.docsUrl}`);
      if (data.techdocsRef) lines.push(`- TechDocs source: \`${data.techdocsRef}\``);
      if (data.viewUrl) lines.push(`- View in repository: ${data.viewUrl}`);
      if (data.sourceLocation) lines.push(`- Source: ${data.sourceLocation}`);
      if (data.note) lines.push("", `_${data.note}_`);
      return `${note}${lines.join("\n")}`;
    }

    case "list_teams": {
      const teams: TeamSummary[] = data?.teams ?? [];
      if (teams.length === 0) return `${note}No teams (Groups) were found in the catalog.`;
      return `${note}**${teams.length} team${teams.length === 1 ? "" : "s"}** in the catalog:\n\n${teams.map(formatTeam).join("\n")}`;
    }

    default:
      return `${note}\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\``;
  }
}

/** One-line summary of a tool step for the trace panel. */
export function stepSummary(tool: string, data: any): string {
  switch (tool) {
    case "search_catalog":
      return `${data?.total ?? 0} match(es) for "${data?.query}"`;
    case "get_entity":
      return `${data?.ref} (${data?.kind})`;
    case "get_owner":
      return data?.owner ? `owner: ${data.owner.ref}` : "no owner found";
    case "get_dependencies":
      return `upstream: ${data?.upstream?.length ?? 0}, downstream: ${data?.downstream?.length ?? 0}`;
    case "get_techdocs":
      return data?.docsUrl ?? "no docs URL";
    case "list_teams":
      return `${data?.total ?? 0} team(s)`;
    default:
      return "done";
  }
}
