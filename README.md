# Dialed

Live app: https://dialed-jude.onrender.com

On iPhone: open that link in Safari → Share → Add to Home Screen.

An installable workout and running log: React/Vite frontend, Express/TypeScript API, shared Zod contracts, and Supabase Postgres/Auth. Weights are kilograms; dumbbell weights are per dumbbell. Runs are in kilometres, with pace in minutes per kilometre.

## What is implemented

- Email/password accounts, verification, password recovery, and sign-out.
- Reusable routines and independent workout sessions, editable prescriptions, completed sets, optional reps in reserve, warm-ups, and history/detail views.
- One workout in progress at a time. Starting again resumes it; starting a routine replaces it only if nothing has been entered. Empty sessions are discarded automatically once a newer session exists or after six hours, and any unfinished session can be discarded from its page. Completed workouts cannot be discarded.
- Durable, account-owned database records with row-level security. Atomic saves use stable mutation IDs and optimistic versions; completing a workout updates the same session.
- Account-scoped IndexedDB drafts, cached data, reconnect/startup retries, and conflict recovery. Legacy local-storage records remain untouched and require reviewed import in Settings.
- An expanded exercise catalogue, including Step Ups, with snapshots of primary/secondary muscles and specific heads or regions. Weekly summaries track muscle groups, specific parts, and exercise biases from completed working sets in completed sessions, Monday–Sunday in the saved timezone. Biases describe an exercise's intended emphasis; set counts do not measure activation or guarantee isolation of a head.
- A rest timer that starts when a set is logged. It stores the end time rather than counting down, so it stays correct after iOS suspends the app or the page reloads. It keeps the screen awake with the Screen Wake Lock API, chimes at the end, and can send a lock-screen alert through Web Push (on iPhone, only from the Home Screen app on iOS 16.4+). Rest defaults to 2:30 for compound lifts and 1:30 for isolation; −15/+15 adjustments are remembered per exercise.
- Running, with Apple Watch runs imported through Strava. Each run keeps distance, moving and elapsed time, pace, elevation, average/maximum heart rate and the route shape, and you can add a run type, effort (RPE) and notes. History mixes workouts and runs with an All / Lifting / Running filter; Overview shows this week's kilometres, runs and moving time. Runs can also be added by hand. Runs are separate from lifting: they never change set counts, muscle summaries or load recommendations. See [Running: Apple Watch via Strava](#running-apple-watch-via-strava-optional).
- Deterministic next-session load recommendations with explicit Apply. Two comparable sessions are required for progression; mixed weights and bodyweight do not receive automatic adjustments. Optional AI explanations (Groq, or OpenAI) cannot change numeric decisions and fail back to the rule explanation.

## Local setup

Use Node 22.13 or newer and npm. Run all installation commands from the repository root:

```sh
npm ci
cp dialed-api/.env.example dialed-api/.env
cp dialed-ui/.env.example dialed-ui/.env.local
```

Set both Supabase URLs and publishable keys to the same project. The frontend uses `VITE_` variables; the API does not. Publishable keys are intended for clients, but never put a Supabase secret/service-role key or OpenAI key in frontend configuration. Environment files are ignored by Git.

In a new Supabase project's SQL Editor, run the SQL files in `supabase/migrations/` in filename order, then `supabase/seed.sql`. The migration creates the tables, ownership policies, and atomic save functions. Apply it once; it is not a reset script. For CLI-managed projects use `supabase db push` followed by the seed via your normal migration workflow. Regenerate catalogue seed SQL with `npm run seed:generate` when the shared catalogue changes.

Existing installations need `202610090002_muscle_targets.sql` to install the expanded catalogue and target metadata. It updates catalogue rows only; historical workout snapshots are preserved. Future catalogue updates can generate both the seed and a new migration after building shared: `node scripts/seed.cjs --migration YYYYMMDDNNNN_catalog_update.sql`. This command refuses to overwrite an existing migration.

Apply `202610100001_delt_groups.sql` and `202610100002_legacy_snapshot_coverage.sql` next to split current exercises into anterior, lateral, and posterior delt groups and preserve missing detail when older offline workouts first sync. Older broad shoulder entries remain unassigned to a head; previously recorded snapshots and retry results stay unchanged.

Apply `202610280001_discard_workouts.sql` to let unfinished sessions be discarded. Until it is applied, discarded sessions stay hidden on the device and their server deletion keeps retrying.

In Supabase Authentication → URL Configuration, set Site URL to `http://localhost:5173` for local development and allow `http://localhost:5173/**` for verification and password-reset callbacks. If using `127.0.0.1`, add that origin too. Keep email confirmation enabled. Production needs its own HTTPS URLs and a configured mail provider for dependable email delivery.

Start each server in a separate terminal:

```sh
npm run dev:api
npm run dev:ui
```

Open http://localhost:5173. The API defaults to port 3000. `APP_ORIGINS` controls allowed frontend origins. Restart Vite after changing its environment. Create an account and follow the verification email, or use a dedicated test account in your development Supabase project.

For optional AI explanations, set `GROQ_API_KEY` on the API server (create one at https://console.groq.com/keys). `GROQ_MODEL` defaults to `openai/gpt-oss-20b`; any Groq model that supports strict JSON-schema Structured Outputs works. Calls go through Groq's OpenAI-compatible Chat Completions endpoint with low reasoning effort, an 8 second timeout and no retries, so a slow or failed call falls straight back to the rule explanation. OpenAI is still supported as an alternative: leave `GROQ_API_KEY` empty and set both `OPENAI_API_KEY` and `OPENAI_MODEL` (a model supporting Responses Structured Outputs). No AI credentials are needed for logging or rule-based recommendations. Only relevant performance and the calculated decision are sent; no account identity or free-text notes are sent.

### Rest-timer alerts (optional)

Lock-screen alerts need VAPID keys on the API server. Generate them once with `npx web-push generate-vapid-keys`, then set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (a `mailto:` address or your site URL). Without them the timer, wake lock and chime still work and Settings explains that alerts are unavailable. The server keeps each account's next alert in memory and sends one push when rest ends, only to Apple, Google, Mozilla or Microsoft push services. A restart drops pending alerts; running more than one API instance would need a shared scheduler.

### Running: Apple Watch via Strava (optional)

Apple offers no web access to Apple Health, and an iPhone web app can't track GPS with the screen locked, so Dialed doesn't record runs itself. Record the run on your Apple Watch, let it reach Strava, and Dialed imports it from there.

1. **Apply the database migrations first.** In the Supabase SQL Editor, run `supabase/migrations/202612150001_runs_strava.sql`, then `202612160001_run_laps.sql`, once each (new projects get them with the other migrations). Until it is applied, the API answers running requests with a 501 that names the missing migration, and the app shows that message.
2. **Create a Strava API application** at https://www.strava.com/settings/api. Set **Authorization Callback Domain** to the host only, `dialed-jude.onrender.com`; Strava also accepts `localhost` for local development.
3. **Set the API server's environment**, on Render or in `dialed-api/.env`:
   - `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET`, from the Strava application page.
   - `STRAVA_REDIRECT_URI`: `https://dialed-jude.onrender.com/api/strava/callback`, or the default `http://localhost:3000/api/strava/callback` locally.

   The secret stays on the server; nothing Strava-related goes into frontend configuration. Without these variables, Settings says Strava isn't set up and manual runs still work.
4. **Get Watch runs into Strava.** In the Strava iPhone app, connect Apple Health so workouts recorded with the Watch's Workout app upload automatically, or record runs with Strava's own Watch app.
5. **Connect.** In Dialed → Settings → *Running · Apple Watch via Strava*, tap **Connect with Strava** and approve access, including private activities. When Strava hands back to Safari instead of the Home Screen app, return to Dialed: it finishes connecting when it comes back to the foreground.

How the import works:
- Dialed checks Strava when the app opens, regains focus or comes back online (at most every two minutes), and on **Sync now**. Each check also imports a few pages of older history until your full history is in; it stays within Strava's rate limits.
- Only Run, Trail Run and Virtual Run activities are imported. Treadmill and virtual runs are marked indoor, and Strava's race and long-run workout types set the initial run type.
- Laps come from each run's Strava detail. An Apple Watch interval workout (a Custom Workout with work and recovery steps) reaches Strava as one lap per interval, and Dialed shows them under **Intervals** on the run. Each sync fetches laps for up to ten runs, newest first, sharing that budget with the heart-rate fallback, so a long history fills in over many syncs. Laps are fetched once per run: changes made to a run's laps on Strava later are not picked up.
- Distance, times, heart rate, elevation, route and the name belong to Strava. Edits and deletions made on Strava within seven days of a run are picked up; older changes are not. Your run type, effort and notes are kept on re-import.
- There are no Strava webhooks, so nothing imports while Dialed is closed. The API never needs a Supabase service-role key: every write runs under your own sign-in, and Strava tokens are reachable only through your own database functions.
- New Strava API applications can connect one athlete, the owner, until Strava approves a higher athlete capacity. Request one from Strava if other people will connect.
- **Disconnect** revokes Dialed's Strava access and deletes the connection and every imported run; runs added in Dialed stay. Imported runs link back with "View on Strava" and show "Powered by Strava". Run data is never sent to the AI explanation services.
- The route is drawn from Strava's simplified route line as a plain outline, with no map tiles or third-party map service.

## Verification

```sh
npm run check
```

This builds all three workspaces, lints the API/frontend, and runs the tests. CI repeats the same command after a clean `npm ci`. Tests cover progression, week boundaries and run pace/weekly totals; PostgreSQL saves, RLS and restart persistence using PGlite, including runs and Strava connections; authenticated routes and AI fallbacks; the Strava sign-in, token refresh and import against a fake Strava; account-separated IndexedDB queues, retries/conflicts; and session/set editor interactions. No live credentials are needed for the automated suite. Live Supabase and browser smoke checks are separate from the isolated suite.

## Saving and recovery

The API verifies the bearer token and uses that user's Supabase access for all queries. Routine starts copy the prescription into a separate session. The database captures authoritative exercise targets when an exercise with target metadata is first saved and preserves that snapshot when catalogue metadata changes. Older snapshots without specific targets remain readable, including offline workouts reaching the server for the first time; the app does not infer historical head biases from today's catalogue. Broad shoulder history is reported as unassigned instead of being attributed to a delt head. Versions reject conflicting device saves, and repeated mutation IDs replay their original result without duplicating a workout. Completed sessions are read-only.

The UI first saves sessions in IndexedDB, then syncs while signed in on launch, reconnect, focus, and periodic retries. A routine save interrupted after submission can also be retried with its original mutation ID. Routines, runs, Strava and preferences require connectivity; cached runs stay viewable offline. Expired authentication preserves drafts for the same account; switching accounts does not expose another account's queue. Conflict controls retain an archive before choosing the cloud version, keeping local edits, or making a separate copy. Settings provides exports and reviewed recovery of earlier local-storage records.

Install/open the production web app online before expecting offline access. Initial sign-in and uncached data require the network. Clearing browser storage removes unsynced drafts. Keep the tab open to sync; background sync while the app is closed is not implemented. Service-worker updates are registered through the Vite PWA plugin only.

The API records AI latency/fallback events, and the frontend records sync failure categories, without workout payloads. AI cache/rate limits are per API process; use shared infrastructure before horizontally scaling. Database backups, production hosting, native packaging, and public deployment are outside this change.

For an opt-in live smoke test, create an ignored `.env.test.local` at the repository root with `SUPABASE_URL` and `SUPABASE_SECRET_KEY`, and configure the publishable key in `dialed-api/.env`. After `npm run build`, run `node dialed-api/scripts/verify-live.mjs`. It creates two disposable confirmed users, checks real API saves and account isolation, restarts a test API on port 3100, and deletes its test accounts. Use a development project. The privileged key is used only by this verification script, never by the running app. Remove the private test configuration after use.

## Host the app and install on iPhone

`render.yaml` deploys the existing Express API and built React frontend together as one free Render web service. Supabase continues to store all accounts and workouts. Connect this GitHub repository in Render's **New → Blueprint** flow and supply `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. The production build forwards only those public values into Vite, and frontend requests use the site's own `/api` routes. No service-role key is needed. The service waits for GitHub checks to pass before automatically deploying later commits.

For a manual deployment, use the repository root, Node 22, build command `npm ci --include=dev && node scripts/build-production.mjs`, start command `node dialed-api/dist/index.js`, health check `/health`, and `SERVE_FRONTEND=true`. Set `NODE_ENV=production` and the two Supabase values. Express serves the frontend, supports direct navigation/password-reset routes, and keeps API routes authenticated. Hashed assets are cached; HTML and the service worker revalidate.

After Render assigns the HTTPS URL, set that address as the Supabase Auth Site URL and add `https://YOUR-SERVICE.onrender.com/**` to Redirect URLs, preserving local development entries. Open the live URL in Safari on iPhone, tap **Share → Add to Home Screen**, enable **Open as Web App** if shown, and tap **Add**. The app includes PNG install icons and notch/home-indicator spacing. Open it online at least once to cache the app for offline logging.

Render's free web service sleeps after 15 minutes without traffic, so the first request after inactivity can take about a minute. Local drafts remain available when the installed app has been cached, and saves retry when the API is available again. This configuration does not buy a paid plan or require your Mac to stay on.

Live hosting: Render service `dialed-jude` (`srv-db3r6ilg1s2s73bhtip0`), Frankfurt, Free plan. The service uses the public GitHub repository. For updates, verify GitHub CI first, then use Render → Manual Deploy → Deploy latest commit if a deployment has not been triggered automatically. No paid services were provisioned.

To run the same isolated verification against the hosted API instead of a local test server, set `LIVE_API_BASE=https://dialed-jude.onrender.com/api` when running `dialed-api/scripts/verify-live.mjs`. Remote mode checks hosted saving and ownership without restarting the deployed service.
