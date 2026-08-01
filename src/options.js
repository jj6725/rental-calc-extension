import { DEFAULT_SETTINGS, UTILITY_LABELS } from './defaults.js';
import { testConnection } from './llm.js';
import { getSettings, saveSettings } from './storage.js';

const $ = (id) => document.getElementById(id);

/** Stored as decimals, edited as percents. */
const PCT_FIELDS = [
  'downPct',
  'interestRate',
  'closingCostsPct',
  'pmiAnnualRate',
  'propertyTaxPct',
  'hazardInsurancePct',
  'vacancyPct',
  'maintenancePct',
];
const NUM_FIELDS = ['termYears', 'monthlyHomeInsurance'];
const TEXT_FIELDS = [
  'ollamaUrl',
  'ollamaModel',
  'anthropicKey',
  'anthropicModel',
  'openaiUrl',
  'openaiKey',
  'openaiModel',
];

function renderUtilities(settings) {
  $('utilities').innerHTML = Object.entries(UTILITY_LABELS)
    .map(
      ([k, label]) =>
        `<div class="row"><label>${label}</label><input class="amt util" data-key="${k}" value="${settings.utilities[k] ?? 0}"></div>`,
    )
    .join('');
}

function showProviderSections() {
  const p = $('provider').value;
  document.querySelectorAll('[data-provider]').forEach((el) => {
    el.hidden = el.dataset.provider !== p;
  });
}

function fill(settings) {
  for (const k of PCT_FIELDS) $(k).value = String(+(settings[k] * 100).toFixed(4));
  for (const k of NUM_FIELDS) $(k).value = String(settings[k]);
  for (const k of TEXT_FIELDS) $(k).value = settings[k] ?? '';
  $('provider').value = settings.provider;
  $('autoAnalyze').checked = !!settings.autoAnalyze;
  $('expandDetails').checked = !!settings.expandDetails;
  renderUtilities(settings);
  showProviderSections();
}

function collect() {
  const out = { ...DEFAULT_SETTINGS };
  for (const k of PCT_FIELDS) out[k] = (parseFloat($(k).value) || 0) / 100;
  for (const k of NUM_FIELDS) out[k] = parseFloat($(k).value) || 0;
  for (const k of TEXT_FIELDS) out[k] = $(k).value.trim();
  out.provider = $('provider').value;
  out.autoAnalyze = $('autoAnalyze').checked;
  out.expandDetails = $('expandDetails').checked;
  out.utilities = {};
  document.querySelectorAll('.util').forEach((el) => {
    out.utilities[el.dataset.key] = parseFloat(el.value) || 0;
  });
  return out;
}

$('provider').addEventListener('change', showProviderSections);

$('save').addEventListener('click', async () => {
  await saveSettings(collect());
  $('saved').textContent = `Saved ${new Date().toLocaleTimeString()}.`;
});

$('reset').addEventListener('click', async () => {
  if (!confirm('Reset all settings to defaults? Saved properties are not affected.')) return;
  await saveSettings({ ...DEFAULT_SETTINGS });
  fill(DEFAULT_SETTINGS);
  $('saved').textContent = 'Reset to defaults.';
});

$('test').addEventListener('click', async () => {
  const btn = $('test');
  btn.disabled = true;
  $('testResult').textContent = 'Testing…';
  try {
    const { listing, warnings, notes, problems } = await testConnection(collect());
    const header = problems.length
      ? `⚠ Responded, but got the sample wrong:\n  - ${problems.join('\n  - ')}\n\n` +
        'A model that fails this will misread real listings. Try a larger one — the safety checks catch\n' +
        'bad values but leave the field blank rather than filling it in.\n\n'
      : '✓ Working — extracted the sample correctly, including leaving unit 2 blank.\n\n';
    const detail = [
      warnings.length ? `Rejected by safety checks:\n  - ${warnings.join('\n  - ')}\n` : '',
      notes.length ? `Recovered from text:\n  - ${notes.join('\n  - ')}\n` : '',
      JSON.stringify(listing, null, 2),
    ]
      .filter(Boolean)
      .join('\n');
    $('testResult').textContent = header + detail;
  } catch (e) {
    $('testResult').textContent = `✗ ${e.message}`;
  } finally {
    btn.disabled = false;
  }
});

getSettings().then(fill);
