import { createGoogle } from '@ai-sdk/google';
import type { ModelPrice } from './provider.ts';
import { AiSdkProvider } from './sdk-provider.ts';

/** Central defaults, verified against the installed provider's model table. */
export const GEMINI_MODELS = {
  write: 'gemini-4-hydrogen',
  fast: 'gemini-3.5-flash-lite',
  embed: 'gemini-embedding-2'
} as const;

/** Standard paid tier, from Google's price list on 2026-12-16. A model that is not listed is recorded as cost unknown. */
export const GEMINI_PRICING: Record<string, ModelPrice> = {
  'gemini-4-hydrogen': { inputPerM: 1.50, outputPerM: 7.50, cachedInputPerM: 0.075 },
  // The price from 2027-01-01, when its introductory half price ends.
  'gemini-3.8-flash': { inputPerM: 1.50, outputPerM: 7.50, cachedInputPerM: 0.15 },
  'gemini-3.5-flash-lite': { inputPerM: 0.30, outputPerM: 2.50, cachedInputPerM: 0.03 }
};
export const EMBED_PER_M = 0.20;

export function geminiCost(model: string, inTok: number, outTok: number): number | undefined {
  const p = GEMINI_PRICING[model];
  return p ? (inTok / 1e6) * p.inputPerM + (outTok / 1e6) * p.outputPerM : undefined;
}

export class GeminiProvider extends AiSdkProvider {
  constructor(apiKey: string, models: { write?: string; fast?: string; embed?: string } = {}) {
    const ids = { ...GEMINI_MODELS, ...models };
    const google = createGoogle({ apiKey });
    super({
      id: 'gemini', name: 'Google Gemini', fastModel: ids.fast, writeModel: ids.write,
      limits: {
        fast: { maxInputTokens: 900_000, maxOutputTokens: 16_384 },
        write: { maxInputTokens: 900_000, maxOutputTokens: 32_768 }
      },
      model: (id) => google(id), checkKeyPresent: () => Boolean(apiKey),
      embeddingModel: google.embedding(ids.embed), embeddingDims: 768,
      embeddingOptions: (kind) => ({ google: {
        outputDimensionality: 768,
        taskType: kind === 'query' ? 'RETRIEVAL_QUERY' : kind === 'clustering' ? 'CLUSTERING' : 'RETRIEVAL_DOCUMENT'
      } }),
      vectorProfile: {
        provider: 'gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta',
        model: ids.embed, dimensions: 768, taskConfig: 'query|document|clustering', inputVersion: 1
      },
      searchTools: () => ({ google_search: google.tools.googleSearch({}) }),
      pricing: { models: GEMINI_PRICING, embedPerM: EMBED_PER_M }
    });
  }
}
