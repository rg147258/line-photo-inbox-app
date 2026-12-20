# Windows 安裝與維護

v1.0.0 正式版請從完整解壓的 Choose.exe 選擇模式。登入版僅限新裝，請參閱隨包教學第 23～25 頁。以下單一安裝檔與服務維護說明供開機版使用，並不代表實機驗收通過。

單一 `LINEPhotoInbox-版本-Setup.exe` 使用 Windows .NET Framework 原生精靈，內嵌 Node、Electron、cloudflared、產品程式、使用前須知與 `LINE拍照收件小幫手_教學.pdf`。精靈第 2 頁與安裝後後台均交由 Windows 系統預設 PDF 程式開啟該檔；第 1 頁的須知行為不變。

一般使用者雙擊精靈，完成十頁設定。權限提升由 Windows 的 administrator manifest 處理；第一頁先唯讀檢查實體父目錄至根目錄，沒有安裝或服務權限時停止，不要求使用者改執行原則或輸入指令。

同一台電腦已有受信任安裝紀錄時，一般模式雙擊新版 `Setup.exe` 會自動改走兩步更新畫面：確認更新 → 完成。畫面顯示更新前、更新後版本，不進首次安裝十頁精靈，也不讀回或要求重填 LINE 金鑰。既有 `config.json`、DPAPI 憑證、SQLite、佇列與收件資料沿用下列交易快照及回滾機制；失敗時以中文顯示固定原因代碼並保留或還原舊版。

若受保護的 `install-location.json` 還在、但 `active.json`／`.previous` 不在，Setup 會辨識為「重新安裝」，不冒充更新。保留設定與 DPAPI 金鑰都可讀時，只顯示重新安裝確認與完成，不要求重貼；金鑰檔遺失、被刪除或無法解密時，畫面明示「金鑰不見了，請重新貼上」，只顯示兩個遮罩金鑰欄位，其他設定與資料沿用。設定損壞或讀不到時，會先用中文說明，再退回首次安裝精靈。安裝核心會再次驗證可解密金鑰，沒有金鑰不得完成。

## D 槽獨立模式（#44，隔離驗證候選）

只供開發驗證。安裝、移除、掛載及系統變更未放行。一般版行為見後續章節。

```text
受保護的 HKLM 身分登記
    |-- Windows Program Files\LINEPhotoInbox.Volume\Disk\  --> 原 D 槽
    +-- D:\LINEPhotoInbox\
        |-- App\           程式版本、服務、移除程式
        |-- Data\          設定、加密憑證、索引、更新快照
        +-- Profiles\      依 Windows 執行帳號分隔的外觀與工作階段
收件位置維持獨立，不隨移除清理
```

- 使用 Node 24，在 Windows x64、已備妥鎖檔相依與 Electron 的工作副本執行 `node photo-inbox/installer/build.mjs --version=1.0.0 --d-drive`。產物 `LINEPhotoInbox-1.0.0-D-Setup.exe` 與 `build-1.0.0-D.json` 有獨立檔名。專用包使用編譯條件與內嵌套件標記，不接受外部配置檔、舊版更新來源或任意路徑。一般版不使用這個選項。
- 先驗 Windows 與專用位置的實體路徑、擁有者和整條父目錄權限。與舊狀態、同名目錄或登記衝突即停。僅首次新建的專用目錄在建立當下套入權限。拒絕其他使用者能替換本體或修改安全設定的環境，不修改根目錄與共用目錄。一般帳號不需自行調整權限，管理員核准仍由本人操作。
- 系統入口會讓整顆磁碟多一條存取路徑。建立前核對專屬目錄，建立後由 Windows 讀回磁碟區識別與目標。登記僅保存格式、磁碟區識別、目錄識別摘要。服務、排程、捷徑及移除採原碟入口，失聯或識別變更後停止。服務和後台再比對兩條路徑所指檔案。此設計須在真正的隔離機驗證。[Windows 掛載資料夾](https://learn.microsoft.com/en-us/windows/win32/fileio/volume-mount-points) · [建立](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-setvolumemountpointw) · [核對磁碟區](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getvolumenameforvolumemountpointw)
- Profiles 依執行帳號分隔。以同一管理員帳號提權時屬於同一執行身分。SYSTEM 和管理員仍是受信任主體。新安裝不讀取、搬移或刪除原 C 槽資料。第 8 頁睡眠選項預設不勾，更新和重裝不自動變更。
- 相符的專用包可走同版修復、更新及保留設定重裝。還原前比對原碟登記、快照檔案與舊版本。移除前核對資料庫和收件位置，未確認的檔案或連結必須保留。移除預設保留照片、設定、索引、憑證及後台偏好，另行確認清除才處理已辨識的內部資料。只解除已核對的入口，保留空定位目錄、識別標記及機器登記供重裝。失敗時保留現況，勿手動刪除、換碟、重設權限或逕行重跑。

### 放行前的實機驗收

先在可還原且獲准操作的 Windows 10／11 x64 隔離機，用合成資料，逐輪留存雜湊及結果。不要用工作電腦代替。只在前置安全驗證通過且本人另行核准時才可真的掛載。

1. 比對安裝前後根目錄與共用目錄權限，測試一般帳號、管理員及 SYSTEM，同名搶占、連結改指和帳號切換。普通使用者不可替換程式、讀取私密資料或接管登記。
2. 核對服務、登入排程、捷徑、移除登記及子程序實際路徑。測試開機未登入、原碟斷線、原碟改代號與其他碟佔用 D。別碟不得執行、寫入或建立新設定。
3. 測試更新各中斷點、同版修復、完整還原、拒絕舊版、保留與清除兩種重裝。核對設定、偏好、服務、舊版執行檔、捷徑與磁碟登記。睡眠前後值應相同。
4. 每輪比較原照、文字及浮水印雜湊。移除前後確認無誤刪、無殘存掛載、其他入口不變。隔離通過後才進 #16，使用本人輸入的專用 LINE 測試帳號，另驗手機收件。雲端專用旗標不得在本機使用。

## 安裝位置與權限提示

一般安裝直接按「下一步」，由 Windows 提示管理員授權。自選位置時請選現有上層資料夾，精靈會附加 `LINEPhotoInbox`。若選定位置不適用，確認畫面上的建議路徑後按「使用建議位置」，再按「下一步」。收件位置仍另行指定。

遇到固定設定資料夾不安全或查無安全位置時，請使用受管理的電腦或聯絡管理員。換程式磁碟無法解決固定設定位置的問題。請勿放寬磁碟權限或關閉 Windows 安全提示。

安裝器以 [CreateDirectoryW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createdirectoryw) 同時建立專用目錄及保護權限，遇到同名競爭即停止。程式與內部資料路徑逐層核對 [Windows 檔案權限](https://learn.microsoft.com/en-us/windows/win32/fileio/file-access-rights-constants) 和目錄識別。首次安裝、更新與重裝不更動共用父目錄的權限。精靈以記憶體傳入本次設定，取消使用明文暫存檔。

## 配置與權限

- 程式：`Program Files\LINEPhotoInbox\versions\版本`；`active.json` 原子切換目前版本。舊版本保留供失敗還原。
- 設定、DPAPI LocalMachine 加密憑證與 SQLite：`ProgramData\LINEPhotoInbox`，ACL 僅限 SYSTEM／Administrators。後台須以本機管理者權限開啟，才能連到本機管理 IPC。
- 收件：精靈選定的資料夾，預設 Windows 文件已知資料夾下的 `LINE收件`。背景服務與後台共用唯一核心、佇列與索引；後台不另開服務。
- 防誤刪：精靈及安裝後設定禁止收件目錄與程式／內部資料目錄重疊，包含 junction 與尚未建立的子路徑。移除前再讀回設定及索引中的目前位置，遇到危險舊設定則停止移除。
- 服務：真正的 Windows SCM `LINEPhotoInbox`，LocalSystem、Automatic、失敗復原。公開 listener 僅 `127.0.0.1`，只提供 webhook／限時圖片；本機管理透過具驗證的 named pipe。服務停止先排空佇列並關閉資料庫。
- 電源：第 8 頁預設不勾，睡眠期間可能漏收。只有本次勾選才將目前計畫插電及電池自動睡眠設為 0 並讀回，受阻時顯示讀回狀態及未完成。服務自啟獨立設定。更新、修復、保留設定重裝及靜默安裝不沿用舊同意。
- 移除精靈預設不勾「同時清除設定與 LINE 金鑰」：停止並刪除 SCM 登記、捷徑與程式版本，收件、索引、設定與加密憑證均保留，重裝仍走「重新安裝」。勾選後會再確認一次，才清除下列內部資料；收件照片與使用者指定的存檔資料夾一律不刪。清除後重裝走首次安裝精靈，必須重新貼金鑰與設定；照片仍在原資料夾，但新索引的「收件瀏覽」不會列出舊照片。執行中的 `Uninstall.exe` 以 Windows 原生延後刪除機制在重啟清理；重啟清理未測。
- 三種成功頁皆可選擇完成後打開後台與登入時自動打開後台；前者預設勾選、首次安裝的後者預設不勾，更新／重裝則讀回並保留目前排程工作狀態。完成後以與捷徑相同的 `ServiceHost.exe --desktop` 入口直接啟動；既有後台單例會喚回原視窗。開機選項建立固定名稱 `LINEPhotoInbox Desktop AutoStart` 的 Windows 工作排程，只針對執行安裝的互動使用者、登入時觸發並以最高權限執行，另加 `--auto-start` 使後台只留在通知區。移除不論是否清除內部資料，都會刪除該排程工作。

排程採 Windows Task Scheduler COM，而非 `schtasks.exe /RU`：Microsoft 文件說明 `schtasks` 在使用者帳號情境會要求密碼；COM 的 `TASK_LOGON_INTERACTIVE_TOKEN` 則只在該使用者既有互動登入工作階段執行，不需保存密碼。程式把 Action 的可執行檔與參數分欄設定為受保護安裝路徑下的 `ServiceHost.exe` 與固定 `--desktop --auto-start`，避免拼接 shell 命令。參考：[schtasks create](https://learn.microsoft.com/windows-server/administration/windows-commands/schtasks-create)、[TaskFolder.RegisterTaskDefinition](https://learn.microsoft.com/windows/win32/taskschd/taskfolder-registertaskdefinition)。

`C:\ProgramData\LINEPhotoInbox` 的程式碼產生項目如下（實際存在與否依執行階段而定）：

- `config.json`、`credentials.bin`、`install-location.json`、`initialized`、`management.token`。
- `data\photo-inbox.sqlite` 與 `data\staging\`（包含處理中附件及 `public-images\` 暫存）。收件完成後的照片、浮水印、文字與檔案寫在 `config.json` 指定的使用者存檔資料夾，不在此清單。
- `health.json`／暫時的 `health.tmp`、`installer-status.txt`、`service-status.txt`、`update-result.json`、`restart-result.json`。
- 安裝／更新期間可能出現 `.wizard-input.json`、`pending-initial.json`、`transaction.json`、`update-<UUID>.exe`、`rollback-<UUID>\`、`failed-<UUID>\`。

清除前會重新檢查設定與 SQLite 記錄的收件位置、實際解析路徑及 junction；任何位置與程式／內部資料目錄重疊時整個移除會停止，尚未刪除任何項目。無法刪除的內部檔案會以中文逐項列出。`install-location.json` 先經可刪除性探測，清除時移離受辨識名稱，最後再次確認原檔名不存在，避免重裝誤判為保留資料的重新安裝。

LocalSystem 對網路分享的存取能力與登入者不同；NAS／OneDrive 須另驗服務身分權限。不可宣稱已通過。

## 更新信任與還原

一般版目前尚未啟用 GitHub 線上更新。正式啟用後，「檢查更新」可同時查詢正式版及核對本機更新包。「下載並更新」經使用者確認才會下載，「更新」仍只用管理者核定的本機包。D 槽獨立模式僅使用相符的專用包，不接一般通道。

安裝精靈與後台共用隨包的《使用前須知》和教學第 49～50 頁。作者工具、待審清單與金鑰均不屬於安裝內容。發行時供下載的附件只有一般版安裝檔與 `release-manifest.json`。

此版本採「管理者事先核定本機更新包」：受限設定中的 `update.version`、`update.installer`、`update.sha256` 是固定來源及 SHA-256。畫面及 LINE 訊息均不能改寫核定來源。更新前重新計算 SHA-256，複製到受限目錄後再核對一次，拒絕損毀或換檔，才啟動安裝器。無核定來源時清楚顯示，不能把任意檔案旁的 hash 當成可信來源。

這份測試原始碼未指定正式發行來源、回報入口或公開金鑰。查詢與下載驗證僅使用注入的合成傳輸和本機假站。

安裝器先解壓並核對內嵌 payload manifest，再安全停止服務，完整快照本機 SQLite、佇列暫存與設定，逐檔核對 SHA，持久保存交易紀錄後才切換版本。失敗還原舊 active／服務及資料快照並讀回健康；還原前的失敗資料另留在受限目錄，已存收件不刪除。備份失敗會重啟舊服務；切換中程序被終止，重新執行安裝器可依交易紀錄先復原。初裝中斷使用受限標記安全重試同版。中斷、切換故障、更新還原、真實斷電與重新開機仍須在另行核准的環境驗證。

## 開發與 CI

部署前可先在 Windows 以 Node 24 執行 npm ci --ignore-scripts 和 npm test。請勿在自己的電腦執行安裝測試腳本或設定雲端測試旗標。

安裝整合流程限手動啟動。先跑單元測試，再分別用一次性的標準 Windows 主機測試一般版。兩個工作都從這次取得的程式建置，不讀取歷史版本，不上傳安裝檔或測試證據。D 槽獨立版、跨版本更新及還原不在這份手動流程內。

首次安裝及重裝工作會核對精靈的 PDF 按鈕、保留設定重裝、缺少合成憑證時的重新輸入，以及安裝資料夾消失後的重裝。移除工作另驗預設保留、危險路徑拒絕、確認清除內部資料但保留照片，以及再次安裝。

兩個工作都用合成帳號、假資料、本機迴路和關閉的外部通道。睡眠選項不勾選。流程不接受使用者傳入網址或憑證。僅測試腳本能在一次性主機讀取合成結果。

建置從 Node 官方 HTTPS 下載固定版本並核官方 SHA 清單；cloudflared 固定官方 release 與 SHA-256；Electron 版本與 npm integrity 受 lockfile 約束。每次建置輸出來源、版本、教學 PDF 與安裝包 SHA，並保留 2 GiB 安裝檔上限；超過即停止建置，不放寬檢查。此版未購買 Authenticode，不能繞過 Windows 或公司政策。

安裝及服務功能不依賴放寬 PowerShell 執行原則。請勿為測試更改使用者或系統原則。
