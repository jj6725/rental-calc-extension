# Rental Profitability Chrome Extension — Spec

Derived from the manual pro-forma spreadsheet, with four math corrections (see §6).

## 1. Surfaces

| Surface | Purpose |
|---|---|
| **Side panel** (`chrome.sidePanel`, Chrome 114+) | Per-property analysis beside the live listing. Auto-populates, all fields editable. |
| **Full-screen page** (extension tab) | Saved portfolio. Sortable table + side-by-side column compare. |
| **Options page** | Assumption defaults, LLM backend config. |

## 2. Extraction

Auto-fires when the URL matches a known listing pattern (`zillow.com/homedetails/`, `redfin.com/*/home/`,
`realtor.com/realestateandhomes-detail/`, `trulia.com/p/`, `compass.com/listing/`). Manual re-run button always available.

Pipeline: content script harvests visible text + JSON-LD → provider-agnostic LLM client → strict JSON schema.

Extracted fields: `salePrice`, `annualPropertyTax`, `units[] {beds, baths, rentPerMonth}`, `sqft`, `hoaMonthly`,
`address`, `listingType` (single-family / multi-family), `rentSource` (`listed` | `description` | `absent`).

Two things the harvester must get right, both learned from a real Redfin failure:

- **MLS details sit behind a "see all details" toggle.** Two different failure modes: some portals keep the
  content in the DOM and merely hide it — `innerText` skips it, so the harvester serializes `textContent`
  off a clone instead, forcing block tags to newlines so labels don't fuse to values. Others don't render
  it until clicked, which no amount of reading recovers, so the harvester can optionally click expanders
  first (`expandDetails`, **default off** — see below).
- **Payment-calculator widgets print a huge `Est. $9,328/mo` beside the price.** Those containers are
  stripped before the text is read, with a fallback to the raw text if the filter removes too much.
- **Portals embed JSON-LD for other properties** — similar homes, neighborhood listings. Taking the first
  address found titled one analysis with a house two neighborhoods away. `pickAddress` scores every
  candidate (`h1`, `og:title`, `<title>`, all JSON-LD entries) against the listing URL's slug, which is the
  only thing on the page that reliably identifies the subject property. Whole-token matching, with street
  number and ZIP weighted highest; city and state alone can't confirm anything. An address that can't be
  confirmed against the URL is still used, but flagged.

High-signal lines (anything labelled rent, tax, or unit type) are repeated at the top of the payload so
truncation can never cost us the numbers that matter.

### Clicking to expand (`expandDetails`, default off)

The first attempt at this navigated away and analyzed unrelated pages. The rule was a blocklist — click
anything that doesn't *look* like a link — which loses to SPA routers, whole-card links, and widgets that
are really navigation. It is now an allowlist: an element must positively prove it is a disclosure control.

Clickable only if it is **not** inside `a[href]`, `nav`, `header`, `footer`, `form`, or any
similar-homes / card / carousel / modal / dropdown container, **and** it is one of:

- a `<summary>` element — native disclosure, cannot navigate
- an `aria-expanded="false"` element whose `aria-controls` names a region that actually exists
- a `<button>` (never `type=submit`) whose label matches a short list of disclosure phrases

`<details>` elements are opened by setting `open`, never clicked. Three independent nets back this up:

1. A capture-phase listener cancels the default action of every click we dispatch — handlers still run, so
   disclosures open, but an anchor or form cannot navigate.
2. `location.href` is compared after every single click and after every pass; the moment it moves,
   expansion stops.
3. The panel compares the harvest's URL against the tab's and **refuses to analyze at all** if they differ
   or navigation was detected. Analyzing the wrong listing is far worse than not analyzing.

Default off because the `textContent` change already recovers hidden-but-present MLS details — clicking only
adds lazily-rendered pages, which doesn't justify the risk of touching a third-party page unprompted.

**Untested by the suite**: this logic needs a real DOM, and the project has no test-time DOM dependency.
It is guarded structurally and at runtime rather than by tests.

### Verification — model output is a proposal, not an answer

Prompting reduces mis-extraction; it does not stop it, and small local models fail this constantly.
So `src/verify.js` re-checks every number against the page text before it is allowed through:

1. **Plausibility.** Rent $200–$50,000, and never above 0.6% of sale price per month — the tell for a
   payment-calculator figure. Tax between 0.1% and 6% of price per year.
2. **Corroboration.** The value must appear in the page text with a qualifying label (rent / leased /
   tenant, or tax) *nearer to it than any disqualifying one* (estimate / payment / deposit / assessment).
   Nearest-label-wins, not mere proximity: `Security Deposit: 3100 / Rent: $3,100` must qualify, while a
   figure in a `Land + Additions / Assessment` row must not, even though "tax" heads that same table.
3. **Deterministic backfill.** Standardized MLS field names are more reliably read by regex than by a small
   model, so `Tax Annual Amount` and per-unit `Rent:` inside `Unit Type N Information` blocks are recovered
   directly. Backfill only fills gaps; it never overrides a value that passed verification.

**A rejected value becomes blank, never a substituted guess**, and the panel says what it threw out and why.
A blank you can see and fill in is strictly better than a wrong number you trust. Loose prose rent is
attached only on single-unit properties — with several units there is no reliable way to tell which one a
stray figure belongs to.

Rent comes primarily from **listing description prose** — "each unit rents for $4,175", "gross rents $8,350/mo".
This is why extraction is LLM-based rather than DOM selectors. Every extracted number is shown with its
provenance (extracted vs. default vs. user-edited) so you can see what the model invented.

### LLM provider layer

Single `LLMProvider` interface: `extract(pageText, schema) → JSON`.

- **Default: Ollama** at `http://localhost:11434`, no key, no cost. Requires `host_permissions` for localhost.
- Adapters: Anthropic API (`claude-haiku-4-5` for cheap extraction), any OpenAI-compatible endpoint.
- Configurable base URL, model name, and API key per provider.
- Graceful degradation: if no backend reachable, panel opens with empty fields for manual entry.

## 3. Assumptions (settings defaults, page data overrides)

| Setting | Default |
|---|---|
| Down payment % | 20% |
| Interest rate | 6.66% |
| Loan term | 30 yr |
| Closing costs | **3%** of sale price |
| Property tax rate | 1.2% of sale price/yr — overridden when the listing states actual taxes |
| Hazard insurance | **0.26%** of sale price/yr (assumption, scales with price) |
| Home insurance | $/mo |
| Vacancy reserve | **5%** of gross rent |
| Maintenance reserve | **5%** of gross rent |
| PMI | auto: 0 at ≥20% down, else ~0.5–1%/yr of principal ÷ 12 |
| Utilities (water/sewer, garbage, gas/elec, lawn/snow) | per-line $ amounts, **all included in op-ex** |

## 4. House-hack toggle

Per-property switch, defaulting to **fully rented**.

- **Fully rented**: every unit contributes rent. Units with beds but no rent raise a warning.
- **Owner-occupied**: mark one unit as yours. Its rent drops to $0 for cash-flow purposes, and the panel
  reframes monthly net as *your effective housing cost*, comparable against rent you'd otherwise pay.
  A "if fully rented" scenario is shown alongside so you can see the investment case underneath.

## 5. Calculations

```
principal        = salePrice × (1 − downPct)
monthlyMortgage  = principal × i / (1 − (1+i)^−n)        i = rate/12, n = term×12
grossRents       = Σ units.rentPerMonth  (owner-occupied unit = 0)

operatingExpenses = propertyTax/12 + insurance/12 + ownerUtilities
                  + vacancyPct×grossRents + maintenancePct×grossRents
                  # PMI EXCLUDED — it is a financing cost

NOI          = grossRents − operatingExpenses
capRate      = NOI×12 / salePrice
totalExpense = operatingExpenses + monthlyMortgage + PMI
monthlyNet   = grossRents − totalExpense
cashInvested = downPayment + closingCosts
cashOnCash   = monthlyNet×12 / cashInvested
```

## 6. Corrections to the original spreadsheet

1. **Water/Sewer $200 was orphaned.** The sheet's op-ex total ($1,930.92) was only taxes + insurance + PMI;
   every utility line was decorative. Now all utilities flow through.
2. **ROI denominator was sale price**, giving -4.17%. Now cash-on-cash against cash invested.
3. **PMI was inside NOI**, contaminating cap rate with a financing cost. Now excluded from NOI/cap rate,
   still counted in monthly net.
4. **PMI was $190 at 20% down**, where none applies. Now derived from LTV.

Effect on the $1,350,000 example (owner-occupied, $4,175 collected rent):

| | Original sheet | Corrected |
|---|---|---|
| Operating expenses | $1,930.92 | $2,358.42 |
| Monthly NOI | $2,244.08 | $1,816.58 |
| Cap rate | 1.99% | 1.62% |
| Monthly net | -$4,696.29 | -$5,123.79 |
| Annual return | -4.17% | **-22.77% cash-on-cash** |

## 7. Storage & compare

`chrome.storage.local`, one record per property keyed by URL: extracted data, assumption snapshot,
computed results, timestamp, notes. Assumptions are snapshotted so old analyses don't silently shift
when defaults change — with a "recompute at current defaults" action.

Full-screen view: sortable table (cap rate, cash-on-cash, monthly net, price, $/unit), multi-select for
side-by-side column compare, CSV export, delete/archive.

## 8. Editability

**Every field is editable.** Settings hold *rates*; a property record holds concrete *dollar amounts* seeded
from those rates at analysis time. You edit dollars, not percentages, for anything that is naturally a dollar
figure — tax, insurance, closing costs, utilities, PMI, each unit's rent. Vacancy and maintenance stay percent
fields since that's how they're reasoned about.

Each field carries a provenance badge — `extracted` (LLM found it on the page), `default` (from your settings),
`edited` (you changed it) — and a reset-to-default control. Results recompute live on every keystroke.
Edits persist with the saved property.

## 9. Stack

Manifest V3, **plain ES modules, no build step** — load unpacked and iterate directly, no `npm install` or
rebuild between tweaks. JSDoc for types. Calculation engine is a pure module with the spreadsheet's numbers
as test fixtures, shared by panel and compare view; tests run under `node --test`.
