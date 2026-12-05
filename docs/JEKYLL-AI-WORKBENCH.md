# 官網 Jekyll 接入 AI 工作台：2026-12-05 施工規格

本輪僅在 `aks-official-staging.pages.dev` 發布。使用者已更新規格：不新增「已選」小字、標籤或按鈕；全部操作驗收留給使用者，不跑自動上傳／生成驗收或製作驗收報告。維持既有必要建置與 CI，不發起付費生成、不修改正式 main、DNS、Railway 部署、金鑰、資料庫或生成政策。

## 入口與畫面

- 共用單色頁的紅色按鈕改為「用這個顏色試換」，同頁導向 `/pages/ai-preview/?color=<page.code>`。
- 不帶色號先顯示 AI 開始頁；主按鈕立即進工作台。明確帶入單色參數直接顯示工作台；無效、重複或多色色號不靜默替換。
- 首次選色採既有紅底、紅框、色名；後段色號依原順序建立至所在批次，只定位 `color-scroll` 一次。縮圖進入清單可視附近才賦予 src，不為定位下載整份色庫。
- 上傳保留當前選色，不自動開確認彈窗。將同一個既有 `generate` 按鈕在有照片且彈窗關閉時呈現在圖片操作區下方；打開色卡彈窗時回到原位置，原付費確認 handler 完整保留。
- Jekyll 使用原生桌機導覽與手機 Logo／漢堡選單，移除工作台自有頁首。工作台容器依原生頁首實測高度配置；手機保留色球獨立捲動、搜尋鍵盤處理及頁首收合。
- 原工作台字型、字級、間距與排列由受控版 CSS 保留；僅替換 selector scope、資產路徑與外部頁首容器。新視覺只出現在開始頁：現有公開 AKS 完工照、黑白紅配色、立即可操作 CTA、下方輕量浮現與 reduced-motion。

## 受控來源與邊界

- 公開前端來源：`AKS-PPF/aks-ai-platform` staging commit `31d742908264f016edeed3f4e6623b91d7aec821`（包含最新字型／輪播調整）。公開檔案在 `assets/ai-workbench/`；主畫面抽成 `_includes/ai-workbench.html`。不將伺服器、環境設定或使用者照片引入官網。
- 整合變更限於 `app.js` 的頁首容錯／展示事件、`catalog-ui.js` 的首次定位與縮圖時機、`api-adapter.js` 的無色號開始入口；`workbench-layout.js` 繼續控制原生頁首的收合狀態。
- `scripts/scope-ai-workbench.mjs` 從受控 `style.css` 產生 `scoped.css`，限定工作台 selector，使用獨立字型 family 別名，避免覆蓋官網導覽或其他頁面。
- Pages Advanced Worker `scripts/ai-staging-worker.js` 由 staging build 放入 `_worker.js`，僅 `/api/*` 請求經代理。上游固定為 `https://aks-ai-web-staging-staging.up.railway.app`。
- 代理只允許消費者路由與方法，先驗證本站 Origin／Fetch Metadata，再轉送；拒絕管理路由，不傳送管理 Cookie 或任意 Authorization。匿名 Session 是本站的 host-only Cookie，與 Railway 網域的既有 Cookie 分開，不複製既有照片授權。
- API／Session／受保護圖片一律 private no-store；不使用共用快取，不跟隨上游轉址，不重送請求。保留上游 Owner／Family、限流、明確付費確認、requestId 去重與 unknown 查詢流程。
- 開始頁、選色定位、上傳與展示事件均不呼叫生成。只有使用者明確按原 `generate` 按鈕才走原 confirmation/submission 流程。

## 交付

沿用同一整合分支 `codex/jekyll-ai-workbench`，合併至 staging 並發布現有 Pages 測試站；完成只交付 AI 開始頁及 GTPU-0005 單色頁兩個人工驗收連結。本輪不對正式官網發布。
