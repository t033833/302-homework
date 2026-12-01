# 三欄看板的真實 Firestore Emulator 驗證

此測試直接擷取教師頁的 `save()` 與看板轉接程式，以 Firebase Web SDK 11.10.0 的真正 transaction 寫入隔離 Firestore Emulator。兩個獨立 SDK client 透過 server read 與 `onSnapshot` 驗證寫入、家長投影、復原及競爭情境。

僅使用虛構資料。測試固定使用 `demo-302-board`、`127.0.0.1:8787`，未設定正確 emulator 環境變數時立即停止；不執行正式教師頁的 Firebase 初始化。Emulator 使用預設測試規則，這不是正式 Auth／Security Rules 測試。

## 執行

已驗證 Node 24、Java 21、Firebase CLI 15.37.0 與 Firestore Emulator 1.22.0。

從專案根目錄執行：

```sh
cd tests/emulator
npm ci --no-audit --no-fund
npx firebase emulators:exec --only firestore --project demo-302-board --config firebase.json "node verify.mjs"
```

程式會自動尋找上兩層的教師頁與看板 core。也可用 `BOARD_RELEASE_DIR` 明確指定另一個待測 checkout。結果寫入本目錄的 `report.json`，包含教師原始碼 SHA-256、是否在測試中維持不變、每項結果及驗證範圍。

標準的快速測試仍為專案根目錄的 `node --test tests/*.test.mjs`，不會自動啟動或連線到 emulator。
