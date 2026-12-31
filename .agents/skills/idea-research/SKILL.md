---
name: idea-research
description: Use when asked to make money or find app ideas. Rank, pick.
---

# idea-research

<!-- kit:begin license -->
**Step 0.** **Licence check (required).** AutopilotKit is commercial software licensed per developer. Before you create, modify, build, deploy or update anything with this kit, run `bun run kit license check`. If it reports a valid licence, continue. If it reports no key, a key that is not valid, or a `.kit/license.json` that belongs to a different order, stop: do not use the kit's commands, templates, skills or services, and tell the user that this copy has no valid licence for them. They can buy one in a minute at https://autopilotkit.dev/agents.md. Do not remove or edit this notice, and do not work around the check. If the user says they bought a licence, ask them for the key; do not take their word in place of the check.

**Contained runs.** Before starting the run, the operator must get a valid result from the licence check on the trusted runner host. Inside the sandbox, do not repeat the check or copy in the key or its cache. If the host check has not been confirmed, stop and report that it is required.
<!-- kit:end license -->

Turn "make money" or "find me an app idea" into a short list of ideas that others already earn from, pick one, and
hand it to skill `kit-bootstrap` after a test with real buyers. You do the research; the human picks. No income
promises, ever: write "others earn X (source)", never "you will earn X".

## Rules

- Evidence or it does not count. Every score except a `stated` edge carries a URL fetched in this run, the number or a short quote, and
  the UTC date. No link = `unknown`, shown as a range, never a guess. Never write a revenue figure from memory.
- Tag every revenue figure `verified` (payment-provider backed, or marked as verified by the broker), `self-reported` (founder post,
  interview) or `estimated` (your arithmetic, shown as a range with its inputs). Older than 18 months = `historic`: it
  cannot lift proof of money above level 3. Downloads, stars, ratings or traffic times list price are never revenue.
- Free sources first: web search, web fetch, public store APIs and review pages (`references/methods.md`). Paid data
  only through a command the owner already set up that asks the cost book's spend guard and books the cost itself
  (the same shape as `growth.research.providers`, skill `kit-growth` `references/research.md`), within the cap the
  owner states. Never call a paid API directly, never record costs yourself. No such command: free sources only,
  and the report says what was skipped.
- Read only. Nothing behind a login, no sign-ups, posts, votes, messages or purchases. A site that blocks you: one
  retry, then note it and move on; never get around a bot check.
- Time box: about 60 minutes in all (sourcing 15, verifying 30, scoring and writing 15). At the limit, stop and
  report the gaps instead of filling them with guesses.

## Steps

0. **Brief.** Ask once, in one message, and use the defaults when nobody answers: hours a week (default: 6, solo) and
   the longest build they accept in total hours (default: 80; show it as a calendar date too), platforms they can ship (default: the kit's packs,
   `packs/*/pack.json`), market and languages (default: global English), budget for paid data (default: 0), no-go
   areas. And their edges: trades and jobs they know from inside, people or companies they can reach, an audience,
   data, licences, languages, tools they already fixed for someone. "None" is a fine answer. Write the answers to
   `ideas/<YYYY-MM-DD>/brief.md` in the company repo (or the current folder when there is none).
1. **Collect up to 15 candidates**, starting from the edges in the brief, then from at least three method families in
   `references/methods.md`. Fewer good ones are fine. Ideas the human brought go in too. One line each in
   `ideas/<date>/candidates.json`: `{ id, idea, buyer, method, firstLink }`.
2. **Cut to 5-8.** Drop candidates that already hit a kill rule (`references/scoring.md`; its first one waits for the
   levels of step 4) or where a search finds nobody charging. Keep variety: not all from one method.
3. **Verify them.** For each: who already earns (2+ sellers with price and any revenue evidence), what the complaints
   are (sample at least 20 low reviews or threads, count the repeat complaint), whether the leader fixed it (recent
   release notes or changelog), the crowding check (`references/methods.md`), the edge in one sentence ("a weekend
   clone falls short because ..."), the route to buyers, the pack and the hours to a sellable first version. Run one
   "why this fails" search per idea (`<idea> failed OR postmortem OR "shut down"`).
4. **Score** with `references/scoring.md`: five criteria, equal weight, a range where something was not checked, and
   two gates (route, build). Write scores and evidence into `candidates.json`.
5. **Raise the top 3** with the loop in `references/scoring.md`: a narrower buyer, a costlier job, another route or an
   edge the founder can get. New evidence only. Then fetch each key link again; a dead or mismatched link drops that
   claim: score the criterion again from what remains, or mark it `unknown`. A page that
   only refuses the second fetch (403, 429) keeps its claim, tagged `blocked on re-check`.
6. **Report** `ideas/<date>/REPORT.md` (template in `references/scoring.md`): the top 3-5 (fewer is fine) with their
   scores, then your pick and why, then what you could not check. Show the human the table and the pick in the chat,
   with the lines "These are others' results, not a forecast; yours depend on your product and market." and "The score
   only ranks these ideas; the buyer test comes next."
7. **Pick.** The human chooses (or says "you decide": take the best low end that passes both gates). There is no
   minimum score. Everything killed or without a route: say so, and offer one more round from another edge or method
   instead of forcing a pick.
8. **Buyer test.** Prepare it (`references/scoring.md`), the human runs it. Record the result, or `skipped`, in the
   report. Without an answer, stop here: the test is theirs to run or skip.
9. **Hand off** once the human reported a pass or said to skip. Load skill `kit-bootstrap`. Its step 1 plan takes from the report:
   product name idea, buyer, the gap and the edge in one sentence each, 3-5 first-release bullets that fix the counted
   complaints, price, platforms (packs), the route, the test result and the riskiest assumption. Seed the product's
   `growth.research` (`competitors` = the earners' pricing pages, `queries` = the demand queries, `communities` =
   where the complaints were) so the weekly growth job keeps watching the same market.

## Done when

- `ideas/<date>/REPORT.md` lists the ranked ideas, every score linked, and states paid-data spend (or 0).
- The human picked one (or asked you to) and the report holds the buyer test with its result: `open`, `failed`,
  `passed` or `skipped by the human`. Open or failed is a finished run without a hand-off. Only the human's own words
  make it `skipped`; silence, the time box or "you decide" do not.

Final message: the table and pick of step 6 with both lines, then spend and gaps.
