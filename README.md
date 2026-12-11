# oOo InterAct

Real-time interaction Platform  
Connect. Engage. Interact

適用於課程、演講及其他活動的即時互動工具。Angular 靜態網站可部署在 GitHub Pages。活動管理者使用自己的 Firebase 專案同步房間，並用自己的 Google Drive 保存已結束的場次。

## 本機執行

使用 Node.js 22.12 以上的 22.x，或 Node.js 24。

    npm ci
    npm start

開啟 http://localhost:4200。使用自己的 Firebase 專案時，將 `localhost` 加入該專案的 Firebase Authentication 授權網域。

## 活動工作台一次性設定

**已有專案或換裝置時**，在工作台貼上含 `databaseURL` 的 Firebase Web App 公開設定，按「儲存 Firebase 設定」，再按「使用 Google 帳號登入」。設定會保存在目前瀏覽器。

### 第一次建立專案

1. **在 Google Cloud 建立專案。** 用管理活動的 Google 帳號開啟「新增專案」，輸入名稱並選擇所屬機構或「無機構」。按「建立」後選取新專案，記下專案 ID（Project ID）。[Google Cloud 新增專案](https://console.cloud.google.com/projectcreate)
2. **將 Firebase 加入同一個專案，註冊 Web App。** 用同一帳號開啟 Firebase Console，按「建立專案」，在頁面底部選 **Add Firebase to Google Cloud project**。搜尋剛建立的專案，核對 ID，按 **Open project** 並完成設定。在「專案總覽 → 新增應用程式」選網頁（`</>`），填暱稱並註冊。GitHub Pages 已負責託管網站。[Firebase Console](https://console.firebase.google.com/) · [加入既有 Cloud 專案的官方說明](https://firebase.google.com/docs/projects/use-firebase-with-existing-cloud-project)
3. **啟用 Firebase 登入與即時資料庫。** 在 **Authentication → Sign-in method** 啟用 Google，選好支援信箱並儲存，再啟用 Anonymous。到 **Settings → Authorized domains** 加入工作台的主機名稱。開啟 **Realtime Database → Create Database**，選擇位置及 **Locked mode**，按「啟用」。[Firebase Authentication](https://firebase.google.com/docs/auth/web/google-signin) · [Realtime Database 設定](https://firebase.google.com/docs/database/web/start)
4. **啟用 API 與設定 Google 同意畫面。** 在同一專案啟用 **Google Drive API** 和 **Google Sheets API**。在 **Google Auth Platform** 設定 Branding 與 Audience。若開放個人 Gmail，選 **External**，測試期間將管理帳號與記名測試者加入 **Test users**。在 **Data Access → Add or remove scopes** 加入 `https://www.googleapis.com/auth/drive.file`，讓工作台能保存場次試算表。[API 程式庫](https://console.cloud.google.com/apis/library) · [同意畫面設定](https://developers.google.com/workspace/guides/configure-oauth-consent)
5. **貼上 Firebase 設定，用 Google 帳號登入。** 從 Firebase 的 **Project settings → General → Your apps** 選取 Web App，於 **SDK setup and configuration → Config** 複製 `firebaseConfig`。若缺少 `databaseURL`，從 **Realtime Database → Data** 複製網址補上。在工作台貼上整段設定，按「儲存 Firebase 設定」，再用管理帳號登入並授予 Drive 檔案權限。日後可從頁首「設定」更換專案。
6. **設定並檢查管理權限。** 首次登入時按「前往設定指南」，在最後一步按「複製整份規則」，貼到 **Realtime Database → Rules** 並按 **Publish**。在 **Data** 的 `classPulse/ownerUid` 寫入指南顯示的 UID，型別選字串。回工作台按「重新檢查權限」，看到「已確認管理權限」後即可建立房間。

Drive 權杖保存在目前工作台的記憶體中。離開工作台、重新載入頁面或權杖失效後，可按 Google Drive 區塊的 **授權**，以目前登入的 Google 帳號續期。

## 使用房間

- 管理者選擇「匿名訪客」或「Google 登入記名」後開房，分享 QR Code、網址或房間 Key。邀請有效 24 小時，結束房間時停止接受新參與者。按「重新開放房間」可用原邀請續開，邀請效期重新起算，原席位與回覆會保留。同一分頁重新整理後會找回上次查看的房間。若開房中斷，可用原名稱和加入方式重試同一筆請求。
- 從活動工作台上方的「建立房間」開房。可選擇既有課程、輸入新課名或不指定課程。同一門課可開多個房間。選定後，房間詳情使用整個內容區。按「我的房間」可切換房間或按課程篩選。
- 參與者掃 QR Code，或把完整房間 Key 貼到首頁。匿名訪客可在加入時輸入管理者看得到的顯示名稱，留空時使用訪客代號。Google 記名場次會讓管理者看到名稱和電子郵件。
- 管理者可開始、結束房間，並在工作台查看即時在線人數及累計參與紀錄。同一瀏覽器重新整理會沿用登入身分。
- 房間內的「顯示在線人數」可分別開啟投影畫面與學員等候畫面的計數，兩處預設都關閉。同一個 Google 帳號開啟多個分頁或裝置只算一人，最後一個連線離開才扣除。
- 「我的房間」按建立時間由新到舊顯示，每頁 5 間。可搜尋房名、查看房間狀態，也可把房間移到「已隱藏」並隨時恢復。隱藏設定保存在目前瀏覽器。清單讀取管理者專案的 Firebase Realtime Database 中的 `classPulse/roomIndex`。場次詳情保存在 `classPulse/rooms`。
- 同房間有重複顯示名稱時，工作台和試算表的參與紀錄都會顯示重名識別碼。
- 在房間詳情按「刪除房間」並確認後，會從 Firebase 移除場次、邀請和參與紀錄。已封存的試算表可在 Google Drive 查閱。
- 結束後，按「儲存為 Google Sheets」。每間房間各存一份試算表，位置為 `我的雲端硬碟／活動互動紀錄／課名／房間名稱`。不指定課程的房間收在「未分類」。試算表包含「場次」和「參與紀錄」。已發布活動的房間也會匯出「活動題目」和「活動回覆」。Google 記名參與者的登入電子郵件會出現在參與紀錄和活動回覆中。
- 已封存的房間續開後，再次結束並按「更新原 Google Sheets」，會把舊回覆和續場新增的回覆寫入同一份試算表。

使用課程和 Sheets 封存前，請在 Firebase 發布工作台提供的資料庫規則，並於 Google Cloud 啟用 Drive API 和 Sheets API。

頁首可切換北醫紅褐、靛藍、暮紫與墨綠。預設北醫紅褐採用學校識別規範的網頁參考色 `#8F2827`。選擇會保存在目前瀏覽器。 [北醫大識別系統](https://ismart.tmu.edu.tw/front/Documents/Documents_3/pages.php?ID=308327da388e1557a72eb7ab1550a7994a6881395a0b851d853506174f767d44)

## 題庫與課堂活動

1. 在「題庫」新增分類與題目。切換到「題組」，按「從題庫選題」，跨分類勾選後即可排序並儲存。測驗可設定正解與配分，其餘還有投票、評分、簽到及問答。評分題可選數字或星星，以及 5 級或 10 級。結果會顯示平均評分與各級人數，試算表會將評分匯出為數值。
2. 開房時可套用題組。上課後也能用「從題組帶入」追加整組或選定的題目。帶入後可在房間內編輯與排序。
3. 在房間列表選定一題發布，也可以用「發布多題表單」把所選題目一次發布。表單共用一個時限。作答開放時可修改這次送出的答案，到時或停止作答後就會鎖定。
4. 在「作答設定」開啟即時進度。作答期間，參與者和投影會在題目上看到完成率進度條，按當下已加入的不重複人數計算。選擇題的選項另顯示即時票數與比例，按該題已作答的人數計算。修改答案會即時更新選項票數。
5. 已發布的項目用灰底呈現，並標記重新開放或重新發布。按該列「查看」可看題目、個別回覆與統計。結果公布後，學生與投影會看到 Plotly.js 直立柱狀圖，柱頂顯示數量，數據明細另列比例。
6. 「重新開放」保留已鎖定的答案，開放未作答的人與表單空白欄位補答。限時會重新倒數。「重新發布」會複製成新輪次供所有人重新作答，詳細資料會顯示原題來源。
7. 從房間開啟「投影畫面」，用同一瀏覽器的管理登入顯示 QR Code、題目、倒數與已公布的結果。
8. 在目前題目或表單的「查看」按「結束公布內容」，學員與投影會顯示「等候下一題」。原回覆與統計保留，可再次公布結果或發布下一題。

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
