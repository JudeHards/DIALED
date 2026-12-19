import { createHash } from 'node:crypto';
import OpenAI from 'openai';
import { z } from 'zod';
import type { Recommendation, SessionExercise } from '@dialed/shared';
const outputSchema = z.object({ explanation: z.string().min(1).max(500).refine(s => !/\d|https?:|<|>/.test(s)) }).strict();
type Generate = (facts: string) => Promise<unknown>;
/** Why the rule-based text was returned instead of an AI one, so the app can say so rather than silently reset. */
export type FallbackReason = 'not_configured' | 'rate_limited' | 'invalid_output' | 'failed';
export class Explanations {
  private cache = new Map<string, { explanation: string; expires: number }>();
  private windows = new Map<string, { count: number; expires: number }>();
  constructor(private generate?: Generate, private now = () => Date.now()) {}
  async explain(userId: string, exercise: SessionExercise, decision: Recommendation) {
    const fallback = (reason: FallbackReason) => ({ explanation: decision.reason, source: 'rules' as const, reason });
    if (!this.generate) {
      console.info(JSON.stringify({ event: 'ai_explanation', fallback: true, reason: 'not_configured' }));
      return fallback('not_configured');
    }
    // Do not include names, notes, IDs or account details in the model input.
    const facts = JSON.stringify({ equipment: exercise.snapshot.equipment, prescription: exercise.prescription, action: decision.action,
      reason: decision.reason, previousKg: decision.previousKg, proposedKg: decision.proposedKg,
      performances: decision.evidence.map(e => ({ sets: e.sets })) });
    const key = createHash('sha256').update(userId + facts).digest('hex');
    const now = this.now();
    for (const [k, v] of this.cache) if (v.expires <= now) this.cache.delete(k);
    for (const [k, v] of this.windows) if (v.expires <= now) this.windows.delete(k);
    const cached = this.cache.get(key);
    if (cached) return { explanation: cached.explanation, source: 'ai' as const };
    const window = this.windows.get(userId) ?? { count: 0, expires: now + 60_000 };
    if (window.count >= 10) {
      console.info(JSON.stringify({ event: 'ai_explanation', fallback: true, reason: 'rate_limited' }));
      return fallback('rate_limited');
    }
    window.count++; this.windows.set(userId, window);
    let raw: unknown;
    try {
      raw = await this.generate(facts);
    } catch (error) {
      // Log the error type and message only; the model input is never logged.
      const detail = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : 'unknown';
      console.warn(JSON.stringify({ event: 'ai_explanation', latencyMs: this.now() - now, fallback: true, reason: 'failed', detail }));
      return fallback('failed');
    }
    try {
      const output = outputSchema.parse(raw);
      if (this.cache.size >= 2000) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { ...output, expires: now + 3600_000 });
      console.info(JSON.stringify({ event: 'ai_explanation', latencyMs: this.now() - now, fallback: false }));
      return { ...output, source: 'ai' as const };
    } catch {
      console.warn(JSON.stringify({ event: 'ai_explanation', latencyMs: this.now() - now, fallback: true, reason: 'invalid_output' }));
      return fallback('invalid_output');
    }
  }
}
const INSTRUCTIONS = 'Explain the supplied deterministic training decision in one or two plain sentences. Do not change the decision or invent evidence. Use no numbers, URLs, medical advice, or new recommendations. Missing effort ratings are unknown. Explain only these supplied facts.';
const JSON_SCHEMA = { type: 'object', properties: { explanation: { type: 'string' } }, required: ['explanation'], additionalProperties: false } as const;
export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';

type ChatClient = Pick<OpenAI, 'chat'>;
/** Groq serves an OpenAI-compatible Chat Completions API with strict JSON-schema outputs on GPT-OSS models. */
export function groqGenerator(client: ChatClient, model: string): Generate {
  return async facts => {
    const completion = await client.chat.completions.create({
      model, max_completion_tokens: 1024, temperature: 0.3,
      // GPT-OSS reasons before answering; low effort keeps latency down for a one-sentence answer.
      // `reasoning_effort` and `include_reasoning` are Groq parameters the OpenAI SDK types do not cover.
      ...({ reasoning_effort: 'low', include_reasoning: false } as object),
      messages: [{ role: 'system', content: INSTRUCTIONS }, { role: 'user', content: facts }],
      response_format: { type: 'json_schema', json_schema: { name: 'explanation', strict: true, schema: JSON_SCHEMA } },
    });
    const choice = completion.choices[0];
    if (!choice || choice.finish_reason !== 'stop' || !choice.message.content) throw new Error('Incomplete response');
    return JSON.parse(choice.message.content);
  };
}

function openAIGenerator(client: OpenAI, model: string): Generate {
  return async facts => {
    const response = await client.responses.create({ model, store: false, max_output_tokens: 250, instructions: INSTRUCTIONS,
      input: facts, text: { format: { type: 'json_schema', name: 'explanation', strict: true, schema: JSON_SCHEMA } },
    });
    if (response.status !== 'completed') throw new Error('Incomplete response');
    return JSON.parse(response.output_text);
  };
}

/** Groq is preferred when GROQ_API_KEY is set; OpenAI remains a fallback provider. Keys stay server-side. */
export function configuredExplanations(env: NodeJS.ProcessEnv = process.env) {
  if (env.GROQ_API_KEY) {
    const client = new OpenAI({ apiKey: env.GROQ_API_KEY, baseURL: GROQ_BASE_URL, timeout: 8000, maxRetries: 0 });
    return new Explanations(groqGenerator(client, env.GROQ_MODEL || DEFAULT_GROQ_MODEL));
  }
  if (env.OPENAI_API_KEY && env.OPENAI_MODEL) {
    return new Explanations(openAIGenerator(new OpenAI({ apiKey: env.OPENAI_API_KEY, timeout: 8000, maxRetries: 0 }), env.OPENAI_MODEL));
  }
  console.warn(JSON.stringify({ event: 'ai_explanation_disabled', detail: 'Set GROQ_API_KEY (or OPENAI_API_KEY and OPENAI_MODEL) to turn on AI explanations.' }));
  return new Explanations();
}
