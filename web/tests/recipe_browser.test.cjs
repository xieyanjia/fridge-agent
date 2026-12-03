"use strict";
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const code = fs.readFileSync(path.join(__dirname, "..", "recipe_browser.js"), "utf8");
const STORE = "fridge-themealdb-browser-cache-v1";
const NOW = Date.parse("2026-12-02T00:00:00Z");
const cold = term => ({source:"TheMealDB", live:false, cached:false, query:"食材", browser_fallback:{key:"1", search_term:term}});
const lookupCold = id => ({source:"TheMealDB", live:false, browser_fallback:{key:"1", meal_id:String(id)}});
const meal = (id = "52772") => ({idMeal:id, strMeal:"Original public recipe", strIngredient1:"Beef", strMeasure1:"300 g",
  strInstructions:"Original step one.\nOriginal step two.", strSource:"https://recipes.example/original"});
const response = value => ({ok:true, text:async () => JSON.stringify(value)});

function harness() {
  const data = new Map(), requests = [], timers = new Map();
  let clock = NOW, fetcher = async () => { throw new Error("fixture offline"); }, timerId = 0;
  const storage = {getItem:key => data.get(key) ?? null, setItem:(key, value) => data.set(key, value)};
  class FixtureDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  const context = vm.createContext({URL, AbortController, Date:FixtureDate, localStorage:storage,
    setTimeout:(fn, delay) => { const id = ++timerId; timers.set(id, {fn, delay}); return id; },
    clearTimeout:id => timers.delete(id),
    fetch:async (url, options) => { requests.push({url, options}); return fetcher(url, options); },
  });
  vm.runInContext(code, context);
  return {api:context.RecipeBrowser, data, requests, storage, timers,
    setFetch:fn => { fetcher = fn; }, advance:ms => { clock += ms; }};
}

test("only an explicit public-key fallback can use the fixed official endpoint", async () => {
  const h = harness();
  const missing = {live:false, source:"TheMealDB"};
  assert.equal(await h.api.search(missing, "牛肉"), missing);
  await h.api.search({...cold("beef"), browser_fallback:{key:"private", search_term:"beef"}}, "牛肉");
  await h.api.search(cold("https://other.example/?secret=x"), "牛肉");
  await h.api.details(lookupCold("52773"), "52772");
  assert.equal(h.requests.length, 0);
  h.setFetch(async () => response({meals:[meal()]}));
  const result = await h.api.search(cold("beef"), "牛肉");
  assert.equal(result.live, true);
  assert.equal(result.cached, false);
  assert.equal(result.transport, "browser");
  assert.equal(result.results[0].id, "52772");
  assert.equal(h.requests[0].url, "https://www.themealdb.com/api/json/v1/1/filter.php?i=beef");
  assert.equal(h.requests[0].options.credentials, "omit");
  assert.equal(h.requests[0].options.mode, "cors");
});

test("validates IDs/titles, deduplicates, displays 12 and keeps the total", async () => {
  const h = harness();
  const rows = Array.from({length:20}, (_, index) => ({idMeal:String(50000 + index), strMeal:"Meal " + index}));
  h.setFetch(async () => response({meals:[null, {idMeal:"bad", strMeal:"Invalid"}, {idMeal:"123", strMeal:""}, ...rows, rows[0]]}));
  const result = await h.api.search(cold("beef"), "牛肉");
  assert.equal(result.total, 20);
  assert.equal(result.results.length, 12);
  assert.equal(result.display_count, 12);
});

test("empty ingredient filter switches transparently to recipe-name search", async () => {
  const h = harness();
  h.setFetch(async url => response(url.includes("filter.php") ? {meals:null} : {meals:[meal()]}));
  const result = await h.api.search(cold("chicken_breast"), "雞胸肉");
  assert.match(h.requests[0].url, /filter\.php\?i=chicken_breast$/);
  assert.match(h.requests[1].url, /search\.php\?s=chicken%20breast$/);
  assert.equal(result.search_mode, "recipe_name");
  assert.match(result.message, /按菜名搜尋/);
  assert.match(result.message, /核對實際食材/);
  h.setFetch(async () => { throw new Error("offline"); });
  const cached = await h.api.search(cold("chicken_breast"), "雞胸肉");
  assert.equal(cached.search_mode, "recipe_name");
  assert.match(cached.message, /依菜名搜尋/);
});

test("backend spaces and fallback underscores share one persistent cache key", async () => {
  const h = harness();
  const retrieved = "2026-12-01T22:00:00Z";
  await h.api.search({source:"TheMealDB", live:true, cached:false, query:"雞胸肉", search_term:"chicken breast", retrieved,
    results:[{id:"52772", name:"Original public recipe"}], total:1}, "雞胸肉");
  const result = await h.api.search(cold("chicken_breast"), "雞胸肉");
  assert.equal(result.live, false);
  assert.equal(result.cached, true);
  assert.equal(result.retrieved, retrieved);
  assert.equal(result.results[0].name, "Original public recipe");
});

test("offline cache preserves the original retrieval time and expires after 30 days", async () => {
  const h = harness();
  h.setFetch(async () => response({meals:[meal()]}));
  const original = await h.api.search(cold("beef"), "牛肉");
  h.advance(3600000);
  h.setFetch(async () => { throw new Error("offline"); });
  const cached = await h.api.search(cold("beef"), "牛肉");
  assert.equal(cached.cached, true);
  assert.equal(cached.cache_status, "stale");
  assert.equal(cached.retrieved, original.retrieved);
  h.advance(31 * 86400000);
  const expired = await h.api.search(cold("beef"), "牛肉");
  assert.equal(Boolean(expired.cached), false);
  assert.equal(expired.browser_attempted, true);
});

test("lookup validates the selected ID and preserves original instructions in cache", async () => {
  const h = harness();
  h.setFetch(async () => response({meals:[meal()]}));
  const original = await h.api.details(lookupCold("52772"), "52772");
  assert.equal(original.transport, "browser");
  assert.match(h.requests[0].url, /lookup\.php\?i=52772$/);
  assert.equal(original.ingredients[0].measure, "300 g");
  assert.equal(original.instructions, "Original step one.\nOriginal step two.");
  assert.equal(original.source_url, "https://recipes.example/original");
  h.setFetch(async () => { throw new Error("offline"); });
  const cached = await h.api.details(lookupCold("52772"), "52772");
  assert.equal(cached.cached, true);
  assert.equal(cached.instructions, original.instructions);
  assert.equal(cached.retrieved, original.retrieved);
});

test("an empty public search does not overwrite the last nonempty successful data", async () => {
  const h = harness();
  h.setFetch(async () => response({meals:[meal()]}));
  const original = await h.api.search(cold("beef"), "牛肉");
  h.setFetch(async () => response({meals:null}));
  const empty = await h.api.search(cold("beef"), "牛肉");
  assert.equal(empty.live, true);
  assert.equal(empty.results.length, 0);
  h.setFetch(async () => { throw new Error("offline"); });
  const cached = await h.api.search(cold("beef"), "牛肉");
  assert.equal(cached.cached, true);
  assert.equal(cached.results[0].id, original.results[0].id);
  assert.equal(cached.retrieved, original.retrieved);
});

test("cache size remains bounded to 32 search terms and 64 detailed recipes", async () => {
  const h = harness();
  h.setFetch(async url => response({meals:[meal(new URL(url).searchParams.get("i") || "52772")]}));
  for (let index = 0; index < 35; index++) {
    await h.api.search({source:"TheMealDB", live:true, search_term:"ingredient" + index, retrieved:new Date(NOW).toISOString(),
      results:[{id:"52772", name:"Recipe fixture"}], total:1}, "食材");
  }
  for (let index = 0; index < 67; index++) await h.api.details(lookupCold(50000 + index), String(50000 + index));
  const saved = JSON.parse(h.data.get(STORE));
  assert.equal(saved.searches.length, 32);
  assert.equal(saved.details.length, 64);
});

test("blocked, full or corrupted localStorage never breaks current API results", async () => {
  const h = harness();
  h.storage.getItem = () => { throw new Error("blocked"); };
  h.storage.setItem = () => { throw new Error("quota"); };
  h.setFetch(async () => response({meals:[meal()]}));
  assert.equal((await h.api.search(cold("beef"), "牛肉")).live, true);
  assert.equal((await h.api.details(lookupCold("52772"), "52772")).live, true);
  const damaged = harness();
  damaged.data.set(STORE, "not JSON");
  const result = await damaged.api.search(cold("beef"), "牛肉");
  assert.equal(Boolean(result.cached), false);
  assert.equal(result.browser_attempted, true);
});

test("all direct API work shares an eight-second abort timeout", async () => {
  const h = harness();
  h.setFetch(async (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  const request = h.api.search(cold("beef"), "牛肉");
  assert.equal(h.timers.size, 1);
  const timer = [...h.timers.values()][0];
  assert.equal(timer.delay, 8000);
  timer.fn();
  const result = await request;
  assert.equal(result.browser_attempted, true);
  assert.equal(h.timers.size, 0);
});
