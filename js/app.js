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

  const COUNTRY_ALIASES = [
    {
      country: "日本",
      terms: [
        "日本", "日幣", "日圓", "jpy", "東京", "大阪", "京都", "沖繩", "北海道", "赴日",
        "suica", "西瓜卡", "icoca", "pasmo", "paypay", "quicpay", "唐吉訶德", "松本清",
        "bic camera", "biccamera", "yodobashi", "日本藥妝", "日本超商", "日本旅遊",
      ],
    },
    { country: "韓國", terms: ["韓國", "韓元", "韓幣", "krw", "首爾", "釜山", "濟州"] },
    { country: "泰國", terms: ["泰國", "泰銖", "thb", "曼谷", "清邁"] },
    { country: "新加坡", terms: ["新加坡", "新幣", "sgd"] },
    { country: "美國", terms: ["美國", "美元", "美金", "usd", "紐約", "洛杉磯"] },
    { country: "歐洲", terms: ["歐洲", "歐盟", "歐元", "eur", "英國", "法國", "德國", "義大利", "瑞士"] },
  ];

  const FOREIGN_QUERY_TERMS = ["海外", "國外", "外幣", "出國", "免稅店", "日韓", "日韓泰"];

  const GENERIC_PAYMENT_METHODS = new Set([
    "實體卡",
    "線上刷卡",
    "刷卡",
    "感應刷卡",
    "apple pay",
    "google pay",
  ]);

  const SPECIFIC_WALLET_TERMS = [
    "line pay",
    "linepay",
    "街口",
    "街口支付",
    "全支付",
    "台新pay",
    "台灣pay",
    "玉山wallet",
    "pi 拍錢包",
    "拍錢包",
    "paypay",
    "quicpay",
    "悠遊卡",
    "icash pay",
    "icashpay",
    "open錢包",
    "悠遊付",
    "全盈+pay",
    "全盈pay",
    "px pay",
  ];

  const CARD_NAME_STOPWORDS = new Set([
    "信用", "信用卡", "聯名", "聯名卡", "銀行", "現金", "回饋", "現金回饋",
    "無限", "無限卡", "御璽", "御璽卡", "鈦金", "鈦金卡", "鈦商", "鈦商卡",
    "世界", "世界卡", "航空", "旅遊", "一般", "消費", "海外", "國內", "日本",
    "韓國", "泰國", "美國", "歐洲", "切換", "無上限", "加碼", "行動", "支付",
    "點數", "哩程", "里程", "機票", "網購", "餐飲", "餐廳", "百貨", "超商",
  ]);

  const FX_CURRENCY_MAP = {
    JPY: { query: "日本旅遊", country: "日本" },
    KRW: { query: "韓國", country: "韓國" },
    USD: { query: "美國", country: "美國" },
    EUR: { query: "歐洲", country: "歐洲" },
    THB: { query: "泰國", country: "泰國" },
  };

  const appState = {
    serverMode: false,
    isSyncing: false,
    data: null,
    exchangeRates: { ...DEFAULT_RATES },
    activeTab: "finder",
    finderView: "list", // 'list' | 'grid'
    dirView: "list", // 'list' | 'grid'
    showUnrelated: false,
    compareIds: [],
    userState: {
      registeredIds: {}, // { "2026-12": [...], "2026-Q4": [...], "2026-12-25": [...] }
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

  function safeHttpUrl(rawUrl) {
    const str = String(rawUrl ?? "").trim();
    if (!str) return "";
    try {
      const parsed = new URL(str);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
    } catch (_) {}
    return "";
  }

  function renderSafeLink(url, cls, label) {
    const safe = safeHttpUrl(url);
    if (!safe) return "";
    return `<a class="${cls}" href="${escHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  }

  function fmtNum(n, digits = 0) {
    const val = Number(n);
    const safeVal = Number.isFinite(val) ? val : 0;
    return safeVal.toLocaleString("zh-TW", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function getForeignFeeRate() {
    const r = Number(appState.data?.meta?.foreignFeeRate);
    return Number.isFinite(r) && r >= 0 ? r : 1.5;
  }

  function getCapPeriodLabel(capPeriod) {
    if (capPeriod === "yearly") return "年";
    if (capPeriod === "quarterly") return "季";
    return "月";
  }

  function getRegistrationPeriodKey(reg, now = new Date()) {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    if (reg?.scheduleType === "quarterly") {
      const q = Math.floor(now.getMonth() / 3) + 1;
      return `${y}-Q${q}`;
    }
    if (reg?.scheduleType === "daily") {
      return `${y}-${m}-${d}`;
    }
    return `${y}-${m}`;
  }

  function isRegistrationDone(reg, now = new Date()) {
    const key = getRegistrationPeriodKey(reg, now);
    const list = appState.userState.registeredIds?.[key] || [];
    return list.includes(reg.id);
  }

  function daysUntil(dateStr) {
    if (!dateStr) return 999;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(dateStr + "T00:00:00");
    if (Number.isNaN(target.getTime())) return 999;
    return Math.ceil((target - today) / (1000 * 60 * 60 * 24));
  }

  function showToast(msg) {
    const container = $("#toastContainer");
    if (!container) return;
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
  function mergeLocalCustomCards(baseCards) {
    try {
      const override = localStorage.getItem(STORAGE_KEYS.CUSTOM_CARDS);
      if (!override) return baseCards;
      const parsed = JSON.parse(override);
      if (!Array.isArray(parsed) || parsed.length === 0) return baseCards;

      const baseIds = new Set(baseCards.map((c) => c.id));
      const customOnly = parsed.filter((c) => c && typeof c === "object" && c.id && !baseIds.has(c.id));
      return customOnly.length > 0 ? [...customOnly, ...baseCards] : baseCards;
    } catch (_) {
      return baseCards;
    }
  }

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
      if (!res.ok) {
        throw new Error(`無法載入信用卡資料庫（HTTP ${res.status}）`);
      }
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

    // 靜態模式下合併本地自訂卡片（確保新版官方卡片與使用者自訂卡並存）
    if (!appState.serverMode && Array.isArray(baseData.cards)) {
      baseData.cards = mergeLocalCustomCards(baseData.cards);
    }

    appState.data = baseData;

    // 載入使用者登錄狀態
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
          if (json.state && typeof json.state === "object" && Object.keys(json.state).length > 0) {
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

    if (loaded && typeof loaded === "object") {
      appState.userState = {
        ...appState.userState,
        ...loaded,
        registeredIds:
          loaded.registeredIds && typeof loaded.registeredIds === "object"
            ? loaded.registeredIds
            : {},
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
    if (!appState.data?.cards) return;
    try {
      const customCards = appState.data.cards.filter((c) => String(c.id || "").startsWith("custom-"));
      localStorage.setItem(STORAGE_KEYS.CUSTOM_CARDS, JSON.stringify(customCards));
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
    if (modeBadge) {
      modeBadge.textContent = appState.serverMode ? "⚡ 即時同步伺服器已連線" : "☁️ 線上網頁版";
      modeBadge.classList.remove("static-mode");
    }

    const meta = appState.data?.meta || {};
    const ts = meta.lastSyncedAt || meta.lastUpdated || "";
    const niceTs = ts ? ts.replace("T", " ").slice(0, 16) : "2027-01-01";
    const lastUpdatedEl = $("#lastUpdatedLabel");
    if (lastUpdatedEl) {
      lastUpdatedEl.textContent = `資料庫 v${meta.version || "2027.01"} ｜ 最後更新：${niceTs}`;
    }

    const r = appState.exchangeRates;
    const jpyToTwd = (1 / (r.JPY || 4.65)).toFixed(4);
    const usdToTwd = (1 / (r.USD || 0.031)).toFixed(2);
    const rateEl = $("#rateTicker");
    if (rateEl) {
      rateEl.textContent = `匯率參考：1 JPY ≈ NT$${jpyToTwd} ｜ 1 USD ≈ NT$${usdToTwd}（${r.source || "參考"}）`;
    }
  }

  // ==================== 即時線上同步 ====================
  async function triggerLiveSync() {
    if (appState.isSyncing) return;
    appState.isSyncing = true;

    const btn = $("#syncBtn");
    const sideBtn = $("#sideSyncBtn");
    const label = $("#syncBtnLabel");
    btn?.classList.add("syncing");
    if (sideBtn) {
      sideBtn.disabled = true;
      sideBtn.textContent = "↻ 同步中...";
    }
    if (label) label.textContent = "同步中...";

    try {
      if (appState.serverMode) {
        const res = await fetch("/api/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const payload = await res.json();
        if (payload.ok) {
          if (Array.isArray(payload.liveNews) && payload.liveNews.length > 0) {
            appState.data.liveNews = payload.liveNews;
          }
          if (payload.exchangeRates) {
            appState.exchangeRates = { ...DEFAULT_RATES, ...payload.exchangeRates };
          }
          appState.data.meta = appState.data.meta || {};
          appState.data.meta.lastSyncedAt = payload.syncedAt;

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
          const statusEl = $("#newsSyncStatus");
          if (statusEl) {
            statusEl.textContent = `最近同步時間：${payload.syncedAt.replace("T", " ").slice(0, 19)}`;
          }
        } else {
          showToast("⚠️ 同步未成功，請稍後再試。");
        }
      } else {
        const [dataRes, fxRes] = await Promise.allSettled([
          fetch("./data/cards.json?t=" + Date.now(), { cache: "no-store" }),
          fetch("https://open.er-api.com/v6/latest/TWD", { cache: "no-store" }),
        ]);

        if (dataRes.status === "fulfilled" && dataRes.value.ok) {
          const freshData = await dataRes.value.json();
          // 保留使用者在靜態模式新增的自訂卡片
          if (Array.isArray(freshData.cards)) {
            freshData.cards = mergeLocalCustomCards(freshData.cards);
          }
          appState.data = freshData;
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
        if (appState.data) {
          appState.data.meta = appState.data.meta || {};
          appState.data.meta.lastSyncedAt = nowStr;
        }
        updateStatusStrip();
        renderAll();
        const statusEl = $("#newsSyncStatus");
        if (statusEl) statusEl.textContent = `最近同步時間：${nowStr}`;
        showToast(fxUpdated ? "✅ 已即時同步最新匯率與信用卡優惠資料！" : "✅ 已重新載入最新信用卡優惠資料！");
      }
    } catch (err) {
      showToast(`⚠️ 即時更新失敗：${err.message}`);
    } finally {
      appState.isSyncing = false;
      btn?.classList.remove("syncing");
      if (sideBtn) {
        sideBtn.disabled = false;
        sideBtn.textContent = "↻ 刷新";
      }
      if (label) label.textContent = "即時更新";
    }
  }

  // ==================== 核心消費匹配與回饋試算引擎 ====================
  function parseQueryContext(rawQuery, explicitCountry = null) {
    const raw = (rawQuery || "").trim();
    const q = raw.toLowerCase();
    const matchedCategories = new Set();

    if (!q || q === "全部") {
      return {
        raw,
        q,
        matchedCategories,
        isGeneralOnly: true,
        isGeneralSpendQuery: false,
        isForeignQuery: Boolean(explicitCountry),
        targetCountry: explicitCountry,
        isUberEats: false,
        isApplePayOnly: false,
        isInsuranceQuery: false,
        isUtilityBillQuery: false,
      };
    }

    if (q === "一般消費" || q === "無腦" || q === "一般" || q === "一般無腦刷") {
      matchedCategories.add("general");
      return {
        raw,
        q,
        matchedCategories,
        isGeneralOnly: false,
        isGeneralSpendQuery: true,
        isForeignQuery: false,
        targetCountry: null,
        isUberEats: false,
        isApplePayOnly: false,
        isInsuranceQuery: false,
        isUtilityBillQuery: false,
      };
    }

    const isUberEats = q.includes("uber eats") || q.includes("ubereats");
    const isApplePayOnly =
      (q === "apple pay" || q === "applepay") &&
      !q.includes("日本") &&
      !q.includes("quicpay");
    const isInsuranceQuery = q.includes("保費") || q.includes("保險");
    const isUtilityBillQuery =
      !isInsuranceQuery &&
      ["水電", "電費", "水費", "瓦斯", "電信", "繳費", "停車費", "學費", "稅", "健保"].some((t) =>
        q.includes(t)
      );

    let targetCountry = explicitCountry || null;
    if (!targetCountry && !q.includes("國內")) {
      for (const entry of COUNTRY_ALIASES) {
        const hit = entry.terms.some((term) => {
          if (q.includes(term)) return true;
          return q.length >= 2 && !isApplePayOnly && term.includes(q);
        });
        if (hit) {
          targetCountry = entry.country;
          break;
        }
      }
    }

    const isForeignQuery =
      Boolean(targetCountry) ||
      (!q.includes("國內") && FOREIGN_QUERY_TERMS.some((term) => q.includes(term)));

    for (const cat of appState.data?.categories || []) {
      const catId = cat.id;
      const catName = (cat.name || "").toLowerCase();

      // 精準防誤觸保護
      if (isUberEats && catId === "transport") continue;
      if (isApplePayOnly && catId === "japan") continue;
      if (isUtilityBillQuery && catId === "insurance") continue;
      if (isInsuranceQuery && catId === "bills") continue;

      if (q.includes(catName) || (q.length >= 2 && catName.includes(q))) {
        matchedCategories.add(catId);
        continue;
      }

      for (const kw of cat.keywords || []) {
        const k = kw.toLowerCase();
        if (isUberEats && k === "uber") continue;
        if (isApplePayOnly && k.includes("日本")) continue;

        if (q.includes(k)) {
          matchedCategories.add(catId);
          break;
        }
        // 單字元查詢禁用反向子字串 k.includes(q)，避免 "a"/"1" 污染全分類
        if (q.length >= 2 && k.includes(q)) {
          matchedCategories.add(catId);
          break;
        }
      }
    }

    if (isInsuranceQuery) matchedCategories.add("insurance");
    if (isUtilityBillQuery) matchedCategories.add("bills");
    if (targetCountry) {
      matchedCategories.add("travel");
      if (targetCountry === "日本") matchedCategories.add("japan");
    }
    if (q.includes("日韓")) {
      matchedCategories.add("japan");
      matchedCategories.add("travel");
    }

    return {
      raw,
      q,
      matchedCategories,
      isGeneralOnly: false,
      isGeneralSpendQuery: false,
      isForeignQuery,
      targetCountry,
      isUberEats,
      isApplePayOnly,
      isInsuranceQuery,
      isUtilityBillQuery,
    };
  }

  function merchantMatchesQuery(merchant, ctx) {
    const ml = String(merchant || "").toLowerCase();
    const q = ctx.q;
    if (!ml || !q) return 0;

    // 避免 Uber Eats 誤配純 Uber 乘車，或純 Uber 乘車誤配 Uber Eats
    if (ctx.isUberEats && ml === "uber") return 0;
    if (q === "uber" && (ml === "uber eats" || ml === "ubereats")) return 0;
    // 避免 Apple Pay 誤配日本 Apple Pay
    if (ctx.isApplePayOnly && ml.includes("日本")) return 0;

    if (q === ml) return 110;
    if (q.includes(ml)) {
      return ml.length >= 3 ? 105 : 100;
    }
    const isSpecificWalletOrMerchant =
      SPECIFIC_WALLET_TERMS.some((w) => q.includes(w)) ||
      ["suica", "西瓜卡", "icoca", "pasmo", "唐吉訶德", "松本清", "bic camera", "biccamera", "yodobashi"].some((s) =>
        q.includes(s)
      );
    if (!isSpecificWalletOrMerchant && ctx.targetCountry && ml === ctx.targetCountry.toLowerCase()) {
      return 100;
    }
    if (q.length >= 2 && ml.includes(q)) {
      return 95;
    }
    return 0;
  }

  function ruleMatchesContext(rule, ctx, options = {}) {
    const { foreignOnly = false, noGeneralFallback = false } = options;
    const ruleCats = rule.categories || [];

    // 1. 區域限定國家檢查（如日韓泰卡不可推薦給 USD/EUR；限定海外國家的規則不應誤入國內查詢如「餐廳」）
    if (Array.isArray(rule.applicableCountries) && rule.applicableCountries.length > 0) {
      if (ctx.targetCountry) {
        if (!rule.applicableCountries.includes(ctx.targetCountry)) {
          return { matched: false, score: 0, tier: 0 };
        }
      } else if (!ctx.isGeneralOnly && !ctx.isForeignQuery && rule.isForeign) {
        return { matched: false, score: 0, tier: 0 };
      }
    }

    // 2. 海外計算機 / 純海外模式：僅允許海外消費或免海外手續費的海外規則
    if (foreignOnly) {
      const isValidForeignRule = Boolean(rule.isForeign || rule.foreignFeeWaived);
      if (!isValidForeignRule) {
        return { matched: false, score: 0, tier: 0 };
      }
    }

    if (ctx.isGeneralOnly) {
      return {
        matched: true,
        score: ruleCats.includes("general") ? 1 : 2,
        tier: 2,
      };
    }

    if (ctx.isGeneralSpendQuery) {
      if (ruleCats.includes("general")) {
        return { matched: true, score: 80, tier: 2 };
      }
      return { matched: false, score: 0, tier: 0 };
    }

    const q = ctx.q;

    // 3. 精準商家命中（Tier 3）
    let bestMerchantScore = 0;
    for (const m of rule.merchants || []) {
      const s = merchantMatchesQuery(m, ctx);
      if (s > bestMerchantScore) bestMerchantScore = s;
    }
    if (bestMerchantScore > 0) {
      return { matched: true, score: bestMerchantScore, tier: 3 };
    }

    // 4. 支付方式命中（Tier 3）
    // strictMerchantOnly 規則只接受特定電子錢包，不因通用 "Apple Pay"/"實體卡" 誤入
    for (const pm of rule.paymentMethods || []) {
      const pml = pm.toLowerCase();
      const isGenericPm = GENERIC_PAYMENT_METHODS.has(pml);
      if (isGenericPm) {
        if (rule.strictMerchantOnly) continue;
        // 只有在非窄通路且屬於行動支付規則時，才接受 Apple Pay/Google Pay 透過 paymentMethods 命中
        if ((pml === "apple pay" || pml === "google pay") && !ruleCats.includes("mobile_pay")) {
          continue;
        }
        if (pml === "實體卡" || pml === "線上刷卡" || pml === "刷卡" || pml === "感應刷卡") {
          continue;
        }
      }
      if (q === pml) return { matched: true, score: 105, tier: 3 };
      if (q.includes(pml) || (q.length >= 2 && pml.includes(q))) {
        return { matched: true, score: 92, tier: 3 };
      }
    }

    // 5. 規則標題命中（僅對非 strictMerchantOnly 且輸入長度 >= 2 啟用；排除括號內「移除/不含/不適用」負面說明）
    if (!rule.strictMerchantOnly && q.length >= 2) {
      const labelClean = (rule.label || "")
        .toLowerCase()
        .replace(/[（(][^）)]*(移除|不含|不適用|除外|停用|排除)[^）)]*[）)]/g, "");
      if (!(ctx.isApplePayOnly && labelClean.includes("日本")) && labelClean.includes(q)) {
        return { matched: true, score: 85, tier: 3 };
      }
    }

    // strictMerchantOnly 規則不可退回寬泛類別或一般兜底
    if (rule.strictMerchantOnly) {
      return { matched: false, score: 0, tier: 0 };
    }

    // 6. 類別命中（Tier 2）
    // 特定行動支付錢包查詢（如街口/LINE Pay/icash Pay/全支付）跳過寬泛 mobile_pay 類別，
    // 避免已移除該錢包的卡片（如 2027 Unicard 移除街口）仍落入相關推薦區
    const isSpecificWalletQuery = SPECIFIC_WALLET_TERMS.some((w) => q.includes(w));
    for (const catId of ruleCats) {
      if (catId === "mobile_pay" && isSpecificWalletQuery) continue;
      if (ctx.matchedCategories.has(catId)) {
        return { matched: true, score: 60, tier: 2 };
      }
    }

    // 7. 一般消費兜底（Tier 1）
    if (!noGeneralFallback && ruleCats.includes("general")) {
      const isUtilityExcluded = ctx.isUtilityBillQuery && !ruleCats.includes("bills");
      const isEasycardExcluded =
        q.includes("悠遊卡") &&
        !(rule.merchants || []).some((m) => m.toLowerCase().includes("悠遊卡"));
      // 單純標明國內一般消費（非國內外）在海外查詢時不應繞過海外規則
      const isDomesticOnlyInForeign =
        ctx.isForeignQuery &&
        !rule.isForeign &&
        (rule.label || "").includes("國內") &&
        !(rule.label || "").includes("國內外");
      if (!isUtilityExcluded && !isEasycardExcluded && !isDomesticOnlyInForeign) {
        return { matched: true, score: 10, tier: 1 };
      }
    }

    return { matched: false, score: 0, tier: 0 };
  }

  function calculateRuleReward(card, rule, amount, netForeign, extraOptions = {}) {
    const { forceForeignFee = false } = extraOptions;
    const spend = Math.max(0, Number(amount) || 0);
    const minSpend = Math.max(0, Number(rule.minSpend) || 0);
    const meetsMinSpend = spend >= minSpend;

    const rate = Math.max(0, Number(rule.rate) || 0);
    const baseRate = Math.max(0, Number(rule.baseRate) || 0);
    const bonusRate = Math.max(0, Number(rule.bonusRate) || 0);
    const capMode = rule.capMode || "bonus"; // "bonus" | "total" | "extra"
    const cap =
      rule.bonusCap === null || rule.bonusCap === undefined || rule.bonusCap === ""
        ? null
        : Math.max(0, Number(rule.bonusCap));

    let baseReward = 0;
    let bonusRewardActual = 0;
    let grossReward = 0;
    let capUsedAmount = 0;
    let willExceedCap = false;
    let maxOptimalSpend = null;

    if (capMode === "total") {
      const overflowRate = Math.max(0, Number(rule.overflowBaseRate ?? baseRate) || 0);
      if (!meetsMinSpend) {
        baseReward = spend * (overflowRate / 100);
        grossReward = baseReward;
        if (cap !== null && rate > 0) {
          maxOptimalSpend = Math.floor(cap / (rate / 100));
        }
      } else if (cap !== null && rate > 0) {
        maxOptimalSpend = Math.floor(cap / (rate / 100));
        const totalRaw = spend * (rate / 100);
        if (totalRaw > cap + 0.01) {
          willExceedCap = true;
          const cappedSpend = cap / (rate / 100);
          const overflowSpend = Math.max(0, spend - cappedSpend);
          capUsedAmount = cap;
          grossReward = cap + overflowSpend * (overflowRate / 100);
          baseReward = spend * (overflowRate / 100);
          bonusRewardActual = Math.max(0, grossReward - baseReward);
        } else {
          capUsedAmount = totalRaw;
          grossReward = totalRaw;
          baseReward = spend * (overflowRate / 100);
          bonusRewardActual = Math.max(0, grossReward - baseReward);
        }
      } else {
        grossReward = spend * (rate / 100);
        baseReward = spend * (overflowRate / 100);
        bonusRewardActual = Math.max(0, grossReward - baseReward);
      }
    } else if (capMode === "extra") {
      const extraCapRate = Math.max(0, Number(rule.extraCapRate ?? bonusRate) || 0);
      const uncappedRate = Math.max(0, Number((rate - extraCapRate).toFixed(4)));
      if (!meetsMinSpend) {
        baseReward = spend * (baseRate / 100);
        grossReward = baseReward;
        if (cap !== null && extraCapRate > 0) {
          maxOptimalSpend = Math.floor(cap / (extraCapRate / 100));
        }
      } else {
        const uncappedReward = spend * (uncappedRate / 100);
        const extraRaw = spend * (extraCapRate / 100);
        let extraActual = extraRaw;
        if (cap !== null && extraCapRate > 0) {
          maxOptimalSpend = Math.floor(cap / (extraCapRate / 100));
          if (extraRaw > cap + 0.01) {
            willExceedCap = true;
            extraActual = cap;
          }
          capUsedAmount = extraActual;
        } else if (cap === 0) {
          maxOptimalSpend = 0;
          if (extraRaw > 0.01) willExceedCap = true;
          extraActual = 0;
          capUsedAmount = 0;
        }
        baseReward = uncappedReward;
        bonusRewardActual = extraActual;
        grossReward = uncappedReward + extraActual;
      }
    } else {
      // capMode === "bonus"（預設）
      baseReward = spend * (baseRate / 100);
      const bonusRaw = meetsMinSpend ? spend * (bonusRate / 100) : 0;
      bonusRewardActual = bonusRaw;

      if (cap !== null && bonusRate > 0) {
        maxOptimalSpend = Math.floor(cap / (bonusRate / 100));
        if (bonusRaw > cap + 0.01) {
          willExceedCap = true;
          bonusRewardActual = cap;
        }
        capUsedAmount = bonusRewardActual;
      } else if (cap === 0) {
        maxOptimalSpend = 0;
        if (bonusRaw > 0.01) willExceedCap = true;
        bonusRewardActual = 0;
        capUsedAmount = 0;
      }
      grossReward = baseReward + bonusRewardActual;
    }

    const foreignFeeRate = getForeignFeeRate();
    const isFeeWaived = Boolean(rule.foreignFeeWaived);
    const shouldChargeForeignFee = Boolean(
      netForeign && !isFeeWaived && (rule.isForeign || forceForeignFee)
    );
    const foreignFee = shouldChargeForeignFee ? spend * (foreignFeeRate / 100) : 0;
    const netReward = grossReward - foreignFee;
    const effectiveRate = spend > 0 ? (netReward / spend) * 100 : 0;
    const displayNetRate = Math.max(
      0,
      Number((rate - (shouldChargeForeignFee ? foreignFeeRate : 0)).toFixed(2))
    );

    // 哩程數計算：未封頂且達低消時用精準 ntdPerMile，封頂或未達低消時依封頂後實際 grossReward / pointValue 換算
    let earnedMiles = null;
    if (rule.ntdPerMile && Number(rule.ntdPerMile) > 0) {
      const pointValue = Number(card.pointValue) || 0.5;
      if (!willExceedCap && meetsMinSpend) {
        earnedMiles = Math.floor(spend / Number(rule.ntdPerMile));
      } else {
        earnedMiles = Math.floor((grossReward + 1e-6) / pointValue);
      }
    }

    return {
      card,
      rule,
      spend,
      meetsMinSpend,
      baseReward,
      bonusRewardActual,
      capUsedAmount,
      grossReward,
      foreignFee,
      isFeeWaived,
      shouldChargeForeignFee,
      netReward,
      effectiveRate,
      displayNetRate,
      earnedMiles,
      cap,
      capMode,
      willExceedCap,
      maxOptimalSpend,
    };
  }

  const BANK_ALIASES = {
    中信: "中國信託",
    富邦: "台北富邦",
    國泰: "國泰世華",
    一銀: "第一銀行",
    第一: "第一銀行",
    華南: "華南銀行",
    彰銀: "彰化銀行",
    彰化: "彰化銀行",
    合庫: "合作金庫",
    遠銀: "遠東商銀",
    遠東: "遠東商銀",
    凱基: "凱基銀行",
    元大: "元大銀行",
    渣打: "渣打銀行",
    聯邦: "聯邦銀行",
    永豐: "永豐銀行",
    兆豐: "兆豐銀行",
    星展: "星展銀行",
    玉山: "玉山銀行",
    台新: "台新銀行",
    滙豐: "滙豐銀行",
    匯豐: "滙豐銀行",
    樂天: "樂天信用卡",
    美運: "美國運通",
  };

  function cardOrBankMatchesQuery(card, ctx) {
    const qCompact = (ctx.q || "").replace(/\s+/g, "");
    if (qCompact.length < 2 || CARD_NAME_STOPWORDS.has(ctx.q) || CARD_NAME_STOPWORDS.has(qCompact)) {
      return false;
    }
    const bankLower = String(card.bank || "").toLowerCase().replace(/\s+/g, "");
    // 銀行名稱查詢（如「元大」「渣打」「第一銀行」「華南」「彰化」「凱基」），排除「國泰航空」等航空關鍵字
    if (!qCompact.includes("航空")) {
      const aliasedBank = (BANK_ALIASES[qCompact] || "").toLowerCase();
      if (qCompact === bankLower || (aliasedBank && bankLower === aliasedBank)) {
        return true;
      }
    }
    const nameCompact = String(card.name || "").toLowerCase().replace(/\s+/g, "");
    const coreName = nameCompact
      .replace(bankLower, "")
      .replace(/(信用卡|聯名卡|現金回饋卡|現金回饋|御璽卡|無限卡|世界卡|鈦金卡|鈦商卡|璀璨無限卡|極致無限卡|（切換刷）|\(切換刷\))/g, "")
      .trim();
    if (!coreName) return false;
    return coreName.includes(qCompact) || (coreName.length >= 2 && qCompact.includes(coreName));
  }

  function evaluateAllCards(query, amount, options = {}) {
    const {
      noReg = false,
      noHighAsset = false,
      noCap = false,
      netForeign = true,
      hasAmount = true,
      foreignOnly = false,
      targetCountry = null,
      noGeneralFallback = false,
    } = options;

    const ctx = parseQueryContext(query, targetCountry);
    const results = [];

    for (const card of appState.data?.cards || []) {
      let bestEval = null;
      const eligibleRules = [];

      for (const rule of card.rules || []) {
        if (noReg && rule.requiresRegistration) continue;
        if (noHighAsset && rule.requiresHighAsset) continue;
        if (noCap && rule.bonusCap !== null && rule.bonusCap !== undefined) continue;
        const match = ruleMatchesContext(rule, ctx, { foreignOnly, noGeneralFallback });
        eligibleRules.push({ rule, match });
      }

      const hasOwnTier3 = eligibleRules.some((x) => x.match.matched && x.match.tier >= 3);
      const shouldPromoteByName =
        !foreignOnly && !ctx.isGeneralOnly && !hasOwnTier3 && cardOrBankMatchesQuery(card, ctx);

      for (const entry of eligibleRules) {
        const rule = entry.rule;
        let match = entry.match;
        if (shouldPromoteByName && (!match.matched || match.tier < 3)) {
          match = { matched: true, score: 108, tier: 3 };
        }
        if (!match.matched) continue;

        // 海外查詢時若套用未標註海外／免手續費的一般或「國內外」規則，也必須扣除 1.5% 海外手續費
        // （排除明確設定 applicableCountries 且 isForeign:false 的免手續費跨境掃碼如日本 PayPay）
        const isExplicitZeroFeeCrossBorder =
          !rule.isForeign && Array.isArray(rule.applicableCountries) && rule.applicableCountries.length > 0;
        const forceForeignFee =
          ctx.isForeignQuery && !rule.isForeign && !rule.foreignFeeWaived && !isExplicitZeroFeeCrossBorder;
        const calcAmount = hasAmount ? amount : 1000;
        const calc = calculateRuleReward(card, rule, calcAmount, netForeign, { forceForeignFee });
        calc.matchScore = match.score;
        calc.matchTier = match.tier;

        const metricA = hasAmount ? calc.netReward : calc.displayNetRate;
        const metricB = bestEval ? (hasAmount ? bestEval.netReward : bestEval.displayNetRate) : -Infinity;

        const isBetter =
          !bestEval ||
          (!ctx.isGeneralOnly && calc.matchTier > bestEval.matchTier) ||
          ((ctx.isGeneralOnly || calc.matchTier === bestEval.matchTier) &&
            (metricA > metricB + 0.01 ||
              (Math.abs(metricA - metricB) <= 0.01 && calc.matchScore > bestEval.matchScore) ||
              (Math.abs(metricA - metricB) <= 0.01 &&
                calc.matchScore === bestEval.matchScore &&
                (Number(calc.rule.rate) || 0) > (Number(bestEval.rule.rate) || 0))));

        if (isBetter) {
          bestEval = calc;
        }
      }

      if (bestEval) {
        results.push(bestEval);
      }
    }

    results.sort((a, b) => {
      if (!ctx.isGeneralOnly && b.matchTier !== a.matchTier) {
        return b.matchTier - a.matchTier;
      }
      if (hasAmount) {
        if (Math.abs(b.netReward - a.netReward) > 0.05) return b.netReward - a.netReward;
      } else {
        if (Math.abs(b.displayNetRate - a.displayNetRate) > 0.01) {
          return b.displayNetRate - a.displayNetRate;
        }
      }
      if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
      return (Number(b.rule.rate) || 0) - (Number(a.rule.rate) || 0);
    });

    results.ctx = ctx;
    results.isFallbackOnly =
      !ctx.isGeneralOnly && results.length > 0 && results.every((r) => r.matchTier <= 1);
    return results;
  }

  // ==================== 真實實體卡面圖片 HTML ====================
  const CONTAIN_FACE_IDS = new Set([
    "taishin-richart",
    "fubon-j",
    "sinopac-daway",
    "esun-kumamon",
    "hsbc-liveplus",
    "mega-esecond",
    "fubon-costco",
    "hsbc-travel-sig",
    "esun-starlux",
    "cathay-am",
    "taishin-cx",
    "hsbc-travel-light",
    "feib-lejia",
    "fubon-openpossible",
    "sc-cashback",
    "sc-priority-infinite",
    "dbs-funlife",
    "dbs-travelworld",
    "first-ileo",
    "huanan-superdiamond",
    "chb-mygo",
    "kgi-mobuy",
    "kgi-mofun",
  ]);

  function cardVisualHtml(card, size = "sm") {
    const shortName = card.name.replace(card.bank, "").trim() || card.name;
    const sizeCls =
      size === "lg" ? "lg" : size === "md" ? "md" : size === "xs" ? "xs" : size === "xxs" ? "xxs" : "";
    const containCls = CONTAIN_FACE_IDS.has(card.id) ? "contain" : "";
    const safeGradient = /^linear-gradient\([#a-zA-Z0-9%,.\s()-]+\)$/.test(card.gradient || "")
      ? card.gradient
      : "linear-gradient(135deg,#0070c9,#009a63)";

    if (card.cardImage) {
      return `
        <div class="card-face-wrap ${sizeCls}">
          <img
            class="card-face-img ${containCls}"
            src="${escHtml(card.cardImage)}"
            alt="${escHtml(card.name)} 實體卡面"
            loading="lazy"
            onload="if(this.naturalWidth&&this.naturalHeight&&this.naturalWidth/this.naturalHeight<1.25){this.classList.add('contain');}"
            onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"
          />
          <div class="card-face-fallback" style="display:none;background:${escHtml(safeGradient)};">
            <span>${escHtml(card.bank)}</span>
            <span>${escHtml(shortName)}</span>
          </div>
        </div>
      `;
    }

    return `
      <div class="card-face-wrap ${sizeCls}">
        <div class="card-face-fallback" style="background:${escHtml(safeGradient)};">
          <span>${escHtml(card.bank)}</span>
          <span>${escHtml(shortName)}</span>
        </div>
      </div>
    `;
  }

  // ==================== 渲染分頁 1：刷卡神算 ====================
  function renderScenarioChips() {
    if (!appState.data) return;
    const wrap = $("#scenarioChips");
    if (!wrap) return;
    const currentQ = ($("#searchQuery")?.value || "").trim().toLowerCase();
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
        appState.showUnrelated = false;
        renderScenarioChips();
        renderFinderResults();
      });
    });
  }

  function renderFinderResults() {
    if (!appState.data) return;
    const query = ($("#searchQuery")?.value || "").trim();
    const rawAmountStr = ($("#spendAmount")?.value || "").trim();
    const parsedAmount = Number(rawAmountStr);
    const hasInvalidAmount = rawAmountStr !== "" && (!Number.isFinite(parsedAmount) || parsedAmount <= 0);
    const hasAmount = rawAmountStr !== "" && Number.isFinite(parsedAmount) && parsedAmount > 0;
    const calcAmount = hasAmount ? parsedAmount : 1000;

    const opts = {
      noReg: $("#filterNoReg").checked,
      noHighAsset: $("#filterNoHighAsset").checked,
      noCap: $("#filterNoCap").checked,
      netForeign: $("#filterNetForeign").checked,
      hasAmount,
    };

    const results = evaluateAllCards(query, calcAmount, opts);
    const foreignFeeRate = getForeignFeeRate();
    const isSpecificQuery = !results.ctx.isGeneralOnly;
    const relevantResults = isSpecificQuery ? results.filter((r) => r.matchTier >= 2) : results;
    const unrelatedResults = isSpecificQuery ? results.filter((r) => r.matchTier <= 1) : [];

    const listEl = $("#resultsList");

    $("#resultsHeading").textContent = query
      ? hasAmount
        ? `「${query}」刷 NT$${fmtNum(parsedAmount)} 最佳信用卡排行`
        : `「${query}」最佳信用卡排行`
      : hasAmount
      ? `NT$${fmtNum(parsedAmount)} 熱門神卡精選排行`
      : `熱門神卡精選排行`;

    if (hasInvalidAmount) {
      $("#resultsSubtitle").textContent = `金額需大於 0，目前先依回饋率由高到低排序（共 ${results.length} 張）`;
    } else if (isSpecificQuery && relevantResults.length > 0 && unrelatedResults.length > 0) {
      $("#resultsSubtitle").textContent = `找到 ${relevantResults.length} 張相關推薦卡，另將 ${unrelatedResults.length} 張一般消費卡區隔列示於下方${opts.netForeign ? `（海外已扣 ${foreignFeeRate}% 手續費，免費卡除外）` : ""}`;
    } else {
      $("#resultsSubtitle").textContent = hasAmount
        ? `共 ${results.length} 張適用卡片，依精準度與實拿回饋排序${opts.netForeign ? `（海外已扣 ${foreignFeeRate}% 手續費，免費卡除外）` : ""}`
        : `共 ${results.length} 張適用卡片，依精準度與回饋率排序｜輸入金額可即時試算實拿回饋與上限`;
    }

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

    const renderResultCard = (item, idx, isUnrelated = false) => {
      const { card, rule } = item;
      const rank = idx + 1;
      const daysLeft = daysUntil(card.validTo);
      const displayRate = hasAmount ? item.effectiveRate : item.displayNetRate;
      const capPeriodLabel = getCapPeriodLabel(rule.capPeriod);

      let capLine = "";
      if (hasAmount && item.cap !== null) {
        const pct =
          item.cap > 0
            ? Math.min(100, (item.capUsedAmount / item.cap) * 100)
            : item.meetsMinSpend && item.spend > 0
            ? 100
            : 0;
        const barClass = pct >= 98 ? "danger" : pct >= 75 ? "warn" : "";
        let statusText = "";
        if (!item.meetsMinSpend) {
          statusText = `未達低消 NT$${fmtNum(rule.minSpend)}（達門檻可刷約 NT$${fmtNum(item.maxOptimalSpend ?? 0)}）`;
        } else if (item.willExceedCap) {
          statusText = `⚠️ 超額！封頂消費上限約 NT$${fmtNum(item.maxOptimalSpend ?? 0)}`;
        } else {
          statusText = `尚可刷約 NT$${fmtNum(Math.max(0, (item.maxOptimalSpend ?? 0) - item.spend))}`;
        }
        capLine = `
          <div class="cap-inline">
            <div class="cap-inline-track"><div class="progress-fill ${barClass}" style="width:${pct.toFixed(1)}%"></div></div>
            <span>${capPeriodLabel}上限 ${fmtNum(item.capUsedAmount, 0)}/${fmtNum(item.cap, 0)}</span>
            <span class="${!item.meetsMinSpend || item.willExceedCap ? "danger-text" : "emerald"}" style="font-weight:700;">
              ${statusText}
            </span>
            ${item.foreignFee > 0 ? `<span style="color:var(--text-muted)">（已扣海外費 NT$${fmtNum(item.foreignFee, 0)}）</span>` : ""}
            ${item.isFeeWaived && opts.netForeign ? `<span class="emerald" style="font-weight:600;">（免 ${foreignFeeRate}% 海外手續費）</span>` : ""}
          </div>
        `;
      } else if (hasAmount && item.foreignFee > 0) {
        capLine = `<div class="cap-inline"><span>${escHtml(rule.note)}（已扣 ${foreignFeeRate}% 海外手續費 NT$${fmtNum(item.foreignFee, 0)}）</span></div>`;
      } else if (hasAmount && item.isFeeWaived && opts.netForeign) {
        capLine = `<div class="cap-inline"><span class="emerald" style="font-weight:600;">✨ 本卡享免 ${foreignFeeRate}% 海外手續費優惠</span><span>${escHtml(rule.note)}</span></div>`;
      }

      const tags = [];
      if (isUnrelated) {
        tags.push(`<span class="tag">非專屬項目</span>`);
      }
      if (rule.ntdPerMile) {
        tags.push(`<span class="tag miles">🛫 NT$${escHtml(rule.ntdPerMile)}/哩</span>`);
      }
      if (rule.foreignFeeWaived) {
        tags.push(`<span class="tag emerald">免1.5%費</span>`);
      }
      if (rule.plan) {
        tags.push(`<span class="tag sky">${escHtml(rule.plan)}</span>`);
      }
      if (item.cap === null) {
        tags.push(`<span class="tag emerald">無上限</span>`);
      } else {
        tags.push(`<span class="tag">${capPeriodLabel}上限 ${fmtNum(item.cap)}</span>`);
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
      tags.push(`<span class="tag ${daysLeft <= 14 ? "rose" : ""}">至 ${escHtml((card.validTo || "").slice(5))}</span>`);

      const applyBtn = renderSafeLink(card.applyUrl, "btn-cta btn-xs", "官網申辦 ↗");
      const badgeHtml = isUnrelated
        ? `<span class="rank-badge unrelated-badge">一般</span>`
        : `<span class="rank-badge ${rank === 1 ? "crown" : ""}">${rank === 1 ? "👑 最推薦" : `#${rank}`}</span>`;
      const extraCls = isUnrelated ? "is-unrelated" : rank === 1 ? "rank-1" : "";

      if (appState.finderView === "grid") {
        return `
          <article class="result-grid-card ${extraCls}">
            <div class="result-grid-head">
              ${cardVisualHtml(card, "xs")}
              <div style="min-width:0;flex:1;">
                <div class="result-title-row">
                  ${badgeHtml}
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
                        ? `${fmtNum(item.earnedMiles ?? 0, 0)} 哩`
                        : `${item.netReward >= 0 ? "+" : ""}NT$${fmtNum(item.netReward, 0)}`
                    }</strong>
                     <span class="tabular brand-color" style="font-size:0.76rem;font-weight:700;">${
                       rule.ntdPerMile
                         ? `估 ${item.netReward >= 0 ? "+" : ""}NT$${fmtNum(item.netReward, 0)} (${displayRate.toFixed(1)}%)`
                         : `實質 ${displayRate.toFixed(2)}%`
                     }</span>`
                  : `<strong class="tabular emerald" style="font-size:1.06rem;">${
                      rule.ntdPerMile ? `NT$${escHtml(rule.ntdPerMile)}/哩` : `${displayRate.toFixed(1)}%`
                    }</strong>
                     <span style="font-size:0.72rem;color:var(--text-muted);">${
                       rule.ntdPerMile ? `等效 ${displayRate.toFixed(1)}%` : escHtml(card.rewardType)
                     }</span>`
              }
            </div>
            <div class="tags-row">${tags.slice(0, 4).join("")}</div>
            <div class="result-grid-actions">
              <button class="btn-secondary btn-xs" data-open-detail="${escHtml(card.id)}">詳情</button>
              ${applyBtn}
            </div>
          </article>
        `;
      }

      return `
        <article class="result-card ${extraCls}">
          <div class="result-row-main">
            ${cardVisualHtml(card, "sm")}
            <div class="result-info">
              <div class="result-title-row">
                ${badgeHtml}
                <span class="card-name">${escHtml(card.name)}</span>
              </div>
              <div class="rule-label" title="${escHtml(rule.note)}">${escHtml(rule.label)}</div>
              <div class="tags-row">${tags.join("")}</div>
            </div>
            <div class="result-metrics">
              ${
                hasAmount
                  ? rule.ntdPerMile
                    ? `<div class="reward-amount ${item.netReward < 0 ? "negative" : ""}">${fmtNum(item.earnedMiles ?? 0, 0)} 哩</div>
                       <div class="effective-rate">估 ${item.netReward >= 0 ? "+" : ""}NT$${fmtNum(item.netReward, 0)} (${displayRate.toFixed(2)}%)</div>
                       <div class="reward-unit">${item.willExceedCap ? "已達加碼上限 ｜ " : ""}NT$${escHtml(rule.ntdPerMile)}/哩 ｜ 1哩≈$${escHtml(card.pointValue || 0.5)}</div>`
                    : `<div class="reward-amount ${item.netReward < 0 ? "negative" : ""}">
                         ${item.netReward >= 0 ? "+" : ""}NT$${fmtNum(item.netReward, 0)}
                       </div>
                       <div class="effective-rate">實質 ${displayRate.toFixed(2)}%</div>
                       <div class="reward-unit">${escHtml(card.rewardType)} (${escHtml(rule.rate)}%)</div>`
                  : rule.ntdPerMile
                  ? `<div class="reward-amount">NT$${escHtml(rule.ntdPerMile)}/哩</div>
                     <div class="effective-rate">等效 ${displayRate.toFixed(1)}%${item.shouldChargeForeignFee ? " (扣海外費)" : ""}</div>
                     <div class="reward-unit">${escHtml(card.rewardType)}</div>`
                  : `<div class="reward-amount">${displayRate.toFixed(1)}%</div>
                     <div class="effective-rate">${item.shouldChargeForeignFee ? `淨回饋 (表定 ${escHtml(rule.rate)}%)` : item.isFeeWaived ? "免海外費淨回饋" : "最高回饋率"}</div>
                     <div class="reward-unit">${escHtml(card.rewardType)}</div>`
              }
            </div>
            <div class="result-cta-col">
              ${applyBtn}
              <button class="btn-secondary btn-xs" data-open-detail="${escHtml(card.id)}">詳情與門檻</button>
            </div>
          </div>
          ${capLine}
        </article>
      `;
    };

    const viewCls = appState.finderView === "grid" ? "results-grid" : "results-list";

    if (isSpecificQuery && relevantResults.length > 0 && unrelatedResults.length > 0) {
      // 有特定查詢且同時有相關推薦與未相關卡：分成明確雙區隔（未相關預設收合，點一下秒展開）
      listEl.className = "results-sections";
      const relevantHtml = relevantResults.map((item, idx) => renderResultCard(item, idx, false)).join("");
      const unrelatedHtml = unrelatedResults.map((item, idx) => renderResultCard(item, idx, true)).join("");
      listEl.innerHTML = `
        <div class="results-group relevant-group">
          <div class="results-group-header relevant">
            <div class="group-header-left">
              <span class="group-title">🎯 相關推薦信用卡</span>
              <span class="tag gold">${relevantResults.length} 張專屬優惠</span>
            </div>
            <span class="group-hint">精準特店與適用類別優先排序</span>
          </div>
          <div class="${viewCls}">${relevantHtml}</div>
        </div>

        <div class="results-group unrelated-group">
          <div class="results-group-header unrelated">
            <div class="group-header-left">
              <span class="group-title">📋 其他一般消費信用卡（未相關）</span>
              <span class="tag">${unrelatedResults.length} 張</span>
              <span class="group-hint">無此消費項目專屬加碼，僅列示一般消費基礎回饋</span>
            </div>
            <button type="button" class="btn-secondary btn-xs" id="toggleUnrelatedBtn" aria-expanded="${appState.showUnrelated ? "true" : "false"}">
              ${appState.showUnrelated ? "收合清單 ▴" : `展開檢視 (${unrelatedResults.length}) ▾`}
            </button>
          </div>
          <div class="${viewCls} ${appState.showUnrelated ? "" : "hidden"}" id="unrelatedCardsWrap">
            ${unrelatedHtml}
          </div>
        </div>
      `;

      const toggleBtn = $("#toggleUnrelatedBtn", listEl);
      if (toggleBtn) {
        toggleBtn.onclick = () => {
          appState.showUnrelated = !appState.showUnrelated;
          const wrap = $("#unrelatedCardsWrap", listEl);
          if (wrap) wrap.classList.toggle("hidden", !appState.showUnrelated);
          toggleBtn.setAttribute("aria-expanded", appState.showUnrelated ? "true" : "false");
          toggleBtn.textContent = appState.showUnrelated
            ? "收合清單 ▴"
            : `展開檢視 (${unrelatedResults.length}) ▾`;
        };
      }
    } else if (results.isFallbackOnly) {
      // 完全查無相關推薦（如亂碼）：自動顯示提示條並列出全部一般消費卡
      listEl.className = "results-sections";
      const unrelatedHtml = unrelatedResults.map((item, idx) => renderResultCard(item, idx, true)).join("");
      listEl.innerHTML = `
        <div class="fallback-notice">
          ℹ️ 查無「<strong>${escHtml(query)}</strong>」的專屬加碼通路，以下已自動顯示 <strong>${unrelatedResults.length} 張</strong>一般消費信用卡供參考。
        </div>
        <div class="${viewCls}">${unrelatedHtml}</div>
      `;
    } else {
      // 首頁空白熱門總覽、搜尋「一般消費」、或所有適用卡皆為相關推薦
      listEl.className = viewCls;
      listEl.innerHTML = results.map((item, idx) => renderResultCard(item, idx, false)).join("");
    }

    // 限縮於 listEl 綁定詳情按鈕，避免掃描整個 document
    $$("[data-open-detail]", listEl).forEach((btn) => {
      btn.onclick = () => openCardDetailModal(btn.dataset.openDetail);
    });
  }

  function renderSidebar() {
    if (!appState.data) return;
    const newsEl = $("#liveNewsList");
    const news = appState.data.liveNews || [];
    newsEl.innerHTML = news
      .map((n) => {
        const safeUrl = safeHttpUrl(n.url);
        const tag = safeUrl ? "a" : "div";
        const linkAttrs = safeUrl
          ? `href="${escHtml(safeUrl)}" target="_blank" rel="noopener noreferrer"`
          : "";
        return `
        <${tag} class="news-item" ${linkAttrs}>
          <div class="news-item-top">
            <span class="tag gold">${escHtml(n.tag || "快訊")}</span>
            <span class="news-meta" style="margin:0;">${escHtml(n.publishedAt || "")}</span>
          </div>
          <div class="news-title">${escHtml(n.title)}</div>
          <div class="news-meta">${escHtml(n.source || "銀行公告")}${safeUrl ? " ↗" : ""}</div>
        </${tag}>
      `;
      })
      .join("");

    const alertsEl = $("#quickAlertsList");
    const alerts = [];
    const expiringSoon = (appState.data.cards || []).filter((c) => daysUntil(c.validTo) <= 21);
    if (expiringSoon.length > 0) {
      alerts.push({
        title: `有 ${expiringSoon.length} 張熱門卡權益將於 21 天內截止`,
        sub: `包含 ${expiringSoon.slice(0, 3).map((c) => c.name).join("、")}，請留意跨季更新！`,
      });
    }

    const now = new Date();
    const pendingHighRegs = (appState.data.registrations || []).filter(
      (r) => r.priority === "high" && !isRegistrationDone(r, now)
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
    if (!appState.data) return;
    const bankSel = $("#dirBankFilter");
    if (bankSel) {
      const prevBank = bankSel.value;
      const banks = [...new Set((appState.data.cards || []).map((c) => c.bank))];
      bankSel.innerHTML =
        `<option value="all">全部銀行（${banks.length} 家）</option>` +
        banks.map((b) => `<option value="${escHtml(b)}">${escHtml(b)}</option>`).join("");
      if (banks.includes(prevBank)) bankSel.value = prevBank;
    }

    const catSel = $("#dirCategoryFilter");
    if (catSel) {
      const prevCat = catSel.value;
      const cats = appState.data.categories || [];
      catSel.innerHTML =
        `<option value="all">全部主力用途</option>` +
        cats.map((c) => `<option value="${escHtml(c.id)}">${escHtml(c.name)}</option>`).join("");
      if (cats.some((c) => c.id === prevCat)) catSel.value = prevCat;
    }
  }

  function renderDirectory() {
    if (!appState.data) return;
    const bank = $("#dirBankFilter").value;
    const cat = $("#dirCategoryFilter").value;
    const sortBy = $("#dirSortBy").value;

    let cards = [...(appState.data.cards || [])];
    if (bank !== "all") cards = cards.filter((c) => c.bank === bank);
    if (cat !== "all") {
      cards = cards.filter((c) => (c.rules || []).some((r) => (r.categories || []).includes(cat)));
    }

    const getMaxRate = (c) => Math.max(...(c.rules || []).map((r) => Number(r.rate) || 0), 0);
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
          const applyBtn = renderSafeLink(card.applyUrl, "btn-cta btn-xs", "申辦 ↗");
          return `
            <article class="dir-row">
              ${cardVisualHtml(card, "xs")}
              <div style="min-width:0;">
                <div class="dir-row-title">${escHtml(card.name)} ${card.isMilesCard ? '<span class="tag miles">🛫 哩程卡</span>' : ""} <span class="tag">${escHtml(card.rewardType)}</span></div>
                <div class="dir-row-sub" title="${escHtml(card.tagline)}">${escHtml(card.tagline)}</div>
              </div>
              <div class="dir-rate-box">
                <strong>${escHtml(maxRate)}%</strong>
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
                ${applyBtn}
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
          const applyBtn = renderSafeLink(card.applyUrl, "btn-cta btn-xs", "申辦 ↗");
          return `
            <article class="dir-card">
              <div class="dir-card-top">
                ${cardVisualHtml(card, "xs")}
                <div style="min-width:0;flex:1;">
                  <div class="dir-row-title" style="font-size:0.86rem;">${escHtml(card.name)}</div>
                  <div class="tags-row">
                    ${card.isMilesCard ? '<span class="tag miles">🛫 哩程</span>' : ""}
                    <span class="tag emerald">最高 ${escHtml(maxRate)}%</span>
                    <span class="tag ${days <= 14 ? "rose" : ""}">${days > 0 ? `剩 ${days} 天` : "屆期"}</span>
                  </div>
                </div>
              </div>
              <p class="dir-tagline">${escHtml(card.tagline)}</p>
              <div class="dir-actions">
                <button class="btn-ghost btn-xs ${compared ? "brand-color" : ""}" data-toggle-compare="${escHtml(card.id)}">${compared ? "✓ 已選 PK" : "⚖ PK 比較"}</button>
                <div class="btn-row">
                  <button class="btn-secondary btn-xs" data-open-detail="${escHtml(card.id)}">詳情</button>
                  ${applyBtn}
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

  // ==================== 渲染分頁 3：登錄與期限日曆 ====================
  function clampDayInMonth(year, monthIndex, day) {
    const lastDay = new Date(year, monthIndex + 1, 0).getDate();
    return Math.max(1, Math.min(day, lastDay));
  }

  function escIcsText(str) {
    return String(str ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r?\n/g, "\\n");
  }

  function fmtIcsLocalDateTime(dt) {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, "0");
    const d = String(dt.getDate()).padStart(2, "0");
    const hh = String(dt.getHours()).padStart(2, "0");
    const mm = String(dt.getMinutes()).padStart(2, "0");
    const ss = String(dt.getSeconds()).padStart(2, "0");
    return `${y}${m}${d}T${hh}${mm}${ss}`;
  }

  function fmtIcsUtcStamp(dt) {
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const d = String(dt.getUTCDate()).padStart(2, "0");
    const hh = String(dt.getUTCHours()).padStart(2, "0");
    const mm = String(dt.getUTCMinutes()).padStart(2, "0");
    const ss = String(dt.getUTCSeconds()).padStart(2, "0");
    return `${y}${m}${d}T${hh}${mm}${ss}Z`;
  }

  function downloadRegistrationIcs(reg) {
    const now = new Date();
    let hh = 9;
    let mm = 0;
    if (typeof reg.time === "string" && reg.time.includes(":")) {
      const parts = reg.time.split(":").map(Number);
      if (Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
        hh = Math.max(0, Math.min(23, Math.floor(parts[0])));
        mm = Math.max(0, Math.min(59, Math.floor(parts[1])));
      }
    }

    let targetDate;
    let rrule = "";

    if (reg.scheduleType === "monthly" && reg.dayOfMonth) {
      const day = Math.max(1, Math.min(31, Number(reg.dayOfMonth) || 1));
      const thisDay = clampDayInMonth(now.getFullYear(), now.getMonth(), day);
      targetDate = new Date(now.getFullYear(), now.getMonth(), thisDay, hh, mm, 0, 0);
      // 當日尚未到達開放時間時，保留今天；已過時間才順延至下個月（防 29~31 日月底溢位）
      if (targetDate <= now) {
        const nextMonthDate = new Date(now.getFullYear(), now.getMonth() + 1, 1);
        const nextDay = clampDayInMonth(nextMonthDate.getFullYear(), nextMonthDate.getMonth(), day);
        targetDate = new Date(nextMonthDate.getFullYear(), nextMonthDate.getMonth(), nextDay, hh, mm, 0, 0);
      }
      rrule = `RRULE:FREQ=MONTHLY`;
    } else if (reg.scheduleType === "quarterly" && reg.nextDate) {
      const parts = String(reg.nextDate).split("-").map(Number);
      if (parts.length === 3 && parts.every(Number.isFinite)) {
        let qYear = parts[0];
        let qMonth = parts[1] - 1;
        const origDay = parts[2];
        targetDate = new Date(qYear, qMonth, clampDayInMonth(qYear, qMonth, origDay), hh, mm, 0, 0);
        // 若 nextDate 已過期，自動以每 3 個月順延至下一季
        let guard = 0;
        while (targetDate <= now && guard < 40) {
          qMonth += 3;
          const rolled = new Date(qYear, qMonth, 1);
          qYear = rolled.getFullYear();
          qMonth = rolled.getMonth();
          targetDate = new Date(qYear, qMonth, clampDayInMonth(qYear, qMonth, origDay), hh, mm, 0, 0);
          guard++;
        }
      } else {
        targetDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hh, mm, 0, 0);
      }
      rrule = "RRULE:FREQ=MONTHLY;INTERVAL=3";
    } else if (reg.scheduleType === "daily") {
      targetDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
      if (targetDate <= now) {
        targetDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hh, mm, 0, 0);
      }
      rrule = "RRULE:FREQ=DAILY";
    } else {
      targetDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hh, mm, 0, 0);
    }

    // 結束時間 +15 分鐘（完整處理跨小時／跨日進位）
    const endDate = new Date(targetDate.getTime() + 15 * 60 * 1000);
    const dtStart = fmtIcsLocalDateTime(targetDate);
    const dtEnd = fmtIcsLocalDateTime(endDate);
    const dtStamp = fmtIcsUtcStamp(now);
    const safeUrl = safeHttpUrl(reg.url);

    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//CardPulse//TW Credit Card Reminder//ZH",
      "CALSCALE:GREGORIAN",
      "BEGIN:VTIMEZONE",
      "TZID:Asia/Taipei",
      "BEGIN:STANDARD",
      "DTSTART:19700101T000000",
      "TZOFFSETFROM:+0800",
      "TZOFFSETTO:+0800",
      "TZNAME:CST",
      "END:STANDARD",
      "END:VTIMEZONE",
      "BEGIN:VEVENT",
      `UID:${escIcsText(reg.id)}-${dtStart}@cardpulse.local`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART;TZID=Asia/Taipei:${dtStart}`,
      `DTEND;TZID=Asia/Taipei:${dtEnd}`,
    ];
    if (rrule) lines.push(rrule);
    lines.push(
      `SUMMARY:${escIcsText(`【搶登提醒】${reg.title}`)}`,
      `DESCRIPTION:${escIcsText(`${reg.bank}｜${reg.reward}｜${reg.quota}${safeUrl ? `｜登錄網址：${safeUrl}` : ""}`)}`
    );
    if (safeUrl) lines.push(`URL:${safeUrl}`);
    lines.push(
      "BEGIN:VALARM",
      "TRIGGER:-PT10M",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escIcsText(`10 分鐘後開放登錄：${reg.title}`)}`,
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR"
    );

    const blob = new Blob([lines.join("\r\n") + "\r\n"], { type: "text/calendar;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = `${reg.id}-reminder.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
    showToast("📅 已匯出 .ics 行事曆檔（含台北時區與前 10 分鐘鬧鐘提醒）！");
  }

  function renderCalendar() {
    if (!appState.data) return;
    const now = new Date();
    const regEl = $("#registrationList");

    regEl.innerHTML = (appState.data.registrations || [])
      .map((reg) => {
        const isDone = isRegistrationDone(reg, now);
        const schedText =
          reg.scheduleType === "monthly"
            ? `每月 ${reg.dayOfMonth} 日 ${reg.time} 開放`
            : reg.scheduleType === "quarterly"
            ? `每季開放（下次 ${reg.nextDate} ${reg.time}）`
            : `每日提醒（${reg.time}）`;
        const doneLabel =
          reg.scheduleType === "quarterly"
            ? "✓ 本季已登錄"
            : reg.scheduleType === "daily"
            ? "✓ 今日已確認"
            : "✓ 本月已登錄";
        const regLink = renderSafeLink(reg.url, "btn-primary btn-xs", "前往銀行登錄頁 ↗");
        return `
          <div class="reg-card ${isDone ? "done" : ""}">
            <div class="reg-top">
              <div>
                <div class="tags-row" style="margin-bottom:6px;">
                  <span class="tag ${reg.priority === "high" ? "rose" : reg.priority === "medium" ? "amber" : "sky"}">
                    ${reg.priority === "high" ? "🔥 必搶高優" : reg.priority === "medium" ? "⚡ 建議登錄" : "日常確認"}
                  </span>
                  <span class="tag">${escHtml(schedText)}</span>
                  ${isDone ? `<span class="tag emerald">${doneLabel}</span>` : ""}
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
              ${regLink}
              <button class="btn-secondary btn-xs" data-export-ics="${escHtml(reg.id)}">📅 匯出行事曆提醒 (.ics)</button>
            </div>
          </div>
        `;
      })
      .join("");

    $$("[data-toggle-reg]", regEl).forEach((chk) => {
      chk.onchange = async () => {
        const id = chk.dataset.toggleReg;
        const reg = (appState.data.registrations || []).find((r) => r.id === id);
        if (!reg) return;
        const periodKey = getRegistrationPeriodKey(reg, new Date());
        const list = [...(appState.userState.registeredIds[periodKey] || [])];
        if (chk.checked && !list.includes(id)) list.push(id);
        if (!chk.checked) {
          const idx = list.indexOf(id);
          if (idx >= 0) list.splice(idx, 1);
        }
        appState.userState.registeredIds[periodKey] = list;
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

    const expiryEl = $("#expiryList");
    const sortedCards = [...(appState.data.cards || [])].sort(
      (a, b) => daysUntil(a.validTo) - daysUntil(b.validTo)
    );
    expiryEl.innerHTML = sortedCards
      .map((card) => {
        const d = daysUntil(card.validTo);
        const cls = d <= 14 ? "urgent" : d <= 45 ? "soon" : "";
        const officialLink = renderSafeLink(card.officialUrl, "btn-ghost btn-xs", "查官網 ↗");
        return `
          <div class="expiry-card">
            <div class="expiry-row">
              <div>
                <strong>${escHtml(card.name)}</strong>
                <div class="section-sub">檔期：${escHtml(card.validFrom || "2027-01-01")} ~ ${escHtml(card.validTo)}</div>
              </div>
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="days-badge ${cls}">${d > 0 ? `剩 ${d} 天` : d === 0 ? "今日截止" : "已逾期"}</span>
                ${officialLink}
              </div>
            </div>
          </div>
        `;
      })
      .join("");
  }

  // ==================== 渲染分頁 4：實用工具箱 ====================
  function renderForeignCalculator() {
    if (!appState.data) return;
    const cur = $("#fxCurrency").value;
    const rawFxStr = ($("#fxAmount").value || "").trim();
    const fxAmt = Number(rawFxStr);
    const summaryEl = $("#fxSummary");
    const resultsEl = $("#fxResults");

    if (!rawFxStr || !Number.isFinite(fxAmt) || fxAmt <= 0) {
      summaryEl.innerHTML = `<div style="color:var(--text-secondary);">請輸入大於 0 的外幣消費金額以即時試算海外淨回饋。</div>`;
      resultsEl.innerHTML = "";
      return;
    }

    const ratePerTwd = Number(appState.exchangeRates[cur]) || DEFAULT_RATES[cur] || 1;
    const twdAmount = fxAmt / ratePerTwd;
    const foreignFeeRate = getForeignFeeRate();
    const feeAmt = twdAmount * (foreignFeeRate / 100);

    const fxCfg = FX_CURRENCY_MAP[cur] || { query: "海外", country: null };
    const evals = evaluateAllCards(fxCfg.query, twdAmount, {
      netForeign: true,
      hasAmount: true,
      foreignOnly: true,
      targetCountry: fxCfg.country,
      noGeneralFallback: true,
    }).slice(0, 5);

    summaryEl.innerHTML = `
      <div>換算台幣約：<strong class="tabular gold">NT$ ${fmtNum(twdAmount, 0)}</strong></div>
      <div>${foreignFeeRate}% 海外交易手續費：<strong class="tabular danger-text">-NT$ ${fmtNum(feeAmt, 0)}</strong></div>
    `;

    if (evals.length === 0) {
      resultsEl.innerHTML = `<div class="section-sub">目前無適用此幣別的海外刷卡規則。</div>`;
      return;
    }

    resultsEl.innerHTML = evals
      .map((ev, idx) => {
        const subNote = ev.isFeeWaived
          ? "免海外手續費"
          : ev.rule.ntdPerMile
          ? `約 ${fmtNum(ev.earnedMiles ?? 0, 0)} 哩估值`
          : `淨回饋 ${ev.effectiveRate.toFixed(2)}%`;
        return `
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
            <div class="tabular" style="font-size:0.74rem;color:var(--brand);">${escHtml(subNote)}（${ev.effectiveRate.toFixed(2)}%）</div>
          </div>
        </div>
      `;
      })
      .join("");
  }

  function renderSplitCalculator() {
    if (!appState.data) return;
    const query = $("#splitQuery").value;
    const rawSplitStr = ($("#splitAmount").value || "").trim();
    const total = Number(rawSplitStr);
    const container = $("#splitResult");

    if (!rawSplitStr || !Number.isFinite(total) || total <= 0) {
      container.innerHTML = `<div class="section-sub">請輸入大於 0 的總消費金額（NT$）以計算最佳拆單組合。</div>`;
      return;
    }

    const isForeignScenario = query === "日本旅遊" || query === "海外";
    const splitOpts = {
      netForeign: true,
      hasAmount: true,
      foreignOnly: isForeignScenario,
      targetCountry: query === "日本旅遊" ? "日本" : null,
      noGeneralFallback: isForeignScenario,
    };

    // 1. 取得在 total 金額下全體適用卡片之單刷排行
    const evals = evaluateAllCards(query, total, splitOpts);
    if (evals.length < 2) {
      container.innerHTML = `<div class="section-sub">目前資料不足以進行雙卡拆刷分析。</div>`;
      return;
    }

    // 僅在最精準分層內挑單刷最優與拆單候選，避免一般兜底壓過專屬通路
    const topTier = evals[0].matchTier;
    const eligibleCards = evals.filter((ev) => ev.matchTier >= Math.max(2, topTier - 1));
    const pool = eligibleCards.length >= 2 ? eligibleCards : evals;
    const singleBest = pool[0];

    // 2. 建立第 1 張卡（高回饋有上限卡）的全量候選池，不受前 6 名截斷
    const ctx = parseQueryContext(query, splitOpts.targetCountry);
    const cappedCandidates = [];
    for (const card of appState.data.cards || []) {
      for (const rule of card.rules || []) {
        if (rule.bonusCap === null || rule.bonusCap === undefined) continue;
        const match = ruleMatchesContext(rule, ctx, {
          foreignOnly: splitOpts.foreignOnly,
          noGeneralFallback: splitOpts.noGeneralFallback,
        });
        if (!match.matched || match.tier < Math.max(2, topTier - 1)) continue;
        const probe = calculateRuleReward(card, rule, total, true);
        if (!probe.maxOptimalSpend || probe.maxOptimalSpend <= 0 || probe.maxOptimalSpend >= total) {
          continue;
        }
        if (probe.maxOptimalSpend < (Number(rule.minSpend) || 0)) continue;
        cappedCandidates.push({ card, rule, maxOptimalSpend: probe.maxOptimalSpend, matchTier: match.tier });
      }
    }

    // 3. 遍歷所有「有上限高回饋規則 × 其他卡片剩餘金額最佳規則」尋找真正全域最優解
    let bestCombo = null;
    for (const first of cappedCandidates) {
      const split1 = Math.max(0, Math.min(total, first.maxOptimalSpend));
      const split2 = total - split1;
      if (split1 <= 0 || split2 <= 0) continue;

      const r1 = calculateRuleReward(first.card, first.rule, split1, true);
      if (r1.netReward <= 0) continue;

      // 在剩餘金額 split2 下找另一張不同卡的最佳回饋
      const secondEvals = evaluateAllCards(query, split2, splitOpts);
      for (const second of secondEvals) {
        if (second.card.id === first.card.id) continue;
        if (second.matchTier < Math.max(2, topTier - 1)) continue;
        const comboNet = r1.netReward + second.netReward;
        if (!bestCombo || comboNet > bestCombo.comboNet) {
          bestCombo = { first, second, split1, split2, r1, r2: second, comboNet };
        }
        break; // secondEvals 已排序，第一張不同卡即該分層最優
      }
    }

    const formatPieceNote = (evalObj) => {
      if (evalObj.rule.ntdPerMile) {
        return `（哩程估值，約 ${fmtNum(evalObj.earnedMiles ?? 0, 0)} 哩）`;
      }
      return "";
    };

    if (bestCombo && bestCombo.comboNet > singleBest.netReward + 5) {
      const gain = bestCombo.comboNet - singleBest.netReward;
      const hasMiles = Boolean(bestCombo.first.rule.ntdPerMile || bestCombo.second.rule.ntdPerMile);
      container.innerHTML = `
        <div class="tags-row" style="margin-bottom:10px;">
          <span class="tag emerald">💡 建議拆成 2 張卡刷！多賺約 NT$${fmtNum(gain, 0)}</span>
          ${hasMiles ? '<span class="tag miles">🛫 含哩程卡估值</span>' : ""}
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;font-size:0.86rem;">
          <div>
            <strong>第 1 筆：${escHtml(bestCombo.first.card.name)}</strong>（${escHtml(bestCombo.first.rule.label)}）刷
            <span class="tabular gold">NT$${fmtNum(bestCombo.split1, 0)}</span>
            → 實拿 <span class="tabular emerald">+NT$${fmtNum(bestCombo.r1.netReward, 0)}</span>${formatPieceNote(bestCombo.r1)}（剛好刷滿上限！）
          </div>
          <div>
            <strong>第 2 筆：${escHtml(bestCombo.second.card.name)}</strong>（${escHtml(bestCombo.second.rule.label)}）刷剩餘
            <span class="tabular gold">NT$${fmtNum(bestCombo.split2, 0)}</span>
            → 實拿 <span class="tabular emerald">+NT$${fmtNum(bestCombo.r2.netReward, 0)}</span>${formatPieceNote(bestCombo.r2)}
          </div>
          <hr class="divider" />
          <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
            <span>拆刷合計回饋：<strong class="tabular emerald">+NT$${fmtNum(bestCombo.comboNet, 0)}</strong>（${((bestCombo.comboNet / total) * 100).toFixed(2)}%）</span>
            <span style="color:var(--text-muted);">單刷最優（${escHtml(singleBest.card.name)}）：NT$${fmtNum(singleBest.netReward, 0)}</span>
          </div>
          ${hasMiles ? '<div style="font-size:0.74rem;color:var(--text-muted);">※ 含哩程卡以 1 哩 ≈ NT$0.5 估值換算，實際價值依兌換航線而異。</div>' : ""}
        </div>
      `;
    } else {
      const isMiles = Boolean(singleBest.rule.ntdPerMile);
      container.innerHTML = `
        <div class="tags-row" style="margin-bottom:8px;">
          <span class="tag gold">✨ 免拆單！直接一卡刷到底最賺</span>
          ${isMiles ? '<span class="tag miles">🛫 哩程卡估值</span>' : ""}
        </div>
        <div style="font-size:0.88rem;">
          本情境刷 <strong>NT$${fmtNum(total, 0)}</strong> 直接刷
          <strong class="gold">${escHtml(singleBest.card.name)}</strong>（${escHtml(singleBest.rule.label)}）
          實拿 <strong class="tabular emerald">+NT$${fmtNum(singleBest.netReward, 0)}</strong>${formatPieceNote(singleBest)}（${singleBest.effectiveRate.toFixed(2)}%）即為最優解！
        </div>
        ${isMiles ? '<div style="font-size:0.74rem;color:var(--text-muted);margin-top:6px;">※ 哩程卡以 1 哩 ≈ NT$0.5 估值換算，實際價值依兌換航線而異。</div>' : ""}
      `;
    }
  }

  // ==================== Modal：卡片詳情 / PK 比較 / 新增自訂卡片 ====================
  function openCardDetailModal(cardId) {
    if (!appState.data) return;
    const card = (appState.data.cards || []).find((c) => c.id === cardId);
    if (!card) return;

    const applyBtn = renderSafeLink(card.applyUrl, "btn-cta", "立即前往官方申辦 ↗");
    const officialBtn = renderSafeLink(card.officialUrl, "btn-secondary btn-sm", "查看銀行權益官網 ↗");
    const regBtn = card.registerUrl
      ? renderSafeLink(card.registerUrl, "btn-ghost btn-sm", "前往活動登錄專區 ↗")
      : "";

    $("#detailModalTitle").textContent = `${card.name} — 完整權益與門檻`;
    $("#cardDetailBody").innerHTML = `
      <div class="detail-modal-grid">
        <div>
          ${cardVisualHtml(card, "lg")}
          <div style="margin-top:12px;display:flex;flex-direction:column;gap:8px;">
            ${applyBtn}
            ${officialBtn}
            ${regBtn}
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
              ? `<div class="cap-bar-wrap" style="border-color:var(--brand-border);margin-bottom:12px;">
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
          <strong style="font-size:0.86rem;">💎 回饋規則明細（共 ${(card.rules || []).length} 項）</strong>
          <div class="detail-rules-list">
            ${(card.rules || [])
              .map((r) => {
                const hasCap = r.bonusCap !== null && r.bonusCap !== undefined;
                const capText = hasCap
                  ? `${r.capMode === "total" ? "總回饋上限" : "加碼上限"} NT$${fmtNum(r.bonusCap)}/${getCapPeriodLabel(r.capPeriod)}`
                  : "無上限";
                return `
              <div class="detail-rule-box">
                <div style="display:flex;justify-content:space-between;gap:10px;">
                  <strong>${escHtml(r.label)}</strong>
                  <span class="tabular emerald" style="font-weight:800;">${escHtml(r.rate)}%</span>
                </div>
                <div style="font-size:0.78rem;color:var(--text-secondary);margin-top:4px;">${escHtml(r.note)}</div>
                <div class="tags-row" style="margin-top:6px;">
                  <span class="tag">${capText}</span>
                  ${r.foreignFeeWaived ? '<span class="tag emerald">免 1.5% 海外費</span>' : ""}
                  ${r.requiresRegistration ? '<span class="tag amber">需登錄</span>' : ""}
                  ${r.minSpend ? `<span class="tag">低消 NT$${fmtNum(r.minSpend)}</span>` : ""}
                </div>
              </div>
            `;
              })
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
    if (!appState.data) return;
    // 清理可能已不存在的 compareIds
    const validIds = new Set((appState.data.cards || []).map((c) => c.id));
    appState.compareIds = appState.compareIds.filter((id) => validIds.has(id));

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
        return `<span class="compare-chip">${escHtml(c.name)} <button data-rm-cmp="${escHtml(id)}" aria-label="移除 ${escHtml(c.name)}">✕</button></span>`;
      })
      .join("");
    $$("[data-rm-cmp]", itemsEl).forEach((b) => {
      b.onclick = () => toggleCompareCard(b.dataset.rmCmp);
    });
  }

  function openCompareModal() {
    if (!appState.data) return;
    const cards = appState.compareIds
      .map((id) => (appState.data.cards || []).find((c) => c.id === id))
      .filter(Boolean);
    if (cards.length < 2) {
      showToast("請至少勾選 2 張卡片進行並排比較！");
      return;
    }

    const maxRate = (c) => Math.max(...(c.rules || []).map((r) => Number(r.rate) || 0), 0);
    const rows = [
      { label: "卡片外觀", render: (c) => cardVisualHtml(c, "sm") },
      { label: "發卡銀行 / 組織", render: (c) => `${escHtml(c.bank)}<br/><small>${escHtml(c.network)}</small>` },
      { label: "最高回饋率", render: (c) => `<strong class="tabular emerald" style="font-size:1.15rem;">${escHtml(maxRate(c))}%</strong>` },
      { label: "回饋型態", render: (c) => escHtml(c.rewardType) },
      {
        label: "是否需切換權益",
        render: (c) =>
          c.switchable ? `是（${(c.plans || []).map((p) => escHtml(p)).join(" / ")}）` : "免切換",
      },
      { label: "權益有效期限", render: (c) => `<span class="tabular">${escHtml(c.validTo)}</span>` },
      { label: "免年費門檻", render: (c) => escHtml(c.feeWaiver || "-") },
      { label: "核心優勢", render: (c) => escHtml(c.tagline) },
      {
        label: "主力規則",
        render: (c) =>
          (c.rules || [])
            .slice(0, 3)
            .map((r) => `• ${escHtml(r.label)} (<strong>${escHtml(r.rate)}%</strong>)`)
            .join("<br/>"),
      },
      {
        label: "官方申辦",
        render: (c) => renderSafeLink(c.applyUrl, "btn-primary btn-xs", "前往申辦 ↗") || "—",
      },
    ];

    $("#compareModalBody").innerHTML = `
      <div class="compare-table-wrap">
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
      </div>
    `;
    $("#compareModal").classList.remove("hidden");
  }

  async function handleSaveCustomCard(e) {
    e.preventDefault();
    if (!appState.data) return;

    const name = $("#fCardName").value.trim();
    const bank = $("#fCardBank").value.trim();
    const network = $("#fCardNetwork").value;
    const rewardType = $("#fRewardType").value.trim() || "現金回饋";
    const tagline = $("#fTagline").value.trim();
    const validTo = $("#fValidTo").value || "2027-06-30";
    const applyUrlRaw = $("#fApplyUrl").value.trim();
    const ruleLabel = $("#fRuleLabel").value.trim();
    const ruleCategory = $("#fRuleCategory").value;

    if (!name || !bank || !tagline || !ruleLabel) {
      showToast("⚠️ 請填寫完整的卡片名稱、銀行、特色與優惠項目（不可為空白）");
      return;
    }

    const applyUrl = safeHttpUrl(applyUrlRaw);
    if (!applyUrl) {
      showToast("⚠️ 官方申請網站請輸入有效的 http:// 或 https:// 網址");
      $("#fApplyUrl").focus();
      return;
    }

    const merchants = $("#fRuleMerchants")
      .value.split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean);

    const rateParsed = Number($("#fRuleRate").value);
    const rate = Math.max(0, Math.min(50, Number.isFinite(rateParsed) ? rateParsed : 0));

    const baseRaw = $("#fRuleBaseRate").value.trim();
    const baseParsed = baseRaw === "" ? 0 : Number(baseRaw);
    const baseRate = Math.max(0, Math.min(rate, Number.isFinite(baseParsed) ? baseParsed : 0));
    const bonusRate = Math.max(0, Number((rate - baseRate).toFixed(2)));

    const capRaw = $("#fRuleCap").value.trim();
    const capParsed = capRaw === "" ? null : Number(capRaw);
    const bonusCap =
      capParsed !== null && Number.isFinite(capParsed) ? Math.max(0, capParsed) : null;

    const minSpendParsed = Number($("#fMinSpend").value);
    const minSpend = Math.max(0, Number.isFinite(minSpendParsed) ? minSpendParsed : 0);

    const feeWaiver = $("#fFeeWaiver").value.trim() || "電子帳單免年費";
    const requiresRegistration = $("#fRequiresReg").checked;
    const isForeign = $("#fIsForeign").checked;

    const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newCard = {
      id: `custom-${uid}`,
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
          id: `custom-rule-${uid}`,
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
          note: `自訂規則：總回饋 ${rate}%（基礎 ${baseRate}% + 加碼 ${bonusRate}%${bonusCap !== null ? `，上限 NT$${bonusCap}` : "，無上限"}）。`,
        },
        {
          id: `custom-gen-${uid}`,
          label: "一般消費基礎回饋",
          plan: null,
          categories: ["general"],
          merchants: [],
          paymentMethods: ["實體卡"],
          rate: baseRate,
          baseRate,
          bonusRate: 0,
          bonusCap: null,
          capPeriod: "monthly",
          minSpend: 0,
          requiresRegistration: false,
          requiresHighAsset: false,
          isForeign: false,
          note: baseRate > 0 ? `一般消費 ${baseRate}% 無上限。` : "一般消費 0% 回饋。",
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
    if (!appState.data) return;
    populateDirectoryFilters();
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

    const metaTheme = $("#themeColorMeta");
    if (metaTheme) {
      metaTheme.setAttribute("content", normalized === "dark" ? "#0c1118" : "#ffffff");
    }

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

  function closeAllModals() {
    $$(".modal-backdrop:not(.hidden)").forEach((el) => el.classList.add("hidden"));
  }

  function bindEvents() {
    // 導覽分頁與 Brand 鍵盤操作
    $$(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    const brandHome = $("#brandHome");
    brandHome.addEventListener("click", () => switchTab("finder"));
    brandHome.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        switchTab("finder");
      }
    });

    // 主題切換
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
      appState.showUnrelated = false;
      renderScenarioChips();
      renderFinderResults();
    });
    $("#clearSearchBtn").addEventListener("click", () => {
      searchInput.value = "";
      $("#clearSearchBtn").classList.add("hidden");
      appState.showUnrelated = false;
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

    // 篩選開關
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
      appState.showUnrelated = false;
      $("#spendAmount").value = "";
      $$(".amt-preset").forEach((b) => b.classList.remove("active"));
      $("#filterNoReg").checked = false;
      $("#filterNoHighAsset").checked = false;
      $("#filterNoCap").checked = false;
      $("#filterNetForeign").checked = true;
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

    // 鍵盤 Escape 關閉開啟中的 Modal
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeAllModals();
      }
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
    let failsafeTimer = null;

    const onKeySkip = (e) => {
      if (e.key === "Escape" || e.key === "Enter" || e.key === " ") {
        dismissNow();
      }
    };

    const dismissNow = () => {
      if (dismissed) return;
      dismissed = true;
      if (failsafeTimer) clearTimeout(failsafeTimer);
      document.removeEventListener("keydown", onKeySkip);
      splash.classList.add("is-leaving");
      document.body.classList.remove("app-booting");
      document.body.classList.add("app-ready");
      setTimeout(() => {
        splash.remove();
      }, 480);
    };

    splash.addEventListener("click", dismissNow, { once: true });
    document.addEventListener("keydown", onKeySkip);
    failsafeTimer = setTimeout(dismissNow, 2600);

    return {
      finish: () => {
        const elapsed = performance.now() - startTime;
        const wait = Math.max(0, minDuration - elapsed);
        setTimeout(() => {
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
    } catch (err) {
      console.error("[CardPulse] 初始化載入失敗:", err);
      const lastUpdated = $("#lastUpdatedLabel");
      if (lastUpdated) lastUpdated.textContent = "資料載入失敗，請檢查連線或使用本機伺服器開啟";
      const rateEl = $("#rateTicker");
      if (rateEl) rateEl.textContent = "無法取得匯率資料";
      const listEl = $("#resultsList");
      if (listEl) {
        listEl.className = "results-list";
        listEl.innerHTML = `
          <div class="empty-state">
            <h3>⚠️ 無法載入信用卡資料庫</h3>
            <p>${escHtml(err?.message || "請確認網路連線，或透過 start.bat 啟動本機伺服器後重新整理。")}</p>
          </div>
        `;
      }
      showToast("⚠️ 資料庫載入失敗，請重新整理頁面。");
    } finally {
      splashCtrl.finish();
    }
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
