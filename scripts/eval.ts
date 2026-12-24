/**
 * Rule-based router evaluation.
 * Reads eval/questions.jsonl, runs the Agent (router mode, no LLM key), and prints:
 *   - tool selection accuracy
 *   - entity hit rate (when an expected entity is given)
 *   - average latency
 *
 * Usage: npm run eval
 */
import fs from "node:fs";
import path from "node:path";
import { Agent } from "../src/agent/index.js";
import { createBackstageClient } from "../src/backstage/client.js";
import { loadConfig } from "../src/config.js";
import { ToolService } from "../src/tools/service.js";

interface EvalCase {
  question: string;
  expectedTool: string;
  expectedEntity: string | null;
}

async function main(): Promise<void> {
  const file = path.resolve("eval", "questions.jsonl");
  const cases: EvalCase[] = fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as EvalCase);

  // Always use the local fixtures and disable the LLM so results are deterministic.
  const config = {
    ...loadConfig(),
    fixtures: path.resolve("fixtures", "entities.json"),
    groqApiKey: undefined,
    publicUrl: "https://demo.backstage.io",
  };
  const client = createBackstageClient({
    backstageUrl: config.backstageUrl,
    catalogPath: config.catalogPath,
    fixtures: config.fixtures,
    timeoutMs: config.requestTimeoutMs,
    cacheTtlMs: config.cacheTtlMs,
  });
  const service = new ToolService(client, config.publicUrl);
  const agent = new Agent(service, config);

  let toolHits = 0;
  let entityTotal = 0;
  let entityHits = 0;
  let totalMs = 0;
  const rows: string[] = [];

  for (const testCase of cases) {
    const result = await agent.answer(testCase.question);
    totalMs += result.durationMs;

    const step = result.steps[0];
    const tool = step?.tool ?? "(none)";
    const toolOk = tool === testCase.expectedTool;
    if (toolOk) toolHits++;

    let entityOk: boolean | null = null;
    if (testCase.expectedEntity) {
      entityTotal++;
      const data = step?.data as Record<string, unknown> | undefined;
      const haystack = JSON.stringify(data ?? {}).toLowerCase();
      const entity = testCase.expectedEntity.toLowerCase();
      entityOk =
        data?.name === testCase.expectedEntity ||
        data?.entity !== undefined && JSON.stringify(data.entity).toLowerCase().includes(entity) ||
        ((data?.results as { name?: string }[] | undefined)?.some((r) => r.name === testCase.expectedEntity) ?? false) ||
        haystack.includes(`"name":"${entity}"`);
      if (entityOk) entityHits++;
    }

    const mark = (ok: boolean) => (ok ? "PASS" : "FAIL");
    rows.push(
      [
        mark(toolOk),
        toolOk ? "" : `tool ${tool} != ${testCase.expectedTool}`,
        entityOk === null ? "" : mark(entityOk) + " entity",
        `${result.durationMs}ms`,
        testCase.question,
      ]
        .filter(Boolean)
        .join(" | "),
    );
  }

  console.log(rows.join("\n"));
  console.log("");
  console.log(`Cases:               ${cases.length}`);
  console.log(`Tool accuracy:       ${toolHits}/${cases.length} (${((toolHits / cases.length) * 100).toFixed(1)}%)`);
  console.log(`Entity hit rate:     ${entityHits}/${entityTotal} (${entityTotal ? ((entityHits / entityTotal) * 100).toFixed(1) : "n/a"}%)`);
  console.log(`Average latency:     ${(totalMs / cases.length).toFixed(1)} ms`);

  if (toolHits < cases.length || entityHits < entityTotal) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
