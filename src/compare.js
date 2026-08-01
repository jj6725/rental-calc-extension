import { compute } from './calc.js';
import { deleteProperty, getProperties } from './storage.js';

const $ = (id) => document.getElementById(id);

const money = (v, d = 0) =>
  (v < 0 ? '-$' : '$') +
  Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (v, d = 2) => `${(v * 100).toFixed(d)}%`;
const cls = (v) => (v >= 0 ? 'pos' : 'neg');

/** Columns are the comparison vocabulary — shared by the table and the side-by-side view. */
const COLUMNS = [
  { key: 'address', label: 'Property', first: true, get: (r) => r.property.address || r.key, sort: 'text' },
  { key: 'salePrice', label: 'Price', get: (r) => r.property.salePrice, fmt: (v) => money(v) },
  { key: 'grossRents', label: 'Gross rent', get: (r) => r.results.grossRents, fmt: (v) => money(v) },
  { key: 'units', label: 'Units', get: (r) => r.property.units.length, fmt: String },
  { key: 'pricePerUnit', label: '$/unit', get: (r) => (r.property.units.length ? r.property.salePrice / r.property.units.length : 0), fmt: (v) => money(v) },
  { key: 'capRate', label: 'Cap rate', get: (r) => r.results.capRate, fmt: (v) => pct(v) },
  { key: 'noi', label: 'Monthly NOI', get: (r) => r.results.noi, fmt: (v) => money(v), color: true },
  { key: 'mortgage', label: 'Mortgage', get: (r) => r.results.mortgage, fmt: (v) => money(v) },
  { key: 'monthlyNet', label: 'Monthly net', get: (r) => r.results.monthlyNet, fmt: (v) => money(v), color: true },
  { key: 'cashInvested', label: 'Cash in', get: (r) => r.results.cashInvested, fmt: (v) => money(v) },
  { key: 'cashOnCash', label: 'Cash-on-cash', get: (r) => r.results.cashOnCash, fmt: (v) => pct(v), color: true },
];

const state = { rows: [], sort: { key: 'cashOnCash', asc: false }, selected: new Set() };

async function load() {
  const all = await getProperties();
  state.rows = Object.entries(all).map(([key, property]) => ({
    key,
    property,
    results: compute(property),
  }));
  render();
}

function sorted() {
  const col = COLUMNS.find((c) => c.key === state.sort.key) || COLUMNS[0];
  const dir = state.sort.asc ? 1 : -1;
  return [...state.rows].sort((a, b) => {
    const x = col.get(a);
    const y = col.get(b);
    if (col.sort === 'text') return String(x).localeCompare(String(y)) * dir;
    return ((Number(x) || 0) - (Number(y) || 0)) * dir;
  });
}

function render() {
  const rows = sorted();
  $('empty').hidden = rows.length > 0;
  $('grid').hidden = rows.length === 0;

  const head =
    '<thead><tr><th></th>' +
    COLUMNS.map((c) => {
      const s = state.sort.key === c.key ? ` sorted${state.sort.asc ? ' asc' : ''}` : '';
      return `<th class="${c.first ? 'first' : ''}${s}" data-key="${c.key}">${c.label}</th>`;
    }).join('') +
    '<th></th></tr></thead>';

  const body =
    '<tbody>' +
    rows
      .map((r) => {
        const cells = COLUMNS.map((c) => {
          const v = c.get(r);
          const text = c.fmt ? c.fmt(Number(v) || 0) : v;
          const color = c.color ? ` class="${cls(Number(v) || 0)}"` : '';
          if (c.first) {
            const host = safeHost(r.property.url || r.key);
            return `<td class="first"><a href="${escapeAttr(r.property.url || r.key)}" target="_blank">${escapeHtml(String(text))}</a>` +
              `<div class="note">${escapeHtml(host)}${r.results.fullyRented ? ' · house hack' : ''}</div></td>`;
          }
          return `<td${color}>${escapeHtml(String(text))}</td>`;
        }).join('');
        return (
          `<tr data-key="${escapeAttr(r.key)}">` +
          `<td><input type="checkbox" class="sel" data-key="${escapeAttr(r.key)}" ${state.selected.has(r.key) ? 'checked' : ''}></td>` +
          cells +
          `<td><button class="link del" data-key="${escapeAttr(r.key)}">delete</button></td></tr>`
        );
      })
      .join('') +
    '</tbody>';

  $('grid').innerHTML = head + body;

  $('grid').querySelectorAll('th[data-key]').forEach((th) =>
    th.addEventListener('click', () => {
      const key = th.dataset.key;
      state.sort = { key, asc: state.sort.key === key ? !state.sort.asc : key === 'address' };
      render();
    }),
  );
  $('grid').querySelectorAll('.sel').forEach((cb) =>
    cb.addEventListener('change', () => {
      cb.checked ? state.selected.add(cb.dataset.key) : state.selected.delete(cb.dataset.key);
      renderSideBySide();
    }),
  );
  $('grid').querySelectorAll('.del').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const row = state.rows.find((r) => r.key === btn.dataset.key);
      if (!confirm(`Delete "${row?.property.address || btn.dataset.key}"?`)) return;
      await deleteProperty(btn.dataset.key);
      state.selected.delete(btn.dataset.key);
      await load();
    }),
  );

  renderSideBySide();
}

function renderSideBySide() {
  const picked = state.rows.filter((r) => state.selected.has(r.key));
  $('sbsCard').hidden = picked.length === 0;
  if (!picked.length) return;

  $('sbs').innerHTML = picked
    .map((r) => {
      const lines = COLUMNS.slice(1)
        .map((c) => {
          const v = Number(c.get(r)) || 0;
          const color = c.color ? ` class="${cls(v)}"` : '';
          return `<tr><td>${c.label}</td><td${color}>${escapeHtml(c.fmt ? c.fmt(v) : String(v))}</td></tr>`;
        })
        .join('');
      const notes = r.property.notes
        ? `<div class="note" style="margin-top:8px">${escapeHtml(r.property.notes)}</div>`
        : '';
      return (
        `<div class="col"><h3>${escapeHtml(r.property.address || r.key)}</h3>` +
        `<table class="breakdown">${lines}</table>${notes}</div>`
      );
    })
    .join('');
}

function exportCsv() {
  const header = COLUMNS.map((c) => c.label).concat('URL', 'Notes');
  const lines = sorted().map((r) =>
    COLUMNS.map((c) => {
      const v = c.get(r);
      return csvCell(c.sort === 'text' ? v : Number(v) || 0);
    })
      .concat(csvCell(r.property.url || r.key), csvCell(r.property.notes || ''))
      .join(','),
  );
  const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `properties-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

const csvCell = (v) => (typeof v === 'number' ? String(v) : `"${String(v).replace(/"/g, '""')}"`);
const escapeHtml = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const escapeAttr = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const safeHost = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

$('export').addEventListener('click', exportCsv);
load();
