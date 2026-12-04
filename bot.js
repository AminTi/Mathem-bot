// Mathem cart bot, local version. It never pays.
//
//   npm run order          -> asks for your Mathem login in a popup, fills the cart from list.txt
//   npm run order -- x.txt -> same, from x.txt
//
// Nothing is saved: email and password are asked fresh every time.

import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import readline from 'node:readline/promises';
import { BASE, parseList, login, fillCart, planList } from './lib.js';

const listFile = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'list.txt';
const items = parseList(readFileSync(listFile, 'utf8'));

const POPUP = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Mathem bot – log in</title>
<style>
  body { font: 16px system-ui, sans-serif; display: grid; place-items: center; height: 100vh; margin: 0; background: #fff8e8; }
  form { background: #fff; padding: 28px; border-radius: 14px; box-shadow: 0 6px 30px #0002; width: 320px; }
  h1 { font-size: 20px; margin: 0 0 4px; } p { margin: 0 0 18px; color: #666; font-size: 14px; }
  label { display: block; font-size: 14px; margin: 12px 0 4px; }
  input { width: 100%; box-sizing: border-box; padding: 10px; font-size: 16px; border: 1px solid #ccc; border-radius: 8px; }
  button { width: 100%; margin-top: 18px; padding: 12px; font-size: 16px; font-weight: 600; border: 0; border-radius: 8px; background: #1a7f37; color: #fff; cursor: pointer; }
  #err { color: #b00020; font-size: 14px; margin-top: 12px; min-height: 1em; }
</style></head><body>
<form id="f">
  <h1>Log in to Mathem</h1>
  <p>${items.length} items from ${listFile} will be added to your cart. Nothing is saved.</p>
  <label for="email">Email</label><input id="email" type="email" autocomplete="off" required autofocus>
  <label for="pw">Password</label><input id="pw" type="password" autocomplete="off" required>
  <button>Log in and fill cart</button>
  <div id="err"></div>
</form>
<script>
  document.getElementById('f').onsubmit = (e) => {
    e.preventDefault();
    document.querySelector('button').disabled = true;
    document.querySelector('button').textContent = 'Logging in...';
    window.sendLogin(document.getElementById('email').value.trim(), document.getElementById('pw').value);
  };
</script></body></html>`;

const browser = await chromium.launch({ headless: false });
const page = await browser.newPage({ locale: 'sv-SE', viewport: { width: 1280, height: 900 } });

// exposeFunction can only be registered once, so route later calls to the newest promise
let current;
await page.exposeFunction('sendLogin', (email, password) => current?.({ email, password }));
const ask = async (error = '') => {
  const p = new Promise((r) => (current = r));
  await page.setContent(POPUP);
  if (error) await page.locator('#err').evaluate((el, msg) => (el.textContent = msg), error);
  return p;
};

try {
  // Up to 3 tries, in case of a typo
  let error = '';
  for (let attempt = 1; ; attempt++) {
    const { email, password } = await ask(error);
    try {
      await login(page, email, password);
      break;
    } catch (e) {
      if (attempt === 3) throw e;
      error = e.message.split('\n')[0];
    }
  }
  console.log(`Logged in. Checking ${items.length} items from ${listFile}...\n`);
  const todo = [];
  await planList(page, items, (r) => {
    if (r.status === 'working') return;
    const it = items[r.index];
    if (r.status === 'found') { todo.push({ ...it, qty: r.qty, query: r.name, pick: r.pick, pickDetail: r.pickDetail }); console.log(`  • ${r.qty}x ${r.name}  →  ${r.product}`); }
    else console.log(`  ? ${it.raw}: ${r.detail} ${(r.suggestions ?? []).map((x) => x.name).join(' | ')}`);
  }, (t) => console.log(t));
  console.log(`\nAdding ${todo.length} items...\n`);
  await fillCart(page, todo);
  await page.goto(`${BASE}/se/cart/`).catch(() => {});
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await rl.question('\nCheck the cart in the browser and pay there. Press Enter here to close... ');
  rl.close();
} catch (e) {
  console.log(`✗ ${e.message.split('\n')[0]}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
