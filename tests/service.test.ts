import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { FixtureBackstageClient } from "../src/backstage/client";
import { compactEntity, compactEntityDetail, compactTeam } from "../src/backstage/trim";
import { ToolError, ToolService, scoreEntity, tokenize } from "../src/tools/service";

const FIXTURES = path.resolve("fixtures/entities.json");

describe("trim helpers", () => {
  beforeAll(() => {
    expect(FIXTURES).toContain("entities.json");
  });

  it("drops big raw fields from an entity summary", async () => {
    const client = new FixtureBackstageClient(FIXTURES);
    const raw = await client.getEntityByRef("component:default/artist-lookup");
    expect(raw).not.toBeNull();
    const summary = compactEntity(raw!, "https://demo.backstage.io");
    expect(summary.ref).toBe("component:default/artist-lookup");
    expect(summary.owner).toBe("group:default/team-a");
    expect(summary.dependsOn).toEqual(["resource:default/artists-db"]);
    expect(summary.url).toBe("https://demo.backstage.io/catalog/default/component/artist-lookup");
    // The raw entity is much larger than the trimmed summary.
    expect(JSON.stringify(summary).length).toBeLessThan(JSON.stringify(raw).length);
  });

  it("keeps only useful annotations in entity details", async () => {
    const client = new FixtureBackstageClient(FIXTURES);
    const raw = await client.getEntityByRef("component:default/backstage-demo");
    const detail = compactEntityDetail(raw!, "https://demo.backstage.io");
    expect(Object.keys(detail.annotations).every((key) => key.startsWith("backstage.io/"))).toBe(true);
    expect(detail.docsUrl).toBe("https://demo.backstage.io/docs/default/component/backstage-demo");
  });

  it("compacts a team with members and owned entities", async () => {
    const client = new FixtureBackstageClient(FIXTURES);
    const raw = await client.getEntityByRef("group:default/team-a");
    const team = compactTeam(raw!);
    expect(team.memberCount).toBeGreaterThan(0);
    expect(team.members).toContain("user:default/guest");
    expect(team.owns).toContain("component:default/artist-lookup");
  });
});

describe("search scoring", () => {
  it("ignores stop words", () => {
    expect(tokenize("who owns the artist-lookup service?")).toEqual(["owns", "artist-lookup"]);
  });

  it("scores an exact name higher than a description match", async () => {
    const client = new FixtureBackstageClient(FIXTURES);
    const entities = await client.listEntities({ kind: "Component" });
    const artist = entities.find((e) => e.metadata.name === "artist-lookup")!;
    const wwwArtist = entities.find((e) => e.metadata.name === "www-artist")!;
    expect(scoreEntity("artist-lookup", artist)).toBeGreaterThan(scoreEntity("artist", wwwArtist));
  });
});

describe("ToolService with fixtures", () => {
  let service: ToolService;

  beforeAll(() => {
    service = new ToolService(new FixtureBackstageClient(FIXTURES), "https://demo.backstage.io");
  });

  it("search_catalog finds artist-lookup", async () => {
    const result = (await service.call("search_catalog", { query: "artist", limit: 5 })) as {
      total: number;
      results: { name: string }[];
    };
    expect(result.total).toBeGreaterThan(0);
    expect(result.results.map((r) => r.name)).toContain("artist-lookup");
  });

  it("search_catalog lists entities when the query has only stop words", async () => {
    const result = (await service.call("search_catalog", { query: "all", kind: "Group", limit: 3 })) as {
      results: unknown[];
    };
    expect(result.results).toHaveLength(3);
  });

  it("search_catalog pages results with limit and offset", async () => {
    const page1 = (await service.call("search_catalog", { query: "all", kind: "Group", limit: 3, offset: 0 })) as {
      total: number;
      offset: number;
      limit: number;
      results: { name: string }[];
    };
    const page2 = (await service.call("search_catalog", { query: "all", kind: "Group", limit: 3, offset: 3 })) as {
      offset: number;
      results: { name: string }[];
    };
    expect(page1.total).toBe(8);
    expect(page1.results).toHaveLength(3);
    expect(page1.offset).toBe(0);
    expect(page2.results).toHaveLength(3);
    expect(page2.offset).toBe(3);
    const firstNames = page1.results.map((r) => r.name);
    expect(page2.results.some((r) => firstNames.includes(r.name))).toBe(false);
    const lastPage = (await service.call("search_catalog", { query: "all", kind: "Group", limit: 3, offset: 6 })) as {
      results: unknown[];
    };
    expect(lastPage.results).toHaveLength(2);
  });

  it("search_catalog kind All searches every entity kind", async () => {
    const result = (await service.call("search_catalog", { query: "github", kind: "All", limit: 5 })) as {
      kind: string;
      results: { name: string; kind: string }[];
    };
    expect(result.kind).toBe("All");
    expect(result.results.some((r) => r.name === "github-mcp-server" && r.kind === "API")).toBe(true);
  });

  it("get_entity resolves a bare name", async () => {
    const result = (await service.call("get_entity", { ref: "artist-lookup" })) as {
      ref: string;
      owner: string;
    };
    expect(result.ref).toBe("component:default/artist-lookup");
    expect(result.owner).toBe("group:default/team-a");
  });

  it("get_entity returns a NOT_FOUND tool error for an unknown name", async () => {
    await expect(service.call("get_entity", { ref: "does-not-exist" })).rejects.toMatchObject({
      name: "ToolError",
      code: "NOT_FOUND",
    });
  });

  it("get_entity rejects bad input", async () => {
    await expect(service.call("get_entity", { ref: "" })).rejects.toBeInstanceOf(ToolError);
  });

  it("get_owner returns the team and its members", async () => {
    const result = (await service.call("get_owner", { ref: "artist-lookup" })) as {
      owner: { ref: string; name: string; memberCount: number };
    };
    expect(result.owner.ref).toBe("group:default/team-a");
    expect(result.owner.name).toBe("team-a");
    expect(result.owner.memberCount).toBeGreaterThan(0);
  });

  it("get_owner reports missing owner entities without failing", async () => {
    const result = (await service.call("get_owner", { ref: "backstage-demo" })) as {
      owner: unknown;
      note?: string;
    };
    expect(result.owner).toBeNull();
    expect(result.note).toContain("group:backstage/maintainers");
  });

  it("get_dependencies returns upstream and downstream", async () => {
    const artist = (await service.call("get_dependencies", { ref: "artist-lookup" })) as {
      upstream: { ref: string }[];
      downstream: { ref: string }[];
    };
    expect(artist.upstream.map((item) => item.ref)).toContain("resource:default/artists-db");
    expect(artist.downstream).toEqual([]);

    const db = (await service.call("get_dependencies", { ref: "artists-db" })) as {
      upstream: { ref: string }[];
      downstream: { ref: string }[];
    };
    expect(db.downstream.map((item) => item.ref)).toContain("component:default/artist-lookup");
  });

  it("get_techdocs builds the docs URL and reports the annotation", async () => {
    const result = (await service.call("get_techdocs", { ref: "backstage-demo" })) as {
      docsUrl: string;
      techdocsRef: string;
    };
    expect(result.docsUrl).toBe("https://demo.backstage.io/docs/default/component/backstage-demo");
    expect(result.techdocsRef).toBeTruthy();
  });

  it("get_techdocs explains when no docs annotation is set", async () => {
    const result = (await service.call("get_techdocs", { ref: "artist-lookup" })) as { note?: string };
    expect(result.note).toContain("techdocs-ref");
  });

  it("list_teams returns every group", async () => {
    const result = (await service.call("list_teams", {})) as { total: number; teams: { name: string }[] };
    expect(result.total).toBe(8);
    expect(result.teams.map((team) => team.name)).toContain("team-a");
  });

  it("rejects an unknown tool name", async () => {
    await expect(service.call("delete_everything", {})).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});
