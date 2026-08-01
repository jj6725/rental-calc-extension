import { compute, num } from './calc.js';
import { DEFAULT_SETTINGS, UTILITY_LABELS, isListingUrl, seedProperty } from './defaults.js';
import { extractListing } from './llm.js';
import { getProperties, getSettings, propertyKey, saveProperty } from './storage.js';
import { pickAddress } from './verify.js';
import { harvestPage } from './harvest.js';

const $ = (id) => document.getElementById(id);

const state = {
  settings: { ...DEFAULT_SETTINGS },
  tabUrl: '',
  key: '',
  property: null,
  results: null,
  busy: false,
};

// ---------- formatting ----------

const money = (v, digits = 0) =>
  (v < 0 ? '-$' : '$') +
  Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

const pct = (v, digits = 2) => `${(v * 100).toFixed(digits)}%`;

/**
 * Models sometimes hand back a JSON fragment, a bare brace, or an empty string as the address.
 * Anything that isn't recognisably an address is dropped so the panel title can fall through.
 */
function cleanAddress(value) {
  const s = String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'{}[\],:]+|[\s"'{}[\],:]+$/g, '')
    .trim();
  if (s.length < 5 || s.length > 160) return '';
  if (/^[{[]/.test(s) || /["']\s*:/.test(s)) return ''; // leftover JSON
  if (!/[a-z]/i.test(s)) return '';
  return s;
}

// ---------- path access ----------

const escapeHtml = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((o, k) => (o[k] ??= {}), obj);
  target[last] = value;
}

/** What a field would be if you'd never touched it — from the assumption snapshot. */
function defaultFor(path, p) {
  const s = p.assumptionsSnapshot || DEFAULT_SETTINGS;
  const price = num(p.salePrice);
  const map = {
    downPct: s.downPct,
    interestRate: s.interestRate,
    termYears: s.termYears,
    closingCosts: price * s.closingCostsPct,
    annualPropertyTax: price * s.propertyTaxPct,
    annualHazardInsurance: price * s.hazardInsurancePct,
    monthlyHomeInsurance: s.monthlyHomeInsurance,
    vacancyPct: s.vacancyPct,
    maintenancePct: s.maintenancePct,
    monthlyHoa: 0,
  };
  if (path.startsWith('utilities.')) return s.utilities[path.split('.')[1]] ?? 0;
  return map[path];
}

// ---------- field rendering ----------

/**
 * One editable row with a provenance badge and a reset control.
 * @param {object} opts {label, path, kind: 'money'|'pct'|'num', hint, resettable}
 */
function field(opts) {
  const { label, path, kind = 'money', hint = '', resettable = true, placeholder = '' } = opts;
  const p = state.property;

  const row = document.createElement('div');
  row.className = 'row';

  const lab = document.createElement('label');
  lab.innerHTML = `<span class="lbl">${label}</span>`;
  if (hint) lab.insertAdjacentHTML('beforeend', ` <span class="note">${hint}</span>`);

  const prov = p.provenance?.[path];
  if (prov === 'extracted' || prov === 'edited') {
    lab.insertAdjacentHTML('beforeend', ` <span class="badge ${prov}">${prov}</span>`);
  }

  const input = document.createElement('input');
  input.type = 'text';
  input.className = (kind === 'text' ? 'wide' : 'amt') + (prov === 'edited' ? ' edited' : '');
  input.placeholder = placeholder;

  const raw = getPath(p, path);
  const toDisplay = (v) =>
    v === null || v === undefined || v === ''
      ? ''
      : kind === 'pct'
        ? String(+(num(v) * 100).toFixed(4))
        : kind === 'money'
          ? String(Math.round(num(v) * 100) / 100)
          : String(v);
  input.value = toDisplay(raw);

  input.addEventListener('input', () => {
    const text = input.value;
    const value =
      kind === 'text'
        ? text
        : text.trim() === ''
          ? kind === 'num'
            ? ''
            : 0
          : kind === 'pct'
            ? num(text) / 100
            : num(text);
    setPath(p, path, value);
    p.provenance ??= {};
    p.provenance[path] = 'edited';
    input.classList.add('edited');
    if (opts.onInput) opts.onInput(value);
    recompute();
    renderResults();
  });

  const wrap = document.createElement('div');
  wrap.style.display = 'flex';
  wrap.style.alignItems = 'center';
  wrap.style.gap = '4px';
  if (kind === 'pct') {
    const s = document.createElement('span');
    s.className = 'note';
    s.textContent = '%';
    wrap.append(input, s);
  } else {
    wrap.append(input);
  }

  if (resettable && defaultFor(path, p) !== undefined) {
    const reset = document.createElement('button');
    reset.className = 'link';
    reset.textContent = '↺';
    reset.title = 'Reset to your default';
    reset.addEventListener('click', () => {
      setPath(p, path, defaultFor(path, p));
      if (p.provenance) delete p.provenance[path];
      renderAll();
    });
    wrap.append(reset);
  }

  row.append(lab, wrap);
  return row;
}

function renderFinancing() {
  const el = $('financing');
  el.replaceChildren(
    field({
      label: 'Address',
      path: 'address',
      kind: 'text',
      resettable: false,
      onInput: (v) => {
        $('address').textContent = v || 'Untitled property';
      },
    }),
    field({ label: 'Sale price', path: 'salePrice' }),
    field({ label: 'Down payment', path: 'downPct', kind: 'pct', hint: `= ${money(state.results.downPayment)}` }),
    field({ label: 'Interest rate', path: 'interestRate', kind: 'pct' }),
    field({ label: 'Term', path: 'termYears', kind: 'num', hint: 'years' }),
    field({ label: 'Closing costs', path: 'closingCosts' }),
    field({
      label: 'PMI',
      path: 'pmiOverride',
      hint: state.results.ltv > 0.8 ? 'auto from LTV' : 'none — 20%+ down',
      placeholder: String(Math.round(state.results.pmi)),
      resettable: false,
    }),
  );
}

function renderExpenses() {
  const el = $('expenses');
  const kids = [
    field({ label: 'Property tax', path: 'annualPropertyTax', hint: 'per year' }),
    field({ label: 'Hazard insurance', path: 'annualHazardInsurance', hint: 'per year' }),
    field({ label: 'Home insurance', path: 'monthlyHomeInsurance', hint: 'per month' }),
    field({ label: 'HOA', path: 'monthlyHoa', hint: 'per month' }),
  ];
  for (const [k, label] of Object.entries(UTILITY_LABELS)) {
    kids.push(field({ label, path: `utilities.${k}`, hint: 'per month' }));
  }
  kids.push(
    field({ label: 'Vacancy reserve', path: 'vacancyPct', kind: 'pct', hint: 'of gross rent' }),
    field({ label: 'Maintenance reserve', path: 'maintenancePct', kind: 'pct', hint: 'of gross rent' }),
  );
  el.replaceChildren(...kids);
}

function renderUnits() {
  const el = $('units');
  el.replaceChildren();

  state.property.units.forEach((u, i) => {
    const box = document.createElement('div');
    box.className = 'unit';

    const hdr = document.createElement('div');
    hdr.className = 'hdr';
    hdr.innerHTML = `<strong>Unit ${i + 1}</strong>`;

    const right = document.createElement('div');
    right.style.display = 'flex';
    right.style.gap = '8px';
    right.style.alignItems = 'center';

    const occLabel = document.createElement('label');
    occLabel.className = 'note';
    occLabel.style.cursor = 'pointer';
    const occ = document.createElement('input');
    occ.type = 'checkbox';
    occ.checked = !!u.ownerOccupied;
    occ.style.width = 'auto';
    occ.addEventListener('change', () => {
      u.ownerOccupied = occ.checked;
      renderAll();
    });
    occLabel.append(occ, document.createTextNode(' I live here'));

    right.append(occLabel);
    if (state.property.units.length > 1) {
      const rm = document.createElement('button');
      rm.className = 'link';
      rm.textContent = 'remove';
      rm.addEventListener('click', () => {
        state.property.units.splice(i, 1);
        renderAll();
      });
      right.append(rm);
    }
    hdr.append(right);
    box.append(hdr);

    box.append(
      field({ label: 'Beds', path: `units.${i}.beds`, kind: 'num', resettable: false }),
      field({ label: 'Baths', path: `units.${i}.baths`, kind: 'num', resettable: false }),
      field({
        label: u.ownerOccupied ? 'Market rent' : 'Rent',
        path: `units.${i}.rent`,
        hint: u.ownerOccupied ? 'not collected — used for the fully-rented view' : 'per month',
        resettable: false,
      }),
    );
    el.append(box);
  });
}

function renderResults() {
  const r = state.results;
  const sign = (v) => (v >= 0 ? 'pos' : 'neg');

  const metric = (k, v, cls = '', wide = false) =>
    `<div class="metric${wide ? ' wide' : ''}"><div class="k">${k}</div><div class="v ${cls}">${v}</div></div>`;

  $('metrics').innerHTML = [
    metric('Cash-on-cash return', pct(r.cashOnCash), sign(r.cashOnCash), true),
    metric('Monthly net', money(r.monthlyNet), sign(r.monthlyNet)),
    metric('Cap rate', pct(r.capRate)),
    metric('Monthly NOI', money(r.noi), sign(r.noi)),
    metric('Cash invested', money(r.cashInvested)),
  ].join('');

  if (r.fullyRented) {
    const f = r.fullyRented;
    $('scenario').innerHTML =
      `You live in a unit, so <strong>${money(r.monthlyNet)}/mo</strong> is your effective housing cost, ` +
      `not a loss. Fully rented it would run <strong class="${f.monthlyNet >= 0 ? 'pos' : 'neg'}">` +
      `${money(f.monthlyNet)}/mo</strong> at <strong>${pct(f.cashOnCash)}</strong> cash-on-cash.`;
  } else {
    $('scenario').textContent = '';
  }

  // Rejected values are surfaced, not hidden — a blank field you know about beats a wrong number.
  const warnings = [...(state.property.extractionWarnings || [])];
  if (r.unitsMissingRent > 0)
    warnings.push(`${r.unitsMissingRent} unit(s) have bedrooms but no rent — the return is understated.`);
  if (num(state.property.salePrice) <= 0) warnings.push('No sale price found. Enter one to get real numbers.');
  if (state.property.rentSource === 'absent' && r.grossRents === 0)
    warnings.push('No rent stated on the page. Enter your own estimate.');

  const notes = state.property.extractionNotes || [];
  $('warnings').innerHTML =
    warnings.map((w) => `⚠ ${escapeHtml(w)}`).join('<br>') +
    (notes.length
      ? `${warnings.length ? '<br>' : ''}<span class="note">Recovered from the page: ${escapeHtml(notes.join('; '))}</span>`
      : '');

  const row = (k, v, cls = '') => `<tr class="${cls}"><td>${k}</td><td>${v}</td></tr>`;
  $('breakdown').innerHTML = [
    row('Gross rents', money(r.grossRents, 2)),
    row('Property taxes', `-${money(r.propertyTax, 2)}`, 'sub'),
    row('Insurance', `-${money(r.insurance, 2)}`, 'sub'),
    r.utilities ? row('Owner-paid utilities', `-${money(r.utilities, 2)}`, 'sub') : '',
    r.hoa ? row('HOA', `-${money(r.hoa, 2)}`, 'sub') : '',
    row('Vacancy reserve', `-${money(r.vacancy, 2)}`, 'sub'),
    row('Maintenance reserve', `-${money(r.maintenance, 2)}`, 'sub'),
    row('Total operating expenses', `-${money(r.operatingExpenses, 2)}`, 'total'),
    row('Monthly NOI', money(r.noi, 2), 'total'),
    row('Mortgage', `-${money(r.mortgage, 2)}`, 'sub'),
    r.pmi ? row('PMI', `-${money(r.pmi, 2)}`, 'sub') : '',
    row('Monthly net', money(r.monthlyNet, 2), 'total'),
  ].join('');
}

function recompute() {
  state.results = compute(state.property);
}

function renderAll() {
  recompute();
  renderResults();
  renderFinancing();
  renderExpenses();
  renderUnits();
  $('address').textContent = state.property.address || 'Untitled property';
  $('notes').value = state.property.notes || '';
  $('app').hidden = false;
}

// ---------- flow ----------

function setStatus(text, isError = false) {
  $('status').textContent = isError ? '' : text;
  $('error').textContent = isError ? text : '';
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function analyze() {
  if (state.busy) return;
  const tab = await activeTab();
  if (!tab?.id || !/^https?:/.test(tab.url || '')) {
    setStatus('Open a listing page first.', true);
    return;
  }

  state.busy = true;
  $('analyze').disabled = true;
  setStatus(`Reading page via ${state.settings.provider}…`);
  $('error').textContent = '';

  try {
    const [{ result: harvest }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: harvestPage,
      args: [!!state.settings.expandDetails],
    });

    // If the page moved while we were expanding sections, everything below would describe a different
    // property. Refuse outright — analyzing the wrong listing is far worse than not analyzing.
    if (harvest.navigated || propertyKey(harvest.url) !== propertyKey(tab.url)) {
      throw new Error(
        'The page navigated while expanding its detail sections, so the text no longer describes the ' +
          'listing you opened. Nothing was analyzed.\n\n' +
          `Started on: ${harvest.startUrl}\nEnded on: ${harvest.url}\n\n` +
          'Go back to the listing and turn off "Expand see all details" in Settings, then Analyze again.',
      );
    }

    // Resolve the address from the page, not the model: portals embed JSON-LD for similar homes,
    // and the URL slug is the only thing that reliably identifies the subject property.
    const picked = pickAddress(harvest.addressCandidates, harvest.pathname);
    const hint = picked.text ? `SUBJECT PROPERTY ADDRESS: ${picked.text}\n\n` : '';

    const { listing, warnings, notes } = await extractListing(hint + harvest.text, state.settings);
    listing.url = tab.url;
    listing.address = cleanAddress(picked.text) || cleanAddress(listing.address) || cleanAddress(harvest.title) || tab.url;

    const property = seedProperty(listing, state.settings);
    property.extractionWarnings = [...warnings];
    property.extractionNotes = notes;
    if (picked.text && !picked.confirmed) {
      property.extractionWarnings.push(
        `Address "${picked.text}" couldn't be confirmed against the listing URL — check it before saving.`,
      );
    }

    state.tabUrl = tab.url;
    state.key = propertyKey(tab.url);
    state.property = property;
    renderAll();
    setStatus(
      `Extracted · rent source: ${listing.rentSource}` +
        (harvest.clickCount ? ` · expanded ${harvest.clickCount} section(s)` : '') +
        (warnings.length ? ` · ${warnings.length} value(s) rejected` : ''),
    );
    $('saveNote').textContent = 'Not saved yet.';
  } catch (e) {
    const msg = String(e?.message || e);
    setStatus(
      state.settings.provider === 'ollama' && /fetch|Failed|NetworkError/i.test(msg)
        ? `Couldn't reach Ollama at ${state.settings.ollamaUrl}.\n` +
            'Make sure it is running, and that it allows the extension:\n' +
            '  OLLAMA_ORIGINS="chrome-extension://*" ollama serve\n\n' +
            msg
        : msg,
      true,
    );
  } finally {
    state.busy = false;
    $('analyze').disabled = false;
  }
}

/** Load a saved record for this tab if we have one; otherwise auto-analyze when it looks like a listing. */
async function syncToTab() {
  const tab = await activeTab();
  const url = tab?.url || '';
  if (url === state.tabUrl) return;

  const key = propertyKey(url);
  const saved = (await getProperties())[key];

  if (saved) {
    state.tabUrl = url;
    state.key = key;
    state.property = saved;
    renderAll();
    setStatus(`Saved analysis · ${new Date(saved.updatedAt).toLocaleDateString()}`);
    $('saveNote').textContent = 'Loaded from your saved properties. Re-analyze to refresh from the page.';
    return;
  }

  if (isListingUrl(url) && state.settings.autoAnalyze) {
    state.tabUrl = '';
    await analyze();
  } else if (url !== state.tabUrl) {
    state.tabUrl = url;
    setStatus(isListingUrl(url) ? 'Listing detected. Click Analyze.' : 'Not a recognized listing — Analyze still works.');
  }
}

async function init() {
  state.settings = await getSettings();

  $('analyze').addEventListener('click', () => {
    state.tabUrl = '';
    analyze();
  });
  $('addUnit').addEventListener('click', () => {
    state.property.units.push({ beds: '', baths: '', rent: '', ownerOccupied: false });
    renderAll();
  });
  $('notes').addEventListener('input', (e) => {
    state.property.notes = e.target.value;
  });
  $('save').addEventListener('click', async () => {
    await saveProperty(state.key, state.property);
    $('saveNote').textContent = `Saved ${new Date().toLocaleTimeString()}.`;
  });
  $('compare').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/compare.html') });
  });
  $('options').addEventListener('click', () => chrome.runtime.openOptionsPage());

  chrome.tabs.onActivated.addListener(syncToTab);
  chrome.tabs.onUpdated.addListener((_id, info) => {
    if (info.status === 'complete') syncToTab();
  });

  await syncToTab();
}

init();
