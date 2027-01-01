import { join } from "node:path";
import { runnerWords } from "../../cli/src/release/reason.ts";
import { askOf, environmental, housekeepingOnly, NEXT_RUN } from "./asks.ts";
import { toCron } from "./config.ts";
import { nextFiring, parseCron } from "./fleet/cron.ts";
import { queueTransition } from "./issues.ts";
import { kit } from "./kit.ts";
import type { Ledger } from "./ledger.ts";
import { WORDS } from "./locale.ts";
import { closeDecision, queueRunEvent } from "./outbox.ts";
import { TO_DIGEST } from "./signal.ts";
import { runCommand } from "./trigger.ts";
import { atLeast, lowest, runTrust, type Trust } from "./trust/table.ts";
import type { Exec, RunRecord, Settings } from "./types.ts";
import { JOB_KINDS, type JobKind } from "./types.ts";
import { shell } from "./util.ts";

/**
 * The follow-up job's work list (self-handling, `asks.ts`): runs of the product's other jobs that were handed to it
 * and are not settled yet (no `<run_id>.closed` or `<run_id>.unsettled` row).
 * - `retry`: an environmental failure; the job is re-run once, no agent session.
 * - `fix`: a real failure; one agent session fixes the cause, then the job is re-run (result.json `rerun`).
 * - `operator`: an ask that is not the owner's; the agent session does it with the host's permissions.
 * An ask a runner recorded before self-handling (no `handoff`, the hub still shows it as waiting) is an `operator`
 * task too unless it is owner-tagged: that is how open asks are re-classified once the host turns the job on.
 */
export type TaskType = "retry" | "fix" | "operator";

/**
 * Job kinds that act on a real signal (`autopilot.md` rule 18): a user's bug, report or outage, and the release that
 * ships its fix. Only their ASKS get an agent session from the follow-up job (one attempt): an ask of any other job
 * (feature, growth, insights, blog, custom jobs) is a proposal and goes to the owner's daily digest (`toDigest`). A
 * FAILURE of any job is agent work, once per cause: a red job nobody works on came back every day.
 * `adhoc` = work a person handed over (`record --ask`).
 */
export const SIGNAL_KINDS: ReadonlySet<string> = new Set(["bugfix", "support", "release", "adhoc"]);
export interface Task {
  run: RunRecord;
  type: TaskType;
  /** Why it went to the digest instead of an agent session (shown there), when not the default reason. */
  why?: string;
  /**
   * With `retry`: the change was refused for its content, so its own job resumes it with one fix session under its own
   * profile first (`KIT_RESUME_FIX`), never the same commit again.
   */
  refit?: boolean;
  /** The forge says its change is merged: what fails is the release of the base (`followupPrep` asks before a session). */
  merged?: boolean;
}

/**
 * Trust of a ledger row that has none recorded (rows of an older runner): a person's `record --ask` (`adhoc`) is the
 * operator, a known kind its table trust (`trust/table.ts`), anything else untrusted.
 */
export function kindTrust(r: Pick<RunRecord, "kind">): Trust {
  if (r.kind === "adhoc") return "operator";
  return (JOB_KINDS as readonly string[]).includes(r.kind) ? runTrust({ kind: r.kind as JobKind }).trust : "untrusted";
}

/**
 * Lineage of a follow-up task (standard `security.md`): the trust recorded on the run it comes from. The fix of a red
 * base branch works on the base, not on that run's change: internal.
 */
export function taskTrust(t: Task): Trust {
  if (ofBase(t)) return "internal";
  return lowest(t.run.trust || kindTrust(t.run));
}

/**
 * A task about the base branch, not about its run's change: a red base, or a merged change whose release or verify failed
 * (its content passed the merge decision and is the base now, `security.md` rules 4 and 9). The session works on
 * the base and gets the runner's own words only.
 */
const ofBase = (t: Task): boolean =>
  isParkedRed(t.run) ||
  (t.type === "fix" && t.run.outcome === "human_needed" && t.run.detail.startsWith("product on hold since ")) ||
  (t.type === "fix" && !!t.merged);

/** Failures after the merge decision: of the open change (a controller refused it) or, once merged, of the base. */
const UNRELEASED = new Set(["deploy_failed", "verify_failed"]);

/** A task whose lineage is below internal: no follow-up session with the host's permissions works on it. */
export const tainted = (t: Task): boolean => !atLeast(taskTrust(t), "internal");

const DAY = 86_400_000;
/** Repairs of a red base that did not make it green, per product and 24 h, before no further one is started. */
const RED_FIXES_PER_DAY = 2;
const redGivenUp = (r: RunRecord) => r.run_id.endsWith(".unsettled") && r.outcome === "base_red";
const synthetic = (r: RunRecord) => r.kind === "decision" || r.run_id.includes(".");
const counted = (r: RunRecord) => !synthetic(r) && r.status !== "skipped" && r.status !== "running";
/** An ask a run left before the follow-up job took it (recorded without `handoff`, or `next_run`). */
const legacyWaits = (r: RunRecord) =>
  r.status !== "skipped" && (r.outcome === "human_needed" || (!!r.action && !housekeepingOnly(r)));

/** A run parked on a red base branch (pipeline `redBase`): skipped now, resumed once the base is green. */
export const isParkedRed = (r: Pick<RunRecord, "status" | "outcome">) =>
  r.status === "skipped" && r.outcome === "base_red";
/** The red base commit a `base_red` detail names (`... is red without this change at <sha> ...`). */
export const redSha = (detail: string): string | null =>
  /\bred without this change at ([0-9a-f]{7,40})\b/.exec(detail)?.[1] ?? null;

export function openTasks(
  ledger: Ledger,
  s: Settings,
  now = Date.now(),
  sinceMs = now - 7 * DAY,
): { tasks: Task[]; superseded: RunRecord[]; digest: Task[] } {
  const runs = ledger.listRuns(sinceMs, 3000, s.product); // newest first
  const ids = new Set(runs.map((r) => r.run_id));
  const all: Task[] = [];
  const superseded: RunRecord[] = [];
  const settledRun = (id: string) => ids.has(`${id}.closed`) || ids.has(`${id}.unsettled`);
  // red base commits a follow-up already took (one fix of the base per red commit, whichever job was parked on it)
  const redTaken = new Set(
    runs.filter((r) => isParkedRed(r) && settledRun(r.run_id)).map((r) => redSha(r.detail) ?? r.run_id),
  );
  const parked = new Set<string>();
  for (const r of runs) {
    // a live-chat research run answers one user; the responder handles its failure (owner escalation), not this job
    if (synthetic(r) || r.kind === "followup" || r.kind === "support-research" || r.status === "running") continue;
    // older parked rows of a job are earlier retries of the same change: only its newest one is a task
    const newestParked = isParkedRed(r) && !parked.has(r.job);
    if (isParkedRed(r)) parked.add(r.job);
    if (settledRun(r.run_id)) continue;
    const later = runs.filter((x) => x.job === r.job && x.started_at > r.started_at && counted(x));
    // A change parked because the base branch is red (`skipped/base_red`, resumed by `autopilot retry`) waits for
    // someone to make the base green: without a task nobody did, and the retries idled for 6 h until the run failed.
    // One `fix` task per red base commit: the session repairs the base, then the parked PR is resumed.
    if (isParkedRed(r)) {
      const sha = redSha(r.detail) ?? r.run_id;
      if (!newestParked || later.length || redTaken.has(sha)) continue;
      // a base that stays red under one repair after another is shown (its parked runs fail after 6 h), never a loop
      if (runs.filter((x) => redGivenUp(x) && x.started_at > now - DAY).length >= RED_FIXES_PER_DAY) continue;
      redTaken.add(sha);
      all.push({ run: r, type: "fix" });
      continue;
    }
    if (r.handoff === "retry" || r.handoff === "followup") {
      if (r.status === "ok") all.push({ run: r, type: "operator" });
      // a newer run of the job already tried again: this failure is history (the newer one speaks for the job)
      else if (later.length) superseded.push(r);
      // judged again: an older runner read a lock path in the command line as a held lock and wrote `retry`
      else all.push({ run: r, type: r.handoff === "retry" && environmental(r) ? "retry" : "fix" });
    } else if ((!r.handoff || r.handoff === NEXT_RUN) && legacyWaits(r) && askOf(r) !== "owner") {
      // also an ask handed to the job's next run while the follow-up job was off (`next_run`)
      // only the job's newest decision is waiting on the hub (a later ok or asking run replaced it)
      if (later.some((x) => x.status === "ok" || legacyWaits(x))) continue;
      all.push({ run: r, type: "operator" });
    }
  }
  all.reverse(); // oldest first
  const agentWork = (t: Task) => t.type !== "operator" || SIGNAL_KINDS.has(t.run.kind);
  // Lineage (standard `security.md`): a task that comes from a run fed by outsiders' text never gets the operator
  // session. Its ask goes to the digest; its failure stays with its own job, under that job's own profile: resumed with a
  // fix session when a release refused its open change (`refit`), else run again.
  const work: Task[] = [];
  const digest = all.filter((t) => !agentWork(t));
  for (const t of all.filter(agentWork)) {
    if (!tainted(t) || t.type === "retry") work.push(t);
    else if (t.type === "fix")
      work.push({ ...t, type: "retry", refit: UNRELEASED.has(t.run.outcome) && !!t.run.pr_url });
    else
      digest.push({
        ...t,
        why: "tainted: the ask comes from outsiders' input; decision deny session: no host session for it",
      });
  }
  return { tasks: work, superseded, digest };
}

/**
 * A task of a job that does not act on a real signal: no agent session. One `<run_id>.unsettled` row (zero cost)
 * takes it off the work list; the product's daily digest lists it once (`report.ts` `digestAsks`). A failed run
 * keeps its failure (`failed`), an ask stays `ok` with the ask in `detail`. Idempotent.
 */
export function toDigest(ledger: Ledger, s: Settings, task: Task, now = Date.now()): RunRecord {
  const r = task.run;
  const id = `${r.run_id}.unsettled`;
  const existing = ledger.getRun(id);
  if (existing) return existing;
  const what = task.type === "operator" ? r.action || r.detail : r.detail || `${r.status}/${r.outcome}`;
  // What a security run could not finish is the input of the job's next run (its precheck opens a session for a
  // leftover, `openAsks` puts it in the prompt), not a digest line nobody works on. A tainted ask stays a digest line.
  const next = task.type === "operator" && r.kind === "security" && !task.why && !!r.action;
  const row: RunRecord = {
    ...r,
    run_id: id,
    host: s.host,
    model: null,
    status: task.type === "operator" ? "ok" : "failed",
    outcome: next ? "handed_off" : TO_DIGEST,
    detail: next
      ? "left over by the security run: input of the job's next run"
      : `not agent work (${task.why ?? `${r.kind} is not a signal job`}): ${what}`.slice(0, 1000),
    started_at: now,
    ended_at: now,
    timeout_s: 0,
    sessions: 0,
    turns: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_usd: 0,
    phases: {},
    summary: (r.summary || what).slice(0, 300),
    action: next ? r.action.slice(0, 2000) : "",
    handoff: next ? NEXT_RUN : "",
  };
  ledger.upsertRun(row);
  queueRunEvent(ledger, s, row);
  return row;
}

/**
 * The follow-up job tried and the task is still open: one `<run_id>.unsettled` row under the task's own job
 * (`failed`, zero cost), so the hub shows that job as failing with the reason, and the task leaves the work list
 * (one attempt per task: no agent loop on something it cannot do). Idempotent.
 */
export function markUnsettled(
  ledger: Ledger,
  s: Settings,
  task: Task,
  note: string,
  now = Date.now(),
  outcome?: string,
): RunRecord {
  const r = task.run;
  const id = `${r.run_id}.unsettled`;
  const row: RunRecord = ledger.getRun(id) ?? {
    ...r,
    run_id: id,
    host: s.host,
    model: null,
    status: "failed",
    outcome: outcome ?? (task.type === "operator" ? "followup_left" : r.outcome || "failed"),
    detail: note.slice(0, 1000),
    started_at: now,
    ended_at: now,
    timeout_s: 0,
    sessions: 0,
    turns: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_usd: 0,
    phases: {},
    summary: (r.summary || note).slice(0, 300),
    action: "",
    handoff: "",
  };
  ledger.upsertRun(row);
  queueRunEvent(ledger, s, row);
  return row;
}

/** Hand-offs of one job's leftovers within this window before the next one is shown as a failure of the job. */
export const HANDOFF_LIMIT = 2;
const HANDOFF_WINDOW = 3 * DAY;

/**
 * An ask the hub's self-heal sent (`hub-heal:<job>`): the red item it is about stays on the hub by itself, says its
 * fixer ended without clearing it and gets the next fixer. Its leftover is never a second failure on the same page.
 */
const fromHubHeal = (r: RunRecord | null) => !!r && r.kind === "adhoc" && /\bhub-heal:[A-Za-z0-9_-]+/.test(r.action);

/**
 * Issues the follow-up session cannot take further before a known time (result.json `waits`): each is `blocked` with
 * that time (`eta`) and the reason in Watch, under the job that took it (its newest run naming the issue), so the hub
 * shows the wait with its date and the fix loop leaves it alone until then. Only issues of this product.
 */
export function bookChecks(ledger: Ledger, s: Settings, rec: RunRecord, now = Date.now()): void {
  const waits = (rec.followup?.waits ?? []).filter(
    (w) => w.issue.slice(0, w.issue.lastIndexOf("-")) === s.watch.project.toUpperCase(),
  );
  if (!waits.length) return;
  const runs = ledger.listRuns(now - 30 * DAY, 3000, s.product); // newest first
  for (const w of waits) {
    const took = runs.find((r) => !synthetic(r) && r.kind !== "followup" && r.issues.includes(w.issue));
    queueTransition(ledger, s, { run_id: rec.run_id, job: took?.job ?? rec.job }, w.issue, "blocked", {
      note: `waits for a check at ${w.until}: ${w.note}`,
      eta: w.until,
      ...(took ? {} : { force: true }),
    });
  }
}

/**
 * The follow-up session could not finish an ask that is not the owner's (wait for a release, a busy build host, a
 * check to repeat later): the leftover goes to the task's own job, whose next run gets it in its prompt (`openAsk`).
 * One `<run_id>.unsettled` row, `ok` with handoff `next_run` and the leftover as its `action`, so the hub shows the
 * job healthy instead of failing on a wait. Only when the same job's leftovers were already handed on
 * `HANDOFF_LIMIT` times within three days is it a real failure of the job (`markUnsettled`, `followup_stuck`), so a
 * leftover that nobody can finish still reaches the hub. An ask of the hub's self-heal never counts here
 * (`fromHubHeal`). Idempotent.
 */
export function handOff(
  ledger: Ledger,
  s: Settings,
  task: Task,
  leftover: string,
  note: string,
  now = Date.now(),
): RunRecord {
  const r = task.run;
  const id = `${r.run_id}.unsettled`;
  const existing = ledger.getRun(id);
  if (existing) return existing;
  const earlier = ledger
    .listRuns(now - HANDOFF_WINDOW, 3000, s.product)
    .filter(
      (x) =>
        x.job === r.job &&
        x.run_id.endsWith(".unsettled") &&
        x.outcome === "handed_off" &&
        !fromHubHeal(ledger.getRun(x.run_id.slice(0, -".unsettled".length))),
    );
  if (earlier.length >= HANDOFF_LIMIT && !fromHubHeal(r))
    return markUnsettled(
      ledger,
      s,
      task,
      `${note} (handed on ${earlier.length} times in 3 days)`,
      now,
      "followup_stuck",
    );
  const row: RunRecord = {
    ...r,
    run_id: id,
    host: s.host,
    model: null,
    status: "ok",
    outcome: "handed_off",
    detail: note.slice(0, 500),
    started_at: now,
    ended_at: now,
    timeout_s: 0,
    sessions: 0,
    turns: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_usd: 0,
    phases: {},
    summary: (r.summary || note).slice(0, 300),
    action: leftover.slice(0, 2000),
    handoff: NEXT_RUN,
  };
  ledger.upsertRun(row);
  queueRunEvent(ledger, s, row);
  return row;
}

export function settle(ledger: Ledger, s: Settings, task: Task, note: string, now = Date.now()) {
  return closeDecision(ledger, s, task.run.run_id, note, now);
}

/**
 * Re-run a job of the product through its own runner (pinned or vendored, with its kit.config and locks), as
 * the scheduler would. Its own run row and report follow the normal rules: a second failure right after the one it
 * retries is not handed off again, so the hub shows it.
 * The host's env files (`KIT_ENV_FILES`, colon-separated, exported by the scheduler shim) are read again first: a fix
 * the session made in a runner env file must reach the re-run, not the values this process started with (a blog
 * job's re-run inherited the old wrapper path and failed again right after a "fixed" close).
 */
export async function rerunJob(
  s: Settings,
  exec: Exec,
  jobId: string,
  timeoutS: number,
  env: Record<string, string | undefined> = process.env,
  resume?: string,
  /**
   * `fixed`: a session worked on the cause, so a commit refused before may be released once more (`KIT_RELEASE_AGAIN`).
   * `refit`: the resumed job gives its own session the refusal to fix first (`KIT_RESUME_FIX`).
   */
  how: "" | "fixed" | "refit" = "",
): Promise<RerunResult> {
  const main = join("kit", "core", "autopilot", "src", "main.ts");
  const files = (env.KIT_ENV_FILES ?? "").split(":").filter(Boolean);
  const reload = files.length ? `set -a; ${files.map((f) => `. ${shellQuote(f)}`).join("; ")}; set +a; ` : "";
  const again = resume ? ` --resume ${shellQuote(resume)}` : "";
  const cmd = env.KIT_PIN
    ? runCommand(s, ["run", jobId, ...(resume ? ["--resume", resume] : []), "--json"], env)
    : shell(`${reload}bun ${main} run ${jobId}${again} --json`);
  const r = await exec(cmd, {
    cwd: s.repoDir,
    env: {
      KIT_AUTOPILOT_RERUN: "1",
      KIT_RELEASE_AGAIN: how === "fixed" ? "1" : "",
      KIT_RESUME_FIX: how === "refit" ? "1" : "",
    },
    timeoutS,
  });
  const ended = rerunOutcome(r.stdout);
  // the re-run's own detail says why; the raw end of its JSON line was half a report
  return { code: r.code, tail: ended.detail || `${r.stdout}${r.stderr}`.trim().slice(-300), ...ended };
}

export interface RerunResult {
  code: number;
  tail: string;
  /** The re-run's own run id, status and outcome from its `--json` line (null when it printed none). */
  runId: string | null;
  status: string | null;
  outcome: string | null;
  /** The re-run's own detail (its reason included), "" when it printed none. */
  detail?: string;
  /** The re-run ended with its change held on the PR by the decision layer (`held: ...` detail): no proof. */
  held?: boolean;
}

const shellQuote = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;

/** The last `--json` line of `autopilot run`: `{status, data: {run_id, run_status, outcome}}`. */
export function rerunOutcome(stdout: string): Pick<RerunResult, "runId" | "status" | "outcome" | "held" | "detail"> {
  for (const line of stdout.trim().split("\n").reverse()) {
    try {
      const j = JSON.parse(line) as {
        data?: { run_id?: unknown; run_status?: unknown; outcome?: unknown; detail?: unknown };
      };
      const d = j?.data;
      if (d && typeof d.run_status === "string")
        return {
          runId: typeof d.run_id === "string" ? d.run_id : null,
          status: d.run_status,
          outcome: typeof d.outcome === "string" ? d.outcome : null,
          held: typeof d.detail === "string" && isHeld(d.detail),
          ...(typeof d.detail === "string" && d.detail ? { detail: d.detail } : {}),
        };
    } catch {}
  }
  return { runId: null, status: null, outcome: null, held: false };
}

/**
 * Proof that a failure is fixed: the failing job ran again and passed (exit 0, its run `ok`). A re-run that was
 * skipped while busy or held, or printed no result, proves nothing, so the task is not closed on it.
 * A re-run whose precheck found nothing to do (`nothing_to_do`) proves a failure that stopped before anything was
 * shipped (no `deploy` phase: agent, gate, push or merge): the input that run failed on is gone (an urgent issue the
 * follow-up's fix resolved or claimed), so the job has nothing left to fail on. A run that failed in or after its
 * deploy is never proven this way: an empty precheck says nothing about the unshipped fix.
 */
/** A run whose change the decision layer (or an older support hold) left on its PR: `ok/pr_open`, but nothing landed. */
export const isHeld = (detail: string): boolean => /^held\b/.test(detail);

/** How long a held change waits on its PR before the runner closes it (security.md rule 19). */
export const HELD_TTL_MS = 24 * 3600_000;

/**
 * Why a held change waits, as a fixed class, read from the runner-written start of the reason only (the rest can name
 * outsider-chosen paths: a file `auth/canary.ts` must not pick the class). `now`: an attack signal or a review that
 * read the change and said no: closed at once; the rest after `HELD_TTL_MS`.
 */
export function heldClass(detail: string): { what: string; now: boolean } {
  const why = detail.replace(/^held: decision deny \w+: /, "").replace(/^held for review: /, "");
  const at = (re: RegExp) => re.test(why);
  if (at(/^a canary secret value is in the (diff|change)/))
    return { what: "a canary secret value was in the change", now: true };
  if (at(/^(the guard flagged|the run read input the guard flagged)/))
    return { what: "the input was flagged as a possible injection", now: true };
  if (at(/^the second check found the change suspicious/))
    return { what: "the second check found it suspicious", now: true };
  if (at(/^(the second check did not pass|no second check could run|the second check could not run)/))
    return { what: "the second check gave no verdict", now: false };
  if (at(/^(untrusted input changed protected paths|it changes protected paths|only protected paths changed)/))
    return { what: "it changes auth, payment, schema code or runtime config", now: false };
  if (at(/^the change is too big/)) return { what: "it is too big to review", now: false };
  if (at(/^untrusted input changed a link/))
    return { what: "it changes a link, submodule, executable or binary file", now: false };
  if (at(/^the diff has /)) return { what: "its diff hides characters", now: false };
  if (at(/^(dependency change|needs a dependency change)/)) return { what: "it needs a dependency change", now: false };
  if (at(/^gate incomplete in the sandbox/))
    return { what: "its gate needs a machine the sandbox does not have", now: false };
  if (at(/^a controller merge/)) return { what: "its job merges through a controller", now: false };
  return { what: "the merge decision said no", now: false };
}

/** A PR URL the runner recorded, in the only shape it is passed on (to a shell command line): no quoting surprises. */
const PR_URL = /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?\/[\w.-]+\/[\w.-]+\/pulls?\/\d+$/;

/**
 * Held changes never wait for a person (security.md rule 19): a change the decision layer left on its PR is closed
 * by the runner (a fixed comment with the class, its issues `blocked`, one `.closed` row the digest counts) once it is
 * older than `HELD_TTL_MS`, or at once for an attack signal or a review that said no. A PR someone merged or closed
 * meanwhile, or that a newer run of the same PR took over (a resume: that run decides), is only settled. A PR the forge
 * cannot read waits for the next pass. The branch stays (the forge keeps the PR's diff either way). Returns what it
 * settled.
 */
export async function sweepHeld(
  ledger: Ledger,
  s: Settings,
  exec: Exec,
  now = Date.now(),
  ttlMs = HELD_TTL_MS,
): Promise<string[]> {
  const runs = ledger.listRuns(now - 30 * DAY, 3000, s.product);
  const ids = new Set(runs.map((r) => r.run_id));
  const done: string[] = [];
  for (const r of runs) {
    if (synthetic(r) || r.status !== "ok" || r.outcome !== "pr_open" || !isHeld(r.detail) || !r.pr_url) continue;
    if (askOf(r) === "owner" || ids.has(`${r.run_id}.closed`) || !PR_URL.test(r.pr_url)) continue;
    // a newer run on the same PR (a resume, still going or done) speaks for it: this row is history
    const newer = runs.some((x) => !synthetic(x) && x.pr_url === r.pr_url && x.started_at > r.started_at);
    if (newer) {
      if ("record" in closeDecision(ledger, s, r.run_id, "held PR taken over by a newer run", now)) done.push(r.run_id);
      continue;
    }
    const c = heldClass(r.detail);
    if (!c.now && now - (r.ended_at ?? r.started_at) < ttlMs) continue;
    const pr = await prOf(s, exec, r.pr_url);
    if (!pr) continue;
    let note = `held PR ${pr.state} outside the runner`;
    if (pr.state === "open") {
      const comment = `Closed by the autopilot, not merged: ${c.what}. Held changes never wait for a person (security.md rule 19); the run's ledger row keeps the reason.`;
      const res = await kit(
        s,
        exec,
        s.repoDir,
        `forge pr close ${JSON.stringify(r.pr_url)} --comment ${JSON.stringify(comment)}`,
        120,
      ).catch(() => null);
      const state = (res?.data as { pr?: { state?: string } } | undefined)?.pr?.state;
      if (res?.code !== 0 || !state) continue;
      if (state === "closed") {
        note = `held PR closed automatically${c.now ? "" : ` after ${Math.round(ttlMs / 3600_000)} h`}: ${c.what}`;
        for (const id of r.issues) queueTransition(ledger, s, r, id, "blocked", { note, pr_url: r.pr_url });
      } else note = `held PR ${state} outside the runner`;
    }
    if ("record" in closeDecision(ledger, s, r.run_id, note, now)) done.push(r.run_id);
  }
  return done;
}

/** How far back a replaced PR is looked for (the runner drops a run's branch after the same time). */
const REPLACED_MS = 14 * DAY;

/** No scheduled start of the job lies between the two times: a later run then repeated the same slot. */
function sameSlot(schedule: string | null | undefined, a: number, b: number): boolean {
  if (!schedule) return false;
  const next = nextFiring(parseCron(toCron(schedule)), a);
  return next === null || next > b;
}

/**
 * A change left on its PR (its merge failed, it was held) that a rerun of the same job and slot replaced: once the
 * forge says the rerun's PR is merged, the older PR is closed with a comment naming it and its run is settled.
 * Nothing else closed it, and it aged into an open item somebody had to read and close by hand.
 * Same work = same job, no scheduled start between the two runs (`sameSlot`), the same PR title and every issue of
 * the older run. Kept: a PR with any comment, or whose head is not the commit the runner's own branch
 * holds (somebody pushed to it), one that waits for the owner, one parked or resumed, and whatever the forge or an
 * older `kit forge` cannot tell. The branch stays. Returns what it settled.
 */
export async function closeReplaced(ledger: Ledger, s: Settings, exec: Exec, now = Date.now()): Promise<string[]> {
  const all = ledger.listRuns(now - REPLACED_MS, 3000, s.product); // newest first
  const ids = new Set(all.map((r) => r.run_id));
  const runs = all.filter((r) => !synthetic(r) && r.pr_url && PR_URL.test(r.pr_url));
  const left = (r: RunRecord) =>
    r.kind !== "adhoc" && // recorded by a person or another tool
    (["failed", "timeout", "abandoned"].includes(r.status) || (r.status === "ok" && r.outcome === "pr_open"));
  const done: string[] = [];
  for (const r of runs) {
    const url = r.pr_url ?? "";
    if (!left(r) || askOf(r) === "owner" || ids.has(`${r.run_id}.closed`)) continue;
    if (runs.some((x) => x.pr_url === url && x.started_at > r.started_at)) continue; // that run speaks for the PR
    const schedule = s.jobs.find((j) => j.id === r.job)?.schedule;
    const reruns = runs.filter(
      (x) =>
        x.job === r.job &&
        x.kind !== "adhoc" &&
        x.pr_url !== url &&
        x.started_at > r.started_at &&
        r.issues.every((i) => x.issues.includes(i)) &&
        sameSlot(schedule, r.started_at, x.started_at),
    );
    if (!reruns.length) continue;
    const pr = await prOf(s, exec, url);
    if (!pr?.title || pr.state === "merged") continue;
    let by = "";
    for (const x of reruns) {
      const next = await prOf(s, exec, x.pr_url ?? "");
      if (next?.state === "merged" && next.title === pr.title) by = x.pr_url ?? "";
      if (by) break;
    }
    if (!by) continue;
    if (pr.state === "open") {
      if (pr.comments !== 0 || !(await ownHead(s, exec, ledger, r, pr.headSha))) continue;
      const comment = `Closed by the autopilot, not merged: a rerun of the same job and slot replaced it, merged as ${by}.`;
      const res = await kit(
        s,
        exec,
        s.repoDir,
        `forge pr close ${JSON.stringify(url)} --comment ${JSON.stringify(comment)}`,
        120,
      ).catch(() => null);
      const state = (res?.data as { pr?: { state?: string } } | undefined)?.pr?.state;
      if (res?.code !== 0 || state !== "closed") continue;
    }
    if ("record" in closeDecision(ledger, s, r.run_id, `replaced by a rerun of ${r.job}, merged as ${by}`, now))
      done.push(r.run_id);
  }
  return done;
}

/** The PR's head is the commit the runner's own branch holds (a resume pushes to the branch of the run it resumed). */
async function ownHead(s: Settings, exec: Exec, ledger: Ledger, r: RunRecord, headSha?: string): Promise<boolean> {
  if (!headSha) return false;
  for (const id of ledger.prRuns(s.product, r.job, r.pr_url ?? "", r.started_at)) {
    const ref = `refs/heads/ap/${r.job}/${id}`;
    const at = await exec(["git", "rev-parse", "--verify", "--quiet", ref], { cwd: s.repoDir, timeoutS: 60 });
    if (at.code === 0) return at.stdout.trim() === headSha;
  }
  return false;
}

export const rerunProves = (r: RerunResult, failed?: RunRecord) =>
  r.code === 0 &&
  !r.held &&
  (r.status === "ok" ||
    (!!failed &&
      r.status === "skipped" &&
      r.outcome === "nothing_to_do" &&
      // the job's own check said its work is not done: an empty precheck does not contradict it
      failed.outcome !== "check_failed" &&
      !("deploy" in (failed.phases ?? {}))));

/**
 * Outcomes of a failed run `autopilot run --resume` can finish: its change sits unmerged on its branch and PR, or is
 * merged and was never released (`deploy_failed`: the resume releases the base).
 */
export const UNMERGED_FAILURES = new Set([
  "deploy_failed",
  "merge_failed",
  "merge_conflict",
  "base_red",
  "gate_queue",
  "release_wait",
]);

export interface ForgePr {
  state: string;
  mergeCommit: string | null;
  title?: string;
  headSha?: string;
  /** Comments on it; absent = the product's `kit forge` does not say. */
  comments?: number;
}

/** A run's PR as the forge sees it (via the product's `kit forge`), null when it cannot tell. */
export async function prOf(s: Settings, exec: Exec, url: string): Promise<ForgePr | null> {
  const r = await kit(s, exec, s.repoDir, `forge pr view ${JSON.stringify(url)}`, 60).catch(() => null);
  const pr = (r?.data as { pr?: Partial<ForgePr> } | undefined)?.pr;
  return r?.code === 0 && pr?.state ? { ...pr, state: pr.state, mergeCommit: pr.mergeCommit ?? null } : null;
}

/** Whether the forge says a PR is still open (false when it cannot tell). */
export const prIsOpen =
  (s: Settings, exec: Exec) =>
  async (url: string): Promise<boolean> =>
    (await prOf(s, exec, url))?.state === "open";

/**
 * Commits this product released since `sinceMs`, from its `released` runs in the ledger: the commit the run event
 * carried, else a sha its summary names (`released R231 at 13ff93c9d752`, recorded by a product release tool).
 */
export function releasedCommits(ledger: Ledger, s: Settings, sinceMs: number): string[] {
  const out = new Set<string>();
  for (const r of ledger.listRuns(sinceMs, 500, s.product)) {
    const released = r.status === "ok" && r.outcome === "released";
    if (!released && !(r.outcome === "effects_refused" && "deploy" in (r.phases ?? {}))) continue;
    if (r.commit) out.add(r.commit);
    const row = ledger.db
      .query<{ payload: string }, [string]>("select payload from outbox where id = ?")
      .get(`${r.run_id.replace(/\.closed$/, "")}:autopilot.run`);
    try {
      const props = (JSON.parse(row?.payload ?? "{}") as { items?: { props?: { commit?: string | null } }[] })
        .items?.[0]?.props;
      if (props?.commit) out.add(props.commit);
    } catch {}
    for (const m of r.summary.matchAll(/\bat ([0-9a-f]{7,40})\b/g)) if (m[1]) out.add(m[1]);
  }
  return [...out];
}

/**
 * Proof from history, without a re-run, that a failed run's change is done: its PR is merged and (for a job that
 * deploys) the merge commit is an ancestor of a commit the product released since. A follow-up re-run that finds
 * nothing to do proves nothing on its own, but this does (\"fix not proven\" stayed red for a change already live).
 */
export async function shippedProof(
  s: Settings,
  exec: Exec,
  ledger: Ledger,
  failed: RunRecord,
  deploys: boolean,
): Promise<string | null> {
  // `effects_refused`: the change was out from the start; what failed is what the run asked for outside the repository
  if (!failed.pr_url || failed.outcome === "effects_refused") return null;
  const pr = await prOf(s, exec, failed.pr_url);
  if (pr?.state !== "merged" || !pr.mergeCommit) return null;
  const merged = pr.mergeCommit;
  if (!deploys) return `its PR is merged at ${merged.slice(0, 12)}`;
  await exec(["git", "fetch", "--quiet", "origin", s.baseBranch], { cwd: s.repoDir, timeoutS: 300 });
  for (const sha of releasedCommits(ledger, s, failed.started_at)) {
    const has = await exec(["git", "-c", "safe.directory=*", "merge-base", "--is-ancestor", merged, sha], {
      cwd: s.repoDir,
      timeoutS: 60,
    });
    if (has.code === 0) return `its PR merged at ${merged.slice(0, 12)} is in the release at ${sha.slice(0, 12)}`;
  }
  return null;
}

export const rerunText = (jobId: string, r: RerunResult) =>
  `re-run of ${jobId}${r.runId ? ` ${r.runId}` : ""} ended ${r.status ?? "without a result"}${r.outcome ? `/${r.outcome}` : ""} (exit ${r.code})`;

/** A leftover that is only a release/deploy/submit step (English, plus the words of `locales/*.json`). */
const RELEASE_WORDS = WORDS.release;

/**
 * The job of the product that does what a leftover asks when that is a release (follow-up sessions never release):
 * the task's own job when it is a release job, else the release job the text names (`ios-release`, or its `ios`),
 * else the only release job. Null when the leftover is not a release step or the job is ambiguous.
 */
export function releaseJobFor(s: Settings, task: Task, leftover: string): string | null {
  if (!RELEASE_WORDS.test(leftover)) return null;
  const releases = s.jobs.filter((j) => j.kind === "release");
  const own = releases.find((j) => j.id === task.run.job);
  if (own) return own.id;
  const text = leftover.toLowerCase();
  const named = releases.filter((j) => text.includes(j.id.toLowerCase()) || text.includes(j.id.split("-")[0] ?? "\0"));
  if (named.length === 1) return named[0]?.id ?? null;
  return releases.length === 1 ? (releases[0]?.id ?? null) : null;
}

/** A `rerun` name as a configured job id: exact, else the one job whose id contains it (`release` -> `ios-release`). */
export function resolveJobId(s: Settings, name: string): string | null {
  const jobs = s.jobs.filter((j) => j.kind !== "followup");
  if (jobs.some((j) => j.id === name)) return name;
  const hits = jobs.filter((j) => j.id.includes(name) || name.includes(j.id));
  return hits.length === 1 ? (hits[0]?.id ?? null) : null;
}

/** Prompt lines of the follow-up session: one per task, with the run file that has the whole ask or failure. */
export function taskLines(s: Settings, tasks: Task[]): string {
  return tasks
    .map((t) => {
      // what a command printed about a change made from outsiders' input never reaches this session (security.md 14)
      const outside = !atLeast(lowest(t.run.trust || kindTrust(t.run)), "internal");
      const r = outside || isParkedRed(t.run) ? { ...t.run, detail: runnerWords(t.run.detail) } : t.run;
      const what =
        t.type === "operator"
          ? `ask: ${r.action || r.detail}`
          : isParkedRed(r)
            ? `red base: ${s.baseBranch} fails its gate without this run's change, so the change waits on its PR. ` +
              `Fix ${s.baseBranch} itself (find the change that broke it, commit the fix here; this session's change ` +
              `lands through its own gate), then put ${r.job} in rerun: ${r.detail}`
            : outside && ofBase(t)
              ? `merged but not live: the release of ${s.baseBranch} fails (${r.outcome}: ${r.detail}). Run the release's ` +
                `own checks on ${s.baseBranch} to see why, fix ${s.baseBranch} or the host, then put ${r.job} in rerun`
              : `failed ${r.status}/${r.outcome}${r.detail ? `: ${r.detail}` : ""}`;
      const file = join(s.stateDir, "runs", s.product, `${r.run_id}.md`);
      return `- task ${r.run_id} · job ${r.job} (${r.kind}) · ${t.type} · ${what.replace(/\s+/g, " ").slice(0, 1200)}\n  ${outside ? "run file: withheld (its run read outsiders' text)" : `run file: ${file}`}`;
    })
    .join("\n");
}
