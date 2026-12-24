import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FixtureBackstageClient } from "../src/backstage/client";
import { createMcpServer } from "../src/mcp/server";
import { TOOL_NAMES } from "../src/tools/registry";
import { ToolService } from "../src/tools/service";

const FIXTURES = path.resolve("fixtures/entities.json");

describe("MCP server over in-memory transport", () => {
  let client: Client;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const service = new ToolService(new FixtureBackstageClient(FIXTURES), "https://demo.backstage.io");
    const server = createMcpServer(service);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);
    close = async () => {
      await client.close();
      await server.close();
    };
  });

  afterAll(async () => {
    await close();
  });

  it("lists all six tools with read-only annotations", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const tool of tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }
  });

  it("calls get_owner and returns JSON text content", async () => {
    const result = await client.callTool({ name: "get_owner", arguments: { ref: "artist-lookup" } });
    expect(result.isError).toBeFalsy();
    const text = (result.content as { type: string; text: string }[])[0].text;
    const data = JSON.parse(text);
    expect(data.owner.name).toBe("team-a");
  });

  it("returns a tool error instead of throwing for an unknown entity", async () => {
    const result = await client.callTool({ name: "get_entity", arguments: { ref: "no-such-entity" } });
    expect(result.isError).toBe(true);
    const data = JSON.parse((result.content as { type: string; text: string }[])[0].text);
    expect(data.code).toBe("NOT_FOUND");
  });

  it("exposes the catalog as a resource", async () => {
    const { resources } = await client.listResources();
    expect(resources.map((resource) => resource.uri)).toContain("backstage://catalog/services");
    const read = await client.readResource({ uri: "backstage://catalog/services" });
    const text = (read.contents[0] as { text: string }).text;
    expect(JSON.parse(text).results.length).toBeGreaterThan(0);
  });

  it("exposes the explain_service prompt", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name)).toContain("explain_service");
    const prompt = await client.getPrompt({ name: "explain_service", arguments: { service: "artist-lookup" } });
    const content = prompt.messages[0].content as { type: string; text: string };
    expect(content.text).toContain("artist-lookup");
  });
});
