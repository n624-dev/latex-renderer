# B21 個人用フォント準備の通信 ID

[公開ゲートウェイ](../apps/public-mcp-gateway/src/personal-font-relay.ts) は HTTPS と Agent の両方で
`prepare_personal_fonts` を中継する。接続時に `mcp:fonts:prepare` を選び、
読み取りと変換も許可した場合に限る。既存の同意や更新時に追加しない。
取得と本人用の登録は [Remote](../apps/remote-mcp/src/font-relay.ts) が共通の取得設定と検査を使って行う。

`search`、`select`、`preview` が返す公開参照は、同意、本人のプロファイル、
付与、経路、資格情報またはファイル接続、選択内容の `digest` に結び付く。
各段階で最新の組を使う。`confirm` の応答を失った場合は同じ組で `result` を呼ぶ。
登録済みの `fontIds` は同じ同意と付与で `create_render` に渡せる。
公開側では元の ID やフォントファイルを保存しない。

## 接続先と Agent の対応確認

一操作ごとに [RendererDispatch.call](../apps/public-mcp-gateway/src/renderer-dispatch.ts)
で従来どおり `check_renderer_availability` を呼ぶ。認証済みの成功応答に限り、
`available: true` に加えて次の明示値を要求する。権限、版、ペアリングや署名の項目、
ツール一覧から推定しない。本番ではさらに `fontTool: 1` と必要な権限の報告を確認する。

| 経路 | 接続先からの応答 | Gateway の条件 |
| --- | --- | --- |
| [HTTPS](../apps/public-mcp-gateway/src/https-dispatch.ts) | JSON に `fontRpc: 1` | 同じ接続でこの応答を確認 |
| [Agent](../apps/public-mcp-gateway/src/agent-sockets.ts) | 同じ JSON と専用ヘッダー `Renderer-Font-Rpc: 1` | `fontRpc: 1` に加えて、新 Agent が付けた `agentFontRpc` と現在の接続世代の一致を確認 |

[接続先のローカル応答](../apps/remote-mcp/src/relay-agent.ts)の JSON に
`agentFontRpc` を含めない。旧 Agent は JSON をそのまま中継するので、接続先だけの
更新では対応と判定できない。[新 Agent](../apps/public-mcp-agent/src/agent.ts)
は添付のヘッダー変換と同じ位置で当該照会の正常な応答を調べ、
ファイル接続で確認済みの世代を設定する。世代は接続先への POST に含めない。
ヘッダー欠落、不正値、JSON に混入した Agent 専用項目では変換しない。
世代を接続先も知り得る構成は旧 Agent の単純転送と区別できないため対象外とする。
対応不明時は新規操作を送らず、
従来の照会・一般操作を維持する。

## 要求と応答の接続点

1. Gateway で同意、プロファイル、インスタンス、経路種別・ID、付与、
   接続世代 `connectionId` と操作 ID を固定する。照会前後、送信直前、応答時に
   有効な接続を読み直す。`source` は実際に送受信した要求に付随する内部情報で、
   応答本文から作らない。availability の `generation` は運用停止の世代を示す。
   HTTPS では資格情報の世代番号が再利用されるので、同じ保存済み資格情報かも
   確認する。Agent では制御接続の世代とファイル接続の実体の両方を照合する。
   この対応を保証できないときは `current` を未確定にして送らない。
2. 各経路の既存要求を組み立てた時点で、対象操作だけ最上位に `fontRpcId` と `fontDeadline` を
   追加する。Gateway が毎回 UUID v4 を生成する。引数、診断 ID、Agent 外側の
   RPC ID、承認要求 UUID、操作 ID は流用しない。照合情報や同意 ID は転送しない。
3. [Agent の受信検査](../apps/public-mcp-agent/src/gateway-connection.ts)と
   [HTTPS](../apps/remote-mcp/src/app.ts)・ローカルの接続先では、対象操作の
   拡張要求だけを厳格に検査する。Agent は検査後に元の項目を保って転送する。
   不正 UUID、他操作への追加、未知項目は拒否し、省略時は従来の処理を通す。
   [dispatchRelayOperation](../apps/remote-mcp/src/relay-operations.ts) の内側の
   JSON-RPC 要求に `id: fontRpcId ?? randomUUID()` を使う。
   権限や[本人の照合](remote-font-preparation-grants.md)は従来どおり別途必要。
4. 一度に一送信だけを待つ。一致した成功応答を一度だけ渡し、失敗や待機終了では
   `end()` で閉じる。切断・操作取消は信号で全体を閉じる。
   [837 の固定期限](public-mcp-font-preparation-cancellation.md)を延長しない。
   `fontDeadline` は Unix ミリ秒で、30 秒、各資格情報の期限、要求の残り時間のうち最短とする。
   取消を HTTPS では HTTP 要求の中断、Agent では RPC の取消で伝える。自動再送はしない。

## 互換試験

[拡張契約](../packages/contracts/src/font-relay.ts) は従来の要求と分けて検査する。
[照合試験](../tests/public-mcp-font-relay-correlation.test.ts) では旧形式も確認する。
期限のない拡張要求を使う登録試験は `offlineFonts` を注入した場合に限る。
通常の Remote は期限のない登録要求を拒否する。

[実際の要求形式を通す試験](../tests/public-mcp-font-relay-wire.test.ts)は
HTTPS の送信先と Agent のソケット・ローカル HTTP をメモリ内で置き換える。
照会、準備、一般操作、付与取消を既存のハンドラに渡す。
旧方式のオフライン試験では、同意内で一つの照合値を複数の操作に割り当てない。元の実行 RPC の成功応答で
開始または確定を照合できた操作だけ、明示的に再照会できる。
試験では Gateway の既存の送信中要求を参照する関数を Remote に注入する。
元の実行 RPC、照合値、今回の送信中 RPC が同じ操作に対応する場合だけ再照会を認める。
この関数はメモリ内の試験専用で、通信形式や本番の経路には加えない。
元応答を失った場合は別の通信 ID や付与取消で補わない。
接続終了後の観測条件は[取消判定](public-mcp-font-preparation-cancellation.md)を参照。
