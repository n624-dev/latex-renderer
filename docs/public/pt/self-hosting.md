---
slug: self-hosting
category: Hospedagem própria
title: Administrar o LaTeX Renderer no seu servidor
description: Escolha uma configuração compatível, prepare o host e instale o serviço com atualizações e backups.
navOrder: 63
updated: "2027-01-02"
since: "v1.2.0"
revision: "a91d1ce2bb6a"
translatedFrom: "c6bf33bd1db8"
---

## Opções de instalação {#現在の提供状況}

Você pode montar um servidor instalando o [pacote APT](/pt/docs/client/#debian-ubuntu-の-apt-パッケージ) e executando o assistente. Ele configura o HTTPS, o método de login e o primeiro proprietário.

### Passos da instalação inicial {#初回導入の順序}

1. **Prepare o servidor.** Confira os [sistemas e formas de acesso compatíveis](#対応する構成) e [instale o Docker Engine e o Nginx](#準備するもの).
2. **Instale o pacote APT.** Siga as [instruções para Debian e Ubuntu](/pt/docs/client/#debian-ubuntu-の-apt-パッケージ) para instalar `n624-latex`.
3. **Configure o servidor.** Usando uma conta de implantação sem privilégios de root, execute `sudo /usr/bin/n624-latex server setup --plan`. Resolva os requisitos pendentes e continue com a [configuração no navegador](/pt/docs/server-setup/#ブラウザで開く).
4. **Crie seu primeiro PDF.** Abra a URL HTTPS configurada, [entre e converta um documento de teste](#導入完了の確認). O assistente prepara o primeiro ambiente TeX.

Para um servidor existente, consulte [Atualizar pela administração](/pt/docs/updates/). Para instalar a partir de um tarball, consulte as [instruções manuais](#v1-6-9をダウンロードして検証).

## HTTPS automático na LAN {#lan-内の自動-https}

O **Akebi** permite configurar uma URL HTTPS derivada do IP privado do servidor. Você pode começar com o serviço compartilhado de certificados. Consulte [Usar HTTPS na LAN com Akebi](/pt/docs/lan-https/).

## Configurações compatíveis {#対応する構成}

O APT permite novas instalações em um único host com `systemd` que execute Debian 12 ou 13 ou Ubuntu 24.04 ou 26.04, em amd64 ou arm64. A compilação LaTeX usa Docker sem root com usuário dedicado.

| Modo de implantação (`DEPLOYMENT_MODE`) | Entrada | Métodos de login |
| --- | --- | --- |
| `standalone` | Nginx, Caddy, Apache ou HTTPS na LAN (Akebi) | Senhas locais, OIDC ou ambos |
| `cloudflare` | Cloudflare Tunnel e um Worker | Cloudflare Access ou autenticação nativa (senhas, OIDC ou ambos) |

- **OIDC.** Permite usar o provedor de identidade (IdP) da sua organização.
- **Cloudflare Access.** Prepare uma aplicação Access para os usuários no Cloudflare.
- **Senhas locais.** Cadastre os usuários pela administração do servidor, sem um IdP externo.
- **Senhas e OIDC.** Habilite ambos na autenticação nativa com `AUTH_BACKEND=native`, `AUTH_PASSWORD_ENABLED=true` e `AUTH_OIDC_ENABLED=true`. Nas configurações anteriores com método único, use `AUTH_MODE`.

## Preparar o servidor {#準備するもの}

Instale as ferramentas privilegiadas a partir de pacotes de confiança em diretórios onde só root possa escrever. Se instalou o [Node.js 24/26 e o Corepack](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) em separado, registe-os antes da configuração inicial. Para atualizar, siga as [instruções da verificação prévia](/pt/docs/updates/#update-preflight).

Reserve 4 GiB para o Updater. Se enviar cópias de segurança, indique em `BACKUP_UPLOAD_EXECUTABLE` um programa de confiança fora de `/usr/local/bin`.

- **Conta de trabalho.** Conecte-se com uma conta sem privilégios de root e execute os comandos de configuração com `sudo`.
- **Disco.** A verificação inicial exige **pelo menos 5 GiB livres** em cada sistema de arquivos que contenha `/opt` ou `/var/lib`. Reserve espaço adicional para imagens TeX, versões, resultados e backups criptografados.
- **Docker Engine.** Instale o Docker Engine e `docker-ce-rootless-extras` pelo repositório oficial. O assistente configura o Docker sem root para a compilação. Consulte as instruções oficiais para [Debian](https://docs.docker.com/engine/install/debian/) ou [Ubuntu](https://docs.docker.com/engine/install/ubuntu/).
- **Nginx.** Instale-o com `sudo apt install nginx`. Novas instalações APT verificam a presença do Nginx mesmo se o acesso externo passar por Caddy, Apache ou Cloudflare.
- **Acesso e TLS.** Para HTTPS próprio, prepare o nome do host, o certificado e a chave privada e deixe livres o endereço e a porta do HTTPS integrado. Para o Cloudflare, prepare o Tunnel, o DNS e o Worker. Consulte os [requisitos de HTTPS na LAN](#lan-内の自動-https).
- **Credenciais**
  - O OIDC exige a URL do emissor, o ID e o segredo de cliente e o `subject` estável do primeiro proprietário.
  - O Cloudflare Access exige os dados da aplicação Access e o `subject` do proprietário.
  - Para senhas, prepare o nome de login e a senha inicial do proprietário.
- **Conectividade de saída.** O servidor precisa acessar por HTTPS o GitHub Releases e Attestations, o GHCR (`ghcr.io`), os arquivos do TeX Live e os repositórios de pacotes do Debian ou Ubuntu.
- **Pacote APT.** Inclui o Node.js. Consulte as [instruções de APT](/pt/docs/client/#debian-ubuntu-の-apt-パッケージ).

## Verificar a instalação {#導入完了の確認}

1. Abra `/admin/` na URL HTTPS configurada e entre como o proprietário registrado durante a instalação.
2. Abra `/app/` na mesma URL, selecione o [`main.tex` de exemplo](/pt/docs/#最短でpdfを作る) e clique em **Converter para PDF**.
3. Abra o PDF na página de resultados e confira se ele exibe o texto do exemplo.

> [!DETAILS] Verificações adicionais de serviços e saídas
>
> Administradores podem testar a conversão pela URL pública. A chave de API emitida pelo teste é revogada imediatamente depois.
>
> ```bash
> sudo sh /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh
> ```
>
> Você também pode verificar o acesso de um usuário comum, os guias públicos, os idiomas e a imagem indicados no ambiente TeX e saídas de uso frequente, como documentos em japonês ou SVGs.

### Cadastrar usuários e emitir chaves {#利用者と-api-キーの発行}

Assim que conseguir entrar como proprietário em `/admin/`, cadastre os usuários. Se houver vários métodos de login, escolha um primeiro.

- Para entrar com senha, digite pelo menos 12 caracteres ou escolha **Gerar senha**. Use **Copiar** e guarde a senha gerada em local seguro antes de criar o usuário. Depois não será possível vê-la.
- **Cloudflare Access / OIDC** — Envie primeiro o URL da aplicação. Após iniciar sessão, escolha **Pedir acesso**. Em **Administração → Utilizadores**, confirme a identidade, escolha a função e aprove ou recuse. Só o proprietário pode escolher um utilizador existente pelo nome ou e-mail. A associação concede todas as permissões da conta. Volte a iniciar sessão após a aprovação. O pedido expira em 14 dias. Após recusa, aguarde 7 dias. Se os pedidos estiverem desativados, ao criar o utilizador escolha **Adicionar com um identificador**.
- **Web e Remote MCP.** Crie o usuário em **Usuários**, registre a identidade para o método de login escolhido e forneça a URL da aplicação web.
- **CLI, Local MCP e API HTTP.** Crie uma conta de serviço vinculada ao usuário. Em **Chaves de API → Emitir chave de API**, emita uma chave de renderização com `render:create` e `render:read:own` (prefixo `lrk_...`) e entregue-a por um canal seguro. As chaves de API não funcionam enquanto a conta está desativada. Após a reativação, as chaves não expiradas nem revogadas funcionam se o proprietário estiver ativo.

### Substituir uma chave de API cujo segredo não foi recebido {#発行済み-api-キーのシークレットを受け取れなかった場合}

Se a chave foi emitida, mas o segredo, exibido uma única vez, não chegou ao destinatário, revogue-a e crie outra para a mesma conta de serviço com as permissões previstas.

Na CLI de administração, consulte o ID da chave emitida, a conta de serviço e as permissões. O exemplo emite novamente uma chave de renderização. Substitua os IDs, o nome e as permissões pelos seus.

```bash
n624-latex admin api-keys list --query render-client
n624-latex admin api-keys get KEY_ID
n624-latex admin api-keys revoke KEY_ID --yes
n624-latex admin api-keys create --service-account SERVICE_ACCOUNT_ID \
  --name render-client --scope render:create render:read:own
```

Em `/admin/`, abra **Chaves de API** e localize a chave pelo nome e prefixo. Em **Detalhes**, confira o ID da chave, a conta de serviço e as permissões. Clique em **Revogar** nessa linha e confirme. Depois, escolha **Emitir chave de API**, selecione a conta de serviço, o tipo de chave e as permissões previstas, informe um nome e clique em **Emitir**. Selecione **Copiar**, guarde a chave em um local seguro e selecione **Fechar**. A chave aparece apenas uma vez. Envie-a por um canal seguro.

## Ligar o Renderer ao gateway público {#ai-relay}

O administrador só precisa de ativar uma vez a retransmissão por HTTPS ou o agente.

**HTTPS**

Abra **Reencaminhamento HTTPS** na configuração do servidor para verificar o endereço público. `/mcp` e `/.well-known/oauth-protected-resource/mcp` têm de estar disponíveis por HTTPS na porta 443.

Também pode consultar o estado com `sudo n624-latex server ai https status --json`. Reveja a alteração com `sudo n624-latex server ai https enable` ou `sudo n624-latex server ai https disable` e repita o comando com `--approval ID` para aprovar. Normalmente, o Remote MCP reinicia. Se estiver parado ou tiver falhado, a desativação é guardada sem iniciar o serviço. O reencaminhamento continuará desativado no próximo arranque. A desativação mantém a chave partilhada com o agente.

**Agente**

`server ai` também aceita o nome anterior `server chatgpt`. Use `--skip` para adiar a configuração. Registe o agente com `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, configure e inicie o serviço separadamente. Verifique o estado com `sudo n624-latex server ai --status`.

`--stop` para e desativa o serviço. `--retire-key` revoga primeiro a chave e depois para e desativa o serviço. Para rodar a chave, acrescente `--rotate-agent-key` ao comando de registo. Após a rotação bem-sucedida da chave, reinicie o serviço do agente. Se voltar a registar após `--retire-key`, execute em vez disso `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.

[Adicionar a aplicação](/pt/docs/ai-connections/#アプリを追加する)

### Anexos do ChatGPT {#chatgpt-attachments}

Com Remote MCP direto ou retransmissão por HTTPS, o Renderer obtém os ficheiros. Se `REMOTE_MCP_FILE_ORIGINS` estiver ausente ou vazio, a importação fica desativada. Para o agente, consulte as [definições do gateway](#public-mcp-gateway).

A OpenAI não especifica os anfitriões de entrega. Se mudarem, uma lista fixa pode impedir a importação (`ATTACHMENT_ORIGIN_INVALID`). Para o ChatGPT, é prático definir `REMOTE_MCP_FILE_ORIGINS=*` em `/etc/latex-renderer/renderer.env`.

> [!WARNING]
> Use `*` isoladamente. Uma lista mista impede o arranque. Os utilizadores com sessão iniciada e `mcp:render` podem assim pedir ao serviço que aceda a URL HTTPS públicos na porta 443 dentro dos limites de tempo, tamanho e simultaneidade.
>
> Ambos os modos recusam credenciais, fragmentos, redirecionamentos, endereços IP literais, endereços não públicos e nomes conhecidos do Renderer e do gateway. Os nomes alternativos desconhecidos podem escapar à verificação. Não registe URL assinados nem nomes de anfitrião.

Execute `sudo systemctl restart latex-renderer-remote-mcp.service`. Atualize as ferramentas no ChatGPT, confirme `attachmentImport` em `get_renderer_capabilities` e teste a importação de um ZIP e a análise de um PDF. Para desativar, esvazie `REMOTE_MCP_FILE_ORIGINS`, reinicie e atualize as ferramentas.

Só para uma lista exata, invoque `get_profile` com uma conta de teste ligada diretamente ao Remote MCP. Atribua o ID a `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, reinicie e atualize as ferramentas. Anexe um exemplo no ChatGPT e invoque `verify_attachment_delivery_origin`. Devolve apenas a origem HTTPS sem obter o ficheiro. O gateway público não oferece esta ferramenta.

Indique em `REMOTE_MCP_FILE_ORIGINS` as origens HTTPS verificadas (nomes DNS, porta 443) separadas por vírgulas. Remova `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, reinicie e atualize as ferramentas.

### Gerir o seu próprio gateway público {#public-mcp-gateway}

Edite `/etc/latex-renderer-mcp-gateway/gateway.env`. Suspenda os novos envios e deixe terminar no mesmo processo as chamadas, os envios e as novas tentativas de conclusão antes de reiniciar o gateway.

Com um agente de saída, o gateway obtém os ficheiros. Na ausência de `GATEWAY_FILE_ORIGINS`, só é permitido `https://files.oaiusercontent.com`. Um valor vazio desativa a importação. Indique origens verificadas separadas por vírgulas ou use `GATEWAY_FILE_ORIGINS=*` para o ChatGPT. Aplicam-se as mesmas [regras de acesso e exclusões](#chatgpt-attachments). Após reiniciar, atualize as ferramentas e teste ZIP e PDF.

- [Limites de anexos](https://github.com/n624-dev/latex-renderer/blob/main/RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections) — Renderer (`REMOTE_MCP_MAX_ATTACHMENT_IMPORTS=8`, `REMOTE_MCP_ATTACHMENT_TIMEOUT_MS=45000`), Retransmissão pelo agente (`GATEWAY_MAX_ATTACHMENT_TRANSFERS=8`, `GATEWAY_ATTACHMENT_TIMEOUT_MS=45000`).
- As chamadas partilham `GATEWAY_MAX_OPERATIONS` (256 por processo) e `GATEWAY_MAX_OPERATIONS_PER_PROFILE` (normalmente 32 por perfil). `0` elimina o limite correspondente. Aumente ou remova o antigo `GATEWAY_MAX_OPERATIONS=2` para ultrapassar as duas chamadas.
- `GATEWAY_QUEUE_WAIT_MS` permite normalmente esperar 10000 ms. `0` implica recusa imediata. `GATEWAY_MAX_QUEUED` (16 no total) e `GATEWAY_MAX_QUEUED_PER_PROFILE` (normalmente 4 por perfil) limitam a fila. Se a fila estiver cheia ou o tempo de espera terminar, o gateway devolve `gateway_busy`. O limite também se aplica à espera pelo início de um download.
- As respostas acima de `GATEWAY_ORDINARY_RESPONSE_BYTES` (por predefinição 160 KiB) contam por inteiro para `GATEWAY_LARGE_BUDGET_BYTES` (por predefinição 48 MiB). `GATEWAY_MAX_RESPONSE_BYTES` limita cada resposta (24 MiB no exemplo). Ao atingir o limite global ou por perfil (`GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE`), as novas chamadas e as leituras por HTTPS e pelo canal de ficheiros do agente aguardam. Continua a ser possível cancelar. Se a resposta ocupar uma vaga ou memória, o prazo de entrega predefinido é de 60 segundos a partir do momento em que fica pronta, seja qual for o tamanho (`GATEWAY_REPLY_DELIVERY_MS`). Consulte os [limites de memória dos serviços](#service-memory-limits) e a [tabela completa de definições](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md).

`GATEWAY_NATIVE_UPLOADS=off` oculta os envios nativos por predefinição. `test` permite-os aos perfis indicados e `on` a todos. Ambos exigem `mcp:render`. Com todas as permissões tem 74 ferramentas por predefinição e 77 com envios. As descargas e a importação por URL são independentes.

Para `test`, invoque `get_profile` pelo gateway com cada conta. Copie cada `structuredContent.id` para `GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS` (um ou mais ID distintos, separados por vírgulas sem espaços). Deixe a lista vazia com `off` e `on`.

## Atualizações e reversão {#更新とロールバック}

### Atualizar a aplicação {#アプリケーションを更新する}

[Antes de atualizar](/pt/docs/updates/#update-preflight)

- Como proprietário, abra **Administração → Atualizações**. Consulte [Atualizar o servidor ou voltar à versão anterior](/pt/docs/updates/).
- Para mudar a versão ou os idiomas do TeX Live, abra **Administração → Ambiente TeX**. Consulte [Configurar o ambiente TeX](#tex環境の初期設定).

> [!DETAILS] 履歴資料　Migração e recuperação especial
>
> ### Migrar o atualizador root v1.2.x para separação de privilégios {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Consulte as [instruções de migração do atualizador](/pt/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合).
>
> ### GNU tar interrompe a extração com Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Consulte o [procedimento para erros de extração](/pt/docs/reference/#gnu-tarの展開がfunction-not-implementedで停止する場合).
>
> ### O bloqueio de alterações está em uso {#mutation-lockが使用中と表示される場合}
>
> Consulte como [identificar o processo que mantém o bloqueio](/pt/docs/reference/#mutation-lockが使用中と表示される場合).

## Backups {#バックアップ}

Para backups periódicos, pontos anteriores a uma atualização, testes de restauração e recuperação, consulte [Criar, verificar e restaurar backups](/pt/docs/backups/). Se a posição de exportação da auditoria divergir após a restauração, consulte [Recuperar registros de auditoria](/pt/docs/reference/#監査ログの復旧).

## Solução de problemas {#問題が起きた場合}

| Sintoma | O que verificar primeiro |
| --- | --- |
| Não consegue acessar `/app/` | DNS, certificado TLS, configuração do Tunnel ou proxy e ordem de inicialização dos serviços locais |
| Somente administradores não conseguem entrar | Identidade ou credencial explícita do proprietário, `AUTH_MODE`, emissor, público e funções |
| Não consegue obter a imagem TeX | Acesso HTTPS a `ghcr.io`, visibilidade do pacote e arquitetura da tag |
| Uma alteração de TeX demora muito | ID da operação e registros do Image Manager com dados sensíveis ocultos |
| Uma atualização é rejeitada | Imutabilidade da versão, digest do arquivo, caminho de atualização e espaço disponível |
| A preparação do host para devido a um caminho inseguro | Confira se `/var/lib/latex-renderer` pertence a `root:latex-renderer` e tem modo `2770` |
| Somente a tela de atualizações falha | Presença de `client-dist/manifest.json` na distribuição e estado do Admin Web |
| A conversão não começa | Estado da fila, pelo menos 5 GiB de espaço livre, serviço do trabalhador e socket do Docker sem root |
| Surgem problemas logo após uma atualização | Interrompa a admissão de novos trabalhos e confira as versões anterior e nova da aplicação e do ambiente antes de decidir se deve reverter |

Anote o ID da operação, a etapa da falha e um código de erro que possa compartilhar. Consulte [Solução de problemas](/pt/docs/troubleshooting/), [Segurança de contas e documentos](/pt/docs/security/) e [Configuração de implantação e arquivos de configuração (DEPLOYMENT.md)](https://github.com/n624-dev/latex-renderer/blob/main/DEPLOYMENT.md).

## Limites de memória dos serviços {#service-memory-limits}

Os serviços permanentes começam com limites provisórios de memória e tarefas. Os valores serão revistos após medições em hosts de produção.

| Serviços | `MemoryHigh` | `MemoryMax` |
| --- | --- | --- |
| `latex-renderer-api`, `latex-renderer-admin-api`, `latex-renderer-internal-api`, `latex-renderer-remote-mcp` | 1 GiB | 1,5 GiB |
| `latex-renderer-public-mcp-gateway` | 1,5 GiB | 2 GiB |
| `latex-renderer-web`, `latex-renderer-standalone-gateway`, `latex-renderer-public-mcp-agent` | 768 MiB | 1 GiB |

Cada serviço também define `TasksMax=256`, `MemorySwapMax=0` e `OOMPolicy=stop`. Se o kernel encerrar um processo da unidade para liberar memória, o systemd para o serviço e o inicia novamente.

Os limites contêm um único serviço fora de controle. Eles valem por unidade, não reservam RAM nem evitam a falta de memória em todo o host. As três APIs, o MCP remoto e a web têm juntos um `MemoryMax` de cerca de 7 GiB, ou 8 GiB com o gateway independente. Isso já excede a RAM de hosts pequenos. O gateway MCP público e o agente acrescentam 2 GiB e 1 GiB no mesmo host. Em hosts pequenos, reduza os limites para deixar RAM suficiente para o worker de renderização, seus trabalhos e o sistema operacional.

O Node.js dimensiona o heap de JavaScript com base nesses limites. Na prática, `MemoryHigh` limita o heap a pouco mais da metade de seu valor: cerca de 432 MiB com 768 MiB, 560 MiB com 1 GiB e 864 MiB com 1,5 GiB. As versões anteriores usavam a RAM do host.

Para alterá-los, execute `sudo systemctl edit UNIT` com o nome da unidade realmente em execução, acrescente os novos valores e reinicie o serviço:

```ini
[Service]
MemoryHigh=1536M
MemoryMax=2G
```

Em hosts instalados antes do serviço web unificado, ele se chama `latex-renderer-admin-web.service`. Crie o drop-in com esse nome. `systemctl status latex-renderer-web.service latex-renderer-admin-web.service` mostra qual está carregado. Os drop-ins em `/etc/systemd/system/UNIT.d/` são mantidos nas atualizações da aplicação.

Os limites do gateway MCP público e do agente precisam atender aos limites de solicitação configurados. Ao aumentar `GATEWAY_MAX_*` em `gateway.env` ou `RENDERER_RELAY_MAX_*` em `agent-limits.env`, aumente também `MemoryHigh` e `MemoryMax` do mesmo serviço. Para distinguir os tipos de falha, veja [Limites de memória dos serviços](/pt/docs/troubleshooting/#service-memory-limits) na solução de problemas.

## Armazenamento da saída de renderização {#output-storage}

O armazenamento de saída guarda arquivos temporários enquanto uma etapa de renderização está em execução. Antes de aceitar os resultados, o worker também verifica o tamanho lógico e o número de arquivos e diretórios. Documentos e saídas salvos têm limites próprios.

| Modo | Requisitos do host e proteção da saída |
| --- | --- |
| `auto` — Automático (recomendado) | Tenta primeiro **Volume ext4** e depois **Quota de projeto**. Os dois limites do sistema de arquivos precisam estar verificados. Se nenhum funcionar, usa **Monitorização** para que a renderização continue em hosts sem dispositivos loop ou cotas de projeto utilizáveis, como alguns convidados LXC. |
| `ext4-volume` — Volume ext4 | **Total** após a verificação do worker. Requer dispositivos loop utilizáveis, espaço em disco e as ferramentas `e2fsprogs` e `quota`. O serviço do host prepara um volume ext4 dedicado com limites de bytes e inodes. |
| `project-quota` — Quota de projeto | **Total** depois que o worker verifica limites rígidos de bytes e inodes aplicados no sistema de arquivos ext4 ou XFS existente. A configuração os atribui a um diretório dedicado. Com uma cota flexível ou que o worker não consegue ler, o limite correspondente fica sem verificação. O XFS pode usar `prjquota`. O ext4 precisa dos recursos `project` e `quota` e das cotas de projeto ativadas. |
| `zfs-quota` — Quota ZFS | No máximo **Parcial**. Requer as ferramentas OpenZFS e suporte a ACL POSIX. Um valor verificado de `quota` ou `refquota` do dataset pode fornecer um limite de bytes compartilhado. Os limites de bytes e objetos dos projetos ZFS são informados separadamente porque são aplicados de forma assíncrona. |
| `btrfs-quota` — Quota Btrfs | No máximo **Parcial**. Requer `btrfs-progs`, um subvolume dedicado e informações de cota que o worker possa ler. Um qgroup ou uma cota simples verificados podem fornecer um limite de bytes compartilhado. O Btrfs não fornece aqui um limite de número de arquivos. A contabilidade de cotas pode aumentar a carga, sobretudo com extents compartilhados e snapshots. |
| `external-storage` — Armazenamento externo | **Parcial** ou **Só monitorização**, conforme o que o worker consegue verificar. Use um ponto de montagem ou diretório já preparado, como um ponto de montagem do Proxmox LXC, uma partição dedicada, um volume LVM, um dataset, um subvolume ou um diretório com cota. Os limites valem para o espaço compartilhado. |
| `tmpfs` — tmpfs (não recomendado) | **Total** depois que o worker verifica a montagem. O TeX e sua saída compartilham a RAM do host, que pode se esgotar com documentos grandes. A configuração soma a cota de saída ao limite de memória do TeX e ao limiar de memória livre e avisa se o limite de memória do host não cobrir ambos. |
| `monitoring` — Monitorização | **Só monitorização**. O worker verifica a saída durante a renderização e interrompe as etapas que ultrapassam um limite. O uso pode ultrapassá-lo entre as verificações. |

**Total** significa que o sistema de arquivos aplica à área de trabalho um limite de bytes e um de inodes para arquivos e diretórios. **Parcial** significa que pelo menos um limite aplicável foi verificado em armazenamento compartilhado. **Só monitorização** significa que nenhum dos dois limites foi verificado para a saída configurada. O modo automático prefere um volume próprio porque nele pode definir ambos os limites sem alterar o sistema de arquivos existente. Com cota de projeto, pode reutilizar um sistema de arquivos em que essas cotas já estejam ativadas. Os modos ZFS, Btrfs e externo usam espaço compartilhado e precisam ser escolhidos explicitamente. Escolha também `tmpfs` explicitamente para renderizações completas. Em um worker com armazenamento em disco, uma etapa com cota menor pode usar um tmpfs privado com limite próprio de bytes e memória contabilizada.

Se um modo escolhido explicitamente ficar indisponível, o estado mostrará o motivo e o worker aguardará a recuperação antes de iniciar novas renderizações. Para mudar o modo, use a configuração do servidor.

Para ZFS, Btrfs e armazenamento externo, prepare em `/var/lib/latex-renderer/output-storage` um caminho separado, pertencente ao root e sem permissão de gravação para o grupo e outros. O worker e o UID mapeado do contêiner Docker rootless precisam conseguir atravessar os diretórios superiores. A configuração administra ali sua própria área de trabalho e as permissões. Ela não altera partições, sistemas de arquivos, montagens nem cotas do host. O Docker continua rootless, mesmo quando o host é um convidado LXC.

Na administração web, abra **Sistema → Status** e confira **Modo de saída configurado**, **Modo de saída efetivo**, **Sistema de ficheiros de saída**, os dois limites, **Proteção da saída** e **Última verificação da saída**, além de **Motivo da alternativa ou falha**, se aparecer. Os mesmos dados estão em `rendering.output` de `n624-latex admin system status --json`. No host, `sudo n624-latex server config status` os mostra como `output`, e `sudo /usr/bin/n624-latex server setup --plan` inclui o estado da saída e os avisos.

Para mudar o modo, abra `sudo /usr/bin/n624-latex server setup --web` ou `--cui` e escolha **Capacidade e prazos → Modo de armazenamento da saída**. Revise e aplique a alteração e depois confira o modo efetivo e os limites na administração. Para automatizar, visualize antes `--set runtime.outputMode=MODE` com `server config preview` e depois passe a mesma alteração e o ID retornado em `--approval` para `server config apply`.

## Alterar o ambiente TeX {#tex環境の初期設定}

A configuração inicial prepara o ambiente de compilação. Para adicionar idiomas ou mudar a versão do TeX Live, abra **Administração → Ambiente TeX** (`/admin/tex-environment/`). O exemplo a seguir aceita inglês e japonês.

| Configuração | Valor recomendado |
| --- | --- |
| Método de seleção | `latest` (para tags com data fixa, escolha uma compatível com sua arquitetura) |
| Idioma | `collection-langenglish`, `collection-langjapanese` |
| Atualizações automáticas normais | `weekly` |

Escolha **Método de seleção → Data** e introduza `2026-12-03-r2` (`-r2`–`-r99`) em **Versão**. As atualizações normais passam a manuais. Somente uma data sem sufixo permite criar localmente uma imagem ausente. A opção vem ativada por padrão. Com `operator.managerBuilder=true`, é necessária uma imagem base publicada.

- `n624-latex admin tex apply --image 2026-12-03-r2 --language collection-langenglish collection-langjapanese --auto-update off --reason "2026-12-03-r2" --yes`
- Verifique `current.debianSnapshot` na saída de `n624-latex admin tex status`.
- Encontre o ID com `n624-latex admin tex history` e consulte os detalhes com `n624-latex admin tex operation <id>`.

Escolha `daily`, `weekly`, `monthly` ou `manual` para atualizações normais. As etiquetas semanais e mensais são fixas. Ativar separadamente as atualizações de segurança permite aplicar correções assinadas mesmo no modo manual ou com uma imagem fixa. Veja a gravidade e as correções propostas com `n624-latex admin tex status` e o histórico com `n624-latex admin tex history`.

- Do pacote público no GHCR, baixa-se apenas a **imagem base** sem idiomas, fixada por digest. O servidor cria uma **imagem de execução** com os idiomas selecionados e o código atual do renderizador. Se existir uma imagem local com a mesma configuração, ela será reutilizada. As imagens de execução não são publicadas externamente.
- A criação da imagem continua mesmo se você fechar o navegador. Depois, confira o ambiente ativo e os idiomas na administração. Se o download falhar, verifique o acesso HTTPS a `ghcr.io` e a compatibilidade da arquitetura.

### Limpeza automática do disco {#自動容量整理}

> [!DETAILS] Limpeza de imagens não utilizadas e cache de compilação
>
> Por padrão, o Image Manager limpa as imagens gerenciadas sem uso a cada 24 horas. Protege a base e o ambiente atuais, suas versões anteriores para reversão e as imagens referenciadas na configuração. As demais podem ser removidas 24 horas após a criação. A limpeza usa 2 GiB como referência para o cache de compilação sem uso, sem impor um limite a todo o Docker.
>
> Ajuste os valores em `/etc/latex-renderer/renderer.env` e aplique-os com `sudo systemctl restart latex-renderer-image-manager.service latex-renderer-worker.service` enquanto não houver atualização do TeX em andamento.
>
> ```dotenv
> IMAGE_CLEANUP_INTERVAL_HOURS=24
> IMAGE_CLEANUP_RETENTION_HOURS=24
> IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true
> IMAGE_BUILD_CACHE_MAX_GIB=2
> ```
>
> - [`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES`](/docs/server-setup/#preview-runtimes) — Manter imagens de renderização anteriores para as prévias. Desative para economizar espaço. Se a imagem original não estiver disponível, as novas prévias usarão a imagem atual e poderão ter outra aparência.
> - `INTERVAL_HOURS` aceita `0` para desativar a limpeza ou um intervalo de `1` a `720` horas. A partir de 5 minutos após a inicialização, verifica-se a cada 5 minutos se uma limpeza deve ocorrer. Um bloqueio comum adia a limpeza durante atualizações e implantações. A limpeza manual pela web ou CLI remove itens desprotegidos sem aguardar o prazo de retenção.
> - `RETENTION_HOURS` aceita de `0` a `8760` horas e `BUILD_CACHE_MAX_GIB`, de `0` a `1024` GiB.
> - Desde `1.3.4-rc.2`, os metadados do Buildx do Docker sem root ficam isolados em `.docker/buildx-worker` no diretório pessoal do trabalhador para evitar conflitos de permissões com compilações feitas por root. A limpeza automática ignora imagens de configurações antigas e diretórios de recuperação manual. Exclua itens individuais somente após confirmar que são dispensáveis. Nunca remova diretamente o diretório de dados do Docker.

## Privilégios de instalação e operação {#sudoと通常運用の境界}

A instalação inicial prepara usuários de sistema, diretórios, unidades `systemd`, Docker sem root e arquivos de chaves com `sudo`. **Durante a operação normal, a web e a API de administração não recebem privilégios de `sudo`.**

- **Alterações no TeX.** São solicitadas ao Image Manager pertencente ao root por um socket Unix de permissões restritas.
- **Atualizações.** Um socket Unix se comunica com o controlador do Update Manager sem root, que delega operações fixas a um auxiliar root de curta duração.
- **Exclusão mútua.** Um bloqueio compartilhado serializa as alterações no TeX e as atualizações. A web e a API não permitem passar comandos, caminhos ou URLs arbitrários ao root.

## Configuração e segredos {#設定と秘密情報}

As configurações e segredos do host são armazenados fora da aplicação e da árvore de trabalho do Git, por exemplo em `/etc/latex-renderer/`.

| Caminho | Conteúdo | Modo recomendado |
| --- | --- | --- |
| `/etc/latex-renderer/renderer.env` | Perfil de acesso, URL, limites e configuração não secreta do IdP | `0640` |
| `/etc/latex-renderer/deployment.env` | Identificadores e tokens exclusivos do perfil Cloudflare | `0600` |
| `/etc/latex-renderer/update-manager.env` | Conta de implantação sem root | `0600` |
| `/etc/latex-renderer/gateway-worker.wrangler.jsonc` | Vinculações e rotas do Worker de produção | `0600` |
| `/etc/cloudflared/config.yml` | Ingresso do Cloudflare Tunnel | `0640` |
| `/etc/latex-renderer/secrets/` | Pepper e credenciais dos gerenciadores | Conforme o arquivo |
| `/etc/latex-renderer/ticket-keys/` | Chaves de assinatura de tickets (`TICKET_SIGNING_KEY_DIR`) | Pasta `0750`, ficheiros de chave `0440` |
| `/etc/latex-renderer/secrets/oidc-client-secret` | Segredo do cliente do perfil OIDC | `0440` |

> [!WARNING]
> Nunca envie ao Git nem cole em issues ou pedidos de ajuda arquivos `.env`, tokens Cloudflare, credenciais do Tunnel, chaves de API, bancos SQLite, documentos, PDFs ou registros reais sem edição. Os `*.example` do repositório são modelos para consultar os campos.

## Instalação manual a partir de tarball e versões anteriores {#手動配置-旧版向けの構築手順-tarball-導入}

Com APT e `sudo /usr/bin/n624-latex server setup`, o assistente executa ou orienta a extração, a preparação do host e o registro do proprietário. Expanda a seção a seguir se implantar `v1.12.2` manualmente ou precisar conferir os limites de acesso ou a mudança de autenticação.

> [!DETAILS] Baixar, verificar, implantar e registrar o proprietário com a v1.12.2
>
> Para uma nova instalação manual, use a versão estável [v1.12.2](https://github.com/n624-dev/latex-renderer/releases/tag/v1.12.2), arquivo `latex-renderer-server-1.12.2-managed.tar.gz`. A tag e os arquivos são imutáveis após a publicação. A implantação direta a partir da ramificação de desenvolvimento `main` e o `docker build` local do TeX ficam fora da operação compatível.
>
> ### Baixar e verificar a v1.12.2 {#v1-6-9をダウンロードして検証}
>
> Ajuste `asset=` de acordo com `version=`. A partir da v1.8, use `latex-renderer-server-$version-managed.tar.gz`. Nas versões anteriores, omita `-managed`.
>
> Prepare `curl`, `jq`, `tar`, `sha256sum` e uma CLI do GitHub compatível com `gh attestation verify`. O Node.js e o Corepack são instalados ao preparar o host mais adiante.
>
> Como usuário comum, execute o procedimento a seguir na mesma sessão Bash. São verificados o SHA-256 do GitHub Releases e a assinatura de proveniência do GitHub Actions. Os dados de proveniência são passados pela API pública a `gh`, sem conta nem token do GitHub. Se uma etapa falhar, `bundle_root` ficará indefinido. Corrija a causa e tente novamente.
>
> ```bash
> version=1.12.2
> repository=n624-dev/latex-renderer
> asset="latex-renderer-server-$version-managed.tar.gz"
> unset bundle_root
> work_dir=$(mktemp -d) &&
> bash -euo pipefail -s -- "$version" "$repository" "$asset" "$work_dir" <<'BASH' && bundle_root="$work_dir/latex-renderer-server-$version"
> version=$1
> repository=$2
> asset=$3
> work_dir=$4
> release_json="$work_dir/release.json"
>
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/releases/tags/v$version" \
>   --output "$release_json"
> jq -e --arg version "$version" --arg asset "$asset" '
>   .immutable == true and
>   .tag_name == ("v" + $version) and
>   any(.assets[]; .name == $asset and (.digest | test("^sha256:[a-f0-9]{64}$")))
> ' "$release_json"
>
> asset_url=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .browser_download_url' "$release_json")
> asset_digest=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .digest' "$release_json")
> curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
>   "$asset_url" --output "$work_dir/$asset"
> printf '%s  %s\n' "${asset_digest#sha256:}" "$work_dir/$asset" | sha256sum --check -
> attestation_response="$work_dir/attestations.json"
> attestation_bundle="$work_dir/attestations.jsonl"
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/attestations/$asset_digest" \
>   --output "$attestation_response"
> jq -ce '.attestations | length > 0' "$attestation_response" >/dev/null
> jq -c '.attestations[].bundle' "$attestation_response" > "$attestation_bundle"
> gh attestation verify "$work_dir/$asset" \
>   --bundle "$attestation_bundle" \
>   --repo "$repository" \
>   --signer-workflow "$repository/.github/workflows/server-release.yml" \
>   --source-ref "refs/tags/v$version" \
>   --deny-self-hosted-runners
>
> tar -xzf "$work_dir/$asset" -C "$work_dir"
> BASH
> ```
>
> ### Preparar o host {#ホストを準備}
>
> Instale `setfacl` para permissões de armazenamento, `bsdtar` para extração no atualizador restrito e `unzip` para verificar ZIPs. Siga as instruções oficiais para instalar o Node.js 26 ou 24 (`/usr/local/bin/node` e `/usr/local/bin/corepack`) e as ferramentas do Docker sem root. Para `cloudflare`, instale também `cloudflared`. O Update Manager instala e verifica com Corepack o pnpm especificado para o usuário de implantação.
>
> ```bash
> sudo apt-get install --no-install-recommends acl libarchive-tools unzip
> command -v setfacl
> /usr/bin/bsdtar --version
> command -v unzip
>
> /usr/local/bin/node --version
> /usr/local/bin/corepack --version
> command -v dockerd-rootless-setuptool.sh
> # Only for DEPLOYMENT_MODE=cloudflare
> cloudflared --version
> ```
>
> Na conta habitual de implantação, inicialize o host e configure o Docker sem root para `latex-render-worker`.
>
> ```bash
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/install-host.sh"
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/configure-rootless-docker.sh"
> ```
>
> ### Criar a configuração específica do host {#ホスト固有設定を作成}
>
> Em uma nova instalação manual, defina `RENDERER_OUTPUT_MODE` em `renderer.env`. O padrão é `auto`. Os requisitos dos modos e a alteração de uma instalação gerenciada estão em [Armazenamento da saída de renderização](/pt/docs/self-hosting/#output-storage).
>
> Crie `renderer.env` em todos os perfis e configure `PUBLIC_ORIGIN`, `DEPLOYMENT_MODE` e `AUTH_MODE`. Não existe um alias como `ADMIN_ALLOWED_ORIGINS`. A origem permitida para as operações do navegador deve coincidir exatamente com `PUBLIC_ORIGIN`.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0640 \
>   "$bundle_root/.env.example" /etc/latex-renderer/renderer.env
> sudoedit /etc/latex-renderer/renderer.env
> ```
>
> - **Perfil `cloudflare`.** Substitua `example.com`, `REPLACE_*`, todos os UUIDs e o público do Access pelos valores da instalação. Para um Tunnel gerenciado remotamente, omita o `config.yml` local e confirme antes se o conector está ativo.
>
> ```bash
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/deploy/deployment.env.example" /etc/latex-renderer/deployment.env
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/apps/gateway-worker/wrangler.example.jsonc" \
>   /etc/latex-renderer/gateway-worker.wrangler.jsonc
> # Only for host-local Tunnel configuration
> sudo install -o root -g cloudflared -m 0640 \
>   "$bundle_root/deploy/cloudflared/config.example.yml" /etc/cloudflared/config.yml
> ```
>
> - **Perfil `standalone`.** Instale Nginx, Caddy ou Apache, copie um exemplo de `deploy/reverse-proxy/` e informe o FQDN e os caminhos dos certificados. O proxy remove os cabeçalhos `CF-Access-*` de entrada e substitui o IP do cliente. Não exponha diretamente os serviços locais nas portas 3100 a 3105.
>
> ```bash
> # Nginx example
> sudo install -o root -g root -m 0644 \
>   "$bundle_root/deploy/reverse-proxy/nginx.conf.example" \
>   /etc/nginx/sites-available/latex-renderer.conf
> sudoedit /etc/nginx/sites-available/latex-renderer.conf
> sudo ln -s /etc/nginx/sites-available/latex-renderer.conf /etc/nginx/sites-enabled/latex-renderer.conf
> sudo nginx -t && sudo systemctl reload nginx
> ```
>
> - **Com `AUTH_MODE=oidc`.** Registre `https://<PUBLIC_ORIGIN-host>/auth/oidc/callback` no IdP. Em `renderer.env`, configure `OIDC_ISSUER` e `OIDC_CLIENT_ID` e guarde o segredo em arquivo separado, sem quebra de linha no final. A sessão dura até o token de ID do IdP expirar, com limite de 8 horas. Se for pouco, aumente a validade do token de ID no IdP.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0440 /dev/null \
>   /etc/latex-renderer/secrets/oidc-client-secret
> sudoedit /etc/latex-renderer/secrets/oidc-client-secret
> ```
>
> ### Implantar os serviços {#サービスを配置}
>
> ```bash
> release_id=$(jq -r '"v\(.version)-\(.commit[0:12])"' "${bundle_root:?Complete release verification first}/.latex-renderer-release.json")
> sudo /usr/local/bin/node "${bundle_root:?Complete release verification first}/deploy/scripts/bootstrap-published-host.mjs" "$version"
> ```
>
> - A inicialização baixa e verifica novamente o arquivo imutável publicado, separa a árvore de controle do root da árvore de compilação sem privilégios, compila `client-dist` e o implanta em `/opt/latex-renderer/releases/$release_id`. Rejeita máquinas com banco de dados ou `current` existente. Após a instalação, use a atualização normal.
> - Antes da implantação, confira `renderer.env` (propriedade do root, modo `0640`, sem chaves duplicadas), `PUBLIC_ORIGIN`, as configurações de autenticação e a propriedade, as permissões e o comprimento do pepper e dos segredos, sem mostrar os valores.
> - O atualizador é mantido separadamente em `/opt/latex-renderer/updater`, conforme descrito em `docs/independent-updater.md` no repositório. Somente o grupo principal do usuário de implantação pode atravessar `/opt/latex-renderer/update-staging`. Cada etapa é isolada com `0700` e limpa após a conclusão ou, em caso de interrupção, em uma inicialização posterior após 24 horas.
>
> ### Limites do acesso público {#公開境界}
>
> - **`cloudflare-access`.** Proteja `/auth/*`, `/app/`, `/admin/` e `/oauth/authorize` com a mesma aplicação Access para usuários humanos e verifique o público também na origem. Com Cloudflare e OIDC ou senha, evite que o Access bloqueie `/auth/*`. A documentação e os downloads são públicos. As Worker Routes atendem somente à parte pública da API de renderização. Ordene o ingresso do Tunnel colocando primeiro as rotas específicas de API e administração, depois a web por padrão e, por último, `http_status:404`.
> - **`standalone`.** Um proxy reverso TLS distribui as solicitações aos serviços locais por caminho. Somente pequenas operações de tíquetes JSON passam ao Standalone Gateway na porta 3105. O exemplo Nginx limita as conexões e a frequência de login por senha e da API de tíquetes. O Caddy e o Apache sem extensões não oferecem limite equivalente por cliente, portanto é obrigatório aplicá-lo no balanceador ou no provedor. Mantenha privados `/internal/*`, o banco e os sockets de gerenciamento.
>
> ### Primeiro proprietário {#最初のowner}
>
> A identidade externa é determinada por `provider + issuer + subject` e a identidade de senha por `login name`. O e-mail é apenas exibido. Contas não são vinculadas por coincidência de e-mail nem criadas automaticamente no login. Execute uma única vez o procedimento do método escolhido.
>
> **Cloudflare Access ou OIDC**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> IFS= read -r -p 'Stable subject: ' owner_subject
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_SUBJECT="$owner_subject" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> unset owner_email owner_name owner_subject
> ```
>
> **Senha local (exemplo com o nome `owner`)**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_LOGIN_NAME=owner \
>   LATEX_RENDER_OWNER_PASSWORD_FILE="$password_file" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> shred -u "$password_file"
> unset owner_email owner_name owner_subject password_file
> ```
>
> ### Alterar AUTH_MODE posteriormente {#後からauth-modeを変更する場合}
>
> Use este procedimento quando o [assistente do servidor](/pt/docs/server-setup/) estiver indisponível.
> Crie um backup criptografado e pare a API de administração. Com o ID imutável obtido na administração ou com `users list` (formato `user_...`), adicione o novo método de autenticação. Uma credencial existente não pode ser sobrescrita e as sessões atuais são revogadas. Depois, altere `renderer.env` e reinicie a API e a web. Preserve as credenciais antigas até verificar o novo login em uma janela privada.
>
> Execute primeiro a preparação abaixo e depois apenas os comandos do método de destino.
>
> ```bash
> admin_local=/opt/latex-renderer/current/apps/admin-local/dist/index.js
> IFS= read -r -p 'Owner user ID: ' owner_id
> if [ -f /opt/latex-renderer/current/deploy/scripts/http-services.mjs ]; then
>   sudo node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-admin-api.service
> else
>   sudo systemctl stop latex-renderer-admin-api.service
> fi
> ```
>
> **Para mudar para OIDC ou Cloudflare Access**, informe `oidc` ou `cloudflare-access`.
>
> ```bash
> IFS= read -r -p 'Target auth mode: ' target_mode
> IFS= read -r -p 'Exact issuer: ' target_issuer
> IFS= read -r -p 'Stable subject: ' target_subject
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode "$target_mode" \
>   --issuer "$target_issuer" --subject "$target_subject" --yes
> ```
>
> **Para mudar para senha**, digite-a no campo oculto.
>
> ```bash
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   AUTH_PASSWORD_PEPPER_FILE=/etc/latex-renderer/secrets/auth-password-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode password --login-name owner \
>   --password-file "$password_file" --yes
> shred -u "$password_file"
> ```
