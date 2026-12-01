# yilanpov — social-reader skill

讓 Claude（或任何能執行指令的 AI agent）**唯讀瀏覽** Instagram、Threads、Facebook 貼文與帳號的 skill。

- 輸入貼文連結 → 取得作者、全文、發文時間、讚／留言／轉發數、圖片／影片網址、回覆
- 輸入帳號（`ig:帳號`、`threads:帳號`、`fb:粉專`）→ 取得最新貼文列表
- 輸出 JSON（給程式用）或 Markdown（給人／模型閱讀），可加截圖給有視覺能力的模型看

Skill 本體在 [`.claude/skills/social-reader/`](.claude/skills/social-reader/SKILL.md)。

## 安裝

```bash
# 1) 在這個 repo 裡使用 Claude Code：skill 會自動載入，只要安裝依賴
cd .claude/skills/social-reader && npm install && npx playwright install chromium

# 2) 想在所有專案都可用：複製到個人 skills 目錄
cp -r .claude/skills/social-reader ~/.claude/skills/
cd ~/.claude/skills/social-reader && npm install && npx playwright install chromium
```

其他 agent（Cursor、Codex、自建 Agent SDK…）：把 `SKILL.md` 的內容放進 system prompt 或工具說明，
讓 agent 呼叫 `node scripts/social.mjs ...` 即可。

## 用法

```bash
cd .claude/skills/social-reader
node scripts/social.mjs read "https://www.threads.com/@帳號/post/XXXX" --format md
node scripts/social.mjs read "https://www.instagram.com/p/XXXX/"
node scripts/social.mjs read "https://www.facebook.com/粉專/posts/XXXX" --screenshot /tmp/fb.png
node scripts/social.mjs feed threads:帳號 --limit 10
node scripts/social.mjs feed ig:帳號 --cookies ~/ig.cookies.json
```

在 Claude Code 裡直接說「幫我看一下這篇 Threads 在講什麼 <連結>」或「摘要 @xxx 這週的 IG 貼文」，Claude 就會使用這個 skill。

## 需要登入的內容

Instagram 個人頁、部分 FB 粉專／社團需要登入。兩種方式（憑證只留在你的電腦上）：

1. `node scripts/social.mjs login instagram`：會開瀏覽器視窗，登入後按 Enter，session 存到 `~/.social-reader/state.json`
2. 用瀏覽器擴充（例如 Cookie-Editor）匯出 cookies JSON，執行時加 `--cookies 檔案`

建議使用分身帳號，並保持正常人的瀏覽頻率，避免帳號被限制。

## 注意

- 純唯讀，不會發文、按讚、留言、私訊
- Meta 網頁結構常改，解析不到時工具會回傳 `page_text`／截圖作為備援。解析邏輯集中在
  `scripts/lib/extract.mjs`，並附有離線測試（`npm test`）
- 請遵守各平台使用條款與他人隱私；大量或正式用途請改用官方 API（見 `references/platforms.md`）
