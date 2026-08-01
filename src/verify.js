/**
 * Grounding checks for LLM output. Pure — no DOM, no chrome APIs.
 *
 * Small local models reliably pull the wrong number off a listing page: the payment-calculator
 * estimate becomes "rent", an assessment becomes "property tax". Prompting reduces this; it does not
 * stop it. So every number is checked against the page text before it is allowed through:
 * it must appear near a label that means what we think it means, and be inside a plausible range.
 *
 * A rejected value becomes null with a warning, never a silently-wrong number. Blank beats wrong —
 * you can see a blank and fill it in.
 */

const RENT_WORDS = /(rent|rented|renting|lease|leased|tenant)/i;
const RENT_DISQUALIFIERS = /(est\.?\s*\$|estimated|payment|mortgage|principal|interest|zestimate|down payment|deposit)/i;
const TAX_WORDS = /(tax)/i;
const TAX_DISQUALIFIERS = /(assessment|assessed|land \+|exemption)/i;

/** How much text around an occurrence to consider. Labels precede values, so look further back. */
const BEFORE = 80;
const AFTER = 40;

/** Distance in characters from the number to the closest match for `re`, or Infinity. */
function nearestDistance(before, after, re) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  let best = Infinity;
  for (const m of before.matchAll(g)) best = Math.min(best, before.length - (m.index + m[0].length));
  for (const m of after.matchAll(g)) best = Math.min(best, m.index);
  return best;
}

/** The same amount is written half a dozen ways across a listing page. */
function numberVariants(value) {
  const n = Math.round(value * 100) / 100;
  const whole = Math.round(n);
  const out = new Set([
    String(n),
    String(whole),
    whole.toLocaleString('en-US'),
    n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  ]);
  if (whole % 1000 === 0) out.add(`${whole / 1000}k`);
  return [...out].filter(Boolean);
}

/**
 * Is `value` written somewhere in `text` with a `words` label closer to it than any `disqualifiers` label?
 *
 * Nearest-label-wins rather than mere proximity, because listing pages pack unrelated figures together.
 * "Security Deposit: 3100 / Rent: $3,100" must qualify (rent is nearer), while a figure in a
 * "Land + Additions / Assessment" row must not, even though the word "tax" heads that same table.
 */
export function appearsNear(text, value, words, disqualifiers) {
  if (!text || !Number.isFinite(value)) return false;
  for (const variant of numberVariants(value)) {
    let from = 0;
    for (;;) {
      const at = text.indexOf(variant, from);
      if (at === -1) break;
      from = at + 1;

      // Reject digit-boundary false hits: "1419" inside parcel number "14194160120000".
      const prevChar = text[at - 1];
      const nextChar = text[at + variant.length];
      if ((prevChar && /[\d.]/.test(prevChar)) || (nextChar && /\d/.test(nextChar))) continue;

      const before = text.slice(Math.max(0, at - BEFORE), at);
      const after = text.slice(at + variant.length, at + variant.length + AFTER);

      const qualified = nearestDistance(before, after, words);
      if (qualified === Infinity) continue;
      const disqualified = disqualifiers ? nearestDistance(before, after, disqualifiers) : Infinity;
      if (qualified < disqualified) return true;
    }
  }
  return false;
}

const plausibleRent = (v) => v >= 200 && v <= 50000;

function plausibleTax(v, salePrice) {
  if (!(v > 0)) return false;
  if (salePrice > 0) {
    const rate = v / salePrice;
    return rate >= 0.001 && rate <= 0.06; // 0.1%–6% of price per year
  }
  return v >= 200 && v <= 500000;
}

/**
 * @param {object} listing normalized extraction
 * @param {string} pageText the text the model was given
 * @returns {{listing: object, warnings: string[]}} listing with unsupported values nulled out
 */
export function verifyExtraction(listing, pageText) {
  const warnings = [];
  const out = { ...listing, units: (listing.units || []).map((u) => ({ ...u })) };
  const text = String(pageText || '');

  const price = Number(out.salePrice) || 0;

  out.units.forEach((unit, i) => {
    const rent = Number(unit.rent);
    if (!unit.rent && unit.rent !== 0) return;

    if (!plausibleRent(rent)) {
      warnings.push(`Unit ${i + 1}: rejected rent $${rent.toLocaleString()} — outside a plausible range.`);
      unit.rent = null;
      return;
    }
    // The tell for the payment-calculator bug: rent that rivals a mortgage payment on this price.
    if (price > 0 && rent > price * 0.006) {
      warnings.push(
        `Unit ${i + 1}: rejected rent $${rent.toLocaleString()} — implausibly high for a $${price.toLocaleString()} property, ` +
          'likely the page\'s payment-calculator estimate.',
      );
      unit.rent = null;
      return;
    }
    if (!appearsNear(text, rent, RENT_WORDS, RENT_DISQUALIFIERS)) {
      warnings.push(
        `Unit ${i + 1}: rejected rent $${rent.toLocaleString()} — the page never states it near a rent label.`,
      );
      unit.rent = null;
    }
  });

  const tax = Number(out.annualPropertyTax);
  if (out.annualPropertyTax !== null && out.annualPropertyTax !== undefined) {
    if (!plausibleTax(tax, price)) {
      warnings.push(`Rejected property tax $${tax.toLocaleString()} — implausible against the sale price.`);
      out.annualPropertyTax = null;
    } else if (!appearsNear(text, tax, TAX_WORDS, TAX_DISQUALIFIERS)) {
      warnings.push(`Rejected property tax $${tax.toLocaleString()} — not stated near a tax label on the page.`);
      out.annualPropertyTax = null;
    }
  }

  const price2 = Number(out.salePrice);
  if (price2 && !(price2 >= 10000 && price2 <= 100000000)) {
    warnings.push(`Rejected sale price $${price2.toLocaleString()} — outside a plausible range.`);
    out.salePrice = null;
  }

  if (out.units.some((u) => u.rent === null || u.rent === undefined) && out.rentSource !== 'absent') {
    out.rentSource = out.units.some((u) => u.rent) ? out.rentSource : 'absent';
  }

  return { listing: out, warnings };
}

/** Tokens in a listing URL path that say nothing about which property it is. */
const SLUG_NOISE = new Set([
  'home', 'homes', 'homedetails', 'realestateandhomes', 'detail', 'details', 'property',
  'listing', 'for', 'sale', 'rent', 'www', 'com', 'redfin', 'zillow', 'realtor', 'trulia', 'compass',
]);

/**
 * Pick the subject property's address from competing page candidates.
 *
 * Necessary because portals embed JSON-LD for *other* properties — similar homes, neighborhood
 * listings — and taking the first address found lands you on someone else's house. Listing URLs carry
 * the real address (`/IL/Chicago/3431-N-Paulina-St-60657/home/1234`), so it arbitrates.
 *
 * @param {{text: string, source: string}[]} candidates in descending order of inherent trust
 * @param {string} pathname the listing URL's path
 * @returns {{text: string, source: string, confirmed: boolean}}
 */
export function pickAddress(candidates, pathname) {
  const list = (candidates || []).filter((c) => c && c.text);
  if (!list.length) return { text: '', source: 'none', confirmed: false };

  const slugTokens = (String(pathname || '').toLowerCase().match(/[a-z0-9]+/g) || []).filter(
    (t) => t.length >= 2 && !/^\d{7,}$/.test(t) && !SLUG_NOISE.has(t),
  );

  let best = list[0];
  let bestHits = 0;
  let bestNumeric = 0;
  let bestScore = -Infinity;

  list.forEach((c, i) => {
    // Whole-token comparison, not substring: "IL" otherwise matches inside half the words on a page.
    const tokens = new Set(c.text.toLowerCase().match(/[a-z0-9]+/g) || []);
    const matched = slugTokens.filter((t) => tokens.has(t));
    const numeric = matched.filter((t) => /^\d+$/.test(t)).length;

    // Street number and ZIP are what actually distinguish two properties on the same street,
    // so they count for more. Order breaks ties: h1 and og:title describe the subject property.
    const score = matched.length * 10 + numeric * 20 - i;
    if (score > bestScore) {
      bestScore = score;
      bestHits = matched.length;
      bestNumeric = numeric;
      best = c;
    }
  });

  // Confirmation needs a number to line up — city and state alone are true of every listing in town.
  return {
    text: best.text,
    source: best.source,
    confirmed: slugTokens.length > 0 && bestNumeric >= 1 && bestHits >= 2,
  };
}

/**
 * Deterministic fallbacks for the two fields models get wrong most often. Regex is more reliable than a
 * small model here because the labels are standardized MLS field names.
 * Only fills gaps — never overrides a value that already survived verification.
 */
export function backfillFromText(listing, pageText) {
  const out = { ...listing, units: (listing.units || []).map((u) => ({ ...u })) };
  const text = String(pageText || '');
  const found = [];
  const toNum = (s) => Number(String(s).replace(/[$,\s]/g, ''));

  if (!out.annualPropertyTax) {
    // MLS "Tax Annual Amount" is the listing's own figure and beats the historical table.
    const mls = text.match(/tax annual amount:?\s*\$?\s*([\d,]+(?:\.\d+)?)/i);
    if (mls && plausibleTax(toNum(mls[1]), Number(out.salePrice) || 0)) {
      out.annualPropertyTax = toNum(mls[1]);
      found.push(`property tax $${out.annualPropertyTax.toLocaleString()} from "Tax Annual Amount"`);
    }
  }

  // "Unit Type N Information ... Rent: $3,100" — the authoritative per-unit rent when present.
  const unitRents = [...text.matchAll(/unit type (\d+) information([\s\S]{0,900}?)(?=unit type \d+ information|$)/gi)]
    .map(([, n, block]) => {
      const m = block.match(/(?:^|\n)\s*rent:?\s*\$?\s*([\d,]+(?:\.\d+)?)/i);
      return { index: Number(n) - 1, rent: m ? toNum(m[1]) : null };
    })
    .filter((u) => u.rent && plausibleRent(u.rent));

  for (const { index, rent } of unitRents) {
    if (out.units[index] && !out.units[index].rent) {
      out.units[index].rent = rent;
      found.push(`unit ${index + 1} rent $${rent.toLocaleString()} from MLS unit details`);
    }
  }

  // "currently Rented $3,100" style prose. Only for a single-unit property: with multiple units there is
  // no reliable way to tell which unit a loose prose figure belongs to, and guessing wrong is the exact
  // failure this module exists to prevent. Leave it blank and let the user fill it in.
  if (out.units.length === 1 && !out.units[0].rent) {
    const prose = text.match(/rent(?:ed|s|al)?[^.\n$]{0,40}\$\s*([\d,]+(?:\.\d+)?)\s*(?:\/|per\s+)?(?:mo|month)?/i);
    const value = prose ? toNum(prose[1]) : null;
    if (value && plausibleRent(value)) {
      out.units[0].rent = value;
      found.push(`unit rent $${value.toLocaleString()} from the description`);
    }
  }

  if (found.length && out.units.some((u) => u.rent)) out.rentSource = out.rentSource === 'absent' ? 'description' : out.rentSource;

  return { listing: out, notes: found };
}
