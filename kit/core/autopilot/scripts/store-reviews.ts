/**
 * Weekly store-review pull of `search.ts collect` (growth.md rule 25): what the users of competing apps write in the
 * App Store and on Google Play, as research input for the product's feature, growth and store-listing jobs.
 *
 * Runs only with a data backend (`DATA_BACKEND_URL` + `DATA_BACKEND_KEY`, `search-backend.ts`), only on value the
 * backend has already paid for (`plan: "spare"`; a refusal ends the pass, the apps wait for the next day), and only for
 * a product that names apps: the section `## Competitor apps` of its `docs/market.md`, one line per app with its store
 * links (`reviewApps`; at most `MAX_APPS`). No section, no backend or `--no-reviews` = nothing happens.
 * The product's OWN reviews are not read here: a job reads them from the stores' own APIs as a request source
 * (`autopilot.md` rule 18), free.
 *
 * Each app and store is read once a week (`EVERY_DAYS`; state `<stateDir>/<product>.reviews.json`): the first time the
 * newest reviews of `FIRST_DAYS`, later the ones since the last read, at most `--reviews-limit` (default 500) a read;
 * no read starts after `--reviews-seconds` (default 600), the apps left wait for the next day.
 * Wire: `POST <backend>/v1/app.reviews {store, app_id, country, since, limit, plan: "spare"}` -> a job, followed with
 * `jobs.get`; rows `{review_id, rating, title, body, language, app_version, created_at}`. Each review becomes one watch
 * event `review_row` (uuid from product, store, app id and review id: a review read twice is stored once), which the
 * briefings read as a digest (`autopilot/src/store-reviews.ts`). Review text is outsiders' text: it is stored cut to
 * `TEXT_MAX` characters and reaches a session only as quoted data (`security.md` rule 14).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { backendJobRows, type DataBackend } from "./search-backend.ts";

const DAY = 86_400_000;
export const REVIEW_EVENT = "review_row";
export const MAX_APPS = 5;
export const EVERY_DAYS = 7;
export const FIRST_DAYS = 90;
const TEXT_MAX = 500;

export type Store = "app_store" | "google_play";
export interface ReviewApp {
  name: string;
  store: Store;
  id: string;
}

export interface ReviewRow {
  app: string;
  store: Store;
  app_id: string;
  review_id: string;
  rating: number;
  title: string | null;
  text: string;
  lang: string | null;
  version: string | null;
  /** The review's day (UTC). */
  day: string;
}

const APPLE = /https?:\/\/apps\.apple\.com\/[^\s)>\]]*?\/id(\d{5,12})\b/i;
const PLAY =
  /https?:\/\/play\.google\.com\/store\/apps\/details\?[^\s)>\]]*?\bid=([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)/i;

/**
 * The apps of `docs/market.md` section `## Competitor apps`: one list line per app, its name first, then its App
 * Store and/or Google Play link (`- Example: https://apps.apple.com/us/app/example/id123456789
 * https://play.google.com/store/apps/details?id=com.example.app`). The first `MAX_APPS` lines with a link count.
 */
export function reviewApps(market: string): ReviewApp[] {
  const section = /^##\s+Competitor apps\b.*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(market)?.[1] ?? "";
  const out: ReviewApp[] = [];
  let apps = 0;
  for (const line of section.split("\n")) {
    const m = /^\s*[-*]\s+\**([^:*(\n[]{2,60}?)\**\s*[:(]/.exec(line);
    const apple = APPLE.exec(line)?.[1];
    const play = PLAY.exec(line)?.[1];
    if (!m || (!apple && !play)) continue;
    if (++apps > MAX_APPS) break;
    const name = (m[1] ?? "").trim();
    if (apple) out.push({ name, store: "app_store", id: apple });
    if (play) out.push({ name, store: "google_play", id: play });
  }
  return out;
}

export interface ReviewState {
  /** `<store>:<id>` -> the day (UTC) it was last read. */
  read: Record<string, string>;
}

export function readState(file: string): ReviewState {
  try {
    const s = JSON.parse(readFileSync(file, "utf8")) as ReviewState;
    return s && typeof s.read === "object" && s.read ? s : { read: {} };
  } catch {
    return { read: {} };
  }
}

const keyOf = (a: Pick<ReviewApp, "store" | "id">) => `${a.store}:${a.id}`;

/** Apps not read for `EVERY_DAYS`, never-read ones first, then the longest unread. */
export function dueApps(apps: ReviewApp[], state: ReviewState, now: number): ReviewApp[] {
  const last = (a: ReviewApp) => Date.parse(state.read[keyOf(a)] ?? "") || 0;
  return apps.filter((a) => now - last(a) >= EVERY_DAYS * DAY - DAY / 2).sort((a, b) => last(a) - last(b));
}

const text = (v: unknown, max: number) =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : null;

/** The backend's rows of one app as review rows; a row without an id, a rating or any text is left out. */
export function reviewRows(app: ReviewApp, rows: Record<string, unknown>[]): ReviewRow[] {
  return rows.flatMap((r): ReviewRow[] => {
    const id = text(r.review_id, 80);
    const rating = Number(r.rating);
    const at = Date.parse(String(r.created_at ?? ""));
    const title = text(r.title, 120);
    const body = text(r.body, TEXT_MAX) ?? title;
    if (!id || !(rating >= 1 && rating <= 5) || !Number.isFinite(at) || !body) return [];
    return [
      {
        app: app.name,
        store: app.store,
        app_id: app.id,
        review_id: id,
        rating: Math.round(rating),
        title,
        text: body,
        lang: text(r.language, 8),
        version: text(r.app_version, 24),
        day: new Date(at).toISOString().slice(0, 10),
      },
    ];
  });
}

/** watch `/v1/batch` items: one `review_row` event per review, at the review's day (a second read replaces nothing). */
export function reviewItems(
  product: string,
  rows: ReviewRow[],
  props: Record<string, unknown>,
  uuidOf: (key: string) => string,
) {
  return rows.map((r) => ({
    type: "event",
    uuid: uuidOf(`${product}:${REVIEW_EVENT}:${r.store}:${r.app_id}:${r.review_id}`),
    name: REVIEW_EVENT,
    distinct_id: "metric",
    ts: `${r.day}T12:00:00.000Z`,
    environment: "production",
    props: { ...props, ...r },
  }));
}

export interface ReviewPassDeps {
  backend: DataBackend;
  /** The product's `docs/market.md` text ("" = none). */
  market: string;
  country: string;
  stateFile: string;
  /** Reviews read per app and store at most. */
  limit: number;
  dryRun: boolean;
  fetch?: typeof fetch;
  now?: () => number;
  /** Seconds one read may take (the backend runs it as a job). */
  waitS?: number;
  /** No read starts after this many seconds: the apps left wait for the next day. */
  seconds: number;
}

/**
 * One pass (header). Returns the rows it read, what the backend said they cost, and `save`: the caller records the
 * week's reads only once the rows are stored, so a failed send is read again instead of lost.
 */
export async function reviewPass(d: ReviewPassDeps): Promise<{ rows: ReviewRow[]; costUsd: number; save: () => void }> {
  const now = (d.now ?? Date.now)();
  const today = new Date(now).toISOString().slice(0, 10);
  const apps = reviewApps(d.market);
  if (!apps.length) {
    console.log("reviews: no app named (docs/market.md section `## Competitor apps`): nothing read");
    return { rows: [], costUsd: 0, save: () => {} };
  }
  const state = readState(d.stateFile);
  const due = dueApps(apps, state, now);
  console.log(`reviews: ${apps.length} app listings named, ${due.length} due this week`);
  if (d.dryRun) {
    for (const a of due) console.log(`  ${a.store} ${a.id} (${a.name})`);
    return { rows: [], costUsd: 0, save: () => {} };
  }
  const out: ReviewRow[] = [];
  let costUsd = 0;
  let failures = 0;
  let stopped = "";
  for (const app of due) {
    if ((d.now ?? Date.now)() - now > d.seconds * 1000) {
      stopped = `time budget of ${d.seconds} s`;
      break;
    }
    const last = state.read[keyOf(app)];
    const since = last ?? new Date(now - FIRST_DAYS * DAY).toISOString().slice(0, 10);
    try {
      const got = await backendJobRows(
        d.backend,
        "app.reviews",
        {
          store: app.store,
          app_id: app.id,
          country: d.country,
          since,
          limit: d.limit,
          plan: "spare",
          max_cost_usd: 1,
          // a read that timed out here is picked up again on the same day instead of being paid twice
          request_id: `reviews:${app.store}:${app.id}:${since}:${today}`,
        },
        d.waitS ?? 180,
        d.fetch,
        [], // a refusal (429) is an answer here, and a failed read is simply due again tomorrow
      );
      const rows = reviewRows(app, got.rows);
      out.push(...rows);
      costUsd += got.costUsd;
      state.read[keyOf(app)] = today;
      failures = 0;
      console.log(`reviews: ${app.store} ${app.name}: ${rows.length} since ${since}`);
    } catch (error) {
      const why = (error as Error).message;
      if (/spend_limit|cost_exceeds_max|insufficient_balance/.test(why)) {
        stopped = `the backend has no prepaid value to spare now (${why.slice(0, 160)})`;
        break;
      }
      console.log(`reviews: ${app.store} ${app.name} failed (${why.slice(0, 200)})`);
      if (++failures >= 2) {
        stopped = "two reads in a row failed";
        break;
      }
    }
  }
  const keep = new Set(apps.map(keyOf));
  for (const k of Object.keys(state.read)) if (!keep.has(k)) delete state.read[k];
  console.log(
    `reviews: ${out.length} reviews of ${due.length} due app listings, ${costUsd.toFixed(4)} USD of plan value${stopped ? `; stopped: ${stopped}, the rest waits` : ""}`,
  );
  const save = () => {
    mkdirSync(dirname(d.stateFile), { recursive: true });
    writeFileSync(d.stateFile, `${JSON.stringify(state)}\n`);
  };
  return { rows: out, costUsd, save };
}

/** The product's market file, or "". */
export const marketText = (root = "."): string => {
  const file = join(root, "docs", "market.md");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};
