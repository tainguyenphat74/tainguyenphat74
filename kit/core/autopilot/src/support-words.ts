/**
 * The host's words for one ordinary support session (security.md rule 16).
 *
 * The session read a stranger's text, so what it writes into `result.json` is that stranger's to steer. Its words
 * never become the run's summary or the ask a person reads: the runner builds both from fields it owns (the report
 * id and kind, the effects it carried out itself, the owner category of the ask) and fixed wording. The only text of
 * the session that passes is one short title, in quotes, that has the shape of plain words: the same field check a
 * quarantine restatement passes (`quarantine.ts fieldProblem`: one line, no link or host name, no token-shaped run,
 * no mixed scripts).
 */
import { OWNER_CATEGORIES, type OwnerCategory } from "./asks.ts";
import { fieldProblem } from "./quarantine.ts";

const TAG = new RegExp(`needs:\\s*owner\\((${OWNER_CATEGORIES.join("|")})\\)`, "i");

/** What each owner category means for a report, in the host's words. */
const ASKS: Record<OwnerCategory, string> = {
  money: "asks for money or a price decision (refund, payout, discount, plan or licence terms)",
  identity: "needs an identity step only the owner can do",
  legal: "raises a legal question",
  destructive: "asks for something that cannot be undone",
  device: "needs a step on a device only the owner has",
};

const TITLE_MIN = 8;
const TITLE_MAX = 80;

/** The session's title when it has the shape of plain words, else "". Never more than TITLE_MAX characters. */
export function supportTitle(value: unknown): string {
  if (typeof value !== "string") return "";
  // the first sentence of what the session wrote, without its own owner tag (a dot inside a word is no sentence end:
  // a host name stays whole and fails the check)
  const first =
    value
      .replace(TAG, " ")
      .normalize("NFKC")
      .split(/\n|[.;!?](?=\s|$)/)
      .map((x) => x.replace(/["']/g, "").trim())
      .find((x) => x.length >= TITLE_MIN) ?? "";
  if (fieldProblem(first.slice(0, 400), TITLE_MIN, 400) !== null) return "";
  const title = first.slice(0, TITLE_MAX).trim();
  return fieldProblem(title, TITLE_MIN, TITLE_MAX) === null ? title : "";
}

export interface SupportWords {
  /** one line for the run's summary */
  summary: string;
  /** the ask or hand-off of this report ("" = none) */
  action: string;
  /** true when the ask waits for the owner (it carries an owner tag) */
  owner: boolean;
}

/**
 * The summary line and the ask of one report's session. `did` = the lines `applyEffects` returned (the runner's own
 * words). An ask the session left is never dropped: with an owner tag it stays an owner ask of that category, without
 * one it stays a hand-off; both name the report by id and say where its text is read.
 */
export function supportWords(
  product: string,
  item: { id: string; kind: string },
  result: { summary: string; action: string },
  did: readonly string[],
): SupportWords {
  const kind = /^[a-z_]{1,20}$/.test(item.kind) ? item.kind : "report";
  const ops = did.map((line) => /: (reply|status [a-z_]+|link)(?: \S+)? done$/.exec(line)?.[1] ?? "").filter(Boolean);
  const failed = did.filter((line) => / failed \(|: stopped$|left for a person$/.test(line)).length;
  const summary = `${item.id} (${kind}): ${ops.length ? ops.join(", ") : "no effect carried out"}${failed ? `, ${failed} not carried out` : ""}`;
  if (!result.action.trim()) return { summary, action: "", owner: false };
  const category = TAG.exec(result.action)?.[1]?.toLowerCase() as OwnerCategory | undefined;
  const title = supportTitle(result.action);
  const quoted = title ? ` The session's title (its words, not checked): "${title}".` : "";
  const where = " Its text is not shown here: read the report with the feedback admin.";
  if (category)
    return {
      summary,
      owner: true,
      action: `needs: owner(${category}) ${product}: feedback report ${item.id} (${kind}) ${ASKS[category]}.${quoted}${where}`,
    };
  return {
    summary,
    owner: false,
    action: `${product}: feedback report ${item.id} (${kind}): the support session left work it could not do itself.${quoted}${where}`,
  };
}

/** One run's ask from its reports' asks: owner asks first, nothing dropped (at most `max` characters, whole asks). */
export function joinAsks(words: readonly SupportWords[], max = 1800): string {
  const asks = [...words.filter((w) => w.owner), ...words.filter((w) => !w.owner)].map((w) => w.action).filter(Boolean);
  const out: string[] = [];
  let left = 0;
  for (const ask of asks) {
    if (out.join("; ").length + ask.length + 2 > max) left++;
    else out.push(ask);
  }
  if (left) out.push(`${left} more report(s) of this run left an ask: list the open reports with the feedback admin`);
  return out.join("; ");
}
