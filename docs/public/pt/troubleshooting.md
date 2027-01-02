---
slug: troubleshooting
category: Solução de problemas e segurança
title: Solução de problemas
description: Diagnostique falhas de login, instalação, conversão e download.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "0f08228b0204"
translatedFrom: "ff0af188ed88"
---

## Por onde começar {#確認する順序}

1. **Consulte o [estado do serviço](/status/)** para verificar se há incidente geral ou manutenção.
2. **Confira o trabalho existente.** Se já iniciou uma conversão, abra o mesmo trabalho no **Histórico** ou execute `n624-latex jobs get <jobId>` na CLI.
3. **Consulte os diagnósticos e o registro.** Na web, abra os diagnósticos na página de resultados. Na CLI, consulte `.render/errors.json` e o registro detalhado `.render/compile.log`. Se houver um erro em um arquivo gerado, corrija o arquivo de origem indicado no diagnóstico.

Abra [Notificações](/admin/notifications/) no menu de administração para ver os problemas em aberto e o histórico. O número indica quantas notificações em aberto ainda não foram lidas. Use o link de cada uma para investigar. Marcar como lida para todos não encerra o problema.

Só os proprietários veem os avisos de fontes. As falhas temporárias das últimas 24 horas são separadas dos danos confirmados. Licença e segurança exigem revisão. Danos e alterações de compatibilidade exigem nova verificação bem-sucedida. Falhas automáticas exigem nova tentativa bem-sucedida ou intervenção explícita.

Administradores podem executar `n624-latex admin notifications list` ou escolher `notifications` no menu `n624-latex admin`. Adicione `--all` para ver o histórico. `n624-latex admin notifications get ID` mostra os detalhes. `n624-latex admin notifications seen ID --yes` marca a notificação como lida para todos. Ela é encerrada após a recuperação. Só os proprietários veem alertas de backup.

[Envio de notificações](/pt/docs/server-setup/#notification-delivery) — O servidor avisa quando um problema surge ou é resolvido, com até cinco tentativas. Os proprietários podem verificar falhas e a fila, corrigir as configurações e enviar um teste.

## Problemas frequentes {#代表的な問題}

### Instalação e login {#インストール-ログイン}

- **Não foi possível encontrar `n624-latex`.**
  Abra um novo terminal ou janela do PowerShell. Se o problema persistir, confira o [PATH no Linux ou no macOS](/pt/docs/client/#linux-macos) ou as [instruções de instalação no Windows](/pt/docs/windows/#インストール).
- **Não consegue entrar na aplicação web.**
  Use a conta registrada e o método indicado pelo administrador (senha, OIDC ou Cloudflare Access). Se uma conexão do ChatGPT ou Claude ficar travada, consulte [Verificar a conexão do Remote MCP](/pt/docs/mcp/#chatgptなどの接続を確認する).
- **A CLI retorna `401` ou `403`.**
  Execute `n624-latex auth status` para conferir a chave registrada. Peça ao administrador para confirmar se ela está ativa e tem as permissões `render:create` e `render:read:own`. Se necessário, [registre a chave novamente](/pt/docs/cli/#認証). Para um servidor próprio, confira também a [URL do servidor (`LATEX_RENDER_BASE_URL`)](/pt/docs/cli/#接続先サーバー).

### Envio e conversão {#アップロード-変換}

- **O documento principal não foi encontrado no ZIP.**
  A entrada padrão é `main.tex` na raiz. Verifique se você incluiu a pasta superior ou informe o caminho relativo do documento. Consulte [Preparar o ZIP](/pt/docs/projects/#構成).
- **O tamanho ou a extensão de um arquivo é rejeitado.**
  Remova os arquivos gerados desnecessários ou incompatíveis, ou configure `.latexrenderignore`. Confira os [arquivos aceitos e os limites](/pt/docs/projects/#制限).
- **A conversão continua na fila ou a conexão foi interrompida.**
  O servidor pode continuar processando. Reabra a mesma página de resultados ou consulte o mesmo ID de trabalho antes de criar outro.
- **Faltam pacotes ou fontes, ou o tempo se esgotou.**
  Pesquise os nomes disponíveis no [ambiente de renderização](/app/environment/). Se o tempo se esgotar, verifique as macros complexas, imagens grandes e diagramas TikZ próximos ao ponto em que o registro parou.

### Baixar arquivos {#成果物の取得}

- **Há um PDF, mas falta o SVG.**
  Se aparecer **Sucesso parcial**, salve primeiro o PDF e selecione **Tentar novamente apenas SVG**. Consulte [Repetir a extração de SVG](/pt/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **A prévia PNG continua em preparação.**
  Aguarde um pouco ou abra a mesma página novamente. O PDF final pode ser baixado sem aguardar a prévia.
- **O destino está em uso ou aparece `OUTPUT_BUSY`.**
  Feche o visualizador que está com o PDF de saída aberto ou aguarde a conclusão do processo que grava nesse diretório. Depois, tente baixar novamente.
- **Resultado expirado ou armazenamento insuficiente.**
  Para um resultado expirado, converta outra vez a revisão salva ou os arquivos locais. Se atingir sua cota, exclua trabalhos concluídos que já não sejam necessários. Se o disco do servidor estiver cheio, avise o administrador. Você também pode [planejar e remover revisões salvas](/pt/docs/cli/#revision-cleanup) que não são mais necessárias.

## Armazenamento da saída de renderização em um servidor próprio {#output-storage}

Abra **Sistema → Status** na administração web ou execute `n624-latex admin system status --json`. Compare **Modo de saída configurado** com **Modo de saída efetivo** e confira **Proteção da saída**, os dois limites e **Última verificação da saída**. Quando a causa é conhecida, ela aparece em **Motivo da alternativa ou falha**. As mesmas informações aparecem no resumo da configuração, em `sudo n624-latex server config status` e em `sudo /usr/bin/n624-latex server setup --plan`.

- **O modo automático mostra Monitorização.** A renderização pode continuar. O worker interrompe um trabalho quando detecta saída acima do limite, mas o uso pode ultrapassá-lo antes disso. Verifique se o host tem dispositivos loop utilizáveis ou um sistema de arquivos ext4 ou XFS com cotas de projeto aplicadas. Alguns convidados LXC não oferecem nenhum dos dois. Mantenha o Docker em modo rootless e use o modo que o host consegue verificar.
- **Um modo escolhido explicitamente mostra Indisponível ou a última verificação falhou.** Leia a causa e os logs dos serviços de saída e do worker. Se o armazenamento foi preparado antes, verifique se está montado e gravável e se o worker e o UID mapeado do contêiner alcançam a área de trabalho. Corrija o modo escolhido ou selecione outro na configuração do servidor. O worker não abandona sozinho um modo escolhido explicitamente.
- **ZFS, Btrfs ou armazenamento externo mostra Parcial ou Só monitorização.** Confira os limites compartilhados informados e se eles são aplicados à quantidade de saída configurada. Uma alocação grande demais, a contabilidade assíncrona de projetos do ZFS ou informações de cota ocultadas pelo host do contêiner podem deixar o monitoramento como única verificação durante a gravação.
- **O tmpfs avisa sobre memória ou um documento grande falha.** A verificação prévia soma a cota de saída do tmpfs ao limite de memória do TeX e ao limiar de início, e compara ambos com o limite de memória do host. Com **Automático (recomendado)**, a saída não é gravada em tmpfs.

Depois de atender aos requisitos do host, execute estes comandos como root. O script auxiliar para o socket de ativação antes do worker e depois inicia o worker ou seu socket, conforme o modo configurado.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Confira novamente o modo efetivo e o resultado. A troca de modo e os requisitos estão em [Armazenamento da saída de renderização](/pt/docs/self-hosting/#output-storage).

## Um serviço reinicia ao atingir o limite de memória {#service-memory-limits}

Execute `systemctl show -p Result,NRestarts,MemoryCurrent UNIT` e leia o journal do serviço com `journalctl -u UNIT`. O gateway MCP público grava em um namespace próprio do journal. Para ele, acrescente `--namespace=latex-renderer-mcp-gateway`.

- **`Result=oom-kill`.** O kernel encerrou um processo da unidade. A falta de memória em todo o host pode causar isso mesmo com a unidade abaixo de `MemoryMax`.
- **O journal mostra `Reached heap limit` ou `JavaScript heap out of memory`.** O Node.js ficou sem heap de JavaScript, limitado por `MemoryHigh`. O processo para sozinho, por isso `Result` mostra `core-dump` ou `signal` em vez de `oom-kill`.
- **O serviço fica lento sem reiniciar.** O uso de memória continua acima de `MemoryHigh` e o kernel está recuperando memória.

Em um encerramento por falta de memória, compare as mudanças em `/sys/fs/cgroup/system.slice/<unit>/memory.events` com o log do kernel (`journalctl -k`) no momento do reinício. O contador `oom_kill` conta as vítimas dos dois tipos de falta de memória. Um aumento de `max` indica pressão no limite rígido da unidade. Os contadores podem ser zerados quando o cgroup é recriado.

- Se o log mostrar `Memory cgroup out of memory`, verifique se o cgroup limitado é a própria unidade. Aumente `MemoryHigh` e `MemoryMax` com um drop-in somente se ela ultrapassou o próprio limite e o host tem RAM livre.
- Se mostrar um `Out of memory` global, reduza a carga ou adicione RAM. Aumentar o limite da unidade não ajuda.

No gateway MCP público e no agente, verifique também se `GATEWAY_MAX_*` ou `RENDERER_RELAY_MAX_*` foi aumentado. Veja [Limites de memória dos serviços](/pt/docs/self-hosting/#service-memory-limits).

## Trabalhos aguardam recursos do servidor {#resource-wait}

Um trabalho que aguarda recursos do servidor permanece na fila e começa automaticamente quando as condições são atendidas. A espera por si só não o faz falhar. Você pode cancelá-lo se não precisar mais dele.

Quando o Worker está em repouso e não há trabalhos na fila, é normal que a última medição seja antiga. Os recursos serão medidos novamente antes da próxima conversão.

Os administradores podem ver as condições não atendidas, os valores medidos e necessários e o horário da medição em **Condição de início** na [página Sistema](/admin/system/) ou em `rendering.admission` de `n624-latex admin system status --json`. Para examinar o servidor, execute estes comandos.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **Há pouca RAM livre.** Pare os serviços desnecessários ou adicione RAM. Se a RAM livre necessária exceder a RAM do servidor, nenhum trabalho poderá começar. Nesse caso aparece um aviso; revise a configuração.
- **A pressão está alta.** Procure backups, cópias grandes e uso de swap com `vmstat 5`. Descubra a causa antes de aumentar um limite.
- **Uma medição falha.** Se não for possível ler o PSI, os trabalhos aguardam até 30 segundos e depois começam sem essa verificação. A página mostra **Sem medição**.

## Solicitar ajuda {#問い合わせ}

- **Administrador do servidor.** Informe o horário do problema, a operação interrompida, o código de erro e, se disponível, o ID do trabalho (`job_...`).
- **Relate um erro ou sugira uma melhoria** no [registro público de problemas](https://github.com/n624-dev/latex-renderer/issues). Descreva o que você fazia, as etapas e condições para reproduzir o problema e o código de erro, se houver. Remova informações confidenciais.
- **Para suporte privado ao plugin oficial do ChatGPT**, escreva para [contact@n624.jp](mailto:contact@n624.jp). Use o mesmo endereço para dúvidas de privacidade ou pedidos de exclusão de dados de conexão. Na primeira mensagem, descreva a operação e informe o código de erro, se houver.

Não inclua chaves de API, cookies, documentos originais, PDFs nem logs completos sem edição em relatos públicos ou no primeiro e-mail.
