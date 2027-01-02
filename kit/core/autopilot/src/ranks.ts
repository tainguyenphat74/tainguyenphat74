/**
 * Live ranks for the briefings of the `blog`, `keywords` and `growth` jobs: the search collector's `rank_row` events
 * (`scripts/search-rank.ts`: where the site stands today on the real result page of each tracked keyword in the
 * product's market, and which sites stand above it), cut to what a job decides from: keywords that fell or rose
 * against the check about a week earlier, queue keywords the site is not listed for, positions 11-30, and the sites
 * that stand above it most often. Search Console's numbers (section `search`) stay the source for impressions and
 * clicks; this adds the day's position, the keywords without impressions yet and the competitors.
 */
const DAY = 86_400_000;

/** The rank rows of the last 30 days, newest first. */
export function rankRowsSql(now = Date.now()): string {
  const p = (k: string) => `json_extract(props,'$.${k}')`;
  return `select ${p("keyword")} keyword, ${p("lang")} lang, ${p("market")} market, ${p("depth")} depth,
   ${p("source")} source, ${p("rank")} rank, ${p("day")} day, ${p("top")} top, ${p("above")} above
 from events where event = 'rank_row' and ts > ${now - 30 * DAY} order by ts desc limit 6000`;
}

export interface RankRead {
  keyword: string;
  lang?: string | null;
  market?: string | null;
  depth?: number | null;
  source?: string | null;
  rank?: number | null;
  day?: string | null;
  /** JSON arrays of site names, as watch returns nested props. */
  top?: string | string[] | null;
  above?: string | string[] | null;
}

const sites = (v: RankRead["top"]): string[] => {
  let list: unknown = v;
  if (typeof v === "string")
    try {
      list = JSON.parse(v);
    } catch {
      list = [];
    }
  return (Array.isArray(list) ? list : []).filter(
    (s): s is string => typeof s === "string" && /^[a-z0-9.-]{3,80}$/.test(s),
  );
};
const rankOf = (r: RankRead) => (r.rank === null || r.rank === undefined || !Number(r.rank) ? null : Number(r.rank));
const pos = (r: RankRead) => (rankOf(r) === null ? `not in the top ${Number(r.depth) || 10}` : `#${rankOf(r)}`);

/**
 * The briefing section. `list` caps each list (the growth job gets shorter ones). A keyword counts as fallen or
 * risen when it moved three or more places, or on or off the list, against its check closest to 7 days earlier.
 */
export function rankBrief(rows: RankRead[], list = 12): Record<string, unknown> {
  const by = new Map<string, RankRead[]>();
  for (const r of rows) {
    if (typeof r.keyword !== "string" || !r.day) continue;
    const k = `${r.market ?? ""}:${r.lang ?? ""}:${r.keyword}`;
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  const now: RankRead[] = [];
  const fell: { line: string; size: number }[] = [];
  const rose: { line: string; size: number }[] = [];
  const above = new Map<string, number>();
  for (const checks of by.values()) {
    checks.sort((a, b) => String(b.day).localeCompare(String(a.day)));
    const cur = checks[0] as RankRead;
    now.push(cur);
    for (const s of sites(cur.above)) above.set(s, (above.get(s) ?? 0) + 1);
    const at = Date.parse(String(cur.day));
    const before = checks
      .slice(1)
      .filter((c) => c.day !== cur.day)
      .sort(
        (a, b) =>
          Math.abs(at - Date.parse(String(a.day)) - 7 * DAY) - Math.abs(at - Date.parse(String(b.day)) - 7 * DAY),
      )[0];
    if (!before) continue;
    const depth = Number(cur.depth) || 10;
    const a = rankOf(before) ?? depth + 1;
    const b = rankOf(cur) ?? depth + 1;
    // a check that read fewer pages than the one before cannot say the site fell off
    if (rankOf(cur) === null && a > depth) continue;
    const line = `"${cur.keyword}" (${cur.market ?? "?"}): ${pos(before)} -> ${pos(cur)} since ${before.day}`;
    if (b - a >= 3) fell.push({ line, size: b - a });
    else if (a - b >= 3) rose.push({ line, size: a - b });
  }
  if (!now.length)
    return { note: "no live rank checks yet (the search collector's rank pass has not run or found no keywords)" };
  const days = now.map((r) => String(r.day)).sort();
  const named = (r: RankRead) => `"${r.keyword}" (${r.market ?? "?"})`;
  const tops = (r: RankRead) => sites(r.top).slice(0, 3).join(", ") || "?";
  const biggest = (l: { line: string; size: number }[]) =>
    l
      .sort((x, y) => y.size - x.size)
      .slice(0, list)
      .map((x) => x.line);
  const none = (l: string[], why: string) => (l.length ? l : why);
  const listed = now.filter((r) => rankOf(r) !== null);
  return {
    how:
      "live result pages in the product's market (the position on the check's day, not Search Console's 28-day " +
      "average over all countries): a page that fell needs a refresh, a queue keyword the site is not listed for " +
      "needs its page checked (indexed? does it answer the query better than `top`?), positions 11-30 are the " +
      "cheapest wins, and `sites_above` are the real competitors for these keywords",
    checked: `${now.length} keywords (${days[0]} to ${days[days.length - 1]}); the site is listed for ${listed.length}, on page one for ${listed.filter((r) => (rankOf(r) as number) <= 10).length}`,
    fell: none(biggest(fell), "none by 3+ places against the check a week earlier"),
    rose: none(biggest(rose), "none by 3+ places"),
    queue_not_listed: none(
      now
        .filter((r) => r.source === "queue" && rankOf(r) === null)
        .slice(0, list)
        .map((r) => `${named(r)}: ${pos(r)} · top: ${tops(r)}`),
      "none",
    ),
    positions_11_30: none(
      listed
        .filter((r) => (rankOf(r) as number) > 10)
        .sort((x, y) => (rankOf(x) as number) - (rankOf(y) as number))
        .slice(0, list)
        .map((r) => `${named(r)}: ${pos(r)} · top: ${tops(r)}`),
      "none",
    ),
    sites_above: none(
      [...above.entries()]
        .sort((x, y) => y[1] - x[1])
        .slice(0, Math.min(list, 10))
        .map(([s, n]) => `${s}: above the site for ${n} keywords`),
      "none",
    ),
  };
}
