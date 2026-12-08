import webpush from 'web-push';
import { z } from 'zod';
import { HttpError } from './repository';

// iOS cannot schedule a local notification from a web app (there is no
// Notification Triggers API), and a suspended PWA runs no JavaScript. The only
// way to alert a lifter whose phone is locked is a server-sent Web Push at the
// moment rest ends. Rests are minutes long and one per account, so an
// in-memory timer is enough for this single-instance deployment.
export const maxRestMs = 15 * 60 * 1000;

// Only send to the browser vendors' push services. Without this allow-list,
// a client could make the server POST to any HTTPS URL it chose.
const pushHosts = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const pushEndpoint = z.string().url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && pushHosts.some(host => host.test(url.hostname));
}, 'Unsupported push service');
export const restAlertSchema = z.object({
  endsAt: z.string().datetime(),
  title: z.string().trim().min(1).max(80),
  body: z.string().max(160).default(''),
  navigate: z.string().url().max(500),
  subscription: z.object({
    endpoint: pushEndpoint,
    expirationTime: z.number().nullable().optional(),
    keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
  }),
}).strict();
export type RestAlert = z.infer<typeof restAlertSchema>;
export type PushSubscriptionJson = RestAlert['subscription'];
type Send = (subscription: PushSubscriptionJson, payload: string) => Promise<unknown>;

// One payload that works both ways: Safari 18.4+ shows Declarative Web Push
// messages (web_push: 8030) without running a service worker; everywhere
// else our service worker reads the same `notification` object and shows it.
export function restAlertPayload(alert: RestAlert) {
  return JSON.stringify({ web_push: 8030, notification: { title: alert.title, body: alert.body, navigate: alert.navigate, tag: 'rest-timer', silent: false } });
}

export class RestAlerts {
  private timers = new Map<string, { id: string; timeout: ReturnType<typeof setTimeout> }>();
  constructor(readonly publicKey: string | null, private send: Send | null, private now = () => Date.now()) {}
  get enabled() { return Boolean(this.publicKey && this.send); }
  schedule(userId: string, id: string, alert: RestAlert) {
    if (!this.enabled || !this.send) throw new HttpError(503, 'Rest alerts are not configured on this server.');
    const delay = Date.parse(alert.endsAt) - this.now();
    if (delay < -5000 || delay > maxRestMs) throw new HttpError(400, 'Rest must end within the next 15 minutes.');
    this.cancel(userId);
    const send = this.send;
    const timeout = setTimeout(() => {
      if (this.timers.get(userId)?.timeout === timeout) this.timers.delete(userId);
      send(alert.subscription, restAlertPayload(alert)).catch((error: { statusCode?: number }) => {
        // 404/410 mean the user revoked permission or removed the app.
        if (error?.statusCode !== 404 && error?.statusCode !== 410) console.error(JSON.stringify({ event: 'rest_alert_failed', status: error?.statusCode ?? null }));
      });
    }, Math.max(0, delay));
    timeout.unref?.();
    this.timers.set(userId, { id, timeout });
  }
  // Without an id, any pending alert for the user is cancelled.
  cancel(userId: string, id?: string) {
    const timer = this.timers.get(userId);
    if (!timer || (id && timer.id !== id)) return;
    clearTimeout(timer.timeout);
    this.timers.delete(userId);
  }
  pending(userId: string) { return this.timers.get(userId)?.id ?? null; }
}

export function configuredRestAlerts() {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = process.env;
  if (!publicKey || !privateKey || !subject) return new RestAlerts(null, null);
  webpush.setVapidDetails(subject, publicKey, privateKey);
  // A short TTL: an alert that arrives after the next set started is noise.
  // The topic lets the push service replace an undelivered earlier alert.
  return new RestAlerts(publicKey, (subscription, payload) => webpush.sendNotification(subscription, payload, { TTL: 120, urgency: 'high', topic: 'rest-timer' }));
}
