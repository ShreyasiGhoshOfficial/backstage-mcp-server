/**
 * Download the public Backstage demo catalog into fixtures/entities.json.
 * The file lets the server, tests and CI run without network access.
 *
 * Usage: npm run fixtures            (uses https://demo.backstage.io)
 *        BACKSTAGE_URL=... npm run fixtures
 */
import fs from "node:fs";
import path from "node:path";

const baseUrl = (process.env.BACKSTAGE_URL || "https://demo.backstage.io").replace(/\/+$/, "");
const catalogPath = process.env.BACKSTAGE_CATALOG_PATH || "/api/catalog";
const outFile = path.resolve("fixtures", "entities.json");

const KINDS = ["Component", "API", "Resource", "System", "Domain", "Group", "User"];

async function main(): Promise<void> {
  const all: unknown[] = [];

  for (const kind of KINDS) {
    const url = `${baseUrl}${catalogPath}/entities?filter=kind=${kind}&limit=500`;
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`GET ${url} -> ${response.status}`);
    const entities = (await response.json()) as unknown[];
    all.push(...entities);
    console.log(`${kind}: ${entities.length}`);
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(all, null, 2) + "\n");
  console.log(`Saved ${all.length} entities to ${outFile}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
