/**
 * Provider-agnostic extraction. Every backend implements the same contract:
 *   extract(pageText, settings) -> Promise<ExtractedListing>
 * Add a backend by writing one function and registering it in PROVIDERS.
 */
import { backfillFromText, verifyExtraction } from './verify.js';

export const EXTRACTION_SCHEMA = {
  type: 'object',
  properties: {
    address: { type: 'string', description: 'Full street address of the listing' },
    salePrice: { type: ['number', 'null'], description: 'Asking price in dollars' },
    annualPropertyTax: { type: ['number', 'null'], description: 'Annual property tax in dollars, only if stated' },
    monthlyHoa: { type: ['number', 'null'], description: 'Monthly HOA dues, only if stated' },
    sqft: { type: ['number', 'null'] },
    listingType: { type: 'string', enum: ['single-family', 'multi-family', 'condo', 'townhouse', 'other'] },
    rentSource: {
      type: 'string',
      enum: ['listed', 'description', 'absent'],
      description: 'Where rent came from: a dedicated rent field, the prose description, or not present',
    },
    units: {
      type: 'array',
      description:
        'One entry per rentable unit. A single-family home is one unit. Include a unit even if its rent is unknown.',
      items: {
        type: 'object',
        properties: {
          beds: { type: ['number', 'null'] },
          baths: { type: ['number', 'null'] },
          rent: { type: ['number', 'null'], description: 'Monthly rent in dollars' },
        },
        required: ['beds', 'baths', 'rent'],
      },
    },
  },
  required: ['address', 'salePrice', 'annualPropertyTax', 'monthlyHoa', 'sqft', 'listingType', 'rentSource', 'units'],
};

const SYSTEM_PROMPT = `You extract real-estate investment data from listing pages.

THE OVERRIDING RULE: report only what the page literally states. Use null for anything absent.
Never estimate, infer, or carry a number over from a different field. A null is correct and useful;
a plausible-looking wrong number is worse than nothing.

RENT
- A number is rent ONLY if the page labels it as rent, rented, leased, or tenant-paid.
  Examples that count: "Rent: $3,100", "currently Rented $3,100", "each unit rents for $4,175/mo".
- NEVER use these as rent, no matter how prominent they are on the page:
    * "Est. $9,328/mo" or any figure beside the price — that is an estimated MORTGAGE PAYMENT.
    * anything from a payment or affordability calculator, principal/interest/escrow breakdowns
    * a Rent Zestimate or other automated rent estimate
    * a security deposit
- If only one unit's rent is stated, set the other units' rent to null. Do NOT copy the known rent
  across units and do NOT guess from bedroom count.
- If a single gross rent covers a multi-unit building with no per-unit split, divide it evenly and set
  rentSource to "description".

UNITS
- "Unit Type N Information" blocks in the MLS details define the units. Use their per-unit bedroom,
  bathroom, and rent figures — they are authoritative.
- Building-wide totals ("# of Bedrooms: 5", "Beds: 6" under Public facts) are the whole property,
  NOT a unit. Never turn them into units.
- "# Of Units in Building" is the unit count. Ignore contradictory style labels like
  "Multi-Family (5+ Unit)" in county public facts.
- Count half baths as 0.5 (1 full + 1 half = 1.5).
- A single-family home is one unit.

PROPERTY TAX — report the ANNUAL amount, in this order of preference:
  1. "Tax Annual Amount" from the MLS details
  2. the most recent year in the tax history table
- Never use an assessment, assessed value, land value, or "Land + Additions" figure — those are not taxes.
- If the page shows a monthly figure, multiply by 12.

PRICE — the asking price. Not an estimated payment, not a Zestimate, not a previous sale, not a price cut,
not a nearby comp.

Ignore other properties on the page entirely: similar homes, recently sold, neighborhood listings.

Respond with JSON matching the schema. No prose.`;

const userPrompt = (pageText) => `Extract the listing data from this page.\n\n---\n${pageText}\n---`;

async function ollama(pageText, s) {
  const res = await fetch(`${s.ollamaUrl.replace(/\/$/, '')}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: s.ollamaModel,
      stream: false,
      format: EXTRACTION_SCHEMA,
      options: { temperature: 0 },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt(pageText) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return JSON.parse(data.message.content);
}

async function anthropic(pageText, s) {
  if (!s.anthropicKey) throw new Error('No Anthropic API key set in options.');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': s.anthropicKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: s.anthropicModel,
      max_tokens: 2048,
      system: SYSTEM_PROMPT,
      tools: [{ name: 'record_listing', description: 'Record the extracted listing data.', input_schema: EXTRACTION_SCHEMA }],
      tool_choice: { type: 'tool', name: 'record_listing' },
      messages: [{ role: 'user', content: userPrompt(pageText) }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const block = data.content.find((c) => c.type === 'tool_use');
  if (!block) throw new Error('Model returned no structured output.');
  return block.input;
}

/**
 * Bare hosts are the common mistake — LM Studio answers `/chat/completions` with
 * "Unexpected endpoint or method" rather than a 404, so add the version prefix when it's absent.
 */
export function normalizeOpenAiBase(url) {
  const trimmed = String(url || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.pathname === '' || u.pathname === '/') return `${trimmed}/v1`;
  } catch {
    /* not a parseable URL; hand it back and let fetch complain usefully */
  }
  return trimmed;
}

/** Any OpenAI-compatible /chat/completions endpoint: LM Studio, vLLM, llama.cpp, OpenRouter, etc. */
async function openaiCompatible(pageText, s) {
  const base = normalizeOpenAiBase(s.openaiUrl);
  if (!base) throw new Error('No OpenAI-compatible base URL set in options.');
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(s.openaiKey ? { Authorization: `Bearer ${s.openaiKey}` } : {}),
    },
    body: JSON.stringify({
      model: s.openaiModel,
      temperature: 0,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'listing', strict: true, schema: EXTRACTION_SCHEMA },
      },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt(pageText) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`LLM ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return JSON.parse(data.choices[0].message.content);
}

const PROVIDERS = { ollama, anthropic, openai: openaiCompatible };

/**
 * @param {string} pageText harvested page content
 * @param {object} settings
 * @returns {Promise<{listing: object, warnings: string[], notes: string[]}>}
 */
export async function extractListing(pageText, settings) {
  const provider = PROVIDERS[settings.provider];
  if (!provider) throw new Error(`Unknown provider "${settings.provider}".`);
  const text = String(pageText || '').slice(0, 40000);

  const raw = await provider(text, settings);

  // Model output is a proposal, not an answer: drop anything the page doesn't corroborate,
  // then recover the standard MLS fields deterministically.
  const { listing: checked, warnings } = verifyExtraction(normalize(raw), text);
  const { listing, notes } = backfillFromText(checked, text);

  return { listing, warnings, notes };
}

/** Models return numbers as strings, single homes as zero units, etc. Smooth it over. */
function normalize(raw) {
  const n = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const x = typeof v === 'number' ? v : parseFloat(String(v).replace(/[$,\s]/g, ''));
    return Number.isFinite(x) ? x : null;
  };
  const units = (Array.isArray(raw?.units) ? raw.units : [])
    .map((u) => ({ beds: n(u?.beds), baths: n(u?.baths), rent: n(u?.rent) }))
    .filter((u) => u.beds !== null || u.baths !== null || u.rent !== null);

  return {
    address: typeof raw?.address === 'string' ? raw.address : '',
    salePrice: n(raw?.salePrice),
    annualPropertyTax: n(raw?.annualPropertyTax),
    monthlyHoa: n(raw?.monthlyHoa),
    sqft: n(raw?.sqft),
    listingType: raw?.listingType || 'other',
    rentSource: raw?.rentSource || 'absent',
    units: units.length ? units : [{ beds: null, baths: null, rent: null }],
  };
}

/**
 * A fixture with the traps a real listing sets: a payment estimate that outweighs the rent,
 * an assessment next to the tax, and only one of two units renting.
 */
export const TEST_FIXTURE = `123 Test St, Springfield, IL 60601
Listed at $500,000. Est. $3,400/mo payment.
Two to Four Units. # Of Units in Building: 2
Unit Type 1 Information
# of Bedrooms: 2
# of Bathrooms (Total): 1
Rent: $1,500
Unit Type 2 Information
# of Bedrooms: 3
# of Bathrooms (Total): 2
Tax Annual Amount: $6,000
Assessment: $99,999`;

export async function testConnection(settings) {
  const { listing, warnings, notes } = await extractListing(TEST_FIXTURE, settings);
  const problems = [];
  if (listing.salePrice !== 500000) problems.push(`salePrice ${listing.salePrice} (want 500000)`);
  if (listing.annualPropertyTax !== 6000) problems.push(`tax ${listing.annualPropertyTax} (want 6000)`);
  if (listing.units.length !== 2) problems.push(`${listing.units.length} units (want 2)`);
  if (Number(listing.units[0]?.rent) !== 1500) problems.push(`unit 1 rent ${listing.units[0]?.rent} (want 1500)`);
  if (listing.units[1]?.rent) problems.push(`unit 2 rent ${listing.units[1].rent} (want null — page doesn't state it)`);
  return { listing, warnings, notes, problems };
}
