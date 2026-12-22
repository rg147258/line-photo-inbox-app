# LINE 拍照收件小幫手

**Windows v1.0.0 正式版**　[下載及核對檔案](https://github.com/rg147258/line-photo-inbox-app/releases/tag/v1.0.0) · [50 頁使用教學](docs/photo-inbox/tutorial/LINE拍照收件小幫手_教學.pdf) · [使用前須知](photo-inbox/installer/使用前須知.txt)

本包供首次安裝。建議使用專用 LINE 官方帳號，先傳一張照片確認收件，並保留手機原照。未簽署 Windows 程式，遇安全警告或權限攔阻請停止，勿關閉保護。請勿覆蓋原有安裝或接管正式帳號。

完整解壓縮後以一般帳號開啟 `Choose.exe`。個人電腦建議「登入後收件」，關閉視窗仍在背景運作，登出就停止。「開機就收件」需管理員，尚未完成實機驗收。這份組合不含 D 槽獨立服務包。

首次設定若出現 400，等通道就緒，在首頁按「重新設定 Webhook」並核對「已設定」，再試傳。群組、重新登入自動恢復、更新與移除重裝尚未完成本版實測。

**可免費商用**　公司可以拿來整理工地照片，開發者也可以修改、接案或整合進付費產品。使用小幫手無須購買，[可贊助支持](#贊助支持)。[查看程式與圖像的授權](LICENSE-SCOPE.md)

由琉璃開發，使用小琉璃的水彩插畫。[小琉璃的網站](https://muse.ai/s/xiao-liu-li-de-ge-ren-wang-zhan-pxj6xk0hxhxjxyxfxb/vaA5AZurYFbhxED0RQw91L03SUVuVtfb0hT3jhsptH4) · [Instagram @liuli6060](https://www.instagram.com/liuli6060/)

工地照片傳到 LINE 後，回到辦公室還要一張一張下載、核對日期和整理檔名。小幫手的設計目標是把同意接收的照片依規則存進電腦，保留收到的原始內容，需要時另外製作浮水印副本。

```text
LINE 官方帳號收到訊息 → 核對收件規則 → 儲存收到的檔案
                                      └→ 選用浮水印，另存 JPG 副本
```

### 這份程式可以檢查什麼

- **收件與整理**　新收照片會依內容辨認 JPEG、PNG 或 WebP。這裡的原始內容指 LINE 傳來的檔案，可能已經過平台處理。
- **浮水印**　檢查時間顯示、命名、重複收件和副本分離。測試不使用工地照片或真正的 LINE 帳號。
- **安裝流程**　一般版可選程式位置。D 槽獨立模式另有專用程式與資料位置，更新與重裝都要使用對應版本。兩者都可以保留目前的睡眠設定，睡眠期間可能漏收。

### 開發者從這裡開始

請準備 Windows x64、Node.js 24.22.3 與 npm。在可丟棄的乾淨副本內，於包含 `package.json` 的目錄執行以下 PowerShell 指令。

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw '相依套件安裝失敗，請先停止。' }
npm.cmd test
```

第一行依鎖定清單取得相依套件，首次執行需要連線或已備妥快取。第二個指令檢查安裝結果。最後一行跑 Node 測試，會在暫存目錄和副本內產生測試檔。無需填入金鑰、開通道或以管理員身分執行。這組指令不會安裝收件服務。

| 想驗證的行為 | 可以從這裡讀起 |
| --- | --- |
| 收件、重送與存檔 | [收件核心](photo-inbox/core.mjs) · [收件測試](test/photo-inbox-core.test.mjs) |
| 浮水印時間與照片格式 | [浮水印](photo-inbox/watermark.mjs) · [回歸測試](test/photo-inbox-46-watermark.test.mjs) |
| 桌面圖示及圖片存取 | [畫面資源限制](photo-inbox/desktop/desktop-request.mjs) · [圖片測試](test/photo-inbox-desktop-images.test.mjs) |
| 封裝、更新與移除 | [安裝設計](photo-inbox/installer/README.md) · [打包檢查](test/photo-inbox-issue47.test.mjs) · [離線更新驗證](docs/photo-inbox/RELEASE-CHECK.md) |

[手動 Windows 測試流程](.github/workflows/installer-e2e.yml)限維護者在拋棄式環境使用。先跑完整 Node 測試，再分開檢查兩條一般版安裝情境。推送與合併請求不會自動啟動這個流程。通過合成測試仍須另驗 D 槽、實機開機與移除重裝，以及手機傳送和電腦實收。

### 回報問題時，請先保護現場資料

本版未接上正式更新來源或問題回報站台。若使用[問題回報表](.github/ISSUE_TEMPLATE/feedback.yml)，請優先用虛構的資料重現，只列發生步驟、預期與實際結果、程式版本、Windows 版本和錯誤代碼。

不要貼帳號金鑰、密碼、收件照片、姓名、群組、工地位置、完整檔案路徑或未遮蔽的截圖。若發現可能洩露資料的問題，先停止測試，請勿將敏感細節貼到公開留言。

### 贊助支持

小幫手免費使用，贊助完全自願。如果它幫你省了一點時間，歡迎掃碼贊助，支持後續開發與維護，謝謝你 ✨

如果小幫手對你有幫助，也歡迎幫這個 repo 按個 Star ⭐，讓更多需要的人找得到它，謝謝你！

<img src="assets/jkopay-sponsor.jpg" alt="街口支付贊助收款碼" width="240">

收款圖不在開源授權範圍內，請勿另行轉用。

### 授權與分享

| 使用內容 | 適用授權 |
| --- | --- |
| 自製程式碼、4 張小琉璃水彩圖和現版水彩圖文選單 | [Apache License 2.0](LICENSE) · [出處聲明](NOTICE) |
| 通用相機圖示、測試圖示及舊綠色選單 | [MIT License](LICENSE-MIT.txt) |

兩種授權都允許商用。使用及散布時，請核對[逐檔範圍與授權條款](LICENSE-SCOPE.md)。教學、其他品牌作品及[第三方元件](THIRD-PARTY.md)另依各自權利處理。

歡迎分享你怎麼把小幫手用在工作上。想介紹原作時，可寫「LINE 拍照收件小幫手，由琉璃開發，水彩插畫來自小琉璃」。這句介紹和社群連結可自由選用。
