# Research methods (free first)

Each method: where to look, the query pattern, and what counts as a signal. Replace `<app>`, `<job>`, `<topic>`.
Endpoints were checked once; if one fails, search for its current form before dropping the method. Many review
sites (G2, Capterra, Trustpilot, Product Hunt, Reddit's own site) refuse automated fetches from some networks: then
use the search engine's snippets with `site:` queries, or skip and say so. Store each source's full URL as the
search tool returned it; a shortened URL fails the re-check in step 5.

## Where to start

1. **The founder's edges** (brief): for each trade, community, language or data they named, list the software people
   there pay for and what they still do by hand. Then use the methods below on those names.
2. **Platform deadline x paid add-on** (d), **small niches** (c), then **bad reviews** (a) and **migrations** (b).

No method finds "proven money and no rivals" by itself. A quiet store search is not an opening either: many trades buy
on the web. Every finalist goes through the crowding check.

## Crowding check (about a minute per idea)

1. The store where these buyers look (App Store, Shopify, Atlassian, WordPress; table below), first 50 results, only apps that really do the job:
   - **serious rivals:** 100+ ratings and updated in the last 180 days;
   - **newcomers with traction:** `releaseDate` in the last 365 days and 100+ ratings;
   - **empty clones:** released in the last 365 days, under 10 ratings.
   Outside the App Store use installs or review counts the same way. Not published = `unknown`.
2. One web search `best <job> software price <year>`: count the products with a price.
3. Search the job plus `free` and, for a rule or form, the authority's name: an official free tool that
   does the job well is a kill rule; one that does it badly is a gap.

Reading it (rules of thumb): newcomers with traction = people still switch, find out how those got in. Many clones and
no such newcomer = store search is not your route, bring another. Many serious rivals = only with a named edge. An app
updated last week proves nothing, almost all are. Ratings are not sales, and small earners can have few.

## Public endpoints that need no key

Try each one once before you plan around it. The Reddit archive and the App Store review feed are down or empty at
times: then use the trade's own forum, the marketplace's reviews, or `site:` search snippets, and say so.

| Source | URL pattern | Gives |
|---|---|---|
| App Store search | `https://itunes.apple.com/search?term=<q>&entity=software&country=us&limit=50` | price, ratings count, rating, release notes date, seller |
| App Store lookup | `https://itunes.apple.com/lookup?id=<id>&country=us` | the same for one app |
| App Store reviews | `https://itunes.apple.com/us/rss/customerreviews/page=<1-10>/id=<id>/sortby=mostrecent/json` | up to 500 recent reviews with stars |
| App Store top grossing | `https://itunes.apple.com/us/rss/topgrossingapplications/limit=100/genre=<genre id>/json` | apps that earn most in a category (genre ids: Apple's genre list) |
| App Store top paid | `https://rss.marketingtools.apple.com/api/v2/us/apps/top-paid/100/apps.json` | paid apps that sell |
| Google Play | `https://play.google.com/store/apps/details?id=<pkg>&hl=en` | installs band, rating, in-app price range |
| Hacker News | `https://hn.algolia.com/api/v1/search?query=<q>&tags=story` (or `comment`) | threads, points, dates |
| Reddit archive | `https://arctic-shift.photon-reddit.com/api/posts/search?subreddit=<sub>&query=<two or more words>&after=<YYYY-MM-DD>&limit=100` | posts; broad queries time out, keep them narrow |
| GitHub issues | `https://api.github.com/search/issues?q=<q>+is:issue+sort:reactions-%2B1-desc` | requests with their reaction counts (60 calls an hour without a key) |
| WordPress plugins | `https://api.wordpress.org/plugins/info/1.2/?action=query_plugins&request[search]=<q>` | active installs, rating, last update |
| Atlassian Marketplace | `https://marketplace.atlassian.com/rest/2/addons?cost=paid&hosting=cloud&limit=50&offset=<n>&withVersion=true` (`&text=<q>` = rivals) | paid apps, installs; true release date only in `/rest/2/addons/<key>/versions/latest?hosting=cloud`, price in `/rest/2/addons/<key>/pricing/cloud/live` |
| Shopify App Store | `https://apps.shopify.com/sitemap_apps_en.xml`, then `https://apps.shopify.com/<slug>` (1 s apart, else 429); low reviews: `/<slug>/reviews?ratings%5B%5D=1&ratings%5B%5D=2&sort_by=newest` | launch date, reviews, price |
| Revenue boards | `trustmrr.com` (payment-backed MRR per startup), Indie Hackers product pages, `acquire.com` and other broker listings | revenue; `verified` only where the page says payment-backed, otherwise `self-reported` |

## (a) Bad reviews of a big paid app

1. Find paid or subscription apps with many users: top grossing per category, or `<category> app` in the store
   search; keep apps with 1,000+ ratings that charge.
2. Pull 1-2 star reviews of the last 12 months (reviews feed, Play page, `site:<review site> "<app>"` snippets).
3. Count the repeat complaint: signal = the same complaint in 20 % or more of the sampled low reviews, still
   present after the app's last 3 releases (check its release notes), and fixable by software (not price alone,
   staffing or content rights).
   Recipe that works in minutes: pull top grossing for 5-6 categories, look every id up in one call
   (`lookup?id=<id1>,<id2>,...`, up to ~150 ids), keep charging apps with 1,000+ ratings and a rating under 4.3 or
   no update in 12 months, then fetch 5 review pages for 10-15 of them and count complaint themes with a few
   keyword patterns (paywall/charge, does not work, ads, lost data). Recent pages of a top grossing app are often
   mostly 1-2 stars while the average stays above 4 (prompted ratings): compare theme counts, never the low share
   against the average. Store search shows most of these apps as "Free": the price lives in the in-app purchases
   and in the reviews ("$8.99 a week").
4. Variant, stale earners: a charging app in a top paid or grossing chart whose last update is more than 12 months
   old or whose rating is under 4.0.
5. Variant, country gap: the same store search with `country=de|jp|br|fr|...` for a category proven in the US;
   signal = local top results unlocalised or rated under 3.5 while the US leader sells.

## (b) Trends and forced migrations

- Forced migration: `"<app>" (price increase OR shutting down OR sunset OR acquired) alternative`, plus
  `alternative to <app>` on HN and in the Reddit archive. Signal: an event in the last 6 months and 3+ threads with
  20+ comments asking where to go.
- Rising topics: HN stories and Show HN for a topic by month (count per month over the last 12), GitHub repos and
  issues created per month, new apps in the store search sorted by release date. Signal: a count that rose for 3+
  months AND a paid product already in it. A trend without anyone charging is not money.
- Ad longevity, where the page loads: Meta Ad Library or Google Ads Transparency Center for a small competitor;
  the same ad running 90+ days suggests paid acquisition pays for them.

## (c) Small niches where several small sellers earn

- Verified-revenue cluster: 3 or more independent small products in one category on a revenue board with
  $1k-50k monthly revenue each. One earner is an anecdote, three are a market.
- Marketplace gaps (map straight to packs: extensions, bots, plugins): Shopify app store, Chrome Web Store,
  WordPress plugins, Slack and Discord app directories. Signal: a paid leader with 500+ reviews whose low reviews
  repeat one complaint, and fewer than 5 maintained competitors (updated in the last 6 months).
- Paid workarounds: Etsy or Gumroad templates with visible sales counts, Fiverr gigs with 500+ reviews or "repeat
  client" reviews, repeated job posts for the same manual task (`site:fiverr.com "<job>"`,
  `site:upwork.com "<job>"`). Signal: people already pay for a clumsy version of the software.
- Expensive plan upgrades: `site:<review site> "<feature>" "had to upgrade"` and the vendor's pricing page.
  Signal: 2+ buyers who upgraded a large plan for one feature a small tool can deliver.
- Open-source demand: GitHub issues with 50+ reactions asking for a feature or a "hosted version", where a
  commercial product already charges for it.
- Switching budgets: `"<vendor>" "we pay" alternative` and `"<vendor>" "switched"` snippets. Signal: buyers naming
  what they pay and why they would leave.

## (d) A platform rule deadline that orphans paid add-ons

A platform retires an API, a framework or a file format, or tightens its rules, and old paid add-ons die on a date. The
add-on's listing already shows the price, the users and their complaints.

1. Platform changelog and developer blog: `"<platform>" (end of support OR deprecated OR "will be removed") <year>`.
2. List paid add-ons there with 100+ installs or 50+ reviews and no release for 12+ months. Read the date on the
   add-on's own version page, and search its name again before calling it dead: list dates and "delisted" lists are
   often wrong, products move.
3. Signal: users still there, no maintained successor, and you can move their data over. A rival's "replace <add-on>"
   page means someone was first.
4. Check that a kit pack builds for that platform; none = a longer build (skill `kit-author-pack`).

Known shutdown dates and new legal duties fill up fast: go in only with an edge (the data move, local rules, the trade).

## Proof of money: kinds of evidence (levels are in `scoring.md`)

1. Payment-backed revenue (revenue board, broker listing with verified financials).
2. Two or more independent sellers charging for the same job, with ratings or reviews that show paying users
   (a review that names the paid plan, an in-app purchase list, a top grossing rank).
3. Founder-reported revenue (post, interview, podcast), dated.
4. Paid workarounds (gig sales, template sales) or funded requests (bounties paid).
5. A price page alone: a price, not proof that anyone pays it.

Estimates (`estimated`) only as a range from documented counts and real prices for the same period, with the
arithmetic shown; never ratings x a guessed conversion presented as a fact.
