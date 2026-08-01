/**
 * Injected into the listing page via chrome.scripting.executeScript.
 * Must be fully self-contained — it is serialized into the page world, so no imports or closures.
 *
 * Three things this has to get right that a naive innerText grab does not:
 *   1. MLS details sit behind a "see all details" toggle. Some portals keep that content in the DOM and
 *      merely hide it (textContent recovers it); others don't render it until clicked (only a click
 *      recovers it). We do both.
 *   2. Payment-calculator widgets put a large "$9,328/mo" beside the price. That is a mortgage estimate,
 *      and models happily report it as rent. Those containers are stripped before reading.
 *   3. Portals embed JSON-LD for *other* properties — similar homes, neighborhood listings. Taking the
 *      first address found lands you on someone else's house, so candidates are scored against the URL.
 *
 * @param {boolean} shouldExpand click "show more" style toggles before reading
 * @returns {Promise<{text: string, address: string, addressSource: string, title: string, url: string}>}
 */
export async function harvestPage(shouldExpand) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---- 1. expand collapsed detail sections ----

  const EXPAND_LABEL =
    /^(see|show|view|open|read)\s+(all|more|full|complete|additional)\b|^(all|more|full|mls|property) details\b|^details$|^show more$|^see more$|^view more$/i;

  // Regions where a "more" control is a link to another property, not a disclosure widget.
  const UNSAFE_ANCESTOR =
    'a[href], nav, header, footer, form, [class*="imilar" i], [class*="earby" i], [class*="ecommend" i],' +
    '[class*="arousel" i], [class*="odal" i], [class*="opover" i], [class*="ropdown" i], [role="navigation"],' +
    '[role="dialog"], [class*="earch" i], [class*="ard" i]';

  /**
   * Only click things that structurally cannot navigate.
   *
   * The earlier version excluded anchors with real hrefs and trusted everything else, which navigated:
   * SPA routers, whole-card links, and "expandable" widgets that are really nav. So the rule is now
   * inverted — an element must positively prove it's a disclosure control, not merely fail to look
   * like a link.
   */
  function isSafeToggle(el, label) {
    if (el.closest(UNSAFE_ANCESTOR)) return false;
    if (el.tagName === 'A') return false; // no anchor is worth the risk, fragment or not
    if (el.tagName === 'SUMMARY') return true; // native disclosure, cannot navigate

    // A real disclosure widget names the region it controls, and that region exists.
    const controls = el.getAttribute('aria-controls');
    if (el.getAttribute('aria-expanded') === 'false' && controls) {
      for (const id of controls.split(/\s+/)) if (id && document.getElementById(id)) return true;
    }

    // Otherwise: a plain button (type=submit would post a form) whose label says "see all details".
    return el.tagName === 'BUTTON' && el.type !== 'submit' && EXPAND_LABEL.test(label);
  }

  const startUrl = location.href;
  let navigated = false;
  let clickCount = 0;

  async function expandDetails() {
    // Belt and braces: cancel the default action of any click we dispatch. Handlers still run, so
    // disclosure widgets open, but a stray anchor or form cannot actually navigate.
    let suppressing = false;
    const cancelDefault = (e) => {
      if (suppressing) e.preventDefault();
    };
    const markNavigated = () => {
      navigated = true;
    };
    document.addEventListener('click', cancelDefault, true);
    window.addEventListener('beforeunload', markNavigated);

    try {
      const clicked = new Set();
      for (let pass = 0; pass < 3; pass++) {
        let acted = false;

        for (const el of document.querySelectorAll('details:not([open])')) {
          el.open = true;
          acted = true;
        }

        for (const el of document.querySelectorAll('button, summary, [aria-expanded="false"]')) {
          if (clicked.has(el)) continue;
          const label = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (label.length > 40) continue;
          if (!isSafeToggle(el, label)) continue;

          clicked.add(el);
          suppressing = true;
          try {
            el.click();
            clickCount++;
            acted = true;
          } catch (e) {
            /* detached or guarded node; keep going */
          } finally {
            suppressing = false;
          }

          // A client-side route change won't fire beforeunload — compare the URL after every click
          // and stop the moment anything moves.
          if (location.href !== startUrl || navigated) {
            navigated = true;
            return;
          }
        }

        if (!acted) break;
        await sleep(400); // let lazily-rendered panels mount
        if (location.href !== startUrl) {
          navigated = true;
          return;
        }
      }
    } finally {
      document.removeEventListener('click', cancelDefault, true);
      window.removeEventListener('beforeunload', markNavigated);
    }
  }

  if (shouldExpand) {
    try {
      await expandDetails();
    } catch (e) {
      /* expansion is best-effort; harvest whatever is there */
    }
  }
  if (location.href !== startUrl) navigated = true;

  // ---- 2. serialize the page, minus the noise ----

  const DROP = [
    'script', 'style', 'noscript', 'svg', 'nav', 'footer',
    '[class*="alculator" i]', '[id*="alculator" i]', '[data-rf-test-id*="alculator" i]',
    '[class*="ortgage" i]', '[id*="ortgage" i]',
    '[class*="imilar" i]', '[class*="earby" i]', '[class*="ecommend" i]',
    '[class*="dvertis" i]', '[class*="sponsor" i]',
    '[class*="ffordability" i]', '[class*="reapproval" i]', '[class*="re-approval" i]',
  ];

  const BLOCK = new Set([
    'DIV', 'P', 'LI', 'UL', 'OL', 'TR', 'TD', 'TH', 'TABLE', 'SECTION', 'ARTICLE', 'BR',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'MAIN', 'ASIDE', 'DL', 'DT', 'DD', 'DETAILS', 'SUMMARY',
  ]);

  // textContent (not innerText) so panels that are merely hidden are included, with block tags
  // forced to newlines so labels don't fuse to their values.
  function serialize(root) {
    let out = '';
    (function walk(node) {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) {
          out += child.nodeValue;
        } else if (child.nodeType === 1) {
          const block = BLOCK.has(child.tagName);
          if (block) out += '\n';
          walk(child);
          if (block) out += '\n';
        }
      }
    })(root);
    return out;
  }

  const body = document.body || document.createElement('div');
  const full = serialize(body);

  const clone = body.cloneNode(true);
  for (const sel of DROP) {
    let matches = [];
    try {
      matches = clone.querySelectorAll(sel);
    } catch (e) {
      continue; // a selector this browser dislikes shouldn't cost us the whole harvest
    }
    for (const el of matches) el.remove();
  }
  let stripped = serialize(clone);

  // Substring class matching is blunt: if a top-level wrapper happened to match, we'd have deleted the
  // listing itself. Losing most of the page means the filter misfired, so fall back to the raw text.
  if (full.length > 500 && stripped.length < full.length * 0.4) stripped = full;

  const seen = new Set();
  const lines = [];
  for (const raw of stripped.split('\n')) {
    const line = raw.replace(/[ \t ]+/g, ' ').trim();
    if (!line || line.length > 400) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(line);
  }

  const SIGNAL =
    /(^|\b)(rent|rented|renting|lease[ds]?|tenant|unit type|floor number|# of (bed|bath|room|unit)|units in building|tax annual|property tax|annual tax|hoa|assessment|gross (income|rent))/i;
  const NOT_SIGNAL = /(est\.?\s*\$|estimated (payment|monthly)|principal|mortgage|down payment|pre-?approv|rent (zestimate|estimate))/i;
  const signals = lines.filter((l) => SIGNAL.test(l) && !NOT_SIGNAL.test(l)).slice(0, 150);

  // ---- 3. address: score candidates against the URL, don't trust the first one found ----

  const tidy = (s) =>
    String(s || '')
      .replace(/\s+/g, ' ')
      .split(/\s+[|·–—]\s+/)[0] // "3431 N Paulina St, Chicago, IL 60657 | MLS# 123 | Redfin"
      .replace(/\bMLS\s*#?\s*[\w-]+/i, '')
      .replace(/^[\s"'{}[\],:]+|[\s"'{}[\],:]+$/g, '')
      .trim();

  const candidates = [];
  const push = (text, source) => {
    const t = tidy(text);
    if (t.length >= 5 && t.length <= 160 && /\d/.test(t) && /[a-z]/i.test(t)) candidates.push({ text: t, source });
  };

  push(document.querySelector('h1')?.textContent, 'h1');
  push(document.querySelector('meta[property="og:title"]')?.getAttribute('content'), 'og:title');
  push(document.title, 'title');

  // JSON-LD last: it is the most likely to describe a *different* property.
  for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
    let parsed;
    try {
      parsed = JSON.parse(el.textContent || '{}');
    } catch (e) {
      continue; // portals ship malformed JSON-LD constantly
    }
    const stack = [parsed];
    let guard = 0;
    while (stack.length && guard++ < 500) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) {
        stack.push(...node);
        continue;
      }
      const a = node.address;
      if (typeof a === 'string') push(a, 'json-ld');
      else if (a && typeof a === 'object') {
        push([a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode].filter(Boolean).join(', '), 'json-ld');
      }
      for (const v of Object.values(node)) if (v && typeof v === 'object') stack.push(v);
    }
  }

  // Choosing between candidates happens in verify.js (pickAddress) so it can be unit tested —
  // this function only collects, because it has to stay self-contained for injection.

  const jsonLd = [...document.querySelectorAll('script[type="application/ld+json"]')]
    .map((el) => (el.textContent || '').trim())
    .filter((t) => t && t.length < 6000)
    .join('\n');

  const text = [
    `URL: ${location.href}`,
    `TITLE: ${document.title}`,
    `META: ${document.querySelector('meta[name="description"]')?.getAttribute('content') || ''}`,
    jsonLd ? `JSON-LD:\n${jsonLd}` : '',
    signals.length ? `KEY LINES:\n${signals.join('\n')}` : '',
    `PAGE TEXT:\n${lines.join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 40000);

  return {
    text,
    addressCandidates: candidates.slice(0, 40),
    pathname: location.pathname,
    title: document.title || '',
    url: location.href,
    startUrl,
    navigated,
    clickCount,
  };
}
