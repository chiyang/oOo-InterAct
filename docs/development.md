# 本機開發、驗證與部署

[← 回專案首頁](../README.md)

網站使用 Angular，可直接部署到 GitHub Pages。教師在瀏覽器中連接[自己的 Firebase 專案](setup.md)。

## 本機執行

使用 Node.js 22.12 以上的 22.x，或 Node.js 24。

    npm ci
    npm start

開啟 [本機網站](http://localhost:4200)。使用自己的 Firebase 專案時，將 `localhost` 加入該專案的 Firebase Authentication 授權網域。

## 驗證

- `npm test` 驗證公開設定、房間 Key、Drive 帳號核對、分享權限、分段續傳、連結格式與筆跡裁切。
- Firebase CLI 啟動本機模擬器後可用 `npm run test:rules` 驗證 Realtime Database 規則。啟動指令為 `firebase emulators:start --only auth,database --project demo-classpulse`。
- `npm start -- --configuration emulator` 可讓本機 Angular 接到 127.0.0.1 上的 Auth 與 Realtime Database 模擬器。使用專案 ID demo-classpulse、預設的 Firebase authDomain 與 Realtime Database 網址格式。Google Drive 的實際授權用教師自己的 Firebase 專案驗證。
- 修改 `database.rules.json` 後執行 `npm run rules:version`，將產生的版本標記一併提交。若忘記更新，`npm test` 會提醒。工作台只試讀房主專用的空路徑 `oOoInterAct/rulesVersions/<版本>`，不建立資料，也不下載已發布的規則。這項檢查只能辨識版本標記，無法逐條核對自行修改的規則。保留舊版標記可避免舊分頁提示降版。

## 發布到 GitHub Pages

1. 在 GitHub 儲存庫的 **Settings → Pages → Source** 選擇 **GitHub Actions**。
2. 每次推送到預設分支 `main`，GitHub Actions 會安裝相依套件、執行單元測試並建置。測試和建置通過後，自動將 `dist/classpulse/browser` 發布到 GitHub Pages。連續推送時，流程會排隊執行。
3. 開啟部署結果中的網站網址。教師應把實際 Pages 主機名稱加入自己專案的 Firebase 授權網域。Angular 的雜湊路由支援直接開啟與重新整理邀請。

如需手動重新部署，從 **Actions → Publish oOo InterAct to GitHub Pages → Run workflow** 選擇 `main`。本機可用 `npm run build` 產生相同的網站檔案。

## 專案文件

- [開發待辦與驗收進度](../INTERACT_TODO.md)
- [專案規劃](../CLASS_PULSE_PLAN.md)
- [題型與 AI 點評設計](../QUESTION_AI_PLAN.md)
