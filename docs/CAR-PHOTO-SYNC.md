# 官網測試站實車照同步

## 本輪結果

照片來源為 `AKS-PPF/color-ppf-car-images` 的 `main`。本輪鎖定
`f6715ba1ec90c464065c066ee5c457f922bab6f6`，18 張公開照片均有對應色號與縮圖。
補入 GTPU-0035、GTPU-0074、GTPU-0334；原有 GTPU-0133 保留。
GTPU-0001 原先使用 `test.png`。自照片庫 `70e3c2a` 已有正式檔名 `GTPU-0001.jpg`，後續同步固定採用此檔案。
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

## 自動觸發與發布

圖片庫 `AKS-PPF/color-ppf-car-images` 的
`.github/workflows/notify-website-staging.yml` 呼叫官網
`.github/workflows/car-photo-sync.yml@staging`。入口檔案的相同副本保留於
`docs/car-photo-source-push.example.yml`。

來源 `main` 一次 push 新增或替換 JPG／JPEG／PNG／WebP 後自動觸發；大小寫副檔名都支援。
同一流程序列處理多批，取執行時的最新圖片庫快照，避免較舊事件覆蓋較新照片。
只有來源庫 `main` 的 push 或手動 workflow_dispatch 能啟動這個發布入口。

流程會：

1. 從官網最新 `staging` 同步照片資料，僅允許對應照片欄位、縮圖與來源清單變更。
2. 建立獨立照片同步分支與以 `staging` 為目標的 PR。
3. 等該 PR 精確 head commit 的既有 `staging-site.yml` 成功，再合併；不略過分支保護。
4. 等合併後 staging 的既有 CI 成功，建置同一 commit，沿用發布腳本部署。
5. 核對固定網址的 `staging-build.json` 與部署 commit 一致。

流程硬性限定官網 repository、`staging` 分支與 Cloudflare Pages 專案
`aks-official-staging`。不修改官網 `main`、正式網域、DNS 或 Railway，不執行生成。
無照片差異時不建立空 commit／空 PR，可重用目前 staging 完成建置與發布。

固定網址只有在合併、CI、建置及 Cloudflare 發布成功後才反映新照片。
單純完成圖片庫上傳還不代表測試站已更新；一般需等待該次 Actions 執行完成。

## 憑證設定

跨庫 reusable workflow 的執行環境屬於來源圖片庫，所以專用憑證放在
[圖片庫 Settings → Secrets and variables → Actions](https://github.com/AKS-PPF/color-ppf-car-images/settings/secrets/actions)，
不用複製任何本機登入憑證。

| 類型 | 名稱 | 設定 |
| --- | --- | --- |
| Repository secret | `WEBSITE_STAGING_TOKEN` | Fine-grained GitHub PAT，只選 `AKS-PPF/aks-official-website`；Contents 與 Pull requests 為 write、Actions 為 read。 |
| Repository secret | `CLOUDFLARE_API_TOKEN` | Cloudflare custom API token，Account → Cloudflare Pages → Edit，限定測試站所在帳號。 |
| Repository variable | `CLOUDFLARE_ACCOUNT_ID` | 測試站所在的 Cloudflare Account ID，已由維護者設定。 |

權杖只能直接存入 Secrets，不寫在 repository、聊天或建置產物中。若設定到期日，須在到期前於同名 Secret 更新。
GitHub PAT 的授權範圍是指定 repository；Cloudflare Pages Edit 的授權範圍是指定帳號。
實際更新與發布目的地另外由程式固定限制，不由事件 payload 或照片檔名指定。

官方設定說明：[GitHub PAT](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)、
[Cloudflare Pages CI](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/)。

## 失敗與重跑

圖片映射不明、來源缺檔、授權失效、CI 失敗或 staging 在處理期間前進時，流程停止，
不跳過檢查、不覆寫正式分支。修正問題後，到
[圖片庫 Actions](https://github.com/AKS-PPF/color-ppf-car-images/actions/workflows/notify-website-staging.yml)
選 `Run workflow`，分支維持 `main`。新一輪從最新 staging 重新同步，保持批次可重跑。

正式官網發布仍須使用者另行核准。
