---
title: myfinance｜家計簿アプリ 開発ログ（2026-11）
tags: [myfinance, 家計簿, 開発]
---

# myfinance｜家計簿アプリ

- URL：https://myfinance.toneclown17.workers.dev（スマホのホーム画面に追加して使う）
- 仕組み：Cloudflare Worker ＋ KV。ログインなし、合言葉（APP_KEY）で同期
- コード：GitHub `samaraizu/myfinance` ブランチ `claude/youthful-volta-a2knue`（CLAUDE.md に扱い方）

## データの出どころ
- カード明細：freee（アメックスほか）から自動取り込み
- Amazon：freee の Amazon 口座の注文と、アメックスの「アマゾン」明細を金額で照合
- レシート：Google Cloud Vision で読み取り（GCP `smart-ledger-ea931` のキー。Smart Ledger アプリ本体は削除済み）
- PayPay：スクショを Vision で読む
- 予算：Notion「01.ねえ、いま幸せ？」の「生活への投資」→カテゴリ予算、「Work」→Subscriptions
- dis：Google カレンダーの「dis」予定の日のアメックス明細（飲食店らしいもの）を自動で dis に

## 決めたこと
- 月の予算 ¥100,000。カテゴリ予算：dis ¥50,000／Food ¥20,000／Friends ¥10,000／Hobbies ¥3,000
- Subscriptions は月の予算から外し、別欄で表示
- ペイバックは明細に紐付けなくても先に登録できる（未紐付けはオレンジ表示）。明細をタップして Cash / PayPay で登録・紐付け
- 開いたら Summary。横スワイプでタブ切り替え。タブだけ上に固定
- FV：Spent this month（下に Paybacks）／Fixed / month を横並び、その下に予算の進み具合

## 学んだこと・注意
- 同期が止まるのはスマホの合言葉が Cloudflare の APP_KEY とずれたとき。今はオレンジの帯で警告が出る
- iPhone はホーム画面のアプリと Safari で保存場所が別
- 複数の Claude セッションで同じアプリを触ると、デプロイで互いの変更を上書きする。作業前に最新を取り込む
- 別セッションに見せるとき：「samaraizu/myfinance のブランチ claude/youthful-volta-a2knue を開いて、CLAUDE.md を読んで、本番データを確認して」
