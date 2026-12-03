"use strict";

// A second transport to the same public API. It is enabled only by an explicit
// server hint for the public educational key; private API keys never enter here.
var RecipeBrowser = (() => {
  const BASE = "https://www.themealdb.com/api/json/v1/1/";
  const STORE = "fridge-themealdb-browser-cache-v1";
  const MAX_AGE = 30 * 24 * 60 * 60 * 1000;
  const LIMITS = {searches:32, details:64};
  const numericId = value => /^\d{1,10}$/.test(String(value || ""));
  const termKey = value => typeof value === "string" && /^[a-z0-9][a-z0-9 _-]{0,79}$/i.test(value.trim())
    ? value.trim().toLowerCase().replace(/_/g, " ").replace(/ +/g, " ") : "";
  const title = value => typeof value === "string" ? value.trim().slice(0, 160) : "";
  const canonicalUrl = id => "https://www.themealdb.com/meal/" + id;

  function publicUrl(value) {
    if (typeof value !== "string" || value.length > 2000) return "";
    try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) && url.hostname ? url.href : ""; }
    catch (_) { return ""; }
  }

  function validTime(value) {
    if (typeof value !== "string") return false;
    const time = Date.parse(value);
    return Number.isFinite(time) && time <= Date.now() + 300000 && Date.now() - time <= MAX_AGE;
  }

  function summaries(rows) {
    if (!Array.isArray(rows) || rows.length > 5000) throw new Error("Invalid public recipe response");
    const seen = new Set(), results = [];
    for (const row of rows) {
      if (!row || typeof row !== "object" || !numericId(row.idMeal) || !title(row.strMeal)) continue;
      const id = String(row.idMeal);
      if (seen.has(id)) continue;
      seen.add(id);
      if (results.length < 12) results.push({id, name:title(row.strMeal), url:canonicalUrl(id), source:"TheMealDB"});
    }
    return {results, total:seen.size};
  }

  function normalizeSearch(data) {
    if (!data || data.source !== "TheMealDB" || !Array.isArray(data.results) || !data.results.length || data.results.length > 100 || !validTime(data.retrieved)) return null;
    const valid = data.results.filter(row => row && numericId(row.id) && title(row.name)).map(row => ({
      id:String(row.id), name:title(row.name), url:canonicalUrl(row.id), source:"TheMealDB",
    }));
    if (valid.length !== data.results.length) return null;
    const results = valid.slice(0, 12);
    return {query:title(data.query), search_term:termKey(data.search_term), source:"TheMealDB", results,
      total:Number.isFinite(data.total) && data.total >= results.length ? data.total : null,
      display_count:results.length, retrieved:data.retrieved, search_mode:data.search_mode === "recipe_name" ? "recipe_name" : "ingredient"};
  }

  function normalizeDetail(data, expectedId) {
    if (!data || data.source !== "TheMealDB" || !numericId(expectedId) || !title(data.name) || !validTime(data.retrieved) || !Array.isArray(data.ingredients) || data.ingredients.length > 20) return null;
    if (data.id !== undefined && String(data.id) !== String(expectedId)) return null;
    const instructions = typeof data.instructions === "string" ? data.instructions.slice(0, 20000) : "";
    return {id:String(expectedId), name:title(data.name), source:"TheMealDB", url:canonicalUrl(expectedId), source_url:publicUrl(data.source_url),
      ingredients:data.ingredients.filter(row => row && typeof row.name === "string" && row.name.trim()).map(row => ({name:row.name.trim().slice(0, 90), measure:typeof row.measure === "string" ? row.measure.slice(0, 75) : ""})),
      instructions, steps:instructions.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean), retrieved:data.retrieved};
  }

  function readStore() {
    try {
      const raw = localStorage.getItem(STORE);
      if (!raw || raw.length > 3000000) return {version:1, searches:[], details:[]};
      const saved = JSON.parse(raw);
      if (!saved || saved.version !== 1) throw new Error("Unknown cache");
      return {version:1, searches:Array.isArray(saved.searches) ? saved.searches.slice(0, LIMITS.searches) : [],
        details:Array.isArray(saved.details) ? saved.details.slice(0, LIMITS.details) : []};
    } catch (_) { return {version:1, searches:[], details:[]}; }
  }

  function cached(kind, key) {
    const entry = readStore()[kind].find(row => row && row.key === key);
    return kind === "searches" ? normalizeSearch(entry?.data) : normalizeDetail(entry?.data, key);
  }

  function remember(kind, key, data) {
    const normalized = kind === "searches" ? normalizeSearch(data) : normalizeDetail(data, key);
    if (!normalized) return;
    const saved = readStore();
    saved[kind] = [{key, data:normalized}, ...saved[kind].filter(row => row && row.key !== key && validTime(row.data?.retrieved))].slice(0, LIMITS[kind]);
    try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch (_) { /* Full or disabled storage must not break recipe search. */ }
  }

  async function withTimeout(task) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try { return await task(controller.signal); } finally { clearTimeout(timeout); }
  }

  async function api(method, parameter, value, signal) {
    // Callers only pass the three fixed methods below; no backend URL is used.
    const response = await fetch(BASE + method + ".php?" + parameter + "=" + encodeURIComponent(value),
      {method:"GET", mode:"cors", credentials:"omit", cache:"no-store", signal});
    if (!response.ok) throw new Error("Public recipe connection unavailable");
    const text = await response.text();
    if (text.length > 2000000) throw new Error("Public recipe response too large");
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid public recipe response");
    return parsed;
  }

  async function search(found, query) {
    if (found.live || found.cached) {
      const key = termKey(found.search_term);
      if (key) remember("searches", key, found);
      return found;
    }
    const hint = found.browser_fallback;
    const term = termKey(hint?.search_term);
    if (!term || String(hint?.key) !== "1") return found;
    try {
      const result = await withTimeout(async signal => {
        const filtered = await api("filter", "i", term.replace(/ /g, "_"), signal);
        let matches = summaries(filtered.meals === null ? [] : filtered.meals);
        let searchMode = "ingredient";
        if (!matches.results.length) {
          const named = await api("search", "s", term, signal);
          matches = summaries(named.meals === null ? [] : named.meals);
          searchMode = "recipe_name";
        }
        return {query, search_term:term, source:"TheMealDB", provider:"themealdb", ...matches, display_count:matches.results.length,
          live:true, cached:false, transport:"browser", retrieved:new Date().toISOString(), search_mode:searchMode,
          ...(searchMode === "recipe_name" ? {message:"食材篩選沒有結果，以下改按菜名搜尋；請另行核對實際食材。"} : {})};
      });
      remember("searches", term, result);
      return result;
    } catch (_) {
      const previous = cached("searches", term);
      if (previous) return {...previous, query, live:false, cached:true, cache_status:"stale", transport:"browser-cache",
        message:"TheMealDB 這次暫時無法連線，先顯示同一來源上次成功取得的資料。"
          + (previous.search_mode === "recipe_name" ? " 這份資料是依菜名搜尋，請核對實際食材。" : "")};
      return {...found, browser_attempted:true,
        message:"TheMealDB 暫時無法連線，瀏覽器也未能取得資料，目前沒有 30 天內的成功紀錄可使用。上方家庭私房菜仍可照常規劃。"};
    }
  }

  async function details(found, mealId) {
    const id = String(mealId);
    if (!numericId(id)) return found;
    if (found.live || found.cached) { remember("details", id, found); return found; }
    const hint = found.browser_fallback;
    if (String(hint?.key) !== "1" || String(hint?.meal_id) !== id) return found;
    try {
      const result = await withTimeout(async signal => {
        const response = await api("lookup", "i", id, signal);
        const meal = Array.isArray(response.meals) && response.meals.length === 1 ? response.meals[0] : null;
        if (!meal || String(meal.idMeal) !== id || !title(meal.strMeal)) throw new Error("Public recipe not available");
        const ingredients = [];
        for (let index = 1; index <= 20; index++) {
          const name = typeof meal["strIngredient" + index] === "string" ? meal["strIngredient" + index].trim().slice(0, 90) : "";
          if (name) ingredients.push({name, measure:typeof meal["strMeasure" + index] === "string" ? meal["strMeasure" + index].trim().slice(0, 75) : ""});
        }
        const instructions = typeof meal.strInstructions === "string" ? meal.strInstructions.trim().slice(0, 20000) : "";
        return {id, name:title(meal.strMeal), source:"TheMealDB", url:canonicalUrl(id), source_url:publicUrl(meal.strSource),
          ingredients, instructions, steps:instructions.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean),
          live:true, cached:false, transport:"browser", retrieved:new Date().toISOString()};
      });
      remember("details", id, result);
      return result;
    } catch (_) {
      const previous = cached("details", id);
      if (previous) return {...previous, live:false, cached:true, cache_status:"stale", transport:"browser-cache",
        message:"TheMealDB 這次暫時無法連線，先顯示這道食譜上次成功取得的做法。"};
      return {...found, browser_attempted:true, message:"暫時無法取得這道菜的詳細做法，也沒有 30 天內的成功紀錄。可開啟原始食譜查看。"};
    }
  }

  return {search, details};
})();
