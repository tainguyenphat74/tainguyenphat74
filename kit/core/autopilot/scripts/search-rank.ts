/**
 * Live rank checks of `search.ts collect` (attribution.md rule 2): where the site stands on the real result page of
 * its keywords today, and which sites stand above it. Search Console only gives a 28-day average over every country
 * and only for queries the site already shows for; this gives the day's position in the product's own market, the
 * keywords it does not rank for yet, and the competing sites.
 *
 * Runs only with a data backend (`DATA_BACKEND_URL` + `DATA_BACKEND_KEY`, `search-backend.ts`) and only on value the
 * backend has already paid for: every call asks for `plan: "spare"` and a refusal (`spend_limit`) ends the pass for
 * the day. No backend, `--no-rank`, or no keywords = nothing happens.
 *
 * Keywords (`rankTargets`), most valuable first:
 *   1. the keyword queue's open and used items (`docs/seo/keywords.json`; skipped ones are left out): depth 30,
 *      every 2 days (did the page we wrote for it get on the result pages at all?)
 *   2. Search Console queries at position 1-10: depth 10, every day (page one moves day by day)
 *   3. Search Console queries at position 10-30: depth 30, every 3 days (the refresh candidates)
 * A Search Console query is checked in the country it has most impressions in (its position and impressions there),
 * in that country's language, and only with `MIN_IMPRESSIONS` or more in the 28 days: a query one stranger typed
 * once moves no decision.
 * A pass (`rankPass`) takes the keywords that are due, longest unchecked first inside each group, until its time
 * budget (`--rank-seconds`, default 540: about 250 result pages) or the backend's refusal; the rest waits for the next day, so when the
 * backend has little to give the third group thins out first. One pass at a time per machine (a lock directory in
 * the runner's state dir): the backend's search vendor allows few parallel requests and products collect minutes
 * apart.
 *
 * Wire: `POST <backend>/v1/serp.search {queries, country, language, depth, allow_redirect_urls: true, plan: "spare"}`
 * -> rows `{query, rank, domain, title, url}`; at most six result pages of ten per call (6 queries at depth 10, 2 at
 * depth 30). Each checked keyword becomes one watch event `rank_row` (props keyword, lang, market, depth, rank or
 * null = not within depth, title and url of the site's result, `top` = the first five sites, `above` = sites above
 * the site, day; uuid from product, day, market and keyword), which the `blog`, `keywords` and `growth` briefings
 * read (`autopilot/src/ranks.ts`).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { backendRows, type DataBackend } from "./search-backend.ts";

const DAY = 86_400_000;
export const RANK_EVENT = "rank_row";
/** Result pages of ten one backend call may read. */
export const PAGES_PER_CALL = 6;
const LOCK_STALE_MS = 15 * 60_000;

export interface RankTarget {
  keyword: string;
  lang: string;
  market: string;
  depth: 10 | 30;
  /** Days between two checks. */
  every: number;
  source: "queue" | "search";
}

export interface RankRow {
  keyword: string;
  lang: string;
  market: string;
  depth: number;
  source: RankTarget["source"];
  /** Organic position of the site, null = not within `depth`. */
  rank: number | null;
  title: string | null;
  url: string | null;
  /** The first five sites of the page, in order. */
  top: string[];
  /** Sites above the site's result (all listed sites when it is not there), at most ten. */
  above: string[];
}

/** Market a language is searched in when the product names none. */
const MARKET_OF: Record<string, string> = {
  en: "US",
  vi: "VN",
  ja: "JP",
  th: "TH",
  fr: "FR",
  de: "DE",
  it: "IT",
  es: "ES",
  pt: "BR",
  ko: "KR",
  id: "ID",
  nl: "NL",
  pl: "PL",
  tr: "TR",
};

/** Search Console country codes (ISO 3166-1 alpha-3, lower case) of the markets above and other common ones. */
const ALPHA2: Record<string, string> = {
  usa: "US",
  gbr: "GB",
  can: "CA",
  aus: "AU",
  ind: "IN",
  phl: "PH",
  sgp: "SG",
  nzl: "NZ",
  irl: "IE",
  zaf: "ZA",
  nga: "NG",
  pak: "PK",
  vnm: "VN",
  jpn: "JP",
  tha: "TH",
  fra: "FR",
  bel: "BE",
  deu: "DE",
  aut: "AT",
  che: "CH",
  ita: "IT",
  esp: "ES",
  mex: "MX",
  arg: "AR",
  col: "CO",
  chl: "CL",
  bra: "BR",
  prt: "PT",
  kor: "KR",
  idn: "ID",
  nld: "NL",
  pol: "PL",
  tur: "TR",
  mys: "MY",
  swe: "SE",
};
/** The language a market is searched in (English where it is not named). */
const LANG_OF: Record<string, string> = {
  ...Object.fromEntries(Object.entries(MARKET_OF).map(([lang, market]) => [market, lang])),
  AT: "de",
  CH: "de",
  BE: "fr",
  MX: "es",
  AR: "es",
  CO: "es",
  CL: "es",
  PT: "pt",
};
/** A Search Console query needs this many impressions in 28 days (in its main country) to be checked. */
export const MIN_IMPRESSIONS = 3;

type QueueItem = { keyword?: unknown; lang?: unknown; market?: unknown; status?: unknown };
/** A Search Console query row; `country` (alpha-3, as Search Console names it) when the numbers are that country's. */
export type QueryRow = { key: string; position: number; impressions: number; country?: string | null };

/** Rows by query and country -> one row per query: the country with most impressions (its position there). */
export function mainCountryRows(rows: { keys: string[]; impressions: number; position: number }[]): QueryRow[] {
  const best = new Map<string, QueryRow>();
  for (const r of rows) {
    const key = r.keys[0] ?? "";
    const has = best.get(key);
    if (!has || r.impressions > has.impressions)
      best.set(key, { key, position: r.position, impressions: r.impressions, country: r.keys[1] ?? null });
  }
  return [...best.values()];
}

const code = (v: unknown) => (typeof v === "string" && /^[A-Za-z]{2}$/.test(v.trim()) ? v.trim() : undefined);
export const targetKey = (t: { keyword: string; lang: string; market: string }) =>
  `${t.market.toLowerCase()}:${t.lang.toLowerCase()}:${t.keyword.toLowerCase()}`;

/**
 * The keywords to check, in order of value (header). A Search Console query is checked in its row's country and that
 * country's language; a row without a country (or an unknown one) in the product's main language and market (`main`,
 * else the queue's most frequent language, else English).
 */
export function rankTargets(
  queue: QueueItem[],
  queries: QueryRow[],
  main: { lang?: string; market?: string } = {},
): RankTarget[] {
  const items = queue.filter((i) => typeof i.keyword === "string" && i.keyword.trim() && i.status !== "skipped");
  const marketOf = new Map<string, string>();
  const langs = new Map<string, number>();
  for (const i of items) {
    const lang = code(i.lang)?.toLowerCase() ?? "en";
    langs.set(lang, (langs.get(lang) ?? 0) + 1);
    const market = code(i.market);
    if (market && !marketOf.has(lang)) marketOf.set(lang, market.toUpperCase());
  }
  const market = (lang: string) => marketOf.get(lang) ?? MARKET_OF[lang] ?? "US";
  const mainLang = (code(main.lang) ?? [...langs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "en").toLowerCase();
  const mainMarket = (code(main.market) ?? market(mainLang)).toUpperCase();
  const out = new Map<string, RankTarget>();
  const add = (t: RankTarget) => {
    if (!out.has(targetKey(t))) out.set(targetKey(t), t);
  };
  for (const i of items) {
    const lang = code(i.lang)?.toLowerCase() ?? "en";
    add({
      keyword: String(i.keyword).trim(),
      lang,
      market: (code(i.market) ?? market(lang)).toUpperCase(),
      depth: 30,
      every: 2,
      source: "queue",
    });
  }
  const seen = queries
    .filter((q) => q.key.trim() && q.impressions >= MIN_IMPRESSIONS && q.position > 0 && q.position <= 30)
    .sort((a, b) => b.impressions - a.impressions);
  const search = (q: QueryRow, depth: 10 | 30, every: number) => {
    const there = ALPHA2[q.country?.toLowerCase() ?? ""];
    const own = !there || there === mainMarket;
    add({
      keyword: q.key.trim(),
      lang: own ? mainLang : (LANG_OF[there] ?? "en"),
      market: own ? mainMarket : there,
      depth,
      every,
      source: "search",
    });
  };
  for (const q of seen) if (q.position <= 10) search(q, 10, 1);
  for (const q of seen) if (q.position > 10) search(q, 30, 3);
  return [...out.values()];
}

export type RankState = { checked: Record<string, string> };

const group = (t: RankTarget) => (t.source === "queue" ? 0 : t.depth === 10 ? 1 : 2);

/** The targets due today: group by group (header), inside a group the longest unchecked first. */
export function dueTargets(targets: RankTarget[], state: RankState, now: number): RankTarget[] {
  const last = (t: RankTarget) => Date.parse(`${state.checked[targetKey(t)] ?? "1970-01-01"}T00:00:00Z`);
  const today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
  return targets
    .filter((t) => today - last(t) >= t.every * DAY)
    .sort((a, b) => group(a) - group(b) || last(a) - last(b));
}

/** Calls of one language, market and depth, each within `PAGES_PER_CALL` result pages, in the order of `due`. */
export function rankCalls(due: RankTarget[]): RankTarget[][] {
  const open = new Map<string, RankTarget[]>();
  const calls: RankTarget[][] = [];
  for (const t of due) {
    const k = `${t.lang}:${t.market}:${t.depth}`;
    const size = Math.floor(PAGES_PER_CALL / (t.depth / 10));
    let call = open.get(k);
    if (!call || call.length >= size) {
      call = [];
      open.set(k, call);
      calls.push(call);
    }
    call.push(t);
  }
  return calls;
}

const host = (s: unknown) =>
  typeof s === "string" && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s.trim())
    ? s
        .trim()
        .toLowerCase()
        .replace(/^www\./, "")
    : null;
const REDIRECT = /^https?:\/\/(www\.)?google\.[a-z.]+\/(url|goto)\?/i;

/** One row per keyword of the call that the backend answered for; a keyword without any result row is left out. */
export function rankRows(call: RankTarget[], rows: Record<string, unknown>[], site: string): RankRow[] {
  const own = site.toLowerCase().replace(/^www\./, "");
  const mine = (d: string | null) => !!d && (d === own || d.endsWith(`.${own}`));
  return call.flatMap((t): RankRow[] => {
    const list = rows
      .filter((r) => r.query === t.keyword && Number.isFinite(Number(r.rank)))
      .sort((a, b) => Number(a.rank) - Number(b.rank));
    if (!list.length) return [];
    const hit = list.find((r) => mine(host(r.domain)));
    const sites = list.map((r) => host(r.domain)).filter((d): d is string => !!d);
    const before = hit ? list.slice(0, list.indexOf(hit)).flatMap((r) => host(r.domain) ?? []) : sites;
    const url = typeof hit?.url === "string" && !REDIRECT.test(hit.url) ? hit.url.slice(0, 300) : null;
    return [
      {
        keyword: t.keyword,
        lang: t.lang,
        market: t.market,
        depth: t.depth,
        source: t.source,
        rank: hit ? Number(hit.rank) : null,
        title: typeof hit?.title === "string" ? hit.title.slice(0, 160) : null,
        url,
        top: [...new Set(sites)].slice(0, 5),
        above: [...new Set(before.filter((d) => !mine(d)))].slice(0, 10),
      },
    ];
  });
}

/** watch `/v1/batch` items: one `rank_row` event per keyword and day (a second pass on the day replaces nothing). */
export function rankItems(
  product: string,
  day: string,
  rows: RankRow[],
  props: Record<string, unknown>,
  uuidOf: (key: string) => string,
  at = new Date().toISOString(),
) {
  return rows.map((r) => ({
    type: "event",
    uuid: uuidOf(`${product}:${RANK_EVENT}:${day}:${r.market}:${r.lang}:${r.keyword}`),
    name: RANK_EVENT,
    distinct_id: "metric",
    ts: at,
    environment: "production",
    props: { ...props, day, ...r },
  }));
}

// ---------------------------------------------------------------- I/O

export const stateDir = (env: Record<string, string | undefined> = process.env) =>
  join(env.KIT_AUTOPILOT_STATE?.trim() || join(homedir(), ".local", "state", "kit-autopilot"), "search");

export function readState(file: string): RankState {
  try {
    const s = JSON.parse(readFileSync(file, "utf8")) as RankState;
    return s && typeof s.checked === "object" && s.checked ? s : { checked: {} };
  } catch {
    return { checked: {} };
  }
}

/** The machine's one rank pass: a lock directory, taken over when its holder has not touched it for 15 minutes. */
export async function rankLock(
  dir: string,
  waitMs: number,
  sleep = (ms: number) => Bun.sleep(ms),
): Promise<(() => void) | null> {
  const lock = join(dir, "rank.lock");
  mkdirSync(dir, { recursive: true });
  for (const until = Date.now() + waitMs; ; ) {
    try {
      mkdirSync(lock);
      return () => rmSync(lock, { recursive: true, force: true });
    } catch {
      let age = 0;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue; // released between the two calls
      }
      if (age > LOCK_STALE_MS) rmSync(lock, { recursive: true, force: true });
      else if (Date.now() >= until) return null;
      else await sleep(5_000);
    }
  }
}

export interface RankPassDeps {
  backend: DataBackend;
  site: URL;
  product: string;
  queue: QueueItem[];
  /** Search Console queries, one row each (`mainCountryRows`, or rows without a country). */
  queries: QueryRow[];
  main?: { lang?: string; market?: string };
  stateFile: string;
  seconds: number;
  dryRun: boolean;
  fetch?: typeof fetch;
  now?: () => number;
  /** Called after each call (the lock's heartbeat). */
  beat?: () => void;
}

/** One pass (header). Returns the rows of the keywords it checked; the state file records their day. */
export async function rankPass(d: RankPassDeps): Promise<RankRow[]> {
  const now = d.now ?? Date.now;
  const started = now();
  const day = new Date(started).toISOString().slice(0, 10);
  const targets = rankTargets(d.queue, d.queries, d.main);
  const state = readState(d.stateFile);
  const due = dueTargets(targets, state, started);
  const calls = rankCalls(due);
  console.log(`rank: ${targets.length} keywords, ${due.length} due today in ${calls.length} calls`);
  if (d.dryRun) {
    for (const t of due.slice(0, 10)) console.log(`  ${t.source} ${t.market}/${t.lang} depth ${t.depth}: ${t.keyword}`);
    return [];
  }
  const out: RankRow[] = [];
  let failures = 0;
  let stopped = "";
  for (const call of calls) {
    if (now() - started > d.seconds * 1000) {
      stopped = `time budget of ${d.seconds} s`;
      break;
    }
    const first = call[0] as RankTarget;
    try {
      const rows = await backendRows(
        d.backend,
        "serp.search",
        {
          queries: call.map((t) => t.keyword),
          country: first.market.toLowerCase(),
          language: first.lang,
          depth: first.depth,
          allow_redirect_urls: true,
          plan: "spare",
        },
        d.fetch,
        [],
      );
      const got = rankRows(call, rows, d.site.hostname);
      out.push(...got);
      for (const r of got) state.checked[targetKey(r)] = day;
      failures = 0;
    } catch (error) {
      const why = (error as Error).message;
      if (/spend_limit|cost_exceeds_max|insufficient_balance/.test(why)) {
        stopped = `the backend has no prepaid value to spare now (${why.slice(0, 160)})`;
        break;
      }
      console.log(`rank: call failed (${why.slice(0, 200)})`);
      if (++failures >= 2) {
        stopped = "two calls in a row failed";
        break;
      }
    }
    d.beat?.();
  }
  const keep = new Set(targets.map(targetKey));
  for (const k of Object.keys(state.checked)) if (!keep.has(k)) delete state.checked[k];
  mkdirSync(dirname(d.stateFile), { recursive: true });
  writeFileSync(d.stateFile, `${JSON.stringify(state)}\n`);
  const found = out.filter((r) => r.rank !== null).length;
  console.log(
    `rank: ${out.length} of ${due.length} due keywords checked, the site is on ${found} result lists${stopped ? `; stopped: ${stopped}, the rest waits` : ""}`,
  );
  return out;
}

/** The queue file's items, or none. */
export function queueItems(file: string): QueueItem[] {
  if (!existsSync(file)) return [];
  try {
    const q = JSON.parse(readFileSync(file, "utf8")) as { items?: unknown };
    return Array.isArray(q.items) ? (q.items as QueueItem[]) : [];
  } catch {
    return [];
  }
}

export const beatOf = (dir: string) => () => {
  try {
    const at = new Date();
    utimesSync(join(dir, "rank.lock"), at, at);
  } catch {}
};
