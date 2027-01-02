# CLI の選択と確認

呼び出し元から追った静的点検。実行結果は CI で確認する。各行の「入力」は以下の動作を組み合わせて読む。選択とその直後の確認は同じ行に併記した。対象や同名比較、不可逆性が該当しない欄は「対象なし」「固定」「参照」「選択のみ」などで区別した。

| 入力 | Esc | Ctrl+C / EOF | 無効入力と幅 | 非 TTY |
| --- | --- | --- | --- | --- |
| 選択 | 親メニューへ。最上位と単独起動は終了 | SIGINT と入力終了を区別して対話終了 | 番号・許可した別名以外は前画面と入力行を消去。全角・折返しを数え、選択中の末尾を保持 | 利用者と管理は ID と引数を使う。JSON でも選択を起動しない |
| 入力 | 操作を取り消して呼出メニューへ | いずれも終了、途中の文字列を送信しない | 改行で確定した空欄だけ既定値の対象。文字列は項目別の検証。プロンプトは端末で折返し | 既存の引数・標準入力を維持 |
| 確認 | 同上。肯定しない | 同上。肯定しない | 表示対象を折り返す。空欄・不一致は非承認。[y/N] は小文字の y のみ | 必須の --yes、プレビュー値等を維持 |
| サーバー | 選択は親へ、入力と確認は実行せずメニューへ。独立処理は終了 | 中断で終了。入力終了を既定値として扱わない | 選択は共通再描画。設定は項目検証、確認は表の語句。本文は端末または共通表示で折返し | ウィザードは端末限定。単独コマンドは既存の明示引数・承認値 |
| 専用 | その手続を中止 | 中断または入力終了で拒否 | 一致しない語句、先行入力や期限切れは承認しない。非表示入力、説明の折返しは端末依存 | 専用端末が必須 |

共通実装は packages/server-setup-core/src/terminal-picker.mjs。以下の「一覧」は表示名、地域別日時、状態等を用い、人は同名かつ同メールの場合のみ ID を表示する。その他は同じページで無害化・正規化後の名前と表示時刻が重なれば区別できる長さの ID 末尾を選択・確認に付ける。手入力では ID を確認する。選択画面にある Enter の初期位置は確認の肯定には使わない。

利用者・管理とも、ジョブの結果取得では一覧で取得可能な成果物を照会し、期限切れ、削除中、削除済みを除く。PDF が必要な操作では PDF の有無も確認する。旧サーバーでは応答に含まれる状態と期限で判定し、最終的な可否は取得時にサーバーが検査する。利用者の履歴、保存版、プロジェクト、ソース、環境検索と管理のページ付き一覧では、次のカーソルを既存条件と併用し、同じカーソルの繰り返しで停止する。通知の現行 API は単一ページで、次ページは模擬応答で検査する。

## 利用者

apps/cli/src/menu.ts の group と各操作、picker.ts の navigation、targets.ts の configureTargetSelection を照合。直接コマンドで引数が揃っていれば既存の必須オプションの検査に戻す。

| 画面・呼出 | 対象・同名 | 変更と確認 | 入力 |
| --- | --- | --- | --- |
| group 最上位 | 接続名、固定の操作名 | 選択のみ | 選択 |
| group 変換・ソース・プロジェクト・保存版・共有下書き・ジョブ・保存領域・要件・環境・インストールの各階層 | 各階層の固定操作 | 選択のみ、戻ると親の一覧 | 選択 |
| compile 文書 | ファイル名か手入力パス | 選択のみ | 選択・入力 |
| compile エンジン | 自動または固定名 | 選択のみ | 選択 |
| compile 出力 | 入力と PDF のパス | 置換の不可逆性を表示 | 確認 |
| svg | PDF に SVG を追加 | 任意条件 | 確認 |
| preflight.ts reviewFiles | 参照元・行・欠落パス | ローカル追加、続行を別に判断 | 入力・確認 |
| list 次ページ | 表示行と ID、カーソル | 参照 | 選択 |
| pick Project | 一覧・最近・手入力 | 詳細、最終版、保存、下書き、容量、要件の親 | 選択・入力 |
| pick revision | 選択プロジェクト配下の一覧 | 変換・履歴・ZIP・保護・整理の対象 | 選択・入力 |
| pick Source | 一覧・最近・手入力 | 再利用、詳細、取得 | 選択・入力 |
| job 取得元 | 最近・保存版・手入力・履歴 | 選択のみ | 選択・入力 |
| history | 固定の状態 | 絞込のみ | 選択 |
| pick Job | 一覧。操作で可否を判定 | 詳細・再試行・SVG・履歴・マニフェスト・取得 | 選択・入力 |
| compare | PDF 1 と 2、ジョブ・ハッシュ | 比較のみ | 選択・入力 |
| rendered | 受理済みジョブ、固定操作 | 更新・エラー・取得・固定フォント表示 | 選択 |
| download | 全部・PDF・プレビューとページ | 取得形式 | 選択・入力 |
| includeJobSource | 選んだジョブのソース | 同梱可否 | 確認 |
| output(true) | 出力先。ダウンロードと SVG 再試行 | 上書き前に不可逆性 | 入力・確認 |
| jobs cancel | ジョブ一覧または ID | 中止の不可逆性 | 選択・確認 |
| jobs delete | 同上 | 対象と削除の不可逆性 | 選択・確認 |
| projects create 再試行 | 作成名と元の要求 | 同じキーを再利用 | 確認 |
| projects rename | 対象と新名 | 改名 | 選択・入力・確認 |
| projects delete | プロジェクト一覧 | 削除と保存版 ZIP の警告 | 選択・確認 |
| changeFinal 登録 | プロジェクト・保存版・ジョブ | 現在の選択版を条件に反映 | 選択・確認 |
| changeFinal 解除 | 現在の最終版とプロジェクト | 選択版を条件に解除 | 選択・確認 |
| draft put | プロジェクト・版・各パス | 追加の質問後に置換警告 | 選択・入力・確認 |
| draft render | プロジェクト・版を再表示 | 試行実行 | 選択・確認 |
| projects unprotect | プロジェクト・保存版 | 保護解除 | 選択・確認 |
| pickRevisions | 選択済みを除き追加 | 計画のみでは削除しない | 選択・確認 |
| cleanup | 対象版一覧・計画 | メニューと対話コマンドはプロジェクトと全対象を計画と照合。残す版があれば全件中止。承認後に同じハッシュで適用。明示ハッシュは全 ID 必須 | 選択・確認 |
| cleanup-status | 同じ接続・プロジェクトで送信した整理を選択。中止した計画は除外 | 読取のみ。接続切替で破棄。単独照会は元のハッシュ必須 | 選択 |
| targets.ts set-retention | 方針、対象プロジェクト、該当時は保存版・ジョブ | 期限変更は同一対象と方針の計画を確認後に適用 | 選択・確認 |
| requirements edit | プロジェクト・版・入力ファイル | 置換警告 | 選択・入力・確認 |
| setup repair | 管理対象の設定のみ | 修復 | 確認 |
| integrations MCP | 固定クライアント | 選択のみ | 選択 |
| integrations Skill | 固定クライアント | 選択のみ | 選択 |
| integrations 実行 | 両方の対象と導入先 | 設定変更 | 確認 |
| removeClient 認証情報 | 全キー | 保持・削除の選択 | 確認 |
| removeClient Skill | 管理対象 | 保持・削除の選択 | 確認 |
| removeClient 実行 | パス・クライアント・保持条件 | 削除警告 | 確認 |
| connection | 一意な接続名と origin | セッション内のみ。切替時に最近の対象を破棄 | 選択 |
| connection-menu.ts 操作 | 固定 4 操作 | 選択のみ | 選択 |
| 既定接続 | 名前と origin | 選択で切替。再選択可 | 選択 |
| 接続追加・上書き | 名前と origin | 既存なら置換警告、キーは非表示 | 入力・確認 |
| 保存キーの移行 | 名前と origin | 移行先の承認 | 入力・確認 |
| 接続の削除 | 名前と origin | 取消不能の表示と削除確認 | 選択・確認 |

personal-fonts.ts は本番コマンド未接続のオフライン用。事前表示・別確認・結果・取消は提示された番号のみを受理し、無効入力と終了で閉じる。対象は注入した入力で、同名一覧と非 TTY 分岐は該当しない。

## 管理

apps/admin-cli/src/menu.ts の select、field、chooseOption と index.ts のコマンド登録、picker.ts の pickFields、pickAdmin、resolveAdmin を照合。対象選択付き変更では --yes 指定済みでも再確認する。一般メニューは実行確認後にだけ必須の --yes を補う。明示 ID と全必須値を指定した直接実行は従来どおり。

| 画面・呼出 | 対象・同名 | 変更と確認 | 入力 |
| --- | --- | --- | --- |
| select ルート・各コマンド階層 | 固定のコマンド名と説明 | 子を選択。親自身の実行は別項目 | 選択 |
| field・詳細設定・任意フラグ | 項目名と許容値 | 取消時は引数を破棄。秘密入力は非表示 | 入力・確認 |
| chooseOption 監査 | フィルター、固定候補 | 絞込のみ | 選択 |
| chooseOption 保持 | キーと設定語 | 既定に戻す操作を区別 | 選択 |
| --user / --service-account-id / --source-id | 利用者メール付き一覧、サービス、ソース | 任意条件の省略と取消を区別 | 選択 |
| auth login / logout | 現在の管理資格情報 | 保存・削除を実行確認。秘密値は再表示しない | 入力・確認 |
| users create | 新規名、メール、役割、認証方式・識別子 | 作成を実行確認 | 入力・確認 |
| users get | 名前・メール・一覧 | 参照 | 選択 |
| users enable | 同上 | 有効化 | 選択・確認 |
| users disable | 同上 | 無効化 | 選択・確認 |
| users update | 同上と新しい役割・名前・メール | 権限変更、メール消去を区別 | 選択・確認 |
| users set-password | 同上とログイン名 | 変更とセッション終了。パスワードは表示しない | 選択・確認 |
| users unlink-identity 利用者 | 同上。明示利用者でも詳細を照合 | 外部 ID 選択へ | 選択 |
| identity | 認証元、発行者、subject、認証元メール、一覧 | 利用者と識別子を並べ解除警告 | 選択・確認 |
| requests 承認方式 | 既存への紐付けか役割指定 | 方式選択だけでは送らない | 確認・入力 |
| requests approve 申請 | 名前・メール・認証元。選択後に必ず詳細を一覧と照合。区別できない候補だけ併記し、確認に issuer と subject を表示 | 識別不能・不一致・詳細拒否で停止 | 選択 |
| requests approve 役割 | 同じ申請と役割 | 権限と新規作成の結果を表示 | 確認 |
| requests approve --user | 選択した利用者または指定 ID。詳細の名前・メール・役割を確認 | 申請と紐付け先、全権限付与を表示 | 選択・確認 |
| requests decline | 承認と同じ一覧・詳細照合 | issuer と subject、却下警告 | 選択・確認 |
| service-accounts get | 名前、所有者、種別、一覧 | 参照 | 選択 |
| service-accounts create | 所有者名とメール、新規名 | 作成 | 選択・確認 |
| service-accounts enable | サービス一覧 | 有効化 | 選択・確認 |
| service-accounts disable | サービス一覧 | 無効化 | 選択・確認 |
| service-accounts update | サービス一覧と新しい値 | 更新 | 選択・確認 |
| service-accounts delete | サービス一覧 | 無効化と全キー失効の警告 | 選択・確認 |
| api-keys create 所有先 | サービス一覧 | 発行対象の選択 | 選択 |
| scopes 用途 | 標準・詳細・管理 | 標準権限または個別選択 | 選択 |
| scopes 個別 | 権限文字列、選択済みは除外 | 保存まで未発行 | 選択 |
| api-keys create 確認 | 名前・サービス・権限・期限 | 発行。値は結果のみ | 入力・確認 |
| api-keys get | 名前、作成日時、異なる所属や状態 | 全状態を参照 | 選択 |
| api-keys revoke | 未失効。期限切れも含む | 失効警告 | 選択・確認 |
| api-keys rotate | 有効なキーのみ、無効な所属を除外 | 交換と旧キー失効の警告 | 選択・確認 |
| jobs get / download | ジョブ一覧。取得は保存中の成果物があるもの | 詳細・取得 | 選択 |
| jobs cancel | 実行中等の対象一覧 | 中止警告 | 選択・確認 |
| jobs delete | 終了済み一覧 | 削除警告 | 選択・確認 |
| jobs bulk-delete | 重複除外、手入力の追加・完了 | 全対象に削除警告 | 選択・確認 |
| jobs retry | 終了済み一覧 | 再実行 | 選択・確認 |
| jobs retry-svg | PDF 成功、SVG 再試行可能 | 再実行 | 選択・確認 |
| sources get / download | ソース一覧 | 詳細・取得 | 選択 |
| sources create | パス、登録先キー一覧 | 登録 | 選択・確認 |
| sources reference | ソースと参照先キー一覧 | 一時参照の発行 | 選択・確認 |
| sources render | ソースと描画用キー一覧 | 実行 | 選択・確認 |
| sources delete | 削除可能な一覧 | 削除警告 | 選択・確認 |
| notifications get | 閉じたものを含む一覧。次ページも all=true を維持 | 参照 | 選択 |
| notifications seen | 開いている未読一覧 | 全員の既読化 | 選択・確認 |
| ticket-keys revoke | 使用中以外の kid | 失効警告 | 選択・確認 |
| tex operation | 操作履歴一覧 | 参照。update operation は ID 入力のみ | 選択 |
| system set-font-updates | フォント一覧・revision | 保存と週次更新の条件を説明して変更確認 | 選択・確認 |
| system config set / reset | キー・値・利用者またはホスト | 適用と既定復帰を区別 | 選択・入力・確認 |
| system apply-retention | 種類・利用者・対象計画 | 適用前計画を照合。ハッシュ非表示 | 確認 |
| backup retention set | 上限と削除計画 | 計画確認。トークン非表示 | 確認 |
| system confirm-fontsource | 復元後の停止解除 | 確認値省略時は再検査し、リスク説明後に承認。preview は参照 | 入力・確認 |
| 一般実行確認 | maintenance enable/disable、worker pause/resume/drain、backup create/verify、tex country set/clear・policy・apply・rollback・revalidate・cleanup・refresh、update check・policy・refresh・apply・rollback | コマンド別に確認。引数のない固定操作は同名比較対象なし。参照専用の list/status 等は変更なし | 入力・確認 |

書込専用では一覧と詳細がともに 403 の場合、申請承認・却下以外は手入力 ID を確認し、サーバーが最終判定する。申請一覧はページ分割なし。異常な応答では一覧全体の処理を中止する。

## サーバー

deploy/scripts の各 .mjs を対象とした。確認の省略は既存の非対話契約のみ。復旧と認証では既存のロック、期限、照合、再検証を保持する。

| 呼出・画面 | 対象・同名 | 変更と確認 | 入力 |
| --- | --- | --- | --- |
| n624-latex-server 起動方式 | 端末・ブラウザー | 選択のみ。無効番号は再入力 | サーバー |
| 初回準備 | バージョンと準備内容 | PREPARE | サーバー |
| server-setup-cui runSession | カテゴリー・機能・終了 | 選択のみ | サーバー |
| 設定読取失敗時 | ホスト機能・復元 | 復旧経路を保持 | サーバー |
| 設定一覧 | 項目と現値 | 編集のみ | サーバー |
| editSetting スケジュール | 固定候補 | 下書きのみ | サーバー |
| 出力方式 | 固定候補 | 下書きのみ | サーバー |
| 保持設定 | 値と別名 | 下書きのみ | サーバー |
| 認証方式 | 固定方式 | 下書きのみ | サーバー |
| LAN インターフェース | 名前・アドレス・ネットワーク | 選択または手入力 | サーバー |
| その他の設定 | 項目・値・リセット | 検証後に下書き | サーバー |
| ownerPreparation | PREPARE、方式、所有者 ID | 任意準備と必須準備を区別 | サーバー |
| OIDC 準備 | subject 指定か秘密のみ | 戻ると入力を中断 | サーバー |
| installCredentials | 初期所有者・秘密・証明書 | パスワード再入力。秘密は非表示 | サーバー |
| 設定反映 | 差分と影響 | APPLY と事前確認値 | サーバー |
| 中断済み設定の復旧 | ホスト上の状態 | RECOVER | サーバー |
| 適用失敗後の復旧 | 失敗した処理 | RECOVER。自動再試行なし | サーバー |
| runIngressPolicyCui | テンプレート・操作・影響 | APPLY | サーバー |
| runDeliveryCui チャンネル | webhook / SMTP、保存済み ID | 選択のみ | サーバー |
| 配信操作 | 変更・種類・テスト・停止 | 選択のみ | サーバー |
| 配信種類 | 選択印と固定項目 | 明示完了まで未送信 | サーバー |
| SMTP 接続方式 | TLS 等の固定候補 | 入力のみ | サーバー |
| 配信反映 | チャンネル・宛先の確認項目 | APPLY とバージョン | サーバー |
| runSetupBackupCui 初回 | 作成・再読込 | 作成を明示選択 | サーバー |
| 保持上限・整理 | 候補値・削除ファイル一覧 | PRUNE とプレビュー値 | サーバー |
| server-host-cui offerAgent | スキップ・登録・リレー | 選択のみ | サーバー |
| agentAction | 登録・交換は origin、停止・廃止は操作名 | 変更は APPLY。状態は参照 | サーバー |
| localAction | ローカル操作名 | 一覧と診断は参照 | サーバー |
| ownerInput | 方式・所有者・ログイン名または issuer と subject | 初期化・所有者準備は APPLY | サーバー |
| enableUser | 利用者 ID | APPLY | サーバー |
| issueKey | サービス ID | APPLY、キーは発行後のみ | サーバー |
| revokeAll | 全対象 | APPLY | サーバー |
| repair | Web / MCP キー ID | APPLY | サーバー |
| retire | 旧キーと交換先 ID | APPLY | サーバー |
| revokeTicket | kid・期限・理由 | APPLY | サーバー |
| ticket-key-command ticketMenu | 交換・削除可能な kid と理由 | 事前計画後 y | サーバー |
| ticketCommand remove | 使用中と待機中を除外 | 削除対象選択 | サーバー |
| ticketCommand rotate / remove | 計画と kid | y。明示承認値は従来どおり | サーバー |
| relay-https-command relayMenu | 有効化・無効化 | 事前計画後 y | サーバー |
| relayCommand | 公開先・操作・サービス | y | サーバー |
| restore-command pickArchive | ファイル名・日時・サイズ | preview は参照。apply は名前の完全一致 | サーバー |
| restoreMenu 復旧候補 | 一覧不能時も RECOVER | 選択後に RECOVER を再入力 | サーバー |
| server-config-cli apply | 秘密を除いた計画 | y、再読込と承認値検査 | サーバー |
| backup-retention | 整理計画 | y、プレビュー値検査 | サーバー |
| OIDC サインイン | 所有者・対象世代 | Enter の後、別途 CONFIRM | 専用 |
| OIDC 保管分の破棄 | 保持開始と影響 | DISCARD | 専用 |
| authentication-return-terminal | POLICY / RETAINED、必要時所有者 ID | RETURN と選んだ語。ブラウザー照合を保持 | 専用 |
| public-address-return-terminal 変更・復帰 | 現在と移行先 origin | CHANGE / RETURN と都度の確認語 | 専用 |
| 移行確定 | 証拠・移行先・有効期限 | 独立した COMMIT 確認 | 専用 |
| 公開先復旧 | ホストの未完了状態 | RECOVER | 専用 |

## 未確認事項

ローカル実行、型検査、ビルド、実機、ブラウザー、CI は未実施。端末ごとの幅計算、極端に長い一項目が画面高を超える場合のスクロール、翻訳の自然さ、実サービスでの権限差と競合は実環境で未確認。ホストの承認・復旧経路は既存試験と追加の取消試験で確認する。CI 記録の再現手順は [表示例](README.md) を参照。
