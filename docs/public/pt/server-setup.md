---
slug: server-setup
category: Hospedagem própria
title: Assistente de configuração do servidor
description: Configure autenticação, HTTPS e limites de execução em um servidor preparado usando um navegador ou terminal.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "bb034b8a2439"
translatedFrom: "8d2377fb6e50"
---

## Escolher o procedimento {#どの手順を使うか}

Para uma nova instalação, [prepare o servidor](/pt/docs/self-hosting/#準備するもの) e abra o assistente em um **navegador**. Em instalações existentes, o mesmo assistente permite alterar o login e os limites de execução.

- Execute `sudo /usr/bin/n624-latex server setup --plan` no servidor para verificar os pacotes necessários e o espaço livre. Resolva as pendências indicadas e repita a verificação.
- A configuração inicial tem cinco etapas. Após a instalação, verifique o estado na visão geral e aplique um grupo de configurações de cada vez. Use `--ingress` para abrir diretamente Rede e HTTPS. As verificações automáticas não prolongam a sessão. Ela termina após 10 minutos de inatividade ou 30 minutos no total.
- Se o Docker informar que faltam módulos do kernel em um host mínimo, siga as instruções e tente novamente. Por exemplo, se exigir `nf_tables`, um administrador deve executar `sudo modprobe nf_tables`.

## Abrir no navegador {#ブラウザで開く}

Conecte-se por SSH com a conta de implantação sem privilégios de root e execute o comando abaixo. **Mantenha o terminal aberto até o fim da configuração.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. Na instalação inicial, confira as tarefas de preparação e digite `PREPARE` para continuar. Aguarde o download da versão assinada, a preparação dos serviços e a criação e verificação do primeiro ambiente TeX.
2. Localize no terminal a URL de uso único. Ela vale por **5 minutos**.
3. Abra-a no servidor ou use **encaminhamento de porta por SSH** para acessar a mesma porta do seu computador. Se a porta exibida for `41234`, execute o comando abaixo em outro terminal local e abra no navegador a URL indicada pelo assistente.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Mantenha a URL de configuração privada e evite expor a porta à internet ou a um proxy reverso.

## Revisar e aplicar a configuração {#プレビューから適用まで}

1. **Escolha a forma de acesso e o método de login.** Em instalações novas, configure o HTTPS e o primeiro proprietário. Digite as senhas e os segredos de cliente OIDC nos campos ocultos correspondentes.
2. **Confira a prévia.** Verifique a URL pública e o método de acesso. Ao mudar de método, prepare a identidade de proprietário para o novo método enquanto ainda conseguir entrar.
3. **Aplique as alterações.** Aguarde o início ou a reinicialização dos serviços.
4. **Entre e crie um PDF.** Use outra janela do navegador para [verificar a instalação](/pt/docs/self-hosting/#導入完了の確認).

Se habilitar senhas e OIDC em uma instalação nova, cadastre primeiro o proprietário com senha e acrescente a essa conta os valores `issuer` e `subject` do OIDC. Nos limites de execução, o limite para iniciar indica a RAM livre antes de começar o trabalho, e o limite durante a execução indica a RAM que o contêiner pode usar.

Por padrão, ativado no Access e desativado no OIDC. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). A aprovação associa apenas a identidade verificada. O pedido exige a mesma origem e não cria uma sessão.

Se o assistente avisar que não foi possível gravar no log de auditoria, verifique o resultado da operação. A falha na gravação não desfaz as alterações já aplicadas.

Em um servidor independente já instalado, abra **Atualizar a configuração HTTPS gerenciada pelo assistente** na visão geral do navegador ou no menu do terminal. Você pode desativar ou reativar as atualizações da configuração do Nginx dedicado se o gerenciamento for verificado. Um arquivo antigo sem registro exige correspondência exata e uma única confirmação do administrador. Se você gerencia o arquivo, não confirme. A política é salva para futuras atualizações. A configuração ativa do Nginx permanece igual.

[Admin Web](/admin/system/) — **Gestão da configuração HTTPS**

`n624-latex admin system status --json` mostra o estado da gestão de HTTPS. Se o serviço de atualização não puder verificar o estado atual, aparece `unavailable`. `managed` por si só não autoriza atualizações automáticas. Continue gerenciando seu próprio proxy separadamente.

- Consultar a política no servidor — `sudo n624-latex server config ingress-policy status --format text`
- Verificar após interrupção da configuração — `sudo n624-latex server config status`
- Somente se for preciso recuperar a configuração — `sudo n624-latex server config recover`

Se houver recarga pendente ou conflito entre registros, pare e preserve os registros para análise local.

## Revisar uma alteração interrompida {#中断した変更を確認する}

- Se perder a conexão depois de começar a aplicar as alterações, primeiro confira o resultado da mesma operação.
- Se o processo do assistente tiver terminado, reinicie-o para o mesmo destino e selecione **Recover** na web ou **`RECOVER`** no terminal. Caso um proprietário já tenha sido registrado, o assistente reutilizará o registro e continuará até a confirmação. Esse procedimento recupera a configuração e não restaura um backup anterior do banco.
- Os arquivos de recuperação podem conter segredos TLS ou OIDC. Evite editá-los manualmente. Ao pedir ajuda, informe apenas o código de erro exibido e a etapa.

## Abrir no terminal {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Abra uma categoria e selecione as configurações que deseja alterar. Pressione Enter para manter um valor. Volte ao menu para revisar as alterações. Configure o HTTPS automático na LAN na categoria de rede e HTTPS.

A configuração inicial mostra requisitos e espaço livre. Você pode registrar o agente ou pular essa etapa. No servidor instalado, consulte o estado e a recuperação após atualizar, gerencie o agente ou escolha a recuperação local. Confira o alvo antes de digitar `APPLY`. Revogar todas as chaves externas também desativa as de renderização. Em `n624-latex admin`, escolha `tex` → `history` para ver motivos e resultados.

No terminal, omita `--approval` em `config apply`, ao mudar o relé HTTPS ou ao trocar ou remover chaves de tickets. Confira o plano e digite `y` para aplicar. Em `restore apply`, digite o nome exato do backup.

Se a restauração for interrompida, escolha `RECOVER` no menu de restauração e digite `RECOVER` para confirmar, mesmo que a lista não carregue.

### Configuração não interativa {#non-interactive-server-settings}

Use estes comandos para a primeira instalação com HTTPS próprio ou Cloudflare e para alterar autenticação, publicação, limites e inatividade. Consulte o esquema e confira as mudanças e seus efeitos. Guarde o ID retornado em `approval` e repita a mesma alteração.

Na [configuração inicial](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`), omita `--reason`. Este exemplo altera o limite da fila em um servidor existente.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

A saída padrão é JSON. Use `--format text` para ver tabelas. Os códigos de saída são 0 para sucesso, 2 para entrada ou aprovação inválida, 3 para autenticação ou permissões, 4 para falha e 5 quando é necessária recuperação. Após uma interrupção, consulte `server config status` e use `server config recover` se necessário. Prepare o proprietário com `server auth prepare-owner` antes de mudar de método. Forneça segredos pela entrada padrão ou por arquivos privados. [Primeira instalação, entradas privadas e referência JSON](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Recuperação interativa do login {#interactive-auth-recovery}

Consulte o OIDC com `server auth oidc status`. No terminal, use `server auth oidc confirm --owner-id ID` para aprovar um novo login do proprietário ou `server auth oidc discard` para excluir a cópia local anterior. Se um segredo vazar, revogue-o imediatamente no provedor. Exclua a cópia local armazenada.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Use um terminal privado de root sem gravação. Para OIDC, desative antes o registro de corpos, consultas, cabeçalhos e respostas na borda. Digite `POLICY` para restaurar a política de login anterior ou `RETAINED` para restaurar o segredo OIDC anterior confirmado. A entrada fica oculta. `Ctrl+C` cancela antes da aprovação.

**OIDC**  Em uma janela privada, abra `/login/recovery/` no site público confiável. Confira o host e a porta HTTPS antes de inserir o código de uso único. Confira o endereço do provedor antes de entrar.

### Alterar o limite da fila em um servidor em execução {#稼働中のキュー上限を変更する}

`system config` mostra o valor efetivo de cada configuração, a origem, o padrão do host, a unidade e o intervalo permitido. Por exemplo, para limitar a 50 todos os trabalhos não concluídos, na fila e em execução, use estes comandos.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Este comando remove a substituição e restaura o padrão do host.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Definições](/admin/settings/) → **Comprimento máximo da fila** → **Editar**. Para remover a substituição, escolha **Restaurar o valor padrão do servidor**, informe um motivo e confirme. Definir ou remover uma substituição exige acesso de gravação à Admin API. Somente um proprietário pode aumentar um limite.

Em Administração → Usuários, abra **Uso e limites** para ver o armazenamento e as tarefas em aberto, os limites e sua origem. Apenas proprietários podem aumentar os limites, inclusive ao restaurar o padrão. A redução preserva os arquivos e as tarefas aceitas. Cada usuário pode consultar seus limites em Armazenamento ou com `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Condições para iniciar uma renderização {#start-conditions}

Antes de iniciar, o Worker verifica a RAM livre, a pressão de memória, a pressão de E/S de disco e o espaço de armazenamento livre. Enquanto alguma condição não for atendida, os novos trabalhos permanecem na fila. Eles começam automaticamente quando todas são atendidas. Os trabalhos em andamento continuam. As verificações não reservam memória nem alteram o limite de memória de uma renderização em andamento.

A pressão (PSI do Linux) é a parcela dos últimos 10 segundos em que todas as tarefas ativas ficaram paradas à espera de memória ou de E/S de disco. Os limites padrão são 10% para memória e 50% para E/S de disco. Informe uma porcentagem acima de 0 e de até 100, ou `off` para ignorar essa verificação. A verificação da RAM livre continua valendo.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

A chave da pressão de memória é `renderer_memory_psi_limit_percent`. Com um limite alto ou `off`, o trabalho pode começar mesmo que o servidor tenha pouca memória ou o armazenamento esteja sobrecarregado. A renderização pode então tornar outros serviços mais lentos ou ficar sem memória. Somente um Owner pode aumentar um limite ou desativar uma verificação. Em servidores sem PSI, essas verificações são ignoradas.

Os backups agendados, as atualizações agendadas do TeX, a limpeza automática de imagens e a limpeza adicional de arquivos expirados também verificam essa carga antes de começar. Além disso, evita-se que um backup e o trabalho com imagens comecem ao mesmo tempo. Um backup agendado espera até 30 minutos. As atualizações do TeX e a limpeza de imagens esperam até 24 horas. Depois disso, começam mesmo sob carga, mas uma atualização do TeX informa um erro se o espaço livre ainda for insuficiente. A limpeza adicional de arquivos fica para a limpeza de hora em hora, que sempre é executada. Atualizações de segurança, recuperação, atualizações do aplicativo e tarefas iniciadas manualmente não esperam. A [página Sistema](/admin/system/) mostra as tarefas em espera e os motivos.

### Estados de funcionamento e métricas {#operating-states}

O painel **Estados de funcionamento** na página Sistema da administração e `health` em `n624-latex admin system status --json` mostram separadamente os serviços, o Worker, o Docker, a aceitação de novos trabalhos e o início das renderizações.

- A espera é uma parada normal. A próxima solicitação ou o próximo trabalho inicia o serviço.
- Enquanto faltam recursos no host, as renderizações esperam e começam sozinhas quando eles se recuperam. Isso não é uma falha e nenhum serviço precisa ser reiniciado.
- **Não verificado** significa que não há informação atual. O Docker só é verificado quando o Worker o utiliza.

O servidor também pode fornecer métricas Prometheus a um sistema de monitoramento. Elas ficam desativadas por padrão. Depois de ativadas, somente os administradores deste host podem lê-las por um socket local. Não estão disponíveis no site nem pela API. O servidor não guarda histórico e não envia nada para fora. Aplicar a configuração reinicia o Worker.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Consulte [estados de funcionamento e métricas (em inglês)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md) para o significado de cada valor, um exemplo com o node exporter do Prometheus e os limites.

### Criar com Image Manager {#runtime-builder}

Desativado por padrão. Prepare o construtor antes de ativar. O Runtime ativo continua em uso. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Manter imagens de renderização anteriores para as prévias {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Desative para economizar espaço. Se a imagem original não estiver disponível, as novas prévias usarão a imagem atual e poderão ter outra aparência. Os PDFs salvos e as prévias existentes não mudam.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Limitar novos trabalhos durante uma falta prolongada de recursos {#shortage-limit}

Por padrão, o servidor continua aceitando trabalhos quando faltam recursos e os deixa em espera. Ele também pode parar de aceitar novos trabalhos quando nenhum conseguiu começar durante uma quantidade definida de minutos seguidos. Informe de 5 a 1440 minutos. O valor padrão `0` desativa o limite.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Enquanto o limite está ativo, novos trabalhos, novas prévias de rascunho e novas tentativas retornam `503 RESOURCE_SHORTAGE`. Os trabalhos aceitos continuam em espera, e ainda é possível consultar e cancelar trabalhos e baixar resultados. O limite termina quando uma medição mostra que o trabalho pode começar, quando os recursos não podem ser lidos ou após dois minutos sem medições. Ele só volta a ficar ativo depois que todo o tempo passar novamente. Os modos de manutenção são independentes e o limite nunca os altera.

A [página Sistema](/admin/system/) mostra se o limite está ativo. Só um proprietário pode definir um tempo maior ou desativar o limite. Os 30 minutos acima são um exemplo, não uma recomendação baseada em medições. Observe o **Tempo de espera** nessa página e escolha um tempo maior que as faltas de recursos habituais do seu host.

### Retenção de resultados e fontes {#render-retention-controls}

**Aplicar a retenção aos dados existentes** — `POST /system/retention`, `admin:jobs:write`

- **Dados a alterar** — Resultados (`outputs`) / Ficheiros de entrada (`sources`)
- **Aplica-se a** — Um usuário (`--user <user-id>`) / Todos os usuários

Na administração, você pode pular uma página sem alterá-la. Apenas os prazos incluídos na contagem desta página serão encurtados. Se os dados mudarem, revise a mesma página e confirme o novo plano.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Ajuste as horas e a permissão para guardar por longo prazo nos limites do usuário. Só o proprietário pode ampliar o prazo do histórico, mesmo ao redefini-lo.

- Próxima limpeza — Conservação do histórico de entradas (`source_history_retention_days`), Conservação do registo de auditoria (`audit_log_retention_days`).
- Novos projetos (`project_output_mode`) — Temporária `timed`, Apenas versão final `final`, Conversões escolhidas `individual`, Última conversão bem-sucedida `latest`, Todas as conversões bem-sucedidas `all`
- Permitir guardar resultados de conversão sem prazo (`allow_project_artifact_pinning`) — Sim `allow`, Não `deny`

Se o servidor ou a conta não permitir guardar sem prazo, os resultados de novos projetos expiram independentemente da opção predefinida.

Use `--user` para definir um limite por usuário dentro do limite do servidor. Com `allow_project_artifact_pinning` em `deny`, novas retenções de longo prazo são bloqueadas. As atuais permanecem. Só um proprietário pode retirar o bloqueio.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

Em [Definições na administração](/admin/settings/), confira os valores atuais e visualize o impacto das mudanças. Também é possível usar `n624-latex admin system config preview <key> [value]`. Configure separadamente a retenção dos resultados avulsos, dos resultados de projetos e das fontes avulsas. Cada novo trabalho registra esses valores na admissão. As prévias de rascunhos também registram as configurações de retenção no momento da aceitação. Aplica-se aos novos trabalhos aceitos. Na limpeza de registros antigos sem valor registrado, vale o padrão do host. Consulte a [retenção dos resultados e a proteção dos downloads](/pt/docs/api/#render-retention).

### Versões anteriores e instalações manuais {#旧版-手動配置の場合}

> [!DETAILS] Executar server-setup.mjs diretamente
>
> Se você preparou o servidor sem APT, com usuário dedicado, Node.js e Docker sem root, e colocou uma versão verificada em `/opt/latex-renderer/current`, chame `server-setup.mjs` diretamente. Para preparar um novo host, consulte as [instruções manuais](/pt/docs/self-hosting/#現在の提供状況).
>
> | Tarefa                                         | Argumento de inicialização | Condições                                                                               |
> | ---------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------- |
> | Alterar autenticação ou limites existentes     | `--existing`               | Proprietário registrado e serviços em funcionamento                                     |
> | Configurar e registrar o primeiro proprietário | `--initial`                | Distribuição e ambiente preparados, sem configuração operacional nem banco anterior     |
> | Alterar o HTTPS dedicado gerenciado            | `--ingress`                | HTTPS standalone dedicado. A migração de um Nginx compartilhado é uma operação à parte. |
>
> - **Interface de terminal**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Interface do navegador**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Consulte a [especificação de entrada e recuperação do assistente](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Chaves de assinatura de tickets {#ticket-keys}

Rode a chave na configuração do servidor. `server setup --web` / `server setup --cui`. Reserve alguns minutos para reiniciar as APIs. As renderizações em andamento continuam. Normalmente, remova a chave antiga após 35 minutos. Se houver vazamento, o proprietário deve revogá-la já em Administração → Sistema. Seus tickets em aberto perderão a validade.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Recuperação pendente — `sudo n624-latex server config recover`

## Definições e requisitos dos tipos de letra {#font-status}

Num servidor já instalado, a opção **Definições e requisitos dos tipos de letra** no menu do terminal indica como consultar as atualizações.

**Inicie sessão como administrador → [Tipos de letra](/admin/fonts/) → Transferência de tipos de letra externos**

As transferências e o acesso dos utilizadores comuns estão desativados por predefinição. Apenas o Google Fonts está pré-selecionado. Pode adicionar ficheiros mesmo com as transferências desativadas.

Escolha as origens, permita as transferências e guarde as definições. Autorize separadamente o acesso dos utilizadores comuns.

Um administrador permite transferências da origem. O proprietário ativa o destino e as atualizações normais semanais. As verificações de segurança são automáticas. Mantêm-se as versões fixas e as pausas após o restauro.

As versões antigas ficam protegidas até decorrerem 30 dias sem referências. O servidor confirma que a criação, a inspeção e a publicação do arquivo terminaram e que o processo de cópia de segurança acabou de ler os tipos de letra. O mesmo arquivo tem de passar na verificação da geração atual.

A remoção não aguarda o fim do envio. As falhas de envio continuam a ser notificadas.

Para consultar os seus alvos de atualização e o respetivo histórico, execute este comando com a sua chave de administrador. A chave precisa de permissão para ler informações do sistema `admin:system:read`. O valor fixo da remoção de versões antigas não indica se está em curso.

`n624-latex admin system font-updates --format text`

## Envio de notificações {#notification-delivery}

O envio vem desativado. Após a instalação, o proprietário do servidor pode escolher eventos por destino no navegador ou terminal, salvar e enviar um teste. Use HTTPS com chave HMAC de pelo menos 32 caracteres ou SMTP. Para SMTP, escolha TLS desde o início (geralmente na porta 465) ou STARTTLS (geralmente na porta 587).

Selecione cada evento de fonte separadamente. Os nomes de fontes pessoais, arquivos, documentos e projetos são omitidos.

Escolha os eventos. Deixe todos os campos do destino em branco para mantê-lo. Alterar ou desativar o destino apaga as mensagens pendentes. Se você mantiver o destino, só serão excluídas as mensagens pendentes dos eventos desmarcados.

Os testes usam o destino salvo. Aplique primeiro as alterações deste canal. Confira o ID antes de confirmar. Ele muda quando você substitui o destino e não revela o endereço.

Se o teste está na fila, o servidor o aceitou. Confirme o recebimento no destino. Em caso de dúvida sobre a aceitação, confira o estado da entrega nas notificações do Admin Web antes de tentar novamente.

Se o destino salvo ou os eventos deste canal mudarem durante a revisão, o assistente cancela o salvamento, a desativação ou o teste. Reabra as configurações de envio de notificações e confira os valores atuais.

O servidor avisa quando um problema surge ou é resolvido, com até cinco tentativas. Os proprietários podem verificar falhas e a fila, corrigir as configurações e enviar um teste.

**Webhook (JSON)**

| Campo | Significado |
| --- | --- |
| `id` | ID do evento |
| `kind` | Tipo de notificação |
| `state` | Estado |
| `severity` | Gravidade |
| `time` | Data e hora |
| `text` | Mensagem |
| `link` | Link para notificações |
| `backupFailure` | [Motivo da falha (opcional)](/pt/docs/backups/). Exemplo — `data_growth` (O volume de dados aumentou durante o backup) |
| `nextBackupAt` | Próximo backup automático (UTC, opcional) |

Apenas eventos `backup_failed` no estado `opened` podem incluir os dois últimos campos.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
