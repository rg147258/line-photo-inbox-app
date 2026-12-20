# 查新版後端介面

## 離線發行工具的驗證範圍

此測試版尚未指定正式更新來源或公開金鑰。安裝版不查詢外部新版，不會送出問題回報。發行工具只供作者在可信任的電腦使用，和安裝內容分開。

- 準備時，作者指定前版與新版。工具核對建置紀錄、安裝檔的正式檔名、位元組數、SHA-256 與白話更新說明，產生可供作者覆核的五個欄位。只接受較高的三段正式版號。
- 簽章時，重新核對作者已審閱的內容與原檔。私鑰只從本機非互動輸入讀取，不存檔、不回顯。只簽第 1 段既定格式，利用獨立的公開金鑰與原驗證器驗過才輸出。不得覆蓋舊檔，也不連網、執行安裝檔、上傳或發布。
- 驗收時，從新的資料夾只取兩個附件，另用信任的公開金鑰複驗。在本機假站確認後台能查到、核對及下載。換檔、換簽章、變更說明、錯版或大小不合都要擋。使用前須知、後台說明與教學須區分本版、正式啟用後的按鈕及離線更新方式。

## 作者在本機準備一般版附件

目前只開放離線演練。正式公鑰為 `null`，本版後台不會向 GitHub 查新版。下列程序不會開啟線上功能。除非另獲核准，不得使用正式金鑰、建立發行草稿、轉公開或上傳附件。

```text
同一次建置的原檔和紀錄 + 白話說明
  → prepare 產生待審清單 → 作者核對 → sign 離線簽署
  → 只取兩個附件 → verify 獨立複驗 → 停在本機
```

### 現在可重跑的合成測試

在已安裝專案相依套件的專案根目錄，用 Node.js 24 以上執行下列指令。測試只用記憶體中臨時產生的簽章金鑰、合成位元組和本機假站。驗證器通過後只交給測試替身，不會執行 Setup。

```bat
node --test test/photo-inbox-release-author.test.mjs test/photo-inbox-release-package.test.mjs
```

### 核准發行後的準備工作

1. 先確認核准的提交、版本與完整安裝、失敗還原測試。取回**同一個**一般版建置工作實際驗過的原始安裝檔與 `build-版本.json`，另外核對可信紀錄上的 SHA-256。現行 `installer-e2e.yml` 的證據排除了 `packages/`。只有報告或自行重打的檔案時就停下，不能把兩者拼成一組。
2. 在離線電腦上，使用專案外、未同步且只有作者能寫的空白本機資料夾。需支援硬連結，以便完整寫入後才建立目的檔名，舊檔不會被覆蓋。放入下表三個檔案。先核對工具原始碼，完整性不明就不要交付簽章輸入。
3. 信任的 Ed25519 公開金鑰要另外取得，放在附件資料夾外，使用 SPKI PEM 格式。公鑰不得從待驗的附件或清單取用。未內建公鑰期間只供離線核對，正式內建後還須與程式中的公鑰一致。作者端的參數無法改變後台的公鑰或下載位置。

| 一般版輸入 | 核對重點 |
| --- | --- |
| `LINEPhotoInbox-版本-Setup.exe` | 保留原名和大小寫，不能用 ZIP 或改名的舊檔。單一附件必須小於 2 GiB。 |
| `build-版本.json` | 取自 `build.mjs`。版號、檔名、位元組數、上限與 SHA-256 都須相符。保留原始內容。 |
| `release-notes.txt` | 用 UTF-8 寫兩三行使用者看得懂的變更。會統一為 LF 並去掉首尾空白，最多 2,000 個 Unicode 碼位。內容會公開，須人工確認不含個資、機密或內部路徑。 |

**D 槽獨立模式不適用。** `LINEPhotoInbox-版本-D-Setup.exe` 和 `build-版本-D.json` 只走相符的專用包。即使更名，工具也會拒絕標有 `layout`（含 `independent-d-v1`）或 `driveSource` 的紀錄。不可刪改建置欄位。一般版剛好裝在 D 槽仍屬一般版，請看安裝模式。

### 三個離線步驟

以下為 Windows 命令提示字元範例，版號沿用合成測試，路徑均為示意。工具直接使用 Node.js 內建模組。`--current` 是已確認的前一個正式版，`--version` 是這次核准的較高版號，兩者都用三段十進位數字，不加 `v`、前置零或測試版後綴。

**一、產生清單。** 只寫入 `release-review.json`。請打開核對五個欄位，逐一與本次核准的來源及發行說明比對，再比對畫面列出的清單 SHA-256。兩個摘要用途不同，清單摘要涵蓋更新文字，安裝檔摘要只識別安裝檔。

```bat
node tools\release.mjs prepare --current=0.5.9 --version=0.5.10 --dir="D:\Release\work"
```

**二、由發行人本人離線簽署。** `--review` 只填上一步審閱過的 64 碼清單摘要。以下 `<` 是由命令提示字元直接接入本機受保護來源的標準輸入，私鑰內容不進命令列。也可由可信的本機金鑰保管工具透過專用管線提供單一 Ed25519 PKCS#8 PEM。若原本加密，僅在可信的保管工具中解鎖後直送，勿另存明文檔或貼到終端機。沒有安全的輸入來源就停下。

```bat
node tools\release.mjs sign --current=0.5.9 --version=0.5.10 --dir="D:\Release\work" --public-key="X:\Trusted\release-public.pem" --review=已核對的清單摘要 < "X:\Offline\signing-input.pem"
```

私鑰由本人產生與保管，本工具不產生、不保存。私鑰內容不得進入聊天、命令列參數、環境變數、剪貼簿、專案、工作單、CI 或紀錄檔。不要把簽署命令放進自動化流程。清單有異動、金鑰不符或輸出同名時，停止並查原因。若要更正，保留舊資料夾並在新資料夾從頭審閱。

簽署內容依序為 `version`、`filename`、`size`、`sha256`、`notes`，以 `JSON.stringify` 的緊湊 UTF-8 位元組交給 Ed25519 簽署。加入標準 Base64 的 `signature` 後，整份資訊檔不得超過 32 KiB。工具會呼叫後台原有的 `verifySignedUpdate` 複驗檔案與簽章，通過才寫入 `release-manifest.json`。這項發行簽章不取代 Windows 的程式簽章。

**三、複驗成對附件。** 另開空白資料夾，只放 `LINEPhotoInbox-0.5.10-Setup.exe` 和 `release-manifest.json`。下列指令只讀檔。通過後再比對版號、檔名、大小、SHA-256 與核准紀錄。工具無法替作者判斷 CI 來源是否可信或全部驗收是否完成。

```bat
node tools\release.mjs verify --current=0.5.9 --version=0.5.10 --dir="D:\Release\pair" --public-key="X:\Trusted\release-public.pem"
```

### 正式放行另行確認

- 對外發行前應核對程式及預計公開的所有內容，由專案負責人確認。正式公鑰、Windows 實機更新與還原、舊版持續收件、設定與照片保留、安裝包及 CI 紀錄無機密都要另驗。
- 獲准後先建草稿，標籤對應相同版號，例如 `v0.5.10`。僅附上已複驗的兩個檔案。取回草稿附件再用 `verify` 核對，確認標籤、版本和更新文字一致，才可發布為正式版。不附建置紀錄、待審清單、工具或任何金鑰。
- 若採不可變更發行，發布後不得換檔或換標籤。發現問題請發更高版號修正版，不要求使用者退版。私鑰遺失或更換時，須以可信的手動安裝方式交付含新公鑰的版本。
- 0.5.4 和更早版本，以及像本版這樣未啟用線上更新的版本，都要先手動安裝一次已啟用的版本。公司離線環境仍可使用管理員事先核定的本機更新包。使用者操作請見 [隨包須知](../../photo-inbox/installer/使用前須知.txt) 與 [教學第 49～50 頁](tutorial/LINE拍照收件小幫手_教學.pdf#page=49)。

依據為 [Node.js 簽章介面](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptosignalgorithm-data-key-callback)、[GitHub 發行附件大小](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) 和 [不可變更發行](https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/immutable-releases)。

## 查詢介面

後台主程序以 `createReleaseChecker({root, currentVersion, now})` 建立一個查詢實例。`root` 是既有、僅程式與受授權管理者可寫的本機資料目錄。`currentVersion` 使用程式目前的正式版號。`now` 可省略，預設使用 `Date.now`，單位為毫秒。

| 呼叫 | 行為 |
| --- | --- |
| `await checker.check()` | 後台開啟時在背景呼叫。自動檢查預設開，關閉時介面可省略這個呼叫。距上次查詢未滿 24 小時就使用快取，重開後台也適用。 |
| `await checker.check({manual: true})` | 手動檢查可提早查。進行中的查詢共用結果，完成後至少等 30 秒，伺服器要求等更久時以它為準。等待期間回上次結果。 |
| `await checker.ignoreVersion(version)` | 略過目前已核對的這一版。回 `true` 表示已存檔。版號已過期或寫入失敗時回 `false`，寫入失敗仍會在本次後台執行期間生效。 |

| `status` | `message` | 附帶欄位及呈現方式 |
| --- | --- | --- |
| `disabled` | 新版查詢未啟用 | 正式公開金鑰尚未設定。 |
| `current` | 已是最新 | 正式發行沒有可提示的較新版本。 |
| `available` | 有新版 | `version`、`notes`。顯示新版提示。 |
| `ignored` | 這版先不要 | `version`。隱藏這版的自動提示。手動查仍回 `available`。 |
| `unavailable` | 現在查不到新版，稍後再試 | 手動查詢可顯示這句，自動查詢可安靜略過。 |

`notes` 是外部文字，最多 2,000 個 Unicode 碼位。介面請用 `textContent` 或框架內建的文字跳脫來顯示。

發行附件固定命名為 `release-manifest.json`，內容沿用第 1 段的簽章格式。以下為正式啟用後的預定限制。這份原始碼沒有正式位置，測試使用保留網域與本機假站。經授權啟用後，正式查詢先讀 `api.github.com` 上本專案的最新發行資料，再讀 `github.com` 上該正式標籤的資訊檔。資訊檔可經 HTTPS 轉往 `release-assets.githubusercontent.com` 的 GitHub 發行附件路徑。每次轉址都重新核對。整次請求上限 5 秒，發行資料上限 256 KiB，資訊檔上限 32 KiB。403／429 未帶有效等候時間時先等 1 小時。
