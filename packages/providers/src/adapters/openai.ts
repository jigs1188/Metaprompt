import {
  MetaPromptError,
  type CompletionRequest,
  type CompletionResult,
  type ConnectionTestResult,
  type DiscoveredModel,
  type ModelListResult,
  type ProviderAdapter,
  type ProviderTarget,
  type RequestContext,
} from '@metaprompt/core';
import {
  DEFAULT_TIMEOUT_MS,
  DISCOVERY_TIMEOUT_MS,
  asRecord,
  buildHeaders,
  finiteNumber,
  joinUrl,
  malformed,
  mapHttpError,
  requestJson,
  secretsOf,
} from '../http.ts';
import { presetFor } from '../presets.ts';

/**
 * OpenAI-compatible chat completions: OpenRouter, NVIDIA NIM, and any custom
 * endpoint (vLLM, Ollama, LM Studio, self-hosted NIM, gateways). Only the
 * widely implemented subset is used: GET /models and POST /chat/completions
 * with system + user messages. Optional parameters are sent only when the
 * provider configuration says they are supported.
 */

const MAX_PAGES = 20;
const POLL_INTERVAL_MS = 1_000;

/** Model families that cannot answer chat requests. A hint only, never a filter of record. */
const NON_CHAT_HINT =
  /(embed|rerank|retriever|whisper|\btts\b|speech|transcri|moderation|dall-?e|image-?gen|stable-diffusion|sdxl|flux|\bclip\b|parakeet|riva|nemoretriever|guard)/i;

function toModel(raw: unknown, reportsPricing: boolean): DiscoveredModel | null {
  const m = asRecord(raw);
  if (!m) return null;
  const id = typeof m.id === 'string' ? m.id : typeof m.name === 'string' ? m.name : null;
  if (!id) return null;

  const architecture = asRecord(m.architecture);
  const outputs = architecture && Array.isArray(architecture.output_modalities) ? architecture.output_modalities : null;
  const model: DiscoveredModel = {
    id,
    kind: outputs ? (outputs.includes('text') ? 'chat' : 'non-chat') : NON_CHAT_HINT.test(id) ? 'non-chat' : 'unknown',
  };
  if (typeof m.name === 'string' && m.name !== id) model.displayName = m.name;
  if (typeof m.description === 'string') model.description = m.description.slice(0, 200);

  const topProvider = asRecord(m.top_provider);
  const context =
    finiteNumber(m.context_length) ??
    finiteNumber(m.context_window) ??
    finiteNumber(m.max_model_len) ??
    finiteNumber(topProvider?.context_length);
  if (context) model.contextLength = context;
  const maxOut = finiteNumber(topProvider?.max_completion_tokens);
  if (maxOut) model.maxOutputTokens = maxOut;

  if (reportsPricing) {
    const pricing = asRecord(m.pricing);
    const prompt = pricing ? Number(pricing.prompt) : NaN;
    const completion = pricing ? Number(pricing.completion) : NaN;
    // Routers use "-1" pricing; only an explicit zero means free.
    model.isFree = id.endsWith(':free') || (prompt === 0 && completion === 0);
  }
  if (typeof m.expiration_date === 'string' && m.expiration_date) model.deprecated = true;
  return model;
}

function sameOriginNext(target: ProviderTarget, next: unknown): string | undefined {
  if (typeof next !== 'string' || !next) return undefined;
  try {
    const base = new URL(target.config.baseUrl);
    const url = new URL(next, base);
    return url.origin === base.origin ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

async function listPages(target: ProviderTarget, ctx: RequestContext, maxPages: number): Promise<ModelListResult> {
  const preset = presetFor(target.config.presetId);
  const headers = buildHeaders(target);
  const models: DiscoveredModel[] = [];
  const firstUrl = joinUrl(target.config.baseUrl, 'models');
  let url: string | undefined = firstUrl;
  let pages = 0;

  while (url && pages < maxPages) {
    const { body } = await requestJson(target, ctx, {
      url,
      method: 'GET',
      headers,
      purpose: 'models',
      timeoutMs: DISCOVERY_TIMEOUT_MS,
    });
    const page = asRecord(body);
    const items = Array.isArray(body) ? body : Array.isArray(page?.data) ? page.data : Array.isArray(page?.models) ? page.models : null;
    if (!items) throw malformed(target, 'model list');
    for (const raw of items) {
      const model = toModel(raw, preset.reportsPricing);
      if (model) models.push(model);
    }
    pages += 1;

    url = undefined;
    if (page?.has_more === true && typeof page.last_id === 'string') {
      url = `${firstUrl}?after=${encodeURIComponent(page.last_id)}`;
    } else {
      const links = asRecord(page?.links);
      url = sameOriginNext(target, links?.next);
    }
  }
  return {
    models,
    pages,
    truncated: Boolean(url),
    authVerified: preset.publicModelList || target.config.presetId === 'custom' ? null : true,
  };
}

/**
 * Only sent when the user set an explicit limit for a provider whose parameter
 * name is known. Otherwise the provider default applies, which avoids starving
 * reasoning models whose thinking counts toward the limit.
 */
function maxTokensField(target: ProviderTarget): Record<string, number> {
  const param = target.config.maxTokensParam;
  const value = target.config.maxOutputTokens ?? null;
  if (param === 'none' || !value) return {};
  return { [param]: value };
}

function extractContent(message: Record<string, unknown> | null): string {
  if (!message) return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        const p = asRecord(part);
        return p && (p.type === 'text' || p.type === undefined) && typeof p.text === 'string' ? p.text : '';
      })
      .join('');
  }
  return '';
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new MetaPromptError('CANCELLED', 'The request was cancelled.'));
      },
      { once: true },
    );
  });

/** NVIDIA cloud functions answer 202 + NVCF-REQID while a request is still running. */
async function pollPending(
  target: ProviderTarget,
  ctx: RequestContext,
  requestId: string,
  headers: Record<string, string>,
): Promise<unknown> {
  const deadline = Date.now() + (ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS, ctx.signal);
    const response = await requestJson(target, ctx, {
      url: joinUrl(target.config.baseUrl, `status/${encodeURIComponent(requestId)}`),
      method: 'GET',
      headers,
      purpose: 'completion',
      timeoutMs: Math.max(1_000, deadline - Date.now()),
    });
    if (response.status !== 202) return response.body;
  }
  throw new MetaPromptError('TIMEOUT', 'The provider was still processing the request.', {
    providerName: target.config.name,
  });
}

export const openAiAdapter: ProviderAdapter = {
  protocol: 'openai',

  listModels(target, ctx) {
    return listPages(target, ctx, MAX_PAGES);
  },

  async complete(target, modelId, request, ctx): Promise<CompletionResult> {
    const preset = presetFor(target.config.presetId);
    const headers = buildHeaders(target);
    const body: Record<string, unknown> = {
      model: modelId,
      messages: [
        { role: 'system', content: request.messages.system },
        { role: 'user', content: request.messages.user },
      ],
      ...maxTokensField(target),
    };
    if (preset.sendStreamFalse) body.stream = false;

    const response = await requestJson(target, ctx, {
      url: joinUrl(target.config.baseUrl, 'chat/completions'),
      method: 'POST',
      headers,
      body,
      purpose: 'completion',
    });
    let raw = response.body;
    const requestId = response.headers.get('nvcf-reqid');
    if (response.status === 202 && requestId) raw = await pollPending(target, ctx, requestId, headers);

    const providerName = target.config.name;
    const data = asRecord(raw);
    if (!data) throw malformed(target, 'response');
    const embeddedError = asRecord(data.error);
    if (embeddedError) {
      const status = typeof embeddedError.code === 'number' ? embeddedError.code : 500;
      throw mapHttpError(status, data, null, { purpose: 'completion', providerName, secrets: secretsOf(target) });
    }
    const choices = Array.isArray(data.choices) ? data.choices : null;
    const choice = asRecord(choices?.[0]);
    if (!choice) throw malformed(target, 'response');
    const message = asRecord(choice.message);
    const text = extractContent(message);
    const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : undefined;

    if (!text.trim()) {
      if (message && typeof message.refusal === 'string' && message.refusal) {
        throw new MetaPromptError('CONTENT_BLOCKED', message.refusal.slice(0, 300), { providerName });
      }
      if (finishReason === 'content_filter') {
        throw new MetaPromptError('CONTENT_BLOCKED', 'The provider filtered the response.', { providerName });
      }
      if (finishReason === 'error') {
        throw new MetaPromptError('SERVER_ERROR', 'The provider reported an error while generating.', { providerName });
      }
      throw new MetaPromptError(
        'EMPTY_RESPONSE',
        finishReason === 'length'
          ? 'The model used its whole output budget (often on reasoning) before answering.'
          : 'The model returned no text.',
        { providerName },
      );
    }
    const result: CompletionResult = { text, truncated: finishReason === 'length' };
    if (finishReason) result.finishReason = finishReason;
    return result;
  },

  async testConnection(target, ctx): Promise<ConnectionTestResult> {
    const preset = presetFor(target.config.presetId);
    if (preset.keyCheckPath) {
      const { body } = await requestJson(target, ctx, {
        url: joinUrl(target.config.baseUrl, preset.keyCheckPath),
        method: 'GET',
        headers: buildHeaders(target),
        purpose: 'key',
        timeoutMs: DISCOVERY_TIMEOUT_MS,
      });
      const data = asRecord(asRecord(body)?.data);
      if (!data) throw malformed(target, 'key information');
      const info: Record<string, string | number | boolean | null> = {};
      for (const field of ['label', 'is_free_tier', 'limit', 'limit_remaining', 'usage'] as const) {
        const value = data[field];
        if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
          info[field] = value as string | number | boolean | null;
        }
      }
      return { authVerified: true, detail: 'Key accepted. No model was run.', info };
    }
    try {
      const result = await listPages(target, ctx, 1);
      return {
        authVerified: result.authVerified,
        detail:
          result.authVerified === true
            ? 'Key accepted.'
            : `Endpoint reachable (${result.models.length} models listed). Test a model to confirm the key works.`,
      };
    } catch (error) {
      if (error instanceof MetaPromptError && error.code === 'DISCOVERY_UNSUPPORTED') {
        return { authVerified: null, detail: 'Endpoint reachable but it does not list models. Test a model to confirm the key.' };
      }
      throw error;
    }
  },
};
