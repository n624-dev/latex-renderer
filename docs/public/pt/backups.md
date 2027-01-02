---
slug: backups
category: Hospedagem própria
title: Criar, verificar e restaurar backups
description: Conheça as diferenças entre backups periódicos e pontos de recuperação de atualizações, verifique um arquivo e restaure os dados.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "262c64fded99"
translatedFrom: "264d62cac203"
---

## O que é salvo {#何が保存されるか}

Os backups agendados incluem os PDF e SVG originais mantidos a longo prazo. Após a exclusão dos arquivos ativos, as cópias existentes os mantêm até expirar.

| Tipo | Conteúdo | Finalidade |
| --- | --- | --- |
| **Backup periódico** | Banco de dados SQLite e ZIPs de entrada referenciados por revisões ativas, rascunhos e prévias em andamento, PDFs e SVGs retidos a longo prazo nos projetos | Proteger o banco, os projetos e os documentos em edição |
| **Ponto de recuperação de atualização** | SQLite imediatamente antes da atualização, todo o armazenamento da aplicação e informações sobre a versão anterior | Investigar falhas e restaurar o estado anterior |
| **Backup separado da configuração do host** | Arquivos como `/etc/latex-renderer/`, chaves privadas, certificados TLS e estado do Akebi | Reconstruir o host após uma falha |

- Na prévia da restauração, `finalFiles` conta cada arquivo apenas uma vez.
- Depois de restaurar um backup periódico, abra o projeto no editor para gerar a prévia novamente. Os resultados de trabalhos temporários e os caches de trabalho ficam fora do backup.
- Proteja separadamente as configurações, os certificados e a chave de descriptografia (identidade age). **Guarde os backups criptografados e a chave em locais seguros diferentes para evitar perder ambos em um único incidente.**

## Criar um backup manual {#手動で作成する}

1. Entre como proprietário e abra **[Administração → Backups](/admin/backups/)**.
2. Selecione **Criar backup** e confirme. Confira o horário e o tamanho em **Backup mais recente**.
3. Por padrão, o servidor verifica automaticamente cada novo backup se tiver a chave de descriptografia. Para verificar novamente, selecione **Verificar backup mais recente**. Confira o horário em **Última verificação bem-sucedida**. Em **Cópias guardadas**, confira a data de criação do backup marcado como **Verificado**.
4. Em **Próxima limpeza**, confira as datas dos backups a excluir. Antes de salvar os limites, confira as datas em **Cópias a eliminar** e **Cópias a manter**.

### Criar e verificar pela linha de comando {#コマンドで作成-検証する}

Configure no cliente a chave Admin API de um proprietário e solicite o backup.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

A página de administração e o terminal mostram os horários do próximo backup, da verificação e da limpeza do sistema definidos pelo systemd. [Alterações de permissões desde a v1.12.2 Stable](/pt/docs/updates/#permission-changes)

Os proprietários veem o motivo na página de backups e nas notificações abertas. A falha continua visível durante a espera e a execução do próximo backup. Desaparece após um backup bem-sucedido. O horário do próximo início automático só aparece se for conhecido.

| Campo | Significado |
| --- | --- |
| `insufficient_space` | Não havia espaço livre suficiente. |
| `timeout` | O tempo limite do backup foi atingido. |
| `mismatch` | A comparação revelou uma diferença. |
| `key` | Houve um problema com a chave do backup. |
| `conflict` | Outra operação entrou em conflito com o backup. |
| `data_growth` | O volume de dados aumentou durante o backup. |
| `other` | O backup falhou por outro motivo. |

Para verificar novamente, execute `n624-latex admin backup verify`. Com `n624-latex admin backup status`, confira o nome do arquivo e a hora em `latestVerification`. O servidor salva o backup em `BACKUP_DIRECTORY`, por padrão `/var/lib/latex-renderer/backups`. Em clientes antigos sem o comando `backup`, use a página de administração acima.

Na seção **Capacidade e prazos** da configuração do servidor, escolha diariamente às 02:15 (padrão), a cada 12 horas às 02:15 e 14:15 ou semanalmente aos domingos às 02:15. Os horários seguem o fuso horário do servidor.

Na primeira instalação, o assistente pode criar o primeiro backup e sugerir limites de retenção com base no tamanho dele e no espaço livre. Revise e confirme os limites e a lista de exclusão para ativar a limpeza. Também é possível concluir a configuração e voltar a esta etapa depois. Em uma instalação não interativa, use [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` mostra a programação configurada, os limites sugeridos e o plano atual de retenção local. Informe `--max-age-days`, `--max-generations` e `--max-total-bytes` juntos para visualizar previamente a lista de exclusão e os avisos. Depois da revisão, use `backup retention set` com os mesmos limites, o `previewToken` retornado em `--preview-token`, `--reason` e `--yes`. Após uma atualização, as políticas existentes também aguardam essa confirmação. A confirmação faz a limpeza imediatamente e, depois, a cada backup bem-sucedido. O arquivo mais recente e o mais recente com restauração verificada ficam protegidos. As cópias enviadas seguem a própria política de retenção.

Para deixar espaço livre para outras tarefas, abra **Capacidade e prazos** → **Configurações avançadas** na configuração do servidor e defina em bytes as reservas da área temporária e do destino dos backups. Ambas são `0` por padrão e são somadas ao espaço estimado. Se os dois locais estiverem no mesmo sistema de arquivos, a verificação soma as duas estimativas e usa a maior reserva. As configurações valem a partir do próximo backup. As opções correspondentes de `sudo n624-latex server config` estão na [referência de configuração do servidor](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Verificar em outro host {#別のホストで検証する}

1. Copie o arquivo `.tar.age` para um host Linux de verificação. Prepare GNU `tar`, `age`, uma versão compatível do Node.js (24 ou 26) com `node:sqlite` e a chave de descriptografia. Para guarda de longo prazo, mantenha o arquivo e a chave separados.
2. [Baixe, verifique e extraia a distribuição do servidor](/pt/docs/self-hosting/#v1-6-9をダウンロードして検証) correspondente à versão que criou o backup. Ajuste `asset=` de acordo com `version=`. Informe a versão no primeiro `version=`, configure `release_dir` com o diretório extraído e execute o script da distribuição.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

A mensagem `restore_test.completed` indica que a verificação terminou. O teste verifica a consistência do SQLite e dos ZIPs de entrada extraídos em um diretório temporário. Em backups recentes, `application.version` e `application.commit` identificam a versão que criou o backup. Em backups antigos com `application: null`, consulte seus registros para saber qual versão estava em uso. Para testar um backup externo, recupere o arquivo do local onde ele está armazenado.

- `projectFinalArtifactCount` — PDFs e SVGs retidos a longo prazo nos projetos

## v1.7.2 Guardar uma cópia {#save-172}

Após a primeira atualização para a v1.7.3, copie o ponto de recuperação verificado da v1.7.2 para fora da pasta sujeita a limpeza automática antes de avançar. Por padrão, são mantidos dois pontos. Substitua `POINT_ID` pelo ID de `release.version = 1.7.2`.

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## Examinar um ponto de recuperação após uma falha {#更新失敗後の復旧点を確認する}

Se uma atualização falhar e aparecer `RECOVERY_REVIEW_REQUIRED`, consulte o estado do ponto de recuperação com privilégios administrativos.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Consultar o estado em versões anteriores
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Antes da verificação prévia)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Confira o ID do ponto (`POINT_ID`), as versões da aplicação e do atualizador, o esquema do banco e os serviços em execução. Se precisar restaurar os dados, preserve uma cópia do arquivo e da configuração atual em outro lugar.
2. Execute `acknowledge` somente após investigar e confirmar que os dados dispensam restauração e que você pode retirar a proteção do ponto.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Antes da verificação prévia)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` encerra a análise e retoma os serviços se as condições forem atendidas. Para restaurar dados, mantenha o ponto protegido e siga o procedimento abaixo.

## Restaurar dados {#データを復旧する場合}

**Restaurar backup**

`sudo n624-latex server setup --cui`

Use apenas um arquivo local de uma origem confiável. A descriptografia com `age` e a verificação de integridade não comprovam quem criou o arquivo.

Substitui o banco de dados, as contas, as tarefas e as entradas. Alterações posteriores e arquivos fora do backup serão perdidos. No servidor, use o nome de um backup local da mesma versão. Confira `lostOrChanged` e substitua `ID` pelo valor de `approval`. Após interrupção, execute `recover`. Confira os acessos antes de desbloquear.

`server restore` substitui `storage/fonts/` pelas fontes registradas e verificadas do mesmo backup do banco de dados. Se um backup antigo não contiver fontes, a prévia mostrará `restoreFonts: false` e as fontes atuais serão mantidas.

Se o resultado mostrar `fontsourcePaused: true`, alguns registros da primeira verificação podem estar ausentes. Apenas os downloads e as atualizações do Fontsource ficam pausados. As fontes e os documentos restaurados continuam disponíveis.

Podem faltar registros criados após o backup. Se não restar registro de uma versão de um arquivo, o próximo download aprovado na inspeção contará como o primeiro. Todos os hashes preservados ainda devem coincidir.

Na administração, abra [Tipos de letra](/admin/fonts/) e verifique os arquivos salvos ou execute `n624-latex admin system preview-fontsource`. Após a verificação bem-sucedida, confirme uma vez na mesma interface. Na CLI, use `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` com o token recebido. Qualquer divergência impede a confirmação.

`BACKUP_INPUT_UNAVAILABLE` — A tarefa foi cancelada porque os dados de entrada não constavam da cópia de segurança.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

As alterações posteriores ao backup serão perdidas. Esta versão não permite reverter apenas a aplicação. Ensaie a restauração dos dados em um host de teste antes de executá-la em produção.

1. **Identifique o destino e preserve o estado atual.** Localize o backup e a versão da aplicação compatível com o esquema. Antes de alterar o ambiente de produção, guarde separadamente o banco, o armazenamento e a configuração atuais.
2. **Pare os serviços.** Sob o bloqueio administrativo compartilhado, pare todos os serviços e temporizadores que gravam no banco ou no armazenamento para evitar conflitos com atualizações e limpeza.
3. **Extraia e verifique.** Descriptografe e extraia o arquivo em um diretório privado vazio e verifique sua integridade. Se usar um ponto de atualização, compare também `summary.json`, gerenciado por root, com o manifesto interno.
4. **Restaure um único instante.** O SQLite e o armazenamento das entradas e saídas devem pertencer ao **mesmo ponto de recuperação**. Em um backup periódico, coloque cada ZIP no local verificado `storage_key` indicado pelo banco restaurado. Use as versões, os arquivos de configuração, os proprietários e as permissões correspondentes. Restaure cada arquivo de `projectFinalArtifacts` no caminho verificado `storagePath` sob a raiz do armazenamento.
5. **Restaure as fontes registradas.** Restaure cada fonte de `manifest.fonts` no caminho verificado `storagePath`, relativo à raiz do armazenamento. Use o mesmo proprietário e as mesmas permissões dos demais arquivos armazenados. Para backups antigos sem fontes, mantenha `storage/fonts/` intacto.
6. **Inicie e verifique.** Teste o login, a conversão de um projeto salvo, o download dos resultados e a criação de outro backup. Se a exportação da auditoria parar por divergência de posição, siga a [recuperação dos registros de auditoria](/pt/docs/reference/#監査ログの復旧).

Consulte o [formato dos backups operacionais e as verificações](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) e o [projeto dos pontos de recuperação de atualização](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Chaves de assinatura de tickets {#ticket-keys}

A restauração mantém as chaves do servidor de destino e o prazo de revogação mais longo entre os dois bancos de dados.
