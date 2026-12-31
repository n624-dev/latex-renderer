import {
  terminalDisplayLocale,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";

const english = {
  nextBackup: "Next backup",
  nextBackupVerification: "Next backup verification",
  nextSystemCleanup: "Next system cleanup",
  notScheduled: "Not scheduled",
  workWaiting: "Waiting for other work to finish",
  userUsage: "Account, identities, usage and limits",
  providerEmail: "Email supplied by the identity provider. Verify identity separately.",
  sign_in_pending: "Access requests",
  approveRequest: "Approve",
  declineRequest: "Decline",
  linkExisting: "Link to existing user ID",
  texHistory: "TeX history reason and result",
  notifications: "Notifications",
  notificationList: "List open notifications",
  notificationGet: "Read a notification",
  notificationSeen: "Mark as seen for everyone",
  notificationAll: "Include closed notifications",
  update_failed: "Application update failed",
  update_withheld: "Automatic update on hold",
  image_failed: "TeX image operation failed",
  image_withheld: "TeX image change on hold",
  security_fix_missing: "Security fix missing from the active image",
  security_check_failed: "Security check inconclusive",
  backup_failed: "Backup failed",
  backup_stale: "Backup missing or overdue",
  storage_low: "Storage nearly full",
  worker_unavailable: "Worker unavailable",
  delivery_failed: "Notification delivery failed",
  font_update_available: "Font update available",
  font_pack_update_available: "Font pack update available",
  font_license_changed: "Font licence changed",
  font_security_issue: "Font security issue",
  font_original_damaged: "Original font file missing or damaged",
  font_compatibility_changed: "Font compatibility changed",
  font_auto_update_failed: "Automatic font update failed",
  font_auto_repair_failed: "Automatic font repair failed",
  font_unavailable: "A font was unavailable in the last 24 hours",
  updater_unavailable: "Updater unavailable",
  emergencyStop: "lockdown — New requests, views and downloads are blocked. Transfers stop. Running renders return to the queue until an administrator lifts the stop.",
  policyPreflight: "Preflight switched updates to notify only. Automatic updates resume after the application and Updater both succeed.",
  policyRollback: "Rollback switched updates to notify only. Enable automatic updates again when ready.",
  retentionImpact: "Existing items changed: {count}. Applies to newly admitted jobs.",
  retentionConfigured: "Configured",
  retentionOneOffEffective: "Effective for one-off Jobs",
  retentionProjectEffective: "Effective for Project Jobs",
  retentionSharedSource: "A future one-off render can extend the deadline of an existing shared Source.",
  pinningSetting: "Allow users to keep conversion results without expiry",
  projectOutputMode: "New projects",
  storageYes: "Yes",
  storageNo: "No",
  timedOutputs: "Timed",
  finalOnly: "Final version only",
  individualOutputs: "Selected conversions",
  latestSuccess: "Latest successful conversion",
  allSuccesses: "All successful conversions",
  retentionUser: "User ID for this limit",
  previewRetentionChange: "Preview a retention change",
  previewRetentionReset: "Omit the value to preview a reset",
  configIntegerRequired: "Enter a non-negative integer.",
  configPercentageRequired:
    "Enter a percentage above 0 and up to 100 with at most two decimals, or off.",
  sourceOwnerKey: "ID of the render key whose user will own the Source",
  renderSourceAfterRegistration: "Queue a Job after registration",
  registerAndOptionallyRenderSource:
    "Register a directory or ZIP and optionally render it",
  showOrPreviewBackupRetention: "Show or preview local backup retention",
  confirmBackupRetention: "Confirm backup retention limits and prune now",
  backupRetentionMaxAge: "maximum archive age in days",
  backupRetentionMaxGenerations: "maximum number of backup generations",
  backupRetentionMaxBytes: "maximum total archive size in bytes",
  backupRetentionLimitsRequired:
    "Specify all three limits as integers. Days and generations must be positive. Bytes may be zero.",
  backupRetentionSavedPruneFailed: "Retention policy saved. Pruning failed.",
  adminOverride: "Admin override",
  hostSetting: "Host setting",
  builtInDefault: "Built-in default",
  returnToHostDefault: "Return to host default",
  runtimeSettingSummary:
    "Effective value: {value} {unit} ({source}) Host default: {fallback} {unit} Allowed range: {minimum}–{maximum} {unit}",
  modeMustBeNotifyOrAutomatic: "mode must be notify or automatic",
  chooseExactlyOneOfLanguageAll:
    "Choose exactly one of --language, --all-languages, or --clear-languages",
  texEnvironmentOperationFailed: "TeX environment operation failed",
  applicationUpdateFailed: "Application update failed",
  adminCredentialStored: "Admin credential stored.",
  adminCredentialMissing: "Admin credential missing",
  adminCredentialRemoved: "Admin credential removed.",
  dpapiStorageFailed: "DPAPI storage failed",
  adminCredentialMustBeARegular:
    "Admin credential must be a regular file owned by the current user with mode 0600",
  passwordOrExternal: "password or external",
  latestYyyyMmDdWeeklyYyyy:
    "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM, or sha256:...",
  inputIsNotAnAdminApi: "Input is not an admin API key",
  credentialInputExceedsTheSizeLimit: "Credential input exceeds the size limit",
  externalProviderSubject: "external provider subject",
  passwordLoginName: "password login name",
  texEnvironmentReconnectingToAdminApi:
    "TeX environment: reconnecting to Admin API...",
  readTheInitialPasswordFromStandard:
    "read the initial password from standard input, never argv",
  readTheNewPasswordFromStandard:
    "read the new password from standard input, never argv",
  choosePasswordWithLoginNameAnd:
    "Choose password with --login-name and --password-stdin, or external with --subject",
  manageTheTexLiveBaseImage:
    "Manage the TeX Live base image and language collections",
  filterTheSharedLanguageCatalogWithout:
    "filter the shared language catalog without changing its server-provided order",
  selectEveryLanguageCollectionReturnedBy:
    "select every language collection returned by the common API",
  selectZeroOptionalLanguageCollections:
    "select zero optional language collections",
  rebuildAnUnavailableDatedImageLocally:
    "rebuild an unavailable dated image locally",
  reasonRecordedInTheAuditLog: "reason recorded in the audit log",
  cannotUseAllLanguagesWhileThe:
    "Cannot use --all-languages while the TeX Live language catalog is unavailable",
  updateTheSelfHostedLatexRenderer:
    "Update the self-hosted latex-renderer application from immutable GitHub Releases",
  configureBothCloudflareAccessServiceToken:
    "Configure both Cloudflare Access service-token fields, or neither for Standalone",
} as const;
type Message = keyof typeof english;
type Catalog = Readonly<Record<Message, string>>;
const locale = terminalDisplayLocale(process.env);
const select: Partial<Record<DisplayLocale, () => Catalog>> = {
  ja: () => ({
    nextBackup: "次回のバックアップ",
    nextBackupVerification: "次回のバックアップ検証",
    nextSystemCleanup: "次回のシステム整理",
    notScheduled: "予定なし",
    workWaiting: "ほかの処理の完了待ち",
    userUsage: "アカウント、ログイン情報、使用量と上限を表示",
    providerEmail: "メールアドレスは認証元の情報です。別の方法で本人を確認してください。",
    sign_in_pending: "利用申請",
    approveRequest: "承認",
    declineRequest: "承認しない",
    linkExisting: "既存のユーザーIDに紐付ける",
    texHistory: "TeXの操作履歴、理由と結果",
    notifications: "通知",
    notificationList: "未解決の通知を表示",
    notificationGet: "通知を確認",
    notificationSeen: "全員の既読にする",
    notificationAll: "解決済みも表示",
    update_failed: "アプリ更新に失敗",
    update_withheld: "自動更新を保留中",
    image_failed: "TeX イメージの操作に失敗",
    image_withheld: "TeX イメージの変更を保留中",
    security_fix_missing: "使用中のイメージにセキュリティ修正が未適用",
    security_check_failed: "セキュリティを確認できません",
    backup_failed: "バックアップに失敗",
    backup_stale: "バックアップがないか古すぎます",
    storage_low: "空き容量が残りわずかです",
    worker_unavailable: "Worker が応答しません",
    delivery_failed: "通知を送信できませんでした",
    font_update_available: "フォントの新版があります",
    font_pack_update_available: "フォントパックの新版があります",
    font_license_changed: "フォントのライセンスが変わりました",
    font_security_issue: "フォントにセキュリティ上の問題があります",
    font_original_damaged: "フォントの原本が見つからないか破損しています",
    font_compatibility_changed: "フォントの互換性が変わりました",
    font_auto_update_failed: "フォントの自動更新に失敗しました",
    font_auto_repair_failed: "フォントの自動修復に失敗しました",
    font_unavailable: "過去24時間に利用できないフォントがありました",
    updater_unavailable: "Updater が応答しません",
    emergencyStop: "lockdown — 新しいリクエスト、閲覧、ダウンロードを拒否し、転送を中断します。実行中の変換は待ち行列に戻り、管理者が解除するまで待機します。",
    policyPreflight: "事前確認で更新を通知のみに変更しました。アプリと Updater の更新が両方成功すると自動適用に戻ります。",
    policyRollback: "ロールバックで更新を通知のみに変更しました。必要に応じて自動適用を再設定してください。",
    retentionConfigured: "設定値",
    retentionOneOffEffective: "単発ジョブの実効保持期間",
    retentionProjectEffective: "プロジェクトジョブの実効保持期間",
    retentionSharedSource: "今後の単発レンダリングで、既存の共有ソースの保持期限が延長されることがあります。",
    retentionImpact: "既存データへの影響：{count}件。新たに受け付けるジョブに適用されます。",
    pinningSetting: "変換結果を期限なしで保存することを許可",
    projectOutputMode: "新規プロジェクト",
    storageYes: "はい",
    storageNo: "いいえ",
    timedOutputs: "期限付き",
    finalOnly: "最終版のみ",
    individualOutputs: "選んだ変換",
    latestSuccess: "成功した最新の変換",
    allSuccesses: "成功した変換すべて",
    retentionUser: "制限を適用する利用者ID",
    previewRetentionChange: "保持設定の変更をプレビュー",
    previewRetentionReset: "値を省略すると既定値への変更をプレビュー",
    configIntegerRequired: "0以上の整数を入力してください。",
    configPercentageRequired: "0より大きく100以下の割合（小数第2位まで）、またはoffを入力してください。",
    sourceOwnerKey: "入力データの所有者となるユーザーのレンダリングキーID",
    renderSourceAfterRegistration: "登録後にジョブをキューに追加する",
    registerAndOptionallyRenderSource:
      "フォルダーまたはZIPを登録し、必要に応じて描画する",
    showOrPreviewBackupRetention:
      "ローカルバックアップの保持設定を表示、変更をプレビュー",
    confirmBackupRetention: "バックアップの保持上限を確定してすぐに整理",
    backupRetentionMaxAge: "バックアップの最大保持日数",
    backupRetentionMaxGenerations: "バックアップの最大保持世代数",
    backupRetentionMaxBytes: "バックアップの最大合計バイト数",
    backupRetentionLimitsRequired:
      "3つの上限をすべて整数で指定してください。日数と世代数は1以上、バイト数は0以上です。",
    backupRetentionSavedPruneFailed:
      "保持設定を保存しました。バックアップの整理に失敗しました。",
    adminOverride: "管理者による上書き",
    hostSetting: "ホスト設定",
    builtInDefault: "組み込みの既定値",
    returnToHostDefault: "ホスト既定値に戻す",
    runtimeSettingSummary:
      "実効値：{value} {unit}（{source}）、ホスト既定値：{fallback} {unit}、設定可能範囲：{minimum}～{maximum} {unit}",
    modeMustBeNotifyOrAutomatic: "mode の許容値：notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "--language、--all-languages、--clear-languages のいずれか1つだけを指定してください。",
    texEnvironmentOperationFailed: "TeX環境：処理に失敗しました。",
    applicationUpdateFailed: "アプリ更新に失敗",
    adminCredentialStored: "管理者の認証情報：保存しました。",
    adminCredentialMissing: "管理者の認証情報：見つかりません。",
    adminCredentialRemoved: "管理者の認証情報：削除しました。",
    dpapiStorageFailed: "DPAPIによる保存：処理に失敗しました。",
    adminCredentialMustBeARegular:
      "管理者の認証情報 は現在のユーザーが所有し、モード0600の通常ファイルでなければなりません。",
    passwordOrExternal: "password または external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM または sha256:...",
    inputIsNotAnAdminApi: "入力は管理用APIキーではありません。",
    credentialInputExceedsTheSizeLimit:
      "入力した認証情報 が上限を超えています。",
    externalProviderSubject: "外部プロバイダーのサブジェクト",
    passwordLoginName: "パスワードログイン名",
    texEnvironmentReconnectingToAdminApi: "TeX環境：Admin APIへ再接続中…",
    readTheInitialPasswordFromStandard:
      "初期パスワードは必ず標準入力から読み取る。argvは使用しない",
    readTheNewPasswordFromStandard:
      "新しいパスワードは必ず標準入力から読み取る。argvは使用しない",
    choosePasswordWithLoginNameAnd:
      "password は --login-name と --password-stdin、external は --subject と組み合わせて指定",
    manageTheTexLiveBaseImage:
      "TeX Liveのベースイメージと言語コレクションを管理",
    filterTheSharedLanguageCatalogWithout:
      "サーバーの並び順を保ったまま共通の言語カタログを絞り込む",
    selectEveryLanguageCollectionReturnedBy:
      "共通APIが返すすべての言語コレクションを選択",
    selectZeroOptionalLanguageCollections:
      "任意の言語コレクションを一つも選択しない",
    rebuildAnUnavailableDatedImageLocally:
      "利用できない日付指定イメージをローカルで再ビルド",
    reasonRecordedInTheAuditLog: "監査ログに記録する理由",
    cannotUseAllLanguagesWhileThe:
      "TeX Live言語カタログが利用できない間は --all-languages を使用できません",
    updateTheSelfHostedLatexRenderer:
      "不変のGitHub Releasesからセルフホスト版latex-rendererを更新",
    configureBothCloudflareAccessServiceToken:
      "Cloudflare Accessのサービストークンは両方の項目を設定してください。Standaloneでは両方とも未設定にします",
  }),
  "zh-CN": () => ({
    nextBackup: "下次备份",
    nextBackupVerification: "下次备份验证",
    nextSystemCleanup: "下次系统清理",
    notScheduled: "未安排",
    workWaiting: "正在等待其他任务完成",
    userUsage: "查看账户、登录身份、用量和上限",
    providerEmail: "邮箱来自身份提供商。请另行核实身份。",
    sign_in_pending: "访问申请",
    approveRequest: "批准",
    declineRequest: "拒绝",
    linkExisting: "关联已有用户 ID",
    texHistory: "TeX 历史 原因和结果",
    notifications: "通知",
    notificationList: "列出未解决的通知",
    notificationGet: "查看通知",
    notificationSeen: "为所有人标为已读",
    notificationAll: "包括已解决的通知",
    update_failed: "应用更新失败",
    update_withheld: "自动更新已暂停",
    image_failed: "TeX 镜像操作失败",
    image_withheld: "TeX 镜像更改已暂停",
    security_fix_missing: "当前镜像缺少安全修复",
    security_check_failed: "安全检查结果不确定",
    backup_failed: "备份失败",
    backup_stale: "备份缺失或过期",
    storage_low: "存储空间即将耗尽",
    worker_unavailable: "Worker 不可用",
    delivery_failed: "通知发送失败",
    font_update_available: "有新版字体",
    font_pack_update_available: "有新版字体包",
    font_license_changed: "字体许可已更改",
    font_security_issue: "字体存在安全问题",
    font_original_damaged: "字体原件丢失或损坏",
    font_compatibility_changed: "字体兼容性已更改",
    font_auto_update_failed: "字体自动更新失败",
    font_auto_repair_failed: "字体自动修复失败",
    font_unavailable: "过去 24 小时内有字体不可用",
    updater_unavailable: "Updater 不可用",
    emergencyStop: "lockdown — 拒绝新请求、查看和下载，并中断传输。正在运行的渲染任务会返回队列，等待管理员解除暂停。",
    policyPreflight: "预检已将更新改为仅通知。应用和 Updater 均更新成功后将恢复自动更新。",
    policyRollback: "回滚已将更新改为仅通知。准备好后可重新启用自动更新。",
    retentionConfigured: "配置值",
    retentionOneOffEffective: "单次任务的实际保留时长",
    retentionProjectEffective: "项目任务的实际保留时长",
    retentionSharedSource: "未来的单次渲染可能会延长现有共享源文件的保留期限。",
    retentionImpact: "受影响的现有条目：{count}。适用于新接收的任务。",
    pinningSetting: "允许无限期保留转换结果",
    projectOutputMode: "新项目",
    storageYes: "是",
    storageNo: "否",
    timedOutputs: "限时保留",
    finalOnly: "仅最终版",
    individualOutputs: "选定的转换",
    latestSuccess: "最近一次成功转换",
    allSuccesses: "所有成功转换",
    retentionUser: "受限用户 ID",
    previewRetentionChange: "预览保留设置变更",
    previewRetentionReset: "省略该值可预览重置",
    configIntegerRequired: "请输入非负整数。",
    configPercentageRequired: "请输入大于 0 且不超过 100 的百分比（最多两位小数），或输入 off。",
    sourceOwnerKey: "用于指定源文件所有者的渲染密钥 ID",
    renderSourceAfterRegistration: "登记后将任务加入队列",
    registerAndOptionallyRenderSource: "登记文件夹或 ZIP，并可选择渲染",
    showOrPreviewBackupRetention: "查看或预览本地备份保留策略",
    confirmBackupRetention: "确认备份保留上限并立即清理",
    backupRetentionMaxAge: "备份最长保留天数",
    backupRetentionMaxGenerations: "最多保留的备份代数",
    backupRetentionMaxBytes: "备份总大小上限（字节）",
    backupRetentionLimitsRequired:
      "请将三个上限都指定为整数。天数和代数须为正数，字节数可以为零。",
    backupRetentionSavedPruneFailed: "已保存保留策略。清理备份失败。",
    adminOverride: "管理员覆盖",
    hostSetting: "主机设置",
    builtInDefault: "内置默认值",
    returnToHostDefault: "恢复主机默认值",
    runtimeSettingSummary:
      "生效值：{value} {unit}（{source}），主机默认值：{fallback} {unit} 允许范围：{minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic: "mode 的允许值：notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "请从 --language、--all-languages、--clear-languages 中选择且仅选择一项。",
    texEnvironmentOperationFailed: "TeX 环境：操作失败。",
    applicationUpdateFailed: "应用更新失败",
    adminCredentialStored: "管理员凭据：已保存。",
    adminCredentialMissing: "管理员凭据：未找到。",
    adminCredentialRemoved: "管理员凭据：已移除。",
    dpapiStorageFailed: "DPAPI 保存：操作失败。",
    adminCredentialMustBeARegular:
      "管理员凭据 必须是当前用户拥有且权限为 0600 的普通文件。",
    passwordOrExternal: "password 或 external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM 或 sha256:...",
    inputIsNotAnAdminApi: "输入不是管理 API 密钥。",
    credentialInputExceedsTheSizeLimit: "凭据输入 超出上限。",
    externalProviderSubject: "外部提供方主体",
    passwordLoginName: "密码登录名",
    texEnvironmentReconnectingToAdminApi: "TeX 环境：正在重新连接管理 API…",
    readTheInitialPasswordFromStandard:
      "仅从标准输入读取初始密码，绝不通过 argv",
    readTheNewPasswordFromStandard: "仅从标准输入读取新密码，绝不通过 argv",
    choosePasswordWithLoginNameAnd:
      "选择 password 并提供 --login-name 和 --password-stdin，或选择 external 并提供 --subject",
    manageTheTexLiveBaseImage: "管理 TeX Live 基础镜像和语言集合",
    filterTheSharedLanguageCatalogWithout:
      "筛选共享语言目录，保留服务器提供的顺序",
    selectEveryLanguageCollectionReturnedBy: "选择公共 API 返回的所有语言集合",
    selectZeroOptionalLanguageCollections: "不选择任何可选语言集合",
    rebuildAnUnavailableDatedImageLocally: "在本地重建不可用的日期版本镜像",
    reasonRecordedInTheAuditLog: "记入审计日志的原因",
    cannotUseAllLanguagesWhileThe:
      "TeX Live 语言目录不可用时无法使用 --all-languages",
    updateTheSelfHostedLatexRenderer:
      "从不可变的 GitHub Releases 更新自托管的 latex-renderer 应用",
    configureBothCloudflareAccessServiceToken:
      "Cloudflare Access 的服务令牌字段必须两个都填写；Standalone 模式下应都不填",
  }),
  ko: () => ({
    nextBackup: "다음 백업",
    nextBackupVerification: "다음 백업 검증",
    nextSystemCleanup: "다음 시스템 정리",
    notScheduled: "예약 없음",
    workWaiting: "다른 작업이 끝나기를 기다리는 중",
    userUsage: "계정, 로그인 정보, 사용량 및 한도 보기",
    providerEmail: "인증 제공자가 보낸 이메일입니다. 별도로 본인을 확인하세요.",
    sign_in_pending: "이용 신청",
    approveRequest: "승인",
    declineRequest: "거절",
    linkExisting: "기존 사용자 ID에 연결",
    texHistory: "TeX 기록 사유와 결과",
    notifications: "알림",
    notificationList: "미해결 알림 목록",
    notificationGet: "알림 보기",
    notificationSeen: "모두에게 읽음으로 표시",
    notificationAll: "해결된 알림 포함",
    update_failed: "앱 업데이트 실패",
    update_withheld: "자동 업데이트 보류 중",
    image_failed: "TeX 이미지 작업 실패",
    image_withheld: "TeX 이미지 변경 보류 중",
    security_fix_missing: "사용 중인 이미지에 보안 패치가 필요합니다",
    security_check_failed: "보안 확인 불가",
    backup_failed: "백업 실패",
    backup_stale: "백업이 없거나 오래되었습니다",
    storage_low: "저장 공간 부족",
    worker_unavailable: "Worker 사용 불가",
    delivery_failed: "알림 전송 실패",
    font_update_available: "새 글꼴 버전이 있습니다",
    font_pack_update_available: "새 글꼴 팩 버전이 있습니다",
    font_license_changed: "글꼴 라이선스가 변경되었습니다",
    font_security_issue: "글꼴 보안 문제",
    font_original_damaged: "글꼴 원본이 없거나 손상되었습니다",
    font_compatibility_changed: "글꼴 호환성이 변경되었습니다",
    font_auto_update_failed: "글꼴 자동 업데이트 실패",
    font_auto_repair_failed: "글꼴 자동 복구 실패",
    font_unavailable: "지난 24시간 동안 사용할 수 없는 글꼴이 있었습니다",
    updater_unavailable: "Updater 사용 불가",
    emergencyStop: "lockdown — 새 요청, 조회, 다운로드를 차단하고 전송을 중단합니다. 실행 중인 렌더링은 대기열로 돌아가 관리자가 중지를 해제할 때까지 기다립니다.",
    policyPreflight: "사전 점검으로 업데이트가 알림 전용으로 바뀌었습니다. 앱과 Updater 업데이트가 모두 성공하면 자동 업데이트가 재개됩니다.",
    policyRollback: "롤백으로 업데이트가 알림 전용으로 바뀌었습니다. 준비되면 자동 업데이트를 다시 켜세요.",
    retentionConfigured: "설정값",
    retentionOneOffEffective: "일회성 작업의 실제 보존 기간",
    retentionProjectEffective: "프로젝트 작업의 실제 보존 기간",
    retentionSharedSource: "이후 일회성 렌더링에서 기존 공유 소스의 보존 기한이 연장될 수 있습니다.",
    retentionImpact: "영향을 받는 기존 항목: {count}개. 새로 접수되는 작업에 적용됩니다.",
    pinningSetting: "변환 결과 무기한 보관 허용",
    projectOutputMode: "새 프로젝트",
    storageYes: "예",
    storageNo: "아니요",
    timedOutputs: "기간 지정",
    finalOnly: "최종본만",
    individualOutputs: "선택한 변환",
    latestSuccess: "최근 성공한 변환",
    allSuccesses: "성공한 모든 변환",
    retentionUser: "제한을 적용할 사용자 ID",
    previewRetentionChange: "보존 설정 변경 미리보기",
    previewRetentionReset: "값을 생략하면 기본값 복원을 미리 볼 수 있습니다",
    configIntegerRequired: "0 이상의 정수를 입력하세요.",
    configPercentageRequired: "0보다 크고 100 이하인 비율(소수점 둘째 자리까지) 또는 off를 입력하세요.",
    sourceOwnerKey: "소스를 소유할 사용자의 렌더 키 ID",
    renderSourceAfterRegistration: "등록 후 작업을 대기열에 추가",
    registerAndOptionallyRenderSource:
      "폴더 또는 ZIP을 등록하고 필요에 따라 렌더링",
    showOrPreviewBackupRetention: "로컬 백업 보존 설정 확인 또는 미리 보기",
    confirmBackupRetention: "백업 보존 한도를 확정하고 지금 정리",
    backupRetentionMaxAge: "최대 백업 보존 일수",
    backupRetentionMaxGenerations: "보존할 최대 백업 세대 수",
    backupRetentionMaxBytes: "백업의 최대 총 크기(바이트)",
    backupRetentionLimitsRequired:
      "세 가지 한도를 모두 정수로 지정하세요. 일수와 세대 수는 양수이며 바이트 수는 0일 수 있습니다.",
    backupRetentionSavedPruneFailed:
      "보존 정책을 저장했습니다. 백업 정리에 실패했습니다.",
    adminOverride: "관리자 재정의",
    hostSetting: "호스트 설정",
    builtInDefault: "기본 제공 값",
    returnToHostDefault: "호스트 기본값으로 되돌리기",
    runtimeSettingSummary:
      "적용 값: {value} {unit} ({source}) 호스트 기본값: {fallback} {unit} 허용 범위: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic: "mode에 허용되는 값: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "--language, --all-languages, --clear-languages 중 하나만 지정하세요.",
    texEnvironmentOperationFailed: "TeX 환경: 작업이 실패했습니다.",
    applicationUpdateFailed: "앱 업데이트 실패",
    adminCredentialStored: "관리자 자격 증명: 저장했습니다.",
    adminCredentialMissing: "관리자 자격 증명: 찾을 수 없습니다.",
    adminCredentialRemoved: "관리자 자격 증명: 삭제했습니다.",
    dpapiStorageFailed: "DPAPI 저장: 작업이 실패했습니다.",
    adminCredentialMustBeARegular:
      "관리자 자격 증명: 현재 사용자 소유의 권한 0600인 일반 파일이어야 합니다.",
    passwordOrExternal: "password 또는 external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM 또는 sha256:...",
    inputIsNotAnAdminApi: "입력값이 관리 API 키 형식이 아닙니다.",
    credentialInputExceedsTheSizeLimit:
      "입력한 자격 증명: 한도를 초과했습니다.",
    externalProviderSubject: "외부 공급자 주체",
    passwordLoginName: "비밀번호 로그인 이름",
    texEnvironmentReconnectingToAdminApi:
      "TeX 환경: Admin API에 다시 연결하는 중…",
    readTheInitialPasswordFromStandard:
      "초기 비밀번호는 반드시 표준 입력으로만 읽고 argv는 사용하지 않음",
    readTheNewPasswordFromStandard:
      "새 비밀번호는 반드시 표준 입력으로만 읽고 argv는 사용하지 않음",
    choosePasswordWithLoginNameAnd:
      "password에는 --login-name 및 --password-stdin을, external에는 --subject를 지정하세요",
    manageTheTexLiveBaseImage: "TeX Live 기본 이미지 및 언어 모음 관리",
    filterTheSharedLanguageCatalogWithout:
      "서버가 제공한 순서를 유지하며 공통 언어 카탈로그 필터링",
    selectEveryLanguageCollectionReturnedBy:
      "공통 API가 반환한 모든 언어 모음 선택",
    selectZeroOptionalLanguageCollections:
      "선택적 언어 모음을 하나도 선택하지 않음",
    rebuildAnUnavailableDatedImageLocally:
      "사용할 수 없는 날짜 지정 이미지를 로컬에서 다시 빌드",
    reasonRecordedInTheAuditLog: "감사 로그에 기록할 사유",
    cannotUseAllLanguagesWhileThe:
      "TeX Live 언어 카탈로그를 사용할 수 없을 때는 --all-languages를 사용할 수 없습니다",
    updateTheSelfHostedLatexRenderer:
      "변경 불가능한 GitHub Releases에서 자체 호스팅 latex-renderer 앱 업데이트",
    configureBothCloudflareAccessServiceToken:
      "Cloudflare Access 서비스 토큰 필드는 둘 다 설정하고 Standalone에서는 둘 다 비워 두세요",
  }),
  es: () => ({
    nextBackup: "Próxima copia de seguridad",
    nextBackupVerification: "Próxima verificación de la copia",
    nextSystemCleanup: "Próxima limpieza del sistema",
    notScheduled: "Sin programar",
    workWaiting: "Esperando a que terminen otras tareas",
    userUsage: "Ver la cuenta, las identidades, el uso y los límites",
    providerEmail: "El correo procede del proveedor de identidad. Verifica la identidad por separado.",
    sign_in_pending: "Solicitudes de acceso",
    approveRequest: "Aprobar",
    declineRequest: "Rechazar",
    linkExisting: "Vincular al ID de un usuario existente",
    texHistory: "Historial de TeX motivo y resultado",
    notifications: "Notificaciones",
    notificationList: "Listar notificaciones abiertas",
    notificationGet: "Leer una notificación",
    notificationSeen: "Marcar como leída para todos",
    notificationAll: "Incluir notificaciones cerradas",
    update_failed: "Falló la actualización de la aplicación",
    update_withheld: "Actualización automática en pausa",
    image_failed: "Falló la operación de imagen de TeX",
    image_withheld: "Cambio de imagen de TeX en pausa",
    security_fix_missing: "Falta un parche de seguridad en la imagen activa",
    security_check_failed: "Comprobación de seguridad no concluyente",
    backup_failed: "Falló la copia de seguridad",
    backup_stale: "Copia de seguridad ausente o atrasada",
    storage_low: "Almacenamiento casi lleno",
    worker_unavailable: "Worker no disponible",
    delivery_failed: "Error al enviar notificaciones",
    font_update_available: "Nueva versión de una fuente",
    font_pack_update_available: "Nueva versión de un paquete de fuentes",
    font_license_changed: "Cambió la licencia de una fuente",
    font_security_issue: "Problema de seguridad en una fuente",
    font_original_damaged: "Falta el original de una fuente o está dañado",
    font_compatibility_changed: "Cambió la compatibilidad de una fuente",
    font_auto_update_failed: "Falló la actualización automática de una fuente",
    font_auto_repair_failed: "Falló la reparación automática de una fuente",
    font_unavailable: "Una fuente no estuvo disponible en las últimas 24 horas",
    updater_unavailable: "Updater no disponible",
    emergencyStop: "lockdown — Se bloquean las nuevas solicitudes, las consultas y las descargas. Las transferencias se detienen. Los trabajos en curso vuelven a la cola hasta que un administrador reanude el servicio.",
    policyPreflight: "La comprobación previa activó solo los avisos. Las actualizaciones automáticas se reanudarán cuando la aplicación y el Updater se actualicen correctamente.",
    policyRollback: "La reversión activó solo los avisos. Vuelve a activar las actualizaciones automáticas cuando quieras.",
    retentionConfigured: "Configurado",
    retentionOneOffEffective: "Efectivo para tareas puntuales",
    retentionProjectEffective: "Efectivo para tareas de proyecto",
    retentionSharedSource: "Un renderizado puntual futuro puede ampliar el plazo de una fuente compartida existente.",
    retentionImpact: "Elementos existentes afectados: {count}. Se aplica a las tareas nuevas.",
    pinningSetting: "Permitir guardar resultados de conversión sin caducidad",
    projectOutputMode: "Proyectos nuevos",
    storageYes: "Sí",
    storageNo: "No",
    timedOutputs: "Temporal",
    finalOnly: "Solo la versión final",
    individualOutputs: "Conversiones elegidas",
    latestSuccess: "Última conversión correcta",
    allSuccesses: "Todas las conversiones correctas",
    retentionUser: "ID del usuario al que se aplica el límite",
    previewRetentionChange: "Previsualizar un cambio de retención",
    previewRetentionReset: "Omite el valor para previsualizar el restablecimiento",
    configIntegerRequired: "Introduce un número entero no negativo.",
    configPercentageRequired:
      "Introduce un porcentaje mayor que 0 y de hasta 100, con dos decimales como máximo, u off.",
    sourceOwnerKey:
      "ID de la clave de renderizado del usuario que será propietario de la fuente",
    renderSourceAfterRegistration:
      "Poner un trabajo en cola después del registro",
    registerAndOptionallyRenderSource:
      "Registrar una carpeta o un ZIP y renderizarlo si se desea",
    showOrPreviewBackupRetention:
      "Mostrar o previsualizar la retención de copias locales",
    confirmBackupRetention: "Confirmar los límites y depurar las copias ahora",
    backupRetentionMaxAge: "antigüedad máxima de la copia en días",
    backupRetentionMaxGenerations: "número máximo de generaciones de copias",
    backupRetentionMaxBytes: "tamaño total máximo de las copias en bytes",
    backupRetentionLimitsRequired:
      "Indica los tres límites como enteros. Los días y las generaciones deben ser positivos. Los bytes pueden ser cero.",
    backupRetentionSavedPruneFailed:
      "Se guardó la política de retención. La depuración falló.",
    adminOverride: "Valor fijado por el administrador",
    hostSetting: "Configuración del servidor",
    builtInDefault: "Valor predeterminado integrado",
    returnToHostDefault: "Restablecer el valor predeterminado del servidor",
    runtimeSettingSummary:
      "Valor efectivo: {value} {unit} ({source}) Valor predeterminado del servidor: {fallback} {unit} Intervalo permitido: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic:
      "Valores permitidos para mode: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Especifique exactamente una opción: --language, --all-languages o --clear-languages.",
    texEnvironmentOperationFailed: "Entorno TeX: la operación ha fallado.",
    applicationUpdateFailed:
      "Falló la actualización de la aplicación",
    adminCredentialStored: "Credencial de administración: se ha guardado.",
    adminCredentialMissing: "Credencial de administración: no se encuentra.",
    adminCredentialRemoved: "Credencial de administración: se ha eliminado.",
    dpapiStorageFailed: "Almacenamiento DPAPI: la operación ha fallado.",
    adminCredentialMustBeARegular:
      "Credencial de administración: se requiere un archivo normal del usuario actual con permisos 0600.",
    passwordOrExternal: "password o external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM o sha256:...",
    inputIsNotAnAdminApi:
      "La entrada no corresponde a una clave de la API de administración.",
    credentialInputExceedsTheSizeLimit:
      "Entrada de credenciales: se supera el límite.",
    externalProviderSubject: "sujeto del proveedor externo",
    passwordLoginName: "nombre de acceso con contraseña",
    texEnvironmentReconnectingToAdminApi:
      "Entorno TeX: Reconectando con la Admin API…",
    readTheInitialPasswordFromStandard:
      "leer la contraseña inicial de la entrada estándar, nunca de argv",
    readTheNewPasswordFromStandard:
      "leer la contraseña nueva de la entrada estándar, nunca de argv",
    choosePasswordWithLoginNameAnd:
      "Elija password con --login-name y --password-stdin, o external con --subject",
    manageTheTexLiveBaseImage:
      "gestionar la imagen base de TeX Live y las colecciones de idiomas",
    filterTheSharedLanguageCatalogWithout:
      "filtrar el catálogo compartido de idiomas conservando el orden del servidor",
    selectEveryLanguageCollectionReturnedBy:
      "seleccionar todas las colecciones de idiomas devueltas por la API común",
    selectZeroOptionalLanguageCollections:
      "no seleccionar ninguna colección de idiomas opcional",
    rebuildAnUnavailableDatedImageLocally:
      "reconstruir localmente una imagen fechada no disponible",
    reasonRecordedInTheAuditLog:
      "motivo que se registra en el registro de auditoría",
    cannotUseAllLanguagesWhileThe:
      "No se puede usar --all-languages si el catálogo de idiomas de TeX Live no está disponible",
    updateTheSelfHostedLatexRenderer:
      "actualizar la aplicación autoalojada latex-renderer desde versiones inmutables de GitHub Releases",
    configureBothCloudflareAccessServiceToken:
      "Configure los dos campos del token de servicio Cloudflare Access, o ninguno en Standalone",
  }),
  pt: () => ({
    nextBackup: "Próximo backup",
    nextBackupVerification: "Próxima verificação de backup",
    nextSystemCleanup: "Próxima limpeza do sistema",
    notScheduled: "Sem agendamento",
    workWaiting: "Aguardando a conclusão de outras tarefas",
    userUsage: "Ver a conta, as identidades, o uso e os limites",
    providerEmail: "O e-mail vem do fornecedor de identidade. Confirme a identidade separadamente.",
    sign_in_pending: "Pedidos de acesso",
    approveRequest: "Aprovar",
    declineRequest: "Recusar",
    linkExisting: "Associar ao ID de um utilizador existente",
    texHistory: "Histórico do TeX motivo e resultado",
    notifications: "Notificações",
    notificationList: "Listar notificações abertas",
    notificationGet: "Ler notificação",
    notificationSeen: "Marcar como lida para todos",
    notificationAll: "Incluir notificações encerradas",
    update_failed: "Falha ao atualizar o aplicativo",
    update_withheld: "Atualização automática suspensa",
    image_failed: "Falha na operação da imagem TeX",
    image_withheld: "Alteração da imagem TeX suspensa",
    security_fix_missing: "Falta uma correção de segurança na imagem ativa",
    security_check_failed: "Verificação de segurança inconclusiva",
    backup_failed: "Falha no backup",
    backup_stale: "Backup ausente ou atrasado",
    storage_low: "Armazenamento quase cheio",
    worker_unavailable: "Worker indisponível",
    delivery_failed: "Falha no envio de notificações",
    font_update_available: "Nova versão de uma fonte",
    font_pack_update_available: "Nova versão de um pacote de fontes",
    font_license_changed: "Licença de fonte alterada",
    font_security_issue: "Problema de segurança em uma fonte",
    font_original_damaged: "Original da fonte ausente ou danificado",
    font_compatibility_changed: "Compatibilidade da fonte alterada",
    font_auto_update_failed: "Falha na atualização automática de fonte",
    font_auto_repair_failed: "Falha no reparo automático de fonte",
    font_unavailable: "Uma fonte ficou indisponível nas últimas 24 horas",
    updater_unavailable: "Updater indisponível",
    emergencyStop: "lockdown — Novas solicitações, consultas e downloads são bloqueados. As transferências param. As tarefas em andamento voltam à fila até que um administrador retome o serviço.",
    policyPreflight: "A verificação prévia ativou apenas notificações. As atualizações automáticas serão retomadas quando a aplicação e o Updater forem atualizados com sucesso.",
    policyRollback: "A reversão ativou apenas notificações. Reative as atualizações automáticas quando quiser.",
    retentionConfigured: "Configurado",
    retentionOneOffEffective: "Efetivo para tarefas avulsas",
    retentionProjectEffective: "Efetivo para tarefas de projeto",
    retentionSharedSource: "Uma renderização avulsa futura pode estender o prazo de uma fonte compartilhada existente.",
    retentionImpact: "Itens existentes afetados: {count}. Aplica-se às novas tarefas aceites.",
    pinningSetting: "Permitir guardar resultados de conversão sem prazo",
    projectOutputMode: "Novos projetos",
    storageYes: "Sim",
    storageNo: "Não",
    timedOutputs: "Temporária",
    finalOnly: "Apenas versão final",
    individualOutputs: "Conversões escolhidas",
    latestSuccess: "Última conversão bem-sucedida",
    allSuccesses: "Todas as conversões bem-sucedidas",
    retentionUser: "ID do usuário sujeito ao limite",
    previewRetentionChange: "Pré-visualizar uma alteração de retenção",
    previewRetentionReset: "Omita o valor para pré-visualizar a reposição",
    configIntegerRequired: "Introduza um número inteiro não negativo.",
    configPercentageRequired:
      "Introduza uma percentagem superior a 0 e até 100, com duas casas decimais no máximo, ou off.",
    sourceOwnerKey:
      "ID da chave de renderização do usuário que será dono da fonte",
    renderSourceAfterRegistration: "Colocar uma tarefa na fila após o registro",
    registerAndOptionallyRenderSource:
      "Registrar uma pasta ou um ZIP e renderizar opcionalmente",
    showOrPreviewBackupRetention:
      "Mostrar ou pré-visualizar a retenção de cópias locais",
    confirmBackupRetention: "Confirmar os limites e limpar as cópias agora",
    backupRetentionMaxAge: "idade máxima da cópia em dias",
    backupRetentionMaxGenerations: "número máximo de gerações de cópias",
    backupRetentionMaxBytes: "tamanho total máximo das cópias em bytes",
    backupRetentionLimitsRequired:
      "Indique os três limites como números inteiros. Os dias e as gerações devem ser positivos. Os bytes podem ser zero.",
    backupRetentionSavedPruneFailed:
      "A política de retenção foi guardada. A limpeza falhou.",
    adminOverride: "Valor definido pelo administrador",
    hostSetting: "Configuração do servidor",
    builtInDefault: "Valor padrão integrado",
    returnToHostDefault: "Restaurar o valor padrão do servidor",
    runtimeSettingSummary:
      "Valor efetivo: {value} {unit} ({source}) Valor padrão do servidor: {fallback} {unit} Intervalo permitido: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic:
      "Valores permitidos para mode: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Indique exatamente uma opção: --language, --all-languages ou --clear-languages.",
    texEnvironmentOperationFailed: "Ambiente TeX: a operação falhou.",
    applicationUpdateFailed: "Falha ao atualizar o aplicativo",
    adminCredentialStored: "Credencial de administração: guardado com êxito.",
    adminCredentialMissing: "Credencial de administração: não encontrado.",
    adminCredentialRemoved: "Credencial de administração: remoção concluída.",
    dpapiStorageFailed: "Armazenamento DPAPI: a operação falhou.",
    adminCredentialMustBeARegular:
      "Credencial de administração: é necessário um ficheiro normal do utilizador atual com permissões 0600.",
    passwordOrExternal: "password ou external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM ou sha256:...",
    inputIsNotAnAdminApi:
      "A entrada não corresponde a uma chave da API de gestão.",
    credentialInputExceedsTheSizeLimit:
      "Entrada de credenciais: o limite foi ultrapassado.",
    externalProviderSubject: "sujeito do provedor externo",
    passwordLoginName: "nome de login com senha",
    texEnvironmentReconnectingToAdminApi:
      "Ambiente TeX: A restabelecer a ligação à Admin API…",
    readTheInitialPasswordFromStandard:
      "ler a senha inicial da entrada padrão, nunca de argv",
    readTheNewPasswordFromStandard:
      "ler a senha nova da entrada padrão, nunca de argv",
    choosePasswordWithLoginNameAnd:
      "Escolha password com --login-name e --password-stdin, ou external com --subject",
    manageTheTexLiveBaseImage:
      "gerenciar a imagem base do TeX Live e as coleções de idiomas",
    filterTheSharedLanguageCatalogWithout:
      "filtrar o catálogo compartilhado de idiomas mantendo a ordem do servidor",
    selectEveryLanguageCollectionReturnedBy:
      "selecionar todas as coleções de idiomas retornadas pela API comum",
    selectZeroOptionalLanguageCollections:
      "não selecionar nenhuma coleção opcional de idiomas",
    rebuildAnUnavailableDatedImageLocally:
      "recompilar localmente uma imagem datada indisponível",
    reasonRecordedInTheAuditLog: "motivo registrado no log de auditoria",
    cannotUseAllLanguagesWhileThe:
      "Não é possível usar --all-languages quando o catálogo de idiomas do TeX Live está indisponível",
    updateTheSelfHostedLatexRenderer:
      "atualizar o aplicativo auto-hospedado latex-renderer a partir de versões imutáveis no GitHub Releases",
    configureBothCloudflareAccessServiceToken:
      "Configure ambos os campos do token de serviço Cloudflare Access, ou nenhum no modo Standalone",
  }),
  fr: () => ({
    nextBackup: "Prochaine sauvegarde",
    nextBackupVerification: "Prochaine vérification de sauvegarde",
    nextSystemCleanup: "Prochain nettoyage du système",
    notScheduled: "Aucune planification",
    workWaiting: "En attente de la fin des autres tâches",
    userUsage: "Afficher le compte, les identités, l’utilisation et les limites",
    providerEmail: "L’adresse vient du fournisseur d’identité. Vérifiez l’identité séparément.",
    sign_in_pending: "Demandes d’accès",
    approveRequest: "Approuver",
    declineRequest: "Refuser",
    linkExisting: "Associer à un ID utilisateur existant",
    texHistory: "Historique TeX motif et résultat",
    notifications: "Notifications",
    notificationList: "Lister les notifications ouvertes",
    notificationGet: "Lire une notification",
    notificationSeen: "Marquer comme lue pour tous",
    notificationAll: "Inclure les notifications closes",
    update_failed: "Échec de la mise à jour de l’application",
    update_withheld: "Mise à jour automatique suspendue",
    image_failed: "Échec de l’opération sur l’image TeX",
    image_withheld: "Changement d’image TeX suspendu",
    security_fix_missing: "Correctif de sécurité absent de l’image active",
    security_check_failed: "Contrôle de sécurité non concluant",
    backup_failed: "Échec de la sauvegarde",
    backup_stale: "Sauvegarde absente ou trop ancienne",
    storage_low: "Stockage presque plein",
    worker_unavailable: "Worker indisponible",
    delivery_failed: "Échec de l’envoi des notifications",
    font_update_available: "Nouvelle version d’une police",
    font_pack_update_available: "Nouvelle version d’un pack de polices",
    font_license_changed: "Licence de police modifiée",
    font_security_issue: "Problème de sécurité d’une police",
    font_original_damaged: "Original de la police absent ou endommagé",
    font_compatibility_changed: "Compatibilité de la police modifiée",
    font_auto_update_failed: "Échec de la mise à jour automatique d’une police",
    font_auto_repair_failed: "Échec de la réparation automatique d’une police",
    font_unavailable: "Une police était indisponible au cours des dernières 24 heures",
    updater_unavailable: "Updater indisponible",
    emergencyStop: "lockdown — Les nouvelles demandes, les consultations et les téléchargements sont bloqués. Les transferts s’arrêtent. Les rendus en cours retournent dans la file jusqu’à ce qu’un administrateur relance le service.",
    policyPreflight: "La vérification préalable a activé les notifications seules. Les mises à jour automatiques reprendront après la mise à jour réussie de l’application et de l’Updater.",
    policyRollback: "Le retour en arrière a activé les notifications seules. Réactivez les mises à jour automatiques quand vous le souhaitez.",
    retentionConfigured: "Configuré",
    retentionOneOffEffective: "Durée effective des tâches ponctuelles",
    retentionProjectEffective: "Durée effective des tâches de projet",
    retentionSharedSource: "Un futur rendu ponctuel peut prolonger la durée de conservation d’une source partagée existante.",
    retentionImpact: "Éléments existants affectés : {count}. S’applique aux nouvelles tâches acceptées.",
    pinningSetting: "Autoriser la conservation des résultats de conversion sans limite de durée",
    projectOutputMode: "Nouveaux projets",
    storageYes: "Oui",
    storageNo: "Non",
    timedOutputs: "Durée limitée",
    finalOnly: "Version finale uniquement",
    individualOutputs: "Conversions choisies",
    latestSuccess: "Dernière conversion réussie",
    allSuccesses: "Toutes les conversions réussies",
    retentionUser: "Identifiant de l’utilisateur concerné",
    previewRetentionChange: "Prévisualiser un changement de conservation",
    previewRetentionReset: "Omettre la valeur pour prévisualiser la réinitialisation",
    configIntegerRequired: "Saisissez un entier positif ou nul.",
    configPercentageRequired:
      "Saisissez un pourcentage supérieur à 0 et d’au plus 100, avec deux décimales au maximum, ou off.",
    sourceOwnerKey:
      "ID de la clé de rendu de la personne qui sera propriétaire de la source",
    renderSourceAfterRegistration:
      "Mettre une tâche en file après l’enregistrement",
    registerAndOptionallyRenderSource:
      "Enregistrer un dossier ou un ZIP et le convertir si nécessaire",
    showOrPreviewBackupRetention:
      "Afficher ou prévisualiser la rétention des sauvegardes locales",
    confirmBackupRetention:
      "Confirmer les limites et purger les sauvegardes maintenant",
    backupRetentionMaxAge: "âge maximal de la sauvegarde en jours",
    backupRetentionMaxGenerations:
      "nombre maximal de générations de sauvegardes",
    backupRetentionMaxBytes: "taille totale maximale des sauvegardes en octets",
    backupRetentionLimitsRequired:
      "Indiquez les trois limites en nombres entiers. Les jours et les générations doivent être positifs. Les octets peuvent valoir zéro.",
    backupRetentionSavedPruneFailed:
      "La politique de rétention a été enregistrée. La purge a échoué.",
    adminOverride: "Valeur imposée par l’administrateur",
    hostSetting: "Paramètre de l’hôte",
    builtInDefault: "Valeur par défaut intégrée",
    returnToHostDefault: "Rétablir la valeur par défaut de l’hôte",
    runtimeSettingSummary:
      "Valeur effective : {value} {unit} ({source}) Valeur par défaut de l’hôte : {fallback} {unit} Plage autorisée : {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic:
      "Valeurs autorisées pour mode : notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Indiquez exactement une option parmi --language, --all-languages et --clear-languages.",
    texEnvironmentOperationFailed: "Environnement TeX : échec de l’opération.",
    applicationUpdateFailed:
      "Échec de la mise à jour de l’application",
    adminCredentialStored:
      "Identifiant d’administration : enregistrement effectué.",
    adminCredentialMissing: "Identifiant d’administration : introuvable.",
    adminCredentialRemoved: "Identifiant d’administration : suppression effectuée.",
    dpapiStorageFailed: "Stockage DPAPI : échec de l’opération.",
    adminCredentialMustBeARegular:
      "Identifiant d’administration : fichier ordinaire appartenant à l’utilisateur actuel, avec les permissions 0600 requises.",
    passwordOrExternal: "password ou external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM ou sha256:...",
    inputIsNotAnAdminApi:
      "La valeur saisie ne correspond pas à une clé d’API d’administration.",
    credentialInputExceedsTheSizeLimit:
      "Identifiants saisis : limite dépassée.",
    externalProviderSubject: "sujet du fournisseur externe",
    passwordLoginName: "nom de connexion par mot de passe",
    texEnvironmentReconnectingToAdminApi:
      "Environnement TeX : Reconnexion à l’API d’administration…",
    readTheInitialPasswordFromStandard:
      "lire le mot de passe initial sur l’entrée standard, jamais dans argv",
    readTheNewPasswordFromStandard:
      "lire le nouveau mot de passe sur l’entrée standard, jamais dans argv",
    choosePasswordWithLoginNameAnd:
      "Choisissez password avec --login-name et --password-stdin, ou external avec --subject",
    manageTheTexLiveBaseImage:
      "gérer l’image de base TeX Live et les collections linguistiques",
    filterTheSharedLanguageCatalogWithout:
      "filtrer le catalogue partagé des langues en conservant l’ordre fourni par le serveur",
    selectEveryLanguageCollectionReturnedBy:
      "sélectionner toutes les collections linguistiques renvoyées par l’API commune",
    selectZeroOptionalLanguageCollections:
      "ne sélectionner aucune collection linguistique facultative",
    rebuildAnUnavailableDatedImageLocally:
      "reconstruire localement une image datée indisponible",
    reasonRecordedInTheAuditLog: "motif consigné dans le journal d’audit",
    cannotUseAllLanguagesWhileThe:
      "--all-languages est indisponible tant que le catalogue linguistique TeX Live est inaccessible",
    updateTheSelfHostedLatexRenderer:
      "mettre à jour l’application auto-hébergée latex-renderer depuis les versions immuables de GitHub Releases",
    configureBothCloudflareAccessServiceToken:
      "Renseignez les deux champs du jeton de service Cloudflare Access, ou aucun en mode Standalone",
  }),
  de: () => ({
    nextBackup: "Nächste Sicherung",
    nextBackupVerification: "Nächste Sicherungsprüfung",
    nextSystemCleanup: "Nächste Systembereinigung",
    notScheduled: "Nicht geplant",
    workWaiting: "Warten auf den Abschluss anderer Aufgaben",
    userUsage: "Konto, Identitäten, Nutzung und Limits anzeigen",
    providerEmail: "Die E-Mail-Adresse stammt vom Identitätsanbieter. Identität separat prüfen.",
    sign_in_pending: "Zugriffsanfragen",
    approveRequest: "Genehmigen",
    declineRequest: "Ablehnen",
    linkExisting: "Mit vorhandener Benutzer-ID verknüpfen",
    texHistory: "TeX-Verlauf Grund und Ergebnis",
    notifications: "Benachrichtigungen",
    notificationList: "Offene Meldungen anzeigen",
    notificationGet: "Meldung lesen",
    notificationSeen: "Für alle als gelesen markieren",
    notificationAll: "Geschlossene Meldungen einbeziehen",
    update_failed: "Anwendungsupdate fehlgeschlagen",
    update_withheld: "Automatisches Update ausgesetzt",
    image_failed: "TeX-Image-Vorgang fehlgeschlagen",
    image_withheld: "Wechsel des TeX-Images ausgesetzt",
    security_fix_missing: "Sicherheitsupdate fehlt im aktiven Image",
    security_check_failed: "Sicherheitsprüfung ohne klares Ergebnis",
    backup_failed: "Sicherung fehlgeschlagen",
    backup_stale: "Sicherung fehlt oder ist zu alt",
    storage_low: "Speicher fast voll",
    worker_unavailable: "Worker nicht verfügbar",
    delivery_failed: "Versand der Benachrichtigung fehlgeschlagen",
    font_update_available: "Schriftupdate verfügbar",
    font_pack_update_available: "Update für Schriftpaket verfügbar",
    font_license_changed: "Schriftlizenz geändert",
    font_security_issue: "Sicherheitsproblem bei einer Schrift",
    font_original_damaged: "Originalschrift fehlt oder ist beschädigt",
    font_compatibility_changed: "Schriftkompatibilität geändert",
    font_auto_update_failed: "Automatisches Schriftupdate fehlgeschlagen",
    font_auto_repair_failed: "Automatische Schriftreparatur fehlgeschlagen",
    font_unavailable: "Eine Schriftart war in den letzten 24 Stunden nicht verfügbar",
    updater_unavailable: "Updater nicht verfügbar",
    emergencyStop: "lockdown — Neue Anfragen, Ansichten und Downloads sind gesperrt. Übertragungen stoppen. Laufende Aufträge kehren in die Warteschlange zurück, bis ein Administrator den Stopp aufhebt.",
    policyPreflight: "Die Vorprüfung hat auf reine Benachrichtigungen umgestellt. Automatische Updates starten wieder, sobald Anwendung und Updater erfolgreich aktualisiert sind.",
    policyRollback: "Nach dem Rollback sind nur Benachrichtigungen aktiv. Aktivieren Sie automatische Updates bei Bedarf erneut.",
    retentionConfigured: "Konfiguriert",
    retentionOneOffEffective: "Gültig für Einzelaufträge",
    retentionProjectEffective: "Gültig für Projektaufträge",
    retentionSharedSource: "Ein künftiger Einzelauftrag kann die Aufbewahrungsfrist einer vorhandenen gemeinsam genutzten Quelle verlängern.",
    retentionImpact: "Betroffene vorhandene Einträge: {count}. Gilt für neu angenommene Aufträge.",
    pinningSetting: "Unbefristetes Speichern von Ergebnissen erlauben",
    projectOutputMode: "Neue Projekte",
    storageYes: "Ja",
    storageNo: "Nein",
    timedOutputs: "Befristet",
    finalOnly: "Nur Endfassung",
    individualOutputs: "Ausgewählte Konvertierungen",
    latestSuccess: "Letzte erfolgreiche Konvertierung",
    allSuccesses: "Alle erfolgreichen Konvertierungen",
    retentionUser: "Benutzer-ID für dieses Limit",
    previewRetentionChange: "Aufbewahrungsänderung prüfen",
    previewRetentionReset: "Wert weglassen, um das Zurücksetzen zu prüfen",
    configIntegerRequired: "Eine nichtnegative Ganzzahl eingeben.",
    configPercentageRequired:
      "Einen Prozentwert über 0 bis höchstens 100 mit maximal zwei Nachkommastellen oder off eingeben.",
    sourceOwnerKey:
      "ID des Render-Schlüssels, dessen Benutzer die Quelle besitzen soll",
    renderSourceAfterRegistration: "Nach der Registrierung einen Auftrag einreihen",
    registerAndOptionallyRenderSource:
      "Ordner oder ZIP registrieren und optional rendern",
    showOrPreviewBackupRetention:
      "Lokale Backup-Aufbewahrung anzeigen oder prüfen",
    confirmBackupRetention:
      "Aufbewahrungsgrenzen bestätigen und Backups sofort bereinigen",
    backupRetentionMaxAge: "maximales Alter eines Backups in Tagen",
    backupRetentionMaxGenerations: "maximale Anzahl der Backup-Generationen",
    backupRetentionMaxBytes: "maximale Gesamtgröße der Backups in Byte",
    backupRetentionLimitsRequired:
      "Gib alle drei Grenzen als ganze Zahlen an. Tage und Generationen müssen positiv sein. Byte dürfen null sein.",
    backupRetentionSavedPruneFailed:
      "Aufbewahrungsrichtlinie gespeichert. Bereinigung fehlgeschlagen.",
    adminOverride: "Vom Administrator gesetzter Wert",
    hostSetting: "Host-Einstellung",
    builtInDefault: "Integrierter Standardwert",
    returnToHostDefault: "Host-Standardwert wiederherstellen",
    runtimeSettingSummary:
      "Wirksamer Wert: {value} {unit} ({source}) Host-Standardwert: {fallback} {unit} Zulässiger Bereich: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic: "Zulässige Werte für mode: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Wählen Sie genau eine Option: --language, --all-languages oder --clear-languages.",
    texEnvironmentOperationFailed: "TeX-Umgebung: Vorgang fehlgeschlagen.",
    applicationUpdateFailed: "Anwendungsupdate fehlgeschlagen",
    adminCredentialStored: "Administrator-Zugangsdaten: gespeichert.",
    adminCredentialMissing: "Administrator-Zugangsdaten: fehlt.",
    adminCredentialRemoved: "Administrator-Zugangsdaten: entfernt.",
    dpapiStorageFailed: "DPAPI-Speicherung: Vorgang fehlgeschlagen.",
    adminCredentialMustBeARegular:
      "Administrator-Zugangsdaten: reguläre Datei im Besitz des aktuellen Benutzers mit Modus 0600 erforderlich.",
    passwordOrExternal: "password oder external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM oder sha256:...",
    inputIsNotAnAdminApi:
      "Eingabe entspricht nicht dem erwarteten Typ: Admin-API-Schlüssel.",
    credentialInputExceedsTheSizeLimit:
      "Eingegebene Zugangsdaten: Grenze überschritten.",
    externalProviderSubject: "Subjekt beim externen Anbieter",
    passwordLoginName: "Anmeldename für Passwortanmeldung",
    texEnvironmentReconnectingToAdminApi:
      "TeX-Umgebung: Verbindung zur Admin API wird wiederhergestellt…",
    readTheInitialPasswordFromStandard:
      "Startpasswort aus der Standardeingabe lesen, niemals aus argv",
    readTheNewPasswordFromStandard:
      "neues Passwort aus der Standardeingabe lesen, niemals aus argv",
    choosePasswordWithLoginNameAnd:
      "password mit --login-name und --password-stdin oder external mit --subject wählen",
    manageTheTexLiveBaseImage:
      "TeX-Live-Basisimage und Sprachsammlungen verwalten",
    filterTheSharedLanguageCatalogWithout:
      "gemeinsamen Sprachkatalog in der vom Server vorgegebenen Reihenfolge filtern",
    selectEveryLanguageCollectionReturnedBy:
      "alle von der gemeinsamen API gelieferten Sprachsammlungen auswählen",
    selectZeroOptionalLanguageCollections:
      "keine optionalen Sprachsammlungen auswählen",
    rebuildAnUnavailableDatedImageLocally:
      "nicht verfügbares datiertes Image lokal neu erstellen",
    reasonRecordedInTheAuditLog: "im Auditprotokoll erfasster Grund",
    cannotUseAllLanguagesWhileThe:
      "--all-languages kann ohne verfügbaren TeX-Live-Sprachkatalog nicht verwendet werden",
    updateTheSelfHostedLatexRenderer:
      "selbst gehostete Anwendung latex-renderer aus unveränderlichen GitHub Releases aktualisieren",
    configureBothCloudflareAccessServiceToken:
      "Beide Felder des Cloudflare-Access-Diensttokens ausfüllen, bei Standalone beide leer lassen",
  }),
  it: () => ({
    nextBackup: "Prossimo backup",
    nextBackupVerification: "Prossima verifica del backup",
    nextSystemCleanup: "Prossima pulizia del sistema",
    notScheduled: "Nessuna pianificazione",
    workWaiting: "In attesa del completamento di altre attività",
    userUsage: "Mostra account, identità, utilizzo e limiti",
    providerEmail: "L’email proviene dal gestore di identità. Verifica separatamente l’identità.",
    sign_in_pending: "Richieste di accesso",
    approveRequest: "Approva",
    declineRequest: "Rifiuta",
    linkExisting: "Collega a un ID utente esistente",
    texHistory: "Cronologia TeX motivo ed esito",
    notifications: "Notifiche",
    notificationList: "Elenca notifiche aperte",
    notificationGet: "Leggi notifica",
    notificationSeen: "Segna come letta per tutti",
    notificationAll: "Includi notifiche chiuse",
    update_failed: "Aggiornamento dell’app non riuscito",
    update_withheld: "Aggiornamento automatico sospeso",
    image_failed: "Operazione sull’immagine TeX non riuscita",
    image_withheld: "Cambio dell’immagine TeX sospeso",
    security_fix_missing: "Correzione di sicurezza mancante nell’immagine attiva",
    security_check_failed: "Controllo di sicurezza inconcludente",
    backup_failed: "Backup non riuscito",
    backup_stale: "Backup assente o troppo vecchio",
    storage_low: "Spazio quasi esaurito",
    worker_unavailable: "Worker non disponibile",
    delivery_failed: "Invio delle notifiche non riuscito",
    font_update_available: "Nuova versione di un carattere",
    font_pack_update_available: "Nuova versione di un pacchetto di caratteri",
    font_license_changed: "Licenza di un carattere modificata",
    font_security_issue: "Problema di sicurezza di un carattere",
    font_original_damaged: "Originale del carattere mancante o danneggiato",
    font_compatibility_changed: "Compatibilità del carattere modificata",
    font_auto_update_failed: "Aggiornamento automatico del carattere non riuscito",
    font_auto_repair_failed: "Riparazione automatica del carattere non riuscita",
    font_unavailable: "Un carattere non era disponibile nelle ultime 24 ore",
    updater_unavailable: "Updater non disponibile",
    emergencyStop: "lockdown — Le nuove richieste, le visualizzazioni e i download sono bloccati. I trasferimenti si interrompono. I processi in corso tornano in coda finché un amministratore non riattiva il servizio.",
    policyPreflight: "Il controllo preliminare ha attivato solo le notifiche. Gli aggiornamenti automatici riprenderanno dopo l’aggiornamento riuscito dell’applicazione e dell’Updater.",
    policyRollback: "Il ripristino ha attivato solo le notifiche. Riattiva gli aggiornamenti automatici quando vuoi.",
    retentionConfigured: "Configurato",
    retentionOneOffEffective: "Effettivo per i processi singoli",
    retentionProjectEffective: "Effettivo per i processi di progetto",
    retentionSharedSource: "Un futuro rendering singolo può prolungare la scadenza di una sorgente condivisa esistente.",
    retentionImpact: "Elementi esistenti interessati: {count}. Si applica ai nuovi processi accettati.",
    pinningSetting: "Consenti di conservare i risultati delle conversioni senza scadenza",
    projectOutputMode: "Nuovi progetti",
    storageYes: "Sì",
    storageNo: "No",
    timedOutputs: "A tempo",
    finalOnly: "Solo versione finale",
    individualOutputs: "Conversioni selezionate",
    latestSuccess: "Ultima conversione riuscita",
    allSuccesses: "Tutte le conversioni riuscite",
    retentionUser: "ID utente per questo limite",
    previewRetentionChange: "Mostra l’anteprima della modifica alla conservazione",
    previewRetentionReset: "Ometti il valore per vedere l’anteprima del ripristino",
    configIntegerRequired: "Inserisci un intero non negativo.",
    configPercentageRequired:
      "Inserisci una percentuale maggiore di 0 e fino a 100, con al massimo due decimali, oppure off.",
    sourceOwnerKey:
      "ID della chiave di rendering dell’utente che possiederà il sorgente",
    renderSourceAfterRegistration: "Accoda un processo dopo la registrazione",
    registerAndOptionallyRenderSource:
      "Registrare una cartella o uno ZIP e convertirlo facoltativamente",
    showOrPreviewBackupRetention:
      "Mostra o visualizza in anteprima la conservazione dei backup locali",
    confirmBackupRetention:
      "Conferma i limiti e rimuovi subito i backup in eccesso",
    backupRetentionMaxAge: "età massima del backup in giorni",
    backupRetentionMaxGenerations: "numero massimo di generazioni di backup",
    backupRetentionMaxBytes: "dimensione totale massima dei backup in byte",
    backupRetentionLimitsRequired:
      "Specifica tutti e tre i limiti come interi. Giorni e generazioni devono essere positivi. I byte possono essere zero.",
    backupRetentionSavedPruneFailed:
      "Politica di conservazione salvata. Rimozione non riuscita.",
    adminOverride: "Valore impostato dall’amministratore",
    hostSetting: "Impostazione dell’host",
    builtInDefault: "Valore predefinito integrato",
    returnToHostDefault: "Ripristina il valore predefinito dell’host",
    runtimeSettingSummary:
      "Valore effettivo: {value} {unit} ({source}) Valore predefinito dell’host: {fallback} {unit} Intervallo consentito: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic: "Valori ammessi per mode: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Specificare una sola opzione: --language, --all-languages o --clear-languages.",
    texEnvironmentOperationFailed: "Ambiente TeX: operazione non riuscita.",
    applicationUpdateFailed:
      "Aggiornamento dell’app non riuscito",
    adminCredentialStored:
      "Credenziale di amministrazione: salvataggio completato.",
    adminCredentialMissing: "Credenziale di amministrazione: non trovato.",
    adminCredentialRemoved: "Credenziale di amministrazione: rimozione completata.",
    dpapiStorageFailed: "Archiviazione DPAPI: operazione non riuscita.",
    adminCredentialMustBeARegular:
      "Credenziale di amministrazione: è richiesto un file normale di proprietà dell’utente corrente con permessi 0600.",
    passwordOrExternal: "password o external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM o sha256:...",
    inputIsNotAnAdminApi:
      "Il valore inserito non corrisponde a una chiave API amministrativa.",
    credentialInputExceedsTheSizeLimit: "Credenziali immesse: limite superato.",
    externalProviderSubject: "soggetto presso il provider esterno",
    passwordLoginName: "nome di accesso con password",
    texEnvironmentReconnectingToAdminApi:
      "Ambiente TeX: Riconnessione all’Admin API…",
    readTheInitialPasswordFromStandard:
      "leggere la password iniziale dallo standard input, mai da argv",
    readTheNewPasswordFromStandard:
      "leggere la password nuova dallo standard input, mai da argv",
    choosePasswordWithLoginNameAnd:
      "Scegliere password con --login-name e --password-stdin oppure external con --subject",
    manageTheTexLiveBaseImage:
      "gestire l’immagine base TeX Live e le raccolte linguistiche",
    filterTheSharedLanguageCatalogWithout:
      "filtrare il catalogo condiviso delle lingue mantenendo l’ordine fornito dal server",
    selectEveryLanguageCollectionReturnedBy:
      "selezionare tutte le raccolte linguistiche restituite dall’API comune",
    selectZeroOptionalLanguageCollections:
      "non selezionare raccolte linguistiche facoltative",
    rebuildAnUnavailableDatedImageLocally:
      "ricostruire localmente un’immagine con data non disponibile",
    reasonRecordedInTheAuditLog: "motivo registrato nel log di audit",
    cannotUseAllLanguagesWhileThe:
      "Impossibile usare --all-languages se il catalogo linguistico TeX Live non è disponibile",
    updateTheSelfHostedLatexRenderer:
      "aggiornare l’applicazione autogestita latex-renderer dalle versioni immutabili di GitHub Releases",
    configureBothCloudflareAccessServiceToken:
      "Configurare entrambi i campi del token di servizio Cloudflare Access, o nessuno per Standalone",
  }),
  ru: () => ({
    nextBackup: "Следующая резервная копия",
    nextBackupVerification: "Следующая проверка копии",
    nextSystemCleanup: "Следующая очистка системы",
    notScheduled: "Не запланировано",
    workWaiting: "Ожидание завершения других задач",
    userUsage: "Показать учётную запись, способы входа, использование и лимиты",
    providerEmail: "Адрес получен от поставщика удостоверений. Проверьте личность отдельно.",
    sign_in_pending: "Заявки на доступ",
    approveRequest: "Одобрить",
    declineRequest: "Отклонить",
    linkExisting: "Связать с ID существующего пользователя",
    texHistory: "История TeX причина и результат",
    notifications: "Уведомления",
    notificationList: "Показать открытые уведомления",
    notificationGet: "Прочитать уведомление",
    notificationSeen: "Отметить прочитанным для всех",
    notificationAll: "Включить закрытые уведомления",
    update_failed: "Ошибка обновления приложения",
    update_withheld: "Автообновление приостановлено",
    image_failed: "Ошибка операции с образом TeX",
    image_withheld: "Смена образа TeX приостановлена",
    security_fix_missing: "В активном образе нет исправления безопасности",
    security_check_failed: "Не удалось проверить безопасность",
    backup_failed: "Ошибка резервного копирования",
    backup_stale: "Копия отсутствует или устарела",
    storage_low: "Хранилище почти заполнено",
    worker_unavailable: "Worker недоступен",
    delivery_failed: "Не удалось доставить уведомление",
    font_update_available: "Доступно обновление шрифта",
    font_pack_update_available: "Доступно обновление пакета шрифтов",
    font_license_changed: "Лицензия шрифта изменилась",
    font_security_issue: "Проблема безопасности шрифта",
    font_original_damaged: "Оригинал шрифта отсутствует или повреждён",
    font_compatibility_changed: "Совместимость шрифта изменилась",
    font_auto_update_failed: "Не удалось автоматически обновить шрифт",
    font_auto_repair_failed: "Не удалось автоматически восстановить шрифт",
    font_unavailable: "За последние 24 часа шрифт был недоступен",
    updater_unavailable: "Updater недоступен",
    emergencyStop: "lockdown — Новые запросы, просмотр и скачивание заблокированы. Передача файлов прерывается. Текущие задания возвращаются в очередь и ждут, пока администратор не возобновит работу.",
    policyPreflight: "Предварительная проверка включила только уведомления. Автообновления возобновятся после успешного обновления приложения и Updater.",
    policyRollback: "После отката включены только уведомления. При необходимости снова включите автообновления.",
    retentionConfigured: "Настроено",
    retentionOneOffEffective: "Действует для разовых заданий",
    retentionProjectEffective: "Действует для заданий проекта",
    retentionSharedSource: "Будущий разовый рендеринг может продлить срок хранения существующего общего источника.",
    retentionImpact: "Затронуто существующих записей: {count}. Применяется к новым принятым заданиям.",
    pinningSetting: "Разрешить бессрочное хранение результатов конвертации",
    projectOutputMode: "Новые проекты",
    storageYes: "Да",
    storageNo: "Нет",
    timedOutputs: "Ограниченный срок",
    finalOnly: "Только итоговая версия",
    individualOutputs: "Выбранные преобразования",
    latestSuccess: "Последнее успешное преобразование",
    allSuccesses: "Все успешные преобразования",
    retentionUser: "Идентификатор пользователя для ограничения",
    previewRetentionChange: "Просмотр изменения срока хранения",
    previewRetentionReset: "Опустите значение для предварительного просмотра сброса",
    configIntegerRequired: "Введите целое неотрицательное число.",
    configPercentageRequired:
      "Введите процент больше 0 и не больше 100, не более двух знаков после запятой, или off.",
    sourceOwnerKey:
      "ID ключа рендеринга пользователя, которому будет принадлежать источник",
    renderSourceAfterRegistration:
      "Поставить задание в очередь после регистрации",
    registerAndOptionallyRenderSource:
      "Зарегистрировать папку или ZIP и при необходимости выполнить рендеринг",
    showOrPreviewBackupRetention:
      "Показать или предварительно проверить хранение локальных резервных копий",
    confirmBackupRetention:
      "Подтвердить ограничения и сразу очистить резервные копии",
    backupRetentionMaxAge: "максимальный возраст копии в днях",
    backupRetentionMaxGenerations:
      "максимальное число поколений резервных копий",
    backupRetentionMaxBytes: "максимальный общий размер копий в байтах",
    backupRetentionLimitsRequired:
      "Укажите все три ограничения целыми числами. Дни и поколения должны быть положительными. Число байтов может быть нулём.",
    backupRetentionSavedPruneFailed:
      "Политика хранения сохранена. Не удалось очистить резервные копии.",
    adminOverride: "Значение, заданное администратором",
    hostSetting: "Настройка хоста",
    builtInDefault: "Встроенное значение по умолчанию",
    returnToHostDefault: "Восстановить значение хоста по умолчанию",
    runtimeSettingSummary:
      "Действующее значение: {value} {unit} ({source}) Значение хоста по умолчанию: {fallback} {unit} Допустимый диапазон: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic:
      "Допустимые значения для mode: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Укажите ровно один вариант: --language, --all-languages или --clear-languages.",
    texEnvironmentOperationFailed: "Среда TeX: операция не выполнена.",
    applicationUpdateFailed: "Ошибка обновления приложения",
    adminCredentialStored: "Учётные данные администратора: сохранено.",
    adminCredentialMissing: "Учётные данные администратора: не найдено.",
    adminCredentialRemoved: "Учётные данные администратора: удалено.",
    dpapiStorageFailed: "Сохранение через DPAPI: операция не выполнена.",
    adminCredentialMustBeARegular:
      "Учётные данные администратора: требуется обычный файл текущего пользователя с правами 0600.",
    passwordOrExternal: "password или external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM или sha256:...",
    inputIsNotAnAdminApi: "Введено не то значение. Ожидается: ключ Admin API.",
    credentialInputExceedsTheSizeLimit:
      "Введённые учётные данные: превышено ограничение.",
    externalProviderSubject: "субъект у внешнего провайдера",
    passwordLoginName: "имя для входа по паролю",
    texEnvironmentReconnectingToAdminApi:
      "Среда TeX: Повторное подключение к Admin API…",
    readTheInitialPasswordFromStandard:
      "читать начальный пароль из стандартного ввода, никогда не из argv",
    readTheNewPasswordFromStandard:
      "читать новый пароль из стандартного ввода, никогда не из argv",
    choosePasswordWithLoginNameAnd:
      "Выберите password с --login-name и --password-stdin или external с --subject",
    manageTheTexLiveBaseImage:
      "управлять базовым образом TeX Live и языковыми коллекциями",
    filterTheSharedLanguageCatalogWithout:
      "фильтровать общий каталог языков, сохраняя порядок сервера",
    selectEveryLanguageCollectionReturnedBy:
      "выбрать все языковые коллекции, возвращённые общим API",
    selectZeroOptionalLanguageCollections:
      "не выбирать ни одной дополнительной языковой коллекции",
    rebuildAnUnavailableDatedImageLocally:
      "локально пересобрать недоступный образ за указанную дату",
    reasonRecordedInTheAuditLog: "причина, записываемая в журнал аудита",
    cannotUseAllLanguagesWhileThe:
      "--all-languages нельзя использовать, пока каталог языков TeX Live недоступен",
    updateTheSelfHostedLatexRenderer:
      "обновить самостоятельно размещённое приложение latex-renderer из неизменяемых выпусков GitHub Releases",
    configureBothCloudflareAccessServiceToken:
      "Настройте оба поля служебного токена Cloudflare Access или оставьте оба пустыми для Standalone",
  }),
  tr: () => ({
    nextBackup: "Sonraki yedekleme",
    nextBackupVerification: "Sonraki yedek doğrulaması",
    nextSystemCleanup: "Sonraki sistem temizliği",
    notScheduled: "Planlanmadı",
    workWaiting: "Diğer işlerin bitmesi bekleniyor",
    userUsage: "Hesabı, kimlikleri, kullanımı ve sınırları göster",
    providerEmail: "E-posta kimlik sağlayıcısından gelir. Kimliği ayrıca doğrulayın.",
    sign_in_pending: "Erişim istekleri",
    approveRequest: "Onayla",
    declineRequest: "Reddet",
    linkExisting: "Mevcut kullanıcı kimliğine bağla",
    texHistory: "TeX geçmişi neden ve sonuç",
    notifications: "Bildirimler",
    notificationList: "Açık bildirimleri listele",
    notificationGet: "Bildirimi oku",
    notificationSeen: "Herkes için okundu olarak işaretle",
    notificationAll: "Kapalı bildirimleri de göster",
    update_failed: "Uygulama güncellenemedi",
    update_withheld: "Otomatik güncelleme beklemede",
    image_failed: "TeX imajı işlemi başarısız",
    image_withheld: "TeX imajı değişikliği beklemede",
    security_fix_missing: "Etkin imajda güvenlik düzeltmesi eksik",
    security_check_failed: "Güvenlik kontrolü sonuçsuz",
    backup_failed: "Yedekleme başarısız",
    backup_stale: "Yedek yok veya çok eski",
    storage_low: "Depolama alanı dolmak üzere",
    worker_unavailable: "Worker kullanılamıyor",
    delivery_failed: "Bildirim gönderilemedi",
    font_update_available: "Yazı tipi güncellemesi var",
    font_pack_update_available: "Yazı tipi paketi güncellemesi var",
    font_license_changed: "Yazı tipi lisansı değişti",
    font_security_issue: "Yazı tipi güvenlik sorunu",
    font_original_damaged: "Özgün yazı tipi eksik veya hasarlı",
    font_compatibility_changed: "Yazı tipi uyumluluğu değişti",
    font_auto_update_failed: "Otomatik yazı tipi güncellemesi başarısız",
    font_auto_repair_failed: "Otomatik yazı tipi onarımı başarısız",
    font_unavailable: "Son 24 saat içinde bir yazı tipi kullanılamadı",
    updater_unavailable: "Updater kullanılamıyor",
    emergencyStop: "lockdown — Yeni istekler, görüntüleme ve indirme engellenir. Aktarımlar durur. Çalışan işler kuyruğa döner ve yönetici hizmeti yeniden başlatana kadar bekler.",
    policyPreflight: "Ön kontrol yalnızca bildirimleri etkinleştirdi. Uygulama ve Updater başarıyla güncellenince otomatik güncellemeler devam eder.",
    policyRollback: "Geri alma işlemi yalnızca bildirimleri etkinleştirdi. Hazır olduğunuzda otomatik güncellemeleri yeniden açın.",
    retentionConfigured: "Yapılandırılan",
    retentionOneOffEffective: "Tek seferlik işler için geçerli",
    retentionProjectEffective: "Proje işleri için geçerli",
    retentionSharedSource: "Gelecekteki tek seferlik bir iş, mevcut paylaşılan kaynağın saklama süresini uzatabilir.",
    retentionImpact: "Etkilenen mevcut öğe sayısı: {count}. Yeni kabul edilen işler için geçerlidir.",
    pinningSetting: "Dönüştürme sonuçlarının süresiz saklanmasına izin ver",
    projectOutputMode: "Yeni projeler",
    storageYes: "Evet",
    storageNo: "Hayır",
    timedOutputs: "Süreli",
    finalOnly: "Yalnızca son sürüm",
    individualOutputs: "Seçilen dönüştürmeler",
    latestSuccess: "En son başarılı dönüştürme",
    allSuccesses: "Tüm başarılı dönüştürmeler",
    retentionUser: "Bu sınırın uygulanacağı kullanıcı kimliği",
    previewRetentionChange: "Saklama değişikliğini önizle",
    previewRetentionReset: "Sıfırlamayı önizlemek için değeri boş bırakın",
    configIntegerRequired: "Negatif olmayan bir tam sayı girin.",
    configPercentageRequired:
      "0’dan büyük ve en fazla 100 olan, en çok iki ondalık basamaklı bir yüzde veya off girin.",
    sourceOwnerKey:
      "Kaynağın sahibi olacak kullanıcının işleme anahtarı kimliği",
    renderSourceAfterRegistration: "Kayıttan sonra bir işi kuyruğa ekle",
    registerAndOptionallyRenderSource:
      "Klasörü veya ZIP dosyasını kaydet ve isteğe bağlı olarak işle",
    showOrPreviewBackupRetention:
      "Yerel yedek saklama ayarlarını göster veya önizle",
    confirmBackupRetention: "Yedek saklama sınırlarını onayla ve hemen temizle",
    backupRetentionMaxAge: "yedeklerin gün cinsinden azami yaşı",
    backupRetentionMaxGenerations: "azami yedek nesli sayısı",
    backupRetentionMaxBytes: "bayt cinsinden azami toplam yedek boyutu",
    backupRetentionLimitsRequired:
      "Üç sınırı da tam sayı olarak belirtin. Gün ve nesil sayısı pozitif olmalıdır. Bayt sayısı sıfır olabilir.",
    backupRetentionSavedPruneFailed:
      "Saklama politikası kaydedildi. Yedekler temizlenemedi.",
    adminOverride: "Yönetici tarafından belirlenen değer",
    hostSetting: "Sunucu ayarı",
    builtInDefault: "Yerleşik varsayılan değer",
    returnToHostDefault: "Sunucu varsayılanına dön",
    runtimeSettingSummary:
      "Geçerli değer: {value} {unit} ({source}) Sunucu varsayılanı: {fallback} {unit} İzin verilen aralık: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic:
      "mode için izin verilen değerler: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Tam birini seçin: --language, --all-languages veya --clear-languages.",
    texEnvironmentOperationFailed: "TeX ortamı: işlem başarısız oldu.",
    applicationUpdateFailed: "Uygulama güncellenemedi",
    adminCredentialStored: "Yönetici kimlik bilgisi: kaydedildi.",
    adminCredentialMissing: "Yönetici kimlik bilgisi: bulunamadı.",
    adminCredentialRemoved: "Yönetici kimlik bilgisi: kaldırıldı.",
    dpapiStorageFailed: "DPAPI ile saklama: işlem başarısız oldu.",
    adminCredentialMustBeARegular:
      "Yönetici kimlik bilgisi: geçerli kullanıcının sahip olduğu, 0600 izinli normal dosya gerekli.",
    passwordOrExternal: "password veya external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM veya sha256:...",
    inputIsNotAnAdminApi: "Girdi beklenen türde değil: yönetim API anahtarı.",
    credentialInputExceedsTheSizeLimit:
      "Girilen kimlik bilgileri: sınır aşıldı.",
    externalProviderSubject: "harici sağlayıcıdaki özne",
    passwordLoginName: "parolayla oturum açma adı",
    texEnvironmentReconnectingToAdminApi:
      "TeX ortamı: Admin API’ye yeniden bağlanılıyor…",
    readTheInitialPasswordFromStandard:
      "ilk parolayı standart girdiden oku, asla argv kullanma",
    readTheNewPasswordFromStandard:
      "yeni parolayı standart girdiden oku, asla argv kullanma",
    choosePasswordWithLoginNameAnd:
      "password için --login-name ve --password-stdin, external için --subject seçin",
    manageTheTexLiveBaseImage:
      "TeX Live temel imajını ve dil koleksiyonlarını yönet",
    filterTheSharedLanguageCatalogWithout:
      "ortak dil kataloğunu sunucunun sıralamasını koruyarak filtrele",
    selectEveryLanguageCollectionReturnedBy:
      "ortak API’nin döndürdüğü tüm dil koleksiyonlarını seç",
    selectZeroOptionalLanguageCollections:
      "isteğe bağlı dil koleksiyonlarından hiçbirini seçme",
    rebuildAnUnavailableDatedImageLocally:
      "kullanılamayan tarihli imajı yerelde yeniden oluştur",
    reasonRecordedInTheAuditLog: "denetim günlüğüne kaydedilen neden",
    cannotUseAllLanguagesWhileThe:
      "TeX Live dil kataloğu kullanılamıyorken --all-languages kullanılamaz",
    updateTheSelfHostedLatexRenderer:
      "kendi sunucunuzdaki latex-renderer uygulamasını değişmez GitHub Releases sürümlerinden güncelle",
    configureBothCloudflareAccessServiceToken:
      "Cloudflare Access hizmet belirteci alanlarının ikisini de yapılandırın; Standalone için ikisini de boş bırakın",
  }),
  pl: () => ({
    nextBackup: "Następna kopia zapasowa",
    nextBackupVerification: "Następna weryfikacja kopii",
    nextSystemCleanup: "Następne czyszczenie systemu",
    notScheduled: "Nie zaplanowano",
    workWaiting: "Oczekiwanie na zakończenie innych zadań",
    userUsage: "Pokaż konto, tożsamości, wykorzystanie i limity",
    providerEmail: "Adres pochodzi od dostawcy tożsamości. Sprawdź tożsamość osobno.",
    sign_in_pending: "Prośby o dostęp",
    approveRequest: "Zatwierdź",
    declineRequest: "Odrzuć",
    linkExisting: "Połącz z ID istniejącego użytkownika",
    texHistory: "Historia TeX powód i wynik",
    notifications: "Powiadomienia",
    notificationList: "Wyświetl otwarte powiadomienia",
    notificationGet: "Odczytaj powiadomienie",
    notificationSeen: "Oznacz jako przeczytane dla wszystkich",
    notificationAll: "Uwzględnij zamknięte powiadomienia",
    update_failed: "Błąd aktualizacji aplikacji",
    update_withheld: "Aktualizacja automatyczna wstrzymana",
    image_failed: "Błąd operacji na obrazie TeX",
    image_withheld: "Zmiana obrazu TeX wstrzymana",
    security_fix_missing: "Brak poprawki zabezpieczeń w aktywnym obrazie",
    security_check_failed: "Niejednoznaczny wynik kontroli bezpieczeństwa",
    backup_failed: "Błąd tworzenia kopii zapasowej",
    backup_stale: "Brak aktualnej kopii zapasowej",
    storage_low: "Mało miejsca na dysku",
    worker_unavailable: "Worker niedostępny",
    delivery_failed: "Nie udało się wysłać powiadomienia",
    font_update_available: "Dostępna aktualizacja czcionki",
    font_pack_update_available: "Dostępna aktualizacja pakietu czcionek",
    font_license_changed: "Zmieniono licencję czcionki",
    font_security_issue: "Problem z bezpieczeństwem czcionki",
    font_original_damaged: "Brak lub uszkodzenie oryginału czcionki",
    font_compatibility_changed: "Zmiana zgodności czcionki",
    font_auto_update_failed: "Automatyczna aktualizacja czcionki nie powiodła się",
    font_auto_repair_failed: "Automatyczna naprawa czcionki nie powiodła się",
    font_unavailable: "W ciągu ostatnich 24 godzin czcionka była niedostępna",
    updater_unavailable: "Updater niedostępny",
    emergencyStop: "lockdown — Nowe żądania, przeglądanie i pobieranie są zablokowane. Transfery są przerywane. Trwające zadania wracają do kolejki, aż administrator wznowi działanie usługi.",
    policyPreflight: "Kontrola wstępna włączyła tylko powiadomienia. Aktualizacje automatyczne zostaną wznowione po udanej aktualizacji aplikacji i programu Updater.",
    policyRollback: "Po wycofaniu wersji aktywne są tylko powiadomienia. W razie potrzeby włącz ponownie aktualizacje automatyczne.",
    retentionConfigured: "Ustawiono",
    retentionOneOffEffective: "Obowiązuje dla zadań jednorazowych",
    retentionProjectEffective: "Obowiązuje dla zadań projektu",
    retentionSharedSource: "Przyszłe jednorazowe renderowanie może przedłużyć okres przechowywania istniejącego współdzielonego źródła.",
    retentionImpact: "Istniejące elementy objęte zmianą: {count}. Dotyczy nowo przyjętych zadań.",
    pinningSetting: "Zezwól na bezterminowe przechowywanie wyników konwersji",
    projectOutputMode: "Nowe projekty",
    storageYes: "Tak",
    storageNo: "Nie",
    timedOutputs: "Czasowo",
    finalOnly: "Tylko wersja końcowa",
    individualOutputs: "Wybrane konwersje",
    latestSuccess: "Ostatnia udana konwersja",
    allSuccesses: "Wszystkie udane konwersje",
    retentionUser: "Identyfikator użytkownika objętego limitem",
    previewRetentionChange: "Podejrzyj zmianę retencji",
    previewRetentionReset: "Pomiń wartość, aby podejrzeć przywrócenie ustawienia domyślnego",
    configIntegerRequired: "Wprowadź nieujemną liczbę całkowitą.",
    configPercentageRequired:
      "Wprowadź wartość procentową większą od 0 i nie większą niż 100, z najwyżej dwoma miejscami po przecinku, albo off.",
    sourceOwnerKey:
      "Identyfikator klucza renderowania użytkownika, który będzie właścicielem źródła",
    renderSourceAfterRegistration: "Dodaj zadanie do kolejki po rejestracji",
    registerAndOptionallyRenderSource:
      "Zarejestruj folder lub ZIP i opcjonalnie go wyrenderuj",
    showOrPreviewBackupRetention:
      "Pokaż ustawienia lub podgląd przechowywania lokalnych kopii zapasowych",
    confirmBackupRetention: "Potwierdź limity i usuń teraz nadmiarowe kopie",
    backupRetentionMaxAge: "maksymalny wiek kopii w dniach",
    backupRetentionMaxGenerations:
      "maksymalna liczba generacji kopii zapasowych",
    backupRetentionMaxBytes: "maksymalny łączny rozmiar kopii w bajtach",
    backupRetentionLimitsRequired:
      "Podaj wszystkie trzy limity jako liczby całkowite. Dni i generacje muszą być dodatnie. Liczba bajtów może wynosić zero.",
    backupRetentionSavedPruneFailed:
      "Zapisano zasady przechowywania. Usuwanie kopii nie powiodło się.",
    adminOverride: "Wartość ustawiona przez administratora",
    hostSetting: "Ustawienie hosta",
    builtInDefault: "Wbudowana wartość domyślna",
    returnToHostDefault: "Przywróć wartość domyślną hosta",
    runtimeSettingSummary:
      "Wartość obowiązująca: {value} {unit} ({source}) Wartość domyślna hosta: {fallback} {unit} Dozwolony zakres: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic:
      "Dozwolone wartości dla mode: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Wybierz dokładnie jedną opcję: --language, --all-languages lub --clear-languages.",
    texEnvironmentOperationFailed: "Środowisko TeX: operacja nie powiodła się.",
    applicationUpdateFailed:
      "Błąd aktualizacji aplikacji",
    adminCredentialStored: "Dane uwierzytelniające administratora: zapisano.",
    adminCredentialMissing:
      "Dane uwierzytelniające administratora: nie znaleziono.",
    adminCredentialRemoved: "Dane uwierzytelniające administratora: usunięto.",
    dpapiStorageFailed: "Zapis przez DPAPI: operacja nie powiodła się.",
    adminCredentialMustBeARegular:
      "Dane uwierzytelniające administratora: wymagany zwykły plik bieżącego użytkownika z uprawnieniami 0600.",
    passwordOrExternal: "password lub external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM lub sha256:...",
    inputIsNotAnAdminApi:
      "Wartość wejściowa nie odpowiada typowi: klucz administracyjnego API.",
    credentialInputExceedsTheSizeLimit:
      "Wprowadzone dane uwierzytelniające: przekroczono limit.",
    externalProviderSubject: "podmiot u zewnętrznego dostawcy",
    passwordLoginName: "nazwa logowania hasłem",
    texEnvironmentReconnectingToAdminApi:
      "Środowisko TeX: Ponowne łączenie z Admin API…",
    readTheInitialPasswordFromStandard:
      "odczytaj początkowe hasło ze standardowego wejścia, nigdy z argv",
    readTheNewPasswordFromStandard:
      "odczytaj nowe hasło ze standardowego wejścia, nigdy z argv",
    choosePasswordWithLoginNameAnd:
      "Wybierz password z --login-name i --password-stdin lub external z --subject",
    manageTheTexLiveBaseImage:
      "zarządzaj obrazem bazowym TeX Live i kolekcjami językowymi",
    filterTheSharedLanguageCatalogWithout:
      "filtruj wspólny katalog języków, zachowując kolejność serwera",
    selectEveryLanguageCollectionReturnedBy:
      "wybierz wszystkie kolekcje językowe zwrócone przez wspólne API",
    selectZeroOptionalLanguageCollections:
      "nie wybieraj żadnej opcjonalnej kolekcji językowej",
    rebuildAnUnavailableDatedImageLocally:
      "przebuduj lokalnie niedostępny obraz oznaczony datą",
    reasonRecordedInTheAuditLog: "powód zapisywany w dzienniku audytu",
    cannotUseAllLanguagesWhileThe:
      "Nie można użyć --all-languages, gdy katalog języków TeX Live jest niedostępny",
    updateTheSelfHostedLatexRenderer:
      "aktualizuj samodzielnie hostowaną aplikację latex-renderer z niezmiennych wydań GitHub Releases",
    configureBothCloudflareAccessServiceToken:
      "Ustaw oba pola tokenu usługi Cloudflare Access lub pozostaw oba puste dla Standalone",
  }),
  cs: () => ({
    nextBackup: "Další záloha",
    nextBackupVerification: "Další ověření zálohy",
    nextSystemCleanup: "Další úklid systému",
    notScheduled: "Nenaplánováno",
    workWaiting: "Čeká se na dokončení dalších úloh",
    userUsage: "Zobrazit účet, identity, využití a limity",
    providerEmail: "E-mail pochází od poskytovatele identity. Ověřte totožnost zvlášť.",
    sign_in_pending: "Žádosti o přístup",
    approveRequest: "Schválit",
    declineRequest: "Zamítnout",
    linkExisting: "Propojit s ID stávajícího uživatele",
    texHistory: "Historie TeXu důvod a výsledek",
    notifications: "Oznámení",
    notificationList: "Vypsat otevřená oznámení",
    notificationGet: "Přečíst oznámení",
    notificationSeen: "Označit všem jako přečtené",
    notificationAll: "Zahrnout uzavřená oznámení",
    update_failed: "Aktualizace aplikace selhala",
    update_withheld: "Automatická aktualizace pozastavena",
    image_failed: "Operace s obrazem TeX selhala",
    image_withheld: "Změna obrazu TeX pozastavena",
    security_fix_missing: "V aktivním obrazu chybí bezpečnostní oprava",
    security_check_failed: "Bezpečnostní kontrola bez jasného výsledku",
    backup_failed: "Zálohování selhalo",
    backup_stale: "Záloha chybí nebo je stará",
    storage_low: "Úložiště je téměř plné",
    worker_unavailable: "Worker není dostupný",
    delivery_failed: "Oznámení se nepodařilo odeslat",
    font_update_available: "Dostupná aktualizace písma",
    font_pack_update_available: "Dostupná aktualizace balíčku písem",
    font_license_changed: "Změna licence písma",
    font_security_issue: "Bezpečnostní problém písma",
    font_original_damaged: "Originál písma chybí nebo je poškozen",
    font_compatibility_changed: "Změna kompatibility písma",
    font_auto_update_failed: "Automatická aktualizace písma selhala",
    font_auto_repair_failed: "Automatická oprava písma selhala",
    font_unavailable: "V posledních 24 hodinách nebylo dostupné písmo",
    updater_unavailable: "Updater není dostupný",
    emergencyStop: "lockdown — Nové požadavky, prohlížení a stahování jsou zablokovány. Přenosy se přeruší. Rozpracované úlohy se vrátí do fronty a počkají, až správce obnoví provoz.",
    policyPreflight: "Předběžná kontrola zapnula pouze upozornění. Automatické aktualizace se obnoví po úspěšné aktualizaci aplikace i nástroje Updater.",
    policyRollback: "Návrat k předchozí verzi zapnul pouze upozornění. Až budete připraveni, znovu zapněte automatické aktualizace.",
    retentionConfigured: "Nastavená hodnota",
    retentionOneOffEffective: "Platí pro jednorázové úlohy",
    retentionProjectEffective: "Platí pro úlohy projektu",
    retentionSharedSource: "Budoucí jednorázové vykreslení může prodloužit platnost existujícího sdíleného zdroje.",
    retentionImpact: "Dotčené existující položky: {count}. Platí pro nově přijaté úlohy.",
    pinningSetting: "Povolit uchování výsledků převodu bez časového omezení",
    projectOutputMode: "Nové projekty",
    storageYes: "Ano",
    storageNo: "Ne",
    timedOutputs: "Časově omezené",
    finalOnly: "Jen finální verze",
    individualOutputs: "Vybrané převody",
    latestSuccess: "Poslední úspěšný převod",
    allSuccesses: "Všechny úspěšné převody",
    retentionUser: "ID uživatele pro tento limit",
    previewRetentionChange: "Zobrazit dopad změny doby uchování",
    previewRetentionReset: "Vynecháním hodnoty zobrazíte dopad obnovení výchozího nastavení",
    configIntegerRequired: "Zadejte nezáporné celé číslo.",
    configPercentageRequired:
      "Zadejte procento větší než 0 a nejvýše 100, nejvýše se dvěma desetinnými místy, nebo off.",
    sourceOwnerKey:
      "ID klíče pro vykreslování uživatele, který bude vlastníkem zdroje",
    renderSourceAfterRegistration: "Po registraci zařadit úlohu do fronty",
    registerAndOptionallyRenderSource:
      "Zaregistrovat složku nebo ZIP a volitelně jej vykreslit",
    showOrPreviewBackupRetention:
      "Zobrazit nastavení nebo náhled uchovávání místních záloh",
    confirmBackupRetention:
      "Potvrdit limity a ihned odstranit nadbytečné zálohy",
    backupRetentionMaxAge: "maximální stáří zálohy ve dnech",
    backupRetentionMaxGenerations: "maximální počet generací záloh",
    backupRetentionMaxBytes: "maximální celková velikost záloh v bajtech",
    backupRetentionLimitsRequired:
      "Zadejte všechny tři limity jako celá čísla. Počet dnů a generací musí být kladný. Počet bajtů může být nula.",
    backupRetentionSavedPruneFailed:
      "Pravidla uchovávání byla uložena. Odstranění záloh se nezdařilo.",
    adminOverride: "Hodnota nastavená správcem",
    hostSetting: "Nastavení hostitele",
    builtInDefault: "Vestavěná výchozí hodnota",
    returnToHostDefault: "Obnovit výchozí hodnotu hostitele",
    runtimeSettingSummary:
      "Platná hodnota: {value} {unit} ({source}) Výchozí hodnota hostitele: {fallback} {unit} Povolený rozsah: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic: "Povolené hodnoty pro mode: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Zadejte právě jednu možnost: --language, --all-languages nebo --clear-languages.",
    texEnvironmentOperationFailed: "Prostředí TeXu: operace se nezdařila.",
    applicationUpdateFailed: "Aktualizace aplikace selhala",
    adminCredentialStored: "Přihlašovací údaj správce: uloženo.",
    adminCredentialMissing: "Přihlašovací údaj správce: nenalezeno.",
    adminCredentialRemoved: "Přihlašovací údaj správce: odstraněno.",
    dpapiStorageFailed: "Uložení přes DPAPI: operace se nezdařila.",
    adminCredentialMustBeARegular:
      "Přihlašovací údaj správce: musí jít o běžný soubor aktuálního uživatele s oprávněními 0600.",
    passwordOrExternal: "password nebo external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM nebo sha256:...",
    inputIsNotAnAdminApi:
      "Zadaná hodnota neodpovídá typu: klíč rozhraní Admin API.",
    credentialInputExceedsTheSizeLimit:
      "Zadané přihlašovací údaje: překročen limit.",
    externalProviderSubject: "subjekt u externího poskytovatele",
    passwordLoginName: "přihlašovací jméno pro heslo",
    texEnvironmentReconnectingToAdminApi:
      "Prostředí TeXu: Obnovování připojení k Admin API…",
    readTheInitialPasswordFromStandard:
      "načíst počáteční heslo ze standardního vstupu, nikdy z argv",
    readTheNewPasswordFromStandard:
      "načíst nové heslo ze standardního vstupu, nikdy z argv",
    choosePasswordWithLoginNameAnd:
      "Zvolte password s --login-name a --password-stdin nebo external s --subject",
    manageTheTexLiveBaseImage:
      "spravovat základní obraz TeX Live a jazykové kolekce",
    filterTheSharedLanguageCatalogWithout:
      "filtrovat společný katalog jazyků se zachováním pořadí ze serveru",
    selectEveryLanguageCollectionReturnedBy:
      "vybrat všechny jazykové kolekce vrácené společným API",
    selectZeroOptionalLanguageCollections:
      "nevybrat žádnou volitelnou jazykovou kolekci",
    rebuildAnUnavailableDatedImageLocally:
      "místně znovu sestavit nedostupný datovaný obraz",
    reasonRecordedInTheAuditLog: "důvod zaznamenaný do auditního protokolu",
    cannotUseAllLanguagesWhileThe:
      "Pokud není dostupný jazykový katalog TeX Live, nelze použít --all-languages",
    updateTheSelfHostedLatexRenderer:
      "aktualizovat samostatně hostovanou aplikaci latex-renderer z neměnných vydání GitHub Releases",
    configureBothCloudflareAccessServiceToken:
      "Vyplňte obě pole servisního tokenu Cloudflare Access, pro Standalone nechte obě prázdná",
  }),
  nl: () => ({
    nextBackup: "Volgende back-up",
    nextBackupVerification: "Volgende back-upcontrole",
    nextSystemCleanup: "Volgende systeemopschoning",
    notScheduled: "Niet gepland",
    workWaiting: "Wachten tot andere taken klaar zijn",
    userUsage: "Account, identiteiten, gebruik en limieten bekijken",
    providerEmail: "Het e-mailadres komt van de identiteitsprovider. Controleer de identiteit apart.",
    sign_in_pending: "Toegangsverzoeken",
    approveRequest: "Goedkeuren",
    declineRequest: "Afwijzen",
    linkExisting: "Koppelen aan bestaande gebruikers-ID",
    texHistory: "TeX-geschiedenis reden en resultaat",
    notifications: "Meldingen",
    notificationList: "Open meldingen tonen",
    notificationGet: "Melding lezen",
    notificationSeen: "Voor iedereen als gelezen markeren",
    notificationAll: "Gesloten meldingen opnemen",
    update_failed: "App-update mislukt",
    update_withheld: "Automatische update gepauzeerd",
    image_failed: "Bewerking van TeX-image mislukt",
    image_withheld: "Wijziging van TeX-image gepauzeerd",
    security_fix_missing: "Beveiligingspatch ontbreekt in actieve image",
    security_check_failed: "Beveiligingscontrole zonder duidelijk resultaat",
    backup_failed: "Back-up mislukt",
    backup_stale: "Back-up ontbreekt of is te oud",
    storage_low: "Opslag bijna vol",
    worker_unavailable: "Worker niet beschikbaar",
    delivery_failed: "Versturen van melding mislukt",
    font_update_available: "Lettertype-update beschikbaar",
    font_pack_update_available: "Update voor lettertypepakket beschikbaar",
    font_license_changed: "Licentie van lettertype gewijzigd",
    font_security_issue: "Beveiligingsprobleem met lettertype",
    font_original_damaged: "Origineel lettertype ontbreekt of is beschadigd",
    font_compatibility_changed: "Compatibiliteit van lettertype gewijzigd",
    font_auto_update_failed: "Automatische lettertype-update mislukt",
    font_auto_repair_failed: "Automatisch herstel van lettertype mislukt",
    font_unavailable: "Een lettertype was in de afgelopen 24 uur niet beschikbaar",
    updater_unavailable: "Updater niet beschikbaar",
    emergencyStop: "lockdown — Nieuwe verzoeken worden geblokkeerd. Bekijken en downloaden is niet mogelijk. Overdrachten stoppen. Lopende taken gaan terug naar de wachtrij totdat een beheerder de noodstop opheft.",
    policyPreflight: "De voorafgaande controle heeft alleen meldingen ingeschakeld. Automatische updates worden hervat zodra de toepassing en de Updater zijn bijgewerkt.",
    policyRollback: "Na het terugzetten zijn alleen meldingen actief. Schakel automatische updates weer in wanneer je wilt.",
    retentionConfigured: "Ingesteld",
    retentionOneOffEffective: "Geldt voor eenmalige taken",
    retentionProjectEffective: "Geldt voor projecttaken",
    retentionSharedSource: "Een toekomstige eenmalige render kan de bewaartermijn van een bestaande gedeelde bron verlengen.",
    retentionImpact: "Bestaande items die veranderen: {count}. Geldt voor nieuw toegelaten taken.",
    pinningSetting: "Conversieresultaten zonder vervaldatum laten bewaren",
    projectOutputMode: "Nieuwe projecten",
    storageYes: "Ja",
    storageNo: "Nee",
    timedOutputs: "Tijdelijk",
    finalOnly: "Alleen eindversie",
    individualOutputs: "Geselecteerde conversies",
    latestSuccess: "Laatste geslaagde conversie",
    allSuccesses: "Alle geslaagde conversies",
    retentionUser: "Gebruikers-ID voor deze limiet",
    previewRetentionChange: "Een wijziging in bewaartermijn vooraf bekijken",
    previewRetentionReset: "Laat de waarde weg om herstel van de standaardwaarde vooraf te bekijken",
    configIntegerRequired: "Voer een niet-negatief geheel getal in.",
    configPercentageRequired:
      "Voer een percentage boven 0 en tot en met 100 in, met maximaal twee decimalen, of off.",
    sourceOwnerKey:
      "ID van de rendersleutel van de gebruiker die eigenaar van de bron wordt",
    renderSourceAfterRegistration: "Zet na registratie een taak in de wachtrij",
    registerAndOptionallyRenderSource:
      "Een map of ZIP registreren en optioneel renderen",
    showOrPreviewBackupRetention:
      "Bewaarbeleid voor lokale back-ups bekijken of vooraf toetsen",
    confirmBackupRetention:
      "Bewaarlimieten bevestigen en back-ups direct opschonen",
    backupRetentionMaxAge: "maximale leeftijd van een back-up in dagen",
    backupRetentionMaxGenerations: "maximaal aantal back-upgeneraties",
    backupRetentionMaxBytes: "maximale totale grootte van back-ups in bytes",
    backupRetentionLimitsRequired:
      "Geef alle drie de limieten op als gehele getallen. Dagen en generaties moeten positief zijn. Bytes mogen nul zijn.",
    backupRetentionSavedPruneFailed:
      "Bewaarbeleid opgeslagen. Opschonen van back-ups mislukt.",
    adminOverride: "Waarde ingesteld door de beheerder",
    hostSetting: "Instelling van de host",
    builtInDefault: "Ingebouwde standaardwaarde",
    returnToHostDefault: "Standaardwaarde van de host herstellen",
    runtimeSettingSummary:
      "Effectieve waarde: {value} {unit} ({source}) Standaardwaarde van de host: {fallback} {unit} Toegestaan bereik: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic:
      "Toegestane waarden voor mode: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Geef precies één optie op: --language, --all-languages of --clear-languages.",
    texEnvironmentOperationFailed: "TeX-omgeving: bewerking mislukt.",
    applicationUpdateFailed: "App-update mislukt",
    adminCredentialStored: "Beheerdersreferenties: opgeslagen.",
    adminCredentialMissing: "Beheerdersreferenties: ontbreekt.",
    adminCredentialRemoved: "Beheerdersreferenties: verwijderd.",
    dpapiStorageFailed: "DPAPI-opslag: bewerking mislukt.",
    adminCredentialMustBeARegular:
      "Beheerdersreferenties: regulier bestand van de huidige gebruiker met modus 0600 vereist.",
    passwordOrExternal: "password of external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM of sha256:...",
    inputIsNotAnAdminApi:
      "De invoer is niet van het verwachte type: beheer-API-sleutel.",
    credentialInputExceedsTheSizeLimit:
      "Ingevoerde inloggegevens: limiet overschreden.",
    externalProviderSubject: "subject bij de externe provider",
    passwordLoginName: "aanmeldnaam voor wachtwoordaanmelding",
    texEnvironmentReconnectingToAdminApi:
      "TeX-omgeving: Opnieuw verbinden met de Admin API…",
    readTheInitialPasswordFromStandard:
      "het eerste wachtwoord uit standaardinvoer lezen, nooit uit argv",
    readTheNewPasswordFromStandard:
      "het nieuwe wachtwoord uit standaardinvoer lezen, nooit uit argv",
    choosePasswordWithLoginNameAnd:
      "Kies password met --login-name en --password-stdin of external met --subject",
    manageTheTexLiveBaseImage:
      "de TeX Live-basisimage en taalcollecties beheren",
    filterTheSharedLanguageCatalogWithout:
      "de gedeelde taalcatalogus filteren met behoud van de servervolgorde",
    selectEveryLanguageCollectionReturnedBy:
      "alle door de gemeenschappelijke API geretourneerde taalcollecties selecteren",
    selectZeroOptionalLanguageCollections:
      "geen optionele taalcollectie selecteren",
    rebuildAnUnavailableDatedImageLocally:
      "een niet-beschikbare gedateerde image lokaal opnieuw bouwen",
    reasonRecordedInTheAuditLog: "reden voor het auditlogboek",
    cannotUseAllLanguagesWhileThe:
      "--all-languages is niet beschikbaar zolang de TeX Live-taalcatalogus ontbreekt",
    updateTheSelfHostedLatexRenderer:
      "de zelfgehoste toepassing latex-renderer bijwerken vanuit onveranderlijke GitHub Releases",
    configureBothCloudflareAccessServiceToken:
      "Stel beide velden van het Cloudflare Access-servicetoken in, of geen van beide voor Standalone",
  }),
  sv: () => ({
    nextBackup: "Nästa säkerhetskopia",
    nextBackupVerification: "Nästa verifiering av säkerhetskopia",
    nextSystemCleanup: "Nästa systemrensning",
    notScheduled: "Inte schemalagd",
    workWaiting: "Väntar på att andra uppgifter ska slutföras",
    userUsage: "Visa konto, identiteter, användning och gränser",
    providerEmail: "E-postadressen kommer från identitetsleverantören. Kontrollera identiteten separat.",
    sign_in_pending: "Åtkomstförfrågningar",
    approveRequest: "Godkänn",
    declineRequest: "Avslå",
    linkExisting: "Länka till befintligt användar-ID",
    texHistory: "TeX-historik orsak och resultat",
    notifications: "Aviseringar",
    notificationList: "Visa öppna aviseringar",
    notificationGet: "Läs avisering",
    notificationSeen: "Markera som läst för alla",
    notificationAll: "Ta med stängda aviseringar",
    update_failed: "Appuppdateringen misslyckades",
    update_withheld: "Automatisk uppdatering pausad",
    image_failed: "Åtgärden för TeX-avbilden misslyckades",
    image_withheld: "Byte av TeX-avbild pausat",
    security_fix_missing: "Säkerhetsfix saknas i aktiv avbild",
    security_check_failed: "Oklart resultat av säkerhetskontroll",
    backup_failed: "Säkerhetskopieringen misslyckades",
    backup_stale: "Säkerhetskopian saknas eller är för gammal",
    storage_low: "Lagringen är nästan full",
    worker_unavailable: "Worker är inte tillgänglig",
    delivery_failed: "Det gick inte att skicka aviseringen",
    font_update_available: "Ny version av ett teckensnitt",
    font_pack_update_available: "Ny version av ett teckensnittspaket",
    font_license_changed: "Ändrad teckensnittslicens",
    font_security_issue: "Säkerhetsproblem med teckensnitt",
    font_original_damaged: "Originalteckensnitt saknas eller är skadat",
    font_compatibility_changed: "Ändrad teckensnittskompatibilitet",
    font_auto_update_failed: "Automatisk uppdatering av teckensnitt misslyckades",
    font_auto_repair_failed: "Automatisk reparation av teckensnitt misslyckades",
    font_unavailable: "Ett teckensnitt var otillgängligt under de senaste 24 timmarna",
    updater_unavailable: "Updater är inte tillgänglig",
    emergencyStop: "lockdown — Nya förfrågningar, visningar och nedladdningar blockeras. Överföringar avbryts. Pågående jobb återgår till kön tills en administratör häver stoppet.",
    policyPreflight: "Förkontrollen aktiverade endast aviseringar. Automatiska uppdateringar återupptas när både programmet och Updater har uppdaterats.",
    policyRollback: "Återställningen aktiverade endast aviseringar. Slå på automatiska uppdateringar igen när du är redo.",
    retentionConfigured: "Konfigurerat",
    retentionOneOffEffective: "Gäller för fristående jobb",
    retentionProjectEffective: "Gäller för projektjobb",
    retentionSharedSource: "En framtida fristående rendering kan förlänga lagringstiden för en befintlig delad källa.",
    retentionImpact: "Befintliga objekt som påverkas: {count}. Gäller nya jobb som tas emot.",
    pinningSetting: "Tillåt att konverteringsresultat sparas utan tidsgräns",
    projectOutputMode: "Nya projekt",
    storageYes: "Ja",
    storageNo: "Nej",
    timedOutputs: "Tidsbegränsad",
    finalOnly: "Endast slutversion",
    individualOutputs: "Valda konverteringar",
    latestSuccess: "Senaste lyckade konverteringen",
    allSuccesses: "Alla lyckade konverteringar",
    retentionUser: "Användar-ID för gränsen",
    previewRetentionChange: "Förhandsvisa en ändring av lagringstiden",
    previewRetentionReset: "Utelämna värdet för att förhandsvisa en återställning",
    configIntegerRequired: "Ange ett icke-negativt heltal.",
    configPercentageRequired:
      "Ange en procentsats över 0 och högst 100, med högst två decimaler, eller off.",
    sourceOwnerKey:
      "ID för renderingsnyckeln för användaren som ska äga källan",
    renderSourceAfterRegistration: "Köa ett jobb efter registrering",
    registerAndOptionallyRenderSource:
      "Registrera en mapp eller ZIP-fil och rendera vid behov",
    showOrPreviewBackupRetention:
      "Visa eller förhandsgranska lagring av lokala säkerhetskopior",
    confirmBackupRetention:
      "Bekräfta lagringsgränserna och rensa säkerhetskopior nu",
    backupRetentionMaxAge: "maximal ålder för en säkerhetskopia i dagar",
    backupRetentionMaxGenerations:
      "maximalt antal generationer av säkerhetskopior",
    backupRetentionMaxBytes:
      "maximal sammanlagd storlek på säkerhetskopior i byte",
    backupRetentionLimitsRequired:
      "Ange alla tre gränser som heltal. Dagar och generationer måste vara positiva. Antalet byte får vara noll.",
    backupRetentionSavedPruneFailed:
      "Lagringspolicyn sparades. Rensningen misslyckades.",
    adminOverride: "Värde angivet av administratören",
    hostSetting: "Värdinställning",
    builtInDefault: "Inbyggt standardvärde",
    returnToHostDefault: "Återställ värdens standardvärde",
    runtimeSettingSummary:
      "Gällande värde: {value} {unit} ({source}) Värdens standardvärde: {fallback} {unit} Tillåtet intervall: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic: "Tillåtna värden för mode: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Ange exakt ett alternativ: --language, --all-languages eller --clear-languages.",
    texEnvironmentOperationFailed: "TeX-miljö: åtgärden misslyckades.",
    applicationUpdateFailed: "Appuppdateringen misslyckades",
    adminCredentialStored: "Administratörens inloggningsuppgift: sparat.",
    adminCredentialMissing: "Administratörens inloggningsuppgift: saknas.",
    adminCredentialRemoved: "Administratörens inloggningsuppgift: borttaget.",
    dpapiStorageFailed: "DPAPI-lagring: åtgärden misslyckades.",
    adminCredentialMustBeARegular:
      "Administratörens inloggningsuppgift: måste vara en vanlig fil som ägs av aktuell användare med läget 0600.",
    passwordOrExternal: "password eller external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM eller sha256:...",
    inputIsNotAnAdminApi:
      "Indata har inte förväntad typ: API-nyckel för administration.",
    credentialInputExceedsTheSizeLimit:
      "Angivna inloggningsuppgifter: gränsen har överskridits.",
    externalProviderSubject: "subjekt hos extern leverantör",
    passwordLoginName: "inloggningsnamn för lösenord",
    texEnvironmentReconnectingToAdminApi:
      "TeX-miljö: Återansluter till Admin API…",
    readTheInitialPasswordFromStandard:
      "läs det första lösenordet från standardindata, aldrig från argv",
    readTheNewPasswordFromStandard:
      "läs det nya lösenordet från standardindata, aldrig från argv",
    choosePasswordWithLoginNameAnd:
      "Välj password med --login-name och --password-stdin eller external med --subject",
    manageTheTexLiveBaseImage:
      "hantera basavbildningen för TeX Live och språksamlingarna",
    filterTheSharedLanguageCatalogWithout:
      "filtrera den gemensamma språkkatalogen och behåll serverns ordning",
    selectEveryLanguageCollectionReturnedBy:
      "välj alla språksamlingar från det gemensamma API:et",
    selectZeroOptionalLanguageCollections: "välj inga valfria språksamlingar",
    rebuildAnUnavailableDatedImageLocally:
      "bygg om en otillgänglig daterad avbildning lokalt",
    reasonRecordedInTheAuditLog: "orsak som sparas i granskningsloggen",
    cannotUseAllLanguagesWhileThe:
      "--all-languages kan inte användas när TeX Lives språkkatalog är otillgänglig",
    updateTheSelfHostedLatexRenderer:
      "uppdatera den egenhostade applikationen latex-renderer från oföränderliga GitHub Releases",
    configureBothCloudflareAccessServiceToken:
      "Ange båda fälten för Cloudflare Access-tjänsttoken eller inget av dem för Standalone",
  }),
  no: () => ({
    nextBackup: "Neste sikkerhetskopi",
    nextBackupVerification: "Neste kontroll av sikkerhetskopi",
    nextSystemCleanup: "Neste systemopprydding",
    notScheduled: "Ikke planlagt",
    workWaiting: "Venter på at andre oppgaver skal bli ferdige",
    userUsage: "Vis konto, identiteter, bruk og grenser",
    providerEmail: "E-postadressen kommer fra identitetsleverandøren. Bekreft identiteten separat.",
    sign_in_pending: "Tilgangsforespørsler",
    approveRequest: "Godkjenn",
    declineRequest: "Avslå",
    linkExisting: "Koble til eksisterende bruker-ID",
    texHistory: "TeX-historikk årsak og resultat",
    notifications: "Varsler",
    notificationList: "Vis åpne varsler",
    notificationGet: "Les varsel",
    notificationSeen: "Merk som lest for alle",
    notificationAll: "Ta med lukkede varsler",
    update_failed: "Appoppdateringen mislyktes",
    update_withheld: "Automatisk oppdatering satt på vent",
    image_failed: "Handlingen på TeX-avbildningen mislyktes",
    image_withheld: "Bytte av TeX-avbildning satt på vent",
    security_fix_missing: "Sikkerhetsrettelse mangler i aktiv avbildning",
    security_check_failed: "Uavklart sikkerhetskontroll",
    backup_failed: "Sikkerhetskopiering mislyktes",
    backup_stale: "Sikkerhetskopien mangler eller er for gammel",
    storage_low: "Lagringsplassen er nesten full",
    worker_unavailable: "Worker er utilgjengelig",
    delivery_failed: "Kunne ikke sende varselet",
    font_update_available: "Ny versjon av en skrifttype",
    font_pack_update_available: "Ny versjon av en skrifttypepakke",
    font_license_changed: "Endret skrifttypelisens",
    font_security_issue: "Sikkerhetsproblem med skrifttype",
    font_original_damaged: "Original skrifttype mangler eller er skadet",
    font_compatibility_changed: "Endret skrifttypekompatibilitet",
    font_auto_update_failed: "Automatisk oppdatering av skrifttype mislyktes",
    font_auto_repair_failed: "Automatisk reparasjon av skrifttype mislyktes",
    font_unavailable: "En skrifttype var utilgjengelig de siste 24 timene",
    updater_unavailable: "Updater er utilgjengelig",
    emergencyStop: "lockdown — Nye forespørsler, visninger og nedlastinger blokkeres. Overføringer avbrytes. Pågående jobber går tilbake til køen til en administrator opphever nødstansen.",
    policyPreflight: "Forhåndskontrollen slo på bare varsler. Automatiske oppdateringer fortsetter når både programmet og Updater er oppdatert.",
    policyRollback: "Tilbakerullingen slo på bare varsler. Slå på automatiske oppdateringer igjen når du er klar.",
    retentionConfigured: "Konfigurert",
    retentionOneOffEffective: "Gjelder for enkeltstående jobber",
    retentionProjectEffective: "Gjelder for prosjektjobber",
    retentionSharedSource: "En fremtidig enkeltstående gjengivelse kan forlenge fristen for en eksisterende delt kilde.",
    retentionImpact: "Berørte eksisterende elementer: {count}. Gjelder nye jobber som tas imot.",
    pinningSetting: "Tillat lagring av konverteringsresultater uten tidsgrense",
    projectOutputMode: "Nye prosjekter",
    storageYes: "Ja",
    storageNo: "Nei",
    timedOutputs: "Tidsbegrenset",
    finalOnly: "Bare endelig versjon",
    individualOutputs: "Valgte konverteringer",
    latestSuccess: "Siste vellykkede konvertering",
    allSuccesses: "Alle vellykkede konverteringer",
    retentionUser: "Bruker-ID for grensen",
    previewRetentionChange: "Forhåndsvis en endring i oppbevaringstiden",
    previewRetentionReset: "Utelat verdien for å forhåndsvise en tilbakestilling",
    configIntegerRequired: "Angi et ikke-negativt heltall.",
    configPercentageRequired:
      "Angi en prosent over 0 og høyst 100, med maksimalt to desimaler, eller off.",
    sourceOwnerKey:
      "ID-en til gjengivelsesnøkkelen til brukeren som skal eie kilden",
    renderSourceAfterRegistration: "Legg en jobb i kø etter registrering",
    registerAndOptionallyRenderSource:
      "Registrer en mappe eller ZIP-fil og gjengi den ved behov",
    showOrPreviewBackupRetention:
      "Vis eller forhåndsvis oppbevaring av lokale sikkerhetskopier",
    confirmBackupRetention:
      "Bekreft grensene og rydd opp i sikkerhetskopiene nå",
    backupRetentionMaxAge: "maksimal alder på en sikkerhetskopi i dager",
    backupRetentionMaxGenerations:
      "maksimalt antall generasjoner av sikkerhetskopier",
    backupRetentionMaxBytes:
      "maksimal samlet størrelse på sikkerhetskopiene i byte",
    backupRetentionLimitsRequired:
      "Oppgi alle tre grensene som heltall. Dager og generasjoner må være positive. Antall byte kan være null.",
    backupRetentionSavedPruneFailed:
      "Oppbevaringspolicyen ble lagret. Oppryddingen mislyktes.",
    adminOverride: "Verdi satt av administrator",
    hostSetting: "Vertsinnstilling",
    builtInDefault: "Innebygd standardverdi",
    returnToHostDefault: "Gjenopprett vertens standardverdi",
    runtimeSettingSummary:
      "Gjeldende verdi: {value} {unit} ({source}) Vertens standardverdi: {fallback} {unit} Tillatt område: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic: "Tillatte verdier for mode: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Angi nøyaktig ett alternativ: --language, --all-languages eller --clear-languages.",
    texEnvironmentOperationFailed: "TeX-miljø: operasjonen mislyktes.",
    applicationUpdateFailed: "Appoppdateringen mislyktes",
    adminCredentialStored: "Administratorens påloggingsinformasjon: lagret.",
    adminCredentialMissing: "Administratorens påloggingsinformasjon: mangler.",
    adminCredentialRemoved: "Administratorens påloggingsinformasjon: fjernet.",
    dpapiStorageFailed: "DPAPI-lagring: operasjonen mislyktes.",
    adminCredentialMustBeARegular:
      "Administratorens påloggingsinformasjon: må være en vanlig fil eid av gjeldende bruker med modus 0600.",
    passwordOrExternal: "password eller external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM eller sha256:...",
    inputIsNotAnAdminApi:
      "Inndataene har ikke forventet type: API-nøkkel for administrasjon.",
    credentialInputExceedsTheSizeLimit:
      "Oppgitt påloggingsinformasjon: grensen er overskredet.",
    externalProviderSubject: "subjekt hos ekstern leverandør",
    passwordLoginName: "påloggingsnavn for passord",
    texEnvironmentReconnectingToAdminApi:
      "TeX-miljø: Kobler til Admin API på nytt…",
    readTheInitialPasswordFromStandard:
      "les det første passordet fra standardinndata, aldri fra argv",
    readTheNewPasswordFromStandard:
      "les det nye passordet fra standardinndata, aldri fra argv",
    choosePasswordWithLoginNameAnd:
      "Velg password med --login-name og --password-stdin eller external med --subject",
    manageTheTexLiveBaseImage:
      "administrer grunnavbildningen for TeX Live og språksamlingene",
    filterTheSharedLanguageCatalogWithout:
      "filtrer den delte språkkatalogen og behold serverens rekkefølge",
    selectEveryLanguageCollectionReturnedBy:
      "velg alle språksamlinger fra det felles API-et",
    selectZeroOptionalLanguageCollections:
      "ikke velg noen valgfrie språksamlinger",
    rebuildAnUnavailableDatedImageLocally:
      "bygg en utilgjengelig datert avbildning på nytt lokalt",
    reasonRecordedInTheAuditLog: "grunn som registreres i revisjonsloggen",
    cannotUseAllLanguagesWhileThe:
      "--all-languages kan ikke brukes når språkkatalogen for TeX Live er utilgjengelig",
    updateTheSelfHostedLatexRenderer:
      "oppdater den egenhostede latex-renderer-applikasjonen fra uforanderlige GitHub Releases",
    configureBothCloudflareAccessServiceToken:
      "Angi begge feltene for Cloudflare Access-tjenestokenet, eller ingen for Standalone",
  }),
  da: () => ({
    nextBackup: "Næste sikkerhedskopi",
    nextBackupVerification: "Næste kontrol af sikkerhedskopi",
    nextSystemCleanup: "Næste systemoprydning",
    notScheduled: "Ikke planlagt",
    workWaiting: "Venter på, at andre opgaver afsluttes",
    userUsage: "Vis konto, identiteter, forbrug og grænser",
    providerEmail: "E-mailadressen kommer fra identitetsudbyderen. Bekræft identiteten separat.",
    sign_in_pending: "Adgangsanmodninger",
    approveRequest: "Godkend",
    declineRequest: "Afvis",
    linkExisting: "Knyt til eksisterende bruger-ID",
    texHistory: "TeX-historik årsag og resultat",
    notifications: "Meddelelser",
    notificationList: "Vis åbne meddelelser",
    notificationGet: "Læs meddelelse",
    notificationSeen: "Markér som læst for alle",
    notificationAll: "Medtag lukkede meddelelser",
    update_failed: "Appopdatering mislykkedes",
    update_withheld: "Automatisk opdatering sat på pause",
    image_failed: "Handlingen på TeX-afbildningen mislykkedes",
    image_withheld: "Skift af TeX-afbildning sat på pause",
    security_fix_missing: "Sikkerhedsrettelse mangler i aktiv afbildning",
    security_check_failed: "Uafklaret sikkerhedskontrol",
    backup_failed: "Sikkerhedskopiering mislykkedes",
    backup_stale: "Sikkerhedskopien mangler eller er for gammel",
    storage_low: "Lagerpladsen er næsten opbrugt",
    worker_unavailable: "Worker er utilgængelig",
    delivery_failed: "Beskeden kunne ikke sendes",
    font_update_available: "Ny version af en skrifttype",
    font_pack_update_available: "Ny version af en skrifttypepakke",
    font_license_changed: "Ændret skrifttypelicens",
    font_security_issue: "Sikkerhedsproblem med skrifttype",
    font_original_damaged: "Original skrifttype mangler eller er beskadiget",
    font_compatibility_changed: "Ændret skrifttypekompatibilitet",
    font_auto_update_failed: "Automatisk opdatering af skrifttype mislykkedes",
    font_auto_repair_failed: "Automatisk reparation af skrifttype mislykkedes",
    font_unavailable: "En skrifttype var utilgængelig i de seneste 24 timer",
    updater_unavailable: "Updater er utilgængelig",
    emergencyStop: "lockdown — Nye anmodninger, visninger og downloads blokeres. Overførsler afbrydes. Igangværende job går tilbage i køen, indtil en administrator ophæver stoppet.",
    policyPreflight: "Forhåndskontrollen aktiverede kun beskeder. Automatiske opdateringer genoptages, når både programmet og Updater er opdateret.",
    policyRollback: "Tilbagerulningen aktiverede kun beskeder. Slå automatiske opdateringer til igen, når du er klar.",
    retentionConfigured: "Konfigureret",
    retentionOneOffEffective: "Gældende for enkeltstående job",
    retentionProjectEffective: "Gældende for projektjob",
    retentionSharedSource: "En fremtidig enkeltstående gengivelse kan forlænge fristen for en eksisterende delt kilde.",
    retentionImpact: "Berørte eksisterende elementer: {count}. Gælder for nye job, der modtages.",
    pinningSetting: "Tillad lagring af konverteringsresultater uden tidsbegrænsning",
    projectOutputMode: "Nye projekter",
    storageYes: "Ja",
    storageNo: "Nej",
    timedOutputs: "Tidsbegrænset",
    finalOnly: "Kun endelig version",
    individualOutputs: "Valgte konverteringer",
    latestSuccess: "Seneste vellykkede konvertering",
    allSuccesses: "Alle vellykkede konverteringer",
    retentionUser: "Bruger-id for grænsen",
    previewRetentionChange: "Se konsekvensen af en ændring af opbevaringstiden",
    previewRetentionReset: "Udelad værdien for at se konsekvensen af en nulstilling",
    configIntegerRequired: "Angiv et ikke-negativt heltal.",
    configPercentageRequired:
      "Angiv en procent over 0 og højst 100, med højst to decimaler, eller off.",
    sourceOwnerKey:
      "ID for gengivelsesnøglen til den bruger, der skal eje kilden",
    renderSourceAfterRegistration: "Sæt et job i kø efter registrering",
    registerAndOptionallyRenderSource:
      "Registrer en mappe eller ZIP-fil og gengiv den efter behov",
    showOrPreviewBackupRetention:
      "Vis eller gennemse opbevaring af lokale sikkerhedskopier",
    confirmBackupRetention:
      "Bekræft grænserne, og ryd op i sikkerhedskopierne nu",
    backupRetentionMaxAge: "maksimal alder på en sikkerhedskopi i dage",
    backupRetentionMaxGenerations:
      "maksimalt antal generationer af sikkerhedskopier",
    backupRetentionMaxBytes:
      "maksimal samlet størrelse på sikkerhedskopierne i byte",
    backupRetentionLimitsRequired:
      "Angiv alle tre grænser som hele tal. Dage og generationer skal være positive. Antallet af byte må være nul.",
    backupRetentionSavedPruneFailed:
      "Opbevaringspolitikken blev gemt. Oprydningen mislykkedes.",
    adminOverride: "Værdi angivet af administratoren",
    hostSetting: "Værtsindstilling",
    builtInDefault: "Indbygget standardværdi",
    returnToHostDefault: "Gendan værtens standardværdi",
    runtimeSettingSummary:
      "Gældende værdi: {value} {unit} ({source}) Værtens standardværdi: {fallback} {unit} Tilladt interval: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic: "Tilladte værdier for mode: notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Angiv præcis én mulighed: --language, --all-languages eller --clear-languages.",
    texEnvironmentOperationFailed: "TeX-miljø: handlingen mislykkedes.",
    applicationUpdateFailed: "Appopdatering mislykkedes",
    adminCredentialStored: "Administratorens legitimationsoplysning: gemt.",
    adminCredentialMissing: "Administratorens legitimationsoplysning: mangler.",
    adminCredentialRemoved: "Administratorens legitimationsoplysning: fjernet.",
    dpapiStorageFailed: "DPAPI-lagring: handlingen mislykkedes.",
    adminCredentialMustBeARegular:
      "Administratorens legitimationsoplysning: skal være en almindelig fil ejet af den aktuelle bruger med tilstanden 0600.",
    passwordOrExternal: "password eller external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM eller sha256:...",
    inputIsNotAnAdminApi:
      "Input har ikke den forventede type: API-nøgle til administration.",
    credentialInputExceedsTheSizeLimit:
      "Indtastede legitimationsoplysninger: grænsen er overskredet.",
    externalProviderSubject: "subjekt hos ekstern udbyder",
    passwordLoginName: "loginnavn til adgangskode",
    texEnvironmentReconnectingToAdminApi:
      "TeX-miljø: Opretter forbindelse til Admin API igen…",
    readTheInitialPasswordFromStandard:
      "læs den første adgangskode fra standardinput, aldrig fra argv",
    readTheNewPasswordFromStandard:
      "læs den nye adgangskode fra standardinput, aldrig fra argv",
    choosePasswordWithLoginNameAnd:
      "Vælg password med --login-name og --password-stdin eller external med --subject",
    manageTheTexLiveBaseImage:
      "administrer TeX Live-grundimaget og sprogsamlingerne",
    filterTheSharedLanguageCatalogWithout:
      "filtrer det fælles sprogkatalog med serverens rækkefølge bevaret",
    selectEveryLanguageCollectionReturnedBy:
      "vælg alle sprogsamlinger fra det fælles API",
    selectZeroOptionalLanguageCollections: "vælg ingen valgfrie sprogsamlinger",
    rebuildAnUnavailableDatedImageLocally:
      "genopbyg et utilgængeligt dateret image lokalt",
    reasonRecordedInTheAuditLog: "årsag, der registreres i revisionsloggen",
    cannotUseAllLanguagesWhileThe:
      "--all-languages kan ikke bruges, når TeX Live-sprogkataloget er utilgængeligt",
    updateTheSelfHostedLatexRenderer:
      "opdater den selvhostede latex-renderer-applikation fra uforanderlige GitHub Releases",
    configureBothCloudflareAccessServiceToken:
      "Angiv begge felter til Cloudflare Access-tjenestokenet, eller ingen for Standalone",
  }),
  fi: () => ({
    nextBackup: "Seuraava varmuuskopiointi",
    nextBackupVerification: "Seuraava varmuuskopion tarkistus",
    nextSystemCleanup: "Seuraava järjestelmän siivous",
    notScheduled: "Ei ajastettu",
    workWaiting: "Odotetaan muiden tehtävien valmistumista",
    userUsage: "Näytä tili, tunnistautumistavat, käyttö ja rajat",
    providerEmail: "Sähköpostiosoite tulee tunnistuspalvelusta. Tarkista henkilöllisyys erikseen.",
    sign_in_pending: "Käyttöoikeuspyynnöt",
    approveRequest: "Hyväksy",
    declineRequest: "Hylkää",
    linkExisting: "Liitä nykyiseen käyttäjätunnukseen",
    texHistory: "TeX-historia syy ja tulos",
    notifications: "Ilmoitukset",
    notificationList: "Näytä avoimet ilmoitukset",
    notificationGet: "Lue ilmoitus",
    notificationSeen: "Merkitse luetuksi kaikille",
    notificationAll: "Sisällytä suljetut ilmoitukset",
    update_failed: "Sovelluksen päivitys epäonnistui",
    update_withheld: "Automaattinen päivitys keskeytetty",
    image_failed: "TeX-levykuvan toiminto epäonnistui",
    image_withheld: "TeX-levykuvan vaihto keskeytetty",
    security_fix_missing: "Aktiivisesta levykuvasta puuttuu tietoturvakorjaus",
    security_check_failed: "Tietoturvatarkistuksen tulos epäselvä",
    backup_failed: "Varmuuskopiointi epäonnistui",
    backup_stale: "Varmuuskopio puuttuu tai on liian vanha",
    storage_low: "Tallennustila lähes täynnä",
    worker_unavailable: "Worker ei ole käytettävissä",
    delivery_failed: "Ilmoituksen lähetys epäonnistui",
    font_update_available: "Fonttipäivitys saatavilla",
    font_pack_update_available: "Fonttipaketin päivitys saatavilla",
    font_license_changed: "Fontin käyttöoikeus muuttui",
    font_security_issue: "Fontin tietoturvaongelma",
    font_original_damaged: "Alkuperäinen fontti puuttuu tai on vioittunut",
    font_compatibility_changed: "Fontin yhteensopivuus muuttui",
    font_auto_update_failed: "Automaattinen fonttipäivitys epäonnistui",
    font_auto_repair_failed: "Automaattinen fontin korjaus epäonnistui",
    font_unavailable: "Fontti ei ollut käytettävissä viimeisen 24 tunnin aikana",
    updater_unavailable: "Updater ei ole käytettävissä",
    emergencyStop: "lockdown — Uudet pyynnöt, katselu ja lataukset estetään. Siirrot keskeytyvät. Käynnissä olevat työt palaavat jonoon, kunnes ylläpitäjä poistaa pysäytyksen.",
    policyPreflight: "Esitarkistus otti käyttöön pelkät ilmoitukset. Automaattiset päivitykset jatkuvat, kun sekä sovellus että Updater on päivitetty onnistuneesti.",
    policyRollback: "Palautus otti käyttöön pelkät ilmoitukset. Ota automaattiset päivitykset uudelleen käyttöön, kun olet valmis.",
    retentionConfigured: "Määritetty",
    retentionOneOffEffective: "Voimassa kertatöille",
    retentionProjectEffective: "Voimassa projektitöille",
    retentionSharedSource: "Tuleva kertarenderöinti voi pidentää olemassa olevan jaetun lähteen säilytysaikaa.",
    retentionImpact: "Muutos koskee {count} olemassa olevaa kohdetta. Asetus koskee uusia töitä.",
    pinningSetting: "Salli muunnostulosten säilytys ilman aikarajaa",
    projectOutputMode: "Uudet projektit",
    storageYes: "Kyllä",
    storageNo: "Ei",
    timedOutputs: "Määräaikainen",
    finalOnly: "Vain lopullinen versio",
    individualOutputs: "Valitut muunnokset",
    latestSuccess: "Uusin onnistunut muunnos",
    allSuccesses: "Kaikki onnistuneet muunnokset",
    retentionUser: "Rajoituksen käyttäjätunnus",
    previewRetentionChange: "Esikatsele säilytysasetuksen muutosta",
    previewRetentionReset: "Jätä arvo pois, jos haluat esikatsella oletusarvon palautusta",
    configIntegerRequired: "Anna ei-negatiivinen kokonaisluku.",
    configPercentageRequired:
      "Anna prosenttiluku, joka on yli 0 ja enintään 100, enintään kahdella desimaalilla, tai off.",
    sourceOwnerKey:
      "Lähteen omistajaksi tulevan käyttäjän renderöintiavaimen tunnus",
    renderSourceAfterRegistration: "Lisää työ jonoon rekisteröinnin jälkeen",
    registerAndOptionallyRenderSource:
      "Rekisteröi kansio tai ZIP-tiedosto ja renderöi tarvittaessa",
    showOrPreviewBackupRetention:
      "Näytä tai esikatsele paikallisten varmuuskopioiden säilytysasetuksia",
    confirmBackupRetention:
      "Vahvista rajat ja poista ylimääräiset varmuuskopiot heti",
    backupRetentionMaxAge: "varmuuskopion enimmäisikä päivinä",
    backupRetentionMaxGenerations: "varmuuskopiosukupolvien enimmäismäärä",
    backupRetentionMaxBytes: "varmuuskopioiden enimmäiskoko yhteensä tavuina",
    backupRetentionLimitsRequired:
      "Anna kaikki kolme rajaa kokonaislukuina. Päivien ja sukupolvien määrän on oltava positiivinen. Tavujen määrä voi olla nolla.",
    backupRetentionSavedPruneFailed:
      "Säilytyskäytäntö tallennettiin. Varmuuskopioiden poistaminen epäonnistui.",
    adminOverride: "Järjestelmänvalvojan asettama arvo",
    hostSetting: "Isännän asetus",
    builtInDefault: "Sisäinen oletusarvo",
    returnToHostDefault: "Palauta isännän oletusarvo",
    runtimeSettingSummary:
      "Käytössä oleva arvo: {value} {unit} ({source}) Isännän oletusarvo: {fallback} {unit} Sallittu väli: {minimum}–{maximum} {unit}",
    modeMustBeNotifyOrAutomatic: "Sallitut arvot (mode): notify, automatic",
    chooseExactlyOneOfLanguageAll:
      "Anna täsmälleen yksi vaihtoehdoista --language, --all-languages ja --clear-languages.",
    texEnvironmentOperationFailed: "TeX-ympäristö: toiminto epäonnistui.",
    applicationUpdateFailed: "Sovelluksen päivitys epäonnistui",
    adminCredentialStored: "Ylläpitäjän tunnistetieto: tallennettu.",
    adminCredentialMissing: "Ylläpitäjän tunnistetieto: puuttuu.",
    adminCredentialRemoved: "Ylläpitäjän tunnistetieto: poistettu.",
    dpapiStorageFailed: "DPAPI-tallennus: toiminto epäonnistui.",
    adminCredentialMustBeARegular:
      "Ylläpitäjän tunnistetieto: vaaditaan nykyisen käyttäjän omistama tavallinen tiedosto, jonka oikeudet ovat 0600.",
    passwordOrExternal: "password tai external",
    latestYyyyMmDdWeeklyYyyy:
      "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM tai sha256:...",
    inputIsNotAnAdminApi:
      "Syöte ei vastaa odotettua tyyppiä: hallinnan API-avain.",
    credentialInputExceedsTheSizeLimit:
      "Syötetyt tunnistetiedot: raja ylittyi.",
    externalProviderSubject: "ulkoisen palveluntarjoajan subjektitunniste",
    passwordLoginName: "salasanakirjautumisen käyttäjätunnus",
    texEnvironmentReconnectingToAdminApi:
      "TeX-ympäristö: Yhdistetään uudelleen Admin APIin…",
    readTheInitialPasswordFromStandard:
      "lue alkusalasana vakiosyötteestä, älä koskaan argv:stä",
    readTheNewPasswordFromStandard:
      "lue uusi salasana vakiosyötteestä, älä koskaan argv:stä",
    choosePasswordWithLoginNameAnd:
      "Valitse password ja anna --login-name sekä --password-stdin tai valitse external ja anna --subject",
    manageTheTexLiveBaseImage:
      "hallitse TeX Liven peruslevykuvaa ja kielikokoelmia",
    filterTheSharedLanguageCatalogWithout:
      "suodata yhteistä kieliluetteloa säilyttäen palvelimen järjestys",
    selectEveryLanguageCollectionReturnedBy:
      "valitse kaikki yhteisen rajapinnan palauttamat kielikokoelmat",
    selectZeroOptionalLanguageCollections:
      "älä valitse yhtään valinnaista kielikokoelmaa",
    rebuildAnUnavailableDatedImageLocally:
      "rakenna puuttuva päivätty levykuva paikallisesti uudelleen",
    reasonRecordedInTheAuditLog: "tarkastuslokiin kirjattava syy",
    cannotUseAllLanguagesWhileThe:
      "Valitsinta --all-languages ei voi käyttää, kun TeX Liven kieliluettelo ei ole saatavilla",
    updateTheSelfHostedLatexRenderer:
      "päivitä itse ylläpidetty latex-renderer-sovellus muuttumattomista GitHub Releases -julkaisuista",
    configureBothCloudflareAccessServiceToken:
      "Täytä Cloudflare Access -palvelutunnuksen molemmat kentät tai jätä molemmat tyhjiksi Standalone-tilassa",
  }),
};
export function adminCliCatalog(language: DisplayLocale): Catalog {
  return select[language]?.() ?? english;
}
const catalog = adminCliCatalog(locale);

export function humanText(
  key: Message,
  values: Readonly<Record<string, string | number>> = {},
): string {
  return catalog[key].replaceAll(
    /\{([a-zA-Z][a-zA-Z0-9]*)\}/g,
    (match, name: string) =>
      Object.hasOwn(values, name) ? String(values[name]) : match,
  );
}

const diagnostics: Readonly<Record<string, Message>> = {
  "mode must be notify or automatic": "modeMustBeNotifyOrAutomatic",
  "Choose exactly one of --language, --all-languages, or --clear-languages":
    "chooseExactlyOneOfLanguageAll",
  "TeX environment operation failed": "texEnvironmentOperationFailed",
  "Application update failed": "applicationUpdateFailed",
  "Admin credential missing": "adminCredentialMissing",
  "DPAPI storage failed": "dpapiStorageFailed",
  "Admin credential must be a regular file owned by the current user with mode 0600":
    "adminCredentialMustBeARegular",
  "password or external": "passwordOrExternal",
  "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM, or sha256:...":
    "latestYyyyMmDdWeeklyYyyy",
  "Input is not an admin API key": "inputIsNotAnAdminApi",
  "Credential input exceeds the size limit":
    "credentialInputExceedsTheSizeLimit",
  "Choose password with --login-name and --password-stdin, or external with --subject":
    "choosePasswordWithLoginNameAnd",
  "reason recorded in the audit log": "reasonRecordedInTheAuditLog",
  "Cannot use --all-languages while the TeX Live language catalog is unavailable":
    "cannotUseAllLanguagesWhileThe",
  "Configure both Cloudflare Access service-token fields, or neither for Standalone":
    "configureBothCloudflareAccessServiceToken",
};

export function humanDiagnostic(message: string): string {
  const key = Object.hasOwn(diagnostics, message)
    ? diagnostics[message]
    : undefined;
  return key === undefined ? message : humanText(key);
}

const notificationLabels = {
    update_failed: humanText("update_failed"),
    update_withheld: humanText("update_withheld"),
    image_failed: humanText("image_failed"),
    image_withheld: humanText("image_withheld"),
    security_fix_missing: humanText("security_fix_missing"),
    security_check_failed: humanText("security_check_failed"),
    backup_failed: humanText("backup_failed"),
    backup_stale: humanText("backup_stale"),
    storage_low: humanText("storage_low"),
    worker_unavailable: humanText("worker_unavailable"),
    sign_in_pending: humanText("sign_in_pending"),
    delivery_failed: humanText("delivery_failed"),
    font_update_available: humanText("font_update_available"),
    font_pack_update_available: humanText("font_pack_update_available"),
    font_license_changed: humanText("font_license_changed"),
    font_security_issue: humanText("font_security_issue"),
    font_original_damaged: humanText("font_original_damaged"),
    font_compatibility_changed: humanText("font_compatibility_changed"),
    font_auto_update_failed: humanText("font_auto_update_failed"),
    font_auto_repair_failed: humanText("font_auto_repair_failed"),
    font_unavailable: humanText("font_unavailable"),
    updater_unavailable: humanText("updater_unavailable"),
  };
export function notificationLabel(cause:unknown){
return typeof cause==="string"&&Object.hasOwn(notificationLabels,cause)?notificationLabels[cause as keyof typeof notificationLabels]:undefined;
}
