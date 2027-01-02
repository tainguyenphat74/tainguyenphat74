import { parseFixes } from "./issues.ts";
import { kit } from "./kit.ts";
import type { Exec, Settings } from "./types.ts";

/**
 * A release ships every fix already merged before it, not only the run's own: a fix merged by a merge-only job, by
 * hand, or by a squash that dropped its `Fixes:` trailer stayed `fixed` on Watch for ever (the Hub's "fixed on main,
 * waiting for release" note expires after 30 days). After each successful release the runner asks Watch for the
 * product's issues in work state `fixed` and marks `released` each one whose recorded fix is an ancestor of the
 * released commit: the work state's commit, the merge commit of its PR, or a commit carrying `Fixes: <id>`.
 *
 * A product with several release targets ships one of them at a time (a website release leaves the API as it is). When
 * the release says which paths it shipped and which it left (`paths` of its result, or `record --fixes-paths`), a fix
 * whose commit touches only paths of targets left alone is not live: it stays `fixed` until its own target is
 * released (a website-only release once marked an API-only fix released).
 */
export interface ReleasePaths {
  shipped: string[];
  held: string[];
}

/** `paths` of a release result text (`$KIT_RESULT` as the journal kept it); undefined when it names none. */
export function releasePathsOf(result: string | null | undefined): ReleasePaths | undefined {
  try {
    const p = (JSON.parse(result || "{}") as { paths?: Partial<ReleasePaths> }).paths;
    const ok = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
    return p && ok(p.shipped) && ok(p.held) ? { shipped: p.shipped, held: p.held } : undefined;
  } catch {
    return undefined;
  }
}

const compile = (patterns: string[]) =>
  patterns.flatMap((p) => {
    try {
      return [new RegExp(p)];
    } catch {
      return [];
    }
  });

/**
 * True when the files of a fix commit belong only to targets the release left alone: at least one file matches a
 * `held` pattern and none matches a `shipped` one. Files no target names (shared code, docs) never hold a fix back.
 */
export function heldBack(files: string[], paths: ReleasePaths | undefined): boolean {
  if (!paths?.held.length || !files.length) return false;
  const shipped = compile(paths.shipped);
  const held = compile(paths.held);
  if (files.some((f) => shipped.some((r) => r.test(f)))) return false;
  return files.some((f) => held.some((r) => r.test(f)));
}
export interface FixedIssue {
  id: string;
  commit: string | null;
  pr_url: string | null;
}

/** How many commits of the released history are read for `Fixes:` trailers. */
export const TRAILER_DEPTH = 2000;

/** Issues of the product in Watch work state `fixed` (any status: a fix resolves the issue). Null = cannot tell. */
export async function fixedIssues(
  s: Settings,
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch,
): Promise<FixedIssue[] | null> {
  const base = s.watch.url?.replace(/\/+$/, "");
  const token = env[s.watch.readTokenEnv]?.trim() || env[s.watch.tokenEnv]?.trim();
  if (!base || !token) return null;
  const url = new URL(`${base}/v1/issues`);
  url.searchParams.set("project", s.watch.project);
  url.searchParams.set("work_state", "fixed");
  url.searchParams.set("status", "all");
  url.searchParams.set("limit", "500");
  const res = await fetcher(url, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) return null;
  type Row = { short_id?: string; work?: { state?: string | null; commit?: string | null; pr_url?: string | null } };
  // Watch answers with the list itself; `{ issues: [...] }` is read too. Any other shape is an error, never "no
  // issue": the sweep read `.issues` of a bare list and marked nothing released for weeks without a word.
  const j = (await res.json()) as Row[] | { issues?: unknown } | null;
  const list = Array.isArray(j) ? j : j && Array.isArray(j.issues) ? (j.issues as Row[]) : null;
  if (!list) throw new Error(`Watch /v1/issues answered neither a list nor { issues: [...] }`);
  return list
    .filter((i) => i.short_id && i.work?.state === "fixed")
    .map((i) => ({
      id: String(i.short_id).toUpperCase(),
      commit: i.work?.commit ?? null,
      pr_url: i.work?.pr_url ?? null,
    }));
}

/**
 * Issue ids of the `Fixes:` trailers in `git log --format=%x01%B%x02 --name-only` output; with `only`, of the commits
 * that touch a path it matches (a commit whose files git does not list, a merge, is left out then).
 */
export function fixesIn(log: string, only: RegExp | null): string[] {
  const ids: string[] = [];
  for (const entry of log.split("\x01")) {
    const [body, files = ""] = entry.split("\x02");
    if (!body?.trim()) continue;
    if (only && !files.split("\n").some((f) => f.trim() && only.test(f.trim()))) continue;
    for (const id of parseFixes(body)) if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * The `git log` call whose output `fixesIn` reads: file names as they are (a non-ASCII name is not quoted) and, for a
 * merge commit, the files it brought in against its first parent (by default git lists none for a merge).
 */
export const fixesLogArgs = (range: string): string[] => [
  "-c",
  "safe.directory=*",
  "-c",
  "core.quotePath=false",
  "log",
  "--format=%x01%B%x02",
  "--name-only",
  "--no-renames",
  "--diff-merges=first-parent",
  range,
];

/** Merge commit of a merged PR through the product's `kit forge`, null when unknown. */
export function prMergeCommit(s: Settings, exec: Exec, dir: string): (url: string) => Promise<string | null> {
  return async (url) => {
    const r = await kit(s, exec, dir, `forge pr view ${JSON.stringify(url)}`, 60).catch(() => null);
    const pr = (r?.data as { pr?: { mergeCommit?: string | null } } | undefined)?.pr;
    return r?.code === 0 && pr?.mergeCommit ? pr.mergeCommit : null;
  };
}

/**
 * Which of `issues` the release at `sha` ships, with the commit that proves it. Git runs in `dir`, which must hold
 * `sha`; a fix commit this checkout does not have is not shipped (it cannot be an ancestor of a commit it has).
 */
export async function shippedFixes(
  exec: Exec,
  dir: string,
  sha: string,
  issues: FixedIssue[],
  mergeCommitOf: (prUrl: string) => Promise<string | null> = async () => null,
  paths?: ReleasePaths,
  only?: RegExp | null,
  /**
   * Filled with the ids left `fixed`: their fix is in a target this release did not ship, or its files could not be
   * read (nothing says which target it is in).
   */
  heldOut?: string[],
  /**
   * The issue's own `Fixes:` trailer is looked at before the PR's merge commit (the run's own issues: a PR merged by
   * rebase has one tip for several fixes, and each trailer commit names the files of its own fix).
   */
  trailerFirst = false,
): Promise<{ id: string; commit: string }[]> {
  if (!issues.length || !/^[0-9a-f]{7,64}$/i.test(sha)) return [];
  const git = (args: string[]) => exec(["git", "-c", "safe.directory=*", ...args], { cwd: dir, timeoutS: 120 });
  const ancestor = async (c: string) =>
    /^[0-9a-f]{7,64}$/i.test(c) && (await git(["merge-base", "--is-ancestor", c, sha])).code === 0;
  // Trailers anywhere in the released history: every commit there is shipped by definition (newest first: the map
  // keeps an issue's newest trailer).
  const trailer = new Map<string, { hash: string; at: number }>();
  const log = await git(["log", `-n${TRAILER_DEPTH}`, "--format=%H%x01%ct%x01%B%x00", sha]);
  if (log.code === 0)
    for (const entry of log.stdout.split("\0")) {
      const [hash, at, body] = entry.trim().split("\x01");
      if (!hash || !body) continue;
      for (const id of parseFixes(body)) if (!trailer.has(id)) trailer.set(id, { hash, at: Number(at) || 0 });
    }
  /** Commit time of a commit this checkout has; null when it has not. */
  const timeOf = async (c: string) => {
    if (!/^[0-9a-f]{7,64}$/i.test(c)) return null;
    const r = await git(["show", "-s", "--format=%ct", `${c}^{commit}`]);
    return r.code === 0 && /^\d+$/.test(r.stdout.trim()) ? Number(r.stdout.trim()) : null;
  };
  const out: { id: string; commit: string }[] = [];
  /** The fix is in the released history; is it in a target this release shipped? (no `paths` = one target: yes) */
  const add = async (id: string, commit: string) => {
    if (paths?.held.length || only) {
      // files against the first parent: a merge commit names what it brought in, a squash what it changed; a root
      // commit has no parent and names every file it holds. NUL-separated: git quotes no name then.
      const r = await (async () => {
        const parent = await git(["rev-parse", "--verify", "--quiet", `${commit}^1`]);
        return parent.code === 0
          ? await git(["diff", "--name-only", "--no-renames", "-z", `${commit}^1`, commit])
          : await git(["diff-tree", "--root", "-r", "--no-renames", "--name-only", "-z", "--no-commit-id", commit]);
      })().catch((e) => ({ code: 1, stdout: "", stderr: e instanceof Error ? e.message : String(e) }));
      if (r.code !== 0) {
        heldOut?.push(id);
        // no file list = nothing says which target the fix is in: it stays `fixed`, the next release asks again
        console.error(
          `[release-sweep] ${id} stays fixed: the files of ${commit.slice(0, 12)} could not be read (${r.stderr.trim().slice(0, 200)})`,
        );
        return;
      }
      const files = r.stdout.split("\0").filter(Boolean);
      // `record --fixes-paths`: the release shipped these paths only; a fix elsewhere is not in it
      if (only && !files.some((f) => only.test(f))) return;
      if (heldBack(files, paths)) {
        heldOut?.push(id);
        console.error(
          `[release-sweep] ${id} stays fixed: ${commit.slice(0, 12)} is in a target this release left alone`,
        );
        return;
      }
    }
    out.push({ id, commit });
  };
  for (const i of issues) {
    const own = trailerFirst ? trailer.get(i.id) : undefined;
    if (own) {
      await add(i.id, own.hash);
      continue;
    }
    if (i.commit && (await ancestor(i.commit))) {
      await add(i.id, i.commit);
      continue;
    }
    const merged = i.pr_url ? await mergeCommitOf(i.pr_url).catch(() => null) : null;
    if (merged && (await ancestor(merged))) {
      await add(i.id, merged);
      continue;
    }
    const t = trailer.get(i.id);
    if (!t) continue;
    // a trailer older than the fix Watch recorded is an earlier fix of the same issue (it came back and was fixed
    // again): that one is not shipped yet. A trailer from the fix's squash or later counts (its commit is newer).
    const recorded = i.commit ? await timeOf(i.commit) : null;
    if (recorded !== null && t.at < recorded) continue;
    await add(i.id, t.hash);
  }
  return out;
}

/**
 * The run's own issues (the ones it fixed or resumed) that this release did NOT ship: their fix commit (the PR's merge
 * commit, else the newest `Fixes:` trailer in the released history) touches only targets the release left alone. An
 * issue whose fix commit is unknown is not held (the run says it fixed it). Without `paths` nothing is held. Never
 * throws: a failed look leaves the run's issues as they were.
 */
export async function heldOwnFixes(
  exec: Exec,
  dir: string,
  sha: string,
  ids: string[],
  prUrl: string | null,
  mergeCommitOf: ((prUrl: string) => Promise<string | null>) | undefined,
  paths: ReleasePaths | undefined,
): Promise<string[]> {
  if (!paths?.held.length || !ids.length) return [];
  const held: string[] = [];
  const issues = ids.map((id) => ({ id: id.toUpperCase(), commit: null, pr_url: prUrl }));
  // Two candidates name an own fix: the issue's own `Fixes:` trailer commit (a PR merged by rebase has one tip for
  // several fixes) and the PR's merge commit (a squash that lost the trailer, while an older trailer of the same issue
  // is still in the history). The issue is held when either one is in a target the release left alone.
  for (const trailerFirst of [true, false])
    try {
      await shippedFixes(exec, dir, sha, issues, mergeCommitOf, paths, null, held, trailerFirst);
    } catch (e) {
      // what was found held before the failure stays held; the rest keeps the run's word
      console.error(
        `[release-sweep] own issues not all checked against the release's targets: ${e instanceof Error ? e.message : e}`,
      );
    }
  return [...new Set(held)];
}

/** `fixedIssues` + `shippedFixes` for one release; never throws (a failed sweep never fails a release, it says why). */
export async function sweepReleased(
  s: Settings,
  exec: Exec,
  dir: string,
  sha: string,
  env: Record<string, string | undefined>,
  o: { fetcher?: typeof fetch; skip?: string[]; paths?: ReleasePaths; only?: RegExp | null } = {},
): Promise<{ id: string; commit: string }[]> {
  try {
    const skip = new Set((o.skip ?? []).map((x) => x.toUpperCase()));
    const fixed = (await fixedIssues(s, env, o.fetcher)) ?? [];
    return await shippedFixes(
      exec,
      dir,
      sha,
      fixed.filter((i) => !skip.has(i.id)),
      prMergeCommit(s, exec, dir),
      o.paths,
      o.only,
    );
  } catch (e) {
    // stderr: the run file and the unit's journal show it; stdout stays the caller's (JSON for `record`)
    console.error(`[release-sweep] not done, fixed issues keep their state: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}
