import { describe, expect, it } from "vitest";
import { canonicalKind, entityPortalUrl, formatRef, normalizeOwnerRef, normalizeRef, parseRef } from "../src/backstage/refs";

describe("Backstage reference helpers", () => {
  it("parses a full reference", () => {
    expect(parseRef("component:default/artist-lookup")).toEqual({
      kind: "Component",
      namespace: "default",
      name: "artist-lookup",
    });
  });

  it("parses kind:name without a namespace", () => {
    expect(parseRef("resource:artists-db")).toEqual({
      kind: "Resource",
      namespace: "default",
      name: "artists-db",
    });
  });

  it("parses namespace/name with the default kind", () => {
    expect(parseRef("backstage/maintainers", "group")).toEqual({
      kind: "Group",
      namespace: "backstage",
      name: "maintainers",
    });
  });

  it("parses a bare name as a component in the default namespace", () => {
    expect(parseRef("artist-lookup")).toEqual({
      kind: "Component",
      namespace: "default",
      name: "artist-lookup",
    });
  });

  it("normalizes kinds and references", () => {
    expect(canonicalKind("api")).toBe("API");
    expect(normalizeRef("Artist-Lookup")).toBe("component:default/Artist-Lookup");
    expect(normalizeRef("group:team-a")).toBe("group:default/team-a");
    expect(normalizeOwnerRef("team-a")).toBe("group:default/team-a");
    expect(formatRef({ kind: "API", namespace: "default", name: "petstore" })).toBe("api:default/petstore");
  });

  it("builds portal links", () => {
    expect(entityPortalUrl("https://demo.backstage.io", { kind: "Component", namespace: "default", name: "artist-lookup" })).toBe(
      "https://demo.backstage.io/catalog/default/component/artist-lookup",
    );
  });
});
