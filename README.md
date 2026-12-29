# eco-saver

**30B 級のローカルモデル専用**の、[OpenCode](https://opencode.ai) 向け省トークン Skill です。
Qwen4-35B-A3B と Muse-Glimmer-1.5-30B を基準に作っています。

ローカルでは API 料金ではなく、**狭い文脈**と**入力処理の遅さ**が問題になります。
公称の文脈はどちらも約1Mトークンですが、手元のメモリでは 32K〜64K で動かすことが多いためです。

## 何をするか

| 問題 | 対策 |
| :--- | :--- |
| 作業前の固定部分が文脈を埋める | 短いプロンプトと6ツールだけの専用エージェント。長い `bash` の説明文も短縮 |
| `read` 1回で2,000行入る | 範囲指定なしなら150行、指定しても400行まで。1ターンに1ファイルずつと指示 |
| テストやビルドのログが長い | 先頭15行・末尾30行・エラー行に短縮。全文は保存し、行番号も一致 |
| `bash` の失敗がモデルに伝わらない | 0以外の終了コードを結果に書き足す |
| 同じ失敗を繰り返す | 同じ呼び出しで同じ結果が続いたら知らせる |
| タイトル生成の別リクエストがキャッシュを追い出す | タイトル生成を止める |

結果を短くするのは、モデルに初めて渡す前の一度だけです。過去の会話を書き換えないので、サーバーのキャッシュがそのまま使えます。
Qwen4 は層の4分の3が線形アテンションで、処理済みの状態を任意の位置まで巻き戻せないため、特に重要です。

## 実測

約2,200行のファイルに埋めた割引計算のバグを、失敗するテストを手がかりに直す課題です（OpenCode 1.19.6、単位はトークン）。

| | 開始時の入力 | 最大の文脈 | 時間 | 結果 |
| :--- | ---: | ---: | ---: | :--- |
| Muse（窓 64K）標準エージェント | 34,417 | 51,573（超過して要約が発生） | 78秒 | 修正できた |
| Muse（窓 64K）eco-saver | 5,007 | 7,351 | 39秒 | 修正できた |
| Qwen4（窓 32K）標準エージェント | 35,889 | — | — | 窓を超えて開始できない |
| Qwen4（窓 32K）eco-saver | 4,668 | 8,544 | 44秒 | 修正できた |

関数の引数を増やして呼び出し元2か所も直す課題も、eco-saver で両モデルが完了しました（45秒と51秒）。

- **各1回の計測**で、統計的な比較ではありません。
- 標準側には、計測環境に入っていた MCP サーバーとプラグインの分も含まれます。それらが無ければ差は小さくなります。
- Qwen4 は IQ3_XXS 量子化の派生版です。

## 導入

必要なもの: OpenCode 1.x（1.19.6 で確認）と、モデルを動かす OpenAI 互換サーバー。

### 1. モデルを登録する

`~/.config/opencode/opencode.json` に書きます。`limit` は公称値ではなく、**サーバーで確保した値**から決めます（[文脈を使い切る設定](#文脈を使い切る設定)）。

```json
{
  "provider": {
    "local": {
      "npm": "@ai-sdk/openai-compatible",
      "options": { "baseURL": "http://127.0.0.1:8080/v1", "timeout": 900000 },
      "models": {
        "qwen4-35b-a3b": {
          "tool_call": true,
          "reasoning": true,
          "temperature": true,
          "limit": { "context": 32768, "input": 32768, "output": 8192 }
        }
      }
    }
  }
}
```

### 2. eco-saver を入れる

次の**どちらか一方**を選びます。両方に入れると、プラグインが二重に動きます。

**A. 全体設定に入れる（すべてのプロジェクトで有効）**

1. ファイルをコピーする。

   ```bash
   git clone https://github.com/yuimaruofbook/eco-saver
   mkdir -p ~/.config/opencode/skills ~/.config/opencode/plugins
   cp -r eco-saver/.opencode/skills/eco-saver ~/.config/opencode/skills/
   cp eco-saver/.opencode/plugins/eco-saver.js ~/.config/opencode/plugins/
   ```

2. [`.opencode/opencode.json`](.opencode/opencode.json) の `default_agent`、`agent`、`compaction` を `~/.config/opencode/opencode.json` に書き足す。同じ項目がすでにあれば、上書きせずに中身を統合する。

更新するときは、`git pull` して同じ手順を繰り返します。

**B. プロジェクトごとに入れる**

`.opencode/` をプロジェクトにコピーします（すでにある場合は、中身を統合する）。

### 3. 確認する

OpenCode を起動し直します。既定のエージェントが `eco-saver` になっていれば完了です。
MCP や Web 取得を使うときは、Tab キーで `build` に切り替えます。その分、文脈を多く使います。

`~/.claude/CLAUDE.md` があると、OpenCode は毎回それも読み込みます。不要なら環境変数 `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT=1` を設定してください。

## 文脈を使い切る設定

OpenCode は `limit.input` がないと、「`context` − `output`」に達した時点で会話を要約します。
`limit.input` を書くと、「`input` − `compaction.reserved`」まで使えます。`reserved` は、次のツール結果が入る余白です（eco-saver では 6,144）。

| | サーバーの窓 | `limit` | 要約が始まる位置 |
| :--- | ---: | :--- | ---: |
| Qwen4 | 32,768 | `context` 32768 / `input` 32768 / `output` 8192 | 26,624 |
| Muse | 65,536 | `context` 65536 / `input` 57344 / `output` 8192 | 51,200 |

`input` の決め方は、サーバーが上限をどう扱うかで変わります。

- 出力の枠を自動で縮めるサーバー: `input` = `context`（計測した Qwen4 のサーバー）
- 「入力 + 最大出力」が窓を超えると拒否するサーバー: `input` = `context` − `output`（計測した Muse のサーバー）

上限近くまで詰めた長文に5つの値を埋めて答えさせたところ、Qwen4 は 31,763 トークン（97%）、Muse は 62,221 トークン（95%）で全部正しく答えました。
途中で要約が必要になる量のファイルを順に読む課題でも、要約をまたいで全問正解でした（Qwen4 は11ファイル、Muse は18ファイル）。Qwen4 では途中で上限エラーが出ることがありますが、OpenCode が要約して続行します。

## モデル別の設定

公式モデルカードの推奨値です。

| | [Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B) | [Muse-Glimmer-1.5-30B](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B) |
| :--- | :--- | :--- |
| temperature / top_p | 1.0 / 0.95 | 1.0 / 0.95 |
| top_k | 20 | 64 |
| 思考の深さ（既定） | `high` | `xhigh` |

- `temperature` と `top_p` は設定済みです。ただし `temperature` は、モデル登録に `"temperature": true` がないと送られません。
- `top_k` は送られません。サーバー側で指定してください（llama.cpp なら `--top-k`）。
- 思考の深さは下げすぎないでください。Qwen の公式カードは、やり直しが増えてかえって遅くなる場合があるとしています。
- サーバーの同時処理数を1にすると、文脈を1つの会話に全部使えます（llama.cpp なら `-np 1`）。

## 制限と注意

- **使えるツールは `read` `grep` `glob` `edit` `write` `bash` だけです。** MCP、Web 取得、サブエージェントが必要なら `opencode.json` の `permission` に足してください。その分、固定部分が増えます。
- **`bash` は一部を除いて確認なしで実行され、エージェントの設定は全体設定の `bash` 権限より優先されます。** 削除・push・reset などは確認しますが、文字列の一致で見ているだけなので、完全な防御ではありません。慎重に使うなら `"*": "allow"` を `"*": "ask"` に変えてください。
- `read` の上限などプラグインの動作は、他のエージェントやクラウドのモデルにも効きます。全体設定に入れると、すべてのプロジェクトが対象です。
- **`compaction.reserved` は、`limit.input` のあるすべてのモデルに効きます。** クラウドのモデルも使うなら、全体設定には `reserved` を書かないでください。6,144 では余白が足りず、大きなツール結果で上限を超えることがあります。省いた場合の余白は、最大出力と 20,000 の小さいほうです（上の表の Qwen4 と Muse では 8,192）。
- 短縮前のログは `.opencode/eco-saver-logs/` に平文で残ります。Git には入らず、7日を過ぎたものは、OpenCode を起動し直して次に短縮が起きたときに消えます。
- Claude Code には対応していません。以前の版は [`fd5b439`](https://github.com/yuimaruofbook/eco-saver/tree/fd5b439803fbca9f8958b64d833d2bde63bea0f1) にあります。

## テスト

```bash
node --test tests/
```

## ライセンス

[MIT](LICENSE)
