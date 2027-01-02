# B21 接続先での個人用フォント準備の再照合

[内部モジュール](../apps/remote-mcp/src/font-preparation-grant.ts)と
[オフライン試験](../tests/remote-font-preparation-grant.test.ts)の範囲は
Renderer の本人、現行付与、文書、選択、確認から登録確定と取消結果の照合まで。
[専用権限の同意条件](font-supply-contract.md#b21-personal-font-permission)は変わらない。
実経路からは呼び出さない。試験だけが `test_commits` を用意する。

## 実行順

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

## Agent の別 DB と拒否条件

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

## 本番接続までに残る条件

現行の `identityFromAuth` は元資格情報と接続寿命を保持せず、中継先の
`dispatchRelayOperation` は合成トークンを使う。公開側で転送後に Gateway の
同意が消え、接続先の付与取消が遅れれば、転送時の権限と接続先の DB だけからは
取消を検出できない。Agent の承認応答待ちも付与行だけでは判定できない。
試験の `current()` は接続中の最新の転送権限と承認状態をローカルで供給する。
これを保証できない実経路は拒否する。DB 排他中に Gateway に問い合わせない。
確認参照の接続限定、公開側の失効伝達と接続先での確定順序、元 API の生存確認、
全件照合を統合して検証するまで公開しない。
