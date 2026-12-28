# herdr-work-map

チームの Project と Issue、そこで動いているコーディングエージェントを 1 枚の地図にする [Herdr](https://herdr.dev) のレイアウトです。データは Linear・GitHub Projects・Notion のどれかから読みます。[English](README.md)

- 左に Project、その右に Issue（状態・担当・期日・マイルストーン・依存・紐づく PR）、さらに右に各 Issue で動いているエージェントとヘッドレスのセッションを並べます
- エージェントは、タブ名・フォルダ・ブランチに Issue のキーがあればその Issue に結び付きます。キーは `ABC-12`（Linear・Notion）、`repo#12` または `#12`（GitHub）です。`gh issue develop` が作る名前のブランチ（`12-fix-login`）も結び付きます
- Issue や Project を押すと右の引き出しに中身が出ます。エージェントを押すと、そのターミナルが引き出しに出ます
- ソースは 1 つです。最初にマップを開いたときに選び、あとからマップ右上の「データの元」で変えられます

## ソース

| ソース | マップに出るもの | 要るもの |
|---|---|---|
| Linear | 自分の Issue と、自分が Lead の Project・足した Project の全 Issue | 個人の API キー（案内画面で入力） |
| GitHub | Organization かユーザーの下の自分の Issue と、足した GitHub Projects の全 Issue | `read:project` 付きでログインした `gh`（`gh auth refresh -s read:project`） |
| Notion | 自分の担当のタスクと、足した Project の全タスク | 内部インテグレーションのトークン（Project の DB と Task の DB に接続） |

Notion の Task の DB には、Project の DB への relation の列と、**unique ID** の列が要ります（マップはこの ID でエージェントとタスクを結び付けます）。状態・担当・期日の列は型で見つけます。

キーは macOS のキーチェーンに `herdr-linear`・`herdr-notion` として置きます（macOS 以外では `~/.config/herdr-app/data/issue-map/secrets/` に、自分だけが読める形で置きます）。

引き出しからのコメント投稿と、担当者のいない Issue の「未アサイン」を押して自分の担当にする操作は、Linear だけです。ほかのソースでは、ブラウザで Issue を開いて行います。Linear のキーに Issue を変更する権限がない場合は、変更できるキーを `herdr-linear-write` という名前で、同じ場所に保存してください。

## 入れ方

Herdr のエージェントに、バージョン（git のタグ。[CHANGELOG.md](CHANGELOG.md) を参照）を添えて頼みます。

```
Add the layout from github.com/takak2166/herdr-work-map at tag v0.3.0
```

手で入れる場合は、`layouts/work-map.json` と `mods/issue-map/` を `~/.config/herdr-app/` の同じ場所にコピーし、`keys.json` を自分のものに混ぜてから、`ctrl-shift-l`（または `layout.switch {name: "work-map"}`）で切り替えます。

## 動かすもの・読むもの

- ネットワーク: Linear か Notion の API（自分のキーで）。GitHub は `gh` 経由
- プログラム: `gh`（Issue・Project・PR の状態）、`hc`（エージェントの画面。Artifact のリンクを拾うため）、`security`（macOS のキーチェーン）
- フォルダの外のファイル: 直近のヘッドレスのセッション（Issue に結び付けて出すため）。`~/.claude/projects`、`~/.codex/sessions`、`~/.cursor`。読んだ内容（最初の依頼と最後の返事の冒頭）は `~/.config/herdr-app/data/issue-map/sessions-kept.tsv` に残し、次からは変わったものだけを読みます

## キー

| キー | 動作 |
|---|---|
| Cmd+Shift+F | マップを検索（題名・Issue のキー・PR 番号） |
| Cmd+Shift+A / E / I | 動作中 / 終了 / 入力待ちのエージェントだけ出す（もう一度で戻す） |
| Cmd+Shift+Enter | エージェントのターミナルを全画面に／戻す |
| Cmd+R | ソースを読み直す |

## 必要なもの

- macOS
- ログインした `gh`（PR の状態、GitHub のソース）。会社の GitHub（`<名前>.ghe.com`）の PR の状態も出すには、そちらにもログインしておきます

## ライセンス

MIT
