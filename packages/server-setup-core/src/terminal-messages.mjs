// Construct only the selected catalog, including in single-file client bundles.
const catalogs = {
  en: () => ({
    pickKeys: "Use {keys} and Enter, or type a number",
    pickDownload: "Choose a document to download",
    pickTarget: "Choose a target",
    deleteTarget: "Delete {target}? This cannot be undone.",
    cannotUndo: "This cannot be undone.",
    signInSource: "Sign-in provider",
    signInSourceId: "ID at provider",
    email: "Email",
    publicAddress: "Public address",
    plannedAction: "Action",
    empty: "None",
    manual: "Enter an ID",
    next: "More",
    keyInUse: "In use. Cannot remove.",
    planHelp:
      "In a terminal, omit {option} to review the plan and type y to apply.",
    retentionQuestion: "Apply these retention settings?",
    approvalHelp:
      "In a terminal, omit --approval to review and type y to apply.",
    archiveHelp:
      "In a terminal, omit --approval and type the exact archive name to restore.",
    pickHelp:
      "In a terminal, omit the ID to select with the up and down arrows and Enter. Esc cancels.",
    deniedList: "No permission to list. Enter an ID.",
    untitled: "Untitled",
    hostnameUnproven:
      "Hostname changes and returns are unavailable. The active sign-in methods have not been verified together.",
    hostnameInput:
      "Enter the new HTTPS origin including any nondefault port. Input is hidden.",
    hostnamePlan:
      "Switch from {current} to {target}. Check DNS, the certificate and any OIDC callbacks for both names.",
    hostnamePrevious: "Saved origin {origin} will be replaced or removed.",
    hostnameOwner:
      "By {time}, open {origin} from the intended network. Sign in as the same owner with each method in separate private sessions. Then open the GET address.",
    hostnameType: "To approve, type {word}",
    returnSafety:
      "Use a private, unrecorded root terminal. For OIDC, disable edge logging of bodies, queries, headers and responses first.",
    returnChoice:
      "Type {policy} for the previous sign-in policy or {retained} for the confirmed previous OIDC secret. Input is hidden. Ctrl+C cancels before approval.",
    returnOwner:
      "Enter the ID of an active owner registered with the destination OIDC provider.",
    returnPairing:
      "In a private window, open /login/recovery/ on the trusted public site. Verify the HTTPS host and port before entering the one-time code. Check the provider address before signing in.",
    returnApprove:
      "{choice} will use {mode} for sign-in. To approve, type exactly {word}",
    returnCancelled: "Cancelled or timed out. Start a new review to retry.",
    returnDone:
      "Return complete. Test a fresh owner sign-in in a private window.",
    oidcHelp:
      "Use status to check OIDC secrets. In a terminal, start confirm before signing in again as owner. Use discard to delete the previous local copy.",
    oidcSignIn:
      "Sign in now as {owner} with OIDC in a private window. Press Enter within five minutes.",
    oidcApprove: "Confirm this sign-in for the current OIDC secret?",
    oidcDiscard: "Delete the previous local copy only?",
    oidcLeak:
      "If a secret leaks, revoke it at the provider immediately. Discard the retained copy locally.",
    oidcConfirmed: "Current OIDC secret confirmed.",
    oidcUnconfirmed: "Current OIDC secret unconfirmed.",
    oidcRetained: "Previous secret retained since {since}.",
    oidcEmpty: "No previous secret retained.",
    listOneOffSources: "List one-off Sources, newest first.",
    sourceFileName: "Search by file name or path.",
    sourceProject: "Search by project name or ID.",
    sourceDate: "Filter by creation date in UTC.",
    jobDownload: "Download the results of a job.",
    showOutputRetention: "Show how long project results are kept.",
    outputHours: "Set the lifetime of results in hours.",
    immediateCleanup:
      "With latest, delete the previous result when a later job succeeds.",
    jobBundle: "Save the original input and results in one ZIP file.",
    planRetention: "Preview shorter deadlines for existing outputs or sources.",
    applyRetention: "Shorten only the deadlines you reviewed.",
    reviewedPlanHash:
      "Use planHash from the preview to apply the reviewed changes.",
    usage: "Usage",
    commands: "Commands",
    options: "Options",
    global: "Global options",
    arguments: "Arguments",
    example: "Example",
    help: "Show help",
    version: "Show version",
    required: "required",
    default: "default",
    choices: "choices",
    confirm: "Confirm",
    beforeRetry: "Check the status before retrying.",
    secret: "Secret",
    logout: "The server key remains valid. To revoke it, run {command}.",
    stdin: "Redirect standard input and close the stream.",
    target: "Choose a new file path.",
    network: "Connection failed or interrupted.",
    rate: "Too many requests. Wait and try again.",
    reuse: "Reuse the same key for the same request.",
    retention:
      "Preview with all three limits. Omit all to view the current policy.",
    setLimits:
      "Give all three limits before {command}. Confirm with {token} if required.",
    ownerLimit: "Only an owner can relax a limit.",
    samePreview: "Repeat the exact preview options.",
    permission:
      "Use sudo on the server. Secret files must be private regular files owned by root or the caller.",
    zero: "0 keeps only protected backups.",
    terminal: "Interactive terminal required. Use {option} to inspect setup.",
    get: "Use a dotted name or environment variable.",
    review:
      "Review changes, affected services, warnings and approval ID without applying.",
    optional: "optional",
    exit: "Exit",
    back: "Back",
    invalidList: "Unclosed quote or trailing backslash.",
    hyphen: "List values cannot start with a hyphen.",
    url: "Use a URL without a username or password.",
    https: "Use HTTPS. HTTP is allowed only on loopback.",
    path: "Use a separate output directory with a stable path.",
    missing: "Supply the required argument {option}.",
    checkHelp: "Invalid arguments. Run {command} to check the syntax.",
    one: "Specify exactly one of these options: {options}.",
    atLeast: "Specify at least one of these options: {options}.",
    requires: "Use {option} only with {required}.",
    choicesFor: "Choose one of the following values for {option}: {values}.",
    fieldUpdate:
      "Change at least one field. You cannot use {set} and {clear} together.",
    usersCreate:
      "For password sign-in, supply {login} and {password}. For external sign-in, supply {subject}.",
    issueKey:
      "Omit {expires} for a key that never expires. The key appears only once on stdout.",
    png: "PNG defaults to 150 DPI. To change the size, set just one of {options}.",
    pngSize:
      "Set at most one PNG size option ({options}) to a positive integer within its range.",
    pngTarget: "To set the PNG size, specify {option}.",
    engine: "The default engine is LuaLaTeX.",
    keyUnreadable:
      "The saved admin key could not be read. Save it again with {command}.",
    keyPowerShell:
      "Windows PowerShell could not save or read the admin key. Check that {program} runs on this computer, or set the key in {variable}.",
    noCredential: "No admin key is available. Save one with {command}.",
    origin:
      "The Admin API origin is not trusted. Check the URL and the allowed origins in {variable}.",
    logoutFailed:
      "Could not remove the saved admin key. Check file permissions and retry {command}.",
    operationFailed: "The operation failed. Check its status with {command}.",
    unconfirmed: "The result is unknown. Run {command} before retrying.",
    invalidId: "Provide a valid {field}.",
    artifact: "Use the relative file path shown by {command}.",
    emptyDownload:
      "The download was empty. Check that the file is still available.",
    apiDenied:
      "Access denied. Check the admin key, role, scopes and Cloudflare Access settings.",
    apiInvalid:
      "The server returned an invalid {field}. Check the server address and operation status.",
    run: "Run {command}.",
    retryStatus: "Check the error code and current status before retrying.",
    checkJob: "Run {command} (last observed status: {status}).",
    replay:
      "Submission could not be confirmed. Repeat {command} with the original inputs and options within 24 hours of submission.",
    retryLookup:
      "If status is unavailable, repeat {command} with the original options within 24 hours of submission.",
    draftRetry:
      "The result is unknown. Repeat the same draft command with {option} {key} within 24 hours.",
    accepted: "Job {id} was accepted. Check its status before resubmitting.",
    interrupted:
      "The local operation stopped. Check the job status before resubmitting.",
    auditKey: "Use an active admin key to check recent entries with {command}.",
    replaceKey:
      "Verify the new key with {verify}, revoke it with {revoke}, then issue another with {create}.",
    rejected:
      "The Admin API rejected the request. Check the error code and status before retrying.",
    env: "The key in {variable} is still in use.",
    timeout: "The operation timed out.",
    jobRunning:
      "The server job was not canceled. Check it with {status} or cancel it with {cancel}.",
    manage: "Manage this installation with {manager}.",
    missingFile: "Add the missing file {path} to the project.",
    fileLimit: "Reduce the size of {path} to {limit} or less.",
    projectLimit:
      "Reduce the total size of the project files to {limit} bytes or less.",
    regular: "Use a regular file at {path} instead of a symbolic link.",
    texRequired: "Add at least one .tex file to the project.",
    input: "Provide a project directory or a nonempty ZIP file.",
    pdfPath: "Choose an output file ending in .pdf.",
    badPdf: "No valid PDF was returned. Check the render log.",
    previewRange: "For {option}, choose a page in the PDF.",
    verify: "File size or SHA256 verification failed. Download the file again.",
    unsafePaths:
      "The server returned unsafe or duplicate paths. Check the output files.",
    downloadLimit:
      "Check the file list. Each download is limited to 1 GiB and 10,000 entries.",
    previewCount: "Request at most 100 preview pages.",
    noPreview:
      "The requested preview is unavailable. Check which pages and sizes were generated.",
    noSvg:
      "This connection cannot retry SVG generation alone. Retry the whole job.",
    pngPages: "For PNG sizing, specify {pages} and omit {pdf}.",
    markFinal: "Keep this revision’s job outputs without expiry.",
    unmarkFinal:
      "Restore the original expiry date, which may already have passed.",
    selection: "Use the selection revision returned by {command}.",
    confirmUrl: "Confirm the destination URL before copying the key.",
    licenseName: "Enter the license name.",
    licenseFile: "Provide a UTF-8 license file of at most 64 KiB.",
    cursor: "Use {field} from the previous page.",
    connect: "Open a terminal or run {command} for connection options.",
    localMcp: "Run {command} to start MCP locally over stdio.",
    retrySvg: "Retry SVG generation only.",
    trustUrl:
      "The destination is not trusted. Check the URL before sending credentials.",
    noReply:
      "The server did not confirm the job. Check its status before resubmitting.",
    json: "Write JSON results to stdout and JSONL diagnostics to stderr.",
    format: "Choose text for tables or json for the same output as {option}.",
    clearEmail: "Remove the current email address.",
    entrypoint:
      "Specify the relative path to the main TeX file, for example {file}.",
    saveAdmin: "Save the admin key from standard input.",
    removeAdmin: "Remove the admin key from this device.",
    disableAccount: "Disable the account.",
    enableAccount: "Reactivate the account.",
    listUsers: "List or search users.",
    scopedKey: "Issue an API key with the specified scopes.",
    jobs: "List and filter jobs.",
    jobDetails: "Show the job and its available files.",
    inputDownload: "Download the input ZIP or select one file with --file.",
    includeInput: "Include the input ZIP with the results.",
    inputGrant:
      "Input downloads require a separate grant and a reason with --reason.",
    download: "Download one output file or the whole archive.",
    maintenance: "Check whether maintenance mode is active.",
    worker: "Show worker and rendering status.",
    auditList: "List and filter audit entries by page.",
    settings: "Show current settings, their sources and restrictions.",
    texClear: "Clear the TeX country setting.",
    texPolicy: "Set the update schedule and security update policy.",
    texHistory: "Show the reasons and results of the last 50 TeX operations.",
    packages: "List or search installed TeX packages.",
    fonts: "List or search available fonts.",
    language: "Specify one or more collection IDs from {command}.",
    token: "Use the token returned by the {command} preview.",
    providerEmail: "Enter the email address reported by the identity provider.",
    positive: "Set {option} to a positive integer.",
    outputStatus:
      "Use {option} to see the configured and effective modes, enforced limits and last check in {field}.",
    admission:
      "{field} shows the latest start conditions, measurements, limits and wait time. {fresh} is false while the worker is stopped or rendering.",
    shortage:
      "{field} shows whether the automatic limit on new jobs is configured and active.",
    health:
      "{field} reports separately on services, Docker, job intake and render starts. Check {metrics} for metrics availability.",
    waiting:
      "{field} lists pending tasks, why they are waiting and when the longest wait ends.",
    states:
      "{idle} is a normal stop. {waiting} lasts until resources recover, and {unknown} means there is no current evidence.",
    autoUpdate:
      "Use {on} with {latest} for daily updates or {off} for manual updates.",
    date: "Specify {option} in ISO 8601 format.",
    userId: "Specify the user ID.",
    apiKeyId: "Specify the render API key ID.",
    dpi: "Set the resolution of {artifact} in DPI.",
    width: "Set the width of {artifact} in pixels.",
    height: "Set the height of {artifact} in pixels.",
    longEdge: "Set the longer side of {artifact} in pixels.",
    texRefresh:
      "Check for signed security advisories and scheduled TeX updates.",
    schema: "Show each setting’s type, range, default and scope.",
    applySettings: "Apply the reviewed settings.",
    serverStatus:
      "Inspect pending work, services, missing credentials, warnings and output mode without starting services.",
    recover: "Finish or undo an interrupted setup change.",
    ingressPolicy:
      "Set the policy for automatic HTTPS updates. This command leaves Nginx unchanged.",
    ingressManaged: "Setup manages HTTPS. Updates are enabled.",
    ingressDisabled: "Automatic HTTPS updates are disabled.",
    ingressConfirm: "Confirm once with adopt to let setup manage HTTPS.",
    ingressUnmanaged: "HTTPS is ineligible or ownership could not be verified.",
    backupPolicy: "Review and confirm the initial backup deletion policy.",
    prepareOwner:
      "Prepare an existing owner for a new sign-in method. Without {approval}, only a preview is shown.",
    setOption: "Change one setting. Repeat for other settings.",
    resetOption: "Restore one default. Repeat for other settings.",
    patch: "Read setting changes from a JSON object.",
    secretInput: "Supply all secrets in one private JSON document.",
    approvalKey:
      "For initial setup, supply {file} or include {field} in the private JSON document.",
    nonRoot: "Use {option} to specify an existing account other than root.",
    initial: "Use {option} only during initial setup.",
    privateLogin: "Read the owner’s sign-in credential from a private file.",
    tls: "Provide the HTTPS certificate and key for initial setup or ingress changes.",
    serverFormat:
      "The default json format prints one JSON object. Choose text for readable tables.",
    approval:
      "To apply the change, pass the preview’s approval ID with {option}.",
    reason: "Give {option} on one line using 1–500 characters.",
    reasonScope: "Use {option} only for existing or ingress changes.",
    secretOnly: "Use {option} to replace only the OIDC client secret.",
    moreHelp: "Add {option} to a command to see its options and an example.",
    limitBytes: "Set a total byte limit for all backups.",
    randomKey:
      "Set {field} to 32 random bytes encoded in lowercase hexadecimal.",
    unknownSetting: "Unknown setting. Find the name with {list} or {schema}.",
    invalidType:
      "The value for {name} has the wrong type. Check the type with {command}.",
    scope:
      "Check {option}. Use existing on an installed host and initial for first setup.",
    secretSize: "Limit the private JSON document to 600 KiB.",
    secretFields: "Remove unsupported fields from the private JSON document.",
    setupFirst: "Complete initial setup with {command} first.",
    resumeSetup:
      "Setup was interrupted. Run {command} again with the original inputs.",
    recovery: "Setup was interrupted. Check {status} before running {recover}.",
    image:
      "For first setup, use {setting} or a prepared local image’s SHA256 ID.",
    inventory:
      "This release cannot list effective settings. Update the server first.",
    outputModes: "Choose one of these modes for {setting}: {modes}.",
    autoStorage:
      "Automatic mode tries a managed ext4 volume first, then project quotas on ext4 or XFS.",
    storage:
      "Select {modes} explicitly. Shared limits may offer only partial protection or monitoring.",
    changeMode:
      "Review the mode with {preview} and apply it with {apply}. Check the effective mode and protection with {status}.",
    install: "Install the required packages ({packages}).",
    rootCommands:
      "As root, stop the worker with {stop}, restart storage with {restart}, then restore the worker with {start}.",
    scopeDefault:
      "The default is existing on installed hosts and initial on new hosts.",
    login: "Specify the login name for password authentication.",
    lan: "Provide the LAN invitation for initial setup or ingress changes.",
    candidate: "Install this release candidate during initial setup.",
    backupDays: "Set how many days to keep backups.",
    backupCount: "Set the maximum number of backups to keep.",
    ownerId:
      "Provide an active owner’s ID and credentials for the selected sign-in method.",
    method: "Choose the sign-in method to prepare.",
    pipeSecrets: "Pipe the private JSON document into {option}.",
    resumeRelease:
      "Resume setup with the original release and deployment account.",
    resumeImage: "Resume with the originally prepared runtime image.",
    migration:
      "Keep the current deployment type. Switching between Cloudflare and Standalone is unsupported.",
    retentionSet:
      "Retention is already configured. Change it in Admin Web or with {command}.",
    runtime:
      "Preparing and checking the first TeX runtime. This may take several minutes.",
    space: "Setup needs at least 5 GiB free on {path}. Free space and retry.",
    untrusted:
      "The path {path} is not trusted. Check ownership and permissions.",
    state:
      "Setup found existing or incomplete installation data. Check recovery status with {command}.",
    staged: "Resume setup with the staged release {version}.",
    rc: "The installed release candidate requires {option}.",
    package: "Install the matching {package} package before continuing.",
    platform: "Run server setup on a system with {requirements}.",
    sudo: "On Debian or Ubuntu, run {command} with sudo from the system installation.",
    releaseFailed:
      "The release download failed. Check the HTTPS connection and retry.",
    mismatch:
      "The installed version of {component} could not be verified. Check the installation before retrying.",
    wizard: "Open the setup wizard in {scope} mode.",
    interface: "Choose 1 for the terminal or 2 for the browser.",
    confirmSetup: "Type {word} to apply.",
    interfaceHelp:
      "Use {web} for browser setup or {cui} for terminal setup. Use {plan} to preview without making changes.",
    agentConnect:
      "Check the service with {status} or register it with {connect}. Add {rotate} to replace the key.",
    agentStop:
      "Use {stop} to stop and disable the service or {retire} to revoke the key first. Use {skip} to skip setup.",
    skipped: "Connection setup was skipped. You can enable it later.",
    delivery:
      "Supply notification settings with {stdin}. Use {test} to send a test or {disable} to disable delivery.",
    leak: "If the signing key leaked, an owner must revoke it immediately in system administration. This invalidates its open tickets.",
    ingress:
      "Use {option} to change HTTPS and network access on an existing Standalone installation.",
    ack: "List recovery points with {status}. Run {command} only after checking the version, sign-in and a render.",
    ackEffect: "Confirmation allows automatic deletion and further updates.",
    restore: "After an interrupted restore, run {command}.",
    relay:
      "Check the HTTPS relay with {status}, enable it with {enable} or disable it with {disable}.",
    account: "Choose an existing deployment account other than root.",
    prepare:
      "Setup will prepare signed release {version}, system packages, Node.js paths, service accounts and rootless Docker.",
    advisory:
      "The running TeX image is affected. Review the security advisories for {ids}.",
    operation: "The operation ID is {id}.",
    operationState: "Operation {id} has status {status}.",
    receipt:
      "The server may have issued a key, but delivery was not confirmed. Check before issuing another key.",
    matchCreated:
      "Match the key name, service account and creation time in the audit log.",
    matchRotated:
      "Find the original key ID in the audit field {field}. The entry’s target ID identifies the replacement key.",
    addMissing: "Some files are missing. Supply them with {option}.",
    backupFirst: "Create the first backup.",
    backupConfirm:
      "Pass the preview token with {option} to confirm the retention policy.",
    previewInvalid:
      "The server returned an invalid retention preview. Check the server address and run {command} again.",
    pressure:
      "For {fields}, set a percentage above 0 and up to 100, or off. New jobs wait while full avg10 reaches or exceeds the limit.",
    shortageMinutes:
      "Set {field} to 5–1440 minutes, or 0 to disable it. New jobs are rejected if resource shortages prevent all jobs from starting for that long.",
  }),
  ja: () => ({
    pickKeys: "{keys}で選んでEnter、または番号を入力",
    pickDownload: "ダウンロードする文書を選んでください",
    pickTarget: "対象を選んでください",
    deleteTarget: "{target}を削除しますか？ 元に戻せません。",
    cannotUndo: "元に戻せません。",
    signInSource: "ログイン元",
    signInSourceId: "ログイン元のID",
    email: "メール",
    publicAddress: "公開アドレス",
    plannedAction: "行うこと",
    empty: "なし",
    manual: "IDを入力",
    next: "続きを見る",
    keyInUse: "使用中のため削除できません。",
    planHelp: "端末では {option} を省くと計画が表示され、y で適用できます。",
    retentionQuestion: "この保存設定を適用しますか？",
    approvalHelp:
      "端末で --approval を省くと、内容を確認して y で適用できます。",
    archiveHelp:
      "端末で --approval を省くと、バックアップ名を正確に入力して復元できます。",
    pickHelp:
      "端末では ID を省き、上下キー と Enter で選べます。Esc で戻ります。",
    deniedList: "一覧を読む権限がありません。ID を入力してください。",
    untitled: "無題",
    hostnameUnproven:
      "現在のログイン方法の構成では動作が未確認のため、ホスト名の変更と復帰はできません。",
    hostnameInput:
      "新しい HTTPS オリジンを入力してください。標準以外のポートも含めます。入力は表示されません。",
    hostnamePlan:
      "{current} から {target} に切り替えます。両方の DNS、証明書、該当する OIDC コールバックを確認してください。",
    hostnamePrevious: "保存済みの {origin} は置換または削除されます。",
    hostnameOwner:
      "{time} までに対象ネットワークから {origin} を開き、同じ所有者が方式ごとに別のプライベートセッションでログインし、GET のアドレスを開いてください。",
    hostnameType: "承認するには {word} と入力してください。",
    returnSafety:
      "root 専用の非公開の端末を使い、端末の記録を止めてください。OIDC では事前にエッジでの本文、クエリ、ヘッダー、応答の記録も止めてください。",
    returnChoice:
      "以前のログイン設定に戻すには {policy}、確認済みの以前の OIDC シークレットに戻すには {retained} を入力します。入力は表示されません。承認前は Ctrl+C で中止できます。",
    returnOwner:
      "復帰先の OIDC プロバイダーに登録済みの有効な所有者の ID を入力してください。",
    returnPairing:
      "プライベートウィンドウで信頼できる公開サイトの /login/recovery/ を開きます。HTTPS のホストとポートを照合してから使い捨てコードを入力し、ログイン前にプロバイダーのアドレスを確認してください。",
    returnApprove:
      "{choice} の復帰後のログイン方法は {mode} です。承認する場合は次のとおり入力してください。 {word}",
    returnCancelled:
      "中止または時間切れです。再試行するには最初から確認してください。",
    returnDone:
      "復帰しました。プライベートウィンドウで所有者として新たにログインできるか確認してください。",
    oidcHelp:
      "status で OIDC の状態を確認します。端末で confirm を実行し、所有者が新たにログインした後に承認します。discard は以前のシークレットのローカルコピーを削除します。",
    oidcSignIn:
      "プライベートウィンドウで {owner} として OIDC にログインし、5 分以内に Enter を押してください。",
    oidcApprove:
      "今回のログインで現在の OIDC シークレットを確認済みにしますか？",
    oidcDiscard: "以前のローカルコピーだけを削除しますか？",
    oidcLeak:
      "漏えいしたシークレットは直ちにプロバイダーで失効させ、ローカルに保管したコピーを削除してください。",
    oidcConfirmed: "現在の OIDC シークレットは確認済みです。",
    oidcUnconfirmed: "現在の OIDC シークレットは未確認です。",
    oidcRetained: "以前のシークレットの保管開始日時は {since} です。",
    oidcEmpty: "以前のシークレットは保管されていません。",
    listOneOffSources: "単発変換の入力を新しい順に表示します。",
    sourceFileName: "ファイル名またはパスで検索します。",
    sourceProject: "プロジェクト名またはIDで検索します。",
    sourceDate: "UTCの作成日で絞り込みます。",
    jobDownload: "ジョブの結果をダウンロードします。",
    showOutputRetention: "プロジェクトの結果の保存期間を表示します。",
    outputHours: "結果の保存期間を時間単位で設定します。",
    immediateCleanup:
      "latest で後から受け付けたジョブが成功したら、直前の結果を削除します。",
    jobBundle: "元の入力と結果を1つのZIPファイルに保存します。",
    planRetention: "既存の結果や入力の保存期限を短縮する前に影響を確認します。",
    applyRetention: "確認した保存期限だけを短縮します。",
    reviewedPlanHash:
      "確認した変更を適用するには、プレビューの planHash を指定します。",
    usage: "使い方",
    commands: "コマンド",
    options: "オプション",
    global: "共通オプション",
    arguments: "引数",
    example: "実行例",
    help: "ヘルプを表示",
    version: "バージョンを表示",
    required: "必須",
    default: "既定値",
    choices: "選択肢",
    confirm: "確認",
    beforeRetry: "再試行の前に状態を確認してください。",
    secret: "秘密情報",
    logout:
      "サーバーのキーは有効なままです。失効には {command} を実行してください。",
    stdin: "標準入力をリダイレクトし、ストリームを閉じてください。",
    target: "新しいファイルのパスを指定してください。",
    network: "接続に失敗したか、切断されました。",
    rate: "リクエストが多すぎます。しばらく待って再試行してください。",
    reuse: "同じリクエストには同じキーを使用します。",
    retention:
      "3つの上限をすべて指定してプレビューします。省略すると現在の設定を表示します。",
    setLimits:
      "{command} の前に3つの上限を指定し、確認が必要なら {token} を使います。",
    ownerLimit: "上限を緩和できるのは所有者だけです。",
    samePreview: "プレビューと同じオプションを指定してください。",
    permission:
      "サーバーで sudo を使用してください。秘密情報は root または実行者が所有する非公開の通常ファイルに保存してください。",
    zero: "0 では保護されたバックアップだけを残します。",
    terminal:
      "設定には対話式の端末が必要です。設定内容を確認するだけなら {option} を指定してください。",
    get: "ドット区切りの名前か環境変数名で取得します。",
    review:
      "適用せずに変更内容、影響を受けるサービス、警告、承認IDを確認します。",
    optional: "任意",
    exit: "終了",
    back: "戻る",
    invalidList: "引用符の閉じ忘れか、末尾にバックスラッシュがあります。",
    hyphen: "リストの値の先頭にハイフンは使えません。",
    url: "ユーザー名やパスワードを含まない URL を指定してください。",
    https: "HTTPS を使用してください。HTTP はループバックでのみ使用できます。",
    path: "パスが変わらない別の出力フォルダーを指定してください。",
    missing:
      "必須の引数 {option} がありません。指定してからもう一度実行してください。",
    checkHelp: "引数に誤りがあります。{command} で書き方を確認してください。",
    one: "{options} の中から1つだけ指定してください。",
    atLeast: "{options} のうち少なくとも1つを指定してください。",
    requires: "{option} を使うときは {required} も指定してください。",
    choicesFor: "{option} には {values} のいずれかを指定してください。",
    fieldUpdate:
      "少なくとも1項目を変更してください。{set} と {clear} は同時に使えません。",
    usersCreate:
      "パスワードでログインする場合は {login} と {password} を指定してください。外部認証の場合は {subject} が必要です。",
    issueKey:
      "有効期限を設けない場合は {expires} を省略してください。キーは標準出力に一度だけ表示されます。",
    png: "PNG の既定の解像度は 150 DPI です。サイズを変えるには {options} のうち1つだけを指定してください。",
    pngSize:
      "PNG のサイズ指定は {options} のうち1つまでです。範囲内の正の整数を指定してください。",
    pngTarget: "PNG のサイズを指定するには {option} が必要です。",
    engine: "既定のエンジンは LuaLaTeX です。",
    keyUnreadable:
      "保存した管理用キーを読み込めませんでした。{command} でキーを保存し直してください。",
    keyPowerShell:
      "Windows PowerShell で管理用キーを保存または読み込みできませんでした。このPCで {program} が動くか確認するか、{variable} にキーを設定してください。",
    noCredential:
      "管理用のキーがありません。{command} でキーを保存してください。",
    origin:
      "管理 API の接続先が信頼されていません。URL と {variable} で許可した接続先を確認してください。",
    logoutFailed:
      "保存した管理用キーを削除できませんでした。ファイルの権限を確認して {command} を再実行してください。",
    operationFailed: "操作に失敗しました。{command} で状態を確認してください。",
    unconfirmed:
      "操作の結果を確認できませんでした。再試行する前に {command} を実行してください。",
    invalidId: "有効な {field} を指定してください。",
    artifact: "{command} に表示されるファイルの相対パスを指定してください。",
    emptyDownload:
      "ダウンロードしたファイルが空です。ファイルがまだ取得できるか確認してください。",
    apiDenied:
      "アクセスが拒否されました。管理用キー、ロール、スコープ、Cloudflare Access の設定を確認してください。",
    apiInvalid:
      "サーバーが返した {field} が無効です。接続先と操作の状態を確認してください。",
    run: "{command} を実行してください。",
    retryStatus: "再試行する前にエラーコードと現在の状態を確認してください。",
    checkJob:
      "{command} でジョブの状態を確認してください。最後に確認した状態は {status} です。",
    replay:
      "送信したリクエストが受理されたか確認できません。送信から24時間以内に、同じ入力とオプションで {command} を再実行してください。",
    retryLookup:
      "状態を取得できない場合は、送信から24時間以内に同じオプションで {command} を再実行してください。",
    draftRetry:
      "結果を確認できません。24時間以内に {option} {key} を付けて同じ下書きコマンドを再実行してください。",
    accepted:
      "ジョブ {id} は受け付けられました。再送信の前に状態を確認してください。",
    interrupted:
      "端末での処理が中断されました。再送信の前にジョブの状態を確認してください。",
    auditKey:
      "有効な管理用キーを使い、{command} で最近の記録を確認してください。",
    replaceKey:
      "{verify} で新しいキーを確認し、{revoke} で失効させてから {create} で再発行してください。",
    rejected:
      "管理 API がリクエストを拒否しました。再試行の前にエラーコードと状態を確認してください。",
    env: "引き続き {variable} に設定されたキーを使用します。",
    timeout: "処理がタイムアウトしました。",
    jobRunning:
      "サーバー上のジョブはキャンセルされていません。{status} で状態を確認するか、{cancel} でキャンセルしてください。",
    manage: "このインストールの管理には {manager} を使ってください。",
    missingFile:
      "プロジェクトに {path} がありません。ファイルを追加してください。",
    fileLimit: "{path} のサイズを {limit} 以下にしてください。",
    projectLimit:
      "プロジェクト内のファイルの合計を {limit} バイト以下にしてください。",
    regular:
      "{path} にはシンボリックリンクを使わず、通常のファイルを置いてください。",
    texRequired: "プロジェクトに .tex ファイルを1つ以上追加してください。",
    input:
      "プロジェクトのディレクトリか、空でない ZIP ファイルを指定してください。",
    pdfPath: "出力ファイル名の末尾を .pdf にしてください。",
    badPdf: "有効な PDF を取得できませんでした。変換ログを確認してください。",
    previewRange: "{option} には PDF に含まれるページ番号を指定してください。",
    verify:
      "ファイルのサイズまたは SHA256 が一致しません。もう一度ダウンロードしてください。",
    unsafePaths:
      "サーバーが危険なパスまたは重複するパスを返しました。出力ファイルを確認してください。",
    downloadLimit:
      "ファイル一覧を確認してください。1回にダウンロードできるのは合計1 GiB、10,000件までです。",
    previewCount: "プレビューのページ数を100ページ以内にしてください。",
    noPreview:
      "指定したプレビューは取得できません。生成済みのページとサイズを確認してください。",
    noSvg:
      "この接続では SVG だけを再生成できません。ジョブ全体を再試行してください。",
    pngPages:
      "PNG のサイズを指定するには {pages} を使い、{pdf} を外してください。",
    markFinal: "このリビジョンのジョブの出力を無期限で保存します。",
    unmarkFinal:
      "元の保存期限に戻します。すでに期限を過ぎている場合があります。",
    selection: "{command} が返す選択リビジョンを指定してください。",
    confirmUrl: "キーをコピーする前に転送先の URL を確認してください。",
    licenseName: "ライセンス名を指定してください。",
    licenseFile: "64 KiB 以下の UTF-8 のライセンスファイルを指定してください。",
    cursor: "前のページの {field} を指定してください。",
    connect: "端末を開くか、{command} で接続方法を確認してください。",
    localMcp:
      "標準入出力を使って MCP をローカルで起動するには、{command} を実行してください。",
    retrySvg: "SVG の生成だけを再試行します。",
    trustUrl:
      "接続先が信頼されていません。認証情報を送る前に URL を確認してください。",
    noReply:
      "サーバーから受付の確認が届いていません。再送信する前にジョブの状態を確認してください。",
    json: "結果を JSON で標準出力に、診断情報を JSONL で標準エラー出力に書き出します。",
    format: "表で読むには text、{option} と同じ出力には json を選びます。",
    clearEmail: "現在のメールアドレスを削除します。",
    entrypoint:
      "TeX のメインファイルまでの相対パスを指定します（例：{file}）。",
    saveAdmin: "標準入力から管理用キーを読み取って保存します。",
    removeAdmin: "この端末から管理用キーを削除します。",
    disableAccount: "アカウントを無効にします。",
    enableAccount: "アカウントを再び有効にします。",
    listUsers: "ユーザーを一覧表示または検索します。",
    scopedKey: "指定したスコープで API キーを発行します。",
    jobs: "ジョブを一覧表示し、条件で絞り込みます。",
    jobDetails: "ジョブの詳細と取得できるファイルを表示します。",
    inputDownload:
      "入力のZIPを取得します。1ファイルだけ取得するには --file を指定します。",
    includeInput: "結果に入力のZIPを含めます。",
    inputGrant:
      "入力の取得には個別の許可が必要です。--reason で理由を指定してください。",
    download: "出力ファイルを1つ、またはアーカイブ全体をダウンロードします。",
    maintenance: "メンテナンスモードが有効か確認します。",
    worker: "ワーカーと変換処理の状態を表示します。",
    auditList: "監査ログを絞り込み、ページごとに表示します。",
    settings: "現在の設定値とその取得元、変更の制限を表示します。",
    texClear: "TeX の国設定を解除します。",
    texPolicy: "通常の更新頻度とセキュリティ更新の方針を設定します。",
    texHistory: "直近50件の TeX 操作の理由と結果を表示します。",
    packages: "インストール済みの TeX パッケージを一覧表示または検索します。",
    fonts: "利用できるフォントを一覧表示または検索します。",
    language:
      "{command} に表示されるコレクション ID を1つ以上指定してください。",
    token: "{command} のプレビューで返されたトークンを使ってください。",
    providerEmail: "認証元から通知されたメールアドレスを指定してください。",
    positive: "{option} には正の整数を指定します。",
    outputStatus:
      "{option} を指定すると、{field} で設定したモード、実際のモード、適用中の制限、直近の確認結果を参照できます。",
    admission:
      "{field} には直近の開始条件、測定値、上限、待ち時間が表示されます。ワーカーの停止中と変換中は {fresh} が false になります。",
    shortage:
      "{field} で新規ジョブの自動受付制限の設定と適用状況を確認できます。",
    health:
      "{field} にはサービス、Docker、ジョブの受付、変換の開始の状態が個別に表示されます。メトリクスを取得できるかは {metrics} で確認してください。",
    waiting:
      "{field} には待機中の管理タスク、待機理由、最長の待ち時間が終わる時刻が表示されます。",
    states:
      "{idle} は正常な停止です。{waiting} は資源が回復するまでの待機を、{unknown} は現在の状態を確認できないことを示します。",
    autoUpdate:
      "毎日更新するには {latest} と {on} を併用します。手動で更新するには {off} を指定します。",
    date: "{option} は ISO 8601 形式で指定してください。",
    userId: "ユーザー ID を指定します。",
    apiKeyId: "変換用 API キーの ID を指定します。",
    dpi: "{artifact} の解像度を DPI で指定します。",
    width: "{artifact} の幅をピクセル単位で指定します。",
    height: "{artifact} の高さをピクセル単位で指定します。",
    longEdge: "{artifact} の長辺をピクセル単位で指定します。",
    texRefresh: "署名付きのセキュリティ情報と予定された TeX 更新を確認します。",
    schema: "各設定の型、範囲、既定値、適用範囲を表示します。",
    applySettings: "確認した設定を適用します。",
    serverStatus:
      "サービスを起動せずに、保留中の作業、サービスの状態、不足している認証情報、警告、出力モードを確認します。",
    recover: "中断された設定変更を完了するか、元に戻します。",
    ingressPolicy:
      "HTTPS 設定の自動更新方針を選びます。この操作では Nginx の設定は変わりません。",
    ingressManaged:
      "セットアップが HTTPS を管理しています。自動更新は有効です。",
    ingressDisabled: "HTTPS 設定の自動更新は無効です。",
    ingressConfirm:
      "セットアップに HTTPS の管理を任せるには、初回のみ adopt で確認してください。",
    ingressUnmanaged: "対象外か、HTTPS の管理元を確認できません。",
    backupPolicy: "初回のバックアップ削除方針を確認して承認します。",
    prepareOwner:
      "既存の所有者が新しい方法でログインできるようにします。{approval} を省略するとプレビューだけを表示します。",
    setOption:
      "設定を1つ変更します。複数変更する場合は繰り返し指定してください。",
    resetOption:
      "設定を1つ既定値に戻します。複数戻す場合は繰り返し指定してください。",
    patch: "JSON オブジェクトから設定の変更内容を読み取ります。",
    secretInput:
      "すべての秘密情報を1つの非公開 JSON 文書にまとめて渡してください。",
    approvalKey:
      "初期設定では {file} を指定するか、非公開の JSON 文書に {field} を含めてください。",
    nonRoot: "{option} には root 以外の既存のアカウントを指定してください。",
    initial: "{option} は初期設定時のみ使用できます。",
    privateLogin:
      "所有者のログインに使う認証情報を非公開ファイルから読み取ります。",
    tls: "初期設定または外部公開設定の変更時に HTTPS 証明書と鍵を指定します。",
    serverFormat:
      "既定の json では JSON オブジェクトを1つ出力します。表で読むには text を選びます。",
    approval:
      "変更を適用するには、プレビューで得た承認 ID を {option} に指定してください。",
    reason: "{option} には理由を1行、1～500文字で入力してください。",
    reasonScope: "{option} は existing または ingress の変更でのみ使えます。",
    secretOnly:
      "OIDC のクライアントシークレットだけを変更するには {option} を使ってください。",
    moreHelp:
      "コマンドに {option} を付けると、オプションと実行例を表示します。",
    limitBytes: "バックアップ全体の上限をバイト単位で指定します。",
    randomKey:
      "{field} にはランダムな32バイトを小文字の16進数で指定してください。",
    unknownSetting:
      "設定名が見つかりません。{list} または {schema} で正しい名前を確認してください。",
    invalidType:
      "{name} の値の型が違います。{command} で必要な型を確認してください。",
    scope:
      "{option} を確認してください。インストール済みの場合は existing、初期設定には initial を使用します。",
    secretSize: "非公開の JSON 文書を600 KiB 以下にしてください。",
    secretFields: "非公開の JSON 文書から未対応の項目を削除してください。",
    setupFirst: "先に {command} で初期設定を完了してください。",
    resumeSetup:
      "設定が中断されました。最初と同じ入力で {command} を再実行してください。",
    recovery:
      "設定が中断されました。{status} で状態を確認してから {recover} を実行してください。",
    image:
      "初期設定には {setting} または準備済みのローカルイメージの SHA256 ID を使ってください。",
    inventory:
      "このバージョンでは有効な設定を一覧表示できません。先にサーバーを更新してください。",
    outputModes: "{setting} に指定できるモードは {modes} です。",
    autoStorage:
      "自動モードでは、まず管理対象の ext4 ボリューム、次に ext4 または XFS のプロジェクトクォータを試します。",
    storage:
      "{modes} は明示的に選択してください。上限が共有されるため、保護が一部に限られるか、監視のみになる場合があります。",
    changeMode:
      "{preview} でモードの変更を確認し、{apply} で適用します。{status} で実際のモードと保護状況を確認してください。",
    install: "必要なパッケージ（{packages}）をインストールしてください。",
    rootCommands:
      "root で {stop} を実行してワーカーを停止し、{restart} でストレージを再起動してから {start} でワーカーを元に戻してください。",
    scopeDefault:
      "インストール済みのホストでは existing、新規ホストでは initial が既定です。",
    login: "パスワード認証用のログイン名を指定します。",
    lan: "初期設定または外部公開設定の変更時に LAN 用の招待を指定します。",
    candidate: "初期設定時にこのリリース候補をインストールします。",
    backupDays: "バックアップを保存する日数を指定します。",
    backupCount: "保存するバックアップの最大数を指定します。",
    ownerId:
      "有効な所有者の ID と、選択したログイン方法に合う認証情報を指定してください。",
    method: "準備するログイン方法を選択します。",
    pipeSecrets: "非公開の JSON 文書をパイプで {option} に渡してください。",
    resumeRelease:
      "最初と同じリリースとデプロイ用アカウントで設定を再開してください。",
    resumeImage: "最初に準備した実行環境のイメージで再開してください。",
    migration:
      "現在の構成を維持してください。Cloudflare と Standalone の間の切り替えには対応していません。",
    retentionSet:
      "保存設定はすでに完了しています。管理画面または {command} で変更してください。",
    runtime:
      "最初の TeX 実行環境を準備して検証しています。数分かかる場合があります。",
    space:
      "設定には {path} に5 GiB 以上の空き容量が必要です。容量を確保して再試行してください。",
    untrusted:
      "{path} は信頼できるパスではありません。所有者とアクセス権を確認してください。",
    state:
      "既存のインストールまたは中断された設定のデータが見つかりました。{command} で復旧状況を確認してください。",
    staged: "準備済みのリリース {version} で設定を再開してください。",
    rc: "インストール済みのリリース候補を使うには {option} が必要です。",
    package:
      "続行する前に、バージョンが一致する {package} パッケージをインストールしてください。",
    platform: "サーバーのセットアップには {requirements} が必要です。",
    sudo: "Debian または Ubuntu で、システムにインストールした {command} を sudo で実行してください。",
    releaseFailed:
      "リリースをダウンロードできませんでした。HTTPS 接続を確認して再試行してください。",
    mismatch:
      "インストール済みの {component} のバージョンを確認できません。インストール内容を確認して再試行してください。",
    wizard: "{scope} モードで設定ウィザードを開きます。",
    interface:
      "端末で設定するには 1、ブラウザーで設定するには 2 を入力してください。",
    confirmSetup: "適用するには {word} と入力してください。",
    interfaceHelp:
      "ブラウザーで設定するには {web}、端末で設定するには {cui} を使用します。変更せずに内容を確認するには {plan} を指定します。",
    agentConnect:
      "{status} でサービスの状態を確認し、{connect} で登録します。キーを交換するには {rotate} を追加してください。",
    agentStop:
      "サービスを停止して無効にするには {stop}、先にキーも失効させるには {retire} を使います。設定を見送るには {skip} を指定します。",
    skipped: "接続設定をスキップしました。後から有効にできます。",
    delivery:
      "通知設定は {stdin} で渡します。テスト送信には {test}、配信停止には {disable} を使用します。",
    leak: "署名鍵が漏えいした場合は、所有者が管理画面のシステム設定ですぐに失効させてください。その鍵で発行された有効なチケットも無効になります。",
    ingress:
      "既存の Standalone 環境で HTTPS と公開範囲を変更するには {option} を使います。",
    ack: "{status} で復旧ポイントを表示します。バージョン、ログイン、変換を確認してから {command} を実行してください。",
    ackEffect: "確認すると自動削除と次の更新が可能になります。",
    restore: "復元が中断されたら {command} を実行してください。",
    relay:
      "HTTPS リレーの状態確認には {status}、有効化には {enable}、無効化には {disable} を使ってください。",
    account: "デプロイには root 以外の既存のアカウントを選んでください。",
    prepare:
      "署名済みリリース {version}、システムパッケージ、Node.js のパス、サービス用アカウント、rootless Docker を準備します。",
    advisory:
      "実行中の TeX イメージに影響があります。{ids} のセキュリティ情報を確認してください。",
    operation: "操作 ID は {id} です。",
    operationState: "操作 {id} の状態は {status} です。",
    receipt:
      "サーバーがキーを発行した可能性がありますが、受け取りを確認できませんでした。再発行する前に発行状況を確認してください。",
    matchCreated:
      "監査ログでキーの名前、サービスアカウント、作成日時を照合してください。",
    matchRotated:
      "監査ログの {field} が元のキー ID と一致する記録を探してください。その記録の対象 ID が新しいキーの ID です。",
    addMissing: "不足しているファイルがあります。{option} で追加してください。",
    backupFirst: "最初のバックアップを作成します。",
    backupConfirm:
      "保存方針を確定するには、プレビューで得たトークンを {option} に指定してください。",
    previewInvalid:
      "サーバーから返された保存期間のプレビューが無効です。接続先を確認し、{command} を再実行してください。",
    pressure:
      "{fields} には 0 より大きく 100 以下の割合か off を指定します。full avg10 が上限以上の間、新しいジョブは開始を待ちます。",
    shortageMinutes:
      "{field} には 5～1440 分を指定します。資源不足でどのジョブも開始できない状態がその時間続くと新規ジョブを拒否しますが、0 を指定するとこの制限を無効にできます。",
  }),
  "zh-CN": () => ({
    pickKeys: "用{keys}选择后按 Enter，或输入编号",
    pickDownload: "请选择要下载的文档",
    pickTarget: "请选择目标",
    deleteTarget: "是否删除{target}？ 无法撤销。",
    cannotUndo: "无法撤销。",
    signInSource: "登录来源",
    signInSourceId: "登录来源的 ID",
    email: "电子邮箱",
    publicAddress: "公开地址",
    plannedAction: "操作",
    empty: "无",
    manual: "输入 ID",
    next: "更多",
    keyInUse: "正在使用，无法删除。",
    planHelp: "在终端中省略 {option} 可查看计划，输入 y 应用。",
    retentionQuestion: "是否应用这些保留设置？",
    approvalHelp: "在终端中省略 --approval 可查看更改，输入 y 应用。",
    archiveHelp: "在终端中省略 --approval 后，准确输入备份名称即可恢复。",
    pickHelp: "在终端中省略 ID，用 上下方向键 和 Enter 选择。按 Esc 取消。",
    deniedList: "无权查看列表。请输入 ID。",
    untitled: "无标题",
    hostnameUnproven: "当前登录方式的组合尚未验证，无法更改或还原主机名。",
    hostnameInput: "输入新的 HTTPS 源地址，包括非默认端口。输入内容不显示。",
    hostnamePlan:
      "从 {current} 切换到 {target}。检查两个域名的 DNS、证书及适用的 OIDC 回调。",
    hostnamePrevious: "已保存的 {origin} 将被替换或删除。",
    hostnameOwner:
      "请在 {time} 前从目标网络打开 {origin}。同一所有者须用独立的隐私会话分别以每种方式登录，再打开 GET 地址。",
    hostnameType: "输入 {word} 确认。",
    returnSafety:
      "请使用私密且不记录会话的 root 终端。使用 OIDC 前，先禁止边缘节点记录正文、查询参数、标头和响应。",
    returnChoice:
      "输入 {policy} 恢复先前的登录策略，或输入 {retained} 恢复已确认的上一个 OIDC 密钥。输入内容不可见。批准前可按 Ctrl+C 取消。",
    returnOwner: "输入已在目标 OIDC 提供商注册的有效所有者 ID。",
    returnPairing:
      "在隐私窗口中打开可信公共站点的 /login/recovery/。核对 HTTPS 主机和端口后再输入一次性代码。登录前请核对提供商地址。",
    returnApprove:
      "{choice} 恢复后的登录方式为 {mode}。如要批准，请准确输入 {word}",
    returnCancelled: "已取消或超时。请重新审核后再试。",
    returnDone: "已恢复。请在隐私窗口中以所有者身份重新登录进行验证。",
    oidcHelp:
      "用 status 查看 OIDC 状态。在终端运行 confirm，所有者重新登录后再确认。用 discard 删除上一个密钥的本地副本。",
    oidcSignIn:
      "请立即在隐私窗口中以 {owner} 身份通过 OIDC 登录，并在五分钟内按 Enter。",
    oidcApprove: "用这次登录确认当前 OIDC 密钥吗？",
    oidcDiscard: "仅删除上一个本地副本吗？",
    oidcLeak:
      "如果密钥泄露，请立即在提供商处撤销该密钥，并删除本地保留的副本。",
    oidcConfirmed: "已确认当前 OIDC 密钥。",
    oidcUnconfirmed: "尚未确认当前 OIDC 密钥。",
    oidcRetained: "从 {since} 起保留了上一个密钥。",
    oidcEmpty: "未保留上一个密钥。",
    listOneOffSources: "按从新到旧的顺序列出单次渲染的输入。",
    sourceFileName: "按文件名或路径搜索。",
    sourceProject: "按项目名称或 ID 搜索。",
    sourceDate: "按 UTC 创建日期筛选。",
    jobDownload: "下载任务结果。",
    showOutputRetention: "显示项目结果的保存期限。",
    outputHours: "按小时设置结果的保存期限。",
    immediateCleanup: "使用 latest 时，后续任务成功后删除上一次的结果。",
    jobBundle: "将原始输入和结果保存到同一个 ZIP 文件中。",
    planRetention: "预览缩短现有结果或输入保存期限的影响。",
    applyRetention: "仅缩短已核对的保存期限。",
    reviewedPlanHash: "使用预览中的 planHash 应用已核对的更改。",
    usage: "用法",
    commands: "命令",
    options: "选项",
    global: "全局选项",
    arguments: "参数",
    example: "示例",
    help: "显示帮助",
    version: "显示版本",
    required: "必填",
    default: "默认值",
    choices: "可选值",
    confirm: "确认",
    beforeRetry: "重试前请检查状态。",
    secret: "机密值",
    logout: "服务器上的密钥仍然有效。请运行 {command} 撤销该密钥。",
    stdin: "请重定向标准输入并关闭输入流。",
    target: "请选择新文件路径。",
    network: "连接失败或中断。",
    rate: "请求过多，请稍后重试。",
    reuse: "同一请求请使用相同的键。",
    retention: "提供所有三项限制以预览。全部省略则显示当前策略。",
    setLimits: "在 {command} 前指定三项限制。需要确认时用 {token}。",
    ownerLimit: "只有所有者可以放宽限制。",
    samePreview: "请使用与预览完全相同的选项。",
    permission:
      "在服务器上使用 sudo。机密文件必须是 root 或调用者拥有的私有普通文件。",
    zero: "0 仅保留受保护的备份。",
    terminal: "需要交互式终端。用 {option} 查看设置。",
    get: "使用点分名称或环境变量名。",
    review: "查看更改、受影响的服务、警告和批准 ID，不应用更改。",
    optional: "可选",
    exit: "退出",
    back: "返回",
    invalidList: "引号未闭合或末尾有反斜杠。",
    hyphen: "列表值不能以连字符开头。",
    url: "请使用不含用户名和密码的网址。",
    https: "请使用 HTTPS。仅回环地址允许 HTTP。",
    path: "请使用路径固定的独立输出目录。",
    missing: "请提供必需的参数 {option}。",
    checkHelp: "参数有误。请运行 {command} 查看用法。",
    one: "请从以下选项中只指定一项：{options}。",
    atLeast: "请至少指定以下选项之一：{options}。",
    requires: "使用 {option} 时还必须指定 {required}。",
    choicesFor: "请为 {option} 选择以下值之一：{values}。",
    fieldUpdate: "请至少修改一个字段。{set} 和 {clear} 不能同时使用。",
    usersCreate:
      "使用密码登录时，请指定 {login} 和 {password}。使用外部身份验证时，请指定 {subject}。",
    issueKey:
      "如需永不过期的密钥，请省略 {expires}。密钥只会在标准输出中显示一次。",
    png: "PNG 默认分辨率为 150 DPI。如需调整大小，请从以下选项中选择一项：{options}。",
    pngSize:
      "PNG 尺寸选项（{options}）最多只能指定一项。请输入允许范围内的正整数。",
    pngTarget: "要设置 PNG 尺寸，请指定 {option}。",
    engine: "默认引擎为 LuaLaTeX。",
    keyUnreadable: "无法读取已保存的管理密钥。请用 {command} 重新保存。",
    keyPowerShell:
      "Windows PowerShell 无法保存或读取管理密钥。请检查此电脑能否运行 {program}，或在 {variable} 中设置密钥。",
    noCredential: "没有可用的管理密钥。请用 {command} 保存密钥。",
    origin:
      "管理 API 的来源不受信任。请检查服务器网址和 {variable} 中允许的来源。",
    logoutFailed:
      "无法删除已保存的管理密钥。请检查文件权限并重新运行 {command}。",
    operationFailed: "操作失败。请运行 {command} 检查状态。",
    unconfirmed: "操作结果未知。重试前请运行 {command}。",
    invalidId: "请提供有效的 {field}。",
    artifact: "请使用 {command} 显示的文件相对路径。",
    emptyDownload: "下载内容为空。请检查文件是否仍可用。",
    apiDenied:
      "访问被拒绝。请检查管理密钥、角色、权限范围和 Cloudflare Access 设置。",
    apiInvalid: "服务器返回的 {field} 无效。请检查服务器地址和操作状态。",
    run: "请运行 {command}。",
    retryStatus: "重试前请检查错误代码和当前状态。",
    checkJob: "请运行 {command} 检查作业。上次记录的状态为 {status}。",
    replay:
      "无法确认提交是否成功。请在提交后 24 小时内使用原来的输入和选项重新运行 {command}。",
    retryLookup:
      "若无法查询状态，请在提交后 24 小时内使用原来的选项重新运行 {command}。",
    draftRetry:
      "结果未知。请在 24 小时内添加 {option} {key} 重新运行相同的草稿命令。",
    accepted: "作业 {id} 已受理。请先检查状态再重新提交。",
    interrupted: "本地操作已中断。重新提交前请检查作业状态。",
    auditKey: "请使用有效的管理密钥运行 {command} 查看近期记录。",
    replaceKey:
      "请用 {verify} 核实新密钥，用 {revoke} 将其撤销，再用 {create} 签发另一把密钥。",
    rejected: "管理 API 拒绝了请求。重试前请检查错误代码和状态。",
    env: "系统仍会使用 {variable} 中的密钥。",
    timeout: "操作已超时。",
    jobRunning:
      "服务器上的作业尚未取消。请用 {status} 查询状态，或用 {cancel} 取消作业。",
    manage: "请使用 {manager} 管理此安装。",
    missingFile: "项目中缺少文件 {path}。请添加该文件。",
    fileLimit: "请将 {path} 的大小减至 {limit} 或更小。",
    projectLimit: "请将项目文件总大小减至 {limit} 字节以内。",
    regular: "请在 {path} 使用普通文件，不要使用符号链接。",
    texRequired: "请向项目中添加至少一个 .tex 文件。",
    input: "请提供项目目录或非空的 ZIP 文件。",
    pdfPath: "请选择以 .pdf 结尾的输出文件名。",
    badPdf: "未收到有效的 PDF。请检查渲染日志。",
    previewRange: "请为 {option} 指定 PDF 中存在的页码。",
    verify: "文件大小或 SHA256 校验失败。请重新下载。",
    unsafePaths: "服务器返回了不安全或重复的路径。请检查输出文件。",
    downloadLimit: "请检查文件列表。每次下载最多 1 GiB、10,000 项。",
    previewCount: "每次最多请求 100 页预览。",
    noPreview: "无法获取所请求的预览。请检查已生成的页面和尺寸。",
    noSvg: "此连接不支持单独重试 SVG 生成。请重试整个作业。",
    pngPages: "要设置 PNG 尺寸，请指定 {pages} 并去掉 {pdf}。",
    markFinal: "永久保留此修订版的作业输出。",
    unmarkFinal: "恢复原来的到期时间，该时间可能已经过去。",
    selection: "请使用 {command} 返回的选择版本号。",
    confirmUrl: "请在复制密钥前确认目标网址。",
    licenseName: "请输入许可证名称。",
    licenseFile: "请提供不超过 64 KiB 的 UTF-8 许可证文件。",
    cursor: "请使用上一页的 {field}。",
    connect: "请打开终端或运行 {command} 查看连接选项。",
    localMcp: "运行 {command}，通过标准输入输出在本地启动 MCP。",
    retrySvg: "只重试 SVG 生成。",
    trustUrl: "目标地址不受信任。发送凭据前请检查网址。",
    noReply: "服务器未确认是否接收作业。重新提交前请检查状态。",
    json: "将 JSON 结果写入标准输出，将 JSONL 诊断信息写入标准错误。",
    format: "选择 text 可查看表格，选择 json 则与 {option} 的输出相同。",
    clearEmail: "删除当前电子邮件地址。",
    entrypoint: "请指定 TeX 主文件的相对路径，例如 {file}。",
    saveAdmin: "从标准输入读取并保存管理密钥。",
    removeAdmin: "从此设备移除管理密钥。",
    disableAccount: "停用该帐户。",
    enableAccount: "重新启用该帐户。",
    listUsers: "列出或搜索用户。",
    scopedKey: "按指定的权限范围签发 API 密钥。",
    jobs: "列出并筛选作业。",
    jobDetails: "显示作业详情和可用文件。",
    inputDownload: "下载输入 ZIP，或用 --file 选择单个文件。",
    includeInput: "将输入 ZIP 与结果一起下载。",
    inputGrant: "下载输入文件需要单独授权，并用 --reason 说明原因。",
    download: "下载单个输出文件或完整归档。",
    maintenance: "检查维护模式是否启用。",
    worker: "显示工作进程和渲染状态。",
    auditList: "分页列出并筛选审计记录。",
    settings: "显示当前设置、来源和限制。",
    texClear: "清除 TeX 的国家设置。",
    texPolicy: "设置常规更新频率和安全更新策略。",
    texHistory: "显示最近 50 次 TeX 操作的原因和结果。",
    packages: "列出或搜索已安装的 TeX 宏包。",
    fonts: "列出或搜索可用字体。",
    language: "请指定 {command} 列出的一个或多个集合 ID。",
    token: "请使用 {command} 预览返回的令牌。",
    providerEmail: "请填写身份提供方返回的电子邮件地址。",
    positive: "请将 {option} 设为正整数。",
    outputStatus:
      "使用 {option} 可在 {field} 中查看配置模式、实际模式、已执行的限制和上次检查结果。",
    admission:
      "{field} 显示最近的启动条件、测量值、限制和等待时间。工作进程停止或正在渲染时，{fresh} 为 false。",
    shortage: "{field} 显示是否已配置并启用新作业的自动限制。",
    health:
      "{field} 分别显示服务、Docker、作业接收和渲染启动的状态。请查看 {metrics} 确认指标是否可用。",
    waiting: "{field} 列出待处理的管理任务、等待原因和最长等待的结束时间。",
    states:
      "{idle} 表示正常停止。{waiting} 表示等待资源恢复，{unknown} 表示没有最新数据可供判断。",
    autoUpdate:
      "要每日更新，请同时使用 {latest} 和 {on}。要手动更新，请指定 {off}。",
    date: "请以 ISO 8601 格式指定 {option}。",
    userId: "请指定用户 ID。",
    apiKeyId: "请指定渲染 API 密钥的 ID。",
    dpi: "以 DPI 为单位设置 {artifact} 的分辨率。",
    width: "以像素为单位设置 {artifact} 的宽度。",
    height: "以像素为单位设置 {artifact} 的高度。",
    longEdge: "以像素为单位设置 {artifact} 的长边长度。",
    texRefresh: "检查已签名的安全公告和计划中的 TeX 更新。",
    schema: "显示每项设置的类型、范围、默认值和适用范围。",
    applySettings: "应用已审核的设置。",
    serverStatus:
      "无需启动服务即可查看待办任务、服务状态、缺失的凭据、警告和输出模式。",
    recover: "完成或撤销中断的设置更改。",
    ingressPolicy: "设置 HTTPS 配置自动更新策略。此命令不会更改 Nginx。",
    ingressManaged: "安装程序管理 HTTPS，已启用自动更新。",
    ingressDisabled: "已停用 HTTPS 配置自动更新。",
    ingressConfirm: "首次使用 adopt 确认将 HTTPS 交给安装程序管理。",
    ingressUnmanaged: "HTTPS 不符合条件或无法验证管理方。",
    backupPolicy: "检查并确认初始备份删除策略。",
    prepareOwner:
      "为现有所有者准备新的登录方式。不指定 {approval} 时只显示预览。",
    setOption: "更改一项设置。要更改多项，请重复指定。",
    resetOption: "将一项设置恢复为默认值。可重复指定。",
    patch: "从 JSON 对象读取设置更改。",
    secretInput: "请将所有机密信息放在一个私密 JSON 文档中提供。",
    approvalKey: "首次设置时，请指定 {file} 或在私密 JSON 文档中加入 {field}。",
    nonRoot: "请用 {option} 指定一个已存在的非 root 帐户。",
    initial: "仅可在首次设置时使用 {option}。",
    privateLogin: "从私密文件读取所有者的登录凭据。",
    tls: "首次设置或更改入口配置时，请提供 HTTPS 证书和密钥。",
    serverFormat: "默认的 json 格式输出一个 JSON 对象。选择 text 可查看表格。",
    approval: "要应用更改，请用 {option} 传入预览中的批准 ID。",
    reason: "请在 {option} 中用一行填写 1 至 500 个字符的理由。",
    reasonScope: "仅在更改 existing 或 ingress 设置时使用 {option}。",
    secretOnly: "若只更换 OIDC 客户端密钥，请使用 {option}。",
    moreHelp: "在命令后加上 {option} 可查看选项和示例。",
    limitBytes: "设置所有备份的总字节数上限。",
    randomKey: "请将 {field} 设为用小写十六进制表示的 32 个随机字节。",
    unknownSetting: "未知设置。请用 {list} 或 {schema} 查找正确的名称。",
    invalidType: "{name} 的值类型不正确。请用 {command} 查看所需类型。",
    scope: "请检查 {option}。已安装的主机使用 existing，首次设置使用 initial。",
    secretSize: "请将私密 JSON 文档限制在 600 KiB 以内。",
    secretFields: "请从私密 JSON 文档中删除不支持的字段。",
    setupFirst: "请先运行 {command} 完成初始设置。",
    resumeSetup: "设置已中断。请使用原来的输入重新运行 {command}。",
    recovery: "设置已中断。请先用 {status} 检查状态，再运行 {recover}。",
    image: "首次设置时，请使用 {setting} 或已准备好的本地镜像的 SHA256 ID。",
    inventory: "此版本无法列出实际生效的设置。请先更新服务器。",
    outputModes: "请为 {setting} 选择以下模式之一：{modes}。",
    autoStorage: "自动模式先尝试托管的 ext4 卷，再尝试 ext4 或 XFS 项目配额。",
    storage: "请显式选择 {modes}。共享限制可能只能提供部分保护或监控。",
    changeMode:
      "用 {preview} 预览模式变更，再用 {apply} 应用。用 {status} 检查实际模式和保护状态。",
    install: "请安装所需的软件包（{packages}）。",
    rootCommands:
      "请以 root 身份用 {stop} 停止工作进程，用 {restart} 重启存储服务，再用 {start} 恢复工作进程。",
    scopeDefault: "已安装的主机默认为 existing，新主机默认为 initial。",
    login: "请指定密码登录使用的用户名。",
    lan: "首次设置或更改入口配置时，请提供局域网邀请。",
    candidate: "首次设置时安装此候选版本。",
    backupDays: "设置备份保留天数。",
    backupCount: "设置最多保留的备份数。",
    ownerId: "请提供有效所有者的 ID 和所选登录方式对应的凭据。",
    method: "选择要准备的登录方式。",
    pipeSecrets: "请通过管道将私密 JSON 文档传给 {option}。",
    resumeRelease: "请使用原来的版本和部署帐户继续设置。",
    resumeImage: "请使用最初准备的运行时镜像继续。",
    migration:
      "请保留当前部署类型。不支持在 Cloudflare 和 Standalone 之间切换。",
    retentionSet: "保留策略已设置。请在管理界面或用 {command} 修改。",
    runtime: "正在准备并检查首个 TeX 运行环境。此过程可能需要几分钟。",
    space: "设置需要 {path} 上至少有 5 GiB 可用空间。请释放空间后重试。",
    untrusted: "路径 {path} 不受信任。请检查所有者和权限。",
    state: "检测到已有或未完成的安装数据。请用 {command} 检查恢复状态。",
    staged: "请使用已准备好的版本 {version} 继续设置。",
    rc: "使用已安装的候选版本需要指定 {option}。",
    package: "请安装匹配的 {package} 软件包后再继续。",
    platform: "请在满足以下要求的系统上设置服务器：{requirements}。",
    sudo: "请在 Debian 或 Ubuntu 上使用 sudo 运行系统安装的 {command}。",
    releaseFailed: "版本下载失败。请检查 HTTPS 连接后重试。",
    mismatch: "无法验证已安装的 {component} 版本。请检查安装后再重试。",
    wizard: "以 {scope} 模式打开设置向导。",
    interface: "在终端中设置请输入 1，在浏览器中设置请输入 2。",
    confirmSetup: "输入 {word} 以应用设置。",
    interfaceHelp:
      "使用 {web} 在浏览器中设置，或使用 {cui} 在终端中设置。使用 {plan} 可只预览而不做更改。",
    agentConnect:
      "用 {status} 查看服务状态，或用 {connect} 注册服务。添加 {rotate} 可更换密钥。",
    agentStop:
      "用 {stop} 停止并禁用服务，或用 {retire} 先撤销密钥再停用服务。用 {skip} 跳过设置。",
    skipped: "已跳过连接设置。您可以稍后启用。",
    delivery:
      "使用 {stdin} 提供通知设置。用 {test} 发送测试通知，或用 {disable} 停止发送。",
    leak: "如果签名密钥泄露，所有者应立即在系统管理中撤销该密钥。其未到期的票据也将失效。",
    ingress: "使用 {option} 更改现有 Standalone 安装的 HTTPS 和网络访问设置。",
    ack: "用 {status} 列出恢复点。请检查版本、登录和渲染后再运行 {command}。",
    ackEffect: "确认后将允许自动删除和后续更新。",
    restore: "恢复中断后，请运行 {command}。",
    relay:
      "用 {status} 查看 HTTPS 中继状态，用 {enable} 启用，用 {disable} 停用。",
    account: "请选择现有的非 root 部署帐户。",
    prepare:
      "将准备已签名的版本 {version}、系统软件包、Node.js 路径、服务帐户和无根模式的 Docker。",
    advisory: "正在运行的 TeX 镜像受影响。请查看 {ids} 的安全公告。",
    operation: "操作 ID 为 {id}。",
    operationState: "操作 {id} 的状态为 {status}。",
    receipt: "服务器可能已签发密钥，但无法确认是否收到。请先核实再重新签发。",
    matchCreated: "请在审计日志中核对密钥名称、服务帐户和创建时间。",
    matchRotated:
      "在审计日志的 {field} 字段中查找原密钥 ID。该条目的目标 ID 即为新密钥 ID。",
    addMissing: "缺少部分文件。请用 {option} 添加这些文件。",
    backupFirst: "创建首次备份。",
    backupConfirm: "请用 {option} 传入预览令牌，确认保留策略。",
    previewInvalid:
      "服务器返回的保留期限预览无效。请检查服务器地址并重新运行 {command}。",
    pressure:
      "请将 {fields} 设为大于 0 且不超过 100 的百分比，或设为 off。当 full avg10 达到或超过上限时，新作业将等待。",
    shortageMinutes:
      "请将 {field} 设为 5 至 1440 分钟，设为 0 可关闭限制。如果资源不足导致所有作业在这段时间内都无法启动，服务器将拒绝新作业。",
  }),
  ko: () => ({
    pickKeys: "{keys}로 선택 후 Enter 또는 번호 입력",
    pickDownload: "다운로드할 문서를 선택하세요",
    pickTarget: "대상을 선택하세요",
    deleteTarget: "{target}을 삭제할까요? 되돌릴 수 없습니다.",
    cannotUndo: "되돌릴 수 없습니다.",
    signInSource: "로그인 제공자",
    signInSourceId: "로그인 제공자의 ID",
    email: "이메일",
    publicAddress: "공개 주소",
    plannedAction: "작업",
    empty: "없음",
    manual: "ID 입력",
    next: "더 보기",
    keyInUse: "사용 중이어서 삭제할 수 없습니다.",
    planHelp: "터미널에서 {option} 없이 계획을 확인하고 y를 입력해 적용하세요.",
    retentionQuestion: "이 보관 설정을 적용할까요?",
    approvalHelp: "터미널에서 --approval을 생략하면 검토 후 y로 적용합니다.",
    archiveHelp:
      "터미널에서 --approval을 생략한 뒤 백업 이름을 정확히 입력하면 복원합니다.",
    pickHelp:
      "터미널에서 ID를 생략하고 위아래 방향키 및 Enter로 선택하세요. Esc로 취소합니다.",
    deniedList: "목록을 볼 권한이 없습니다. ID를 입력하세요.",
    untitled: "제목 없음",
    hostnameUnproven:
      "현재 로그인 방식 구성이 검증되지 않아 호스트 이름을 변경하거나 복원할 수 없습니다.",
    hostnameInput:
      "새 HTTPS 출처와 기본값이 아닌 포트를 입력하세요. 입력은 표시되지 않습니다.",
    hostnamePlan:
      "{current}에서 {target}(으)로 전환합니다. 두 이름의 DNS, 인증서 및 해당 OIDC 콜백을 확인하세요.",
    hostnamePrevious: "저장된 {origin}이 교체되거나 삭제됩니다.",
    hostnameOwner:
      "{time}까지 대상 네트워크에서 {origin}을 여세요. 같은 소유자가 각 방식으로 별도의 비공개 세션에서 로그인한 후 GET 주소를 여세요.",
    hostnameType: "승인하려면 {word} 입력",
    returnSafety:
      "기록되지 않는 비공개 root 터미널을 사용하세요. OIDC를 사용하기 전에 에지에서 본문, 쿼리, 헤더, 응답 기록을 끄세요.",
    returnChoice:
      "이전 로그인 정책으로 돌아가려면 {policy}, 확인된 이전 OIDC 보안 비밀로 돌아가려면 {retained}를 입력하세요. 입력은 표시되지 않습니다. 승인 전에는 Ctrl+C로 취소할 수 있습니다.",
    returnOwner: "대상 OIDC 공급자에 등록된 활성 소유자의 ID를 입력하세요.",
    returnPairing:
      "비공개 창에서 신뢰할 수 있는 공개 사이트의 /login/recovery/ 를 여세요. HTTPS 호스트와 포트를 확인한 후 일회용 코드를 입력하세요. 로그인 전에 공급자 주소를 확인하세요.",
    returnApprove:
      "{choice} 복구 후 로그인 방식은 {mode}입니다. 승인하려면 다음을 정확히 입력하세요. {word}",
    returnCancelled:
      "취소되었거나 시간이 초과되었습니다. 다시 시도하려면 새로 검토하세요.",
    returnDone:
      "복구했습니다. 비공개 창에서 소유자로 다시 로그인해 확인하세요.",
    oidcHelp:
      "status 로 OIDC 상태를 확인하세요. 터미널에서 confirm 을 실행하고 소유자가 새로 로그인한 후 승인하세요. discard 는 이전 보안 비밀의 로컬 복사본을 삭제합니다.",
    oidcSignIn:
      "지금 비공개 창에서 {owner} 계정으로 OIDC에 로그인하고 5분 이내에 Enter를 누르세요.",
    oidcApprove: "이번 로그인으로 현재 OIDC 보안 비밀을 확인하시겠습니까?",
    oidcDiscard: "이전 로컬 복사본만 삭제하시겠습니까?",
    oidcLeak:
      "보안 비밀이 유출되면 즉시 공급자에서 폐기하고 로컬에 보관된 복사본을 삭제하세요.",
    oidcConfirmed: "현재 OIDC 보안 비밀이 확인되었습니다.",
    oidcUnconfirmed: "현재 OIDC 보안 비밀이 확인되지 않았습니다.",
    oidcRetained: "{since}부터 이전 보안 비밀을 보관 중입니다.",
    oidcEmpty: "보관된 이전 보안 비밀이 없습니다.",
    listOneOffSources: "일회성 변환의 입력을 최신순으로 표시합니다.",
    sourceFileName: "파일 이름이나 경로로 검색합니다.",
    sourceProject: "프로젝트 이름이나 ID로 검색합니다.",
    sourceDate: "UTC 기준 생성일로 필터링합니다.",
    jobDownload: "작업 결과를 다운로드합니다.",
    showOutputRetention: "프로젝트 결과의 보관 기간을 표시합니다.",
    outputHours: "결과 보관 기간을 시간 단위로 설정합니다.",
    immediateCleanup: "latest에서 이후 작업이 성공하면 이전 결과를 삭제합니다.",
    jobBundle: "원본 입력과 결과를 ZIP 파일 하나에 저장합니다.",
    planRetention:
      "기존 결과나 입력의 보관 기간을 단축할 때의 영향을 미리 확인합니다.",
    applyRetention: "검토한 보관 기간만 단축합니다.",
    reviewedPlanHash: "미리 보기의 planHash로 검토한 변경 사항을 적용합니다.",
    usage: "사용법",
    commands: "명령",
    options: "옵션",
    global: "공통 옵션",
    arguments: "인수",
    example: "예시",
    help: "도움말 표시",
    version: "버전 표시",
    required: "필수",
    default: "기본값",
    choices: "선택 항목",
    confirm: "확인",
    beforeRetry: "다시 시도하기 전에 상태를 확인하세요.",
    secret: "비밀 값",
    logout:
      "서버의 키는 여전히 유효합니다. 폐기하려면 {command} 명령을 실행하세요.",
    stdin: "표준 입력을 리디렉션하고 스트림을 닫으세요.",
    target: "새 파일 경로를 선택하세요.",
    network: "연결할 수 없거나 연결이 끊겼습니다.",
    rate: "요청이 너무 많습니다. 잠시 후 다시 시도하세요.",
    reuse: "같은 요청에는 같은 키를 사용하세요.",
    retention:
      "세 한도를 모두 지정해 미리 봅니다. 모두 생략하면 현재 정책을 표시합니다.",
    setLimits:
      "{command} 앞에 한도 세 개를 지정하세요. 확인이 필요하면 {token} 옵션을 사용하세요.",
    ownerLimit: "소유자만 제한을 완화할 수 있습니다.",
    samePreview: "미리 보기와 동일한 옵션을 지정하세요.",
    permission:
      "서버에서 sudo를 사용하세요. 비밀 파일은 root 또는 실행자 소유의 비공개 일반 파일이어야 합니다.",
    zero: "0은 보호된 백업만 유지합니다.",
    terminal:
      "대화형 터미널이 필요합니다. {option} 옵션으로 설정 계획을 확인하세요.",
    get: "점으로 구분한 이름이나 환경 변수 이름을 사용하세요.",
    review:
      "적용 없이 변경 사항, 영향받는 서비스, 경고 및 승인 ID를 확인합니다.",
    optional: "선택",
    exit: "종료",
    back: "뒤로",
    invalidList: "따옴표가 닫히지 않았거나 끝에 역슬래시가 있습니다.",
    hyphen: "목록 값은 하이픈으로 시작할 수 없습니다.",
    url: "사용자 이름이나 비밀번호가 없는 URL을 사용하세요.",
    https: "HTTPS를 사용하세요. HTTP는 루프백에서만 허용됩니다.",
    path: "경로가 바뀌지 않는 별도 출력 폴더를 사용하세요.",
    missing: "필수 인수가 빠졌습니다. {option} 값을 지정하세요.",
    checkHelp: "인수가 잘못되었습니다. {command} 명령으로 사용법을 확인하세요.",
    one: "{options} 중 하나만 지정하세요.",
    atLeast: "{options} 중 하나 이상을 지정하세요.",
    requires: "{option} 옵션을 쓰려면 {required} 옵션도 지정하세요.",
    choicesFor: "{option} 값으로 {values} 중 하나를 지정하세요.",
    fieldUpdate:
      "한 항목 이상 변경하세요. {set} 옵션과 {clear} 옵션은 함께 쓸 수 없습니다.",
    usersCreate:
      "비밀번호로 로그인하려면 {login} 및 {password} 옵션을 지정하세요. 외부 인증에는 {subject} 옵션이 필요합니다.",
    issueKey:
      "만료되지 않는 키를 발급하려면 {expires} 옵션을 생략하세요. 키는 표준 출력에 한 번만 표시됩니다.",
    png: "PNG 기본 해상도는 150 DPI입니다. 크기를 바꾸려면 {options} 중 하나만 지정하세요.",
    pngSize:
      "PNG 크기 옵션({options})은 하나만 쓸 수 있습니다. 허용 범위의 양의 정수를 입력하세요.",
    pngTarget: "PNG 크기를 설정하려면 {option} 옵션을 지정하세요.",
    engine: "기본 엔진은 LuaLaTeX입니다.",
    keyUnreadable:
      "저장된 관리 키를 읽지 못했습니다. {command} 명령으로 키를 다시 저장하세요.",
    keyPowerShell:
      "Windows PowerShell에서 관리 키를 저장하거나 읽지 못했습니다. 이 컴퓨터에서 {program} 파일이 실행되는지 확인하거나 {variable}에 키를 설정하세요.",
    noCredential: "관리 키가 없습니다. {command} 명령으로 키를 저장하세요.",
    origin:
      "관리 API 출처를 신뢰할 수 없습니다. URL과 {variable}에 지정한 허용 출처를 확인하세요.",
    logoutFailed:
      "저장된 관리 키를 삭제하지 못했습니다. 파일 권한을 확인하고 {command} 명령을 다시 실행하세요.",
    operationFailed:
      "작업에 실패했습니다. {command} 명령으로 상태를 확인하세요.",
    unconfirmed:
      "작업 결과를 알 수 없습니다. 다시 시도하기 전에 {command} 명령을 실행하세요.",
    invalidId: "유효한 {field} 값을 입력하세요.",
    artifact: "{command} 명령이 표시한 파일의 상대 경로를 사용하세요.",
    emptyDownload:
      "다운로드한 내용이 비어 있습니다. 파일을 아직 받을 수 있는지 확인하세요.",
    apiDenied:
      "접근이 거부되었습니다. 관리 키, 역할, 권한 범위와 Cloudflare Access 설정을 확인하세요.",
    apiInvalid:
      "서버가 잘못된 {field} 값을 반환했습니다. 서버 주소와 작업 상태를 확인하세요.",
    run: "{command} 명령을 실행하세요.",
    retryStatus: "다시 시도하기 전에 오류 코드와 현재 상태를 확인하세요.",
    checkJob:
      "{command} 명령으로 작업을 확인하세요. 마지막으로 확인된 상태는 {status}입니다.",
    replay:
      "접수 여부를 확인할 수 없습니다. 제출 후 24시간 이내에 같은 입력과 옵션으로 {command} 명령을 다시 실행하세요.",
    retryLookup:
      "상태를 확인할 수 없으면 제출 후 24시간 이내에 같은 옵션으로 {command} 명령을 다시 실행하세요.",
    draftRetry:
      "결과를 확인할 수 없습니다. 24시간 이내에 {option} {key} 옵션으로 같은 초안 명령을 다시 실행하세요.",
    accepted:
      "작업 ID가 {id}인 요청이 접수되었습니다. 다시 제출하기 전에 상태를 확인하세요.",
    interrupted:
      "로컬 작업이 중단되었습니다. 다시 제출하기 전에 작업 상태를 확인하세요.",
    auditKey:
      "유효한 관리 키로 {command} 명령을 실행해 최근 기록을 확인하세요.",
    replaceKey:
      "{verify} 명령으로 새 키를 확인하고 {revoke} 명령으로 폐기한 다음 {create} 명령으로 다시 발급하세요.",
    rejected:
      "관리 API가 요청을 거부했습니다. 다시 시도하기 전에 오류 코드와 상태를 확인하세요.",
    env: "{variable}에 설정한 키를 계속 사용합니다.",
    timeout: "작업 시간이 초과되었습니다.",
    jobRunning:
      "서버 작업은 취소되지 않았습니다. {status} 명령으로 확인하거나 {cancel} 명령으로 취소하세요.",
    manage: "이 설치는 {manager} 도구로 관리하세요.",
    missingFile: "프로젝트에 파일이 빠졌습니다. {path} 파일을 추가하세요.",
    fileLimit: "{path} 크기를 {limit} 이하로 줄이세요.",
    projectLimit: "프로젝트 파일의 총 크기를 {limit}바이트 이하로 줄이세요.",
    regular: "{path} 경로에 심볼릭 링크 대신 일반 파일을 사용하세요.",
    texRequired: "프로젝트에 .tex 파일을 하나 이상 추가하세요.",
    input: "프로젝트 디렉터리나 비어 있지 않은 ZIP 파일을 지정하세요.",
    pdfPath: "출력 파일 이름이 .pdf로 끝나야 합니다.",
    badPdf: "올바른 PDF를 받지 못했습니다. 렌더링 로그를 확인하세요.",
    previewRange: "{option} 옵션에 PDF에 있는 페이지 번호를 지정하세요.",
    verify: "파일 크기 또는 SHA256 검증에 실패했습니다. 다시 다운로드하세요.",
    unsafePaths:
      "서버가 안전하지 않거나 중복된 경로를 반환했습니다. 출력 파일을 확인하세요.",
    downloadLimit:
      "파일 목록을 확인하세요. 한 번에 최대 1 GiB, 10,000개 항목까지 다운로드할 수 있습니다.",
    previewCount: "미리보기는 최대 100페이지까지 요청하세요.",
    noPreview:
      "요청한 미리보기를 사용할 수 없습니다. 생성된 페이지와 크기를 확인하세요.",
    noSvg:
      "이 연결에서는 SVG 생성만 다시 시도할 수 없습니다. 작업 전체를 다시 시도하세요.",
    pngPages: "PNG 크기를 지정하려면 {pages} 옵션을 넣고 {pdf} 옵션을 빼세요.",
    markFinal: "이 리비전의 작업 결과를 기한 없이 보관합니다.",
    unmarkFinal: "원래 만료일을 복원합니다. 이미 만료되었을 수 있습니다.",
    selection: "{command} 명령이 반환한 선택 리비전을 사용하세요.",
    confirmUrl: "키를 복사하기 전에 대상 URL을 확인하세요.",
    licenseName: "라이선스 이름을 입력하세요.",
    licenseFile: "64 KiB 이하의 UTF-8 라이선스 파일을 지정하세요.",
    cursor: "이전 페이지의 {field} 값을 사용하세요.",
    connect: "터미널을 열거나 {command} 명령으로 연결 옵션을 확인하세요.",
    localMcp:
      "표준 입출력으로 MCP를 로컬에서 시작하려면 {command} 명령을 실행하세요.",
    retrySvg: "SVG 생성만 다시 시도합니다.",
    trustUrl:
      "신뢰할 수 없는 대상입니다. 인증 정보를 보내기 전에 URL을 확인하세요.",
    noReply:
      "서버에서 작업 접수를 확인해 주지 않았습니다. 다시 제출하기 전에 상태를 확인하세요.",
    json: "결과는 표준 출력에 JSON으로, 진단 정보는 표준 오류에 JSONL로 기록합니다.",
    format:
      "표를 보려면 text를, {option} 옵션과 같은 출력을 얻으려면 json을 선택하세요.",
    clearEmail: "현재 이메일 주소를 삭제합니다.",
    entrypoint: "TeX 기본 파일의 상대 경로를 지정하세요(예: {file}).",
    saveAdmin: "표준 입력에서 관리 키를 읽어 저장합니다.",
    removeAdmin: "이 기기에서 관리 키를 삭제합니다.",
    disableAccount: "계정을 비활성화합니다.",
    enableAccount: "계정을 다시 활성화합니다.",
    listUsers: "사용자 목록을 보거나 검색합니다.",
    scopedKey: "지정한 권한 범위로 API 키를 발급합니다.",
    jobs: "작업 목록을 보고 필터링합니다.",
    jobDetails: "작업 세부 정보와 사용 가능한 파일을 표시합니다.",
    inputDownload: "입력 ZIP을 다운로드하거나 --file로 파일 하나를 선택하세요.",
    includeInput: "결과에 입력 ZIP을 포함합니다.",
    inputGrant:
      "입력을 다운로드하려면 별도 권한이 필요합니다. --reason으로 사유를 입력하세요.",
    download: "출력 파일 하나 또는 전체 압축 파일을 다운로드합니다.",
    maintenance: "유지 관리 모드가 켜져 있는지 확인합니다.",
    worker: "워커와 렌더링 상태를 표시합니다.",
    auditList: "감사 기록을 필터링하고 페이지별로 표시합니다.",
    settings: "현재 설정과 출처 및 제한 사항을 표시합니다.",
    texClear: "TeX 국가 설정을 지웁니다.",
    texPolicy: "일반 업데이트 주기와 보안 업데이트 정책을 설정합니다.",
    texHistory: "최근 TeX 작업 50건의 사유와 결과를 표시합니다.",
    packages: "설치된 TeX 패키지를 나열하거나 검색합니다.",
    fonts: "사용 가능한 글꼴을 나열하거나 검색합니다.",
    language: "{command} 명령이 표시하는 컬렉션 ID를 하나 이상 지정하세요.",
    token: "{command} 미리보기에서 반환한 토큰을 사용하세요.",
    providerEmail: "인증 제공자가 알려 준 이메일 주소를 입력하세요.",
    positive: "{option} 값으로 양의 정수를 지정하세요.",
    outputStatus:
      "{option} 옵션을 사용하면 {field}에서 설정 모드와 실제 모드, 적용된 제한 및 최근 검사 결과를 볼 수 있습니다.",
    admission:
      "{field} 항목에는 최근 시작 조건, 측정값, 한도와 대기 시간이 표시됩니다. 워커가 중지되거나 렌더링 중이면 {fresh} 값은 false입니다.",
    shortage:
      "{field} 항목에서 새 작업 자동 제한의 설정 여부와 적용 상태를 확인할 수 있습니다.",
    health:
      "{field} 항목은 서비스, Docker, 작업 접수 및 렌더링 시작 상태를 따로 표시합니다. 지표 제공 여부는 {metrics}에서 확인하세요.",
    waiting:
      "{field} 항목은 대기 중인 관리 작업, 대기 사유와 가장 긴 대기의 종료 시각을 표시합니다.",
    states:
      "{idle} 상태는 정상 중지입니다. {waiting} 상태는 자원이 회복될 때까지 지속되며 {unknown} 상태는 최신 정보가 없음을 뜻합니다.",
    autoUpdate:
      "매일 업데이트하려면 {latest}와 함께 {on} 값을 사용하세요. 수동 업데이트에는 {off} 값을 사용하세요.",
    date: "{option} 값은 ISO 8601 형식으로 지정하세요.",
    userId: "사용자 ID를 지정하세요.",
    apiKeyId: "렌더링 API 키 ID를 지정하세요.",
    dpi: "{artifact} 해상도를 DPI 단위로 지정합니다.",
    width: "{artifact} 너비를 픽셀 단위로 지정합니다.",
    height: "{artifact} 높이를 픽셀 단위로 지정합니다.",
    longEdge: "{artifact} 이미지의 긴 변을 픽셀 단위로 지정합니다.",
    texRefresh: "서명된 보안 공지와 예정된 TeX 업데이트를 확인합니다.",
    schema: "각 설정의 유형, 범위, 기본값과 적용 범위를 표시합니다.",
    applySettings: "검토한 설정을 적용합니다.",
    serverStatus:
      "서비스를 시작하지 않고 대기 작업, 서비스 상태, 누락된 인증 정보, 경고와 출력 모드를 확인합니다.",
    recover: "중단된 설정 변경을 완료하거나 되돌립니다.",
    ingressPolicy:
      "HTTPS 설정 자동 업데이트 정책을 선택합니다. 이 명령은 Nginx를 변경하지 않습니다.",
    ingressManaged:
      "설치 프로그램이 HTTPS를 관리합니다. 자동 업데이트가 켜져 있습니다.",
    ingressDisabled: "HTTPS 설정 자동 업데이트가 꺼져 있습니다.",
    ingressConfirm:
      "설치 프로그램에 HTTPS 관리를 맡기려면 처음 한 번 adopt로 확인하세요.",
    ingressUnmanaged: "HTTPS가 대상이 아니거나 관리 주체를 확인할 수 없습니다.",
    backupPolicy: "초기 백업 삭제 정책을 검토하고 확인합니다.",
    prepareOwner:
      "기존 소유자의 새 로그인 방법을 준비합니다. {approval} 옵션을 생략하면 미리보기만 표시합니다.",
    setOption:
      "설정 하나를 변경합니다. 여러 설정을 바꾸려면 반복해서 지정하세요.",
    resetOption:
      "설정 하나를 기본값으로 복원합니다. 여러 설정에 반복해서 사용할 수 있습니다.",
    patch: "JSON 객체에서 설정 변경 사항을 읽습니다.",
    secretInput: "모든 비밀 정보를 하나의 비공개 JSON 문서로 제공하세요.",
    approvalKey:
      "초기 설정 시 {file} 옵션을 지정하거나 비공개 JSON 문서에 {field} 필드를 넣으세요.",
    nonRoot: "{option} 옵션에 root가 아닌 기존 계정을 지정하세요.",
    initial: "{option} 옵션은 초기 설정에서만 사용하세요.",
    privateLogin: "비공개 파일에서 소유자의 로그인 정보를 읽습니다.",
    tls: "초기 설정 또는 인그레스 변경 시 HTTPS 인증서와 키를 지정하세요.",
    serverFormat:
      "기본값인 json은 JSON 객체 하나를 출력합니다. 표로 보려면 text를 선택하세요.",
    approval:
      "변경을 적용하려면 {option} 옵션에 미리보기의 승인 ID를 지정하세요.",
    reason: "사유는 {option} 옵션에 1자 이상 500자 이하로 한 줄에 입력하세요.",
    reasonScope: "{option} 옵션은 existing 또는 ingress 변경에만 사용하세요.",
    secretOnly:
      "OIDC 클라이언트 보안 비밀만 교체하려면 {option} 옵션을 사용하세요.",
    moreHelp: "명령에 {option} 옵션을 추가하면 옵션과 예시를 볼 수 있습니다.",
    limitBytes: "전체 백업의 용량 한도를 바이트 단위로 지정합니다.",
    randomKey: "{field} 값으로 임의의 32바이트를 소문자 16진수로 입력하세요.",
    unknownSetting:
      "알 수 없는 설정입니다. {list} 또는 {schema} 명령으로 이름을 확인하세요.",
    invalidType:
      "{name} 값의 유형이 잘못되었습니다. {command} 명령으로 필요한 유형을 확인하세요.",
    scope:
      "{option} 옵션을 확인하세요. 설치된 호스트에는 existing을, 초기 설정에는 initial을 사용하세요.",
    secretSize: "비공개 JSON 문서를 600 KiB 이하로 줄이세요.",
    secretFields: "비공개 JSON 문서에서 지원되지 않는 필드를 삭제하세요.",
    setupFirst: "먼저 {command} 명령으로 초기 설정을 완료하세요.",
    resumeSetup:
      "설정이 중단되었습니다. 원래 입력으로 {command} 명령을 다시 실행하세요.",
    recovery:
      "설정이 중단되었습니다. {status} 명령으로 상태를 확인한 후 {recover} 명령을 실행하세요.",
    image:
      "초기 설정에는 {setting} 또는 준비된 로컬 이미지의 SHA256 ID를 사용하세요.",
    inventory:
      "이 버전에서는 적용된 설정을 나열할 수 없습니다. 먼저 서버를 업데이트하세요.",
    outputModes: "{setting} 설정에는 {modes} 중 한 가지 모드를 선택하세요.",
    autoStorage:
      "자동 모드는 관리형 ext4 볼륨을 먼저 시도한 다음 ext4 또는 XFS 프로젝트 할당량을 시도합니다.",
    storage:
      "{modes} 모드는 직접 선택하세요. 한도를 공유하면 일부 보호나 모니터링만 가능할 수 있습니다.",
    changeMode:
      "{preview} 명령으로 모드 변경을 검토하고 {apply} 명령으로 적용하세요. {status} 명령으로 실제 모드와 보호 상태를 확인하세요.",
    install: "필수 패키지({packages})를 설치하세요.",
    rootCommands:
      "root 권한으로 {stop} 명령을 실행해 워커를 중지하고 {restart} 명령으로 저장소를 다시 시작한 다음 {start} 명령으로 워커를 복원하세요.",
    scopeDefault:
      "설치된 호스트의 기본값은 existing이고 새 호스트는 initial입니다.",
    login: "비밀번호 인증에 사용할 로그인 이름을 지정하세요.",
    lan: "초기 설정 또는 인그레스 변경 시 LAN 초대를 제공하세요.",
    candidate: "초기 설정 시 이 출시 후보 버전을 설치합니다.",
    backupDays: "백업 보관 일수를 지정합니다.",
    backupCount: "보관할 최대 백업 수를 지정합니다.",
    ownerId:
      "활성 소유자의 ID와 선택한 로그인 방식에 맞는 인증 정보를 입력하세요.",
    method: "준비할 로그인 방법을 선택합니다.",
    pipeSecrets: "비공개 JSON 문서를 파이프로 {option} 옵션에 전달하세요.",
    resumeRelease: "원래 릴리스와 배포 계정으로 설정을 재개하세요.",
    resumeImage: "처음 준비한 런타임 이미지로 재개하세요.",
    migration:
      "현재 배포 유형을 유지하세요. Cloudflare와 Standalone 간 전환은 지원되지 않습니다.",
    retentionSet:
      "보관 정책이 이미 설정되었습니다. 관리 화면 또는 {command} 명령으로 변경하세요.",
    runtime: "첫 TeX 실행 환경을 준비하고 확인합니다. 몇 분 걸릴 수 있습니다.",
    space:
      "설정하려면 {path} 경로에 여유 공간이 5 GiB 이상 필요합니다. 공간을 확보한 후 다시 시도하세요.",
    untrusted:
      "신뢰할 수 없는 경로입니다. {path} 경로의 소유자와 권한을 확인하세요.",
    state:
      "기존 설치 또는 미완료 설치 데이터가 있습니다. {command} 명령으로 복구 상태를 확인하세요.",
    staged: "준비된 릴리스 {version} 버전으로 설정을 재개하세요.",
    rc: "설치된 출시 후보 버전에는 {option} 옵션이 필요합니다.",
    package: "계속하려면 일치하는 {package} 패키지를 설치하세요.",
    platform: "서버를 설정하려면 {requirements} 환경이 필요합니다.",
    sudo: "Debian 또는 Ubuntu에서 시스템에 설치된 {command} 명령을 sudo로 실행하세요.",
    releaseFailed:
      "릴리스를 다운로드하지 못했습니다. HTTPS 연결을 확인하고 다시 시도하세요.",
    mismatch:
      "설치된 {component} 버전을 확인할 수 없습니다. 설치 상태를 확인한 후 다시 시도하세요.",
    wizard: "{scope} 모드로 설정 마법사를 엽니다.",
    interface:
      "터미널에서 설정하려면 1, 브라우저에서 설정하려면 2를 입력하세요.",
    confirmSetup: "적용하려면 {word} 입력 후 Enter를 누르세요.",
    interfaceHelp:
      "브라우저에서 설정하려면 {web} 옵션을, 터미널에서는 {cui} 옵션을 쓰세요. 변경 없이 미리 보려면 {plan} 옵션을 쓰세요.",
    agentConnect:
      "{status} 옵션으로 서비스 상태를 확인하거나 {connect} 옵션으로 등록하세요. 키를 교체하려면 {rotate} 옵션을 추가하세요.",
    agentStop:
      "서비스를 중지하고 비활성화하려면 {stop} 옵션을, 먼저 키도 폐기하려면 {retire} 옵션을 쓰세요. 설정을 건너뛰려면 {skip} 옵션을 쓰세요.",
    skipped: "연결 설정을 건너뛰었습니다. 나중에 활성화할 수 있습니다.",
    delivery:
      "{stdin} 옵션으로 알림 설정을 전달하세요. 테스트하려면 {test} 명령을, 전송을 중지하려면 {disable} 명령을 사용하세요.",
    leak: "서명 키가 유출되면 소유자가 시스템 관리 화면에서 즉시 폐기해야 합니다. 이 키로 발급된 유효한 티켓도 무효화됩니다.",
    ingress:
      "기존 Standalone 설치의 HTTPS 및 네트워크 접근을 변경하려면 {option} 옵션을 사용하세요.",
    ack: "{status} 명령으로 복구 지점을 표시합니다. 버전, 로그인과 렌더링을 확인한 뒤에만 {command} 명령을 실행하세요.",
    ackEffect: "확인하면 자동 삭제와 추가 업데이트가 허용됩니다.",
    restore: "복원이 중단되면 {command} 명령을 실행하세요.",
    relay:
      "HTTPS 릴레이를 확인하려면 {status} 명령을, 켜려면 {enable} 명령을, 끄려면 {disable} 명령을 사용하세요.",
    account: "root가 아닌 기존 배포 계정을 선택하세요.",
    prepare:
      "서명된 릴리스 {version}, 시스템 패키지, Node.js 경로, 서비스 계정과 루트리스 Docker를 준비합니다.",
    advisory:
      "실행 중인 TeX 이미지가 영향을 받습니다. {ids} 관련 보안 공지를 확인하세요.",
    operation: "작업 ID는 {id}입니다.",
    operationState: "작업 {id}의 상태는 {status}입니다.",
    receipt:
      "서버에서 키를 발급했을 수 있지만 수신 여부를 확인할 수 없습니다. 새로 발급하기 전에 확인하세요.",
    matchCreated:
      "감사 로그에서 키 이름, 서비스 계정과 생성 시각을 대조하세요.",
    matchRotated:
      "감사 로그의 {field} 필드에서 기존 키 ID를 찾으세요. 해당 기록의 대상 ID가 새 키 ID입니다.",
    addMissing: "파일이 누락되었습니다. {option} 옵션으로 추가하세요.",
    backupFirst: "첫 백업을 만듭니다.",
    backupConfirm:
      "보존 정책을 확정하려면 {option} 옵션에 미리보기 토큰을 지정하세요.",
    previewInvalid:
      "서버가 잘못된 보존 기간 미리보기를 반환했습니다. 서버 주소를 확인하고 {command} 명령을 다시 실행하세요.",
    pressure:
      "{fields} 값으로 0보다 크고 100 이하인 백분율이나 off를 지정하세요. full avg10 값이 한도 이상이면 새 작업은 대기합니다.",
    shortageMinutes:
      "{field} 값은 5분에서 1440분 사이로 설정하며 0으로 설정하면 제한이 해제됩니다. 자원 부족으로 이 시간 동안 어떤 작업도 시작하지 못하면 새 작업을 거부합니다.",
  }),
  es: () => ({
    pickKeys: "Usa {keys} y Enter o escribe un número",
    pickDownload: "Elige un documento para descargar",
    pickTarget: "Elige un elemento",
    deleteTarget: "¿Eliminar {target}? No se puede deshacer.",
    cannotUndo: "No se puede deshacer.",
    signInSource: "Proveedor de acceso",
    signInSourceId: "ID en el proveedor",
    email: "Correo electrónico",
    publicAddress: "Dirección pública",
    plannedAction: "Acción",
    empty: "Ninguno",
    manual: "Introducir un ID",
    next: "Ver más",
    keyInUse: "En uso. No se puede eliminar.",
    planHelp:
      "En la terminal, omita {option} para revisar el plan y escriba y para aplicarlo.",
    retentionQuestion: "¿Aplicar estos ajustes de conservación?",
    approvalHelp:
      "En la terminal, omite --approval para revisar y escribe y para aplicar.",
    archiveHelp:
      "En la terminal, omite --approval y escribe el nombre exacto del archivo para restaurarlo.",
    pickHelp:
      "En la terminal, omite el ID y elige con las flechas arriba y abajo y Enter. Esc cancela.",
    deniedList: "Sin permiso para ver la lista. Introduce un ID.",
    untitled: "Sin título",
    hostnameUnproven:
      "No se puede cambiar ni restaurar el nombre del servidor. Falta verificar la configuración de inicio de sesión actual.",
    hostnameInput:
      "Introduzca el nuevo origen HTTPS con el puerto si no es el predeterminado. La entrada se oculta.",
    hostnamePlan:
      "Cambio de {current} a {target}. Compruebe el DNS, el certificado y los retornos OIDC de ambos nombres si procede.",
    hostnamePrevious: "Se sustituirá o eliminará el origen guardado {origin}.",
    hostnameOwner:
      "Antes de {time}, abra {origin} desde la red prevista. Acceda como el mismo propietario con cada método en sesiones privadas separadas. Luego abra la dirección GET.",
    hostnameType: "Para aprobar, escriba {word}",
    returnSafety:
      "Usa una terminal privada de root sin grabación. Para OIDC, desactiva antes el registro de cuerpos, consultas, cabeceras y respuestas en el perímetro.",
    returnChoice:
      "Escribe {policy} para recuperar la política de acceso anterior o {retained} para recuperar el secreto OIDC anterior confirmado. La entrada está oculta. Ctrl+C cancela antes de aprobar.",
    returnOwner:
      "Introduce el ID de un propietario activo registrado con el proveedor OIDC de destino.",
    returnPairing:
      "En una ventana privada, abre /login/recovery/ en el sitio público de confianza. Verifica el host y el puerto HTTPS antes de introducir el código de un solo uso. Comprueba la dirección del proveedor antes de iniciar sesión.",
    returnApprove:
      "Tras {choice}, el método de acceso será {mode}. Para aprobar, escribe exactamente {word}",
    returnCancelled:
      "Se canceló o se agotó el tiempo. Inicia una nueva revisión para reintentar.",
    returnDone:
      "Restauración completada. Prueba un nuevo inicio de sesión como propietario en una ventana privada.",
    oidcHelp:
      "Consulta OIDC con status. En la terminal, usa confirm para aprobar un nuevo inicio de sesión del propietario o discard para borrar la copia local anterior.",
    oidcSignIn:
      "Inicia sesión ahora como {owner} con OIDC en una ventana privada y pulsa Enter en cinco minutos.",
    oidcApprove: "¿Confirmar el secreto OIDC actual con este inicio de sesión?",
    oidcDiscard: "¿Borrar solo la copia local anterior?",
    oidcLeak:
      "Si se filtra un secreto, revócalo de inmediato en el proveedor. Elimina la copia local guardada.",
    oidcConfirmed: "Secreto OIDC actual confirmado.",
    oidcUnconfirmed: "Secreto OIDC actual sin confirmar.",
    oidcRetained: "Se guarda el secreto anterior desde {since}.",
    oidcEmpty: "No se guarda ningún secreto anterior.",
    listOneOffSources:
      "Muestra las fuentes de conversiones individuales, primero las más recientes.",
    sourceFileName: "Busca por nombre o ruta de archivo.",
    sourceProject: "Busca por nombre o ID del proyecto.",
    sourceDate: "Filtra por fecha de creación en UTC.",
    jobDownload: "Descarga los resultados de un trabajo.",
    showOutputRetention:
      "Muestra cuánto tiempo se conservan los resultados del proyecto.",
    outputHours: "Indica el plazo de conservación en horas.",
    immediateCleanup:
      "Con latest, elimina el resultado anterior cuando se complete con éxito un trabajo posterior.",
    jobBundle: "Guarda el original y los resultados en un solo archivo ZIP.",
    planRetention:
      "Revisa el efecto de acortar los plazos de los resultados o las fuentes existentes.",
    applyRetention: "Acorta solo los plazos revisados.",
    reviewedPlanHash:
      "Usa planHash de la vista previa para aplicar los cambios revisados.",
    usage: "Uso",
    commands: "Comandos",
    options: "Opciones",
    global: "Opciones globales",
    arguments: "Argumentos",
    example: "Ejemplo",
    help: "Mostrar ayuda",
    version: "Mostrar versión",
    required: "obligatorio",
    default: "predeterminado",
    choices: "valores",
    confirm: "Confirmar",
    beforeRetry: "Comprueba el estado antes de reintentar.",
    secret: "Secreto",
    logout: "La clave sigue activa en el servidor. Revócala con {command}.",
    stdin: "Redirige la entrada estándar y cierra el flujo.",
    target: "Elige una ruta de archivo nueva.",
    network: "Conexión fallida o interrumpida.",
    rate: "Demasiadas solicitudes. Espera y vuelve a intentarlo.",
    reuse: "Reutiliza la misma clave para la misma solicitud.",
    retention:
      "Indica los tres límites para la vista previa. Omítelos para ver la política actual.",
    setLimits:
      "Indica los tres límites antes de {command}. Confirma con {token} si se requiere.",
    ownerLimit: "Solo el propietario puede flexibilizar un límite.",
    samePreview: "Repite las mismas opciones de la vista previa.",
    permission:
      "Usa sudo en el servidor. Los secretos deben estar en archivos privados normales de root o del usuario que ejecuta el comando.",
    zero: "0 conserva solo copias protegidas.",
    terminal:
      "Se necesita un terminal interactivo. Usa {option} para revisar la configuración.",
    get: "Usa el nombre con puntos o la variable de entorno.",
    review:
      "Revisa cambios, servicios afectados, avisos e ID de aprobación sin aplicar nada.",
    optional: "opcional",
    exit: "Salir",
    back: "Volver",
    invalidList: "Comillas sin cerrar o barra inversa al final.",
    hyphen: "Los valores no pueden empezar con guion.",
    url: "Usa una URL sin usuario ni contraseña.",
    https: "Usa HTTPS. HTTP solo se permite en la interfaz de bucle local.",
    path: "Usa otra carpeta de salida con ruta fija.",
    missing: "Indica el argumento obligatorio {option}.",
    checkHelp: "Argumentos incorrectos. Consulta la sintaxis con {command}.",
    one: "Indica exactamente una de estas opciones: {options}.",
    atLeast: "Indica al menos una de estas opciones: {options}.",
    requires: "Usa {option} solo junto con {required}.",
    choicesFor: "Elige uno de estos valores para {option}: {values}.",
    fieldUpdate: "Modifica al menos un campo. No combines {set} y {clear}.",
    usersCreate:
      "Para acceder con contraseña, indica {login} y {password}. Para el acceso externo, indica {subject}.",
    issueKey:
      "Omite {expires} para que la clave no caduque. Solo se mostrará una vez en la salida estándar.",
    png: "El valor predeterminado es 150 DPI para PNG. Para cambiar el tamaño, elige solo una opción entre {options}.",
    pngSize:
      "Usa como máximo una opción de tamaño PNG ({options}) con un entero positivo válido.",
    pngTarget: "Para ajustar el tamaño del PNG, indica {option}.",
    engine: "El motor predeterminado es LuaLaTeX.",
    keyUnreadable:
      "No se pudo leer la clave de administración guardada. Vuelve a guardarla con {command}.",
    keyPowerShell:
      "Windows PowerShell no pudo guardar ni leer la clave de administración. Comprueba que {program} funciona en este equipo o define la clave en {variable}.",
    noCredential: "No hay clave de administración. Guarda una con {command}.",
    origin:
      "El origen de la API de administración no es de confianza. Revisa la URL y los orígenes permitidos en {variable}.",
    logoutFailed:
      "No se pudo borrar la clave de administración guardada. Comprueba los permisos del archivo y repite {command}.",
    operationFailed: "La operación falló. Consulta su estado con {command}.",
    unconfirmed:
      "Se desconoce el resultado. Ejecuta {command} antes de reintentar.",
    invalidId: "Indica un valor válido para {field}.",
    artifact: "Usa la ruta relativa del archivo que muestra {command}.",
    emptyDownload:
      "La descarga está vacía. Comprueba si el archivo sigue disponible.",
    apiDenied:
      "Acceso denegado. Revisa la clave de administración, el rol, los permisos y la configuración de Cloudflare Access.",
    apiInvalid:
      "El servidor devolvió un valor no válido para {field}. Revisa la dirección del servidor y el estado de la operación.",
    run: "Ejecuta {command}.",
    retryStatus: "Revisa el código de error y el estado antes de reintentar.",
    checkJob:
      "Consulta el trabajo con {command}. Su último estado conocido era {status}.",
    replay:
      "No se pudo confirmar el envío. Repite {command} con los mismos datos y opciones antes de que pasen 24 horas desde el envío.",
    retryLookup:
      "Si no puedes consultar el estado, repite {command} con las mismas opciones en las 24 horas siguientes al envío.",
    draftRetry:
      "Se desconoce el resultado. Repite el mismo comando de borrador con {option} {key} en 24 horas.",
    accepted:
      "Se aceptó el trabajo {id}. Consulta su estado antes de reenviarlo.",
    interrupted:
      "La operación local se interrumpió. Revisa el estado del trabajo antes de reenviarlo.",
    auditKey:
      "Con una clave de administración activa, consulta las entradas recientes con {command}.",
    replaceKey:
      "Verifica la nueva clave con {verify}, revócala con {revoke} y emite otra con {create}.",
    rejected:
      "La API de administración rechazó la solicitud. Revisa el código de error y el estado antes de reintentar.",
    env: "Se sigue usando la clave de {variable}.",
    timeout: "Se agotó el tiempo de espera.",
    jobRunning:
      "El trabajo no se canceló en el servidor. Compruébalo con {status} o cancélalo con {cancel}.",
    manage: "Gestiona esta instalación con {manager}.",
    missingFile: "Añade al proyecto el archivo que falta, {path}.",
    fileLimit: "Reduce el tamaño de {path} a {limit} o menos.",
    projectLimit:
      "Reduce el total de archivos del proyecto a un máximo de {limit} bytes.",
    regular: "Usa un archivo normal en {path} en vez de un enlace simbólico.",
    texRequired: "Añade al menos un archivo .tex al proyecto.",
    input: "Indica una carpeta de proyecto o un ZIP no vacío.",
    pdfPath: "Elige un archivo de salida que termine en .pdf.",
    badPdf: "No se recibió un PDF válido. Revisa el registro de renderizado.",
    previewRange: "Elige una página del PDF para {option}.",
    verify:
      "Falló la verificación del tamaño o SHA256. Descarga el archivo de nuevo.",
    unsafePaths:
      "El servidor devolvió rutas inseguras o duplicadas. Revisa los archivos de salida.",
    downloadLimit:
      "Revisa la lista de archivos. Cada descarga admite 1 GiB y 10 000 entradas como máximo.",
    previewCount: "Solicita como máximo 100 páginas de vista previa.",
    noPreview:
      "La vista previa no está disponible. Revisa las páginas y tamaños generados.",
    noSvg:
      "Esta conexión no admite reintentar solo el SVG. Repite todo el trabajo.",
    pngPages: "Para ajustar el PNG, indica {pages} y omite {pdf}.",
    markFinal:
      "Conserva sin caducidad los resultados del trabajo de esta revisión.",
    unmarkFinal:
      "Restablece la fecha de caducidad original, que puede haber pasado.",
    selection: "Usa la revisión de selección devuelta por {command}.",
    confirmUrl: "Confirma la URL de destino antes de copiar la clave.",
    licenseName: "Indica el nombre de la licencia.",
    licenseFile: "Indica un archivo de licencia UTF-8 de hasta 64 KiB.",
    cursor: "Usa {field} de la página anterior.",
    connect:
      "Abre una terminal o consulta las opciones de conexión con {command}.",
    localMcp: "Ejecuta {command} para iniciar MCP localmente por stdio.",
    retrySvg: "Reintenta solo generar el SVG.",
    trustUrl:
      "El destino no es de confianza. Revisa la URL antes de enviar credenciales.",
    noReply:
      "El servidor no confirmó el trabajo. Comprueba su estado antes de reenviarlo.",
    json: "Escribe los resultados JSON en stdout y los diagnósticos JSONL en stderr.",
    format:
      "Elige text para tablas o json para obtener la misma salida que {option}.",
    clearEmail: "Elimina el correo actual.",
    entrypoint:
      "Indica la ruta relativa del archivo TeX principal, por ejemplo {file}.",
    saveAdmin: "Guarda la clave de administración desde la entrada estándar.",
    removeAdmin: "Elimina la clave de administración de este dispositivo.",
    disableAccount: "Desactiva la cuenta.",
    enableAccount: "Reactiva la cuenta.",
    listUsers: "Lista o busca usuarios.",
    scopedKey: "Emite una clave API con los permisos indicados.",
    jobs: "Lista y filtra trabajos.",
    jobDetails: "Muestra el trabajo y sus archivos disponibles.",
    inputDownload: "Descarga el ZIP de entrada o elige un archivo con --file.",
    includeInput: "Incluye el ZIP de entrada con los resultados.",
    inputGrant:
      "Para descargar los archivos de entrada necesitas un permiso aparte e indicar el motivo con --reason.",
    download: "Descarga un archivo de salida o el archivo comprimido completo.",
    maintenance: "Comprueba si el modo de mantenimiento está activo.",
    worker: "Muestra el estado del proceso de trabajo y del renderizado.",
    auditList: "Lista y filtra registros de auditoría por página.",
    settings: "Muestra los ajustes actuales, su origen y restricciones.",
    texClear: "Borra el país configurado para TeX.",
    texPolicy:
      "Configura la frecuencia de actualización y la política de seguridad.",
    texHistory:
      "Muestra motivos y resultados de las últimas 50 operaciones de TeX.",
    packages: "Lista o busca paquetes TeX instalados.",
    fonts: "Lista o busca fuentes disponibles.",
    language: "Indica uno o más ID de colección de {command}.",
    token: "Usa el token de la vista previa de {command}.",
    providerEmail: "Indica el correo comunicado por el proveedor de identidad.",
    positive: "Asigna a {option} un entero positivo.",
    outputStatus:
      "Usa {option} para ver en {field} los modos configurado y efectivo, los límites aplicados y la última comprobación.",
    admission:
      "{field} muestra las últimas condiciones de inicio, medidas, límites y espera. {fresh} vale false si el proceso está detenido o renderizando.",
    shortage:
      "{field} indica si el límite automático de nuevos trabajos está configurado y activo.",
    health:
      "{field} separa servicios, Docker, admisión e inicio del renderizado. Consulta {metrics} para saber si hay métricas.",
    waiting:
      "{field} indica las tareas pendientes, el motivo y cuándo termina la espera más larga.",
    states:
      "{idle} es una parada normal. {waiting} dura hasta recuperar recursos y {unknown} indica falta de datos actuales.",
    autoUpdate:
      "Usa {on} con {latest} para actualizaciones diarias o {off} para las manuales.",
    date: "Indica {option} en formato ISO 8601.",
    userId: "Indica el ID de usuario.",
    apiKeyId: "Indica el ID de la clave API de renderizado.",
    dpi: "Define la resolución de {artifact} en DPI.",
    width: "Define el ancho de {artifact} en píxeles.",
    height: "Define el alto de {artifact} en píxeles.",
    longEdge: "Define el lado largo de {artifact} en píxeles.",
    texRefresh:
      "Busca avisos de seguridad firmados y actualizaciones programadas de TeX.",
    schema:
      "Muestra tipo, intervalo, valor predeterminado y ámbito de cada ajuste.",
    applySettings: "Aplica los ajustes revisados.",
    serverStatus:
      "Consulta tareas pendientes, servicios, credenciales ausentes, avisos y modo de salida sin iniciar servicios.",
    recover: "Completa o deshaz un cambio de configuración interrumpido.",
    ingressPolicy:
      "Define la política de actualización automática de HTTPS. Este comando no modifica Nginx.",
    ingressManaged:
      "El instalador gestiona HTTPS. Las actualizaciones automáticas están activadas.",
    ingressDisabled:
      "Las actualizaciones automáticas de HTTPS están desactivadas.",
    ingressConfirm:
      "Confirma una vez con adopt para que el instalador gestione HTTPS.",
    ingressUnmanaged:
      "HTTPS no cumple los requisitos o no se pudo verificar quién lo gestiona.",
    backupPolicy:
      "Revisa y confirma la política inicial de eliminación de copias.",
    prepareOwner:
      "Prepara a un propietario existente para otro método de acceso. Sin {approval} solo se muestra una vista previa.",
    setOption: "Cambia un ajuste. Repite para cambiar otros.",
    resetOption:
      "Restablece un valor predeterminado. Repite para otros ajustes.",
    patch: "Lee los cambios de un objeto JSON.",
    secretInput: "Proporciona los secretos en un único documento JSON privado.",
    approvalKey:
      "En la configuración inicial, indica {file} o incluye {field} en el JSON privado.",
    nonRoot: "Indica con {option} una cuenta existente distinta de root.",
    initial: "Usa {option} solo en la configuración inicial.",
    privateLogin: "Lee la credencial del propietario de un archivo privado.",
    tls: "Indica certificado y clave HTTPS para la configuración inicial o cambios de acceso externo.",
    serverFormat:
      "El formato predeterminado json devuelve un objeto JSON. Elige text para ver tablas.",
    approval:
      "Para aplicar el cambio, indica con {option} el ID de aprobación de la vista previa.",
    reason: "Indica {option} en una línea de 1 a 500 caracteres.",
    reasonScope: "Usa {option} solo en cambios de existing o ingress.",
    secretOnly: "Usa {option} para cambiar solo el secreto del cliente OIDC.",
    moreHelp: "Añade {option} al comando para ver sus opciones y un ejemplo.",
    limitBytes: "Limita el total de bytes de las copias de seguridad.",
    randomKey:
      "Usa para {field} 32 bytes aleatorios en hexadecimal en minúsculas.",
    unknownSetting:
      "Ajuste desconocido. Busca el nombre con {list} o {schema}.",
    invalidType: "El tipo de {name} es incorrecto. Compruébalo con {command}.",
    scope:
      "Revisa {option}. Usa existing si ya está instalado e initial para la primera configuración.",
    secretSize: "Limita el JSON privado a 600 KiB.",
    secretFields: "Quita los campos no admitidos del JSON privado.",
    setupFirst: "Completa primero la configuración inicial con {command}.",
    resumeSetup:
      "Se interrumpió la configuración. Repite {command} con los datos originales.",
    recovery:
      "Se interrumpió la configuración. Comprueba el estado con {status} antes de ejecutar {recover}.",
    image:
      "En la configuración inicial usa {setting} o el ID SHA256 de una imagen local preparada.",
    inventory:
      "Esta versión no muestra los ajustes efectivos. Actualiza el servidor primero.",
    outputModes: "Elige un modo para {setting} entre {modes}.",
    autoStorage:
      "El modo automático prueba primero un volumen ext4 administrado y después cuotas de proyecto en ext4 o XFS.",
    storage:
      "Selecciona {modes} explícitamente. Los límites compartidos pueden ofrecer solo protección parcial o supervisión.",
    changeMode:
      "Revisa el modo con {preview} y aplícalo con {apply}. Comprueba el modo efectivo y la protección con {status}.",
    install: "Instala los paquetes necesarios ({packages}).",
    rootCommands:
      "Como root, detén el proceso con {stop}, reinicia el almacenamiento con {restart} y restaura el proceso con {start}.",
    scopeDefault:
      "El valor predeterminado es existing en servidores instalados e initial en los nuevos.",
    login: "Indica el nombre de acceso con contraseña.",
    lan: "Indica la invitación LAN al iniciar la configuración o cambiar el acceso externo.",
    candidate:
      "Instala esta versión candidata durante la configuración inicial.",
    backupDays: "Indica cuántos días conservar las copias.",
    backupCount: "Indica el máximo de copias que se conservarán.",
    ownerId:
      "Indica el ID de un propietario activo y las credenciales del método elegido.",
    method: "Elige el método de acceso que se preparará.",
    pipeSecrets: "Envía el JSON privado por una tubería a {option}.",
    resumeRelease:
      "Reanuda con la versión y la cuenta de despliegue originales.",
    resumeImage: "Reanuda con la imagen de ejecución preparada al inicio.",
    migration:
      "Mantén la instalación actual. No se admite cambiar entre Cloudflare y Standalone.",
    retentionSet:
      "La retención ya está configurada. Cámbiala en la web de administración o con {command}.",
    runtime:
      "Se prepara y verifica el primer entorno TeX. Puede tardar unos minutos.",
    space: "Libera al menos 5 GiB en {path} y repite la configuración.",
    untrusted:
      "La ruta {path} no es de confianza. Revisa propietario y permisos.",
    state:
      "Se encontraron datos de una instalación previa o incompleta. Consulta la recuperación con {command}.",
    staged: "Reanuda con la versión preparada {version}.",
    rc: "La versión candidata instalada requiere {option}.",
    package: "Instala el paquete {package} correspondiente antes de continuar.",
    platform:
      "Ejecuta la configuración del servidor en un sistema con {requirements}.",
    sudo: "En Debian o Ubuntu ejecuta {command} con sudo desde la instalación del sistema.",
    releaseFailed:
      "Falló la descarga de la versión. Revisa la conexión HTTPS y reintenta.",
    mismatch:
      "No se pudo verificar la versión instalada de {component}. Revisa la instalación antes de reintentar.",
    wizard: "Abre el asistente en modo {scope}.",
    interface: "Elige 1 para la terminal o 2 para el navegador.",
    confirmSetup: "Escribe {word} para aplicar.",
    interfaceHelp:
      "Usa {web} para el navegador o {cui} para la terminal. Usa {plan} para previsualizar sin cambios.",
    agentConnect:
      "Comprueba el servicio con {status} o regístralo con {connect}. Añade {rotate} para sustituir la clave.",
    agentStop:
      "Usa {stop} para detener y desactivar el servicio o {retire} para revocar antes la clave. Usa {skip} para omitir la configuración.",
    skipped:
      "Se omitió la configuración de conexión. Puedes activarla después.",
    delivery:
      "Proporciona los ajustes de notificaciones con {stdin}. Usa {test} para enviar una prueba o {disable} para desactivar el envío.",
    leak: "Si se filtra la clave de firma, un propietario debe revocarla de inmediato en la administración del sistema. Sus tickets activos quedarán invalidados.",
    ingress:
      "Usa {option} para cambiar HTTPS y el acceso de red en una instalación Standalone existente.",
    ack: "Lista los puntos de recuperación con {status}. Ejecuta {command} solo tras comprobar versión, acceso y renderizado.",
    ackEffect:
      "La confirmación permite el borrado automático y nuevas actualizaciones.",
    restore: "Si se interrumpe la restauración, ejecuta {command}.",
    relay:
      "Comprueba el relé HTTPS con {status}, actívalo con {enable} o desactívalo con {disable}.",
    account: "Elige una cuenta de despliegue existente distinta de root.",
    prepare:
      "Se prepararán la versión firmada {version}, paquetes del sistema, rutas de Node.js, cuentas de servicio y Docker sin root.",
    advisory:
      "La imagen TeX en uso está afectada. Consulta los avisos de seguridad de {ids}.",
    operation: "El ID de la operación es {id}.",
    operationState: "El estado de la operación {id} es {status}.",
    receipt:
      "Puede que el servidor haya emitido una clave sin confirmar su entrega. Compruébalo antes de emitir otra.",
    matchCreated:
      "Compara nombre de clave, cuenta de servicio y fecha de creación en el registro de auditoría.",
    matchRotated:
      "Busca el ID original en el campo {field} de la auditoría. El ID de destino identifica la nueva clave.",
    addMissing: "Faltan archivos. Añádelos con {option}.",
    backupFirst: "Crea la primera copia de seguridad.",
    backupConfirm:
      "Indica el token de la vista previa con {option} para confirmar la política de conservación.",
    previewInvalid:
      "La vista previa del periodo de conservación no es válida. Comprueba la dirección del servidor y vuelve a ejecutar {command}.",
    pressure:
      "Para {fields}, indica un porcentaje mayor que 0 y de hasta 100, u off. Los trabajos nuevos esperan mientras full avg10 alcance o supere el límite.",
    shortageMinutes:
      "Configura {field} entre 5 y 1440 minutos, o usa 0 para desactivarlo. Se rechazan los trabajos nuevos si la falta de recursos impide iniciar cualquier trabajo durante ese tiempo.",
  }),
  pt: () => ({
    pickKeys: "Use {keys} e Enter ou digite um número",
    pickDownload: "Escolha um documento para baixar",
    pickTarget: "Escolha um item",
    deleteTarget: "Excluir {target}? Não é possível desfazer.",
    cannotUndo: "Não é possível desfazer.",
    signInSource: "Provedor de login",
    signInSourceId: "ID no provedor",
    email: "Email",
    publicAddress: "Endereço público",
    plannedAction: "Ação",
    empty: "Nenhum",
    manual: "Inserir um ID",
    next: "Ver mais",
    keyInUse: "Em uso. Não é possível remover.",
    planHelp:
      "No terminal, omita {option} para rever o plano e digite y para aplicar.",
    retentionQuestion: "Aplicar estas configurações de retenção?",
    approvalHelp:
      "No terminal, omita --approval para revisar e digite y para aplicar.",
    archiveHelp:
      "No terminal, omita --approval e digite o nome exato do arquivo para restaurar.",
    pickHelp:
      "No terminal, omita o ID e escolha com as setas para cima e para baixo e Enter. Esc cancela.",
    deniedList: "Sem permissão para listar. Digite um ID.",
    untitled: "Sem título",
    hostnameUnproven:
      "Não é possível alterar ou restaurar o nome do servidor. A configuração de login atual ainda não foi verificada.",
    hostnameInput:
      "Insira a nova origem HTTPS com a porta se não for a padrão. A entrada fica oculta.",
    hostnamePlan:
      "Mudar de {current} para {target}. Verifique o DNS, o certificado e os retornos OIDC aplicáveis de ambos os nomes.",
    hostnamePrevious: "A origem salva {origin} será substituída ou removida.",
    hostnameOwner:
      "Até {time}, abra {origin} na rede prevista. Entre como o mesmo proprietário com cada método em sessões privadas separadas. Depois abra o endereço GET.",
    hostnameType: "Para aprovar, digite {word}",
    returnSafety:
      "Use um terminal privado de root sem gravação. Para OIDC, desative antes o registro de corpos, consultas, cabeçalhos e respostas na borda.",
    returnChoice:
      "Digite {policy} para restaurar a política de login anterior ou {retained} para restaurar o segredo OIDC anterior confirmado. A entrada fica oculta. Ctrl+C cancela antes da aprovação.",
    returnOwner:
      "Digite o ID de um proprietário ativo registrado no provedor OIDC de destino.",
    returnPairing:
      "Em uma janela privada, abra /login/recovery/ no site público confiável. Confira o host e a porta HTTPS antes de inserir o código de uso único. Confira o endereço do provedor antes de entrar.",
    returnApprove:
      "Após {choice}, o login será por {mode}. Para aprovar, digite exatamente {word}",
    returnCancelled:
      "Operação cancelada ou tempo esgotado. Inicie uma nova revisão para tentar de novo.",
    returnDone:
      "Restauração concluída. Teste um novo login como proprietário em uma janela privada.",
    oidcHelp:
      "Consulte o OIDC com status. No terminal, use confirm para aprovar um novo login do proprietário ou discard para excluir a cópia local anterior.",
    oidcSignIn:
      "Entre agora como {owner} com OIDC em uma janela privativa e pressione Enter em até cinco minutos.",
    oidcApprove: "Confirmar o segredo OIDC atual com este login?",
    oidcDiscard: "Excluir apenas a cópia local anterior?",
    oidcLeak:
      "Se um segredo vazar, revogue-o imediatamente no provedor. Exclua a cópia local armazenada.",
    oidcConfirmed: "Segredo OIDC atual confirmado.",
    oidcUnconfirmed: "Segredo OIDC atual não confirmado.",
    oidcRetained: "Segredo anterior guardado desde {since}.",
    oidcEmpty: "Nenhum segredo anterior guardado.",
    listOneOffSources:
      "Liste as fontes de conversões avulsas, das mais recentes para as mais antigas.",
    sourceFileName: "Pesquise pelo nome ou caminho do arquivo.",
    sourceProject: "Pesquise pelo nome ou ID do projeto.",
    sourceDate: "Filtre pela data de criação em UTC.",
    jobDownload: "Baixe os resultados de uma tarefa.",
    showOutputRetention:
      "Veja por quanto tempo os resultados do projeto são mantidos.",
    outputHours: "Defina o prazo de retenção em horas.",
    immediateCleanup:
      "Com latest, exclua o resultado anterior quando uma tarefa posterior for concluída com sucesso.",
    jobBundle: "Salve o original e os resultados em um único arquivo ZIP.",
    planRetention:
      "Confira o efeito de reduzir os prazos dos resultados ou das fontes existentes.",
    applyRetention: "Reduza apenas os prazos revisados.",
    reviewedPlanHash:
      "Use planHash da prévia para aplicar as alterações revisadas.",
    usage: "Uso",
    commands: "Comandos",
    options: "Opções",
    global: "Opções globais",
    arguments: "Argumentos",
    example: "Exemplo",
    help: "Mostrar ajuda",
    version: "Mostrar versão",
    required: "obrigatório",
    default: "padrão",
    choices: "valores",
    confirm: "Confirmar",
    beforeRetry: "Confira o estado antes de tentar de novo.",
    secret: "Segredo",
    logout: "A chave continua válida no servidor. Revogue com {command}.",
    stdin: "Redirecione a entrada padrão e feche o fluxo.",
    target: "Escolha um novo caminho de arquivo.",
    network: "Falha ou interrupção na conexão.",
    rate: "Muitas solicitações. Aguarde e tente novamente.",
    reuse: "Reutilize a mesma chave para a mesma solicitação.",
    retention:
      "Informe os três limites para a prévia. Omita todos para ver a política atual.",
    setLimits:
      "Informe os três limites antes de {command}. Se necessário, confirme com {token}.",
    ownerLimit: "Só o proprietário pode flexibilizar um limite.",
    samePreview: "Repita as mesmas opções da prévia.",
    permission:
      "Use sudo no servidor. Os segredos devem estar em arquivos comuns privados do root ou de quem executa o comando.",
    zero: "0 mantém apenas backups protegidos.",
    terminal:
      "É necessário um terminal interativo. Use {option} para conferir a configuração.",
    get: "Use o nome com pontos ou a variável de ambiente.",
    review:
      "Confira mudanças, serviços afetados, avisos e ID de aprovação sem aplicar.",
    optional: "opcional",
    exit: "Sair",
    back: "Voltar",
    invalidList: "Aspas abertas ou barra invertida no fim.",
    hyphen: "Os valores não podem começar com hífen.",
    url: "Use uma URL sem usuário nem senha.",
    https: "Use HTTPS. HTTP só é permitido no loopback.",
    path: "Use uma pasta de saída separada com caminho fixo.",
    missing: "Informe o argumento obrigatório {option}.",
    checkHelp: "Argumentos inválidos. Confira a sintaxe com {command}.",
    one: "Especifique apenas uma destas opções: {options}.",
    atLeast: "Informe pelo menos uma destas opções: {options}.",
    requires: "Use {option} somente com {required}.",
    choicesFor: "Escolha um destes valores para {option}: {values}.",
    fieldUpdate: "Altere pelo menos um campo. Não combine {set} e {clear}.",
    usersCreate:
      "Para entrar com senha, informe {login} e {password}. Para acesso externo, informe {subject}.",
    issueKey:
      "Omita {expires} para a chave não expirar. Ela aparece uma única vez na saída padrão.",
    png: "O padrão do PNG é 150 DPI. Para alterar o tamanho, escolha apenas uma opção entre {options}.",
    pngSize:
      "Use no máximo uma opção de tamanho PNG ({options}) com um inteiro positivo válido.",
    pngTarget: "Para definir o tamanho do PNG, informe {option}.",
    engine: "O mecanismo padrão é LuaLaTeX.",
    keyUnreadable:
      "Não foi possível ler a chave administrativa salva. Salve-a novamente com {command}.",
    keyPowerShell:
      "O Windows PowerShell não conseguiu salvar nem ler a chave administrativa. Verifique se {program} funciona neste computador ou defina a chave em {variable}.",
    noCredential: "Não há chave de administração. Salve uma com {command}.",
    origin:
      "A origem da API administrativa não é confiável. Verifique a URL e as origens permitidas em {variable}.",
    logoutFailed:
      "Não foi possível excluir a chave administrativa salva. Confira as permissões do arquivo e repita {command}.",
    operationFailed: "A operação falhou. Confira o estado com {command}.",
    unconfirmed:
      "O resultado é desconhecido. Execute {command} antes de tentar novamente.",
    invalidId: "Informe um valor válido para {field}.",
    artifact: "Use o caminho relativo do arquivo indicado por {command}.",
    emptyDownload:
      "O download veio vazio. Confira se o arquivo ainda está disponível.",
    apiDenied:
      "Acesso negado. Confira a chave administrativa, a função, os escopos e as configurações do Cloudflare Access.",
    apiInvalid:
      "O servidor retornou um valor inválido para {field}. Confira o endereço do servidor e o estado da operação.",
    run: "Execute {command}.",
    retryStatus:
      "Confira o código de erro e o estado antes de tentar novamente.",
    checkJob:
      "Confira o trabalho com {command}. O último estado conhecido era {status}.",
    replay:
      "Não foi possível confirmar o envio. Repita {command} com os mesmos dados e opções em até 24 horas após o envio.",
    retryLookup:
      "Se o estado não estiver disponível, repita {command} com as mesmas opções em até 24 horas após o envio.",
    draftRetry:
      "Resultado desconhecido. Repita o mesmo comando de rascunho com {option} {key} em até 24 horas.",
    accepted: "O trabalho {id} foi aceito. Confira o estado antes de reenviar.",
    interrupted:
      "A operação local foi interrompida. Confira o estado do trabalho antes de reenviar.",
    auditKey:
      "Use uma chave administrativa ativa para consultar os registros recentes com {command}.",
    replaceKey:
      "Verifique a nova chave com {verify}, revogue-a com {revoke} e emita outra com {create}.",
    rejected:
      "A API administrativa rejeitou a solicitação. Confira o código de erro e o estado antes de tentar novamente.",
    env: "A chave de {variable} continua em uso.",
    timeout: "O tempo de espera se esgotou.",
    jobRunning:
      "O trabalho não foi cancelado no servidor. Confira com {status} ou cancele com {cancel}.",
    manage: "Gerencie esta instalação com {manager}.",
    missingFile: "Adicione ao projeto o arquivo ausente {path}.",
    fileLimit: "Reduza o tamanho de {path} para {limit} ou menos.",
    projectLimit:
      "Reduza o tamanho total dos arquivos do projeto para até {limit} bytes.",
    regular: "Use um arquivo comum em {path} em vez de um link simbólico.",
    texRequired: "Adicione pelo menos um arquivo .tex ao projeto.",
    input: "Informe uma pasta de projeto ou um ZIP não vazio.",
    pdfPath: "Escolha um arquivo de saída com extensão .pdf.",
    badPdf: "Não foi recebido um PDF válido. Confira o log de renderização.",
    previewRange: "Escolha uma página do PDF para {option}.",
    verify:
      "A verificação do tamanho ou SHA256 falhou. Baixe o arquivo novamente.",
    unsafePaths:
      "O servidor retornou caminhos inseguros ou repetidos. Confira os arquivos de saída.",
    downloadLimit:
      "Confira a lista de arquivos. Cada download permite até 1 GiB e 10 000 itens.",
    previewCount: "Solicite até 100 páginas de prévia.",
    noPreview:
      "A prévia não está disponível. Confira as páginas e os tamanhos gerados.",
    noSvg:
      "Esta conexão não permite repetir apenas o SVG. Repita o trabalho inteiro.",
    pngPages: "Para ajustar o PNG, informe {pages} e omita {pdf}.",
    markFinal:
      "Guarde os resultados do trabalho desta revisão sem prazo de validade.",
    unmarkFinal: "Restaure a validade original, que pode já ter expirado.",
    selection: "Use a revisão da seleção retornada por {command}.",
    confirmUrl: "Confirme a URL de destino antes de copiar a chave.",
    licenseName: "Informe o nome da licença.",
    licenseFile: "Informe um arquivo de licença UTF-8 de até 64 KiB.",
    cursor: "Use {field} da página anterior.",
    connect: "Abra um terminal ou consulte as opções de conexão com {command}.",
    localMcp: "Execute {command} para iniciar o MCP localmente via stdio.",
    retrySvg: "Repita apenas a geração do SVG.",
    trustUrl:
      "O destino não é confiável. Confira a URL antes de enviar credenciais.",
    noReply:
      "O servidor não confirmou o trabalho. Confira o estado antes de reenviar.",
    json: "Grave os resultados JSON em stdout e os diagnósticos JSONL em stderr.",
    format:
      "Escolha text para tabelas ou json para obter a mesma saída de {option}.",
    clearEmail: "Remova o e-mail atual.",
    entrypoint:
      "Informe o caminho relativo do arquivo TeX principal, por exemplo {file}.",
    saveAdmin: "Salve a chave administrativa da entrada padrão.",
    removeAdmin: "Remova a chave administrativa deste dispositivo.",
    disableAccount: "Desative a conta.",
    enableAccount: "Reative a conta.",
    listUsers: "Liste ou pesquise usuários.",
    scopedKey: "Emita uma chave de API com os escopos indicados.",
    jobs: "Liste e filtre trabalhos.",
    jobDetails: "Mostre o trabalho e os arquivos disponíveis.",
    inputDownload: "Baixe o ZIP de entrada ou selecione um arquivo com --file.",
    includeInput: "Inclua o ZIP de entrada nos resultados.",
    inputGrant:
      "Para baixar arquivos de entrada, obtenha uma permissão separada e informe o motivo com --reason.",
    download: "Baixe um arquivo de saída ou o pacote completo.",
    maintenance: "Confira se o modo de manutenção está ativo.",
    worker: "Mostre o estado do processo de trabalho e da renderização.",
    auditList: "Liste e filtre registros de auditoria por página.",
    settings: "Mostre as configurações atuais, suas origens e restrições.",
    texClear: "Remova o país configurado para TeX.",
    texPolicy:
      "Defina a frequência de atualização e a política de atualizações de segurança.",
    texHistory: "Mostre motivos e resultados das últimas 50 operações do TeX.",
    packages: "Liste ou pesquise pacotes TeX instalados.",
    fonts: "Liste ou pesquise fontes disponíveis.",
    language: "Informe um ou mais IDs de coleção de {command}.",
    token: "Use o token da prévia de {command}.",
    providerEmail: "Informe o e-mail fornecido pelo provedor de identidade.",
    positive: "Defina {option} como um inteiro positivo.",
    outputStatus:
      "Use {option} para ver em {field} os modos configurado e efetivo, os limites aplicados e a última verificação.",
    admission:
      "{field} mostra as últimas condições de início, medições, limites e espera. {fresh} é false quando o processo está parado ou renderizando.",
    shortage:
      "{field} mostra se o limite automático para novos trabalhos está configurado e ativo.",
    health:
      "{field} separa serviços, Docker, admissão e início da renderização. Veja em {metrics} se há métricas.",
    waiting:
      "{field} lista tarefas pendentes, motivos e o fim da espera mais longa.",
    states:
      "{idle} é uma parada normal. {waiting} dura até os recursos voltarem e {unknown} indica falta de dados atuais.",
    autoUpdate:
      "Use {on} com {latest} para atualizações diárias ou {off} para manuais.",
    date: "Informe {option} no formato ISO 8601.",
    userId: "Informe o ID do usuário.",
    apiKeyId: "Informe o ID da chave de API de renderização.",
    dpi: "Defina a resolução de {artifact} em DPI.",
    width: "Defina a largura de {artifact} em pixels.",
    height: "Defina a altura de {artifact} em pixels.",
    longEdge: "Defina o lado maior de {artifact} em pixels.",
    texRefresh:
      "Verifique avisos de segurança assinados e atualizações agendadas do TeX.",
    schema: "Mostre tipo, intervalo, padrão e escopo de cada configuração.",
    applySettings: "Aplique as configurações revisadas.",
    serverStatus:
      "Confira pendências, serviços, credenciais ausentes, alertas e modo de saída sem iniciar serviços.",
    recover: "Conclua ou desfaça uma alteração de configuração interrompida.",
    ingressPolicy:
      "Defina a política de atualização automática do HTTPS. Este comando não altera o Nginx.",
    ingressManaged:
      "O instalador gerencia o HTTPS. As atualizações automáticas estão ativadas.",
    ingressDisabled: "As atualizações automáticas do HTTPS estão desativadas.",
    ingressConfirm:
      "Confirme uma vez com adopt para permitir que o instalador gerencie o HTTPS.",
    ingressUnmanaged:
      "O HTTPS não atende aos requisitos ou não foi possível verificar quem o gerencia.",
    backupPolicy:
      "Revise e confirme a política inicial de exclusão de backups.",
    prepareOwner:
      "Prepare o proprietário atual para outro método de login. Sem {approval}, só a prévia é exibida.",
    setOption: "Altere uma configuração. Repita para alterar outras.",
    resetOption: "Restaure um valor padrão. Repita para outros ajustes.",
    patch: "Leia as alterações de um objeto JSON.",
    secretInput:
      "Forneça todos os segredos em um único documento JSON privado.",
    approvalKey:
      "Na configuração inicial, informe {file} ou inclua {field} no JSON privado.",
    nonRoot: "Use {option} para indicar uma conta existente que não seja root.",
    initial: "Use {option} apenas na configuração inicial.",
    privateLogin: "Leia a credencial do proprietário em um arquivo privado.",
    tls: "Forneça certificado e chave HTTPS na configuração inicial ou em alterações de acesso externo.",
    serverFormat:
      "O formato padrão json gera um objeto JSON. Escolha text para ver tabelas.",
    approval:
      "Para aplicar a alteração, informe com {option} o ID de aprovação da prévia.",
    reason: "Informe {option} em uma linha de 1 a 500 caracteres.",
    reasonScope: "Use {option} apenas para mudanças em existing ou ingress.",
    secretOnly: "Use {option} para trocar só o segredo do cliente OIDC.",
    moreHelp: "Adicione {option} ao comando para ver as opções e um exemplo.",
    limitBytes: "Defina o limite total de bytes dos backups.",
    randomKey:
      "Defina {field} com 32 bytes aleatórios em hexadecimal minúsculo.",
    unknownSetting:
      "Configuração desconhecida. Consulte o nome com {list} ou {schema}.",
    invalidType:
      "O tipo do valor de {name} está incorreto. Confira com {command}.",
    scope:
      "Confira {option}. Use existing se já instalado e initial para a configuração inicial.",
    secretSize: "Limite o JSON privado a 600 KiB.",
    secretFields: "Remova os campos incompatíveis do JSON privado.",
    setupFirst: "Conclua primeiro a configuração inicial com {command}.",
    resumeSetup:
      "A configuração foi interrompida. Repita {command} com os dados originais.",
    recovery:
      "A configuração foi interrompida. Confira o estado com {status} antes de executar {recover}.",
    image:
      "Na configuração inicial use {setting} ou o ID SHA256 de uma imagem local preparada.",
    inventory:
      "Esta versão não lista as configurações efetivas. Atualize o servidor primeiro.",
    outputModes: "Escolha um destes modos para {setting}: {modes}.",
    autoStorage:
      "O modo automático tenta primeiro um volume ext4 gerenciado e depois cotas de projeto em ext4 ou XFS.",
    storage:
      "Selecione {modes} explicitamente. Limites compartilhados podem oferecer só proteção parcial ou monitoramento.",
    changeMode:
      "Revise o modo com {preview} e aplique com {apply}. Confira o modo efetivo e a proteção com {status}.",
    install: "Instale os pacotes necessários ({packages}).",
    rootCommands:
      "Como root, pare o processo com {stop}, reinicie o armazenamento com {restart} e restaure o processo com {start}.",
    scopeDefault:
      "O padrão é existing em servidores instalados e initial em novos servidores.",
    login: "Informe o nome de login para autenticação por senha.",
    lan: "Forneça o convite LAN na configuração inicial ou ao mudar o acesso externo.",
    candidate: "Instale esta versão candidata na configuração inicial.",
    backupDays: "Defina por quantos dias manter os backups.",
    backupCount: "Defina o número máximo de backups a manter.",
    ownerId:
      "Informe o ID de um proprietário ativo e as credenciais do método escolhido.",
    method: "Escolha o método de login a preparar.",
    pipeSecrets: "Envie o JSON privado por um pipe para {option}.",
    resumeRelease: "Retome com a versão e a conta de implantação originais.",
    resumeImage: "Retome com a imagem de execução preparada inicialmente.",
    migration:
      "Mantenha a implantação atual. Não é possível alternar entre Cloudflare e Standalone.",
    retentionSet:
      "A retenção já está configurada. Altere no painel ou com {command}.",
    runtime:
      "O primeiro ambiente TeX está sendo preparado e verificado. Isso pode levar alguns minutos.",
    space: "Libere pelo menos 5 GiB em {path} e repita a configuração.",
    untrusted:
      "O caminho {path} não é confiável. Confira o proprietário e as permissões.",
    state:
      "Foram encontrados dados de instalação anterior ou incompleta. Verifique a recuperação com {command}.",
    staged: "Retome a configuração com a versão preparada {version}.",
    rc: "A versão candidata instalada exige {option}.",
    package: "Instale o pacote {package} correspondente antes de continuar.",
    platform:
      "Execute a configuração do servidor em um sistema com {requirements}.",
    sudo: "No Debian ou Ubuntu, execute {command} com sudo na instalação do sistema.",
    releaseFailed:
      "Falha ao baixar a versão. Confira a conexão HTTPS e tente novamente.",
    mismatch:
      "Não foi possível verificar a versão instalada de {component}. Confira a instalação antes de tentar novamente.",
    wizard: "Abra o assistente no modo {scope}.",
    interface: "Escolha 1 para o terminal ou 2 para o navegador.",
    confirmSetup: "Digite {word} para aplicar.",
    interfaceHelp:
      "Use {web} para o navegador ou {cui} para o terminal. Use {plan} para visualizar sem alterações.",
    agentConnect:
      "Confira o serviço com {status} ou registre com {connect}. Adicione {rotate} para trocar a chave.",
    agentStop:
      "Use {stop} para parar e desativar o serviço ou {retire} para revogar a chave antes. Use {skip} para pular a configuração.",
    skipped:
      "A configuração da conexão foi ignorada. Você pode ativá-la depois.",
    delivery:
      "Forneça as configurações de notificação com {stdin}. Use {test} para testar ou {disable} para desativar o envio.",
    leak: "Se a chave de assinatura vazar, o proprietário deve revogá-la imediatamente na administração do sistema. Os tickets ativos serão invalidados.",
    ingress:
      "Use {option} para alterar HTTPS e acesso à rede em uma instalação Standalone existente.",
    ack: "Liste pontos de recuperação com {status}. Execute {command} só após verificar versão, login e renderização.",
    ackEffect:
      "A confirmação permite exclusão automática e novas atualizações.",
    restore: "Se a restauração for interrompida, execute {command}.",
    relay:
      "Verifique o retransmissor HTTPS com {status}, ative com {enable} ou desative com {disable}.",
    account: "Escolha uma conta de implantação existente que não seja root.",
    prepare:
      "Serão preparados a versão assinada {version}, pacotes do sistema, caminhos do Node.js, contas de serviço e Docker sem root.",
    advisory:
      "A imagem TeX em uso foi afetada. Veja os avisos de segurança de {ids}.",
    operation: "O ID da operação é {id}.",
    operationState: "O estado da operação {id} é {status}.",
    receipt:
      "O servidor pode ter emitido uma chave sem confirmação de entrega. Verifique antes de emitir outra.",
    matchCreated:
      "Compare o nome da chave, a conta de serviço e a data de criação no log de auditoria.",
    matchRotated:
      "Procure o ID original no campo {field} do log de auditoria. O ID de destino identifica a nova chave.",
    addMissing: "Faltam arquivos. Adicione-os com {option}.",
    backupFirst: "Crie o primeiro backup.",
    backupConfirm:
      "Informe o token da prévia com {option} para confirmar a política de retenção.",
    previewInvalid:
      "A prévia do período de retenção é inválida. Confira o endereço do servidor e execute {command} novamente.",
    pressure:
      "Para {fields}, informe uma porcentagem maior que 0 e até 100, ou off. Novos trabalhos aguardam enquanto full avg10 atingir ou ultrapassar o limite.",
    shortageMinutes:
      "Defina {field} entre 5 e 1440 minutos ou use 0 para desativar o limite. Novos trabalhos serão recusados se a falta de recursos impedir o início de qualquer trabalho durante esse período.",
  }),
  fr: () => ({
    pickKeys: "Utilisez {keys} et Entrée ou tapez un numéro",
    pickDownload: "Choisissez un document à télécharger",
    pickTarget: "Choisissez une cible",
    deleteTarget: "Supprimer {target} ? Cette action est irréversible.",
    cannotUndo: "Cette action est irréversible.",
    signInSource: "Fournisseur de connexion",
    signInSourceId: "Identifiant chez le fournisseur",
    email: "Adresse e-mail",
    publicAddress: "Adresse publique",
    plannedAction: "Action prévue",
    empty: "Aucun",
    manual: "Saisir un ID",
    next: "Voir la suite",
    keyInUse: "Clé utilisée. Suppression impossible.",
    planHelp:
      "Dans le terminal, omettez {option} pour vérifier le plan et tapez y pour appliquer.",
    retentionQuestion: "Appliquer ces paramètres de conservation ?",
    approvalHelp:
      "Dans le terminal, omettez --approval pour vérifier puis tapez y pour appliquer.",
    archiveHelp:
      "Dans le terminal, omettez --approval et saisissez le nom exact de la sauvegarde pour restaurer.",
    pickHelp:
      "Dans le terminal, omettez l’ID et choisissez avec les flèches haut et bas et Entrée. Échap annule.",
    deniedList: "Accès à la liste refusé. Saisissez un ID.",
    untitled: "Sans titre",
    hostnameUnproven:
      "Impossible de modifier ou de rétablir le nom d’hôte. La configuration de connexion actuelle reste à vérifier.",
    hostnameInput:
      "Saisissez la nouvelle origine HTTPS avec le port si nécessaire. La saisie est masquée.",
    hostnamePlan:
      "Passage de {current} à {target}. Vérifiez le DNS, le certificat et les éventuels retours OIDC pour les deux noms.",
    hostnamePrevious:
      "L’origine enregistrée {origin} sera remplacée ou supprimée.",
    hostnameOwner:
      "Avant {time}, ouvrez {origin} depuis le réseau prévu. Connectez-vous comme même propriétaire avec chaque méthode dans des sessions privées distinctes. Ouvrez ensuite l’adresse GET.",
    hostnameType: "Pour approuver, tapez {word}",
    returnSafety:
      "Utilisez un terminal root privé sans enregistrement. Pour OIDC, désactivez d’abord la journalisation des corps, paramètres de requête, en-têtes et réponses sur les serveurs en périphérie.",
    returnChoice:
      "Saisissez {policy} pour rétablir la politique de connexion précédente ou {retained} pour rétablir le secret OIDC précédent confirmé. La saisie est masquée. Ctrl+C annule avant validation.",
    returnOwner:
      "Saisissez l’ID d’un propriétaire actif inscrit auprès du fournisseur OIDC cible.",
    returnPairing:
      "Dans une fenêtre privée, ouvrez /login/recovery/ sur le site public de confiance. Vérifiez l’hôte et le port HTTPS avant de saisir le code à usage unique. Vérifiez l’adresse du fournisseur avant de vous connecter.",
    returnApprove:
      "Après {choice}, la connexion se fera par {mode}. Pour valider, saisissez exactement {word}",
    returnCancelled:
      "Annulation ou délai dépassé. Recommencez la vérification pour réessayer.",
    returnDone:
      "Rétablissement terminé. Testez une nouvelle connexion du propriétaire dans une fenêtre privée.",
    oidcHelp:
      "Consultez l’état OIDC avec status. Dans un terminal, utilisez confirm pour valider une nouvelle connexion du propriétaire ou discard pour supprimer la copie locale précédente.",
    oidcSignIn:
      "Connectez-vous maintenant via OIDC en tant que {owner} dans une fenêtre privée et appuyez sur Entrée sous cinq minutes.",
    oidcApprove: "Confirmer le secret OIDC actuel avec cette connexion ?",
    oidcDiscard: "Supprimer uniquement la copie locale précédente ?",
    oidcLeak:
      "En cas de fuite, révoquez immédiatement le secret chez le fournisseur. Supprimez la copie locale conservée.",
    oidcConfirmed: "Secret OIDC actuel confirmé.",
    oidcUnconfirmed: "Secret OIDC actuel non confirmé.",
    oidcRetained: "Secret précédent conservé depuis {since}.",
    oidcEmpty: "Aucun secret précédent conservé.",
    listOneOffSources:
      "Affichez les sources des conversions ponctuelles, les plus récentes en premier.",
    sourceFileName: "Recherchez par nom ou chemin de fichier.",
    sourceProject: "Recherchez par nom ou identifiant du projet.",
    sourceDate: "Filtrez par date de création en UTC.",
    jobDownload: "Téléchargez les résultats d’une tâche.",
    showOutputRetention:
      "Affichez la durée de conservation des résultats du projet.",
    outputHours: "Définissez la durée de conservation en heures.",
    immediateCleanup:
      "Avec latest, supprimez le résultat précédent dès qu’une tâche ultérieure réussit.",
    jobBundle:
      "Enregistrez la source originale et les résultats dans un seul fichier ZIP.",
    planRetention:
      "Vérifiez l’effet d’une durée de conservation plus courte pour les résultats ou sources existants.",
    applyRetention: "Réduisez uniquement les durées vérifiées.",
    reviewedPlanHash:
      "Utilisez planHash de l’aperçu pour appliquer les modifications vérifiées.",
    usage: "Utilisation",
    commands: "Commandes",
    options: "Options",
    global: "Options globales",
    arguments: "Arguments",
    example: "Exemple",
    help: "Afficher l’aide",
    version: "Afficher la version",
    required: "obligatoire",
    default: "par défaut",
    choices: "choix",
    confirm: "Confirmer",
    beforeRetry: "Vérifiez l’état avant de réessayer.",
    secret: "Secret",
    logout: "La clé reste valide sur le serveur. Révoquez-la avec {command}.",
    stdin: "Redirigez l’entrée standard et fermez le flux.",
    target: "Choisissez un nouveau chemin de fichier.",
    network: "La connexion a échoué ou a été interrompue.",
    rate: "Trop de requêtes. Réessayez plus tard.",
    reuse: "Réutilisez la même clé pour la même requête.",
    retention:
      "Indiquez les trois limites pour l’aperçu. Omettez-les pour voir la règle actuelle.",
    setLimits:
      "Indiquez les trois limites avant {command}. Si nécessaire, confirmez avec {token}.",
    ownerLimit: "Seul le propriétaire peut assouplir une limite.",
    samePreview: "Reprenez les options exactes de l’aperçu.",
    permission:
      "Utilisez sudo sur le serveur. Placez les secrets dans des fichiers ordinaires privés appartenant à root ou à l’utilisateur qui exécute la commande.",
    zero: "0 conserve uniquement les sauvegardes protégées.",
    terminal:
      "La configuration nécessite un terminal interactif. Utilisez {option} pour voir les étapes prévues.",
    get: "Utilisez un nom dont les éléments sont séparés par des points ou le nom d’une variable d’environnement.",
    review:
      "Examinez les modifications, les services concernés, les avertissements et l’identifiant d’approbation sans appliquer les modifications.",
    optional: "facultatif",
    exit: "Quitter",
    back: "Retour",
    invalidList: "Guillemet non fermé ou barre oblique inverse finale.",
    hyphen: "Les valeurs ne peuvent pas commencer par un tiret.",
    url: "Utilisez une URL sans identifiant ni mot de passe.",
    https: "Utilisez HTTPS. HTTP est réservé à l’interface de bouclage.",
    path: "Utilisez un dossier de sortie séparé avec un chemin fixe.",
    missing: "Indiquez l’argument obligatoire {option}.",
    checkHelp:
      "Les arguments sont incorrects. Vérifiez la syntaxe avec {command}.",
    one: "Indiquez une seule de ces options : {options}.",
    atLeast: "Indiquez au moins une de ces options : {options}.",
    requires: "Utilisez {option} uniquement avec {required}.",
    choicesFor:
      "Choisissez une des valeurs suivantes pour {option} : {values}.",
    fieldUpdate:
      "Modifiez au moins un champ. Vous ne pouvez pas combiner {set} et {clear}.",
    usersCreate:
      "Pour une connexion par mot de passe, indiquez {login} et {password}. Pour une connexion externe, indiquez {subject}.",
    issueKey:
      "Omettez {expires} pour créer une clé sans expiration. La clé ne s’affiche qu’une fois sur la sortie standard.",
    png: "Par défaut, les PNG sont à 150 DPI. Pour changer la taille, choisissez une seule option parmi {options}.",
    pngSize:
      "Utilisez au plus une option de taille PNG ({options}) avec un entier positif dans la plage autorisée.",
    pngTarget: "Pour régler la taille du PNG, indiquez {option}.",
    engine: "Le moteur par défaut est LuaLaTeX.",
    keyUnreadable:
      "Impossible de lire la clé d’administration enregistrée. Enregistrez-la de nouveau avec {command}.",
    keyPowerShell:
      "Windows PowerShell n’a pas pu enregistrer ou lire la clé d’administration. Vérifiez que {program} fonctionne sur cet ordinateur ou définissez la clé dans {variable}.",
    noCredential:
      "Aucune clé d’administration disponible. Enregistrez-en une avec {command}.",
    origin:
      "L’origine de l’API d’administration n’est pas approuvée. Vérifiez l’URL et les origines autorisées dans {variable}.",
    logoutFailed:
      "Impossible de supprimer la clé d’administration enregistrée. Vérifiez les droits du fichier et relancez {command}.",
    operationFailed: "L’opération a échoué. Vérifiez son état avec {command}.",
    unconfirmed:
      "Le résultat est inconnu. Exécutez {command} avant de réessayer.",
    invalidId: "Indiquez une valeur valide pour {field}.",
    artifact: "Utilisez le chemin relatif du fichier indiqué par {command}.",
    emptyDownload:
      "Le téléchargement est vide. Vérifiez que le fichier est toujours disponible.",
    apiDenied:
      "Accès refusé. Vérifiez la clé d’administration, le rôle, les autorisations et les paramètres de Cloudflare Access.",
    apiInvalid:
      "Le serveur a renvoyé une valeur incorrecte pour {field}. Vérifiez son adresse et l’état de l’opération.",
    run: "Exécutez {command}.",
    retryStatus:
      "Vérifiez le code d’erreur et l’état actuel avant de réessayer.",
    checkJob:
      "Vérifiez la tâche avec {command}. Son dernier état connu était {status}.",
    replay:
      "L’envoi n’a pas pu être confirmé. Relancez {command} avec les mêmes données et options dans les 24 heures suivant l’envoi.",
    retryLookup:
      "Si l’état est indisponible, relancez {command} avec les mêmes options dans les 24 heures suivant l’envoi.",
    draftRetry:
      "Le résultat est inconnu. Répétez la même commande de brouillon avec {option} {key} dans les 24 heures.",
    accepted:
      "La tâche {id} a été acceptée. Vérifiez son état avant de la renvoyer.",
    interrupted:
      "L’opération locale a été interrompue. Vérifiez l’état de la tâche avant de la renvoyer.",
    auditKey:
      "Utilisez une clé d’administration valide pour consulter les dernières entrées avec {command}.",
    replaceKey:
      "Vérifiez la nouvelle clé avec {verify}, révoquez-la avec {revoke}, puis créez-en une autre avec {create}.",
    rejected:
      "L’API d’administration a refusé la demande. Vérifiez le code d’erreur et l’état avant de réessayer.",
    env: "La clé définie dans {variable} reste utilisée.",
    timeout: "Le délai d’attente a expiré.",
    jobRunning:
      "La tâche sur le serveur n’a pas été annulée. Vérifiez son état avec {status} ou annulez-la avec {cancel}.",
    manage: "Gérez cette installation avec {manager}.",
    missingFile: "Ajoutez le fichier manquant {path} au projet.",
    fileLimit: "Réduisez la taille de {path} à {limit} au maximum.",
    projectLimit:
      "Limitez la taille totale des fichiers du projet à {limit} octets.",
    regular:
      "Utilisez un fichier ordinaire à l’emplacement {path}, sans lien symbolique.",
    texRequired: "Ajoutez au moins un fichier .tex au projet.",
    input: "Indiquez un dossier de projet ou un fichier ZIP non vide.",
    pdfPath: "Choisissez un fichier de sortie se terminant par .pdf.",
    badPdf: "Aucun PDF valide n’a été reçu. Consultez le journal de rendu.",
    previewRange: "Pour {option}, indiquez un numéro de page du PDF.",
    verify:
      "La vérification de la taille ou du SHA256 a échoué. Téléchargez de nouveau le fichier.",
    unsafePaths:
      "Le serveur a renvoyé des chemins dangereux ou en double. Vérifiez les fichiers de sortie.",
    downloadLimit:
      "Vérifiez la liste des fichiers. Chaque téléchargement est limité à 1 GiB et 10 000 entrées.",
    previewCount: "Demandez au maximum 100 pages d’aperçu.",
    noPreview:
      "L’aperçu demandé est indisponible. Vérifiez les pages et les tailles générées.",
    noSvg:
      "Cette connexion ne permet pas de régénérer le SVG seul. Relancez toute la tâche.",
    pngPages:
      "Pour régler la taille du PNG, indiquez {pages} et omettez {pdf}.",
    markFinal:
      "Conservez sans limite de durée les résultats de la tâche de cette révision.",
    unmarkFinal:
      "Rétablissez la date d’expiration initiale, qui peut déjà être passée.",
    selection: "Utilisez la révision de la sélection renvoyée par {command}.",
    confirmUrl: "Confirmez l’URL de destination avant de copier la clé.",
    licenseName: "Indiquez le nom de la licence.",
    licenseFile: "Indiquez un fichier de licence UTF-8 de 64 Kio maximum.",
    cursor: "Utilisez la valeur {field} de la page précédente.",
    connect:
      "Ouvrez un terminal ou lancez {command} pour voir les options de connexion.",
    localMcp: "Exécutez {command} pour démarrer MCP en local via stdio.",
    retrySvg: "Relancez uniquement la génération du SVG.",
    trustUrl:
      "La destination n’est pas approuvée. Vérifiez l’URL avant d’envoyer les identifiants.",
    noReply:
      "Le serveur n’a pas confirmé la réception de la tâche. Vérifiez son état avant de la renvoyer.",
    json: "Écrit les résultats JSON sur stdout et les diagnostics JSONL sur stderr.",
    format:
      "Choisissez text pour les tableaux ou json pour obtenir la même sortie qu’avec {option}.",
    clearEmail: "Supprimez l’adresse e-mail actuelle.",
    entrypoint:
      "Indiquez le chemin relatif du fichier TeX principal, par exemple {file}.",
    saveAdmin: "Enregistrez la clé d’administration lue sur l’entrée standard.",
    removeAdmin: "Supprimez la clé d’administration de cet appareil.",
    disableAccount: "Désactivez le compte.",
    enableAccount: "Réactivez le compte.",
    listUsers: "Affichez ou recherchez des utilisateurs.",
    scopedKey: "Créez une clé API avec les autorisations indiquées.",
    jobs: "Affichez et filtrez les tâches.",
    jobDetails: "Affichez la tâche et ses fichiers disponibles.",
    inputDownload:
      "Téléchargez le ZIP des entrées ou choisissez un fichier avec --file.",
    includeInput: "Joignez le ZIP des entrées aux résultats.",
    inputGrant:
      "Pour télécharger les entrées, obtenez une autorisation distincte et précisez le motif avec --reason.",
    download: "Téléchargez un fichier de sortie ou toute l’archive.",
    maintenance: "Vérifiez si le mode maintenance est actif.",
    worker: "Affichez l’état du processus de traitement et du rendu.",
    auditList: "Affichez et filtrez les entrées du journal d’audit par page.",
    settings:
      "Affichez les paramètres actuels, leur origine et les restrictions.",
    texClear: "Effacez le pays défini pour TeX.",
    texPolicy:
      "Définissez la fréquence des mises à jour et la politique des correctifs de sécurité.",
    texHistory:
      "Affichez les motifs et résultats des 50 dernières opérations TeX.",
    packages: "Affichez ou recherchez les paquets TeX installés.",
    fonts: "Affichez ou recherchez les polices disponibles.",
    language:
      "Indiquez un ou plusieurs identifiants de collection fournis par {command}.",
    token: "Utilisez le jeton fourni par l’aperçu de {command}.",
    providerEmail: "Indiquez l’adresse fournie par le fournisseur d’identité.",
    positive: "Donnez à {option} une valeur entière positive.",
    outputStatus:
      "Avec {option}, consultez dans {field} les modes configuré et effectif, les limites appliquées et le dernier contrôle.",
    admission:
      "{field} indique les dernières conditions de démarrage, les mesures, les limites et le temps d’attente. {fresh} vaut false si le processus de rendu est arrêté ou occupé.",
    shortage:
      "{field} indique si la limite automatique des nouvelles tâches est configurée et active.",
    health:
      "{field} distingue les services, Docker, l’admission des tâches et le démarrage du rendu. Consultez {metrics} pour vérifier la disponibilité des métriques.",
    waiting:
      "{field} indique les tâches en attente, les motifs et la fin de l’attente la plus longue.",
    states:
      "{idle} indique un arrêt normal. {waiting} dure jusqu’au retour des ressources, et {unknown} indique l’absence de données à jour.",
    autoUpdate:
      "Utilisez {on} avec {latest} pour les mises à jour quotidiennes ou {off} pour les mises à jour manuelles.",
    date: "Indiquez {option} au format ISO 8601.",
    userId: "Indiquez l’identifiant utilisateur.",
    apiKeyId: "Indiquez l’identifiant de la clé API de rendu.",
    dpi: "Réglez la résolution de {artifact} en DPI.",
    width: "Réglez la largeur de {artifact} en pixels.",
    height: "Réglez la hauteur de {artifact} en pixels.",
    longEdge: "Réglez le grand côté de {artifact} en pixels.",
    texRefresh:
      "Recherchez les avis de sécurité signés et les mises à jour TeX planifiées.",
    schema:
      "Affichez le type, la plage, la valeur par défaut et la portée de chaque paramètre.",
    applySettings: "Appliquez les paramètres vérifiés.",
    serverStatus:
      "Consultez les tâches en attente, les services, les identifiants manquants, les alertes et le mode de sortie sans démarrer les services.",
    recover:
      "Terminez ou annulez une modification de configuration interrompue.",
    ingressPolicy:
      "Définissez la politique de mise à jour automatique de HTTPS. Cette commande ne modifie pas Nginx.",
    ingressManaged:
      "Le programme d’installation gère HTTPS. Les mises à jour automatiques sont activées.",
    ingressDisabled: "Les mises à jour automatiques de HTTPS sont désactivées.",
    ingressConfirm:
      "Confirmez une fois avec adopt pour confier HTTPS au programme d’installation.",
    ingressUnmanaged:
      "HTTPS ne remplit pas les conditions ou sa gestion n’a pas pu être vérifiée.",
    backupPolicy:
      "Vérifiez et confirmez la règle initiale de suppression des sauvegardes.",
    prepareOwner:
      "Préparez un propriétaire existant à un nouveau mode de connexion. Sans {approval}, seul un aperçu s’affiche.",
    setOption: "Modifiez un paramètre. Répétez l’option pour les autres.",
    resetOption:
      "Rétablissez une valeur par défaut. Répétez l’option pour les autres paramètres.",
    patch: "Lisez les modifications depuis un objet JSON.",
    secretInput:
      "Fournissez tous les secrets dans un seul document JSON privé.",
    approvalKey:
      "À la première configuration, indiquez {file} ou ajoutez {field} au document JSON privé.",
    nonRoot: "Indiquez avec {option} un compte existant autre que root.",
    initial: "Utilisez {option} uniquement lors de la première configuration.",
    privateLogin:
      "Lisez les identifiants du propriétaire dans un fichier privé.",
    tls: "Fournissez le certificat et la clé HTTPS lors de la première configuration ou d’un changement d’accès externe.",
    serverFormat:
      "Le format par défaut json produit un objet JSON. Choisissez text pour lire les tableaux.",
    approval:
      "Pour appliquer la modification, indiquez avec {option} l’identifiant d’approbation fourni par l’aperçu.",
    reason:
      "Indiquez le motif avec {option} sur une ligne de 1 à 500 caractères.",
    reasonScope:
      "Utilisez {option} uniquement pour les modifications de portée existing ou ingress.",
    secretOnly:
      "Utilisez {option} pour remplacer uniquement le secret du client OIDC.",
    moreHelp:
      "Ajoutez {option} à une commande pour voir ses options et un exemple.",
    limitBytes: "Fixez la taille totale maximale des sauvegardes en octets.",
    randomKey:
      "Pour {field}, indiquez 32 octets aléatoires en hexadécimal minuscule.",
    unknownSetting:
      "Paramètre inconnu. Vérifiez son nom avec {list} ou {schema}.",
    invalidType:
      "La valeur de {name} n’a pas le bon type. Vérifiez le type attendu avec {command}.",
    scope:
      "Vérifiez {option}. Utilisez existing si le serveur est installé et initial pour la première configuration.",
    secretSize: "Limitez le document JSON privé à 600 Kio.",
    secretFields:
      "Retirez les champs non pris en charge du document JSON privé.",
    setupFirst: "Terminez d’abord la configuration initiale avec {command}.",
    resumeSetup:
      "La configuration a été interrompue. Relancez {command} avec les données initiales.",
    recovery:
      "La configuration a été interrompue. Vérifiez l’état avec {status} avant de lancer {recover}.",
    image:
      "Lors de la première configuration, utilisez {setting} ou l’identifiant SHA256 d’une image locale préparée.",
    inventory:
      "Cette version ne peut pas afficher les paramètres effectifs. Mettez d’abord le serveur à jour.",
    outputModes: "Choisissez un des modes suivants pour {setting} : {modes}.",
    autoStorage:
      "Le mode automatique essaie d’abord un volume ext4 géré, puis les quotas de projet sur ext4 ou XFS.",
    storage:
      "Sélectionnez {modes} explicitement. Les limites partagées peuvent n’offrir qu’une protection partielle ou une surveillance.",
    changeMode:
      "Vérifiez le mode avec {preview} et appliquez-le avec {apply}. Contrôlez le mode effectif et la protection avec {status}.",
    install: "Installez les paquets requis ({packages}).",
    rootCommands:
      "En tant que root, arrêtez le processus de traitement avec {stop}, redémarrez le stockage avec {restart}, puis rétablissez le processus avec {start}.",
    scopeDefault:
      "La valeur par défaut est existing sur un serveur installé et initial sur un nouveau serveur.",
    login: "Indiquez l’identifiant de connexion par mot de passe.",
    lan: "Fournissez l’invitation LAN lors de la première configuration ou d’un changement d’accès externe.",
    candidate:
      "Installez cette version candidate lors de la première configuration.",
    backupDays: "Indiquez la durée de conservation des sauvegardes en jours.",
    backupCount: "Indiquez le nombre maximal de sauvegardes à conserver.",
    ownerId:
      "Indiquez l’identifiant d’un propriétaire actif et les données requises pour le mode de connexion choisi.",
    method: "Choisissez le mode de connexion à préparer.",
    pipeSecrets: "Transmettez le JSON privé à {option} par un tube.",
    resumeRelease:
      "Reprenez avec la version et le compte de déploiement d’origine.",
    resumeImage: "Reprenez avec l’image d’exécution préparée initialement.",
    migration:
      "Conservez le déploiement actuel. Le passage entre Cloudflare et Standalone n’est pas pris en charge.",
    retentionSet:
      "La conservation est déjà configurée. Modifiez-la dans l’interface d’administration ou avec {command}.",
    runtime:
      "Le premier environnement TeX est en cours de préparation et de vérification. Cela peut prendre quelques minutes.",
    space: "Libérez au moins 5 Gio sur {path} et relancez la configuration.",
    untrusted:
      "Le chemin {path} n’est pas approuvé. Vérifiez le propriétaire et les droits d’accès.",
    state:
      "Des données d’une installation existante ou inachevée ont été détectées. Vérifiez l’état de récupération avec {command}.",
    staged: "Reprenez la configuration avec la version préparée {version}.",
    rc: "La version candidate installée nécessite {option}.",
    package: "Installez le paquet {package} correspondant avant de continuer.",
    platform:
      "Exécutez la configuration du serveur sur un système avec {requirements}.",
    sudo: "Sur Debian ou Ubuntu, exécutez la commande {command} installée sur le système avec sudo.",
    releaseFailed:
      "Le téléchargement de la version a échoué. Vérifiez la connexion HTTPS et réessayez.",
    mismatch:
      "Impossible de vérifier la version installée de {component}. Contrôlez l’installation avant de réessayer.",
    wizard: "Ouvrez l’assistant de configuration en mode {scope}.",
    interface: "Tapez 1 pour le terminal ou 2 pour le navigateur.",
    confirmSetup: "Tapez {word} pour appliquer les modifications.",
    interfaceHelp:
      "Utilisez {web} pour le navigateur ou {cui} pour le terminal. Affichez un aperçu sans rien modifier avec {plan}.",
    agentConnect:
      "Vérifiez le service avec {status} ou enregistrez-le avec {connect}. Ajoutez {rotate} pour remplacer la clé.",
    agentStop:
      "Utilisez {stop} pour arrêter et désactiver le service ou {retire} pour révoquer d’abord la clé. Utilisez {skip} pour ignorer la configuration.",
    skipped:
      "La configuration de la connexion a été ignorée. Vous pourrez l’activer plus tard.",
    delivery:
      "Fournissez les paramètres de notification avec {stdin}. Utilisez {test} pour envoyer un test ou {disable} pour désactiver l’envoi.",
    leak: "En cas de divulgation de la clé de signature, un propriétaire doit la révoquer immédiatement dans les paramètres système. Les tickets en cours signés avec cette clé seront invalidés.",
    ingress:
      "Utilisez {option} pour modifier HTTPS et l’accès réseau d’une installation Standalone existante.",
    ack: "Affichez les points de récupération avec {status}. Ne lancez {command} qu’après avoir vérifié la version, la connexion et un rendu.",
    ackEffect:
      "La confirmation autorise la suppression automatique et les mises à jour suivantes.",
    restore: "Si la restauration est interrompue, lancez {command}.",
    relay:
      "Vérifiez le relais HTTPS avec {status}, activez-le avec {enable} ou désactivez-le avec {disable}.",
    account: "Choisissez un compte de déploiement existant autre que root.",
    prepare:
      "Le programme préparera la version signée {version}, les paquets système, les chemins Node.js, les comptes de service et Docker sans root.",
    advisory:
      "L’image TeX en cours d’exécution est concernée. Consultez les avis de sécurité relatifs à {ids}.",
    operation: "L’identifiant de l’opération est {id}.",
    operationState: "L’état de l’opération {id} est {status}.",
    receipt:
      "La clé a peut-être été créée, mais sa réception n’a pas été confirmée. Vérifiez si elle a été créée avant d’en demander une autre.",
    matchCreated:
      "Comparez le nom de la clé, le compte de service et l’heure de création dans le journal d’audit.",
    matchRotated:
      "Recherchez l’identifiant de l’ancienne clé dans le champ {field} du journal d’audit. L’identifiant cible désigne la nouvelle clé.",
    addMissing: "Il manque des fichiers. Ajoutez-les avec {option}.",
    backupFirst: "Créez la première sauvegarde.",
    backupConfirm:
      "Pour confirmer la règle de conservation, indiquez le jeton de l’aperçu avec {option}.",
    previewInvalid:
      "L’aperçu de la durée de conservation renvoyé par le serveur est incorrect. Vérifiez l’adresse du serveur et relancez {command}.",
    pressure:
      "Pour {fields}, indiquez un pourcentage supérieur à 0 et inférieur ou égal à 100, ou off. Les nouvelles tâches attendent tant que full avg10 atteint ou dépasse la limite.",
    shortageMinutes:
      "Réglez {field} entre 5 et 1440 minutes, ou sur 0 pour désactiver la limite. Les nouvelles tâches sont refusées si le manque de ressources empêche toute tâche de démarrer pendant cette durée.",
  }),
  de: () => ({
    pickKeys: "Mit {keys} und Enter wählen oder Nummer eingeben",
    pickDownload: "Dokument zum Herunterladen wählen",
    pickTarget: "Ziel auswählen",
    deleteTarget:
      "{target} löschen? Dies kann nicht rückgängig gemacht werden.",
    cannotUndo: "Dies kann nicht rückgängig gemacht werden.",
    signInSource: "Anmeldedienst",
    signInSourceId: "ID beim Anmeldedienst",
    email: "E-Mail",
    publicAddress: "Öffentliche Adresse",
    plannedAction: "Aktion",
    empty: "Keine",
    manual: "ID eingeben",
    next: "Mehr",
    keyInUse: "In Gebrauch. Löschen nicht möglich.",
    planHelp: "Im Terminal {option} weglassen, Plan prüfen und mit y anwenden.",
    retentionQuestion: "Diese Aufbewahrungseinstellungen anwenden?",
    approvalHelp:
      "Im Terminal --approval weglassen, Änderungen prüfen und mit y übernehmen.",
    archiveHelp:
      "Im Terminal --approval weglassen und zum Wiederherstellen den genauen Archivnamen eingeben.",
    pickHelp:
      "Im Terminal ID weglassen und mit den Pfeiltasten und Enter wählen. Esc bricht ab.",
    deniedList: "Kein Zugriff auf die Liste. ID eingeben.",
    untitled: "Ohne Titel",
    hostnameUnproven:
      "Der Hostname kann weder geändert noch wiederhergestellt werden. Die aktuellen Anmeldeverfahren wurden in dieser Kombination noch nicht geprüft.",
    hostnameInput:
      "Neuen HTTPS-Ursprung mit abweichendem Port eingeben. Die Eingabe bleibt verborgen.",
    hostnamePlan:
      "Wechsel von {current} zu {target}. DNS, Zertifikat und ggf. OIDC-Rückrufe für beide Namen prüfen.",
    hostnamePrevious:
      "Der gespeicherte Ursprung {origin} wird ersetzt oder entfernt.",
    hostnameOwner:
      "Bis {time} im vorgesehenen Netz {origin} öffnen. Als derselbe Eigentümer mit jeder Methode in getrennten privaten Sitzungen anmelden. Danach die GET-Adresse öffnen.",
    hostnameType: "Zur Bestätigung {word} eingeben",
    returnSafety:
      "Verwenden Sie ein privates Root-Terminal ohne Aufzeichnung. Schalten Sie für OIDC vorab die Protokollierung von Inhalten, Abfrageparametern, Headern und Antworten am Netzrand aus.",
    returnChoice:
      "Geben Sie {policy} für die vorherige Anmelderichtlinie oder {retained} für das bestätigte vorherige OIDC-Geheimnis ein. Die Eingabe bleibt verborgen. Vor der Freigabe bricht Ctrl+C ab.",
    returnOwner:
      "Geben Sie die ID eines aktiven Inhabers ein, der beim Zielanbieter für OIDC registriert ist.",
    returnPairing:
      "Öffnen Sie /login/recovery/ auf der vertrauenswürdigen öffentlichen Website in einem privaten Fenster. Prüfen Sie HTTPS-Host und Port vor Eingabe des Einmalcodes und die Anbieteradresse vor der Anmeldung.",
    returnApprove:
      "Nach {choice} erfolgt die Anmeldung über {mode}. Geben Sie zur Freigabe genau Folgendes ein. {word}",
    returnCancelled:
      "Abbruch oder Zeitüberschreitung. Starten Sie die Prüfung erneut.",
    returnDone:
      "Wiederherstellung abgeschlossen. Testen Sie eine neue Anmeldung als Inhaber in einem privaten Fenster.",
    oidcHelp:
      "Mit status prüfen Sie den OIDC-Status. Im Terminal bestätigt confirm eine neue Anmeldung des Inhabers. Mit discard löschen Sie die vorherige lokale Kopie.",
    oidcSignIn:
      "Melden Sie sich jetzt im privaten Fenster als {owner} über OIDC an und drücken Sie innerhalb von fünf Minuten die Eingabetaste.",
    oidcApprove: "Das aktuelle OIDC-Geheimnis mit dieser Anmeldung bestätigen?",
    oidcDiscard: "Nur die vorherige lokale Kopie löschen?",
    oidcLeak:
      "Widerrufen Sie ein offengelegtes Geheimnis sofort beim Anbieter. Löschen Sie die gespeicherte lokale Kopie.",
    oidcConfirmed: "Aktuelles OIDC-Geheimnis bestätigt.",
    oidcUnconfirmed: "Aktuelles OIDC-Geheimnis unbestätigt.",
    oidcRetained: "Vorheriges Geheimnis seit {since} gespeichert.",
    oidcEmpty: "Kein vorheriges Geheimnis gespeichert.",
    listOneOffSources:
      "Listen Sie die Quellen einzelner Konvertierungen auf, die neuesten zuerst.",
    sourceFileName: "Suchen Sie nach Dateiname oder Pfad.",
    sourceProject: "Suchen Sie nach Projektname oder ID.",
    sourceDate: "Filtern Sie nach dem Erstellungsdatum in UTC.",
    jobDownload: "Laden Sie die Ergebnisse eines Auftrags herunter.",
    showOutputRetention:
      "Zeigen Sie die Aufbewahrungsdauer der Projektergebnisse an.",
    outputHours: "Legen Sie die Aufbewahrungsdauer in Stunden fest.",
    immediateCleanup:
      "Löschen Sie mit latest das vorherige Ergebnis, sobald ein späterer Auftrag erfolgreich ist.",
    jobBundle: "Speichern Sie Original und Ergebnisse in einer ZIP-Datei.",
    planRetention:
      "Prüfen Sie die Auswirkungen kürzerer Fristen für vorhandene Ergebnisse oder Quellen.",
    applyRetention: "Verkürzen Sie nur die geprüften Fristen.",
    reviewedPlanHash:
      "Übernehmen Sie die geprüften Änderungen mit planHash aus der Vorschau.",
    usage: "Aufruf",
    commands: "Befehle",
    options: "Optionen",
    global: "Globale Optionen",
    arguments: "Argumente",
    example: "Beispiel",
    help: "Hilfe anzeigen",
    version: "Version anzeigen",
    required: "erforderlich",
    default: "Standard",
    choices: "Auswahl",
    confirm: "Bestätigen",
    beforeRetry: "Prüfen Sie den Status vor einem erneuten Versuch.",
    secret: "Geheimnis",
    logout:
      "Der Schlüssel bleibt auf dem Server gültig. Widerrufen Sie ihn mit {command}.",
    stdin:
      "Leiten Sie die Standardeingabe um und schließen Sie danach den Eingabestrom.",
    target: "Wählen Sie einen neuen Dateipfad.",
    network: "Die Verbindung ist fehlgeschlagen oder wurde unterbrochen.",
    rate: "Es wurden zu viele Anfragen gesendet. Versuchen Sie es später erneut.",
    reuse: "Verwenden Sie für dieselbe Anfrage denselben Schlüssel.",
    retention:
      "Geben Sie für die Vorschau alle drei Grenzen an. Lassen Sie alle weg, um die aktuelle Regelung zu sehen.",
    setLimits:
      "Geben Sie alle drei Grenzen vor {command} an. Bestätigen Sie bei Bedarf mit {token}.",
    ownerLimit: "Nur Eigentümer dürfen eine Grenze lockern.",
    samePreview: "Geben Sie genau dieselben Optionen wie in der Vorschau an.",
    permission:
      "Verwenden Sie auf dem Server sudo. Speichern Sie Geheimnisse in privaten regulären Dateien, die root oder dem aufrufenden Benutzer gehören.",
    zero: "Mit dem Wert 0 bleiben nur geschützte Sicherungen erhalten.",
    terminal:
      "Die Einrichtung erfordert ein interaktives Terminal. Prüfen Sie die geplanten Schritte mit {option}.",
    get: "Verwenden Sie den durch Punkte getrennten Namen oder die Umgebungsvariable.",
    review:
      "Prüfen Sie Änderungen, betroffene Dienste, Warnungen und die Freigabe-ID, ohne Änderungen anzuwenden.",
    optional: "optional",
    exit: "Beenden",
    back: "Zurück",
    invalidList:
      "Offenes Anführungszeichen oder umgekehrter Schrägstrich am Ende.",
    hyphen: "Werte dürfen nicht mit einem Bindestrich beginnen.",
    url: "Verwenden Sie eine URL ohne Benutzername und Passwort.",
    https:
      "Verwenden Sie HTTPS. HTTP ist nur auf der Loopback-Schnittstelle zulässig.",
    path: "Verwenden Sie einen separaten Ausgabeordner mit festem Pfad.",
    missing: "Geben Sie das erforderliche Argument {option} an.",
    checkHelp:
      "Die Argumente sind ungültig. Prüfen Sie die Syntax mit {command}.",
    one: "Geben Sie genau eine dieser Optionen an: {options}.",
    atLeast: "Geben Sie mindestens eine dieser Optionen an: {options}.",
    requires: "Verwenden Sie {option} nur zusammen mit {required}.",
    choicesFor: "Wählen Sie für {option} einen dieser Werte: {values}.",
    fieldUpdate:
      "Ändern Sie mindestens ein Feld. Verwenden Sie {set} und {clear} nicht zusammen.",
    usersCreate:
      "Geben Sie für die Anmeldung mit Passwort {login} und {password} an. Für die externe Anmeldung benötigen Sie {subject}.",
    issueKey:
      "Lassen Sie {expires} weg, wenn der Schlüssel nicht ablaufen soll. Er erscheint nur einmal auf der Standardausgabe.",
    png: "PNG verwendet standardmäßig 150 DPI. Zum Ändern der Größe wählen Sie genau eine der Optionen {options}.",
    pngSize:
      "Geben Sie höchstens eine PNG-Größenoption ({options}) mit einer positiven ganzen Zahl im zulässigen Bereich an.",
    pngTarget: "Geben Sie zum Festlegen der PNG-Größe {option} an.",
    engine: "Die Standard-Engine ist LuaLaTeX.",
    keyUnreadable:
      "Der gespeicherte Administrationsschlüssel konnte nicht gelesen werden. Speichern Sie ihn mit {command} erneut.",
    keyPowerShell:
      "Windows PowerShell konnte den Administrationsschlüssel nicht speichern oder lesen. Prüfen Sie, ob {program} auf diesem Computer läuft, oder legen Sie den Schlüssel in {variable} fest.",
    noCredential:
      "Es fehlt ein Administrationsschlüssel. Speichern Sie einen mit {command}.",
    origin:
      "Der Ursprung der Admin-API ist nicht vertrauenswürdig. Prüfen Sie die URL und die in {variable} zugelassenen Ursprünge.",
    logoutFailed:
      "Der gespeicherte Administrationsschlüssel konnte nicht gelöscht werden. Prüfen Sie die Dateiberechtigungen und führen Sie {command} erneut aus.",
    operationFailed:
      "Der Vorgang ist fehlgeschlagen. Prüfen Sie den Status mit {command}.",
    unconfirmed:
      "Das Ergebnis ist unklar. Führen Sie vor einem erneuten Versuch {command} aus.",
    invalidId: "Geben Sie einen gültigen Wert für {field} an.",
    artifact:
      "Verwenden Sie den von {command} angezeigten relativen Dateipfad.",
    emptyDownload:
      "Der Download war leer. Prüfen Sie, ob die Datei noch verfügbar ist.",
    apiDenied:
      "Zugriff verweigert. Prüfen Sie Administrationsschlüssel, Rolle, Berechtigungen und die Einstellungen für Cloudflare Access.",
    apiInvalid:
      "Der Server lieferte einen ungültigen Wert für {field}. Prüfen Sie Serveradresse und Vorgangsstatus.",
    run: "Führen Sie {command} aus.",
    retryStatus:
      "Prüfen Sie vor einem erneuten Versuch den Fehlercode und den aktuellen Status.",
    checkJob:
      "Prüfen Sie den Auftrag mit {command}. Der letzte bekannte Status war {status}.",
    replay:
      "Die Übermittlung ließ sich nicht bestätigen. Wiederholen Sie {command} mit denselben Eingaben und Optionen innerhalb von 24 Stunden nach dem Absenden.",
    retryLookup:
      "Falls sich der Status nicht abrufen lässt, wiederholen Sie {command} mit denselben Optionen innerhalb von 24 Stunden nach dem Absenden.",
    draftRetry:
      "Das Ergebnis ist unklar. Wiederholen Sie denselben Entwurfsbefehl innerhalb von 24 Stunden mit {option} {key}.",
    accepted:
      "Auftrag {id} wurde angenommen. Prüfen Sie vor dem erneuten Senden den Status.",
    interrupted:
      "Der lokale Vorgang wurde unterbrochen. Prüfen Sie vor dem erneuten Senden den Auftragsstatus.",
    auditKey:
      "Prüfen Sie mit einem gültigen Administrationsschlüssel die neuesten Einträge über {command}.",
    replaceKey:
      "Prüfen Sie den neuen Schlüssel mit {verify}, widerrufen Sie ihn mit {revoke} und stellen Sie mit {create} einen neuen aus.",
    rejected:
      "Die Admin-API hat die Anfrage abgelehnt. Prüfen Sie vor einem erneuten Versuch Fehlercode und Status.",
    env: "Der Schlüssel aus {variable} wird weiterhin verwendet.",
    timeout: "Die Wartezeit ist abgelaufen.",
    jobRunning:
      "Der Auftrag auf dem Server wurde nicht abgebrochen. Prüfen Sie ihn mit {status} oder brechen Sie ihn mit {cancel} ab.",
    manage: "Verwalten Sie diese Installation mit {manager}.",
    missingFile: "Fügen Sie die fehlende Datei {path} dem Projekt hinzu.",
    fileLimit: "Verkleinern Sie {path} auf höchstens {limit}.",
    projectLimit:
      "Verkleinern Sie die Projektdateien auf insgesamt höchstens {limit} Byte.",
    regular:
      "Verwenden Sie für {path} eine reguläre Datei anstelle eines symbolischen Links.",
    texRequired: "Fügen Sie dem Projekt mindestens eine .tex-Datei hinzu.",
    input: "Geben Sie einen Projektordner oder eine nicht leere ZIP-Datei an.",
    pdfPath: "Wählen Sie eine Ausgabedatei mit der Endung .pdf.",
    badPdf:
      "Es wurde keine gültige PDF-Datei zurückgegeben. Prüfen Sie das Renderprotokoll.",
    previewRange: "Wählen Sie für {option} eine im PDF vorhandene Seite.",
    verify:
      "Größe oder SHA256-Prüfsumme stimmen nicht. Laden Sie die Datei erneut herunter.",
    unsafePaths:
      "Der Server lieferte unsichere oder doppelte Pfade. Prüfen Sie die Ausgabedateien.",
    downloadLimit:
      "Prüfen Sie die Dateiliste. Pro Download sind höchstens 1 GiB und 10.000 Einträge zulässig.",
    previewCount: "Fordern Sie höchstens 100 Vorschauseiten an.",
    noPreview:
      "Die angeforderte Vorschau ist nicht verfügbar. Prüfen Sie, welche Seiten und Größen erzeugt wurden.",
    noSvg:
      "Diese Verbindung unterstützt keine separate SVG-Erzeugung. Wiederholen Sie den gesamten Auftrag.",
    pngPages:
      "Geben Sie für die PNG-Größe {pages} an und lassen Sie {pdf} weg.",
    markFinal:
      "Bewahren Sie die Auftragsergebnisse dieser Revision unbefristet auf.",
    unmarkFinal:
      "Stellen Sie das ursprüngliche Ablaufdatum wieder her. Es kann bereits verstrichen sein.",
    selection:
      "Verwenden Sie die von {command} zurückgegebene Revision der Auswahl.",
    confirmUrl: "Bestätigen Sie vor dem Kopieren des Schlüssels die Ziel-URL.",
    licenseName: "Geben Sie den Lizenznamen an.",
    licenseFile: "Geben Sie eine UTF-8-Lizenzdatei mit höchstens 64 KiB an.",
    cursor: "Verwenden Sie {field} von der vorherigen Seite.",
    connect:
      "Öffnen Sie ein Terminal oder rufen Sie die Verbindungsoptionen mit {command} auf.",
    localMcp: "Starten Sie MCP lokal über stdio mit {command}.",
    retrySvg: "Wiederholen Sie nur die SVG-Erzeugung.",
    trustUrl:
      "Das Ziel ist nicht vertrauenswürdig. Prüfen Sie die URL, bevor Sie Zugangsdaten senden.",
    noReply:
      "Der Server hat den Auftrag nicht bestätigt. Prüfen Sie vor dem erneuten Senden den Status.",
    json: "Ergebnisse werden als JSON auf stdout und Diagnosen als JSONL auf stderr ausgegeben.",
    format:
      "Wählen Sie text für Tabellen oder json für dieselbe Ausgabe wie bei {option}.",
    clearEmail: "Entfernen Sie die aktuelle E-Mail-Adresse.",
    entrypoint:
      "Geben Sie den relativen Pfad zur TeX-Hauptdatei an, etwa {file}.",
    saveAdmin:
      "Speichern Sie den über die Standardeingabe gelesenen Administrationsschlüssel.",
    removeAdmin: "Entfernen Sie den Administrationsschlüssel von diesem Gerät.",
    disableAccount: "Deaktivieren Sie das Konto.",
    enableAccount: "Aktivieren Sie das Konto wieder.",
    listUsers: "Listen Sie Benutzer auf oder suchen Sie nach ihnen.",
    scopedKey:
      "Erstellen Sie einen API-Schlüssel mit den angegebenen Berechtigungen.",
    jobs: "Listen Sie Aufträge auf und filtern Sie sie.",
    jobDetails: "Zeigen Sie den Auftrag und seine verfügbaren Dateien an.",
    inputDownload:
      "Laden Sie die Eingaben als ZIP herunter oder wählen Sie mit --file eine Datei aus.",
    includeInput: "Fügen Sie den Ergebnissen die Eingaben als ZIP hinzu.",
    inputGrant:
      "Für Eingaben brauchen Sie eine gesonderte Berechtigung. Geben Sie mit --reason den Grund an.",
    download: "Laden Sie eine Ausgabedatei oder das gesamte Archiv herunter.",
    maintenance: "Prüfen Sie, ob der Wartungsmodus aktiv ist.",
    worker: "Zeigen Sie den Status des Workers und der Renderaufträge an.",
    auditList: "Zeigen und filtern Sie Audit-Einträge seitenweise.",
    settings:
      "Zeigen Sie aktuelle Einstellungen, deren Herkunft und Einschränkungen an.",
    texClear: "Löschen Sie die Ländereinstellung für TeX.",
    texPolicy:
      "Legen Sie das Updateintervall und die Richtlinie für Sicherheitsupdates fest.",
    texHistory:
      "Zeigen Sie Gründe und Ergebnisse der letzten 50 TeX-Vorgänge an.",
    packages: "Listen Sie installierte TeX-Pakete auf oder suchen Sie danach.",
    fonts: "Listen Sie verfügbare Schriften auf oder suchen Sie danach.",
    language:
      "Geben Sie eine oder mehrere Sammlungs-IDs aus der Ausgabe von {command} an.",
    token: "Verwenden Sie das Token aus der Vorschau von {command}.",
    providerEmail:
      "Geben Sie die vom Identitätsanbieter gemeldete E-Mail-Adresse an.",
    positive: "Geben Sie für {option} eine positive ganze Zahl an.",
    outputStatus:
      "Mit {option} sehen Sie in {field} den eingestellten und den tatsächlichen Modus, die wirksamen Grenzen und die letzte Prüfung.",
    admission:
      "{field} zeigt die letzten Startbedingungen, Messwerte, Grenzen und Wartezeiten. {fresh} ist false, wenn der Worker angehalten ist oder gerade rendert.",
    shortage:
      "{field} zeigt, ob die automatische Begrenzung neuer Aufträge eingerichtet und aktiv ist.",
    health:
      "{field} zeigt den Status von Diensten, Docker, Auftragsannahme und Renderstart getrennt an. Ob Messdaten verfügbar sind, sehen Sie unter {metrics}.",
    waiting:
      "{field} zeigt wartende Aufgaben, die Gründe und das Ende der längsten Wartezeit.",
    states:
      "{idle} bezeichnet einen normalen Stopp. Bei {waiting} wartet das System auf freie Ressourcen, bei {unknown} fehlen aktuelle Daten.",
    autoUpdate:
      "Verwenden Sie {on} mit {latest} für tägliche Updates oder {off} für manuelle Updates.",
    date: "Geben Sie {option} im Format ISO 8601 an.",
    userId: "Geben Sie die Benutzer-ID an.",
    apiKeyId: "Geben Sie die ID des Render-API-Schlüssels an.",
    dpi: "Geben Sie die Auflösung für {artifact} in DPI an.",
    width: "Geben Sie die Breite für {artifact} in Pixeln an.",
    height: "Geben Sie die Höhe für {artifact} in Pixeln an.",
    longEdge: "Geben Sie die längere Seite für {artifact} in Pixeln an.",
    texRefresh:
      "Prüfen Sie signierte Sicherheitshinweise und geplante TeX-Updates.",
    schema:
      "Zeigen Sie Typ, Wertebereich, Standardwert und Geltungsbereich jeder Einstellung an.",
    applySettings: "Wenden Sie die geprüften Einstellungen an.",
    serverStatus:
      "Prüfen Sie offene Aufgaben, Dienste, fehlende Zugangsdaten, Warnungen und Ausgabemodus, ohne Dienste zu starten.",
    recover:
      "Schließen Sie eine unterbrochene Änderung ab oder machen Sie sie rückgängig.",
    ingressPolicy:
      "Automatische Updates der HTTPS-Konfiguration festlegen. Dieser Befehl ändert Nginx nicht.",
    ingressManaged:
      "Das Setup verwaltet HTTPS. Automatische Updates sind aktiviert.",
    ingressDisabled: "Automatische HTTPS-Updates sind deaktiviert.",
    ingressConfirm:
      "Bestätigen Sie einmal mit adopt, dass das Setup HTTPS verwalten darf.",
    ingressUnmanaged:
      "HTTPS ist ungeeignet oder die Verwaltung konnte nicht geprüft werden.",
    backupPolicy:
      "Prüfen und bestätigen Sie die anfänglichen Löschregeln für Sicherungen.",
    prepareOwner:
      "Bereiten Sie ein bestehendes Eigentümerkonto auf eine neue Anmeldemethode vor. Ohne {approval} erscheint nur eine Vorschau.",
    setOption:
      "Ändern Sie eine Einstellung. Wiederholen Sie die Option für weitere Einstellungen.",
    resetOption:
      "Stellen Sie einen Standardwert wieder her. Wiederholen Sie die Option für weitere Einstellungen.",
    patch: "Lesen Sie die Änderungen aus einem JSON-Objekt ein.",
    secretInput:
      "Übergeben Sie alle Geheimnisse in einem einzigen privaten JSON-Dokument.",
    approvalKey:
      "Geben Sie bei der Ersteinrichtung {file} an oder fügen Sie {field} in das private JSON-Dokument ein.",
    nonRoot: "Geben Sie mit {option} ein bestehendes Konto außer root an.",
    initial: "Verwenden Sie {option} nur bei der Ersteinrichtung.",
    privateLogin:
      "Lesen Sie die Zugangsdaten des Eigentümers aus einer privaten Datei ein.",
    tls: "Geben Sie bei der Ersteinrichtung oder einer Änderung des externen Zugangs HTTPS-Zertifikat und Schlüssel an.",
    serverFormat:
      "Das Standardformat json gibt ein JSON-Objekt aus. Wählen Sie text für Tabellen.",
    approval:
      "Übergeben Sie mit {option} die Freigabe-ID aus der Vorschau, um die Änderung anzuwenden.",
    reason:
      "Geben Sie für {option} eine einzeilige Begründung mit 1 bis 500 Zeichen an.",
    reasonScope:
      "Verwenden Sie {option} nur für Änderungen im Bereich existing oder ingress.",
    secretOnly:
      "Verwenden Sie {option}, um nur das OIDC-Clientgeheimnis zu ersetzen.",
    moreHelp:
      "Ergänzen Sie den Befehl um {option}, um Optionen und ein Beispiel zu sehen.",
    limitBytes:
      "Legen Sie die maximale Gesamtgröße aller Sicherungen in Byte fest.",
    randomKey:
      "Geben Sie für {field} 32 zufällige Bytes als Hexadezimalwert in Kleinbuchstaben an.",
    unknownSetting:
      "Unbekannte Einstellung. Prüfen Sie den Namen mit {list} oder {schema}.",
    invalidType:
      "Der Wert für {name} hat den falschen Typ. Prüfen Sie den erwarteten Typ mit {command}.",
    scope:
      "Prüfen Sie {option}. Verwenden Sie existing bei vorhandener Installation und initial für die Ersteinrichtung.",
    secretSize: "Begrenzen Sie das private JSON-Dokument auf 600 KiB.",
    secretFields:
      "Entfernen Sie nicht unterstützte Felder aus dem privaten JSON-Dokument.",
    setupFirst: "Schließen Sie zuerst die Ersteinrichtung mit {command} ab.",
    resumeSetup:
      "Die Einrichtung wurde unterbrochen. Führen Sie {command} mit den ursprünglichen Eingaben erneut aus.",
    recovery:
      "Die Einrichtung wurde unterbrochen. Prüfen Sie mit {status} den Status, bevor Sie {recover} ausführen.",
    image:
      "Verwenden Sie bei der Ersteinrichtung {setting} oder die SHA256-ID eines vorbereiteten lokalen Images.",
    inventory:
      "Diese Version kann die wirksamen Einstellungen nicht auflisten. Aktualisieren Sie zuerst den Server.",
    outputModes: "Wählen Sie für {setting} einen dieser Modi: {modes}.",
    autoStorage:
      "Der automatische Modus versucht zuerst ein verwaltetes ext4-Volume, dann Projektkontingente auf ext4 oder XFS.",
    storage:
      "Wählen Sie {modes} ausdrücklich aus. Gemeinsame Grenzen bieten eventuell nur teilweisen Schutz oder Überwachung.",
    changeMode:
      "Prüfen Sie den Modus mit {preview} und übernehmen Sie ihn mit {apply}. Kontrollieren Sie den tatsächlichen Modus und den Schutz mit {status}.",
    install: "Installieren Sie die erforderlichen Pakete ({packages}).",
    rootCommands:
      "Stoppen Sie als root den Worker mit {stop}, starten Sie den Speicherdienst mit {restart} neu und stellen Sie den Worker mit {start} wieder her.",
    scopeDefault:
      "Bei vorhandener Installation gilt standardmäßig existing, auf neuen Hosts initial.",
    login: "Geben Sie den Anmeldenamen für die Passwortanmeldung an.",
    lan: "Geben Sie die LAN-Einladung bei der Ersteinrichtung oder Änderung des externen Zugangs an.",
    candidate:
      "Installieren Sie diesen Release Candidate bei der Ersteinrichtung.",
    backupDays: "Geben Sie die Aufbewahrungsdauer für Sicherungen in Tagen an.",
    backupCount: "Geben Sie die Höchstzahl aufzubewahrender Sicherungen an.",
    ownerId:
      "Geben Sie die ID eines aktiven Eigentümers und die Zugangsdaten für die gewählte Anmeldemethode an.",
    method: "Wählen Sie die einzurichtende Anmeldemethode.",
    pipeSecrets:
      "Übergeben Sie das private JSON-Dokument über eine Pipe an {option}.",
    resumeRelease:
      "Setzen Sie die Einrichtung mit der ursprünglichen Version und dem ursprünglichen Bereitstellungskonto fort.",
    resumeImage:
      "Fahren Sie mit dem ursprünglich vorbereiteten Laufzeit-Image fort.",
    migration:
      "Behalten Sie die Bereitstellungsart bei. Ein Wechsel zwischen Cloudflare und Standalone wird nicht unterstützt.",
    retentionSet:
      "Die Aufbewahrung ist bereits eingerichtet. Ändern Sie sie in der Webverwaltung oder mit {command}.",
    runtime:
      "Die erste TeX-Laufzeitumgebung wird vorbereitet und geprüft. Das kann einige Minuten dauern.",
    space:
      "Sorgen Sie auf {path} für mindestens 5 GiB freien Speicher und starten Sie die Einrichtung erneut.",
    untrusted:
      "Der Pfad {path} ist nicht vertrauenswürdig. Prüfen Sie Eigentümer und Berechtigungen.",
    state:
      "Daten einer vorhandenen oder unvollständigen Installation wurden gefunden. Prüfen Sie den Wiederherstellungsstatus mit {command}.",
    staged:
      "Setzen Sie die Einrichtung mit der vorbereiteten Version {version} fort.",
    rc: "Der installierte Release Candidate erfordert {option}.",
    package: "Installieren Sie zuerst das passende Paket {package}.",
    platform: "Für die Servereinrichtung benötigen Sie {requirements}.",
    sudo: "Führen Sie unter Debian oder Ubuntu den systemweit installierten Befehl {command} mit sudo aus.",
    releaseFailed:
      "Der Download der Version ist fehlgeschlagen. Prüfen Sie die HTTPS-Verbindung und versuchen Sie es erneut.",
    mismatch:
      "Die installierte Version von {component} ließ sich nicht bestätigen. Prüfen Sie die Installation vor einem erneuten Versuch.",
    wizard: "Öffnen Sie den Einrichtungsassistenten im Modus {scope}.",
    interface: "Wählen Sie 1 für das Terminal oder 2 für den Browser.",
    confirmSetup: "Geben Sie zum Anwenden {word} ein.",
    interfaceHelp:
      "Verwenden Sie {web} für die Einrichtung im Browser oder {cui} für das Terminal. Mit {plan} sehen Sie eine Vorschau ohne Änderungen.",
    agentConnect:
      "Prüfen Sie den Dienst mit {status} oder registrieren Sie ihn mit {connect}. Fügen Sie {rotate} hinzu, um den Schlüssel zu ersetzen.",
    agentStop:
      "Mit {stop} stoppen und deaktivieren Sie den Dienst, mit {retire} widerrufen Sie vorher den Schlüssel. Mit {skip} überspringen Sie die Einrichtung.",
    skipped:
      "Die Verbindungseinrichtung wurde übersprungen. Sie können sie später aktivieren.",
    delivery:
      "Übergeben Sie die Benachrichtigungseinstellungen mit {stdin}. Senden Sie mit {test} einen Test oder deaktivieren Sie den Versand mit {disable}.",
    leak: "Wurde der Signaturschlüssel offengelegt, muss ein Eigentümer ihn sofort in der Systemverwaltung widerrufen. Dadurch werden die offenen Tickets ungültig.",
    ingress:
      "Ändern Sie mit {option} HTTPS und Netzwerkzugriff einer bestehenden Standalone-Installation.",
    ack: "Listen Sie die Wiederherstellungspunkte mit {status} auf. Führen Sie {command} erst nach Prüfung der Version, der Anmeldung und eines Renderauftrags aus.",
    ackEffect:
      "Die Bestätigung erlaubt automatisches Löschen und weitere Updates.",
    restore:
      "Führen Sie nach einem Abbruch der Wiederherstellung {command} aus.",
    relay:
      "Prüfen Sie das HTTPS-Relay mit {status}, aktivieren Sie es mit {enable} oder deaktivieren Sie es mit {disable}.",
    account: "Wählen Sie ein bestehendes Bereitstellungskonto außer root.",
    prepare:
      "Die Einrichtung bereitet die signierte Version {version}, Systempakete, Node.js-Pfade, Dienstkonten und Docker ohne Root-Rechte vor.",
    advisory:
      "Das laufende TeX-Image ist betroffen. Prüfen Sie die Sicherheitshinweise zu {ids}.",
    operation: "Die Vorgangs-ID lautet {id}.",
    operationState: "Vorgang {id} hat den Status {status}.",
    receipt:
      "Der Server hat möglicherweise einen Schlüssel ausgestellt, dessen Empfang unbestätigt ist. Prüfen Sie dies vor einer erneuten Ausstellung.",
    matchCreated:
      "Vergleichen Sie im Auditprotokoll den Schlüsselnamen, das Dienstkonto und den Erstellungszeitpunkt.",
    matchRotated:
      "Suchen Sie die ursprüngliche Schlüssel-ID im Feld {field} des Auditprotokolls. Die Ziel-ID des Eintrags bezeichnet den neuen Schlüssel.",
    addMissing: "Es fehlen Dateien. Fügen Sie sie mit {option} hinzu.",
    backupFirst: "Erstellen Sie die erste Sicherung.",
    backupConfirm:
      "Geben Sie mit {option} das Token aus der Vorschau an, um die Aufbewahrungsregel zu bestätigen.",
    previewInvalid:
      "Der Server hat eine ungültige Vorschau der Aufbewahrungsdauer zurückgegeben. Prüfen Sie die Serveradresse und führen Sie {command} erneut aus.",
    pressure:
      "Geben Sie für {fields} einen Prozentsatz über 0 bis einschließlich 100 oder off an. Neue Aufträge warten, solange full avg10 den Grenzwert erreicht oder überschreitet.",
    shortageMinutes:
      "Setzen Sie {field} auf 5 bis 1440 Minuten oder zum Deaktivieren auf 0. Kann wegen Ressourcenmangels so lange kein Auftrag starten, werden neue Aufträge abgelehnt.",
  }),
  it: () => ({
    pickKeys: "Usa {keys} e Invio o digita un numero",
    pickDownload: "Scegli un documento da scaricare",
    pickTarget: "Scegli un elemento",
    deleteTarget: "Eliminare {target}? Operazione irreversibile.",
    cannotUndo: "Operazione irreversibile.",
    signInSource: "Provider di accesso",
    signInSourceId: "ID presso il provider",
    email: "Email",
    publicAddress: "Indirizzo pubblico",
    plannedAction: "Azione",
    empty: "Nessuno",
    manual: "Inserisci un ID",
    next: "Altri",
    keyInUse: "In uso. Impossibile rimuovere.",
    planHelp:
      "Nel terminale ometti {option} per esaminare il piano e digita y per applicarlo.",
    retentionQuestion: "Applicare queste impostazioni di conservazione?",
    approvalHelp:
      "Nel terminale ometti --approval per verificare e digita y per applicare.",
    archiveHelp:
      "Nel terminale ometti --approval e digita il nome esatto dell’archivio per ripristinare.",
    pickHelp:
      "Nel terminale ometti l’ID e scegli con le frecce su e giù e Invio. Esc annulla.",
    deniedList: "Accesso all’elenco negato. Inserisci un ID.",
    untitled: "Senza titolo",
    hostnameUnproven:
      "Impossibile cambiare o ripristinare il nome host. La configurazione di accesso attuale non è ancora stata verificata.",
    hostnameInput:
      "Inserisci la nuova origine HTTPS con la porta se diversa da quella predefinita. Il testo è nascosto.",
    hostnamePlan:
      "Passaggio da {current} a {target}. Verifica DNS, certificato ed eventuali callback OIDC per entrambi i nomi.",
    hostnamePrevious: "L’origine salvata {origin} verrà sostituita o rimossa.",
    hostnameOwner:
      "Entro {time}, apri {origin} dalla rete prevista. Accedi come lo stesso proprietario con ogni metodo in sessioni private separate. Poi apri l’indirizzo GET.",
    hostnameType: "Per approvare, digita {word}",
    returnSafety:
      "Usa un terminale root privato senza registrazione. Per OIDC, disattiva prima la registrazione di corpi, query, intestazioni e risposte sui proxy perimetrali.",
    returnChoice:
      "Digita {policy} per ripristinare i criteri di accesso precedenti o {retained} per il segreto OIDC precedente confermato. L’input è nascosto. Ctrl+C annulla prima dell’approvazione.",
    returnOwner:
      "Inserisci l’ID di un proprietario attivo registrato presso il provider OIDC di destinazione.",
    returnPairing:
      "Apri /login/recovery/ sul sito pubblico attendibile in una finestra privata. Verifica host e porta HTTPS prima di inserire il codice monouso. Controlla l’indirizzo del provider prima di accedere.",
    returnApprove:
      "Dopo {choice}, l’accesso avverrà tramite {mode}. Per approvare, digita esattamente {word}",
    returnCancelled:
      "Operazione annullata o tempo scaduto. Ripeti la verifica per riprovare.",
    returnDone:
      "Ripristino completato. Prova un nuovo accesso come proprietario in una finestra privata.",
    oidcHelp:
      "Controlla OIDC con status. Nel terminale usa confirm per approvare un nuovo accesso del proprietario o discard per eliminare la copia locale precedente.",
    oidcSignIn:
      "Accedi ora come {owner} tramite OIDC in una finestra privata e premi Invio entro cinque minuti.",
    oidcApprove: "Confermare il segreto OIDC attuale con questo accesso?",
    oidcDiscard: "Eliminare solo la copia locale precedente?",
    oidcLeak:
      "Se un segreto viene divulgato, revocalo subito presso il fornitore. Elimina la copia locale conservata.",
    oidcConfirmed: "Segreto OIDC attuale confermato.",
    oidcUnconfirmed: "Segreto OIDC attuale non confermato.",
    oidcRetained: "Segreto precedente conservato dal {since}.",
    oidcEmpty: "Nessun segreto precedente conservato.",
    listOneOffSources:
      "Elenca le sorgenti delle conversioni singole, dalle più recenti.",
    sourceFileName: "Cerca per nome o percorso del file.",
    sourceProject: "Cerca per nome o ID del progetto.",
    sourceDate: "Filtra per data di creazione in UTC.",
    jobDownload: "Scarica i risultati di un processo.",
    showOutputRetention:
      "Mostra per quanto tempo vengono conservati i risultati del progetto.",
    outputHours: "Imposta la durata di conservazione in ore.",
    immediateCleanup:
      "Con latest, elimina il risultato precedente quando un processo successivo riesce.",
    jobBundle: "Salva l’originale e i risultati in un unico file ZIP.",
    planRetention:
      "Verifica l’effetto di ridurre i tempi di conservazione dei risultati o delle sorgenti esistenti.",
    applyRetention: "Riduci solo i tempi verificati.",
    reviewedPlanHash:
      "Usa planHash dell’anteprima per applicare le modifiche verificate.",
    usage: "Uso",
    commands: "Comandi",
    options: "Opzioni",
    global: "Opzioni globali",
    arguments: "Argomenti",
    example: "Esempio",
    help: "Mostra aiuto",
    version: "Mostra versione",
    required: "obbligatorio",
    default: "predefinito",
    choices: "valori",
    confirm: "Conferma",
    beforeRetry: "Controlla lo stato prima di riprovare.",
    secret: "Segreto",
    logout: "La chiave resta valida sul server. Revocala con {command}.",
    stdin: "Reindirizza l’ingresso standard e chiudi il flusso.",
    target: "Scegli un nuovo percorso per il file.",
    network: "Connessione non riuscita o interrotta.",
    rate: "Troppe richieste. Riprova più tardi.",
    reuse: "Riusa la stessa chiave per la stessa richiesta.",
    retention:
      "Specifica tutti e tre i limiti per l’anteprima. Omettili per vedere le regole correnti.",
    setLimits:
      "Indica i tre limiti prima di {command}. Se necessario conferma con {token}.",
    ownerLimit: "Solo il proprietario può allentare un limite.",
    samePreview: "Ripeti le stesse opzioni dell’anteprima.",
    permission:
      "Usa sudo sul server. I segreti richiedono file normali privati di root o dell’utente che esegue il comando.",
    zero: "0 conserva solo i backup protetti.",
    terminal: "Serve un terminale interattivo. Controlla con {option}.",
    get: "Usa il nome con punti o la variabile di ambiente.",
    review:
      "Esamina modifiche, servizi coinvolti, avvisi e ID di approvazione senza applicare.",
    optional: "facoltativo",
    exit: "Esci",
    back: "Indietro",
    invalidList: "Virgolette aperte o barra inversa finale.",
    hyphen: "I valori non possono iniziare con un trattino.",
    url: "Usa un URL senza nome utente o password.",
    https: "Usa HTTPS. HTTP è consentito solo su loopback.",
    path: "Usa una cartella di uscita separata con percorso fisso.",
    missing: "Specifica l’argomento obbligatorio {option}.",
    checkHelp: "Argomenti non validi. Verifica la sintassi con {command}.",
    one: "Specifica una sola di queste opzioni: {options}.",
    atLeast: "Specifica almeno una di queste opzioni: {options}.",
    requires: "Usa {option} solo con {required}.",
    choicesFor: "Scegli uno di questi valori per {option}: {values}.",
    fieldUpdate: "Modifica almeno un campo. Non usare {set} e {clear} insieme.",
    usersCreate:
      "Per accedere con password, specifica {login} e {password}. Per l’accesso esterno, specifica {subject}.",
    issueKey:
      "Ometti {expires} per una chiave senza scadenza. La chiave appare una sola volta sullo standard output.",
    png: "I PNG usano 150 DPI per impostazione predefinita. Per cambiare dimensione scegli una sola opzione tra {options}.",
    pngSize:
      "Usa al massimo un’opzione di dimensione PNG ({options}) con un intero positivo valido.",
    pngTarget: "Per impostare le dimensioni del PNG, specifica {option}.",
    engine: "Il motore predefinito è LuaLaTeX.",
    keyUnreadable:
      "Impossibile leggere la chiave amministrativa salvata. Salvala di nuovo con {command}.",
    keyPowerShell:
      "Windows PowerShell non è riuscito a salvare o leggere la chiave amministrativa. Controlla che {program} funzioni su questo computer oppure imposta la chiave in {variable}.",
    noCredential: "Manca la chiave amministrativa. Salvane una con {command}.",
    origin:
      "L’origine dell’API amministrativa non è attendibile. Controlla l’URL e le origini consentite in {variable}.",
    logoutFailed:
      "Impossibile eliminare la chiave amministrativa salvata. Controlla i permessi del file e ripeti {command}.",
    operationFailed:
      "Operazione non riuscita. Verifica lo stato con {command}.",
    unconfirmed: "L’esito è incerto. Esegui {command} prima di riprovare.",
    invalidId: "Indica un valore valido per {field}.",
    artifact: "Usa il percorso relativo del file indicato da {command}.",
    emptyDownload:
      "Il download è vuoto. Verifica che il file sia ancora disponibile.",
    apiDenied:
      "Accesso negato. Verifica chiave amministrativa, ruolo, autorizzazioni e impostazioni di Cloudflare Access.",
    apiInvalid:
      "Il server ha restituito un valore non valido per {field}. Verifica indirizzo del server e stato dell’operazione.",
    run: "Esegui {command}.",
    retryStatus: "Verifica il codice di errore e lo stato prima di riprovare.",
    checkJob:
      "Controlla il processo con {command}. L’ultimo stato noto era {status}.",
    replay:
      "Invio non confermato. Ripeti {command} con gli stessi dati e opzioni entro 24 ore dall’invio.",
    retryLookup:
      "Se lo stato non è disponibile, ripeti {command} con le stesse opzioni entro 24 ore dall’invio.",
    draftRetry:
      "Esito incerto. Ripeti lo stesso comando per la bozza con {option} {key} entro 24 ore.",
    accepted:
      "Il processo {id} è stato accettato. Verifica lo stato prima di inviarlo di nuovo.",
    interrupted:
      "L’operazione locale si è interrotta. Verifica lo stato prima di inviare di nuovo.",
    auditKey:
      "Con una chiave amministrativa attiva controlla le ultime voci con {command}.",
    replaceKey:
      "Verifica la nuova chiave con {verify}, revocala con {revoke} e generane un’altra con {create}.",
    rejected:
      "L’API amministrativa ha rifiutato la richiesta. Controlla il codice di errore e lo stato prima di riprovare.",
    env: "La chiave in {variable} resta in uso.",
    timeout: "Il tempo di attesa è scaduto.",
    jobRunning:
      "Il processo sul server non è stato annullato. Verificalo con {status} o annullalo con {cancel}.",
    manage: "Gestisci questa installazione con {manager}.",
    missingFile: "Aggiungi il file mancante {path} al progetto.",
    fileLimit: "Riduci le dimensioni di {path} a un massimo di {limit}.",
    projectLimit:
      "Riduci la dimensione complessiva dei file del progetto a non più di {limit} byte.",
    regular: "Usa un file normale in {path} anziché un collegamento simbolico.",
    texRequired: "Aggiungi almeno un file .tex al progetto.",
    input: "Specifica una cartella di progetto o un file ZIP non vuoto.",
    pdfPath: "Scegli un file di uscita con estensione .pdf.",
    badPdf: "Nessun PDF valido ricevuto. Controlla il registro di rendering.",
    previewRange: "Per {option} scegli una pagina del PDF.",
    verify: "Verifica dimensione o SHA256 fallita. Scarica di nuovo il file.",
    unsafePaths:
      "Il server ha restituito percorsi non sicuri o duplicati. Verifica i file prodotti.",
    downloadLimit:
      "Verifica l’elenco dei file. Ogni download è limitato a 1 GiB e 10.000 voci.",
    previewCount: "Richiedi al massimo 100 pagine di anteprima.",
    noPreview:
      "Anteprima non disponibile. Verifica le pagine e le dimensioni generate.",
    noSvg:
      "Questa connessione non può rigenerare solo l’SVG. Ripeti tutto il processo.",
    pngPages: "Per dimensionare il PNG, specifica {pages} e ometti {pdf}.",
    markFinal:
      "Conserva senza scadenza i risultati del processo di questa revisione.",
    unmarkFinal:
      "Ripristina la scadenza originale, che potrebbe essere già trascorsa.",
    selection: "Usa la revisione della selezione restituita da {command}.",
    confirmUrl: "Conferma l’URL di destinazione prima di copiare la chiave.",
    licenseName: "Indica il nome della licenza.",
    licenseFile: "Fornisci un file di licenza UTF-8 di massimo 64 KiB.",
    cursor: "Usa {field} della pagina precedente.",
    connect:
      "Apri un terminale o consulta le opzioni di connessione con {command}.",
    localMcp: "Esegui {command} per avviare MCP in locale tramite stdio.",
    retrySvg: "Riprova solo a generare l’SVG.",
    trustUrl:
      "Destinazione non attendibile. Controlla l’URL prima di inviare credenziali.",
    noReply:
      "Il server non ha confermato il processo. Verifica lo stato prima di inviarlo ancora.",
    json: "Scrive i risultati JSON su stdout e la diagnostica JSONL su stderr.",
    format:
      "Scegli text per le tabelle o json per lo stesso risultato di {option}.",
    clearEmail: "Rimuovi l’indirizzo email attuale.",
    entrypoint:
      "Indica il percorso relativo del file TeX principale, ad esempio {file}.",
    saveAdmin: "Salva la chiave amministrativa letta dallo standard input.",
    removeAdmin: "Rimuovi la chiave amministrativa dal dispositivo.",
    disableAccount: "Disattiva l’account.",
    enableAccount: "Riattiva l’account.",
    listUsers: "Elenca o cerca utenti.",
    scopedKey: "Emetti una chiave API con i permessi indicati.",
    jobs: "Elenca e filtra i processi.",
    jobDetails: "Mostra il processo e i file disponibili.",
    inputDownload: "Scarica lo ZIP di input o scegli un file con --file.",
    includeInput: "Includi lo ZIP di input nei risultati.",
    inputGrant:
      "Per scaricare i file di input serve un permesso separato. Indica il motivo con --reason.",
    download: "Scarica un file di output o l’intero archivio.",
    maintenance: "Verifica se la manutenzione è attiva.",
    worker: "Mostra lo stato del processo di lavoro e del rendering.",
    auditList: "Elenca e filtra le voci di audit per pagina.",
    settings: "Mostra le impostazioni attuali, le origini e le restrizioni.",
    texClear: "Cancella il paese impostato per TeX.",
    texPolicy:
      "Imposta frequenza degli aggiornamenti e criteri per le correzioni di sicurezza.",
    texHistory: "Mostra motivi ed esiti delle ultime 50 operazioni TeX.",
    packages: "Elenca o cerca pacchetti TeX installati.",
    fonts: "Elenca o cerca i caratteri disponibili.",
    language: "Specifica uno o più ID di raccolta elencati da {command}.",
    token: "Usa il token dell’anteprima di {command}.",
    providerEmail: "Indica l’email fornita dal gestore dell’identità.",
    positive: "Imposta {option} su un intero positivo.",
    outputStatus:
      "Usa {option} per vedere in {field} le modalità configurata ed effettiva, i limiti applicati e l’ultimo controllo.",
    admission:
      "{field} mostra le ultime condizioni di avvio, misure, limiti e attese. {fresh} vale false se il processo è fermo o in fase di rendering.",
    shortage:
      "{field} indica se il limite automatico per i nuovi processi è configurato e attivo.",
    health:
      "{field} distingue servizi, Docker, accettazione e avvio del rendering. Verifica in {metrics} se sono disponibili metriche.",
    waiting:
      "{field} elenca attività in attesa, motivi e termine dell’attesa più lunga.",
    states:
      "{idle} indica un arresto normale. {waiting} dura finché tornano le risorse e {unknown} indica assenza di dati recenti.",
    autoUpdate:
      "Usa {on} con {latest} per gli aggiornamenti giornalieri o {off} per quelli manuali.",
    date: "Specifica {option} in formato ISO 8601.",
    userId: "Specifica l’ID utente.",
    apiKeyId: "Specifica l’ID della chiave API di rendering.",
    dpi: "Imposta la risoluzione di {artifact} in DPI.",
    width: "Imposta la larghezza di {artifact} in pixel.",
    height: "Imposta l’altezza di {artifact} in pixel.",
    longEdge: "Imposta il lato lungo di {artifact} in pixel.",
    texRefresh:
      "Controlla gli avvisi di sicurezza firmati e gli aggiornamenti TeX pianificati.",
    schema:
      "Mostra tipo, intervallo, valore predefinito e ambito di ogni impostazione.",
    applySettings: "Applica le impostazioni verificate.",
    serverStatus:
      "Verifica attività in sospeso, servizi, credenziali mancanti, avvisi e modalità di output senza avviare servizi.",
    recover: "Completa o annulla una modifica di configurazione interrotta.",
    ingressPolicy:
      "Imposta la regola per gli aggiornamenti automatici HTTPS. Questo comando non modifica Nginx.",
    ingressManaged:
      "Il programma di installazione gestisce HTTPS. Gli aggiornamenti automatici sono attivi.",
    ingressDisabled: "Gli aggiornamenti automatici HTTPS sono disattivati.",
    ingressConfirm:
      "Conferma una volta con adopt per affidare HTTPS al programma di installazione.",
    ingressUnmanaged:
      "HTTPS non soddisfa i requisiti o non è stato possibile verificarne la gestione.",
    backupPolicy:
      "Verifica e conferma i criteri iniziali di eliminazione dei backup.",
    prepareOwner:
      "Prepara un proprietario esistente per un nuovo accesso. Senza {approval} viene mostrata solo l’anteprima.",
    setOption: "Modifica un’impostazione. Ripeti per le altre.",
    resetOption:
      "Ripristina un valore predefinito. Ripeti per altre impostazioni.",
    patch: "Leggi le modifiche da un oggetto JSON.",
    secretInput: "Fornisci tutti i segreti in un solo documento JSON privato.",
    approvalKey:
      "Alla prima configurazione specifica {file} o includi {field} nel JSON privato.",
    nonRoot: "Usa {option} per indicare un account esistente diverso da root.",
    initial: "Usa {option} solo durante la prima configurazione.",
    privateLogin: "Leggi le credenziali del proprietario da un file privato.",
    tls: "Fornisci certificato e chiave HTTPS alla prima configurazione o alla modifica dell’accesso esterno.",
    serverFormat:
      "Il formato predefinito json produce un oggetto JSON. Scegli text per le tabelle.",
    approval:
      "Per applicare la modifica, indica con {option} l’ID di approvazione dell’anteprima.",
    reason: "Specifica {option} su una riga da 1 a 500 caratteri.",
    reasonScope: "Usa {option} solo per modifiche in existing o ingress.",
    secretOnly: "Usa {option} per sostituire solo il segreto del client OIDC.",
    moreHelp:
      "Aggiungi {option} al comando per vedere le opzioni e un esempio.",
    limitBytes: "Imposta il limite totale in byte per i backup.",
    randomKey: "Per {field} indica 32 byte casuali in esadecimale minuscolo.",
    unknownSetting:
      "Impostazione sconosciuta. Cerca il nome con {list} o {schema}.",
    invalidType:
      "Il valore di {name} è del tipo sbagliato. Controlla il tipo con {command}.",
    scope:
      "Controlla {option}. Usa existing se già installato e initial per la prima configurazione.",
    secretSize: "Limita il JSON privato a 600 KiB.",
    secretFields: "Rimuovi i campi non supportati dal JSON privato.",
    setupFirst: "Completa prima la configurazione iniziale con {command}.",
    resumeSetup:
      "Configurazione interrotta. Ripeti {command} con i dati originali.",
    recovery:
      "Configurazione interrotta. Verifica lo stato con {status} prima di eseguire {recover}.",
    image:
      "Per la prima configurazione usa {setting} o l’ID SHA256 di un’immagine locale preparata.",
    inventory:
      "Questa versione non elenca le impostazioni effettive. Aggiorna prima il server.",
    outputModes: "Scegli una di queste modalità per {setting}: {modes}.",
    autoStorage:
      "La modalità automatica prova prima un volume ext4 gestito, poi le quote di progetto su ext4 o XFS.",
    storage:
      "Seleziona {modes} esplicitamente. I limiti condivisi possono offrire solo protezione parziale o monitoraggio.",
    changeMode:
      "Verifica la modalità con {preview} e applicala con {apply}. Controlla modalità effettiva e protezione con {status}.",
    install: "Installa i pacchetti necessari ({packages}).",
    rootCommands:
      "Come root, ferma il processo con {stop}, riavvia lo spazio di archiviazione con {restart} e ripristina il processo con {start}.",
    scopeDefault:
      "Il valore predefinito è existing sui server installati e initial su quelli nuovi.",
    login: "Specifica il nome di accesso con password.",
    lan: "Fornisci l’invito LAN alla prima configurazione o alla modifica dell’accesso esterno.",
    candidate: "Installa questa versione candidata alla prima configurazione.",
    backupDays: "Imposta per quanti giorni conservare i backup.",
    backupCount: "Imposta il numero massimo di backup da conservare.",
    ownerId:
      "Indica l’ID di un proprietario attivo e le credenziali per il metodo scelto.",
    method: "Scegli il metodo di accesso da preparare.",
    pipeSecrets: "Invia il JSON privato a {option} tramite pipe.",
    resumeRelease:
      "Riprendi con la versione e l’account di distribuzione originali.",
    resumeImage: "Riprendi con l’immagine di runtime preparata inizialmente.",
    migration:
      "Mantieni la distribuzione attuale. Non è possibile passare tra Cloudflare e Standalone.",
    retentionSet:
      "La conservazione è già configurata. Modificala dal pannello o con {command}.",
    runtime:
      "Preparazione e verifica del primo ambiente TeX in corso. Può richiedere qualche minuto.",
    space: "Libera almeno 5 GiB su {path} e ripeti la configurazione.",
    untrusted:
      "Percorso {path} non attendibile. Controlla proprietario e permessi.",
    state:
      "Rilevati dati di un’installazione esistente o incompleta. Verifica lo stato del ripristino con {command}.",
    staged: "Riprendi la configurazione con la versione preparata {version}.",
    rc: "La versione candidata installata richiede {option}.",
    package:
      "Installa il pacchetto {package} corrispondente prima di continuare.",
    platform:
      "Esegui la configurazione del server su un sistema con {requirements}.",
    sudo: "Su Debian o Ubuntu esegui {command} con sudo dall’installazione di sistema.",
    releaseFailed:
      "Download della versione non riuscito. Verifica la connessione HTTPS e riprova.",
    mismatch:
      "Impossibile verificare la versione installata di {component}. Controlla l’installazione prima di riprovare.",
    wizard: "Apri la configurazione guidata in modalità {scope}.",
    interface: "Scegli 1 per il terminale o 2 per il browser.",
    confirmSetup: "Digita {word} per applicare.",
    interfaceHelp:
      "Usa {web} per il browser o {cui} per il terminale. Usa {plan} per l’anteprima senza modifiche.",
    agentConnect:
      "Verifica il servizio con {status} o registralo con {connect}. Aggiungi {rotate} per cambiare chiave.",
    agentStop:
      "Usa {stop} per fermare e disattivare il servizio o {retire} per revocare prima la chiave. Usa {skip} per saltare la configurazione.",
    skipped:
      "Configurazione della connessione saltata. Puoi attivarla in seguito.",
    delivery:
      "Fornisci le impostazioni delle notifiche con {stdin}. Usa {test} per un test o {disable} per disattivare l’invio.",
    leak: "Se la chiave di firma è stata divulgata, un proprietario deve revocarla subito nella gestione del sistema. I ticket attivi saranno invalidati.",
    ingress:
      "Usa {option} per modificare HTTPS e accesso di rete in un’installazione Standalone esistente.",
    ack: "Elenca i punti di ripristino con {status}. Esegui {command} solo dopo aver verificato versione, accesso e rendering.",
    ackEffect:
      "La conferma permette l’eliminazione automatica e ulteriori aggiornamenti.",
    restore: "Se il ripristino si interrompe, esegui {command}.",
    relay:
      "Verifica il relay HTTPS con {status}, attivalo con {enable} o disattivalo con {disable}.",
    account: "Scegli un account di distribuzione esistente diverso da root.",
    prepare:
      "Verranno preparati la versione firmata {version}, i pacchetti di sistema, i percorsi Node.js, gli account di servizio e Docker senza root.",
    advisory:
      "L’immagine TeX in uso è interessata. Consulta gli avvisi di sicurezza per {ids}.",
    operation: "L’ID dell’operazione è {id}.",
    operationState: "Lo stato dell’operazione {id} è {status}.",
    receipt:
      "Il server potrebbe aver emesso una chiave senza conferma della ricezione. Verifica prima di emetterne un’altra.",
    matchCreated:
      "Confronta nome della chiave, account di servizio e ora di creazione nel registro di audit.",
    matchRotated:
      "Cerca l’ID originale nel campo {field} del registro di audit. L’ID di destinazione identifica la nuova chiave.",
    addMissing: "Mancano alcuni file. Aggiungili con {option}.",
    backupFirst: "Crea il primo backup.",
    backupConfirm:
      "Per confermare il criterio di conservazione, passa il token dell’anteprima con {option}.",
    previewInvalid:
      "L’anteprima del periodo di conservazione non è valida. Verifica l’indirizzo del server ed esegui di nuovo {command}.",
    pressure:
      "Per {fields}, indica una percentuale maggiore di 0 e fino a 100, oppure off. I nuovi processi attendono finché full avg10 raggiunge o supera il limite.",
    shortageMinutes:
      "Imposta {field} tra 5 e 1440 minuti o su 0 per disattivare il limite. Se per tutto questo tempo nessun processo può avviarsi per mancanza di risorse, i nuovi processi vengono rifiutati.",
  }),
  ru: () => ({
    pickKeys: "Выберите с помощью {keys} и Enter или введите номер",
    pickDownload: "Выберите документ для скачивания",
    pickTarget: "Выберите объект",
    deleteTarget: "Удалить {target}? Отменить это действие нельзя.",
    cannotUndo: "Отменить это действие нельзя.",
    signInSource: "Сервис входа",
    signInSourceId: "ID в сервисе входа",
    email: "Электронная почта",
    publicAddress: "Публичный адрес",
    plannedAction: "Действие",
    empty: "Нет",
    manual: "Ввести ID",
    next: "Ещё",
    keyInUse: "Используется. Удаление невозможно.",
    planHelp:
      "В терминале опустите {option}, проверьте план и введите y для применения.",
    retentionQuestion: "Применить эти настройки хранения?",
    approvalHelp:
      "В терминале опустите --approval для проверки и введите y для применения.",
    archiveHelp:
      "В терминале опустите --approval и введите точное имя архива для восстановления.",
    pickHelp:
      "В терминале опустите ID и выберите с помощью стрелок вверх и вниз и Enter. Esc отменяет выбор.",
    deniedList: "Нет доступа к списку. Введите ID.",
    untitled: "Без названия",
    hostnameUnproven:
      "Изменить или вернуть имя хоста нельзя. Текущий набор способов входа ещё не проверен.",
    hostnameInput:
      "Введите новый HTTPS-адрес с портом, если он нестандартный. Ввод скрыт.",
    hostnamePlan:
      "Переход с {current} на {target}. Проверьте DNS, сертификат и адреса возврата OIDC для обоих имён, если используется OIDC.",
    hostnamePrevious: "Сохранённый адрес {origin} будет заменён или удалён.",
    hostnameOwner:
      "До {time} откройте {origin} из нужной сети. Войдите как один и тот же владелец каждым способом в отдельных приватных сеансах. Затем откройте адрес GET.",
    hostnameType: "Для подтверждения введите {word}",
    returnSafety:
      "Используйте закрытый терминал root без записи сеанса. Для OIDC заранее отключите запись тел запросов, параметров URL, заголовков и ответов на внешних прокси.",
    returnChoice:
      "Введите {policy} для возврата прежней политики входа или {retained} для возврата подтверждённого прежнего секрета OIDC. Ввод скрыт. До подтверждения отмените действие с помощью Ctrl+C.",
    returnOwner:
      "Введите ID активного владельца, зарегистрированного у целевого провайдера OIDC.",
    returnPairing:
      "В приватном окне откройте /login/recovery/ на доверенном публичном сайте. Проверьте хост и порт HTTPS до ввода одноразового кода. Перед входом сверьте адрес провайдера.",
    returnApprove:
      "После {choice} вход будет выполняться через {mode}. Для подтверждения введите в точности {word}",
    returnCancelled: "Отмена или истечение времени. Начните проверку заново.",
    returnDone:
      "Возврат завершён. Проверьте новый вход владельца в приватном окне.",
    oidcHelp:
      "Проверяйте состояние OIDC командой status. В терминале используйте confirm для подтверждения нового входа владельца или discard для удаления предыдущей локальной копии.",
    oidcSignIn:
      "Войдите сейчас через OIDC как {owner} в приватном окне и нажмите Enter в течение пяти минут.",
    oidcApprove: "Подтвердить текущий секрет OIDC по этому входу?",
    oidcDiscard: "Удалить только предыдущую локальную копию?",
    oidcLeak:
      "При утечке немедленно отзовите секрет у провайдера. Удалите сохранённую локальную копию.",
    oidcConfirmed: "Текущий секрет OIDC подтверждён.",
    oidcUnconfirmed: "Текущий секрет OIDC не подтверждён.",
    oidcRetained: "Предыдущий секрет хранится с {since}.",
    oidcEmpty: "Предыдущий секрет не хранится.",
    listOneOffSources:
      "Покажите исходники разовых преобразований, начиная с новых.",
    sourceFileName: "Ищите по имени файла или пути.",
    sourceProject: "Ищите по названию или ID проекта.",
    sourceDate: "Отберите по дате создания в UTC.",
    jobDownload: "Скачайте результаты задания.",
    showOutputRetention: "Покажите срок хранения результатов проекта.",
    outputHours: "Задайте срок хранения в часах.",
    immediateCleanup:
      "В режиме latest удалите предыдущий результат после успешного завершения более позднего задания.",
    jobBundle: "Сохраните исходник и результаты в одном ZIP-архиве.",
    planRetention:
      "Проверьте последствия сокращения сроков хранения имеющихся результатов или исходников.",
    applyRetention: "Сократите только проверенные сроки.",
    reviewedPlanHash:
      "Примените проверенные изменения с помощью planHash из предварительного просмотра.",
    usage: "Использование",
    commands: "Команды",
    options: "Параметры",
    global: "Общие параметры",
    arguments: "Аргументы",
    example: "Пример",
    help: "Показать справку",
    version: "Показать версию",
    required: "обязательно",
    default: "по умолчанию",
    choices: "варианты",
    confirm: "Подтвердить",
    beforeRetry: "Перед повтором проверьте состояние.",
    secret: "Секрет",
    logout:
      "Ключ на сервере остаётся действительным. Для отзыва выполните {command}.",
    stdin: "Перенаправьте стандартный ввод и закройте поток.",
    target: "Укажите новый путь к файлу.",
    network: "Нет соединения или связь прервана.",
    rate: "Слишком много запросов. Повторите позже.",
    reuse: "Для того же запроса используйте тот же ключ.",
    retention:
      "Укажите все три лимита для просмотра изменений. Без них выводятся текущие правила.",
    setLimits:
      "Задайте три лимита перед {command}. При необходимости подтвердите через {token}.",
    ownerLimit: "Только владелец может смягчить ограничение.",
    samePreview: "Повторите параметры предпросмотра без изменений.",
    permission:
      "Используйте sudo на сервере. Секреты должны быть в обычных закрытых файлах root или вызывающего пользователя.",
    zero: "0 сохраняет только защищённые копии.",
    terminal:
      "Нужен интерактивный терминал. Для проверки используйте {option}.",
    get: "Укажите имя с точками или переменную окружения.",
    review:
      "Просмотр изменений, затронутых служб, предупреждений и ID подтверждения без применения.",
    optional: "необязательно",
    exit: "Выход",
    back: "Назад",
    invalidList: "Незакрытая кавычка или обратная косая черта в конце.",
    hyphen: "Значения не могут начинаться с дефиса.",
    url: "Укажите URL без имени пользователя и пароля.",
    https:
      "Используйте HTTPS. HTTP разрешён только для адресов обратной связи.",
    path: "Укажите отдельную папку вывода с постоянным путём.",
    missing: "Укажите обязательный аргумент {option}.",
    checkHelp: "Неверные аргументы. Проверьте синтаксис с помощью {command}.",
    one: "Укажите ровно один из параметров: {options}.",
    atLeast: "Укажите хотя бы один из параметров: {options}.",
    requires: "Используйте {option} только вместе с {required}.",
    choicesFor: "Выберите одно из значений для {option}: {values}.",
    fieldUpdate: "Измените хотя бы одно поле. Нельзя сочетать {set} и {clear}.",
    usersCreate:
      "Для входа по паролю укажите {login} и {password}. Для внешнего входа укажите {subject}.",
    issueKey:
      "Для бессрочного ключа пропустите {expires}. Ключ выводится в стандартный поток только один раз.",
    png: "По умолчанию PNG имеет разрешение 150 DPI. Для изменения размера задайте один из параметров {options}.",
    pngSize:
      "Задайте не более одного параметра размера PNG ({options}) целым положительным числом в допустимых пределах.",
    pngTarget: "Чтобы задать размер PNG, укажите {option}.",
    engine: "По умолчанию используется LuaLaTeX.",
    keyUnreadable:
      "Не удалось прочитать сохранённый ключ администратора. Сохраните его заново командой {command}.",
    keyPowerShell:
      "Windows PowerShell не удалось сохранить или прочитать ключ администратора. Проверьте, что {program} запускается на этом компьютере, или задайте ключ в {variable}.",
    noCredential: "Нет ключа администратора. Сохраните его командой {command}.",
    origin:
      "Источник API администрирования не является доверенным. Проверьте URL и разрешённые источники в {variable}.",
    logoutFailed:
      "Не удалось удалить сохранённый ключ администратора. Проверьте права на файл и повторите {command}.",
    operationFailed:
      "Операция не удалась. Проверьте состояние командой {command}.",
    unconfirmed:
      "Результат неизвестен. Перед повторной попыткой выполните {command}.",
    invalidId: "Укажите допустимое значение {field}.",
    artifact: "Укажите относительный путь к файлу из вывода {command}.",
    emptyDownload: "Загруженный файл пуст. Проверьте, доступен ли он ещё.",
    apiDenied:
      "Доступ запрещён. Проверьте ключ администратора, роль, права и настройки Cloudflare Access.",
    apiInvalid:
      "Сервер вернул неверное значение {field}. Проверьте адрес сервера и состояние операции.",
    run: "Выполните {command}.",
    retryStatus: "Перед повтором проверьте код ошибки и текущее состояние.",
    checkJob:
      "Проверьте задание командой {command}. Последнее известное состояние — {status}.",
    replay:
      "Не удалось подтвердить отправку. В течение 24 часов после отправки повторите {command} с теми же данными и параметрами.",
    retryLookup:
      "Если состояние недоступно, повторите {command} с теми же параметрами в течение 24 часов после отправки.",
    draftRetry:
      "Результат неизвестен. В течение 24 часов повторите ту же команду для черновика с {option} {key}.",
    accepted:
      "Задание {id} принято. Проверьте состояние перед повторной отправкой.",
    interrupted:
      "Локальная операция прервана. Перед повторной отправкой проверьте состояние задания.",
    auditKey:
      "С действующим ключом администратора проверьте последние записи командой {command}.",
    replaceKey:
      "Проверьте новый ключ командой {verify}, отзовите его командой {revoke} и выпустите другой командой {create}.",
    rejected:
      "API администрирования отклонил запрос. Перед повтором проверьте код ошибки и состояние.",
    env: "Ключ из {variable} по-прежнему используется.",
    timeout: "Время ожидания истекло.",
    jobRunning:
      "Задание на сервере не отменено. Проверьте его командой {status} или отмените командой {cancel}.",
    manage: "Управляйте установкой через {manager}.",
    missingFile: "Добавьте в проект недостающий файл {path}.",
    fileLimit: "Уменьшите размер {path} до {limit} или меньше.",
    projectLimit:
      "Уменьшите общий размер файлов проекта до {limit} байт или меньше.",
    regular:
      "Используйте обычный файл по пути {path} вместо символической ссылки.",
    texRequired: "Добавьте в проект хотя бы один файл .tex.",
    input: "Укажите каталог проекта или непустой ZIP-архив.",
    pdfPath: "Укажите выходной файл с расширением .pdf.",
    badPdf: "Не получен корректный PDF. Проверьте журнал обработки.",
    previewRange: "Укажите для {option} существующую страницу PDF.",
    verify: "Размер или SHA256 не совпадает. Скачайте файл заново.",
    unsafePaths:
      "Сервер вернул небезопасные или повторяющиеся пути. Проверьте выходные файлы.",
    downloadLimit:
      "Проверьте список файлов. За раз можно скачать до 1 ГиБ и 10 000 элементов.",
    previewCount: "Запросите не более 100 страниц предпросмотра.",
    noPreview:
      "Предпросмотр недоступен. Проверьте созданные страницы и размеры.",
    noSvg:
      "Это подключение не позволяет повторить только создание SVG. Повторите всё задание.",
    pngPages: "Для выбора размера PNG задайте {pages} и уберите {pdf}.",
    markFinal: "Сохраните результаты задания этой версии бессрочно.",
    unmarkFinal: "Восстановите исходный срок хранения. Он мог уже истечь.",
    selection: "Используйте версию выбора из ответа {command}.",
    confirmUrl: "Подтвердите URL назначения перед копированием ключа.",
    licenseName: "Укажите название лицензии.",
    licenseFile: "Укажите файл лицензии в UTF-8 размером до 64 КиБ.",
    cursor: "Используйте {field} с предыдущей страницы.",
    connect:
      "Откройте терминал или посмотрите параметры подключения командой {command}.",
    localMcp: "Выполните {command} для локального запуска MCP через stdio.",
    retrySvg: "Повторите только создание SVG.",
    trustUrl:
      "Адрес не является доверенным. Проверьте URL перед отправкой учётных данных.",
    noReply:
      "Сервер не подтвердил приём задания. Проверьте состояние перед повторной отправкой.",
    json: "Выводит результаты в формате JSON в stdout, а диагностику в JSONL в stderr.",
    format:
      "Выберите text для таблиц или json для такого же вывода, как у {option}.",
    clearEmail: "Удалите текущий адрес почты.",
    entrypoint:
      "Укажите относительный путь к главному файлу TeX, например {file}.",
    saveAdmin: "Сохраните ключ администратора из стандартного ввода.",
    removeAdmin: "Удалите ключ администратора с этого устройства.",
    disableAccount: "Отключите учётную запись.",
    enableAccount: "Включите учётную запись снова.",
    listUsers: "Выведите список пользователей или найдите пользователя.",
    scopedKey: "Выпустите ключ API с заданными правами.",
    jobs: "Просмотрите и отфильтруйте задания.",
    jobDetails: "Покажите задание и доступные файлы.",
    inputDownload:
      "Скачайте ZIP с исходными файлами или выберите один файл с помощью --file.",
    includeInput: "Добавьте ZIP с исходными файлами к результатам.",
    inputGrant:
      "Для скачивания исходных файлов нужно отдельное разрешение. Укажите причину с помощью --reason.",
    download: "Скачайте один выходной файл или весь архив.",
    maintenance: "Проверьте, включён ли режим обслуживания.",
    worker: "Покажите состояние обработчика и рендеринга.",
    auditList: "Выведите и отфильтруйте записи аудита по страницам.",
    settings: "Покажите текущие настройки, их источники и ограничения.",
    texClear: "Сбросьте выбор страны для TeX.",
    texPolicy: "Задайте частоту обновлений и правила обновлений безопасности.",
    texHistory: "Покажите причины и результаты последних 50 операций TeX.",
    packages: "Выведите список установленных пакетов TeX или найдите нужный.",
    fonts: "Выведите список доступных шрифтов или найдите нужный.",
    language:
      "Укажите один или несколько идентификаторов коллекций из вывода {command}.",
    token: "Используйте токен из предпросмотра {command}.",
    providerEmail: "Укажите адрес почты от поставщика удостоверений.",
    positive: "Задайте для {option} целое положительное число.",
    outputStatus:
      "С {option} в {field} видны заданный и фактический режимы, действующие ограничения и последняя проверка.",
    admission:
      "{field} показывает последние условия запуска, замеры, лимиты и время ожидания. {fresh} равно false, если обработчик остановлен или занят рендерингом.",
    shortage:
      "{field} показывает, настроено ли автоматическое ограничение новых заданий и действует ли оно.",
    health:
      "{field} отдельно показывает службы, Docker, приём заданий и запуск рендеринга. Доступность метрик указана в {metrics}.",
    waiting:
      "{field} показывает ожидающие задачи, причины и время окончания самого долгого ожидания.",
    states:
      "{idle} означает штатную остановку, {waiting} — ожидание ресурсов, {unknown} — отсутствие актуальных данных.",
    autoUpdate:
      "Для ежедневных обновлений укажите {on} вместе с {latest}, для ручных — {off}.",
    date: "Укажите {option} в формате ISO 8601.",
    userId: "Укажите ID пользователя.",
    apiKeyId: "Укажите ID ключа API рендеринга.",
    dpi: "Задайте разрешение {artifact} в DPI.",
    width: "Задайте ширину {artifact} в пикселях.",
    height: "Задайте высоту {artifact} в пикселях.",
    longEdge: "Задайте длинную сторону {artifact} в пикселях.",
    texRefresh:
      "Проверьте подписанные уведомления безопасности и плановые обновления TeX.",
    schema:
      "Покажите тип, диапазон, значение по умолчанию и область каждой настройки.",
    applySettings: "Примените проверенные настройки.",
    serverStatus:
      "Проверьте задачи, службы, недостающие учётные данные, предупреждения и режим вывода без запуска служб.",
    recover: "Завершите или отмените прерванное изменение настроек.",
    ingressPolicy:
      "Настройте автоматическое обновление параметров HTTPS. Эта команда не меняет Nginx.",
    ingressManaged: "Установщик управляет HTTPS. Автообновления включены.",
    ingressDisabled: "Автообновления настроек HTTPS отключены.",
    ingressConfirm:
      "Один раз подтвердите передачу управления HTTPS установщику с помощью adopt.",
    ingressUnmanaged:
      "HTTPS не соответствует требованиям или не удалось проверить, кто им управляет.",
    backupPolicy:
      "Проверьте и подтвердите начальные правила удаления резервных копий.",
    prepareOwner:
      "Подготовьте владельца к новому способу входа. Без {approval} доступен только предпросмотр.",
    setOption: "Измените одну настройку. Для других повторите параметр.",
    resetOption:
      "Верните значение по умолчанию. Для других настроек повторите параметр.",
    patch: "Считайте изменения настроек из объекта JSON.",
    secretInput: "Передайте все секреты в одном закрытом документе JSON.",
    approvalKey:
      "При первой настройке укажите {file} или добавьте {field} в закрытый документ JSON.",
    nonRoot:
      "Укажите в {option} существующую учётную запись, отличную от root.",
    initial: "Используйте {option} только при первой настройке.",
    privateLogin: "Прочтите данные для входа владельца из закрытого файла.",
    tls: "Укажите сертификат и ключ HTTPS при первой настройке или смене внешнего доступа.",
    serverFormat:
      "По умолчанию json выводит один объект JSON. Для таблиц выберите text.",
    approval:
      "Чтобы применить изменение, укажите в {option} ID подтверждения из предпросмотра.",
    reason: "Укажите {option} одной строкой от 1 до 500 символов.",
    reasonScope:
      "Используйте {option} только при изменениях в existing или ingress.",
    secretOnly:
      "Чтобы заменить только секрет клиента OIDC, используйте {option}.",
    moreHelp: "Добавьте {option} к команде, чтобы увидеть параметры и пример.",
    limitBytes: "Задайте общий лимит резервных копий в байтах.",
    randomKey:
      "Задайте {field} как 32 случайных байта в шестнадцатеричном виде строчными буквами.",
    unknownSetting:
      "Неизвестная настройка. Проверьте имя командой {list} или {schema}.",
    invalidType:
      "Неверный тип значения {name}. Проверьте его командой {command}.",
    scope:
      "Проверьте {option}. После установки используйте existing, при первой настройке — initial.",
    secretSize: "Ограничьте закрытый документ JSON до 600 КиБ.",
    secretFields: "Удалите неподдерживаемые поля из закрытого документа JSON.",
    setupFirst: "Сначала завершите начальную настройку командой {command}.",
    resumeSetup: "Настройка прервана. Повторите {command} с исходными данными.",
    recovery:
      "Настройка прервана. Перед запуском {recover} проверьте состояние командой {status}.",
    image:
      "При первой настройке используйте {setting} или SHA256 ID подготовленного локального образа.",
    inventory:
      "Эта версия не показывает действующие настройки. Сначала обновите сервер.",
    outputModes: "Выберите режим {setting} из списка: {modes}.",
    autoStorage:
      "Автоматический режим сначала пробует управляемый том ext4, затем проектные квоты ext4 или XFS.",
    storage:
      "Выберите {modes} явно. Общие лимиты могут обеспечить лишь частичную защиту или наблюдение.",
    changeMode:
      "Проверьте режим командой {preview} и примените командой {apply}. Проверьте действующий режим и защиту командой {status}.",
    install: "Установите нужные пакеты ({packages}).",
    rootCommands:
      "От имени root остановите обработчик командой {stop}, перезапустите хранилище командой {restart} и восстановите обработчик командой {start}.",
    scopeDefault:
      "По умолчанию на настроенных серверах используется existing, на новых — initial.",
    login: "Укажите имя для входа по паролю.",
    lan: "Укажите приглашение LAN при первой настройке или смене внешнего доступа.",
    candidate: "Установите эту предварительную версию при первой настройке.",
    backupDays: "Задайте срок хранения резервных копий в днях.",
    backupCount: "Задайте максимальное число хранимых резервных копий.",
    ownerId:
      "Укажите ID активного владельца и данные для выбранного способа входа.",
    method: "Выберите способ входа для настройки.",
    pipeSecrets: "Передайте закрытый документ JSON в {option} через канал.",
    resumeRelease:
      "Продолжите настройку с исходной версией и учётной записью развёртывания.",
    resumeImage:
      "Продолжите с исходным подготовленным образом среды выполнения.",
    migration:
      "Сохраните тип развёртывания. Переход между Cloudflare и Standalone не поддерживается.",
    retentionSet:
      "Хранение уже настроено. Измените его в панели управления или командой {command}.",
    runtime:
      "Идёт подготовка и проверка первой среды TeX. Это может занять несколько минут.",
    space: "Освободите не менее 5 ГиБ на {path} и повторите настройку.",
    untrusted:
      "Путь {path} не является доверенным. Проверьте владельца и права.",
    state:
      "Найдены данные прошлой или незавершённой установки. Проверьте состояние восстановления командой {command}.",
    staged: "Продолжите настройку с подготовленной версией {version}.",
    rc: "Для установленной предварительной версии укажите {option}.",
    package: "Прежде чем продолжить, установите подходящий пакет {package}.",
    platform: "Для настройки сервера требуется {requirements}.",
    sudo: "На Debian или Ubuntu выполните системную команду {command} через sudo.",
    releaseFailed:
      "Не удалось скачать выпуск. Проверьте соединение HTTPS и повторите попытку.",
    mismatch:
      "Не удалось проверить установленную версию {component}. Проверьте установку перед повтором.",
    wizard: "Откройте мастер настройки в режиме {scope}.",
    interface: "Введите 1 для терминала или 2 для браузера.",
    confirmSetup: "Для применения введите {word}.",
    interfaceHelp:
      "Для браузера укажите {web}, для терминала — {cui}. Для просмотра без изменений укажите {plan}.",
    agentConnect:
      "Проверьте службу с помощью {status} или зарегистрируйте её с помощью {connect}. Для замены ключа добавьте {rotate}.",
    agentStop:
      "С {stop} служба останавливается и отключается, с {retire} сначала отзывается ключ. Для пропуска настройки укажите {skip}.",
    skipped: "Настройка подключения пропущена. Его можно включить позже.",
    delivery:
      "Передайте настройки уведомлений через {stdin}. Для проверки используйте {test}, для отключения доставки — {disable}.",
    leak: "При утечке ключа подписи владелец должен немедленно отозвать его в настройках системы. Действующие билеты станут недействительными.",
    ingress:
      "Используйте {option} для изменения HTTPS и сетевого доступа в установленной системе Standalone.",
    ack: "Выведите точки восстановления командой {status}. Запускайте {command} только после проверки версии, входа и рендеринга.",
    ackEffect:
      "Подтверждение разрешает автоматическое удаление и дальнейшие обновления.",
    restore: "Если восстановление прервано, выполните {command}.",
    relay:
      "Проверьте ретранслятор HTTPS командой {status}, включите командой {enable} или отключите командой {disable}.",
    account:
      "Выберите существующую учётную запись развёртывания, отличную от root.",
    prepare:
      "Будут подготовлены подписанная версия {version}, системные пакеты, пути Node.js, служебные учётные записи и Docker без root.",
    advisory:
      "Работающий образ TeX затронут. Проверьте уведомления безопасности для {ids}.",
    operation: "Идентификатор операции — {id}.",
    operationState: "Состояние операции {id} — {status}.",
    receipt:
      "Сервер мог выпустить ключ, но получение не подтверждено. Проверьте это перед повторным выпуском.",
    matchCreated:
      "Сверьте имя ключа, служебную учётную запись и время создания в журнале аудита.",
    matchRotated:
      "Найдите ID прежнего ключа в поле {field} журнала аудита. ID цели записи указывает новый ключ.",
    addMissing: "Не хватает файлов. Добавьте их с помощью {option}.",
    backupFirst: "Создайте первую резервную копию.",
    backupConfirm:
      "Для подтверждения правил хранения передайте токен предварительного просмотра через {option}.",
    previewInvalid:
      "Сервер вернул неверные данные о сроке хранения. Проверьте адрес сервера и повторите {command}.",
    pressure:
      "Для {fields} укажите процент больше 0 и не выше 100 или off. Новые задания ждут, пока full avg10 не опустится ниже предела.",
    shortageMinutes:
      "Укажите для {field} от 5 до 1440 минут или 0 для отключения. Если за это время из-за нехватки ресурсов не удастся запустить ни одного задания, новые задания будут отклоняться.",
  }),
  tr: () => ({
    pickKeys: "{keys} ve Enter ile seçin veya numara girin",
    pickDownload: "İndirilecek belgeyi seçin",
    pickTarget: "Hedefi seçin",
    deleteTarget: "{target} silinsin mi? Bu işlem geri alınamaz.",
    cannotUndo: "Bu işlem geri alınamaz.",
    signInSource: "Oturum açma sağlayıcısı",
    signInSourceId: "Sağlayıcıdaki kimlik",
    email: "E-posta",
    publicAddress: "Genel adres",
    plannedAction: "İşlem",
    empty: "Yok",
    manual: "ID gir",
    next: "Daha fazla",
    keyInUse: "Kullanımda. Silinemez.",
    planHelp:
      "Terminalde {option} olmadan planı inceleyin ve uygulamak için y yazın.",
    retentionQuestion: "Bu saklama ayarları uygulansın mı?",
    approvalHelp:
      "Terminalde --approval seçeneğini atlayın, inceleyin ve uygulamak için y yazın.",
    archiveHelp:
      "Terminalde --approval seçeneğini atlayın ve geri yüklemek için arşiv adını tam olarak yazın.",
    pickHelp:
      "Terminalde ID yazmadan yukarı ve aşağı okları ve Enter ile seçin. Esc iptal eder.",
    deniedList: "Listeleme izniniz yok. ID girin.",
    untitled: "Başlıksız",
    hostnameUnproven:
      "Geçerli oturum açma yöntemleri birlikte doğrulanmadığı için ana bilgisayar adı değiştirilemez veya geri alınamaz.",
    hostnameInput:
      "Yeni HTTPS kaynağını ve standart dışıysa bağlantı noktasını girin. Giriş gizlidir.",
    hostnamePlan:
      "{current} yerine {target} kullanılacak. İki ad için DNS, sertifika ve varsa OIDC dönüş adreslerini denetleyin.",
    hostnamePrevious: "Kayıtlı {origin} değiştirilecek veya silinecek.",
    hostnameOwner:
      "{time} öncesinde hedef ağdan {origin} adresini açın. Aynı sahip olarak her yöntemle ayrı gizli oturumlarda giriş yapın. Sonra GET adresini açın.",
    hostnameType: "Onaylamak için {word} yazın",
    returnSafety:
      "Kaydedilmeyen özel bir root terminali kullanın. OIDC için önce uç sunucularda gövde, sorgu, başlık ve yanıt kaydını kapatın.",
    returnChoice:
      "Önceki giriş ilkesi için {policy}, onaylanmış önceki OIDC gizli anahtarı için {retained} yazın. Giriş gizlidir. Onaydan önce Ctrl+C ile iptal edebilirsiniz.",
    returnOwner:
      "Hedef OIDC sağlayıcısına kayıtlı etkin bir sahibin kimliğini girin.",
    returnPairing:
      "Özel pencerede güvenilir genel sitenin /login/recovery/ yolunu açın. Tek kullanımlık kodu girmeden önce HTTPS ana bilgisayarını ve bağlantı noktasını doğrulayın. Oturum açmadan önce sağlayıcının adresini kontrol edin.",
    returnApprove:
      "{choice} sonrasında giriş yöntemi {mode} olacak. Onaylamak için aynen şunu yazın. {word}",
    returnCancelled:
      "İptal edildi veya süre doldu. Yeniden denemek için yeni bir inceleme başlatın.",
    returnDone:
      "Geri dönüş tamamlandı. Özel pencerede sahip olarak yeniden oturum açmayı deneyin.",
    oidcHelp:
      "OIDC durumunu status ile kontrol edin. Terminalde, sahibin yeni oturumunu onaylamak için confirm veya önceki yerel kopyayı silmek için discard kullanın.",
    oidcSignIn:
      "Şimdi gizli pencerede {owner} olarak OIDC ile oturum açın ve beş dakika içinde Enter tuşuna basın.",
    oidcApprove: "Bu oturumla geçerli OIDC gizli anahtarı onaylansın mı?",
    oidcDiscard: "Yalnızca önceki yerel kopya silinsin mi?",
    oidcLeak:
      "Gizli anahtar sızarsa sağlayıcıda hemen iptal edin. Saklanan yerel kopyayı silin.",
    oidcConfirmed: "Geçerli OIDC gizli anahtarı onaylandı.",
    oidcUnconfirmed: "Geçerli OIDC gizli anahtarı onaylanmadı.",
    oidcRetained: "Önceki gizli anahtar {since} tarihinden beri saklanıyor.",
    oidcEmpty: "Önceki gizli anahtar saklanmıyor.",
    listOneOffSources:
      "Tek seferlik dönüşümlerin girdilerini en yeniden başlayarak listeleyin.",
    sourceFileName: "Dosya adına veya yoluna göre arayın.",
    sourceProject: "Proje adına veya kimliğine göre arayın.",
    sourceDate: "UTC oluşturma tarihine göre filtreleyin.",
    jobDownload: "İşin sonuçlarını indirin.",
    showOutputRetention: "Proje sonuçlarının ne kadar saklandığını gösterin.",
    outputHours: "Saklama süresini saat olarak ayarlayın.",
    immediateCleanup:
      "latest ile sonraki bir iş başarılı olduğunda önceki sonucu silin.",
    jobBundle: "Özgün girdiyi ve sonuçları tek bir ZIP dosyasına kaydedin.",
    planRetention:
      "Mevcut sonuçların veya girdilerin saklama sürelerini kısaltmanın etkisini inceleyin.",
    applyRetention: "Yalnızca incelediğiniz süreleri kısaltın.",
    reviewedPlanHash:
      "İncelediğiniz değişiklikleri uygulamak için önizlemedeki planHash değerini kullanın.",
    usage: "Kullanım",
    commands: "Komutlar",
    options: "Seçenekler",
    global: "Genel seçenekler",
    arguments: "Bağımsız değişkenler",
    example: "Örnek",
    help: "Yardımı göster",
    version: "Sürümü göster",
    required: "zorunlu",
    default: "varsayılan",
    choices: "seçenekler",
    confirm: "Onayla",
    beforeRetry: "Yeniden denemeden önce durumu kontrol edin.",
    secret: "Gizli değer",
    logout: "Anahtar sunucuda geçerli kalır. İptal için {command} çalıştırın.",
    stdin: "Standart girdiyi yönlendirin ve akışı kapatın.",
    target: "Yeni bir dosya yolu seçin.",
    network: "Bağlantı kurulamadı veya kesildi.",
    rate: "Çok fazla istek var. Bekleyip yeniden deneyin.",
    reuse: "Aynı istek için aynı anahtarı kullanın.",
    retention:
      "Önizleme için üç sınırı da belirtin. Geçerli ilke için tümünü atlayın.",
    setLimits:
      "Üç sınırı {command} öncesinde girin. Gerekirse {token} ile onaylayın.",
    ownerLimit: "Sınırı yalnızca sahip gevşetebilir.",
    samePreview: "Önizlemedeki seçenekleri aynen tekrarlayın.",
    permission:
      "Sunucuda sudo kullanın. Gizli dosyalar root veya çağıran kullanıcıya ait normal ve özel dosyalar olmalıdır.",
    zero: "0 yalnızca korumalı yedekleri tutar.",
    terminal:
      "Etkileşimli terminal gerekir. Kurulumu {option} ile kontrol edin.",
    get: "Noktalı ad veya ortam değişkeni kullanın.",
    review:
      "Uygulamadan değişiklikleri, etkilenen hizmetleri, uyarıları ve onay kimliğini inceleyin.",
    optional: "isteğe bağlı",
    exit: "Çıkış",
    back: "Geri",
    invalidList: "Tırnak kapanmamış veya sonda ters eğik çizgi var.",
    hyphen: "Değerler kısa çizgiyle başlayamaz.",
    url: "Kullanıcı adı veya parola içermeyen URL kullanın.",
    https: "HTTPS kullanın. HTTP yalnızca geri döngüde kullanılabilir.",
    path: "Sabit yollu ayrı bir çıktı dizini kullanın.",
    missing: "Gerekli {option} bağımsız değişkenini belirtin.",
    checkHelp:
      "Bağımsız değişkenler geçersiz. Söz dizimini {command} ile kontrol edin.",
    one: "Şu seçeneklerden yalnızca birini belirtin: {options}.",
    atLeast: "Şu seçeneklerden en az birini belirtin: {options}.",
    requires: "{option} seçeneğini yalnızca {required} ile kullanın.",
    choicesFor: "{option} için şu değerlerden birini seçin: {values}.",
    fieldUpdate:
      "En az bir alanı değiştirin. {set} ile {clear} birlikte kullanılamaz.",
    usersCreate:
      "Parolayla giriş için {login} ve {password} belirtin. Harici giriş için {subject} belirtin.",
    issueKey:
      "Süresiz anahtar için {expires} seçeneğini atlayın. Anahtar standart çıktıda yalnızca bir kez görünür.",
    png: "PNG varsayılanı 150 DPI’dır. Boyutu değiştirmek için {options} seçeneklerinden birini kullanın.",
    pngSize:
      "En fazla bir PNG boyutu seçeneğine ({options}) izin verilen aralıkta pozitif bir tam sayı girin.",
    pngTarget: "PNG boyutunu ayarlamak için {option} belirtin.",
    engine: "Varsayılan motor LuaLaTeX’tir.",
    keyUnreadable:
      "Kayıtlı yönetici anahtarı okunamadı. Anahtarı {command} ile yeniden kaydedin.",
    keyPowerShell:
      "Windows PowerShell yönetici anahtarını kaydedemedi veya okuyamadı. Bu bilgisayarda {program} programının çalıştığını kontrol edin ya da anahtarı {variable} içinde ayarlayın.",
    noCredential: "Yönetici anahtarı yok. {command} ile bir anahtar kaydedin.",
    origin:
      "Yönetim API’sinin kaynağı güvenilir değil. URL’yi ve {variable} içindeki izin verilen kaynakları kontrol edin.",
    logoutFailed:
      "Kayıtlı yönetici anahtarı silinemedi. Dosya izinlerini kontrol edip {command} komutunu yineleyin.",
    operationFailed: "İşlem başarısız oldu. Durumu {command} ile kontrol edin.",
    unconfirmed:
      "Sonuç bilinmiyor. Yeniden denemeden önce {command} çalıştırın.",
    invalidId: "{field} için geçerli bir değer girin.",
    artifact: "{command} komutunun gösterdiği göreli dosya yolunu kullanın.",
    emptyDownload:
      "İndirilen dosya boş. Dosyanın hâlâ erişilebilir olduğunu doğrulayın.",
    apiDenied:
      "Erişim reddedildi. Yönetici anahtarını, rolü, izin kapsamlarını ve Cloudflare Access ayarlarını kontrol edin.",
    apiInvalid:
      "Sunucu geçersiz bir {field} değeri döndürdü. Sunucu adresini ve işlem durumunu kontrol edin.",
    run: "{command} komutunu çalıştırın.",
    retryStatus: "Yeniden denemeden önce hata kodunu ve durumu kontrol edin.",
    checkJob: "İşi {command} ile kontrol edin. Bilinen son durum {status} idi.",
    replay:
      "Gönderim doğrulanamadı. Gönderimden sonraki 24 saat içinde {command} komutunu aynı girdi ve seçeneklerle yineleyin.",
    retryLookup:
      "Durum alınamıyorsa gönderimden sonraki 24 saat içinde {command} komutunu aynı seçeneklerle yineleyin.",
    draftRetry:
      "Sonuç bilinmiyor. Aynı taslak komutunu 24 saat içinde {option} {key} ile yineleyin.",
    accepted:
      "{id} işi kabul edildi. Yeniden göndermeden önce durumunu kontrol edin.",
    interrupted:
      "Yerel işlem durdu. Yeniden göndermeden önce işin durumunu kontrol edin.",
    auditKey:
      "Etkin bir yönetici anahtarıyla {command} komutunu çalıştırıp son kayıtları inceleyin.",
    replaceKey:
      "Yeni anahtarı {verify} ile doğrulayın, {revoke} ile iptal edin ve {create} ile yenisini oluşturun.",
    rejected:
      "Yönetim API’si isteği reddetti. Yeniden denemeden önce hata kodunu ve durumu kontrol edin.",
    env: "{variable} içindeki anahtar hâlâ kullanılıyor.",
    timeout: "İşlem zaman aşımına uğradı.",
    jobRunning:
      "Sunucudaki iş iptal edilmedi. {status} ile kontrol edin veya {cancel} ile iptal edin.",
    manage: "Bu kurulumu {manager} ile yönetin.",
    missingFile: "Eksik {path} dosyasını projeye ekleyin.",
    fileLimit: "{path} boyutunu {limit} veya altına düşürün.",
    projectLimit:
      "Proje dosyalarının toplam boyutunu en fazla {limit} bayta indirin.",
    regular: "{path} konumunda sembolik bağlantı yerine normal dosya kullanın.",
    texRequired: "Projeye en az bir .tex dosyası ekleyin.",
    input: "Proje dizini veya boş olmayan ZIP dosyası belirtin.",
    pdfPath: "Çıktı dosyası için .pdf uzantısı kullanın.",
    badPdf: "Geçerli PDF alınamadı. İşleme günlüğünü kontrol edin.",
    previewRange: "{option} için PDF’de bulunan bir sayfa seçin.",
    verify: "Boyut veya SHA256 doğrulaması başarısız. Dosyayı yeniden indirin.",
    unsafePaths:
      "Sunucu güvensiz veya yinelenen yollar döndürdü. Çıktı dosyalarını kontrol edin.",
    downloadLimit:
      "Dosya listesini kontrol edin. Her indirme 1 GiB ve 10.000 öğeyle sınırlıdır.",
    previewCount: "En fazla 100 önizleme sayfası isteyin.",
    noPreview:
      "Önizleme kullanılamıyor. Oluşturulan sayfaları ve boyutları kontrol edin.",
    noSvg: "Bu bağlantıda yalnızca SVG üretimi yinelenemez. Tüm işi yineleyin.",
    pngPages: "PNG boyutu için {pages} belirtip {pdf} seçeneğini kaldırın.",
    markFinal: "Bu sürümün iş çıktılarını süresiz saklayın.",
    unmarkFinal: "Geçmiş olabilecek ilk sona erme tarihini geri yükleyin.",
    selection: "{command} komutunun döndürdüğü seçim sürümünü kullanın.",
    confirmUrl: "Anahtarı kopyalamadan önce hedef URL’yi doğrulayın.",
    licenseName: "Lisans adını girin.",
    licenseFile: "En fazla 64 KiB boyutunda UTF-8 lisans dosyası belirtin.",
    cursor: "Önceki sayfadaki {field} değerini kullanın.",
    connect:
      "Terminal açın veya bağlantı seçeneklerini {command} ile görüntüleyin.",
    localMcp:
      "MCP’yi stdio üzerinden yerel olarak başlatmak için {command} komutunu çalıştırın.",
    retrySvg: "Yalnızca SVG üretimini yineleyin.",
    trustUrl:
      "Hedef güvenilir değil. Kimlik bilgilerini göndermeden önce URL’yi kontrol edin.",
    noReply:
      "Sunucu işi onaylamadı. Yeniden göndermeden önce durumu kontrol edin.",
    json: "JSON sonuçlarını stdout’a, JSONL tanılarını stderr’e yazar.",
    format: "Tablolar için text, {option} ile aynı çıktı için json seçin.",
    clearEmail: "Mevcut e-posta adresini silin.",
    entrypoint: "Ana TeX dosyasının göreli yolunu belirtin, örneğin {file}.",
    saveAdmin: "Standart girdiden yönetici anahtarını kaydedin.",
    removeAdmin: "Yönetici anahtarını bu cihazdan kaldırın.",
    disableAccount: "Hesabı devre dışı bırakın.",
    enableAccount: "Hesabı yeniden etkinleştirin.",
    listUsers: "Kullanıcıları listeleyin veya arayın.",
    scopedKey: "Belirtilen izinlerle API anahtarı oluşturun.",
    jobs: "İşleri listeleyin ve filtreleyin.",
    jobDetails: "İşi ve kullanılabilir dosyalarını gösterin.",
    inputDownload:
      "Girdi ZIP dosyasını indirin veya --file ile tek bir dosya seçin.",
    includeInput: "Girdi ZIP dosyasını sonuçlara ekleyin.",
    inputGrant:
      "Girdileri indirmek için ayrı izin gerekir. --reason ile gerekçeyi belirtin.",
    download: "Bir çıktı dosyasını veya tüm arşivi indirin.",
    maintenance: "Bakım modunun etkin olup olmadığını kontrol edin.",
    worker: "İşçi ve işleme durumunu gösterin.",
    auditList: "Denetim kayıtlarını sayfa sayfa listeleyip filtreleyin.",
    settings: "Geçerli ayarları, kaynaklarını ve kısıtlamaları gösterin.",
    texClear: "TeX ülke ayarını temizleyin.",
    texPolicy:
      "Güncelleme sıklığını ve güvenlik güncellemesi ilkesini ayarlayın.",
    texHistory: "Son 50 TeX işleminin nedenlerini ve sonuçlarını gösterin.",
    packages: "Kurulu TeX paketlerini listeleyin veya arayın.",
    fonts: "Kullanılabilir yazı tiplerini listeleyin veya arayın.",
    language:
      "{command} çıktısından bir veya daha fazla koleksiyon kimliği belirtin.",
    token: "{command} önizlemesinin döndürdüğü belirteci kullanın.",
    providerEmail: "Kimlik sağlayıcısının bildirdiği e-posta adresini girin.",
    positive: "{option} için pozitif bir tam sayı girin.",
    outputStatus:
      "{option} ile {field} alanında ayarlanan ve geçerli modları, uygulanan sınırları ve son denetimi görün.",
    admission:
      "{field} son başlatma koşullarını, ölçümleri, sınırları ve bekleme süresini gösterir. İşçi durmuşsa veya işliyorsa {fresh} değeri false olur.",
    shortage:
      "{field} yeni iş sınırının ayarlanıp etkinleştirildiğini gösterir.",
    health:
      "{field} hizmetleri, Docker’ı, iş kabulünü ve işleme başlangıcını ayrı gösterir. Ölçümlerin kullanılabilirliğini {metrics} ile kontrol edin.",
    waiting:
      "{field} bekleyen görevleri, nedenlerini ve en uzun beklemenin bitişini gösterir.",
    states:
      "{idle} normal duruştur. {waiting} kaynaklar düzelene kadar sürer, {unknown} güncel veri olmadığını gösterir.",
    autoUpdate:
      "Günlük güncelleme için {latest} ile {on}, elle güncelleme için {off} kullanın.",
    date: "{option} değerini ISO 8601 biçiminde girin.",
    userId: "Kullanıcı kimliğini belirtin.",
    apiKeyId: "İşleme API anahtarı kimliğini belirtin.",
    dpi: "{artifact} çözünürlüğünü DPI olarak ayarlayın.",
    width: "{artifact} genişliğini piksel olarak ayarlayın.",
    height: "{artifact} yüksekliğini piksel olarak ayarlayın.",
    longEdge: "{artifact} için uzun kenarı piksel olarak ayarlayın.",
    texRefresh:
      "İmzalı güvenlik duyurularını ve planlı TeX güncellemelerini kontrol edin.",
    schema:
      "Her ayarın türünü, aralığını, varsayılanını ve kapsamını gösterin.",
    applySettings: "İncelenen ayarları uygulayın.",
    serverStatus:
      "Hizmetleri başlatmadan bekleyen işleri, hizmetleri, eksik kimlik bilgilerini, uyarıları ve çıktı modunu inceleyin.",
    recover: "Yarıda kalan ayar değişikliğini tamamlayın veya geri alın.",
    ingressPolicy:
      "HTTPS ayarlarının otomatik güncelleme ilkesini belirleyin. Bu komut Nginx’i değiştirmez.",
    ingressManaged:
      "HTTPS ayarlarını kurulum programı yönetiyor. Otomatik güncellemeler açık.",
    ingressDisabled: "HTTPS ayarlarının otomatik güncellemeleri kapalı.",
    ingressConfirm:
      "HTTPS yönetimini kurulum programına bırakmak için adopt ile bir kez onaylayın.",
    ingressUnmanaged: "HTTPS uygun değil veya kimin yönettiği doğrulanamadı.",
    backupPolicy: "İlk yedek silme ilkesini inceleyip onaylayın.",
    prepareOwner:
      "Mevcut sahibi yeni giriş yöntemine hazırlayın. {approval} olmadan yalnızca önizleme gösterilir.",
    setOption: "Bir ayarı değiştirin. Diğerleri için yineleyin.",
    resetOption: "Bir ayarı varsayılana döndürün. Diğerleri için yineleyin.",
    patch: "Ayar değişikliklerini bir JSON nesnesinden okuyun.",
    secretInput: "Tüm gizli bilgileri tek bir özel JSON belgesinde verin.",
    approvalKey:
      "İlk kurulumda {file} belirtin veya özel JSON belgesine {field} ekleyin.",
    nonRoot: "{option} ile root dışında mevcut bir hesap belirtin.",
    initial: "{option} seçeneğini yalnızca ilk kurulumda kullanın.",
    privateLogin: "Sahibin giriş bilgilerini özel dosyadan okuyun.",
    tls: "İlk kurulumda veya dış erişim değişikliklerinde HTTPS sertifikasını ve anahtarını verin.",
    serverFormat:
      "Varsayılan json biçimi bir JSON nesnesi verir. Tablolar için text seçin.",
    approval:
      "Değişikliği uygulamak için önizlemedeki onay kimliğini {option} ile belirtin.",
    reason: "{option} için tek satırda 1–500 karakter girin.",
    reasonScope:
      "{option} seçeneğini yalnızca existing veya ingress değişikliklerinde kullanın.",
    secretOnly:
      "Yalnızca OIDC istemci sırrını değiştirmek için {option} kullanın.",
    moreHelp: "Seçenekleri ve bir örneği görmek için komuta {option} ekleyin.",
    limitBytes: "Yedekler için toplam bayt sınırını belirleyin.",
    randomKey:
      "{field} için 32 rastgele baytı küçük harfli onaltılık biçimde girin.",
    unknownSetting:
      "Bilinmeyen ayar. Adı {list} veya {schema} ile kontrol edin.",
    invalidType: "{name} değeri yanlış türde. Türü {command} ile kontrol edin.",
    scope:
      "{option} seçeneğini kontrol edin. Kurulu sistemde existing, ilk kurulumda initial kullanın.",
    secretSize: "Özel JSON belgesini 600 KiB ile sınırlayın.",
    secretFields: "Özel JSON belgesinden desteklenmeyen alanları kaldırın.",
    setupFirst: "Önce {command} ile ilk kurulumu tamamlayın.",
    resumeSetup:
      "Kurulum kesildi. {command} komutunu ilk girdilerle yineleyin.",
    recovery:
      "Kurulum kesildi. {recover} çalıştırmadan önce {status} ile durumu kontrol edin.",
    image:
      "İlk kurulumda {setting} veya hazırlanmış yerel imajın SHA256 kimliğini kullanın.",
    inventory:
      "Bu sürüm geçerli ayarları listeleyemiyor. Önce sunucuyu güncelleyin.",
    outputModes: "{setting} için şu modlardan birini seçin: {modes}.",
    autoStorage:
      "Otomatik mod önce yönetilen ext4 birimini, ardından ext4 veya XFS proje kotalarını dener.",
    storage:
      "{modes} modlarını açıkça seçin. Ortak sınırlar yalnızca kısmi koruma veya izleme sağlayabilir.",
    changeMode:
      "Modu {preview} ile inceleyin ve {apply} ile uygulayın. Geçerli modu ve korumayı {status} ile kontrol edin.",
    install: "Gerekli paketleri ({packages}) kurun.",
    rootCommands:
      "Root olarak işçiyi {stop} ile durdurun, depolamayı {restart} ile yeniden başlatın ve işçiyi {start} ile geri yükleyin.",
    scopeDefault:
      "Varsayılan değer kurulu sunucularda existing, yenilerde initial olur.",
    login: "Parolalı giriş için kullanıcı adını belirtin.",
    lan: "İlk kurulum veya dış erişim değişiklikleri için LAN davetini verin.",
    candidate: "Bu sürüm adayını ilk kurulumda yükleyin.",
    backupDays: "Yedeklerin kaç gün saklanacağını belirtin.",
    backupCount: "Saklanacak en fazla yedek sayısını belirleyin.",
    ownerId:
      "Etkin sahibin kimliğini ve seçilen yöntem için giriş bilgilerini verin.",
    method: "Hazırlanacak giriş yöntemini seçin.",
    pipeSecrets:
      "Özel JSON belgesini boru hattıyla {option} seçeneğine aktarın.",
    resumeRelease: "İlk sürüm ve dağıtım hesabıyla kuruluma devam edin.",
    resumeImage: "İlk hazırlanan çalışma ortamı imajıyla devam edin.",
    migration:
      "Mevcut dağıtımı koruyun. Cloudflare ile Standalone arasında geçiş desteklenmez.",
    retentionSet:
      "Saklama zaten ayarlı. Yönetim panelinden veya {command} ile değiştirin.",
    runtime:
      "İlk TeX ortamı hazırlanıp doğrulanıyor. Bu birkaç dakika sürebilir.",
    space: "{path} üzerinde en az 5 GiB yer açıp kurulumu yineleyin.",
    untrusted: "{path} yolu güvenilir değil. Sahibi ve izinleri kontrol edin.",
    state:
      "Mevcut veya yarım kalmış kurulum verileri bulundu. Kurtarma durumunu {command} ile kontrol edin.",
    staged: "Hazırlanan {version} sürümüyle kuruluma devam edin.",
    rc: "Kurulu sürüm adayı için {option} belirtin.",
    package: "Devam etmeden önce eşleşen {package} paketini kurun.",
    platform: "Sunucu kurulumu için {requirements} gerekir.",
    sudo: "Debian veya Ubuntu’da sistemde kurulu {command} komutunu sudo ile çalıştırın.",
    releaseFailed:
      "Sürüm indirilemedi. HTTPS bağlantısını kontrol edip yeniden deneyin.",
    mismatch:
      "Kurulu {component} sürümü doğrulanamadı. Yeniden denemeden önce kurulumu kontrol edin.",
    wizard: "Kurulum sihirbazını {scope} modunda açın.",
    interface: "Terminal için 1, tarayıcı için 2 seçin.",
    confirmSetup: "Uygulamak için {word} yazın.",
    interfaceHelp:
      "Tarayıcı için {web}, terminal için {cui} kullanın. Değişiklik yapmadan görmek için {plan} kullanın.",
    agentConnect:
      "Hizmeti {status} ile kontrol edin veya {connect} ile kaydedin. Anahtarı değiştirmek için {rotate} ekleyin.",
    agentStop:
      "Hizmeti durdurup devre dışı bırakmak için {stop}, önce anahtarı iptal etmek için {retire} kullanın. Kurulumu atlamak için {skip} kullanın.",
    skipped: "Bağlantı kurulumu atlandı. Daha sonra etkinleştirebilirsiniz.",
    delivery:
      "Bildirim ayarlarını {stdin} ile verin. Test için {test}, gönderimi kapatmak için {disable} kullanın.",
    leak: "İmza anahtarı sızdıysa sahibi sistem yönetiminden hemen iptal etmelidir. Açık biletleri geçersiz olur.",
    ingress:
      "Mevcut Standalone kurulumunda HTTPS ve ağ erişimini değiştirmek için {option} kullanın.",
    ack: "Kurtarma noktalarını {status} ile listeleyin. {command} komutunu ancak sürümü, girişi ve işlemeyi kontrol ettikten sonra çalıştırın.",
    ackEffect: "Onay, otomatik silmeye ve sonraki güncellemelere izin verir.",
    restore: "Geri yükleme kesilirse {command} çalıştırın.",
    relay:
      "HTTPS aktarıcısını {status} ile kontrol edin, {enable} ile açın veya {disable} ile kapatın.",
    account: "Root dışında mevcut bir dağıtım hesabı seçin.",
    prepare:
      "İmzalı {version} sürümü, sistem paketleri, Node.js yolları, hizmet hesapları ve root gerektirmeyen Docker hazırlanacak.",
    advisory:
      "Çalışan TeX imajı etkilendi. {ids} güvenlik duyurularını inceleyin.",
    operation: "İşlem kimliği {id}.",
    operationState: "{id} işleminin durumu {status} olarak bildirildi.",
    receipt:
      "Sunucu anahtar oluşturmuş olabilir ancak teslim doğrulanamadı. Yeniden oluşturmadan önce kontrol edin.",
    matchCreated:
      "Denetim günlüğünde anahtar adını, hizmet hesabını ve oluşturma zamanını karşılaştırın.",
    matchRotated:
      "Denetim kaydının {field} alanında eski anahtar kimliğini bulun. Hedef kimliği yeni anahtarı gösterir.",
    addMissing: "Bazı dosyalar eksik. Bunları {option} ile ekleyin.",
    backupFirst: "İlk yedeği oluşturun.",
    backupConfirm:
      "Saklama ilkesini onaylamak için önizleme belirtecini {option} ile iletin.",
    previewInvalid:
      "Sunucu geçersiz bir saklama süresi önizlemesi döndürdü. Sunucu adresini kontrol edip {command} komutunu yeniden çalıştırın.",
    pressure:
      "{fields} için 0’dan büyük ve en fazla 100 olan bir yüzde veya off girin. full avg10 değeri sınıra eşit veya daha yüksek olduğu sürece yeni işler bekler.",
    shortageMinutes:
      "{field} değerini 5 ile 1440 dakika arasında ayarlayın veya kapatmak için 0 girin. Kaynak yetersizliği yüzünden bu süre boyunca hiçbir iş başlayamazsa yeni işler reddedilir.",
  }),
  pl: () => ({
    pickKeys: "Użyj {keys} i Enter lub wpisz numer",
    pickDownload: "Wybierz dokument do pobrania",
    pickTarget: "Wybierz element",
    deleteTarget: "Usunąć {target}? Tej operacji nie można cofnąć.",
    cannotUndo: "Tej operacji nie można cofnąć.",
    signInSource: "Dostawca logowania",
    signInSourceId: "Identyfikator u dostawcy",
    email: "E-mail",
    publicAddress: "Adres publiczny",
    plannedAction: "Działanie",
    empty: "Brak",
    manual: "Wpisz ID",
    next: "Więcej",
    keyInUse: "W użyciu. Nie można usunąć.",
    planHelp:
      "W terminalu pomiń {option}, sprawdź plan i wpisz y, aby go zastosować.",
    retentionQuestion: "Zastosować te ustawienia przechowywania?",
    approvalHelp:
      "W terminalu pomiń --approval, sprawdź zmiany i wpisz y, aby je zastosować.",
    archiveHelp:
      "W terminalu pomiń --approval i wpisz dokładną nazwę archiwum, aby przywrócić dane.",
    pickHelp:
      "W terminalu pomiń ID i wybierz za pomocą strzałek w górę i w dół i Enter. Esc anuluje.",
    deniedList: "Brak dostępu do listy. Wpisz ID.",
    untitled: "Bez tytułu",
    hostnameUnproven:
      "Nie można zmienić ani przywrócić nazwy hosta. Obecny zestaw metod logowania nie został jeszcze sprawdzony.",
    hostnameInput:
      "Podaj nowy adres HTTPS z portem, jeśli jest niestandardowy. Wpis jest ukryty.",
    hostnamePlan:
      "Zmiana z {current} na {target}. Sprawdź DNS, certyfikat i ewentualne adresy zwrotne OIDC dla obu nazw.",
    hostnamePrevious:
      "Zapisany adres {origin} zostanie zastąpiony lub usunięty.",
    hostnameOwner:
      "Przed {time} otwórz {origin} w docelowej sieci. Zaloguj się jako ten sam właściciel każdą metodą w osobnych sesjach prywatnych. Następnie otwórz adres GET.",
    hostnameType: "Aby zatwierdzić, wpisz {word}",
    returnSafety:
      "Użyj prywatnego terminala root bez nagrywania. Dla OIDC najpierw wyłącz rejestrowanie treści żądań, parametrów zapytań, nagłówków i odpowiedzi na serwerach brzegowych.",
    returnChoice:
      "Wpisz {policy}, aby przywrócić poprzednie zasady logowania, lub {retained}, aby przywrócić potwierdzony poprzedni sekret OIDC. Wpisywane znaki są ukryte. Ctrl+C anuluje operację przed zatwierdzeniem.",
    returnOwner:
      "Wpisz ID aktywnego właściciela zarejestrowanego u docelowego dostawcy OIDC.",
    returnPairing:
      "W oknie prywatnym otwórz /login/recovery/ w zaufanej witrynie publicznej. Sprawdź host i port HTTPS przed wpisaniem kodu jednorazowego. Przed logowaniem sprawdź adres dostawcy.",
    returnApprove:
      "Po operacji {choice} metodą logowania będzie {mode}. Aby zatwierdzić, wpisz dokładnie {word}",
    returnCancelled:
      "Anulowano lub upłynął czas. Rozpocznij weryfikację od nowa.",
    returnDone:
      "Przywracanie zakończone. Sprawdź ponowne logowanie właściciela w oknie prywatnym.",
    oidcHelp:
      "Sprawdź stan OIDC poleceniem status. W terminalu użyj confirm, aby potwierdzić nowe logowanie właściciela, lub discard, aby usunąć poprzednią kopię lokalną.",
    oidcSignIn:
      "Zaloguj się teraz przez OIDC jako {owner} w oknie prywatnym i naciśnij Enter w ciągu pięciu minut.",
    oidcApprove: "Potwierdzić bieżący sekret OIDC na podstawie tego logowania?",
    oidcDiscard: "Usunąć tylko poprzednią kopię lokalną?",
    oidcLeak:
      "W razie wycieku natychmiast unieważnij sekret u dostawcy. Usuń zachowaną kopię lokalną.",
    oidcConfirmed: "Bieżący sekret OIDC potwierdzony.",
    oidcUnconfirmed: "Bieżący sekret OIDC niepotwierdzony.",
    oidcRetained: "Poprzedni sekret jest przechowywany od {since}.",
    oidcEmpty: "Nie zachowano poprzedniego sekretu.",
    listOneOffSources: "Wyświetl źródła pojedynczych konwersji od najnowszych.",
    sourceFileName: "Szukaj według nazwy lub ścieżki pliku.",
    sourceProject: "Szukaj według nazwy lub ID projektu.",
    sourceDate: "Filtruj według daty utworzenia w UTC.",
    jobDownload: "Pobierz wyniki zadania.",
    showOutputRetention: "Wyświetl okres przechowywania wyników projektu.",
    outputHours: "Ustaw okres przechowywania w godzinach.",
    immediateCleanup:
      "W trybie latest usuń poprzedni wynik po pomyślnym zakończeniu późniejszego zadania.",
    jobBundle: "Zapisz oryginał i wyniki w jednym pliku ZIP.",
    planRetention:
      "Sprawdź skutki skrócenia okresów przechowywania istniejących wyników lub źródeł.",
    applyRetention: "Skróć tylko sprawdzone okresy.",
    reviewedPlanHash:
      "Użyj wartości planHash z podglądu, aby zastosować sprawdzone zmiany.",
    usage: "Użycie",
    commands: "Polecenia",
    options: "Opcje",
    global: "Opcje globalne",
    arguments: "Argumenty",
    example: "Przykład",
    help: "Pokaż pomoc",
    version: "Pokaż wersję",
    required: "wymagane",
    default: "domyślnie",
    choices: "wartości",
    confirm: "Potwierdź",
    beforeRetry: "Przed ponowieniem sprawdź stan.",
    secret: "Sekret",
    logout: "Klucz nadal działa na serwerze. Cofnij go poleceniem {command}.",
    stdin: "Przekieruj standardowe wejście i zamknij strumień.",
    target: "Wybierz nową ścieżkę pliku.",
    network: "Połączenie nie powiodło się lub zostało przerwane.",
    rate: "Za dużo żądań. Spróbuj później.",
    reuse: "Użyj tego samego klucza dla tego samego żądania.",
    retention:
      "Podaj trzy limity, aby zobaczyć podgląd. Pomiń je, aby wyświetlić obecną zasadę.",
    setLimits:
      "Podaj trzy limity przed {command}. W razie potrzeby potwierdź przez {token}.",
    ownerLimit: "Tylko właściciel może złagodzić limit.",
    samePreview: "Powtórz dokładnie opcje z podglądu.",
    permission:
      "Użyj sudo na serwerze. Sekrety wymagają zwykłych prywatnych plików użytkownika root lub wywołującego.",
    zero: "0 zachowuje tylko chronione kopie.",
    terminal:
      "Wymagany terminal interaktywny. Sprawdź ustawienia przez {option}.",
    get: "Użyj nazwy z kropkami lub zmiennej środowiskowej.",
    review:
      "Sprawdź zmiany, usługi, ostrzeżenia i ID zatwierdzenia bez wprowadzania zmian.",
    optional: "opcjonalne",
    exit: "Wyjdź",
    back: "Wstecz",
    invalidList: "Niezamknięty cudzysłów lub ukośnik odwrotny na końcu.",
    hyphen: "Wartości nie mogą zaczynać się od łącznika.",
    url: "Użyj adresu URL bez nazwy użytkownika i hasła.",
    https: "Użyj HTTPS. HTTP jest dozwolony tylko na pętli zwrotnej.",
    path: "Użyj osobnego katalogu wyjściowego o stałej ścieżce.",
    missing: "Podaj wymagany argument {option}.",
    checkHelp:
      "Nieprawidłowe argumenty. Sprawdź składnię poleceniem {command}.",
    one: "Podaj dokładnie jedną z opcji: {options}.",
    atLeast: "Podaj co najmniej jedną z opcji: {options}.",
    requires: "Używaj {option} tylko razem z {required}.",
    choicesFor: "Wybierz jedną z wartości dla {option}: {values}.",
    fieldUpdate: "Zmień co najmniej jedno pole. Nie łącz {set} z {clear}.",
    usersCreate:
      "Do logowania hasłem podaj {login} i {password}. Do logowania zewnętrznego podaj {subject}.",
    issueKey:
      "Pomiń {expires}, aby klucz nie wygasał. Klucz pojawi się na standardowym wyjściu tylko raz.",
    png: "Domyślna rozdzielczość PNG to 150 DPI. Aby zmienić rozmiar, wybierz jedną z opcji {options}.",
    pngSize:
      "Podaj najwyżej jedną opcję rozmiaru PNG ({options}) z dodatnią liczbą całkowitą w dozwolonym zakresie.",
    pngTarget: "Aby ustawić rozmiar PNG, podaj {option}.",
    engine: "Domyślny silnik to LuaLaTeX.",
    keyUnreadable:
      "Nie można odczytać zapisanego klucza administratora. Zapisz go ponownie poleceniem {command}.",
    keyPowerShell:
      "Windows PowerShell nie może zapisać ani odczytać klucza administratora. Sprawdź, czy {program} działa na tym komputerze, lub ustaw klucz w {variable}.",
    noCredential: "Brak klucza administratora. Zapisz go poleceniem {command}.",
    origin:
      "Źródło API administracji nie jest zaufane. Sprawdź adres URL i dozwolone źródła w {variable}.",
    logoutFailed:
      "Nie można usunąć zapisanego klucza administratora. Sprawdź uprawnienia pliku i ponów {command}.",
    operationFailed:
      "Operacja nie powiodła się. Sprawdź stan poleceniem {command}.",
    unconfirmed: "Wynik jest nieznany. Przed ponowieniem wykonaj {command}.",
    invalidId: "Podaj prawidłową wartość {field}.",
    artifact: "Użyj względnej ścieżki pliku podanej przez {command}.",
    emptyDownload: "Pobrany plik jest pusty. Sprawdź, czy jest nadal dostępny.",
    apiDenied:
      "Odmowa dostępu. Sprawdź klucz administratora, rolę, zakres uprawnień i ustawienia Cloudflare Access.",
    apiInvalid:
      "Serwer zwrócił błędną wartość {field}. Sprawdź adres serwera i stan operacji.",
    run: "Wykonaj {command}.",
    retryStatus: "Przed ponowieniem sprawdź kod błędu i bieżący stan.",
    checkJob:
      "Sprawdź zadanie poleceniem {command}. Ostatni znany stan to {status}.",
    replay:
      "Nie udało się potwierdzić wysłania. Powtórz {command} z tymi samymi danymi i opcjami w ciągu 24 godzin od wysłania.",
    retryLookup:
      "Jeśli stan jest niedostępny, powtórz {command} z tymi samymi opcjami w ciągu 24 godzin od wysłania.",
    draftRetry:
      "Wynik jest nieznany. Powtórz to samo polecenie szkicu z {option} {key} w ciągu 24 godzin.",
    accepted: "Przyjęto zadanie {id}. Sprawdź stan przed ponownym wysłaniem.",
    interrupted:
      "Operacja lokalna została przerwana. Sprawdź stan zadania przed ponownym wysłaniem.",
    auditKey:
      "Użyj aktywnego klucza administratora i sprawdź ostatnie wpisy poleceniem {command}.",
    replaceKey:
      "Sprawdź nowy klucz poleceniem {verify}, unieważnij go poleceniem {revoke} i wydaj kolejny poleceniem {create}.",
    rejected:
      "API administracji odrzuciło żądanie. Przed ponowieniem sprawdź kod błędu i stan.",
    env: "Klucz z {variable} jest nadal używany.",
    timeout: "Upłynął limit czasu operacji.",
    jobRunning:
      "Zadanie na serwerze nie zostało anulowane. Sprawdź je poleceniem {status} lub anuluj poleceniem {cancel}.",
    manage: "Zarządzaj instalacją za pomocą {manager}.",
    missingFile: "Dodaj brakujący plik {path} do projektu.",
    fileLimit: "Zmniejsz rozmiar {path} do najwyżej {limit}.",
    projectLimit:
      "Zmniejsz łączny rozmiar plików projektu do najwyżej {limit} bajtów.",
    regular: "Użyj zwykłego pliku w {path} zamiast dowiązania symbolicznego.",
    texRequired: "Dodaj do projektu co najmniej jeden plik .tex.",
    input: "Podaj katalog projektu lub niepusty plik ZIP.",
    pdfPath: "Wybierz plik wynikowy z rozszerzeniem .pdf.",
    badPdf: "Nie otrzymano poprawnego PDF. Sprawdź dziennik renderowania.",
    previewRange: "Dla {option} wybierz stronę z pliku PDF.",
    verify: "Rozmiar lub suma SHA256 się nie zgadza. Pobierz plik ponownie.",
    unsafePaths:
      "Serwer zwrócił niebezpieczne lub powtarzające się ścieżki. Sprawdź pliki wynikowe.",
    downloadLimit:
      "Sprawdź listę plików. Limit pobierania to 1 GiB i 10 000 wpisów.",
    previewCount: "Poproś o podgląd najwyżej 100 stron.",
    noPreview:
      "Podgląd jest niedostępny. Sprawdź wygenerowane strony i rozmiary.",
    noSvg:
      "To połączenie nie obsługuje ponawiania samego SVG. Ponów całe zadanie.",
    pngPages: "Aby ustawić rozmiar PNG, podaj {pages} i pomiń {pdf}.",
    markFinal: "Zachowaj wyniki zadania tej wersji bezterminowo.",
    unmarkFinal: "Przywróć pierwotny termin ważności, który mógł już upłynąć.",
    selection: "Użyj wersji wyboru zwróconej przez {command}.",
    confirmUrl: "Potwierdź adres docelowy przed skopiowaniem klucza.",
    licenseName: "Podaj nazwę licencji.",
    licenseFile: "Podaj plik licencji UTF-8 do 64 KiB.",
    cursor: "Użyj {field} z poprzedniej strony.",
    connect:
      "Otwórz terminal lub sprawdź opcje połączenia poleceniem {command}.",
    localMcp: "Uruchom {command}, aby uruchomić MCP lokalnie przez stdio.",
    retrySvg: "Ponów tylko tworzenie SVG.",
    trustUrl:
      "Cel nie jest zaufany. Sprawdź adres URL przed wysłaniem danych logowania.",
    noReply:
      "Serwer nie potwierdził zadania. Sprawdź stan przed ponownym wysłaniem.",
    json: "Zapisuje wyniki JSON do stdout, a diagnostykę JSONL do stderr.",
    format: "Wybierz text dla tabel lub json dla wyniku jak przy {option}.",
    clearEmail: "Usuń bieżący adres e-mail.",
    entrypoint: "Podaj względną ścieżkę głównego pliku TeX, np. {file}.",
    saveAdmin: "Zapisz klucz administratora ze standardowego wejścia.",
    removeAdmin: "Usuń klucz administratora z tego urządzenia.",
    disableAccount: "Wyłącz konto.",
    enableAccount: "Włącz konto ponownie.",
    listUsers: "Wyświetl lub wyszukaj użytkowników.",
    scopedKey: "Wydaj klucz API o podanych zakresach.",
    jobs: "Wyświetl i filtruj zadania.",
    jobDetails: "Pokaż zadanie i dostępne pliki.",
    inputDownload:
      "Pobierz archiwum ZIP z plikami wejściowymi lub wybierz jeden plik za pomocą --file.",
    includeInput: "Dołącz ZIP z plikami wejściowymi do wyników.",
    inputGrant:
      "Pobranie plików wejściowych wymaga osobnego uprawnienia. Podaj powód za pomocą --reason.",
    download: "Pobierz plik wynikowy lub całe archiwum.",
    maintenance: "Sprawdź, czy tryb konserwacji jest aktywny.",
    worker: "Pokaż stan procesu roboczego i renderowania.",
    auditList: "Wyświetlaj i filtruj wpisy audytu stronami.",
    settings: "Pokaż aktualne ustawienia, ich źródła i ograniczenia.",
    texClear: "Wyczyść ustawienie kraju dla TeX.",
    texPolicy:
      "Ustaw częstotliwość aktualizacji i zasady poprawek bezpieczeństwa.",
    texHistory: "Pokaż powody i wyniki ostatnich 50 operacji TeX.",
    packages: "Wyświetl lub wyszukaj zainstalowane pakiety TeX.",
    fonts: "Wyświetl lub wyszukaj dostępne czcionki.",
    language:
      "Podaj co najmniej jeden identyfikator kolekcji z wyniku {command}.",
    token: "Użyj tokenu z podglądu {command}.",
    providerEmail: "Podaj adres e-mail przekazany przez dostawcę tożsamości.",
    positive: "Ustaw {option} na dodatnią liczbę całkowitą.",
    outputStatus:
      "Użyj {option}, aby w {field} zobaczyć ustawiony i rzeczywisty tryb, stosowane limity i ostatnią kontrolę.",
    admission:
      "{field} pokazuje ostatnie warunki startu, pomiary, limity i czas oczekiwania. {fresh} ma wartość false, gdy proces jest zatrzymany lub renderuje.",
    shortage:
      "{field} wskazuje, czy automatyczny limit nowych zadań jest ustawiony i aktywny.",
    health:
      "{field} oddziela usługi, Docker, przyjmowanie zadań i start renderowania. Dostępność metryk sprawdź w {metrics}.",
    waiting:
      "{field} podaje oczekujące zadania, powody i koniec najdłuższego oczekiwania.",
    states:
      "{idle} to normalne zatrzymanie. {waiting} trwa do powrotu zasobów, a {unknown} oznacza brak aktualnych danych.",
    autoUpdate:
      "Do codziennych aktualizacji użyj {on} z {latest}, do ręcznych użyj {off}.",
    date: "Podaj {option} w formacie ISO 8601.",
    userId: "Podaj ID użytkownika.",
    apiKeyId: "Podaj ID klucza API renderowania.",
    dpi: "Podaj rozdzielczość {artifact} w DPI.",
    width: "Podaj szerokość {artifact} w pikselach.",
    height: "Podaj wysokość {artifact} w pikselach.",
    longEdge: "Podaj dłuższy bok {artifact} w pikselach.",
    texRefresh:
      "Sprawdź podpisane komunikaty bezpieczeństwa i zaplanowane aktualizacje TeX.",
    schema:
      "Pokaż typ, zakres, wartość domyślną i zastosowanie każdego ustawienia.",
    applySettings: "Zastosuj sprawdzone ustawienia.",
    serverStatus:
      "Sprawdź zaległe zadania, usługi, brakujące dane logowania, ostrzeżenia i tryb wyjścia bez uruchamiania usług.",
    recover: "Dokończ lub cofnij przerwaną zmianę ustawień.",
    ingressPolicy:
      "Ustaw zasady automatycznej aktualizacji HTTPS. To polecenie nie zmienia konfiguracji Nginx.",
    ingressManaged:
      "Instalator zarządza HTTPS. Automatyczne aktualizacje są włączone.",
    ingressDisabled: "Automatyczne aktualizacje HTTPS są wyłączone.",
    ingressConfirm:
      "Potwierdź raz za pomocą adopt, aby powierzyć instalatorowi zarządzanie HTTPS.",
    ingressUnmanaged:
      "HTTPS nie spełnia wymagań lub nie można ustalić, kto nim zarządza.",
    backupPolicy:
      "Sprawdź i zatwierdź początkowe zasady usuwania kopii zapasowych.",
    prepareOwner:
      "Przygotuj obecnego właściciela do nowej metody logowania. Bez {approval} zobaczysz tylko podgląd.",
    setOption: "Zmień jedno ustawienie. Powtórz dla kolejnych.",
    resetOption: "Przywróć wartość domyślną. Powtórz dla innych ustawień.",
    patch: "Odczytaj zmiany ustawień z obiektu JSON.",
    secretInput:
      "Przekaż wszystkie sekrety w jednym prywatnym dokumencie JSON.",
    approvalKey:
      "Przy pierwszej konfiguracji podaj {file} lub dodaj {field} do prywatnego dokumentu JSON.",
    nonRoot: "Podaj w {option} istniejące konto inne niż root.",
    initial: "Używaj {option} tylko przy pierwszej konfiguracji.",
    privateLogin: "Odczytaj dane logowania właściciela z prywatnego pliku.",
    tls: "Podaj certyfikat i klucz HTTPS przy pierwszej konfiguracji lub zmianie dostępu zewnętrznego.",
    serverFormat:
      "Domyślny format json zwraca jeden obiekt JSON. Wybierz text, aby wyświetlić tabele.",
    approval:
      "Aby zastosować zmianę, podaj w {option} identyfikator zatwierdzenia z podglądu.",
    reason: "Podaj {option} w jednym wierszu o długości 1–500 znaków.",
    reasonScope: "Używaj {option} tylko przy zmianach existing lub ingress.",
    secretOnly: "Aby zmienić tylko sekret klienta OIDC, użyj {option}.",
    moreHelp: "Dodaj {option} do polecenia, aby zobaczyć opcje i przykład.",
    limitBytes: "Ustaw łączny limit kopii zapasowych w bajtach.",
    randomKey: "Podaj w {field} 32 losowe bajty szesnastkowo małymi literami.",
    unknownSetting:
      "Nieznane ustawienie. Sprawdź nazwę poleceniem {list} lub {schema}.",
    invalidType: "Zły typ wartości {name}. Sprawdź typ poleceniem {command}.",
    scope:
      "Sprawdź {option}. Po instalacji użyj existing, przy pierwszej konfiguracji initial.",
    secretSize: "Ogranicz prywatny plik JSON do 600 KiB.",
    secretFields: "Usuń nieobsługiwane pola z prywatnego pliku JSON.",
    setupFirst:
      "Najpierw zakończ konfigurację początkową poleceniem {command}.",
    resumeSetup:
      "Konfiguracja została przerwana. Powtórz {command} z pierwotnymi danymi.",
    recovery:
      "Przerwano konfigurację. Przed wykonaniem {recover} sprawdź stan poleceniem {status}.",
    image:
      "Przy pierwszej konfiguracji użyj {setting} lub ID SHA256 przygotowanego obrazu lokalnego.",
    inventory:
      "Ta wersja nie wyświetla bieżących ustawień. Najpierw zaktualizuj serwer.",
    outputModes: "Wybierz dla {setting} jeden z trybów: {modes}.",
    autoStorage:
      "Tryb automatyczny najpierw sprawdza zarządzany wolumin ext4, potem limity projektów ext4 lub XFS.",
    storage:
      "Wybierz {modes} jawnie. Wspólne limity mogą zapewniać tylko częściową ochronę lub monitoring.",
    changeMode:
      "Sprawdź tryb poleceniem {preview} i zastosuj go poleceniem {apply}. Sprawdź faktyczny tryb i ochronę poleceniem {status}.",
    install: "Zainstaluj wymagane pakiety ({packages}).",
    rootCommands:
      "Jako root zatrzymaj proces poleceniem {stop}, uruchom ponownie magazyn poleceniem {restart} i przywróć proces poleceniem {start}.",
    scopeDefault:
      "Domyślna wartość to existing na skonfigurowanym serwerze i initial na nowym.",
    login: "Podaj nazwę do logowania hasłem.",
    lan: "Podaj zaproszenie LAN przy pierwszej konfiguracji lub zmianie dostępu.",
    candidate: "Zainstaluj tę wersję kandydującą przy pierwszej konfiguracji.",
    backupDays: "Podaj liczbę dni przechowywania kopii.",
    backupCount: "Podaj maksymalną liczbę przechowywanych kopii.",
    ownerId: "Podaj ID aktywnego właściciela i dane wybranej metody logowania.",
    method: "Wybierz metodę logowania do przygotowania.",
    pipeSecrets: "Przekaż prywatny dokument JSON potokiem do {option}.",
    resumeRelease:
      "Wznów konfigurację z pierwotną wersją i kontem wdrożeniowym.",
    resumeImage: "Wznów z pierwotnie przygotowanym obrazem środowiska.",
    migration:
      "Zachowaj typ wdrożenia. Zmiana między Cloudflare a Standalone nie jest obsługiwana.",
    retentionSet:
      "Retencja jest już ustawiona. Zmień ją w panelu lub poleceniem {command}.",
    runtime:
      "Trwa przygotowanie i sprawdzanie pierwszego środowiska TeX. Może to potrwać kilka minut.",
    space: "Zwolnij co najmniej 5 GiB na {path} i ponów konfigurację.",
    untrusted:
      "Ścieżka {path} nie jest zaufana. Sprawdź właściciela i uprawnienia.",
    state:
      "Znaleziono dane istniejącej lub niepełnej instalacji. Sprawdź stan odzyskiwania poleceniem {command}.",
    staged: "Wznów konfigurację z przygotowaną wersją {version}.",
    rc: "Zainstalowana wersja kandydująca wymaga {option}.",
    package: "Przed kontynuowaniem zainstaluj pasujący pakiet {package}.",
    platform: "Do konfiguracji serwera wymagane jest {requirements}.",
    sudo: "W Debianie lub Ubuntu uruchom systemowe polecenie {command} przez sudo.",
    releaseFailed:
      "Nie udało się pobrać wersji. Sprawdź połączenie HTTPS i spróbuj ponownie.",
    mismatch:
      "Nie można potwierdzić zainstalowanej wersji {component}. Sprawdź instalację przed ponowieniem.",
    wizard: "Otwórz kreator konfiguracji w trybie {scope}.",
    interface: "Wybierz 1 dla terminala lub 2 dla przeglądarki.",
    confirmSetup: "Wpisz {word}, aby zastosować.",
    interfaceHelp:
      "Użyj {web} dla przeglądarki lub {cui} dla terminala. Użyj {plan} do podglądu bez zmian.",
    agentConnect:
      "Sprawdź usługę przez {status} lub zarejestruj ją przez {connect}. Dodaj {rotate}, aby wymienić klucz.",
    agentStop:
      "Użyj {stop}, aby zatrzymać i wyłączyć usługę, lub {retire}, aby najpierw unieważnić klucz. Pomiń konfigurację przez {skip}.",
    skipped: "Pominięto konfigurację połączenia. Możesz je włączyć później.",
    delivery:
      "Przekaż ustawienia powiadomień przez {stdin}. Użyj {test} do testu lub {disable} do wyłączenia wysyłki.",
    leak: "Po wycieku klucza podpisu właściciel musi go natychmiast unieważnić w administracji systemu. Aktywne bilety stracą ważność.",
    ingress:
      "Użyj {option} do zmiany HTTPS i dostępu sieciowego w istniejącej instalacji Standalone.",
    ack: "Wyświetl punkty odzyskiwania poleceniem {status}. Wykonaj {command} dopiero po sprawdzeniu wersji, logowania i renderowania.",
    ackEffect:
      "Potwierdzenie pozwala na automatyczne usuwanie i dalsze aktualizacje.",
    restore: "Po przerwaniu przywracania wykonaj {command}.",
    relay:
      "Sprawdź przekaźnik HTTPS przez {status}, włącz przez {enable} lub wyłącz przez {disable}.",
    account: "Wybierz istniejące konto wdrożeniowe inne niż root.",
    prepare:
      "Instalator przygotuje podpisaną wersję {version}, pakiety systemowe, ścieżki Node.js, konta usług i Docker bez roota.",
    advisory:
      "Problem dotyczy używanego obrazu TeX. Sprawdź komunikaty bezpieczeństwa dla {ids}.",
    operation: "Identyfikator operacji to {id}.",
    operationState: "Stan operacji {id} to {status}.",
    receipt:
      "Serwer mógł wydać klucz, ale nie potwierdzono odbioru. Sprawdź przed wydaniem kolejnego.",
    matchCreated:
      "Porównaj nazwę klucza, konto usługi i czas utworzenia w dzienniku audytu.",
    matchRotated:
      "Znajdź ID starego klucza w polu {field} dziennika audytu. ID celu wpisu wskazuje nowy klucz.",
    addMissing: "Brakuje plików. Dodaj je za pomocą {option}.",
    backupFirst: "Utwórz pierwszą kopię zapasową.",
    backupConfirm:
      "Aby potwierdzić zasady przechowywania, podaj token z podglądu za pomocą {option}.",
    previewInvalid:
      "Podgląd okresu przechowywania jest nieprawidłowy. Sprawdź adres serwera i ponownie uruchom {command}.",
    pressure:
      "Dla {fields} podaj wartość procentową większą od 0 i nieprzekraczającą 100 lub off. Nowe zadania czekają, gdy full avg10 osiąga lub przekracza limit.",
    shortageMinutes:
      "Ustaw {field} na 5–1440 minut lub 0, aby wyłączyć limit. Nowe zadania są odrzucane, jeśli przez ten czas z braku zasobów nie można uruchomić żadnego zadania.",
  }),
  cs: () => ({
    pickKeys: "Vyberte pomocí {keys} a Enter nebo zadejte číslo",
    pickDownload: "Vyberte dokument ke stažení",
    pickTarget: "Vyberte položku",
    deleteTarget: "Odstranit {target}? Akci nelze vrátit zpět.",
    cannotUndo: "Akci nelze vrátit zpět.",
    signInSource: "Poskytovatel přihlášení",
    signInSourceId: "ID u poskytovatele",
    email: "E-mail",
    publicAddress: "Veřejná adresa",
    plannedAction: "Akce",
    empty: "Žádné",
    manual: "Zadat ID",
    next: "Další",
    keyInUse: "Používá se. Nelze odstranit.",
    planHelp:
      "V terminálu vynechte {option}, zkontrolujte plán a potvrďte klávesou y.",
    retentionQuestion: "Použít tato nastavení uchovávání?",
    approvalHelp:
      "V terminálu vynechte --approval, zkontrolujte změny a potvrďte je zadáním y.",
    archiveHelp:
      "V terminálu vynechte --approval a pro obnovu zadejte přesný název archivu.",
    pickHelp:
      "V terminálu vynechte ID a vyberte pomocí šipek nahoru a dolů a Enter. Esc výběr zruší.",
    deniedList: "Nemáte přístup k seznamu. Zadejte ID.",
    untitled: "Bez názvu",
    hostnameUnproven:
      "Název hostitele nelze změnit ani obnovit. Aktuální sada způsobů přihlášení zatím nebyla ověřena.",
    hostnameInput:
      "Zadejte novou adresu HTTPS včetně nestandardního portu. Vstup je skrytý.",
    hostnamePlan:
      "Změna z {current} na {target}. Pro oba názvy zkontrolujte DNS, certifikát a případné návratové adresy OIDC.",
    hostnamePrevious: "Uložená adresa {origin} bude nahrazena nebo odstraněna.",
    hostnameOwner:
      "Do {time} otevřete {origin} z cílové sítě. Přihlaste se jako stejný vlastník každou metodou v samostatných soukromých relacích. Pak otevřete adresu GET.",
    hostnameType: "Pro schválení zadejte {word}",
    returnSafety:
      "Použijte soukromý terminál uživatele root bez záznamu. Pro OIDC nejdřív vypněte na okrajových serverech záznam těl požadavků, parametrů dotazu, hlaviček a odpovědí.",
    returnChoice:
      "Pro návrat k předchozím pravidlům přihlášení zadejte {policy}, pro návrat k potvrzenému předchozímu tajnému klíči OIDC zadejte {retained}. Vstup je skrytý. Před schválením lze akci zrušit pomocí Ctrl+C.",
    returnOwner:
      "Zadejte ID aktivního vlastníka registrovaného u cílového poskytovatele OIDC.",
    returnPairing:
      "V soukromém okně otevřete /login/recovery/ na důvěryhodném veřejném webu. Před zadáním jednorázového kódu ověřte hostitele a port HTTPS. Před přihlášením zkontrolujte adresu poskytovatele.",
    returnApprove:
      "Po volbě {choice} bude přihlášení probíhat přes {mode}. Pro schválení zadejte přesně {word}",
    returnCancelled:
      "Akce byla zrušena nebo vypršel čas. Začněte novou kontrolu.",
    returnDone:
      "Návrat dokončen. Vyzkoušejte nové přihlášení vlastníka v soukromém okně.",
    oidcHelp:
      "Stav OIDC zjistíte příkazem status. V terminálu použijte confirm k potvrzení nového přihlášení vlastníka nebo discard ke smazání předchozí místní kopie.",
    oidcSignIn:
      "Přihlaste se nyní přes OIDC jako {owner} v soukromém okně a do pěti minut stiskněte Enter.",
    oidcApprove: "Potvrdit aktuální tajný klíč OIDC tímto přihlášením?",
    oidcDiscard: "Smazat pouze předchozí místní kopii?",
    oidcLeak:
      "Při úniku tajný klíč okamžitě zneplatněte u poskytovatele. Smažte uloženou místní kopii.",
    oidcConfirmed: "Aktuální tajný klíč OIDC je potvrzen.",
    oidcUnconfirmed: "Aktuální tajný klíč OIDC není potvrzen.",
    oidcRetained: "Předchozí tajný klíč je uložen od {since}.",
    oidcEmpty: "Předchozí tajný klíč není uložen.",
    listOneOffSources: "Zobrazte zdroje jednorázových převodů od nejnovějších.",
    sourceFileName: "Hledejte podle názvu nebo cesty souboru.",
    sourceProject: "Hledejte podle názvu nebo ID projektu.",
    sourceDate: "Filtrujte podle data vytvoření v UTC.",
    jobDownload: "Stáhněte výsledky úlohy.",
    showOutputRetention: "Zobrazte dobu uchování výsledků projektu.",
    outputHours: "Nastavte dobu uchování v hodinách.",
    immediateCleanup:
      "V režimu latest smažte předchozí výsledek po úspěšném dokončení pozdější úlohy.",
    jobBundle: "Uložte originál a výsledky do jednoho souboru ZIP.",
    planRetention:
      "Zkontrolujte dopad zkrácení doby uchování stávajících výsledků nebo zdrojů.",
    applyRetention: "Zkraťte jen ověřené lhůty.",
    reviewedPlanHash: "Použijte planHash z náhledu k provedení ověřených změn.",
    usage: "Použití",
    commands: "Příkazy",
    options: "Volby",
    global: "Globální volby",
    arguments: "Argumenty",
    example: "Příklad",
    help: "Zobrazit nápovědu",
    version: "Zobrazit verzi",
    required: "povinné",
    default: "výchozí",
    choices: "možnosti",
    confirm: "Potvrdit",
    beforeRetry: "Před dalším pokusem ověřte stav.",
    secret: "Tajný údaj",
    logout: "Klíč na serveru zůstane platný. Odvolejte ho pomocí {command}.",
    stdin: "Přesměrujte standardní vstup a uzavřete proud.",
    target: "Zvolte novou cestu k souboru.",
    network: "Připojení selhalo nebo bylo přerušeno.",
    rate: "Příliš mnoho požadavků. Zkuste to později.",
    reuse: "Pro stejný požadavek použijte stejný klíč.",
    retention:
      "Pro náhled zadejte všechny tři limity. Bez nich se zobrazí aktuální pravidla.",
    setLimits:
      "Zadejte tři limity před {command}. V případě potřeby potvrďte pomocí {token}.",
    ownerLimit: "Limit může uvolnit pouze vlastník.",
    samePreview: "Zopakujte přesně volby z náhledu.",
    permission:
      "Na serveru použijte sudo. Tajné údaje patří do běžných soukromých souborů uživatele root nebo volajícího.",
    zero: "0 zachová jen chráněné zálohy.",
    terminal:
      "Je nutný interaktivní terminál. Nastavení ověřte pomocí {option}.",
    get: "Použijte název s tečkami nebo proměnnou prostředí.",
    review:
      "Zkontrolujte změny, dotčené služby, varování a ID schválení bez použití změn.",
    optional: "nepovinné",
    exit: "Ukončit",
    back: "Zpět",
    invalidList: "Neuzavřená uvozovka nebo zpětné lomítko na konci.",
    hyphen: "Hodnoty nesmí začínat spojovníkem.",
    url: "Použijte URL bez jména a hesla.",
    https: "Použijte HTTPS. HTTP je povoleno jen na místní smyčce.",
    path: "Použijte samostatnou výstupní složku s pevnou cestou.",
    missing: "Zadejte povinný argument {option}.",
    checkHelp: "Neplatné argumenty. Ověřte syntaxi příkazem {command}.",
    one: "Zadejte právě jednu z možností: {options}.",
    atLeast: "Zadejte alespoň jednu z možností: {options}.",
    requires: "Použijte {option} pouze společně s {required}.",
    choicesFor: "Pro {option} vyberte jednu z hodnot: {values}.",
    fieldUpdate: "Změňte alespoň jedno pole. Nekombinujte {set} a {clear}.",
    usersCreate:
      "Pro přihlášení heslem zadejte {login} a {password}. Pro externí přihlášení zadejte {subject}.",
    issueKey:
      "Pro klíč bez omezení platnosti vynechte {expires}. Klíč se zobrazí na standardním výstupu jen jednou.",
    png: "Výchozí rozlišení PNG je 150 DPI. Pro změnu velikosti zvolte jednu z možností {options}.",
    pngSize:
      "Použijte nejvýše jednu volbu velikosti PNG ({options}) s kladným celým číslem v povoleném rozsahu.",
    pngTarget: "Pro nastavení velikosti PNG zadejte {option}.",
    engine: "Výchozí engine je LuaLaTeX.",
    keyUnreadable:
      "Uložený klíč správce nelze přečíst. Uložte ho znovu příkazem {command}.",
    keyPowerShell:
      "Windows PowerShell nemohl uložit ani přečíst klíč správce. Ověřte, že na tomto počítači funguje {program}, nebo nastavte klíč v {variable}.",
    noCredential: "Chybí klíč správce. Uložte ho příkazem {command}.",
    origin:
      "Původ rozhraní API správce není důvěryhodný. Zkontrolujte URL a povolené zdroje v {variable}.",
    logoutFailed:
      "Uložený klíč správce nelze odstranit. Zkontrolujte oprávnění souboru a zopakujte {command}.",
    operationFailed: "Operace selhala. Ověřte stav příkazem {command}.",
    unconfirmed: "Výsledek není znám. Před dalším pokusem spusťte {command}.",
    invalidId: "Zadejte platnou hodnotu pro {field}.",
    artifact: "Použijte relativní cestu k souboru z výstupu {command}.",
    emptyDownload: "Stažený soubor je prázdný. Ověřte, zda je stále dostupný.",
    apiDenied:
      "Přístup byl odepřen. Ověřte klíč správce, roli, rozsahy oprávnění a nastavení Cloudflare Access.",
    apiInvalid:
      "Server vrátil neplatnou hodnotu {field}. Ověřte adresu serveru a stav operace.",
    run: "Spusťte {command}.",
    retryStatus: "Před dalším pokusem ověřte kód chyby a aktuální stav.",
    checkJob:
      "Ověřte úlohu příkazem {command}. Poslední známý stav byl {status}.",
    replay:
      "Odeslání nelze potvrdit. Do 24 hodin od odeslání zopakujte {command} se stejnými vstupy a volbami.",
    retryLookup:
      "Pokud stav nelze zjistit, zopakujte {command} se stejnými volbami do 24 hodin od odeslání.",
    draftRetry:
      "Výsledek není znám. Do 24 hodin zopakujte stejný příkaz konceptu s {option} {key}.",
    accepted: "Úloha {id} byla přijata. Před dalším odesláním ověřte stav.",
    interrupted:
      "Místní operace byla přerušena. Před dalším odesláním ověřte stav úlohy.",
    auditKey:
      "S platným klíčem správce zkontrolujte poslední záznamy příkazem {command}.",
    replaceKey:
      "Ověřte nový klíč příkazem {verify}, zrušte ho příkazem {revoke} a vydejte další příkazem {create}.",
    rejected:
      "API správce odmítlo požadavek. Před opakováním ověřte kód chyby a stav.",
    env: "Klíč z {variable} se stále používá.",
    timeout: "Časový limit operace vypršel.",
    jobRunning:
      "Úloha na serveru nebyla zrušena. Ověřte ji příkazem {status} nebo zrušte příkazem {cancel}.",
    manage: "Spravujte instalaci pomocí {manager}.",
    missingFile: "Přidejte do projektu chybějící soubor {path}.",
    fileLimit: "Zmenšete {path} nejvýše na {limit}.",
    projectLimit:
      "Zmenšete celkovou velikost souborů projektu nejvýše na {limit} bajtů.",
    regular: "Pro {path} použijte běžný soubor místo symbolického odkazu.",
    texRequired: "Přidejte do projektu alespoň jeden soubor .tex.",
    input: "Zadejte složku projektu nebo neprázdný soubor ZIP.",
    pdfPath: "Zvolte výstupní soubor s příponou .pdf.",
    badPdf: "Nepřišel platný soubor PDF. Ověřte protokol vykreslování.",
    previewRange: "Pro {option} vyberte existující stránku PDF.",
    verify: "Velikost nebo SHA256 nesouhlasí. Stáhněte soubor znovu.",
    unsafePaths:
      "Server vrátil nebezpečné nebo duplicitní cesty. Ověřte výstupní soubory.",
    downloadLimit:
      "Zkontrolujte seznam souborů. Limit stažení je 1 GiB a 10 000 položek.",
    previewCount: "Vyžádejte náhled nejvýše 100 stran.",
    noPreview: "Náhled není dostupný. Ověřte vygenerované stránky a velikosti.",
    noSvg: "Toto připojení neumožňuje obnovit jen SVG. Opakujte celou úlohu.",
    pngPages: "Pro velikost PNG zadejte {pages} a vynechte {pdf}.",
    markFinal: "Uchovejte výstupy úlohy této revize bez omezení.",
    unmarkFinal: "Obnovte původní datum vypršení, které již mohlo uplynout.",
    selection: "Použijte revizi výběru vrácenou příkazem {command}.",
    confirmUrl: "Před kopírováním klíče potvrďte cílovou URL.",
    licenseName: "Zadejte název licence.",
    licenseFile: "Zadejte soubor licence v UTF-8 o velikosti do 64 KiB.",
    cursor: "Použijte {field} z předchozí stránky.",
    connect:
      "Otevřete terminál nebo zobrazte možnosti připojení příkazem {command}.",
    localMcp: "Pro místní spuštění MCP přes stdio použijte {command}.",
    retrySvg: "Opakujte pouze tvorbu SVG.",
    trustUrl: "Cíl není důvěryhodný. Před odesláním údajů ověřte URL.",
    noReply:
      "Server nepotvrdil přijetí úlohy. Před dalším odesláním ověřte stav.",
    json: "Zapíše výsledky JSON na stdout a diagnostiku JSONL na stderr.",
    format:
      "Zvolte text pro tabulky nebo json pro stejný výstup jako {option}.",
    clearEmail: "Odstraňte aktuální e-mailovou adresu.",
    entrypoint:
      "Zadejte relativní cestu k hlavnímu souboru TeX, například {file}.",
    saveAdmin: "Uložte klíč správce ze standardního vstupu.",
    removeAdmin: "Odstraňte klíč správce z tohoto zařízení.",
    disableAccount: "Deaktivujte účet.",
    enableAccount: "Znovu aktivujte účet.",
    listUsers: "Vypište nebo vyhledejte uživatele.",
    scopedKey: "Vydejte klíč API se zadanými oprávněními.",
    jobs: "Vypište a filtrujte úlohy.",
    jobDetails: "Zobrazte úlohu a dostupné soubory.",
    inputDownload:
      "Stáhněte ZIP se vstupy nebo vyberte jeden soubor pomocí --file.",
    includeInput: "Přidejte k výsledkům ZIP se vstupy.",
    inputGrant:
      "Stažení vstupů vyžaduje samostatné oprávnění. Uveďte důvod pomocí --reason.",
    download: "Stáhněte výstupní soubor nebo celý archiv.",
    maintenance: "Ověřte, zda běží režim údržby.",
    worker: "Zobrazte stav pracovního procesu a vykreslování.",
    auditList: "Zobrazte a filtrujte záznamy auditu po stránkách.",
    settings: "Zobrazte aktuální nastavení, zdroje a omezení.",
    texClear: "Vymažte nastavení země pro TeX.",
    texPolicy:
      "Nastavte interval aktualizací a pravidla bezpečnostních aktualizací.",
    texHistory: "Zobrazte důvody a výsledky posledních 50 operací TeX.",
    packages: "Vypište nebo vyhledejte nainstalované balíčky TeX.",
    fonts: "Vypište nebo vyhledejte dostupná písma.",
    language: "Zadejte jedno či více ID kolekcí z výstupu {command}.",
    token: "Použijte token z náhledu {command}.",
    providerEmail: "Zadejte e-mail od poskytovatele identity.",
    positive: "Pro {option} zadejte kladné celé číslo.",
    outputStatus:
      "S {option} uvidíte v {field} nastavený a skutečný režim, platná omezení a poslední kontrolu.",
    admission:
      "{field} ukazuje poslední podmínky spuštění, měření, limity a čekání. {fresh} je false při zastavení procesu nebo vykreslování.",
    shortage:
      "{field} ukazuje, zda je automatický limit nových úloh nastaven a aktivní.",
    health:
      "{field} rozlišuje služby, Docker, příjem úloh a začátek vykreslování. Dostupnost metrik ověřte v {metrics}.",
    waiting: "{field} uvádí čekající úlohy, důvody a konec nejdelšího čekání.",
    states:
      "{idle} je normální zastavení. {waiting} trvá do obnovení zdrojů a {unknown} znamená nedostatek aktuálních dat.",
    autoUpdate:
      "Pro denní aktualizace použijte {on} s {latest}, pro ruční {off}.",
    date: "Zadejte {option} ve formátu ISO 8601.",
    userId: "Zadejte ID uživatele.",
    apiKeyId: "Zadejte ID klíče API vykreslování.",
    dpi: "Nastavte rozlišení {artifact} v DPI.",
    width: "Nastavte šířku {artifact} v pixelech.",
    height: "Nastavte výšku {artifact} v pixelech.",
    longEdge: "Nastavte delší stranu {artifact} v pixelech.",
    texRefresh:
      "Ověřte podepsaná bezpečnostní upozornění a plánované aktualizace TeX.",
    schema:
      "Zobrazte typ, rozsah, výchozí hodnotu a platnost každého nastavení.",
    applySettings: "Použijte ověřená nastavení.",
    serverStatus:
      "Ověřte čekající úlohy, služby, chybějící údaje, upozornění a režim výstupu bez spouštění služeb.",
    recover: "Dokončete nebo vraťte přerušenou změnu nastavení.",
    ingressPolicy:
      "Nastavte automatické aktualizace HTTPS. Tento příkaz nemění konfiguraci Nginx.",
    ingressManaged:
      "HTTPS spravuje instalační program. Automatické aktualizace jsou zapnuté.",
    ingressDisabled: "Automatické aktualizace HTTPS jsou vypnuté.",
    ingressConfirm:
      "Jednou potvrďte pomocí adopt, že má HTTPS spravovat instalační program.",
    ingressUnmanaged:
      "HTTPS nesplňuje podmínky nebo nelze ověřit, kdo ho spravuje.",
    backupPolicy: "Ověřte a potvrďte počáteční pravidla mazání záloh.",
    prepareOwner:
      "Připravte stávajícího vlastníka na nový způsob přihlášení. Bez {approval} se zobrazí pouze náhled.",
    setOption: "Změňte jedno nastavení. Pro další volbu zopakujte.",
    resetOption:
      "Obnovte výchozí hodnotu. Pro další nastavení volbu zopakujte.",
    patch: "Načtěte změny z objektu JSON.",
    secretInput:
      "Předejte všechny tajné údaje v jednom soukromém dokumentu JSON.",
    approvalKey:
      "Při prvním nastavení zadejte {file} nebo přidejte {field} do soukromého dokumentu JSON.",
    nonRoot: "Pomocí {option} zadejte existující účet jiný než root.",
    initial: "Použijte {option} jen při prvním nastavení.",
    privateLogin: "Načtěte přihlašovací údaje vlastníka ze soukromého souboru.",
    tls: "Zadejte certifikát a klíč HTTPS při prvním nastavení nebo změně přístupu zvenčí.",
    serverFormat:
      "Výchozí formát json vrací jeden objekt JSON. Pro tabulky zvolte text.",
    approval:
      "Pro použití změny zadejte pomocí {option} ID schválení z náhledu.",
    reason: "Zadejte {option} na jednom řádku o délce 1–500 znaků.",
    reasonScope: "Použijte {option} pouze pro změny existing nebo ingress.",
    secretOnly:
      "Pro výměnu pouze tajného klíče klienta OIDC použijte {option}.",
    moreHelp: "Přidejte k příkazu {option} pro zobrazení voleb a příkladu.",
    limitBytes: "Nastavte celkový limit záloh v bajtech.",
    randomKey:
      "Pro {field} zadejte 32 náhodných bajtů šestnáctkově malými písmeny.",
    unknownSetting:
      "Neznámé nastavení. Ověřte název příkazem {list} nebo {schema}.",
    invalidType: "Hodnota {name} má chybný typ. Ověřte ho příkazem {command}.",
    scope:
      "Ověřte {option}. Po instalaci použijte existing, při prvním nastavení initial.",
    secretSize: "Omezte soukromý dokument JSON na 600 KiB.",
    secretFields: "Odstraňte nepodporovaná pole ze soukromého dokumentu JSON.",
    setupFirst: "Nejprve dokončete první nastavení příkazem {command}.",
    resumeSetup:
      "Nastavení bylo přerušeno. Zopakujte {command} s původními vstupy.",
    recovery:
      "Nastavení bylo přerušeno. Před spuštěním {recover} ověřte stav příkazem {status}.",
    image:
      "Při prvním nastavení použijte {setting} nebo ID SHA256 připraveného místního obrazu.",
    inventory:
      "Tato verze nezobrazí platná nastavení. Nejprve aktualizujte server.",
    outputModes: "Pro {setting} vyberte jeden z režimů: {modes}.",
    autoStorage:
      "Automatický režim zkusí spravovaný svazek ext4, pak projektové kvóty ext4 nebo XFS.",
    storage:
      "Zvolte {modes} výslovně. Sdílené limity mohou zajistit jen částečnou ochranu nebo sledování.",
    changeMode:
      "Ověřte režim příkazem {preview} a použijte ho příkazem {apply}. Platný režim a ochranu ověřte příkazem {status}.",
    install: "Nainstalujte potřebné balíčky ({packages}).",
    rootCommands:
      "Jako root zastavte pracovní proces příkazem {stop}, restartujte úložiště příkazem {restart} a obnovte proces příkazem {start}.",
    scopeDefault:
      "Výchozí hodnota je existing na nainstalovaných serverech a initial na nových.",
    login: "Zadejte jméno pro přihlášení heslem.",
    lan: "Zadejte pozvánku LAN při prvním nastavení nebo změně přístupu.",
    candidate: "Nainstalujte tuto kandidátskou verzi při prvním nastavení.",
    backupDays: "Nastavte počet dní uchování záloh.",
    backupCount: "Nastavte nejvyšší počet uchovávaných záloh.",
    ownerId:
      "Zadejte ID aktivního vlastníka a údaje pro zvolený způsob přihlášení.",
    method: "Vyberte způsob přihlášení k přípravě.",
    pipeSecrets: "Předejte soukromý dokument JSON rourou do {option}.",
    resumeRelease: "Pokračujte v nastavení s původní verzí a účtem nasazení.",
    resumeImage: "Pokračujte s původním obrazem prostředí.",
    migration:
      "Zachovejte typ nasazení. Přechod mezi Cloudflare a Standalone není podporován.",
    retentionSet:
      "Uchování je již nastaveno. Změňte ho v administraci nebo příkazem {command}.",
    runtime:
      "Probíhá příprava a ověření prvního prostředí TeX. Může to trvat několik minut.",
    space: "Uvolněte alespoň 5 GiB na {path} a zopakujte nastavení.",
    untrusted: "Cesta {path} není důvěryhodná. Ověřte vlastníka a oprávnění.",
    state:
      "Byla nalezena data stávající nebo nedokončené instalace. Ověřte stav obnovy příkazem {command}.",
    staged: "Pokračujte v nastavení s připravenou verzí {version}.",
    rc: "Nainstalovaná kandidátská verze vyžaduje {option}.",
    package: "Nejprve nainstalujte odpovídající balíček {package}.",
    platform: "Nastavení serveru vyžaduje {requirements}.",
    sudo: "V Debianu nebo Ubuntu spusťte systémový příkaz {command} pomocí sudo.",
    releaseFailed:
      "Stažení verze selhalo. Zkontrolujte spojení HTTPS a zkuste to znovu.",
    mismatch:
      "Nelze ověřit nainstalovanou verzi {component}. Před dalším pokusem zkontrolujte instalaci.",
    wizard: "Otevřete průvodce nastavením v režimu {scope}.",
    interface: "Zvolte 1 pro terminál nebo 2 pro prohlížeč.",
    confirmSetup: "Pro použití zadejte {word}.",
    interfaceHelp:
      "Pro prohlížeč použijte {web}, pro terminál {cui}. Náhled beze změn zobrazíte pomocí {plan}.",
    agentConnect:
      "Ověřte službu pomocí {status} nebo ji zaregistrujte pomocí {connect}. Pro výměnu klíče přidejte {rotate}.",
    agentStop:
      "Pomocí {stop} službu zastavíte a vypnete, pomocí {retire} nejprve zrušíte klíč. Nastavení přeskočíte pomocí {skip}.",
    skipped: "Nastavení připojení bylo přeskočeno. Lze ho zapnout později.",
    delivery:
      "Předejte nastavení oznámení pomocí {stdin}. Pro test použijte {test}, pro vypnutí doručování {disable}.",
    leak: "Při úniku podpisového klíče ho musí vlastník ihned zrušit ve správě systému. Platné lístky tím zaniknou.",
    ingress:
      "Pomocí {option} změňte HTTPS a síťový přístup stávající instalace Standalone.",
    ack: "Vypište body obnovy příkazem {status}. Spusťte {command} až po ověření verze, přihlášení a vykreslování.",
    ackEffect: "Potvrzení umožní automatické mazání a další aktualizace.",
    restore: "Po přerušení obnovy spusťte {command}.",
    relay:
      "Ověřte přenos HTTPS příkazem {status}, zapněte ho příkazem {enable} nebo vypněte příkazem {disable}.",
    account: "Zvolte existující účet nasazení jiný než root.",
    prepare:
      "Instalátor připraví podepsanou verzi {version}, systémové balíčky, cesty Node.js, účty služeb a Docker bez roota.",
    advisory:
      "Používaný obraz TeX je zasažen. Ověřte bezpečnostní upozornění k {ids}.",
    operation: "ID operace je {id}.",
    operationState: "Operace {id} má stav {status}.",
    receipt:
      "Server mohl vydat klíč, ale jeho přijetí není potvrzeno. Před dalším vydáním stav ověřte.",
    matchCreated:
      "V protokolu auditu porovnejte název klíče, účet služby a čas vytvoření.",
    matchRotated:
      "V poli {field} protokolu auditu najděte ID původního klíče. Cílové ID záznamu označuje nový klíč.",
    addMissing: "Některé soubory chybí. Přidejte je pomocí {option}.",
    backupFirst: "Vytvořte první zálohu.",
    backupConfirm:
      "Zásady uchovávání potvrdíte zadáním tokenu z náhledu pomocí {option}.",
    previewInvalid:
      "Server vrátil neplatný náhled doby uchovávání. Zkontrolujte adresu serveru a spusťte {command} znovu.",
    pressure:
      "Pro {fields} zadejte procento větší než 0 a nejvýše 100 nebo off. Nové úlohy čekají, dokud full avg10 dosahuje limitu nebo jej překračuje.",
    shortageMinutes:
      "Nastavte {field} na 5 až 1440 minut nebo na 0 pro vypnutí limitu. Nové úlohy se odmítnou, pokud kvůli nedostatku prostředků po tuto dobu nelze spustit žádnou úlohu.",
  }),
  nl: () => ({
    pickKeys: "Gebruik {keys} en Enter of typ een nummer",
    pickDownload: "Kies een document om te downloaden",
    pickTarget: "Kies een doel",
    deleteTarget: "{target} verwijderen? Dit kan niet ongedaan worden gemaakt.",
    cannotUndo: "Dit kan niet ongedaan worden gemaakt.",
    signInSource: "Aanmeldprovider",
    signInSourceId: "ID bij de provider",
    email: "E-mail",
    publicAddress: "Openbaar adres",
    plannedAction: "Actie",
    empty: "Geen",
    manual: "ID invoeren",
    next: "Meer",
    keyInUse: "In gebruik. Verwijderen kan niet.",
    planHelp:
      "Laat {option} weg in de terminal, controleer het plan en typ y om toe te passen.",
    retentionQuestion: "Deze bewaarinstellingen toepassen?",
    approvalHelp:
      "Laat in de terminal --approval weg, controleer en typ y om toe te passen.",
    archiveHelp:
      "Laat in de terminal --approval weg en typ de exacte archiefnaam om te herstellen.",
    pickHelp:
      "Laat in de terminal de ID weg en kies met de pijltjestoetsen en Enter. Esc annuleert.",
    deniedList: "Geen toegang tot de lijst. Voer een ID in.",
    untitled: "Naamloos",
    hostnameUnproven:
      "De hostnaam kan niet worden gewijzigd of hersteld. De huidige combinatie van aanmeldmethoden is nog niet getest.",
    hostnameInput:
      "Voer de nieuwe HTTPS-oorsprong in met een eventuele afwijkende poort. Invoer blijft verborgen.",
    hostnamePlan:
      "Wijziging van {current} naar {target}. Controleer DNS, certificaat en eventuele OIDC-terugkeeradressen voor beide namen.",
    hostnamePrevious:
      "De opgeslagen oorsprong {origin} wordt vervangen of verwijderd.",
    hostnameOwner:
      "Open vóór {time} vanuit het bedoelde netwerk {origin}. Meld u als dezelfde eigenaar met elke methode aan in aparte privésessies. Open daarna het GET-adres.",
    hostnameType: "Typ ter goedkeuring {word}",
    returnSafety:
      "Gebruik een afgeschermde rootterminal zonder opname. Schakel voor OIDC eerst de registratie van inhoud, query’s, headers en antwoorden op de randservers uit.",
    returnChoice:
      "Typ {policy} voor het vorige aanmeldbeleid of {retained} voor het bevestigde vorige OIDC-geheim. De invoer blijft verborgen. Met Ctrl+C annuleert u vóór goedkeuring.",
    returnOwner:
      "Voer de ID in van een actieve eigenaar die bij de beoogde OIDC-provider is geregistreerd.",
    returnPairing:
      "Open /login/recovery/ op de vertrouwde openbare site in een privévenster. Controleer de HTTPS-host en poort voordat u de eenmalige code invoert. Controleer het adres van de provider voordat u zich aanmeldt.",
    returnApprove:
      "Na {choice} meldt u zich aan via {mode}. Typ ter goedkeuring exact {word}",
    returnCancelled:
      "Geannuleerd of tijd verstreken. Start een nieuwe controle om het opnieuw te proberen.",
    returnDone:
      "Herstel voltooid. Test een nieuwe aanmelding als eigenaar in een privévenster.",
    oidcHelp:
      "Controleer OIDC met status. Gebruik in de terminal confirm om een nieuwe aanmelding van de eigenaar te bevestigen of discard om de vorige lokale kopie te verwijderen.",
    oidcSignIn:
      "Meld u nu in een privévenster via OIDC aan als {owner} en druk binnen vijf minuten op Enter.",
    oidcApprove: "Het huidige OIDC-geheim met deze aanmelding bevestigen?",
    oidcDiscard: "Alleen de vorige lokale kopie verwijderen?",
    oidcLeak:
      "Trek een gelekt geheim onmiddellijk in bij de provider. Verwijder de bewaarde lokale kopie.",
    oidcConfirmed: "Huidig OIDC-geheim bevestigd.",
    oidcUnconfirmed: "Huidig OIDC-geheim niet bevestigd.",
    oidcRetained: "Vorig geheim bewaard sinds {since}.",
    oidcEmpty: "Geen vorig geheim bewaard.",
    listOneOffSources:
      "Toon de bronnen van eenmalige conversies, de nieuwste eerst.",
    sourceFileName: "Zoek op bestandsnaam of pad.",
    sourceProject: "Zoek op projectnaam of ID.",
    sourceDate: "Filter op aanmaakdatum in UTC.",
    jobDownload: "Download de resultaten van een taak.",
    showOutputRetention: "Bekijk hoelang de projectresultaten bewaard blijven.",
    outputHours: "Stel de bewaartermijn in uren in.",
    immediateCleanup:
      "Verwijder met latest het vorige resultaat zodra een latere taak slaagt.",
    jobBundle: "Sla het origineel en de resultaten op in één ZIP-bestand.",
    planRetention:
      "Bekijk de gevolgen van kortere bewaartermijnen voor bestaande resultaten of bronnen.",
    applyRetention: "Verkort alleen de gecontroleerde termijnen.",
    reviewedPlanHash:
      "Gebruik planHash uit het voorbeeld om de gecontroleerde wijzigingen toe te passen.",
    usage: "Gebruik",
    commands: "Opdrachten",
    options: "Opties",
    global: "Algemene opties",
    arguments: "Argumenten",
    example: "Voorbeeld",
    help: "Hulp tonen",
    version: "Versie tonen",
    required: "vereist",
    default: "standaard",
    choices: "keuzes",
    confirm: "Bevestigen",
    beforeRetry: "Controleer de status voordat u het opnieuw probeert.",
    secret: "Geheim",
    logout:
      "De sleutel blijft geldig op de server. Trek deze in met {command}.",
    stdin: "Leid de standaardinvoer om en sluit de stroom.",
    target: "Kies een nieuw bestandspad.",
    network: "Verbinding mislukt of verbroken.",
    rate: "Te veel verzoeken. Probeer het later opnieuw.",
    reuse: "Gebruik dezelfde sleutel voor hetzelfde verzoek.",
    retention:
      "Geef alle drie limieten op voor een voorbeeld. Laat ze weg voor het huidige beleid.",
    setLimits:
      "Geef de drie limieten vóór {command} op. Bevestig zo nodig met {token}.",
    ownerLimit: "Alleen de eigenaar kan een limiet versoepelen.",
    samePreview: "Gebruik exact dezelfde opties als in het voorbeeld.",
    permission:
      "Gebruik sudo op de server. Geheimen horen in gewone privébestanden van root of de aanroeper.",
    zero: "0 bewaart alleen beveiligde back-ups.",
    terminal:
      "Interactieve terminal vereist. Controleer de instellingen met {option}.",
    get: "Gebruik de naam met punten of de omgevingsvariabele.",
    review:
      "Bekijk wijzigingen, betrokken diensten, waarschuwingen en goedkeurings-ID zonder wijzigingen toe te passen.",
    optional: "optioneel",
    exit: "Afsluiten",
    back: "Terug",
    invalidList: "Niet afgesloten aanhalingsteken of backslash aan het einde.",
    hyphen: "Waarden mogen niet beginnen met een koppelteken.",
    url: "Gebruik een URL zonder gebruikersnaam of wachtwoord.",
    https: "Gebruik HTTPS. HTTP mag alleen op de loopbackinterface.",
    path: "Gebruik een aparte uitvoermap met een vast pad.",
    missing: "Geef het vereiste argument {option} op.",
    checkHelp: "Ongeldige argumenten. Controleer de syntaxis met {command}.",
    one: "Geef precies één van deze opties op: {options}.",
    atLeast: "Geef minstens één van deze opties op: {options}.",
    requires: "Gebruik {option} alleen samen met {required}.",
    choicesFor: "Kies voor {option} een van deze waarden: {values}.",
    fieldUpdate:
      "Wijzig minstens één veld. Gebruik {set} en {clear} niet samen.",
    usersCreate:
      "Geef voor aanmelden met een wachtwoord {login} en {password} op. Geef voor externe aanmelding {subject} op.",
    issueKey:
      "Laat {expires} weg voor een sleutel die nooit verloopt. De sleutel verschijnt maar één keer op de standaarduitvoer.",
    png: "De standaardresolutie voor PNG is 150 DPI. Kies voor een ander formaat één van de opties {options}.",
    pngSize:
      "Gebruik hoogstens één PNG-formaatoptie ({options}) met een positief geheel getal binnen het bereik.",
    pngTarget: "Geef {option} op om het PNG-formaat te bepalen.",
    engine: "De standaardengine is LuaLaTeX.",
    keyUnreadable:
      "De opgeslagen beheersleutel kon niet worden gelezen. Sla hem opnieuw op met {command}.",
    keyPowerShell:
      "Windows PowerShell kon de beheersleutel niet opslaan of lezen. Controleer of {program} op deze computer werkt of stel de sleutel in via {variable}.",
    noCredential: "Er is geen beheersleutel. Sla er een op met {command}.",
    origin:
      "De herkomst van de beheer-API is niet vertrouwd. Controleer de URL en de toegestane herkomsten in {variable}.",
    logoutFailed:
      "De opgeslagen beheersleutel kon niet worden verwijderd. Controleer de bestandsrechten en herhaal {command}.",
    operationFailed:
      "De bewerking is mislukt. Controleer de status met {command}.",
    unconfirmed:
      "Het resultaat is onbekend. Voer eerst {command} uit voordat u het opnieuw probeert.",
    invalidId: "Geef een geldige waarde op voor {field}.",
    artifact: "Gebruik het relatieve bestandspad dat {command} toont.",
    emptyDownload:
      "De download is leeg. Controleer of het bestand nog beschikbaar is.",
    apiDenied:
      "Toegang geweigerd. Controleer de beheersleutel, rol, rechten en instellingen van Cloudflare Access.",
    apiInvalid:
      "De server gaf een ongeldige waarde voor {field}. Controleer het serveradres en de bewerkingsstatus.",
    run: "Voer {command} uit.",
    retryStatus:
      "Controleer de foutcode en de huidige status voordat u het opnieuw probeert.",
    checkJob:
      "Controleer de taak met {command}. De laatst bekende status was {status}.",
    replay:
      "Verzending kon niet worden bevestigd. Herhaal {command} met dezelfde invoer en opties binnen 24 uur na verzending.",
    retryLookup:
      "Als de status niet beschikbaar is, herhaal dan {command} met dezelfde opties binnen 24 uur na verzending.",
    draftRetry:
      "Het resultaat is onbekend. Herhaal binnen 24 uur dezelfde conceptopdracht met {option} {key}.",
    accepted:
      "Taak {id} is aanvaard. Controleer de status voordat u opnieuw indient.",
    interrupted:
      "De lokale bewerking is onderbroken. Controleer de taakstatus voordat u opnieuw indient.",
    auditKey:
      "Controleer met een actieve beheersleutel de recente vermeldingen via {command}.",
    replaceKey:
      "Controleer de nieuwe sleutel met {verify}, trek hem in met {revoke} en maak een nieuwe met {create}.",
    rejected:
      "De beheer-API heeft het verzoek geweigerd. Controleer eerst de foutcode en de status.",
    env: "De sleutel uit {variable} blijft in gebruik.",
    timeout: "De wachttijd is verstreken.",
    jobRunning:
      "De taak op de server is niet geannuleerd. Controleer met {status} of annuleer met {cancel}.",
    manage: "Beheer deze installatie met {manager}.",
    missingFile: "Voeg het ontbrekende bestand {path} toe aan het project.",
    fileLimit: "Verklein {path} tot maximaal {limit}.",
    projectLimit:
      "Beperk de totale bestandsgrootte van het project tot {limit} bytes.",
    regular:
      "Gebruik bij {path} een gewoon bestand in plaats van een symbolische koppeling.",
    texRequired: "Voeg minstens één .tex-bestand toe aan het project.",
    input: "Geef een projectmap of een niet-leeg ZIP-bestand op.",
    pdfPath: "Kies een uitvoerbestand dat eindigt op .pdf.",
    badPdf: "Geen geldige PDF ontvangen. Bekijk het renderlogboek.",
    previewRange: "Kies voor {option} een pagina uit de PDF.",
    verify:
      "De grootte of SHA256-controlesom klopt niet. Download het bestand opnieuw.",
    unsafePaths:
      "De server gaf onveilige of dubbele paden. Controleer de uitvoerbestanden.",
    downloadLimit:
      "Controleer de bestandenlijst. De limiet per download is 1 GiB en 10.000 items.",
    previewCount: "Vraag maximaal 100 voorbeeldpagina’s op.",
    noPreview:
      "Het voorbeeld is niet beschikbaar. Controleer de gegenereerde pagina’s en formaten.",
    noSvg:
      "Met deze verbinding kunt u niet alleen SVG opnieuw maken. Herhaal de hele taak.",
    pngPages: "Geef voor het PNG-formaat {pages} op en laat {pdf} weg.",
    markFinal: "Bewaar de taakresultaten van deze revisie onbeperkt.",
    unmarkFinal:
      "Herstel de oorspronkelijke vervaldatum, die al voorbij kan zijn.",
    selection: "Gebruik de selectierevisie die {command} teruggeeft.",
    confirmUrl: "Bevestig de doel-URL voordat u de sleutel kopieert.",
    licenseName: "Geef de licentienaam op.",
    licenseFile: "Geef een UTF-8-licentiebestand van maximaal 64 KiB op.",
    cursor: "Gebruik {field} van de vorige pagina.",
    connect: "Open een terminal of bekijk de verbindingsopties met {command}.",
    localMcp: "Voer {command} uit om MCP lokaal via stdio te starten.",
    retrySvg: "Maak alleen de SVG opnieuw.",
    trustUrl:
      "Het doel is niet vertrouwd. Controleer de URL voordat u inloggegevens verstuurt.",
    noReply:
      "De server heeft de taak niet bevestigd. Controleer de status voordat u opnieuw indient.",
    json: "Schrijf JSON-resultaten naar stdout en JSONL-diagnostiek naar stderr.",
    format:
      "Kies text voor tabellen of json voor dezelfde uitvoer als {option}.",
    clearEmail: "Verwijder het huidige e-mailadres.",
    entrypoint:
      "Geef het relatieve pad naar het TeX-hoofdbestand op, bijvoorbeeld {file}.",
    saveAdmin: "Sla de beheersleutel uit de standaardinvoer op.",
    removeAdmin: "Verwijder de beheersleutel van dit apparaat.",
    disableAccount: "Schakel het account uit.",
    enableAccount: "Activeer het account opnieuw.",
    listUsers: "Toon of zoek gebruikers.",
    scopedKey: "Maak een API-sleutel met de opgegeven rechten.",
    jobs: "Toon en filter taken.",
    jobDetails: "Toon de taak en beschikbare bestanden.",
    inputDownload: "Download de invoer als ZIP of kies één bestand met --file.",
    includeInput: "Voeg de ZIP met invoer toe aan de resultaten.",
    inputGrant:
      "Voor invoerbestanden hebt u aparte toestemming nodig. Geef de reden op met --reason.",
    download: "Download een uitvoerbestand of het hele archief.",
    maintenance: "Controleer of de onderhoudsmodus actief is.",
    worker: "Toon de status van de worker en het renderen.",
    auditList: "Toon en filter auditregels per pagina.",
    settings: "Toon huidige instellingen, herkomst en beperkingen.",
    texClear: "Wis de landinstelling van TeX.",
    texPolicy:
      "Stel het updateschema en het beleid voor beveiligingsupdates in.",
    texHistory:
      "Toon de redenen en resultaten van de laatste 50 TeX-bewerkingen.",
    packages: "Toon of zoek geïnstalleerde TeX-pakketten.",
    fonts: "Toon of zoek beschikbare lettertypen.",
    language: "Geef een of meer collectie-ID’s uit {command} op.",
    token: "Gebruik het token uit het voorbeeld van {command}.",
    providerEmail: "Geef het e-mailadres van de identiteitsprovider op.",
    positive: "Geef voor {option} een positief geheel getal op.",
    outputStatus:
      "Met {option} ziet u in {field} de ingestelde en werkelijke modus, toegepaste limieten en laatste controle.",
    admission:
      "{field} toont de laatste startvoorwaarden, metingen, limieten en wachttijd. {fresh} is false als de worker stilstaat of rendert.",
    shortage:
      "{field} toont of de automatische limiet voor nieuwe taken is ingesteld en actief is.",
    health:
      "{field} toont services, Docker, taakacceptatie en renderstart apart. Controleer in {metrics} of meetgegevens beschikbaar zijn.",
    waiting:
      "{field} toont wachtende taken, de redenen en het einde van de langste wachttijd.",
    states:
      "{idle} is een normale stop. {waiting} duurt tot er weer middelen zijn en {unknown} betekent dat actuele gegevens ontbreken.",
    autoUpdate:
      "Gebruik {on} met {latest} voor dagelijkse updates of {off} voor handmatige updates.",
    date: "Geef {option} op in ISO 8601-indeling.",
    userId: "Geef de gebruikers-ID op.",
    apiKeyId: "Geef de ID van de render-API-sleutel op.",
    dpi: "Stel de resolutie van {artifact} in DPI in.",
    width: "Stel de breedte van {artifact} in pixels in.",
    height: "Stel de hoogte van {artifact} in pixels in.",
    longEdge: "Stel de lange zijde van {artifact} in pixels in.",
    texRefresh:
      "Controleer ondertekende beveiligingsmeldingen en geplande TeX-updates.",
    schema:
      "Toon type, bereik, standaardwaarde en toepassingsgebied per instelling.",
    applySettings: "Pas de gecontroleerde instellingen toe.",
    serverStatus:
      "Bekijk open taken, services, ontbrekende aanmeldgegevens, waarschuwingen en uitvoermodus zonder services te starten.",
    recover: "Voltooi een onderbroken wijziging of draai die terug.",
    ingressPolicy:
      "Stel het beleid voor automatische HTTPS-updates in. Deze opdracht wijzigt Nginx niet.",
    ingressManaged:
      "Het installatieprogramma beheert HTTPS. Automatische updates staan aan.",
    ingressDisabled: "Automatische HTTPS-updates staan uit.",
    ingressConfirm:
      "Bevestig eenmalig met adopt dat het installatieprogramma HTTPS mag beheren.",
    ingressUnmanaged:
      "HTTPS voldoet niet aan de eisen of het beheer kon niet worden geverifieerd.",
    backupPolicy:
      "Controleer en bevestig de eerste verwijderregels voor back-ups.",
    prepareOwner:
      "Bereid een bestaande eigenaar voor op een nieuwe aanmeldmethode. Zonder {approval} krijgt u alleen een voorbeeld.",
    setOption: "Wijzig één instelling. Herhaal voor andere instellingen.",
    resetOption:
      "Herstel één standaardwaarde. Herhaal voor andere instellingen.",
    patch: "Lees wijzigingen uit een JSON-object.",
    secretInput: "Geef alle geheimen in één afgeschermd JSON-document op.",
    approvalKey:
      "Geef bij de eerste installatie {file} op of zet {field} in het afgeschermde JSON-document.",
    nonRoot: "Geef met {option} een bestaand account op dat geen root is.",
    initial: "Gebruik {option} alleen bij de eerste installatie.",
    privateLogin:
      "Lees de aanmeldgegevens van de eigenaar uit een privébestand.",
    tls: "Geef het HTTPS-certificaat en de sleutel bij installatie of wijziging van externe toegang.",
    serverFormat:
      "Het standaardformaat json geeft één JSON-object. Kies text voor tabellen.",
    approval:
      "Geef met {option} de goedkeurings-ID uit het voorbeeld op om de wijziging toe te passen.",
    reason: "Geef {option} op één regel van 1 tot 500 tekens op.",
    reasonScope:
      "Gebruik {option} alleen voor wijzigingen in existing of ingress.",
    secretOnly:
      "Gebruik {option} om alleen het OIDC-clientgeheim te vervangen.",
    moreHelp: "Voeg {option} toe aan de opdracht voor opties en een voorbeeld.",
    limitBytes: "Stel een totale limiet in bytes in voor alle back-ups.",
    randomKey:
      "Geef voor {field} 32 willekeurige bytes op in hexadecimale kleine letters.",
    unknownSetting:
      "Onbekende instelling. Zoek de naam op met {list} of {schema}.",
    invalidType:
      "De waarde voor {name} heeft het verkeerde type. Controleer het type met {command}.",
    scope:
      "Controleer {option}. Gebruik existing na installatie en initial bij de eerste configuratie.",
    secretSize: "Beperk het privé-JSON-document tot 600 KiB.",
    secretFields:
      "Verwijder niet-ondersteunde velden uit het privé-JSON-document.",
    setupFirst: "Voltooi eerst de installatie met {command}.",
    resumeSetup:
      "De installatie is onderbroken. Herhaal {command} met de oorspronkelijke invoer.",
    recovery:
      "De installatie is onderbroken. Controleer de status met {status} voordat u {recover} uitvoert.",
    image:
      "Gebruik bij de eerste installatie {setting} of de SHA256-ID van een voorbereid lokaal image.",
    inventory:
      "Deze versie kan de werkelijke instellingen niet tonen. Werk eerst de server bij.",
    outputModes: "Kies voor {setting} een van deze modi: {modes}.",
    autoStorage:
      "De automatische modus probeert eerst een beheerd ext4-volume en dan projectquota op ext4 of XFS.",
    storage:
      "Kies {modes} expliciet. Gedeelde limieten bieden mogelijk alleen gedeeltelijke bescherming of bewaking.",
    changeMode:
      "Controleer de modus met {preview} en pas toe met {apply}. Controleer de werkelijke modus en bescherming met {status}.",
    install: "Installeer de vereiste pakketten ({packages}).",
    rootCommands:
      "Stop als root de worker met {stop}, herstart de opslag met {restart} en herstel de worker met {start}.",
    scopeDefault:
      "De standaard is existing op geïnstalleerde hosts en initial op nieuwe hosts.",
    login: "Geef de aanmeldnaam voor wachtwoordverificatie op.",
    lan: "Geef de LAN-uitnodiging bij installatie of wijziging van externe toegang.",
    candidate: "Installeer deze releasecandidate bij de eerste installatie.",
    backupDays: "Kies hoeveel dagen u back-ups bewaart.",
    backupCount: "Kies het maximale aantal te bewaren back-ups.",
    ownerId:
      "Geef de ID van een actieve eigenaar en de gegevens voor de gekozen aanmeldmethode op.",
    method: "Kies de in te stellen aanmeldmethode.",
    pipeSecrets: "Stuur het privé-JSON-document via een pipe naar {option}.",
    resumeRelease:
      "Hervat met de oorspronkelijke versie en het oorspronkelijke implementatieaccount.",
    resumeImage: "Hervat met de oorspronkelijk voorbereide runtime-image.",
    migration:
      "Behoud het huidige type installatie. Wisselen tussen Cloudflare en Standalone wordt niet ondersteund.",
    retentionSet:
      "Het bewaarbeleid is al ingesteld. Wijzig het via het beheer of met {command}.",
    runtime:
      "De eerste TeX-omgeving wordt voorbereid en gecontroleerd. Dit kan enkele minuten duren.",
    space:
      "Zorg voor minstens 5 GiB vrije ruimte op {path} en probeer opnieuw.",
    untrusted: "Pad {path} is niet vertrouwd. Controleer eigenaar en rechten.",
    state:
      "Er zijn gegevens van een bestaande of onvolledige installatie gevonden. Controleer de herstelstatus met {command}.",
    staged: "Hervat met de voorbereide versie {version}.",
    rc: "De geïnstalleerde releasecandidate vereist {option}.",
    package: "Installeer eerst het bijbehorende pakket {package}.",
    platform: "Voor serverinstallatie is {requirements} vereist.",
    sudo: "Voer op Debian of Ubuntu de geïnstalleerde systeemopdracht {command} uit met sudo.",
    releaseFailed:
      "Downloaden van de versie mislukt. Controleer de HTTPS-verbinding en probeer opnieuw.",
    mismatch:
      "De geïnstalleerde versie van {component} kon niet worden gecontroleerd. Controleer eerst de installatie.",
    wizard: "Open de installatiewizard in de modus {scope}.",
    interface: "Kies 1 voor de terminal of 2 voor de browser.",
    confirmSetup: "Typ {word} om toe te passen.",
    interfaceHelp:
      "Gebruik {web} voor de browser of {cui} voor de terminal. Bekijk met {plan} een voorbeeld zonder wijzigingen.",
    agentConnect:
      "Controleer de service met {status} of registreer deze met {connect}. Voeg {rotate} toe om de sleutel te vervangen.",
    agentStop:
      "Stop en deactiveer de service met {stop} of gebruik {retire} om eerst de sleutel in te trekken. Sla de installatie over met {skip}.",
    skipped:
      "Het instellen van de verbinding is overgeslagen. U kunt die later inschakelen.",
    delivery:
      "Geef meldingsinstellingen door met {stdin}. Test met {test} of schakel verzending uit met {disable}.",
    leak: "Bij uitlekken van de ondertekeningssleutel moet een eigenaar die direct intrekken in systeembeheer. Openstaande tickets worden ongeldig.",
    ingress:
      "Wijzig met {option} HTTPS en netwerktoegang voor een bestaande Standalone-installatie.",
    ack: "Toon herstelpunten met {status}. Voer {command} pas uit na controle van versie, aanmelding en een renderopdracht.",
    ackEffect:
      "Bevestiging staat automatisch verwijderen en verdere updates toe.",
    restore: "Voer na een onderbroken herstel {command} uit.",
    relay:
      "Controleer de HTTPS-relay met {status}, activeer met {enable} of deactiveer met {disable}.",
    account: "Kies een bestaand implementatieaccount dat geen root is.",
    prepare:
      "De installatie bereidt de ondertekende versie {version}, systeempakketten, Node.js-paden, serviceaccounts en Docker zonder root voor.",
    advisory:
      "Het actieve TeX-image is getroffen. Lees de beveiligingsadviezen voor {ids}.",
    operation: "De bewerkings-ID is {id}.",
    operationState: "Bewerking {id} heeft status {status}.",
    receipt:
      "De server heeft mogelijk een sleutel uitgegeven waarvan de ontvangst niet is bevestigd. Controleer dit voordat u een nieuwe maakt.",
    matchCreated:
      "Vergelijk sleutelnaam, serviceaccount en aanmaaktijd in het auditlogboek.",
    matchRotated:
      "Zoek de oorspronkelijke sleutel-ID in het auditveld {field}. De doel-ID verwijst naar de nieuwe sleutel.",
    addMissing: "Er ontbreken bestanden. Voeg ze toe met {option}.",
    backupFirst: "Maak de eerste back-up.",
    backupConfirm:
      "Geef het token uit het voorbeeld op met {option} om het bewaarbeleid te bevestigen.",
    previewInvalid:
      "Het voorbeeld van de bewaartermijn is ongeldig. Controleer het serveradres en voer {command} opnieuw uit.",
    pressure:
      "Geef voor {fields} een percentage boven 0 tot en met 100 of off op. Nieuwe taken wachten zolang full avg10 de limiet bereikt of overschrijdt.",
    shortageMinutes:
      "Stel {field} in op 5 tot 1440 minuten of op 0 om de limiet uit te schakelen. Nieuwe taken worden geweigerd als er door een gebrek aan middelen zo lang geen taak kan starten.",
  }),
  sv: () => ({
    pickKeys: "Använd {keys} och Enter eller ange ett nummer",
    pickDownload: "Välj ett dokument att ladda ned",
    pickTarget: "Välj ett objekt",
    deleteTarget: "Ta bort {target}? Det går inte att ångra.",
    cannotUndo: "Det går inte att ångra.",
    signInSource: "Inloggningstjänst",
    signInSourceId: "ID hos tjänsten",
    email: "E-post",
    publicAddress: "Offentlig adress",
    plannedAction: "Åtgärd",
    empty: "Inga",
    manual: "Ange ID",
    next: "Visa fler",
    keyInUse: "Används. Kan inte tas bort.",
    planHelp:
      "Utelämna {option} i terminalen, granska planen och skriv y för att tillämpa den.",
    retentionQuestion: "Använd dessa lagringsinställningar?",
    approvalHelp:
      "Utelämna --approval i terminalen för att granska och skriv y för att tillämpa.",
    archiveHelp:
      "Utelämna --approval i terminalen och skriv arkivets exakta namn för att återställa.",
    pickHelp:
      "Utelämna ID i terminalen och välj med piltangenterna och Enter. Esc avbryter.",
    deniedList: "Åtkomst till listan nekad. Ange ett ID.",
    untitled: "Utan titel",
    hostnameUnproven:
      "Värdnamnet kan inte ändras eller återställas. Den aktuella kombinationen av inloggningsmetoder har inte verifierats.",
    hostnameInput:
      "Ange det nya HTTPS-ursprunget med eventuell avvikande port. Inmatningen döljs.",
    hostnamePlan:
      "Byte från {current} till {target}. Kontrollera DNS, certifikat och eventuella OIDC-returadresser för båda namnen.",
    hostnamePrevious: "Sparat ursprung {origin} ersätts eller tas bort.",
    hostnameOwner:
      "Öppna {origin} från avsett nätverk före {time}. Logga in som samma ägare med varje metod i separata privata sessioner. Öppna sedan GET-adressen.",
    hostnameType: "Godkänn genom att skriva {word}",
    returnSafety:
      "Använd en privat rootterminal utan inspelning. För OIDC ska du först stänga av loggning av innehåll, frågeparametrar, rubriker och svar på kantservrarna.",
    returnChoice:
      "Skriv {policy} för den tidigare inloggningspolicyn eller {retained} för den bekräftade tidigare OIDC-hemligheten. Inmatningen döljs. Ctrl+C avbryter före godkännandet.",
    returnOwner:
      "Ange ID för en aktiv ägare som är registrerad hos den avsedda OIDC-leverantören.",
    returnPairing:
      "Öppna /login/recovery/ på den betrodda offentliga webbplatsen i ett privat fönster. Kontrollera HTTPS-värd och port innan du anger engångskoden. Kontrollera leverantörens adress innan du loggar in.",
    returnApprove:
      "Efter {choice} sker inloggning med {mode}. Godkänn genom att skriva exakt {word}",
    returnCancelled:
      "Avbrutet eller tidsgränsen nådd. Starta en ny granskning för att försöka igen.",
    returnDone:
      "Återställningen är klar. Testa en ny inloggning som ägare i ett privat fönster.",
    oidcHelp:
      "Kontrollera OIDC med status. Använd confirm i terminalen för att bekräfta en ny inloggning av ägaren eller discard för att ta bort den tidigare lokala kopian.",
    oidcSignIn:
      "Logga in nu med OIDC som {owner} i ett privat fönster och tryck på Enter inom fem minuter.",
    oidcApprove:
      "Bekräfta den aktuella OIDC-hemligheten med den här inloggningen?",
    oidcDiscard: "Ta bara bort den tidigare lokala kopian?",
    oidcLeak:
      "Spärra en läckt hemlighet omedelbart hos leverantören. Ta bort den sparade lokala kopian.",
    oidcConfirmed: "Aktuell OIDC-hemlighet bekräftad.",
    oidcUnconfirmed: "Aktuell OIDC-hemlighet är inte bekräftad.",
    oidcRetained: "Tidigare hemlighet sparad sedan {since}.",
    oidcEmpty: "Ingen tidigare hemlighet sparad.",
    listOneOffSources:
      "Visa underlag för enstaka konverteringar med de senaste först.",
    sourceFileName: "Sök efter filnamn eller sökväg.",
    sourceProject: "Sök efter projektnamn eller ID.",
    sourceDate: "Filtrera efter datumet då underlaget skapades i UTC.",
    jobDownload: "Hämta resultaten från ett jobb.",
    showOutputRetention: "Visa hur länge projektets resultat sparas.",
    outputHours: "Ange lagringstiden i timmar.",
    immediateCleanup:
      "Med latest tas föregående resultat bort när ett senare jobb lyckas.",
    jobBundle: "Spara originalet och resultaten i en ZIP-fil.",
    planRetention:
      "Granska hur kortare lagringstider påverkar befintliga resultat eller underlag.",
    applyRetention: "Förkorta bara de granskade tiderna.",
    reviewedPlanHash:
      "Använd planHash från förhandsvisningen för att tillämpa de granskade ändringarna.",
    usage: "Användning",
    commands: "Kommandon",
    options: "Alternativ",
    global: "Globala alternativ",
    arguments: "Argument",
    example: "Exempel",
    help: "Visa hjälp",
    version: "Visa version",
    required: "obligatoriskt",
    default: "standard",
    choices: "val",
    confirm: "Bekräfta",
    beforeRetry: "Kontrollera status innan du försöker igen.",
    secret: "Hemlighet",
    logout: "Nyckeln gäller fortfarande på servern. Återkalla med {command}.",
    stdin: "Omdirigera standardindata och stäng strömmen.",
    target: "Välj en ny filsökväg.",
    network: "Anslutningen misslyckades eller bröts.",
    rate: "För många anrop. Försök senare.",
    reuse: "Använd samma nyckel för samma anrop.",
    retention:
      "Ange alla tre gränser för förhandsvisning. Utelämna dem för att se aktuell regel.",
    setLimits:
      "Ange tre gränser före {command}. Bekräfta vid behov med {token}.",
    ownerLimit: "Bara ägaren kan lätta på en gräns.",
    samePreview: "Ange exakt samma alternativ som i förhandsvisningen.",
    permission:
      "Använd sudo på servern. Hemligheter kräver vanliga privata filer som ägs av root eller anroparen.",
    zero: "0 sparar bara skyddade säkerhetskopior.",
    terminal: "Interaktiv terminal krävs. Kontrollera med {option}.",
    get: "Använd namn med punkter eller miljövariabel.",
    review:
      "Granska ändringar, berörda tjänster, varningar och godkännande-ID utan att tillämpa.",
    optional: "valfritt",
    exit: "Avsluta",
    back: "Tillbaka",
    invalidList: "Oavslutat citat eller avslutande omvänt snedstreck.",
    hyphen: "Värden får inte börja med bindestreck.",
    url: "Använd en URL utan användarnamn eller lösenord.",
    https: "Använd HTTPS. HTTP tillåts bara på loopback.",
    path: "Använd en separat utdatamapp med fast sökväg.",
    missing: "Ange det obligatoriska argumentet {option}.",
    checkHelp: "Ogiltiga argument. Kontrollera syntaxen med {command}.",
    one: "Ange exakt ett av följande alternativ: {options}.",
    atLeast: "Ange minst ett av följande alternativ: {options}.",
    requires: "Använd {option} endast med {required}.",
    choicesFor: "Välj ett av följande värden för {option}: {values}.",
    fieldUpdate: "Ändra minst ett fält. Kombinera inte {set} och {clear}.",
    usersCreate:
      "Ange {login} och {password} för inloggning med lösenord. Ange {subject} för extern inloggning.",
    issueKey:
      "Utelämna {expires} för en nyckel utan slutdatum. Nyckeln visas bara en gång i standardutdata.",
    png: "PNG använder normalt 150 DPI. Ändra storleken med ett av alternativen {options}.",
    pngSize:
      "Ange högst ett storleksalternativ för PNG ({options}) med ett positivt heltal inom intervallet.",
    pngTarget: "Ange {option} för att ställa in PNG-storleken.",
    engine: "Standardmotorn är LuaLaTeX.",
    keyUnreadable:
      "Det gick inte att läsa den sparade administratörsnyckeln. Spara den igen med {command}.",
    keyPowerShell:
      "Windows PowerShell kunde inte spara eller läsa administratörsnyckeln. Kontrollera att {program} fungerar på den här datorn eller ange nyckeln i {variable}.",
    noCredential: "Administratörsnyckel saknas. Spara en med {command}.",
    origin:
      "Administrations-API:ets ursprung är inte betrott. Kontrollera webbadressen och tillåtna ursprung i {variable}.",
    logoutFailed:
      "Det gick inte att ta bort den sparade administratörsnyckeln. Kontrollera filbehörigheterna och kör {command} igen.",
    operationFailed: "Åtgärden misslyckades. Kontrollera status med {command}.",
    unconfirmed: "Resultatet är okänt. Kör {command} innan du försöker igen.",
    invalidId: "Ange ett giltigt värde för {field}.",
    artifact: "Använd den relativa filsökvägen som {command} visar.",
    emptyDownload:
      "Hämtningen var tom. Kontrollera att filen fortfarande finns.",
    apiDenied:
      "Åtkomst nekades. Kontrollera administratörsnyckeln, rollen, behörigheterna och inställningarna för Cloudflare Access.",
    apiInvalid:
      "Servern returnerade ett ogiltigt värde för {field}. Kontrollera serveradressen och åtgärdens status.",
    run: "Kör {command}.",
    retryStatus:
      "Kontrollera felkoden och aktuell status innan du försöker igen.",
    checkJob:
      "Kontrollera jobbet med {command}. Senaste kända status var {status}.",
    replay:
      "Det gick inte att bekräfta mottagandet. Upprepa {command} med samma indata och alternativ inom 24 timmar efter att du skickade jobbet.",
    retryLookup:
      "Om status saknas, upprepa {command} med samma alternativ inom 24 timmar efter att du skickade jobbet.",
    draftRetry:
      "Resultatet är okänt. Upprepa samma utkastkommando med {option} {key} inom 24 timmar.",
    accepted:
      "Jobbet {id} togs emot. Kontrollera status innan du skickar det igen.",
    interrupted:
      "Den lokala åtgärden avbröts. Kontrollera jobbets status innan du skickar igen.",
    auditKey:
      "Kontrollera de senaste posterna med {command} och en aktiv administratörsnyckel.",
    replaceKey:
      "Kontrollera den nya nyckeln med {verify}, återkalla den med {revoke} och utfärda en ny med {create}.",
    rejected:
      "Administrations-API:et avvisade begäran. Kontrollera felkod och status innan du försöker igen.",
    env: "Nyckeln i {variable} används fortfarande.",
    timeout: "Tidsgränsen överskreds.",
    jobRunning:
      "Jobbet på servern avbröts inte. Kontrollera med {status} eller avbryt med {cancel}.",
    manage: "Hantera installationen med {manager}.",
    missingFile: "Lägg till filen {path} som saknas i projektet.",
    fileLimit: "Minska storleken på {path} till högst {limit}.",
    projectLimit:
      "Minska projektfilernas totala storlek till högst {limit} byte.",
    regular: "Använd en vanlig fil på {path} i stället för en symbolisk länk.",
    texRequired: "Lägg till minst en .tex-fil i projektet.",
    input: "Ange en projektmapp eller en ZIP-fil som inte är tom.",
    pdfPath: "Välj en utdatafil med ändelsen .pdf.",
    badPdf: "Ingen giltig PDF togs emot. Kontrollera renderingsloggen.",
    previewRange: "Välj en sida i PDF-filen för {option}.",
    verify: "Storleken eller SHA256-summan stämmer inte. Hämta filen igen.",
    unsafePaths:
      "Servern gav osäkra eller dubbla sökvägar. Kontrollera utdatafilerna.",
    downloadLimit:
      "Kontrollera fillistan. Varje hämtning är begränsad till 1 GiB och 10 000 poster.",
    previewCount: "Begär högst 100 förhandsvisningssidor.",
    noPreview:
      "Förhandsvisningen saknas. Kontrollera vilka sidor och storlekar som skapats.",
    noSvg: "Anslutningen kan inte skapa om enbart SVG. Kör hela jobbet igen.",
    pngPages: "Ange {pages} och utelämna {pdf} för att välja PNG-storlek.",
    markFinal: "Spara jobbresultaten för denna version utan tidsgräns.",
    unmarkFinal:
      "Återställ det ursprungliga utgångsdatumet som redan kan ha passerat.",
    selection: "Använd den urvalsrevision som {command} returnerar.",
    confirmUrl: "Bekräfta måladressen innan du kopierar nyckeln.",
    licenseName: "Ange licensens namn.",
    licenseFile: "Ange en licensfil i UTF-8 på högst 64 KiB.",
    cursor: "Använd {field} från föregående sida.",
    connect:
      "Öppna en terminal eller visa anslutningsalternativ med {command}.",
    localMcp: "Kör {command} för att starta MCP lokalt via stdio.",
    retrySvg: "Skapa endast SVG på nytt.",
    trustUrl:
      "Målet är inte betrott. Kontrollera adressen innan du skickar inloggningsuppgifter.",
    noReply:
      "Servern bekräftade inte jobbet. Kontrollera status innan du skickar igen.",
    json: "Skriv JSON-resultat till stdout och JSONL-diagnostik till stderr.",
    format: "Välj text för tabeller eller json för samma utdata som {option}.",
    clearEmail: "Ta bort aktuell e-postadress.",
    entrypoint: "Ange relativ sökväg till TeX-huvudfilen, exempelvis {file}.",
    saveAdmin: "Spara administratörsnyckeln från standardindata.",
    removeAdmin: "Ta bort administratörsnyckeln från enheten.",
    disableAccount: "Inaktivera kontot.",
    enableAccount: "Aktivera kontot igen.",
    listUsers: "Lista eller sök efter användare.",
    scopedKey: "Skapa en API-nyckel med angivna behörigheter.",
    jobs: "Lista och filtrera jobb.",
    jobDetails: "Visa jobbet och dess tillgängliga filer.",
    inputDownload: "Hämta indata som ZIP eller välj en fil med --file.",
    includeInput: "Ta med ZIP-filen med indata i resultaten.",
    inputGrant:
      "För att hämta indata behövs separat behörighet. Ange orsaken med --reason.",
    download: "Hämta en utdatafil eller hela arkivet.",
    maintenance: "Kontrollera om underhållsläget är aktivt.",
    worker: "Visa status för arbetsprocessen och renderingen.",
    auditList: "Lista och filtrera granskningsposter per sida.",
    settings: "Visa aktuella inställningar, källor och begränsningar.",
    texClear: "Rensa landsinställningen för TeX.",
    texPolicy: "Ange intervall och policy för säkerhetsuppdateringar.",
    texHistory: "Visa orsaker och resultat för de senaste 50 TeX-åtgärderna.",
    packages: "Lista eller sök efter installerade TeX-paket.",
    fonts: "Lista eller sök efter tillgängliga teckensnitt.",
    language: "Ange ett eller flera samlings-ID:n från {command}.",
    token: "Använd token från förhandsvisningen av {command}.",
    providerEmail:
      "Ange e-postadressen som identitetsleverantören rapporterade.",
    positive: "Ange ett positivt heltal för {option}.",
    outputStatus:
      "Med {option} visar {field} inställt och faktiskt läge, tillämpade gränser och senaste kontroll.",
    admission:
      "{field} visar senaste startvillkor, mätvärden, gränser och väntetid. {fresh} är false när arbetsprocessen är stoppad eller renderar.",
    shortage:
      "{field} visar om den automatiska gränsen för nya jobb är inställd och aktiv.",
    health:
      "{field} visar tjänster, Docker, jobbmottagning och renderingsstart separat. Se {metrics} för tillgång till mätvärden.",
    waiting:
      "{field} visar väntande uppgifter, orsak och när längsta väntetiden tar slut.",
    states:
      "{idle} är ett normalt stopp. {waiting} varar tills resurser åter finns och {unknown} betyder att aktuella data saknas.",
    autoUpdate:
      "Använd {on} med {latest} för dagliga uppdateringar eller {off} för manuella.",
    date: "Ange {option} i ISO 8601-format.",
    userId: "Ange användar-ID.",
    apiKeyId: "Ange ID för renderingens API-nyckel.",
    dpi: "Ange upplösning för {artifact} i DPI.",
    width: "Ange bredden för {artifact} i pixlar.",
    height: "Ange höjden för {artifact} i pixlar.",
    longEdge: "Ange långsidan för {artifact} i pixlar.",
    texRefresh:
      "Kontrollera signerade säkerhetsmeddelanden och schemalagda TeX-uppdateringar.",
    schema:
      "Visa typ, intervall, standardvärde och omfattning för varje inställning.",
    applySettings: "Tillämpa granskade inställningar.",
    serverStatus:
      "Kontrollera väntande arbete, tjänster, saknade inloggningsuppgifter, varningar och utdataläge utan att starta tjänster.",
    recover: "Slutför eller ångra en avbruten inställningsändring.",
    ingressPolicy:
      "Ange hur HTTPS ska uppdateras automatiskt. Kommandot ändrar inte Nginx.",
    ingressManaged:
      "Installationsprogrammet hanterar HTTPS. Automatiska uppdateringar är aktiverade.",
    ingressDisabled: "Automatiska HTTPS-uppdateringar är avstängda.",
    ingressConfirm:
      "Bekräfta en gång med adopt att installationsprogrammet får hantera HTTPS.",
    ingressUnmanaged:
      "HTTPS uppfyller inte kraven eller så kunde hanteringen inte verifieras.",
    backupPolicy:
      "Granska och bekräfta den första regeln för radering av säkerhetskopior.",
    prepareOwner:
      "Förbered en befintlig ägare för en ny inloggningsmetod. Utan {approval} visas bara en förhandsvisning.",
    setOption: "Ändra en inställning. Upprepa för fler.",
    resetOption: "Återställ ett standardvärde. Upprepa för fler inställningar.",
    patch: "Läs ändringar från ett JSON-objekt.",
    secretInput: "Ange alla hemligheter i ett enda privat JSON-dokument.",
    approvalKey:
      "Ange {file} vid första installationen eller ta med {field} i det privata JSON-dokumentet.",
    nonRoot: "Ange ett befintligt konto som inte är root med {option}.",
    initial: "Använd {option} endast vid första installationen.",
    privateLogin: "Läs ägarens inloggningsuppgifter från en privat fil.",
    tls: "Ange HTTPS-certifikat och nyckel vid första installation eller ändrad extern åtkomst.",
    serverFormat:
      "Standardformatet json ger ett JSON-objekt. Välj text för tabeller.",
    approval:
      "Ange godkännande-ID från förhandsvisningen med {option} för att tillämpa ändringen.",
    reason: "Ange {option} på en rad med 1–500 tecken.",
    reasonScope: "Använd {option} bara för ändringar i existing eller ingress.",
    secretOnly: "Använd {option} för att bara byta OIDC-klientens hemlighet.",
    moreHelp:
      "Lägg till {option} i kommandot för att se alternativ och ett exempel.",
    limitBytes: "Ange totalgränsen för säkerhetskopior i byte.",
    randomKey:
      "Ange 32 slumpmässiga byte hexadecimalt med små bokstäver för {field}.",
    unknownSetting:
      "Okänd inställning. Kontrollera namnet med {list} eller {schema}.",
    invalidType:
      "Värdet för {name} har fel typ. Kontrollera typen med {command}.",
    scope:
      "Kontrollera {option}. Använd existing efter installation och initial vid första installationen.",
    secretSize: "Begränsa det privata JSON-dokumentet till 600 KiB.",
    secretFields: "Ta bort fält som inte stöds ur det privata JSON-dokumentet.",
    setupFirst: "Slutför först grundinställningarna med {command}.",
    resumeSetup:
      "Installationen avbröts. Kör {command} igen med ursprungliga indata.",
    recovery:
      "Installationen avbröts. Kontrollera status med {status} innan du kör {recover}.",
    image:
      "Använd {setting} eller SHA256-ID för en förberedd lokal avbild vid första installationen.",
    inventory:
      "Versionen kan inte visa gällande inställningar. Uppdatera servern först.",
    outputModes: "Välj ett läge för {setting} bland {modes}.",
    autoStorage:
      "Automatiskt läge provar först en hanterad ext4-volym, sedan projektkvoter på ext4 eller XFS.",
    storage:
      "Välj {modes} uttryckligen. Delade gränser kan ge endast delvis skydd eller övervakning.",
    changeMode:
      "Granska läget med {preview} och tillämpa med {apply}. Kontrollera faktiskt läge och skydd med {status}.",
    install: "Installera de paket som krävs ({packages}).",
    rootCommands:
      "Stoppa arbetsprocessen som root med {stop}, starta om lagringen med {restart} och återställ processen med {start}.",
    scopeDefault:
      "Standardvärdet är existing på installerade värdar och initial på nya.",
    login: "Ange användarnamnet för lösenordsinloggning.",
    lan: "Ange LAN-inbjudan vid första installation eller ändrad extern åtkomst.",
    candidate: "Installera denna versionskandidat vid första installationen.",
    backupDays: "Ange hur många dagar säkerhetskopior sparas.",
    backupCount: "Ange högsta antal säkerhetskopior att spara.",
    ownerId: "Ange en aktiv ägares ID och uppgifter för vald inloggningsmetod.",
    method: "Välj inloggningsmetod att förbereda.",
    pipeSecrets:
      "Skicka det privata JSON-dokumentet via en pipe till {option}.",
    resumeRelease:
      "Fortsätt med ursprunglig version och ursprungligt distributionskonto.",
    resumeImage: "Fortsätt med den ursprungliga körningsavbilden.",
    migration:
      "Behåll installationstypen. Byte mellan Cloudflare och Standalone stöds inte.",
    retentionSet:
      "Lagringstiden är redan inställd. Ändra i webbpanelen eller med {command}.",
    runtime:
      "Den första TeX-miljön förbereds och kontrolleras. Det kan ta några minuter.",
    space: "Frigör minst 5 GiB på {path} och försök igen.",
    untrusted:
      "Sökvägen {path} är inte betrodd. Kontrollera ägare och behörigheter.",
    state:
      "Data från en tidigare eller ofullständig installation hittades. Kontrollera återställningsstatus med {command}.",
    staged: "Fortsätt med den förberedda versionen {version}.",
    rc: "Den installerade versionskandidaten kräver {option}.",
    package: "Installera motsvarande paket {package} innan du fortsätter.",
    platform: "Serverinstallationen kräver {requirements}.",
    sudo: "Kör det systeminstallerade kommandot {command} med sudo på Debian eller Ubuntu.",
    releaseFailed:
      "Det gick inte att hämta versionen. Kontrollera HTTPS-anslutningen och försök igen.",
    mismatch:
      "Den installerade versionen av {component} kunde inte verifieras. Kontrollera installationen innan du försöker igen.",
    wizard: "Öppna installationsguiden i läget {scope}.",
    interface: "Välj 1 för terminalen eller 2 för webbläsaren.",
    confirmSetup: "Skriv {word} för att tillämpa.",
    interfaceHelp:
      "Använd {web} för webbläsaren eller {cui} för terminalen. Förhandsvisa utan ändringar med {plan}.",
    agentConnect:
      "Kontrollera tjänsten med {status} eller registrera den med {connect}. Lägg till {rotate} för att byta nyckel.",
    agentStop:
      "Stoppa och inaktivera tjänsten med {stop} eller använd {retire} för att först återkalla nyckeln. Hoppa över inställningarna med {skip}.",
    skipped: "Anslutningen hoppades över. Du kan aktivera den senare.",
    delivery:
      "Ange aviseringsinställningar med {stdin}. Testa med {test} eller inaktivera leverans med {disable}.",
    leak: "Om signeringsnyckeln läckt måste en ägare genast återkalla den i systemadministrationen. Aktiva biljetter blir ogiltiga.",
    ingress:
      "Ändra HTTPS och nätverksåtkomst för en befintlig Standalone-installation med {option}.",
    ack: "Lista återställningspunkter med {status}. Kör {command} först när version, inloggning och rendering har kontrollerats.",
    ackEffect:
      "Bekräftelsen tillåter automatisk borttagning och fler uppdateringar.",
    restore: "Kör {command} efter en avbruten återställning.",
    relay:
      "Kontrollera HTTPS-reläet med {status}, aktivera med {enable} eller inaktivera med {disable}.",
    account: "Välj ett befintligt distributionskonto som inte är root.",
    prepare:
      "Installationen förbereder den signerade versionen {version}, systempaket, Node.js-sökvägar, tjänstkonton och Docker utan root.",
    advisory:
      "TeX-avbilden som används berörs. Läs säkerhetsmeddelandena för {ids}.",
    operation: "Åtgärdens ID är {id}.",
    operationState: "Åtgärden {id} har status {status}.",
    receipt:
      "Servern kan ha utfärdat en nyckel utan bekräftat mottagande. Kontrollera innan du utfärdar en till.",
    matchCreated:
      "Jämför nyckelnamn, tjänstkonto och tidpunkt i granskningsloggen.",
    matchRotated:
      "Hitta ursprungligt nyckel-ID i granskningsfältet {field}. Postens mål-ID identifierar den nya nyckeln.",
    addMissing: "Filer saknas. Lägg till dem med {option}.",
    backupFirst: "Skapa den första säkerhetskopian.",
    backupConfirm:
      "Ange token från förhandsgranskningen med {option} för att bekräfta lagringspolicyn.",
    previewInvalid:
      "Servern gav en ogiltig förhandsgranskning av lagringstiden. Kontrollera serveradressen och kör {command} igen.",
    pressure:
      "Ange för {fields} ett procenttal över 0 och högst 100 eller off. Nya jobb väntar så länge full avg10 når eller överskrider gränsen.",
    shortageMinutes:
      "Ange 5–1440 minuter för {field} eller 0 för att stänga av gränsen. Nya jobb nekas om resursbrist hindrar alla jobb från att starta under hela den tiden.",
  }),
  no: () => ({
    pickKeys: "Bruk {keys} og Enter eller skriv inn et nummer",
    pickDownload: "Velg et dokument å laste ned",
    pickTarget: "Velg et element",
    deleteTarget: "Slette {target}? Dette kan ikke angres.",
    cannotUndo: "Dette kan ikke angres.",
    signInSource: "Innloggingstjeneste",
    signInSourceId: "ID hos tjenesten",
    email: "E-post",
    publicAddress: "Offentlig adresse",
    plannedAction: "Handling",
    empty: "Ingen",
    manual: "Skriv inn ID",
    next: "Vis flere",
    keyInUse: "I bruk. Kan ikke fjernes.",
    planHelp:
      "Utelat {option} i terminalen, se gjennom planen og skriv y for å bruke den.",
    retentionQuestion: "Bruke disse lagringsinnstillingene?",
    approvalHelp:
      "Utelat --approval i terminalen for å se gjennom og skriv y for å bruke endringene.",
    archiveHelp:
      "Utelat --approval i terminalen og skriv nøyaktig arkivnavn for å gjenopprette.",
    pickHelp:
      "Utelat ID i terminalen og velg med piltastene og Enter. Esc avbryter.",
    deniedList: "Ingen tilgang til listen. Skriv inn ID.",
    untitled: "Uten tittel",
    hostnameUnproven:
      "Vertsnavnet kan ikke endres eller gjenopprettes. Den gjeldende kombinasjonen av påloggingsmetoder er ikke verifisert.",
    hostnameInput:
      "Angi det nye HTTPS-opphavet med eventuell avvikende port. Inndata skjules.",
    hostnamePlan:
      "Bytte fra {current} til {target}. Kontroller DNS, sertifikat og eventuelle OIDC-returadresser for begge navnene.",
    hostnamePrevious: "Lagret opphav {origin} erstattes eller fjernes.",
    hostnameOwner:
      "Åpne {origin} fra riktig nettverk før {time}. Logg inn som samme eier med hver metode i separate private økter. Åpne deretter GET-adressen.",
    hostnameType: "Skriv {word} for å godkjenne",
    returnSafety:
      "Bruk en privat root-terminal uten opptak. For OIDC må du først slå av logging av innhold, spørringer, headere og svar på kantserverne.",
    returnChoice:
      "Skriv {policy} for den forrige innloggingsregelen eller {retained} for den bekreftede forrige OIDC-hemmeligheten. Inndata er skjult. Ctrl+C avbryter før godkjenning.",
    returnOwner:
      "Skriv inn ID-en til en aktiv eier som er registrert hos den aktuelle OIDC-leverandøren.",
    returnPairing:
      "Åpne /login/recovery/ på det betrodde offentlige nettstedet i et privat vindu. Kontroller HTTPS-vert og port før du skriver inn engangskoden. Kontroller leverandørens adresse før du logger inn.",
    returnApprove:
      "Etter {choice} skjer innlogging med {mode}. For å godkjenne må du skrive nøyaktig {word}",
    returnCancelled:
      "Avbrutt eller tidsavbrudd. Start en ny gjennomgang for å prøve igjen.",
    returnDone:
      "Tilbakestillingen er fullført. Test en ny innlogging som eier i et privat vindu.",
    oidcHelp:
      "Kontroller OIDC med status. Bruk confirm i terminalen for å bekrefte en ny innlogging fra eieren eller discard for å slette den forrige lokale kopien.",
    oidcSignIn:
      "Logg inn nå med OIDC som {owner} i et privat vindu og trykk Enter innen fem minutter.",
    oidcApprove: "Bekreft gjeldende OIDC-hemmelighet med denne innloggingen?",
    oidcDiscard: "Slett bare den forrige lokale kopien?",
    oidcLeak:
      "Tilbakekall en lekket hemmelighet hos leverandøren umiddelbart. Slett den lagrede lokale kopien.",
    oidcConfirmed: "Gjeldende OIDC-hemmelighet er bekreftet.",
    oidcUnconfirmed: "Gjeldende OIDC-hemmelighet er ikke bekreftet.",
    oidcRetained: "Forrige hemmelighet lagret siden {since}.",
    oidcEmpty: "Ingen tidligere hemmelighet lagret.",
    listOneOffSources:
      "Vis kilder for enkeltkonverteringer med de nyeste først.",
    sourceFileName: "Søk etter filnavn eller sti.",
    sourceProject: "Søk etter prosjektnavn eller ID.",
    sourceDate: "Filtrer etter opprettelsesdato i UTC.",
    jobDownload: "Last ned resultatene av en jobb.",
    showOutputRetention: "Vis hvor lenge prosjektresultatene lagres.",
    outputHours: "Angi lagringstiden i timer.",
    immediateCleanup:
      "Med latest slettes forrige resultat når en senere jobb lykkes.",
    jobBundle: "Lagre originalen og resultatene i én ZIP-fil.",
    planRetention:
      "Se hvordan kortere lagringstid påvirker eksisterende resultater eller kilder.",
    applyRetention: "Forkort bare lagringstidene du har gjennomgått.",
    reviewedPlanHash:
      "Bruk planHash fra forhåndsvisningen for å utføre endringene du har gjennomgått.",
    usage: "Bruk",
    commands: "Kommandoer",
    options: "Valg",
    global: "Globale valg",
    arguments: "Argumenter",
    example: "Eksempel",
    help: "Vis hjelp",
    version: "Vis versjon",
    required: "påkrevd",
    default: "standard",
    choices: "valg",
    confirm: "Bekreft",
    beforeRetry: "Sjekk status før du prøver igjen.",
    secret: "Hemmelighet",
    logout:
      "Nøkkelen er fortsatt gyldig på serveren. Trekk den tilbake med {command}.",
    stdin: "Omdiriger standard inndata og lukk strømmen.",
    target: "Velg en ny filsti.",
    network: "Tilkoblingen mislyktes eller ble brutt.",
    rate: "For mange forespørsler. Prøv igjen senere.",
    reuse: "Bruk samme nøkkel for samme forespørsel.",
    retention:
      "Angi alle tre grenser for forhåndsvisning. Utelat dem for å vise gjeldende regel.",
    setLimits: "Angi tre grenser før {command}. Bekreft med {token} ved behov.",
    ownerLimit: "Bare eieren kan lempe på en grense.",
    samePreview: "Angi nøyaktig samme valg som i forhåndsvisningen.",
    permission:
      "Bruk sudo på serveren. Hemmeligheter krever vanlige private filer eid av root eller brukeren som kjører kommandoen.",
    zero: "0 beholder bare beskyttede sikkerhetskopier.",
    terminal: "Interaktiv terminal kreves. Kontroller med {option}.",
    get: "Bruk navn med punktum eller miljøvariabel.",
    review:
      "Se endringer, berørte tjenester, advarsler og godkjennings-ID uten å endre noe.",
    optional: "valgfritt",
    exit: "Avslutt",
    back: "Tilbake",
    invalidList: "Uavsluttet sitat eller omvendt skråstrek til slutt.",
    hyphen: "Verdier kan ikke begynne med bindestrek.",
    url: "Bruk en URL uten brukernavn eller passord.",
    https: "Bruk HTTPS. HTTP tillates bare på loopback.",
    path: "Bruk en egen utdatamappe med fast sti.",
    missing: "Oppgi det obligatoriske argumentet {option}.",
    checkHelp: "Ugyldige argumenter. Sjekk syntaksen med {command}.",
    one: "Angi nøyaktig ett av disse valgene: {options}.",
    atLeast: "Angi minst ett av disse valgene: {options}.",
    requires: "Bruk {option} bare med {required}.",
    choicesFor: "Velg en av disse verdiene for {option}: {values}.",
    fieldUpdate: "Endre minst ett felt. Ikke kombiner {set} og {clear}.",
    usersCreate:
      "Angi {login} og {password} for passordinnlogging. Angi {subject} for ekstern innlogging.",
    issueKey:
      "Utelat {expires} for en nøkkel uten utløpsdato. Nøkkelen vises bare én gang på standard utdata.",
    png: "PNG bruker normalt 150 DPI. Endre størrelsen med ett av valgene {options}.",
    pngSize:
      "Angi høyst ett størrelsesvalg for PNG ({options}) med et positivt heltall innenfor intervallet.",
    pngTarget: "Angi {option} for å velge PNG-størrelse.",
    engine: "Standardmotoren er LuaLaTeX.",
    keyUnreadable:
      "Kunne ikke lese den lagrede administratornøkkelen. Lagre den på nytt med {command}.",
    keyPowerShell:
      "Windows PowerShell kunne ikke lagre eller lese administratornøkkelen. Sjekk at {program} fungerer på denne datamaskinen, eller angi nøkkelen i {variable}.",
    noCredential: "Administratornøkkel mangler. Lagre en med {command}.",
    origin:
      "Administrasjons-API-ets opphav er ikke klarert. Sjekk adressen og tillatte opphav i {variable}.",
    logoutFailed:
      "Kunne ikke fjerne den lagrede administratornøkkelen. Sjekk filrettighetene og kjør {command} igjen.",
    operationFailed: "Operasjonen mislyktes. Sjekk status med {command}.",
    unconfirmed: "Resultatet er ukjent. Kjør {command} før du prøver igjen.",
    invalidId: "Oppgi en gyldig verdi for {field}.",
    artifact: "Bruk den relative filstien som {command} viser.",
    emptyDownload:
      "Nedlastingen var tom. Sjekk om filen fortsatt er tilgjengelig.",
    apiDenied:
      "Tilgang nektet. Sjekk administratornøkkelen, rollen, tillatelsene og innstillingene for Cloudflare Access.",
    apiInvalid:
      "Serveren returnerte en ugyldig verdi for {field}. Sjekk serveradressen og operasjonens status.",
    run: "Kjør {command}.",
    retryStatus: "Sjekk feilkoden og gjeldende status før du prøver igjen.",
    checkJob: "Sjekk jobben med {command}. Siste kjente status var {status}.",
    replay:
      "Innsendingen kunne ikke bekreftes. Gjenta {command} med samme inndata og valg innen 24 timer etter innsending.",
    retryLookup:
      "Hvis status er utilgjengelig, gjenta {command} med samme valg innen 24 timer etter innsending.",
    draftRetry:
      "Resultatet er ukjent. Gjenta samme utkastkommando med {option} {key} innen 24 timer.",
    accepted: "Jobben {id} er mottatt. Sjekk status før du sender på nytt.",
    interrupted:
      "Den lokale operasjonen ble avbrutt. Sjekk jobbstatus før du sender på nytt.",
    auditKey:
      "Sjekk de siste oppføringene med {command} og en aktiv administratornøkkel.",
    replaceKey:
      "Kontroller den nye nøkkelen med {verify}, tilbakekall den med {revoke} og utsted en ny med {create}.",
    rejected:
      "Administrasjons-API-et avviste forespørselen. Sjekk feilkode og status før du prøver igjen.",
    env: "Nøkkelen i {variable} er fortsatt i bruk.",
    timeout: "Tidsfristen gikk ut.",
    jobRunning:
      "Jobben på serveren ble ikke avbrutt. Sjekk med {status} eller avbryt med {cancel}.",
    manage: "Administrer installasjonen med {manager}.",
    missingFile: "Legg til filen {path} som mangler i prosjektet.",
    fileLimit: "Reduser størrelsen på {path} til høyst {limit}.",
    projectLimit:
      "Reduser den samlede størrelsen på prosjektfilene til høyst {limit} byte.",
    regular: "Bruk en vanlig fil på {path} i stedet for en symbolsk lenke.",
    texRequired: "Legg til minst én .tex-fil i prosjektet.",
    input: "Angi en prosjektmappe eller en ZIP-fil som ikke er tom.",
    pdfPath: "Velg en utfil med endelsen .pdf.",
    badPdf: "Ingen gyldig PDF ble mottatt. Sjekk gjengivelsesloggen.",
    previewRange: "Velg en side i PDF-filen for {option}.",
    verify:
      "Størrelsen eller SHA256-summen stemmer ikke. Last ned filen på nytt.",
    unsafePaths:
      "Serveren returnerte usikre eller dupliserte stier. Sjekk utfilene.",
    downloadLimit:
      "Sjekk fillisten. Grensen per nedlasting er 1 GiB og 10 000 oppføringer.",
    previewCount: "Be om høyst 100 forhåndsvisningssider.",
    noPreview:
      "Forhåndsvisningen er utilgjengelig. Sjekk hvilke sider og størrelser som ble laget.",
    noSvg:
      "Tilkoblingen kan ikke gjenta bare SVG-genereringen. Kjør hele jobben igjen.",
    pngPages: "Angi {pages} og utelat {pdf} for å velge PNG-størrelse.",
    markFinal: "Behold jobbresultatene for denne revisjonen uten tidsgrense.",
    unmarkFinal:
      "Gjenopprett den opprinnelige utløpsdatoen, som kan ha passert.",
    selection: "Bruk valgrevisjonen som {command} returnerer.",
    confirmUrl: "Bekreft måladressen før du kopierer nøkkelen.",
    licenseName: "Oppgi lisensnavnet.",
    licenseFile: "Oppgi en lisensfil i UTF-8 på høyst 64 KiB.",
    cursor: "Bruk {field} fra forrige side.",
    connect: "Åpne en terminal eller vis tilkoblingsvalg med {command}.",
    localMcp: "Kjør {command} for å starte MCP lokalt via stdio.",
    retrySvg: "Generer bare SVG på nytt.",
    trustUrl:
      "Målet er ikke klarert. Sjekk adressen før du sender påloggingsinformasjon.",
    noReply:
      "Serveren bekreftet ikke jobben. Sjekk status før du sender igjen.",
    json: "Skriv JSON-resultater til stdout og JSONL-diagnostikk til stderr.",
    format: "Velg text for tabeller eller json for samme utdata som {option}.",
    clearEmail: "Fjern gjeldende e-postadresse.",
    entrypoint:
      "Oppgi relativ sti til hovedfilen for TeX, for eksempel {file}.",
    saveAdmin: "Lagre administratornøkkelen fra standard inndata.",
    removeAdmin: "Fjern administratornøkkelen fra enheten.",
    disableAccount: "Deaktiver kontoen.",
    enableAccount: "Aktiver kontoen igjen.",
    listUsers: "Vis eller søk etter brukere.",
    scopedKey: "Opprett en API-nøkkel med angitte rettigheter.",
    jobs: "Vis og filtrer jobber.",
    jobDetails: "Vis jobben og tilgjengelige filer.",
    inputDownload: "Last ned inndata som ZIP eller velg én fil med --file.",
    includeInput: "Ta med ZIP-filen med inndata i resultatene.",
    inputGrant:
      "Du trenger egen tillatelse for å laste ned inndata. Oppgi årsaken med --reason.",
    download: "Last ned en utfil eller hele arkivet.",
    maintenance: "Sjekk om vedlikeholdsmodus er aktiv.",
    worker: "Vis status for arbeidsprosessen og gjengivelsen.",
    auditList: "Vis og filtrer revisjonsoppføringer per side.",
    settings: "Vis gjeldende innstillinger, kilder og begrensninger.",
    texClear: "Fjern landinnstillingen for TeX.",
    texPolicy:
      "Angi oppdateringsintervall og regler for sikkerhetsoppdateringer.",
    texHistory: "Vis årsaker og resultater for de siste 50 TeX-operasjonene.",
    packages: "Vis eller søk etter installerte TeX-pakker.",
    fonts: "Vis eller søk etter tilgjengelige skrifter.",
    language: "Oppgi én eller flere samlings-ID-er fra {command}.",
    token: "Bruk tokenet fra forhåndsvisningen av {command}.",
    providerEmail: "Oppgi e-postadressen fra identitetsleverandøren.",
    positive: "Angi et positivt heltall for {option}.",
    outputStatus:
      "Med {option} viser {field} valgt og faktisk modus, gjeldende grenser og siste kontroll.",
    admission:
      "{field} viser siste startvilkår, målinger, grenser og ventetid. {fresh} er false når arbeidsprosessen er stoppet eller gjengir et dokument.",
    shortage:
      "{field} viser om den automatiske grensen for nye jobber er angitt og aktiv.",
    health:
      "{field} viser tjenester, Docker, jobbmottak og start av gjengivelse hver for seg. Se {metrics} for tilgjengelige målinger.",
    waiting:
      "{field} viser ventende oppgaver, årsaker og når lengste ventetid slutter.",
    states:
      "{idle} er en normal stopp. {waiting} varer til ressursene er tilbake, og {unknown} betyr at ferske data mangler.",
    autoUpdate:
      "Bruk {on} med {latest} for daglige oppdateringer eller {off} for manuelle.",
    date: "Angi {option} i ISO 8601-format.",
    userId: "Oppgi bruker-ID.",
    apiKeyId: "Angi ID for API-nøkkelen for gjengivelse.",
    dpi: "Angi oppløsningen for {artifact} i DPI.",
    width: "Angi bredden for {artifact} i piksler.",
    height: "Angi høyden for {artifact} i piksler.",
    longEdge: "Angi langsiden for {artifact} i piksler.",
    texRefresh:
      "Sjekk signerte sikkerhetsvarsler og planlagte TeX-oppdateringer.",
    schema:
      "Vis type, område, standardverdi og virkeområde for hver innstilling.",
    applySettings: "Bruk de gjennomgåtte innstillingene.",
    serverStatus:
      "Sjekk ventende arbeid, tjenester, manglende påloggingsdata, varsler og utdatamodus uten å starte tjenester.",
    recover: "Fullfør eller angre en avbrutt endring av innstillingene.",
    ingressPolicy:
      "Angi hvordan HTTPS skal oppdateres automatisk. Kommandoen endrer ikke Nginx.",
    ingressManaged:
      "Installasjonsprogrammet styrer HTTPS. Automatiske oppdateringer er på.",
    ingressDisabled: "Automatiske HTTPS-oppdateringer er av.",
    ingressConfirm:
      "Bekreft én gang med adopt at installasjonsprogrammet kan styre HTTPS.",
    ingressUnmanaged:
      "HTTPS oppfyller ikke kravene, eller det er uklart hvem som styrer det.",
    backupPolicy:
      "Se gjennom og bekreft første regel for sletting av sikkerhetskopier.",
    prepareOwner:
      "Klargjør en eksisterende eier for en ny påloggingsmetode. Uten {approval} vises bare en forhåndsvisning.",
    setOption: "Endre én innstilling. Gjenta for flere.",
    resetOption:
      "Gjenopprett én standardverdi. Gjenta for flere innstillinger.",
    patch: "Les endringer fra et JSON-objekt.",
    secretInput: "Oppgi alle hemmeligheter i ett privat JSON-dokument.",
    approvalKey:
      "Angi {file} ved første oppsett eller ta med {field} i det private JSON-dokumentet.",
    nonRoot: "Angi en eksisterende konto som ikke er root med {option}.",
    initial: "Bruk {option} bare ved første oppsett.",
    privateLogin: "Les eierens påloggingsdata fra en privat fil.",
    tls: "Angi HTTPS-sertifikat og nøkkel ved første oppsett eller endret ekstern tilgang.",
    serverFormat:
      "Standardformatet json gir ett JSON-objekt. Velg text for tabeller.",
    approval:
      "Angi godkjennings-ID fra forhåndsvisningen med {option} for å bruke endringen.",
    reason: "Oppgi {option} på én linje med 1–500 tegn.",
    reasonScope: "Bruk {option} bare ved endringer i existing eller ingress.",
    secretOnly: "Bruk {option} for å bytte bare OIDC-klienthemmeligheten.",
    moreHelp: "Legg til {option} i kommandoen for å se valg og et eksempel.",
    limitBytes: "Angi totalgrensen for sikkerhetskopier i byte.",
    randomKey:
      "Angi 32 tilfeldige byte heksadesimalt med små bokstaver for {field}.",
    unknownSetting:
      "Ukjent innstilling. Sjekk navnet med {list} eller {schema}.",
    invalidType: "Verdien for {name} har feil type. Sjekk typen med {command}.",
    scope:
      "Sjekk {option}. Bruk existing etter installasjon og initial ved første oppsett.",
    secretSize: "Begrens det private JSON-dokumentet til 600 KiB.",
    secretFields:
      "Fjern felter som ikke støttes fra det private JSON-dokumentet.",
    setupFirst: "Fullfør først det første oppsettet med {command}.",
    resumeSetup:
      "Oppsettet ble avbrutt. Kjør {command} igjen med opprinnelige inndata.",
    recovery:
      "Oppsettet ble avbrutt. Sjekk status med {status} før du kjører {recover}.",
    image:
      "Bruk {setting} eller SHA256-ID for et klargjort lokalt bilde ved første oppsett.",
    inventory:
      "Versjonen kan ikke vise gjeldende innstillinger. Oppdater serveren først.",
    outputModes: "Velg en av disse modusene for {setting}: {modes}.",
    autoStorage:
      "Automatisk modus prøver først et administrert ext4-volum, deretter prosjektkvoter på ext4 eller XFS.",
    storage:
      "Velg {modes} eksplisitt. Delte grenser kan gi bare delvis beskyttelse eller overvåking.",
    changeMode:
      "Se gjennom modusen med {preview} og bruk den med {apply}. Sjekk faktisk modus og beskyttelse med {status}.",
    install: "Installer de nødvendige pakkene ({packages}).",
    rootCommands:
      "Som root stopper du arbeidsprosessen med {stop}, starter lagringen på nytt med {restart} og gjenoppretter prosessen med {start}.",
    scopeDefault:
      "Standard er existing på installerte verter og initial på nye.",
    login: "Oppgi brukernavnet for passordinnlogging.",
    lan: "Angi LAN-invitasjonen ved første oppsett eller endret ekstern tilgang.",
    candidate: "Installer denne utgivelseskandidaten ved første oppsett.",
    backupDays: "Angi hvor mange dager sikkerhetskopier beholdes.",
    backupCount: "Angi maksimalt antall sikkerhetskopier som skal beholdes.",
    ownerId: "Oppgi ID for en aktiv eier og data for valgt pålogging.",
    method: "Velg påloggingsmetoden som skal klargjøres.",
    pipeSecrets:
      "Send det private JSON-dokumentet gjennom et rør til {option}.",
    resumeRelease: "Fortsett med opprinnelig versjon og distribusjonskonto.",
    resumeImage: "Fortsett med det opprinnelige kjøremiljøbildet.",
    migration:
      "Behold installasjonstypen. Bytte mellom Cloudflare og Standalone støttes ikke.",
    retentionSet:
      "Oppbevaring er allerede konfigurert. Endre i administrasjonspanelet eller med {command}.",
    runtime:
      "Det første TeX-miljøet klargjøres og kontrolleres. Det kan ta noen minutter.",
    space: "Frigjør minst 5 GiB på {path} og prøv igjen.",
    untrusted: "Stien {path} er ikke klarert. Sjekk eier og tillatelser.",
    state:
      "Det finnes data fra en tidligere eller ufullstendig installasjon. Sjekk gjenoppretting med {command}.",
    staged: "Fortsett med den klargjorte versjonen {version}.",
    rc: "Den installerte utgivelseskandidaten krever {option}.",
    package: "Installer riktig pakke {package} før du fortsetter.",
    platform: "Serveroppsettet krever {requirements}.",
    sudo: "Kjør den systeminstallerte kommandoen {command} med sudo på Debian eller Ubuntu.",
    releaseFailed:
      "Kunne ikke laste ned versjonen. Sjekk HTTPS-tilkoblingen og prøv igjen.",
    mismatch:
      "Kunne ikke bekrefte installert versjon av {component}. Sjekk installasjonen før du prøver igjen.",
    wizard: "Åpne oppsettsveiviseren i modus {scope}.",
    interface: "Velg 1 for terminalen eller 2 for nettleseren.",
    confirmSetup: "Skriv {word} for å bruke endringene.",
    interfaceHelp:
      "Bruk {web} for nettleseren eller {cui} for terminalen. Forhåndsvis uten endringer med {plan}.",
    agentConnect:
      "Sjekk tjenesten med {status} eller registrer den med {connect}. Legg til {rotate} for å bytte nøkkel.",
    agentStop:
      "Stopp og deaktiver tjenesten med {stop} eller bruk {retire} for å tilbakekalle nøkkelen først. Hopp over oppsettet med {skip}.",
    skipped: "Tilkoblingen ble hoppet over. Du kan aktivere den senere.",
    delivery:
      "Angi varslingsinnstillinger med {stdin}. Test med {test} eller slå av levering med {disable}.",
    leak: "Hvis signeringsnøkkelen er lekket, må en eier straks tilbakekalle den i systemadministrasjonen. Åpne billetter blir ugyldige.",
    ingress:
      "Bruk {option} for å endre HTTPS og nettverkstilgang i en eksisterende Standalone-installasjon.",
    ack: "Vis gjenopprettingspunkter med {status}. Kjør {command} først etter å ha sjekket versjon, innlogging og gjengivelse.",
    ackEffect:
      "Bekreftelsen tillater automatisk sletting og flere oppdateringer.",
    restore: "Kjør {command} etter en avbrutt gjenoppretting.",
    relay:
      "Sjekk HTTPS-reléet med {status}, aktiver med {enable} eller deaktiver med {disable}.",
    account: "Velg en eksisterende distribusjonskonto som ikke er root.",
    prepare:
      "Oppsettet klargjør den signerte versjonen {version}, systempakker, Node.js-stier, tjenestekontoer og Docker uten root.",
    advisory:
      "TeX-bildet som kjører er berørt. Les sikkerhetsvarslene for {ids}.",
    operation: "Operasjons-ID-en er {id}.",
    operationState: "Operasjon {id} har status {status}.",
    receipt:
      "Serveren kan ha utstedt en nøkkel uten bekreftet mottak. Sjekk før du utsteder en ny.",
    matchCreated:
      "Sammenlign nøkkelnavn, tjenestekonto og opprettelsestid i revisjonsloggen.",
    matchRotated:
      "Finn den gamle nøkkel-ID-en i revisjonsfeltet {field}. Mål-ID-en viser den nye nøkkelen.",
    addMissing: "Det mangler filer. Legg dem til med {option}.",
    backupFirst: "Opprett den første sikkerhetskopien.",
    backupConfirm:
      "Oppgi tokenet fra forhåndsvisningen med {option} for å bekrefte lagringsreglene.",
    previewInvalid:
      "Serveren ga en ugyldig forhåndsvisning av lagringstiden. Kontroller serveradressen og kjør {command} på nytt.",
    pressure:
      "Angi en prosentverdi over 0 og opptil 100 eller off for {fields}. Nye jobber venter så lenge full avg10 når eller overstiger grensen.",
    shortageMinutes:
      "Sett {field} til 5–1440 minutter eller 0 for å slå av grensen. Nye jobber avvises hvis ressursmangel hindrer alle jobber i å starte så lenge.",
  }),
  da: () => ({
    pickKeys: "Brug {keys} og Enter eller indtast et nummer",
    pickDownload: "Vælg et dokument at hente",
    pickTarget: "Vælg et element",
    deleteTarget: "Slet {target}? Dette kan ikke fortrydes.",
    cannotUndo: "Dette kan ikke fortrydes.",
    signInSource: "Logintjeneste",
    signInSourceId: "ID hos tjenesten",
    email: "Mail",
    publicAddress: "Offentlig adresse",
    plannedAction: "Handling",
    empty: "Ingen",
    manual: "Indtast ID",
    next: "Vis flere",
    keyInUse: "I brug. Kan ikke fjernes.",
    planHelp:
      "Udelad {option} i terminalen, gennemgå planen, og skriv y for at anvende den.",
    retentionQuestion: "Anvend disse opbevaringsindstillinger?",
    approvalHelp:
      "Udelad --approval i terminalen for at gennemgå ændringerne og skriv y for at anvende dem.",
    archiveHelp:
      "Udelad --approval i terminalen og skriv arkivets nøjagtige navn for at gendanne.",
    pickHelp:
      "Udelad ID i terminalen og vælg med piletasterne og Enter. Esc afbryder.",
    deniedList: "Ingen adgang til listen. Indtast ID.",
    untitled: "Uden titel",
    hostnameUnproven:
      "Værtsnavnet kan ikke ændres eller gendannes. Den aktuelle kombination af loginmetoder er endnu ikke bekræftet.",
    hostnameInput:
      "Angiv den nye HTTPS-oprindelse med en eventuel anden port. Indtastningen skjules.",
    hostnamePlan:
      "Skift fra {current} til {target}. Kontrollér DNS, certifikat og eventuelle OIDC-returadresser for begge navne.",
    hostnamePrevious: "Gemt oprindelse {origin} erstattes eller fjernes.",
    hostnameOwner:
      "Åbn {origin} fra det tilsigtede netværk før {time}. Log ind som samme ejer med hver metode i separate private sessioner. Åbn derefter GET-adressen.",
    hostnameType: "Skriv {word} for at godkende",
    returnSafety:
      "Brug en privat root-terminal uden optagelse. For OIDC skal du først slå logning af indhold, forespørgsler, headere og svar fra på kantserverne.",
    returnChoice:
      "Skriv {policy} for den tidligere loginpolitik eller {retained} for den bekræftede tidligere OIDC-hemmelighed. Indtastningen er skjult. Ctrl+C annullerer før godkendelse.",
    returnOwner:
      "Indtast ID for en aktiv ejer, der er registreret hos den ønskede OIDC-udbyder.",
    returnPairing:
      "Åbn /login/recovery/ på det betroede offentlige websted i et privat vindue. Kontrollér HTTPS-vært og port, før du indtaster engangskoden. Kontrollér udbyderens adresse, før du logger ind.",
    returnApprove:
      "Efter {choice} sker login med {mode}. For at godkende skal du skrive nøjagtigt {word}",
    returnCancelled:
      "Annulleret eller tidsfristen er udløbet. Start en ny gennemgang for at prøve igen.",
    returnDone:
      "Gendannelsen er fuldført. Test et nyt login som ejer i et privat vindue.",
    oidcHelp:
      "Kontrollér OIDC med status. Brug confirm i terminalen til at bekræfte et nyt login fra ejeren eller discard til at slette den tidligere lokale kopi.",
    oidcSignIn:
      "Log ind nu med OIDC som {owner} i et privat vindue, og tryk på Enter inden for fem minutter.",
    oidcApprove: "Bekræft den nuværende OIDC-hemmelighed med dette login?",
    oidcDiscard: "Slet kun den tidligere lokale kopi?",
    oidcLeak:
      "Tilbagekald straks en lækket hemmelighed hos udbyderen. Slet den gemte lokale kopi.",
    oidcConfirmed: "Nuværende OIDC-hemmelighed bekræftet.",
    oidcUnconfirmed: "Nuværende OIDC-hemmelighed er ikke bekræftet.",
    oidcRetained: "Tidligere hemmelighed gemt siden {since}.",
    oidcEmpty: "Ingen tidligere hemmelighed gemt.",
    listOneOffSources:
      "Vis kilder til enkeltstående konverteringer med de nyeste først.",
    sourceFileName: "Søg efter filnavn eller sti.",
    sourceProject: "Søg efter projektnavn eller ID.",
    sourceDate: "Filtrer efter oprettelsesdato i UTC.",
    jobDownload: "Hent resultaterne af et job.",
    showOutputRetention: "Vis, hvor længe projektets resultater gemmes.",
    outputHours: "Angiv opbevaringstiden i timer.",
    immediateCleanup:
      "Med latest slettes det forrige resultat, når et senere job lykkes.",
    jobBundle: "Gem originalen og resultaterne i én ZIP-fil.",
    planRetention:
      "Se, hvordan kortere opbevaringstid påvirker eksisterende resultater eller kilder.",
    applyRetention: "Forkort kun de gennemgåede frister.",
    reviewedPlanHash:
      "Brug planHash fra forhåndsvisningen til at anvende de gennemgåede ændringer.",
    usage: "Brug",
    commands: "Kommandoer",
    options: "Indstillinger",
    global: "Globale indstillinger",
    arguments: "Argumenter",
    example: "Eksempel",
    help: "Vis hjælp",
    version: "Vis version",
    required: "påkrævet",
    default: "standard",
    choices: "valg",
    confirm: "Bekræft",
    beforeRetry: "Kontrollér status før næste forsøg.",
    secret: "Hemmelighed",
    logout: "Nøglen gælder stadig på serveren. Tilbagekald den med {command}.",
    stdin: "Omdiriger standardinput, og luk strømmen.",
    target: "Vælg en ny filsti.",
    network: "Forbindelsen mislykkedes eller blev afbrudt.",
    rate: "For mange forespørgsler. Prøv igen senere.",
    reuse: "Brug samme nøgle til samme forespørgsel.",
    retention:
      "Angiv alle tre grænser for forhåndsvisning. Udelad dem for at se den aktuelle regel.",
    setLimits:
      "Angiv tre grænser før {command}. Bekræft om nødvendigt med {token}.",
    ownerLimit: "Kun ejeren kan lempe en grænse.",
    samePreview: "Angiv præcis samme valg som i forhåndsvisningen.",
    permission:
      "Brug sudo på serveren. Hemmeligheder kræver almindelige private filer ejet af root eller kalderen.",
    zero: "0 beholder kun beskyttede sikkerhedskopier.",
    terminal: "Interaktiv terminal kræves. Kontrollér med {option}.",
    get: "Brug navn med punktummer eller miljøvariabel.",
    review:
      "Se ændringer, berørte tjenester, advarsler og godkendelses-ID uden at anvende ændringer.",
    optional: "valgfrit",
    exit: "Afslut",
    back: "Tilbage",
    invalidList: "Uafsluttet citat eller omvendt skråstreg til sidst.",
    hyphen: "Værdier må ikke starte med bindestreg.",
    url: "Brug en URL uden brugernavn eller adgangskode.",
    https: "Brug HTTPS. HTTP er kun tilladt på loopback.",
    path: "Brug en separat outputmappe med fast sti.",
    missing: "Angiv det påkrævede argument {option}.",
    checkHelp: "Ugyldige argumenter. Tjek syntaksen med {command}.",
    one: "Angiv præcis én af disse muligheder: {options}.",
    atLeast: "Angiv mindst én af disse muligheder: {options}.",
    requires: "Brug kun {option} sammen med {required}.",
    choicesFor: "Vælg en af disse værdier for {option}: {values}.",
    fieldUpdate: "Ret mindst ét felt. Kombinér ikke {set} og {clear}.",
    usersCreate:
      "Angiv {login} og {password} til login med adgangskode. Angiv {subject} til eksternt login.",
    issueKey:
      "Udelad {expires} for en nøgle uden udløbsdato. Nøglen vises kun én gang i standardoutputtet.",
    png: "PNG bruger normalt 150 DPI. Skift størrelse med én af mulighederne {options}.",
    pngSize:
      "Angiv højst én størrelsesindstilling for PNG ({options}) med et positivt heltal i intervallet.",
    pngTarget: "Angiv {option} for at vælge PNG-størrelse.",
    engine: "Standardmotoren er LuaLaTeX.",
    keyUnreadable:
      "Den gemte administratornøgle kunne ikke læses. Gem den igen med {command}.",
    keyPowerShell:
      "Windows PowerShell kunne ikke gemme eller læse administratornøglen. Tjek, at {program} fungerer på denne computer, eller angiv nøglen i {variable}.",
    noCredential: "Administratornøglen mangler. Gem en med {command}.",
    origin:
      "Administrations-API’ets oprindelse er ikke betroet. Tjek adressen og de tilladte oprindelser i {variable}.",
    logoutFailed:
      "Den gemte administratornøgle kunne ikke fjernes. Tjek filrettighederne, og kør {command} igen.",
    operationFailed: "Handlingen mislykkedes. Tjek status med {command}.",
    unconfirmed: "Resultatet er ukendt. Kør {command}, før du prøver igen.",
    invalidId: "Angiv en gyldig værdi for {field}.",
    artifact: "Brug den relative filsti, som {command} viser.",
    emptyDownload:
      "Den hentede fil var tom. Tjek, om filen stadig er tilgængelig.",
    apiDenied:
      "Adgang nægtet. Tjek administratornøglen, rollen, rettighederne og indstillingerne for Cloudflare Access.",
    apiInvalid:
      "Serveren returnerede en ugyldig værdi for {field}. Tjek serveradressen og handlingens status.",
    run: "Kør {command}.",
    retryStatus: "Tjek fejlkoden og den aktuelle status, før du prøver igen.",
    checkJob: "Tjek jobbet med {command}. Sidst kendte status var {status}.",
    replay:
      "Afsendelsen kunne ikke bekræftes. Gentag {command} med samme input og valgmuligheder inden for 24 timer efter afsendelsen.",
    retryLookup:
      "Hvis status ikke er tilgængelig, så gentag {command} med samme valg inden for 24 timer efter afsendelse.",
    draftRetry:
      "Resultatet er ukendt. Gentag samme kladdekommando med {option} {key} inden for 24 timer.",
    accepted: "Jobbet {id} er modtaget. Tjek status, før du sender igen.",
    interrupted:
      "Den lokale handling blev afbrudt. Tjek jobbets status, før du sender igen.",
    auditKey:
      "Tjek de seneste poster med {command} og en aktiv administratornøgle.",
    replaceKey:
      "Tjek den nye nøgle med {verify}, tilbagekald den med {revoke}, og udsted en ny med {create}.",
    rejected:
      "Administrations-API’et afviste anmodningen. Tjek fejlkode og status, før du prøver igen.",
    env: "Nøglen i {variable} bruges stadig.",
    timeout: "Tidsfristen er udløbet.",
    jobRunning:
      "Jobbet på serveren blev ikke annulleret. Tjek med {status} eller annuller med {cancel}.",
    manage: "Administrer installationen med {manager}.",
    missingFile: "Tilføj den manglende fil {path} til projektet.",
    fileLimit: "Reducér størrelsen på {path} til højst {limit}.",
    projectLimit:
      "Reducér projektfilernes samlede størrelse til højst {limit} byte.",
    regular: "Brug en almindelig fil på {path} i stedet for et symbolsk link.",
    texRequired: "Tilføj mindst én .tex-fil til projektet.",
    input: "Angiv en projektmappe eller en ZIP-fil, som ikke er tom.",
    pdfPath: "Vælg en outputfil med endelsen .pdf.",
    badPdf: "Der blev ikke modtaget en gyldig PDF. Tjek renderingsloggen.",
    previewRange: "Vælg en side i PDF-filen til {option}.",
    verify: "Størrelsen eller SHA256-summen stemmer ikke. Hent filen igen.",
    unsafePaths:
      "Serveren returnerede usikre eller gentagne stier. Tjek outputfilerne.",
    downloadLimit:
      "Tjek fillisten. Grænsen pr. download er 1 GiB og 10.000 poster.",
    previewCount: "Anmod om højst 100 forhåndsvisningssider.",
    noPreview:
      "Forhåndsvisningen er ikke tilgængelig. Tjek de oprettede sider og størrelser.",
    noSvg: "Forbindelsen kan ikke gendanne SVG alene. Kør hele jobbet igen.",
    pngPages: "Angiv {pages} og udelad {pdf} for at vælge PNG-størrelse.",
    markFinal: "Behold jobbets resultater for denne version uden tidsgrænse.",
    unmarkFinal:
      "Gendan den oprindelige udløbsdato, som allerede kan være passeret.",
    selection: "Brug den valgrevision, som {command} returnerer.",
    confirmUrl: "Bekræft destinationsadressen, før du kopierer nøglen.",
    licenseName: "Angiv licensens navn.",
    licenseFile: "Angiv en licensfil i UTF-8 på højst 64 KiB.",
    cursor: "Brug {field} fra den forrige side.",
    connect: "Åbn en terminal eller se forbindelsesvalg med {command}.",
    localMcp: "Kør {command} for at starte MCP lokalt via stdio.",
    retrySvg: "Generér kun SVG igen.",
    trustUrl:
      "Destinationen er ikke betroet. Tjek adressen, før du sender loginoplysninger.",
    noReply:
      "Serveren bekræftede ikke jobbet. Tjek status, før du sender igen.",
    json: "Skriv JSON-resultater til stdout og JSONL-diagnostik til stderr.",
    format: "Vælg text for tabeller eller json for samme output som {option}.",
    clearEmail: "Fjern den aktuelle mailadresse.",
    entrypoint: "Angiv den relative sti til TeX-hovedfilen, f.eks. {file}.",
    saveAdmin: "Gem administratornøglen fra standardinput.",
    removeAdmin: "Fjern administratornøglen fra enheden.",
    disableAccount: "Deaktivér kontoen.",
    enableAccount: "Aktivér kontoen igen.",
    listUsers: "Vis eller søg efter brugere.",
    scopedKey: "Opret en API-nøgle med de angivne rettigheder.",
    jobs: "Vis og filtrér job.",
    jobDetails: "Vis jobbet og de tilgængelige filer.",
    inputDownload: "Hent input som ZIP, eller vælg én fil med --file.",
    includeInput: "Medtag ZIP-filen med input i resultaterne.",
    inputGrant:
      "Du skal have særskilt tilladelse til at hente input. Angiv årsagen med --reason.",
    download: "Hent én outputfil eller hele arkivet.",
    maintenance: "Tjek, om vedligeholdelsestilstand er aktiv.",
    worker: "Vis status for arbejdsprocessen og renderingen.",
    auditList: "Vis og filtrér revisionsposter pr. side.",
    settings: "Vis aktuelle indstillinger, kilder og begrænsninger.",
    texClear: "Ryd landeindstillingen for TeX.",
    texPolicy:
      "Angiv opdateringsinterval og politik for sikkerhedsopdateringer.",
    texHistory: "Vis årsager og resultater for de seneste 50 TeX-handlinger.",
    packages: "Vis eller søg efter installerede TeX-pakker.",
    fonts: "Vis eller søg efter tilgængelige skrifttyper.",
    language: "Angiv et eller flere samlings-id’er fra {command}.",
    token: "Brug tokenet fra forhåndsvisningen af {command}.",
    providerEmail: "Angiv mailadressen fra identitetsudbyderen.",
    positive: "Angiv et positivt heltal for {option}.",
    outputStatus:
      "Med {option} viser {field} valgt og faktisk tilstand, gældende grænser og seneste kontrol.",
    admission:
      "{field} viser seneste startvilkår, målinger, grænser og ventetid. {fresh} er false, når arbejdsprocessen er stoppet eller renderer.",
    shortage:
      "{field} viser, om den automatiske grænse for nye job er indstillet og aktiv.",
    health:
      "{field} viser tjenester, Docker, jobmodtagelse og start på rendering hver for sig. Se {metrics} for tilgængelige målinger.",
    waiting:
      "{field} viser ventende opgaver, årsager og hvornår den længste ventetid slutter.",
    states:
      "{idle} er et normalt stop. {waiting} varer, til ressourcerne er tilbage, og {unknown} betyder, at aktuelle data mangler.",
    autoUpdate:
      "Brug {on} med {latest} til daglige opdateringer eller {off} til manuelle.",
    date: "Angiv {option} i ISO 8601-format.",
    userId: "Angiv bruger-id.",
    apiKeyId: "Angiv id for renderingens API-nøgle.",
    dpi: "Angiv opløsningen for {artifact} i DPI.",
    width: "Angiv bredden for {artifact} i pixels.",
    height: "Angiv højden for {artifact} i pixels.",
    longEdge: "Angiv den lange side for {artifact} i pixels.",
    texRefresh:
      "Tjek signerede sikkerhedsmeddelelser og planlagte TeX-opdateringer.",
    schema: "Vis type, interval, standardværdi og omfang for hver indstilling.",
    applySettings: "Anvend de gennemgåede indstillinger.",
    serverStatus:
      "Tjek ventende arbejde, tjenester, manglende loginoplysninger, advarsler og outputtilstand uden at starte tjenester.",
    recover: "Fuldfør eller fortryd en afbrudt ændring af indstillingerne.",
    ingressPolicy:
      "Vælg, hvordan HTTPS skal opdateres automatisk. Kommandoen ændrer ikke Nginx.",
    ingressManaged:
      "Installationsprogrammet styrer HTTPS. Automatiske opdateringer er slået til.",
    ingressDisabled: "Automatiske HTTPS-opdateringer er slået fra.",
    ingressConfirm:
      "Bekræft én gang med adopt, at installationsprogrammet må styre HTTPS.",
    ingressUnmanaged:
      "HTTPS opfylder ikke kravene, eller det er uklart, hvem der styrer det.",
    backupPolicy:
      "Gennemgå og bekræft den første regel for sletning af sikkerhedskopier.",
    prepareOwner:
      "Forbered en eksisterende ejer på en ny loginmetode. Uden {approval} vises kun en forhåndsvisning.",
    setOption: "Ret én indstilling. Gentag for flere.",
    resetOption: "Gendan én standardværdi. Gentag for flere indstillinger.",
    patch: "Læs ændringer fra et JSON-objekt.",
    secretInput: "Angiv alle hemmeligheder i ét privat JSON-dokument.",
    approvalKey:
      "Angiv {file} ved første opsætning, eller medtag {field} i det private JSON-dokument.",
    nonRoot: "Angiv med {option} en eksisterende konto, der ikke er root.",
    initial: "Brug kun {option} ved første opsætning.",
    privateLogin: "Læs ejerens loginoplysninger fra en privat fil.",
    tls: "Angiv HTTPS-certifikat og nøgle ved første opsætning eller ændret ekstern adgang.",
    serverFormat:
      "Standardformatet json giver ét JSON-objekt. Vælg text for tabeller.",
    approval:
      "Angiv godkendelses-id fra forhåndsvisningen med {option} for at anvende ændringen.",
    reason: "Angiv {option} på én linje med 1–500 tegn.",
    reasonScope: "Brug kun {option} til ændringer i existing eller ingress.",
    secretOnly: "Brug {option} til kun at udskifte OIDC-klientens hemmelighed.",
    moreHelp:
      "Tilføj {option} til kommandoen for at se muligheder og et eksempel.",
    limitBytes: "Angiv den samlede grænse for sikkerhedskopier i byte.",
    randomKey:
      "Angiv 32 tilfældige byte hexadecimalt med små bogstaver for {field}.",
    unknownSetting:
      "Ukendt indstilling. Tjek navnet med {list} eller {schema}.",
    invalidType:
      "Værdien for {name} har forkert type. Tjek typen med {command}.",
    scope:
      "Tjek {option}. Brug existing efter installation og initial ved første opsætning.",
    secretSize: "Begræns det private JSON-dokument til 600 KiB.",
    secretFields:
      "Fjern ikke-understøttede felter fra det private JSON-dokument.",
    setupFirst: "Afslut først den indledende opsætning med {command}.",
    resumeSetup:
      "Opsætningen blev afbrudt. Kør {command} igen med de oprindelige oplysninger.",
    recovery:
      "Opsætningen blev afbrudt. Tjek status med {status}, før du kører {recover}.",
    image:
      "Brug {setting} eller SHA256-id for et klargjort lokalt image ved første opsætning.",
    inventory:
      "Versionen kan ikke vise gældende indstillinger. Opdatér serveren først.",
    outputModes: "Vælg en af disse tilstande for {setting}: {modes}.",
    autoStorage:
      "Automatisk tilstand prøver først en administreret ext4-diskenhed, dernæst projektkvoter på ext4 eller XFS.",
    storage:
      "Vælg {modes} udtrykkeligt. Delte grænser kan give delvis beskyttelse eller kun overvågning.",
    changeMode:
      "Gennemgå tilstanden med {preview} og anvend den med {apply}. Tjek faktisk tilstand og beskyttelse med {status}.",
    install: "Installér de nødvendige pakker ({packages}).",
    rootCommands:
      "Som root stopper du arbejdsprocessen med {stop}, genstarter lageret med {restart} og gendanner processen med {start}.",
    scopeDefault:
      "Standardværdien er existing på installerede værter og initial på nye.",
    login: "Angiv brugernavn til login med adgangskode.",
    lan: "Angiv LAN-invitationen ved første opsætning eller ændret ekstern adgang.",
    candidate: "Installér denne udgivelseskandidat ved første opsætning.",
    backupDays: "Angiv, hvor mange dage sikkerhedskopier gemmes.",
    backupCount: "Angiv det maksimale antal sikkerhedskopier, der skal gemmes.",
    ownerId:
      "Angiv en aktiv ejers id og oplysninger til den valgte loginmetode.",
    method: "Vælg loginmetoden, der skal klargøres.",
    pipeSecrets: "Send det private JSON-dokument via en pipe til {option}.",
    resumeRelease: "Fortsæt med den oprindelige version og installationskonto.",
    resumeImage: "Fortsæt med det oprindelige kørselsimage.",
    migration:
      "Behold installationstypen. Skift mellem Cloudflare og Standalone understøttes ikke.",
    retentionSet:
      "Opbevaring er allerede indstillet. Ret den i administrationspanelet eller med {command}.",
    runtime:
      "Det første TeX-miljø forberedes og kontrolleres. Det kan tage nogle minutter.",
    space: "Frigør mindst 5 GiB på {path} og prøv igen.",
    untrusted: "Stien {path} er ikke betroet. Tjek ejer og rettigheder.",
    state:
      "Der er data fra en tidligere eller ufuldstændig installation. Tjek gendannelsesstatus med {command}.",
    staged: "Fortsæt med den klargjorte version {version}.",
    rc: "Den installerede udgivelseskandidat kræver {option}.",
    package: "Installér den tilsvarende pakke {package}, før du fortsætter.",
    platform: "Serveropsætningen kræver {requirements}.",
    sudo: "Kør den systeminstallerede kommando {command} med sudo på Debian eller Ubuntu.",
    releaseFailed:
      "Versionen kunne ikke hentes. Tjek HTTPS-forbindelsen, og prøv igen.",
    mismatch:
      "Den installerede version af {component} kunne ikke bekræftes. Tjek installationen, før du prøver igen.",
    wizard: "Åbn opsætningsguiden i tilstanden {scope}.",
    interface: "Vælg 1 for terminalen eller 2 for browseren.",
    confirmSetup: "Skriv {word} for at anvende ændringerne.",
    interfaceHelp:
      "Brug {web} til browseren eller {cui} til terminalen. Se en forhåndsvisning uden ændringer med {plan}.",
    agentConnect:
      "Tjek tjenesten med {status} eller registrér den med {connect}. Tilføj {rotate} for at skifte nøglen.",
    agentStop:
      "Stop og deaktivér tjenesten med {stop} eller brug {retire} til først at tilbagekalde nøglen. Spring opsætningen over med {skip}.",
    skipped: "Forbindelsen blev sprunget over. Du kan aktivere den senere.",
    delivery:
      "Angiv notifikationsindstillinger med {stdin}. Test med {test} eller slå levering fra med {disable}.",
    leak: "Hvis signeringsnøglen er lækket, skal en ejer straks tilbagekalde den i systemadministrationen. Aktive billetter bliver ugyldige.",
    ingress:
      "Brug {option} til at ændre HTTPS og netværksadgang i en eksisterende Standalone-installation.",
    ack: "Vis gendannelsespunkter med {status}. Kør først {command} efter kontrol af version, login og rendering.",
    ackEffect:
      "Bekræftelsen tillader automatisk sletning og flere opdateringer.",
    restore: "Kør {command} efter en afbrudt gendannelse.",
    relay:
      "Tjek HTTPS-relæet med {status}, aktivér med {enable} eller deaktivér med {disable}.",
    account: "Vælg en eksisterende installationskonto, der ikke er root.",
    prepare:
      "Opsætningen forbereder den signerede version {version}, systempakker, Node.js-stier, tjenestekonti og Docker uden root.",
    advisory:
      "Det aktive TeX-image er berørt. Læs sikkerhedsmeddelelserne for {ids}.",
    operation: "Handlingens id er {id}.",
    operationState: "Handlingen {id} har status {status}.",
    receipt:
      "Serveren kan have udstedt en nøgle uden bekræftet modtagelse. Tjek, før du udsteder en ny.",
    matchCreated:
      "Sammenlign nøglenavn, tjenestekonto og oprettelsestid i revisionsloggen.",
    matchRotated:
      "Find det oprindelige nøgle-id i revisionsfeltet {field}. Postens mål-id angiver den nye nøgle.",
    addMissing: "Der mangler filer. Tilføj dem med {option}.",
    backupFirst: "Opret den første sikkerhedskopi.",
    backupConfirm:
      "Angiv tokenet fra forhåndsvisningen med {option} for at bekræfte opbevaringsreglerne.",
    previewInvalid:
      "Serveren returnerede en ugyldig forhåndsvisning af opbevaringstiden. Kontrollér serveradressen, og kør {command} igen.",
    pressure:
      "Angiv en procentdel over 0 og højst 100 eller off for {fields}. Nye job venter, så længe full avg10 når eller overstiger grænsen.",
    shortageMinutes:
      "Sæt {field} til 5–1440 minutter eller 0 for at slå grænsen fra. Nye job afvises, hvis ressourcemangel i hele perioden forhindrer alle job i at starte.",
  }),
  fi: () => ({
    pickKeys: "Valitse näppäimillä {keys} ja Enter tai anna numero",
    pickDownload: "Valitse ladattava asiakirja",
    pickTarget: "Valitse kohde",
    deleteTarget: "Poistetaanko {target}? Tätä ei voi kumota.",
    cannotUndo: "Tätä ei voi kumota.",
    signInSource: "Kirjautumispalvelu",
    signInSourceId: "Tunnus palvelussa",
    email: "Sähköposti",
    publicAddress: "Julkinen osoite",
    plannedAction: "Toiminto",
    empty: "Ei mitään",
    manual: "Syötä ID",
    next: "Näytä lisää",
    keyInUse: "Käytössä. Ei voi poistaa.",
    planHelp:
      "Jätä {option} pois päätteessä, tarkista suunnitelma ja ota se käyttöön kirjoittamalla y.",
    retentionQuestion: "Otetaanko nämä säilytysasetukset käyttöön?",
    approvalHelp:
      "Jätä --approval pois päätteessä, tarkista muutokset ja hyväksy kirjoittamalla y.",
    archiveHelp:
      "Jätä --approval pois päätteessä ja palauta kirjoittamalla arkiston tarkka nimi.",
    pickHelp:
      "Jätä ID pois päätteessä ja valitse näppäimillä ylös, alas ja Enter. Esc peruuttaa.",
    deniedList: "Ei oikeutta luetteloon. Anna ID.",
    untitled: "Nimetön",
    hostnameUnproven:
      "Isäntänimeä ei voi vaihtaa tai palauttaa. Nykyistä kirjautumistapojen yhdistelmää ei ole vielä tarkistettu.",
    hostnameInput:
      "Anna uusi HTTPS-osoite ja mahdollinen poikkeava portti. Syöte piilotetaan.",
    hostnamePlan:
      "Vaihto osoitteesta {current} osoitteeseen {target}. Tarkista molempien nimien DNS, varmenne ja mahdolliset OIDC-paluuosoitteet.",
    hostnamePrevious: "Tallennettu osoite {origin} korvataan tai poistetaan.",
    hostnameOwner:
      "Avaa {origin} aiotusta verkosta ennen aikaa {time}. Kirjaudu samana omistajana kaikilla tavoilla erillisissä yksityisissä istunnoissa. Avaa sitten GET-osoite.",
    hostnameType: "Hyväksy kirjoittamalla {word}",
    returnSafety:
      "Käytä yksityistä root-päätettä, jonka istuntoa ei tallenneta. Poista OIDC:tä varten ensin sisältöjen, kyselyjen, otsakkeiden ja vastausten lokitus reunapalvelimilla.",
    returnChoice:
      "Palauta aiempi kirjautumiskäytäntö kirjoittamalla {policy} tai aiempi vahvistettu OIDC-salaisuus kirjoittamalla {retained}. Syöte on piilotettu. Ctrl+C peruuttaa ennen hyväksyntää.",
    returnOwner:
      "Anna kohteena olevalle OIDC-palveluntarjoajalle rekisteröidyn aktiivisen omistajan tunnus.",
    returnPairing:
      "Avaa luotetun julkisen sivuston /login/recovery/ yksityisessä ikkunassa. Tarkista HTTPS-palvelimen nimi ja portti ennen kertakäyttökoodin syöttämistä. Tarkista palveluntarjoajan osoite ennen kirjautumista.",
    returnApprove:
      "Valinnan {choice} jälkeen kirjautumistapa on {mode}. Hyväksy kirjoittamalla täsmälleen {word}",
    returnCancelled:
      "Toiminto peruttiin tai aikaraja ylittyi. Aloita uusi tarkistus ja yritä uudelleen.",
    returnDone:
      "Palautus on valmis. Kokeile kirjautua uudelleen omistajana yksityisessä ikkunassa.",
    oidcHelp:
      "Tarkista OIDC-tila komennolla status. Vahvista omistajan uusi kirjautuminen päätteen komennolla confirm tai poista edellinen paikallinen kopio komennolla discard.",
    oidcSignIn:
      "Kirjaudu nyt yksityisessä ikkunassa OIDC:n kautta käyttäjänä {owner} ja paina Enter viiden minuutin kuluessa.",
    oidcApprove:
      "Vahvistetaanko nykyinen OIDC-salaisuus tällä kirjautumisella?",
    oidcDiscard: "Poistetaanko vain edellinen paikallinen kopio?",
    oidcLeak:
      "Jos salaisuus vuotaa, mitätöi se heti palveluntarjoajalla. Poista tallennettu paikallinen kopio.",
    oidcConfirmed: "Nykyinen OIDC-salaisuus on vahvistettu.",
    oidcUnconfirmed: "Nykyistä OIDC-salaisuutta ei ole vahvistettu.",
    oidcRetained:
      "Edellinen salaisuus on tallennettu ajankohdasta {since} alkaen.",
    oidcEmpty: "Edellistä salaisuutta ei ole tallennettu.",
    listOneOffSources: "Näytä kertamuunnosten lähteet uusimmasta alkaen.",
    sourceFileName: "Hae tiedostonimen tai polun perusteella.",
    sourceProject: "Hae projektin nimellä tai tunnuksella.",
    sourceDate: "Suodata UTC-luontipäivän mukaan.",
    jobDownload: "Lataa työn tulokset.",
    showOutputRetention: "Näytä projektin tulosten säilytysaika.",
    outputHours: "Aseta säilytysaika tunteina.",
    immediateCleanup:
      "Kun käytössä on latest, poista edellinen tulos myöhemmän työn onnistuessa.",
    jobBundle: "Tallenna alkuperäinen lähde ja tulokset yhteen ZIP-tiedostoon.",
    planRetention:
      "Tarkista, miten säilytysaikojen lyhentäminen vaikuttaa nykyisiin tuloksiin tai lähteisiin.",
    applyRetention: "Lyhennä vain tarkistettuja säilytysaikoja.",
    reviewedPlanHash:
      "Ota tarkistetut muutokset käyttöön esikatselun planHash-arvolla.",
    usage: "Käyttö",
    commands: "Komennot",
    options: "Valinnat",
    global: "Yleiset valinnat",
    arguments: "Argumentit",
    example: "Esimerkki",
    help: "Näytä ohje",
    version: "Näytä versio",
    required: "pakollinen",
    default: "oletus",
    choices: "vaihtoehdot",
    confirm: "Vahvista",
    beforeRetry: "Tarkista tila ennen uutta yritystä.",
    secret: "Salaisuus",
    logout: "Avain on yhä voimassa palvelimella. Peru se komennolla {command}.",
    stdin: "Ohjaa vakiosyöte uudelleen ja sulje virta.",
    target: "Valitse uusi tiedostopolku.",
    network: "Yhteys epäonnistui tai katkesi.",
    rate: "Liikaa pyyntöjä. Yritä myöhemmin.",
    reuse: "Käytä samaa avainta samalle pyynnölle.",
    retention:
      "Anna kaikki kolme rajaa esikatselua varten. Ilman niitä näet nykyisen käytännön.",
    setLimits:
      "Anna kolme rajaa ennen komentoa {command}. Vahvista tarvittaessa valinnalla {token}.",
    ownerLimit: "Vain omistaja voi lieventää rajaa.",
    samePreview: "Käytä täsmälleen samoja valintoja kuin esikatselussa.",
    permission:
      "Käytä palvelimella komentoa sudo. Salaisuuksien on oltava tavallisissa yksityisissä tiedostoissa, jotka omistaa root tai kutsuja.",
    zero: "0 säilyttää vain suojatut varmuuskopiot.",
    terminal:
      "Tarvitaan vuorovaikutteinen pääte. Tarkista asetukset valinnalla {option}.",
    get: "Käytä pisteillä erotettua nimeä tai ympäristömuuttujaa.",
    review:
      "Tarkista muutokset, palvelut, varoitukset ja hyväksyntätunnus tekemättä muutoksia.",
    optional: "valinnainen",
    exit: "Lopeta",
    back: "Takaisin",
    invalidList: "Sulkematon lainausmerkki tai lopussa kenoviiva.",
    hyphen: "Arvo ei saa alkaa yhdysmerkillä.",
    url: "Anna URL ilman käyttäjätunnusta ja salasanaa.",
    https:
      "Käytä HTTPS-yhteyttä. HTTP sallitaan vain takaisinkytkentäosoitteissa.",
    path: "Käytä erillistä tuloskansiota, jonka polku ei muutu.",
    missing: "Anna pakollinen argumentti {option}.",
    checkHelp:
      "Virheelliset argumentit. Tarkista syntaksi komennolla {command}.",
    one: "Anna täsmälleen yksi seuraavista valinnoista: {options}.",
    atLeast: "Anna vähintään yksi seuraavista valinnoista: {options}.",
    requires: "Käytä valintaa {option} vain valinnan {required} kanssa.",
    choicesFor:
      "Valitse asetukselle {option} jokin seuraavista arvoista: {values}.",
    fieldUpdate:
      "Muuta vähintään yhtä kenttää. Älä käytä valintoja {set} ja {clear} yhdessä.",
    usersCreate:
      "Anna salasanakirjautumista varten {login} ja {password}. Anna ulkoista kirjautumista varten {subject}.",
    issueKey:
      "Jätä {expires} pois, jos avaimen ei pidä vanhentua. Avain näkyy vakiotulosteessa vain kerran.",
    png: "PNG:n oletustarkkuus on 150 DPI. Muuta kokoa yhdellä valinnoista {options}.",
    pngSize:
      "Anna enintään yksi PNG-kokovalinta ({options}) ja sille sallittu positiivinen kokonaisluku.",
    pngTarget: "Määritä PNG-kuvan koko antamalla {option}.",
    engine: "Oletusmoottori on LuaLaTeX.",
    keyUnreadable:
      "Tallennettua ylläpitoavainta ei voitu lukea. Tallenna se uudelleen komennolla {command}.",
    keyPowerShell:
      "Windows PowerShell ei voinut tallentaa tai lukea ylläpitoavainta. Tarkista, että {program} toimii tässä tietokoneessa, tai aseta avain muuttujaan {variable}.",
    noCredential: "Ylläpitoavain puuttuu. Tallenna se komennolla {command}.",
    origin:
      "Hallinta-API:n alkuperään ei luoteta. Tarkista URL-osoite ja muuttujan {variable} sallitut alkuperät.",
    logoutFailed:
      "Tallennettua ylläpitoavainta ei voitu poistaa. Tarkista tiedoston käyttöoikeudet ja suorita {command} uudelleen.",
    operationFailed:
      "Toiminto epäonnistui. Tarkista tila komennolla {command}.",
    unconfirmed:
      "Tulos ei ole tiedossa. Suorita {command} ennen uutta yritystä.",
    invalidId: "Anna kentälle {field} kelvollinen arvo.",
    artifact: "Käytä komennon {command} näyttämää suhteellista tiedostopolkua.",
    emptyDownload: "Lataus oli tyhjä. Tarkista, onko tiedosto yhä saatavilla.",
    apiDenied:
      "Pääsy estettiin. Tarkista ylläpitoavain, rooli, käyttöoikeudet ja Cloudflare Accessin asetukset.",
    apiInvalid:
      "Palvelin palautti virheellisen arvon kentälle {field}. Tarkista palvelimen osoite ja toiminnon tila.",
    run: "Suorita {command}.",
    retryStatus: "Tarkista virhekoodi ja nykyinen tila ennen uutta yritystä.",
    checkJob:
      "Tarkista työ komennolla {command}. Viimeisin tiedossa oleva tila oli {status}.",
    replay:
      "Lähetystä ei voitu vahvistaa. Toista {command} samoilla tiedoilla ja valinnoilla 24 tunnin kuluessa lähetyksestä.",
    retryLookup:
      "Jos tilaa ei saa selville, toista {command} samoilla valinnoilla 24 tunnin kuluessa lähetyksestä.",
    draftRetry:
      "Tulos ei ole tiedossa. Toista sama luonnoskomento valinnalla {option} {key} 24 tunnin kuluessa.",
    accepted: "Työ {id} hyväksyttiin. Tarkista tila ennen uutta lähetystä.",
    interrupted:
      "Paikallinen toiminto keskeytyi. Tarkista työn tila ennen uutta lähetystä.",
    auditKey:
      "Tarkista viimeisimmät merkinnät komennolla {command} voimassa olevalla ylläpitoavaimella.",
    replaceKey:
      "Tarkista uusi avain komennolla {verify}, mitätöi se komennolla {revoke} ja luo uusi komennolla {create}.",
    rejected:
      "Hallinta-API hylkäsi pyynnön. Tarkista virhekoodi ja tila ennen uutta yritystä.",
    env: "Muuttujan {variable} avain on yhä käytössä.",
    timeout: "Toiminto aikakatkaistiin.",
    jobRunning:
      "Palvelimen työtä ei peruttu. Tarkista se komennolla {status} tai peru komennolla {cancel}.",
    manage: "Hallitse asennusta työkalulla {manager}.",
    missingFile: "Lisää projektiin puuttuva tiedosto {path}.",
    fileLimit: "Pienennä kohteen {path} kooksi enintään {limit}.",
    projectLimit:
      "Pienennä projektitiedostojen yhteiskoko enintään {limit} tavuun.",
    regular:
      "Käytä kohdassa {path} tavallista tiedostoa symbolisen linkin sijaan.",
    texRequired: "Lisää projektiin ainakin yksi .tex-tiedosto.",
    input: "Anna projektikansio tai ZIP-tiedosto, joka ei ole tyhjä.",
    pdfPath: "Valitse tulostiedosto, jonka pääte on .pdf.",
    badPdf: "Kelvollista PDF-tiedostoa ei saatu. Tarkista hahmonnusloki.",
    previewRange: "Valitse asetukselle {option} PDF-tiedostossa oleva sivu.",
    verify: "Koko tai SHA256-tarkiste ei täsmää. Lataa tiedosto uudelleen.",
    unsafePaths:
      "Palvelin palautti vaarallisia tai toistuvia polkuja. Tarkista tulostiedostot.",
    downloadLimit:
      "Tarkista tiedostoluettelo. Yhden latauksen raja on 1 GiB ja 10 000 kohdetta.",
    previewCount: "Pyydä enintään 100 esikatselusivua.",
    noPreview: "Esikatselua ei ole saatavilla. Tarkista luodut sivut ja koot.",
    noSvg:
      "Yhteys ei tue pelkän SVG:n luontia uudelleen. Suorita koko työ uudelleen.",
    pngPages: "Anna PNG-kokoa varten {pages} ja jätä {pdf} pois.",
    markFinal: "Säilytä tämän version työn tulokset pysyvästi.",
    unmarkFinal: "Palauta alkuperäinen vanhenemispäivä, joka voi olla jo ohi.",
    selection: "Käytä komennon {command} palauttamaa valinnan versiota.",
    confirmUrl: "Vahvista kohdeosoite ennen avaimen kopiointia.",
    licenseName: "Anna lisenssin nimi.",
    licenseFile: "Anna enintään 64 KiB:n UTF-8-lisenssitiedosto.",
    cursor: "Käytä edellisen sivun arvoa {field}.",
    connect: "Avaa pääte tai tarkista yhteysvalinnat komennolla {command}.",
    localMcp:
      "Käynnistä MCP paikallisesti stdio-yhteydellä suorittamalla {command}.",
    retrySvg: "Yritä vain SVG:n luontia uudelleen.",
    trustUrl:
      "Kohteeseen ei luoteta. Tarkista osoite ennen tunnusten lähettämistä.",
    noReply:
      "Palvelin ei vahvistanut työtä. Tarkista tila ennen uutta lähetystä.",
    json: "Kirjoita JSON-tulokset stdout-virtaan ja JSONL-diagnostiikka stderr-virtaan.",
    format:
      "Valitse taulukoille text tai valintaa {option} vastaavalle tulosteelle json.",
    clearEmail: "Poista nykyinen sähköpostiosoite.",
    entrypoint: "Anna TeX-päätiedoston suhteellinen polku, esimerkiksi {file}.",
    saveAdmin: "Tallenna ylläpitoavain vakiosyötteestä.",
    removeAdmin: "Poista ylläpitoavain tältä laitteelta.",
    disableAccount: "Poista tili käytöstä.",
    enableAccount: "Ota tili uudelleen käyttöön.",
    listUsers: "Listaa tai hae käyttäjiä.",
    scopedKey: "Luo API-avain annetuilla oikeuksilla.",
    jobs: "Listaa ja suodata töitä.",
    jobDetails: "Näytä työ ja sen saatavilla olevat tiedostot.",
    inputDownload:
      "Lataa syötteet ZIP-pakettina tai valitse yksi tiedosto valitsimella --file.",
    includeInput: "Lisää syötteiden ZIP-paketti tuloksiin.",
    inputGrant:
      "Syötteiden lataaminen vaatii erillisen luvan. Ilmoita syy valitsimella --reason.",
    download: "Lataa yksi tulostiedosto tai koko arkisto.",
    maintenance: "Tarkista, onko huoltotila käytössä.",
    worker: "Näytä työprosessin ja hahmonnuksen tila.",
    auditList: "Listaa ja suodata tarkastuslokin merkintöjä sivuittain.",
    settings: "Näytä nykyiset asetukset, lähteet ja rajoitukset.",
    texClear: "Poista TeX-maa-asetus.",
    texPolicy: "Aseta päivitysväli ja tietoturvapäivitysten käytäntö.",
    texHistory: "Näytä 50 viimeisimmän TeX-toiminnon syyt ja tulokset.",
    packages: "Listaa tai hae asennettuja TeX-paketteja.",
    fonts: "Listaa tai hae käytettävissä olevia fontteja.",
    language: "Anna vähintään yksi komennon {command} näyttämä kokoelmatunnus.",
    token: "Käytä komennon {command} esikatselun tunnistetta.",
    providerEmail: "Anna tunnistuspalvelun ilmoittama sähköpostiosoite.",
    positive: "Anna valinnalle {option} positiivinen kokonaisluku.",
    outputStatus:
      "Valinnalla {option} näet kohdassa {field} asetetun ja käytössä olevan tilan, rajoitukset ja viimeisen tarkistuksen.",
    admission:
      "{field} näyttää viimeisimmät käynnistysehdot, mittaukset, rajat ja odotusajan. {fresh} on false, jos työprosessi on pysähtynyt tai hahmontaa.",
    shortage:
      "{field} kertoo, onko uusien töiden automaattinen rajoitus asetettu ja käytössä.",
    health:
      "{field} näyttää palvelut, Dockerin, töiden vastaanoton ja hahmonnuksen aloituksen erikseen. Tarkista mittarien saatavuus kohdasta {metrics}.",
    waiting:
      "{field} näyttää odottavat tehtävät, syyt ja pisimmän odotuksen päättymisajan.",
    states:
      "{idle} on normaali pysähdys. {waiting} kestää resurssien vapautumiseen asti, ja {unknown} tarkoittaa ajantasaisten tietojen puuttumista.",
    autoUpdate:
      "Valitse päivittäisiin päivityksiin {on} yhdessä asetuksen {latest} kanssa tai manuaalisiin päivityksiin {off}.",
    date: "Anna {option} ISO 8601 -muodossa.",
    userId: "Anna käyttäjätunniste.",
    apiKeyId: "Anna hahmonnus-API-avaimen tunniste.",
    dpi: "Anna kohteen {artifact} tarkkuus DPI-yksikköinä.",
    width: "Anna kohteen {artifact} leveys pikseleinä.",
    height: "Anna kohteen {artifact} korkeus pikseleinä.",
    longEdge: "Anna kohteen {artifact} pidempi sivu pikseleinä.",
    texRefresh:
      "Tarkista allekirjoitetut tietoturvatiedotteet ja ajoitetut TeX-päivitykset.",
    schema: "Näytä kunkin asetuksen tyyppi, arvoalue, oletus ja soveltamisala.",
    applySettings: "Ota tarkistetut asetukset käyttöön.",
    serverStatus:
      "Tarkista odottavat työt, palvelut, puuttuvat tunnukset, varoitukset ja tulostila käynnistämättä palveluja.",
    recover: "Viimeistele tai peru keskeytynyt asetusmuutos.",
    ingressPolicy:
      "Valitse HTTPS-asetusten automaattinen päivityskäytäntö. Komento ei muuta Nginx-asetuksia.",
    ingressManaged:
      "Asennusohjelma hallitsee HTTPS-asetuksia. Automaattiset päivitykset ovat käytössä.",
    ingressDisabled:
      "HTTPS-asetusten automaattiset päivitykset eivät ole käytössä.",
    ingressConfirm:
      "Vahvista kerran komennolla adopt, että asennusohjelma saa hallita HTTPS-asetuksia.",
    ingressUnmanaged:
      "HTTPS ei täytä ehtoja tai sen hallintaa ei voitu vahvistaa.",
    backupPolicy:
      "Tarkista ja vahvista varmuuskopioiden alkuperäiset poistosäännöt.",
    prepareOwner:
      "Valmistele nykyiselle omistajalle uusi kirjautumistapa. Ilman valintaa {approval} näet vain esikatselun.",
    setOption: "Muuta yhtä asetusta. Toista tarvittaessa.",
    resetOption: "Palauta yksi oletusarvo. Toista tarvittaessa.",
    patch: "Lue asetusmuutokset JSON-objektista.",
    secretInput:
      "Anna kaikki salaisuudet yhdessä yksityisessä JSON-asiakirjassa.",
    approvalKey:
      "Anna alkuasetuksissa {file} tai lisää {field} yksityiseen JSON-asiakirjaan.",
    nonRoot: "Anna valinnalla {option} olemassa oleva muu tili kuin root.",
    initial: "Käytä valintaa {option} vain alkuasetuksissa.",
    privateLogin: "Lue omistajan kirjautumistiedot yksityisestä tiedostosta.",
    tls: "Anna HTTPS-varmenne ja avain alkuasetuksissa tai ulkoista pääsyä muutettaessa.",
    serverFormat:
      "Oletusmuoto json tulostaa yhden JSON-objektin. Valitse taulukoita varten text.",
    approval:
      "Ota muutos käyttöön antamalla esikatselun hyväksyntätunnus valinnalla {option}.",
    reason: "Anna {option} yhdellä rivillä käyttäen 1–500 merkkiä.",
    reasonScope:
      "Käytä valintaa {option} vain muutoksissa existing tai ingress.",
    secretOnly: "Vaihda pelkkä OIDC-asiakassalaisuus valinnalla {option}.",
    moreHelp: "Näet valinnat ja esimerkin lisäämällä komentoon {option}.",
    limitBytes: "Aseta varmuuskopioiden yhteinen tavuraja.",
    randomKey:
      "Anna arvolle {field} 32 satunnaista tavua heksadesimaalimuodossa pienin kirjaimin.",
    unknownSetting:
      "Tuntematon asetus. Tarkista nimi komennolla {list} tai {schema}.",
    invalidType:
      "Asetuksen {name} arvo on väärää tyyppiä. Tarkista tyyppi komennolla {command}.",
    scope:
      "Tarkista {option}. Käytä asennuksen jälkeen arvoa existing ja alkuasetuksissa arvoa initial.",
    secretSize: "Rajoita yksityisen JSON-asiakirjan koko 600 KiB:iin.",
    secretFields:
      "Poista kentät, joita ei tueta, yksityisestä JSON-asiakirjasta.",
    setupFirst: "Viimeistele ensin alkuasetukset komennolla {command}.",
    resumeSetup:
      "Asennus keskeytyi. Suorita {command} uudelleen alkuperäisillä tiedoilla.",
    recovery:
      "Asennus keskeytyi. Tarkista tila komennolla {status} ennen komentoa {recover}.",
    image:
      "Käytä alussa arvoa {setting} tai valmistellun paikallisen levykuvan SHA256-tunnistetta.",
    inventory:
      "Versio ei näytä voimassa olevia asetuksia. Päivitä palvelin ensin.",
    outputModes: "Valitse asetukselle {setting} jokin tiloista {modes}.",
    autoStorage:
      "Automaattitila kokeilee ensin hallittua ext4-taltiota ja sitten ext4- tai XFS-projektikiintiöitä.",
    storage:
      "Valitse {modes} erikseen. Jaetut rajat voivat tarjota vain osittaisen suojan tai seurannan.",
    changeMode:
      "Tarkista tila komennolla {preview} ja ota se käyttöön komennolla {apply}. Tarkista käytössä oleva tila ja suojaus komennolla {status}.",
    install: "Asenna tarvittavat paketit ({packages}).",
    rootCommands:
      "Pysäytä pääkäyttäjänä työprosessi komennolla {stop}, käynnistä tallennus uudelleen komennolla {restart} ja palauta työprosessi komennolla {start}.",
    scopeDefault:
      "Oletusarvo on asennetuilla palvelimilla existing ja uusilla initial.",
    login: "Anna salasanakirjautumisen käyttäjänimi.",
    lan: "Anna lähiverkkokutsu alkuasetuksissa tai ulkoista pääsyä muutettaessa.",
    candidate: "Asenna tämä julkaisuehdokas alkuasennuksessa.",
    backupDays: "Anna varmuuskopioiden säilytysaika päivinä.",
    backupCount: "Anna säilytettävien varmuuskopioiden enimmäismäärä.",
    ownerId:
      "Anna aktiivisen omistajan tunniste ja valitun kirjautumistavan tiedot.",
    method: "Valitse valmisteltava kirjautumistapa.",
    pipeSecrets:
      "Ohjaa yksityinen JSON-asiakirja putkella valinnalle {option}.",
    resumeRelease: "Jatka alkuperäisellä versiolla ja käyttöönottotilillä.",
    resumeImage: "Jatka alun perin valmistellulla ajonaikaisella levykuvalla.",
    migration:
      "Säilytä asennustyyppi. Vaihtoa Cloudflare- ja Standalone-tilojen välillä ei tueta.",
    retentionSet:
      "Säilytys on jo määritetty. Muuta sitä hallinnassa tai komennolla {command}.",
    runtime:
      "Ensimmäistä TeX-ympäristöä valmistellaan ja tarkistetaan. Tämä voi kestää muutaman minuutin.",
    space: "Vapauta vähintään 5 GiB tilaa kohteessa {path} ja yritä uudelleen.",
    untrusted: "Polkuun {path} ei luoteta. Tarkista omistaja ja oikeudet.",
    state:
      "Aiemman tai keskeneräisen asennuksen tietoja löytyi. Tarkista palautuksen tila komennolla {command}.",
    staged: "Jatka asennusta valmistellulla versiolla {version}.",
    rc: "Asennettu julkaisuehdokas edellyttää valintaa {option}.",
    package: "Asenna vastaava paketti {package} ennen jatkamista.",
    platform: "Palvelimen asennus edellyttää ympäristöä {requirements}.",
    sudo: "Suorita Debianissa tai Ubuntussa järjestelmään asennettu komento {command} sudo-oikeuksin.",
    releaseFailed:
      "Version lataus epäonnistui. Tarkista HTTPS-yhteys ja yritä uudelleen.",
    mismatch:
      "Asennettua versiota kohteesta {component} ei voitu vahvistaa. Tarkista asennus ennen uutta yritystä.",
    wizard: "Avaa ohjattu asennus tilassa {scope}.",
    interface: "Valitse pääte numerolla 1 tai selain numerolla 2.",
    confirmSetup: "Ota käyttöön kirjoittamalla {word}.",
    interfaceHelp:
      "Valitse selain valinnalla {web} tai pääte valinnalla {cui}. Esikatsele ilman muutoksia valinnalla {plan}.",
    agentConnect:
      "Tarkista palvelu valinnalla {status} tai rekisteröi se valinnalla {connect}. Vaihda avain lisäämällä {rotate}.",
    agentStop:
      "Pysäytä ja poista palvelu käytöstä valinnalla {stop} tai mitätöi ensin avain valinnalla {retire}. Ohita asetukset valinnalla {skip}.",
    skipped: "Yhteyden määritys ohitettiin. Voit ottaa sen käyttöön myöhemmin.",
    delivery:
      "Anna ilmoitusasetukset valinnalla {stdin}. Testaa komennolla {test} tai poista lähetys käytöstä komennolla {disable}.",
    leak: "Jos allekirjoitusavain on vuotanut, omistajan on mitätöitävä se heti järjestelmänhallinnassa. Avoimet liput mitätöityvät.",
    ingress:
      "Muuta nykyisen Standalone-asennuksen HTTPS- ja verkkoasetuksia valinnalla {option}.",
    ack: "Listaa palautuspisteet komennolla {status}. Suorita {command} vasta kun olet tarkistanut version, kirjautumisen ja hahmonnuksen.",
    ackEffect: "Vahvistus sallii automaattisen poiston ja uudet päivitykset.",
    restore: "Jos palautus keskeytyy, suorita {command}.",
    relay:
      "Tarkista HTTPS-välitys komennolla {status}, ota käyttöön komennolla {enable} tai poista käytöstä komennolla {disable}.",
    account: "Valitse olemassa oleva muu käyttöönottotili kuin root.",
    prepare:
      "Asennus valmistelee allekirjoitetun version {version}, järjestelmäpaketit, Node.js-polut, palvelutilit ja Dockerin ilman pääkäyttäjäoikeuksia.",
    advisory:
      "Käytössä oleva TeX-levykuva on altis ongelmalle. Tarkista tietoturvatiedotteet tunnisteille {ids}.",
    operation: "Toiminnon tunniste on {id}.",
    operationState: "Toiminnon {id} tila on {status}.",
    receipt:
      "Palvelin on voinut luoda avaimen, mutta vastaanottoa ei vahvistettu. Tarkista tilanne ennen uuden luontia.",
    matchCreated:
      "Vertaa avaimen nimeä, palvelutiliä ja luontiaikaa tarkastuslokissa.",
    matchRotated:
      "Etsi vanhan avaimen tunniste lokin kentästä {field}. Merkinnän kohdetunniste kertoo uuden avaimen.",
    addMissing: "Tiedostoja puuttuu. Lisää ne valitsimella {option}.",
    backupFirst: "Luo ensimmäinen varmuuskopio.",
    backupConfirm:
      "Vahvista säilytyskäytäntö antamalla esikatselun tunniste valitsimella {option}.",
    previewInvalid:
      "Palvelimen palauttama säilytysajan esikatselu on virheellinen. Tarkista palvelimen osoite ja suorita {command} uudelleen.",
    pressure:
      "Anna asetuksille {fields} prosenttiluku, joka on yli 0 ja enintään 100, tai off. Uudet työt odottavat, kun full avg10 saavuttaa tai ylittää rajan.",
    shortageMinutes:
      "Aseta {field} arvoon 5–1440 minuuttia tai poista raja käytöstä arvolla 0. Uudet työt hylätään, jos resurssipula estää kaikkien töiden käynnistymisen koko tämän ajan.",
  }),
};
export function terminalMessages(locale) {
  return (Object.hasOwn(catalogs, locale) ? catalogs[locale] : catalogs.en)();
}

// Substitute in a single pass so values are never interpreted as templates.
export function formatTerminal(template, values) {
  return template.replaceAll(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (match, key) =>
    Object.hasOwn(values, key) ? values[key] : match,
  );
}
