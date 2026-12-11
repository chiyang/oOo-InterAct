# oOo Interact

Real-time interaction Platform  
Connect. Engage. Interact

適用於課程、演講及其他活動的即時互動工具。Angular 靜態網站可部署在 GitHub Pages。活動管理者使用自己的 Firebase 專案同步房間，並用自己的 Google Drive 保存已結束的場次。

## 本機執行

使用 Node.js 22.12 以上的 22.x，或 Node.js 24。

    npm ci
    npm start

開啟 http://localhost:4200。若使用自己的正式 Firebase 專案測試，在該專案允許實際使用的本機網域與 OAuth 來源。

## 活動工作台一次性設定

1. 用自己的 Gmail 登入 [Google Cloud Console](https://console.cloud.google.com/)，在自己的專案啟用 **Google Drive API** 和 **Google Sheets API**。如果專案還沒加入 Firebase，在 [Firebase Console](https://console.firebase.google.com/) 選「建立專案」，再從頁面底部選 **Add Firebase to Google Cloud project**，選取原有的 Google Cloud 專案。
2. 在 Firebase Authentication 啟用 **Google** 和 **匿名**，加入網站的授權網域。本機填 `localhost`，GitHub Pages 填站點的主機名稱。管理者登入使用 Firebase Google 提供者所設定的 OAuth 用戶端。OAuth 同意畫面在測試模式時，把管理帳號加入測試使用者。
3. 建立 Realtime Database 並選 **Locked mode**。註冊 Firebase Web App 時，Firebase 託管保持未勾選。從專案設定的 Web App 複製 `firebaseConfig`，確認包含即時資料庫的 `databaseURL`。
4. 在活動工作台貼上 Firebase 公開設定，按 **使用 Google 登入**。同一個 Google 視窗會完成登入並請求 Drive 檔案權限（`drive.file`）。
5. 展開 **設定並檢查管理權限**，按 **複製整份規則**。貼到 Realtime Database 的 **Rules** 頁，再按 **Publish**。到 **Data** 頁，在 `classPulse` 底下加字串 `ownerUid`，值填管理權限區塊中的 UID。已開通的帳號可從頁首 **設定** 找到這個區塊。
6. 回工作台按 **重新檢查權限**。如果未通過，比對管理權限區塊中的資料庫網址與 Data 裡的 `ownerUid`。

Drive 權杖保存在目前工作台的記憶體中。離開工作台、重新載入頁面或權杖失效後，可按 Google Drive 區塊的 **授權**，以目前登入的 Google 帳號續期。

## 使用房間

- 管理者選擇「匿名訪客」或「Google 登入記名」後開房，分享 QR Code、網址或房間 Key。邀請有效 24 小時，結束房間時停止接受新參與者。同一分頁重新整理後會找回上次查看的房間。若開房中斷，可在該分頁用原名稱和加入方式重試同一筆請求。
- 建立房間時可選擇既有課程、輸入新課名或不指定課程。同一門課可開多個房間。從「我的房間」可按課程篩選。
- 參與者掃 QR Code，或把完整房間 Key 貼到首頁。匿名訪客可在加入時輸入管理者看得到的顯示名稱，留空時使用訪客代號。Google 記名場次會讓管理者看到名稱和電子郵件。
- 管理者可開始、結束房間，並在工作台查看即時在線人數及累計參與紀錄。同一瀏覽器重新整理會沿用登入身分。
- 「我的房間」按建立時間由新到舊顯示，每頁 5 間。可搜尋房名、查看房間狀態，也可把房間移到「已隱藏」並隨時恢復。隱藏設定保存在目前瀏覽器。清單讀取管理者專案的 Firebase Realtime Database 中的 `classPulse/roomIndex`。場次詳情保存在 `classPulse/rooms`。
- 同房間有重複顯示名稱時，工作台和試算表的參與紀錄都會顯示重名識別碼。
- 在房間詳情按「刪除房間」並確認後，會從 Firebase 移除場次、邀請和參與紀錄。已封存的試算表可在 Google Drive 查閱。
- 結束後，按「儲存為 Google Sheets」。每間房間各存一份試算表，位置為 `我的雲端硬碟／活動互動紀錄／課名／房間名稱`。不指定課程的房間收在「未分類」。試算表包含「場次」和「參與紀錄」兩個工作表，從房間詳情可直接開啟。

使用課程和 Sheets 封存前，請在 Firebase 發布工作台提供的資料庫規則，並於 Google Cloud 啟用 Drive API 和 Sheets API。

頁首可切換北醫紅褐、靛藍與暮紫。預設北醫紅褐採用學校識別規範的網頁參考色 `#8F2827`。選擇會保存在目前瀏覽器。 [北醫大識別系統](https://ismart.tmu.edu.tw/front/Documents/Documents_3/pages.php?ID=308327da388e1557a72eb7ab1550a7994a6881395a0b851d853506174f767d44)

## 發布到 GitHub Pages

1. 在 GitHub 儲存庫的 **Settings → Pages → Source** 選擇 **GitHub Actions**。
2. 於預設分支執行 **Actions → Publish oOo Interact to GitHub Pages → Run workflow**。流程會執行單元測試，建置並發布 `dist/classpulse/browser`。本機可用 `npm run build` 產生相同目錄。
3. 開啟部署結果中的網站網址。教師應把實際 Pages 主機名稱加入自己專案的 Firebase 授權網域。Angular 的雜湊路由支援直接開啟與重新整理邀請。

## 驗證

- npm test 驗證公開設定、房間 Key、Drive 帳號核對及上傳重試。
- Firebase CLI 啟動本機模擬器後可用 npm run test:rules 驗證 Realtime Database 規則。啟動指令為 firebase emulators:start --only auth,database --project demo-classpulse。
- npm start -- --configuration emulator 可讓本機 Angular 接到 127.0.0.1 上的 Auth 與 Realtime Database 模擬器。使用專案 ID demo-classpulse、預設的 Firebase authDomain 與 Realtime Database 網址格式。Google Drive 的實際授權用教師自己的 Firebase 專案驗證。
