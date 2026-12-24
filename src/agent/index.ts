import type { AppConfig } from "../config.js";
import type { ToolService } from "../tools/service.js";
import { formatAnswer, stepSummary } from "./format.js";
import { answerWithLlm } from "./llm.js";
import { planQuestion } from "./router.js";

export interface AgentStep {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  summary: string;
  durationMs: number;
  data?: unknown;
  error?: string;
}

export type AgentMode = "llm" | "router" | "router-fallback";

export interface AgentAnswer {
  answer: string;
  mode: AgentMode;
  steps: AgentStep[];
  durationMs: number;
  notice?: string;
}

/**
 * The console agent. With GROQ_API_KEY it runs an LLM tool-calling loop.
 * Without a key it uses the rule-based router. Both call the same ToolService as MCP.
 */
export class Agent {
  constructor(
    private readonly service: ToolService,
    private readonly config: AppConfig,
  ) {}

  get llmEnabled(): boolean {
    return Boolean(this.config.groqApiKey);
  }

  get modeLabel(): string {
    return this.llmEnabled ? `LLM (${this.config.groqModel} via Groq)` : "Rule-based router (no API key)";
  }

  private async execute(tool: string, args: Record<string, unknown>): Promise<AgentStep> {
    const started = performance.now();
    try {
      const data = await this.service.call(tool, args);
      return {
        tool,
        args,
        ok: true,
        summary: stepSummary(tool, data),
        durationMs: Math.round(performance.now() - started),
        data,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        tool,
        args,
        ok: false,
        summary: message,
        error: message,
        durationMs: Math.round(performance.now() - started),
      };
    }
  }

  async answer(question: string): Promise<AgentAnswer> {
    const started = performance.now();
    const steps: AgentStep[] = [];
    const run = async (tool: string, args: Record<string, unknown>): Promise<AgentStep> => {
      const step = await this.execute(tool, args);
      steps.push(step);
      return step;
    };

    let notice: string | undefined;

    if (this.llmEnabled) {
      try {
        const answer = await answerWithLlm({ question, config: this.config, run });
        return { answer, mode: "llm", steps, durationMs: Math.round(performance.now() - started) };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        notice = `The LLM agent failed (${message.slice(0, 160)}). The rule-based router answered instead.`;
      }
    }

    const plan = await planQuestion(this.service, question);
    const step = await run(plan.tool, plan.args);
    const answer = step.ok
      ? formatAnswer(plan, step.data)
      : `I could not complete that request.\n\nReason: ${step.error ?? "unknown error"}`;

    return {
      answer,
      mode: notice ? "router-fallback" : "router",
      steps,
      durationMs: Math.round(performance.now() - started),
      ...(notice ? { notice } : {}),
    };
  }
}
