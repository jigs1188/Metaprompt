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
import { DISCOVERY_TIMEOUT_MS, asRecord, buildHeaders, finiteNumber, joinUrl, malformed, requestJson } from '../http.ts';

/**
 * Google Gemini (generateContent). The key travels in the `x-goog-api-key`
 * header, never in the URL. No sampling or safety parameters are sent; Gemini
 * 2.5 and later default safety filters to off and thinking counts toward any
 * output limit, so the provider defaults are the most compatible choice.
 */

const MAX_PAGES = 20;
const BLOCKED_FINISH = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
  'LANGUAGE',
]);

function modelPath(id: string): string {
  const path = /^(models|tunedModels)\//.test(id) ? id : `models/${id}`;
  return path.split('/').map(encodeURIComponent).join('/');
}

function toModel(raw: unknown): DiscoveredModel | null {
  const m = asRecord(raw);
  if (!m || typeof m.name !== 'string') return null;
  const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : null;
  const model: DiscoveredModel = {
    id: m.name.replace(/^models\//, ''),
    kind: methods ? (methods.includes('generateContent') ? 'chat' : 'non-chat') : 'unknown',
  };
  if (typeof m.displayName === 'string') model.displayName = m.displayName;
  if (typeof m.description === 'string') model.description = m.description.slice(0, 200);
  const context = finiteNumber(m.inputTokenLimit);
  if (context) model.contextLength = context;
  const output = finiteNumber(m.outputTokenLimit);
  if (output) model.maxOutputTokens = output;
  return model;
}

async function listPages(target: ProviderTarget, ctx: RequestContext, maxPages: number): Promise<ModelListResult> {
  const headers = buildHeaders(target);
  const models: DiscoveredModel[] = [];
  let pageToken: string | undefined;
  let pages = 0;
  do {
    const query = new URLSearchParams({ pageSize: '100' });
    if (pageToken) query.set('pageToken', pageToken);
    const { body } = await requestJson(target, ctx, {
      url: `${joinUrl(target.config.baseUrl, 'models')}?${query}`,
      method: 'GET',
      headers,
      purpose: 'models',
      timeoutMs: DISCOVERY_TIMEOUT_MS,
    });
    const page = asRecord(body);
    if (!page || (page.models !== undefined && !Array.isArray(page.models))) throw malformed(target, 'model list');
    for (const raw of (page.models as unknown[] | undefined) ?? []) {
      const model = toModel(raw);
      if (model) models.push(model);
    }
    pages += 1;
    pageToken = typeof page.nextPageToken === 'string' && page.nextPageToken ? page.nextPageToken : undefined;
  } while (pageToken && pages < maxPages);
  return { models, pages, truncated: Boolean(pageToken), authVerified: true };
}

export const geminiAdapter: ProviderAdapter = {
  protocol: 'gemini',

  listModels(target, ctx) {
    return listPages(target, ctx, MAX_PAGES);
  },

  async complete(target, modelId, request: CompletionRequest, ctx): Promise<CompletionResult> {
    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: request.messages.system }] },
      contents: [{ role: 'user', parts: [{ text: request.messages.user }] }],
    };
    if (target.config.maxOutputTokens) {
      body.generationConfig = { maxOutputTokens: target.config.maxOutputTokens };
    }
    const { body: raw } = await requestJson(target, ctx, {
      url: joinUrl(target.config.baseUrl, `${modelPath(modelId)}:generateContent`),
      method: 'POST',
      headers: buildHeaders(target),
      body,
      purpose: 'completion',
    });
    const response = asRecord(raw);
    if (!response) throw malformed(target, 'response');
    const providerName = target.config.name;

    const candidates = Array.isArray(response.candidates) ? response.candidates : [];
    const candidate = asRecord(candidates[0]);
    if (!candidate) {
      const feedback = asRecord(response.promptFeedback);
      if (feedback && typeof feedback.blockReason === 'string') {
        throw new MetaPromptError('CONTENT_BLOCKED', `Gemini blocked the prompt (${feedback.blockReason}).`, { providerName });
      }
      throw new MetaPromptError('EMPTY_RESPONSE', 'Gemini returned no candidates.', { providerName });
    }
    const content = asRecord(candidate.content);
    const parts = content && Array.isArray(content.parts) ? content.parts : [];
    const text = parts
      .map((part) => asRecord(part))
      .filter((part): part is Record<string, unknown> => !!part && typeof part.text === 'string' && part.thought !== true)
      .map((part) => part.text as string)
      .join('');
    const finishReason = typeof candidate.finishReason === 'string' ? candidate.finishReason : undefined;
    if (!text.trim() && finishReason && BLOCKED_FINISH.has(finishReason)) {
      throw new MetaPromptError('CONTENT_BLOCKED', `Gemini stopped the response (${finishReason}).`, { providerName });
    }
    if (!text.trim()) {
      throw new MetaPromptError(
        'EMPTY_RESPONSE',
        finishReason === 'MAX_TOKENS' ? 'Gemini used its whole output budget before answering.' : 'Gemini returned no text.',
        { providerName },
      );
    }
    const result: CompletionResult = { text, truncated: finishReason === 'MAX_TOKENS' };
    if (finishReason) result.finishReason = finishReason;
    return result;
  },

  async testConnection(target, ctx): Promise<ConnectionTestResult> {
    const result = await listPages(target, ctx, 1);
    return {
      authVerified: true,
      detail: `Key accepted. ${result.models.length} model${result.models.length === 1 ? '' : 's'} on the first page.`,
    };
  },
};
