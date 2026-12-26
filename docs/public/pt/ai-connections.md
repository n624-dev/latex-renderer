---
slug: ai-connections
category: IA e MCP
title: Ligações a serviços de IA
description: Ligue o ChatGPT ou o Claude ao seu Renderer e faça a gestão dos acessos.
navOrder: 46
updated: "2026-12-25"
since: "v1.9.0"
revision: "5f234b9391ae"
translatedFrom: "893d60f9aa8c"
---

O gateway alojado encaminha os pedidos. Para processar documentos, precisa de uma conta numa instalação própria do LaTeX Renderer com ligações a serviços de IA ativadas. O seu Renderer guarda os documentos, as tarefas e os resultados.

## Adicionar a aplicação {#アプリを追加する}

- **ChatGPT** · Nas definições das aplicações na Web, ative o modo de programador se necessário e crie uma aplicação personalizada.
- **Claude** · Adicione um conector personalizado nas definições dos conectores.

A integração ainda não consta de nenhum dos diretórios. Verifique o plano e as definições da área de trabalho. Indique `https://latex-mcp.n624.jp/mcp` como servidor MCP e inicie a ligação com OAuth.

Confira o domínio em **Após a aprovação, regressa a** e, se aparecer, **Pedido por**. Não se baseie apenas em **Nome indicado pela aplicação (não verificado)**. Se não esperava o pedido ou o regresso a uma aplicação local, escolha **Cancelar**.

## Escolher a ligação ao Renderer {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Se o administrador configurou o acesso público por HTTPS na porta 443 para o gateway, introduza o URL do servidor terminado em `/mcp` em **URL HTTPS do Renderer**, por exemplo `https://renderer.example.com/mcp`. Escolha **Ligar por HTTPS**, inicie sessão no Renderer e autorize o acesso.

### Agente {#エージェント}

Confirme que consegue abrir o Renderer, por exemplo através da rede local ou de uma VPN.

1. Num servidor privado, o administrador tem de registar e iniciar um agente que se liga ao gateway. Escolha **Usar um código de ligação**.
2. Inicie sessão no Renderer e abra **Ligações a serviços de IA** em `/oauth/relay`. Introduza os oito algarismos em **Código de ligação** e escolha **Continuar**. Por predefinição, dispõe de cinco minutos para autorizar o acesso a partir da abertura da página de consentimento. O código expira no fim desse prazo.
3. Confira a aplicação e as permissões. Escolha **Autorizar acesso** e volte ao navegador inicial para selecionar **Verificar a aprovação**.

### Permissões {#権限}

As permissões predefinidas são **Ler documentos** e **Criar, editar e renderizar documentos**. Se disponível e necessária, selecione **Permitir o cancelamento de tarefas de renderização**. **Eliminar conteúdo guardado** exige autorização separada após permitir a leitura ou a renderização.

No gateway, confira **Instalação**, **Conta** e **Permissões**. Escolha **Confirmar a ligação**.

## Anexos e transferências {#添付とダウンロード}

Se a importação do ChatGPT estiver ativa, anexe um ZIP de TeX, 2 a 100 ficheiros avulsos ou um PDF para análise (máximo de 20 MiB). O PDF e o relatório ficam disponíveis durante uma hora após a aceitação.

Por predefinição, o Renderer aceita 20 MiB por ZIP e 100 MiB no total após extrair até 500 ficheiros.

Com HTTPS, o Renderer obtém os anexos. Com o agente, é o gateway que os obtém.

A transferência nativa no Claude exige publicação no diretório, aprovação do anfitrião e uma conta elegível. Quando disponível, o Claude aceita um ZIP, 1 a 10 ficheiros não vazios ou um PDF para análise por envio e permite obter até dez ficheiros por resposta.

A configuração de exemplo permite 20 MiB no total por importação pelo agente e 200 MiB por transferência de resultados. Aplicam-se também os limites do cliente e do servidor. Abra as ligações protegidas ao PDF ou ZIP no navegador da autorização. Não as partilhe. Peça outra após a expiração (dez minutos por predefinição). Para ficheiros grandes, use a interface Web do Renderer.

## Gerir ligações {#接続を管理する}

Abra [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) no navegador da autorização. Quando expirar (no máximo 30 dias), volte a ligar a partir da aplicação.

- **Desligar** · Termina este acesso e mantém os documentos. Depois, remova o registo com **Esquecer a ligação**.
- **Alterar o método de conexão** · Confirme o outro método na mesma instalação e conta. Não pode aumentar as permissões nem prolongar o acesso.
- **Iniciar sessão novamente** · Se solicitado por HTTPS, autorize as mesmas permissões com a conta original e escolha **Confirmar o início de sessão**.

O gateway guarda dados de ligação, identificadores de conta, autorizações e credenciais HTTPS cifradas. A chave privada do agente fica no servidor local. O gateway encaminha originais, anexos e resultados sem os guardar permanentemente. Consulte também a política do serviço de IA.

## Resolver problemas {#接続できないとき}

- **Não foi possível verificar a ligação ao Renderer** · Verifique o URL HTTPS público, a versão do Renderer e as definições de retransmissão e tente novamente.
- `agent_upgrade_required` / `renderer_upgrade_required` · Peça ao administrador que atualize o agente e o Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` · Peça ao administrador que confira as definições de importação. Se uma ligação expirar, verifique se os ficheiros foram importados antes de voltar a anexá-los.
- Para `invalid_client`, confira o endereço e registe novamente a aplicação.
- Se o código for inválido, recomece. Se aparecer **Offline**, peça a verificação do agente.
- Com **Em manutenção** ou `429`, aguarde. Após uma interrupção, verifique a tarefa antes de a reenviar.

## Administração do servidor {#管理者向けの操作}

`server ai` também aceita o nome anterior `server chatgpt`. Use `--skip` para adiar a configuração. Registe o agente com `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, configure e inicie o serviço separadamente. Verifique o estado com `sudo n624-latex server ai --status`.

`--stop` para e desativa o serviço. `--retire-key` revoga primeiro a chave e depois para e desativa o serviço. Para substituir a chave, acrescente `--rotate-agent-key` ao comando de registo. Após a substituição bem-sucedida da chave, reinicie o serviço do agente. Se voltar a registar após `--retire-key`, execute em vez disso `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
