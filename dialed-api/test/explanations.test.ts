import { describe, expect, it, vi } from 'vitest';
import { recommend } from '@dialed/shared';
import { configuredExplanations, DEFAULT_GROQ_MODEL, Explanations, groqGenerator } from '../src/services/explanations';
import { userA, userB, workout } from './fixtures';

describe('AI explanations are optional and isolated from numeric decisions', () => {
  const exercise = workout().exercises[0];
  const decision = recommend(exercise, []);
  it('works without credentials and falls back on errors, refusals or invalid model output', async () => {
    const fallback = (reason: string) => ({ explanation: decision.reason, source: 'rules', reason });
    expect(await new Explanations().explain(userA, exercise, decision)).toEqual(fallback('not_configured'));
    expect(await new Explanations(async () => { throw new Error('timeout'); }).explain(userA, exercise, decision)).toEqual(fallback('failed'));
    for (const generate of [
      async () => ({ refusal: 'no' }), async () => ({ explanation: 'Try 999 kilograms.' }),
      async () => ({ explanation: '<script>bad</script>' }), async () => ({ explanation: '' }),
    ]) {
      expect(await new Explanations(generate).explain(userA, exercise, decision)).toEqual(fallback('invalid_output'));
    }
  });
  it('caches by account, evidence and settings while sending no account or exercise identifiers', async () => {
    const generate = vi.fn(async () => ({ explanation: 'Log a session to establish your baseline.' }));
    const service = new Explanations(generate);
    expect((await service.explain(userA, exercise, decision)).source).toBe('ai');
    await service.explain(userA, exercise, decision);
    expect(generate).toHaveBeenCalledOnce();
    await service.explain(userB, exercise, decision);
    expect(generate).toHaveBeenCalledTimes(2);
    const changed = structuredClone(exercise); changed.prescription.repMax = 15;
    await service.explain(userA, changed, decision);
    expect(generate).toHaveBeenCalledTimes(3);
    const sent = generate.mock.calls[0] as unknown as [string];
    expect(sent[0]).not.toContain(userA); expect(sent[0]).not.toContain(exercise.id);
    expect(sent[0]).not.toContain(exercise.snapshot.name); expect(sent[0]).not.toContain(exercise.exerciseId);
    expect(JSON.parse(sent[0])).toMatchObject({ equipment: 'barbell', action: 'baseline' });
  });
  it('caps generation per account and resets its window without blocking rules', async () => {
    let now = 0; const generate = vi.fn(async () => ({ explanation: 'Keep building consistent reps.' }));
    const service = new Explanations(generate, () => now);
    for (let i = 0; i < 10; i++) await service.explain(userA, exercise, { ...decision, proposedKg: i });
    expect(await service.explain(userA, exercise, { ...decision, proposedKg: 11 })).toMatchObject({ source: 'rules', reason: 'rate_limited' });
    expect(generate).toHaveBeenCalledTimes(10);
    expect((await service.explain(userB, exercise, { ...decision, proposedKg: 11 })).source).toBe('ai');
    now = 60_001;
    expect((await service.explain(userA, exercise, { ...decision, proposedKg: 11 })).source).toBe('ai');
    expect(generate).toHaveBeenCalledTimes(12);
  });
});

describe('Groq provider', () => {
  const exercise = workout().exercises[0];
  const decision = recommend(exercise, []);
  const fakeClient = (choice: unknown) => {
    const create = vi.fn(async (_body: Record<string, unknown>) => ({ choices: [choice] }));
    return { create, client: { chat: { completions: { create } } } as unknown as Parameters<typeof groqGenerator>[0] };
  };
  it('requests strict JSON-schema output with low reasoning effort and parses the answer', async () => {
    const { create, client } = fakeClient({ finish_reason: 'stop', message: { content: '{"explanation":"Repeat the weight to build consistency."}' } });
    const result = await new Explanations(groqGenerator(client, DEFAULT_GROQ_MODEL)).explain(userA, exercise, decision);
    expect(result).toEqual({ explanation: 'Repeat the weight to build consistency.', source: 'ai' });
    const body = create.mock.calls[0][0] as { response_format: { json_schema: object }; messages: unknown };
    expect(body).toMatchObject({ model: 'openai/gpt-oss-20b', reasoning_effort: 'low', include_reasoning: false });
    expect(body.response_format.json_schema).toMatchObject({ name: 'explanation', strict: true });
    expect(JSON.stringify(body.messages)).not.toContain(userA);
  });
  it('falls back to the rule explanation when the response is cut off', async () => {
    const { client } = fakeClient({ finish_reason: 'length', message: { content: '{"expl' } });
    expect((await new Explanations(groqGenerator(client, DEFAULT_GROQ_MODEL)).explain(userA, exercise, decision)).source).toBe('rules');
  });
  it('is chosen when GROQ_API_KEY is set and is off without any key', async () => {
    expect((await configuredExplanations({}).explain(userA, exercise, decision)).source).toBe('rules');
    expect(configuredExplanations({ GROQ_API_KEY: 'gsk_test' })).toBeInstanceOf(Explanations);
  });
});
