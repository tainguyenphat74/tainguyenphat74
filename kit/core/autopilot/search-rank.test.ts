// Live rank checks of the search collector (`scripts/search-rank.ts`) and their briefing section (`src/ranks.ts`).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  dueTargets,
  mainCountryRows,
  type RankRow,
  rankCalls,
  rankItems,
  rankLock,
  rankPass,
  rankRows,
  rankTargets,
  targetKey,
} from "./scripts/search-rank.ts";
import { rankBrief, rankRowsSql } from "./src/ranks.ts";

const tmp = mkdtempSync(join(tmpdir(), "kit-search-rank-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const QUEUE = [
  { keyword: "widget tool", lang: "vi", market: "VN", status: "used" },
  { keyword: "widget guide", lang: "vi", status: "todo" },
  { keyword: "old idea", lang: "vi", status: "skipped" },
];
const QUERIES = [
  { key: "acme widget", position: 3.2, impressions: 90 },
  { key: "widget tool", position: 8, impressions: 50 },
  { key: "how to widget", position: 14.5, impressions: 40 },
  { key: "far away", position: 55, impressions: 400 },
  { key: "no impressions", position: 4, impressions: 0 },
];
const NOW = Date.parse("2027-01-10T03:00:00Z");

test("targets: queue items first (skipped left out), then page-one queries, then positions 10-30, in the main market", () => {
  const t = rankTargets(QUEUE, QUERIES);
  expect(t.map((x) => [x.keyword, x.source, x.depth, x.every, x.lang, x.market])).toEqual([
    ["widget tool", "queue", 30, 2, "vi", "VN"],
    ["widget guide", "queue", 30, 2, "vi", "VN"],
    ["acme widget", "search", 10, 1, "vi", "VN"],
    ["how to widget", "search", 30, 3, "vi", "VN"],
  ]);
  // a query is checked where it is searched most, in that country's language; one typed once or twice is not
  const byCountry = mainCountryRows([
    { keys: ["acme widget", "usa"], impressions: 40, position: 6 },
    { keys: ["acme widget", "vnm"], impressions: 9, position: 2 },
    { keys: ["widget kaufen", "aut"], impressions: 5, position: 12 },
    { keys: ["widget kaufen", "xxx"], impressions: 1, position: 1 },
    { keys: ["typed once", "usa"], impressions: 2, position: 1 },
    { keys: ["somewhere else", "zzz"], impressions: 7, position: 4 },
  ]);
  expect(
    rankTargets(QUEUE, byCountry)
      .slice(2)
      .map((x) => [x.keyword, x.depth, x.lang, x.market]),
  ).toEqual([
    ["acme widget", 10, "en", "US"],
    ["somewhere else", 10, "vi", "VN"],
    ["widget kaufen", 30, "de", "AT"],
  ]);
  // no queue: English in the US unless the collector names the market
  expect(rankTargets([], QUERIES)[0]).toMatchObject({ lang: "en", market: "US" });
  expect(rankTargets([], QUERIES, { lang: "de" })[0]).toMatchObject({ lang: "de", market: "DE" });
});

test("due: each group by its interval, longest unchecked first; calls stay within six result pages", () => {
  const t = rankTargets(QUEUE, QUERIES);
  const checked = {
    [targetKey(t[0]!)]: "2027-01-09", // queue, 1 day ago: not due (every 2)
    [targetKey(t[2]!)]: "2027-01-09", // page one, 1 day ago: due
    [targetKey(t[3]!)]: "2027-01-08", // 2 days ago: not due (every 3)
  };
  const due = dueTargets(t, { checked }, NOW);
  expect(due.map((x) => x.keyword)).toEqual(["widget guide", "acme widget"]);
  const many = Array.from({ length: 8 }, (_, i) => ({ ...t[2]!, keyword: `q${i}` }));
  const deep = Array.from({ length: 3 }, (_, i) => ({ ...t[0]!, keyword: `d${i}` }));
  expect(rankCalls([...deep, ...many]).map((c) => c.map((x) => x.keyword))).toEqual([
    ["d0", "d1"],
    ["d2"],
    ["q0", "q1", "q2", "q3", "q4", "q5"],
    ["q6", "q7"],
  ]);
});

const serp = (query: string, domains: string[]) =>
  domains.map((domain, i) => ({
    query,
    rank: i + 1,
    domain,
    title: `${domain} title`,
    url: i === 2 ? "https://www.google.com/url?opi=1&url=x" : `https://${domain}/page`,
  }));

test("rows: the site's position (subdomains count), the sites above it, a redirect url dropped, no rows = not recorded", () => {
  const call = rankTargets(QUEUE, []).slice(0, 2);
  const rows = rankRows(
    call,
    serp("widget tool", ["rival.test", "big.test", "blog.acme.test", "other.test", "x.test", "y.test"]),
    "www.acme.test",
  );
  expect(rows).toEqual([
    {
      keyword: "widget tool",
      lang: "vi",
      market: "VN",
      depth: 30,
      source: "queue",
      rank: 3,
      title: "blog.acme.test title",
      url: null,
      top: ["rival.test", "big.test", "blog.acme.test", "other.test", "x.test"],
      above: ["rival.test", "big.test"],
    },
  ]);
  const absent = rankRows(call, serp("widget guide", ["rival.test", "Bad Domain!"]), "acme.test")[0];
  expect(absent).toMatchObject({ rank: null, title: null, top: ["rival.test"], above: ["rival.test"] });
  const items = rankItems("acme", "2027-01-10", rows, { is_internal: true }, (k) => k, "2027-01-10T03:00:00.000Z");
  expect(items[0]).toMatchObject({
    name: "rank_row",
    uuid: "acme:rank_row:2027-01-10:VN:vi:widget tool",
    props: { is_internal: true, day: "2027-01-10", rank: 3, keyword: "widget tool" },
  });
});

test("pass: asks only for spare prepaid value, records what was checked, and stops for the day on a refusal", async () => {
  const bodies: Record<string, unknown>[] = [];
  let refuse = false;
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { queries: string[] };
    bodies.push(body);
    if (refuse)
      return Response.json(
        { ok: false, error: { code: "spend_limit", message: "no spare plan value right now" } },
        { status: 429 },
      );
    refuse = true; // the second call is refused
    return Response.json({
      ok: true,
      data: body.queries.flatMap((q) => serp(q, ["rival.test", "acme.test"])),
      meta: { coverage: "complete" },
    });
  }) as unknown as typeof fetch;
  const stateFile = join(tmp, "acme.rank.json");
  const run = () =>
    rankPass({
      backend: { url: "https://data.test", key: "k" },
      site: new URL("https://acme.test"),
      product: "acme",
      queue: QUEUE,
      queries: QUERIES,
      stateFile,
      seconds: 60,
      dryRun: false,
      fetch: fetchImpl,
      now: () => NOW,
    });
  const rows = await run();
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toMatchObject({
    queries: ["widget tool", "widget guide"],
    country: "vn",
    language: "vi",
    depth: 30,
    allow_redirect_urls: true,
    plan: "spare",
  });
  expect(rows.map((r: RankRow) => [r.keyword, r.rank])).toEqual([
    ["widget tool", 2],
    ["widget guide", 2],
  ]);
  const state = JSON.parse(readFileSync(stateFile, "utf8")) as { checked: Record<string, string> };
  expect(state.checked).toEqual({ "vn:vi:widget tool": "2027-01-10", "vn:vi:widget guide": "2027-01-10" });
  // the same day again: only what is still due is asked for
  refuse = false;
  bodies.length = 0;
  await run();
  expect(bodies.map((b) => b.queries)).toEqual([["acme widget"], ["how to widget"]]);
});

test("lock: one pass at a time on the machine; a second one waits, then gives up", async () => {
  const dir = join(tmp, "lock");
  const release = await rankLock(dir, 0);
  expect(release).not.toBeNull();
  expect(await rankLock(dir, 0, async () => {})).toBeNull();
  release?.();
  expect(existsSync(join(dir, "rank.lock"))).toBe(false);
  const again = await rankLock(dir, 0);
  expect(again).not.toBeNull();
  again?.();
});

test("briefing: what fell and rose against the check a week earlier, queue keywords not listed, sites above", () => {
  const row = (keyword: string, day: string, rank: number | null, extra: Record<string, unknown> = {}) => ({
    keyword,
    lang: "en",
    market: "US",
    depth: 30,
    source: "search",
    rank,
    day,
    top: JSON.stringify(["rival.test", "big.test", "acme.test"]),
    above: JSON.stringify(rank === null ? ["rival.test", "big.test"] : ["rival.test"]),
    ...extra,
  });
  const brief = rankBrief([
    row("fell kw", "2027-01-10", 9),
    row("fell kw", "2027-01-08", 6),
    row("fell kw", "2027-01-03", 4),
    row("rose kw", "2027-01-10", 12),
    row("rose kw", "2027-01-04", null),
    row("steady", "2027-01-10", 2),
    row("steady", "2027-01-03", 3),
    row("queued", "2027-01-09", null, { source: "queue", above: '["rival.test","<b>bad</b>"]' }),
  ]);
  expect(brief.checked).toBe("4 keywords (2027-01-09 to 2027-01-10); the site is listed for 3, on page one for 2");
  expect(brief.fell).toEqual(['"fell kw" (US): #4 -> #9 since 2027-01-03']);
  expect(brief.rose).toEqual(['"rose kw" (US): not in the top 30 -> #12 since 2027-01-04']);
  expect(brief.queue_not_listed).toEqual(['"queued" (US): not in the top 30 · top: rival.test, big.test, acme.test']);
  expect(brief.positions_11_30).toEqual(['"rose kw" (US): #12 · top: rival.test, big.test, acme.test']);
  expect(brief.sites_above).toEqual(["rival.test: above the site for 4 keywords"]);
  expect(String(rankBrief([]).note)).toContain("no live rank checks yet");
  expect(rankRowsSql(NOW)).toContain("event = 'rank_row'");
  expect(
    JSON.stringify(rankBrief(Array.from({ length: 400 }, (_, i) => row(`k${i}`, "2027-01-10", 15)))).length,
  ).toBeLessThan(2_500);
});
