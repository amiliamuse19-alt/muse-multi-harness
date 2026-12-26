# Muse Multi Harness

一個 Windows 優先的 code harness 原型，採 **Codex CLI × Grok Bots 混合形式**：左邊是 Bots 隊伍與多個 Muse 帳戶額度，中間是 Codex 式 session console（slash 指令、審批佇列、transcript），右邊是所選 Bot 綁定帳戶的 Muse 官方頁面。

> 狀態：v0.2.2 prototype（已修復獨立審計與 Museberry 安全 review 指出的問題，見 CHANGELOG）。這是非官方社群專案，與 Meta / Muse / OpenAI / xAI 官方無關；混合形式只借用公開的互動模式，不複製任何產品的程式碼或私有 API。

## 現在能做什麼

- **Bots 隊伍（Grok Bots 側）**：預設 Planner / Coder / Reviewer / Tester 四個 Bot，各有角色、常駐指示與狀態；可新增 Bot、設定 routine（app 開著時每 N 分鐘自動產生任務）。Bot 綁定一個 Muse 帳戶，或用 auto 依剩餘額度自動路由到最寬裕的帳戶。
- **Session console（Codex CLI 側）**：transcript 時間線 + slash 指令：`/plan` `/code` `/review` `/test` 派工給對應角色、`/handoff Reviewer …` 交接、`/all …` 群發全隊、`/run <指令>` 進審批佇列、`/diff` `/status` `/quota` `/mode` `/done` `/help`。
- **審批模式**：`ask` 逐一批准、`auto-safe` 只自動放行唯讀白名單指令（如 `git status`）、`read-only` 直接封鎖其他指令；危險指令（刪除、push、管線下載執行等）永遠不自動執行。注意：`npm test`、`npm run …`、`node --test` 等測試/腳本指令會執行 workspace 裡的任意程式碼，**不在白名單內**，任何模式都要人工批准（read-only 直接封鎖）。手動終端面板由你親自輸入並按下執行，視為已批准，但 read-only 仍會封鎖非唯讀指令；沒開啟 workspace 時終端不執行任何指令。
- **CLI companion**：`node bin/muse-harness.js bots|tasks|task add|quota`，可在終端機看隊伍、派工、查額度，並與桌面版共用同一份 state JSON。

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

同理，Bot 不會自己執行 Muse 對話，也不用非官方方式自動送訊息或抓取對話；任務會組裝成提示詞，複製貼上完成最後一步。Routines 只在桌面 app 開著時觸發，沒有雲端 VM 讓 Bot 24/7 醒著。

## 在 Windows 上跑

需求：Windows 10/11、Node.js 22+、Git（要用 git 快捷鍵時）。

```powershell
git clone https://github.com/amiliamuse19-alt/muse-multi-harness.git
cd muse-multi-harness
npm ci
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

測試涵蓋額度計算、帳戶資料驗證、Bot 路由/交接/routine、slash 指令解析與審批模式判定。CI 在 `windows-latest` 與 `ubuntu-latest` 上跑同一組檢查。

## 資料放在哪

- 帳戶清單與額度快照：Electron `userData` 目錄下的 `accounts.json`（Windows 通常在 `%APPDATA%\Muse Multi Harness\`）。匯出 JSON 只含這份清單，**不含登入 cookies**。
- 登入狀態：每個帳戶自己的 Electron session partition，由 Electron 管理。
- 專案檔案：留在你開啟的本機資料夾，本程式只在你按儲存時寫入。

安全模型見 [`docs/SECURITY.md`](docs/SECURITY.md)，架構見 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)，混合形式說明見 [`docs/HYBRID.md`](docs/HYBRID.md)。

## Roadmap

- [ ] Monaco 編輯器（語法高亮、多分頁）取代純文字 textarea
- [ ] 真正的 PTY 終端（互動式 PowerShell）取代一次性指令
- [ ] 額度歷史圖表與重置提醒
- [ ] 若 Muse 提供官方 API/OAuth：自動同步額度與帳戶資訊
- [ ] Windows 安裝檔發佈（GitHub Releases）與程式碼簽章
- [ ] 帳戶分組、每個帳戶綁定預設專案資料夾
- [ ] Bot 群聊室（多 Bot 同一討論串互相回應）與任務看板拖放

## License

MIT，見 [`LICENSE`](LICENSE)。
