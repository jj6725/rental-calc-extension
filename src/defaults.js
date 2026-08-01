/** Settings hold rates; property records hold dollars seeded from them. Everything stays editable. */

export const DEFAULT_SETTINGS = {
  // Financing
  downPct: 0.2,
  interestRate: 0.0666,
  termYears: 30,
  closingCostsPct: 0.03,
  pmiAnnualRate: 0.0075,

  // Carrying costs, as fractions of sale price per year
  propertyTaxPct: 0.012,
  hazardInsurancePct: 0.0026,
  monthlyHomeInsurance: 100,

  // Reserves, as fractions of gross rent
  vacancyPct: 0.05,
  maintenancePct: 0.05,

  // Owner-paid utilities, monthly dollars
  utilities: { waterSewer: 200, garbage: 0, gasElec: 0, lawnSnow: 0 },

  // LLM backend
  provider: 'openai',
  ollamaUrl: '',
  ollamaModel: '',
  anthropicKey: '',
  anthropicModel: 'claude-haiku-4-5-20251001',
  openaiUrl: 'http://localhost:1234/v1',
  openaiKey: '',
  openaiModel: 'google/gemma-3-4b',

  autoAnalyze: true,
  /**
   * Click "see all details" toggles before reading. Recovers MLS data from portals that don't render
   * it until opened. Off by default: hidden-but-present content is already recovered without clicking,
   * so this only helps lazily-rendered pages, and clicking a third-party page can always misfire.
   */
  expandDetails: false,
};

export const UTILITY_LABELS = {
  waterSewer: 'Water / Sewer',
  garbage: 'Garbage & Compost',
  gasElec: 'Gas / Electric',
  lawnSnow: 'Lawn & Snow',
};

/** Auto-analysis fires only on these. Manual analysis works anywhere. */
export const LISTING_PATTERNS = [
  /zillow\.com\/homedetails\//i,
  /redfin\.com\/.+\/home\/\d+/i,
  /realtor\.com\/realestateandhomes-detail\//i,
  /trulia\.com\/p\//i,
  /compass\.com\/listing\//i,
  /homes\.com\/property\//i,
];

export function isListingUrl(url) {
  return typeof url === 'string' && LISTING_PATTERNS.some((re) => re.test(url));
}

/**
 * Build an editable property record from whatever the LLM found plus the user's default rates.
 * Anything the page stated wins over a default; every field lands as a concrete, editable value.
 */
export function seedProperty(extracted, settings) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const e = extracted || {};
  const price = Number(e.salePrice) || 0;
  const prov = {};

  const pick = (key, extractedValue, fallback) => {
    const has = extractedValue !== null && extractedValue !== undefined && extractedValue !== '';
    prov[key] = has ? 'extracted' : 'default';
    return has ? Number(extractedValue) : fallback;
  };

  const units = (Array.isArray(e.units) && e.units.length ? e.units : [{}]).map((u) => ({
    beds: u.beds ?? '',
    baths: u.baths ?? '',
    rent: u.rent ?? '',
    ownerOccupied: false,
  }));
  prov.units = Array.isArray(e.units) && e.units.length ? 'extracted' : 'default';

  return {
    address: e.address || '',
    url: e.url || '',
    listingType: e.listingType || '',
    sqft: e.sqft || '',
    rentSource: e.rentSource || 'absent',
    notes: '',
    savedAt: null,

    salePrice: pick('salePrice', e.salePrice, 0),
    downPct: s.downPct,
    interestRate: s.interestRate,
    termYears: s.termYears,
    closingCosts: price * s.closingCostsPct,
    annualPropertyTax: pick('annualPropertyTax', e.annualPropertyTax, price * s.propertyTaxPct),
    annualHazardInsurance: price * s.hazardInsurancePct,
    monthlyHomeInsurance: s.monthlyHomeInsurance,
    monthlyHoa: pick('monthlyHoa', e.monthlyHoa, 0),
    utilities: { ...s.utilities },
    vacancyPct: s.vacancyPct,
    maintenancePct: s.maintenancePct,
    pmiAnnualRate: s.pmiAnnualRate,
    pmiOverride: null,
    units,

    /** Snapshot so a later change to your defaults doesn't silently rewrite this analysis. */
    assumptionsSnapshot: s,
    provenance: prov,
  };
}
