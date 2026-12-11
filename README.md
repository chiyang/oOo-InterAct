# oOo InterAct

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
4. 在活動工作台貼上 Firebase 公開設定，按 **使用 Google 帳號登入**。同一個 Google 視窗會完成登入並請求 Drive 檔案權限（`drive.file`）。
5. 登入後若看到「尚未確認管理權限」，按 **前往設定指南**，直接開啟最後一步 **設定並檢查管理權限**。按 **複製整份規則**，貼到 Realtime Database 的 **Rules** 頁，再按 **Publish**。到 **Data** 頁，在 `classPulse` 底下加字串 `ownerUid`，值填指南顯示的 UID。
6. 回到同一步按 **重新檢查權限**。如果未通過，比對指南中的資料庫網址與 Data 裡的 `ownerUid`。已開通的帳號可從頁首 **設定** 重開指南。

Drive 權杖保存在目前工作台的記憶體中。離開工作台、重新載入頁面或權杖失效後，可按 Google Drive 區塊的 **授權**，以目前登入的 Google 帳號續期。

## 使用房間

- 管理者選擇「匿名訪客」或「Google 登入記名」後開房，分享 QR Code、網址或房間 Key。邀請有效 24 小時，結束房間時停止接受新參與者。按「重新開放房間」可用原邀請續開，邀請效期重新起算，原席位與回覆會保留。同一分頁重新整理後會找回上次查看的房間。若開房中斷，可用原名稱和加入方式重試同一筆請求。
- 從活動工作台上方的「建立房間」開房。可選擇既有課程、輸入新課名或不指定課程。同一門課可開多個房間。選定後，房間詳情使用整個內容區。按「我的房間」可切換房間或按課程篩選。
- 參與者掃 QR Code，或把完整房間 Key 貼到首頁。匿名訪客可在加入時輸入管理者看得到的顯示名稱，留空時使用訪客代號。Google 記名場次會讓管理者看到名稱和電子郵件。
- 管理者可開始、結束房間，並在工作台查看即時在線人數及累計參與紀錄。同一瀏覽器重新整理會沿用登入身分。
- 「我的房間」按建立時間由新到舊顯示，每頁 5 間。可搜尋房名、查看房間狀態，也可把房間移到「已隱藏」並隨時恢復。隱藏設定保存在目前瀏覽器。清單讀取管理者專案的 Firebase Realtime Database 中的 `classPulse/roomIndex`。場次詳情保存在 `classPulse/rooms`。
- 同房間有重複顯示名稱時，工作台和試算表的參與紀錄都會顯示重名識別碼。
- 在房間詳情按「刪除房間」並確認後，會從 Firebase 移除場次、邀請和參與紀錄。已封存的試算表可在 Google Drive 查閱。
- 結束後，按「儲存為 Google Sheets」。每間房間各存一份試算表，位置為 `我的雲端硬碟／活動互動紀錄／課名／房間名稱`。不指定課程的房間收在「未分類」。試算表包含「場次」和「參與紀錄」。已發布活動的房間也會匯出「活動題目」和「活動回覆」。Google 記名參與者的登入電子郵件會出現在參與紀錄和活動回覆中。
- 已封存的房間續開後，再次結束並按「更新原 Google Sheets」，會把舊回覆和續場新增的回覆寫入同一份試算表。

使用課程和 Sheets 封存前，請在 Firebase 發布工作台提供的資料庫規則，並於 Google Cloud 啟用 Drive API 和 Sheets API。

頁首可切換北醫紅褐、靛藍、暮紫與墨綠。預設北醫紅褐採用學校識別規範的網頁參考色 `#8F2827`。選擇會保存在目前瀏覽器。 [北醫大識別系統](https://ismart.tmu.edu.tw/front/Documents/Documents_3/pages.php?ID=308327da388e1557a72eb7ab1550a7994a6881395a0b851d853506174f767d44)

## 題庫與課堂活動

1. 在「題庫」新增分類與題目。切換到「題組」，按「從題庫選題」，跨分類勾選後即可排序並儲存。測驗可設定正解與配分，其餘還有投票、簽到及問答。
2. 開房時可套用題組。上課後也能用「從題組帶入」追加整組或選定的題目。帶入後可在房間內編輯與排序。
3. 在房間列表選定一題發布，也可以用「發布多題表單」把所選題目一次發布。表單共用一個時限。作答開放時可修改這次送出的答案，到時或停止作答後就會鎖定。
4. 在「作答設定」開啟即時進度。作答期間，參與者和投影會在題目上看到完成率進度條，按當下已加入的不重複人數計算。選擇題的選項另顯示即時票數與比例，按該題已作答的人數計算。修改答案會即時更新選項票數。
5. 已發布的項目用灰底呈現，並標記重新開放或重新發布。按該列「查看」可看題目、個別回覆與統計。結果公布後，學生與投影會看到 Plotly.js 直立柱狀圖，柱頂顯示數量，數據明細另列比例。
6. 「重新開放」保留已鎖定的答案，開放未作答的人與表單空白欄位補答。限時會重新倒數。「重新發布」會複製成新輪次供所有人重新作答，詳細資料會顯示原題來源。
7. 從房間開啟「投影畫面」，用同一瀏覽器的管理登入顯示 QR Code、題目、倒數與已公布的結果。

既有管理者可從頁首「設定」開啟指南最後一步「設定並檢查管理權限」，複製並發布新版 Firebase 規則，啟用題庫與活動功能。

## 發布到 GitHub Pages

1. 在 GitHub 儲存庫的 **Settings → Pages → Source** 選擇 **GitHub Actions**。
2. 每次推送到預設分支 `main`，GitHub Actions 會安裝相依套件、執行單元測試並建置。測試和建置通過後，自動將 `dist/classpulse/browser` 發布到 GitHub Pages。連續推送時，流程會排隊執行。
3. 開啟部署結果中的網站網址。教師應把實際 Pages 主機名稱加入自己專案的 Firebase 授權網域。Angular 的雜湊路由支援直接開啟與重新整理邀請。

如需手動重新部署，從 **Actions → Publish oOo InterAct to GitHub Pages → Run workflow** 選擇 `main`。本機可用 `npm run build` 產生相同的網站檔案。

## 驗證

- npm test 驗證公開設定、房間 Key、Drive 帳號核對及上傳重試。
- Firebase CLI 啟動本機模擬器後可用 npm run test:rules 驗證 Realtime Database 規則。啟動指令為 firebase emulators:start --only auth,database --project demo-classpulse。
- npm start -- --configuration emulator 可讓本機 Angular 接到 127.0.0.1 上的 Auth 與 Realtime Database 模擬器。使用專案 ID demo-classpulse、預設的 Firebase authDomain 與 Realtime Database 網址格式。Google Drive 的實際授權用教師自己的 Firebase 專案驗證。
