# B21 接続先での個人用フォント準備の再照合

## 通常起動

[Remote の起動処理](../apps/remote-mcp/src/runtime.ts)は直接 OAuth、公開 HTTPS、Agent で
一つの [個人用フォント処理](../apps/remote-mcp/src/personal-fonts.ts)を使う。
接続時に読み取り、変換、個人用フォントの取得と登録を許可する。
管理者の取得許可と一般利用者への許可は既定でオフ。
[共通処理](personal-font-preparation.md)が取得元、選択、検査、登録先を確認する。
追加の承認画面はない。Agent は新しい付与の承認応答が届くまで取得権限を保存しない。

[認証の再確認](../apps/remote-mcp/src/font-preparation-grant.ts)は、
直接接続と HTTPS ではアクセス・トークンとその付与、Agent では承認済みの付与を読み直す。
接続 ID は経路、サーバー、本人、セキュリティ版、資格情報、付与とその期限に結び付く。
資格情報が替わると前の選択を使えない。公開側はさらに
[同意と通信経路](public-mcp-font-relay-correlation.md)に参照を結び付ける。
中継先は転送権限と現行権限の両方を要求し、通信 ID と期限を検査する。
通信が中断したときは処理を止める。公開側の取消は中断または付与の失効が届いてから
接続先で観測できる。先に確定した登録は残る。

登録の確定時も同じ SQLite 接続で本人と権限を確認する。Agent は Renderer の同期取引内で
付与 DB の書き込みを予約して読み直し、確定またはロールバック後に予約を解放する。
別の書き込みと競合して予約できなければ登録を止める。
応答を失ったら同じ接続で同じ `reference` と `digest` を `result` に渡す。
確定した本人用の有効な組だけが `fontIds` を返す。再起動後も再照会できる。
[通常経路の試験](../tests/font-fetch.test.ts)では取得から変換ジョブへの指定まで、
[認可試験](../tests/remote-personal-fonts.test.ts)では権限と中継の入力を確認する。

## オフライン試験の実行順

1. 元 API が [previewRemoteRegistration](../apps/remote-mcp/src/font-registration.ts) で
   操作別の確認を発行し、既存の単回参照で表示内容と計画を照合する。
   `current()` はその接続の生きた認証状態と確認済み計画から同期的に読み直す。
   接続 ID は再利用しない。利用者 ID、所有者、公開範囲、資格情報、期限を
   ツール引数から受け取らない。切断、取消、承認待ち、観測不能なら拒否する。
2. Renderer の `BEGIN IMMEDIATE` 内で利用者の有効状態と security version を照合する。
   直接と公開 HTTPS は同じ DB 接続で `verifyAccessToken` を呼び、利用者、
   クライアント、resource、付与 ID、トークンとファミリーの失効・期限を確認する。
   Agent は下記の排他中に本人の承認済み付与を引き直す。
   公開経路は接続先インスタンスも照合し、転送権限と現行付与の積集合を使う。
   個人用の `mcp:fonts:prepare` に加え、文書読取に `mcp:read`、
   描画準備に `mcp:render` を要求する。管理者の例外はない。
3. 新規登録先は本人の private、第三者利用なしに限る。
   Source は `getOwnedReady`、保存版は `ProjectOperations.revision` で
   Project、版、その Source への権限を確認する。Source の ID とハッシュも固定する。
   [個人用照合](personal-font-preparation.md)で版の固定情報も含め、
   同じ Renderer 接続で、確認済みの選択と現在の全件を照合し、欠落・共有・
   別人・変更があれば取引を中止する。
4. [共通の固定の配布元試験](../tests/helpers/local-font-registration.ts)で API と Worker が
   別接続で配布元の情報を照合し、計画をそれぞれ組み立てる。付与、接続、文書、操作、
   承認要求と準備 ID を結んだ要約を計画に含める。実際の取得は行わない。
   SQLite の配給には既存の短命な証明欄を使う。Remote 専用の起動内鍵で、
   計画を含む配給要求全体のハッシュと最長 15 秒の期限を認証する。
   同一プロセス内の Worker 接続は資格情報も確定手段も持たない。
   別プロセスや再起動後にはこの証明を検証できない。
5. 元 API の `registerOffline` だけが Worker の検査結果を消費する。
   Agent は付与 DB を先に排他する。Renderer の同じ書込取引で、追加分の
   private 登録、確定記録、配給削除の後にも、付与・本人・権限・文書・選択・
   計画・期限・取消を再確認する。失敗時はすべて戻す。
   [結果照合](remote-font-preparation-receipts.md)に検査成功や試行結果を使わない。
   `beginRemoteFontPreparation` と `commitForTest` は排他単体試験用に残す。

## オフライン試験での Agent の別 DB と拒否条件

単独の `lookup` では、付与あり → 別接続で本人が取消を確定 →
Renderer で旧結果を使って登録、の順が成立する。Renderer の排他だけでは防げない。

[LocalRelayGrants](../apps/remote-mcp/src/relay-grants.ts) の同じハンドルで
先に付与 DB の `BEGIN IMMEDIATE` を取り、その内側で Renderer の書込取引を行う。
付与 DB は読み取りだけに使い、Renderer の COMMIT または ROLLBACK の後に
外側を ROLLBACK して解放する。先に取消が確定すれば再照合で拒否し、
先に確定側が排他を取れば他接続の取消は解放まで書き込めない。
同一ハンドルの再入による取消・close も拒否する。競合で排他を取れない場合や
同一ファイルを二接続から書込予約する構成では拒否し、事前照会に戻さない。
両 DB を同時に更新する原子性は提供しない。通常の SQLite 排他が効く同一ファイルを
全利用者が開くことが前提で、稼働中の DB ファイル差替えには対応しない。
