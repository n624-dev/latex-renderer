import type { DisplayLocale } from "@latex-renderer/shared/locale";

type Prompt = readonly [title: string, confirmation?: string];
const english = {
  "api-keys get": ["Choose an API key to view"],
  "api-keys rotate": [
    "Choose an API key to replace",
    "This will replace the API key {target}. This cannot be undone.",
  ],
  "api-keys revoke": [
    "Choose an API key to revoke",
    "This will revoke the API key {target}. This cannot be undone.",
  ],
  "api-keys create": [
    "Choose a service account for the new API key",
    "This will issue the API key {target}.",
  ],
  "service-accounts create": [
    "Choose an owner for the new service account",
    "This will create the service account {target}.",
  ],
  "users get": ["Choose a user to view"],
  "users enable": [
    "Choose an account to enable",
    "This will enable the account {target}.",
  ],
  "users disable": [
    "Choose an account to disable",
    "This will disable the account {target}.",
  ],
  "users update": [
    "Choose an account to edit",
    "This will update the account {target}.",
  ],
  "users set-password": [
    "Choose a user whose password you want to change",
    "This will change the password for {target} and end all active sessions.",
  ],
  "users unlink-identity": [
    "Choose a user to unlink an external sign-in from",
    "This will unlink the following external sign-in from {target}. This cannot be undone.",
  ],
  identity: ["Choose the external sign-in to unlink"],
  "users requests approve": [
    "Choose a request to approve",
    "This will approve the request {target}.",
  ],
  "users requests decline": [
    "Choose a request to decline",
    "This will decline the request {target}. This cannot be undone.",
  ],
  "service-accounts get": ["Choose a service account to view"],
  "service-accounts delete": [
    "Choose a service account to disable and revoke all its keys",
    "This will disable the service account {target} and revoke all its keys. This cannot be undone.",
  ],
  "jobs get": ["Choose a job to view"],
  "jobs download": ["Choose a job to download"],
  "jobs cancel": [
    "Choose a job to cancel",
    "This will cancel the job {target}. This cannot be undone.",
  ],
  "jobs delete": [
    "Choose a job to delete",
    "This will delete the job {target}. This cannot be undone.",
  ],
  "jobs retry": [
    "Choose a job to retry",
    "This will run the job {target} again.",
  ],
  "jobs retry-svg": [
    "Choose a job to retry SVG generation for",
    "This will retry SVG generation for {target}.",
  ],
  "sources get": ["Choose a source to view"],
  "sources download": ["Choose a source to download"],
  "sources delete": [
    "Choose a source to delete",
    "This will delete the source {target}. This cannot be undone.",
  ],
  "sources render": [
    "Choose a source to render",
    "This will render the source {target}.",
  ],
  "sources reference": [
    "Choose a source for a temporary reference",
    "This will issue a temporary reference to {target}.",
  ],
  "sources create": [
    "Choose a key to register the source with",
    "This will register the source {target}.",
  ],
  "render render": ["Choose a key to render the source with"],
  "render reference": ["Choose a key for the source reference"],
  "notifications get": ["Choose a notification to read"],
  "notifications seen": [
    "Choose a notification to mark as seen for everyone",
    "This will mark the notification {target} as seen for everyone.",
  ],
  "ticket-keys revoke": [
    "Choose a ticket signing key to revoke",
    "This will revoke the ticket signing key {target}. This cannot be undone.",
  ],
  "system set-font-updates": [
    "Choose a font to change update settings for",
    "This will change the update settings for {target}.",
  ],
  "tex operation": ["Choose a TeX operation to inspect"],
  "users approve": ["Choose a user to link to the request"],
  "users filter": ["Choose a user to filter by"],
  "service-accounts filter": ["Choose a service account to filter by"],
  "sources filter": ["Choose a source to filter by"],
} as const;
type Catalog = {
  [K in keyof typeof english]: (typeof english)[K] extends readonly [
    string,
    string,
  ]
    ? readonly [title: string, confirmation: string]
    : readonly [title: string];
};
export const pickerMessages: Record<DisplayLocale, Catalog> = {
  en: english,
  ja: {
    "api-keys get": ["詳細を見るAPIキーを選んでください"],
    "api-keys rotate": [
      "交換するAPIキーを選んでください",
      "{target}のAPIキーを交換します。元に戻せません。",
    ],
    "api-keys revoke": [
      "失効させるAPIキーを選んでください",
      "{target}のAPIキーを失効させます。元に戻せません。",
    ],
    "api-keys create": [
      "APIキーを発行するサービスアカウントを選んでください",
      "APIキー「{target}」を発行します。",
    ],
    "service-accounts create": [
      "新しいサービスアカウントの所有者を選んでください",
      "サービスアカウント「{target}」を作成します。",
    ],
    "users get": ["詳細を見るユーザーを選んでください"],
    "users enable": [
      "有効にするアカウントを選んでください",
      "{target}のアカウントを有効にします。",
    ],
    "users disable": [
      "無効にするアカウントを選んでください",
      "{target}のアカウントを無効にします。",
    ],
    "users update": [
      "編集するアカウントを選んでください",
      "{target}のアカウント情報を更新します。",
    ],
    "users set-password": [
      "パスワードを変更するユーザーを選んでください",
      "{target}のパスワードを変更し、すべてのセッションを終了します。",
    ],
    "users unlink-identity": [
      "外部ログインの連携を解除するユーザーを選んでください",
      "{target}と次の外部ログインの連携を解除します。元に戻せません。",
    ],
    identity: ["連携を解除する外部ログインを選んでください"],
    "users requests approve": [
      "承認する利用申請を選んでください",
      "{target}の利用申請を承認します。",
    ],
    "users requests decline": [
      "却下する利用申請を選んでください",
      "{target}の利用申請を却下します。元に戻せません。",
    ],
    "service-accounts get": ["詳細を見るサービスアカウントを選んでください"],
    "service-accounts delete": [
      "無効にして全キーを失効させるサービスアカウントを選んでください",
      "サービスアカウント「{target}」を無効にし、すべてのキーを失効させます。元に戻せません。",
    ],
    "jobs get": ["詳細を見るジョブを選んでください"],
    "jobs download": ["ダウンロードするジョブを選んでください"],
    "jobs cancel": [
      "中止するジョブを選んでください",
      "{target}のジョブを中止します。元に戻せません。",
    ],
    "jobs delete": [
      "削除するジョブを選んでください",
      "{target}のジョブを削除します。元に戻せません。",
    ],
    "jobs retry": [
      "再実行するジョブを選んでください",
      "{target}のジョブを再実行します。",
    ],
    "jobs retry-svg": [
      "SVGの生成を再試行するジョブを選んでください",
      "{target}のSVG生成を再試行します。",
    ],
    "sources get": ["詳細を見るソースを選んでください"],
    "sources download": ["ダウンロードするソースを選んでください"],
    "sources delete": [
      "削除するソースを選んでください",
      "{target}のソースを削除します。元に戻せません。",
    ],
    "sources render": [
      "描画するソースを選んでください",
      "{target}のソースを描画します。",
    ],
    "sources reference": [
      "一時参照を発行するソースを選んでください",
      "{target}の一時参照を発行します。",
    ],
    "sources create": [
      "ソースの登録に使うキーを選んでください",
      "ソース「{target}」を登録します。",
    ],
    "render render": ["描画に使うキーを選んでください"],
    "render reference": ["ソースの一時参照に使うキーを選んでください"],
    "notifications get": ["読む通知を選んでください"],
    "notifications seen": [
      "全員の既読にする通知を選んでください",
      "通知「{target}」を全員の既読にします。",
    ],
    "ticket-keys revoke": [
      "失効させるチケット署名鍵を選んでください",
      "チケット署名鍵「{target}」を失効させます。元に戻せません。",
    ],
    "system set-font-updates": [
      "更新設定を変更するフォントを選んでください",
      "{target}の更新設定を変更します。",
    ],
    "tex operation": ["詳細を見るTeX操作を選んでください"],
    "users approve": ["申請に関連付けるユーザーを選んでください"],
    "users filter": ["絞り込みに使うユーザーを選んでください"],
    "service-accounts filter": [
      "絞り込みに使うサービスアカウントを選んでください",
    ],
    "sources filter": ["絞り込みに使うソースを選んでください"],
  },
  "zh-CN": {
    "api-keys get": ["请选择要查看的 API 密钥"],
    "api-keys rotate": [
      "请选择要更换的 API 密钥",
      "将更换 API 密钥 {target}。无法撤销。",
    ],
    "api-keys revoke": [
      "请选择要吊销的 API 密钥",
      "将吊销 API 密钥 {target}。无法撤销。",
    ],
    "api-keys create": [
      "请选择要签发 API 密钥的服务账号",
      "将签发 API 密钥 {target}。",
    ],
    "service-accounts create": [
      "请选择新服务账号的所有者",
      "将创建服务账号 {target}。",
    ],
    "users get": ["请选择要查看的用户"],
    "users enable": ["请选择要启用的账号", "将启用账号 {target}。"],
    "users disable": ["请选择要停用的账号", "将停用账号 {target}。"],
    "users update": ["请选择要编辑的账号", "将更新账号 {target}。"],
    "users set-password": [
      "请选择要更改密码的用户",
      "将更改 {target} 的密码并结束所有会话。",
    ],
    "users unlink-identity": [
      "请选择要解除外部登录关联的用户",
      "将解除 {target} 与以下外部登录的关联。无法撤销。",
    ],
    identity: ["请选择要解除关联的外部登录"],
    "users requests approve": ["请选择要批准的申请", "将批准申请 {target}。"],
    "users requests decline": [
      "请选择要拒绝的申请",
      "将拒绝申请 {target}。无法撤销。",
    ],
    "service-accounts get": ["请选择要查看的服务账号"],
    "service-accounts delete": [
      "请选择要停用并吊销其所有密钥的服务账号",
      "将停用服务账号 {target} 并吊销其所有密钥。无法撤销。",
    ],
    "jobs get": ["请选择要查看的任务"],
    "jobs download": ["请选择要下载的任务"],
    "jobs cancel": ["请选择要取消的任务", "将取消任务 {target}。无法撤销。"],
    "jobs delete": ["请选择要删除的任务", "将删除任务 {target}。无法撤销。"],
    "jobs retry": ["请选择要重新运行的任务", "将重新运行任务 {target}。"],
    "jobs retry-svg": [
      "请选择要重新生成 SVG 的任务",
      "将为 {target} 重新生成 SVG。",
    ],
    "sources get": ["请选择要查看的源文件"],
    "sources download": ["请选择要下载的源文件"],
    "sources delete": [
      "请选择要删除的源文件",
      "将删除源文件 {target}。无法撤销。",
    ],
    "sources render": ["请选择要渲染的源文件", "将渲染源文件 {target}。"],
    "sources reference": [
      "请选择要创建临时引用的源文件",
      "将为 {target} 创建临时引用。",
    ],
    "sources create": ["请选择注册源文件所用的密钥", "将注册源文件 {target}。"],
    "render render": ["请选择渲染所用的密钥"],
    "render reference": ["请选择引用源文件所用的密钥"],
    "notifications get": ["请选择要阅读的通知"],
    "notifications seen": [
      "请选择要为所有人标为已读的通知",
      "将为所有人把通知 {target} 标为已读。",
    ],
    "ticket-keys revoke": [
      "请选择要吊销的票据签名密钥",
      "将吊销票据签名密钥 {target}。无法撤销。",
    ],
    "system set-font-updates": [
      "请选择要更改更新设置的字体",
      "将更改 {target} 的更新设置。",
    ],
    "tex operation": ["请选择要查看的 TeX 操作"],
    "users approve": ["请选择要关联申请的用户"],
    "users filter": ["请选择用于筛选的用户"],
    "service-accounts filter": ["请选择用于筛选的服务账号"],
    "sources filter": ["请选择用于筛选的源文件"],
  },
  ko: {
    "api-keys get": ["조회할 API 키를 선택하세요"],
    "api-keys rotate": [
      "교체할 API 키를 선택하세요",
      "API 키 {target} 교체를 진행합니다. 되돌릴 수 없습니다.",
    ],
    "api-keys revoke": [
      "폐기할 API 키를 선택하세요",
      "API 키 {target} 폐기를 진행합니다. 되돌릴 수 없습니다.",
    ],
    "api-keys create": [
      "API 키를 발급할 서비스 계정을 선택하세요",
      "API 키 ‘{target}’을 발급합니다.",
    ],
    "service-accounts create": [
      "새 서비스 계정의 소유자를 선택하세요",
      "서비스 계정 ‘{target}’을 만듭니다.",
    ],
    "users get": ["조회할 사용자를 선택하세요"],
    "users enable": [
      "활성화할 계정을 선택하세요",
      "{target} 계정을 활성화합니다.",
    ],
    "users disable": [
      "비활성화할 계정을 선택하세요",
      "{target} 계정을 비활성화합니다.",
    ],
    "users update": ["수정할 계정을 선택하세요", "{target} 계정을 수정합니다."],
    "users set-password": [
      "비밀번호를 변경할 사용자를 선택하세요",
      "{target} 사용자의 비밀번호를 변경하고 모든 세션을 종료합니다.",
    ],
    "users unlink-identity": [
      "외부 로그인 연결을 해제할 사용자를 선택하세요",
      "{target} 사용자의 다음 외부 로그인 연결을 해제합니다. 되돌릴 수 없습니다.",
    ],
    identity: ["연결을 해제할 외부 로그인을 선택하세요"],
    "users requests approve": [
      "승인할 요청을 선택하세요",
      "{target} 요청을 승인합니다.",
    ],
    "users requests decline": [
      "거절할 요청을 선택하세요",
      "{target} 요청을 거절합니다. 되돌릴 수 없습니다.",
    ],
    "service-accounts get": ["조회할 서비스 계정을 선택하세요"],
    "service-accounts delete": [
      "비활성화하고 모든 키를 폐기할 서비스 계정을 선택하세요",
      "{target} 서비스 계정을 비활성화하고 모든 키를 폐기합니다. 되돌릴 수 없습니다.",
    ],
    "jobs get": ["조회할 작업을 선택하세요"],
    "jobs download": ["다운로드할 작업을 선택하세요"],
    "jobs cancel": [
      "취소할 작업을 선택하세요",
      "{target} 작업을 취소합니다. 되돌릴 수 없습니다.",
    ],
    "jobs delete": [
      "삭제할 작업을 선택하세요",
      "{target} 작업을 삭제합니다. 되돌릴 수 없습니다.",
    ],
    "jobs retry": [
      "다시 실행할 작업을 선택하세요",
      "{target} 작업을 다시 실행합니다.",
    ],
    "jobs retry-svg": [
      "SVG 생성을 다시 시도할 작업을 선택하세요",
      "{target} 작업의 SVG 생성을 다시 시도합니다.",
    ],
    "sources get": ["조회할 소스를 선택하세요"],
    "sources download": ["다운로드할 소스를 선택하세요"],
    "sources delete": [
      "삭제할 소스를 선택하세요",
      "{target} 소스를 삭제합니다. 되돌릴 수 없습니다.",
    ],
    "sources render": [
      "렌더링할 소스를 선택하세요",
      "{target} 소스를 렌더링합니다.",
    ],
    "sources reference": [
      "임시 참조를 발급할 소스를 선택하세요",
      "{target} 소스의 임시 참조를 발급합니다.",
    ],
    "sources create": [
      "소스 등록에 사용할 키를 선택하세요",
      "{target} 소스를 등록합니다.",
    ],
    "render render": ["렌더링에 사용할 키를 선택하세요"],
    "render reference": ["소스 참조에 사용할 키를 선택하세요"],
    "notifications get": ["읽을 알림을 선택하세요"],
    "notifications seen": [
      "모두에게 읽음으로 표시할 알림을 선택하세요",
      "{target} 알림을 모두에게 읽음으로 표시합니다.",
    ],
    "ticket-keys revoke": [
      "폐기할 티켓 서명 키를 선택하세요",
      "{target} 티켓 서명 키를 폐기합니다. 되돌릴 수 없습니다.",
    ],
    "system set-font-updates": [
      "업데이트 설정을 변경할 글꼴을 선택하세요",
      "{target} 글꼴의 업데이트 설정을 변경합니다.",
    ],
    "tex operation": ["조회할 TeX 작업을 선택하세요"],
    "users approve": ["요청에 연결할 사용자를 선택하세요"],
    "users filter": ["필터링할 사용자를 선택하세요"],
    "service-accounts filter": ["필터링할 서비스 계정을 선택하세요"],
    "sources filter": ["필터링할 소스를 선택하세요"],
  },
  es: {
    "api-keys get": ["Elige la clave API que quieres consultar"],
    "api-keys rotate": [
      "Elige la clave API que quieres sustituir",
      "Se sustituirá la clave API {target}. No se puede deshacer.",
    ],
    "api-keys revoke": [
      "Elige la clave API que quieres revocar",
      "Se revocará la clave API {target}. No se puede deshacer.",
    ],
    "api-keys create": [
      "Elige la cuenta de servicio para la nueva clave API",
      "Se emitirá la clave API {target}.",
    ],
    "service-accounts create": [
      "Elige el propietario de la nueva cuenta de servicio",
      "Se creará la cuenta de servicio {target}.",
    ],
    "users get": ["Elige el usuario que quieres consultar"],
    "users enable": [
      "Elige la cuenta que quieres activar",
      "Se activará la cuenta {target}.",
    ],
    "users disable": [
      "Elige la cuenta que quieres desactivar",
      "Se desactivará la cuenta {target}.",
    ],
    "users update": [
      "Elige la cuenta que quieres editar",
      "Se actualizará la cuenta {target}.",
    ],
    "users set-password": [
      "Elige el usuario cuya contraseña quieres cambiar",
      "Se cambiará la contraseña de {target} y se cerrarán todas sus sesiones.",
    ],
    "users unlink-identity": [
      "Elige el usuario del que quieres desvincular un acceso externo",
      "Se desvinculará de {target} el siguiente acceso externo. No se puede deshacer.",
    ],
    identity: ["Elige el acceso externo que quieres desvincular"],
    "users requests approve": [
      "Elige la solicitud que quieres aprobar",
      "Se aprobará la solicitud {target}.",
    ],
    "users requests decline": [
      "Elige la solicitud que quieres rechazar",
      "Se rechazará la solicitud {target}. No se puede deshacer.",
    ],
    "service-accounts get": [
      "Elige la cuenta de servicio que quieres consultar",
    ],
    "service-accounts delete": [
      "Elige la cuenta de servicio que quieres desactivar y cuyas claves quieres revocar",
      "Se desactivará la cuenta de servicio {target} y se revocarán todas sus claves. No se puede deshacer.",
    ],
    "jobs get": ["Elige el trabajo que quieres consultar"],
    "jobs download": ["Elige el trabajo que quieres descargar"],
    "jobs cancel": [
      "Elige el trabajo que quieres cancelar",
      "Se cancelará el trabajo {target}. No se puede deshacer.",
    ],
    "jobs delete": [
      "Elige el trabajo que quieres eliminar",
      "Se eliminará el trabajo {target}. No se puede deshacer.",
    ],
    "jobs retry": [
      "Elige el trabajo que quieres repetir",
      "Se repetirá el trabajo {target}.",
    ],
    "jobs retry-svg": [
      "Elige el trabajo para volver a generar el SVG",
      "Se volverá a generar el SVG de {target}.",
    ],
    "sources get": ["Elige la fuente que quieres consultar"],
    "sources download": ["Elige la fuente que quieres descargar"],
    "sources delete": [
      "Elige la fuente que quieres eliminar",
      "Se eliminará la fuente {target}. No se puede deshacer.",
    ],
    "sources render": [
      "Elige la fuente que quieres renderizar",
      "Se renderizará la fuente {target}.",
    ],
    "sources reference": [
      "Elige la fuente para la referencia temporal",
      "Se emitirá una referencia temporal a {target}.",
    ],
    "sources create": [
      "Elige la clave para registrar la fuente",
      "Se registrará la fuente {target}.",
    ],
    "render render": ["Elige la clave para renderizar la fuente"],
    "render reference": ["Elige la clave para la referencia a la fuente"],
    "notifications get": ["Elige la notificación que quieres leer"],
    "notifications seen": [
      "Elige la notificación que quieres marcar como leída para todos",
      "La notificación {target} se marcará como leída para todos.",
    ],
    "ticket-keys revoke": [
      "Elige la clave de firma de tickets que quieres revocar",
      "Se revocará la clave de firma de tickets {target}. No se puede deshacer.",
    ],
    "system set-font-updates": [
      "Elige la tipografía cuyas actualizaciones quieres configurar",
      "Se cambiará la configuración de actualización de {target}.",
    ],
    "tex operation": ["Elige la operación de TeX que quieres consultar"],
    "users approve": ["Elige el usuario que quieres vincular a la solicitud"],
    "users filter": ["Elige el usuario por el que quieres filtrar"],
    "service-accounts filter": [
      "Elige la cuenta de servicio por la que quieres filtrar",
    ],
    "sources filter": ["Elige la fuente por la que quieres filtrar"],
  },
  pt: {
    "api-keys get": ["Escolha a chave de API que deseja consultar"],
    "api-keys rotate": [
      "Escolha a chave de API que deseja substituir",
      "A chave de API {target} será substituída. Não é possível desfazer.",
    ],
    "api-keys revoke": [
      "Escolha a chave de API que deseja revogar",
      "A chave de API {target} será revogada. Não é possível desfazer.",
    ],
    "api-keys create": [
      "Escolha a conta de serviço para a nova chave de API",
      "A chave de API {target} será emitida.",
    ],
    "service-accounts create": [
      "Escolha o proprietário da nova conta de serviço",
      "A conta de serviço {target} será criada.",
    ],
    "users get": ["Escolha o usuário que deseja consultar"],
    "users enable": [
      "Escolha a conta que deseja ativar",
      "A conta {target} será ativada.",
    ],
    "users disable": [
      "Escolha a conta que deseja desativar",
      "A conta {target} será desativada.",
    ],
    "users update": [
      "Escolha a conta que deseja editar",
      "A conta {target} será atualizada.",
    ],
    "users set-password": [
      "Escolha o usuário cuja senha deseja alterar",
      "A senha de {target} será alterada e todas as suas sessões serão encerradas.",
    ],
    "users unlink-identity": [
      "Escolha o usuário do qual deseja desvincular um login externo",
      "O login externo a seguir será desvinculado de {target}. Não é possível desfazer.",
    ],
    identity: ["Escolha o login externo que deseja desvincular"],
    "users requests approve": [
      "Escolha a solicitação que deseja aprovar",
      "A solicitação {target} será aprovada.",
    ],
    "users requests decline": [
      "Escolha a solicitação que deseja recusar",
      "A solicitação {target} será recusada. Não é possível desfazer.",
    ],
    "service-accounts get": ["Escolha a conta de serviço que deseja consultar"],
    "service-accounts delete": [
      "Escolha a conta de serviço que deseja desativar e cujas chaves deseja revogar",
      "A conta de serviço {target} será desativada e todas as suas chaves serão revogadas. Não é possível desfazer.",
    ],
    "jobs get": ["Escolha a tarefa que deseja consultar"],
    "jobs download": ["Escolha a tarefa que deseja baixar"],
    "jobs cancel": [
      "Escolha a tarefa que deseja cancelar",
      "A tarefa {target} será cancelada. Não é possível desfazer.",
    ],
    "jobs delete": [
      "Escolha a tarefa que deseja excluir",
      "A tarefa {target} será excluída. Não é possível desfazer.",
    ],
    "jobs retry": [
      "Escolha a tarefa que deseja repetir",
      "A tarefa {target} será executada novamente.",
    ],
    "jobs retry-svg": [
      "Escolha a tarefa para gerar o SVG novamente",
      "O SVG de {target} será gerado novamente.",
    ],
    "sources get": ["Escolha o arquivo de origem que deseja consultar"],
    "sources download": ["Escolha o arquivo de origem que deseja baixar"],
    "sources delete": [
      "Escolha o arquivo de origem que deseja excluir",
      "O arquivo de origem {target} será excluído. Não é possível desfazer.",
    ],
    "sources render": [
      "Escolha o arquivo de origem que deseja renderizar",
      "O arquivo de origem {target} será renderizado.",
    ],
    "sources reference": [
      "Escolha o arquivo de origem para a referência temporária",
      "Será emitida uma referência temporária a {target}.",
    ],
    "sources create": [
      "Escolha a chave para registrar o arquivo de origem",
      "O arquivo de origem {target} será registrado.",
    ],
    "render render": ["Escolha a chave para renderizar o arquivo"],
    "render reference": ["Escolha a chave para a referência ao arquivo"],
    "notifications get": ["Escolha a notificação que deseja ler"],
    "notifications seen": [
      "Escolha a notificação que deseja marcar como lida para todos",
      "A notificação {target} será marcada como lida para todos.",
    ],
    "ticket-keys revoke": [
      "Escolha a chave de assinatura de tíquetes que deseja revogar",
      "A chave de assinatura de tíquetes {target} será revogada. Não é possível desfazer.",
    ],
    "system set-font-updates": [
      "Escolha a fonte cujas atualizações deseja configurar",
      "As configurações de atualização de {target} serão alteradas.",
    ],
    "tex operation": ["Escolha a operação do TeX que deseja consultar"],
    "users approve": ["Escolha o usuário que deseja vincular à solicitação"],
    "users filter": ["Escolha o usuário para filtrar os resultados"],
    "service-accounts filter": [
      "Escolha a conta de serviço para filtrar os resultados",
    ],
    "sources filter": [
      "Escolha o arquivo de origem para filtrar os resultados",
    ],
  },
  fr: {
    "api-keys get": ["Choisissez la clé API à consulter"],
    "api-keys rotate": [
      "Choisissez la clé API à remplacer",
      "La clé API {target} sera remplacée. Cette action est irréversible.",
    ],
    "api-keys revoke": [
      "Choisissez la clé API à révoquer",
      "La clé API {target} sera révoquée. Cette action est irréversible.",
    ],
    "api-keys create": [
      "Choisissez le compte de service pour la nouvelle clé API",
      "La clé API {target} sera émise.",
    ],
    "service-accounts create": [
      "Choisissez le propriétaire du nouveau compte de service",
      "Le compte de service {target} sera créé.",
    ],
    "users get": ["Choisissez l’utilisateur à consulter"],
    "users enable": [
      "Choisissez le compte à activer",
      "Le compte {target} sera activé.",
    ],
    "users disable": [
      "Choisissez le compte à désactiver",
      "Le compte {target} sera désactivé.",
    ],
    "users update": [
      "Choisissez le compte à modifier",
      "Le compte {target} sera mis à jour.",
    ],
    "users set-password": [
      "Choisissez l’utilisateur dont vous souhaitez modifier le mot de passe",
      "Le mot de passe de {target} sera modifié et toutes ses sessions seront fermées.",
    ],
    "users unlink-identity": [
      "Choisissez l’utilisateur dont vous souhaitez dissocier une connexion externe",
      "La connexion externe suivante sera dissociée de {target}. Cette action est irréversible.",
    ],
    identity: ["Choisissez la connexion externe à dissocier"],
    "users requests approve": [
      "Choisissez la demande à approuver",
      "La demande {target} sera approuvée.",
    ],
    "users requests decline": [
      "Choisissez la demande à refuser",
      "La demande {target} sera refusée. Cette action est irréversible.",
    ],
    "service-accounts get": ["Choisissez le compte de service à consulter"],
    "service-accounts delete": [
      "Choisissez le compte de service à désactiver en révoquant toutes ses clés",
      "Le compte de service {target} sera désactivé et toutes ses clés seront révoquées. Cette action est irréversible.",
    ],
    "jobs get": ["Choisissez la tâche à consulter"],
    "jobs download": ["Choisissez la tâche à télécharger"],
    "jobs cancel": [
      "Choisissez la tâche à annuler",
      "La tâche {target} sera annulée. Cette action est irréversible.",
    ],
    "jobs delete": [
      "Choisissez la tâche à supprimer",
      "La tâche {target} sera supprimée. Cette action est irréversible.",
    ],
    "jobs retry": [
      "Choisissez la tâche à relancer",
      "La tâche {target} sera relancée.",
    ],
    "jobs retry-svg": [
      "Choisissez la tâche pour laquelle régénérer le SVG",
      "La génération du SVG de {target} sera relancée.",
    ],
    "sources get": ["Choisissez la source à consulter"],
    "sources download": ["Choisissez la source à télécharger"],
    "sources delete": [
      "Choisissez la source à supprimer",
      "La source {target} sera supprimée. Cette action est irréversible.",
    ],
    "sources render": [
      "Choisissez la source à traiter",
      "Le rendu de la source {target} sera lancé.",
    ],
    "sources reference": [
      "Choisissez la source pour la référence temporaire",
      "Une référence temporaire à {target} sera créée.",
    ],
    "sources create": [
      "Choisissez la clé pour enregistrer la source",
      "La source {target} sera enregistrée.",
    ],
    "render render": ["Choisissez la clé pour le rendu"],
    "render reference": ["Choisissez la clé pour la référence à la source"],
    "notifications get": ["Choisissez la notification à lire"],
    "notifications seen": [
      "Choisissez la notification à marquer comme lue pour tous",
      "La notification {target} sera marquée comme lue pour tous.",
    ],
    "ticket-keys revoke": [
      "Choisissez la clé de signature des tickets à révoquer",
      "La clé de signature des tickets {target} sera révoquée. Cette action est irréversible.",
    ],
    "system set-font-updates": [
      "Choisissez la police dont vous souhaitez configurer les mises à jour",
      "Les paramètres de mise à jour de {target} seront modifiés.",
    ],
    "tex operation": ["Choisissez l’opération TeX à consulter"],
    "users approve": ["Choisissez l’utilisateur à associer à la demande"],
    "users filter": ["Choisissez l’utilisateur à utiliser comme filtre"],
    "service-accounts filter": [
      "Choisissez le compte de service à utiliser comme filtre",
    ],
    "sources filter": ["Choisissez la source à utiliser comme filtre"],
  },
  de: {
    "api-keys get": ["Wählen Sie den API-Schlüssel zum Anzeigen"],
    "api-keys rotate": [
      "Wählen Sie den API-Schlüssel zum Ersetzen",
      "Der API-Schlüssel {target} wird ersetzt. Dies kann nicht rückgängig gemacht werden.",
    ],
    "api-keys revoke": [
      "Wählen Sie den API-Schlüssel zum Widerrufen",
      "Der API-Schlüssel {target} wird widerrufen. Dies kann nicht rückgängig gemacht werden.",
    ],
    "api-keys create": [
      "Wählen Sie das Dienstkonto für den neuen API-Schlüssel",
      "Der API-Schlüssel {target} wird ausgestellt.",
    ],
    "service-accounts create": [
      "Wählen Sie den Besitzer des neuen Dienstkontos",
      "Das Dienstkonto {target} wird erstellt.",
    ],
    "users get": ["Wählen Sie den Benutzer zum Anzeigen"],
    "users enable": [
      "Wählen Sie das Konto zum Aktivieren",
      "Das Konto {target} wird aktiviert.",
    ],
    "users disable": [
      "Wählen Sie das Konto zum Deaktivieren",
      "Das Konto {target} wird deaktiviert.",
    ],
    "users update": [
      "Wählen Sie das Konto zum Bearbeiten",
      "Das Konto {target} wird aktualisiert.",
    ],
    "users set-password": [
      "Wählen Sie den Benutzer für die Passwortänderung",
      "Das Passwort für {target} wird geändert und alle Sitzungen dieses Benutzers werden beendet.",
    ],
    "users unlink-identity": [
      "Wählen Sie den Benutzer, dessen externe Anmeldung Sie trennen möchten",
      "Die folgende externe Anmeldung wird von {target} getrennt. Dies kann nicht rückgängig gemacht werden.",
    ],
    identity: ["Wählen Sie die externe Anmeldung zum Trennen"],
    "users requests approve": [
      "Wählen Sie den Antrag zum Genehmigen",
      "Der Antrag {target} wird genehmigt.",
    ],
    "users requests decline": [
      "Wählen Sie den Antrag zum Ablehnen",
      "Der Antrag {target} wird abgelehnt. Dies kann nicht rückgängig gemacht werden.",
    ],
    "service-accounts get": ["Wählen Sie das Dienstkonto zum Anzeigen"],
    "service-accounts delete": [
      "Wählen Sie das Dienstkonto, das Sie deaktivieren und dessen Schlüssel Sie widerrufen möchten",
      "Das Dienstkonto {target} wird deaktiviert und alle zugehörigen Schlüssel werden widerrufen. Dies kann nicht rückgängig gemacht werden.",
    ],
    "jobs get": ["Wählen Sie den Auftrag zum Anzeigen"],
    "jobs download": ["Wählen Sie den Auftrag zum Herunterladen"],
    "jobs cancel": [
      "Wählen Sie den Auftrag zum Abbrechen",
      "Der Auftrag {target} wird abgebrochen. Dies kann nicht rückgängig gemacht werden.",
    ],
    "jobs delete": [
      "Wählen Sie den Auftrag zum Löschen",
      "Der Auftrag {target} wird gelöscht. Dies kann nicht rückgängig gemacht werden.",
    ],
    "jobs retry": [
      "Wählen Sie den Auftrag zum Wiederholen",
      "Der Auftrag {target} wird erneut ausgeführt.",
    ],
    "jobs retry-svg": [
      "Wählen Sie den Auftrag für die erneute SVG-Erstellung",
      "Die SVG-Erstellung für {target} wird wiederholt.",
    ],
    "sources get": ["Wählen Sie die Quelldatei zum Anzeigen"],
    "sources download": ["Wählen Sie die Quelldatei zum Herunterladen"],
    "sources delete": [
      "Wählen Sie die Quelldatei zum Löschen",
      "Die Quelldatei {target} wird gelöscht. Dies kann nicht rückgängig gemacht werden.",
    ],
    "sources render": [
      "Wählen Sie die Quelldatei zum Rendern",
      "Die Quelldatei {target} wird gerendert.",
    ],
    "sources reference": [
      "Wählen Sie die Quelldatei für den temporären Verweis",
      "Ein temporärer Verweis auf {target} wird erstellt.",
    ],
    "sources create": [
      "Wählen Sie den Schlüssel zum Registrieren der Quelldatei",
      "Die Quelldatei {target} wird registriert.",
    ],
    "render render": ["Wählen Sie den Schlüssel zum Rendern"],
    "render reference": ["Wählen Sie den Schlüssel für den Quellverweis"],
    "notifications get": ["Wählen Sie die Benachrichtigung zum Lesen"],
    "notifications seen": [
      "Wählen Sie die Benachrichtigung, die Sie für alle als gelesen markieren möchten",
      "Die Benachrichtigung {target} wird für alle als gelesen markiert.",
    ],
    "ticket-keys revoke": [
      "Wählen Sie den zu widerrufenden Signaturschlüssel für Tickets",
      "Der Signaturschlüssel {target} für Tickets wird widerrufen. Dies kann nicht rückgängig gemacht werden.",
    ],
    "system set-font-updates": [
      "Wählen Sie die Schriftart für die Update-Einstellungen",
      "Die Update-Einstellungen für {target} werden geändert.",
    ],
    "tex operation": ["Wählen Sie den TeX-Vorgang zum Anzeigen"],
    "users approve": [
      "Wählen Sie den Benutzer für die Verknüpfung mit dem Antrag",
    ],
    "users filter": ["Wählen Sie den Benutzer als Filter"],
    "service-accounts filter": ["Wählen Sie das Dienstkonto als Filter"],
    "sources filter": ["Wählen Sie die Quelldatei als Filter"],
  },
  it: {
    "api-keys get": ["Scegli la chiave API da visualizzare"],
    "api-keys rotate": [
      "Scegli la chiave API da sostituire",
      "La chiave API {target} verrà sostituita. Operazione irreversibile.",
    ],
    "api-keys revoke": [
      "Scegli la chiave API da revocare",
      "La chiave API {target} verrà revocata. Operazione irreversibile.",
    ],
    "api-keys create": [
      "Scegli l’account di servizio per la nuova chiave API",
      "Verrà emessa la chiave API {target}.",
    ],
    "service-accounts create": [
      "Scegli il proprietario del nuovo account di servizio",
      "Verrà creato l’account di servizio {target}.",
    ],
    "users get": ["Scegli l’utente da visualizzare"],
    "users enable": [
      "Scegli l’account da attivare",
      "L’account {target} verrà attivato.",
    ],
    "users disable": [
      "Scegli l’account da disattivare",
      "L’account {target} verrà disattivato.",
    ],
    "users update": [
      "Scegli l’account da modificare",
      "L’account {target} verrà aggiornato.",
    ],
    "users set-password": [
      "Scegli l’utente di cui cambiare la password",
      "La password di {target} verrà cambiata e tutte le sue sessioni verranno chiuse.",
    ],
    "users unlink-identity": [
      "Scegli l’utente da cui scollegare un accesso esterno",
      "Il seguente accesso esterno verrà scollegato da {target}. Operazione irreversibile.",
    ],
    identity: ["Scegli l’accesso esterno da scollegare"],
    "users requests approve": [
      "Scegli la richiesta da approvare",
      "La richiesta {target} verrà approvata.",
    ],
    "users requests decline": [
      "Scegli la richiesta da rifiutare",
      "La richiesta {target} verrà rifiutata. Operazione irreversibile.",
    ],
    "service-accounts get": ["Scegli l’account di servizio da visualizzare"],
    "service-accounts delete": [
      "Scegli l’account di servizio da disattivare revocando tutte le sue chiavi",
      "L’account di servizio {target} verrà disattivato e tutte le sue chiavi verranno revocate. Operazione irreversibile.",
    ],
    "jobs get": ["Scegli il processo da visualizzare"],
    "jobs download": ["Scegli il processo da scaricare"],
    "jobs cancel": [
      "Scegli il processo da annullare",
      "Il processo {target} verrà annullato. Operazione irreversibile.",
    ],
    "jobs delete": [
      "Scegli il processo da eliminare",
      "Il processo {target} verrà eliminato. Operazione irreversibile.",
    ],
    "jobs retry": [
      "Scegli il processo da ripetere",
      "Il processo {target} verrà ripetuto.",
    ],
    "jobs retry-svg": [
      "Scegli il processo per cui rigenerare il file SVG",
      "La generazione SVG per {target} verrà ripetuta.",
    ],
    "sources get": ["Scegli il sorgente da visualizzare"],
    "sources download": ["Scegli il sorgente da scaricare"],
    "sources delete": [
      "Scegli il sorgente da eliminare",
      "Il sorgente {target} verrà eliminato. Operazione irreversibile.",
    ],
    "sources render": [
      "Scegli il sorgente da elaborare",
      "Verrà avviato il rendering di {target}.",
    ],
    "sources reference": [
      "Scegli il sorgente per il riferimento temporaneo",
      "Verrà creato un riferimento temporaneo a {target}.",
    ],
    "sources create": [
      "Scegli la chiave per registrare il sorgente",
      "Il sorgente {target} verrà registrato.",
    ],
    "render render": ["Scegli la chiave per il rendering"],
    "render reference": ["Scegli la chiave per il riferimento al sorgente"],
    "notifications get": ["Scegli la notifica da leggere"],
    "notifications seen": [
      "Scegli la notifica da contrassegnare come letta per tutti",
      "La notifica {target} verrà contrassegnata come letta per tutti.",
    ],
    "ticket-keys revoke": [
      "Scegli la chiave di firma dei ticket da revocare",
      "La chiave di firma dei ticket {target} verrà revocata. Operazione irreversibile.",
    ],
    "system set-font-updates": [
      "Scegli il carattere per cui configurare gli aggiornamenti",
      "Le impostazioni di aggiornamento di {target} verranno modificate.",
    ],
    "tex operation": ["Scegli l’operazione TeX da visualizzare"],
    "users approve": ["Scegli l’utente da collegare alla richiesta"],
    "users filter": ["Scegli l’utente da usare come filtro"],
    "service-accounts filter": [
      "Scegli l’account di servizio da usare come filtro",
    ],
    "sources filter": ["Scegli il sorgente da usare come filtro"],
  },
  ru: {
    "api-keys get": ["Выберите ключ API для просмотра"],
    "api-keys rotate": [
      "Выберите ключ API для замены",
      "Ключ API {target} будет заменён. Отменить это действие нельзя.",
    ],
    "api-keys revoke": [
      "Выберите ключ API для отзыва",
      "Ключ API {target} будет отозван. Отменить это действие нельзя.",
    ],
    "api-keys create": [
      "Выберите сервисный аккаунт для нового ключа API",
      "Будет выпущен ключ API {target}.",
    ],
    "service-accounts create": [
      "Выберите владельца нового сервисного аккаунта",
      "Будет создан сервисный аккаунт {target}.",
    ],
    "users get": ["Выберите пользователя для просмотра"],
    "users enable": [
      "Выберите аккаунт для включения",
      "Аккаунт {target} будет включён.",
    ],
    "users disable": [
      "Выберите аккаунт для отключения",
      "Аккаунт {target} будет отключён.",
    ],
    "users update": [
      "Выберите аккаунт для изменения",
      "Данные аккаунта {target} будут обновлены.",
    ],
    "users set-password": [
      "Выберите пользователя для смены пароля",
      "Пароль пользователя {target} будет изменён, а все его сеансы завершены.",
    ],
    "users unlink-identity": [
      "Выберите пользователя для отвязки внешнего входа",
      "От аккаунта {target} будет отвязан указанный ниже способ входа. Отменить это действие нельзя.",
    ],
    identity: ["Выберите внешний способ входа для отвязки"],
    "users requests approve": [
      "Выберите заявку для одобрения",
      "Заявка {target} будет одобрена.",
    ],
    "users requests decline": [
      "Выберите заявку для отклонения",
      "Заявка {target} будет отклонена. Отменить это действие нельзя.",
    ],
    "service-accounts get": ["Выберите сервисный аккаунт для просмотра"],
    "service-accounts delete": [
      "Выберите сервисный аккаунт для отключения и отзыва всех его ключей",
      "Сервисный аккаунт {target} будет отключён, а все его ключи отозваны. Отменить это действие нельзя.",
    ],
    "jobs get": ["Выберите задание для просмотра"],
    "jobs download": ["Выберите задание для скачивания"],
    "jobs cancel": [
      "Выберите задание для отмены",
      "Задание {target} будет отменено. Отменить это действие нельзя.",
    ],
    "jobs delete": [
      "Выберите задание для удаления",
      "Задание {target} будет удалено. Отменить это действие нельзя.",
    ],
    "jobs retry": [
      "Выберите задание для повторного запуска",
      "Задание {target} будет запущено повторно.",
    ],
    "jobs retry-svg": [
      "Выберите задание для повторного создания SVG",
      "Для {target} будет повторно запущено создание SVG.",
    ],
    "sources get": ["Выберите исходный файл для просмотра"],
    "sources download": ["Выберите исходный файл для скачивания"],
    "sources delete": [
      "Выберите исходный файл для удаления",
      "Исходный файл {target} будет удалён. Отменить это действие нельзя.",
    ],
    "sources render": [
      "Выберите исходный файл для рендеринга",
      "Будет запущен рендеринг файла {target}.",
    ],
    "sources reference": [
      "Выберите исходный файл для временной ссылки",
      "Будет создана временная ссылка на {target}.",
    ],
    "sources create": [
      "Выберите ключ для регистрации исходного файла",
      "Исходный файл {target} будет зарегистрирован.",
    ],
    "render render": ["Выберите ключ для рендеринга"],
    "render reference": ["Выберите ключ для ссылки на исходный файл"],
    "notifications get": ["Выберите уведомление для чтения"],
    "notifications seen": [
      "Выберите уведомление, которое нужно отметить как прочитанное для всех",
      "Уведомление {target} будет отмечено как прочитанное для всех.",
    ],
    "ticket-keys revoke": [
      "Выберите ключ подписи билетов для отзыва",
      "Ключ подписи билетов {target} будет отозван. Отменить это действие нельзя.",
    ],
    "system set-font-updates": [
      "Выберите шрифт для настройки обновлений",
      "Настройки обновления для {target} будут изменены.",
    ],
    "tex operation": ["Выберите операцию TeX для просмотра"],
    "users approve": ["Выберите пользователя для привязки к заявке"],
    "users filter": ["Выберите пользователя для фильтрации"],
    "service-accounts filter": ["Выберите сервисный аккаунт для фильтрации"],
    "sources filter": ["Выберите исходный файл для фильтрации"],
  },
  tr: {
    "api-keys get": ["Görüntülenecek API anahtarını seçin"],
    "api-keys rotate": [
      "Değiştirilecek API anahtarını seçin",
      "{target} adlı API anahtarı değiştirilecek. Bu işlem geri alınamaz.",
    ],
    "api-keys revoke": [
      "İptal edilecek API anahtarını seçin",
      "{target} adlı API anahtarı iptal edilecek. Bu işlem geri alınamaz.",
    ],
    "api-keys create": [
      "Yeni API anahtarı için hizmet hesabını seçin",
      "{target} adlı API anahtarı oluşturulacak.",
    ],
    "service-accounts create": [
      "Yeni hizmet hesabının sahibini seçin",
      "{target} adlı hizmet hesabı oluşturulacak.",
    ],
    "users get": ["Görüntülenecek kullanıcıyı seçin"],
    "users enable": [
      "Etkinleştirilecek hesabı seçin",
      "{target} hesabı etkinleştirilecek.",
    ],
    "users disable": [
      "Devre dışı bırakılacak hesabı seçin",
      "{target} hesabı devre dışı bırakılacak.",
    ],
    "users update": [
      "Düzenlenecek hesabı seçin",
      "{target} hesabı güncellenecek.",
    ],
    "users set-password": [
      "Parolası değiştirilecek kullanıcıyı seçin",
      "{target} kullanıcısının parolası değiştirilecek ve tüm oturumları kapatılacak.",
    ],
    "users unlink-identity": [
      "Harici oturum açma bağlantısı kaldırılacak kullanıcıyı seçin",
      "{target} kullanıcısının aşağıdaki harici oturum açma bağlantısı kaldırılacak. Bu işlem geri alınamaz.",
    ],
    identity: ["Kaldırılacak harici oturum açma bağlantısını seçin"],
    "users requests approve": [
      "Onaylanacak isteği seçin",
      "{target} isteği onaylanacak.",
    ],
    "users requests decline": [
      "Reddedilecek isteği seçin",
      "{target} isteği reddedilecek. Bu işlem geri alınamaz.",
    ],
    "service-accounts get": ["Görüntülenecek hizmet hesabını seçin"],
    "service-accounts delete": [
      "Devre dışı bırakılıp tüm anahtarları iptal edilecek hizmet hesabını seçin",
      "{target} hizmet hesabı devre dışı bırakılacak ve tüm anahtarları iptal edilecek. Bu işlem geri alınamaz.",
    ],
    "jobs get": ["Görüntülenecek işi seçin"],
    "jobs download": ["İndirilecek işi seçin"],
    "jobs cancel": [
      "İptal edilecek işi seçin",
      "{target} işi iptal edilecek. Bu işlem geri alınamaz.",
    ],
    "jobs delete": [
      "Silinecek işi seçin",
      "{target} işi silinecek. Bu işlem geri alınamaz.",
    ],
    "jobs retry": [
      "Yeniden çalıştırılacak işi seçin",
      "{target} işi yeniden çalıştırılacak.",
    ],
    "jobs retry-svg": [
      "SVG oluşturmanın yeniden deneneceği işi seçin",
      "{target} için SVG oluşturma yeniden denenecek.",
    ],
    "sources get": ["Görüntülenecek kaynağı seçin"],
    "sources download": ["İndirilecek kaynağı seçin"],
    "sources delete": [
      "Silinecek kaynağı seçin",
      "{target} kaynağı silinecek. Bu işlem geri alınamaz.",
    ],
    "sources render": [
      "İşlenecek kaynağı seçin",
      "{target} kaynağı işlenecek.",
    ],
    "sources reference": [
      "Geçici başvuru oluşturulacak kaynağı seçin",
      "{target} için geçici başvuru oluşturulacak.",
    ],
    "sources create": [
      "Kaynağı kaydetmek için kullanılacak anahtarı seçin",
      "{target} kaynağı kaydedilecek.",
    ],
    "render render": ["İşleme için kullanılacak anahtarı seçin"],
    "render reference": ["Kaynak başvurusu için kullanılacak anahtarı seçin"],
    "notifications get": ["Okunacak bildirimi seçin"],
    "notifications seen": [
      "Herkes için okundu olarak işaretlenecek bildirimi seçin",
      "{target} bildirimi herkes için okundu olarak işaretlenecek.",
    ],
    "ticket-keys revoke": [
      "İptal edilecek bilet imzalama anahtarını seçin",
      "{target} bilet imzalama anahtarı iptal edilecek. Bu işlem geri alınamaz.",
    ],
    "system set-font-updates": [
      "Güncelleme ayarları değiştirilecek yazı tipini seçin",
      "{target} için güncelleme ayarları değiştirilecek.",
    ],
    "tex operation": ["İncelenecek TeX işlemini seçin"],
    "users approve": ["İstekle ilişkilendirilecek kullanıcıyı seçin"],
    "users filter": ["Filtre için kullanıcıyı seçin"],
    "service-accounts filter": ["Filtre için hizmet hesabını seçin"],
    "sources filter": ["Filtre için kaynağı seçin"],
  },
  pl: {
    "api-keys get": ["Wybierz klucz API do wyświetlenia"],
    "api-keys rotate": [
      "Wybierz klucz API do wymiany",
      "Klucz API {target} zostanie wymieniony. Tej operacji nie można cofnąć.",
    ],
    "api-keys revoke": [
      "Wybierz klucz API do unieważnienia",
      "Klucz API {target} zostanie unieważniony. Tej operacji nie można cofnąć.",
    ],
    "api-keys create": [
      "Wybierz konto usługi dla nowego klucza API",
      "Zostanie wydany klucz API {target}.",
    ],
    "service-accounts create": [
      "Wybierz właściciela nowego konta usługi",
      "Zostanie utworzone konto usługi {target}.",
    ],
    "users get": ["Wybierz użytkownika do wyświetlenia"],
    "users enable": [
      "Wybierz konto do włączenia",
      "Konto {target} zostanie włączone.",
    ],
    "users disable": [
      "Wybierz konto do wyłączenia",
      "Konto {target} zostanie wyłączone.",
    ],
    "users update": [
      "Wybierz konto do edycji",
      "Konto {target} zostanie zaktualizowane.",
    ],
    "users set-password": [
      "Wybierz użytkownika, któremu chcesz zmienić hasło",
      "Hasło użytkownika {target} zostanie zmienione, a wszystkie jego sesje zakończone.",
    ],
    "users unlink-identity": [
      "Wybierz użytkownika, od którego chcesz odłączyć logowanie zewnętrzne",
      "Od konta {target} zostanie odłączone poniższe logowanie zewnętrzne. Tej operacji nie można cofnąć.",
    ],
    identity: ["Wybierz logowanie zewnętrzne do odłączenia"],
    "users requests approve": [
      "Wybierz wniosek do zatwierdzenia",
      "Wniosek {target} zostanie zatwierdzony.",
    ],
    "users requests decline": [
      "Wybierz wniosek do odrzucenia",
      "Wniosek {target} zostanie odrzucony. Tej operacji nie można cofnąć.",
    ],
    "service-accounts get": ["Wybierz konto usługi do wyświetlenia"],
    "service-accounts delete": [
      "Wybierz konto usługi do wyłączenia i unieważnienia wszystkich jego kluczy",
      "Konto usługi {target} zostanie wyłączone, a wszystkie jego klucze unieważnione. Tej operacji nie można cofnąć.",
    ],
    "jobs get": ["Wybierz zadanie do wyświetlenia"],
    "jobs download": ["Wybierz zadanie do pobrania"],
    "jobs cancel": [
      "Wybierz zadanie do anulowania",
      "Zadanie {target} zostanie anulowane. Tej operacji nie można cofnąć.",
    ],
    "jobs delete": [
      "Wybierz zadanie do usunięcia",
      "Zadanie {target} zostanie usunięte. Tej operacji nie można cofnąć.",
    ],
    "jobs retry": [
      "Wybierz zadanie do ponownego uruchomienia",
      "Zadanie {target} zostanie ponownie uruchomione.",
    ],
    "jobs retry-svg": [
      "Wybierz zadanie do ponownego wygenerowania SVG",
      "Generowanie SVG dla {target} zostanie ponowione.",
    ],
    "sources get": ["Wybierz źródło do wyświetlenia"],
    "sources download": ["Wybierz źródło do pobrania"],
    "sources delete": [
      "Wybierz źródło do usunięcia",
      "Źródło {target} zostanie usunięte. Tej operacji nie można cofnąć.",
    ],
    "sources render": [
      "Wybierz źródło do renderowania",
      "Źródło {target} zostanie wyrenderowane.",
    ],
    "sources reference": [
      "Wybierz źródło dla tymczasowego odwołania",
      "Zostanie utworzone tymczasowe odwołanie do {target}.",
    ],
    "sources create": [
      "Wybierz klucz do rejestracji źródła",
      "Źródło {target} zostanie zarejestrowane.",
    ],
    "render render": ["Wybierz klucz do renderowania"],
    "render reference": ["Wybierz klucz do odwołania do źródła"],
    "notifications get": ["Wybierz powiadomienie do przeczytania"],
    "notifications seen": [
      "Wybierz powiadomienie do oznaczenia jako przeczytane dla wszystkich",
      "Powiadomienie {target} zostanie oznaczone jako przeczytane dla wszystkich.",
    ],
    "ticket-keys revoke": [
      "Wybierz klucz podpisywania biletów do unieważnienia",
      "Klucz podpisywania biletów {target} zostanie unieważniony. Tej operacji nie można cofnąć.",
    ],
    "system set-font-updates": [
      "Wybierz czcionkę, której ustawienia aktualizacji chcesz zmienić",
      "Ustawienia aktualizacji dla {target} zostaną zmienione.",
    ],
    "tex operation": ["Wybierz operację TeX do sprawdzenia"],
    "users approve": ["Wybierz użytkownika do powiązania z wnioskiem"],
    "users filter": ["Wybierz użytkownika jako filtr"],
    "service-accounts filter": ["Wybierz konto usługi jako filtr"],
    "sources filter": ["Wybierz źródło jako filtr"],
  },
  cs: {
    "api-keys get": ["Vyberte klíč API k zobrazení"],
    "api-keys rotate": [
      "Vyberte klíč API k výměně",
      "Klíč API {target} bude nahrazen. Akci nelze vrátit zpět.",
    ],
    "api-keys revoke": [
      "Vyberte klíč API k odvolání",
      "Klíč API {target} bude odvolán. Akci nelze vrátit zpět.",
    ],
    "api-keys create": [
      "Vyberte účet služby pro nový klíč API",
      "Bude vydán klíč API {target}.",
    ],
    "service-accounts create": [
      "Vyberte vlastníka nového účtu služby",
      "Bude vytvořen účet služby {target}.",
    ],
    "users get": ["Vyberte uživatele k zobrazení"],
    "users enable": [
      "Vyberte účet k aktivaci",
      "Účet {target} bude aktivován.",
    ],
    "users disable": [
      "Vyberte účet k deaktivaci",
      "Účet {target} bude deaktivován.",
    ],
    "users update": [
      "Vyberte účet k úpravě",
      "Účet {target} bude aktualizován.",
    ],
    "users set-password": [
      "Vyberte uživatele, kterému chcete změnit heslo",
      "Heslo uživatele {target} se změní a všechny jeho relace se ukončí.",
    ],
    "users unlink-identity": [
      "Vyberte uživatele, kterému chcete odpojit externí přihlášení",
      "Od účtu {target} se odpojí následující externí přihlášení. Akci nelze vrátit zpět.",
    ],
    identity: ["Vyberte externí přihlášení k odpojení"],
    "users requests approve": [
      "Vyberte žádost ke schválení",
      "Žádost {target} bude schválena.",
    ],
    "users requests decline": [
      "Vyberte žádost k zamítnutí",
      "Žádost {target} bude zamítnuta. Akci nelze vrátit zpět.",
    ],
    "service-accounts get": ["Vyberte účet služby k zobrazení"],
    "service-accounts delete": [
      "Vyberte účet služby, který chcete deaktivovat a jehož klíče chcete odvolat",
      "Účet služby {target} bude deaktivován a všechny jeho klíče budou odvolány. Akci nelze vrátit zpět.",
    ],
    "jobs get": ["Vyberte úlohu k zobrazení"],
    "jobs download": ["Vyberte úlohu ke stažení"],
    "jobs cancel": [
      "Vyberte úlohu ke zrušení",
      "Úloha {target} bude zrušena. Akci nelze vrátit zpět.",
    ],
    "jobs delete": [
      "Vyberte úlohu ke smazání",
      "Úloha {target} bude smazána. Akci nelze vrátit zpět.",
    ],
    "jobs retry": [
      "Vyberte úlohu k opakování",
      "Úloha {target} bude znovu spuštěna.",
    ],
    "jobs retry-svg": [
      "Vyberte úlohu pro opakované vytvoření SVG",
      "Vytvoření SVG pro {target} se zopakuje.",
    ],
    "sources get": ["Vyberte zdroj k zobrazení"],
    "sources download": ["Vyberte zdroj ke stažení"],
    "sources delete": [
      "Vyberte zdroj ke smazání",
      "Zdroj {target} bude smazán. Akci nelze vrátit zpět.",
    ],
    "sources render": [
      "Vyberte zdroj k vykreslení",
      "Zdroj {target} bude vykreslen.",
    ],
    "sources reference": [
      "Vyberte zdroj pro dočasný odkaz",
      "Bude vytvořen dočasný odkaz na {target}.",
    ],
    "sources create": [
      "Vyberte klíč k registraci zdroje",
      "Zdroj {target} bude zaregistrován.",
    ],
    "render render": ["Vyberte klíč k vykreslení"],
    "render reference": ["Vyberte klíč pro odkaz na zdroj"],
    "notifications get": ["Vyberte oznámení ke čtení"],
    "notifications seen": [
      "Vyberte oznámení, které chcete všem označit jako přečtené",
      "Oznámení {target} se všem označí jako přečtené.",
    ],
    "ticket-keys revoke": [
      "Vyberte podpisový klíč lístků k odvolání",
      "Podpisový klíč lístků {target} bude odvolán. Akci nelze vrátit zpět.",
    ],
    "system set-font-updates": [
      "Vyberte písmo, jehož nastavení aktualizací chcete změnit",
      "Nastavení aktualizací pro {target} se změní.",
    ],
    "tex operation": ["Vyberte operaci TeXu ke kontrole"],
    "users approve": ["Vyberte uživatele k propojení se žádostí"],
    "users filter": ["Vyberte uživatele pro filtrování"],
    "service-accounts filter": ["Vyberte účet služby pro filtrování"],
    "sources filter": ["Vyberte zdroj pro filtrování"],
  },
  nl: {
    "api-keys get": ["Kies de API-sleutel die u wilt bekijken"],
    "api-keys rotate": [
      "Kies de API-sleutel die u wilt vervangen",
      "De API-sleutel {target} wordt vervangen. Dit kan niet ongedaan worden gemaakt.",
    ],
    "api-keys revoke": [
      "Kies de API-sleutel die u wilt intrekken",
      "De API-sleutel {target} wordt ingetrokken. Dit kan niet ongedaan worden gemaakt.",
    ],
    "api-keys create": [
      "Kies het serviceaccount voor de nieuwe API-sleutel",
      "De API-sleutel {target} wordt uitgegeven.",
    ],
    "service-accounts create": [
      "Kies de eigenaar van het nieuwe serviceaccount",
      "Het serviceaccount {target} wordt aangemaakt.",
    ],
    "users get": ["Kies de gebruiker die u wilt bekijken"],
    "users enable": [
      "Kies het account dat u wilt inschakelen",
      "Het account {target} wordt ingeschakeld.",
    ],
    "users disable": [
      "Kies het account dat u wilt uitschakelen",
      "Het account {target} wordt uitgeschakeld.",
    ],
    "users update": [
      "Kies het account dat u wilt bewerken",
      "Het account {target} wordt bijgewerkt.",
    ],
    "users set-password": [
      "Kies de gebruiker van wie u het wachtwoord wilt wijzigen",
      "Het wachtwoord van {target} wordt gewijzigd en alle sessies van deze gebruiker worden beëindigd.",
    ],
    "users unlink-identity": [
      "Kies de gebruiker van wie u een externe aanmelding wilt loskoppelen",
      "De volgende externe aanmelding wordt losgekoppeld van {target}. Dit kan niet ongedaan worden gemaakt.",
    ],
    identity: ["Kies de externe aanmelding die u wilt loskoppelen"],
    "users requests approve": [
      "Kies de aanvraag die u wilt goedkeuren",
      "De aanvraag {target} wordt goedgekeurd.",
    ],
    "users requests decline": [
      "Kies de aanvraag die u wilt afwijzen",
      "De aanvraag {target} wordt afgewezen. Dit kan niet ongedaan worden gemaakt.",
    ],
    "service-accounts get": ["Kies het serviceaccount dat u wilt bekijken"],
    "service-accounts delete": [
      "Kies het serviceaccount dat u wilt uitschakelen en waarvan u alle sleutels wilt intrekken",
      "Het serviceaccount {target} wordt uitgeschakeld en alle bijbehorende sleutels worden ingetrokken. Dit kan niet ongedaan worden gemaakt.",
    ],
    "jobs get": ["Kies de taak die u wilt bekijken"],
    "jobs download": ["Kies de taak die u wilt downloaden"],
    "jobs cancel": [
      "Kies de taak die u wilt annuleren",
      "De taak {target} wordt geannuleerd. Dit kan niet ongedaan worden gemaakt.",
    ],
    "jobs delete": [
      "Kies de taak die u wilt verwijderen",
      "De taak {target} wordt verwijderd. Dit kan niet ongedaan worden gemaakt.",
    ],
    "jobs retry": [
      "Kies de taak die u opnieuw wilt uitvoeren",
      "De taak {target} wordt opnieuw uitgevoerd.",
    ],
    "jobs retry-svg": [
      "Kies de taak waarvoor u opnieuw SVG wilt genereren",
      "Voor {target} wordt opnieuw SVG gegenereerd.",
    ],
    "sources get": ["Kies de bron die u wilt bekijken"],
    "sources download": ["Kies de bron die u wilt downloaden"],
    "sources delete": [
      "Kies de bron die u wilt verwijderen",
      "De bron {target} wordt verwijderd. Dit kan niet ongedaan worden gemaakt.",
    ],
    "sources render": [
      "Kies de bron die u wilt renderen",
      "De bron {target} wordt gerenderd.",
    ],
    "sources reference": [
      "Kies de bron voor de tijdelijke verwijzing",
      "Er wordt een tijdelijke verwijzing naar {target} gemaakt.",
    ],
    "sources create": [
      "Kies de sleutel om de bron te registreren",
      "De bron {target} wordt geregistreerd.",
    ],
    "render render": ["Kies de sleutel om te renderen"],
    "render reference": ["Kies de sleutel voor de bronverwijzing"],
    "notifications get": ["Kies de melding die u wilt lezen"],
    "notifications seen": [
      "Kies de melding die u voor iedereen als gelezen wilt markeren",
      "De melding {target} wordt voor iedereen als gelezen gemarkeerd.",
    ],
    "ticket-keys revoke": [
      "Kies de ondertekeningssleutel voor tickets die u wilt intrekken",
      "De ondertekeningssleutel {target} voor tickets wordt ingetrokken. Dit kan niet ongedaan worden gemaakt.",
    ],
    "system set-font-updates": [
      "Kies het lettertype waarvoor u de update-instellingen wilt wijzigen",
      "De update-instellingen voor {target} worden gewijzigd.",
    ],
    "tex operation": ["Kies de TeX-bewerking die u wilt bekijken"],
    "users approve": ["Kies de gebruiker die u aan de aanvraag wilt koppelen"],
    "users filter": ["Kies de gebruiker waarop u wilt filteren"],
    "service-accounts filter": [
      "Kies het serviceaccount waarop u wilt filteren",
    ],
    "sources filter": ["Kies de bron waarop u wilt filteren"],
  },
  sv: {
    "api-keys get": ["Välj vilken API-nyckel du vill visa"],
    "api-keys rotate": [
      "Välj vilken API-nyckel du vill byta ut",
      "API-nyckeln {target} byts ut. Det går inte att ångra.",
    ],
    "api-keys revoke": [
      "Välj vilken API-nyckel du vill återkalla",
      "API-nyckeln {target} återkallas. Det går inte att ångra.",
    ],
    "api-keys create": [
      "Välj tjänstekonto för den nya API-nyckeln",
      "API-nyckeln {target} utfärdas.",
    ],
    "service-accounts create": [
      "Välj ägare till det nya tjänstekontot",
      "Tjänstekontot {target} skapas.",
    ],
    "users get": ["Välj vilken användare du vill visa"],
    "users enable": [
      "Välj vilket konto du vill aktivera",
      "Kontot {target} aktiveras.",
    ],
    "users disable": [
      "Välj vilket konto du vill inaktivera",
      "Kontot {target} inaktiveras.",
    ],
    "users update": [
      "Välj vilket konto du vill redigera",
      "Kontot {target} uppdateras.",
    ],
    "users set-password": [
      "Välj vilken användare du vill byta lösenord för",
      "Lösenordet för {target} ändras och användarens alla sessioner avslutas.",
    ],
    "users unlink-identity": [
      "Välj vilken användare du vill koppla bort en extern inloggning från",
      "Följande externa inloggning kopplas bort från {target}. Det går inte att ångra.",
    ],
    identity: ["Välj vilken extern inloggning du vill koppla bort"],
    "users requests approve": [
      "Välj vilken begäran du vill godkänna",
      "Begäran {target} godkänns.",
    ],
    "users requests decline": [
      "Välj vilken begäran du vill avslå",
      "Begäran {target} avslås. Det går inte att ångra.",
    ],
    "service-accounts get": ["Välj vilket tjänstekonto du vill visa"],
    "service-accounts delete": [
      "Välj vilket tjänstekonto du vill inaktivera och återkalla alla nycklar för",
      "Tjänstekontot {target} inaktiveras och alla dess nycklar återkallas. Det går inte att ångra.",
    ],
    "jobs get": ["Välj vilket jobb du vill visa"],
    "jobs download": ["Välj vilket jobb du vill ladda ned"],
    "jobs cancel": [
      "Välj vilket jobb du vill avbryta",
      "Jobbet {target} avbryts. Det går inte att ångra.",
    ],
    "jobs delete": [
      "Välj vilket jobb du vill ta bort",
      "Jobbet {target} tas bort. Det går inte att ångra.",
    ],
    "jobs retry": [
      "Välj vilket jobb du vill köra igen",
      "Jobbet {target} körs igen.",
    ],
    "jobs retry-svg": [
      "Välj vilket jobb du vill skapa SVG för igen",
      "Ett nytt försök görs att skapa SVG för {target}.",
    ],
    "sources get": ["Välj vilken källa du vill visa"],
    "sources download": ["Välj vilken källa du vill ladda ned"],
    "sources delete": [
      "Välj vilken källa du vill ta bort",
      "Källan {target} tas bort. Det går inte att ångra.",
    ],
    "sources render": [
      "Välj vilken källa du vill rendera",
      "Källan {target} renderas.",
    ],
    "sources reference": [
      "Välj källa för den tillfälliga referensen",
      "En tillfällig referens till {target} skapas.",
    ],
    "sources create": [
      "Välj nyckel för att registrera källan",
      "Källan {target} registreras.",
    ],
    "render render": ["Välj nyckel för rendering"],
    "render reference": ["Välj nyckel för källreferensen"],
    "notifications get": ["Välj vilket meddelande du vill läsa"],
    "notifications seen": [
      "Välj vilket meddelande du vill markera som läst för alla",
      "Meddelandet {target} markeras som läst för alla.",
    ],
    "ticket-keys revoke": [
      "Välj vilken signeringsnyckel för biljetter du vill återkalla",
      "Signeringsnyckeln {target} för biljetter återkallas. Det går inte att ångra.",
    ],
    "system set-font-updates": [
      "Välj vilket teckensnitt du vill ändra uppdateringsinställningar för",
      "Uppdateringsinställningarna för {target} ändras.",
    ],
    "tex operation": ["Välj vilken TeX-åtgärd du vill granska"],
    "users approve": ["Välj vilken användare du vill koppla till begäran"],
    "users filter": ["Välj användare att filtrera på"],
    "service-accounts filter": ["Välj tjänstekonto att filtrera på"],
    "sources filter": ["Välj källa att filtrera på"],
  },
  no: {
    "api-keys get": ["Velg hvilken API-nøkkel du vil vise"],
    "api-keys rotate": [
      "Velg hvilken API-nøkkel du vil erstatte",
      "API-nøkkelen {target} erstattes. Dette kan ikke angres.",
    ],
    "api-keys revoke": [
      "Velg hvilken API-nøkkel du vil tilbakekalle",
      "API-nøkkelen {target} tilbakekalles. Dette kan ikke angres.",
    ],
    "api-keys create": [
      "Velg tjenestekonto for den nye API-nøkkelen",
      "API-nøkkelen {target} utstedes.",
    ],
    "service-accounts create": [
      "Velg eier av den nye tjenestekontoen",
      "Tjenestekontoen {target} opprettes.",
    ],
    "users get": ["Velg hvilken bruker du vil vise"],
    "users enable": [
      "Velg hvilken konto du vil aktivere",
      "Kontoen {target} aktiveres.",
    ],
    "users disable": [
      "Velg hvilken konto du vil deaktivere",
      "Kontoen {target} deaktiveres.",
    ],
    "users update": [
      "Velg hvilken konto du vil redigere",
      "Kontoen {target} oppdateres.",
    ],
    "users set-password": [
      "Velg hvilken bruker du vil endre passordet for",
      "Passordet for {target} endres og alle brukerens økter avsluttes.",
    ],
    "users unlink-identity": [
      "Velg hvilken bruker du vil koble en ekstern pålogging fra",
      "Følgende eksterne pålogging kobles fra {target}. Dette kan ikke angres.",
    ],
    identity: ["Velg hvilken ekstern pålogging du vil koble fra"],
    "users requests approve": [
      "Velg hvilken forespørsel du vil godkjenne",
      "Forespørselen {target} godkjennes.",
    ],
    "users requests decline": [
      "Velg hvilken forespørsel du vil avslå",
      "Forespørselen {target} avslås. Dette kan ikke angres.",
    ],
    "service-accounts get": ["Velg hvilken tjenestekonto du vil vise"],
    "service-accounts delete": [
      "Velg hvilken tjenestekonto du vil deaktivere og tilbakekalle alle nøkler for",
      "Tjenestekontoen {target} deaktiveres og alle tilhørende nøkler tilbakekalles. Dette kan ikke angres.",
    ],
    "jobs get": ["Velg hvilken jobb du vil vise"],
    "jobs download": ["Velg hvilken jobb du vil laste ned"],
    "jobs cancel": [
      "Velg hvilken jobb du vil avbryte",
      "Jobben {target} avbrytes. Dette kan ikke angres.",
    ],
    "jobs delete": [
      "Velg hvilken jobb du vil slette",
      "Jobben {target} slettes. Dette kan ikke angres.",
    ],
    "jobs retry": [
      "Velg hvilken jobb du vil kjøre på nytt",
      "Jobben {target} kjøres på nytt.",
    ],
    "jobs retry-svg": [
      "Velg hvilken jobb du vil generere SVG for på nytt",
      "Det gjøres et nytt forsøk på å generere SVG for {target}.",
    ],
    "sources get": ["Velg hvilken kilde du vil vise"],
    "sources download": ["Velg hvilken kilde du vil laste ned"],
    "sources delete": [
      "Velg hvilken kilde du vil slette",
      "Kilden {target} slettes. Dette kan ikke angres.",
    ],
    "sources render": [
      "Velg hvilken kilde du vil gjengi",
      "Kilden {target} gjengis.",
    ],
    "sources reference": [
      "Velg kilde for den midlertidige referansen",
      "Det opprettes en midlertidig referanse til {target}.",
    ],
    "sources create": [
      "Velg nøkkel for å registrere kilden",
      "Kilden {target} registreres.",
    ],
    "render render": ["Velg nøkkel for gjengivelse"],
    "render reference": ["Velg nøkkel for kildereferansen"],
    "notifications get": ["Velg hvilket varsel du vil lese"],
    "notifications seen": [
      "Velg hvilket varsel du vil merke som lest for alle",
      "Varselet {target} merkes som lest for alle.",
    ],
    "ticket-keys revoke": [
      "Velg hvilken signeringsnøkkel for billetter du vil tilbakekalle",
      "Signeringsnøkkelen {target} for billetter tilbakekalles. Dette kan ikke angres.",
    ],
    "system set-font-updates": [
      "Velg hvilken skrifttype du vil endre oppdateringsinnstillingene for",
      "Oppdateringsinnstillingene for {target} endres.",
    ],
    "tex operation": ["Velg hvilken TeX-operasjon du vil undersøke"],
    "users approve": ["Velg hvilken bruker du vil knytte til forespørselen"],
    "users filter": ["Velg bruker å filtrere etter"],
    "service-accounts filter": ["Velg tjenestekonto å filtrere etter"],
    "sources filter": ["Velg kilde å filtrere etter"],
  },
  da: {
    "api-keys get": ["Vælg hvilken API-nøgle du vil vise"],
    "api-keys rotate": [
      "Vælg hvilken API-nøgle du vil udskifte",
      "API-nøglen {target} udskiftes. Dette kan ikke fortrydes.",
    ],
    "api-keys revoke": [
      "Vælg hvilken API-nøgle du vil tilbagekalde",
      "API-nøglen {target} tilbagekaldes. Dette kan ikke fortrydes.",
    ],
    "api-keys create": [
      "Vælg tjenestekonto til den nye API-nøgle",
      "API-nøglen {target} udstedes.",
    ],
    "service-accounts create": [
      "Vælg ejeren af den nye tjenestekonto",
      "Tjenestekontoen {target} oprettes.",
    ],
    "users get": ["Vælg hvilken bruger du vil vise"],
    "users enable": [
      "Vælg hvilken konto du vil aktivere",
      "Kontoen {target} aktiveres.",
    ],
    "users disable": [
      "Vælg hvilken konto du vil deaktivere",
      "Kontoen {target} deaktiveres.",
    ],
    "users update": [
      "Vælg hvilken konto du vil redigere",
      "Kontoen {target} opdateres.",
    ],
    "users set-password": [
      "Vælg hvilken bruger du vil ændre adgangskoden for",
      "Adgangskoden for {target} ændres, og alle brugerens sessioner afsluttes.",
    ],
    "users unlink-identity": [
      "Vælg hvilken bruger du vil fjerne et eksternt login fra",
      "Følgende eksterne login fjernes fra {target}. Dette kan ikke fortrydes.",
    ],
    identity: ["Vælg hvilket eksternt login du vil fjerne"],
    "users requests approve": [
      "Vælg hvilken anmodning du vil godkende",
      "Anmodningen {target} godkendes.",
    ],
    "users requests decline": [
      "Vælg hvilken anmodning du vil afvise",
      "Anmodningen {target} afvises. Dette kan ikke fortrydes.",
    ],
    "service-accounts get": ["Vælg hvilken tjenestekonto du vil vise"],
    "service-accounts delete": [
      "Vælg hvilken tjenestekonto du vil deaktivere og tilbagekalde alle nøgler for",
      "Tjenestekontoen {target} deaktiveres, og alle tilhørende nøgler tilbagekaldes. Dette kan ikke fortrydes.",
    ],
    "jobs get": ["Vælg hvilket job du vil vise"],
    "jobs download": ["Vælg hvilket job du vil hente"],
    "jobs cancel": [
      "Vælg hvilket job du vil annullere",
      "Jobbet {target} annulleres. Dette kan ikke fortrydes.",
    ],
    "jobs delete": [
      "Vælg hvilket job du vil slette",
      "Jobbet {target} slettes. Dette kan ikke fortrydes.",
    ],
    "jobs retry": [
      "Vælg hvilket job du vil køre igen",
      "Jobbet {target} køres igen.",
    ],
    "jobs retry-svg": [
      "Vælg hvilket job du vil generere SVG for igen",
      "Der gøres et nyt forsøg på at generere SVG for {target}.",
    ],
    "sources get": ["Vælg hvilken kilde du vil vise"],
    "sources download": ["Vælg hvilken kilde du vil hente"],
    "sources delete": [
      "Vælg hvilken kilde du vil slette",
      "Kilden {target} slettes. Dette kan ikke fortrydes.",
    ],
    "sources render": [
      "Vælg hvilken kilde du vil gengive",
      "Kilden {target} gengives.",
    ],
    "sources reference": [
      "Vælg kilde til den midlertidige reference",
      "Der oprettes en midlertidig reference til {target}.",
    ],
    "sources create": [
      "Vælg nøgle til registrering af kilden",
      "Kilden {target} registreres.",
    ],
    "render render": ["Vælg nøgle til gengivelse"],
    "render reference": ["Vælg nøgle til kildereferencen"],
    "notifications get": ["Vælg hvilken meddelelse du vil læse"],
    "notifications seen": [
      "Vælg hvilken meddelelse du vil markere som læst for alle",
      "Meddelelsen {target} markeres som læst for alle.",
    ],
    "ticket-keys revoke": [
      "Vælg hvilken signeringsnøgle til billetter du vil tilbagekalde",
      "Signeringsnøglen {target} til billetter tilbagekaldes. Dette kan ikke fortrydes.",
    ],
    "system set-font-updates": [
      "Vælg hvilken skrifttype du vil ændre opdateringsindstillingerne for",
      "Opdateringsindstillingerne for {target} ændres.",
    ],
    "tex operation": ["Vælg hvilken TeX-handling du vil gennemgå"],
    "users approve": ["Vælg hvilken bruger du vil knytte til anmodningen"],
    "users filter": ["Vælg bruger at filtrere efter"],
    "service-accounts filter": ["Vælg tjenestekonto at filtrere efter"],
    "sources filter": ["Vælg kilde at filtrere efter"],
  },
  fi: {
    "api-keys get": ["Valitse tarkasteltava API-avain"],
    "api-keys rotate": [
      "Valitse vaihdettava API-avain",
      "API-avain {target} vaihdetaan. Tätä ei voi kumota.",
    ],
    "api-keys revoke": [
      "Valitse mitätöitävä API-avain",
      "API-avain {target} mitätöidään. Tätä ei voi kumota.",
    ],
    "api-keys create": [
      "Valitse palvelutili uudelle API-avaimelle",
      "API-avain {target} myönnetään.",
    ],
    "service-accounts create": [
      "Valitse uuden palvelutilin omistaja",
      "Palvelutili {target} luodaan.",
    ],
    "users get": ["Valitse tarkasteltava käyttäjä"],
    "users enable": [
      "Valitse käyttöön otettava tili",
      "Tili {target} otetaan käyttöön.",
    ],
    "users disable": [
      "Valitse käytöstä poistettava tili",
      "Tili {target} poistetaan käytöstä.",
    ],
    "users update": [
      "Valitse muokattava tili",
      "Tilin {target} tiedot päivitetään.",
    ],
    "users set-password": [
      "Valitse käyttäjä, jonka salasanan haluat vaihtaa",
      "Käyttäjän {target} salasana vaihdetaan ja kaikki hänen istuntonsa päätetään.",
    ],
    "users unlink-identity": [
      "Valitse käyttäjä, jolta haluat poistaa ulkoisen kirjautumisen",
      "Käyttäjältä {target} poistetaan seuraava ulkoinen kirjautumistapa. Tätä ei voi kumota.",
    ],
    identity: ["Valitse poistettava ulkoinen kirjautumistapa"],
    "users requests approve": [
      "Valitse hyväksyttävä pyyntö",
      "Pyyntö {target} hyväksytään.",
    ],
    "users requests decline": [
      "Valitse hylättävä pyyntö",
      "Pyyntö {target} hylätään. Tätä ei voi kumota.",
    ],
    "service-accounts get": ["Valitse tarkasteltava palvelutili"],
    "service-accounts delete": [
      "Valitse palvelutili, jonka haluat poistaa käytöstä ja jonka kaikki avaimet haluat mitätöidä",
      "Palvelutili {target} poistetaan käytöstä ja sen kaikki avaimet mitätöidään. Tätä ei voi kumota.",
    ],
    "jobs get": ["Valitse tarkasteltava työ"],
    "jobs download": ["Valitse ladattava työ"],
    "jobs cancel": [
      "Valitse peruutettava työ",
      "Työ {target} peruutetaan. Tätä ei voi kumota.",
    ],
    "jobs delete": [
      "Valitse poistettava työ",
      "Työ {target} poistetaan. Tätä ei voi kumota.",
    ],
    "jobs retry": [
      "Valitse uudelleen suoritettava työ",
      "Työ {target} suoritetaan uudelleen.",
    ],
    "jobs retry-svg": [
      "Valitse työ, jonka SVG-kuvan haluat luoda uudelleen",
      "Työn {target} SVG-kuvan luontia yritetään uudelleen.",
    ],
    "sources get": ["Valitse tarkasteltava lähde"],
    "sources download": ["Valitse ladattava lähde"],
    "sources delete": [
      "Valitse poistettava lähde",
      "Lähde {target} poistetaan. Tätä ei voi kumota.",
    ],
    "sources render": [
      "Valitse hahmonnettava lähde",
      "Lähde {target} hahmonnetaan.",
    ],
    "sources reference": [
      "Valitse lähde väliaikaista viitettä varten",
      "Lähteeseen {target} luodaan väliaikainen viite.",
    ],
    "sources create": [
      "Valitse avain lähteen rekisteröintiä varten",
      "Lähde {target} rekisteröidään.",
    ],
    "render render": ["Valitse avain hahmonnusta varten"],
    "render reference": ["Valitse avain lähdeviitettä varten"],
    "notifications get": ["Valitse luettava ilmoitus"],
    "notifications seen": [
      "Valitse ilmoitus, jonka haluat merkitä luetuksi kaikille",
      "Ilmoitus {target} merkitään luetuksi kaikille.",
    ],
    "ticket-keys revoke": [
      "Valitse mitätöitävä lipun allekirjoitusavain",
      "Lipun allekirjoitusavain {target} mitätöidään. Tätä ei voi kumota.",
    ],
    "system set-font-updates": [
      "Valitse fontti, jonka päivitysasetuksia haluat muuttaa",
      "Kohteen {target} päivitysasetuksia muutetaan.",
    ],
    "tex operation": ["Valitse tarkasteltava TeX-toiminto"],
    "users approve": ["Valitse pyyntöön liitettävä käyttäjä"],
    "users filter": ["Valitse käyttäjä suodatusta varten"],
    "service-accounts filter": ["Valitse palvelutili suodatusta varten"],
    "sources filter": ["Valitse lähde suodatusta varten"],
  },
};

export function pickerPrompt(
  locale: DisplayLocale,
  path: string,
): Prompt | undefined {
  const catalog: Readonly<Record<string, Prompt>> = pickerMessages[locale];
  return catalog[path];
}
