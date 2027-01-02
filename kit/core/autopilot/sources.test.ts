import { describe, expect, test } from "bun:test";
import { environmental } from "./src/asks.ts";
import { resolveJob } from "./src/config.ts";
import { unreadReasons } from "./src/kit.ts";
import { prefetchUnread, requiredSources, unreadRequired, unreadText, WHOLE_BRIEFING } from "./src/sources.ts";

describe("required sources", () => {
  test("defaults by kind; a product's list replaces them; a feature job's request sources count", () => {
    expect(requiredSources(resolveJob("bugfix"))).toEqual(["watch", "feedback"]);
    expect(requiredSources(resolveJob({ id: "bugfix-urgent", kind: "bugfix" }))).toEqual(["watch"]);
    const feature = resolveJob({
      id: "feature",
      kind: "feature",
      inputs: ["feedback", "feature-requests"],
      requests: [{ id: "forum", name: "Forum", run: "true" }],
    });
    expect(requiredSources(feature)).toEqual(["feedback", "forum"]);
    expect(requiredSources(resolveJob({ id: "aso", kind: "custom" }))).toEqual([]);
    expect(
      requiredSources(resolveJob({ id: "aso", kind: "custom", sources: { required: ["store", "ranks"] } })),
    ).toEqual(["store", "ranks"]);
    expect(requiredSources(resolveJob({ id: "bugfix", kind: "bugfix", sources: { required: [] } }))).toEqual([]);
  });

  test("a prefetch names an unread source in one line; one that printed nothing else read nothing", () => {
    const some = prefetchUnread(
      "## store\nrank 12\n- `ranks`: NOT READ (exit 2)\nlog: NOT READ\n[prefetch output cut at 64000 chars]",
    );
    expect(some).toEqual({
      unread: [
        { id: "ranks", reason: "exit 2" },
        { id: "log", reason: "" },
      ],
      all: false,
    });
    expect(prefetchUnread("# data\n\nstore: NOT READ (no key)\n").all).toBe(true);
    expect(prefetchUnread("the report said: NOT READ by anyone")).toEqual({ unread: [], all: false }); // prose is no marker
    expect(prefetchUnread("")).toEqual({ unread: [], all: false });
    expect(prefetchUnread(null)).toEqual({ unread: [], all: false });
  });

  test("what a run could not read of what it needs, with the reason; optional sources never count", () => {
    const bug = resolveJob("bugfix");
    const briefing = unreadReasons({
      providers: {
        watch: { available: true },
        feedback: { available: false, reason: "feedbackctl exited with 1" },
        cashbook: { available: false, reason: "cashbook answered HTTP 503" },
        search: { available: false, reason: "services.watch is not configured in kit.config.ts" },
      },
    });
    const part = unreadRequired(bug, { briefing, prefetch: null, requests: [] });
    expect([part.all, unreadText(part.unread)]).toEqual([false, "feedback (feedbackctl exited with 1)"]);
    const whole = unreadRequired(bug, {
      briefing: [{ id: WHOLE_BRIEFING, reason: "exit 1" }],
      prefetch: null,
      requests: [],
    });
    expect([whole.all, whole.unread.map((u) => u.id)]).toEqual([true, ["watch", "feedback"]]);
    // a provider the product does not have is not required of it: feedback down then means nothing applicable was read
    const noWatch = unreadRequired(bug, { briefing, absent: ["watch"], prefetch: null, requests: [] });
    expect([noWatch.all, noWatch.required]).toEqual([true, ["feedback"]]);
    // no briefing at all fails closed for a product's own provider too, with or without a prefetch
    const own = resolveJob({ id: "x", kind: "custom", sandbox: { prefetch: "true" }, sources: { required: ["crm"] } });
    const lost = unreadRequired(own, {
      briefing: [{ id: WHOLE_BRIEFING, reason: "exit 1" }],
      prefetch: prefetchUnread("rows 3"),
      requests: [],
    });
    expect(lost.unread.map((u) => u.id)).toEqual(["crm"]);
    const custom = resolveJob({ id: "aso", kind: "custom", sandbox: { prefetch: "true" } });
    expect(
      unreadRequired(custom, { briefing, prefetch: prefetchUnread("rank 3\nstore: NOT READ (x)"), requests: [] })
        .unread,
    ).toEqual([]);
    const blind = unreadRequired(custom, {
      briefing: [],
      prefetch: prefetchUnread("store: NOT READ (no key)"),
      requests: [],
    });
    expect([blind.all, blind.required]).toEqual([true, ["prefetch"]]);
    // the failure is the machine's: the follow-up starts the job again once instead of opening a fix session
    expect(
      environmental({ status: "failed", outcome: "sources_unread", detail: "required source(s) not read: x" }),
    ).toBe(true);
    const asked = resolveJob({
      id: "f",
      kind: "feature",
      inputs: ["feedback", "feature-requests"],
      requests: [{ id: "forum", name: "Forum", run: "x" }],
    });
    const reads = [{ id: "forum", name: "Forum", items: null, held: [], flagged: [], reason: "exit 2" }];
    expect(unreadText(unreadRequired(asked, { briefing: [], prefetch: null, requests: reads }).unread)).toBe(
      "forum (exit 2)",
    );
  });
});
