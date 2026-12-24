/* =========================================================
   CardPulse 卡脈 — 核心應用程式引擎
   ========================================================= */

(() => {
  "use strict";

  const STORAGE_KEYS = {
    USER_STATE: "cardpulse_user_state_v1",
    CUSTOM_CARDS: "cardpulse_cards_override_v1",
    THEME: "cardpulse_theme_v3",
  };

  const DEFAULT_RATES = {
    JPY: 4.65,
    KRW: 42.5,
    USD: 0.031,
    EUR: 0.029,
    THB: 1.07,
    source: "參考匯率",
  };

  const appState = {
    serverMode: false,
    data: null,
    exchangeRates: { ...DEFAULT_RATES },
    activeTab: "finder",
    scope: "all", // 'all' | 'owned'
    finderView: "list", // 'list' | 'grid'
    dirView: "list", // 'list' | 'grid'
    compareIds: [],
    userState: {
      ownedCardIds: ["cathay-cube", "taishin-richart", "esun-unicard"],
      activePlans: {
        "cathay-cube": "樂饗購",
        "taishin-richart": "天天刷",
        "esun-unicard": "UP選 (4.5%)",
      },
      spendLogs: [], // { id, date, monthKey, cardId, ruleId, query, amount, reward, bonusUsed }
      registeredIds: {}, // { "2026-12": ["reg-jcb-easycard"] }
      remoteFeedUrl: "",
    },
  };

  // ==================== 工具函式 ====================
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function escHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtNum(n, digits = 0) {
    const val = Number(n) || 0;
    return val.toLocaleString("zh-TW", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function currentMonthKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }

  function daysUntil(dateStr) {
    if (!dateStr) return 999;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(dateStr + "T00:00:00");
    return Math.ceil((target - today) / (1000 * 60 * 60 * 24));
  }

  function showToast(msg) {
    const container = $("#toastContainer");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(8px)";
      el.style.transition = "all 0.2s ease";
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  // ==================== 資料載入與持久化 ====================
  async function loadInitialData() {
    let baseData = null;

    // 嘗試連線本機 Python 即時伺服器
    try {
      const res = await fetch("/api/data", { cache: "no-store" });
      if (res.ok) {
        baseData = await res.json();
        appState.serverMode = Boolean(baseData.serverMode);
        if (baseData.exchangeRates) {
          appState.exchangeRates = { ...DEFAULT_RATES, ...baseData.exchangeRates };
        }
      }
    } catch (_) {
      // 靜態環境忽略
    }

    // Fallback：讀取靜態 JSON（並順便即時抓取公開匯率）
    if (!baseData) {
      const res = await fetch("./data/cards.json", { cache: "no-store" });
      baseData = await res.json();
      appState.serverMode = false;
      try {
        const fxRes = await fetch("https://open.er-api.com/v6/latest/TWD");
        if (fxRes.ok) {
          const fxPayload = await fxRes.json();
          const rates = fxPayload?.rates || {};
          if (rates.JPY) {
            appState.exchangeRates = {
              JPY: Number(rates.JPY.toFixed(4)),
              KRW: Number((rates.KRW || DEFAULT_RATES.KRW).toFixed(4)),
              USD: Number((rates.USD || DEFAULT_RATES.USD).toFixed(5)),
              EUR: Number((rates.EUR || DEFAULT_RATES.EUR).toFixed(5)),
              THB: Number((rates.THB || DEFAULT_RATES.THB).toFixed(4)),
              source: "ExchangeRate-API 即時匯率",
            };
          }
        }
      } catch (_) {}
    }

    // 靜態模式下若有本地自訂卡片覆寫
    if (!appState.serverMode) {
      try {
        const override = localStorage.getItem(STORAGE_KEYS.CUSTOM_CARDS);
        if (override) {
          const parsed = JSON.parse(override);
          if (Array.isArray(parsed) && parsed.length > 0) {
            baseData.cards = parsed;
          }
        }
      } catch (_) {}
    }

    appState.data = baseData;

    // 載入使用者錢包／記帳／登錄狀態
    await loadUserState();
    updateStatusStrip();
  }

  async function loadUserState() {
    let loaded = null;
    if (appState.serverMode) {
      try {
        const res = await fetch("/api/user-state", { cache: "no-store" });
        if (res.ok) {
          const json = await res.json();
          if (json.state && Object.keys(json.state).length > 0) {
            loaded = json.state;
          }
        }
      } catch (_) {}
    }

    if (!loaded) {
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.USER_STATE);
        if (raw) loaded = JSON.parse(raw);
      } catch (_) {}
    }

    if (loaded) {
      appState.userState = {
        ...appState.userState,
        ...loaded,
        registeredIds: loaded.registeredIds || {},
      };
    }
  }

  async function persistUserState() {
    try {
      localStorage.setItem(STORAGE_KEYS.USER_STATE, JSON.stringify(appState.userState));
    } catch (_) {}

    if (appState.serverMode) {
      try {
        await fetch("/api/user-state", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(appState.userState),
        });
      } catch (_) {}
    }
  }

  async function persistCards() {
    try {
      localStorage.setItem(STORAGE_KEYS.CUSTOM_CARDS, JSON.stringify(appState.data.cards));
    } catch (_) {}

    if (appState.serverMode) {
      try {
        await fetch("/api/cards", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cards: appState.data.cards }),
        });
      } catch (_) {}
    }
  }

  function updateStatusStrip() {
    const modeBadge = $("#modeBadge");
    if (appState.serverMode) {
      modeBadge.textContent = "⚡ 即時同步伺服器已連線";
      modeBadge.classList.remove("static-mode");
    } else {
      modeBadge.textContent = "☁️ 線上網頁版";
      modeBadge.classList.remove("static-mode");
    }

    const meta = appState.data?.meta || {};
    const ts = meta.lastSyncedAt || meta.lastUpdated || "";
    const niceTs = ts ? ts.replace("T", " ").slice(0, 16) : "2026-12-19";
    $("#lastUpdatedLabel").textContent = `資料庫 v${meta.version || "2026.12"} ｜ 最後更新：${niceTs}`;

    const r = appState.exchangeRates;
    const jpyToTwd = (1 / (r.JPY || 4.65)).toFixed(4);
    const usdToTwd = (1 / (r.USD || 0.031)).toFixed(2);
    $("#rateTicker").textContent = `匯率參考：1 JPY ≈ NT$${jpyToTwd} ｜ 1 USD ≈ NT$${usdToTwd}（${r.source || "參考"}）`;
  }

  // ==================== 即時線上同步 ====================
  async function triggerLiveSync() {
    const btn = $("#syncBtn");
    const label = $("#syncBtnLabel");
    btn.classList.add("syncing");
    label.textContent = "同步中...";

    try {
      if (appState.serverMode) {
        const res = await fetch("/api/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ remoteFeedUrl: appState.userState.remoteFeedUrl || "" }),
        });
        const payload = await res.json();
        if (payload.ok) {
          if (Array.isArray(payload.liveNews) && payload.liveNews.length > 0) {
            appState.data.liveNews = payload.liveNews;
          }
          if (payload.exchangeRates) {
            appState.exchangeRates = { ...DEFAULT_RATES, ...payload.exchangeRates };
          }
          appState.data.meta.lastSyncedAt = payload.syncedAt;

          // 若有合併遠端卡片，重新拉取完整資料
          if (payload.mergedRemoteCards > 0) {
            const refreshed = await fetch("/api/data", { cache: "no-store" });
            if (refreshed.ok) {
              appState.data = await refreshed.json();
            }
          }

          updateStatusStrip();
          renderAll();

          const warnText = payload.warnings?.length ? `（部分警告：${payload.warnings[0]}）` : "";
          showToast(`✅ 即時更新完成！已同步 ${payload.newsCount} 則最新卡訊與即時匯率${warnText}`);
          $("#newsSyncStatus").textContent = `最近同步時間：${payload.syncedAt.replace("T", " ").slice(0, 19)}`;
        } else {
          showToast("⚠️ 同步未成功，請稍後再試。");
        }
      } else {
        // 雲端靜態版（如 GitHub Pages）：直接向公開 API 即時抓取最新匯率 + 重新讀取資料庫
        const [dataRes, fxRes] = await Promise.allSettled([
          fetch("./data/cards.json?t=" + Date.now(), { cache: "no-store" }),
          fetch("https://open.er-api.com/v6/latest/TWD", { cache: "no-store" }),
        ]);

        if (dataRes.status === "fulfilled" && dataRes.value.ok) {
          appState.data = await dataRes.value.json();
        }
        let fxUpdated = false;
        if (fxRes.status === "fulfilled" && fxRes.value.ok) {
          const fxPayload = await fxRes.value.json();
          const rates = fxPayload?.rates || {};
          if (rates.JPY) {
            appState.exchangeRates = {
              JPY: Number(rates.JPY.toFixed(4)),
              KRW: Number((rates.KRW || DEFAULT_RATES.KRW).toFixed(4)),
              USD: Number((rates.USD || DEFAULT_RATES.USD).toFixed(5)),
              EUR: Number((rates.EUR || DEFAULT_RATES.EUR).toFixed(5)),
              THB: Number((rates.THB || DEFAULT_RATES.THB).toFixed(4)),
              source: "ExchangeRate-API 即時匯率",
            };
            fxUpdated = true;
          }
        }
        const nowStr = new Date().toLocaleString("zh-TW", { hour12: false });
        appState.data.meta.lastSyncedAt = nowStr;
        updateStatusStrip();
        renderAll();
        $("#newsSyncStatus").textContent = `最近同步時間：${nowStr}`;
        showToast(fxUpdated ? "✅ 已即時同步最新匯率與信用卡優惠資料！" : "✅ 已重新載入最新信用卡優惠資料！");
      }
    } catch (err) {
      showToast(`⚠️ 即時更新失敗：${err.message}`);
    } finally {
      btn.classList.remove("syncing");
      label.textContent = "即時更新";
    }
  }

  // ==================== 封頂額度計算（含本月記帳） ====================
  function getMonthlyUsedBonus(cardId, ruleId) {
    const mk = currentMonthKey();
    return appState.userState.spendLogs
      .filter((log) => log.monthKey === mk && log.cardId === cardId && log.ruleId === ruleId)
      .reduce((sum, log) => sum + (Number(log.bonusUsed) || 0), 0);
  }

  function getMonthlyUsedSpend(cardId, ruleId) {
    const mk = currentMonthKey();
    return appState.userState.spendLogs
      .filter((log) => log.monthKey === mk && log.cardId === cardId && log.ruleId === ruleId)
      .reduce((sum, log) => sum + (Number(log.amount) || 0), 0);
  }

  // ==================== 核心消費匹配與回饋試算引擎 ====================
  function parseQueryContext(rawQuery) {
    const q = (rawQuery || "").trim().toLowerCase();
    const matchedCategories = new Set();

    if (!q || q === "一般消費" || q === "無腦" || q === "全部") {
      return { raw: rawQuery.trim(), q, matchedCategories, isGeneralOnly: true };
    }

    for (const cat of appState.data.categories || []) {
      if (cat.name.toLowerCase().includes(q) || q.includes(cat.name.toLowerCase())) {
        matchedCategories.add(cat.id);
      }
      for (const kw of cat.keywords || []) {
        const k = kw.toLowerCase();
        if (q.includes(k) || k.includes(q)) {
          matchedCategories.add(cat.id);
          break;
        }
      }
    }

    return { raw: rawQuery.trim(), q, matchedCategories, isGeneralOnly: false };
  }

  function ruleMatchesContext(rule, ctx) {
    if (ctx.isGeneralOnly) {
      // 空白搜尋時，展示每張卡最亮眼的代表或一般消費規則
      return { matched: true, score: rule.categories?.includes("general") ? 1 : 2 };
    }

    const q = ctx.q;
    // 1. 精準商家或支付名稱命中（最高權重）
    for (const m of rule.merchants || []) {
      const ml = m.toLowerCase();
      if (q.includes(ml) || ml.includes(q)) {
        return { matched: true, score: 100 };
      }
    }
    for (const pm of rule.paymentMethods || []) {
      const pml = pm.toLowerCase();
      if (q.includes(pml) || (q.length >= 2 && pml.includes(q))) {
        return { matched: true, score: 90 };
      }
    }
    if (rule.label.toLowerCase().includes(q)) {
      return { matched: true, score: 85 };
    }

    // 2. 類別命中
    for (const catId of rule.categories || []) {
      if (ctx.matchedCategories.has(catId)) {
        return { matched: true, score: 60 };
      }
    }

    // 3. 一般消費兜底規則（排除明確不給回饋的水電繳費/超商實體，除非該卡特別寫明）
    if (rule.categories?.includes("general")) {
      const isSpecialExcluded =
        (ctx.matchedCategories.has("bills") && !rule.categories.includes("bills")) ||
        (q.includes("悠遊卡") && !rule.merchants?.includes("悠遊卡"));
      if (!isSpecialExcluded) {
        return { matched: true, score: 10 };
      }
    }

    return { matched: false, score: 0 };
  }

  function calculateRuleReward(card, rule, amount, netForeign) {
    const spend = Math.max(0, Number(amount) || 0);
    const minSpend = Number(rule.minSpend) || 0;
    const meetsMinSpend = spend >= minSpend;

    const baseRate = Number(rule.baseRate) || 0;
    const bonusRate = Number(rule.bonusRate) || 0;
    const baseReward = spend * (baseRate / 100);

    let bonusRewardRaw = meetsMinSpend ? spend * (bonusRate / 100) : 0;
    let bonusRewardActual = bonusRewardRaw;
    let cap = rule.bonusCap === null || rule.bonusCap === undefined ? null : Number(rule.bonusCap);
    let usedBonus = 0;
    let remainingCap = null;
    let willExceedCap = false;
    let maxOptimalSpend = null;

    if (cap !== null && bonusRate > 0) {
      usedBonus = getMonthlyUsedBonus(card.id, rule.id);
      remainingCap = Math.max(0, cap - usedBonus);
      if (bonusRewardRaw > remainingCap + 0.01) {
        willExceedCap = true;
        bonusRewardActual = remainingCap;
      }
      maxOptimalSpend = Math.floor(remainingCap / (bonusRate / 100));
    }

    const grossReward = baseReward + bonusRewardActual;
    const foreignFeeRate = appState.data?.meta?.foreignFeeRate ?? 1.5;
    const foreignFee = netForeign && rule.isForeign ? spend * (foreignFeeRate / 100) : 0;
    const netReward = grossReward - foreignFee;
    const effectiveRate = spend > 0 ? (netReward / spend) * 100 : 0;

    return {
      card,
      rule,
      spend,
      meetsMinSpend,
      baseReward,
      bonusRewardActual,
      grossReward,
      foreignFee,
      netReward,
      effectiveRate,
      cap,
      usedBonus,
      remainingCap,
      willExceedCap,
      maxOptimalSpend,
    };
  }

  function evaluateAllCards(query, amount, options = {}) {
    const {
      scope = "all",
      noReg = false,
      noHighAsset = false,
      noCap = false,
      netForeign = true,
    } = options;

    const ctx = parseQueryContext(query);
    const results = [];

    for (const card of appState.data.cards || []) {
      const isOwned = appState.userState.ownedCardIds.includes(card.id);
      if (scope === "owned" && !isOwned) continue;

      let bestEval = null;

      for (const rule of card.rules || []) {
        if (noReg && rule.requiresRegistration) continue;
        if (noHighAsset && rule.requiresHighAsset) continue;
        if (noCap && rule.bonusCap !== null && rule.bonusCap !== undefined) continue;

        const match = ruleMatchesContext(rule, ctx);
        if (!match.matched) continue;

        const calc = calculateRuleReward(card, rule, amount, netForeign);
        calc.matchScore = match.score;
        calc.isOwned = isOwned;

        // 同張卡中選「先看精準度（特定通路勝過一般兜底，除非一般反而更高），再看實拿回饋最高」
        if (
          !bestEval ||
          calc.netReward > bestEval.netReward + 0.01 ||
          (Math.abs(calc.netReward - bestEval.netReward) <= 0.01 && calc.matchScore > bestEval.matchScore)
        ) {
          bestEval = calc;
        }
      }

      if (bestEval) {
        results.push(bestEval);
      }
    }

    results.sort((a, b) => {
      if (Math.abs(b.netReward - a.netReward) > 0.05) return b.netReward - a.netReward;
      if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
      return b.rule.rate - a.rule.rate;
    });

    return results;
  }

  // ==================== 真實實體卡面圖片 HTML ====================
  const CONTAIN_FACE_IDS = new Set([
    "mega-esecond",
    "fubon-costco",
    "hsbc-travel-sig",
    "hsbc-travel-light",
    "esun-starlux",
    "cathay-am",
    "taishin-cx",
  ]);

  function cardVisualHtml(card, size = "sm") {
    const shortName = card.name.replace(card.bank, "").trim() || card.name;
    const sizeCls = size === "lg" ? "lg" : size === "md" ? "md" : size === "xs" ? "xs" : size === "xxs" ? "xxs" : "";
    const containCls = CONTAIN_FACE_IDS.has(card.id) ? "contain" : "";

    if (card.cardImage) {
      return `
        <div class="card-face-wrap ${sizeCls}">
          <img
            class="card-face-img ${containCls}"
            src="${escHtml(card.cardImage)}"
            alt="${escHtml(card.name)} 實體卡面"
            loading="lazy"
            onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"
          />
          <div class="card-face-fallback" style="display:none;background:${escHtml(card.gradient || "linear-gradient(135deg,#0070c9,#009a63)")};">
            <span>${escHtml(card.bank)}</span>
            <span>${escHtml(shortName)}</span>
          </div>
        </div>
      `;
    }

    return `
      <div class="card-face-wrap ${sizeCls}">
        <div class="card-face-fallback" style="background:${escHtml(card.gradient || "linear-gradient(135deg,#0070c9,#009a63)")};">
          <span>${escHtml(card.bank)}</span>
          <span>${escHtml(shortName)}</span>
        </div>
      </div>
    `;
  }

  // ==================== 渲染分頁 1：刷卡神算 ====================
  function renderScenarioChips() {
    const wrap = $("#scenarioChips");
    const currentQ = $("#searchQuery").value.trim().toLowerCase();
    wrap.innerHTML = (appState.data.quickScenarios || [])
      .map((sc) => {
        const active = currentQ && currentQ === sc.query.toLowerCase();
        return `<button class="scenario-pill ${active ? "active" : ""}" data-query="${escHtml(sc.query)}">
          <span>${escHtml(sc.icon)}</span> ${escHtml(sc.label)}
        </button>`;
      })
      .join("");

    $$(".scenario-pill", wrap).forEach((btn) => {
      btn.addEventListener("click", () => {
        $("#searchQuery").value = btn.dataset.query;
        $("#clearSearchBtn").classList.remove("hidden");
        renderScenarioChips();
        renderFinderResults();
      });
    });
  }

  function renderFinderResults() {
    const query = $("#searchQuery").value.trim();
    const rawAmountStr = ($("#spendAmount").value || "").trim();
    const parsedAmount = Number(rawAmountStr);
    const hasAmount = rawAmountStr !== "" && Number.isFinite(parsedAmount) && parsedAmount > 0;
    const calcAmount = hasAmount ? parsedAmount : 1000;

    const opts = {
      scope: appState.scope,
      noReg: $("#filterNoReg").checked,
      noHighAsset: $("#filterNoHighAsset").checked,
      noCap: $("#filterNoCap").checked,
      netForeign: $("#filterNetForeign").checked,
    };

    const results = evaluateAllCards(query, calcAmount, opts);
    if (!hasAmount) {
      // 未輸入消費金額時，純依表定/實質回饋率由高到低排序（不因預設金額觸發封頂）
      results.sort((a, b) => {
        const rateA = (Number(a.rule.rate) || 0) - (opts.netForeign && a.rule.isForeign ? 1.5 : 0);
        const rateB = (Number(b.rule.rate) || 0) - (opts.netForeign && b.rule.isForeign ? 1.5 : 0);
        if (Math.abs(rateB - rateA) > 0.01) return rateB - rateA;
        return b.matchScore - a.matchScore;
      });
    }

    const listEl = $("#resultsList");
    listEl.className = appState.finderView === "grid" ? "results-grid" : "results-list";

    $("#resultsHeading").textContent = query
      ? hasAmount
        ? `「${query}」刷 NT$${fmtNum(parsedAmount)} 最佳信用卡排行`
        : `「${query}」最佳信用卡排行`
      : hasAmount
      ? `NT$${fmtNum(parsedAmount)} 熱門神卡精選排行`
      : `熱門神卡精選排行`;

    $("#resultsSubtitle").textContent = hasAmount
      ? `共 ${results.length} 張適用卡片，依實拿回饋由高到低排序${opts.netForeign ? "（海外已扣 1.5% 手續費）" : ""}`
      : `共 ${results.length} 張適用卡片，依回饋率排序｜輸入金額可即時試算實拿回饋與上限`;

    if (results.length === 0) {
      listEl.className = "results-list";
      listEl.innerHTML = `
        <div class="empty-state">
          <h3>找不到符合目前條件的信用卡</h3>
          <p>建議放寬上方的篩選條件檢視所有熱門推薦。</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = results
      .map((item, idx) => {
        const { card, rule } = item;
        const rank = idx + 1;
        const daysLeft = daysUntil(card.validTo);
        const foreignDeduction = opts.netForeign && rule.isForeign ? (appState.data?.meta?.foreignFeeRate ?? 1.5) : 0;
        const displayRate = hasAmount ? item.effectiveRate : Math.max(0, (Number(rule.rate) || 0) - foreignDeduction);

        let capLine = "";
        if (hasAmount && item.cap !== null) {
          const projectedUsed = Math.min(item.cap, item.usedBonus + item.bonusRewardActual);
          const pct = Math.min(100, (projectedUsed / item.cap) * 100);
          const barClass = pct >= 98 ? "danger" : pct >= 75 ? "warn" : "";
          capLine = `
            <div class="cap-inline">
              <div class="cap-inline-track"><div class="progress-fill ${barClass}" style="width:${pct}%"></div></div>
              <span>${rule.capPeriod === "quarterly" ? "季" : "月"}上限 ${fmtNum(item.usedBonus, 0)}+${fmtNum(item.bonusRewardActual, 0)}/${fmtNum(item.cap, 0)}</span>
              <span class="${item.willExceedCap ? "danger-text" : "emerald"}" style="font-weight:700;">
                ${
                  item.willExceedCap
                    ? `⚠️ 超額！剩餘可刷約 NT$${fmtNum(item.maxOptimalSpend)}`
                    : `尚可刷約 NT$${fmtNum(Math.max(0, item.maxOptimalSpend - item.spend))}`
                }
              </span>
              ${item.foreignFee > 0 ? `<span style="color:var(--text-muted)">（已扣海外費 NT$${fmtNum(item.foreignFee, 0)}）</span>` : ""}
            </div>
          `;
        } else if (hasAmount && item.foreignFee > 0) {
          capLine = `<div class="cap-inline"><span>${escHtml(rule.note)}（已扣 1.5% 海外手續費 NT$${fmtNum(item.foreignFee, 0)}）</span></div>`;
        }

        const tags = [];
        if (rule.ntdPerMile) {
          tags.push(`<span class="tag miles">🛫 NT$${rule.ntdPerMile}/哩</span>`);
        }
        if (rule.plan) {
          tags.push(`<span class="tag sky">${escHtml(rule.plan)}</span>`);
        }
        if (item.cap === null) {
          tags.push(`<span class="tag emerald">無上限</span>`);
        } else {
          tags.push(`<span class="tag">上限 ${fmtNum(item.cap)}</span>`);
        }
        if (rule.requiresRegistration) {
          tags.push(`<span class="tag amber">需登錄</span>`);
        }
        if (rule.requiresHighAsset) {
          tags.push(`<span class="tag rose">資產門檻</span>`);
        }
        if (rule.minSpend > 0) {
          tags.push(`<span class="tag ${!hasAmount || item.meetsMinSpend ? "" : "rose"}">低消 $${fmtNum(rule.minSpend)}</span>`);
        }
        tags.push(`<span class="tag ${daysLeft <= 14 ? "rose" : ""}">至 ${escHtml(card.validTo.slice(5))}</span>`);

        if (appState.finderView === "grid") {
          return `
            <article class="result-grid-card ${rank === 1 ? "rank-1" : ""}">
              <div class="result-grid-head">
                ${cardVisualHtml(card, "xs")}
                <div style="min-width:0;flex:1;">
                  <div class="result-title-row">
                    <span class="rank-badge ${rank === 1 ? "crown" : ""}">${rank === 1 ? "👑 最推薦" : `#${rank}`}</span>
                  </div>
                  <div class="card-name" style="font-size:0.88rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(card.name)}</div>
                </div>
              </div>
              <div class="rule-label" style="margin:0;" title="${escHtml(rule.note)}">${escHtml(rule.label)}</div>
              <div class="result-grid-metrics">
                ${
                  hasAmount
                    ? `<strong class="tabular ${item.netReward < 0 ? "danger-text" : "emerald"}" style="font-size:1.1rem;">${
                        rule.ntdPerMile
                          ? `${fmtNum(Math.floor(parsedAmount / rule.ntdPerMile), 0)} 哩`
                          : `${item.netReward >= 0 ? "+" : ""}NT$${fmtNum(item.netReward, 0)}`
                      }</strong>
                       <span class="tabular brand-color" style="font-size:0.76rem;font-weight:700;">${
                         rule.ntdPerMile
                           ? `估 NT$${fmtNum(item.netReward, 0)} (${displayRate.toFixed(1)}%)`
                           : `實質 ${displayRate.toFixed(2)}%`
                       }</span>`
                    : `<strong class="tabular emerald" style="font-size:1.06rem;">${
                        rule.ntdPerMile ? `NT$${rule.ntdPerMile}/哩` : `${displayRate.toFixed(1)}%`
                      }</strong>
                       <span style="font-size:0.72rem;color:var(--text-muted);">${
                         rule.ntdPerMile ? `等效 ${displayRate.toFixed(1)}%` : escHtml(card.rewardType)
                       }</span>`
                }
              </div>
              <div class="tags-row">${tags.slice(0, 4).join("")}</div>
              <div class="result-grid-actions">
                <button class="btn-secondary btn-xs" data-open-detail="${escHtml(card.id)}">詳情</button>
                <a class="btn-cta btn-xs" href="${escHtml(card.applyUrl)}" target="_blank" rel="noopener noreferrer">官網申辦 ↗</a>
              </div>
            </article>
          `;
        }

        return `
          <article class="result-card ${rank === 1 ? "rank-1" : ""}">
            <div class="result-row-main">
              ${cardVisualHtml(card, "sm")}
              <div class="result-info">
                <div class="result-title-row">
                  <span class="rank-badge ${rank === 1 ? "crown" : ""}">${rank === 1 ? "👑 最推薦" : `#${rank}`}</span>
                  <span class="card-name">${escHtml(card.name)}</span>
                </div>
                <div class="rule-label" title="${escHtml(rule.note)}">${escHtml(rule.label)}</div>
                <div class="tags-row">${tags.join("")}</div>
              </div>
              <div class="result-metrics">
                ${
                  hasAmount
                    ? rule.ntdPerMile
                      ? `<div class="reward-amount">${fmtNum(Math.floor(parsedAmount / rule.ntdPerMile), 0)} 哩</div>
                         <div class="effective-rate">估 ${item.netReward >= 0 ? "+" : ""}NT$${fmtNum(item.netReward, 0)} (${displayRate.toFixed(2)}%)</div>
                         <div class="reward-unit">NT$${rule.ntdPerMile}/哩 ｜ 1哩≈$0.5</div>`
                      : `<div class="reward-amount ${item.netReward < 0 ? "negative" : ""}">
                           ${item.netReward >= 0 ? "+" : ""}NT$${fmtNum(item.netReward, 0)}
                         </div>
                         <div class="effective-rate">實質 ${displayRate.toFixed(2)}%</div>
                         <div class="reward-unit">${escHtml(card.rewardType)} (${rule.rate}%)</div>`
                    : rule.ntdPerMile
                    ? `<div class="reward-amount">NT$${rule.ntdPerMile}/哩</div>
                       <div class="effective-rate">等效 ${displayRate.toFixed(1)}%${opts.netForeign && rule.isForeign ? " (扣海外費)" : ""}</div>
                       <div class="reward-unit">${escHtml(card.rewardType)}</div>`
                    : `<div class="reward-amount">${displayRate.toFixed(1)}%</div>
                       <div class="effective-rate">${opts.netForeign && rule.isForeign ? `淨回饋 (表定 ${rule.rate}%)` : `最高回饋率`}</div>
                       <div class="reward-unit">${escHtml(card.rewardType)}</div>`
                }
              </div>
              <div class="result-cta-col">
                <a class="btn-cta btn-xs" href="${escHtml(card.applyUrl)}" target="_blank" rel="noopener noreferrer">官網申辦 ↗</a>
                <button class="btn-secondary btn-xs" data-open-detail="${escHtml(card.id)}">詳情與門檻</button>
              </div>
            </div>
            ${capLine}
          </article>
        `;
      })
      .join("");

    // 綁定卡片動作
    $$("[data-open-detail]", document).forEach((btn) => {
      btn.onclick = () => openCardDetailModal(btn.dataset.openDetail);
    });
  }

  async function recordSpendLog(card, rule, amount, calc, label) {
    // 若尚未持有該卡，順便自動加入我的錢包方便追蹤
    if (!appState.userState.ownedCardIds.includes(card.id)) {
      appState.userState.ownedCardIds.push(card.id);
    }
    appState.userState.spendLogs.unshift({
      id: "log-" + Date.now(),
      date: new Date().toLocaleDateString("zh-TW"),
      monthKey: currentMonthKey(),
      cardId: card.id,
      cardName: card.name,
      ruleId: rule.id,
      ruleLabel: rule.label,
      query: label,
      amount: Number(amount),
      reward: Number(calc.netReward.toFixed(1)),
      bonusUsed: Number(calc.bonusRewardActual.toFixed(1)),
    });
    await persistUserState();
    renderAll();
    showToast(`✅ 已記帳：${card.name} NT$${fmtNum(amount)}（實拿約 NT$${fmtNum(calc.netReward, 0)}），封頂額度已同步扣除！`);
  }

  function renderSidebar() {
    const newsEl = $("#liveNewsList");
    const news = appState.data.liveNews || [];
    newsEl.innerHTML = news
      .map(
        (n) => `
        <a class="news-item" href="${escHtml(n.url)}" target="_blank" rel="noopener noreferrer">
          <div class="news-item-top">
            <span class="tag gold">${escHtml(n.tag || "快訊")}</span>
            <span class="news-meta" style="margin:0;">${escHtml(n.publishedAt || "")}</span>
          </div>
          <div class="news-title">${escHtml(n.title)}</div>
          <div class="news-meta">${escHtml(n.source || "銀行公告")} ↗</div>
        </a>
      `
      )
      .join("");

    // 本月重要提醒（將到期卡片 + 必搶登錄）
    const alertsEl = $("#quickAlertsList");
    const alerts = [];
    const expiringSoon = (appState.data.cards || []).filter((c) => daysUntil(c.validTo) <= 21);
    if (expiringSoon.length > 0) {
      alerts.push({
        title: `有 ${expiringSoon.length} 張熱門卡權益將於 21 天內截止`,
        sub: `包含 ${expiringSoon.slice(0, 3).map((c) => c.name).join("、")}，請留意跨季更新！`,
      });
    }
    const mk = currentMonthKey();
    const doneRegs = appState.userState.registeredIds[mk] || [];
    const pendingHighRegs = (appState.data.registrations || []).filter(
      (r) => r.priority === "high" && !doneRegs.includes(r.id)
    );
    pendingHighRegs.slice(0, 3).forEach((r) => {
      alerts.push({
        title: `尚未登錄：${r.title}`,
        sub: `${r.scheduleType === "monthly" ? `每月 ${r.dayOfMonth} 日 ${r.time}` : `${r.nextDate || "每季"} ${r.time}`} ｜ ${r.reward}`,
      });
    });

    $("#urgentCountBadge").textContent = String(pendingHighRegs.length + (expiringSoon.length > 0 ? 1 : 0));

    alertsEl.innerHTML = alerts.length
      ? alerts
          .map(
            (a) => `
          <div class="alert-mini">
            <strong>${escHtml(a.title)}</strong>
            <span>${escHtml(a.sub)}</span>
          </div>
        `
          )
          .join("")
      : `<div class="side-desc">目前沒有緊急待辦提醒，太棒了！</div>`;
  }

  // ==================== 渲染分頁 2：熱門卡別大全 ====================
  function populateDirectoryFilters() {
    const bankSel = $("#dirBankFilter");
    const prevBank = bankSel.value;
    const banks = [...new Set((appState.data.cards || []).map((c) => c.bank))];
    bankSel.innerHTML =
      `<option value="all">全部銀行（${banks.length} 家）</option>` +
      banks.map((b) => `<option value="${escHtml(b)}">${escHtml(b)}</option>`).join("");
    if (banks.includes(prevBank)) bankSel.value = prevBank;

    const catSel = $("#dirCategoryFilter");
    const prevCat = catSel.value;
    catSel.innerHTML =
      `<option value="all">全部主力用途</option>` +
      (appState.data.categories || [])
        .map((c) => `<option value="${escHtml(c.id)}">${escHtml(c.name)}</option>`)
        .join("");
    if (prevCat) catSel.value = prevCat;
  }

  function renderDirectory() {
    populateDirectoryFilters();
    const bank = $("#dirBankFilter").value;
    const cat = $("#dirCategoryFilter").value;
    const sortBy = $("#dirSortBy").value;

    let cards = [...(appState.data.cards || [])];
    if (bank !== "all") cards = cards.filter((c) => c.bank === bank);
    if (cat !== "all") {
      cards = cards.filter((c) => c.rules.some((r) => (r.categories || []).includes(cat)));
    }

    const getMaxRate = (c) => Math.max(...c.rules.map((r) => Number(r.rate) || 0), 0);
    cards.sort((a, b) => {
      if (sortBy === "expiring") return daysUntil(a.validTo) - daysUntil(b.validTo);
      return getMaxRate(b) - getMaxRate(a);
    });

    const grid = $("#directoryGrid");
    grid.className = appState.dirView === "grid" ? "directory-grid" : "directory-list";

    if (appState.dirView === "list") {
      grid.innerHTML = cards
        .map((card) => {
          const maxRate = getMaxRate(card);
          const days = daysUntil(card.validTo);
          const compared = appState.compareIds.includes(card.id);
          return `
            <article class="dir-row">
              ${cardVisualHtml(card, "xs")}
              <div style="min-width:0;">
                <div class="dir-row-title">${escHtml(card.name)} ${card.isMilesCard ? '<span class="tag miles">🛫 哩程卡</span>' : ""} <span class="tag">${escHtml(card.rewardType)}</span></div>
                <div class="dir-row-sub" title="${escHtml(card.tagline)}">${escHtml(card.tagline)}</div>
              </div>
              <div class="dir-rate-box">
                <strong>${maxRate}%</strong>
                <span>最高回饋</span>
              </div>
              <div class="dir-row-expiry" style="font-size:0.74rem;color:var(--text-secondary);">
                <div>效期 <strong class="tabular">${escHtml(card.validTo)}</strong></div>
                <span class="tag ${days <= 14 ? "rose" : days <= 45 ? "amber" : "emerald"}" style="margin-top:2px;display:inline-block;">
                  ${days > 0 ? `剩 ${days} 天` : "已屆期"}
                </span>
              </div>
              <div class="btn-row">
                <button class="btn-ghost btn-xs ${compared ? "brand-color" : ""}" data-toggle-compare="${escHtml(card.id)}">${compared ? "✓ PK" : "⚖ PK"}</button>
                <button class="btn-secondary btn-xs" data-open-detail="${escHtml(card.id)}">詳情</button>
                <a class="btn-cta btn-xs" href="${escHtml(card.applyUrl)}" target="_blank" rel="noopener noreferrer">申辦 ↗</a>
              </div>
            </article>
          `;
        })
        .join("");
    } else {
      grid.innerHTML = cards
        .map((card) => {
          const maxRate = getMaxRate(card);
          const days = daysUntil(card.validTo);
          const compared = appState.compareIds.includes(card.id);
          return `
            <article class="dir-card">
              <div class="dir-card-top">
                ${cardVisualHtml(card, "xs")}
                <div style="min-width:0;flex:1;">
                  <div class="dir-row-title" style="font-size:0.86rem;">${escHtml(card.name)}</div>
                  <div class="tags-row">
                    ${card.isMilesCard ? '<span class="tag miles">🛫 哩程</span>' : ""}
                    <span class="tag emerald">最高 ${maxRate}%</span>
                    <span class="tag ${days <= 14 ? "rose" : ""}">${days > 0 ? `剩 ${days} 天` : "屆期"}</span>
                  </div>
                </div>
              </div>
              <p class="dir-tagline">${escHtml(card.tagline)}</p>
              <div class="dir-actions">
                <button class="btn-ghost btn-xs ${compared ? "brand-color" : ""}" data-toggle-compare="${escHtml(card.id)}">${compared ? "✓ 已選 PK" : "⚖ PK 比較"}</button>
                <div class="btn-row">
                  <button class="btn-secondary btn-xs" data-open-detail="${escHtml(card.id)}">詳情</button>
                  <a class="btn-cta btn-xs" href="${escHtml(card.applyUrl)}" target="_blank" rel="noopener noreferrer">申辦 ↗</a>
                </div>
              </div>
            </article>
          `;
        })
        .join("");
    }

    $$("[data-toggle-compare]", grid).forEach((btn) => {
      btn.onclick = () => toggleCompareCard(btn.dataset.toggleCompare);
    });
    $$("[data-open-detail]", grid).forEach((btn) => {
      btn.onclick = () => openCardDetailModal(btn.dataset.openDetail);
    });
  }

  // ==================== 渲染分頁 3：我的錢包 & 封頂追蹤 ====================
  async function toggleOwnedCard(cardId) {
    const list = appState.userState.ownedCardIds;
    const idx = list.indexOf(cardId);
    if (idx >= 0) {
      list.splice(idx, 1);
      showToast("已從「我的錢包」移除卡片");
    } else {
      list.push(cardId);
      showToast("✅ 已加入「我的錢包」");
    }
    await persistUserState();
    renderAll();
  }

  function renderWallet() {
    const ownedCards = (appState.data.cards || []).filter((c) =>
      appState.userState.ownedCardIds.includes(c.id)
    );
    const mk = currentMonthKey();
    const monthLogs = appState.userState.spendLogs.filter((l) => l.monthKey === mk);
    const totalSpend = monthLogs.reduce((s, l) => s + (Number(l.amount) || 0), 0);
    const totalReward = monthLogs.reduce((s, l) => s + (Number(l.reward) || 0), 0);
    const avgRate = totalSpend > 0 ? (totalReward / totalSpend) * 100 : 0;

    let cappedWarnCount = 0;
    ownedCards.forEach((card) => {
      card.rules.forEach((rule) => {
        if (rule.bonusCap) {
          const used = getMonthlyUsedBonus(card.id, rule.id);
          if (used / rule.bonusCap >= 0.8) cappedWarnCount++;
        }
      });
    });

    $("#walletCountBadge").textContent = String(ownedCards.length);
    $("#statOwnedCards").textContent = String(ownedCards.length);
    $("#statTotalCards").textContent = String((appState.data.cards || []).length);

    $("#walletKpiCount").textContent = `${ownedCards.length} 張`;
    $("#walletKpiSpend").textContent = `NT$ ${fmtNum(totalSpend, 0)}`;
    $("#walletKpiReward").textContent = `NT$ ${fmtNum(totalReward, 0)}`;
    $("#walletKpiAvgRate").textContent = `平均實質回饋率 ${avgRate.toFixed(2)}%`;
    $("#walletKpiCapped").textContent = `${cappedWarnCount} 項`;

    // 已持有卡片儀表板
    const ownedEl = $("#walletOwnedSection");
    if (ownedCards.length === 0) {
      ownedEl.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">
        <h3>尚未選擇持有卡片</h3>
        <p>請點擊下方卡片或按「一鍵套用熱門 4 卡組合」建立你的專屬錢包。</p>
      </div>`;
    } else {
      ownedEl.innerHTML = ownedCards
        .map((card) => {
          const cappedRules = card.rules.filter((r) => r.bonusCap !== null && r.bonusCap !== undefined);
          const planSelector = card.switchable
            ? `
              <div class="input-group">
                <label>目前切換權益方案（影響提醒標示）</label>
                <select class="select-input full" data-plan-select="${escHtml(card.id)}">
                  ${(card.plans || [])
                    .map(
                      (p) =>
                        `<option value="${escHtml(p)}" ${
                          appState.userState.activePlans[card.id] === p ? "selected" : ""
                        }>${escHtml(p)}</option>`
                    )
                    .join("")}
                </select>
              </div>
            `
            : "";

          const capBars = cappedRules.length
            ? cappedRules
                .map((r) => {
                  const used = getMonthlyUsedBonus(card.id, r.id);
                  const spent = getMonthlyUsedSpend(card.id, r.id);
                  const pct = Math.min(100, (used / r.bonusCap) * 100);
                  const cls = pct >= 98 ? "danger" : pct >= 75 ? "warn" : "";
                  const remBonus = Math.max(0, r.bonusCap - used);
                  const remSpend = r.bonusRate > 0 ? Math.floor(remBonus / (r.bonusRate / 100)) : 0;
                  return `
                    <div class="cap-bar-wrap">
                      <div class="cap-bar-meta">
                        <strong>${escHtml(r.label)}</strong>
                        <span class="tabular">${fmtNum(used, 0)} / ${fmtNum(r.bonusCap, 0)}</span>
                      </div>
                      <div class="progress-track"><div class="progress-fill ${cls}" style="width:${pct}%"></div></div>
                      <div class="cap-bar-meta" style="margin-top:4px;margin-bottom:0;">
                        <span>本月已刷 NT$${fmtNum(spent, 0)}</span>
                        <span>${remBonus <= 0 ? "🔴 已封頂" : `還可刷約 NT$${fmtNum(remSpend, 0)}`}</span>
                      </div>
                    </div>
                  `;
                })
                .join("")
            : `<div class="side-desc" style="margin:0;">✨ 本卡主力權益無回饋上限，可安心刷！</div>`;

          return `
            <div class="wallet-card-box">
              <div style="display:flex;gap:14px;align-items:center;">
                ${cardVisualHtml(card, "sm")}
                <div style="flex:1;min-width:0;">
                  <h3>${escHtml(card.name)}</h3>
                  <div class="section-sub">${escHtml(card.rewardType)} ｜ 效期至 ${escHtml(card.validTo)}</div>
                </div>
                <button class="btn-ghost btn-xs" data-toggle-owned="${escHtml(card.id)}">移除</button>
              </div>
              ${planSelector}
              ${capBars}
            </div>
          `;
        })
        .join("");

      $$("[data-plan-select]", ownedEl).forEach((sel) => {
        sel.onchange = async () => {
          appState.userState.activePlans[sel.dataset.planSelect] = sel.value;
          await persistUserState();
          renderFinderResults();
          showToast(`已切換方案為「${sel.value}」`);
        };
      });
      $$("[data-toggle-owned]", ownedEl).forEach((btn) => {
        btn.onclick = () => toggleOwnedCard(btn.dataset.toggleOwned);
      });
    }

    // 快速選擇卡片網格
    const pickerEl = $("#walletPickerGrid");
    pickerEl.innerHTML = (appState.data.cards || [])
      .map((c) => {
        const owned = appState.userState.ownedCardIds.includes(c.id);
        return `
          <div class="picker-pill ${owned ? "owned" : ""}" data-pick-card="${escHtml(c.id)}" role="button" tabindex="0">
            <div>
              <strong>${escHtml(c.name)}</strong>
              <small>${escHtml(c.bank)} ｜ ${escHtml(c.rewardType)}</small>
            </div>
            <span style="font-weight:800;color:${owned ? "var(--gold)" : "var(--text-muted)"};">${owned ? "✓" : "＋"}</span>
          </div>
        `;
      })
      .join("");
    $$("[data-pick-card]", pickerEl).forEach((el) => {
      el.onclick = () => toggleOwnedCard(el.dataset.pickCard);
    });

    // 記帳明細表
    const logsEl = $("#spendLogsContainer");
    if (monthLogs.length === 0) {
      logsEl.innerHTML = `<div class="empty-state" style="border:0;">本月尚無記帳紀錄。可在「刷卡神算」點擊任一張卡的「＋ 這筆刷這張」開始追蹤封頂額度！</div>`;
    } else {
      logsEl.innerHTML = `
        <table class="logs-table">
          <thead>
            <tr>
              <th>日期</th>
              <th>刷卡項目</th>
              <th>使用卡片</th>
              <th>刷卡金額</th>
              <th>實拿回饋</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            ${monthLogs
              .map(
                (log) => `
              <tr>
                <td class="tabular">${escHtml(log.date)}</td>
                <td>${escHtml(log.query)}</td>
                <td><strong>${escHtml(log.cardName)}</strong><br/><small style="color:var(--text-muted)">${escHtml(log.ruleLabel)}</small></td>
                <td class="tabular">NT$${fmtNum(log.amount, 0)}</td>
                <td class="tabular emerald">+NT$${fmtNum(log.reward, 0)}</td>
                <td><button class="btn-ghost btn-xs danger-text" data-del-log="${escHtml(log.id)}">刪除</button></td>
              </tr>
            `
              )
              .join("")}
          </tbody>
        </table>
      `;
      $$("[data-del-log]", logsEl).forEach((btn) => {
        btn.onclick = async () => {
          appState.userState.spendLogs = appState.userState.spendLogs.filter(
            (l) => l.id !== btn.dataset.delLog
          );
          await persistUserState();
          renderAll();
          showToast("已刪除該筆記帳紀錄");
        };
      });
    }
  }

  // ==================== 渲染分頁 4：登錄與期限日曆 ====================
  function downloadRegistrationIcs(reg) {
    const now = new Date();
    let targetDate;
    if (reg.scheduleType === "monthly" && reg.dayOfMonth) {
      targetDate = new Date(now.getFullYear(), now.getMonth(), reg.dayOfMonth);
      if (targetDate < now) {
        targetDate = new Date(now.getFullYear(), now.getMonth() + 1, reg.dayOfMonth);
      }
    } else if (reg.nextDate) {
      targetDate = new Date(reg.nextDate + "T00:00:00");
    } else {
      targetDate = new Date(now.getTime() + 86400000);
    }

    const [hh, mm] = (reg.time || "09:00").includes(":")
      ? reg.time.split(":").map(Number)
      : [9, 0];
    const y = targetDate.getFullYear();
    const m = String(targetDate.getMonth() + 1).padStart(2, "0");
    const d = String(targetDate.getDate()).padStart(2, "0");
    const dtStart = `${y}${m}${d}T${String(hh).padStart(2, "0")}${String(mm).padStart(2, "0")}00`;
    const dtEnd = `${y}${m}${d}T${String(hh).padStart(2, "0")}${String(Math.min(59, mm + 15)).padStart(2, "0")}00`;

    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//CardPulse//TW Credit Card Reminder//ZH",
      "BEGIN:VEVENT",
      `UID:${reg.id}-${dtStart}@cardpulse.local`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      `SUMMARY:【搶登提醒】${reg.title}`,
      `DESCRIPTION:${reg.bank}｜${reg.reward}｜${reg.quota}｜登錄網址：${reg.url}`,
      `URL:${reg.url}`,
      "BEGIN:VALARM",
      "TRIGGER:-PT10M",
      "ACTION:DISPLAY",
      `DESCRIPTION:10 分鐘後開放登錄：${reg.title}`,
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${reg.id}-reminder.ics`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast("📅 已匯出 .ics 行事曆檔（含前 10 分鐘鬧鐘提醒）！");
  }

  function renderCalendar() {
    const mk = currentMonthKey();
    const doneList = appState.userState.registeredIds[mk] || [];
    const regEl = $("#registrationList");

    regEl.innerHTML = (appState.data.registrations || [])
      .map((reg) => {
        const isDone = doneList.includes(reg.id);
        const schedText =
          reg.scheduleType === "monthly"
            ? `每月 ${reg.dayOfMonth} 日 ${reg.time} 開放`
            : reg.scheduleType === "quarterly"
            ? `每季開放（下次 ${reg.nextDate} ${reg.time}）`
            : `每日提醒（${reg.time}）`;
        return `
          <div class="reg-card ${isDone ? "done" : ""}">
            <div class="reg-top">
              <div>
                <div class="tags-row" style="margin-bottom:6px;">
                  <span class="tag ${reg.priority === "high" ? "rose" : reg.priority === "medium" ? "amber" : "sky"}">
                    ${reg.priority === "high" ? "🔥 必搶高優" : reg.priority === "medium" ? "⚡ 建議登錄" : "日常確認"}
                  </span>
                  <span class="tag">${escHtml(schedText)}</span>
                  ${isDone ? '<span class="tag emerald">✓ 本月已登錄</span>' : ""}
                </div>
                <h3>${escHtml(reg.title)}</h3>
              </div>
              <label class="toggle-chip" style="flex-shrink:0;">
                <input type="checkbox" data-toggle-reg="${escHtml(reg.id)}" ${isDone ? "checked" : ""} />
                <span>已完成</span>
              </label>
            </div>
            <div class="reg-meta">
              <span>🏦 ${escHtml(reg.bank)}</span>
              <span>🎁 回饋內容：<strong>${escHtml(reg.reward)}</strong></span>
              <span>📌 名額提醒：${escHtml(reg.quota)}</span>
            </div>
            <div class="btn-row">
              <a class="btn-primary btn-xs" href="${escHtml(reg.url)}" target="_blank" rel="noopener noreferrer">前往銀行登錄頁 ↗</a>
              <button class="btn-secondary btn-xs" data-export-ics="${escHtml(reg.id)}">📅 匯出行事曆提醒 (.ics)</button>
            </div>
          </div>
        `;
      })
      .join("");

    $$("[data-toggle-reg]", regEl).forEach((chk) => {
      chk.onchange = async () => {
        const list = appState.userState.registeredIds[mk] || [];
        const id = chk.dataset.toggleReg;
        if (chk.checked && !list.includes(id)) list.push(id);
        if (!chk.checked) {
          const i = list.indexOf(id);
          if (i >= 0) list.splice(i, 1);
        }
        appState.userState.registeredIds[mk] = list;
        await persistUserState();
        renderCalendar();
        renderSidebar();
      };
    });

    $$("[data-export-ics]", regEl).forEach((btn) => {
      btn.onclick = () => {
        const reg = (appState.data.registrations || []).find((r) => r.id === btn.dataset.exportIcs);
        if (reg) downloadRegistrationIcs(reg);
      };
    });

    // 優惠有效日期倒數清單
    const expiryEl = $("#expiryList");
    const sortedCards = [...(appState.data.cards || [])].sort(
      (a, b) => daysUntil(a.validTo) - daysUntil(b.validTo)
    );
    expiryEl.innerHTML = sortedCards
      .map((card) => {
        const d = daysUntil(card.validTo);
        const cls = d <= 14 ? "urgent" : d <= 45 ? "soon" : "";
        return `
          <div class="expiry-card">
            <div class="expiry-row">
              <div>
                <strong>${escHtml(card.name)}</strong>
                <div class="section-sub">檔期：${escHtml(card.validFrom || "2026-07-01")} ~ ${escHtml(card.validTo)}</div>
              </div>
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="days-badge ${cls}">${d > 0 ? `剩 ${d} 天` : d === 0 ? "今日截止" : "已逾期"}</span>
                <a class="btn-ghost btn-xs" href="${escHtml(card.officialUrl)}" target="_blank" rel="noopener noreferrer">查官網 ↗</a>
              </div>
            </div>
          </div>
        `;
      })
      .join("");
  }

  // ==================== 渲染分頁 5：實用工具箱 ====================
  function renderForeignCalculator() {
    const cur = $("#fxCurrency").value;
    const fxAmt = Math.max(1, Number($("#fxAmount").value) || 10000);
    const ratePerTwd = Number(appState.exchangeRates[cur]) || DEFAULT_RATES[cur] || 1;
    const twdAmount = fxAmt / ratePerTwd;
    const fee15 = twdAmount * 0.015;

    const queryMap = { JPY: "日本旅遊", KRW: "韓國", USD: "美國", EUR: "歐洲", THB: "泰國" };
    const evals = evaluateAllCards(queryMap[cur] || "海外", twdAmount, {
      scope: "all",
      netForeign: true,
    }).slice(0, 5);

    $("#fxSummary").innerHTML = `
      <div>換算台幣約：<strong class="tabular gold">NT$ ${fmtNum(twdAmount, 0)}</strong></div>
      <div>1.5% 海外交易手續費：<strong class="tabular danger-text">-NT$ ${fmtNum(fee15, 0)}</strong></div>
    `;

    $("#fxResults").innerHTML = evals
      .map(
        (ev, idx) => `
        <div class="fx-row">
          <div class="fx-row-left">
            ${cardVisualHtml(ev.card, "xxs")}
            <div class="fx-row-text">
              <strong>${idx === 0 ? "👑 " : `#${idx + 1} `}${escHtml(ev.card.name)}</strong>
              <div class="fx-row-sub" title="${escHtml(ev.rule.label)}">${escHtml(ev.rule.label)}</div>
            </div>
          </div>
          <div style="text-align:right;flex-shrink:0;">
            <div class="tabular ${ev.netReward >= 0 ? "emerald" : "danger-text"}" style="font-weight:800;">
              淨賺 ${ev.netReward >= 0 ? "+" : ""}NT$${fmtNum(ev.netReward, 0)}
            </div>
            <div class="tabular" style="font-size:0.74rem;color:var(--brand);">淨回饋 ${ev.effectiveRate.toFixed(2)}%</div>
          </div>
        </div>
      `
      )
      .join("");
  }

  function renderSplitCalculator() {
    const query = $("#splitQuery").value;
    const total = Math.max(1000, Number($("#splitAmount").value) || 50000);
    const evals = evaluateAllCards(query, total, { scope: "all", netForeign: true });
    const container = $("#splitResult");

    if (evals.length < 2) {
      container.innerHTML = `<div class="section-sub">目前資料不足以進行雙卡拆刷分析。</div>`;
      return;
    }

    const singleBest = evals[0];
    // 尋找最佳兩卡拆刷組合：讓一張有上限的高回饋卡刷滿最佳上限，剩餘改刷另一張卡
    let bestCombo = null;
    for (let i = 0; i < Math.min(evals.length, 6); i++) {
      const first = evals[i];
      if (first.cap === null || !first.maxOptimalSpend || first.maxOptimalSpend >= total) continue;
      const split1 = Math.max(0, Math.min(total, first.maxOptimalSpend));
      const split2 = total - split1;
      if (split1 <= 0 || split2 <= 0) continue;

      const r1 = calculateRuleReward(first.card, first.rule, split1, true);
      for (let j = 0; j < Math.min(evals.length, 6); j++) {
        if (i === j) continue;
        const second = evals[j];
        const r2 = calculateRuleReward(second.card, second.rule, split2, true);
        const comboNet = r1.netReward + r2.netReward;
        if (!bestCombo || comboNet > bestCombo.comboNet) {
          bestCombo = { first, second, split1, split2, r1, r2, comboNet };
        }
      }
    }

    if (bestCombo && bestCombo.comboNet > singleBest.netReward + 5) {
      const gain = bestCombo.comboNet - singleBest.netReward;
      container.innerHTML = `
        <div class="tags-row" style="margin-bottom:10px;">
          <span class="tag emerald">💡 建議拆成 2 張卡刷！多賺 NT$${fmtNum(gain, 0)}</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;font-size:0.86rem;">
          <div>
            <strong>第 1 筆：${escHtml(bestCombo.first.card.name)}</strong> 刷
            <span class="tabular gold">NT$${fmtNum(bestCombo.split1, 0)}</span>
            → 實拿 <span class="tabular emerald">+NT$${fmtNum(bestCombo.r1.netReward, 0)}</span>（剛好刷滿上限！）
          </div>
          <div>
            <strong>第 2 筆：${escHtml(bestCombo.second.card.name)}</strong> 刷剩餘
            <span class="tabular gold">NT$${fmtNum(bestCombo.split2, 0)}</span>
            → 實拿 <span class="tabular emerald">+NT$${fmtNum(bestCombo.r2.netReward, 0)}</span>
          </div>
          <hr class="divider" />
          <div style="display:flex;justify-content:space-between;flex-wrap:wrap;">
            <span>拆刷合計回饋：<strong class="tabular emerald">+NT$${fmtNum(bestCombo.comboNet, 0)}</strong>（${((bestCombo.comboNet / total) * 100).toFixed(2)}%）</span>
            <span style="color:var(--text-muted);">單刷最優（${escHtml(singleBest.card.name)}）：NT$${fmtNum(singleBest.netReward, 0)}</span>
          </div>
        </div>
      `;
    } else {
      container.innerHTML = `
        <div class="tags-row" style="margin-bottom:8px;">
          <span class="tag gold">✨ 免拆單！直接一卡刷到底最賺</span>
        </div>
        <div style="font-size:0.88rem;">
          本情境刷 <strong>NT$${fmtNum(total, 0)}</strong> 直接刷
          <strong class="gold">${escHtml(singleBest.card.name)}</strong>（${escHtml(singleBest.rule.label)}）
          實拿 <strong class="tabular emerald">+NT$${fmtNum(singleBest.netReward, 0)}</strong>（${singleBest.effectiveRate.toFixed(2)}%）即為最優解！
        </div>
      `;
    }
  }

  // ==================== Modal：卡片詳情 / PK 比較 / 新增自訂卡片 ====================
  function openCardDetailModal(cardId) {
    const card = (appState.data.cards || []).find((c) => c.id === cardId);
    if (!card) return;

    $("#detailModalTitle").textContent = `${card.name} — 完整權益與門檻`;
    $("#cardDetailBody").innerHTML = `
      <div style="display:grid;grid-template-columns:250px 1fr;gap:20px;align-items:start;">
        <div>
          ${cardVisualHtml(card, "lg")}
          <div style="margin-top:12px;display:flex;flex-direction:column;gap:8px;">
            <a class="btn-cta" href="${escHtml(card.applyUrl)}" target="_blank" rel="noopener noreferrer">立即前往官方申辦 ↗</a>
            <a class="btn-secondary btn-sm" href="${escHtml(card.officialUrl)}" target="_blank" rel="noopener noreferrer">查看銀行權益官網 ↗</a>
            ${card.registerUrl ? `<a class="btn-ghost btn-sm" href="${escHtml(card.registerUrl)}" target="_blank" rel="noopener noreferrer">前往活動登錄專區 ↗</a>` : ""}
          </div>
        </div>
        <div>
          <p style="margin:0 0 12px;font-size:0.95rem;font-weight:600;">${escHtml(card.tagline)}</p>
          <div class="dir-meta-grid" style="margin-bottom:14px;">
            <div><span>回饋型態</span><strong>${escHtml(card.rewardType)}</strong></div>
            <div><span>活動效期</span><strong class="tabular">${escHtml(card.validFrom || "")} ~ ${escHtml(card.validTo)}</strong></div>
            <div><span>年費標準</span><strong>${escHtml(card.annualFee || "依官網公告")}</strong></div>
            <div><span>免年費門檻</span><strong>${escHtml(card.feeWaiver || "依官網公告")}</strong></div>
          </div>
          ${
            card.newUserBonus
              ? `<div class="cap-bar-wrap" style="border-color:var(--gold-border);margin-bottom:12px;">
                  <strong class="gold">🎁 新戶首刷禮</strong>
                  <div style="font-size:0.84rem;margin-top:4px;">${escHtml(card.newUserBonus)}</div>
                 </div>`
              : ""
          }
          ${
            card.requirements?.length
              ? `<div style="margin-bottom:12px;">
                  <strong style="font-size:0.84rem;">📋 任務與門檻條件</strong>
                  <ul style="margin:6px 0 0;padding-left:18px;font-size:0.83rem;color:var(--text-secondary);">
                    ${card.requirements.map((r) => `<li>${escHtml(r)}</li>`).join("")}
                  </ul>
                 </div>`
              : ""
          }
          <strong style="font-size:0.86rem;">💎 回饋規則明細（共 ${card.rules.length} 項）</strong>
          <div class="detail-rules-list">
            ${card.rules
              .map(
                (r) => `
              <div class="detail-rule-box">
                <div style="display:flex;justify-content:space-between;gap:10px;">
                  <strong>${escHtml(r.label)}</strong>
                  <span class="tabular emerald" style="font-weight:800;">${r.rate}%</span>
                </div>
                <div style="font-size:0.78rem;color:var(--text-secondary);margin-top:4px;">${escHtml(r.note)}</div>
                <div class="tags-row" style="margin-top:6px;">
                  <span class="tag">${r.bonusCap ? `加碼上限 NT$${fmtNum(r.bonusCap)}/${r.capPeriod === "quarterly" ? "季" : "月"}` : "無上限"}</span>
                  ${r.requiresRegistration ? '<span class="tag amber">需登錄</span>' : ""}
                  ${r.minSpend ? `<span class="tag">低消 NT$${fmtNum(r.minSpend)}</span>` : ""}
                </div>
              </div>
            `
              )
              .join("")}
          </div>
          ${
            card.pitfalls?.length
              ? `<div class="pitfall-box">
                  <strong class="danger-text">⚠️ PTT 卡友實測注意事項／地雷提醒</strong>
                  <ul>${card.pitfalls.map((p) => `<li>${escHtml(p)}</li>`).join("")}</ul>
                 </div>`
              : ""
          }
        </div>
      </div>
    `;

    $("#cardDetailModal").classList.remove("hidden");
  }

  function toggleCompareCard(cardId) {
    const idx = appState.compareIds.indexOf(cardId);
    if (idx >= 0) {
      appState.compareIds.splice(idx, 1);
    } else {
      if (appState.compareIds.length >= 3) {
        showToast("⚠️ 一次最多可並排比較 3 張信用卡");
        return;
      }
      appState.compareIds.push(cardId);
    }
    renderCompareDock();
    renderDirectory();
  }

  function renderCompareDock() {
    const dock = $("#compareDock");
    if (appState.compareIds.length === 0) {
      dock.classList.add("hidden");
      return;
    }
    dock.classList.remove("hidden");
    const itemsEl = $("#compareDockItems");
    itemsEl.innerHTML = appState.compareIds
      .map((id) => {
        const c = (appState.data.cards || []).find((x) => x.id === id);
        if (!c) return "";
        return `<span class="compare-chip">${escHtml(c.name)} <button data-rm-cmp="${escHtml(id)}">✕</button></span>`;
      })
      .join("");
    $$("[data-rm-cmp]", itemsEl).forEach((b) => {
      b.onclick = () => toggleCompareCard(b.dataset.rmCmp);
    });
  }

  function openCompareModal() {
    const cards = appState.compareIds
      .map((id) => appState.data.cards.find((c) => c.id === id))
      .filter(Boolean);
    if (cards.length < 2) {
      showToast("請至少勾選 2 張卡片進行並排比較！");
      return;
    }

    const maxRate = (c) => Math.max(...c.rules.map((r) => Number(r.rate) || 0), 0);
    const rows = [
      { label: "卡片外觀", render: (c) => cardVisualHtml(c, "sm") },
      { label: "發卡銀行 / 組織", render: (c) => `${escHtml(c.bank)}<br/><small>${escHtml(c.network)}</small>` },
      { label: "最高回饋率", render: (c) => `<strong class="tabular emerald" style="font-size:1.15rem;">${maxRate(c)}%</strong>` },
      { label: "回饋型態", render: (c) => escHtml(c.rewardType) },
      { label: "是否需切換權益", render: (c) => (c.switchable ? `是（${(c.plans || []).join(" / ")}）` : "免切換") },
      { label: "權益有效期限", render: (c) => `<span class="tabular">${escHtml(c.validTo)}</span>` },
      { label: "免年費門檻", render: (c) => escHtml(c.feeWaiver || "-") },
      { label: "核心優勢", render: (c) => escHtml(c.tagline) },
      {
        label: "主力規則",
        render: (c) =>
          c.rules
            .slice(0, 3)
            .map((r) => `• ${escHtml(r.label)} (<strong>${r.rate}%</strong>)`)
            .join("<br/>"),
      },
      {
        label: "官方申辦",
        render: (c) =>
          `<a class="btn-primary btn-xs" href="${escHtml(c.applyUrl)}" target="_blank" rel="noopener noreferrer">前往申辦 ↗</a>`,
      },
    ];

    $("#compareModalBody").innerHTML = `
      <table class="compare-table">
        <thead>
          <tr>
            <th>比較項目</th>
            ${cards.map((c) => `<th style="width:auto;color:var(--text);font-size:0.95rem;">${escHtml(c.name)}</th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (row) => `
            <tr>
              <th>${row.label}</th>
              ${cards.map((c) => `<td>${row.render(c)}</td>`).join("")}
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    `;
    $("#compareModal").classList.remove("hidden");
  }

  async function handleSaveCustomCard(e) {
    e.preventDefault();
    const name = $("#fCardName").value.trim();
    const bank = $("#fCardBank").value.trim();
    const network = $("#fCardNetwork").value;
    const rewardType = $("#fRewardType").value.trim() || "現金回饋";
    const tagline = $("#fTagline").value.trim();
    const validTo = $("#fValidTo").value || "2027-06-30";
    const applyUrl = $("#fApplyUrl").value.trim();
    const ruleLabel = $("#fRuleLabel").value.trim();
    const ruleCategory = $("#fRuleCategory").value;
    const merchants = $("#fRuleMerchants")
      .value.split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const rate = Number($("#fRuleRate").value) || 0;
    const baseRate = Math.min(rate, Number($("#fRuleBaseRate").value) || 0);
    const bonusRate = Math.max(0, Number((rate - baseRate).toFixed(2)));
    const capRaw = $("#fRuleCap").value.trim();
    const bonusCap = capRaw === "" ? null : Number(capRaw);
    const minSpend = Number($("#fMinSpend").value) || 0;
    const feeWaiver = $("#fFeeWaiver").value.trim() || "電子帳單免年費";
    const requiresRegistration = $("#fRequiresReg").checked;
    const isForeign = $("#fIsForeign").checked;

    const newCard = {
      id: "custom-" + Date.now(),
      name,
      bank,
      network,
      gradient: "linear-gradient(135deg, #1e293b 0%, #4f46e5 55%, #0ea5e9 100%)",
      accentColor: "#38bdf8",
      tagline,
      rewardType,
      pointValue: 1.0,
      annualFee: "依銀行官網公告",
      feeWaiver,
      validFrom: new Date().toISOString().slice(0, 10),
      validTo,
      applyUrl,
      officialUrl: applyUrl,
      registerUrl: applyUrl,
      newUserBonus: "自訂卡片優惠",
      requirements: [],
      switchable: false,
      plans: [],
      pitfalls: [],
      rules: [
        {
          id: "custom-rule-" + Date.now(),
          label: ruleLabel,
          plan: null,
          categories: [ruleCategory],
          merchants,
          paymentMethods: ["實體卡", "Apple Pay"],
          rate,
          baseRate,
          bonusRate,
          bonusCap,
          capPeriod: "monthly",
          minSpend,
          requiresRegistration,
          requiresHighAsset: false,
          isForeign,
          note: `自訂規則：總回饋 ${rate}%（基礎 ${baseRate}% + 加碼 ${bonusRate}%${bonusCap ? `，上限 NT$${bonusCap}` : "，無上限"}）。`,
        },
        {
          id: "custom-gen-" + Date.now(),
          label: "一般消費基礎回饋",
          plan: null,
          categories: ["general"],
          merchants: [],
          paymentMethods: ["實體卡"],
          rate: baseRate || 1.0,
          baseRate: baseRate || 1.0,
          bonusRate: 0,
          bonusCap: null,
          capPeriod: "monthly",
          minSpend: 0,
          requiresRegistration: false,
          requiresHighAsset: false,
          isForeign: false,
          note: "一般消費無上限。",
        },
      ],
    };

    appState.data.cards.unshift(newCard);
    await persistCards();

    $("#addCardModal").classList.add("hidden");
    $("#addCardForm").reset();
    renderAll();
    showToast(`✅ 已新增「${name}」！`);
  }

  // ==================== 全部畫面統一渲染 ====================
  function renderAll() {
    renderScenarioChips();
    renderFinderResults();
    renderSidebar();
    renderDirectory();
    renderCalendar();
    renderForeignCalculator();
    renderSplitCalculator();
    renderCompareDock();
  }

  // ==================== 主題（跟隨系統配置＋隨時手動切換）與事件綁定 ====================
  function getSystemTheme() {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function applyTheme(theme, persist = false) {
    const normalized = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", normalized);
    const btn = $("#themeToggleBtn");
    const icon = $("#themeIcon");
    if (icon) icon.textContent = normalized === "dark" ? "☀" : "☾";
    if (btn) {
      btn.title = normalized === "dark" ? "目前深色模式，點擊切換純白模式" : "目前純白模式，點擊切換深色模式";
      btn.setAttribute("aria-label", btn.title);
    }
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEYS.THEME, normalized);
      } catch (_) {}
    }
  }

  function initTheme() {
    let saved = null;
    try {
      saved = localStorage.getItem(STORAGE_KEYS.THEME);
    } catch (_) {}

    if (saved === "light" || saved === "dark") {
      applyTheme(saved, false);
    } else {
      applyTheme(getSystemTheme(), false);
    }

    // 若使用者未手動固定主題，跟隨系統日夜切換
    if (window.matchMedia) {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      const onSystemChange = (e) => {
        try {
          const manual = localStorage.getItem(STORAGE_KEYS.THEME);
          if (manual !== "light" && manual !== "dark") {
            applyTheme(e.matches ? "dark" : "light", false);
          }
        } catch (_) {}
      };
      if (mq.addEventListener) mq.addEventListener("change", onSystemChange);
      else if (mq.addListener) mq.addListener(onSystemChange);
    }
  }

  function switchTab(tabName) {
    appState.activeTab = tabName;
    $$(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
    $$(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tabName}`));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function bindEvents() {
    // 導覽分頁
    $$(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    $("#brandHome").addEventListener("click", () => switchTab("finder"));

    // 主題切換（明確反轉當前實際主題並儲存）
    $("#themeToggleBtn").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || getSystemTheme();
      const next = cur === "dark" ? "light" : "dark";
      applyTheme(next, true);
      showToast(next === "dark" ? "🌙 已切換為深色模式" : "☀️ 已切換為純白模式");
    });

    // 即時更新按鈕
    $("#syncBtn").addEventListener("click", triggerLiveSync);
    $("#sideSyncBtn").addEventListener("click", triggerLiveSync);

    // 搜尋輸入 & 金額
    const searchInput = $("#searchQuery");
    searchInput.addEventListener("input", () => {
      $("#clearSearchBtn").classList.toggle("hidden", !searchInput.value.trim());
      renderScenarioChips();
      renderFinderResults();
    });
    $("#clearSearchBtn").addEventListener("click", () => {
      searchInput.value = "";
      $("#clearSearchBtn").classList.add("hidden");
      renderScenarioChips();
      renderFinderResults();
      searchInput.focus();
    });

    $("#spendAmount").addEventListener("input", () => {
      const val = Number($("#spendAmount").value);
      $$(".amt-preset").forEach((b) => b.classList.toggle("active", Number(b.dataset.amount) === val));
      renderFinderResults();
    });

    $$(".amt-preset").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("#spendAmount").value = btn.dataset.amount;
        $$(".amt-preset").forEach((b) => b.classList.toggle("active", b === btn));
        renderFinderResults();
      });
    });

    // 範圍 & 篩選開關
    $$(".seg-btn[data-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        appState.scope = btn.dataset.scope;
        $$(".seg-btn[data-scope]").forEach((b) => b.classList.toggle("active", b === btn));
        renderFinderResults();
      });
    });

    ["#filterNoReg", "#filterNoHighAsset", "#filterNoCap", "#filterNetForeign"].forEach((id) => {
      $(id).addEventListener("change", renderFinderResults);
    });

    // 刷卡神算列表/網格切換
    $$(".finder-view-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        appState.finderView = btn.dataset.finderView;
        $$(".finder-view-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderFinderResults();
      });
    });

    $("#resetFiltersBtn").addEventListener("click", () => {
      $("#searchQuery").value = "";
      $("#clearSearchBtn").classList.add("hidden");
      $("#spendAmount").value = "";
      $$(".amt-preset").forEach((b) => b.classList.remove("active"));
      $("#filterNoReg").checked = false;
      $("#filterNoHighAsset").checked = false;
      $("#filterNoCap").checked = false;
      $("#filterNetForeign").checked = true;
      appState.scope = "all";
      renderScenarioChips();
      renderFinderResults();
    });

    // 熱門卡別篩選與列表/網格切換
    ["#dirBankFilter", "#dirCategoryFilter", "#dirSortBy"].forEach((id) => {
      $(id).addEventListener("change", renderDirectory);
    });
    $$(".view-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        appState.dirView = btn.dataset.dirView;
        $$(".view-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderDirectory();
      });
    });

    // 實用工具箱
    $("#fxCurrency").addEventListener("change", renderForeignCalculator);
    $("#fxAmount").addEventListener("input", renderForeignCalculator);
    $("#splitQuery").addEventListener("change", renderSplitCalculator);
    $("#splitAmount").addEventListener("input", renderSplitCalculator);

    // PK 比較 & Modal
    $("#clearCompareBtn").addEventListener("click", () => {
      appState.compareIds = [];
      renderCompareDock();
      renderDirectory();
    });
    $("#openCompareModalBtn").addEventListener("click", openCompareModal);

    $("#openAddCardModalBtn").addEventListener("click", () => {
      $("#addCardModal").classList.remove("hidden");
    });
    $("#addCardForm").addEventListener("submit", handleSaveCustomCard);

    $$("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        $(`#${btn.dataset.closeModal}`).classList.add("hidden");
      });
    });

    $$(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) backdrop.classList.add("hidden");
      });
    });
  }

  // ==================== 進入 APP 啟動進場動畫控制 ====================
  function setupSplashScreen() {
    const splash = $("#appSplash");
    if (!splash) {
      document.body.classList.remove("app-booting");
      document.body.classList.add("app-ready");
      return { finish: () => {} };
    }

    const startTime = performance.now();
    const prefersReduced =
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const minDuration = prefersReduced ? 180 : 1180;
    let dismissed = false;

    const dismissNow = () => {
      if (dismissed) return;
      dismissed = true;
      splash.classList.add("is-leaving");
      document.body.classList.remove("app-booting");
      document.body.classList.add("app-ready");
      setTimeout(() => {
        splash.remove();
      }, 480);
    };

    // 輕觸任意處可立即略過啟動動畫
    splash.addEventListener("click", dismissNow, { once: true });

    // 保險計時器：避免異常情況卡在啟動畫面
    const failsafeTimer = setTimeout(dismissNow, 2600);

    return {
      finish: () => {
        const elapsed = performance.now() - startTime;
        const wait = Math.max(0, minDuration - elapsed);
        setTimeout(() => {
          clearTimeout(failsafeTimer);
          dismissNow();
        }, wait);
      },
    };
  }

  // ==================== 啟動 ====================
  async function boot() {
    initTheme();
    const splashCtrl = setupSplashScreen();
    bindEvents();
    try {
      await loadInitialData();
      renderAll();
    } finally {
      splashCtrl.finish();
    }
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
