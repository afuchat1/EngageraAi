// ---------------------------------------------------------------------------
// Engagera SDK — HTTP layer
// ---------------------------------------------------------------------------

import { EngageraAuthError, EngageraError, errorFromResponse } from "./error.js";
import type { EngageraClientOptions } from "./types.js";

export const DEFAULT_BASE_URL =
  "https://api.afuchat.com/v1/ai";
export const DEFAULT_AI_BASE_URL =
  "https://api.afuchat.com/v1/ai";

export class HttpClient {
  readonly baseUrl: string;
  readonly aiBaseUrl: string;
  readonly apiKey: string;
  readonly timeout: number;
  readonly defaultModel: string;

  constructor(opts: EngageraClientOptions) {
    if (!opts.apiKey) throw new EngageraAuthError("apiKey is required", "invalid_api_key");
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    const customAiBase = opts.baseUrl
      ? `${this.baseUrl}/ai`
      : DEFAULT_AI_BASE_URL;
    this.aiBaseUrl = (opts.aiBaseUrl ?? customAiBase).replace(/\/$/, "");
    this.timeout = opts.timeout ?? 120_000;
    this.defaultModel = opts.defaultModel ?? "engagera-pro";
  }

  buildHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      "Content-Type": "application/json",
      "x-engagera-api-key": this.apiKey,
      ...extra,
    };
  }

  async post(path: string, body: unknown, stream: false): Promise<unknown>;
  async post(path: string, body: unknown, stream: true): Promise<Response>;
  async post(
    path: string,
    body: unknown,
    stream: boolean,
  ): Promise<unknown | Response> {
    const response = await this.request("POST", path, body);
    if (stream) return response;
    return response.json();
  }

  async get(path: string): Promise<unknown> {
    const response = await this.request("GET", path);
    return response.json();
  }

  async patch(path: string, body: unknown): Promise<unknown> {
    const response = await this.request("PATCH", path, body);
    return response.json();
  }

  async delete(path: string): Promise<void> {
    await this.request("DELETE", path);
  }

  private async request(method: string, path: string, body?: unknown): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout);

    let response: Response;
    try {
      const url = path.startsWith("/ai/")
        ? `${this.aiBaseUrl}${path.slice("/ai".length)}`
        : `${this.baseUrl}${path}`;
      response = await fetch(url, {
        method,
        headers: this.buildHeaders(),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      if ((error as Error)?.name === "AbortError") {
        throw new EngageraError(`Request timed out after ${this.timeout}ms`, {
          code: "timeout",
        });
      }
      throw new EngageraError(
        `Network request failed: ${(error as Error)?.message ?? "unknown error"}`,
        { code: "network_error", details: error },
      );
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let parsed: unknown = text;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          // A non-JSON error body (a proxy page, for example) is kept as text.
        }
      }
      const requestId =
        response.headers.get("x-request-id") ??
        response.headers.get("cf-ray") ??
        undefined;
      throw errorFromResponse(
        response.status,
        parsed,
        requestId,
        response.headers.get("retry-after") ?? undefined,
      );
    }

    return response;
  }
}
