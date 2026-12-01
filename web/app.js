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
let toastTimer;
let planGeneration = 0;

async function call(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)
  });
  if (response.ok && response.headers.get("Content-Type").startsWith("text/csv")) {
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

async function refresh(defaults = false) {
  const state = await call("/api/state");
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
  $("#stock").innerHTML = state.lots.map(lot =>
    '<div class="stock-row"><div><strong>' + safe(lot.name) + '</strong><small>' +
    safe(lot.location) + (lot.expiry ? ' · ' + safe(lot.expiry) : '') +
    '</small></div><span class="qty">' + formatAmount(lot) + '</span>' + badge(lot) + '</div>'
  ).join("") || '<p class="empty">登記食材或匯入收據，就能開始規劃。</p>';
  $("#journal").innerHTML = state.history.length ? '<ul>' + state.history.map(event =>
    '<li>' + safe(event.detail.title) + '<br><small class="meta">' + safe(event.time.slice(0, 16).replace("T", " ")) +
    (event.undone ? " · 已撤銷" : "") + '</small>' +
    (event.kind === "cook" && !event.undone
      ? ' <button class="text-button" data-undo="' + safe(event.id) + '" type="button">撤銷</button>' : '') + '</li>'
  ).join("") + '</ul>' : '<p class="empty">確認入庫或煮完後會出現在這裡。</p>';
  if (defaults) {
    const items = state.ingredients.map(name => '<option value="' + safe(name) + '">' + safe(name) + '</option>').join("");
    $("#external-ingredient").innerHTML = items;
    $("#excludes").value = state.excludes.join("、");
  }
}

function renderPlan(plan, updateFields) {
  lastPlan = plan;
  const current = plan.options;
  if (updateFields) {
    $("#servings").value = current.servings;
    $("#max-buy").value = current.max_buy;
    $("#excludes").value = current.excludes.join("、");
    $("#focus").value = current.focus;
  }
  const settings = current.servings + " 人份 · 最多補買 " + current.max_buy + " 種" +
    (current.excludes.length ? " · 排除 " + current.excludes.join("、") : "");
  const closest = plan.closest;
  let rows = plan.matched.map(menu => {
    const missing = menu.missing.map(item => safe(item.name) + " " + formatAmount(item)).join("、");
    const urgent = menu.urgent.map(safe).join("、");
    return '<article class="dish"><div><strong>' + safe(menu.name) + '</strong>' +
      (missing ? '<span class="status buy">補買 ' + menu.missing.length + ' 種</span>'
               : '<span class="status">庫存足夠</span>') +
      '<p>約 ' + menu.minutes + ' 分鐘' + (urgent ? ' · 優先用 ' + urgent : '') + '</p>' +
      (missing ? '<p>採買 ' + missing + '</p>' : '') +
      '</div><button class="secondary" type="button" data-dish="' + safe(menu.id) + '">查看</button></article>';
  }).join("");
  if (!rows) {
    const noMatch = current.focus && !closest
      ? '目前找不到含有「' + safe(current.focus) + '」且符合排除條件的內建食譜。'
      : '目前沒有完全符合條件的食譜。';
    rows = '<p class="inline-error">' + noMatch +
      (closest ? '最接近的是 ' + safe(closest.name) + '，需要補 '
        + closest.missing.map(item => safe(item.name) + " " + formatAmount(item)).join("、") + '。' : '') + '</p>';
  }
  $("#plans").innerHTML = '<p class="result-head">' + safe(settings) + '</p>' + rows;
  $("#trace-steps").innerHTML = (plan.trace || []).map(step => "<li>" + safe(step) + "</li>").join("");
}

async function replan(values = options(), path = "/api/plan", save = false) {
  const generation = ++planGeneration;
  const plan = await call(path, values);
  if (generation !== planGeneration) return;
  if (save) await call("/api/preferences", {excludes: plan.options.excludes});
  if (generation === planGeneration) renderPlan(plan, path === "/api/ask");
}

function dialog(title, html) {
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
  const menu = lastPlan.matched.find(row => row.id === id);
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
    + '</p><ul class="ingredient-list">' + itemList + '</ul>'
    + (lotList ? '<p class="meta">先用批次 ' + lotList + '</p>' : "")
    + '<h3>做法</h3><ol>' + steps + '</ol><div class="dialog-actions">'
    + (menu.missing.length ? '<button id="shopping" class="secondary" type="button">下載採買清單</button>'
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
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "shopping-list.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }));
}

$("#close-dialog").addEventListener("click", () => $("#dialog").close());
$("#plan-form").addEventListener("submit", event => {
  event.preventDefault();
  whileBusy(event.submitter, () => replan(options(), "/api/plan", true));
});
$("#ask-form").addEventListener("submit", event => {
  event.preventDefault();
  whileBusy(event.submitter, async () => {
    const text = $("#ask").value;
    const previous = {...options(), excludes: options().excludes.split(/[、，,；;]/).filter(Boolean)};
    await replan({message: text, previous}, "/api/ask", true);
    $("#ask").value = "";
  });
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
  const button = event.target.closest("[data-dish]");
  if (button) showDish(button.dataset.dish);
});
$("#journal").addEventListener("click", event => {
  const button = event.target.closest("[data-undo]");
  if (!button) return;
  const eventId = button.dataset.undo;
  dialog("撤銷烹煮紀錄", '<p>這筆烹煮所使用的份量會回到原本的批次。</p>'
    + '<div class="dialog-actions"><button class="primary" type="button" id="confirm-undo">確認撤銷</button></div>');
  $("#confirm-undo").addEventListener("click", click => whileBusy(click.currentTarget, async () => {
    await call("/api/undo", {event_id: eventId, action_id: crypto.randomUUID()});
    $("#dialog").close();
    await refresh();
    await replan();
    notify("已還原原批次的食材用量。");
  }));
});
$("#discover-form").addEventListener("submit", event => {
  event.preventDefault();
  whileBusy(event.submitter, async () => {
    const node = $("#discover-results");
    node.textContent = "正在查食譜…";
    const found = await call("/api/discover", {ingredient: $("#external-ingredient").value});
    node.innerHTML = '<p class="meta">來源 ' + safe(found.source) + (found.transport ? ' · ' + safe(found.transport) : '')
      + (found.message ? ' · ' + safe(found.message) : '') + '</p>'
      + (found.live ? '<p class="meta">外部菜色供探索。食材、份量和排除條件請在原食譜確認。</p>' : '')
      + (found.results.length ? '<ul>' + found.results.map(row => '<li>' + safe(row.name)
        + (/^\d+$/.test(row.id) ? ' <a href="https://www.themealdb.com/meal/' + safe(row.id)
          + '" target="_blank" rel="noreferrer">食譜來源</a> <button type="button" class="text-button" data-meal="'
          + safe(row.id) + '">看食材</button>' : '') + '</li>').join("") + '</ul>'
        : '<p class="empty">這項食材目前搜尋不到食譜。</p>');
  });
});
$("#discover-results").addEventListener("click", event => {
  const button = event.target.closest("[data-meal]");
  if (!button) return;
  whileBusy(button, async () => {
    const meal = await call("/api/details", {meal_id: button.dataset.meal});
    dialog(meal.name, '<p class="meta">來源 ' + safe(meal.source) + '</p><ul class="ingredient-list">'
      + meal.ingredients.map(item => '<li><span>' + safe(item.name) + '</span><span>'
        + safe(item.measure) + '</span></li>').join("") + '</ul>');
  });
});
whileBusy(null, async () => { await refresh(true); await replan(); });
