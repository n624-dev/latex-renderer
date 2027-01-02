---
slug: api
category: API
title: API pública
description: Envie um ZIP por HTTP, consulte o estado da conversão e baixe o PDF.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "b1bf7bc1929e"
translatedFrom: "ce91cc588729"
---

## Fluxo de trabalho {#利用の流れ}

Prepare uma chave da API de renderização (`lrk_...`) e um [ZIP compatível](/pt/docs/projects/#構成). Para testar o fluxo completo, consulte o [exemplo com curl](#curlの例).

1. **Reserve a entrada.** Calcule o tamanho do ZIP em bytes e o SHA-256. Reserve o conjunto de arquivos (Source) com `POST /api/v1/source-tickets`.
2. **Envie o ZIP.** Somente se `uploadRequired` for `true`, use a URL retornada e o `uploadTicket` de curta duração para enviar o ZIP com `PUT`. Se já existir um ZIP idêntico e válido do mesmo usuário, ele será reutilizado.
3. **Crie o trabalho.** Use o `sourceId` preparado e o caminho relativo do documento principal (`entrypoint`) em `POST /api/v1/render-tickets`. Para uma conversão única, também pode usar o [fluxo anterior](#ジョブ作成) que reúne as etapas 1 a 3.
4. **Consulte o estado e baixe o resultado.** Use o `jobTicket` de curta duração para consultar `GET /api/v1/jobs/{jobId}` periodicamente e obter o PDF e os demais arquivos ao terminar.

As definições OpenAPI abrangem [reservas e criação de trabalhos (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) e [envio e download dos resultados (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Autenticação e escopos {#認証とスコープ}

Envie todas as credenciais no cabeçalho HTTP `Authorization: Bearer <TOKEN>`.

- **Chave de API (`lrk_...`).** Usada para reservar entradas, criar trabalhos, gerenciar projetos, reemitir tokens de trabalho (`job-tickets`) e repetir a extração de SVG.
  - `render:create` permite criar trabalhos, criar, renomear e excluir projetos, salvar revisões e definir a proteção delas.
  - `render:read:own` permite renovar tokens de curta duração dos próprios trabalhos e consultar projetos e histórico.
  - `render:project:read` — Ler arquivos, diferenças e ZIPs de Source das revisões salvas, consultar o armazenamento do projeto e planejar a limpeza de revisões. Selecione-o explicitamente ao emitir a chave.
  - `render:project:state:read` — Ler as condições do documento, a revisão adotada e os registros de revisão do PDF.
  - `render:project:state:write` — Alterar as condições do documento, adotar uma revisão e registrar uma revisão do PDF.
  - `render:project:delete` — Executar a limpeza de revisões salvas.
  - `render:draft:read` — Ler os metadados e arquivos do rascunho compartilhado.
  - `render:draft:write` — Abrir, editar e salvar rascunhos compartilhados.
  - `render:pdf:inspect` — Solicitar e ler inspeções de PDF dos trabalhos pertencentes a essa chave.
  - `render:fonts:prepare` — O Local MCP só poderá obter e registrar fontes privadas do titular da chave. Sem essa opção, a ferramenta não aparece na lista. A ferramenta também exige `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. A rotação, a atualização e a reconexão não adicionam a permissão às chaves existentes. [Alterações de permissões desde a v1.12.2 Stable](/pt/docs/updates/#permission-changes)
- **Tokens de curta duração (`uploadTicket` e `jobTicket`).** Usados para enviar o ZIP, consultar o estado, cancelar, baixar arquivos ou excluir um trabalho. Para cancelar ou excluir com um ticket renovado, a chave também precisa de `render:create`.

Ao emitir a chave, selecione explicitamente as permissões para ler ou alterar o estado do documento e executar a limpeza de revisões.

> [!WARNING]
> Mantenha a chave de API, `uploadTicket` e `jobTicket` fora dos registros, parâmetros de consulta de URLs e ZIPs de entrada.

Ao fazer a rotação de uma chave de API na administração, a nova chave pode, nos trabalhos existentes, renovar tokens, recuperar a resposta de criação com a mesma `Idempotency-Key` e tentar novamente a extração de SVG. A chave antiga e seus tokens expiram imediatamente. Os trabalhos na fila podem continuar se a nova chave tiver permissão de renderização. Isso vale para rotações feitas após a atualização.

Chaves emitidas separadamente recebem `404` nessas operações, mesmo que pertençam à mesma conta de serviço. Revogue uma chave comprometida. O usuário compartilha entradas e projetos salvos entre suas chaves e pode criar um novo trabalho a partir de uma entrada compartilhada. Se um item do histórico tiver `detailAccess: "different_connection"`, abra os detalhes com a conexão dona do trabalho.

## Endpoints da API {#apiエンドポイント}

| Método | Caminho | Finalidade |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Histórico de tarefas (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Verificar se o gateway responde. Não exige autenticação. HEAD não retorna conteúdo. |
| `GET` | `/api/v1/source-tickets` | Consultar os limites atuais de ZIP com uma chave de API de renderização |
| `POST` | `/api/v1/source-tickets` | Reservar uma entrada ou reutilizar um ZIP do mesmo usuário |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Enviar e verificar o ZIP de entrada |
| `GET` | `/api/v1/sources/downloads/list` | Lista as fontes de renderizações avulsas, da mais recente para a mais antiga (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Obtém o estado, a expiração e a lista de arquivos de uma fonte de renderização avulsa |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Baixa o ZIP original de uma fonte de renderização avulsa |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Baixa os bytes originais de um arquivo indicado por `path` |
| `POST` | `/api/v1/render-tickets` | Criar um trabalho a partir de uma entrada, repetir a extração de SVG ou reservar um envio para um único trabalho |
| `POST` | `/api/v1/job-tickets/{jobId}` | Reemitir um `jobTicket` para um trabalho próprio |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Obter os resultados de um trabalho concluído em um ZIP (com a fonte ao usar `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Enviar o ZIP diretamente pelo fluxo anterior de trabalho único |
| `GET` | `/api/v1/jobs/{jobId}` | Obter o estado e os erros do trabalho |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Cancelar um trabalho na fila ou em andamento |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Obter PDF, registros, erros estruturados ou SVG |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Obter uma prévia `page-N.png` (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Marcar um trabalho concluído para exclusão |
| `GET` / `POST` | `/api/v1/projects` | Listar ou criar projetos salvos |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Consultar detalhes e revisões, renomear ou excluir o projeto (ocultar o registro) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Obter os metadados e a lista de arquivos do rascunho compartilhado |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Ler texto da versão indicada do rascunho |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Abrir um rascunho compartilhado |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Aplicar um conjunto de alterações à versão exata do rascunho |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Gerar ou reutilizar uma prévia em PDF da versão indicada |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Salvar um rascunho como revisão imutável |

### Ambiente, fontes e diagnóstico {#api-environment}

Os resultados com `not_checked` não foram verificados. A pesquisa de pacotes também pode incluir nomes de distribuições e ficheiros auxiliares.

| Método | Caminho | Finalidade |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Consultar o ambiente de renderização e os limites |
| `GET` | `/api/v1/environment/profiles` | Consultar os perfis de redação e seu estado de verificação |
| `POST` | `/api/v1/environment/packages/check` | Verificar se os pacotes indicados estão instalados |
| `GET` | `/api/v1/environment/packages/search` | Pesquisar nomes de pacotes |
| `GET` | `/api/v1/fonts` | Listar fontes (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Verificar fontes necessárias (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Importar pacote de fontes (Só administradores, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Exportar pacote de fontes (Só administradores, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Verificar armazenamento de fontes (Só administradores, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Enviar uma fonte (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Ver detalhes da fonte (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Compartilhar com todos (só administradores) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Desativar uma fonte (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Excluir uma fonte (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Verificar se as fontes indicadas estão instaladas |
| `GET` | `/api/v1/environment/fonts/search` | Pesquisar nomes de fontes |
| `POST` | `/api/v1/environment/requirements/check` | Comparar os requisitos do documento com a Runtime |
| `POST` | `/api/v1/environment/requirements/probe` | Colocar na fila um pequeno documento de teste ou ler o resultado |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Colocar na fila um novo trabalho com a entrada e as configurações mantidas de um trabalho concluído |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Ler um trecho dos diagnósticos |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Ler o log por posição em bytes ou número da linha |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Ler os identificadores das entradas, da Runtime e das saídas do trabalho |
| `POST` | `/api/v1/pdf-inspections/compare` | Comparar os resultados de inspeção de dois PDFs |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Ler ou solicitar a inspeção do PDF indicado |

Use `Prefer: render-production-v1` para obter os detalhes da execução ou `Prefer: render-production-v2` para incluir também informações sobre as fontes. Servidores antigos podem ignorar uma preferência não suportada e retornar HTTP 200. Se com v2 faltar `production` no manifesto ou `executionComparison` na comparação de PDFs, repita a solicitação correspondente com v1.

`fontEvidence` / `fontDiff` — Os nomes, a incorporação e os subconjuntos das fontes do PDF são comparados separadamente das versões registradas fixadas para cada tarefa. Nenhuma nova inspeção é iniciada. Registros ausentes ou incompletos são ignorados.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Veja as entradas, as condições e as medições de cada etapa. Use `limit` e passe `page.nextOffset` como `offset` na página seguinte. (`Prefer: render-production-v5`) Com `render:pdf:inspect`, você também pode ler as mensagens salvas do qpdf. O PDF pode abrir mesmo se a verificação da estrutura falhar.
  - **Verificação da estrutura do PDF**
    - `passed` — Aprovada
    - `failed` — Falhou
    - `requires_review` — Requer revisão
    - `not_checked` — Não foi possível verificar a estrutura do PDF. Antes da versão 8, um erro de leitura podia aparecer como uma falha na verificação. Solicite um novo relatório.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — O relatório mostra até seis linhas do qpdf e indica se houve cortes. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Solicite primeiro uma inspeção de cada PDF e aguarde os dois relatórios. Compare os dois relatórios pelo ID do trabalho e SHA-256 do PDF. Confira separadamente os metadados, o texto e as imagens das páginas. O hash sozinho não garante a reprodução. O PDF e o SVG podem diferir.

### Revisões e armazenamento {#api-revisions}

| Método | Caminho | Finalidade |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Salvar uma entrada pronta como revisão imutável |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Obter o histórico de trabalhos de uma revisão |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Listar os arquivos de uma revisão salva ou ler texto informando `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Comparar um arquivo entre duas revisões salvas do mesmo projeto. Continue com `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Converter uma revisão novamente |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Ler as condições, a adoção e, opcionalmente, o histórico de alterações das revisões |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Substituir as condições na versão esperada |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Definir ou remover a revisão adotada |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Ver a retenção de resultados do projeto](/pt/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Excluir resultados sem proteção (`plan.cleanup`). Veja a prévia e explique o efeito. Repita com `planHash` só após confirmação. Ao retirar a proteção, o resultado pode expirar de imediato. `release-all` remove todas as proteções adicionais. A versão final continua protegida. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Versão final de um projeto](/pt/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Versão final de um projeto](/pt/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Listar ou registrar revisões de PDF do projeto |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Consultar o armazenamento do projeto, as referências de Source visíveis ao proprietário e a cota da conta |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Definir ou remover a proteção explícita de uma revisão salva |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Planejar a limpeza das revisões salvas selecionadas |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Executar a limpeza com o hash do plano atual. Repita a mesma seleção e o mesmo hash em até 24 horas para recuperar o resultado original. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Informe `planHash` como parâmetro de consulta para ver, até 24 horas após a limpeza, quais revisões foram removidas. Um resultado ausente ou expirado retorna `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Baixar o ZIP exato de Source salvo |

> [!DETAILS] Projetos salvos e modos de manutenção
>
> - **Prévia do rascunho compartilhado.** Com uma chave de API que tenha `render:create` e `render:draft:write`, envie `version`. Ao obter o token do `jobId` retornado, o mesmo usuário pode ler o estado e as saídas da prévia. Os tokens de prévias compartilhadas não permitem cancelar nem excluir.
> - Use `cursor` e `pageSize` nas listas. Para salvar uma revisão, envie `sourceId`, `entrypoint`, `displayName` e `originalFilename` a `POST .../revisions`. Esta operação reutiliza uma revisão do mesmo projeto sem perfil de autoria se `sourceId`, `entrypoint`, `engine`, `outputs` e `fontIds` coincidirem. A renderização de uma revisão (`POST .../render`) exige uma `Idempotency-Key` de 16 a 200 caracteres. Se omitir `outputs`, serão usadas as configurações iniciais.
> - **Restrições de manutenção**
>   - `reject-new-jobs` permite visualizar, renomear e excluir projetos, salvar revisões e preparar entradas. Novos trabalhos são rejeitados.
>   - `read-only` — Permite consultas. Bloqueia alterações nos projetos e a gravação de arquivos de origem, inclusive envios já reservados.
>   - `lockdown` (`503 LOCKDOWN`) — Novas solicitações, consultas e downloads são bloqueados. As transferências param. Os trabalhos em andamento voltam à fila até que um administrador retome o serviço. Mesmo com uma parada breve, as prévias, as verificações de PDF e os testes de documentos voltam à fila.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Para listar os arquivos do rascunho por página, defina `pageSize` (1–50). Passe `nextCursor` como `cursor` até que `nextCursor` seja `null`. Em caso de `DRAFT_VERSION_CONFLICT`, descarte as páginas anteriores e recomece sem `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filtre por estado as tarefas da conta, incluindo as avulsas. As prévias de rascunhos ficam de fora. Próxima página — `status=failed&cursor=<nextCursor>`.

Após a limpeza automática, os trabalhos ficam no histórico até o registro expirar. Se `status` e `detailAccess` forem `expired`, os detalhes ficam indisponíveis.

**`POST /api/v1/projects`** O cabeçalho `Idempotency-Key` é opcional. Repita a solicitação com o mesmo nome e a mesma chave em até 24 horas para recuperar o ID do projeto. Se alterar `displayName`, o servidor devolve `409 IDEMPOTENCY_CONFLICT`. Se o projeto tiver sido eliminado, devolve `410 IDEMPOTENT_RESOURCE_GONE`.

## Baixar uma fonte de renderização avulsa {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Pesquise por parte do caminho, nome ou ID do projeto ou data de criação (UTC). Pode combinar filtros. Mantenha os filtros e use `nextCursor` mesmo numa página vazia. `nextCursor` → `cursor`.

Em vez de `date`, indique dois instantes em UTC. Inclui-se o início `createdFrom` e exclui-se o fim `createdBefore`.

`skippedFileNameCount` — Cada página indica quantas fontes ficaram fora da pesquisa por nome por falta de uma lista de ficheiros.

`retentionReason=project` — Guardado enquanto um projeto o utilizar. `retentionReason=job` — Guardado enquanto uma tarefa o utilizar.

`retention.state=none`, `retention.reasons=["revision"]` — Guardado enquanto um projeto o utilizar. `retention.reasons=["job"]` — Guardado enquanto uma tarefa o utilizar.

Use uma chave da API de renderização com a permissão `render:read:own` e o ID da fonte, disponível na reserva, no status do trabalho ou no resultado de `create_source` (`source.id`) em uma conexão direta com o Remote MCP. Você pode baixar uma fonte de renderização avulsa que esteja pronta, seja sua e ainda esteja armazenada. Isso vale mesmo sem um trabalho associado ou após a falha de um trabalho. A elegibilidade é registrada na criação. Para fontes criadas ao editar ou salvar projetos, use as APIs de projetos.

`create_source` dá preferência a uma fonte correspondente que possa ser baixada. Se a única correspondência for uma fonte antiga de origem desconhecida, a ferramenta salva uma cópia disponível para download se houver espaço na cota do proprietário. Caso contrário, retorna a fonte antiga e define o campo opcional `source.downloadUnavailableReason` como `"legacy_origin"`. O ID ainda funciona para renderizar, mas as duas rotas de download retornam `404 SOURCE_NOT_FOUND`.

Para baixar um arquivo, codifique o caminho relativo completo dentro do ZIP para URL e use-o como valor do parâmetro de consulta `path`. Preserve a grafia e as maiúsculas e minúsculas. As duas rotas retornam um anexo com `Content-Digest` SHA-256, um `ETag` com o SHA-256 hexadecimal entre aspas e `X-Source-Download-Size` em bytes. É possível reenviar o ZIP.

`404` indica uma fonte desconhecida ou inacessível, ou um arquivo ausente. `409 SOURCE_NOT_READY` indica que o envio ainda não terminou. `410` distingue `SOURCE_EXPIRED`, `SOURCE_DELETED` e `SOURCE_ARCHIVE_UNAVAILABLE` (arquivo ZIP ausente ou falha na verificação de integridade). `429 SOURCE_DOWNLOAD_LIMIT` indica que o proprietário ou o serviço atingiu o limite de downloads simultâneos. Tente novamente após a conclusão de uma transferência.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` retorna em um único ZIP os resultados de um trabalho concluído e a fonte original (`source.zip`). É necessária a chave de API de renderização proprietária do trabalho, com `render:read:own`. Não é necessário um `jobTicket`. Sem `includeSource`, o ZIP contém apenas os resultados. São incluídos os resultados ainda retidos; prévias e logs podem expirar antes do PDF. Todos os arquivos são verificados antes do início da transferência e, se algum não estiver disponível, toda a solicitação falha. Um trabalho em execução retorna `409 JOB_NOT_FINISHED`, e resultados indisponíveis retornam `410 ARTIFACT_NOT_AVAILABLE`. Se a conexão for interrompida, o ZIP estará incompleto. Descarte-o e tente novamente.

`manifest.json` indica a tarefa, o motor, os horários, os dados de produção, os tamanhos, os valores SHA-256 e os motivos das omissões. `source.zip` mantém-se intacto.

Nos projetos guardados, o ZIP inclui o `source.zip` da revisão usada na tarefa. Para descarregar essa revisão também é necessário `render:project:read`. Nos rascunhos, `omitted` indica `unsaved_draft` e como obter os ficheiros. Se a versão ainda for a atual, guarde-a como revisão e descarregue-a.

## Criar um trabalho {#ジョブ作成}

### Método 1. Preparar uma entrada reutilizável antes de criar o trabalho (recomendado) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Reserve a entrada.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Ao repetir `POST` para a mesma operação com a mesma chave `Idempotency-Key` ainda válida**

Tamanho ou SHA-256 diferente → `409 IDEMPOTENCY_CONFLICT`. Para uma solicitação idêntica, a resposta depende do estado da Source.

- Reserva ativa com nonce válido → `200` (`uploadRequired: true`, `uploadTicket`)
- Envio em andamento → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP presente com o tamanho registrado → `200` (`uploadRequired: false`)
- `ready` — ZIP ausente ou com tamanho diferente → `409 SOURCE_NOT_READY`. Faça outra reserva com uma nova chave.

2. Envie o ZIP somente quando `uploadRequired: true`. O tamanho e o SHA-256 devem coincidir exatamente com a reserva. Se `PUT` for bem-sucedido, retorna HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Crie o trabalho com o `sourceId` pronto. O padrão de `entrypoint` é `main.tex` e o de `outputs` é `["pdf"]`. Não é permitido solicitar somente `["svg"]`. Se o espaço livre ficar abaixo do mínimo configurado, as novas solicitações de trabalho retornam `503 STORAGE_PRESSURE`. Isso também vale para a conversão de revisões salvas, novas prévias de rascunho e novas tentativas somente de SVG. As reservas do fluxo antigo de um único trabalho verificam o espaço durante o envio. Se um administrador ativou o limite automático, as novas solicitações de trabalho retornam `503 RESOURCE_SHORTAGE` durante uma falta prolongada de recursos. Trabalhos aceitos e solicitações repetidas com a mesma `Idempotency-Key` não são afetados.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

A resposta omite `uploadTicket` e `uploadUrl` porque o ZIP já está disponível.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Método 2. Reservar e enviar diretamente para um único trabalho {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Envie o ZIP à `uploadUrl` retornada (`/api/v1/jobs/{jobId}/source`) usando o `uploadTicket` e o método `PUT`. A resposta de sucesso é HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Retenção de entradas e Idempotency-Key
>
> - **Entradas órfãs e referências.** Vale o prazo mais tardio entre a expiração original (1 hora por padrão, ajustável de 5 minutos a 24 horas com `source_orphan_retention_minutes`) e o eventual prazo de retenção associado à renderização. Quando um trabalho avulso é aceito, o período de retenção da entrada é registrado (7 dias por padrão). Um trabalho avulso posterior pode estender o prazo de uma entrada compartilhada. Revisões salvas, entradas de rascunhos e trabalhos antigos sem uma política de retenção de entradas podem permitir a reutilização após o prazo. Se o prazo já tiver vencido quando a última referência desse tipo desaparecer, a entrada fica inacessível e pode ser removida. Uma referência não torna pronta uma entrada que está sendo enviada ou excluída.
> - **Significado de `expiresAt`.** Quando `uploadRequired` é `true`, o ticket da entrada indica o prazo da reserva de envio (10 minutos). Para uma entrada pronta, o ticket indica o prazo efetivo descrito acima. Os metadados de download da [página da entrada no aplicativo web](/pt/docs/web/#source-downloads) usam o mesmo prazo. Nesses metadados, `expiresAt` é `null` se as referências permitem continuar a reutilizar a entrada ou se não for possível baixá-la. Um `sourceRef` do MCP dura no máximo 15 minutos e não prorroga a retenção.
> - A elegibilidade para download avulso depende de como a fonte foi criada. Fontes antigas de origem avulsa comprovada também são elegíveis. Uma fonte antiga de origem desconhecida ainda pode servir para renderização. Use as rotas de download dos projetos para obter a entrada de uma revisão.
> - **Tratamento de `Idempotency-Key`.** Ao reutilizar um ZIP idêntico, a chave é registrada por 24 horas a partir da aceitação. Retransmissões não prolongam esse prazo. Durante o prazo, usar conteúdo diferente retorna `409`, uma entrada original expirada retorna `410`, uma excluída retorna `404` e um envio em curso retorna `409`. Após 24 horas, você pode reutilizar a chave sem aguardar a limpeza periódica. Isso não restaura a entrada original.

### Disponibilidade antecipada do PDF e novas tentativas de SVG {#pdfの先行公開とsvgの再試行}

Para instruções sobre a web e a CLI, consulte [Obter PDF, PNG e SVG](/pt/docs/outputs/).

- **Acesso antecipado e `stages`.** Em um trabalho PDF e SVG, o PDF verificado e as prévias ficam disponíveis antes da conclusão do SVG. O `status` geral indica o resultado do conjunto. `stages.pdf` (com `sha256`) e `stages.svg` (com `attempt`) informam o estado, o horário de conclusão e os erros de cada etapa. Esses campos não são inferidos em trabalhos antigos.
- **Repetir apenas o SVG.** Use `POST /api/v1/render-tickets` com autenticação por chave de API (não aceita `jobTicket`), o corpo `{"retrySvgJobId":"job_..."}` e uma `Idempotency-Key`. Retorna o `jobTicket` original e repete a extração sem recompilar o PDF nem prolongar sua retenção. São permitidas até 8 tentativas incluindo a inicial, desde que a entrada, o PDF e o ambiente de execução coincidam. Os diagnósticos de SVG estão em `svg/compile.log`, `svg/errors.json` e `svg/dependencies.json`.

> [!DETAILS] Coordenadas e esquema de svg/manifest.json (schemaVersion 2)
>
> Os SVGs são salvos como `svg/objects/math-NNNNNN.svg` ou `tikz-NNNNNN.svg` com `Content-Type: image/svg+xml` e `Content-Disposition: attachment`. Se a quantidade de objetos divergir ou houver conteúdo ativo (referências externas, scripts ou atributos de evento), o trabalho inteiro falha. `svg/manifest.json` registra as correspondências. Novas saídas usam sempre `schemaVersion: 2`, mantendo a leitura da versão `1`. Se nada for extraído, `objects` será um array vazio.
>
> - **Coordenadas (`coordinateSystem`).** `id` e `page` começam em 1. A unidade é o ponto PDF (1/72 de polegada), com origem no canto superior esquerdo, eixo x para a direita e eixo y para baixo.
> - **Posição conhecida (`placementStatus: "known"`)**
>   ```json
>   {
>     "id": 1,
>     "kind": "math",
>     "artifact": "svg/objects/math-000001.svg",
>     "sourceFile": "chapters/formula.tex",
>     "sourceLine": 18,
>     "placementStatus": "known",
>     "page": 2,
>     "x": 123.4,
>     "y": 85.2,
>     "width": 210.6,
>     "height": 32.8
>   }
>   ```
> - **Posição desconhecida (`placementStatus: "unknown"`).** Quando o SyncTeX não consegue distinguir, por exemplo, várias expressões na mesma linha, os campos `page`, `x` e `y` são omitidos, sem estimativa de coordenadas. Nesse caso, `width` e `height` medem o SVG extraído, sem indicar sua posição no PDF. Confira `schemaVersion` e `placementStatus` antes de sobrepor o objeto ao PDF.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## Enviar o ZIP {#zipアップロード}

Este endpoint envia um ZIP a um trabalho reservado pelo fluxo anterior. Para uma entrada preparada separadamente, use `PUT /api/v1/sources/{sourceId}/content`.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Estados do trabalho {#ジョブ状態}

| Estado | Significado | Ação do cliente |
| --- | --- | --- |
| `reserved` / `uploading` | Reservado ou em envio | Enviar o ZIP antes que a reserva expire |
| `queued` / `validating` / `running` | Na fila, em validação ou em compilação | Aguardar entre as consultas |
| `succeeded` | Sucesso | Baixar o PDF e os arquivos necessários |
| `failed` / `timeout` / `rejected` | Falha, tempo esgotado ou rejeição | Conferir os erros |
| `canceled` | Cancelado | Criar outro trabalho, se necessário |
| `deleting` / `deleted` / `expired` | Em exclusão, excluído ou expirado | Criar outro, se necessário |

### Retenção e proteção dos downloads em andamento {#render-retention}

`retention.deadline`, `retention.reasons` — Prazo e motivos de retenção da entrada ou do resultado. O link expira separadamente. `none` = Sem prazo, `unknown` = Desconhecido.

Após a limpeza automática dos resultados avulsos, é possível tentar novamente enquanto o Source e o histórico do trabalho estiverem disponíveis.

Os resultados de novos trabalhos expiram por padrão após 7 dias para renderizações avulsas e após 30 dias para renderizações de revisões de projeto. O prazo começa com a publicação do PDF ou, na falta desse registro, com a conclusão ou a última atualização do trabalho. Após o vencimento, novos downloads são rejeitados mesmo que ainda haja arquivos aguardando limpeza. Isso se aplica à web, à API, ao renderizador e ao Remote MCP. Downloads, recuperações de ZIP e leituras MCP iniciados dentro do prazo renovam a proteção contra exclusão somente enquanto há transferência de dados. A proteção é liberada ao concluir ou desconectar. Se a transferência terminar de modo anormal, a proteção expira 5 minutos após a última renovação. Se a renovação falhar, a transferência é cancelada sem reativar arquivos expirados.

Cada trabalho novo registra as configurações de retenção na admissão. As alterações se aplicam aos novos trabalhos. A [versão final de um projeto](/pt/docs/projects/#project-final-version) preserva sem expiração o PDF selecionado e as saídas SVG publicadas. Consulte os [controles de retenção da administração](/pt/docs/server-setup/#render-retention-controls). As proteções separadas continuam ao mudar a versão final. Remova ambas antes de excluir uma tarefa ou projeto ou tentar gerar o SVG de novo.

## Erros frequentes {#共通エラー}

Ao comunicar um erro, indique o valor do cabeçalho de resposta `X-Request-Id`. Nos erros JSON padrão, `error.requestId` contém o mesmo valor. Para MCP e OAuth, consulte o cabeçalho.

As APIs HTTP devolvem este cabeçalho tanto em caso de sucesso como de erro. Aceitam um identificador de 1 a 128 caracteres ASCII (letras, algarismos, `_`, `-`, `=`). Se o identificador estiver em falta, for inválido ou corresponder a um formato de credenciais conhecido, geram um UUID. O cabeçalho fica registado nos logs, pelo que nunca deve incluir credenciais nem conteúdo de documentos. O gateway MCP público atribui sempre um novo UUID e envia-o ao Renderer nas chamadas HTTPS autenticadas.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| Estado HTTP | Significado | Quando repetir |
| --- | --- | --- |
| `400` | Entrada, cabeçalhos ou conteúdo do ZIP inválidos | Corrigir os dados antes de enviar |
| `401` / `403` | Token inválido, expirado ou com escopo insuficiente | Conferir credenciais e permissões |
| `404` / `410` | Trabalho ou arquivo ausente, trabalho pertencente a outra chave ou entrada expirada | Criar outro trabalho, se necessário |
| `408` | `UPLOAD_TIMEOUT` | Tente enviar novamente |
| `409` | Estado incompatível ou conflito de `Idempotency-Key` | Consultar o estado atual |
| `429` / `503` | Limite de frequência, falta de capacidade, fila cheia ou manutenção | Aguardar antes de repetir |

## Exemplo com curl {#curlの例}

Este exemplo completo para Bash no Linux reserva a entrada, envia `source.zip`, consulta o estado a cada 2 segundos até 60 vezes e salva o PDF. Execute-o no diretório do ZIP. Requer `curl`, `jq`, `sha256sum` e `uuidgen`. Para hospedagem própria, altere `base`.

> [!DETAILS] Enviar um ZIP e baixar o PDF
>
> ```bash
> (
>   set -euo pipefail
>   base=https://latex-render.n624.jp
>   zip=source.zip
>   read -rs -p 'Rendering API key: ' api_key
>   printf '\n'
>   size=$(wc -c < "$zip")
>   digest=$(sha256sum "$zip")
>   idempotency_key=$(uuidgen)
>   request=$(jq -n --argjson size "$size" --arg sha "${digest%% *}" \
>     '{size: $size, sha256: $sha}')
>
>   reservation=$(curl -fsS "$base/api/v1/render-tickets" \
>     --header @- \
>     -H "Idempotency-Key: $idempotency_key" \
>     -H 'Content-Type: application/json' --data "$request" <<< "Authorization: Bearer $api_key")
>   job_id=$(jq -er '.jobId' <<< "$reservation")
>   token=$(jq -er '.jobTicket' <<< "$reservation")
>   upload_token=$(jq -er '.uploadTicket' <<< "$reservation")
>   printf 'Job ID: %s\n' "$job_id"
>
>   curl -fsS --upload-file "$zip" "$base/api/v1/jobs/$job_id/source" \
>     --header @- \
>     -H 'Content-Type: application/zip' <<< "Authorization: Bearer $upload_token"
>
>   for attempt in {1..60}; do
>     status=$(curl -fsS "$base/api/v1/jobs/$job_id" \
>       --header @- <<< "Authorization: Bearer $token" | jq -er '.status')
>     case "$status" in
>       succeeded)
>         curl -fsS "$base/api/v1/jobs/$job_id/artifacts/result.pdf" \
>           --header @- --output result.pdf <<< "Authorization: Bearer $token"
>         printf 'Saved result.pdf\n'
>         exit 0
>         ;;
>       reserved|uploading|queued|validating|running) sleep 2 ;;
>       *) printf 'Job %s: %s\n' "$job_id" "$status" >&2; exit 1 ;;
>     esac
>   done
>   printf 'Job %s is still pending; check the same job later.\n' "$job_id" >&2
>   exit 1
> )
> ```

Se ainda estiver pendente após 60 consultas, use o `jobId` exibido para consultar o mesmo trabalho mais tarde. Se `jobTicket` expirar, chame `POST /api/v1/job-tickets/{jobId}` com a chave de API que criou o trabalho. Os exemplos a seguir cobrem a reserva e o envio do ZIP.

## PowerShell {#powershell}

> [!DETAILS] Exemplo de PowerShell
>
> ```powershell
> $zip = Resolve-Path .\source.zip
> $bytes = [IO.File]::ReadAllBytes($zip)
> $sha = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
> $headers = @{
>   Authorization = "Bearer $env:LATEX_RENDER_API_KEY"
>   "Idempotency-Key" = [guid]::NewGuid().ToString()
> }
> $ticket = Invoke-RestMethod -Method Post `
>   -Uri https://latex-render.n624.jp/api/v1/render-tickets `
>   -Headers $headers -ContentType application/json `
>   -Body (@{size=$bytes.Length;sha256=$sha} | ConvertTo-Json)
> Invoke-WebRequest -Method Put -Uri $ticket.uploadUrl `
>   -Headers @{Authorization="Bearer $($ticket.uploadTicket)"} `
>   -ContentType application/zip -InFile $zip
> ```

## JavaScript / TypeScript {#javascript-typescript}

> [!DETAILS] Exemplo de JavaScript / TypeScript
>
> ```typescript
> import { readFile } from "node:fs/promises";
> import { createHash, randomUUID } from "node:crypto";
>
> const zip = await readFile("source.zip");
> const sha256 = createHash("sha256").update(zip).digest("hex");
> const response = await fetch(
>   "https://latex-render.n624.jp/api/v1/render-tickets",
>   {
>     method: "POST",
>     headers: {
>       Authorization: "Bearer " + process.env.LATEX_RENDER_API_KEY,
>       "Content-Type": "application/json",
>       "Idempotency-Key": randomUUID(),
>     },
>     body: JSON.stringify({ size: zip.length, sha256 }),
>   },
> );
> if (!response.ok) throw new Error(`Reservation failed: ${response.status}`);
> const ticket = await response.json();
> const upload = await fetch(ticket.uploadUrl, {
>   method: "PUT",
>   headers: {
>     Authorization: "Bearer " + ticket.uploadTicket,
>     "Content-Type": "application/zip",
>   },
>   body: zip,
> });
> if (!upload.ok) throw new Error(`Upload failed: ${upload.status}`);
> ```

## Python {#python}

> [!DETAILS] Exemplo de Python.
>
> ```python
> import hashlib
> import os
> import pathlib
> import uuid
>
> import requests
>
> data = pathlib.Path("source.zip").read_bytes()
> headers = {
>     "Authorization": "Bearer " + os.environ["LATEX_RENDER_API_KEY"],
>     "Idempotency-Key": str(uuid.uuid4()),
> }
> response = requests.post(
>     "https://latex-render.n624.jp/api/v1/render-tickets",
>     headers=headers,
>     json={"size": len(data), "sha256": hashlib.sha256(data).hexdigest()},
> )
> response.raise_for_status()
> ticket = response.json()
> requests.put(
>     ticket["uploadUrl"],
>     headers={
>         "Authorization": "Bearer " + ticket["uploadTicket"],
>         "Content-Type": "application/zip",
>     },
>     data=data,
> ).raise_for_status()
> ```

## Fontes adicionais {#追加フォント}

As fontes enviadas são privadas. Só administradores podem compartilhar as próprias fontes. Outros usuários podem ler o original pelo TeX. Compartilhe apenas se a redistribuição for permitida.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Envie um ficheiro TTF, OTF, TTC ou OTC de até 32 MiB para `POST /api/v1/fonts` no formato `application/octet-stream`. O limite de `licenseText` é 64 KiB. O servidor registra o nome original `.otc` e salva o arquivo como `.ttc`. Um conflito de nomes interrompe toda a importação. Em todos os formatos, os nomes finais dos arquivos são comparados sem distinguir maiúsculas de minúsculas.

Use um nome de arquivo em ASCII de até 128 bytes, incluindo a extensão.
Envie uma linha JSON em UTF-8, LF e os bytes da fonte. Informe o tamanho total em Content-Length.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Use `fontIds` ao renderizar um Source ou salvar uma revisão. Edições e prévias do rascunho herdam a seleção. MCP não permite enviar fontes. Fontes adicionais exigem LuaLaTeX ou XeLaTeX. Selecione até 16 fontes (64 MiB). `"fontIds": ["font_…"]`

Ao tentar salvar o rascunho novamente, a ordem de `fontIds` não importa. Omita o campo para herdar as fontes ou envie `[]` para limpar a seleção.

Você pode usar arquivos Regular e Bold da mesma família. Use nomes de arquivo e de estilo distintos. O peso, a inclinação ou a largura deve variar. Use uma fonte variável sem outras da mesma família.

Para verificar os tipos de letra, envie `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` ou `{"projectId":"project_…","revisionId":"revision_…"}` para `POST /api/v1/fonts/check`. A resposta inclui `items`, `candidates`, `unavailable`, `truncated`.

Adicione `"diagnosis":{"characters":"A字"}` para obter o diagnóstico local em `diagnosis.items` na mesma ordem. A amostra admite até 32 unidades de código UTF-16. `not_checked` indica que não houve verificação. Nenhuma fonte é baixada ou selecionada.

Envie `GET /api/v1/job-tickets/{jobId}/diagnostics` com `Prefer: diagnostics-fonts` para obter `diagnostics.missingFonts`.

Os administradores podem enviar `{"fontIds":["font_…"]}` para `/fonts/export` e passar o ficheiro `application/octet-stream` recebido para `/fonts/import` (≤ 16 tipos de letra, 32 MiB). Para limpar envios expirados, envie `{}` para `/fonts/diagnose` e use o `plan` recebido em `{"repair":"…"}`.

Ao guardar, também é verificada a compatibilidade dos tipos de letra herdados com o motor escolhido. Cada processo pode exportar dois pacotes em simultâneo. `503 FONT_EXPORT_BUSY` indica que deve aguardar o número de segundos indicado em `Retry-After` antes de voltar a tentar.

Confira se a licença permite o uso no servidor, a incorporação e o compartilhamento. Envie um arquivo por vez, sem compactar.

Use LuaLaTeX para fontes variáveis. Fontes coloridas não são aceitas. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

Em `faces[]`, `version` indica a versão do arquivo ou uma string vazia se a versão for desconhecida. `licenseName` e `licenseText` só aparecem quando podem ser lidos. É possível registrar uma fonte com `fsType` diferente de zero. Se a incorporação for negada durante a conversão, o diagnóstico poderá indicar `font-embedding-restricted`.
