# 第三方元件與素材說明

這份原始碼以 [package-lock.json](package-lock.json) 固定套件版本，沒有附上 `node_modules`、可執行檔或正式安裝包。套件欄位記錄各套件作者的宣告。建置、再散布及正式發行時，請另行核對實際帶入的二進位檔、字型、授權與聲明。

| 用途 | 材料 | 查找位置 |
| --- | --- | --- |
| 收件與桌面執行環境 | Node.js 24.21.0 | [隨附上游原文](third-party/node-v24.21.0-LICENSE.txt) |
| 連線通道 | cloudflared 2026.11.2 | [隨附上游原文](third-party/cloudflared-2026.11.2-LICENSE.txt) |
| 桌面後台 | Electron 45.5.0 與 Chromium | 核對實際桌面套件中的 `LICENSE`、`LICENSES.chromium.html` |
| 測試工具 | Playwright Core 1.65.1 | [開發相依清單](package.json)及該套件聲明 |
| 圖像、字型與壓縮處理 | Windows x64 執行時相依套件 | 下表及個別套件原文 |

開發與測試使用的 Node.js 版本可以和安裝包內的執行版本不同。上表列出本原始碼選用的執行元件，沒有表示已完成安裝驗證。

## Windows 執行套件

| 名稱 | 版本 | 套件宣告 | 發行前的核對點 |
| --- | --- | --- | --- |
| @hyzyla/pdfium | 3.0.1 | MIT | 套件內的 `LICENSE.md` 和 `THIRD_PARTY_NOTICES.md` 隨包放在 `app/node_modules/@hyzyla/pdfium/`。後者涵蓋 PDFium 與 WASM 內含的第三方授權。 |
| @napi-rs/canvas | 1.2.1 | MIT | 套件內的 `LICENSE` |
| @napi-rs/canvas-win32-x64-msvc | 1.2.1 | MIT | [補充聲明 01、附錄 A](LICENSE-SCOPE.md#第三方套件補充聲明) |
| base64-js | 1.5.1 | MIT | 套件內的 `LICENSE` |
| brotli | 2.1.0 | MIT | [補充聲明 02、02-A、02-B](LICENSE-SCOPE.md#第三方套件補充聲明) |
| dfa | 2.0.0 | MIT | [補充聲明 03](LICENSE-SCOPE.md#第三方套件補充聲明) |
| fflate | 0.8.3 | MIT | 套件內的 `LICENSE` |
| fontkit | 3.0.0 | MIT | 套件內的 `LICENSE` |
| restructure | 3.0.2 | MIT | 套件內的 `LICENSE` |
| unicode-properties | 2.0.2 | MIT | 套件內的 `LICENSE` |
| unicode-trie | 3.0.0 | MIT | 套件內的 `LICENSE` |

上述三項聲明整合至隨包的 LICENSE-SCOPE.md。Windows 繪圖套件所屬專案附有 MIT 全文。brotli 與 dfa 的套件作者均列為 Devon Govett，兩者依上游 MIT 標示補入標準許可及免責文字，未推定原始版權年份。brotli 的七個解碼檔另保留 Google 的 Apache 2.0 聲明。平台元件及其各自條款見附錄 A。發行前仍須核對實際帶入的二進位檔及適用的原始碼提供條件。

## 圖片、介面和教學

小幫手的自製程式碼與 5 個品牌圖檔採 [Apache License 2.0](LICENSE)。通用相機圖示、測試圖示及舊綠色選單共 10 檔採 [MIT License](LICENSE-MIT.txt)。詳見[逐檔授權範圍](LICENSE-SCOPE.md)及[出處聲明](NOTICE)。

教學中的截圖、其他品牌作品、第三方字型、商標與素材未因上述授權另行開放。散布這些內容前，請分別確認權利來源及適用條款。
