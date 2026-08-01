# Rental Pro Forma

Chrome extension that reads the listing you're looking at and computes its rental pro forma —
cap rate, monthly net, and cash-on-cash return — then saves it so you can compare properties side by side.

Extraction is done by an LLM rather than site-specific selectors, because the number that matters most
(rent) is usually buried in the description prose: *"each unit rents for $4,175/mo"*. Defaults to a local
Ollama model, so nothing leaves your machine.

See [SPEC.md](SPEC.md) for the full design and the four corrections made to the original spreadsheet.

## Install

No build step. Load it directly:

1. `chrome://extensions` → enable **Developer mode** → **Load unpacked** → pick this folder.
2. Start Ollama so the extension is allowed to call it:

   ```sh
   OLLAMA_ORIGINS="chrome-extension://*" ollama serve
   ollama pull llama3.1
   ```

   Without `OLLAMA_ORIGINS`, Ollama rejects the request as cross-origin and the panel shows a connection error.
3. Open the extension's **Settings** and hit **Test connection**. It runs a tiny fixture listing through the
   model and tells you whether the extraction came back right.

Prefer a hosted model? Switch the provider to Anthropic or any OpenAI-compatible endpoint in Settings.

### LM Studio

Choose the **OpenAI-compatible endpoint** provider, then:

- **Base URL** must include the version prefix: `http://localhost:1234/v1`. Pointing at the bare host makes
  LM Studio log `Unexpected endpoint or method. (POST /chat/completions)`.
- On LM Studio's **Developer** tab, start the server and enable **CORS** — a browser extension is a
  cross-origin caller, and without it the request never reaches the model.
- **Model** is the identifier from LM Studio's loaded-model list.
- Extraction relies on structured output (`response_format: json_schema`). If **Test connection** returns
  malformed or empty JSON, the loaded model likely doesn't support it well — try a different one.

## Use

Click the toolbar icon to open the side panel. On a recognized listing (Zillow, Redfin, Realtor, Trulia,
Compass, Homes.com) it analyzes automatically; anywhere else, hit **Analyze**.

Every field is editable and recomputes live, including the address. Badges show where each number came from
— `extracted` from the page, `edited` by you, unmarked means it came from your default rates. The `↺` button
restores a default.

Collapsed MLS details are read without clicking anything, so unit rents and tax figures hidden behind
"see all details" are picked up normally.

Settings has an optional **Expand "see all details" before reading**, off by default. It clicks disclosure
controls first, which helps only on portals that don't render that content until opened. It's opt-in because
clicking a third-party page can misfire — if the page moves, analysis is abandoned rather than reporting
numbers from wherever it landed.

- **I live here** — check it on a unit to model a house hack. Monthly net is reframed as your effective
  housing cost, with the fully-rented investment case shown alongside.
- **Save property** — stores it under the listing URL. Revisit the listing and your edits come back.
- **Compare all** — full-screen table of everything saved; sort by any column, tick rows for a side-by-side
  view, export to CSV.

Assumptions are snapshotted onto each saved property, so changing your defaults later doesn't silently
rewrite an old analysis.

## When a number looks wrong

Small local models pull the wrong figure off a listing page routinely — the payment-calculator estimate
becomes "rent", an assessment becomes "property tax". Every extracted number is therefore checked against
the page text before it reaches you: it has to be plausible, and it has to appear near a label that means
what we think it means.

**Values that fail are blanked, not guessed**, and the panel tells you what it rejected and why:

> ⚠ Unit 1: rejected rent $9,328 — implausibly high for a $1,150,000 property, likely the page's
> payment-calculator estimate.

So a blank rent field is the system working. Type the real number in; it saves with the property.

If a field is blank that the page clearly states, that's a bug worth fixing in `src/verify.js` —
add the case to `test/verify.test.js` first.

## Development

```sh
npm test    # pro-forma engine, using the original spreadsheet as fixtures
```

`src/calc.js` is pure — no DOM, no `chrome.*` — and is the only place the math lives.
Adding an LLM backend means writing one `async (pageText, settings) => object` function
and registering it in `PROVIDERS` in `src/llm.js`.

## Layout

| File | Role |
|---|---|
| `src/calc.js` | Pro-forma engine. Pure, unit-tested. |
| `src/defaults.js` | Default rates, listing URL patterns, property seeding. |
| `src/llm.js` | Extraction schema, prompt, provider adapters. |
| `src/verify.js` | Grounding checks — rejects model output the page doesn't support. Pure, unit-tested. |
| `src/harvest.js` | Injected page-text collector (JSON-LD, collapsed MLS panels, noise stripping). |
| `src/panel.*` | Side panel: per-property analysis. |
| `src/compare.*` | Full-screen saved portfolio and comparison. |
| `src/options.*` | Settings. |
| `src/storage.js` | `chrome.storage.local` wrapper. |
