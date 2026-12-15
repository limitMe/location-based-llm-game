import { uuidv7 } from '@geo/core';
import type { Operation, TurnResolutionProposal } from '@geo/contracts';
import type { EntityKind, ThemeAttributeRule } from '@geo/themes';
import type { PromptSection } from './context.js';
import type { EngineIssue, TurnInputSnapshot } from './types.js';

export interface ModelProfile {
  id: string;
  provider: string;
  model: string;
  baseUrl?: string;
  params: Record<string, unknown>;
  timeoutSeconds?: number;
  /** Server-side secret reference (e.g. env:OPENAI_API_KEY or vault:openai). */
  secretRef?: string | null;
  /** Resolved API key. Only held in memory and never persisted or logged. */
  apiKey?: string;
}

export interface GenerateStructuredRequest {
  sections: PromptSection[];
  schemaName: string;
  schema: Record<string, unknown>;
  profile: ModelProfile;
  /** Pre-rendered chat prompt (L0–L2 system, L3–L4 + repair user). */
  prompt?: { system: string; user: string; fullPrompt: string };
  repair?: {
    previousOutput: string;
    errors: EngineIssue[];
  };
}

export interface StructuredGenerationResult {
  provider: string;
  model: string;
  rawText: string;
  parsed: unknown;
  tokenUsage: Record<string, unknown> | null;
  providerRequestId: string;
  durationMs: number;
  parseError?: string;
  structuredOutputMode?: string;
  httpStatus?: number;
}

export interface ModelProvider {
  readonly name: string;
  generateStructured(request: GenerateStructuredRequest): Promise<StructuredGenerationResult>;
}

export interface FakeResponderContext {
  callIndex: number;
  snapshot: TurnInputSnapshot | null;
}

export type FakeResponder = (request: GenerateStructuredRequest, context: FakeResponderContext) => unknown;

export interface FakeModelProviderOptions {
  /** Override the deterministic default proposal. May throw to simulate a provider failure. */
  responder?: FakeResponder;
  latencyMs?: number;
}

interface L1Data {
  attributeRules: Record<EntityKind, ThemeAttributeRule[]>;
  unitTypes: Array<{ id: string; label: string }>;
  rarities: Array<{ id: string; label: string; color: string }>;
}

function clampText(value: string, max: number): string {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  return chars.slice(0, Math.max(0, max - 1)).join('') + '…';
}

function nonEmpty(value: string, fallback: string, max: number): string {
  const trimmed = value.trim();
  return clampText(trimmed.length > 0 ? trimmed : fallback, max);
}

function getL4Snapshot(sections: PromptSection[]): TurnInputSnapshot | null {
  const l4 = sections.find((section) => section.id === 'L4');
  const data = l4?.data as { snapshot?: TurnInputSnapshot } | undefined;
  return data?.snapshot ?? null;
}

function getL1Data(sections: PromptSection[]): L1Data | null {
  const l1 = sections.find((section) => section.id === 'L1');
  return (l1?.data as L1Data | undefined) ?? null;
}

const MOVE_KEYWORDS = /(撤|退|移动|移防|前往|进军|奔袭|转移|回师|开拔)/;

function defaultProposal(
  snapshot: TurnInputSnapshot,
  l1: L1Data | null,
): TurnResolutionProposal {
  const orderResults: TurnResolutionProposal['orderResults'] = [];
  const operations: Operation[] = [];
  const attributeRules = l1?.attributeRules?.unit ?? [];

  for (const order of snapshot.orders) {
    const reason = nonEmpty(`已执行指令：${order.text}`, '已执行。', 1000);
    orderResults.push({ orderId: order.orderId, verdict: 'executed', reason });

    const unit = order.unit;
    const attrRule = attributeRules.find((rule) => {
      const current = unit.attributes[rule.key] ?? rule.default;
      if (rule.max === undefined) return true;
      return current + (rule.integer ? 1 : 0.5) <= rule.max;
    });
    if (attrRule) {
      const current = unit.attributes[attrRule.key] ?? attrRule.default;
      const delta = attrRule.integer ? (attrRule.max === undefined ? 10 : 1) : 0.5;
      const next = current + delta;
      const withinMin = attrRule.min === undefined || next >= attrRule.min;
      const withinMax = attrRule.max === undefined || next <= attrRule.max;
      const isInteger = !attrRule.integer || Number.isInteger(next);
      if (withinMin && withinMax && isInteger) {
        operations.push({
          op: 'attr.add',
          entity: `unit:${unit.id}`,
          changes: { [attrRule.key]: delta },
          sourceOrderId: order.orderId,
        });
      }
    }

    if (MOVE_KEYWORDS.test(order.text)) {
      const destination = snapshot.entities.cities.find((city) => order.text.includes(city.name));
      if (destination && destination.id !== unit.locationCityId) {
        operations.push({
          op: 'unit.move',
          entity: `unit:${unit.id}`,
          to: { cityId: destination.id },
          sourceOrderId: order.orderId,
        });
      }
    }
  }

  const lines = snapshot.orders.map((order) => {
    const result = orderResults.find((entry) => entry.orderId === order.orderId)!;
    return `【${order.playerName} · ${order.unit.name}】${order.text}\n裁定：${result.verdict} —— ${result.reason}`;
  });
  const summary = nonEmpty(
    `第${snapshot.turnNumber}回合：${snapshot.orders.length}条指令已作出裁决。`,
    '本回合已结算。',
    2000,
  );
  const narrative = nonEmpty(
    lines.join('\n\n'),
    '本回合没有产生新的叙述。',
    20000,
  );
  const events = snapshot.orders
    .slice(0, 50)
    .map((order) => nonEmpty(`${order.playerName}命${order.unit.name}：${order.text}`, '指令已执行', 500));

  const prevFacts = snapshot.currentState.keyFacts.slice(-9).map((fact) => clampText(fact, 500));
  const keyFacts = [...prevFacts, clampText(summary, 500)].slice(-10);
  const openThreads = snapshot.currentState.openThreads.slice(0, 50).map((thread) => clampText(thread, 500));
  const narrativeState = clampText(
    [snapshot.currentState.narrative.trim(), `【第${snapshot.turnNumber}回合】${summary}`]
      .filter((part) => part.length > 0)
      .join('\n'),
    8000,
  );

  return {
    orderResults,
    operations,
    historyEntry: { summary, narrative, events },
    currentState: {
      narrative: narrativeState,
      keyFacts,
      openThreads,
    },
  };
}

/**
 * Deterministic, zero-cost provider for P1. It follows the same
 * `generateStructured` contract a real provider will use in P2; tests can
 * inject a responder to script invalid output, invalid operations or errors.
 */
export class FakeModelProvider implements ModelProvider {
  readonly name = 'fake';
  private readonly options: FakeModelProviderOptions;
  private callCount = 0;

  constructor(options: FakeModelProviderOptions = {}) {
    this.options = options;
  }

  async generateStructured(request: GenerateStructuredRequest): Promise<StructuredGenerationResult> {
    const callIndex = this.callCount;
    this.callCount += 1;
    const startedAt = Date.now();
    if (this.options.latencyMs && this.options.latencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.options.latencyMs));
    }
    const snapshot = getL4Snapshot(request.sections);
    const l1 = getL1Data(request.sections);
    let rawText: string;
    let parsed: unknown;

    if (this.options.responder) {
      const output = this.options.responder(request, { callIndex, snapshot });
      if (typeof output === 'string') {
        rawText = output;
        try {
          parsed = JSON.parse(output);
        } catch {
          parsed = null;
        }
      } else {
        parsed = output;
        rawText = JSON.stringify(output);
      }
    } else {
      if (!snapshot) throw new Error('FakeModelProvider requires L4 snapshot data');
      const proposal = defaultProposal(snapshot, l1);
      parsed = proposal;
      rawText = JSON.stringify(proposal);
    }

    const durationMs = Math.max(0, Date.now() - startedAt);
    const inputChars = request.sections.reduce((sum, section) => sum + section.content.length, 0);
    const outputChars = rawText.length;
    return {
      provider: 'fake',
      model: request.profile.model || 'fake-deterministic',
      rawText,
      parsed,
      tokenUsage: {
        inputTokens: Math.ceil(inputChars / 4),
        outputTokens: Math.ceil(outputChars / 4),
        totalTokens: Math.ceil(inputChars / 4) + Math.ceil(outputChars / 4),
        estimatedInputTokens: Math.ceil(inputChars / 4),
        estimatedOutputTokens: Math.ceil(outputChars / 4),
        inputChars,
        outputChars,
        estimatedCostUsd: 0,
        estimated: true,
      },
      providerRequestId: `fake-${uuidv7()}`,
      durationMs,
    };
  }
}
