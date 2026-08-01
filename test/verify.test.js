import test from 'node:test';
import assert from 'node:assert/strict';
import { appearsNear, backfillFromText, pickAddress, verifyExtraction } from '../src/verify.js';

/** Real text from the 3431 N Paulina St Redfin listing that exposed these bugs. */
const PAGE = `
3431 N Paulina St, Chicago, IL 60657
$1,150,000
Est. $9,328/mo
Hot West Lakeview/ Roscoe Village neighborhoods this large 2 flat on a tree lined street perfect for
investment / or live in one unit and get rental income from other unit. The top duplex up unit has
3 bedroom/2 bath with many updates. Unit 1 has two bedrooms/ 1.5 baths and has been renovated in 2023.
Unit 1 first floor is currently Rented $3100 until 9/30/27.

MLS details
Bedroom Information
# of Bedrooms: 5
Unit Type 1 Information
Floor Number: 1
# of Rooms: 7
# of Bedrooms: 2
# of Bathrooms (Total): 2
# of Full Bathrooms: 1
# of Half Bathrooms: 1
Security Deposit: 3100
Rent: $3,100
Tenant Pays: Electric,Gas,Heat,Other
Lease Expiration Date: Wednesday, September 1, 2027
Unit Type 2 Information
Floor Number: 2
# of Rooms: 8
# of Bedrooms: 3
# of Bathrooms (Total): 2
Tenant Pays: All
Building Information
# Of Units in Building: 2
Financial
Tax Information
Tax Annual Amount: $18,223.49
Tax Year: 2025

Sale and tax history
Year Property tax Land + Additions Assessment
2023 $20,399 (+2.7%) $39,062 + $60,937 $99,999
2022 $19,865 (+2.2%) $39,062 + $60,937 $99,999

Public facts
Beds: 6
Baths: 3.0
Style: Multi-Family (5+ Unit)
`;

const listing = (over = {}) => ({
  address: '3431 N Paulina St',
  salePrice: 1150000,
  annualPropertyTax: null,
  monthlyHoa: null,
  sqft: 3267,
  listingType: 'multi-family',
  rentSource: 'description',
  units: [{ beds: 2, baths: 1.5, rent: null }, { beds: 3, baths: 2, rent: null }],
  ...over,
});

test('rejects the payment-calculator figure reported as rent', () => {
  const { listing: out, warnings } = verifyExtraction(
    listing({ units: [{ beds: 2, baths: 1.5, rent: 9328 }, { beds: 3, baths: 2, rent: null }] }),
    PAGE,
  );
  assert.equal(out.units[0].rent, null);
  assert.match(warnings.join(' '), /9,328/);
  assert.match(warnings.join(' '), /payment-calculator/);
});

test('accepts a rent the page states next to a rent label', () => {
  const { listing: out, warnings } = verifyExtraction(
    listing({ units: [{ beds: 2, baths: 1.5, rent: 3100 }, { beds: 3, baths: 2, rent: null }] }),
    PAGE,
  );
  assert.equal(out.units[0].rent, 3100);
  assert.deepEqual(warnings, []);
});

test('rejects rent copied onto a unit the page says nothing about', () => {
  // 3100 IS on the page, but only for unit 1 — verification alone can't catch this,
  // so the guard is the prompt plus the fact that we never backfill over a stated value.
  const { listing: out } = verifyExtraction(
    listing({ units: [{ beds: 2, baths: 1.5, rent: 3100 }, { beds: 3, baths: 2, rent: 99999 }] }),
    PAGE,
  );
  assert.equal(out.units[1].rent, null);
});

test('rejects an assessment mistaken for property tax', () => {
  const { listing: out, warnings } = verifyExtraction(listing({ annualPropertyTax: 99999 }), PAGE);
  assert.equal(out.annualPropertyTax, null);
  assert.match(warnings.join(' '), /99,999/);
});

test('rejects a tax figure implausible against the price', () => {
  const { listing: out, warnings } = verifyExtraction(listing({ annualPropertyTax: 145 }), PAGE);
  assert.equal(out.annualPropertyTax, null);
  assert.match(warnings.join(' '), /implausible/);
});

test('accepts the stated annual tax', () => {
  const { listing: out, warnings } = verifyExtraction(listing({ annualPropertyTax: 18223.49 }), PAGE);
  assert.equal(out.annualPropertyTax, 18223.49);
  assert.deepEqual(warnings, []);
});

test('backfill recovers Tax Annual Amount when the model missed it', () => {
  const { listing: out, notes } = backfillFromText(listing(), PAGE);
  assert.equal(out.annualPropertyTax, 18223.49);
  assert.match(notes.join(' '), /Tax Annual Amount/);
});

test('backfill prefers MLS Tax Annual Amount over the tax history table', () => {
  const { listing: out } = backfillFromText(listing(), PAGE);
  assert.notEqual(out.annualPropertyTax, 20399);
  assert.equal(out.annualPropertyTax, 18223.49);
});

test('backfill recovers per-unit rent from Unit Type blocks', () => {
  const { listing: out, notes } = backfillFromText(listing(), PAGE);
  assert.equal(out.units[0].rent, 3100);
  assert.match(notes.join(' '), /unit 1 rent/);
});

test('backfill leaves unit 2 blank because the page never states its rent', () => {
  const { listing: out } = backfillFromText(listing(), PAGE);
  assert.ok(!out.units[1].rent, `unit 2 rent should be blank, got ${out.units[1].rent}`);
});

test('backfill never overwrites a value that survived verification', () => {
  const seeded = listing({ annualPropertyTax: 20399, units: [{ beds: 2, baths: 1.5, rent: 3250 }, { beds: 3, baths: 2, rent: null }] });
  const { listing: out } = backfillFromText(seeded, PAGE);
  assert.equal(out.annualPropertyTax, 20399);
  assert.equal(out.units[0].rent, 3250);
});

test('full pipeline on the real page: bad model output ends up blank, not wrong', () => {
  // What the local model actually returned: calculator estimate as rent, no tax.
  const modelOutput = listing({
    annualPropertyTax: null,
    units: [{ beds: 2, baths: 1.5, rent: 9328 }, { beds: 3, baths: 2, rent: 9328 }],
  });
  const { listing: checked } = verifyExtraction(modelOutput, PAGE);
  const { listing: final } = backfillFromText(checked, PAGE);

  assert.equal(final.units[0].rent, 3100, 'unit 1 rent recovered from MLS details');
  assert.ok(!final.units[1].rent, 'unit 2 rent stays blank — the page never states it');
  assert.equal(final.annualPropertyTax, 18223.49, 'tax recovered from Tax Annual Amount');
});

test('appearsNear ignores digit-boundary false matches', () => {
  assert.equal(appearsNear('parcel 14194160120000 rent', 1419, /rent/i, null), false);
  assert.equal(appearsNear('Rent: $3,100 monthly', 3100, /rent/i, null), true);
});

test('appearsNear rejects a figure with no qualifying label', () => {
  assert.equal(appearsNear('Est. $9,328/mo payment', 9328, /(rent|lease)/i, /(est\.|payment)/i), false);
});

test('appearsNear lets the nearest label win', () => {
  // The deposit and the rent are the same number; "Rent" sits closer to the second one.
  assert.equal(appearsNear('Security Deposit: 3100\nRent: $3,100', 3100, /rent/i, /deposit/i), true);
  assert.equal(appearsNear('Property tax table\nAssessment $99,999', 99999, /tax/i, /assessment/i), false);
});

// The bug: the panel titled the Paulina St listing "6240 N Avondale Ave" — a similar-homes JSON-LD entry.
const PAULINA_PATH = '/IL/Chicago/3431-N-Paulina-St-60657/home/13418291';

test('picks the subject property over a similar-homes JSON-LD address', () => {
  const got = pickAddress(
    [
      { text: '6240 N Avondale Ave, Chicago, IL 60631', source: 'json-ld' },
      { text: '3431 N Paulina St, Chicago, IL 60657', source: 'h1' },
    ],
    PAULINA_PATH,
  );
  assert.equal(got.text, '3431 N Paulina St, Chicago, IL 60657');
  assert.equal(got.confirmed, true);
});

test('URL match beats candidate ordering', () => {
  // The wrong address is listed first; the URL still decides.
  const got = pickAddress(
    [
      { text: '6240 N Avondale Ave, Chicago, IL 60631', source: 'json-ld' },
      { text: '999 Nowhere Rd', source: 'title' },
      { text: '3431 N Paulina St, Chicago, IL 60657', source: 'og:title' },
    ],
    PAULINA_PATH,
  );
  assert.equal(got.source, 'og:title');
});

test('falls back to the most trusted candidate when the URL says nothing', () => {
  const got = pickAddress(
    [
      { text: '3431 N Paulina St, Chicago, IL 60657', source: 'h1' },
      { text: '6240 N Avondale Ave, Chicago, IL 60631', source: 'json-ld' },
    ],
    '/listing/98765',
  );
  assert.equal(got.source, 'h1');
  assert.equal(got.confirmed, false, 'unconfirmed, so the panel can flag it');
});

test('a single coincidental token does not count as confirmation', () => {
  const got = pickAddress([{ text: 'Chicago, IL', source: 'h1' }], PAULINA_PATH);
  assert.equal(got.confirmed, false);
});

test('pickAddress survives no candidates', () => {
  assert.deepEqual(pickAddress([], PAULINA_PATH), { text: '', source: 'none', confirmed: false });
  assert.deepEqual(pickAddress(null, null), { text: '', source: 'none', confirmed: false });
});

test('handles empty and malformed input without throwing', () => {
  const { listing: out, warnings } = verifyExtraction({ units: [] }, '');
  assert.deepEqual(out.units, []);
  assert.deepEqual(warnings, []);
  assert.doesNotThrow(() => backfillFromText({ units: [] }, ''));
  assert.doesNotThrow(() => verifyExtraction({}, null));
});
