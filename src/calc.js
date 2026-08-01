/**
 * Pure pro-forma engine. No DOM, no chrome APIs — safe to unit test under node.
 *
 * Deliberate departures from the original spreadsheet (see SPEC.md §6):
 *   - all utility line items actually reach operating expenses
 *   - PMI is a financing cost, so it is excluded from NOI and cap rate
 *   - PMI is derived from LTV rather than typed in
 *   - the headline return is cash-on-cash against cash invested, not net/sale price
 */

/** @param {unknown} v @returns {number} */
export function num(v) {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[$,\s%]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

/**
 * Standard amortized payment.
 * @param {number} principal
 * @param {number} annualRate decimal, e.g. 0.0666
 * @param {number} termYears
 */
export function monthlyMortgage(principal, annualRate, termYears) {
  const n = termYears * 12;
  if (principal <= 0 || n <= 0) return 0;
  const i = annualRate / 12;
  if (i === 0) return principal / n;
  return (principal * i) / (1 - Math.pow(1 + i, -n));
}

/**
 * @typedef {Object} Unit
 * @property {number|string} [beds]
 * @property {number|string} [baths]
 * @property {number|string} [rent] monthly rent, or market rent if owner-occupied
 * @property {boolean} [ownerOccupied]
 *
 * @typedef {Object} ProFormaInput
 * @property {number|string} salePrice
 * @property {number|string} downPct          decimal, 0.2 = 20%
 * @property {number|string} interestRate     decimal, 0.0666 = 6.66%
 * @property {number|string} termYears
 * @property {number|string} closingCosts     dollars
 * @property {number|string} annualPropertyTax
 * @property {number|string} annualHazardInsurance
 * @property {number|string} monthlyHomeInsurance
 * @property {number|string} monthlyHoa
 * @property {Record<string, number|string>} utilities monthly dollars, all owner-paid
 * @property {number|string} vacancyPct       decimal
 * @property {number|string} maintenancePct   decimal
 * @property {number|string} pmiAnnualRate    decimal of principal/yr, applied only above 80% LTV
 * @property {number|string|null} [pmiOverride] monthly dollars; null = auto
 * @property {Unit[]} units
 */

/**
 * @param {ProFormaInput} p
 * @returns {Object} computed results, all monthly unless named otherwise
 */
export function compute(p) {
  const salePrice = num(p.salePrice);
  const downPct = num(p.downPct);
  const downPayment = salePrice * downPct;
  const principal = salePrice - downPayment;
  const ltv = salePrice > 0 ? principal / salePrice : 0;

  const mortgage = monthlyMortgage(principal, num(p.interestRate), num(p.termYears));

  const units = Array.isArray(p.units) ? p.units : [];
  const grossRents = units.reduce((s, u) => s + (u.ownerOccupied ? 0 : num(u.rent)), 0);
  const potentialRents = units.reduce((s, u) => s + num(u.rent), 0);
  const ownerOccupiedCount = units.filter((u) => u.ownerOccupied).length;

  // PMI: auto-zero at 20% down or better. A financing cost, so it stays out of NOI.
  const pmi =
    p.pmiOverride === null || p.pmiOverride === undefined || p.pmiOverride === ''
      ? ltv > 0.8
        ? (principal * num(p.pmiAnnualRate)) / 12
        : 0
      : num(p.pmiOverride);

  const propertyTax = num(p.annualPropertyTax) / 12;
  const insurance = num(p.annualHazardInsurance) / 12 + num(p.monthlyHomeInsurance);
  const utilities = Object.values(p.utilities || {}).reduce((s, v) => s + num(v), 0);
  const hoa = num(p.monthlyHoa);
  const vacancy = grossRents * num(p.vacancyPct);
  const maintenance = grossRents * num(p.maintenancePct);

  const operatingExpenses = propertyTax + insurance + utilities + hoa + vacancy + maintenance;

  const noi = grossRents - operatingExpenses;
  const capRate = salePrice > 0 ? (noi * 12) / salePrice : 0;

  const totalExpenses = operatingExpenses + mortgage + pmi;
  const monthlyNet = grossRents - totalExpenses;

  const cashInvested = downPayment + num(p.closingCosts);
  const cashOnCash = cashInvested > 0 ? (monthlyNet * 12) / cashInvested : 0;

  const results = {
    downPayment,
    principal,
    ltv,
    mortgage,
    pmi,
    grossRents,
    potentialRents,
    propertyTax,
    insurance,
    utilities,
    hoa,
    vacancy,
    maintenance,
    operatingExpenses,
    noi,
    annualNoi: noi * 12,
    capRate,
    totalExpenses,
    monthlyNet,
    annualNet: monthlyNet * 12,
    cashInvested,
    cashOnCash,
    /** The spreadsheet's old denominator, kept only so historical numbers reconcile. */
    legacyRoi: salePrice > 0 ? (monthlyNet * 12) / salePrice : 0,
    ownerOccupiedCount,
    /** Units that look like real units but carry no rent — likely unfilled data. */
    unitsMissingRent: units.filter((u) => !u.ownerOccupied && num(u.beds) > 0 && num(u.rent) <= 0).length,
    fullyRented: null,
  };

  // House-hack view: show the investment case sitting underneath the owner-occupied one.
  if (ownerOccupiedCount > 0) {
    results.fullyRented = compute({
      ...p,
      units: units.map((u) => ({ ...u, ownerOccupied: false })),
    });
  }

  return results;
}
