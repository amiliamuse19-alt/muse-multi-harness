# Muse Multi Harness

一個 Windows 優先的 code harness 原型：同一個視窗裡同時管理多個 Muse 帳戶、看每個帳戶的額度快照，並在本機開專案、改檔案、跑 PowerShell / git 指令、組裝任務提示詞。

> 狀態：v0.1 prototype。這是非官方社群專案，與 Meta / Muse 官方無關。

## 現在能做什麼

- **多帳戶隔離登入**：每個帳戶使用獨立的 Electron persistent session partition（`persist:muse-<account-id>`），cookies 與 local storage 互不覆蓋。登入只發生在右邊內嵌的 Muse 官方頁面（`https://muse.ai`）；本程式不讀取、不保存你的密碼。
- **額度總覽**：每個帳戶一張卡，顯示方案、已用 %、剩餘 %、估算剩餘 tokens（含額外 tokens）、重置時間、快照更新時間與來源；剩餘 ≤20% 變黃、≤5% 變紅，快照超過 24 小時標示可能過期。可依剩餘額度排序，`Alt+1`…`Alt+9` 快速切換帳戶。
- **Code workspace**：開啟本機資料夾、瀏覽檔案（跳過 `.git`、`node_modules` 等）、純文字編輯與儲存（`Ctrl+S`，上限 2 MB，拒絕 binary）。
- **本機終端**：在專案資料夾執行一次性指令（Windows 用 PowerShell），另有 `git status` 與 `git diff --stat` 快捷鍵；輸出有長度上限與 120 秒逾時。
- **提示詞組裝**：把任務、目前檔案與 git status 組成一段提示詞複製到剪貼簿，貼到所選帳戶的 Muse 對話。

## 額度為什麼是「快照」不是即時同步？

目前沒有找到 Muse 官方公開的第三方額度查詢 API，所以 v0.1 **不假裝即時**：

1. 在 Muse 畫面看到用量後，在左邊「更新所選帳戶額度」手動填入；或
2. 用 JSON 匯入（格式見 [`examples/quota-import.example.json`](examples/quota-import.example.json)）。

未知就留空，畫面會顯示「額度未知」，不會用假數字填充。資料模型已預留 `source: "official-api"`，等官方 API 出現就能接上而不改 UI。詳見 [`docs/QUOTA.md`](docs/QUOTA.md)。

同理，v0.1 不用非官方方式自動送訊息或抓取對話；提示詞用複製貼上完成最後一步。

## 在 Windows 上跑

需求：Windows 10/11、Node.js 22+、Git（要用 git 快捷鍵時）。

```powershell
git clone https://github.com/amiliamuse19-alt/muse-multi-harness.git
cd muse-multi-harness
npm install
npm start
```

打包 Windows 安裝檔 / portable：

```powershell
npm run dist:win
```

產物在 `dist/`。注意：目前還沒有發佈已簽章的安裝檔，請從原始碼執行，或自己打包後檢查再使用。

## 測試

```powershell
npm run check
npm test
```

測試涵蓋額度計算（未知值、門檻、過期、排序、tokens 格式化）與帳戶資料驗證（匯入容錯、partition 命名）。CI 在 `windows-latest` 與 `ubuntu-latest` 上跑同一組檢查。

## 資料放在哪

- 帳戶清單與額度快照：Electron `userData` 目錄下的 `accounts.json`（Windows 通常在 `%APPDATA%\Muse Multi Harness\`）。匯出 JSON 只含這份清單，**不含登入 cookies**。
- 登入狀態：每個帳戶自己的 Electron session partition，由 Electron 管理。
- 專案檔案：留在你開啟的本機資料夾，本程式只在你按儲存時寫入。

安全模型見 [`docs/SECURITY.md`](docs/SECURITY.md)，架構見 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

## Roadmap

- [ ] Monaco 編輯器（語法高亮、多分頁）取代純文字 textarea
- [ ] 真正的 PTY 終端（互動式 PowerShell）取代一次性指令
- [ ] 額度歷史圖表與重置提醒
- [ ] 若 Muse 提供官方 API/OAuth：自動同步額度與帳戶資訊
- [ ] Windows 安裝檔發佈（GitHub Releases）與程式碼簽章
- [ ] 帳戶分組、每個帳戶綁定預設專案資料夾

## License

MIT，見 [`LICENSE`](LICENSE)。
