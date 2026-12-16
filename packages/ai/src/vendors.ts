import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { AiSdkProvider } from './sdk-provider.ts';
import type { GenerateOptions, GenerateResult, ProviderCheck, StreamEvent } from './provider.ts';

export const OPENAI_MODELS = { write: 'gpt-6.2-sol', fast: 'gpt-6.1-terra', embed: 'text-embedding-3-small' } as const;
export const ANTHROPIC_MODELS = { write: 'claude-sonnet-5-5', fast: 'claude-haiku-5-5' } as const;
/** `previous` is used when only it is installed, so a changed default never breaks a Mac that has not pulled the new one. */
export const OLLAMA_MODELS = { write: 'qwen3.5:9b', previous: 'qwen3:8b', embed: 'nomic-embed-text' } as const;
const normalEndpoint = (input: string): string => input.trim().replace(/\/+$/, '');

export interface OpenAiOptions { write?: string; fast?: string; embed?: string; baseURL?: string }

export class OpenAiProvider extends AiSdkProvider {
  constructor(apiKey: string, models: OpenAiOptions = {}) {
    const ids = { write: models.write ?? OPENAI_MODELS.write, fast: models.fast ?? OPENAI_MODELS.fast,
      embed: models.embed ?? OPENAI_MODELS.embed };
    const openai = createOpenAI({ apiKey, ...(models.baseURL ? { baseURL: normalEndpoint(models.baseURL) } : {}) });
    super({
      id: 'openai', name: 'OpenAI', fastModel: ids.fast, writeModel: ids.write,
      limits: { fast: { maxInputTokens: 350_000, maxOutputTokens: 32_000 }, write: { maxInputTokens: 350_000, maxOutputTokens: 64_000 } },
      model: (id) => openai.responses(id), checkKeyPresent: () => Boolean(apiKey),
      providerOptions: { openai: { store: false } },
      embeddingModel: openai.embedding(ids.embed), embeddingDims: 768,
      embeddingOptions: () => ({ openai: { dimensions: 768 } }),
      vectorProfile: { provider: 'openai', endpoint: 'https://api.openai.com/v1', model: ids.embed, dimensions: 768, taskConfig: 'dimensions=768', inputVersion: 1 },
      searchTools: () => ({ web_search: openai.tools.webSearch({ searchContextSize: 'high' }) })
    });
  }
}

export class AnthropicProvider extends AiSdkProvider {
  constructor(apiKey: string, models: { write?: string; fast?: string } = {}) {
    const ids = { ...ANTHROPIC_MODELS, ...models }; const anthropic = createAnthropic({ apiKey });
    super({
      id: 'anthropic', name: 'Anthropic Claude', fastModel: ids.fast, writeModel: ids.write,
      limits: { fast: { maxInputTokens: 180_000, maxOutputTokens: 16_000 }, write: { maxInputTokens: 900_000, maxOutputTokens: 64_000 } },
      model: (id) => anthropic(id), checkKeyPresent: () => Boolean(apiKey),
      // Sonnet 5.5's safety classifiers can decline news about, say, an attack
      // or an outbreak; the API then answers with the model it recommends instead.
      // Haiku has no such fallback, and other models are the user's own choice.
      providerOptions: (id) => id === ANTHROPIC_MODELS.write ? { anthropic: { fallbacks: 'default' } } : undefined,
      searchTools: () => ({ web_search: anthropic.tools.webSearch_20260318({ maxUses: 5, responseInclusion: 'full' }) })
    });
  }
}

export interface CompatibleOptions {
  endpoint: string; apiKey: string; writeModel: string; fastModel?: string; embedModel?: string;
  contextTokens?: number; supportsSchema?: boolean;
}

export class CompatibleProvider extends AiSdkProvider {
  constructor(opts: CompatibleOptions) {
    const endpoint = normalEndpoint(opts.endpoint);
    const compatible = createOpenAICompatible({ name: 'personal-newsroom-compatible', baseURL: endpoint, apiKey: opts.apiKey,
      includeUsage: true, supportsStructuredOutputs: opts.supportsSchema ?? false });
    const embedModel = opts.embedModel?.trim();
    super({
      id: 'openai-compatible', name: 'OpenAI Compatible', fastModel: opts.fastModel?.trim() || opts.writeModel, writeModel: opts.writeModel,
      limits: { fast: { maxInputTokens: opts.contextTokens ?? 8_000, maxOutputTokens: 4_096 }, write: { maxInputTokens: opts.contextTokens ?? 8_000, maxOutputTokens: 4_096 } },
      model: (id) => compatible.chatModel(id), checkKeyPresent: () => Boolean(endpoint && opts.writeModel),
      ...(embedModel ? {
        embeddingModel: compatible.embeddingModel(embedModel), embeddingDims: 768,
        embeddingOptions: () => ({ 'personal-newsroom-compatible': { dimensions: 768 } }),
        vectorProfile: { provider: 'openai-compatible' as const, endpoint, model: embedModel, dimensions: 768, taskConfig: 'dimensions=768', inputVersion: 1 }
      } : {}),
      capabilities: { structured: opts.supportsSchema ? 'schema' : 'json' }
    });
  }
}

export interface OllamaOptions { host?: string; writeModel?: string; fastModel?: string; embedModel?: string; contextTokens?: number }

/** The models Ollama has downloaded, or null when it does not answer. */
async function installedModels(host: string): Promise<Set<string> | null> {
  try {
    const response = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return null;
    const json = await response.json() as { models?: { name?: string }[] };
    return new Set((json.models ?? []).map((m) => String(m.name ?? '')));
  } catch { return null; }
}
const isInstalled = (have: Set<string>, id: string): boolean => have.has(id) || have.has(`${id}:latest`);
const usableModel = (have: Set<string>, id: string): string =>
  id === OLLAMA_MODELS.write && !isInstalled(have, id) && isInstalled(have, OLLAMA_MODELS.previous) ? OLLAMA_MODELS.previous : id;

export class OllamaProvider extends AiSdkProvider {
  readonly #host: string;

  constructor(opts: OllamaOptions = {}) {
    const host = normalEndpoint(opts.host ?? 'http://127.0.0.1:11434');
    const writeModel = opts.writeModel ?? OLLAMA_MODELS.write; const fastModel = opts.fastModel ?? writeModel;
    const embedModel = opts.embedModel ?? OLLAMA_MODELS.embed;
    const compatible = createOpenAICompatible({ name: 'ollama', baseURL: `${host}/v1`, apiKey: 'ollama', includeUsage: true, supportsStructuredOutputs: false });
    const healthCheck = async (): Promise<ProviderCheck> => {
      const have = await installedModels(host);
      if (!have) return { ok: false, problem: 'unreachable' };
      const embedding = isInstalled(have, embedModel);
      const generation = [writeModel, fastModel].every((id) => isInstalled(have, usableModel(have, id)));
      return generation ? { ok: true, generation: true, embedding }
        : { ok: false, problem: 'model_missing', generation: false, embedding };
    };
    super({
      id: 'ollama', name: 'Ollama (本地)', fastModel, writeModel,
      limits: { fast: { maxInputTokens: opts.contextTokens ?? 8_000, maxOutputTokens: 4_096 }, write: { maxInputTokens: opts.contextTokens ?? 8_000, maxOutputTokens: 4_096 } },
      model: (id) => compatible.chatModel(id), checkKeyPresent: () => true, healthCheck,
      embeddingModel: compatible.embeddingModel(embedModel), embeddingDims: 768,
      embeddingOptions: () => ({ ollama: { dimensions: 768 } }),
      vectorProfile: { provider: 'ollama', endpoint: `${host}/v1`, model: embedModel, dimensions: 768, taskConfig: 'dimensions=768', inputVersion: 1 },
      capabilities: { structured: 'json' }
    });
    this.#host = host;
  }

  async #model(id = this.writeModel): Promise<string> {
    if (id !== OLLAMA_MODELS.write) return id;
    const have = await installedModels(this.#host);
    return have ? usableModel(have, id) : id;
  }

  override async generate<T>(prompt: string, opts: GenerateOptions & { model?: string }): Promise<GenerateResult<T>> {
    return super.generate<T>(prompt, { ...opts, model: await this.#model(opts.model) });
  }

  override async *stream<T>(prompt: string, opts: GenerateOptions & { model?: string }): AsyncIterable<StreamEvent<T>> {
    yield* super.stream<T>(prompt, { ...opts, model: await this.#model(opts.model) });
  }
}
