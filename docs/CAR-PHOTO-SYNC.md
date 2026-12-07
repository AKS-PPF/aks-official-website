# 官網測試站實車照同步

## 本輪結果

照片來源為 `AKS-PPF/color-ppf-car-images` 的 `main`。本輪鎖定
`f6715ba1ec90c464065c066ee5c457f922bab6f6`，18 張公開照片均有對應色號與縮圖。
補入 GTPU-0035、GTPU-0074、GTPU-0334；原有 GTPU-0133 保留。
GTPU-0001 沿用特殊檔名 `test.png`，不以猜測的新檔名取代。
本輪只更新對應單色頁的 `image_car` 一行，未以正式分支整批覆蓋 staging。

## 可執行同步入口

在從最新 `staging` 建立的功能分支執行：

```sh
npm ci --ignore-scripts
node scripts/car-thumbnails.mjs
npm run build:staging
```

第一個同步步驟只解析一次來源 `main` commit 與 Git tree，整批共用同一份快照。
既有 `image_car` 映射優先保留；新照片以完整色號檔名配對。
特殊檔名另記於 `scripts/car-photo-sources.json`，不能唯一配對時停止並要求明確映射。
映射來源消失時也停止，避免靜默撤掉既有完工照。

每張照片的 Git blob SHA 用來判斷新增或替換；下載後再核對 blob。
只有受影響照片重新產生 320／640／960 寬（不放大）的 WebP，使用內容雜湊新路徑。
舊縮圖保留，不覆寫共享原圖庫。相同來源快照重跑不產生時間戳或無關改動。
`CAR_PHOTO_COMMIT` 可指定完整的來源 commit，以重建同一批。

同步寫入下列資料，須隨同正常 staging PR 一起提交：

- `_colors/*.md` 的 `image_car` 欄位。
- `assets/car-thumbnails/` 與 `_data/car_thumbnails.json`。
- `docs/car-photo-snapshot.json` 與 `docs/car-thumbnail-sources.json`。

一般 `build:staging` 執行 `node scripts/car-thumbnails.mjs --locked`，只採用已提交的快照，
不因來源 `main` 後續變動而偷換本次建置版本。縮圖已存在時不重新下載原圖。
Jekyll 依 `image_car` 加上成功建立的縮圖紀錄，把有確認完工照的色號穩定分組在前；
各組內保留原始色號順序。訪客開頁時不逐色查圖，仍每批 16 張，切換才載入完工照。

## 來源 push 觸發與目前限制

本輪新增 `.github/workflows/car-photo-sync.yml`，提供可直接以 `@staging` 呼叫的
`workflow_call` 入口。來源 hook 範本在 `docs/car-photo-source-push.example.yml`：
照片庫一次 push 上傳或替換一批圖片後，呼叫同步流程；排隊中的多批會取處理時最新快照，
只同步有變動的檔案，完成既有建置與安全檢查，產出包含二進位縮圖的 patch artifact。

**來源 hook 尚未安裝，所以現在上傳新照片不會自行觸發官網更新。**
本輪不修改來源圖片庫的 `main`、官網正式 `main`，也不把本機廣泛權限憑證搬進 CI。
此入口本身只需要公開庫讀取權限，不含自動寫入、合併或發布能力。

要接通來源 push → staging 自動更新，還缺：

1. 核准在圖片庫 `main` 安裝範本 workflow，以及允許呼叫此跨庫 reusable workflow。
2. 專用 GitHub App 或限官網庫的 credential：`contents: write`、`pull_requests: write`，
   用於建立同步分支與 PR，並依既有保護規則在 CI 通過後合併至 `staging`。
   若改用 `repository_dispatch` 還需接收端位於預設分支；本輪不採用它，以免修改正式 `main`。
3. 專用 Cloudflare `Cloudflare Pages: Edit` API Token（限所需帳號）與 Account ID，
   將部署限定至 `aks-official-staging`。目前官網 Actions 沒有部署 secrets。

hook 安裝後，先可自動取得 artifact，再用既有 PR 流程套用：

```sh
git apply --index /path/to/car-photo-sync.patch
```

若有衝突，不以整批覆寫解決；從最新 staging 再執行同步即可。
固定網址 `https://aks-official-staging.pages.dev` 只有在正常 PR 合併、建置及 Cloudflare
部署成功後才反映新照片。僅上傳來源圖片、產出 artifact 或通過建置都不代表已發布。
本輪資料由同一個功能 PR 完成合併與部署；正式官網仍須另外核准發布。
