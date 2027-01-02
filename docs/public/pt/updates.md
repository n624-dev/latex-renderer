---
slug: updates
category: Hospedagem própria
title: Atualizar o servidor ou voltar à versão anterior
description: Aplique uma versão estável, confira o resultado e escolha uma forma de recuperação se a atualização falhar.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "1609b18b2cbf"
translatedFrom: "5a02f5715f50"
---

## Alterações de permissões desde a v1.12.2 Stable {#permission-changes}

Duas permissões opcionais abrangem apenas o download e o registro das suas fontes privadas. Fontes compartilhadas ou de outras pessoas ficam de fora. Ambas vêm desativadas. Atualizações, reconexões e trocas de chaves não as adicionam automaticamente a consentimentos existentes, concessões antigas de `mcp` ou chaves.

- Para Remote MCP e MCP público, reconecte-se, marque **Permitir baixar e registrar fontes pessoais** (`mcp:fonts:prepare`) na página de consentimento do Renderer, aprove e atualize a lista de ferramentas.
- `render:fonts:prepare` — O Local MCP só poderá obter e registrar fontes privadas do titular da chave. Sem essa opção, a ferramenta não aparece na lista. Até que a ferramenta esteja disponível, esta permissão não aparecerá no formulário web de emissão de chaves. A ferramenta também exige `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. A rotação, a atualização e a reconexão não adicionam a permissão às chaves existentes.

Sem a permissão, a ferramenta continuará oculta mesmo após o lançamento. Só a escolha é salva.

Os administradores podem salvar todas as configurações de fontes externas em uma única solicitação à API de administração. Os downloads e o acesso de usuários comuns ficam desativados por padrão, inclusive em servidores existentes. Só o Google Fonts vem selecionado. Salvar não inicia downloads nem atualizações automáticas.

Para administradores do servidor, apenas `backup request` passa a ler quatro propriedades de `latex-renderer-backup.timer` (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`) para mostrar o horário do próximo backup automático. Não pode alterar temporizadores, consultar outros nem listar tarefas. Com políticas antigas, o horário pode não aparecer.

Após a inicialização, `latex-renderer-ingress-completion.service` verifica a recuperação do HTTPS. A única exceção de gravação é `/etc/latex-renderer/installation-transaction`. Os usuários não ganham permissões.

## Antes de atualizar {#更新する前に}

Na [Administração](/admin/fonts/), escolha as origens e veja as fontes compartilhadas e o resultado da última atualização. Confira o espaço usado em [Fontes](/app/fonts/).

Abra o menu no fim da linha para desativar ou excluir uma fonte compartilhada. Expanda o nome para ver por que as atualizações automáticas estão desativadas. As fontes adicionadas manualmente não são atualizadas automaticamente.

Pode adicionar ficheiros mesmo com as transferências desativadas. O espaço usado pela conta inclui reservas ativas. A quota restante não garante espaço livre no disco.

Um administrador permite transferências da origem. O proprietário ativa o destino e as atualizações normais semanais. As verificações de segurança são automáticas. Mantêm-se as versões fixas e as pausas após o restauro.

Se uma atualização foi cancelada por alteração do local de armazenamento, o histórico apresenta esse motivo.

A atualização bem-sucedida permanece no histórico. Se a versão foi removida, o histórico indica que já não é possível voltar a ela.

As versões antigas ficam protegidas até decorrerem 30 dias sem referências. O servidor confirma que a criação, a inspeção e a publicação do arquivo terminaram e que o processo de cópia de segurança acabou de ler os tipos de letra. O mesmo arquivo tem de passar na verificação da geração atual.

A remoção não aguarda o fim do envio. As falhas de envio continuam a ser notificadas.

Mesmo com o histórico abreviado, cada destino pode mostrar o último motivo de adiamento registado e a hora da verificação. O estado atual do backup é desconhecido. A ausência de registo não confirma um adiamento nem a segurança da remoção.

O comando mostra até 10 destinos e as últimas 10 operações de cada um. O valor fixo da remoção de versões antigas não indica se está em curso.

`n624-latex admin system font-updates --format text`

Escolha um destino existente que lhe pertença. O exemplo ativa o destino e as atualizações normais semanais e desativa as de segurança. As três opções estão desativadas por predefinição. Substitua o ID, a revisão e o motivo. Em caso de conflito, volte a consultar. Guardar não inicia atualizações. Só as atualizações normais semanais podem ser executadas automaticamente. Para guardar, precisa de `admin:system:write`.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| O que você quer alterar | Onde alterar |
| --- | --- |
| Aplicação do servidor | **Administração → Atualizações de software** |
| Versão ou idiomas do TeX Live | **Administração → Ambiente TeX**. Consulte [Alterar o ambiente TeX](/pt/docs/self-hosting/#tex環境の初期設定). |
| Pacote APT local `n624-latex` | [Atualizar o pacote APT](/pt/docs/client/#apt-版の更新) |

[≤ v1.6.9](/pt/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Crie e verifique um backup criptografado](/pt/docs/backups/#手動で作成する).
2. Escolha um horário com poucos trabalhos de conversão ativos.
3. Mantenha o modo de manutenção em `normal`. O atualizador para e inicia os serviços necessários e executa uma conversão de teste.

## Antes de atualizar (v1.7.4–v1.7.8) {#update-preflight}

1. Instale [`n624-latex`](/pt/docs/client/#debian-ubuntu-の-apt-パッケージ) a partir do repositório APT assinado. A instalação do pacote por si só não altera o servidor. [Preparar o servidor](/pt/docs/self-hosting/#準備するもの)
2. Execute `sudo /usr/bin/n624-latex server update-preflight` e depois `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`, substituindo `VERSION` pela versão publicada pretendida.
3. Quando o Updater estiver ativo, aplique a mesma [`VERSION`](#正式版を適用する) à aplicação. Se as atualizações automáticas estavam ativas, a verificação prévia pausa-as até a aplicação e o Updater serem atualizados com sucesso. Guardar a política ou reverter manualmente cancela a retoma automática.

A verificação prévia regista automaticamente as ferramentas instaladas em separado se o executável do Node.js e todo o pacote Corepack corresponderem aos ficheiros oficiais indicados. Se utilizar outras versões suportadas ou se o servidor estiver sem ligação à Internet, [registe manualmente as ferramentas verificadas](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) e repita a verificação. Se a verificação prévia não puder reutilizar a versão necessária do GitHub CLI, o servidor precisa de acesso ao GitHub Releases para a transferir.

## Versões anteriores {#旧版からの更新}

Verifique a versão ativa do Updater após cada etapa.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Guardar uma cópia, v1.7.2](/pt/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [etapas acima](#update-preflight)

## Se a atualização parar {#更新が失敗した場合}

A página mostra **Etapa com falha** ou **Última etapa confirmada**, a causa, a versão atual e o que pode fazer a seguir. Em **Registo detalhado**, pode ver e copiar o ID da operação, o erro técnico e o registo.

- Se a página antiga mostrar `Release vX has no latex-renderer-server-X.tar.gz asset`, é necessária a verificação prévia. Se você tentou aplicar a versão, verifique se a busca por atualizações termina com êxito.
- `Update preflight paused.` Conclua as tarefas pendentes ou a recuperação indicada e repita a verificação. Repare ou reinstale a ferramenta indicada a partir de um pacote de confiança antes de tentar novamente.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Confira se há manutenção em andamento e volte ao modo `normal` antes de iniciar a atualização.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Siga as instruções para [examinar o ponto de recuperação após uma falha](/pt/docs/backups/#更新失敗後の復旧点を確認する).

## Aplicar uma versão estável {#正式版を適用する}

1. Entre como proprietário e abra **Administração → Atualizações de software** (`/admin/updates/`).
2. Selecione **Verificar atualizações**. A verificação apenas procura uma versão mais recente. Atualizar a lista pode iniciar uma atualização automática.
3. Escolha a versão sugerida ou use **Indicar versão** para introduzir e verificar a versão exata. Confira o destino, indique o motivo e selecione **Baixar, verificar e atualizar**.
4. Acompanhe as etapas e o tempo decorrido até o estado ser **Concluído com êxito**. O ID da operação aparece junto ao tempo decorrido.
   - Se a aplicação já estiver atualizada, mas o atualizador precisar de uma atualização, confira o resultado da mesma operação e os detalhes do atualizador.
   - A operação continua mesmo se você fechar o navegador. Se aparecer `502` durante uma reinicialização, aguarde a reconexão da interface. Até lá, a página mantém o último progresso confirmado.
   - Se o atualizador que executa a operação ainda não registar as etapas, só aparecem o estado e o registo. As atualizações e reversões do ambiente TeX na administração mostram o progresso da mesma forma.
   - Se a resposta se perdeu, outro proprietário ou o sistema de atualização automática pode ter iniciado a operação apresentada. Verifique a versão atual e o registo antes de tentar novamente.
5. Entre em outro navegador ou janela privada. Converta um documento representativo, teste o download do PDF e confira as versões da aplicação e do atualizador.

Execute `n624-latex admin update status --json` para ver em `toolchain.node` a versão do Node.js usada pelo Updater em execução e as versões principais compatíveis. `toolchain.corepack` mostra a versão instalada do Corepack, ou `null` quando não é possível determiná-la.

### Proxies reversos independentes ao atualizar da v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

O Updater da aplicação não altera as regras de proxy instaladas. A Renderer API atualizada encaminha ao Gateway independente as solicitações de ambiente, comparação de PDF e download avulso de Source que os proxies da v1.7.2 ainda enviam à porta 3100. Esse caminho aceita 120 solicitações por minuto, com rajada de 20, por endereço de cliente e depois retorna HTTP `429`.

Com as regras de proxy até a versão v1.10.x inclusive, a API do Renderer também encaminha solicitações de fontes. Preserve `Content-Length` nos envios.

Se o painel ou a tela do sistema na administração web, `n624-latex admin system status` ou o estado do sistema na Admin API informar que **a configuração do proxy reverso está desatualizada**, atualize as regras. Se o assistente gerencia o acesso, inclusive com Akebi LAN HTTPS, execute novamente `sudo /usr/bin/n624-latex server setup --web --ingress` e aplique as configurações revisadas.

Se você mesmo administra o Nginx, o Caddy ou o Apache, incorpore as regras correspondentes do exemplo em `deploy/reverse-proxy/` da nova versão, valide a configuração e recarregue o proxy. As novas regras enviam `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` e `/api/v1/sources/downloads/*` diretamente para `127.0.0.1:3105`. Mantenha o nome do host, as configurações de TLS e os controles de acesso.

## Notificações e atualizações automáticas {#通知と自動更新}

Na política de atualização, escolha verificar e notificar (padrão) ou aplicar automaticamente após a verificação.

- A atualização automática abrange somente versões estáveis.
- Quando uma atualização automática começa, o serviço systemd correspondente espera o término. Ele é concluído com sucesso depois que a aplicação e o Updater mudam de versão e registra uma falha se a atualização parar ou falhar.
- Para testar uma versão candidata em um ambiente dedicado, informe a tag publicada no formato `vX.Y.Z-rc.N`.

## Voltar à versão anterior {#前の版へ戻す}

Esta versão não permite reverter apenas a aplicação. Restaure o banco de dados e todo o armazenamento a partir do ponto de recuperação verificado anterior à atualização, com a versão com atestado de origem indicada no manifesto do ponto de recuperação. [restauração de dados](/pt/docs/backups/#データを復旧する場合)

O valor máximo de `schema_migrations.version` deve corresponder ao número do último arquivo em `deploy/migrations` dessa versão (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Essas versões aceitam avisos de segurança assinados do TeX. Remova as substituições do Runtime para a v1.7.2 que restarem e deixe o Image Manager encerrar qualquer pausa após uma nova verificação. A pausa pode continuar enquanto nenhum catálogo de avisos for publicado. Nesse caso, ela termina após a publicação ou a atualização para a v1.8 ou posterior.

Somente ao voltar à **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)**, preserve o Runtime com substituições de configuração e salve a saída de `--record-recovery-pause` no registro de recuperação.

Enquanto a v1.7.2 está ativa, ficam pausadas a verificação dos avisos de segurança assinados do TeX, a proteção na ativação, as correções e novas tentativas automáticas e a verificação automática de imagens. Evite **Procurar a versão mais recente**, **Aplicar alterações** e a reversão do ambiente TeX. Essas operações manuais podem substituir a Runtime sem uma verificação assinada.

Para restaurar a proteção, atualize para a v1.8 ou posterior. Nas versões v1.7.3–v1.7.8, a pausa pode continuar até que um catálogo de avisos seja publicado. O resultado da nova verificação aparece em **Administração → Ambiente TeX**. O Image Manager compara a Runtime ativa com o ponto de verificação assinado atual. Se não puder substituir com segurança uma Runtime afetada, a conversão continua e um aviso é exibido. As atualizações automáticas de segurança tentam novamente, se estiverem ativadas.

A criação e a execução das Runtimes TeX dependem da confiança na conta do worker e em seu daemon Docker rootless. A conversão usa o mesmo daemon. Se a conta ou o daemon forem comprometidos, as evidências de correções assinadas que o Image Manager obteve dele também deixam de ser confiáveis. Um builder pertencente ao Image Manager está previsto na [issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

Consulte [Migração e recuperação de versões anteriores](/pt/docs/reference/#旧版からの移行と特殊復旧) e a [especificação e a política de retenção do atualizador](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
