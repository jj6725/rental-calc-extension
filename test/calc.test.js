import test from 'node:test';
import assert from 'node:assert/strict';
import { compute, monthlyMortgage } from '../src/calc.js';

const close = (a, b, tol = 0.01) =>
  assert.ok(Math.abs(a - b) <= tol, `expected ${a} to be within ${tol} of ${b}`);

/** The property from the original spreadsheet, owner-occupying unit 1. */
const spreadsheetProperty = {
  salePrice: 1350000,
  downPct: 0.2,
  interestRate: 0.0666,
  termYears: 30,
  closingCosts: 0,
  annualPropertyTax: 16184,
  annualHazardInsurance: 3506.99,
  monthlyHomeInsurance: 100,
  monthlyHoa: 0,
  utilities: { waterSewer: 200, garbage: 0, gasElec: 0, lawnSnow: 0 },
  vacancyPct: 0.05,
  maintenancePct: 0.05,
  pmiAnnualRate: 0.0075,
  pmiOverride: null,
  units: [
    { beds: 4, baths: 2, rent: 4175, ownerOccupied: true },
    { beds: 4, baths: 3, rent: 4175, ownerOccupied: false },
  ],
};

test('mortgage payment matches the spreadsheet', () => {
  close(monthlyMortgage(1080000, 0.0666, 30), 6940.37);
});

test('zero-interest loan amortizes linearly', () => {
  close(monthlyMortgage(360000, 0, 30), 1000);
});

test('spreadsheet property, corrected math', () => {
  const r = compute(spreadsheetProperty);

  close(r.downPayment, 270000);
  close(r.principal, 1080000);
  close(r.mortgage, 6940.37);
  close(r.grossRents, 4175);

  // Water/sewer now reaches op-ex, and 5%/5% reserves apply. The sheet had $1,930.92.
  close(r.operatingExpenses, 2358.42);
  close(r.noi, 1816.58);
  close(r.capRate, 0.016147, 0.00001);

  close(r.monthlyNet, -5123.79);
  close(r.annualNet, -61485.44);

  // Cash-on-cash against the $270K actually invested, not the sale price.
  close(r.cashOnCash, -0.2277, 0.0001);
  close(r.legacyRoi, -0.04555, 0.0001);
});

test('PMI is zero at 20% down and excluded from NOI', () => {
  const r = compute(spreadsheetProperty);
  assert.equal(r.pmi, 0);

  const low = compute({ ...spreadsheetProperty, downPct: 0.1 });
  close(low.pmi, (1215000 * 0.0075) / 12);
  // NOI must not move when only the financing changes.
  close(low.noi, r.noi);
  close(low.capRate, r.capRate, 0.00001);
  // ...but monthly net must.
  assert.ok(low.monthlyNet < r.monthlyNet);
});

test('pmiOverride wins over the LTV rule', () => {
  const r = compute({ ...spreadsheetProperty, pmiOverride: 190 });
  close(r.pmi, 190);
  close(r.monthlyNet, -5313.79);
});

test('utilities all flow into operating expenses', () => {
  const withNone = compute({ ...spreadsheetProperty, utilities: {} });
  const withAll = compute({
    ...spreadsheetProperty,
    utilities: { waterSewer: 200, garbage: 50, gasElec: 75, lawnSnow: 25 },
  });
  close(withAll.operatingExpenses - withNone.operatingExpenses, 350);
});

test('house hack exposes the fully-rented scenario', () => {
  const r = compute(spreadsheetProperty);
  assert.equal(r.ownerOccupiedCount, 1);
  close(r.fullyRented.grossRents, 8350);
  // Reserves scale with the larger rent roll, so net improves by less than the added rent.
  assert.ok(r.fullyRented.monthlyNet > r.monthlyNet);
  close(r.fullyRented.monthlyNet, r.monthlyNet + 4175 * 0.9);
  assert.equal(r.fullyRented.fullyRented, null);
});

test('fully rented property reports no owner-occupied scenario', () => {
  const r = compute({
    ...spreadsheetProperty,
    units: spreadsheetProperty.units.map((u) => ({ ...u, ownerOccupied: false })),
  });
  assert.equal(r.fullyRented, null);
  close(r.grossRents, 8350);
});

test('units with beds but no rent are flagged', () => {
  const r = compute({
    ...spreadsheetProperty,
    units: [
      { beds: 4, baths: 2, rent: 0, ownerOccupied: false },
      { beds: 4, baths: 3, rent: 4175, ownerOccupied: false },
    ],
  });
  assert.equal(r.unitsMissingRent, 1);
});

test('empty property does not divide by zero', () => {
  const r = compute({ utilities: {}, units: [] });
  assert.ok(Object.values(r).every((v) => v === null || typeof v !== 'number' || Number.isFinite(v)));
  assert.equal(r.capRate, 0);
  assert.equal(r.cashOnCash, 0);
});

test('currency strings are tolerated', () => {
  const r = compute({ ...spreadsheetProperty, salePrice: '$1,350,000.00', annualPropertyTax: '16,184' });
  close(r.downPayment, 270000);
  close(r.propertyTax, 1348.67);
});
