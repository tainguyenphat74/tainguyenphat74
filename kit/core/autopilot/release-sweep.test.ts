// release-sweep.ts: which `fixed` issues a release ships, against a real git history.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanResult } from "../rollout/src/release-result.ts";
import {
  fixedIssues,
  fixesIn,
  fixesLogArgs,
  heldBack,
  heldOwnFixes,
  releasePathsOf,
  shippedFixes,
} from "./src/release-sweep.ts";
import type { Settings } from "./src/types.ts";
import { realExec } from "./src/util.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "kit-sweep-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const git = (...args: string[]) => {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const commit = (msg: string) => {
  git("commit", "-q", "--allow-empty", "-m", msg);
  return git("rev-parse", "HEAD");
};

test("ships fixes by work-state commit, PR merge commit or trailer; never a commit after or beside the release", async () => {
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  const byCommit = commit("fix: a");
  const byPr = commit("fix: b (#4)");
  commit("fix: c (#5)\n\nFixes: ACME-3, ACME-9");
  const release = commit("release: 1.2.0");
  const after = commit("fix: d");
  git("checkout", "-q", "-b", "side", byCommit);
  const beside = commit("fix: e");
  const issues = [
    { id: "ACME-1", commit: byCommit, pr_url: null },
    { id: "ACME-2", commit: null, pr_url: "https://git.example/acme/app/pulls/4" },
    { id: "ACME-3", commit: null, pr_url: null },
    { id: "ACME-4", commit: after, pr_url: null },
    { id: "ACME-5", commit: beside, pr_url: "https://git.example/acme/app/pulls/6" },
    { id: "ACME-6", commit: "e".repeat(40), pr_url: null },
  ];
  const merges: Record<string, string> = {
    "https://git.example/acme/app/pulls/4": byPr,
    "https://git.example/acme/app/pulls/6": beside,
  };
  const got = await shippedFixes(realExec, dir, release, issues, async (u) => merges[u] ?? null);
  expect(got).toEqual([
    { id: "ACME-1", commit: byCommit },
    { id: "ACME-2", commit: byPr },
    { id: "ACME-3", commit: expect.stringMatching(/^[0-9a-f]{40}$/) },
  ]);
  expect(await shippedFixes(realExec, dir, "not-a-sha", issues)).toEqual([]);
});

test("a trailer older than the fix Watch recorded is an earlier fix of that issue: not shipped by this release", async () => {
  // F2 accepted-open item: a stale `Fixes:` trailer must not report a later fix as shipped
  const d = realpathSync(mkdtempSync(join(tmpdir(), "kit-sweep2-")));
  try {
    const g = (at: number, ...args: string[]) => {
      const date = `@${1_700_000_000 + at} +0000`;
      const r = spawnSync("git", args, {
        cwd: d,
        encoding: "utf8",
        env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    const c = (at: number, msg: string) => {
      g(at, "commit", "-q", "--allow-empty", "-m", msg);
      return g(at, "rev-parse", "HEAD");
    };
    g(0, "init", "-q", "-b", "main");
    g(0, "config", "user.email", "t@example.com");
    g(0, "config", "user.name", "t");
    c(1_000, "fix: first try (#1)\n\nFixes: ACME-7");
    const base = c(2_000, "release: 1.0");
    // ACME-7 came back; its new fix is on a branch (recorded by Watch), not merged
    g(3_000, "checkout", "-q", "-b", "again");
    const again = c(3_000, "fix: second try");
    // ACME-8: fixed on a branch, then squash-merged with its trailer (the squash is newer than the branch commit)
    g(3_100, "checkout", "-q", "-b", "eight", base);
    const branch8 = c(3_100, "fix: eight");
    g(3_200, "checkout", "-q", "main");
    c(3_200, "fix: eight (#3)\n\nFixes: ACME-8");
    const release = c(4_000, "release: 1.1");
    const got = await shippedFixes(realExec, d, release, [
      { id: "ACME-7", commit: again, pr_url: null },
      { id: "ACME-8", commit: branch8, pr_url: null },
    ]);
    expect(got.map((x) => x.id)).toEqual(["ACME-8"]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("reads only `fixed` issues of the product with the read token; no url or token = cannot tell", async () => {
  const s = {
    watch: { url: "http://watch.test/", project: "acme", tokenEnv: "W", readTokenEnv: "R" },
  } as unknown as Settings;
  let seen = "";
  const fetcher = (async (url: URL, init?: RequestInit) => {
    seen = `${url} ${new Headers(init?.headers).get("authorization")}`;
    // the shape Watch really answers with: the list itself
    return Response.json([
      { short_id: "ACME-1", work: { state: "fixed", commit: "abc1234", pr_url: null } },
      { short_id: "ACME-2", work: { state: "released", commit: "abc1234" } },
    ]);
  }) as unknown as typeof fetch;
  expect(await fixedIssues(s, { R: "rt", W: "wt" }, fetcher)).toEqual([
    { id: "ACME-1", commit: "abc1234", pr_url: null },
  ]);
  // a wrapped list is read too; any other shape is an error, never "no issue" (nothing was marked released for weeks)
  const wrapped = (async () => Response.json({ issues: [{ short_id: "acme-3", work: { state: "fixed" } }] })) as never;
  expect(await fixedIssues(s, { R: "rt" }, wrapped)).toEqual([{ id: "ACME-3", commit: null, pr_url: null }]);
  const odd = (async () => Response.json({ items: [] })) as never;
  await expect(fixedIssues(s, { R: "rt" }, odd)).rejects.toThrow("neither a list nor");
  expect(seen).toBe("http://watch.test/v1/issues?project=acme&work_state=fixed&status=all&limit=500 Bearer rt");
  expect(await fixedIssues(s, {}, fetcher)).toBeNull();
});

test("a release of one target leaves the fix of another target `fixed`; shared files and no target info ship as before", async () => {
  // a website-only release once marked an API-only fix released: the fix is in the released history, not in production
  const d = realpathSync(mkdtempSync(join(tmpdir(), "kit-sweep3-")));
  try {
    const g = (...args: string[]) => {
      const r = spawnSync("git", args, { cwd: d, encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    const change = (file: string, msg: string) => {
      mkdirSync(join(d, file, ".."), { recursive: true });
      writeFileSync(join(d, file), msg);
      g("add", "-A");
      g("commit", "-q", "-m", msg);
      return g("rev-parse", "HEAD");
    };
    g("init", "-q", "-b", "main");
    g("config", "user.email", "t@example.com");
    g("config", "user.name", "t");
    change("README.md", "init");
    const api = change("server/a.ts", "fix: api only");
    const web = change("web/b.ts", "fix: web only");
    const both = change("util/c.ts", "fix: shared code");
    change("server/d.ts", "fix: api by trailer\n\nFixes: ACME-4");
    const release = change("web/e.ts", "web: release me\n\nFixes: ACME-5");
    const issues = [
      { id: "ACME-1", commit: api, pr_url: null },
      { id: "ACME-2", commit: web, pr_url: null },
      { id: "ACME-3", commit: both, pr_url: null },
      { id: "ACME-4", commit: null, pr_url: null },
      { id: "ACME-5", commit: null, pr_url: null },
    ];
    const ids = async (paths?: { shipped: string[]; held: string[] }) =>
      (await shippedFixes(realExec, d, release, issues, undefined, paths)).map((x) => x.id);
    // the website was released, the API left alone
    expect(await ids({ shipped: ["^web/"], held: ["^server/"] })).toEqual(["ACME-2", "ACME-3", "ACME-5"]);
    // the API's own release ships its fixes
    expect(await ids({ shipped: ["^server/"], held: ["^web/"] })).toEqual(["ACME-1", "ACME-3", "ACME-4"]);
    // one target, or a release that says nothing about paths: everything in the history, as before
    expect(await ids()).toEqual(["ACME-1", "ACME-2", "ACME-3", "ACME-4", "ACME-5"]);
    expect(await ids({ shipped: ["^web/", "^server/"], held: [] })).toHaveLength(5);
    // `record --commit --release --fixes-paths`: the sweep of earlier fixes keeps to the shipped paths too
    const onlyWeb = await shippedFixes(realExec, d, release, issues, undefined, undefined, /^web\//);
    expect(onlyWeb.map((x) => x.id)).toEqual(["ACME-2", "ACME-5"]);
    // `record --fixes-from <range> --fixes-paths`: trailers of the commits that touch the shipped target only
    const log = g("log", "--format=%x01%B%x02", "--name-only", `${both}..${release}`);
    expect(fixesIn(log, null).sort()).toEqual(["ACME-4", "ACME-5"]);
    expect(fixesIn(log, /^web\//)).toEqual(["ACME-5"]);
    expect(fixesIn(log, /^server\//)).toEqual(["ACME-4"]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("held back = files only in targets left alone; the paths come from the release result", () => {
  const paths = { shipped: ["^web/"], held: ["^server/", "["] };
  expect(heldBack(["server/a.ts"], paths)).toBe(true);
  expect(heldBack(["server/a.ts", "docs/x.md"], paths)).toBe(true);
  expect(heldBack(["server/a.ts", "web/b.ts"], paths)).toBe(false);
  expect(heldBack(["docs/x.md"], paths)).toBe(false);
  expect(heldBack([], paths)).toBe(false);
  expect(heldBack(["server/a.ts"], undefined)).toBe(false);
  expect(releasePathsOf('{"state":"live","paths":{"shipped":["^web/"],"held":["^server/"]}}')).toEqual({
    shipped: ["^web/"],
    held: ["^server/"],
  });
  expect(releasePathsOf('{"state":"live"}')).toBeUndefined();
  expect(releasePathsOf('{"paths":{"shipped":"x","held":[]}}')).toBeUndefined();
  expect(releasePathsOf("not json")).toBeUndefined();
  expect(releasePathsOf("")).toBeUndefined();
});

test("the run's own issues, a root commit, a merge commit and a non-ASCII path get the same target check", async () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "kit-sweep4-")));
  try {
    const g = (...args: string[]) => {
      const r = spawnSync("git", args, { cwd: d, encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    const put = (file: string, text: string) => {
      mkdirSync(join(d, file, ".."), { recursive: true });
      writeFileSync(join(d, file), text);
      g("add", "-A");
    };
    const save = (msg: string) => (g("commit", "-q", "-m", msg), g("rev-parse", "HEAD"));
    g("init", "-q", "-b", "main");
    g("config", "user.email", "t@example.com");
    g("config", "user.name", "t");
    // the root commit is an API-only fix
    put("server/a.ts", "1");
    const root = save("fix: api\n\nFixes: ACME-1");
    // a fix in a file with a non-ASCII name under web/
    put("web/caf\u00e9.ts", "1");
    const accent = save("fix: web\n\nFixes: ACME-2");
    // a merge commit that brings an API-only fix in from a branch
    g("checkout", "-q", "-b", "side");
    put("server/b.ts", "1");
    save("api work");
    g("checkout", "-q", "main");
    g("merge", "-q", "--no-ff", "-m", "Merge api work\n\nFixes: ACME-3", "side");
    const merge = g("rev-parse", "HEAD");
    const paths = { shipped: ["^web/"], held: ["^server/"] };
    const issues = [
      { id: "ACME-1", commit: root, pr_url: null },
      { id: "ACME-2", commit: accent, pr_url: null },
      { id: "ACME-3", commit: merge, pr_url: null },
      // a commit this checkout cannot read the files of is not marked: nothing says which target it is in
      { id: "ACME-4", commit: null, pr_url: null },
    ];
    // a website release: the root API fix and the merged API fix stay, the accented web file ships
    expect(await shippedFixes(realExec, d, merge, issues, undefined, paths)).toEqual([
      { id: "ACME-2", commit: accent },
    ]);
    // an API release ships the other two
    const api = { shipped: ["^server/"], held: ["^web/"] };
    expect((await shippedFixes(realExec, d, merge, issues, undefined, api)).map((f) => f.id)).toEqual([
      "ACME-1",
      "ACME-3",
    ]);
    // `record --fixes-paths`: the same answers from the filter alone, root commit and merge included
    expect((await shippedFixes(realExec, d, merge, issues, undefined, undefined, /^web\//)).map((f) => f.id)).toEqual([
      "ACME-2",
    ]);
    expect(
      (await shippedFixes(realExec, d, merge, issues, undefined, undefined, /^server\//)).map((f) => f.id),
    ).toEqual(["ACME-1", "ACME-3"]);
    // the run's own issues on a website release: the ones whose fix is API-only are held, an unknown fix is not
    expect(
      await heldOwnFixes(realExec, d, merge, ["acme-1", "ACME-2", "ACME-3", "ACME-7"], null, undefined, paths),
    ).toEqual(["ACME-1", "ACME-3"]);
    expect(await heldOwnFixes(realExec, d, merge, ["ACME-1"], null, undefined, undefined)).toEqual([]);
    // a PR merged by rebase has ONE tip for several fixes: each issue is judged by its own trailer commit, not by
    // the PR's merge commit (here the web fix, which alone would release the API fix too)
    const tip = async () => accent;
    expect(
      await heldOwnFixes(realExec, d, merge, ["ACME-1", "ACME-2"], "https://git.example/pulls/9", tip, paths),
    ).toEqual(["ACME-1"]);
    // ... and the other way round: an OLD trailer of an issue (its earlier web fix) does not release the issue when
    // the PR that fixed it now merged as an API-only commit without a trailer
    const apiTip = async () => root;
    expect(await heldOwnFixes(realExec, d, merge, ["ACME-2"], "https://git.example/pulls/9", apiTip, paths)).toEqual([
      "ACME-2",
    ]);
    // a file lookup that throws holds that issue and the others are still looked at
    const throwing: typeof realExec = async (argv, o) => {
      if (argv.includes("diff-tree")) throw new Error("spawn failed");
      return realExec(argv, o);
    };
    expect(await heldOwnFixes(throwing, d, merge, ["ACME-1", "ACME-3"], null, undefined, paths)).toEqual([
      "ACME-1",
      "ACME-3",
    ]);
    // a fix whose files cannot be read is held (nothing says which target it is in), also when a later step throws
    const broken: typeof realExec = async (argv, o) =>
      argv.includes("diff-tree")
        ? { code: 128, stdout: "", stderr: "fatal: bad object", timedOut: false }
        : realExec(argv, o);
    expect(await heldOwnFixes(broken, d, merge, ["ACME-1", "ACME-2"], null, undefined, paths)).toEqual(["ACME-1"]);
    // the trailer list of `record --fixes-from`: merge commits name their files, non-ASCII names are not quoted
    const log = spawnSync("git", fixesLogArgs(root + ".." + merge), { cwd: d, encoding: "utf8" }).stdout;
    expect(fixesIn(log, /^server\//)).toEqual(["ACME-3"]);
    expect(fixesIn(log, /^web\/caf\u00e9/)).toEqual(["ACME-2"]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("the journal copy of a release result clips long patterns: decisions read the paths as the command wrote them", () => {
  const long = `^(${"server/".repeat(90)}x)`;
  const result = { state: "live" as const, paths: { shipped: ["^web/"], held: [long] } };
  const journal = JSON.stringify(cleanResult(result));
  expect(releasePathsOf(journal)?.held[0]).not.toBe(long);
  expect(releasePathsOf(JSON.stringify({ paths: result.paths }))?.held[0]).toBe(long);
});
