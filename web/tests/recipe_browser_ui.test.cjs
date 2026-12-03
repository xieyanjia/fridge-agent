"use strict";
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const settle = () => new Promise(resolve => setImmediate(resolve));

function harness(settings = {}) {
  const elements = new Map(), storage = new Map(), requests = [];
  let resolveSearch, resolveDetail, resolveSearchLocale, resolveDetailLocale;
  let deferBeef = settings.deferBeef !== false, deferLookup = false;
  function element(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      value:selector === "#stock-sort" ? "expiry" : "", innerHTML:"", textContent:"", options:[], listeners:{},
      addEventListener(name, handler) { this.listeners[name] = handler; },
      replaceChildren(...items) { this.options = items; this.innerHTML = ""; },
      add(item) { this.options.push(item); }, showModal() { this.open = true; }, close() { this.open = false; },
      closest() { return {open:false}; },
    });
    return elements.get(selector);
  }
  const publicResponse = value => ({ok:true, text:async () => JSON.stringify(value)});
  const localizedSearch = result => ({...result, language:"zh-Hant", results:result.results.map(row => ({...row,
    name_zh:result.query === "牛肉" ? "延後完成的牛肉翻譯" : "目前的豆腐料理"}))});
  const locale = {
    async prepare() {},
    localizeSearch(result) {
      if (settings.deferSearchLocale && result.query === "牛肉") {
        return new Promise(resolve => { resolveSearchLocale = () => resolve(localizedSearch(result)); });
      }
      return Promise.resolve(localizedSearch(result));
    },
    localizeDetail(meal) {
      const localized = {...meal, name_zh:"延後完成的豆腐翻譯", ingredients_zh:[{name:"豆腐", measure:"300 g"}],
        instructions_zh:"這是先前料理的繁體中文做法。", language:"zh-Hant"};
      if (settings.deferDetailLocale) return new Promise(resolve => { resolveDetailLocale = () => resolve(localized); });
      return Promise.resolve(localized);
    },
  };
  const context = vm.createContext({
    console, URL, Blob, Intl, Date, Map, Set, Number, String, Object, Array, JSON, Promise, AbortController,
    encodeURIComponent, crypto:{randomUUID:() => "fixture-operation-1234"},
    Option:class { constructor(text, value) { this.text = text; this.value = value; } },
    localStorage:{getItem:key => storage.get(key) ?? null, setItem:(key, value) => storage.set(key, value)},
    setTimeout:() => 1, clearTimeout() {},
    document:{querySelector:element, querySelectorAll:() => [], addEventListener() {}},
    ...(settings.locale ? {RecipeLocale:locale} : {}),
    fetch:async (url, init) => {
      requests.push(url);
      if (url.startsWith("https://www.themealdb.com/")) {
        if (url.includes("filter.php?i=beef") && deferBeef) return new Promise(resolve => { resolveSearch = resolve; });
        if (url.includes("lookup.php") && deferLookup) return new Promise(resolve => { resolveDetail = resolve; });
        if (url.includes("lookup.php")) return publicResponse({meals:[{idMeal:"52773", strMeal:"Current tofu recipe",
          strInstructions:"Original tofu cooking instructions", strIngredient1:"Tofu", strMeasure1:"300g"}]});
        if (url.includes("filter.php?i=beef")) return publicResponse({meals:[{idMeal:"52772", strMeal:"Current beef recipe"}]});
        return publicResponse({meals:[{idMeal:"52773", strMeal:"Current tofu recipe"}]});
      }
      const body = init ? JSON.parse(init.body) : {};
      const value = url === "/api/state"
        ? {mode:"fixture", today:"2026-12-02", ingredients:["牛肉", "豆腐"], lots:[], history:[], excludes:[]}
        : url.startsWith("/api/calendar") ? {days:[], events:[]}
          : url === "/api/discover" ? {source:"TheMealDB", live:false, cached:false, query:body.ingredient,
            browser_fallback:{key:"1", search_term:body.ingredient === "牛肉" ? "beef" : "tofu"}}
            : url === "/api/details" ? {source:"TheMealDB", live:false, browser_fallback:{key:"1", meal_id:body.meal_id}}
              : {options:{servings:2, max_buy:1, focus:"", excludes:[]}, matched:[], closest:null};
      return {ok:true, headers:{get:() => "application/json"}, json:async () => value};
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "recipe_browser.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), context);
  return {element, requests, publicResponse,
    submit(query) {
      element("#external-ingredient").value = query;
      element("#external-ingredient").listeners.input();
      element("#discover-form").listeners.submit({preventDefault() {}, submitter:{}});
    },
    releaseSearch() { assert(resolveSearch, "Public search must have started"); deferBeef = false; resolveSearch(publicResponse({meals:[{idMeal:"52772", strMeal:"Late beef recipe"}]})); },
    deferDetails() { deferLookup = true; },
    releaseDetails() { assert(resolveDetail, "Public detail lookup must have started"); resolveDetail(publicResponse({meals:[{idMeal:"52773", strMeal:"Late detail", strInstructions:"Actual old recipe instructions"}]})); },
    localeSearchPending() { return typeof resolveSearchLocale === "function"; },
    localeDetailPending() { return typeof resolveDetailLocale === "function"; },
    releaseSearchLocale() { assert(resolveSearchLocale, "search localization must have started"); resolveSearchLocale(); },
    releaseDetailLocale() { assert(resolveDetailLocale, "detail localization must have started"); resolveDetailLocale(); },
  };
}

test("an older browser fallback never replaces a newer ingredient's results", async () => {
  const h = harness();
  await settle();
  h.submit("牛肉");
  await settle();
  h.submit("豆腐");
  await settle();
  assert.match(h.element("#discover-results").innerHTML, /Current tofu recipe/);
  h.releaseSearch();
  await settle();
  assert.match(h.element("#discover-results").innerHTML, /Current tofu recipe/);
  assert.doesNotMatch(h.element("#discover-results").innerHTML, /Late beef recipe/);
  assert(h.requests.some(url => url.includes("filter.php?i=beef")));
  assert(h.requests.some(url => url.includes("filter.php?i=tofu")));
});

test("a delayed browser detail cannot open after the user changes ingredient", async () => {
  const h = harness();
  await settle();
  h.submit("豆腐");
  await settle();
  h.deferDetails();
  h.element("#discover-results").listeners.click({target:{closest:() => ({dataset:{meal:"52773"}})}});
  await settle();
  h.element("#external-ingredient").value = "牛肉";
  h.element("#external-ingredient").listeners.input();
  h.releaseDetails();
  await settle();
  assert.equal(Boolean(h.element("#dialog").open), false);
  assert.doesNotMatch(h.element("#dialog-body").innerHTML, /Late detail/);
  assert.equal(h.element("#discover-results").innerHTML, "");
});

test("a late recipe translation cannot replace a newer ingredient's localized results", async () => {
  const h = harness({locale:true, deferBeef:false, deferSearchLocale:true});
  await settle();
  h.submit("牛肉");
  await settle();
  assert.equal(h.localeSearchPending(), true);
  h.submit("豆腐");
  await settle();
  assert.match(h.element("#discover-results").innerHTML, /目前的豆腐料理/);
  h.releaseSearchLocale();
  await settle();
  assert.match(h.element("#discover-results").innerHTML, /目前的豆腐料理/);
  assert.doesNotMatch(h.element("#discover-results").innerHTML, /延後完成的牛肉翻譯/);
});

test("a delayed detail translation cannot open a recipe after the ingredient changes", async () => {
  const h = harness({locale:true, deferDetailLocale:true});
  await settle();
  h.submit("豆腐");
  await settle();
  h.element("#discover-results").listeners.click({target:{closest:() => ({dataset:{meal:"52773"}})}});
  await settle();
  assert.equal(h.localeDetailPending(), true);
  h.element("#external-ingredient").value = "牛肉";
  h.element("#external-ingredient").listeners.input();
  h.releaseDetailLocale();
  await settle();
  assert.equal(Boolean(h.element("#dialog").open), false);
  assert.doesNotMatch(h.element("#dialog-body").innerHTML, /延後完成的豆腐翻譯/);
  assert.equal(h.element("#discover-results").innerHTML, "");
});
