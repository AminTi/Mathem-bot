// Mathem cart bot, cloud version: a small web page you open on your phone.
// You type your Mathem email + password on the page each run; nothing is stored.
// Env: PORT (default 3000)
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { aiEnabled, generateList } from './ai.js';
import { parseList, parseLine, login, fillCart, planList, dismissCookies, BASE } from './lib.js';

const PORT = Number(process.env.PORT ?? 3000);
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function readBody(req, limit = 50_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

let running = false;

const newPage = (browser) => browser.newPage({ locale: 'sv-SE', viewport: { width: 1280, height: 900 }, userAgent: UA });
const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');

// Step 1: understand + correct the list and find products. No login needed, nothing is added.
async function runPreview({ list }, send, ctl = {}) {
  const items = parseList(str(list, 20000)).slice(0, 100);
  if (!items.length) return send({ type: 'line', text: 'The list is empty.\n' });
  send({ type: 'items', items: items.map(({ qty, query, line }) => ({ qty, query, line })) });
  const browser = await chromium.launch({ headless: true });
  ctl.browser = browser; // lets Stop close it
  if (ctl.stopped) { await browser.close(); return; }
  try {
    const page = await newPage(browser);
    await page.goto(BASE);
    await dismissCookies(page);
    await planList(page, items, (r) => send({ type: 'item', ...r }), (text) => send({ type: 'line', text: text + '\n' }));
  } finally {
    await browser.close();
  }
}

// Step 2: log in and add exactly the checked products. Streams one JSON object per line.
async function runOrder({ email, password, items: raw }, send, ctl = {}) {
  const write = (text) => send({ type: 'line', text });
  const items = (Array.isArray(raw) ? raw : []).slice(0, 100).map((it) => {
    const query = str(it.query) || str(it.pick);
    return { ...parseLine(query), query, qty: Math.min(Math.max(1, Number(it.qty) || 1), 50),
      pick: str(it.pick) || undefined, pickDetail: str(it.pickDetail) || undefined };
  }).filter((it) => it.query);
  if (!items.length) return write('Nothing to add. Check the list first.\n');
  send({ type: 'items', items: items.map(({ qty, query }) => ({ qty, query })) });

  const browser = await chromium.launch({ headless: true });
  ctl.browser = browser; // lets Stop close it
  if (ctl.stopped) { await browser.close(); return; }
  try {
    const page = await newPage(browser);
    write('Logging in to Mathem...\n');
    await login(page, str(email), str(password));
    write(`Adding ${items.length} items...\n\n`);
    await fillCart(page, items, (line) => write(line + '\n'), (r) => send({ type: 'item', ...r }));
    write('\nOpen the Mathem app to check the cart and pay.\n');
  } finally {
    await browser.close();
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(readFileSync(new URL('./page.html', import.meta.url)));
    }
    if (req.method === 'POST' && req.url === '/generate') {
      const b = JSON.parse(await readBody(req, 50_000));
      const period = { week: '1 week', '2weeks': '2 weeks', month: '1 month' }[b.period];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (!period) return res.end(JSON.stringify({ error: 'Pick 1 week, 2 weeks or 1 month.' }));
      if (!aiEnabled()) return res.end(JSON.stringify({ error: 'AI is not set up (no GitHub token in Railway).' }));
      try { return res.end(JSON.stringify({ list: await generateList(period, str(b.note, 300), str(b.previous, 5000)) })); }
      catch (e) { return res.end(JSON.stringify({ error: 'AI failed: ' + e.message.split('\n')[0] })); }
    }
    if (req.method === 'POST' && (req.url === '/run' || req.url === '/preview')) {
      if (running) { res.writeHead(409); return res.end('Already running, wait a minute.'); }
      const body = JSON.parse(await readBody(req, 200_000));
      running = true;
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' });
      const send = (o) => res.write(JSON.stringify(o) + '\n');
      try {
        // Stop button: the page aborts the request -> close the browser, which ends the run
        const ctl = { stopped: false, browser: null };
        res.on('close', () => { if (!res.writableEnded) { ctl.stopped = true; ctl.browser?.close().catch(() => {}); } });
        await (req.url === '/preview' ? runPreview : runOrder)(body, send, ctl);
      } catch (e) {
        send({ type: 'error', text: e.message.split('\n')[0] });
      } finally {
        running = false;
        res.end();
      }
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  } catch (e) {
    if (!res.headersSent) res.writeHead(400);
    res.end(`Error: ${e.message}`);
  }
});

server.listen(PORT, () => console.log(`mathem-bot on port ${PORT}`));
