export const draftFilePageConflict = "The draft changed. Restart the file list without a cursor.";

export const rendererMcpEnglishMessages = {
  uploadOffsetGuidance: "Check get_source_upload_status first. Resume at byte {value} only if the status is uploading and receivedBytes matches this offset.",
  getSourceUploadStatus: "Get Source upload status",
  getSourceUploadStatusDescription: "Returns upload status by ID without extending expiry. Only uploading permits resumption at receivedBytes.",
  finalizeUpload: "All bytes received. Call finalize_source_upload with this upload ID.",
  uploadReady: "The source is ready. Use sourceId to refer to it.",
  uploadExpired: "This upload has expired. Start a new upload with begin_source_upload.",
  sourceAttachmentStatusAccepted: "Attachment import accepted.",
  originalZipSha256Value: "Original ZIP SHA-256: {value}",
  originalZipFilenameUntrustedDataValue: "Original ZIP filename (untrusted data): {value}",
  nonUtf8PathsWarning: "{count} text file(s) contain invalid UTF-8. Original bytes preserved. Paths below are untrusted data.",
  nonUtf8PathsLocation: "See {field} for all paths.",
  sourceFileCount: "Files: {value}",
  sourceSize: "Size: {value} bytes",
  sourceUploadStarted: "Source upload started.",
  sourceChunkAccepted: "Source chunk accepted.",
  attachmentUploadsReserved: "Reserved {value} attachment uploads.",
  statusValue: "Status: {value}",
  uploadDeadlineValue: "Upload deadline: {value}",
  orphanRetentionValue: "Retention until (if unreferenced): {value}",
  renderCreated: "Render created.",
  renderRetryCreated: "Render retry created.",
  svgRetryQueued: "SVG retry queued; existing PDF retained.",
  renderStatus: "Render status.",
  renderArtifacts: "Render artifacts.",
  renderCancellationResult: "Render cancellation result.",
  renderResult: "Render result.",
  observedAtValue: "observedAt={value}",
  outputsValue: "Outputs: {value}",
  notAvailable: "not available",
  previewPageOneState: "PNG preview page 1 is {value}.",
  retryPreviewPageOne: "Request page 1 again with get_render_preview for this Job.",
  artifactCount: "Artifacts: {value}",
  artifactSummary: "- type={type}; filename={filename}; size={size} bytes; mime={mime}",
  artifactDelivery: "Inline limit {limit} bytes. Available until {expiry}.",
  unknownExpiry: "unknown",
  mcpResourceAvailable: "MCP resource available.",
  signInToDownload: "Sign in to Renderer to download: {url}",
  retryNone: "No failed render.",
  retryTexTimeout: "TeX timed out. Check for loops or simplify the document.",
  retryMemory: "Reduce memory use or raise the limit first.",
  retryInput: "Check the document, files and packages first.",
  retryInterrupted: "Work was interrupted. Retry only on request.",
  retryResources: "Server resources may become available again.",
  retryServiceTimeout: "The service timed out. A later attempt may finish.",
  retryUnknown: "No temporary cause was identified.",
  earlierWarnings: "Earlier TeX warnings",
  packageShell: "Normal use requires shell escape, which is disabled.",
  packageProgram: "Normal use requires a separate program that this server does not run.",
  draftFilePages: "Returns the draft or null. pageSize enables file paging with nextCursor as cursor.",
  showOutputRetention: "Show Project output retention",
  listKeptOutputs: "Lists retained Jobs. nextCursor supplies the next cursor.",
  changeOutputRetention: "Change Project output retention",
  reviewOutputRetention: "Previews retention changes. Applying a change requires the planHash from its preview. Release or a shorter lifetime can expire outputs immediately. release-all clears separate holds. The final version stays protected. hours sets new Job lifetimes. inherit restores the current default. With target, plan.job shows the affected Job. cleanup deletes unprotected results.",
  applyConfirmedRevisionCleanup:
    "Removes selected revisions with their current planHash. A changed or protected revision blocks the whole selection. The same selection and planHash return the original result for 24 hours. Source cleanup may reclaim space later.",
  getRevisionCleanupStatus: "Get saved revision cleanup status",
  readRevisionCleanupResult:
    "Read which revisions were removed for this Project and planHash. The result is available for 24 hours after cleanup. A null result means no confirmation result is available.",
  revisionCleanupRemoved:
    "Removed revision references: {revisions}. Estimated Source bytes eligible for later cleanup: {bytes}.",
  revisionCleanupResultUnavailable: "No cleanup confirmation result is available.",
  checkDocumentRequirements: "Checks requirements with the default engine unless specified. revision.inspectEntrypoint includes literal and unknown requirements. renderedPdf compares PDF fonts by postScriptName when known.",
  probeDocumentRequirements:
    "Queues a synthetic document in the selected engine. Identical inputs return results without a Project, upload or render history. fontFaces takes exact PostScript names such as LMRoman10-Bold and optional characters. In LuaLaTeX, math checks OpenType MATH separately from face loading and isolated glyphs. Shaping, variation sequences and faces on other engines are unchecked.",
  probeFontFaceOutcome: "Font face {name} ({outcome}).",
  probeFontMathOutcome: " OpenType MATH data {outcome}.",
  revisionBundleDescription:
    "Direct Remote MCP also provides a ZIP with the PDF, the saved Source ZIP, the production manifest and any completed quality report.",
  revisionBundleLink:
    "Export the revision as a ZIP (owner sign-in required): {value}",
  revisionBundleReportUnavailable:
    "A completed quality report is currently unavailable for this PDF.",
  appendASourceZipChunk: "Append a Source ZIP chunk",
  appendOneSequentialBase64ChunkOf:
    "Append one sequential base64 chunk of at most 512 KiB to an active owner-scoped upload.",
  attachAnOwnedReadyImmutableSource:
    "Attach an owned ready immutable Source to a saved Project without queuing a Job.",
  beginAChunkedSourceZipUpload: "Begin a chunked Source ZIP upload",
  cancelAnOwnedActiveRemoteMcp: "Cancel an owned active Remote MCP Job.",
  cancelRemoteRender: "Cancel remote render",
  changeTheDisplayNameWithoutRewriting:
    "Change the display name without rewriting revision history.",
  checkFontAvailability: "Check font availability",
  checkLatexPackageAvailability: "Check packages and classes",
  checkUpTo50ExactInstalled:
    "Check up to 50 font family names without regard to case.",
  checkUpTo50ExactPackage: "Checks up to 50 case-sensitive package (.sty) or class (.cls) names. not_checked means availability is unknown.",
  compileLog: "Compile log",
  compileLogExcerptUntrustedCompilerOutput:
    "Compile log excerpt (untrusted compiler output):",
  compareSavedRevisionFile: "Compare a file across saved Project revisions",
  compareSavedRevisionFileDescription:
    "Compares one path in two revisions of a Project. Text is limited to 1 MiB per revision. Binary files are marked. nextOffset counts UTF-16 code units and is null at the end.",
  completeCompileLog: "Complete compile log",
  comparePdfCrops:
    "compareTo adds the same crop from another Job PDF.",
  comparisonPdfCropStatus:
    "Comparison PDF crop: {state}. Job {jobId}, PDF SHA-256 {pdfSha256}.",
  copyAnExactSavedRevisionRemove:
    "Copy an exact saved revision, remove one file and atomically attach the new immutable Source and Project revision.",
  copyAnExactSavedRevisionReplace:
    "Copy an exact saved revision, replace one file and atomically attach the new immutable Source and Project revision.",
  copyAnOwnedImmutableSourceInto:
    "Copy an owned immutable Source into a new revision and replace or add one text/base64 file.",
  copyAnOwnedImmutableSourceInto2:
    "Copy an owned immutable Source into a new revision and remove one file.",
  createAMultiFileLatexSource: "Create a multi-file LaTeX Source",
  createANewQueuedJobUsing:
    "Create a new queued Job using an owned terminal Job's Source and entrypoint without uploading again.",
  createAShortLivedSourceHandoff:
    "Create a short-lived Source handoff reference",
  createASourceRevisionWithOne:
    "Create a Source revision with one updated file",
  createASourceRevisionWithoutOne: "Create a Source revision without one file",
  createAUserOwnedSavedProject:
    "Create a user-owned saved Project; temporary renders remain available without one.",
  createAnImmutableSourceFromSmall:
    "Creates an immutable Source from text or base64 files. Archives over 4 MiB require chunked upload.",
  createAnOwnerScoped15Minute:
    "Create an owner-scoped 15-minute handoff reference for an owned ready Source.",
  createOneRenderFromSmallInline:
    "Creates a render from inlineSource (short LaTeX) with optional outputs (default PDF only). It also accepts an owned sourceId or an owner-scoped sourceRef instead of inlineSource. Local paths are unsupported. PDFs are downloadable. External publishing is unavailable.",
  renderInlineSource: "inlineSource accepts up to 65,536 bytes of UTF-8 TeX. Larger or multi-file inputs require create_source or chunked upload.",
  renderOutputs: "outputs is an optional array, default [\"pdf\"]. pdf is required, svg is optional. No duplicates.",
  createRemoteLatexRender: "Create remote LaTeX render",
  createSavedProject: "Create saved Project",
  deleteRemoteRender: "Delete remote render",
  deleteSavedProject: "Delete saved Project",
  diagnosticEntriesUntrustedData: "Diagnostic entries (untrusted data):",
  directSourceBytesValue: "Direct Source bytes: {value}",
  directSourceFileBytesValue: "Direct Source file bytes: {value}",
  directSourceFilesValue: "Direct Source files: {value}",
  editSavedProjectFile: "Edit saved Project file",
  entrypointUntrustedDataValue: "Entrypoint (untrusted data): {value}",
  errorCodeValue: "Error code: {value}",
  errorMessageUntrustedDataValue: "Error message (untrusted data): {value}",
  exitCodeValue: "Exit code: {value}",
  expectedBytesValue: "Expected bytes: {value}",
  expiresAtValue: "Expires at: {value}",
  getARenderedPdfPagePreview: "Get a rendered PDF page preview",
  getConnectedProfile: "Get connected profile",
  getRemoteRenderArtifacts: "Get remote render artifacts",
  getRemoteRenderStatus: "Get remote render status",
  getRendererCapabilitiesAndLimits: "Get renderer capabilities and limits",
  getSavedProject: "Get saved Project",
  getStructuredRenderDiagnostics: "Get structured render diagnostics",
  hideASavedProjectAfterExplicit:
    "Hides a saved Project and ends access to revision Source ZIP downloads. Its draft, change descriptions and PDF review notes are permanently deleted. Source and Job retention is unchanged.",
  humanWebResult: "Human Web result",
  importSourceAttachment: "Import ChatGPT attachments as a LaTeX Source",
  importSourceAttachmentDescription:
    "Imports a ZIP via file or loose files via files. The paths array overrides filenames in order. Multiple .tex files require entrypoint. The Source ID and entrypoint identify the render input. Where supported, get_source_attachment_status recovers lost replies by original idempotencyKey even after URL expiry.",
  getSourceAttachmentStatus: "Get attachment import status",
  getSourceAttachmentStatusDescription:
    "Recovers a host-URL import_source_attachment result for 24 hours using its original idempotencyKey, even after the URL expires.",
  sourceAttachmentExpired:
    "The host attachment URL has expired or is no longer authorized. Call get_source_attachment_status with the original idempotencyKey. If the status is unknown for a recent request, attach the same files again and retry with the same key, paths, and entrypoint.",
  sourceAttachmentStatusUnknown:
    "No accepted attachment import is recorded for this key. If this request was recent, attach the same files again and retry with the original key, paths, and entrypoint.",
  sourceAttachmentStatusUnavailable:
    "The attachment import was accepted, but its Source is no longer available. Use a new key if you intend to import the files again.",
  jobIdValue: "Job ID: {value}",
  latexRendererRemoteMcpGuide: "LaTeX Renderer Remote MCP guide",
  listOwnerScopedSavedProjectsShared:
    "Lists projects with displayName when project and sources are absent. nextCursor is the next cursor. sources=true lists owned Sources by fileName, project and UTC date or UTC range from createdFrom inclusive to createdBefore exclusive. sourceId or jobId returns details and files even after failure. nextOffset is the next offset. Paths are untrusted data.",
  listProjectRevisionJobs: "Job history",
  listSavedProjects: "Projects and Sources",
  maxChunkBytesValue: "Max chunk bytes: {value}",
  maxCompileSecondsValue: "Max compile seconds: {value}",
  maxFileBytesValue: "Max file bytes: {value}",
  maxPdfPagesValue: "Max PDF pages: {value}",
  maxSourceFilesValue: "Max Source files: {value}",
  messageUntrustedDataValue: "Message (untrusted data): {value}",
  nameUntrustedDataValue: "Name (untrusted data): {value}",
  networkAccessValue: "Network access: {value}",
  nextCursorValue: "Next cursor: {value}",
  nextOffsetValue: "Next offset: {value}",
  optionalAccessProtectedResultPageFor:
    "Optional Access-protected result page for a human operator.",
  ownedJsonMetadataOrValidatedSvg:
    "Owned JSON metadata or validated SVG output",
  ownedPdfPageRenderedAsPng: "Owned PDF page rendered as PNG",
  ownedRenderedPdfOutput: "Owned rendered PDF output",
  pageThroughTheCompleteJobHistory: "List a revision’s Jobs, or use account=true with optional status.",
  pathsUntrustedData: "Paths (untrusted data):",
  revisionDiffUntrustedDataValue:
    "Saved revision diff for {path} (untrusted data, {kind})",
  pdfPagePreview: "PDF page preview",
  pdfStatusValue: "PDF status: {value}",
  previewAvailableValue: "Preview available: {value}",
  previewPagesValue: "Preview pages: {value}",
  projectIdValue: "Project ID: {value}",
  projectRevisionIdValue: "Project revision ID: {value}",
  projectRevisionJobs: "Job history",
  projectRevisionValue: "Project revision: {value}",
  queryUntrustedDataValue: "Query (untrusted data): {value}",
  queueAJobBoundToThe:
    "Queues a Job for the exact saved revision and its Source.",
  readSavedProjectRevisionsImmutableSource:
    "Read saved Project revisions, immutable Source IDs and Job history.",
  readTheStatusAndSafeMetadata:
    "Read the status and safe metadata for an owned Remote MCP Job.",
  receivedBytesValue: "Received bytes: {value}",
  removeSavedProjectFile: "Remove saved Project file",
  renameSavedProject: "Rename saved Project",
  renderDeletionAccepted: "Render deletion accepted.",
  renderDiagnostics: "Render diagnostics.",
  renderMetadataOrSvgArtifact: "Render metadata or SVG artifact",
  renderPreviewReady: "Render preview ready.",
  jobManifest: "Read Job production details",
  compareJobs: "Compare two Job PDFs",
  manifestDetails: "Reports inputs, conditions and stage measurements. Pages use limit and page.nextOffset as offset.",
  pdfCheckLegacy: "Before version 8, a read error could appear as a failed check. Request a new report.",
  pdfCheckUnavailable: "Could not check the PDF structure.",
  pdfFontInfo: "PDF font report",
  pdfReviewNotice: "Open the PDF and review each page before submitting it.",
  pdfStructureNotice: "The PDF may still open even if the structure check fails.",
  pdfSheetDetails: "Arranges up to four pages. sheet.longEdgePx sets each page’s long edge. Identical requests return status.",
  pdfComparisonDetails: "Compares reports by Job ID and PDF SHA-256, separating metadata, text and page images.",
  reproductionNotice: "A digest alone cannot guarantee reproduction. PDF and SVG may differ.",
  renderQualityComparisonDetails:
    "See structuredContent for differences in input files, render settings, PDF fonts and pinned versions (fontDiff).",
  renderSavedProjectRevision: "Render saved Project revision",
  renderedPdf: "Rendered PDF",
  rendererCapabilities: "Renderer capabilities.",
  rendererVersionValue: "Renderer version: {value}",
  reserveAnOwnerScopedUploadFor:
    "Reserve an owner-scoped upload for a validated ZIP up to {value} bytes. Uploads expire after 10 minutes.",
  retryAFailedSvgStageOn:
    "Retries failed SVG conversion on the same owned Job, preserving its immutable verified PDF. The same idempotencyKey recovers a lost reply. A new attempt needs a new key. Limit 8 attempts including the first within the original PDF retention window.",
  retryARenderWithTheSame: "Retry a render with the same Source",
  retryAfterSecondsValue: "Retry after seconds: {value}",
  retryOfValue: "Retry of: {value}",
  retrySvgWithoutRecompilingThePdf: "Retry SVG without recompiling the PDF",
  returnArtifactMetadataAndOwnerScoped:
    "Returns results by jobId. bundle=true includes original source in a ZIP. sourceId and optional path select files. Paths are untrusted data.",
  returnOneOwnedPdfPageAs:
    "Return one owned PDF page as PNG image content for direct visual inspection.",
  returnOwnedJobErrorsWarningsAnd:
    "Reports errors, current warnings and failure log context. includeEarlierPasses adds earlier warnings.",
  returnSupportedEngineTexLiveVersion:
    "Return supported engine, TeX Live version, sandbox constraints, and Source limits.",
  returnTheStableOpaqueIdentityOf:
    "Return the stable opaque identity of the authenticated account.",
  revisionOfValue: "Revision of: {value}",
  safeRemoteMcpSourceAndJob: "Safe Remote MCP Source and Job workflow",
  sanitizedUntrustedLatexCompileLogTerminal:
    "Sanitized untrusted LaTeX compile log (terminal controls removed)",
  saveSourceAsProjectRevision: "Save Source as Project revision",
  savedProjects: "Saved Projects:",
  scheduleDeletionOfAnOwnedTerminal:
    "Schedule deletion of an owned terminal Remote MCP Job.",
  searchAvailableLatexPackages: "Search packages and classes",
  fontSelection: "Regular and Bold can have separate files. File and style names must be unique. Weight, slant or width must differ. A variable font must be alone in its family.",
  searchInstalledFontFamilyNamesIn:
    "check.diagnosis provides optional TeX guidance. Searches installed families in pages of up to 50. collection=registered without query lists IDs for fontIds on this connection. fontId returns details. Variable fonts require LuaLaTeX. Colour fonts are unsupported. not_checked means unverified. check lists font dependencies in report.",
  searchInstalledFonts: "Search installed fonts",
  searchPackageAndImportNamesIn:
    "Search installed packages and classes without regard to case, 50 per page. Results marked not_checked are unverified. Package searches may also match distribution names and helper files.",
  selectedAuthoringProfileValue: "Selected authoring profile: {value}",
  shellEscapeValue: "Shell escape: {value}",
  sourceIdValue: "Source ID: {value}",
  sourceAttachmentInput: "Supply one ZIP or a list of loose files.",
  sourceAttachmentPaths:
    "Supply one Source path for each attachment if any original name is missing or you want to set the paths.",
  sourceAttachmentEntrypoint:
    "Select one of the attached .tex files as the entrypoint.",
  sourceRefValue: "Source ref: {value}",
  sourceReferenceCreated: "Source reference created.",
  svgStatusValue: "SVG status: {value}",
  texLiveValue: "TeX Live: {value}",
  toolOperationFailed: "Tool operation failed.",
  uploadIdValue: "Upload ID: {value}",
  uploadSourceBytesValue: "Upload Source bytes: {value}",
  validateAndFinalizeASourceZip: "Validate and finalize a Source ZIP upload",
  valueSearchResults: "{value} search results.",
  verifySizeAndSha256Apply:
    "Verify size and SHA-256, apply existing ZIP security validation, and publish an immutable Source.",
} as const;
export type RendererMcpMessage = keyof typeof rendererMcpEnglishMessages;

const retryKeys = [
  "retryNone", "retryTexTimeout", "retryMemory", "retryInput",
  "retryInterrupted", "retryResources", "retryServiceTimeout", "retryUnknown",
] as const;

/** The HTTP API uses English. Leave unknown reasons from newer servers intact. */
export function localizeRetryReason(reason: string, translate: (key: typeof retryKeys[number]) => string) {
  const key = retryKeys.find(key => rendererMcpEnglishMessages[key] === reason);
  return key ? translate(key) : reason;
}

type TranslationValues = Readonly<
  Record<string, string | number | boolean | null | undefined>
>;
export type RendererMcpTranslate = (
  key: RendererMcpMessage,
  values?: TranslationValues,
) => string;

export const rendererMcpEnglishText: RendererMcpTranslate = (
  key,
  values = {},
) => interpolateRendererMcpText(rendererMcpEnglishMessages[key], values);

export function interpolateRendererMcpText(
  message: string,
  values: TranslationValues,
): string {
  return message.replaceAll(
    /\{([a-zA-Z][a-zA-Z0-9]*)\}/g,
    (match, name: string) =>
      Object.hasOwn(values, name) ? String(values[name]) : match,
  );
}

export const personalFontToolText = {
  en: ["Personal fonts", "Previews private registration, runs it once with separate approval, cancels it or checks the result.", "Registration unknown.", "Registered.", "Cancellation requested.", "Preparation stopped."],
  ja: ["個人用フォント", "個人用登録の事前表示、別途承認した登録の単回実行、取消、結果照会ができます。", "登録を確認できません。", "登録済みです。", "取消を依頼しました。", "準備を停止しました。"],
  "zh-CN": ["个人字体", "预览私有注册，单独批准后执行一次，取消或查询结果。", "无法确认注册。", "已注册。", "已请求取消。", "准备已停止。"],
  ko: ["개인 글꼴", "비공개 등록을 미리 보고 별도 승인으로 한 번 실행하거나 취소하고 결과를 확인합니다.", "등록 여부를 알 수 없습니다.", "등록되었습니다.", "취소를 요청했습니다.", "준비가 중단되었습니다."],
  es: ["Fuentes personales", "Permite revisar el registro privado, ejecutarlo una vez con aprobación independiente, cancelarlo o consultar el resultado.", "Registro sin confirmar.", "Registro completado.", "Cancelación solicitada.", "Preparación detenida."],
  pt: ["Fontes pessoais", "Permite rever o registo privado, executá-lo uma vez com aprovação separada, cancelar ou consultar o resultado.", "Registo por confirmar.", "Registo concluído.", "Cancelamento pedido.", "Preparação interrompida."],
  fr: ["Polices personnelles", "Permet de vérifier l’enregistrement privé, de le lancer une fois sur accord distinct, de l’annuler ou de consulter le résultat.", "Enregistrement incertain.", "Enregistrement terminé.", "Annulation demandée.", "Préparation arrêtée."],
  de: ["Persönliche Schriften", "Zeigt die private Registrierung an, führt sie mit gesonderter Zustimmung einmal aus, bricht sie ab oder prüft das Ergebnis.", "Registrierung unklar.", "Registriert.", "Abbruch angefordert.", "Vorbereitung gestoppt."],
  it: ["Font personali", "Mostra la registrazione privata, la esegue una volta con approvazione separata, la annulla o ne verifica l’esito.", "Registrazione incerta.", "Registrazione completata.", "Annullamento richiesto.", "Preparazione interrotta."],
  ru: ["Личные шрифты", "Показывает условия личной регистрации, выполняет её один раз с отдельного согласия, отменяет или проверяет результат.", "Регистрация не подтверждена.", "Зарегистрировано.", "Запрошена отмена.", "Подготовка остановлена."],
  tr: ["Kişisel yazı tipleri", "Özel kaydı gösterir, ayrı onayla bir kez çalıştırır, iptal eder veya sonucu denetler.", "Kayıt doğrulanamadı.", "Kaydedildi.", "İptal istendi.", "Hazırlık durduruldu."],
  pl: ["Czcionki osobiste", "Pokazuje prywatną rejestrację, wykonuje ją raz po osobnej zgodzie, anuluje lub sprawdza wynik.", "Nie można potwierdzić rejestracji.", "Zarejestrowano.", "Poproszono o anulowanie.", "Przygotowanie zatrzymane."],
  cs: ["Osobní písma", "Zobrazí soukromou registraci, provede ji jednou se zvláštním souhlasem, zruší ji nebo ověří výsledek.", "Registraci nelze potvrdit.", "Registrováno.", "Požadováno zrušení.", "Příprava zastavena."],
  nl: ["Persoonlijke lettertypen", "Toont de privéregistratie, voert die één keer uit met aparte toestemming, annuleert die of controleert het resultaat.", "Registratie onzeker.", "Geregistreerd.", "Annulering aangevraagd.", "Voorbereiding gestopt."],
  sv: ["Personliga teckensnitt", "Visar privat registrering, utför den en gång med separat godkännande, avbryter eller kontrollerar resultatet.", "Registreringen är oklar.", "Registrerat.", "Avbrott begärt.", "Förberedelsen stoppad."],
  no: ["Personlige skrifter", "Viser privat registrering, utfører den én gang med egen godkjenning, avbryter eller sjekker resultatet.", "Registrering ukjent.", "Registrert.", "Avbrudd forespurt.", "Forberedelsen stoppet."],
  da: ["Personlige skrifttyper", "Viser privat registrering, udfører den én gang med særskilt godkendelse, annullerer eller tjekker resultatet.", "Registrering ukendt.", "Registreret.", "Annullering anmodet.", "Forberedelsen stoppet."],
  fi: ["Omat fontit", "Näyttää yksityisen rekisteröinnin, suorittaa sen kerran erillisellä luvalla, peruu sen tai tarkistaa tuloksen.", "Rekisteröintiä ei voi vahvistaa.", "Rekisteröity.", "Peruutusta pyydetty.", "Valmistelu pysäytetty."],
} as const;

export const personalFontToolDescriptions = {
  en: "search finds fonts by name or GitHub owner/repo. select checks a zero-based index and Fontsource subset. confirm registers privately with the latest reference and digest. result returns fontIds for rendering.",
  ja: "search で書体名か GitHub の所有者/リポジトリを検索。select で 0 から始まる番号と Fontsource の subset を指定して検査します。最新の reference と digest で confirm を実行すると自分用に登録し、result で変換用の fontIds を確認できます。",
  "zh-CN": "search 按字体名称或 GitHub 所有者/仓库搜索。select 按从 0 开始的序号及 Fontsource 的 subset 检查。confirm 用最新的 reference 和 digest 私人注册，result 返回转换用的 fontIds。",
  ko: "search로 글꼴 이름이나 GitHub 소유자/저장소를 검색합니다. select는 0부터 시작하는 번호와 Fontsource의 subset으로 검사합니다. confirm은 최신 reference와 digest로 개인용으로 등록하고 result는 변환용 fontIds를 반환합니다.",
  es: "search busca por nombre o propietario/repositorio de GitHub. select comprueba el índice desde 0 y el subset de Fontsource. confirm registra para uso personal con los últimos reference y digest. result devuelve fontIds para convertir.",
  pt: "search pesquisa por nome ou proprietário/repositório do GitHub. select verifica o índice a partir de 0 e o subset do Fontsource. confirm regista para uso pessoal com os últimos reference e digest. result devolve fontIds para a conversão.",
  fr: "search cherche par nom ou propriétaire/dépôt GitHub. select vérifie l’indice à partir de 0 et le subset de Fontsource. confirm enregistre pour un usage privé avec les derniers reference et digest. result renvoie les fontIds pour la conversion.",
  de: "search sucht nach Namen oder GitHub-Inhaber/Repository. select prüft den Index ab 0 und bei Fontsource das subset. confirm registriert mit den neuesten Werten für reference und digest zum privaten Gebrauch. result liefert fontIds für die Konvertierung.",
  it: "search cerca per nome o proprietario/repository GitHub. select verifica l’indice da 0 e il subset di Fontsource. confirm registra per uso personale con gli ultimi reference e digest. result restituisce fontIds per la conversione.",
  ru: "search ищет по имени или паре владелец/репозиторий GitHub. select проверяет шрифт по индексу от 0 и subset для Fontsource. confirm регистрирует для личного пользования по последним reference и digest. result возвращает fontIds для преобразования.",
  tr: "search ada veya GitHub sahibi/deposuna göre arar. select 0’dan başlayan dizin ve Fontsource için subset ile yazı tipini denetler. confirm son reference ve digest ile kişisel kullanım için kaydeder. result dönüştürme için fontIds döndürür.",
  pl: "search wyszukuje po nazwie lub parze właściciel/repozytorium GitHub. select sprawdza indeks od 0 i subset dla Fontsource. confirm rejestruje do użytku prywatnego z ostatnimi reference i digest. result zwraca fontIds do konwersji.",
  cs: "search hledá podle názvu nebo dvojice vlastník/repozitář GitHubu. select ověří písmo podle indexu od 0 a subset pro Fontsource. confirm registruje pro osobní použití s posledními reference a digest. result vrátí fontIds pro převod.",
  nl: "search zoekt op naam of GitHub-eigenaar/repository. select controleert de index vanaf 0 en de subset voor Fontsource. confirm registreert voor privégebruik met de laatste reference en digest. result geeft fontIds voor de conversie.",
  sv: "search söker efter namn eller ägare/arkiv på GitHub. select kontrollerar index från 0 och subset för Fontsource. confirm registrerar för eget bruk med senaste reference och digest. result ger fontIds för konvertering.",
  no: "search søker etter navn eller eier/kodelager på GitHub. select sjekker indeks fra 0 og subset for Fontsource. confirm registrerer for privat bruk med siste reference og digest. result gir fontIds for konvertering.",
  da: "search søger efter navn eller ejer/lager på GitHub. select kontrollerer indeks fra 0 og subset for Fontsource. confirm registrerer til eget brug med seneste reference og digest. result giver fontIds til konvertering.",
  fi: "search hakee nimellä tai GitHubin omistaja/tietovarasto-parilla. select tarkistaa fontin indeksin (alkaen 0) ja Fontsource-palvelun subset-arvon mukaan. confirm rekisteröi omaan käyttöön uusimmilla reference- ja digest-arvoilla. result palauttaa fontIds-tunnisteet muunnosta varten.",
} as const satisfies Record<keyof typeof personalFontToolText, string>;
