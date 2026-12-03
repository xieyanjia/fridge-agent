"use strict";

// Exercise the real event handlers against a local DOM/API fixture. No pantry
// database, browser, or public network is accessed by these tests.
const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const pageHtml = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const traceInitiallyHidden = /\bhidden\b/.test(pageHtml.match(/<details\b[^>]*\bid="trace"[^>]*>/i)?.[0] || "");

const settle = () => new Promise(resolve => setImmediate(resolve));
const defaults = {servings:2, max_buy:1, focus:"", excludes:[]};
const clone = value => JSON.parse(JSON.stringify(value));
const plan = (options = defaults, dish = "今日家常菜", id = "current-dish") => ({
  options:clone(options), matched:[{id, name:dish, source:"家庭私房菜", minutes:15,
    servings:options.servings, needed:[{name:options.focus || "豆腐", quantity:300, unit:"g"}],
    missing:[], allocated:[], urgent:[], steps:["依食譜煮熟。"]}], closest:null, trace:[],
});

async function harness({deferInitialState = false} = {}) {
  const elements = new Map(), storage = new Map(), requests = [], answers = [];
  let advancedPlan;
  let releaseInitialState;
  const initialState = deferInitialState ? new Promise(resolve => { releaseInitialState = resolve; }) : null;
  const text = value => String(value).replace(/<[^>]*>/g, "").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  function element(selector) {
    if (/^#plan-form\s+button/.test(selector)) selector = "#advanced-send";
    if (/^#ask-form\s+button/.test(selector)) selector = "#send-ask";
    if (!elements.has(selector)) {
      const node = {
        value:selector === "#servings" ? "2" : selector === "#max-buy" ? "1" : selector === "#stock-sort" ? "expiry" : "",
        innerHTML:"", options:[], listeners:{}, attributes:{}, dataset:{}, hidden:selector === "#trace" && traceInitiallyHidden,
        disabled:false, open:false, scrollTop:0, scrollHeight:100, focused:false,
        addEventListener(name, handler) { (this.listeners[name] ||= []).push(handler); },
        dispatch(name, overrides = {}) {
          const event = {type:name, target:this, currentTarget:this, defaultPrevented:false,
            preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...overrides};
          for (const handler of this.listeners[name] || []) handler(event);
          return event;
        },
        requestSubmit(submitter) { return this.dispatch("submit", {submitter:submitter || element("#send-ask")}); },
        replaceChildren(...items) { this.options = items; this.innerHTML = ""; },
        add(item) { this.options.push(item); },
        setAttribute(name, value) { this.attributes[name] = String(value); },
        getAttribute(name) { return this.attributes[name] ?? null; },
        removeAttribute(name) { delete this.attributes[name]; },
        querySelector(query) {
          if (selector === "#plan-form" && query.includes("button")) return element("#advanced-send");
          return element(selector + " " + query);
        },
        querySelectorAll() { return []; },
        showModal() { this.open = true; }, close() { this.open = false; },
        focus() { this.focused = true; }, scrollIntoView() {},
        closest(query) {
          if (query.includes("data-chat-prompt") && this.dataset.chatPrompt) return this;
          return {open:false};
        },
      };
      Object.defineProperty(node, "textContent", {
        get() { return this._text === undefined ? text(this.innerHTML) : this._text; },
        set(value) { this._text = String(value); this.innerHTML = String(value); },
      });
      elements.set(selector, node);
    }
    return elements.get(selector);
  }
  const response = (value, ok = true) => ({ok, headers:{get:() => "application/json"}, json:async () => value});
  const context = vm.createContext({
    console, URL, Blob, Intl, Date, Map, Set, Number, String, Object, Array, JSON, Promise, AbortController,
    encodeURIComponent, crypto:{randomUUID:() => "fixture-operation-1234"},
    Option:class { constructor(label, value) { this.text = label; this.value = value; } },
    localStorage:{getItem:key => storage.get(key) ?? null, setItem:(key, value) => storage.set(key, value)},
    setTimeout:() => 1, clearTimeout() {}, requestAnimationFrame:callback => callback(),
    document:{querySelector:element, querySelectorAll:() => [], addEventListener() {}},
    fetch:async (url, init) => {
      assert(!/^https?:/.test(url), "planner tests must not call a public network");
      const body = init ? JSON.parse(init.body) : undefined;
      requests.push({url, body});
      if (url === "/api/state") {
        if (initialState) await initialState;
        return response({mode:"fixture", today:"2026-12-03", ingredients:["豆腐", "牛肉", "豬肉"],
          lots:[], history:[], excludes:[]});
      }
      if (url.startsWith("/api/calendar")) return response({days:[], events:[]});
      if (url === "/api/preferences") return response({excludes:body.excludes});
      if (url === "/api/plan") return response(advancedPlan || plan());
      if (url === "/api/ask") {
        assert(answers.length, "every chat request must have an explicit fixture response");
        const answer = await answers.shift();
        if (answer instanceof Error) throw answer;
        return response(answer);
      }
      throw new Error("Unexpected fixture request: " + url);
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), context);
  await settle();
  const startupRequests = requests.slice();
  requests.length = 0;
  return {
    element, requests, startupRequests, context,
    releaseInitialState() { assert(releaseInitialState, "the initial state request must be deferred"); releaseInitialState(); },
    answer(value) { answers.push(value); },
    defer() { let release; answers.push(new Promise(resolve => { release = resolve; })); return release; },
    setAdvanced(value) { advancedPlan = value; },
    submit(value) {
      if (value !== undefined) element("#ask").value = value;
      return element("#ask-form").requestSubmit(element("#send-ask"));
    },
    key(overrides = {}) { return element("#ask").dispatch("keydown", {key:"Enter", shiftKey:false, isComposing:false, keyCode:13, ...overrides}); },
    askRequests() { return requests.filter(row => row.url === "/api/ask"); },
    history() { return element("#planner-messages").innerHTML; },
  };
}

test("initial loading stays quiet until an explicit request and later stock refresh preserves it", async () => {
  const h = await harness();
  assert.equal(h.startupRequests.filter(row => row.url === "/api/plan").length, 0);
  assert.equal(h.element("#plans").innerHTML, "");
  assert.equal(h.element("#trace").hidden, true);
  await h.context.replan();
  assert.equal(h.requests.filter(row => row.url === "/api/plan").length, 0);
  assert.equal(h.element("#plans").innerHTML, "");

  const accepted = {servings:3, max_buy:0, focus:"牛肉", excludes:["雞蛋"]};
  const first = {...plan(accepted, "第一次三人份牛肉"), trace:["讀取已登記庫存", "比對符合條件的菜色"]};
  h.answer(first);
  h.submit("三人份，想用牛肉，不吃蛋，不買東西");
  await settle();
  assert.equal(h.askRequests().length, 1);
  assert.match(h.element("#plans").innerHTML, /第一次三人份牛肉/);
  assert.equal(h.element("#trace").hidden, false);
  assert.match(h.element("#trace-steps").innerHTML, /讀取已登記庫存/);

  h.element("#servings").value = "8";
  h.element("#focus").value = "豬肉";
  h.setAdvanced({...plan(accepted, "庫存更新後的三人份牛肉"), trace:first.trace});
  await h.context.replan();
  const automatic = h.requests.filter(row => row.url === "/api/plan");
  assert.equal(automatic.length, 1);
  assert.deepEqual(automatic[0].body, accepted);
  assert.match(h.element("#plans").innerHTML, /庫存更新後的三人份牛肉/);
});

test("Enter submits a message and appends user and assistant conversation", async () => {
  const h = await harness();
  h.element("#ask").value = "兩人份，想用牛肉";
  h.answer(plan({...defaults, focus:"牛肉"}, "蔥香牛肉"));
  const key = h.key();
  assert.equal(key.defaultPrevented, true);
  await settle();
  assert.equal(h.askRequests().length, 1);
  assert.equal(h.askRequests()[0].body.message, "兩人份，想用牛肉");
  assert.match(h.history(), /chat-user/);
  assert.match(h.history(), /兩人份，想用牛肉/);
  assert.match(h.history(), /chat-assistant/);
  assert.match(h.history(), /蔥香牛肉/);
  assert.equal(h.element("#ask").value, "");
});

test("Shift Enter and Chinese IME Enter do not submit accidentally", async () => {
  const h = await harness();
  h.element("#ask").value = "今晚想煮牛肉";
  assert.equal(h.key({shiftKey:true}).defaultPrevented, false);
  assert.equal(h.key({isComposing:true}).defaultPrevented, false);
  assert.equal(h.key({keyCode:229}).defaultPrevented, false);
  h.element("#ask").dispatch("compositionstart");
  assert.equal(h.key().defaultPrevented, false);
  await settle();
  assert.equal(h.askRequests().length, 0);
  h.element("#ask").dispatch("compositionend");
  h.answer(plan({...defaults, focus:"牛肉"}, "清燙牛肉"));
  h.key();
  await settle();
  assert.equal(h.askRequests().length, 1);
});

test("follow-up messages retain accepted options instead of unsent advanced edits", async () => {
  const h = await harness();
  const accepted = {servings:3, max_buy:0, focus:"牛肉", excludes:["雞蛋"]};
  h.answer(plan(accepted, "清燙牛肉"));
  h.submit("三人份，不買東西，不吃蛋，想用牛肉");
  await settle();
  h.element("#servings").value = "8";
  h.element("#max-buy").value = "5";
  h.element("#focus").value = "豬肉";
  h.element("#excludes").value = "花生";
  h.answer(plan({...accepted, servings:4}, "四人份清燙牛肉"));
  h.submit("改成四人份");
  await settle();
  assert.deepEqual(h.askRequests()[1].body.previous, accepted);
  assert.match(h.history(), /三人份，不買東西/);
  assert.match(h.history(), /改成四人份/);
  assert.match(h.history(), /四人份清燙牛肉/);
});

test("a pending request blocks duplicate Enter and submit events", async () => {
  const h = await harness();
  const release = h.defer();
  h.submit("今晚兩人份");
  h.key();
  h.submit();
  await settle();
  assert.equal(h.askRequests().length, 1);
  assert.equal(h.element("#send-ask").disabled, true);
  assert.equal(h.element("#advanced-send").disabled, true);
  assert.equal(h.element("#plans").hidden, true);
  release(plan(defaults, "兩人份家常菜"));
  await settle();
  assert.equal(h.element("#send-ask").disabled, false);
  assert.equal(h.element("#advanced-send").disabled, false);
  assert.equal(h.element("#plans").hidden, false);
});

test("a failed request keeps the draft, shows the error, and permits retry", async () => {
  const h = await harness();
  h.answer(new Error("暫時無法規劃，請重試"));
  h.submit("想用豆腐，不吃蛋");
  await settle();
  assert.equal(h.element("#ask").value, "想用豆腐，不吃蛋");
  assert.match(h.history(), /暫時無法規劃，請重試/);
  assert.equal(h.element("#send-ask").disabled, false);
  h.answer(plan({...defaults, focus:"豆腐", excludes:["雞蛋"]}, "清蒸豆腐"));
  h.key();
  await settle();
  assert.equal(h.askRequests().length, 2);
  assert.equal(h.element("#ask").value, "");
  assert.match(h.history(), /清蒸豆腐/);
});

test("typing another draft while waiting does not lose that text on success", async () => {
  const h = await harness();
  const release = h.defer();
  h.submit("先幫我排兩人份");
  await settle();
  h.element("#ask").value = "接著改成三人份";
  release(plan(defaults, "兩人份家常菜"));
  await settle();
  assert.equal(h.element("#ask").value, "接著改成三人份");
});

test("advanced planning remains available through its original form", async () => {
  const h = await harness();
  const selected = {servings:4, max_buy:0, focus:"牛肉", excludes:["雞蛋"]};
  h.element("#servings").value = "4";
  h.element("#max-buy").value = "0";
  h.element("#focus").value = "牛肉";
  h.element("#excludes").value = "雞蛋";
  h.setAdvanced(plan(selected, "四人份私房牛肉"));
  h.element("#plan-form").requestSubmit(h.element("#advanced-send"));
  await settle();
  const sent = h.requests.find(row => row.url === "/api/plan");
  assert(sent);
  assert.equal(sent.body.servings, 4);
  assert.equal(sent.body.max_buy, 0);
  assert.equal(sent.body.focus, "牛肉");
  assert.equal(h.askRequests().length, 0);
  assert.match(h.element("#plans").innerHTML, /四人份私房牛肉/);
});

test("conversation snapshots contain summaries while actions belong only to the latest plan", async () => {
  const h = await harness();
  h.answer(plan(defaults, "第一次豆腐料理", "old-dish"));
  h.submit("幫我排晚餐");
  await settle();
  h.answer(plan({...defaults, servings:3}, "第二次牛肉料理", "new-dish"));
  h.submit("改三人份");
  await settle();
  assert.match(h.history(), /第一次豆腐料理/);
  assert.match(h.history(), /第二次牛肉料理/);
  assert.doesNotMatch(h.history(), /data-dish|data-meal|data-alternative-focus|id=["']cook/);
  assert.match(h.element("#plans").innerHTML, /data-dish="new-dish"/);
  assert.doesNotMatch(h.element("#plans").innerHTML, /old-dish/);
  assert(!h.requests.some(row => row.url === "/api/cook" || row.url === "/api/add"));
});

test("automatic replanning keeps accepted conversation settings instead of unsent advanced drafts", async () => {
  const h = await harness();
  const accepted = {servings:3, max_buy:0, focus:"牛肉", excludes:["雞蛋"]};
  h.answer(plan(accepted, "三人份清燙牛肉"));
  h.submit("三人份，想用牛肉，不吃蛋，不補買");
  await settle();
  h.element("#servings").value = "8";
  h.element("#max-buy").value = "5";
  h.element("#focus").value = "豬肉";
  h.element("#excludes").value = "花生";
  h.setAdvanced(plan(accepted, "庫存更新後的清燙牛肉"));
  // Stock edits/imports call the same no-argument replan helper after refresh.
  await h.context.replan();
  const automatic = h.requests.filter(row => row.url === "/api/plan").at(-1);
  assert(automatic);
  assert.deepEqual(automatic.body, accepted);
  assert.match(h.element("#plans").innerHTML, /庫存更新後的清燙牛肉/);
});

test("a late initial refresh cannot replace the user's first conversation with defaults", async () => {
  const h = await harness({deferInitialState:true});
  const first = {servings:3, max_buy:0, focus:"牛肉", excludes:["雞蛋"]};
  h.answer(plan(first, "先收到的三人份牛肉", "first-chat-dish"));
  h.submit("三人份牛肉，不吃蛋，不買東西");
  await settle();
  assert.match(h.element("#plans").innerHTML, /first-chat-dish/);
  h.releaseInitialState();
  await settle();
  assert.equal(h.requests.filter(row => row.url === "/api/plan").length, 0);
  assert.match(h.element("#plans").innerHTML, /first-chat-dish/);
  assert.doesNotMatch(h.element("#plans").innerHTML, /今日家常菜/);
  h.answer(plan({...first, servings:4}, "四人份牛肉"));
  h.submit("改四人份");
  await settle();
  assert.deepEqual(h.askRequests()[1].body.previous, first);
});
