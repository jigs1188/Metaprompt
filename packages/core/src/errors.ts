export type ErrorCode =
  | 'EMPTY_INPUT'
  | 'INPUT_TOO_LARGE'
  | 'NO_PROVIDER'
  | 'NO_MODEL'
  | 'MISSING_API_KEY'
  | 'INVALID_CONFIG'
  | 'UNSAFE_URL'
  | 'PERMISSION_REQUIRED'
  | 'CONSENT_REQUIRED'
  | 'AUTH_FAILED'
  | 'FORBIDDEN'
  | 'MODEL_NOT_FOUND'
  | 'RATE_LIMITED'
  | 'INSUFFICIENT_CREDITS'
  | 'CONTENT_BLOCKED'
  | 'BAD_REQUEST'
  | 'CONTEXT_TOO_LONG'
  | 'SERVER_ERROR'
  | 'OVERLOADED'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'CANCELLED'
  | 'MALFORMED_RESPONSE'
  | 'EMPTY_RESPONSE'
  | 'DISCOVERY_UNSUPPORTED'
  | 'UNKNOWN';

/** Plain, structured-clone-safe form used across extension messaging. */
export interface ErrorPayload {
  code: ErrorCode;
  message: string;
  status?: number;
  retryable: boolean;
  retryAfterMs?: number;
  providerName?: string;
}

const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'RATE_LIMITED',
  'SERVER_ERROR',
  'OVERLOADED',
  'TIMEOUT',
  'NETWORK',
  'EMPTY_RESPONSE',
  'MALFORMED_RESPONSE',
]);

export class MetaPromptError extends Error {
  readonly code: ErrorCode;
  readonly status: number | undefined;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;
  providerName: string | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    options: { status?: number; retryAfterMs?: number; providerName?: string; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'MetaPromptError';
    this.code = code;
    this.status = options.status;
    this.retryable = RETRYABLE.has(code);
    this.retryAfterMs = options.retryAfterMs;
    this.providerName = options.providerName;
  }

  toPayload(): ErrorPayload {
    const payload: ErrorPayload = { code: this.code, message: this.message, retryable: this.retryable };
    if (this.status !== undefined) payload.status = this.status;
    if (this.retryAfterMs !== undefined) payload.retryAfterMs = this.retryAfterMs;
    if (this.providerName !== undefined) payload.providerName = this.providerName;
    return payload;
  }
}

export function isMetaPromptError(value: unknown): value is MetaPromptError {
  return value instanceof MetaPromptError;
}

/** Converts anything thrown into a safe payload. Never leaks secrets. */
export function toErrorPayload(error: unknown, secrets: readonly string[] = []): ErrorPayload {
  if (error instanceof MetaPromptError) {
    const payload = error.toPayload();
    payload.message = redactSecrets(payload.message, secrets);
    return payload;
  }
  const message = error instanceof Error ? error.message : String(error);
  return { code: 'UNKNOWN', message: redactSecrets(message, secrets).slice(0, 300), retryable: false };
}

const KEY_PATTERNS: readonly RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /sk-ant-[0-9A-Za-z_-]{10,}/g,
  /sk-or-[0-9A-Za-z_-]{10,}/g,
  /sk-[0-9A-Za-z_-]{16,}/g,
  /nvapi-[0-9A-Za-z_-]{10,}/g,
  /Bearer\s+[0-9A-Za-z._~+/=-]{8,}/gi,
];

/** Removes anything that looks like an API key, plus the exact secrets given. */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join('[redacted]');
  }
  for (const pattern of KEY_PATTERNS) out = out.replace(pattern, '[redacted]');
  return out;
}

export interface ErrorDescription {
  title: string;
  hint: string;
}

/** User-facing wording for each error. `providerName` is optional context. */
export function describeError(payload: Pick<ErrorPayload, 'code' | 'providerName' | 'retryAfterMs'>): ErrorDescription {
  const p = payload.providerName ?? 'The provider';
  switch (payload.code) {
    case 'EMPTY_INPUT':
      return { title: 'Nothing to improve yet', hint: 'Type or select some text first.' };
    case 'INPUT_TOO_LARGE':
      return { title: 'That text is too long', hint: 'Shorten it or select a smaller part, then try again.' };
    case 'NO_PROVIDER':
      return { title: 'No AI provider is set up', hint: 'Add a provider in Settings, or use the local engine.' };
    case 'NO_MODEL':
      return { title: 'Choose a model first', hint: `Pick a model for ${p} in Settings.` };
    case 'MISSING_API_KEY':
      return { title: 'API key missing', hint: `Add your ${p} API key in Settings.` };
    case 'INVALID_CONFIG':
    case 'UNSAFE_URL':
      return { title: 'Provider settings need attention', hint: 'Open Settings and check the provider details.' };
    case 'PERMISSION_REQUIRED':
      return { title: 'MetaPrompt needs access', hint: 'Open Settings and allow access, then try again.' };
    case 'CONSENT_REQUIRED':
      return { title: 'Confirm where your text goes', hint: 'Allow MetaPrompt to send text to your provider.' };
    case 'AUTH_FAILED':
      return { title: 'API key rejected', hint: `${p} did not accept the key. Check it in Settings.` };
    case 'FORBIDDEN':
      return { title: 'Access denied', hint: `${p} refused this request for your key or region.` };
    case 'MODEL_NOT_FOUND':
      return { title: 'Model unavailable', hint: `This model is not available on ${p}. Pick another in Settings.` };
    case 'RATE_LIMITED': {
      const wait = payload.retryAfterMs ? ` Try again in about ${Math.ceil(payload.retryAfterMs / 1000)}s.` : ' Wait a moment and retry.';
      return { title: 'Rate limit reached', hint: `${p} is limiting requests.${wait}` };
    }
    case 'INSUFFICIENT_CREDITS':
      return { title: 'Out of credits', hint: `Your ${p} account has no credits or hit a spend limit.` };
    case 'CONTENT_BLOCKED':
      return { title: 'Blocked by the provider', hint: `${p} declined to process this text.` };
    case 'CONTEXT_TOO_LONG':
      return { title: 'Too long for this model', hint: 'Shorten the text or pick a model with a larger context.' };
    case 'BAD_REQUEST':
      return { title: 'Request rejected', hint: `${p} rejected the request. The model may not support it.` };
    case 'SERVER_ERROR':
    case 'OVERLOADED':
      return { title: 'Provider is having trouble', hint: `${p} is unavailable right now. Retry in a moment.` };
    case 'TIMEOUT':
      return { title: 'The request timed out', hint: `${p} took too long to answer. Retry or pick a faster model.` };
    case 'NETWORK':
      return { title: 'Could not reach the provider', hint: 'Check your connection and the provider address.' };
    case 'CANCELLED':
      return { title: 'Cancelled', hint: 'Nothing was changed.' };
    case 'MALFORMED_RESPONSE':
      return { title: 'Unexpected response', hint: `${p} sent a response MetaPrompt could not read.` };
    case 'EMPTY_RESPONSE':
      return { title: 'Empty response', hint: `${p} returned no text. Retry or pick another model.` };
    case 'DISCOVERY_UNSUPPORTED':
      return { title: 'Model list unavailable', hint: 'This endpoint does not list models. Enter a model ID manually.' };
    default:
      return { title: 'Something went wrong', hint: 'Nothing was changed. Try again.' };
  }
}
