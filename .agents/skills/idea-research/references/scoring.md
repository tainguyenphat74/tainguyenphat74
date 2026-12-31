# Scoring, kill rules and the report

## What a score means

The score ranks your ideas against each other. It does not predict revenue, and no score is a promise or a pass mark.
An earlier version was compared once with payment-backed revenue, on a few dozen products rated in hindsight by one
rater: earners often sat in the middle and some top scores earned next to nothing. The current criteria have not been
tested on new ideas. So do not search on for a magic number, and do not build because of one: take the best idea to the
buyer test.

## Criteria (0-5 each, equal weight)

Score = sum of the five levels x 4 (0-100).

| Criterion | 0 | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|---|
| Proof of money | nobody found charging | a price page only | one seller with paying users, one payment-backed earner alone, or paid workarounds only | 2+ independent sellers with paying users, or self-reported revenue | 3+ earners, one with self-reported revenue of $1k+ a month under 18 months old | 3+ earners, one payment-backed at $5k+ a month |
| Demand (distinct people asking or complaining, last 12 months) | none | 1 | 2-5 | 6-15 | 16-30 | 30+ across 2+ sources |
| Gap | leaders already fix it | named once | repeated, partly fixed | in 10 %+ of sampled low reviews | in 20 %+, unfixed 6+ months | in 20 %+, unfixed 12+ months, workarounds described |
| Buyer value (what the earners charge) | nobody pays | ads or under $3 a month | $3-10 a month | $10-30 a month, or $50+ once | $30-100 a month | $100+ a month for a recurring business need |
| Edge | anyone could prompt it in a weekend | polish or a lower price only | a narrower buyer the rivals ignore | one hard part most rivals lack and this founder can get within the brief: data, an import, an integration, an approval, local rules | such a part the founder already holds | that, plus buyer access or trade knowledge |

- **Gap** is measured against the best product the buyer can switch to today, not the worst one. One that does the job
  well caps Gap at 2, however bad the leader is.
- **Demand** counts people with the problem, not makers of such apps. Fines, sanctions or paid manual work for the same
  job count as one person each. A partial check gives a range, never a kill.
- **Percentages need a sample.** Under 20 low reviews, count people instead and cap Gap at 2.
- **Edge** levels 4-5 may rest on what the founder told you: cite `brief.md` and tag it `stated`. Levels 2-3 need two
  links: one that rivals lack it (reviews asking for it, their docs), one that it can be had (public API, format spec,
  the approval's rules). A hard part named without both is level 1. Knowing the trade or
  the buyers alone is level 2: it helps to sell, it does not stop a copy.
- Demand never stands in for proof of money. Count each person or company once across sites. No changelog found does
  not prove a gap is unfixed.
- **Not checked is not bad.** A criterion you could not check is `unknown`: count 0 at the low end and 5 at the high
  end. One indirect source: one level either way. Show the range and the one check that would narrow it most
  ("52-72, demand not checked: read the trade forum"). Checked and nothing there is 0, not `unknown`.
- Rank by the low end; ties go to proof of money, then edge.

## Gates (yes or no, no points)

- **Route:** a named, permitted way to put an offer before buyers, with its evidence: 10+ buyers the founder can reach,
  a partner who serves them or an audience they have (`stated` in `brief.md`); a place that allows offers and where
  buyers asked in the last 12 months (link); or a store or search query where a newcomer got traction (link). Names
  copied from a directory are not a route. None yet: change the buyer or route before picking it.
- **Build:** the first sellable version fits the brief's hours and a pack (`packs/*/pack.json`), approvals and support
  included. Fast to build earns no points: what you can build in two days, so can everyone else.

## Kill rules (out, whatever the score)

- After scoring: proof of money, demand or gap was checked and is 0 or 1. A blocked source is `unknown` and never kills.
- Regulated or high-liability (medical advice, financial advice, gambling, products for children), or it lives on
  someone else's trademark.
- Depends on one platform or API whose terms forbid the use, or on scraping against terms.
- Needs a two-sided marketplace or network effects before it is worth anything to the first user.
- The core complaint is not fixable by software (price alone, support staffing, content licences).
- A free first-party, built-in or government tool already does the job well.
- Needs a skill, platform or budget the brief excluded.

A crowded category is not a kill rule: products do earn in crowded ones. Read the crowding check (`methods.md`) as a
warning, and answer it with an edge and a route.

## Raise a score honestly (top 3, at most two rounds each, inside the time box)

1. Name the lowest criterion a change could move.
2. Change one thing: a narrower buyer who has money, a costlier recurring job, another route, or a hard part the founder
   can get.
3. Check that variant again: payment, rivals, route. Evidence for the old buyer does not carry over: score all
   five again. A buyer who pays more for another product is no proof they pay for this one.
4. A level rises only with a new link or a new fact from the founder. Never re-rate the same evidence. Show before and
   after.
5. Nothing moves: say what is missing (access, a licence, a partner) and stop. A low score is a result too.

## What beats a pile of clones

Many new clones never find an audience, so the pile can matter less than it looks. Better looks and
more features are quickly copied. Look for:

- **A buyer with money and a narrow need**, where the general tool fits badly.
- **Work that is slow or annoying to get:** moving the old product's data over, an integration full of odd cases,
  a platform approval, a licence, local rules, records that must never be lost.
- **A way to buyers before the build:** the trade the founder works in, a community they already help in, an agency or
  coach who serves many of them. An audience starts sales; it does not keep customers.

No edge in the brief is normal. Pick one the founder can get within the build limit and name how.

## Buyer test (the human runs it; the agent never contacts anyone)

Before the build, unless the human says to skip it. Write for them: the offer in two sentences, a price anchored on the
earners, a delivery date, the 10+ buyers from the route (or the place where 10+ will see it), and a message to send. Up to 14 days.

- **Counts:** a payment, or a buyer who accepts the price and books a date to start. Likes, sign-ups and "nice idea" do
  not count.
- **At least one payment, or two such commitments:** passed, hand off. It shows a buyer said yes, not that a market
  exists.
- **None:** if fewer than 10 real buyers saw it, fix the route first; otherwise change the buyer or the offer, or drop it.
- The offer says the product is not built yet and when it ships; money taken before is refunded in full if it does not.
- The lines are a working rule, not a forecast. The human may skip the test; the report then says `skipped`.

## REPORT.md template

```md
# Ideas, <YYYY-MM-DD>

Brief: <one line>. Paid data spend: <$0 or amount>. Not checked: <sources that blocked or were skipped>.
These are others' results, not a forecast; yours depend on your product and market. The score only ranks these ideas.

| # | Idea (buyer) | Score (range) | Proof of money | Gap | Edge | Route | Pack, hours | Riskiest assumption |
|---|---|---|---|---|---|---|---|---|
| 1 | ... | 64 (56-72) | 3 sellers $20-40/mo [link] | 24 % of 60 low reviews: import loses history [link] | importer for the old format; founder works in the trade (stated) | trade forum [link], 40 named shops | web, 70 | shops will move their records |

Crowding: <serious rivals, newcomers with traction, empty clones, priced web products; per idea>.

## Pick
<idea>, because <two lines>. Why a weekend clone falls short: <one line>. First release: <3-5 bullets>. Price: <anchored
on earners>. Raised from <score> to <score> by <change>, if it was.

## Buyer test
Offer, price, date, who sees it, message. Result: <open | passed: evidence and date | failed | skipped by the human>.

## Other candidates
<one line each with the score and the reason they ranked lower or were killed>
```
