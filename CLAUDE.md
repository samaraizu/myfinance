# myfinance — Claude 向けメモ

スマホ専用の家計簿Webアプリ。https://myfinance.toneclown17.workers.dev（Cloudflare Worker `myfinance`）

## 本番のデータを見る
アプリのデータは Cloudflare KV（namespace `MF_KV` / id `5dd329b3423a456bb858ecf3887ef680`）にある。

```bash
CLOUDFLARE_API_TOKEN=proxy-injected CLOUDFLARE_ACCOUNT_ID=e80c241de7cbbcf6fe604847556bd393 WRANGLER_SEND_METRICS=false \
  npx wrangler kv key get app_data --namespace-id 5dd329b3423a456bb858ecf3887ef680 --remote
```

- `app_data`：`{updatedAt, data:{budget, catBudget, subs, TX, BACKS, WISH, ...}}`。TX=明細、BACKS=ペイバック（`tx` が空なら未紐付け）
- `plan`：カテゴリ予算と Subscriptions（Notion「生活への投資」「Work」から反映）
- `dis_dates`：Googleカレンダーの dis 予定の日付
- 読むだけなら安全。`app_data` を直接書き換えない（スマホの同期とぶつかる）

## データを直すとき
`app/inbox.json` の `actions` に1件足してデプロイする。アプリを開いたときに一度だけ実行される。
使える type：`set-category`（tx, cat）／`recat-match`（re, cat：店名の正規表現で一括）／`unlink-payback`（back）／`remove-tx`（match）／`add-receipt`（tx）／`set-cat-budget`（budgets）

## コードを変えるとき
- 本番のもとはブランチ `claude/youthful-volta-a2knue`。**作業前に必ず fetch して取り込む**。ほかのセッションの変更を上書きしないため
- 編集するのは `ui/prototype.html`。`python3 scripts/build_app.py` で `app/` と `worker/static.js` を作る
- デプロイ：上の環境変数を付けて `npx wrangler deploy`
- 合言葉（APP_KEY）・freee のキーはチャットに出さない
