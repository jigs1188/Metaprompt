import {
  MetaPromptError,
  type CompletionResult,
  type ConnectionTestResult,
  type DiscoveredModel,
  type ErrorCode,
  type ModelListResult,
  type ProviderAdapter,
  type ProviderTarget,
  type RequestContext,
} from '@metaprompt/core';
import { DISCOVERY_TIMEOUT_MS, asRecord, buildHeaders, finiteNumber, joinUrl, malformed, requestJson } from '../http.ts';
import { DEFAULT_REQUIRED_MAX_TOKENS } from '../presets.ts';

/**
 * Anthropic Messages API. The background script's fetch carries an extension
 * Origin header, so the API requires `anthropic-dangerous-direct-browser-access`.
 * No sampling parameters are sent: newer API versions and models reject them.
 */

export const ANTHROPIC_VERSION = '2023-06-01';
const MAX_PAGES = 20;

const PROTOCOL_HEADERS = {
  'anthropic-version': ANTHROPIC_VERSION,
  'anthropic-dangerous-direct-browser-access': 'true',
};

const TYPE_TO_CODE: Readonly<Record<string, ErrorCode>> = {
  authentication_error: 'AUTH_FAILED',
  permission_error: 'FORBIDDEN',
  billing_error: 'INSUFFICIENT_CREDITS',
  request_too_large: 'CONTEXT_TOO_LONG',
  overloaded_error: 'OVERLOADED',
  api_error: 'SERVER_ERROR',
  timeout_error: 'TIMEOUT',
};

function classify(status: number, body: unknown, message: string): ErrorCode | undefined {
  const error = asRecord(asRecord(body)?.error);
  const type = typeof error?.type === 'string' ? error.type : '';
  if (/CORS requests are not allowed/i.test(message)) return 'FORBIDDEN';
  if (type === 'rate_limit_error') {
    const details = asRecord(error?.details);
    return details?.error_code === 'enforced_spend_limit_reached' ? 'INSUFFICIENT_CREDITS' : 'RATE_LIMITED';
  }
  if (type === 'invalid_request_error' && /credit balance|spend limit/i.test(message)) return 'INSUFFICIENT_CREDITS';
  // not_found_error depends on the request purpose, so the generic status mapping decides.
  void status;
  return TYPE_TO_CODE[type];
}

function headersFor(target: ProviderTarget): Record<string, string> {
  return buildHeaders(target, PROTOCOL_HEADERS);
}

function toModel(raw: unknown): DiscoveredModel | null {
  const m = asRecord(raw);
  if (!m || typeof m.id !== 'string') return null;
  const model: DiscoveredModel = { id: m.id, kind: 'chat' };
  if (typeof m.display_name === 'string') model.displayName = m.display_name;
  const context = finiteNumber(m.max_input_tokens);
  if (context) model.contextLength = context;
  const output = finiteNumber(m.max_tokens);
  if (output) model.maxOutputTokens = output;
  if (m.lifecycle === 'deprecated' || (typeof m.deprecated_at === 'string' && m.deprecated_at)) model.deprecated = true;
  return model;
}

async function listPages(target: ProviderTarget, ctx: RequestContext, maxPages: number, limit: number): Promise<ModelListResult> {
  const headers = headersFor(target);
  const models: DiscoveredModel[] = [];
  let afterId: string | undefined;
  let pages = 0;
  let hasMore = false;
  do {
    const query = new URLSearchParams({ limit: String(limit) });
    if (afterId) query.set('after_id', afterId);
    const { body } = await requestJson(
      target,
      ctx,
      {
        url: `${joinUrl(target.config.baseUrl, 'models')}?${query}`,
        method: 'GET',
        headers,
        purpose: 'models',
        timeoutMs: DISCOVERY_TIMEOUT_MS,
      },
      classify,
    );
    const page = asRecord(body);
    if (!page || !Array.isArray(page.data)) throw malformed(target, 'model list');
    for (const raw of page.data) {
      const model = toModel(raw);
      if (model) models.push(model);
    }
    pages += 1;
    hasMore = page.has_more === true && typeof page.last_id === 'string';
    afterId = hasMore ? (page.last_id as string) : undefined;
  } while (hasMore && pages < maxPages);
  return { models, pages, truncated: hasMore, authVerified: true };
}

export const anthropicAdapter: ProviderAdapter = {
  protocol: 'anthropic',

  listModels(target, ctx) {
    return listPages(target, ctx, MAX_PAGES, 1000);
  },

  async complete(target, modelId, request, ctx): Promise<CompletionResult> {
    const maxTokens = target.config.maxOutputTokens ?? request.maxOutputTokens ?? DEFAULT_REQUIRED_MAX_TOKENS;
    const { body: raw } = await requestJson(
      target,
      ctx,
      {
        url: joinUrl(target.config.baseUrl, 'messages'),
        method: 'POST',
        headers: headersFor(target),
        body: {
          model: modelId,
          max_tokens: maxTokens,
          system: request.messages.system,
          messages: [{ role: 'user', content: request.messages.user }],
        },
        purpose: 'completion',
      },
      classify,
    );
    const data = asRecord(raw);
    if (!data || !Array.isArray(data.content)) throw malformed(target, 'response');
    const providerName = target.config.name;
    const text = data.content
      .map((block) => asRecord(block))
      .filter((block): block is Record<string, unknown> => !!block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text as string)
      .join('');
    const stopReason = typeof data.stop_reason === 'string' ? data.stop_reason : undefined;

    if (stopReason === 'refusal') {
      throw new MetaPromptError('CONTENT_BLOCKED', 'Claude declined to process this text.', { providerName });
    }
    if (!text.trim()) {
      if (stopReason === 'model_context_window_exceeded') {
        throw new MetaPromptError('CONTEXT_TOO_LONG', 'The text does not fit in the model context.', { providerName });
      }
      throw new MetaPromptError(
        'EMPTY_RESPONSE',
        stopReason === 'max_tokens'
          ? 'Claude used its whole output budget (including thinking) before answering.'
          : 'Claude returned no text.',
        { providerName },
      );
    }
    const result: CompletionResult = {
      text,
      truncated: stopReason === 'max_tokens' || stopReason === 'model_context_window_exceeded',
    };
    if (stopReason) result.finishReason = stopReason;
    return result;
  },

  async testConnection(target, ctx): Promise<ConnectionTestResult> {
    const result = await listPages(target, ctx, 1, 1);
    return { authVerified: true, detail: `Key accepted${result.models[0] ? `; first model: ${result.models[0].id}` : ''}.` };
  },
};
