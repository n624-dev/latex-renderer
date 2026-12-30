# B21 個人用フォント準備の通信 ID

決定 711、704、695 に基づく[オフライン用モジュール](../apps/public-mcp-gateway/src/font-relay-correlation.ts)。
[照合試験](../tests/public-mcp-font-relay-correlation.test.ts)と
[互換試験](../tests/public-mcp-font-relay-wire.test.ts)および[オフライン結合](public-mcp-font-preparation-cancellation.md)で使用する。
`prepare_personal_fonts` は試験用の操作名。本番の能力広告、ツール、取得・登録は無効のままとする。

## 接続先と Agent の対応確認

一操作ごとに [RendererDispatch.call](../apps/public-mcp-gateway/src/renderer-dispatch.ts)
で従来どおり `check_renderer_availability` を呼ぶ。認証済みの成功応答に限り、
`available: true` に加えて次の明示値を要求する。権限、版、ペアリングや署名の項目、
ツール一覧から推定しない。能力は認可を与えない。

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
2. 各経路の既存要求を組み立てた時点で、対象操作だけ最上位に `fontRpcId` を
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
   自動再送はしない。再送時も操作 ID と最初の `originalRpcId` を維持し、
   今回の `rpcId` を別に記録する。

## オフラインでの接続

[Gateway の試験用入口](../apps/public-mcp-gateway/src/font-relay-transport.ts)は同意単位で履歴を持つ。
HTTPS は注入した JSON クライアントでのみ、保存済みの世代と暗号文、接続先 URL を比較する。
照会と準備送信では資格情報の更新や 401 後の再送を行わない。
Agent は試験用の接続集合を注入する。制御世代と制御・ファイル接続の実体を比較し、
ファイル接続だけを交換しても無効とする。両経路とも認証済みの照会で
読み取り、レンダリング、個人用フォント準備の三権限を確認する。
送信直前に実際の送り先を比較し、応答時にも保存情報と接続を読み直す。

[拡張契約](../packages/contracts/src/font-relay.ts)は旧スキーマと分離した。
Agent は試験用のローカル通信を注入して明示的に有効化した場合に限り、
ファイル接続上の照会を変換する。Remote の試験用依存がない構成は従来の形式だけを受け付ける。
通常の起動、権限、公開ツール一覧、保存形式は変わらない。

[実際の要求形式を通す試験](../tests/public-mcp-font-relay-wire.test.ts)は
HTTPS の送信先と Agent のソケット・ローカル HTTP をメモリ内で置き換える。
照会、準備、一般操作、付与取消を既存のハンドラに渡す。
同意内で一つの照合値を複数の操作に割り当てない。元の実行 RPC の成功応答で
開始または確定を照合できた操作だけ、明示的に再照会できる。
試験では Gateway の既存の送信中要求を参照する関数を Remote に注入する。
元の実行 RPC、照合値、今回の送信中 RPC が同じ操作に対応する場合だけ再照会を認める。
この関数はメモリ内の試験専用で、通信形式や本番の経路には加えない。
元応答を失った場合は別の通信 ID や付与取消で補わない。
接続終了後の観測条件は[取消判定](public-mcp-font-preparation-cancellation.md)を参照。
