import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/app';
import { HttpError, type Repository } from '../src/services/repository';
import { Explanations } from '../src/services/explanations';
import { RestAlerts, restAlertPayload } from '../src/services/restAlerts';
import { userA, userB } from './fixtures';

const now = Date.parse('2026-12-08T12:00:00.000Z');
const alert = (overrides: Record<string, unknown> = {}) => ({
  endsAt: new Date(now + 90_000).toISOString(), title: 'Rest complete', body: 'Bench Press · next set', navigate: 'https://dialed.example/start-workout/abc',
  subscription: { endpoint: 'https://web.push.apple.com/QH1x', expirationTime: null, keys: { p256dh: 'BPublicKey', auth: 'secret' } }, ...overrides,
});

describe('rest alerts', () => {
  let send: ReturnType<typeof vi.fn>;
  let alerts: RestAlerts;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    vi.useFakeTimers({ now });
    send = vi.fn(async () => undefined);
    alerts = new RestAlerts('public-key', send);
    app = createApp({ authenticate: async token => {
      if (token === 'alice') return { userId: userA, repo: {} as Repository };
      if (token === 'bob') return { userId: userB, repo: {} as Repository };
      throw new HttpError(401, 'Please sign in again.');
    }, explanations: new Explanations(), restAlerts: alerts });
  });
  afterEach(() => vi.useRealTimers());
  const auth = { Authorization: 'Bearer alice' };

  it('requires sign-in and exposes only the public key', async () => {
    expect((await request(app).get('/api/rest-alerts/config')).status).toBe(401);
    const res = await request(app).get('/api/rest-alerts/config').set(auth);
    expect(res.body).toEqual({ publicKey: 'public-key' });
  });

  it('sends one declarative push when the rest ends', async () => {
    const id = randomUUID();
    expect((await request(app).put(`/api/rest-alerts/${id}`).set(auth).send(alert())).status).toBe(204);
    await vi.advanceTimersByTimeAsync(89_000);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).toHaveBeenCalledOnce();
    const payload = JSON.parse(send.mock.calls[0][1]);
    expect(payload).toEqual({ web_push: 8030, notification: expect.objectContaining({ title: 'Rest complete', navigate: alert().navigate, tag: 'rest-timer' }) });
    expect(alerts.pending(userA)).toBeNull();
  });

  it('rescheduling replaces the earlier alert and cancelling only affects the same timer', async () => {
    const id = randomUUID();
    await request(app).put(`/api/rest-alerts/${id}`).set(auth).send(alert());
    await request(app).put(`/api/rest-alerts/${id}`).set(auth).send(alert({ endsAt: new Date(now + 120_000).toISOString() }));
    await request(app).delete(`/api/rest-alerts/${randomUUID()}`).set(auth);
    await request(app).delete(`/api/rest-alerts/${id}`).set('Authorization', 'Bearer bob');
    await vi.advanceTimersByTimeAsync(100_000);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(send).toHaveBeenCalledOnce();

    await request(app).put(`/api/rest-alerts/${id}`).set(auth).send(alert({ endsAt: new Date(Date.now() + 60_000).toISOString() }));
    expect((await request(app).delete(`/api/rest-alerts/${id}`).set(auth)).status).toBe(204);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(send).toHaveBeenCalledOnce();
  });

  it('rejects unknown push services, long rests and unconfigured servers', async () => {
    const id = randomUUID();
    const bad = await request(app).put(`/api/rest-alerts/${id}`).set(auth).send(alert({ subscription: { ...alert().subscription, endpoint: 'https://attacker.example/hook' } }));
    expect(bad.status).toBe(400);
    expect((await request(app).put(`/api/rest-alerts/${id}`).set(auth).send(alert({ endsAt: new Date(now + 16 * 60_000).toISOString() }))).status).toBe(400);
    const off = createApp({ authenticate: async () => ({ userId: userA, repo: {} as Repository }), explanations: new Explanations(), restAlerts: new RestAlerts(null, null) });
    expect((await request(off).get('/api/rest-alerts/config').set(auth)).body).toEqual({ publicKey: null });
    expect((await request(off).put(`/api/rest-alerts/${id}`).set(auth).send(alert())).status).toBe(503);
  });

  it('payload stays within the declarative push format', () => {
    expect(JSON.parse(restAlertPayload(alert() as never))).toMatchObject({ web_push: 8030, notification: { silent: false } });
  });
});
