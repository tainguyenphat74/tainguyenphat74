/**
 * Why a release command (or a gate, a verify) failed, in one line for the run detail, the ledger and the hub: the
 * command's own `$KIT_RESULT.note` and/or the last lines of its output that say something. `exit 1` alone sent every
 * reader, person or agent, to the run file, and the same refusal came back three times before anyone read it there.
 *
 * What a command printed can carry text of the change it released, so it is always behind `SAID`: everything before
 * that mark is the runner's own words. Decisions (`asks.ts`) and prompts of a run that read outsiders' input use
 * `runnerWords` only (standard `security.md` rule 14).
 */
export const SAID = " · said: ";

/** Starts the detail of a release that said "not now" at every try: no longer the machine's failure. */
export const GAVE_UP = "asked again and refused every time: ";

/** The runner's own words of a detail: without what a command printed. */
export const runnerWords = (detail: string): string => {
  const at = detail.indexOf(SAID);
  return at < 0 ? detail : detail.slice(0, at);
};

/** What the command said, or "". */
export const saidWords = (detail: string): string => {
  const at = detail.indexOf(SAID);
  return at < 0 ? "" : detail.slice(at + SAID.length);
};

/**
 * One key per cause: what the command said (else the runner's words after the command), without what differs from run to
 * run (ids, commits, numbers, times, addresses). Two failures of a job with the same key are the same problem.
 */
export function causeOf(outcome: string, detail: string): string {
  const own = runnerWords(detail);
  const exit = /\bexit \d+\b/.exec(own);
  const text = (saidWords(detail) || (exit ? own.slice(exit.index) : own))
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, "url")
    .replace(/\b[0-9a-hjkmnp-tv-z]{26}\b/g, "id")
    .replace(/\b(?=[a-f]*\d)[0-9a-f]{7,40}\b/g, "id")
    .replace(/(?:\/[\w.@+-]+){2,}/g, (p) => p.slice(p.lastIndexOf("/") + 1))
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim();
  return `${outcome}: ${text}`.slice(0, 300);
}

/** Only the end of an output is read: the failure is there, and a release prints megabytes. */
const TAIL = 64_000;
const LINE = 240;

/** Lines that never say why: code frames, stack frames, versions, rulers, progress, brackets. */
const NOISE =
  /^(\d+ \| |at |❯ |\$ |> \S+ \S*$|Bun v\d|Node\.js v\d|https?:\/\/\S+$|\[runner\]|\[sandbox\]|build-run: (job|sync|waiting|checkout|--)|kit gate \w+: (starting|left)|\(full log|next: |hint: |npm (ERR!|error) (code|A complete log)|[\W_\d]*$)/;
/** Lines that name a cause. */
const CAUSE =
  /\b(error|fatal|fail(s|ed|ure)?|refus(ed|es|al)|missing|cannot|can't|could not|unable|denied|not found|no such|not released|unexpected|invalid|conflict|requires?|required|must|never|timed out|exceed(s|ed)|mismatch|unknown|add an? )\b/i;
/** Lines that only say THAT it failed: used when nothing better is there. */
const GENERIC =
  /exited with code|\bexit(ed)?( code| status)? \d+\W*$|failed \(exit \d+\)|^(error: )?failed to compile|\bbuild failed\b|^deploy gate refused|^\d+ (tests? )?failed|^error: failed to push some refs|exit \d+ -> \d+/i;
const PASSED = /^(ok|hit|✓|pass(ed)?)\b|\b0 (failed|errors?)\b/i;

const clean = (text: string): string[] =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal colours of the command
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .split(/[\r\n]+/)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters never reach a ledger row
    .map((l) => l.replace(/[\x00-\x1f\x7f]+/g, " ").trim())
    .filter(Boolean);

/** A release tool that ends with a JSON record names its failure in `failed` / `error` / `reason`: that text. */
function fromJson(lines: string[]): string[] | null {
  for (const l of [...lines].reverse()) {
    const m = /^[{,]?\s*"(?:failed|error|reason)":\s*("(?:[^"\\]|\\.)+")/.exec(l);
    if (!m) continue;
    try {
      const text = String(JSON.parse(m[1] as string)).trim();
      if (text) return clean(text);
    } catch {}
  }
  return null;
}

const clip = (l: string, max: number) => (l.length > max ? `${l.slice(0, max - 1)}…` : l);

/** The last lines of `output` that name a cause, oldest first, joined; "" when it printed nothing. */
export function lastErrors(output: string, max = 360): string {
  const all = clean(output.slice(-TAIL));
  const lines = (fromJson(all) ?? all).filter((l) => !NOISE.test(l) && !PASSED.test(l));
  const causes = lines.filter((l) => CAUSE.test(l) && !GENERIC.test(l));
  const generic = lines.filter((l) => GENERIC.test(l));
  const pick = causes.length ? causes : generic.length ? generic : lines;
  const out: string[] = [];
  let left = max;
  for (const l of [...new Set(pick)].reverse()) {
    if (out.length >= 3 || (out.length && l.length + 3 > left)) break;
    const line = clip(l, Math.min(LINE, left));
    out.unshift(line);
    left -= line.length + 3;
  }
  return out.join(" | ");
}

/**
 * ` · said: <note>; <last error lines>`, or "" when the command said nothing. `scrub` redacts BEFORE anything is cut: a
 * secret cut in half no longer matches its pattern.
 */
export function said(a: { note?: string | null; output?: string; scrub: (text: string) => string }, max = 400): string {
  const note = clean(a.scrub(a.note ?? "")).join(" ");
  const words = lastErrors(a.scrub(a.output ?? ""), Math.max(120, max - note.length - 2));
  const text = [note, words && !note.includes(words) ? words : ""].filter(Boolean).join("; ");
  return text ? `${SAID}${clip(text, max)}` : "";
}
