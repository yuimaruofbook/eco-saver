# eco-saver

Claude Code 用の省エネ開発 Skill。読む量・取り込むログ・書くコード・返答を削り、検証と安全性は削りません。
外部プロキシ・テレメトリ・追加パッケージは使いません。

| 軸 | 内容 | 実装 |
| :--- | :--- | :--- |
| Cache-Safe | 途中でモデル・effort を変えない。話題転換は `/clear` | `SKILL.md` |
| Read Less | 丸ごと読まず、必要範囲だけ読む | `SKILL.md` |
| Ingest Less | 大きな Bash 出力を先頭・末尾・エラー行に圧縮し、生ログを退避 | `compress_bash.py` |
| Build Less | 実装前の5段ラダーで最小差分にする | `SKILL.md` |
| Say Less | 結論から短く。コード・エラー・警告は原文維持 | `SKILL.md` |

## 導入

必要なもの: Claude Code、`python3`（3.9 以上）。Windows では Git Bash も必要です。

1. `.claude/skills/eco-saver/` を自分のプロジェクトの `.claude/skills/` にコピーする。
2. `.claude/settings.json` の `hooks` を自分の `.claude/settings.json` に統合する（既存の設定は上書きしない）。
3. 新しいセッションを始める。

フックなしで Skill だけ使うなら手順1だけで動きます。`/eco-saver full <依頼内容>` のように呼び出してください
（強度は `lite` / `full` / `ultra` / `off`）。

## フックの動作

- **SessionStart / SubagentStart**: `SKILL.md` を文脈に読み込ませます。その分のトークンは毎セッション・毎サブエージェントでかかります。
- **PostToolUse (Bash)**: 80行以上または3,500文字以上の出力が対象です。20%以上縮む場合だけ差し替えます。
  結果は Claude に渡る前に一度だけ差し替わるため、過去の会話は書き換えません。`Read` / `Edit` / `Write` には触れません。

圧縮された出力の末尾には生ログの場所が付き、行番号は生ログの行番号と一致します。

```text
... [raw lines 21-475 omitted] ...
[eco-saver: 501 lines -> 46 lines | raw saved -> /tmp/eco-saver-1000/0123456789abcdef.log]
```

## 制限と注意

- **失敗したコマンドの出力は圧縮されません。** 失敗時は別イベント（`PostToolUseFailure`）になり、出力を差し替えられないためです。
- `cat` などで Bash からファイルを読んだ場合も圧縮対象です。編集するファイルは `Read` で読んでください。
- 生ログは OS の一時フォルダの `eco-saver-<uid>/` に平文で残ります。コマンド出力に秘密情報が含まれる場合は注意し、不要になったら削除してください。自動削除はしません。
- Claude Code 自体が全文をファイルに退避するほど巨大な出力には触れません（全文の場所は Claude Code が示します）。
- 節約効果のベンチマークは未実施です。`ccusage` などで、キャッシュの読み書きを含む実費を確認してください。

## テスト

```bash
python3 -m unittest discover tests
```

## ライセンス

[MIT](LICENSE)
