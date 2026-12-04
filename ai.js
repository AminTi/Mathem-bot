// AI helper (GitHub Models). Uses the Railway variable github_pat (fine-grained token, Models: Read).
// If anything fails, callers fall back to the built-in rules.
import { readFileSync } from 'node:fs';
const API_URL = 'https://models.github.ai/inference/chat/completions';
// Your shopping rules (edit shopping-rules.md to change how the AI shops)
const RULES = readFileSync(new URL('./shopping-rules.md', import.meta.url), 'utf8');
const token = () => process.env.github_pat || process.env.GITHUBAB || process.env.GITHUB_TOKEN;

export const aiEnabled = () => !!token();

async function askJSON(system, user) {
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      model: process.env.AI_MODEL ?? 'openai/gpt-4.1-mini',
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: `${RULES}\n\n---\nYOUR TASK NOW:\n${system}` }, { role: 'user', content: user }],
    }),
    signal: AbortSignal.timeout(60000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`GitHub AI error ${res.status}`);
  if (!body.trim().startsWith('{')) throw new Error(`GitHub Models is not answering (it replied "${body.trim().slice(0, 20)}")`);
  return JSON.parse(JSON.parse(body).choices[0].message.content);
}

// Step 1: understand + correct the shopping list.
// In: ["Yoghurt × 2", "Kebab", ...]  Out: [{ qty, name, search, want, size }]
export async function understandList(lines) {
  const system = `You turn a Swedish grocery shopping list into clean search instructions for the Swedish online store Mathem.
For EACH input line return one object, same order, in {"items":[...]}:
- "qty": how many packs (from "2x", "× 2", "2 st"; default 1). A size like "1 kg" is NOT a quantity.
- "name": the line cleaned up and spelled correctly in Swedish, short, capitalised (e.g. "Yoghurt", "Nötter 1 kg", "Pasta Barilla Penne").
- "search": the best 1-3 word Swedish search term for mathem.se to find the actual product (e.g. "Kebab" -> "kebabkött", "Köttfärs" -> "nötfärs", "Kaffekapslar (Nespresso)" -> "nespresso kapslar", "Grädde" -> "vispgrädde").
- "want": one short English sentence of what product the person most likely means, including what it is NOT (e.g. "kebab meat, not sauce, bread or spice").
- "size": wanted pack size if given, like "1 kg" or "24 st", else "".
- "brand": the brand ONLY if the person named one (e.g. "Nespresso", "Barilla"), else "". This brand must never be switched.
- "keepsWell": true if it keeps long (dry goods, cans, frozen, coffee, oil), false for fresh meat, fish, fruit, vegetables, dairy, bread.
- "fresh": true for fresh meat, fish, fruit and vegetables.
Fix typos. Never drop or merge lines.`;
  const out = await askJSON(system, JSON.stringify(lines));
  if (!Array.isArray(out.items) || out.items.length !== lines.length) throw new Error('AI returned wrong number of items');
  return out.items;
}

// Step 2: for each item, which search results really are that product.
// In: [{ want, size, brand, fresh, candidates: [{ id, name, detail, price, unitPrice, deal, available }] }]
// Out: [{ ok: [ids], note }]  (empty ok = none fit -> ask the user)
export async function chooseProducts(items) {
  const system = `You help pick groceries on Mathem. For each item you get what the person wants and a numbered list of search results.
Return {"items":[{"ok":[ids],"note":"..."}]} in the same order.
"ok" = ids of ALL results that are genuinely the wanted product (right kind of food; any brand; any pack size unless a size is wanted, then sizes close to it).
Exclude things that merely contain or go with it (sauce, spice mix, bread for it, flavoured snacks, ready meals), unless the person asked for that.
Store brands (Garant, Eldorado, ICA Basic, Coop Xtra, Mathem's own) are fine. If a brand is given, ONLY that brand's products are ok.
If "fresh" is true, prefer fresh over frozen/canned unless only those exist; exclude products that look low quality.
Results marked "available": false are out of stock: never include them.
If none fit, return "ok": []. "note" = max 8 words, only if something is worth saying, else "".`;
  const out = await askJSON(system, JSON.stringify(items));
  if (!Array.isArray(out.items) || out.items.length !== items.length) throw new Error('AI returned wrong number of items');
  return out.items;
}

// Pink AI button: writes a shopping list for a period. previous = your last list (for taste).
export async function generateList(period, note = '', previous = '') {
  const system = `Write a Swedish grocery shopping list for ${period}, for the household described below.
Use the previous list (if any) to learn what they like; keep their brands. Cover meals for the whole period, plus basics.
Return {"list":["line", ...]}: one item per line in Swedish, amount first when more than 1 (e.g. "2x Mellanmjölk 1,5%", "Pasta Barilla Penne", "Nötter 1 kg"). Max 60 lines. Nothing else.`;
  const out = await askJSON(system, JSON.stringify({ household: note || 'not given', previousList: previous }));
  if (!Array.isArray(out.list)) throw new Error('AI returned no list');
  return out.list.map(String).slice(0, 60);
}
