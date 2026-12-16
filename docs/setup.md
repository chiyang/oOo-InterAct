# 活動工作台一次性設定

[← 回專案首頁](../README.md)

使用[活動工作台](https://chiyang.github.io/oOo-InterAct/#/teacher)的教師需要自己的 Google 帳號和 Firebase 專案。學員只需使用老師提供的房間邀請。

[第一次建立專案](#第一次建立專案) · [更新資料庫規則](#更新資料庫規則) · [教師登入與授權](#教師登入與授權) · [Google Drive 資料夾](#google-drive-資料夾)

**已有專案或換裝置時**，在工作台展開「Firebase Web App 公開設定」，貼上含 `databaseURL` 的設定，按「儲存 Firebase 設定」，再按「使用 Google 帳號登入」。設定會保存在目前瀏覽器。

## 第一次建立專案

1. **在 Google Cloud 建立專案。** 用管理活動的 Google 帳號開啟「新增專案」，輸入名稱並選擇所屬機構或「無機構」。按「建立」後選取新專案，記下專案 ID（Project ID）。[Google Cloud 新增專案](https://console.cloud.google.com/projectcreate)
2. **連結 Firebase、建立資料庫並註冊 Web App。**
   1. 用同一帳號開啟 [Firebase Console](https://console.firebase.google.com/)，按「建立專案」，在頁面底部選 **Add Firebase to Google Cloud project**。核對專案 ID，按 **Open project** 並接受條款。使用[免費額度](https://aistudio.google.com/docs/billing)時，請維持 Spark，不連結 Cloud Billing 帳單帳戶。[加入既有 Cloud 專案的官方說明](https://firebase.google.com/docs/projects/use-firebase-with-existing-cloud-project)
   2. 開啟 **Realtime Database → Create Database**，選擇位置及 **Locked mode**，按「啟用」。[Realtime Database 設定](https://firebase.google.com/docs/database/web/start)
   3. 回到「專案總覽」，選「新增應用程式 → 網頁（`</>`）」，填寫暱稱並註冊。使用 GitHub Pages 時可略過 Firebase Hosting 與 SDK 安裝說明。
3. **啟用 Firebase 登入並取得網頁設定。**
   1. 在 **Authentication → Sign-in method** 啟用 Google，選好支援信箱並儲存，再啟用 Anonymous。到 **Authentication → Settings → Authorized domains** 加入工作台的主機名稱。[Firebase Authentication](https://firebase.google.com/docs/auth/web/google-signin)
   2. 在 **Project settings → General → Your apps** 選取 Web App，開啟 **SDK setup and configuration → Config**。保留這個分頁，接下來會用到 `firebaseConfig` 裡的專案 ID 和金鑰。
4. **啟用 Drive、Sheets、Gemini 與 Cloud Resource Manager API，設定登入授權。** 在 Google Cloud 選取與 Firebase 相同的專案，核對 `projectId`。
   1. **檢查網頁金鑰。** 在 [API 和服務 → 憑證](https://console.cloud.google.com/apis/credentials) 找到與 `apiKey` 相符的 Browser key。在「API 限制」選「限制金鑰」，只保留 [Firebase 所需的 API](https://firebase.google.com/docs/projects/api-keys#faq-required-apis-for-restricted-firebase-api-key)，**不要勾選 Gemini API**。如有變更，按「儲存」。
   2. **啟用專案服務。** [開啟四項 API 的啟用頁面](https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com,sheets.googleapis.com,generativelanguage.googleapis.com,cloudresourcemanager.googleapis.com)，確認專案後按「啟用」。也可分別開啟 [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com)、[Google Sheets API](https://console.cloud.google.com/apis/library/sheets.googleapis.com)、[Gemini API](https://console.cloud.google.com/apis/library/generativelanguage.googleapis.com) 和 [Cloud Resource Manager API](https://console.cloud.google.com/apis/library/cloudresourcemanager.googleapis.com)。顯示「管理」的項目已啟用。
   3. **設定同意畫面。** 在 [Google Auth Platform](https://console.cloud.google.com/auth/overview) 按「開始設定」（Get started），或開啟「品牌」（Branding），填寫應用程式名稱、支援與聯絡信箱。[同意畫面設定](https://developers.google.com/workspace/guides/configure-oauth-consent)
   4. **選擇登入對象。** 在 Audience 選機構內部（Internal）或對外開放（External）。使用個人 Gmail 時選 External，測試期間將管理帳號及記名測試者加入 Test users。
   5. **設定教師登入權限。** 在 **Data Access → Add or remove scopes** 加入以下三項並儲存。教師登入時會一併申請，學員登入時不會要求這些權限。
      - `https://www.googleapis.com/auth/drive.file` 用於題目圖片和課堂試算表。
      - `https://www.googleapis.com/auth/cloud-platform.read-only` 用於[檢查 Google Cloud 專案用量權限](https://cloud.google.com/resource-manager/reference/rest/v1/projects/testIamPermissions)。
      - `https://www.googleapis.com/auth/generative-language.retriever` 用於 [Gemini](https://aistudio.google.com/docs/oauth)。
5. **貼上 Firebase 設定，用 Google 帳號登入。** 回到 Firebase 的 Config 分頁，複製整段 `firebaseConfig`。若缺少 `databaseURL`，從 **Realtime Database → Data** 複製網址補上。展開工作台的「Firebase Web App 公開設定」，貼上整段設定，按「儲存 Firebase 設定」，再按「使用 Google 帳號登入」，選擇管理帳號並一併授權 Drive 與 Gemini。日後可從頁首「設定」再次展開這一欄，切換專案。
6. **設定並檢查管理權限。** 首次登入時按「前往設定指南」，在「設定並檢查管理權限」按「複製整份規則」，點選「資料庫規則」旁的網址，在 **Realtime Database → Rules** 貼上並按 **Publish**。在 **Data** 的 `oOoInterAct/ownerUid` 寫入指南顯示的 UID，型別選字串。回工作台按「重新檢查權限」，看到「已確認管理權限」後即可建立房間。

設定完成後，可以[建立第一間房間](classroom.md#建立房間)。

## 更新資料庫規則

工作台在確認管理權限及恢復連線時，會自動檢查目前版本的規則。看到「請更新 Firebase 資料庫規則」時，按「複製整份規則」與「開啟 Firebase 規則」，在該資料庫貼上並發布。如有自訂規則，請先合併。切回工作台會自動重查，也可以按「重新檢查」。不必更改管理者 UID 或重新授權 Google。

一般投票、測驗與多題表單沿用原有的作答格式。教師發布題目時，系統會確認該 Firebase 專案是否支援額外的計時欄位。更新規則後，新發布的題目會開始記錄額外的計時資料。分組限時競答需要新版規則。

既有專案改用 `oOoInterAct` 根節點時，請從頁首「設定」開啟「設定並檢查管理權限」，發布新版 Firebase 規則，並將房主 UID 寫入 `oOoInterAct/ownerUid`。舊節點的課程、題庫和房間不會自動移轉。已封存的試算表仍保留在 Google Drive，工作台不會自動接續使用舊標記的封存檔。

## 教師登入與授權

[使用 Google 帳號登入](https://firebase.google.com/docs/auth/web/google-signin)時，工作台會核對 Drive 帳號，確認房主後再檢查 Google 帳號與專案用量權限。登入及補授權都不會把作答交給 AI，也不會生成內容。「Gemini 專案已驗證」表示帳號可使用專案額度，實際模型權限與用量仍須在生成時確認。

- 在同一個工作台內切換房間、上傳圖片、封存試算表及執行 AI 評分與點評都能沿用有效授權。每次 AI 任務開始前仍會重新核對房主、Google 帳號與專案權限。
- 工作台只在當前頁面記憶體保留 [Google 短效存取權杖](https://developers.google.com/identity/oauth2/web/guides/use-token-model)。重新載入、另開分析頁或授權過期後，若仍已登入，可按「授權 Drive 與 Gemini」一次補授權。題目上若顯示「授權並點評」或「授權並繼續點評」，也可以直接從該題補授權。登出或切換專案會清除舊授權。
- 兩項服務分別顯示狀態。缺少 Gemini 專案權限時仍可使用已授權的 Drive。缺少 Drive 權限時仍可執行已授權的純文字點評與評分，需讀取 Drive 圖片的題目須先補授權。

## Google Drive 資料夾

同一個 Firebase 專案在「我的雲端硬碟」共用一個「oOo InterAct」主目錄。第一次存檔時建立需要的子資料夾。資料夾請保持私人，題目圖片的分享範圍可逐張指定。

| 子資料夾 | 內容 |
|---|---|
| 教學資料備份 | 在工作台開啟「題庫與題組」，按頁首的「備份教學資料」。每次建立一份以台北時間命名的 JSON 檔，保存課程、題庫分類、題目、三層 AI 指示、題組和題目順序。保留圖片連結，不複製原圖，也不含房間與學員資料。 |
| 題目圖片 | 教師上傳的圖片。貼上現有連結時，原檔位置不變。 |
| 活動互動紀錄 | 依課程分資料夾，每間房間一份 Google Sheets。沒有課程的房間放在「未分類」。 |

請先發布工作台提供的新版資料庫規則。平台不會搬移或合併舊資料夾。教學資料目前支援手動備份，尚未提供自動備份或匯入還原。

想備份教學資料，請開啟「題庫與題組」。若要保留學員的作答，請在房間結束後[將活動紀錄儲存為 Google Sheets](results.md#儲存活動紀錄)。
