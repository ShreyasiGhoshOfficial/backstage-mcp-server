import type { AppConfig } from "../config.js";
import { TOOL_DEFS, toolJsonSchema } from "../tools/registry.js";
import type { AgentStep } from "./index.js";

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface GroqChoice {
  message?: {
    role: string;
    content?: string | null;
    tool_calls?: ToolCall[];
  };
}

interface GroqResponse {
  choices?: GroqChoice[];
  error?: { message?: string };
}

const SYSTEM_PROMPT = `You are the Backstage portal assistant. You answer questions about services, APIs, teams, ownership, dependencies and documentation in a Backstage developer portal.

Rules:
1. Always use the provided tools. Never answer from your own memory about the catalog.
2. Use search_catalog first when you are not sure of the exact entity name. Use kind "All" to search every kind, and limit + offset to page when total is larger than the page.
3. When you use data from a tool, mention the entity reference (for example component:default/artist-lookup).
4. If a tool returns an error or no results, say so clearly. Do not invent entities.
5. Be short. Use simple English. Use a few short bullet points when listing more than two things.`;

async function callGroq(
  config: AppConfig,
  body: Record<string, unknown>,
): Promise<GroqResponse> {
  const response = await fetch(`${config.groqBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.groqApiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000),
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Groq API ${response.status}: ${text.slice(0, 300)}`);
  }
  return JSON.parse(text) as GroqResponse;
}

/**
 * Run a small tool-calling loop with Groq (OpenAI-compatible API).
 * The LLM picks tools; every tool call goes through the same ToolService as MCP.
 */
export async function answerWithLlm(ctx: {
  question: string;
  config: AppConfig;
  run: (tool: string, args: Record<string, unknown>) => Promise<AgentStep>;
}): Promise<string> {
  const { question, config, run } = ctx;
  const tools = TOOL_DEFS.map((def) => ({
    type: "function" as const,
    function: {
      name: def.name,
      description: def.description,
      parameters: toolJsonSchema(def),
    },
  }));

  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: question },
  ];

  const MAX_TURNS = 6;
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const response = await callGroq(config, {
      model: config.groqModel,
      messages,
      tools,
      tool_choice: "auto",
      temperature: 0,
      max_tokens: 800,
    });

    if (response.error) {
      throw new Error(response.error.message ?? "Groq returned an error");
    }

    const message = response.choices?.[0]?.message;
    if (!message) throw new Error("Groq returned an empty response");

    const toolCalls = message.tool_calls ?? [];
    if (toolCalls.length === 0) {
      const content = (message.content ?? "").trim();
      if (!content) throw new Error("The LLM returned an empty answer");
      return content;
    }

    messages.push({ role: "assistant", content: message.content ?? null, tool_calls: toolCalls });

    for (const call of toolCalls) {
      let args: Record<string, unknown> = {};
      try {
        args = call.function.arguments ? (JSON.parse(call.function.arguments) as Record<string, unknown>) : {};
      } catch {
        args = {};
      }
      const step = await run(call.function.name, args);
      const payload = step.ok ? step.data : { error: step.error };
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(payload).slice(0, 8000),
      });
    }
  }

  throw new Error("The LLM used too many tool turns without giving an answer");
}
