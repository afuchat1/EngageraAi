// ---------------------------------------------------------------------------
// Engagera SDK — Agents resource
// ---------------------------------------------------------------------------

import { EngageraNotFoundError } from "../error.js";
import type { HttpClient } from "../http.js";
import type { EngageraModel, Message, Source, Usage } from "../types.js";

// ── Agent types ──────────────────────────────────────────────────────────────

export type AgentStatus = "active" | "disabled" | "draft";
export type AgentCategory =
  | "assistant"
  | "research"
  | "coding"
  | "writing"
  | "data"
  | "document"
  | "automation"
  | "memory"
  | "planner"
  | "custom";

export interface AgentTool {
  name: string;
  description?: string;
  enabled: boolean;
}

export interface Agent {
  id: string;
  name: string;
  description: string;
  category: AgentCategory;
  version: string;
  systemInstructions: string;
  model: EngageraModel;
  tools: AgentTool[];
  memoryEnabled: boolean;
  executionLimitSeconds?: number;
  ownerId?: string;
  status: AgentStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AgentRunParams {
  /** The agent ID to run. */
  agentId: string;
  /** Messages to send to the agent. */
  messages: Message[];
  /** Optional conversation ID for multi-turn context. */
  conversationId?: string;
  /** Extra context hint passed to the agent. */
  contextHint?: string;
}

export interface AgentRunResponse {
  content: string;
  agentId: string;
  model: string;
  conversationId?: string;
  sources?: Source[];
  usage: Usage;
}

export interface AgentListResponse {
  agents: Agent[];
  total: number;
}

// ── Built-in Engagera agents (read-only, provided by the platform) ────────────

export const BUILTIN_AGENTS: Record<string, Pick<Agent, "id" | "name" | "description" | "category">> = {
  assistant: { id: "assistant", name: "Engagera Assistant", description: "General-purpose AI conversation across all topics", category: "assistant" },
  research: { id: "research", name: "Research Agent", description: "Deep web research, source analysis, and knowledge extraction", category: "research" },
  planner: { id: "planner", name: "Planner Agent", description: "Converts complex goals into structured, actionable plans", category: "planner" },
  coding: { id: "coding", name: "Coding Agent", description: "Write, debug, refactor, and review production-quality code", category: "coding" },
  writing: { id: "writing", name: "Writing Agent", description: "Articles, emails, reports, marketing content, and more", category: "writing" },
  data: { id: "data", name: "Data Agent", description: "Analyze datasets, find patterns, and generate insights", category: "data" },
  document: { id: "document", name: "Document Agent", description: "Read, summarize, and extract information from documents", category: "document" },
  automation: { id: "automation", name: "Automation Agent", description: "Create workflows, connect services, and trigger events", category: "automation" },
  memory: { id: "memory", name: "Memory Agent", description: "Manage and retrieve persistent knowledge and preferences", category: "memory" },
};

// ── Agents resource class ─────────────────────────────────────────────────────

export class Agents {
  constructor(private readonly http: HttpClient) {}

  /**
   * List all agents available to you (built-in + custom).
   *
   * @example
   * ```ts
   * const { agents } = await client.agents.list();
   * agents.forEach(a => console.log(a.name, a.category));
   * ```
   */
  async list(): Promise<AgentListResponse> {
    const agents = Object.values(BUILTIN_AGENTS).map(toAgent);
    return { agents, total: agents.length };
  }

  /**
   * Get a single agent by ID. Only the built-in agents exist on this API
   * version; an unknown ID throws `EngageraNotFoundError`.
   */
  async get(agentId: string): Promise<Agent> {
    const entry = BUILTIN_AGENTS[agentId];
    if (!entry) throw new EngageraNotFoundError(`Unknown agent: ${agentId}`);
    return toAgent(entry);
  }

  /**
   * Run an agent on a set of messages and receive the full response.
   *
   * @example
   * ```ts
   * const result = await client.agents.run({
   *   agentId: "research",
   *   messages: [{ role: "user", content: "Summarize the latest AI breakthroughs" }],
   * });
   * console.log(result.content);
   * ```
   */
  async run(params: AgentRunParams): Promise<AgentRunResponse> {
    // The API only applies a prompt for a built-in agent; an unknown id would
    // quietly answer as the general assistant, so it is rejected here.
    if (!BUILTIN_AGENTS[params.agentId]) {
      throw new EngageraNotFoundError(`Unknown agent: ${params.agentId}`);
    }
    const body = {
      messages: params.messages,
      agent: params.agentId,
      conversationId: params.conversationId,
      contextHint: params.contextHint,
      useAfuBot: params.agentId === "research",
      stream: false,
    };
    const raw = (await this.http.post("/ai/chat", body, false)) as Record<string, unknown>;
    const rawSources = ((raw.crawledSources ?? (raw as any).searchInfo?.sources ?? []) as Record<string, unknown>[]).map(s => ({
      url: (s.url as string) ?? "",
      title: (s.title as string) ?? "",
      image: s.image as string | undefined,
      snippet: s.snippet as string | undefined,
    }));
    return {
      content: (raw as any).message?.content ?? raw.content ?? "",
      agentId: params.agentId,
      model: (raw.model as string) ?? "engagera-pro",
      conversationId: raw.conversationId as string | undefined,
      sources: rawSources.length ? rawSources : undefined,
      usage: {
        promptTokens: (raw as any).usage?.inputTokens ?? 0,
        completionTokens: (raw as any).usage?.outputTokens ?? 0,
        totalTokens: (raw as any).usage?.totalTokens ?? 0,
      },
    };
  }
}

function toAgent(entry: Pick<Agent, "id" | "name" | "description" | "category">): Agent {
  const stamp = "2026-01-01T00:00:00.000Z";
  return {
    ...entry,
    version: "1.0.0",
    systemInstructions: "",
    model: "engagera-pro",
    tools: [],
    memoryEnabled: false,
    status: "active",
    createdAt: stamp,
    updatedAt: stamp,
  };
}
