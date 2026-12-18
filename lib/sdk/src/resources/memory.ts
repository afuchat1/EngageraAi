// ---------------------------------------------------------------------------
// Engagera SDK — Memory resource
// ---------------------------------------------------------------------------

import type { HttpClient } from "../http.js";

export type MemoryType = "conversation" | "user" | "project" | "knowledge";

export interface Memory {
  id: string;
  content: string;
  type: MemoryType;
  importance: number;
  tags?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface MemoryCreateParams {
  content: string;
  type?: MemoryType;
  importance?: number;
  tags?: string[];
}

export interface MemorySearchParams {
  query: string;
  type?: MemoryType;
  limit?: number;
}

export interface MemoryListResponse {
  memories: Memory[];
  total: number;
}

export class Memory_ {
  constructor(private readonly http: HttpClient) {}

  /**
   * List all stored memories.
   *
   * @example
   * ```ts
   * const { memories } = await client.memory.list();
   * memories.forEach(m => console.log(m.content));
   * ```
   */
  async list(type?: MemoryType): Promise<MemoryListResponse> {
    const raw = (await this.http.get("/memory")) as {
      memories?: unknown[];
      total?: number;
    };
    const all = ((raw.memories ?? []) as Record<string, unknown>[]).map(normaliseMemory);
    // The API stores every memory as a user memory; the type filter is applied
    // here so it cannot silently return memories of another type.
    const memories = type ? all.filter((memory) => memory.type === type) : all;
    return { memories, total: memories.length };
  }

  /**
   * Search saved memories by keyword. The API lists memories, so the match is
   * made against their content and tags in the client.
   *
   * @example
   * ```ts
   * const results = await client.memory.search({ query: "programming preferences" });
   * ```
   */
  async search(params: MemorySearchParams): Promise<MemoryListResponse> {
    const { memories } = await this.list(params.type);
    const query = params.query.trim().toLowerCase();
    const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);
    const matches = query
      ? memories.filter(
          (memory) =>
            memory.content.toLowerCase().includes(query) ||
            (memory.tags ?? []).some((tag) => tag.toLowerCase().includes(query)),
        )
      : memories;
    return { memories: matches.slice(0, limit), total: matches.length };
  }

  /**
   * Add a new memory.
   *
   * @example
   * ```ts
   * await client.memory.add({
   *   content: "User prefers TypeScript over JavaScript",
   *   type: "user",
   *   importance: 8,
   * });
   * ```
   */
  async add(params: MemoryCreateParams): Promise<Memory> {
    const raw = (await this.http.post("/memory", params, false)) as Record<string, unknown>;
    // The API answers { memory: {...} }.
    return normaliseMemory((raw.memory as Record<string, unknown>) ?? raw);
  }

  /**
   * Delete a memory by ID.
   */
  async delete(memoryId: string): Promise<void> {
    await this.http.delete(`/memory/${memoryId}`);
  }

  /**
   * Delete all memories (optionally only those of one type). The API deletes
   * every memory for a bare DELETE, so a typed clear removes the matching
   * records one by one instead of wiping the rest.
   */
  async clear(type?: MemoryType): Promise<void> {
    if (!type) {
      await this.http.delete("/memory");
      return;
    }
    const { memories } = await this.list(type);
    await Promise.all(memories.map((memory) => this.delete(memory.id)));
  }
}

function normaliseMemory(raw: Record<string, unknown>): Memory {
  return {
    id: (raw.id as string) ?? "",
    content: (raw.content as string) ?? "",
    type: (raw.type as MemoryType) ?? "user",
    importance: (raw.importance as number) ?? 5,
    tags: raw.tags as string[] | undefined,
    createdAt: (raw.created_at ?? raw.createdAt ?? new Date().toISOString()) as string,
    updatedAt: (raw.updated_at ?? raw.updatedAt ?? new Date().toISOString()) as string,
  };
}
