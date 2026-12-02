# social-reader：讓 Claude 讀 IG、Threads、FB 貼文

讓 Claude（或其他 AI agent）**唯讀瀏覽** Instagram、Threads、Facebook 的貼文和帳號。

- 給 Claude 一個貼文連結，它會讀出作者、全文、時間、讚／留言／轉發數、圖片和回覆
- 說「看一下 @某某 最近的 Threads」，它會抓最新貼文來幫你摘要
- 純唯讀：不會發文、按讚、留言或私訊

---

## 安裝（擇一）

**只需要先有 [Node.js](https://nodejs.org)**（下載 LTS 版本安裝即可）。

### 方法 1：Claude Code 使用者（最簡單）

在 Claude Code 裡輸入這一行：

```
/plugin install social-reader --marketplace Hushaofong/yilanpov
```

如果你的 Claude Code 是比較舊的版本，改用這兩行：

```
/plugin marketplace add Hushaofong/yilanpov
/plugin install social-reader@yilanpov
```

### 方法 2：一行指令安裝（Mac／Linux 終端機）

打開「終端機」，貼上這行後按 Enter：

```bash
curl -fsSL https://raw.githubusercontent.com/Hushaofong/yilanpov/HEAD/install.sh | bash
```

它會檢查 Node.js、下載工具，並安裝需要的瀏覽器引擎（第一次約 1～5 分鐘）。再執行一次就是更新。

---

## 使用

在 Claude Code 裡直接用中文說，例如：

- 「幫我看這篇 Threads 在講什麼 https://www.threads.com/@帳號/post/XXXX」
- 「摘要 @帳號 這週的 IG 貼文」
- 「這個粉專最近有什麼活動？https://www.facebook.com/粉專」

- 「找這週 Threads 上跟宜蘭有關、最熱門的 5 篇」
- 「餐飲業這週討論度最高的 3 篇文章」（Claude 會自動拆成 咖啡廳、手搖飲、餐廳 等關鍵字一起搜）

### 搜尋能力（不用登入）

| 平台 | 關鍵字搜尋 | 備註 |
|---|---|---|
| Threads | ✅ 每個關鍵字約 20 篇熱門結果，含時間、讚、留言、轉發 | 最推薦 |
| Instagram | 🟡 只能搜英文 hashtag（如 `yilan`），中文 hashtag 需要登入 | 不一定知道發文日期 |
| Facebook | ❌ 搜尋需要登入 | |

也可以自己在終端機執行：

```bash
node ~/.claude/skills/social-reader/scripts/social.mjs feed threads:zuck --limit 3 --format md
node ~/.claude/skills/social-reader/scripts/social.mjs search "咖啡廳,手搖飲,餐廳" --since 7d --sort discussion --limit 3 --format md
```

## 需要登入的內容

Instagram 個人頁和部分 FB 粉專、社團要登入才看得到：

- `node ~/.claude/skills/social-reader/scripts/social.mjs login instagram`：會開一個瀏覽器視窗，登入後回到終端機按 Enter，之後就會自動使用這個登入狀態
- 或用瀏覽器擴充功能（例如 Cookie-Editor）匯出 cookies，執行時加上 `--cookies 檔案`

登入資料只存在你自己的電腦。建議用分身帳號，並保持正常的瀏覽頻率。

## 注意

- 請遵守各平台的使用條款，並尊重他人隱私
- Meta 的網頁常改版。抓不到內容時，工具會改給頁面文字或截圖，請到 Issues 回報
- 大量或正式用途請改用官方 API（見 [references/platforms.md](plugins/social-reader/skills/social-reader/references/platforms.md)）

## 專案結構

```
.claude-plugin/marketplace.json        ← Claude Code 外掛市集設定
plugins/social-reader/                 ← 外掛本體
  .claude-plugin/plugin.json
  skills/social-reader/
    SKILL.md                           ← 給 Claude 看的使用說明
    scripts/social.mjs                 ← 主程式（read / feed / shot / login / setup）
    scripts/lib/extract.mjs            ← 解析邏輯
    tests/                             ← 離線測試：npm test
install.sh                             ← 一行安裝腳本
```
