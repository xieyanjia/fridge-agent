"use strict";

const $ = selector => document.querySelector(selector);
const safe = value => String(value ?? "").replace(/[&<>"']/g,
  mark => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[mark]);
const formatAmount = item => safe(item.quantity) + " " + safe(item.unit);
const options = () => ({
  servings: Number($("#servings").value), max_buy: Number($("#max-buy").value),
  excludes: $("#excludes").value, focus: $("#focus").value
});
let lastPlan;
let discoveredRecipes = [];
let toastTimer;
let planGeneration = 0;
let discoveryGeneration = 0;
let manualDiscovery = false;
let pantryState;
let shoppingImageUrl;
let calendarMonth = "";
let calendarDay = "";
let calendarGeneration = 0;
let plannerBusy = false;
let plannerComposing = false;
const filterIds = ["stock-search", "stock-location", "stock-status", "stock-sort"];

function publicRecipeUrl(value) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && url.hostname ? url.href : "";
  } catch (_) { return ""; }
}

function validRecipeId(value) {
  return /^\d{1,10}$/.test(String(value || ""));
}

function clearDiscovery() {
  discoveredRecipes = [];
  $("#discover-results").replaceChildren();
}

async function resolvePublicRecipes(found, query) {
  const result = typeof RecipeBrowser !== "undefined" ? await RecipeBrowser.search(found, query) : found;
  if (typeof RecipeLocale === "undefined") return result;
  try { return await RecipeLocale.localizeSearch(result); }
  catch (_) { return {...result, language:"original"}; }
}

function prepareRecipeLocale() {
  if (typeof RecipeLocale === "undefined" || typeof RecipeLocale.prepare !== "function") return;
  try {
    const preparation = RecipeLocale.prepare();
    if (preparation && typeof preparation.catch === "function") preparation.catch(() => {});
  } catch (_) { /* Original recipe text remains available. */ }
}

function syncSearchIngredient(name) {
  if (!name) return;
  $("#external-ingredient").value = name;
}

async function call(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)
  });
  if (response.ok && (response.headers.get("Content-Type") || "").startsWith("image/png")) {
    return response.blob();
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "這次操作未完成。");
  return result;
}

function notify(message) {
  const node = $("#toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 6000);
}

async function whileBusy(button, task) {
  if (button) button.disabled = true;
  try {
    await task();
  } catch (error) {
    notify(error.message);
    const dialogError = $("#dialog-error");
    if (dialogError && $("#dialog").open) {
      dialogError.textContent = error.message;
      dialogError.hidden = false;
    }
  } finally {
    if (button) button.disabled = false;
  }
}

function badge(lot) {
  if (lot.days === null) return '<span class="status unknown">未填日期</span>';
  if (lot.days < 0) return '<span class="status expired">已過日期</span>';
  if (lot.days <= 3) return '<span class="status urgent">' + (lot.days === 0 ? "今天" : lot.days + " 天內") + '</span>';
  return '<span class="status">有庫存</span>';
}

function readFilters() {
  return Object.fromEntries(filterIds.map(id => [id, $("#" + id).value]));
}

function saveFilters() {
  try { localStorage.setItem("fridge-stock-filters", JSON.stringify(readFilters())); } catch (_) { /* Private browsing can disable storage. */ }
}

function loadFilters() {
  try {
    const saved = JSON.parse(localStorage.getItem("fridge-stock-filters") || "{}");
    for (const id of filterIds) {
      if (typeof saved[id] === "string") $("#" + id).value = saved[id];
    }
    if (!$("#stock-sort").value) $("#stock-sort").value = "expiry";
  } catch (_) { /* Defaults remain usable. */ }
}

function renderStock() {
  if (!pantryState) return;
  const filters = readFilters();
  const search = filters["stock-search"].trim().toLocaleLowerCase();
  const location = filters["stock-location"];
  const status = filters["stock-status"];
  const rows = pantryState.lots.filter(lot =>
    (!search || lot.name.toLocaleLowerCase().includes(search)) && (!location || lot.location === location) &&
    (!status || (status === "active" && (lot.days === null || lot.days >= 0)) ||
      (status === "soon" && lot.days !== null && lot.days >= 0 && lot.days <= 3) ||
      (status === "expired" && lot.days !== null && lot.days < 0) ||
      (status === "unknown" && lot.days === null)));
  const expiryOrder = (a, b) => (a.days ?? Infinity) - (b.days ?? Infinity) || a.id - b.id;
  const locations = filters["stock-sort"] === "chilled" ? ["冷藏", "冷凍", "常溫"] : ["冷凍", "冷藏", "常溫"];
  rows.sort((a, b) => {
    switch (filters["stock-sort"]) {
      case "frozen": case "chilled": return locations.indexOf(a.location) - locations.indexOf(b.location) || expiryOrder(a, b);
      case "name": return a.name.localeCompare(b.name, "zh-Hant") || expiryOrder(a, b);
      case "newest": return b.id - a.id;
      default: return expiryOrder(a, b);
    }
  });
  const count = [search, location, status].filter(Boolean).length;
  $("#filter-count").textContent = count ? count + " 項篩選" : "";
  $("#stock-count").textContent = "顯示 " + rows.length + " / " + pantryState.lots.length + " 批食材";
  $("#stock").innerHTML = rows.map(lot =>
    '<div class="stock-row"><div><strong>' + safe(lot.name) + '</strong><small>' +
    safe(lot.location) + (lot.expiry ? ' · ' + safe(lot.expiry) : '') +
    '</small></div><span class="qty">' + formatAmount(lot) + '</span>' + badge(lot)
    + '<details class="stock-more"><summary aria-label="管理' + safe(lot.name) + '庫存" title="編輯或移除">⋯</summary>'
    + '<div class="stock-menu"><button type="button" data-edit-lot="' + lot.id + '">編輯食材</button>'
    + '<button class="remove-stock" type="button" data-delete-lot="' + lot.id + '">移出庫存</button></div></details></div>'
  ).join("") || '<p class="empty">' + (pantryState.lots.length ? '沒有符合篩選的食材，可試著清除篩選。' : '登記食材或匯入收據，就能開始規劃。') + '</p>';
}

function eventAction(event) {
  if (event.undone) return "";
  if (event.kind === "cook") return ' <button class="text-button" data-undo="' + safe(event.id) + '" type="button">撤銷烹煮</button>';
  if (["edit", "delete"].includes(event.kind)) return ' <button class="text-button" data-restore="' + safe(event.id) + '" type="button">復原' + (event.kind === "delete" ? '移除' : '修改') + '</button>';
  return "";
}

function eventTime(value, onlyTime = false) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-TW", {timeZone: "Asia/Taipei", ...(onlyTime
    ? {hour:"2-digit", minute:"2-digit", hour12:false}
    : {month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hour12:false})}).format(date);
}

async function refresh(defaults = false) {
  const state = await call("/api/state");
  pantryState = state;
  $("#mode").textContent = state.mode;
  $("#sample").hidden = !state.demo;
  $("#date").textContent = state.today;
  $("#available-count").textContent = new Set(state.lots.filter(lot => lot.days === null || lot.days >= 0).map(lot => lot.name)).size;
  $("#urgent-count").textContent = state.lots.filter(lot => lot.days !== null && lot.days >= 0 && lot.days <= 3).length;
  const focus = $("#focus");
  const selectedFocus = focus.value;
  const focusNames = new Set([...state.ingredients, ...state.lots.map(lot => lot.name), selectedFocus]);
  focusNames.delete("");
  focus.replaceChildren(new Option("不限", ""), ...Array.from(focusNames, name => new Option(name, name)));
  focus.value = selectedFocus;
  const external = $("#external-ingredient");
  const selectedExternal = external.value;
  if (selectedExternal) focusNames.add(selectedExternal);
  $("#recipe-ingredient-hints").replaceChildren(...Array.from(focusNames, name => new Option(name, name)));
  renderStock();
  $("#journal").innerHTML = state.history.length ? '<ul>' + state.history.map(event =>
    '<li>' + safe(event.detail.title) + '<br><small class="meta">' + safe(eventTime(event.time)) +
    (event.undone ? " · 已撤銷" : "") + '</small>' +
    eventAction(event) + '</li>'
  ).join("") + '</ul>' : '<p class="empty">確認入庫或煮完後會出現在這裡。</p>';
  if (defaults) {
    $("#excludes").value = state.excludes.join("、");
  }
  if (!calendarMonth) {
    calendarDay = state.today;
    calendarMonth = state.today.slice(0, 7);
  }
  await loadCalendar();
}

function closeStockMenus() {
  document.querySelectorAll(".stock-more[open]").forEach(menu => { menu.open = false; });
}

function showLotEdit(lot) {
  closeStockMenus();
  const units = ["g", "kg", "mL", "L", "顆"];
  const places = ["冷凍", "冷藏", "常溫"];
  const select = (name, items, selected) => '<select name="' + name + '">' + items.map(value =>
    '<option value="' + safe(value) + '"' + (value === selected ? ' selected' : '') + '>' + safe(value) + '</option>').join("") + '</select>';
  dialog("編輯「" + lot.name + "」", '<p class="meta">只修改這一批食材。存放位置與日期也可以一起調整。</p>'
    + '<form id="lot-edit-form" class="lot-edit-form">'
    + '<label class="full-field">食材名稱<input name="name" value="' + safe(lot.name) + '" maxlength="35" required></label>'
    + '<label>剩餘數量<input name="quantity" type="number" min=".001" step=".001" value="' + safe(lot.quantity) + '" required></label>'
    + '<label>單位' + select("unit", units, lot.unit) + '</label>'
    + '<label>標示日期<input name="expiry" type="date" value="' + safe(lot.expiry) + '"></label>'
    + '<label>存放位置' + select("location", places, lot.location) + '</label>'
    + '<div class="dialog-actions"><button class="primary" type="submit">儲存修改</button></div></form>');
  $("#lot-edit-form").addEventListener("submit", event => {
    event.preventDefault();
    whileBusy(event.submitter, async () => {
      const row = Object.fromEntries(new FormData(event.currentTarget));
      const result = await call("/api/stock/edit", {lot_id:lot.id, row, expected_revision:lot.revision ?? 0, action_id:crypto.randomUUID()});
      $("#dialog").close();
      await refresh();
      await replan();
      notify((result.title || "已更新這批食材") + "。可在最近紀錄復原。");
    });
  });
}

function showLotRemoval(lot) {
  closeStockMenus();
  dialog("移出「" + lot.name + "」？", '<p>這一批 ' + formatAmount(lot) + ' 會從目前庫存移除。</p>'
    + '<p class="meta">操作會留下紀錄，可從「最近的庫存紀錄」或日曆復原。</p>'
    + '<div class="dialog-actions"><button id="confirm-stock-delete" class="primary danger-button" type="button">確認移出庫存</button></div>');
  $("#confirm-stock-delete").addEventListener("click", event => whileBusy(event.currentTarget, async () => {
    const result = await call("/api/stock/delete", {lot_id:lot.id, expected_revision:lot.revision ?? 0, action_id:crypto.randomUUID()});
    $("#dialog").close();
    await refresh();
    await replan();
    $("#journal").closest("details").open = true;
    notify((result.title || "已移出庫存") + "。可按紀錄旁的「復原移除」。");
  }));
}

function handleHistoryAction(event) {
  const button = event.target.closest("[data-undo], [data-restore]");
  if (!button) return;
  const isCooking = Boolean(button.dataset.undo);
  const eventId = button.dataset.undo || button.dataset.restore;
  dialog(isCooking ? "撤銷烹煮紀錄" : "復原庫存調整", '<p>' + (isCooking
    ? "這筆烹煮所使用的份量會回到原本的批次。"
    : "將復原這筆修改或移除。若庫存已被後續操作變更，會先提醒你核對。") + '</p>'
    + '<div class="dialog-actions"><button class="primary" type="button" id="confirm-undo">確認' + (isCooking ? '撤銷' : '復原') + '</button></div>');
  $("#confirm-undo").addEventListener("click", click => whileBusy(click.currentTarget, async () => {
    await call(isCooking ? "/api/undo" : "/api/stock/restore", {event_id:eventId, action_id:crypto.randomUUID()});
    $("#dialog").close();
    await refresh();
    await replan();
    notify(isCooking ? "已還原原批次的食材用量。" : "已復原庫存調整。");
  }));
}

async function loadCalendar() {
  if (!calendarMonth || !calendarDay) return;
  const generation = ++calendarGeneration;
  try {
    const calendar = await call("/api/calendar?month=" + encodeURIComponent(calendarMonth) + "&day=" + encodeURIComponent(calendarDay));
    if (generation !== calendarGeneration) return;
    const [year, month] = calendarMonth.split("-").map(Number);
    $("#calendar-month").textContent = year + " 年 " + month + " 月";
    $("#calendar-day-title").textContent = calendarDay.replaceAll("-", " / ") + " 的廚房";
    const summaries = new Map((calendar.days || []).map(day => [day.date, day]));
    const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const offset = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    let html = '<span class="calendar-blank" aria-hidden="true"></span>'.repeat(offset);
    for (let day = 1; day <= count; day++) {
      const date = calendarMonth + "-" + String(day).padStart(2, "0");
      const entry = summaries.get(date) || {};
      const add = Number(entry.add_count || 0), cook = Number(entry.cook_count || 0);
      const change = Number(entry.edit_count || 0) + Number(entry.delete_count || 0) + Number(entry.undo_count || 0);
      const title = year + "年" + month + "月" + day + "日" + (add ? "，入庫 " + add + " 筆" : "")
        + (cook ? "，烹煮 " + cook + " 筆" : "") + (change ? "，庫存整理 " + change + " 筆" : "");
      html += '<button type="button" class="calendar-day' + (date === pantryState?.today ? ' is-today' : '')
        + (date === calendarDay ? ' is-selected' : '') + '" data-calendar-date="' + date
        + '" aria-label="' + safe(title) + '" aria-pressed="' + (date === calendarDay) + '"><span>' + day + '</span><span class="day-dots" aria-hidden="true">'
        + (add ? '<span class="legend-dot add-dot"></span>' : '') + (cook ? '<span class="legend-dot cook-dot"></span>' : '')
        + (change ? '<span class="legend-dot change-dot"></span>' : '') + '</span></button>';
    }
    $("#calendar-grid").innerHTML = html;
    const labels = {add:"食材入庫", cook:"下廚料理", edit:"修改食材", delete:"移出庫存", undo:"撤銷烹煮", restore:"復原庫存"};
    $("#calendar-events").innerHTML = calendar.events?.length ? calendar.events.map(event => {
      const items = event.detail.items || [];
      const description = items.map(item => safe(item.name) + (item.quantity !== undefined ? ' ' + formatAmount(item) : '')).join("、");
      const style = event.kind === "cook" ? "event-cook" : event.kind === "add" ? "" : "event-change";
      return '<article class="activity-event' + (event.undone ? ' event-undone' : '') + '"><div class="event-heading"><span class="event-kind '
        + style + '">' + safe(labels[event.kind] || "庫存整理") + '</span><strong>' + safe(event.detail.title)
        + '</strong><time>' + safe(eventTime(event.time, true)) + '</time></div>'
        + (description ? '<p>' + description + '</p>' : '') + (event.undone ? '<p>這筆操作已撤銷／復原</p>' : '')
        + eventAction(event) + '</article>';
    }).join("") : '<p class="empty">這一天還沒有廚房紀錄。入庫、煮完或整理庫存後，都會記在這裡。</p>';
  } catch (error) {
    if (generation !== calendarGeneration) return;
    $("#calendar-events").innerHTML = '<p class="inline-error">暫時無法讀取日曆紀錄，請稍後再試。</p>';
  }
}

function moveCalendarMonth(offset) {
  const [year, month] = calendarMonth.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1 + offset, 1));
  calendarMonth = next.toISOString().slice(0, 7);
  calendarDay = calendarMonth + "-01";
  return loadCalendar();
}

function renderPlan(plan, updateFields, updateDiscovery = true) {
  lastPlan = plan;
  $("#trace").hidden = false;
  const current = plan.options;
  if (updateFields) {
    $("#servings").value = current.servings;
    $("#max-buy").value = current.max_buy;
    $("#excludes").value = current.excludes.join("、");
    if (current.focus && ![...$("#focus").options].some(option => option.value === current.focus)) {
      $("#focus").add(new Option(current.focus, current.focus));
    }
    $("#focus").value = current.focus;
    if (updateDiscovery) syncSearchIngredient(current.focus);
  }
  const closest = plan.closest;
  const menuCard = (menu, closest = false, alternativeFocus = "") => {
    const missing = menu.missing.map(item => safe(item.name) + " " + formatAmount(item)).join("、");
    const urgent = menu.urgent.map(safe).join("、");
    return '<article class="dish"><div><strong>' + safe(menu.name) + '</strong>' +
      (missing ? '<span class="status buy">補買 ' + menu.missing.length + ' 種</span>'
               : '<span class="status">庫存足夠</span>') +
      '<p>約 ' + menu.minutes + ' 分鐘' + (urgent ? ' · 優先用 ' + urgent : '') + '</p>' +
      (menu.family_note ? '<p class="family-note">' + safe(menu.family_note) + '</p>' : '') +
      (missing ? '<p>還缺 ' + missing + '</p>' : '') +
      (menu.source ? '<p class="dish-source">' + safe(menu.source) + '</p>' : '') +
      '</div><button class="secondary" type="button" '
      + (alternativeFocus ? 'data-alternative-focus="' + safe(alternativeFocus) + '">改用 ' + safe(alternativeFocus)
        : 'data-dish="' + safe(menu.id) + '">' + (closest ? '查看缺料' : '查看做法'))
      + '</button></article>';
  };
  let rows = plan.matched.map(menu => menuCard(menu)).join("");
  if (!rows) {
    rows = closest
      ? '<p class="plan-note">依目前份數，還需要補齊下列食材。這道菜超過你設定的補買上限，尚不能直接製作。</p>' + menuCard(closest, true)
      : '<p class="inline-error">' + safe(plan.message || '目前條件還無法組成一道料理。請核對指定食材是否也被排除，以及庫存名稱、數量和單位。') + '</p>';
  }
  const alternatives = (plan.alternatives || []).slice(0, 3);
  if (alternatives.length) {
    const seasonings = new Set(["醬油", "食用油", "青蔥", "蒜頭", "鹽", "胡椒", "糖"]);
    rows += '<section class="alternatives"><h3>也可以改用其他食材</h3>'
      + '<p class="meta">以下保留份數、忌口與補買上限。按「改用」會更換指定食材，重新規劃。</p>'
      + alternatives.map(menu => {
        const primary = menu.needed.find(item => !seasonings.has(item.name)) || menu.needed[0];
        return primary ? menuCard(menu, false, primary.name) : "";
      }).join("") + '</section>';
  }
  $("#plans").innerHTML = rows;
  $("#trace-steps").innerHTML = (plan.trace || []).map(step => "<li>" + safe(step) + "</li>").join("");
  if (plan.discovery && updateDiscovery) {
    const generation = ++discoveryGeneration;
    manualDiscovery = false;
    syncSearchIngredient(current.focus);
    if (!plan.discovery.live && !plan.discovery.cached && plan.discovery.browser_fallback) {
      clearDiscovery();
      $("#discover-results").textContent = "正在讀取食譜…";
    }
    resolvePublicRecipes(plan.discovery, plan.discovery.query || current.focus).then(found => {
      if (generation === discoveryGeneration) renderDiscovery(found, true);
    }).catch(() => {
      if (generation === discoveryGeneration) renderDiscovery(plan.discovery, true);
    });
  }
}

async function replan(values = lastPlan?.options, path = "/api/plan", save = false, updateFields = false) {
  // Refresh an existing conversation after stock changes, but wait for a
  // request before offering the first dinner suggestions.
  if (!values) return;
  const generation = ++planGeneration;
  const previousDiscovery = discoveryGeneration;
  const updateDiscovery = save || !manualDiscovery;
  const plan = await call(path, values);
  if (generation !== planGeneration) return;
  if (save) await call("/api/preferences", {excludes: plan.options.excludes});
  if (generation !== planGeneration) return;
  renderPlan(plan, path === "/api/ask" || updateFields,
    updateDiscovery && previousDiscovery === discoveryGeneration);
  return plan;
}

function scrollPlannerConversation(showReply = false) {
  const feed = $("#planner-chat-feed");
  if (!feed) return;
  const reply = $("#planner-messages")?.lastElementChild;
  if (showReply && reply?.getBoundingClientRect && feed.getBoundingClientRect) {
    feed.scrollTop += reply.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12;
  } else {
    feed.scrollTop = feed.scrollHeight;
  }
}

function appendPlannerMessage(role, text, error = false) {
  const log = $("#planner-messages");
  if (!log) return;
  const user = role === "user";
  const html = '<article class="chat-message ' + (user ? 'chat-user' : 'chat-assistant')
    + (error ? ' chat-error' : '') + '"><div class="chat-bubble"><span class="chat-name">'
    + (user ? '你' : '晚餐小幫手') + '</span><p class="chat-text">' + safe(text) + '</p></div></article>';
  if (log.insertAdjacentHTML) log.insertAdjacentHTML('beforeend', html); else log.innerHTML += html;
  scrollPlannerConversation();
}

function plannerConditions(settings) {
  return settings.servings + ' 人份，最多補買 ' + settings.max_buy + ' 種'
    + (settings.focus ? '，想用' + settings.focus : '')
    + (settings.excludes?.length ? '，不吃' + settings.excludes.join('、') : '');
}

function plannerReply(plan) {
  const lines = ['好，這次安排 ' + plannerConditions(plan.options) + '。'];
  if (plan.matched.length) {
    lines.push('找到 ' + plan.matched.length + ' 道符合條件的菜，像是' + plan.matched.slice(0, 3).map(menu => '「' + menu.name + '」').join('、') + '。');
    lines.push('下面已列好份量與缺料，可以點開查看做法。');
  } else if (plan.closest) {
    const missing = plan.closest.missing.map(item => item.name + ' ' + item.quantity + ' ' + item.unit).join('、');
    lines.push('最接近的是「' + plan.closest.name + '」，但還需要補齊' + missing + '，超過目前的補買上限。');
    lines.push('你可以接著調整人數、換食材，或告訴我能補買幾種。');
  } else {
    lines.push(plan.message || '目前條件還無法組成一道料理。可以換個食材，或調整份數與忌口，我再幫你看看。');
  }
  return lines.join('\n');
}

function setPlannerBusy(busy) {
  plannerBusy = busy;
  const send = $("#send-ask");
  const apply = $("#plan-form button[type=submit]");
  if (send) send.disabled = busy;
  if (apply) apply.disabled = busy;
  const status = $("#planner-chat-status");
  if (status) status.hidden = !busy;
  $("#planner-chat-feed")?.setAttribute?.('aria-busy', String(busy));
  $("#plans").hidden = busy;
}

async function sendPlannerRequest(text, values, path, rawInput) {
  if (plannerBusy || !text.trim()) return;
  setPlannerBusy(true);
  appendPlannerMessage('user', text);
  try {
    const plan = await replan(values, path, true, true);
    if (!plan) {
      appendPlannerMessage('assistant', '冰箱資料剛有更新，以下以最新的晚餐建議為準。');
      return;
    }
    appendPlannerMessage('assistant', plannerReply(plan));
    if (rawInput !== undefined && $("#ask").value === rawInput) $("#ask").value = '';
  } catch (error) {
    appendPlannerMessage('assistant', '這次沒有完成規劃：' + error.message
      + (rawInput !== undefined ? '\n你的訊息還在輸入框，可以再按一次傳送。' : '\n可以再套用一次條件，或用下方訊息告訴我。'), true);
  } finally {
    setPlannerBusy(false);
    scrollPlannerConversation(true);
    $("#ask")?.focus?.({preventScroll:true});
  }
}

function dialog(title, html) {
  if (shoppingImageUrl) {
    URL.revokeObjectURL(shoppingImageUrl);
    shoppingImageUrl = undefined;
  }
  $("#dialog-title").textContent = title;
  $("#dialog-body").innerHTML = html + '<p id="dialog-error" class="inline-error" hidden></p>';
  if (!$("#dialog").open) $("#dialog").showModal();
}

function showPreview(preview, photo) {
  const units = ["g", "kg", "mL", "L", "顆"];
  const places = ["冷藏", "冷凍", "常溫"];
  const select = (field, list, value) => '<select data-field="' + field + '">' + list.map(item =>
    '<option' + (item === value ? ' selected' : '') + '>' + safe(item) + '</option>').join("") + '</select>';
  const fields = preview.rows.map(row => {
    const unitChoices = row.unit && !units.includes(row.unit) ? [row.unit, ...units] : units;
    return '<div class="edit-row"><label>食材<input data-field="name" required maxlength="35" value="' + safe(row.name) + '"></label>'
      + '<label>數量<input data-field="quantity" required min=".001" step=".001" type="number" value="'
      + safe(row.quantity) + '"></label><label>單位' + select("unit", unitChoices, row.unit || "g")
      + '</label><label>包裝日期<input data-field="expiry" type="date" value="' + safe(row.expiry)
      + '"></label><label>位置' + select("location", places, row.location || "冷藏") + '</label></div>';
  }).join("");
  dialog(preview.source, (photo ? '<img class="receipt-photo" src="/demo-receipt.png" alt="示範收據，嫩豆腐 300 g 與牛番茄 200 g">' : "") +
    '<p class="meta">請確認食材和重量。日期可依包裝填寫。</p><form id="edit-form" class="dialog-form">' +
    fields + '<div class="dialog-actions"><button class="primary" type="submit">確認入庫</button></div></form>');
  $("#edit-form").addEventListener("submit", event => {
    event.preventDefault();
    const button = event.submitter;
    whileBusy(button, async () => {
      const rows = [...document.querySelectorAll(".edit-row")].map(row =>
        Object.fromEntries([...row.querySelectorAll("[data-field]")].map(field => [field.dataset.field, field.value])));
      const result = await call("/api/add", {rows, fingerprint: preview.fingerprint, action_id: preview.preview_id});
      $("#dialog").close();
      await refresh();
      await replan();
      notify(result.title + "。晚餐建議已更新。");
    });
  });
}

function showDish(id) {
  const menu = [...lastPlan.matched, lastPlan.closest].find(row => row && row.id === id);
  if (!menu) return;
  const selection = lastPlan.options;
  const plannedAction = crypto.randomUUID();
  const itemList = menu.needed.map(item => {
    const miss = menu.missing.find(row => row.name === item.name);
    return '<li><span>' + safe(item.name) + '</span><span>' + formatAmount(item) +
      (miss ? ' <span class="status buy">缺 ' + formatAmount(miss) + '</span>' : '') + '</span></li>';
  }).join("");
  const lotList = menu.allocated.filter(row => row.expiry && menu.urgent.includes(row.name))
    .map(row => safe(row.name) + ' ' + formatAmount(row) + '（' + safe(row.expiry) + '）').join("、");
  const steps = menu.steps.map(step => "<li>" + safe(step) + "</li>").join("");
  dialog(menu.name, '<p class="meta">' + menu.servings + ' 人份 · 約 ' + menu.minutes + ' 分鐘 · ' + safe(menu.source)
    + '</p>' + (menu.family_note ? '<p class="family-note">' + safe(menu.family_note) + '</p>' : '')
    + (menu.note ? '<p class="plan-note">' + safe(menu.note) + '</p>' : '')
    + (menu.missing.length ? '<p class="plan-note">目前還有缺料，補齊並入庫後才能確認煮完。</p>' : '')
    + '<ul class="ingredient-list">' + itemList + '</ul>'
    + (lotList ? '<p class="meta">先用批次 ' + lotList + '</p>' : "")
    + '<h3>做法</h3><ol>' + steps + '</ol><div class="dialog-actions">'
    + (menu.missing.length ? '<button id="shopping" class="secondary" type="button">製作採買圖片</button>'
       : '<button id="cook" class="primary" type="button">確認煮完，扣庫存</button>') + '</div>');
  $("#cook")?.addEventListener("click", event => whileBusy(event.currentTarget, async () => {
    const result = await call("/api/cook", {recipe_id: id, options: selection, action_id: plannedAction});
    $("#dialog").close();
    await refresh();
    await replan(selection);
    $("#journal").closest("details").open = true;
    notify(result.title + "。庫存已更新，可以到紀錄撤銷。");
  }));
  $("#shopping")?.addEventListener("click", event => whileBusy(event.currentTarget, async () => {
    const blob = await call("/api/shopping", {recipe_id: id, options: selection});
    if (!(blob instanceof Blob) || !blob.type.startsWith("image/png")) throw new Error("採買圖片暫時無法製作，請重試。");
    const url = URL.createObjectURL(blob);
    dialog("今天的採買清單", '<p class="meta">已依「' + safe(menu.name) + '」的 ' + selection.servings
      + ' 人份計算，只列需要補買的食材。</p><img class="shopping-preview" src="' + safe(url)
      + '" alt="' + safe(menu.name) + '的食材採買清單">'
      + '<div class="dialog-actions"><a class="primary image-download" href="' + safe(url) + '" download="shopping-list.png">下載圖片</a></div>');
    shoppingImageUrl = url;
  }));
}

$("#close-dialog").addEventListener("click", () => $("#dialog").close());
$("#dialog").addEventListener("close", () => {
  if (shoppingImageUrl) URL.revokeObjectURL(shoppingImageUrl);
  shoppingImageUrl = undefined;
});
for (const id of filterIds) {
  $("#" + id).addEventListener(id === "stock-search" ? "input" : "change", () => { saveFilters(); renderStock(); });
}
$("#reset-filters").addEventListener("click", () => {
  for (const id of filterIds) $("#" + id).value = id === "stock-sort" ? "expiry" : "";
  saveFilters(); renderStock();
});
$("#stock").addEventListener("click", event => {
  const button = event.target.closest("[data-edit-lot], [data-delete-lot]");
  if (!button) return;
  const lot = pantryState.lots.find(row => row.id === Number(button.dataset.editLot || button.dataset.deleteLot));
  if (!lot) return;
  if (button.dataset.editLot) showLotEdit(lot); else showLotRemoval(lot);
});
document.addEventListener("click", event => {
  if (!event.target.closest(".stock-more")) closeStockMenus();
});
$("#stock").addEventListener("toggle", event => {
  if (event.target.matches(".stock-more[open]")) {
    document.querySelectorAll(".stock-more[open]").forEach(menu => { if (menu !== event.target) menu.open = false; });
  }
}, true);
$("#calendar-prev").addEventListener("click", event => whileBusy(event.currentTarget, () => moveCalendarMonth(-1)));
$("#calendar-next").addEventListener("click", event => whileBusy(event.currentTarget, () => moveCalendarMonth(1)));
$("#calendar-today").addEventListener("click", event => whileBusy(event.currentTarget, async () => {
  calendarDay = pantryState.today;
  calendarMonth = calendarDay.slice(0, 7);
  await loadCalendar();
}));
$("#calendar-grid").addEventListener("click", event => {
  const button = event.target.closest("[data-calendar-date]");
  if (!button) return;
  calendarDay = button.dataset.calendarDate;
  whileBusy(button, loadCalendar);
});
$("#calendar-events").addEventListener("click", handleHistoryAction);
$("#focus").addEventListener("change", event => syncSearchIngredient(event.currentTarget.value));
$("#plan-form").addEventListener("submit", event => {
  event.preventDefault();
  const current = options();
  const values = {...current, excludes: current.excludes.split(/[、，,；;]/).map(value => value.trim()).filter(Boolean)};
  void sendPlannerRequest('晚餐條件：' + plannerConditions(values), values, '/api/plan');
});
$("#ask-form").addEventListener("submit", event => {
  event.preventDefault();
  const raw = $("#ask").value;
  const text = raw.trim();
  if (!text || plannerBusy || plannerComposing) return;
  const current = lastPlan?.options || options();
  const previous = {...current, excludes: Array.isArray(current.excludes) ? [...current.excludes]
    : current.excludes.split(/[、，,；;]/).map(value => value.trim()).filter(Boolean)};
  void sendPlannerRequest(text, {message:text, previous}, '/api/ask', raw);
});
$("#ask").addEventListener('compositionstart', () => { plannerComposing = true; });
$("#ask").addEventListener('compositionend', () => { plannerComposing = false; });
$("#ask").addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || plannerComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!plannerBusy && !event.repeat && $("#ask").value.trim()) $("#ask-form").requestSubmit($("#send-ask"));
});
$("#chat-starters")?.addEventListener('click', event => {
  const button = event.target.closest('[data-chat-prompt]');
  if (!button) return;
  $("#ask").value = button.dataset.chatPrompt.slice(0, 400);
  $("#ask").focus();
});
$("#sample").addEventListener("click", event => whileBusy(event.currentTarget, async () => {
  showPreview(await call("/api/demo-receipt", {}), true);
}));
$("#manual").addEventListener("click", () => showPreview({
  source: "登記食材", rows: [{}], preview_id: crypto.randomUUID()
}, false));
$("#receipt").addEventListener("change", event => {
  const input = event.currentTarget;
  const file = input.files[0];
  if (!file) return;
  input.value = "";
  whileBusy(null, async () => {
    if (file.size > 4 * 1024 * 1024) throw new Error("請選擇 4 MB 以內的檔案。");
    const encoded = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(new Error("讀取檔案失敗。"));
      reader.readAsDataURL(file);
    });
    const preview = await call("/api/receipt", {name: file.name, base64: encoded});
    showPreview(preview, preview.source === "示範收據");
  });
});
$("#plans").addEventListener("click", event => {
  const alternative = event.target.closest("[data-alternative-focus]");
  if (alternative) {
    whileBusy(alternative, () => replan({...lastPlan.options, focus: alternative.dataset.alternativeFocus},
      "/api/plan", true, true));
    return;
  }
  const button = event.target.closest("[data-dish]");
  if (button) showDish(button.dataset.dish);
});
$("#journal").addEventListener("click", handleHistoryAction);
function recipeFreshnessNote(result) {
  return result.cached ? '<p class="recipe-update-note">暫時顯示先前的搜尋結果</p>' : "";
}

function localizedRecipeName(recipe) {
  return typeof recipe?.name_zh === "string" && recipe.name_zh.trim() ? recipe.name_zh : recipe?.name || "未命名料理";
}

function recipeLanguageNote(result) {
  if (["original", "partial"].includes(result.language)) return '<p class="recipe-language-note">部分內容暫以原文顯示</p>';
  return "";
}

function renderDiscovery(found, automatic = false) {
  const hasData = Boolean(found.live || found.cached);
  discoveredRecipes = hasData && Array.isArray(found.results) ? found.results.filter(row => row && validRecipeId(row.id)) : [];
  const total = found.total !== undefined && found.total !== null && Number.isFinite(Number(found.total)) && Number(found.total) >= 0
    ? Math.floor(Number(found.total)) : null;
  const counts = total === null ? '這次顯示 ' + discoveredRecipes.length + ' 道' : '共找到 ' + total.toLocaleString('zh-TW') + ' 道 · 這次顯示 ' + discoveredRecipes.length + ' 道';
  $("#discover-results").innerHTML = recipeFreshnessNote(found)
    + (hasData ? '<p class="search-result-count">' + safe(counts) + '</p>'
      : '<p class="plan-note">食譜暫時無法讀取，請稍後再試。</p>')
    + (hasData && found.search_mode === "recipe_name" ? '<p class="recipe-update-note">以下依菜名搜尋，請核對需要的食材。</p>' : '')
    + (discoveredRecipes.length ? '<ul class="recipe-results">' + discoveredRecipes.map(row => {
      const originalName = !(typeof row.name_zh === "string" && row.name_zh.trim()) && /[A-Za-z]/.test(row.name || "");
      return '<li><strong>' + safe(localizedRecipeName(row))
      + (originalName ? ' <span class="recipe-original-label">原文菜名</span>' : '') + '</strong>'
      + ' <button type="button" class="text-button" data-meal="' + safe(row.id) + '">查看做法</button></li>';
    }).join("") + '</ul>'
      : (hasData ? '<p class="empty">這項食材還沒有找到食譜，可以換一項食材試試。</p>' : ''));
}

$("#discover-form").addEventListener("submit", event => {
  event.preventDefault();
  const input = $("#external-ingredient");
  const query = input.value.trim();
  if (!query) {
    notify("請先輸入想找的食材。");
    input.focus();
    return;
  }
  input.value = query;
  prepareRecipeLocale();
  whileBusy(event.submitter, async () => {
    const node = $("#discover-results");
    const generation = ++discoveryGeneration;
    manualDiscovery = true;
    clearDiscovery();
    node.textContent = "正在查食譜…";
    let found;
    try {
      found = await call("/api/discover", {ingredient:query});
      if (generation !== discoveryGeneration) return;
      if (!found.live && !found.cached && found.browser_fallback && generation === discoveryGeneration) {
        node.textContent = "正在讀取食譜…";
      }
      found = await resolvePublicRecipes(found, found.query || query);
    } catch (error) {
      if (generation !== discoveryGeneration) return;
      node.innerHTML = '<p class="inline-error">食譜暫時無法讀取，請稍後再試。</p>';
      return;
    }
    if (generation !== discoveryGeneration) return;
    renderDiscovery(found);
  });
});
$("#discover-results").addEventListener("click", event => {
  const button = event.target.closest("[data-meal]");
  if (!button) return;
  if (!validRecipeId(button.dataset.meal)) return;
  const selected = discoveredRecipes.find(row => String(row.id) === button.dataset.meal);
  if (!selected) return;
  prepareRecipeLocale();
  const generation = discoveryGeneration;
  whileBusy(button, async () => {
    let meal = await call("/api/details", {meal_id: button.dataset.meal});
    if (generation !== discoveryGeneration) return;
    if (typeof RecipeBrowser !== "undefined") meal = await RecipeBrowser.details(meal, button.dataset.meal);
    if (generation !== discoveryGeneration) return;
    if (typeof RecipeLocale !== "undefined") {
      try { meal = await RecipeLocale.localizeDetail(meal, button.dataset.meal); }
      catch (_) { meal = {...meal, language:"original"}; }
    }
    if (generation !== discoveryGeneration) return;
    const originalUrl = [meal.source_url, meal.url, selected?.url].map(publicRecipeUrl).find(Boolean);
    const instructions = typeof meal.instructions_zh === "string" && meal.instructions_zh.trim() ? meal.instructions_zh.trim()
      : typeof meal.instructions === "string" ? meal.instructions.trim() : "";
    const preferredSteps = Array.isArray(meal.steps_zh) ? meal.steps_zh : meal.steps;
    const steps = Array.isArray(preferredSteps) ? preferredSteps.filter(step => typeof step === "string" && step.trim()) : [];
    const originalIngredients = Array.isArray(meal.ingredients) ? meal.ingredients : [];
    const ingredients = originalIngredients.map((item, index) => ({...item,
      name:meal.ingredients_zh?.[index]?.name || item.name_zh || item.name,
      measure:meal.ingredients_zh?.[index]?.measure || item.measure_zh || item.measure}));
    const originalInstructions = typeof meal.instructions === "string" ? meal.instructions.trim() : "";
    const originalSteps = Array.isArray(meal.steps) ? meal.steps.filter(step => typeof step === "string" && step.trim()) : [];
    const originalText = (["partial", "original"].includes(meal.language) || meal.name_zh || meal.instructions_zh || meal.ingredients_zh || meal.steps_zh)
      ? '<details class="recipe-original"><summary>查看原文</summary><p class="meta">' + safe(meal.name || selected?.name || "") + '</p>'
        + '<ul class="ingredient-list">' + originalIngredients.map(item => '<li><span>' + safe(item.name) + '</span><span>'
          + safe(item.measure || "份量待確認") + '</span></li>').join("") + '</ul>'
        + (originalInstructions ? '<p class="recipe-instructions">' + safe(originalInstructions) + '</p>'
          : originalSteps.length ? '<ol>' + originalSteps.map(step => '<li>' + safe(step) + '</li>').join("") + '</ol>' : '') + '</details>' : "";
    dialog(localizedRecipeName(meal.name || meal.name_zh ? meal : selected), recipeFreshnessNote(meal) + recipeLanguageNote(meal)
      + '<ul class="ingredient-list">'
      + ingredients.map(item => '<li><span>' + safe(item.name) + '</span><span>'
        + safe(item.measure || "份量待確認") + '</span></li>').join("") + '</ul>'
      + (instructions ? '<h3>做法</h3><p class="recipe-instructions">' + safe(instructions) + '</p>'
        : steps.length ? '<h3>做法</h3><ol>' + steps.map(step => '<li>' + safe(step) + '</li>').join('') + '</ol>'
        : '<p class="plan-note">完整做法請至原始食譜查看。</p>')
      + originalText
      + (originalUrl ? '<p><a href="' + safe(originalUrl) + '" target="_blank" rel="noreferrer">開啟原始食譜</a></p>' : ''));
  });
});
$("#external-ingredient").addEventListener("input", () => {
  ++discoveryGeneration;
  manualDiscovery = true;
  clearDiscovery();
});
$("#family-catalog").addEventListener("click", event => whileBusy(event.currentTarget, async () => {
  const catalog = await call("/api/family-recipes");
  dialog("我家的食譜本", '<p class="meta">這些是我們家的特色口味。點開翻閱做法，想煮時再依庫存規劃。</p>'
    + '<ul class="recipe-results family-recipes">' + (catalog.recipes || []).map((recipe, index) =>
      '<li><strong>' + safe(recipe.name) + '</strong>'
      + (recipe.family_note ? '<span class="meta">' + safe(recipe.family_note) + '</span>' : '')
      + '<button class="text-button" type="button" data-family-recipe="' + index + '">翻看做法</button></li>').join("") + '</ul>');
  $(".family-recipes").addEventListener("click", function openFamily(event) {
    const button = event.target.closest("[data-family-recipe]");
    if (!button) return;
    const recipe = catalog.recipes[Number(button.dataset.familyRecipe)];
    if (!recipe) return;
    const ingredients = Object.entries(recipe.ingredients || {}).map(([name, quantity]) => ({name, quantity, unit:recipe.units?.[name] || "單位待確認"}));
    dialog(recipe.name, '<p class="meta">家庭私房食譜 · ' + safe(recipe.servings) + ' 人份 · 約 ' + safe(recipe.minutes) + ' 分鐘</p>'
      + (recipe.family_note ? '<p class="family-note">' + safe(recipe.family_note) + '</p>' : '')
      + '<p class="plan-note">食譜本中的份量尚未核對目前庫存；可以傳訊息告訴我想用的食材，或展開「調整晚餐條件」再套用。</p>'
      + '<ul class="ingredient-list">' + ingredients.map(item => '<li><span>' + safe(item.name) + '</span><span>' + formatAmount(item) + '</span></li>').join("") + '</ul>'
      + '<h3>做法</h3><ol>' + (recipe.steps || []).map(step => '<li>' + safe(step) + '</li>').join("") + '</ol>');
  });
}));
loadFilters();
whileBusy(null, async () => {
  await refresh(true);
});
