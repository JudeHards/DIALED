import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { maxLaps, type Lap } from '@dialed/shared';
import { HttpError, type Repository, type StravaConnection, type StravaImportRun, type StravaLaps } from './repository';

// Apple Watch runs reach Dialed through Strava: the Watch records the run, Strava
// receives it (Strava's Watch app or its Apple Health connection), and Dialed
// pulls it from the Strava API whenever the app syncs. Pulling rather than
// receiving webhooks keeps every database write under the signed-in user's own
// token: the API never holds a Supabase service-role key.
export const STRAVA_SITE = 'https://www.strava.com';
const STRAVA_API = `${STRAVA_SITE}/api/v3`;
const SCOPE = 'read,activity:read_all';
const stateTtlMs = 10 * 60 * 1000;
const handoffTtlMs = 10 * 60 * 1000;
const syncIntervalMs = 2 * 60 * 1000;
const forwardOverlapMs = 7 * 24 * 60 * 60 * 1000;
const pageSize = 200;
const maxForwardPages = 5;
const maxBackfillPages = 3;
// Activity details (heart rate fallback and laps) a single sync may fetch.
const detailBudget = 10;
const runSports = new Set(['Run', 'TrailRun', 'VirtualRun']);

type SyncWork = { details: number; laps: StravaLaps[] };
export type StravaConfig = { clientId: string; clientSecret: string; redirectUri: string };
type Fetch = typeof fetch;
type StravaRepository = Pick<Repository, 'stravaConnection' | 'linkStrava' | 'updateStravaTokens' | 'markStravaReconnect' | 'importStravaRuns'
  | 'stravaRunsMissingLaps' | 'storeStravaLaps' | 'disconnectStrava'>;
export type StravaStatus = {
  configured: boolean; connected: boolean; athleteName: string | null; lastSyncedAt: string | null;
  historyComplete: boolean; needsReconnect: boolean; imported: number; error: string | null;
};

const tokenSchema = z.object({
  access_token: z.string().min(1).max(2000), refresh_token: z.string().min(1).max(2000), expires_at: z.number().int().positive(),
  athlete: z.object({ id: z.number().int().positive(), firstname: z.string().nullish(), lastname: z.string().nullish() }).passthrough().optional(),
}).passthrough();
const activitySchema = z.object({
  id: z.number().int().positive(), name: z.string().nullish(), sport_type: z.string().nullish(), type: z.string().nullish(),
  start_date: z.string(), distance: z.number().nullish(), moving_time: z.number().nullish(), elapsed_time: z.number().nullish(),
  total_elevation_gain: z.number().nullish(), trainer: z.boolean().nullish(), workout_type: z.number().nullish(),
  has_heartrate: z.boolean().nullish(), average_heartrate: z.number().nullish(), max_heartrate: z.number().nullish(),
  map: z.object({ summary_polyline: z.string().nullish() }).passthrough().nullish(),
  // Only an activity's detail lists its laps.
  laps: z.array(z.unknown()).nullish(),
}).passthrough();
type Activity = z.infer<typeof activitySchema>;
const lapSchema = z.object({
  lap_index: z.number().nullish(), distance: z.number().nullish(), moving_time: z.number().nullish(), elapsed_time: z.number().nullish(),
  average_heartrate: z.number().nullish(), max_heartrate: z.number().nullish(),
}).passthrough();

export class StravaError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const base64url = (value: Buffer | string) => Buffer.from(value).toString('base64url');
const epochSeconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const heartRate = (value: number | null | undefined) => {
  if (value == null || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return rounded >= 20 && rounded <= 260 ? rounded : null;
};

// Maps a Strava activity to Dialed's run fields, or null when it isn't a usable
// run. Values outside Dialed's ranges become null rather than failing a batch.
export function toImportRun(activity: Activity): StravaImportRun | null {
  const sport = activity.sport_type ?? activity.type ?? '';
  if (!runSports.has(sport)) return null;
  const started = Date.parse(activity.start_date);
  const movingTimeS = Math.round(activity.moving_time || activity.elapsed_time || 0);
  const distanceM = Math.round(Math.max(0, activity.distance ?? 0) * 10) / 10;
  if (!Number.isFinite(started) || movingTimeS < 1 || movingTimeS > 604_800 || distanceM > 1_000_000) return null;
  const elapsed = Math.round(activity.elapsed_time ?? 0);
  const elevation = activity.total_elevation_gain;
  const polyline = activity.map?.summary_polyline;
  return {
    stravaActivityId: String(activity.id),
    name: (activity.name ?? '').trim().slice(0, 120).trim() || 'Run',
    startedAt: new Date(started).toISOString(),
    distanceM, movingTimeS,
    elapsedTimeS: elapsed >= 1 && elapsed <= 604_800 ? elapsed : null,
    elevationGainM: elevation != null && Number.isFinite(elevation) && elevation >= 0 && elevation <= 20_000 ? Math.round(elevation * 10) / 10 : null,
    avgHeartRate: heartRate(activity.average_heartrate), maxHeartRate: heartRate(activity.max_heartrate),
    indoor: Boolean(activity.trainer) || sport === 'VirtualRun',
    routePolyline: polyline && polyline.length <= 100_000 ? polyline : null,
    // Strava run workout types: 1 race, 2 long run. Only an initial suggestion.
    runType: activity.workout_type === 1 ? 'race' : activity.workout_type === 2 ? 'long' : null,
  };
}

const wholeSeconds = (value: number | null | undefined) => value != null && Number.isFinite(value) ? Math.min(604_800, Math.max(0, Math.round(value))) : 0;

// Maps a detailed activity's laps, in order, to Dialed's lap fields. Laps that
// aren't readable are dropped; an activity without laps gives [].
export function toLaps(activity: Activity): Lap[] {
  const laps = (activity.laps ?? []).map(item => lapSchema.safeParse(item)).filter(result => result.success).map(result => result.data!);
  return laps
    .map((lap, position) => ({ lap, order: lap.lap_index != null && Number.isFinite(lap.lap_index) ? lap.lap_index : position }))
    .sort((a, b) => a.order - b.order)
    .slice(0, maxLaps)
    .map(({ lap }) => ({
      distanceM: Math.min(1_000_000, Math.round(Math.max(0, lap.distance ?? 0) * 10) / 10),
      movingTimeS: wholeSeconds(lap.moving_time), elapsedTimeS: wholeSeconds(lap.elapsed_time ?? lap.moving_time),
      avgHeartRate: heartRate(lap.average_heartrate), maxHeartRate: heartRate(lap.max_heartrate),
    }));
}

export class Strava {
  // OAuth results waiting for the app to claim them. The callback may open in a
  // browser without the user's Dialed session (iOS often opens Safari), so it
  // cannot write to the database itself. Single instance, as for rest alerts.
  private handoffs = new Map<string, { link: Parameters<StravaRepository['linkStrava']>[0]; expires: number }>();
  private lastSync = new Map<string, number>();
  private inflight = new Map<string, Promise<StravaStatus>>();
  constructor(private config: StravaConfig | null, private fetchImpl: Fetch = fetch, private now = () => Date.now()) {}

  get configured() { return this.config !== null; }

  private requireConfig() {
    if (!this.config) throw new HttpError(503, 'Strava is not set up on this server yet.');
    return this.config;
  }

  private sign(payload: string) { return createHmac('sha256', this.requireConfig().clientSecret).update(payload).digest('base64url'); }

  // The state binds the OAuth round trip to one account for ten minutes.
  authorizeUrl(userId: string) {
    const config = this.requireConfig();
    const payload = base64url(`${userId}.${this.now() + stateTtlMs}.${randomBytes(12).toString('base64url')}`);
    const url = new URL(`${STRAVA_SITE}/oauth/authorize`);
    url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code',
      approval_prompt: 'auto', scope: SCOPE, state: `${payload}.${this.sign(payload)}` }).toString();
    return url.toString();
  }

  verifyState(state: string): string | null {
    if (!this.config) return null;
    const [payload, signature, extra] = state.split('.');
    if (!payload || !signature || extra !== undefined) return null;
    const expected = Buffer.from(this.sign(payload)); const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    const [userId, expires] = Buffer.from(payload, 'base64url').toString().split('.');
    if (!z.string().uuid().safeParse(userId).success || !(Number(expires) > this.now())) return null;
    return userId;
  }

  private async post(path: string, body: Record<string, string>) {
    const response = await this.fetchImpl(`${STRAVA_SITE}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString(), signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new StravaError(response.status, `Strava responded ${response.status}`);
    return response.json();
  }

  private async get(path: string, accessToken: string, query: Record<string, string | number> = {}) {
    const url = new URL(`${STRAVA_API}${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    const response = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new StravaError(response.status, `Strava responded ${response.status}`);
    return response.json();
  }

  // Handles Strava's redirect. Returns a message for the page shown to the user.
  async callback(query: Record<string, unknown>): Promise<{ ok: boolean; message: string }> {
    if (!this.config) return { ok: false, message: 'Strava is not set up on this server yet.' };
    const userId = typeof query.state === 'string' ? this.verifyState(query.state) : null;
    if (!userId) return { ok: false, message: 'This connection link expired or is invalid. Return to Dialed and tap Connect with Strava again.' };
    if (query.error) return { ok: false, message: 'Strava access was not granted, so no runs were imported.' };
    const granted = typeof query.scope === 'string' ? query.scope.split(',') : [];
    if (!granted.includes('activity:read_all')) return { ok: false, message: 'Dialed needs permission to view your activities, including private ones. Connect again and keep that box ticked.' };
    if (typeof query.code !== 'string' || !query.code) return { ok: false, message: 'Strava did not return an authorisation code. Please try again.' };
    try {
      const token = tokenSchema.parse(await this.post('/oauth/token', { client_id: this.config.clientId, client_secret: this.config.clientSecret, code: query.code, grant_type: 'authorization_code' }));
      if (!token.athlete) throw new Error('Missing athlete');
      const name = [token.athlete.firstname, token.athlete.lastname].filter(Boolean).join(' ').trim() || null;
      this.purge();
      if (this.handoffs.size >= 1000) this.handoffs.delete(this.handoffs.keys().next().value!);
      this.handoffs.set(userId, { expires: this.now() + handoffTtlMs, link: { athleteId: String(token.athlete.id), athleteName: name, accessToken: token.access_token,
        refreshToken: token.refresh_token, expiresAt: new Date(token.expires_at * 1000).toISOString(), scope: granted.join(',') } });
      return { ok: true, message: 'Strava is connected. Return to Dialed to finish importing your runs.' };
    } catch {
      console.info(JSON.stringify({ event: 'strava_oauth_failure' }));
      return { ok: false, message: 'Strava could not complete the connection. Return to Dialed and try again.' };
    }
  }

  private purge() {
    const now = this.now();
    for (const [key, value] of this.handoffs) if (value.expires <= now) this.handoffs.delete(key);
  }

  // Claims a completed OAuth handoff for the signed-in account, then imports runs.
  async finish(userId: string, repo: StravaRepository): Promise<StravaStatus & { linked: boolean }> {
    this.purge();
    const pending = this.handoffs.get(userId);
    if (!pending) return { ...await this.status(repo), linked: false };
    await repo.linkStrava(pending.link);
    this.handoffs.delete(userId);
    this.lastSync.delete(userId);
    return { ...await this.sync(userId, repo, { force: true }), linked: true };
  }

  private describe(connection: StravaConnection | null, extra: Partial<StravaStatus> = {}): StravaStatus {
    return { configured: this.configured, connected: Boolean(connection), athleteName: connection?.athleteName ?? null, lastSyncedAt: connection?.lastSyncedAt ?? null,
      historyComplete: Boolean(connection) && connection!.backfillBefore === null, needsReconnect: connection?.needsReconnect ?? false, imported: 0, error: null, ...extra };
  }

  async status(repo: StravaRepository) { return this.describe(await repo.stravaConnection()); }

  // A usable access token, refreshing it (and storing the rotated refresh token)
  // shortly before it expires. Null means the athlete revoked access.
  private async accessToken(connection: StravaConnection, repo: StravaRepository) {
    if (Date.parse(connection.expiresAt) - this.now() > 60_000) return connection.accessToken;
    const config = this.requireConfig();
    try {
      const token = tokenSchema.parse(await this.post('/oauth/token', { client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'refresh_token', refresh_token: connection.refreshToken }));
      await repo.updateStravaTokens({ accessToken: token.access_token, refreshToken: token.refresh_token, expiresAt: new Date(token.expires_at * 1000).toISOString() });
      return token.access_token;
    } catch (error) {
      if (error instanceof StravaError && (error.status === 400 || error.status === 401)) { await repo.markStravaReconnect(); return null; }
      throw error;
    }
  }

  // `work.details` caps the activity details a single sync may fetch; laps read
  // from those details wait in `work.laps` until their runs are imported.
  private async page(accessToken: string, query: Record<string, number>, work: SyncWork) {
    const activities = z.array(z.unknown()).parse(await this.get('/athlete/activities', accessToken, { per_page: pageSize, ...query }));
    const parsed = activities.map(item => activitySchema.safeParse(item)).filter(result => result.success).map(result => result.data!);
    const runs: StravaImportRun[] = [];
    for (const activity of parsed) {
      const run = toImportRun(activity);
      if (!run) continue;
      // Summaries normally carry heart rate; fetch the detail only when they don't.
      if (activity.has_heartrate && run.avgHeartRate === null && work.details > 0) {
        work.details -= 1;
        try {
          const detailed = activitySchema.parse(await this.get(`/activities/${activity.id}`, accessToken));
          const detail = toImportRun(detailed);
          if (detail) { run.avgHeartRate = detail.avgHeartRate; run.maxHeartRate = detail.maxHeartRate; }
          work.laps.push({ stravaActivityId: run.stravaActivityId, laps: toLaps(detailed) });
        } catch { /* Keep the run without heart rate rather than skip it. */ }
      }
      runs.push(run);
    }
    const starts = parsed.map(activity => Date.parse(activity.start_date)).filter(Number.isFinite);
    return { runs, full: activities.length >= pageSize, oldest: starts.length ? Math.min(...starts) : null };
  }

  // Fetches laps for imported runs that don't have them yet, newest first, with
  // whatever detail budget is left, and stores them with any laps already read.
  // A rate limit or outage here only postpones laps to a later sync.
  private async fetchLaps(accessToken: string, repo: StravaRepository, work: SyncWork) {
    if (work.details > 0) {
      const have = new Set(work.laps.map(item => item.stravaActivityId));
      const missing = (await repo.stravaRunsMissingLaps(work.details + have.size)).filter(id => !have.has(id)).slice(0, work.details);
      for (const id of missing) {
        work.details -= 1;
        try {
          work.laps.push({ stravaActivityId: id, laps: toLaps(activitySchema.parse(await this.get(`/activities/${id}`, accessToken))) });
        } catch (error) {
          if (error instanceof StravaError && error.status === 401) throw error;
          // Gone or unreadable on Strava: store no laps so it isn't fetched again.
          if (error instanceof StravaError && error.status === 404 || error instanceof z.ZodError) { work.laps.push({ stravaActivityId: id, laps: [] }); continue; }
          break;
        }
      }
    }
    return work.laps.length ? repo.storeStravaLaps(work.laps) : 0;
  }

  // Imports new runs, then works backwards through older history a few pages at a
  // time, then fills in laps. Bounded to about eighteen Strava requests (eight
  // list pages and ten activity details), well inside its rate limits.
  sync(userId: string, repo: StravaRepository, { force = false } = {}): Promise<StravaStatus> {
    const running = this.inflight.get(userId);
    if (running) return running;
    const promise = this.runSync(userId, repo, force).finally(() => this.inflight.delete(userId));
    this.inflight.set(userId, promise);
    return promise;
  }

  private async runSync(userId: string, repo: StravaRepository, force: boolean): Promise<StravaStatus> {
    const connection = await repo.stravaConnection();
    if (!connection || !this.config || connection.needsReconnect) return this.describe(connection);
    if (!force && this.now() - (this.lastSync.get(userId) ?? 0) < syncIntervalMs) return this.describe(connection);
    this.lastSync.set(userId, this.now());
    let imported = 0; const work: SyncWork = { details: detailBudget, laps: [] };
    try {
      const token = await this.accessToken(connection, repo);
      if (!token) return this.describe(connection, { needsReconnect: true });
      let backfillBefore = connection.backfillBefore;
      const newest = (runs: StravaImportRun[]) => runs.length ? new Date(Math.max(...runs.map(run => Date.parse(run.startedAt)))).toISOString() : null;

      // Re-list the last week too: late uploads, renames and deletions show up there.
      const forwardAfter = new Date(Date.parse(connection.newestStart ?? connection.connectedAt) - forwardOverlapMs).toISOString();
      const forward: StravaImportRun[] = []; let complete = false;
      for (let page = 1; page <= maxForwardPages; page += 1) {
        const result = await this.page(token, { after: epochSeconds(forwardAfter), page }, work);
        forward.push(...result.runs);
        if (!result.full) { complete = true; break; }
      }
      imported += await repo.importStravaRuns({ runs: forward, forwardAfter: complete ? forwardAfter : null, newestStart: newest(forward), backfillBefore });

      for (let page = 0; page < maxBackfillPages && backfillBefore; page += 1) {
        const result = await this.page(token, { before: epochSeconds(backfillBefore) }, work);
        backfillBefore = result.full && result.oldest !== null ? new Date(result.oldest).toISOString() : null;
        imported += await repo.importStravaRuns({ runs: result.runs, newestStart: newest(result.runs), backfillBefore });
      }
      // Not counted in `imported`: the app reports that as runs updated.
      await this.fetchLaps(token, repo, work);
      return this.describe(await repo.stravaConnection(), { imported });
    } catch (error) {
      if (error instanceof StravaError && error.status === 401) {
        await repo.markStravaReconnect();
        return this.describe(connection, { needsReconnect: true, imported });
      }
      if (error instanceof HttpError) throw error;
      console.info(JSON.stringify({ event: 'strava_sync_failure', status: error instanceof StravaError ? error.status : 'network' }));
      const message = error instanceof StravaError && error.status === 429
        ? 'Strava’s rate limit was reached. Runs will import on a later sync.'
        : 'Strava couldn’t be reached. Runs will import on the next sync.';
      return this.describe(await repo.stravaConnection().catch(() => connection), { imported, error: message });
    }
  }

  // Revokes Dialed's access on Strava (best effort), then removes the tokens and
  // every imported run, as Strava's API agreement requires.
  async disconnect(userId: string, repo: StravaRepository) {
    const connection = await repo.stravaConnection();
    if (connection && this.config) {
      try {
        const token = await this.accessToken(connection, repo);
        if (token) await this.post('/oauth/deauthorize', { access_token: token });
      } catch { /* The user can also revoke access in Strava's settings. */ }
    }
    this.handoffs.delete(userId); this.lastSync.delete(userId);
    return repo.disconnectStrava();
  }
}

export function configuredStrava(env: NodeJS.ProcessEnv = process.env) {
  if (!env.STRAVA_CLIENT_ID || !env.STRAVA_CLIENT_SECRET) return new Strava(null);
  return new Strava({ clientId: env.STRAVA_CLIENT_ID, clientSecret: env.STRAVA_CLIENT_SECRET, redirectUri: env.STRAVA_REDIRECT_URI || 'http://localhost:3000/api/strava/callback' });
}
