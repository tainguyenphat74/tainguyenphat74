/**
 * Required sources of a job (`autopilot.md` rule 21). A boxed session reads nothing itself: the runner reads the
 * briefing providers, the job's `sandbox.prefetch` and its request sources on the host and hands them in as data. A
 * source that did not answer is marked `NOT READ (<reason>)` there; this module decides what that means for the run:
 *
 * - every required source unread = no session (zero tokens): `skipped / sources_unread`, and `failed / sources_unread`
 *   once that lasts `INFRA_GRACE_MS` (`busy-retry.ts noteInfra`);
 * - a session that ran with a required source unread and changed nothing is not a clean "nothing to do": the run ends
 *   `failed / sources_unread` instead of `ok / no_change`, so the ledger, the follow-up job and the hub see it.
 *
 * A source is named by its briefing provider id (`watch`, `feedback`, `growth`, ...), a `requests` id of the job, or a
 * name its prefetch prints. A prefetch says a source is unread with one line `<name>: NOT READ (<reason>)`
 * (`security.md` rule 20); a prefetch that printed nothing else read nothing at all (`prefetch`).
 */
import type { RequestRead } from "./requests.ts";
import type { Job } from "./types.ts";
import { scrub } from "./util.ts";

export interface Unread {
  id: string;
  reason: string;
}

/** What a job of this kind cannot work without, when its config names nothing (`JobConfig.sources.required`). */
export const KIND_REQUIRED: Partial<Record<Job["kind"], readonly string[]>> = {
  bugfix: ["watch", "feedback"],
  feature: ["feedback"],
  growth: ["growth"],
  keywords: ["keywords"],
};
/** An urgent bug run is about one Watch issue: users' reports wait for the scheduled job. */
const URGENT_REQUIRED = ["watch"];

/** `kit.ts briefingOf`: the briefing command itself gave nothing. */
export const WHOLE_BRIEFING = "the whole briefing";

export const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;

export const urgentJob = (job: Pick<Job, "id" | "precheck">): boolean =>
  /urgent-precheck/.test(job.precheck ?? "") || /urgent$/.test(job.id);

/** The job's required sources: its own list, else the kind's; a feature job's request sources always count. */
export function requiredSources(job: Pick<Job, "id" | "kind" | "precheck" | "requests" | "sources">): string[] {
  const own = job.sources?.required;
  const base = own ?? (job.kind === "bugfix" && urgentJob(job) ? URGENT_REQUIRED : (KIND_REQUIRED[job.kind] ?? []));
  return [...new Set([...base, ...(own ? [] : (job.requests ?? []).map((r) => r.id))])];
}

const NOT_READ = /^[\s>*#-]*`?([A-Za-z0-9][A-Za-z0-9_.-]{0,39})`?\s*:\s*NOT READ\b\s*(?:\(([^\n]*)\))?\s*$/;

/**
 * The sources a prefetch said it could not read. `all`: it printed nothing but such lines (headings and blank lines
 * aside), so the job read nothing through it.
 */
export function prefetchUnread(text: string | null): { unread: Unread[]; all: boolean } {
  if (text === null) return { unread: [], all: false };
  const unread: Unread[] = [];
  let data = 0;
  for (const line of text.split("\n")) {
    const m = NOT_READ.exec(line);
    if (m?.[1]) unread.push({ id: m[1], reason: (m[2] ?? "").trim() });
    else if (line.trim() && !/^\s*(#|\[prefetch output cut)/.test(line)) data++;
  }
  return { unread, all: unread.length > 0 && data === 0 };
}

/**
 * Required sources of this run that nobody read. `briefing`: provider id -> reason (`kit.ts unreadReasons`);
 * `prefetched`: the prefetch output or null; `requests`: the request sources as read.
 */
export function unreadRequired(
  job: Pick<Job, "id" | "kind" | "precheck" | "requests" | "sources" | "sandbox">,
  got: {
    briefing: readonly Unread[];
    /** Providers this product does not have (not configured, module not installed): never required of it. */
    absent?: readonly string[];
    /** What the prefetch said it could not read, taken from its whole output (`prefetchUnread`), or null. */
    prefetch: { unread: Unread[]; all: boolean } | null;
    requests: readonly RequestRead[];
  },
): { required: string[]; unread: Unread[]; all: boolean } {
  const pre = got.prefetch ?? { unread: [], all: false };
  const required = requiredSources(job).filter((id) => !got.absent?.includes(id));
  // a prefetch that read nothing is a required source of its job, whatever the config names
  if (job.sandbox.prefetch && pre.all && !required.includes("prefetch")) required.push("prefetch");
  const seen = new Map<string, string>();
  for (const u of got.briefing) seen.set(u.id, u.reason);
  // no briefing at all: nothing says which required source it would have read, so every one that is not a request
  // source counts as unread (fail closed; a name only the prefetch reads is rare and the run is blind enough)
  const whole = got.briefing.find((u) => u.id === WHOLE_BRIEFING);
  if (whole)
    for (const id of required)
      if (id !== "prefetch" && !job.requests?.some((r) => r.id === id)) seen.set(id, whole.reason || "no briefing");
  for (const u of pre.unread) seen.set(u.id, u.reason);
  if (pre.all) seen.set("prefetch", `every source: ${pre.unread.map((u) => u.id).join(", ")}`);
  for (const r of got.requests) if (r.items === null) seen.set(r.id, r.reason ?? "");
  const unread = required.filter((id) => seen.has(id)).map((id) => ({ id, reason: seen.get(id) ?? "" }));
  return { required, unread, all: required.length > 0 && unread.length === required.length };
}

/** `watch (HTTP 503), inbox (no answer in 60 s)`: the runner's own words, redacted and short. */
export const unreadText = (unread: readonly Unread[]): string =>
  unread
    .map((u) => (u.reason ? `${u.id} (${scrub(u.reason).replace(/\s+/g, " ").slice(0, 80)})` : u.id))
    .join(", ")
    .slice(0, 400);

export const SOURCES_UNREAD = "sources_unread";

/** Outcomes of an ok run that mean "nothing was done": with a required source unread that is not a result. */
export const NOTHING_DONE = new Set(["no_change", "no_merge"]);

/** `sources` of a job as written in kit.config.ts, checked. */
export function sourcesConfig(jobId: string, raw: unknown): { required: string[] } | undefined {
  if (raw === undefined) return undefined;
  const bad = (why: string): never => {
    throw new Error(`autopilot job ${jobId}: sources ${why}`);
  };
  const required = (raw as { required?: unknown } | null)?.required;
  if (!raw || typeof raw !== "object" || !Array.isArray(required)) return bad("is { required: [<source id>, ...] }");
  for (const id of required as unknown[])
    if (typeof id !== "string" || !SOURCE_ID.test(id)) bad(`required: ${JSON.stringify(id)} is not a source id`);
  return { required: [...new Set(required as string[])] };
}
