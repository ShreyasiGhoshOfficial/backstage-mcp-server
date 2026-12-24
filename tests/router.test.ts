import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Agent } from "../src/agent/index";
import { detectIntent, extractSearchQuery, findEntityInQuestion, planQuestion } from "../src/agent/router";
import { FixtureBackstageClient } from "../src/backstage/client";
import { loadConfig } from "../src/config";
import { ToolService } from "../src/tools/service";

const FIXTURES = path.resolve("fixtures/entities.json");

const KNOWN = [
  { name: "artist-lookup", kind: "Component", ref: "component:default/artist-lookup" },
  { name: "backstage", kind: "Component", ref: "component:default/backstage" },
  { name: "backstage-demo", kind: "Component", ref: "component:default/backstage-demo" },
  { name: "team-a", kind: "Group", ref: "group:default/team-a" },
];

describe("router helpers", () => {
  it("finds hyphenated names written with spaces", () => {
    expect(findEntityInQuestion("Tell me about artist lookup", KNOWN)?.name).toBe("artist-lookup");
  });

  it("prefers the longer, more specific name", () => {
    expect(findEntityInQuestion("Show details for backstage-demo", KNOWN)?.name).toBe("backstage-demo");
  });

  it("returns undefined when no entity is named", () => {
    expect(findEntityInQuestion("List all teams", KNOWN)).toBeUndefined();
  });

  it("extracts search keywords", () => {
    expect(extractSearchQuery("Find services related to artist")).toBe("artist");
    expect(extractSearchQuery("Show me go services")).toBe("go");
  });

  it("detects ownership intent", () => {
    expect(detectIntent("Who owns artist-lookup?", true).tool).toBe("get_owner");
    expect(detectIntent("Who maintains queue-proxy?", true).tool).toBe("get_owner");
  });

  it("detects dependency direction", () => {
    expect(detectIntent("What does artist-lookup depend on?", true)).toMatchObject({
      tool: "get_dependencies",
      direction: "upstream",
    });
    expect(detectIntent("What depends on artist-lookup?", true)).toMatchObject({
      tool: "get_dependencies",
      direction: "downstream",
    });
  });

  it("detects docs and team questions", () => {
    expect(detectIntent("Where are the docs for backstage-demo?", true).tool).toBe("get_techdocs");
    expect(detectIntent("List all teams", false).tool).toBe("list_teams");
  });
});

describe("planQuestion and Agent with fixtures", () => {
  let service: ToolService;
  let agent: Agent;

  beforeAll(() => {
    service = new ToolService(new FixtureBackstageClient(FIXTURES), "https://demo.example.com");
    agent = new Agent(service, {
      ...loadConfig({}),
      fixtures: FIXTURES,
      groqApiKey: undefined,
      publicUrl: "https://demo.example.com",
    });
  });

  it("plans the owner tool for an ownership question", async () => {
    const plan = await planQuestion(service, "Who owns artist-lookup?");
    expect(plan.tool).toBe("get_owner");
    expect(plan.args.ref).toBe("component:default/artist-lookup");
  });

  it("plans get_entity for a plain entity question", async () => {
    const plan = await planQuestion(service, "Tell me about dice-roller");
    expect(plan.tool).toBe("get_entity");
    expect(plan.args.ref).toBe("component:default/dice-roller");
  });

  it("falls back to search when no entity name matches", async () => {
    const plan = await planQuestion(service, "Who owns the billing service?");
    expect(plan.tool).toBe("search_catalog");
    expect(plan.note).toBeTruthy();
  });

  it("answers end to end without an LLM key", async () => {
    const result = await agent.answer("Who owns artist-lookup?");
    expect(result.mode).toBe("router");
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0].ok).toBe(true);
    expect(result.answer).toContain("team-a");
  });

  it("reports tool errors as a readable answer", async () => {
    const planService = service;
    const fakeAgent = new Agent(
      {
        ...planService,
        knownEntities: async () => [{ name: "ghost-service", kind: "Component", ref: "component:default/ghost-service" }],
        call: async () => {
          throw new Error("Entity not found");
        },
      } as unknown as ToolService,
      loadConfig({}),
    );
    const result = await fakeAgent.answer("Tell me about ghost-service");
    expect(result.steps[0].ok).toBe(false);
    expect(result.answer).toContain("could not complete");
  });
});
