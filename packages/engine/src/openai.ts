import { randomUUID } from 'node:crypto';
import type {
  GenerateStructuredRequest,
  ModelProvider,
  StructuredGenerationResult,
} from './providers.js';
import {
  buildChatPrompt,
  normalizeStrictProposalNulls,
  toStrictJsonSchema,
} from './context.js';

type StructuredMode = 'json_schema' | 'json_object' | 'none';

export interface OpenAICompatibleProviderOptions {
  /** Provider label recorded in audit rows (e.g. deepseek, openai, openrouter). */
  name?: string;
  fetchImpl?: typeof fetch;
  /** Optional sleep hook for tests. */
  sleepMs?: (ms: number) => Promise<void>;
}

function toNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

function readObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function sanitizeText(text: string, apiKey: string | undefined, maxLength = 500): string {
  let out = text;
  if (apiKey && apiKey.length > 0) {
    out = out.split(apiKey).join('[REDACTED]');
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  if (out.length > maxLength) out = `${out.slice(0, maxLength)}…`;
  return out;
}

/** Strip Markdown fences or surrounding prose when a provider ignores JSON mode. */
export function parseJsonLenient(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Empty response content' };
  const candidates: string[] = [trimmed];

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) candidates.push(fenced[1].trim());

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  let lastError = 'Invalid JSON';
  for (const candidate of candidates) {
    try {
      return { ok: true, value: JSON.parse(candidate) };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  return { ok: false, error: lastError };
}

export function computeEstimatedCostUsd(
  inputTokens: number | null,
  outputTokens: number | null,
  params: Record<string, unknown>,
): number | null {
  const pricing = readObject(params.pricing);
  if (!pricing) return null;
  const inputPrice = pricing.inputPerMillion;
  const outputPrice = pricing.outputPerMillion;
  if (
    typeof inputPrice !== 'number' ||
    !Number.isFinite(inputPrice) ||
    inputPrice < 0 ||
    typeof outputPrice !== 'number' ||
    !Number.isFinite(outputPrice) ||
    outputPrice < 0
  ) {
    return null;
  }
  if (inputTokens === null && outputTokens === null) return null;
  const cost = ((inputTokens ?? 0) * inputPrice + (outputTokens ?? 0) * outputPrice) / 1_000_000;
  return Number(cost.toFixed(8));
}

function requestedMode(profile: GenerateStructuredRequest['profile']): StructuredMode[] {
  const explicit = profile.params.structuredOutput;
  if (explicit === 'json_schema' || explicit === 'json_object' || explicit === 'none') {
    return [explicit];
  }
  if (profile.provider === 'deepseek') {
    return ['json_object'];
  }
  // OpenAI / OpenRouter / generic compatible servers: try JSON Schema strict
  // first and fall back to JSON mode when the provider rejects response_format.
  return ['json_schema', 'json_object'];
}

function isResponseFormatRejection(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return /response_format|json_schema|json schema|json mode|structured output/i.test(bodyText);
}

function extractMessageContent(message: Record<string, unknown>): string | null {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
        continue;
      }
      const obj = readObject(part);
      if (!obj) continue;
      if (typeof obj.text === 'string') parts.push(obj.text);
      else if (typeof obj.content === 'string') parts.push(obj.content);
    }
    return parts.join('');
  }
  return null;
}

function flattenUsage(usage: Record<string, unknown> | null): {
  tokenUsage: Record<string, unknown> | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cachedInputTokens: number | null;
  reasoningTokens: number | null;
} {
  if (!usage) {
    return {
      tokenUsage: null,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      cachedInputTokens: null,
      reasoningTokens: null,
    };
  }
  const inputTokens = toNonNegativeInt(usage.prompt_tokens ?? usage.input_tokens) ?? null;
  const outputTokens = toNonNegativeInt(usage.completion_tokens ?? usage.output_tokens) ?? null;
  const totalTokens =
    toNonNegativeInt(usage.total_tokens) ??
    (inputTokens !== null || outputTokens !== null ? (inputTokens ?? 0) + (outputTokens ?? 0) : null);
  const promptDetails = readObject(usage.prompt_tokens_details);
  const completionDetails = readObject(usage.completion_tokens_details);
  const cachedInputTokens = toNonNegativeInt(
    promptDetails?.cached_tokens ?? usage.cached_tokens ?? usage.prompt_cache_hit_tokens,
  );
  const reasoningTokens = toNonNegativeInt(completionDetails?.reasoning_tokens ?? usage.reasoning_tokens);
  return {
    tokenUsage: {
      inputTokens,
      outputTokens,
      totalTokens,
      cachedInputTokens,
      reasoningTokens,
      providerUsage: usage,
    },
    inputTokens,
    outputTokens,
    totalTokens,
    cachedInputTokens,
    reasoningTokens,
  };
}

/**
 * OpenAI-compatible chat completions adapter (OpenAI, DeepSeek, OpenRouter,
 * local vLLM/Ollama gateways, etc.). It returns parsed JSON, raw text,
 * normalized token usage, provider request id and duration, and never exposes
 * the API key in errors or results.
 */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly name: string;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly sleepMs: ((ms: number) => Promise<void>) | undefined;

  constructor(options: OpenAICompatibleProviderOptions = {}) {
    this.name = options.name ?? 'openai-compatible';
    this.fetchImpl = options.fetchImpl;
    this.sleepMs = options.sleepMs;
  }

  async generateStructured(request: GenerateStructuredRequest): Promise<StructuredGenerationResult> {
    const { profile } = request;
    const apiKey = profile.apiKey;
    const baseUrl = (profile.baseUrl ?? '').trim().replace(/\/+$/, '');
    if (!baseUrl) {
      throw new Error(`Provider "${profile.provider}" requires a baseUrl`);
    }
    const endpoint = `${baseUrl}/chat/completions`;
    const fetchFn = this.fetchImpl ?? globalThis.fetch;
    if (!fetchFn) throw new Error('No fetch implementation available for provider request');

    const prompt = request.prompt ?? buildChatPrompt(request.sections, request.repair);
    const timeoutSeconds =
      typeof profile.timeoutSeconds === 'number' && profile.timeoutSeconds > 0
        ? profile.timeoutSeconds
        : 60;
    const params = profile.params ?? {};
    const strictSchema = params.strictSchema !== false;
    const modes = requestedMode(profile);
    const startedAt = Date.now();
    let usedMode: StructuredMode = modes[0]!;
    let response: Response | null = null;
    let responseBodyText = '';
    let lastRejection = '';

    for (let modeIndex = 0; modeIndex < modes.length; modeIndex += 1) {
      const mode = modes[modeIndex]!;
      usedMode = mode;
      const body: Record<string, unknown> = {
        model: profile.model,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
      };
      if (typeof params.temperature === 'number' && Number.isFinite(params.temperature)) {
        body.temperature = params.temperature;
      } else {
        body.temperature = 0.3;
      }
      if (typeof params.topP === 'number' && Number.isFinite(params.topP)) body.top_p = params.topP;
      const maxTokens = params.maxOutputTokens ?? params.maxTokens;
      if (typeof maxTokens === 'number' && Number.isInteger(maxTokens) && maxTokens > 0) {
        body.max_tokens = maxTokens;
      }
      if (typeof params.seed === 'number' && Number.isInteger(params.seed)) body.seed = params.seed;

      if (mode === 'json_schema') {
        const schema = strictSchema
          ? toStrictJsonSchema(request.schema)
          : request.schema;
        body.response_format = {
          type: 'json_schema',
          json_schema: {
            name: request.schemaName,
            strict: strictSchema,
            schema,
          },
        };
      } else if (mode === 'json_object') {
        body.response_format = { type: 'json_object' };
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutSeconds * 1000);
      timer.unref?.();
      try {
        response = await fetchFn(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        responseBodyText = await response.text();
      } catch (error) {
        clearTimeout(timer);
        if (controller.signal.aborted) {
          throw new Error(`Provider request timed out after ${timeoutSeconds}s`);
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Provider request failed: ${sanitizeText(message, apiKey)}`);
      }
      clearTimeout(timer);

      if (response.ok) break;

      const safeBody = sanitizeText(responseBodyText, apiKey);
      if (
        mode !== modes[modes.length - 1] &&
        isResponseFormatRejection(response.status, responseBodyText)
      ) {
        lastRejection = `HTTP ${response.status}: ${safeBody}`;
        continue;
      }
      throw new Error(`Provider HTTP ${response.status}: ${safeBody}`);
    }

    if (!response || !response.ok) {
      throw new Error(`Provider request failed${lastRejection ? `: ${lastRejection}` : ''}`);
    }

    let payload: Record<string, unknown>;
    try {
      const parsedBody = JSON.parse(responseBodyText) as unknown;
      const obj = readObject(parsedBody);
      if (!obj) throw new Error('response body is not a JSON object');
      payload = obj;
    } catch {
      throw new Error('Provider returned a non-JSON response body');
    }

    const choices = Array.isArray(payload.choices) ? payload.choices : [];
    const firstChoice = readObject(choices[0]);
    const message = readObject(firstChoice?.message);
    if (!message) {
      throw new Error('Provider response is missing choices[0].message');
    }

    const content = extractMessageContent(message);
    const parsedMessage = message.parsed;
    let rawText: string;
    let parsed: unknown = null;
    let parseError: string | undefined;

    if (parsedMessage !== undefined && parsedMessage !== null && (content === null || content.trim() === '')) {
      parsed = parsedMessage;
      rawText = JSON.stringify(parsedMessage);
    } else if (content !== null && content !== undefined) {
      rawText = content;
      const parsedJson = parseJsonLenient(content);
      if (parsedJson.ok) {
        parsed = parsedJson.value;
      } else {
        parseError = parsedJson.error;
      }
    } else {
      rawText = '';
      parseError = 'Provider response contains no message content';
    }

    if (usedMode === 'json_schema' && strictSchema && parsed !== null) {
      parsed = normalizeStrictProposalNulls(parsed);
    }

    const usageRaw = readObject(payload.usage);
    const usage = flattenUsage(usageRaw);
    const providerCost = usageRaw && typeof usageRaw.cost === 'number' && usageRaw.cost >= 0
      ? usageRaw.cost
      : null;
    const estimatedCostUsd =
      providerCost ?? computeEstimatedCostUsd(usage.inputTokens, usage.outputTokens, params);
    const tokenUsage = usage.tokenUsage
      ? { ...usage.tokenUsage, estimatedCostUsd }
      : { estimatedCostUsd };

    const headerRequestId =
      response.headers.get('x-request-id') ??
      response.headers.get('request-id') ??
      response.headers.get('openai-request-id');
    const providerRequestId =
      headerRequestId ?? (typeof payload.id === 'string' && payload.id ? payload.id : `chatcmpl-${randomUUID()}`);

    return {
      provider: this.name,
      model: typeof payload.model === 'string' && payload.model ? payload.model : profile.model,
      rawText,
      parsed,
      tokenUsage,
      providerRequestId,
      durationMs: Math.max(0, Date.now() - startedAt),
      ...(parseError ? { parseError } : {}),
      structuredOutputMode: usedMode,
      httpStatus: response.status,
    };
  }
}
