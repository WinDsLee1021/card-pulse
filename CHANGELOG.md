# CardPulse 卡脈 — 修改記錄檔（Changelog）

本文件記錄「CardPulse 卡脈（台灣信用卡即時優惠比較與刷卡神算程式）」的所有功能建置、視覺改版、錯誤修正與線上發布歷程。

- **專案路徑**：`C:\Users\李念臻\OneDrive\桌面\Antigravity\card-pulse`
- **公開網站**：https://windslee1021.github.io/card-pulse/
- **GitHub 倉庫**：https://github.com/WinDsLee1021/card-pulse

---

## [v2.2] — 2026-12-24（Commit `bb80bcc`）

### 新增哩程推薦信用卡與行動裝置輸入修正
- **新增 5 張 2026 台灣熱門哩程推薦信用卡**（總收錄卡片擴增至 **22 張**，`data/cards.json`、`assets/cards/`）：
  - **滙豐 旅人御璽卡**（`hsbc-travel-sig.webp`）：海外 NT\$15/哩、國內 NT\$18/哩無上限，可 1:1 自由轉長榮／華航／亞萬等 15+ 家航空。
  - **玉山 星宇航空聯名世界卡**（`esun-starlux.png`）：海外 NT\$10/哩無上限（生日月海外實體最優 NT\$5/哩）、星宇官網購票專屬優惠。
  - **國泰世華 亞洲萬里通聯名鈦商卡**（`cathay-am.webp`）：年費 NT\$1,800，哩程加速器（網購／海外／高鐵／旅遊）享 NT\$10/哩、生日月最優 NT\$5/哩。
  - **台新 國泰航空翱翔鈦金卡**（`taishin-cx.webp`）：國泰航空官網購票「越飛越有哩」最優 NT\$5/哩，海外 NT\$15/哩（綁自扣）。
  - **滙豐 旅人輕旅卡**（`hsbc-travel-light.webp`）：小資免年費門檻入門哩程神卡，國內外 NT\$20/哩無上限。
- **哩程專屬分類、快捷膠囊與哩數精算顯示**（`data/cards.json`、`index.html`、`js/app.js`、`css/style.css`）：
  - 新增 `miles`（「哩程累積」）分類與刷卡神算快捷膠囊 **「🛫 哩程累積 / 機票」**。
  - 哩程卡支援紫色專屬徽章 `🛫 NT$X/哩`；輸入消費金額時自動換算預估累積哩數與等效台幣估值（以 1 哩 ≈ NT\$0.5 保守估算）。
  - 5 張直式真實卡面皆加入 `CONTAIN_FACE_IDS` 完整比例呈現且背景與深淺主題融合。
- **根治手機輸入文字強制縮放問題**（`index.html`、`css/style.css`）：
  - 針對手機與觸控裝置（`@media (max-width: 820px), (hover: none) and (pointer: coarse)`），將所有 `input`、`select`、`textarea` 統一設為 **`font-size: 16px !important`**，避免 iOS Safari 自動放大頁面。
  - 更新 `<meta name="viewport">` 加入 `maximum-scale=1.0, viewport-fit=cover`。

---

## [v2.1] — 2026-12-22（Commit `ebeb5b2`）

### 品牌啟動進場動畫
- **新增「卡片 × 脈動」進入 APP 啟動進場動畫**（`index.html`、`css/style.css`、`js/app.js`）：
  - 自動配合當前純白或深色主題渲染（零閃白、零閃黑），搭配柔和金融藍／翡翠綠極光呼吸光暈。
  - 呈現全新玻璃卡片 APP 圖示彈性浮出、雙層感應脈衝波紋、斜角高光掃掠、金融藍綠漸層 **ECG 心電脈搏 SVG 描繪動畫** 與四芒星點亮，接著品牌字標微升並無縫揭開主畫面錯落入場。
  - 總時長約 `1.2 秒`，支援**輕觸畫面任意處立即略過**、系統無障礙 `prefers-reduced-motion` 設定與防卡死保險計時器。

---

## [v2.0] — 2026-12-20（Commit `f20c89d`）

### 全新品牌 LOGO 設計與 PWA 主畫面圖示統一
- **重新設計 CardPulse 卡脈品牌 LOGO**：
  - 滿版無白邊「深海藍 → 金融寶藍 → 翡翠青綠」現代漸層基底，中央為半透明磨砂玻璃信用卡、香檳金晶片與發光心電脈搏四芒星圖騰。
- **網站頁首 LOGO ＝ 分頁 Favicon ＝ 手機主畫面 APP 圖示 100% 統一**：
  - 產出全套標準 PNG 圖示至 `assets/icons/`：`icon-512.png`、`icon-192.png`、`apple-touch-icon.png`（180×180）、`favicon-64.png`、`favicon-32.png`。
  - 新增 `manifest.webmanifest`（`display: "standalone"`），並於 `index.html` 完整宣告 iOS / Android 主畫面圖示與狀態列設定；`server.py` 補上 `.webmanifest` MIME type。

---

## [v1.4] — 2026-12-20（Commit `4e0347e`）

### 首推卡片視覺精修
- **取消刷卡神算第一張信用卡的藍色外框與藍色漸層底**（列表與卡面網格皆已移除，`css/style.css`），維持全體卡片簡潔一致。
- **加大「👑 最推薦」標籤徽章**：放大字體（`0.88rem`）與內距（`4px 11px`）並加入立體陰影，以徽章作為焦點取代整張藍框。

---

## [v1.3] — 2026-12-20（Commit `7e64ab8`）

### 手機雙欄卡面網格與深淺主題卡面底色同步
- **修正手機介面「卡面網格」未切換為左右兩欄的問題**（`css/style.css`）：
  - 在手機螢幕（`≤ 640px`）將 `.results-grid` 與 `.directory-grid` 明確設為 **`repeat(2, minmax(0, 1fr))`** 左右 2 欄並排（上方滿寬真實卡面＋下方精簡卡名／回饋／操作按鈕），與單欄列表形成清晰區隔且無橫向溢位。
- **卡面圖示背景與系統深淺色主題完全同步**（`css/style.css`、`js/app.js`）：
  - 移除寫死的 `#ffffff`／`#f8fafc` 白底邊框，改採 `var(--bg-card)`（海外計算機列採 `var(--bg-input)`）與 `transparent` 圖片底色，深色模式下自然融合無白框。

---

## [v1.2] — 2026-12-20（Commit `c549b7e`）

### 體驗優化、主題切換修正與介面文案更新
- **取消預設刷卡金額 2,000 元**（`index.html`、`js/app.js`）：
  - 金額欄位預設留空（提示「輸入金額」），未輸入金額時純依回饋率（%）排序；輸入或點選快捷金額後才即時計算 `+NT$` 與上限進度，重設亦清空金額。
- **修正夜間／深色模式下主題切換按鈕失效問題**（`index.html`、`css/style.css`、`js/app.js`）：
  - 加入 `<meta name="color-scheme" content="light dark">` 與對應 CSS `color-scheme` 防止瀏覽器強制反色干擾。
  - 於 `<head>` 同步初始化主題，預設**自動跟隨系統配置（`prefers-color-scheme`）**且隨時點擊按鈕皆可立即雙向切換並記憶偏好。
- **刷卡神算加入「⊞ 卡面網格」切換排列**（`index.html`、`css/style.css`、`js/app.js`）：於排行標題列新增「≡ 精簡列表 / ⊞ 卡面網格」雙檢視切換。
- **海外刷卡淨回饋計算機加入真實實體卡面圖示**（`css/style.css`、`js/app.js`）。
- **介面標題更新**（`index.html`）：
  - 「優惠有效日期倒數」→ **「信用卡權益更新倒數」**。
  - 「大額刷卡最佳拆單建議器」→ **「大額刷卡最佳拆單建議」**。

---

## [v1.1] — 2026-12-19（Commit `b343156`）

### Money101 風格純白高密度改版、精簡功能與首度發布 GitHub Pages
- **Money101 風格清爽純白視覺改版與移除上方醜滑軌**：
  - 預設改採純白卡片 × 淺冷灰底（`#F4F6F9`）、金融藍（`#0070C9`）、翠綠回饋數字與亮橘「官網申辦」按鈕。
  - 重構頂部導覽列為自動優雅換行，徹底消除窄視窗下的水平捲軸並美化全站捲軸。
- **全面導入 17 張台灣熱門信用卡真實官方實體卡面**（保存於 `assets/cards/`，免受外站防盜鏈破圖），涵蓋國泰 CUBE、台新太陽/玫瑰、玉山 Unicard、聯邦吉鶴、富邦 J、永豐 DAWAY / 大戶 / 55688、玉山熊本熊、滙豐 Live+ / 匯鑽、星展 eco、中信 LINE Pay、兆豐 e 秒刷、聯邦賴點、富邦 Costco、玉山 Pi 拍錢包。
- **高密度緊湊排版**：大幅壓縮搜尋列與單張卡片高度，首屏免捲動即可直接比較前 4～5 張神卡；「熱門卡別」預設提供「≡ 精簡列表」並支援「⊞ 卡面網格」切換。
- **精簡介面功能**：依需求移除「我的錢包」分頁／相關記帳按鈕，以及「實用工具」內的「即時更新訂閱源與資料庫備份」卡片。
- **首度發布至 GitHub Pages**：建立公開倉庫 `WinDsLee1021/card-pulse`，啟用 GitHub Pages 公開網址 `https://windslee1021.github.io/card-pulse/`；雲端靜態版點擊「即時更新」會自動同步最新公開台幣匯率（ExchangeRate-API）。

---

## [v1.0] — 2026-12-19

### 初版架構建立
- 建立專案於 `C:\Users\李念臻\OneDrive\桌面\Antigravity\card-pulse`。
- 建置 2026 台灣 17 張熱門信用卡規則資料庫（含消費同義詞搜尋引擎、分段基礎＋加碼上限精算、海外 1.5% 手續費扣除、必搶限量登錄清單與 `.ics` 行事曆匯出、卡片並排 PK 比較、海外刷卡淨回饋計算機、大額刷卡拆單建議）。
- 開發零依賴 Python 3 即時同步後端（`server.py`）與一鍵啟動腳本（`start.bat`），支援即時抓取台灣信用卡新聞 RSS 與最新匯率。
