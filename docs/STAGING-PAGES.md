# 官網 Cloudflare Pages 測試站

- 正式 GitHub Pages 基準：`2718d1ed6934995710defd59bf229f00eeffd77d`，原 `main` 與 DNS 未修改。
- 測試站：https://aks-official-staging.pages.dev/
- 色卡總頁：https://aks-official-staging.pages.dev/pages/color-chart/
- 整合分支：`staging`；功能修改用 `codex/*` 或 `feat/*`。
- 這是獨立 Cloudflare Pages Direct Upload 專案。由同一 Repository 完整建置 Jekyll 後發布；不是另一份手工維護的 HTML。
- 固定網址對應 staging，功能分支發布後有自己的 branch alias 與不可變 deployment URL。GitHub CI 會建置／驗證並保存 `_site` Artifact，**不會自動發布**。發布使用下列腳本及本機 Wrangler 登入；不將 Cloudflare Token 加入一般 CI。

## 建置與發布

使用 Node 24 與 Ruby 3.4+（CI 使用 Ruby 3.4）：

```sh
bundle install
npm ci
npm run build:staging
node scripts/verify-staging.mjs
npx wrangler@4.171.0 login --device
node scripts/deploy-staging.mjs
```

先提交乾淨的功能分支並通過 CI，再發布預覽。確認後 PR 合併 staging，切到 staging、重新建置並執行同一發布腳本。腳本拒絕 main、未提交工作及 Commit 不一致的 Build。不要執行 `wrangler deploy`（Workers），這個專案使用 `wrangler pages deploy`。

Cloudflare 本專案的「production branch」欄位是 staging，只表示 pages.dev 固定測試網址，與正式官網 production 無關。

## 測試站隔離

`_config.staging.yml`、`scripts/build-staging.mjs`：

- 完整建置 448 個 HTML 頁面，所有頁面 noindex/nofollow/noarchive，加上 HTTP X-Robots-Tag 與 robots Disallow。
- 關閉正式 Google Ads／轉換追蹤；站內硬編碼正式網域網址於建置時換成測試站 Origin。
- CSP 阻擋跨網域 fetch、正式表單提交與 iframe。保固查詢／註冊不連正式 API；本輪只驗收公開展示與色卡導覽。
- 排除 CNAME、腳本、來源資料、node_modules 與工具依賴。
- 圖片／字型仍可讀取原公開資源；未修改共享圖片 Repository。
- HTML 重驗快取；來源 Hash 命名的縮圖可以 immutable cache。

## 色卡圖片

- 399 色沿用 Jekyll `_colors`。389 色已有 JPG；缺圖 10 色保留卡片尺寸、色名與詳情連結，不偽造圖片。
- `GTPU-0096` 已核對圖庫 Commit `38c88527...`，對應 JPG 不存在、HTTP 404。
- 原始色卡來源固定 `38c88527bbb22c20224d1a0713d4808a1c796279`；實車圖來源固定 `c78ca99e78b736edb183723d4728ff050485eb05`。
- 新縮圖保存於 `assets/color-thumbnails`／`assets/car-thumbnails`；320／640／960 px、等比例、無裁切、不放大，WebP quality 90、sRGB。
- `_data/*_thumbnails.json` 記錄來源與輸出 SHA-256。`npm run thumbnails` 可以重建，來源暫存在被忽略的 `.cache`；不提交原圖副本。
- 單色詳情頁繼續原圖。列表初次只設定第一張，實車圖只在箭頭或水平觸控時設定。
- 每張圖片載入錯誤最多重試一次；最終失敗隱藏破圖圖示，保留位置、色名與連結。搜尋與分頁不重設重試次數。

## 最小驗收

CI：完整 Jekyll Build、所有縮圖 Hash、399 色、noindex、正式追蹤隔離、秘密字串檢查；Artifact `staging-jekyll-<SHA>` 保留 7 天。

`node scripts/measure-catalog.mjs URL REPORT [smoke]`：390×844、DPR 3、停用瀏覽器快取、15 秒。這是桌面 Chromium 手機視窗量測，不冒稱 iPhone 真機。部署後的 smoke 同時確認初載實車圖為 0、16→32 張、搜尋、實際橫滑及首頁→色卡→單色頁。

iPhone Safari 人工驗收：開色卡總頁，查看雙欄比例與清晰度；上下滑動、搜尋色號及系列、載入更多；橫滑 GTPU-0001 卡片，確認實車圖才出現；點入單色頁查看原圖，再返回列表。
