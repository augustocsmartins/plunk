/**
 * The only client of the AI provider (plan decision D7: WaveSpeed AI, not OpenRouter; phishing detection keeps its own
 * OpenRouter client). WaveSpeed's text API speaks the OpenAI chat format. Without `WAVESPEED_API_KEY` the AI is off:
 * `GET /config` reports `features.ai.enabled=false` and every endpoint answers 503 without calling out.
 *
 * Only what the user typed in the AI panel (prompt, caption, business answers) or the bytes of an image they picked in
 * the composer reach the provider: never emails, names, workspace data or ids.
 */

export interface AiConfig {
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  model: string;
  visionModel: string;
}

export const DEFAULT_WAVESPEED_LLM_BASE_URL = 'https://llm.wavespeed.ai/v1';
/** WaveSpeed lists this Claude as a vision model; both defaults are overridable and must be confirmed with a real key. */
export const DEFAULT_WAVESPEED_LLM_MODEL = 'anthropic/claude-haiku-5.5';
export const AI_REQUEST_TIMEOUT_MS = 60_000;

export function loadAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig {
  const apiKey = (env.WAVESPEED_API_KEY ?? '').trim();
  const model = (env.WAVESPEED_LLM_MODEL ?? '').trim() || DEFAULT_WAVESPEED_LLM_MODEL;
  return {
    enabled: apiKey !== '',
    apiKey,
    baseUrl: ((env.WAVESPEED_LLM_BASE_URL ?? '').trim() || DEFAULT_WAVESPEED_LLM_BASE_URL).replace(/\/+$/, ''),
    model,
    visionModel: (env.WAVESPEED_LLM_VISION_MODEL ?? '').trim() || model,
  };
}

export const isAiEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => loadAiConfig(env).enabled;

/** The provider failed, timed out, answered with an error or sent nothing usable (the controllers answer 502). */
export class AiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'AiError';
  }
}

/**
 * Models that reject a `temperature` ("`temperature` is deprecated for this model": Anthropic's Claude 5 family);
 * TryPost `config('trypost.ai.models_without_temperature')`. The provider prefix (`anthropic/`) is ignored.
 */
const MODELS_WITHOUT_TEMPERATURE = [/^claude-[a-z]+-5([-.]\d{1,2})?(-\d{8})?$/];

export function modelAcceptsTemperature(model: string): boolean {
  if (model === '') return true;
  const name = model.slice(model.lastIndexOf('/') + 1);
  return !MODELS_WITHOUT_TEMPERATURE.some(pattern => pattern.test(name));
}

export type ChatContent = string | Array<{type: 'text'; text: string} | {type: 'image_url'; image_url: {url: string}}>;
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: ChatContent;
}

/**
 * The vision message in the OpenAI chat format (a content array with an `image_url` part carrying a data URL). WaveSpeed's
 * documentation does not show the image format: this is the one place to change once it is validated with a real key.
 */
export function visionMessage(prompt: string, image: {mimeType: string; data: Buffer}): ChatMessage {
  return {
    role: 'user',
    content: [
      {type: 'text', text: prompt},
      {type: 'image_url', image_url: {url: `data:${image.mimeType};base64,${image.data.toString('base64')}`}},
    ],
  };
}

export interface ChatRequest {
  /** The agent's instructions (system message). */
  instructions: string;
  /** What the user typed, in a message of its own so it is never mixed into the instructions. */
  prompt: string;
  /** An image the model must read; switches to the vision model. */
  image?: {mimeType: string; data: Buffer};
  temperature: number;
}

/** One completion. Never retried: a retry would double what a request costs. Throws {@link AiError}. */
export async function chat(request: ChatRequest, config: AiConfig = loadAiConfig()): Promise<string> {
  if (!config.enabled) throw new AiError('AI is not configured');
  const model = request.image ? config.visionModel : config.model;
  const messages: ChatMessage[] = [
    {role: 'system', content: request.instructions},
    request.image ? visionMessage(request.prompt, request.image) : {role: 'user', content: request.prompt},
  ];
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json'},
      body: JSON.stringify({model, messages, ...(modelAcceptsTemperature(model) ? {temperature: request.temperature} : {})}),
      signal: AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new AiError(`AI request failed: ${(error as Error).name}`);
  }
  if (!response.ok) throw new AiError(`AI provider answered ${response.status}`, response.status);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new AiError('AI provider sent an unreadable answer', response.status);
  }
  return textOf(payload);
}

/** The text of the first choice (a string, or the text parts of an array); empty when there is none. */
function textOf(payload: unknown): string {
  const content = (payload as {choices?: Array<{message?: {content?: unknown}}>} | null)?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => (part && typeof part === 'object' && typeof (part as {text?: unknown}).text === 'string' ? (part as {text: string}).text : '')).join('');
  }
  return '';
}

/** Parses a JSON object out of a model answer, tolerating a Markdown fence or text around it. Null when there is none. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A locale the prompts name ("Brazilian Portuguese (pt-BR)"); anything that is not a locale falls back to English. */
export function resolveLocale(value: unknown): string {
  if (typeof value !== 'string') return 'en';
  const first = value.split(',')[0]?.split(';')[0]?.trim() ?? '';
  try {
    return first === '' || first === '*' ? 'en' : (Intl.getCanonicalLocales(first)[0] ?? 'en');
  } catch {
    return 'en';
  }
}

export function promptLanguage(locale: string): string {
  let name: string | undefined;
  try {
    name = new Intl.DisplayNames(['en'], {type: 'language'}).of(locale);
  } catch {
    name = undefined;
  }
  return `${name && name !== locale ? name : 'English'} (${name && name !== locale ? locale : 'en'})`;
}
