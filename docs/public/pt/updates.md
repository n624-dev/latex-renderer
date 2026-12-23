---
slug: updates
category: Hospedagem própria
title: Atualizar o servidor ou voltar à versão anterior
description: Aplique uma versão estável, confira o resultado e escolha uma forma de recuperação se a atualização falhar.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Antes de atualizar {#更新する前に}

| O que você quer alterar | Onde alterar |
| --- | --- |
| Aplicação do servidor | **Administração → Atualizações** |
| Versão ou idiomas do TeX Live | **Administração → Ambiente TeX**. Consulte [Alterar o ambiente TeX](/pt/docs/self-hosting/#tex環境の初期設定). |
| Pacote APT local `n624-latex` | [Atualizar o pacote APT](/pt/docs/client/#apt-版の更新) |

[≤ v1.6.9](/pt/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Crie e verifique um backup criptografado](/pt/docs/backups/#手動で作成する).
2. Escolha um horário com poucos trabalhos de conversão ativos.
3. Mantenha o modo de manutenção em `normal`. O atualizador para e inicia os serviços necessários e executa uma conversão de teste.

## Antes de atualizar (v1.7.4–v1.7.8) {#update-preflight}

1. Instale [`n624-latex`](/pt/docs/client/#debian-ubuntu-の-apt-パッケージ) a partir do repositório APT assinado. A instalação do pacote por si só não altera o servidor. [Preparar o servidor](/pt/docs/self-hosting/#準備するもの)
2. Execute `sudo /usr/bin/n624-latex server update-preflight` e depois `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`, substituindo `VERSION` pela versão publicada pretendida.
3. Quando o Updater estiver ativo, aplique a mesma [`VERSION`](#正式版を適用する) à aplicação. O modo **Apenas verificar e notificar** permanece ativo até você reativar a aplicação automática.

A verificação prévia regista automaticamente as ferramentas instaladas em separado se o executável do Node.js e todo o pacote Corepack corresponderem aos ficheiros oficiais indicados. Se utilizar outras versões suportadas ou se o servidor estiver sem ligação à Internet, [registe manualmente as ferramentas verificadas](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) e repita a verificação. Se a verificação prévia não puder reutilizar a versão necessária do GitHub CLI, o servidor precisa de acesso ao GitHub Releases para a transferir.

## Versões anteriores

Verifique a versão ativa do Updater após cada etapa.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Guardar uma cópia · v1.7.2](/pt/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [etapas acima](#update-preflight)

## Se a atualização parar {#更新が失敗した場合}

No registro detalhado, confira o ID da operação e em que etapa ela falhou.

- Se a página antiga mostrar `Release vX has no latex-renderer-server-X.tar.gz asset`, é necessária a verificação prévia. Se você tentou aplicar a versão, verifique se a busca por atualizações termina com êxito.
- `Update preflight paused.` Conclua as tarefas pendentes ou a recuperação indicada e repita a verificação. Repare ou reinstale a ferramenta indicada a partir de um pacote de confiança antes de tentar novamente.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Confira se há manutenção em andamento e volte ao modo `normal` antes de iniciar a atualização.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Siga as instruções para [examinar o ponto de recuperação após uma falha](/pt/docs/backups/#更新失敗後の復旧点を確認する).

## Aplicar uma versão estável {#正式版を適用する}

1. Entre como proprietário e abra **Administração → Atualizações** (`/admin/updates/`).
2. Em cada atualização, digite a versão de destino exata e selecione **Verificar atualizações**. Digite a versão novamente logo antes de aplicar e confira na caixa de diálogo.
3. Selecione **Baixar, verificar e atualizar**, informe o motivo da alteração e selecione **Iniciar atualização**.
4. Anote o **ID da operação** e confira se o estado indica conclusão com êxito.
   - Se a aplicação já estiver atualizada, mas o atualizador precisar de uma atualização, confira o resultado da mesma operação e os detalhes do atualizador.
   - A operação continua mesmo se você fechar o navegador. Se aparecer `502` durante uma reinicialização, aguarde a reconexão da interface.
5. Entre em outro navegador ou janela privada. Converta um documento representativo, teste o download do PDF e confira as versões da aplicação e do atualizador.

## Notificações e atualizações automáticas {#通知と自動更新}

Na política de atualização, escolha verificar e notificar (padrão) ou aplicar automaticamente após a verificação.

- A atualização automática abrange somente versões estáveis.
- Para testar uma versão candidata em um ambiente dedicado, informe a tag publicada no formato `vX.Y.Z-rc.N`.

## Voltar à versão anterior {#前の版へ戻す}

Esta versão não permite reverter apenas a aplicação. Restaure o banco de dados e todo o armazenamento a partir do ponto de recuperação verificado anterior à atualização, com a versão com atestado de origem indicada no manifesto do ponto de recuperação. [restauração de dados](/pt/docs/backups/#データを復旧する場合)

O valor máximo de `schema_migrations.version` deve corresponder ao número do último arquivo em `deploy/migrations` dessa versão (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Essas versões aceitam avisos de segurança assinados do TeX. Remova as substituições do Runtime para a v1.7.2 que restarem e deixe o Image Manager encerrar qualquer pausa após uma nova verificação. A pausa pode continuar enquanto nenhum catálogo de avisos for publicado. Nesse caso, ela termina após a publicação ou a atualização para a v1.8 ou posterior.

Somente ao voltar à **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)**, preserve o Runtime com substituições de configuração e salve a saída de `--record-recovery-pause` no registro de recuperação.

Consulte [Migração e recuperação de versões anteriores](/pt/docs/reference/#旧版からの移行と特殊復旧) e a [especificação e a política de retenção do atualizador](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
