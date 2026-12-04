// Shared Mathem logic, used by bot.js (your Mac) and server.js (the cloud).
import { aiEnabled, understandList, chooseProducts } from './ai.js';
export const BASE = 'https://www.mathem.se';

function num(t) { return Number(String(t).replace(/\s/g, '').replace(',', '.')); }
function words(t) { return t.toLowerCase().split(/[^\p{L}\p{N}%,.-]+/u).map((w) => w.replace(/^[,.-]+|[,.-]+$/g, '')).filter((w) => w.length > 1); }
// "bananer" -> "banan", "räkor" -> "räk", "äpplen" -> "äppl"
function stem(w) { return w.length > 4 ? w.replace(/(erna|arna|orna|na|er|ar|or|en|n)$/, '') : w; }
// Words Mathem names differently from how people write them
const SYNONYMS = {
  köttfärs: ['köttfärs', 'nötfärs', 'blandfärs'],
  kaffekapslar: ['kaffekapslar', 'kapslar', 'kapsel'],
  nötter: ['nötter', 'nötmix', 'nöt'],
  yoghurt: ['yoghurt', 'yogurt'],
  kebab: ['kebabkött', 'kebab'],
  grädde: ['vispgrädde', 'matlagningsgrädde', 'grädde'],
};
// Products that only *contain* the thing (sauce, spice, flavoured...) are skipped
// unless you asked for them ("tacosås" in your list is fine).
const SIDE_PRODUCT = /(sås|krydd|dressing|marinad|syrad|smaksatt|chips|godis|dryck|buljong|fond)/i;
const ADD_LABEL = 'Lägg till i varukorgen';

const SIZE_RE = /(\d+(?:[.,]\d+)?)\s*(kg|g|l|dl|cl|ml|st)\b/i;
const TO_BASE = { kg: [1, 'kg'], g: [0.001, 'kg'], l: [1, 'l'], dl: [0.1, 'l'], cl: [0.01, 'l'], ml: [0.001, 'l'], st: [1, 'st'] };
export function toBase(amount, u) {
  const f = TO_BASE[u.toLowerCase()];
  return f ? { amount: amount * f[0], unit: f[1] } : null;
}

// One line of your list -> what to look for. Understands:
//   "2x mjölk", "Yoghurt × 2", "Nötter, 1 kg", "Pasta (Barilla penne)", "Festis, 1 kartong"
export function parseLine(raw) {
  let l = raw.trim().replace(/^[x×*•-]\s+(?=\D)/i, ''), qty = 1, m;   // "x Festis", "- Ägg"
  if ((m = l.match(/^(\d+)\s*(?:[x×]|st)\s+(.+)$/i))) { qty = Number(m[1]); l = m[2]; }          // "2x Yoghurt"
  else if ((m = l.match(/^(.+?)\s*[x×]\s*(\d+)$/i))) { l = m[1]; qty = Number(m[2]); }          // "Yoghurt × 2"
  else if ((m = l.match(/^(\d+)\s*[a-zåäö]?(?=\p{Lu})(.+)$/u))) { qty = Number(m[1]); l = m[2]; } // "3cLök", "3Lök"
  else if ((m = l.match(/^(\d+)\s+(?!(?:kg|g|l|dl|cl|ml|st|p|pack)\b)(.+)$/i))) { qty = Number(m[1]); l = m[2]; } // "3 Vitlök"
  l = l.replace(/^(\d+(?:[.,]\d+)?\s*(?:kg|g|l|dl|cl|ml))\s+(.+)$/i, '$2, $1');                  // "2 kg potatis" -> "potatis, 2 kg"
  const shown = l.trim();
  const prefer = [];
  // "(Barilla penne)" -> preferred words (brand, kind)
  l = l.replace(/\(([^)]*)\)/g, (_, inner) => { prefer.push(...words(inner)); return ' '; });
  // ", 1 kg" -> preferred size; other words after the comma are preferred too
  let size = null;
  const [main, ...rest] = l.split(',');
  const hint = rest.join(' ');
  const sm = hint.match(SIZE_RE);
  if (sm) size = toBase(num(sm[1]), sm[2]);
  prefer.push(...words(hint.replace(SIZE_RE, ' ')).filter((w) => !/^\d+$/.test(w)));
  return { qty: Math.min(Math.max(1, qty), 50), query: shown,
    main: words(main), prefer, size };
}

// A part after a comma that is a hint for the item before it, not a new item:
// "1 kg", "500 g", "2 st", "1 kartong", "ca 1 kg"
const HINT_RE = /^(?:ca\.?\s*)?\d+(?:[.,]\d+)?\s*[\p{L}%]*\.?$/u;

// "Kyckling, räkor, kebab, ..." on one line -> one item each.
// Splits on commas and semicolons (not inside parentheses) and keeps
// size hints with their item ("Nötter, 1 kg" stays one item).
export function splitItems(line) {
  const parts = [];
  if (line.trim().startsWith('#')) return [line];
  const chars = [...line];
  let depth = 0, cur = '';
  chars.forEach((ch, i) => {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    const decimal = ch === ',' && /\d/.test(chars[i - 1] ?? '') && /\d/.test(chars[i + 1] ?? '');   // "1,5%"
    if ((ch === ',' || ch === ';') && depth === 0 && !decimal) { parts.push(cur); cur = ''; }
    else cur += ch;
  });
  parts.push(cur);
  const out = [];
  for (let p of parts) {
    p = p.trim().replace(/\.$/, '').trim();
    if (!p) continue;
    if (out.length && HINT_RE.test(p)) out[out.length - 1] += `, ${p}`;
    else out.push(p);
  }
  return out;
}

export function parseList(text) {
  return text.split('\n')
    .flatMap((l, line) => splitItems(l).map((part) => ({ l: part, line })))
    .filter(({ l }) => l && !l.startsWith('#'))
    .map(({ l, line }) => ({ ...parseLine(l), line, raw: l }))
    .filter((it) => it.main.length || it.prefer.length);
}

export async function dismissCookies(page) {
  const btn = page.getByRole('button', { name: /godkänn|acceptera|accept/i }).first();
  if (await btn.isVisible({ timeout: 3000 }).catch(() => false)) await btn.click();
}

// Logs in with email + password. Throws with a clear message if it fails.
export async function login(page, email, password) {
  if (!email || !password) throw new Error('MATHEM_EMAIL and MATHEM_PASSWORD are not set.');
  await page.goto(`${BASE}/se/user/login/`);
  await dismissCookies(page);
  await page.locator('#email-input').fill(email);
  await page.locator('#password-input').fill(password);
  await page.locator('#password-input').press('Enter');
  const left = await page.waitForURL((u) => !u.pathname.includes('/user/login'), { timeout: 15000 })
    .then(() => true, () => false);
  if (!left) {
    const msg = await page.locator('[role=alert], [class*=error i]').first().innerText().catch(() => '');
    throw new Error(`Mathem login failed${msg ? ': ' + msg.trim() : ' (check email and password)'}`);
  }
}


// Reads one result card: "Name | 500 g, Brand | [badges] | 58,95 kr | 117,90 kr /kg"
export function parseCard(text) {
  const parts = text.replace(/[\u00a0\u2009\u202f]/g, ' ').split('\n').map((x) => x.trim()).filter(Boolean);
  const name = parts[0] ?? '?';
  const priceTok = parts.find((x) => /^\d[\d\s]*,\d{2} kr$/.test(x));
  const price = priceTok ? num(priceTok.replace(' kr', '')) : null;
  let unitPrice = null, unit = null;
  const u = parts.map((x) => x.match(/^(\d[\d\s]*,\d{2}) kr ?\/ ?(kg|l|st)$/)).find(Boolean);
  if (u) { unitPrice = num(u[1]); unit = u[2]; }
  else if (price != null) {
    // Sale items show the old price instead: work it out from the pack size
    const m = (parts[1] ?? '').match(/^(\d+(?:,\d+)?)\s*(kg|g|l|dl|cl|ml|st)\b/i);
    if (m) {
      const q = num(m[1]), k = m[2].toLowerCase();
      const f = { kg: [1, 'kg'], g: [1000, 'kg'], l: [1, 'l'], dl: [10, 'l'], cl: [100, 'l'], ml: [1000, 'l'], st: [1, 'st'] }[k];
      if (f && q > 0) { unitPrice = (price * f[0]) / q; unit = f[1]; }
    }
  }
  // Multi-buy deals like "2 för 159 kr": price per pack when you buy that many
  const d = parts.map((x) => x.match(/^(\d+) för (\d[\d\s]*(?:,\d{2})?) ?kr$/i)).find(Boolean);
  const deal = d ? { n: Number(d[1]), total: num(d[2]), each: num(d[2]) / Number(d[1]) } : null;
  return { name, detail: parts[1] ?? '', price, unitPrice, unit, deal };
}

// How well one word matches a product: 0 = not at all ... 4.5 = it IS the first word of the name.
function wordScore(card, w) {
  const nameWords = words(card.name);
  const hay = (card.name + ' ' + card.detail).toLowerCase();
  let best = 0;
  for (const alt of SYNONYMS[w] ?? [w]) {
    const st = stem(alt);
    nameWords.forEach((nw, i) => {
      let sc = 0;
      if (nw === alt || stem(nw) === st) sc = 3;          // same word ("lök", "tomater"="tomat")
      else if (nw.startsWith(st)) sc = 2;                  // "kycklingfilé" for "kyckling"
      else if (nw.includes(st)) sc = 1.5;                  // "vispgrädde" for "grädde"
      if (sc && i === 0) sc += 1.5;                        // product type is the first word on Mathem
      best = Math.max(best, sc);
    });
    if (!best && hay.includes(st)) best = 1;               // only in brand/details
  }
  return best;
}
const matchScore = (card, req) => {
  let total = 0;
  for (const w of req) { const sc = wordScore(card, w); if (!sc) return 0; total += sc; }
  return total;
};
function cardSize(c) {
  const m = c.detail.match(/^(\d+(?:,\d+)?)\s*(kg|g|l|dl|cl|ml|st)\b/i);
  return m ? toBase(num(m[1]), m[2]) : null;
}

// Picks the product for one list item:
//  1. only products whose name really matches your words (best-matching ones only)
//  2. prefer the brand/kind in ( ) and the size after the comma, if any match
//  3. then the cheapest per kg/l/st
export function pickBest(cards, item) {
  const priced = cards.filter((c) => c.price != null);
  let req = item.main.length ? item.main : item.prefer;
  let scored = priced.map((c) => ({ c, sc: matchScore(c, req) })).filter((x) => x.sc > 0);
  if (!scored.length && item.prefer.length && item.main.length) {
    // "Kaffekapslar (Nespresso)": names may not say "kaffekapslar" but do say "Nespresso"
    req = item.prefer;
    scored = priced.map((c) => ({ c, sc: matchScore(c, req) })).filter((x) => x.sc > 0);
  }
  if (!scored.length) return { card: null };
  const top = Math.max(...scored.map((x) => x.sc));
  const asked = [...item.main, ...item.prefer].join(' ');
  const real = scored.filter((x) => !SIDE_PRODUCT.test(x.c.name) || SIDE_PRODUCT.test(asked));
  if (real.length) scored = real;
  const top2 = Math.max(...scored.map((x) => x.sc));
  let pool = scored.filter((x) => x.sc >= top2 - 0.5).map((x) => x.c);
  const notes = [];

  const pref = item.prefer.filter((w) => !req.includes(w));
  if (pref.length) {
    const p = pool.filter((c) => pref.every((w) => (c.name + ' ' + c.detail).toLowerCase().includes(stem(w))));
    const p1 = p.length ? p : pool.filter((c) => pref.some((w) => (c.name + ' ' + c.detail).toLowerCase().includes(stem(w))));
    if (p1.length) { pool = p1; notes.push(pref.join(' ')); }
  }
  if (item.size) {
    const near = pool.filter((c) => { const z = cardSize(c); return z && z.unit === item.size.unit && z.amount >= item.size.amount * 0.7 && z.amount <= item.size.amount * 1.5; });
    const sz = `${String(item.size.amount).replace('.', ',')} ${item.size.unit}`;
    if (near.length) { pool = near; notes.push(`≈${sz}`); } else notes.push(`no ${sz} pack found`);
  }
  const card = cheapest(pool, { qty: item.qty });
  if (!card) return { card: null };
  return { card, how: `cheapest of ${pool.length}${notes.length ? ` (${notes.join(', ')})` : ''}` };
}

// Cheapest per kg/l/st; compares only within the most common unit, so kg is not compared with st.
// useDeals: count "2 för X kr" deals (only when the item keeps well, or you buy enough anyway).
export function cheapest(pool, { qty = 1, useDeals = false } = {}) {
  pool = pool.filter((c) => c.available !== false);
  if (!pool.length) return null;
  const counts = {};
  for (const c of pool) if (c.unit) counts[c.unit] = (counts[c.unit] ?? 0) + 1;
  const unit = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  const final = unit ? pool.filter((c) => c.unit === unit) : pool;
  const dealOn = (c) => c.deal && c.deal.each < c.price && (useDeals || qty >= c.deal.n);
  const key = (c) => {
    const factor = dealOn(c) ? c.deal.each / c.price : 1;
    return (unit ? c.unitPrice : c.price) * factor;
  };
  const best = final.reduce((a, b) => (key(b) < key(a) ? b : a));
  return dealOn(best) ? { ...best, useDeal: true } : best;
}

const fmt = (n) => n.toFixed(2).replace('.', ',');

async function readTiles(page, q, maxResults) {
  await page.goto(`${BASE}/se/search/products/?q=${encodeURIComponent(q)}`);
  // Every product tile, also ones already in your cart (those show -/+ instead of "add")
  const tiles = page.locator('article[data-testid="product-tile"]').filter({ visible: true });
  if (!(await tiles.first().isVisible({ timeout: 8000 }).catch(() => false))) return [];
  // The cart loads a moment after the products; wait for it before reading tiles
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  const n = Math.min(await tiles.count(), maxResults);
  const cards = [];
  for (let i = 0; i < n; i++) {
    const tile = tiles.nth(i);
    const text = await tile.innerText().catch(() => '');
    const qtyBox = tile.getByTestId('cart-buttons-quantity');
    const inCart = (await qtyBox.count()) ? Number(await qtyBox.first().inputValue().catch(() => '1')) || 1 : 0;
    // Out of stock = no working "add" button
    const add = tile.getByTestId('cart-buttons-add').first();
    const available = (await add.count()) > 0 && (await add.isEnabled().catch(() => false)) && !/slut i lager|tillfälligt slut|ej i lager/i.test(text);
    cards.push({ ...parseCard(text.replace(/\nAntal\n?/g, '\n')), i, tile, inCart, available });
  }
  return cards;
}

// Finds the product for one item without adding it. item.pick = exact product name chosen earlier.
export async function findItem(page, item, maxResults = 24) {
  if (typeof item.main === 'undefined') item = { ...parseLine(item.query), qty: item.qty };
  if (item.pick) {
    const cards = await readTiles(page, item.pick, maxResults);
    const exact = cards.find((c) => c.name === item.pick && (!item.pickDetail || c.detail.startsWith(item.pickDetail)));
    if (exact && exact.available !== false) return { best: exact, how: 'as checked' };
    // Out of stock now: closest equivalent at a similar price (rule), and say what was replaced
    const ref = exact?.unitPrice ?? exact?.price;
    const { card } = pickBest(cards.filter((c) => c !== exact && c.available !== false), { ...item, pick: undefined });
    if (card && (!ref || (card.unitPrice ?? card.price) <= ref * 1.3)) return { best: card, how: `REPLACED ${item.pick} (out of stock)`, replaced: item.pick };
  }
  // Search with everything you wrote first, then with just the main words
  const searches = [...new Set([[...item.main, ...item.prefer].join(' '), item.main.join(' '), item.prefer.join(' ')].filter(Boolean))];
  let firstCards = null;
  for (const q of searches) {
    const cards = await readTiles(page, q, maxResults);
    if (cards.length && !firstCards) firstCards = cards;
    const { card, how } = pickBest(cards, item);
    if (card) return { best: card, how };
  }
  // Not sure: offer Mathem's top results to pick from
  const suggestions = (firstCards ?? []).filter((c) => c.price != null).slice(0, 3)
    .map((c) => ({ name: c.name, detail: c.detail.split(', ')[0], price: fmt(c.price) }));
  return { best: null, suggestions };
}

export const describe = (c, how) => `${c.name} (${c.detail.split(', ')[0]})` +
  (c.price != null ? ` ${fmt(c.price)} kr` : '') +
  (c.unitPrice != null ? `, ${fmt(c.unitPrice)} kr/${c.unit}` : '') + (how ? ` — ${how}` : '');

export async function addItem(page, item, maxResults = 24) {
  if (typeof item.main === 'undefined') item = { ...parseLine(item.query), qty: item.qty, pick: item.pick };
  const { qty } = item;
  const { best, how, suggestions, replaced } = await findItem(page, item, maxResults);
  if (!best) {
    return { ok: false, ask: !!suggestions.length, suggestions,
      why: suggestions.length ? `not sure what "${item.query}" is. Pick one:` : `nothing found for "${item.query}"` };
  }
  const label = describe(best, how);

  // Already in the cart (e.g. from an earlier run): top up the same product, never add a second kind
  const have = best.inCart;
  if (have >= qty) return { ok: true, name: label, product: best.name, added: 0, skipped: true, have, replaced };
  const plus = best.tile.getByTestId('cart-buttons-add').first();
  for (let i = have; i < qty; i++) {
    if (i > have) await page.waitForTimeout(700);
    if (!(await plus.isVisible().catch(() => false))) {
      return { ok: true, name: label, added: i - have, why: `could only add ${i - have} of ${qty - have}` };
    }
    await plus.click();
  }
  await page.waitForTimeout(700);
  // Let Mathem save the change before moving on
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  return { ok: true, name: label, product: best.name, added: qty - have, have, replaced };
}

// Opens the real cart and reads "product name -> amount".
export async function readCart(page) {
  await page.goto(`${BASE}/se/cart/`);
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(1500);
  return page.locator('[data-testid="product-row"]').filter({ visible: true }).evaluateAll((rows) =>
    rows.map((r) => ({
      // Skip deal badges like "2 för 159 kr" / "Extrapris" that come before the name
      name: r.innerText.split('\n').map((x) => x.trim())
        .find((x) => x && !/^(\d+ för .*kr|extrapris|prismatch|nyhet|erbjudande|välj & blanda)$/i.test(x)) ?? '?',
      qty: Number(r.querySelector('[data-testid="cart-buttons-quantity"]')?.value ?? 0),
    })));
}

const suggest = (cards) => [...new Map((cards ?? []).filter((c) => c.price != null && c.available !== false).map((c) => [c.name + c.detail, c])).values()].slice(0, 3)
  .map((c) => ({ name: c.name, detail: c.detail.split(', ')[0], price: fmt(c.price) }));

// Check only: understands the list and finds every item's product, without adding anything.
// onResult({ index, status: 'working'|'found'|'ask'|'missing', name, qty, product, pick, pickDetail, suggestions, note })
// Uses AI when GITHUB_TOKEN is set; otherwise (or if AI fails) the built-in rules.
export async function planList(page, items, onResult = () => {}, log = () => {}) {
  const found = (index, it, card, how, note = '') => onResult({ index, status: 'found', name: it.name ?? it.query, qty: it.qty,
    product: describe(card, how), pick: card.name, pickDetail: card.detail.split(', ')[0], inCart: card.inCart, note });

  let understood = null;
  if (aiEnabled()) {
    try { understood = await understandList(items.map((it) => it.raw ?? it.query)); log('AI: list understood'); }
    catch (e) { log(`AI unavailable (${e.message.split('\n')[0]}), using rules`); }
  }

  if (!understood) {
    for (const [index, it] of items.entries()) {
      onResult({ index, status: 'working' });
      const r = await findItem(page, it).catch((e) => ({ best: null, suggestions: [], err: e.message.split('\n')[0] }));
      if (r.best) found(index, it, r.best, r.how);
      else onResult({ index, status: r.suggestions.length ? 'ask' : 'missing', name: it.query, qty: it.qty, suggestions: r.suggestions,
        detail: r.err ?? (r.suggestions.length ? 'Not sure. Pick one:' : 'Nothing found. Try another word.') });
    }
    return;
  }

  // AI path: search what the AI suggests, then let it say which results fit; code picks the cheapest of those
  const all = [];
  for (const [index, it] of items.entries()) {
    const u = understood[index];
    Object.assign(it, { qty: Number(u.qty) > 0 ? Math.min(Number(u.qty), 50) : it.qty, name: u.name || it.query });
    onResult({ index, status: 'working', name: it.name, qty: it.qty });
    let cards = await readTiles(page, u.search || it.query, 24).catch(() => []);
    if (!cards.length) cards = await readTiles(page, it.query, 24).catch(() => []);
    all.push(cards.filter((c) => c.price != null).slice(0, 15));
  }
  let choices = null;
  try {
    choices = await chooseProducts(items.map((it, i) => ({
      want: understood[i].want, size: understood[i].size, brand: understood[i].brand, fresh: !!understood[i].fresh,
      candidates: all[i].map((c, id) => ({ id, name: c.name, detail: c.detail, price: c.price,
        unitPrice: c.unitPrice && `${fmt(c.unitPrice)} kr/${c.unit}`, deal: c.deal ? `${c.deal.n} för ${fmt(c.deal.total)} kr` : '', available: c.available })),
    })));
  } catch (e) { log(`AI could not choose (${e.message.split('\n')[0]}), using rules`); }

  for (const [index, it] of items.entries()) {
    const cards = all[index];
    const u = understood[index];
    if (!choices) { const r = pickBest(cards, it); if (r.card) { found(index, it, r.card, r.how); continue; } }
    let pool = choices ? (choices[index].ok ?? []).map((id) => cards[id]).filter(Boolean) : [];
    // Named brand is locked: never switch it (rule), ask instead
    const brand = (u.brand ?? '').toLowerCase().trim();
    if (brand) pool = pool.filter((c) => (c.name + ' ' + c.detail).toLowerCase().includes(brand));
    const notes = [];
    if (choices?.[index]?.note) notes.push(choices[index].note);
    const inStock = pool.filter((c) => c.available !== false);
    if (pool.length && !inStock.length) notes.push('out of stock');
    const best = cheapest(inStock, { qty: it.qty, useDeals: !!u.keepsWell });
    if (best) {
      let qty = it.qty;
      if (best.useDeal && qty < best.deal.n) { qty = best.deal.n; notes.push(`deal: ${best.deal.n} för ${fmt(best.deal.total)} kr, buying ${qty}`); }
      else if (best.useDeal) notes.push(`deal: ${best.deal.n} för ${fmt(best.deal.total)} kr`);
      if (brand) notes.push(`brand kept: ${u.brand}`);
      onResult({ index, status: 'found', name: it.name, qty, product: describe(best, `cheapest of ${inStock.length}`),
        pick: best.name, pickDetail: best.detail.split(', ')[0], inCart: best.inCart, note: notes.join(' · ') });
    } else {
      onResult({ index, status: cards.length ? 'ask' : 'missing', name: it.name, qty: it.qty,
        suggestions: suggest(brand ? cards.filter((c) => (c.name + ' ' + c.detail).toLowerCase().includes(brand)).concat(cards) : cards),
        detail: [...notes, brand ? `no ${u.brand} product found, brand not switched` : '', cards.length ? 'Pick one:' : 'Nothing found. Try another word.'].filter(Boolean).join('. ') });
    }
  }
}

// Runs the whole list, then checks the real cart; calls onLine(text) for each line.
// onResult({ index, status: 'added'|'had'|'partial'|'missing', added, have, qty, product, detail }) per item.
export async function fillCart(page, items, onLine = console.log, onResult = () => {}) {
  const problems = [];
  const expected = [];
  for (const [index, item] of items.entries()) {
    onResult({ index, status: 'working' });
    const r = await addItem(page, item).catch((e) => ({ ok: false, why: e.message.split('\n')[0] }));
    // Browser gone (Stop pressed or server restarted): stop instead of failing every item
    if (!r.ok && /has been closed|Target closed/i.test(r.why ?? '')) { onLine('\nStopped: the bot was interrupted. Run again to finish; items already added stay in your cart.'); return problems; }
    onResult({
      index, qty: item.qty, added: r.added ?? 0, have: r.have ?? 0, product: r.name ?? '', detail: r.why ?? '',
      status: r.skipped ? 'had' : r.ok && !r.why ? 'added' : r.ok ? 'partial' : r.ask ? 'ask' : 'missing',
      suggestions: r.suggestions, note: r.replaced ? `Replaced "${r.replaced}" (out of stock)` : '',
    });
    if (r.product) expected.push({ query: item.query, product: r.product, qty: item.qty });
    if (r.skipped) onLine(`• ${item.query}: already ${r.have} in cart, nothing added  →  ${r.name}`);
    else if (r.ok && !r.why) onLine(`✓ ${r.added}x ${item.query}${r.have ? ` (had ${r.have})` : ''}  →  ${r.name}`);
    else {
      onLine(`✗ ${item.qty}x ${item.query}  (${r.why})${r.name ? `  →  ${r.name}` : ''}`);
      problems.push(item.query);
    }
  }

  // Cart check: compare with what Mathem actually saved
  const cart = await readCart(page).catch(() => null);
  if (!cart) onLine('\nCart check: could not read the cart page.');
  else {
    const wrong = [];
    for (const e of expected) {
      const row = cart.find((c) => c.name === e.product);
      if (!row) wrong.push(`${e.query}: "${e.product}" is NOT in the cart`);
      else if (row.qty < e.qty) wrong.push(`${e.query}: cart has ${row.qty}, wanted ${e.qty}`);
    }
    const extra = cart.filter((c) => !expected.some((e) => e.product === c.name));
    onLine(`\nCart check: ${expected.length - wrong.length}/${expected.length} items OK in your Mathem cart.`);
    for (const w of wrong) onLine(`  ⚠ ${w}`);
    if (extra.length) onLine(`  Also in cart (not from this list): ${extra.map((c) => `${c.name} x${c.qty}`).join(', ')}`);
  }

  onLine(`\nDone: ${items.length - problems.length}/${items.length} OK.`);
  if (problems.length) onLine(`Add by hand: ${problems.join(', ')}`);
  return problems;
}
