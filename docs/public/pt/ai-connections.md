---
slug: ai-connections
category: IA e MCP
title: Ligações a serviços de IA (O seu servidor)
description: Ligue o ChatGPT ou o Claude ao seu Renderer e faça a gestão dos acessos.
navOrder: 46
updated: "2027-01-01"
since: "v1.9.0"
revision: "e1dc559758b2"
translatedFrom: "dfd0754ec736"
---

Use este guia para se ligar ao seu servidor através do gateway público. [Ligações a serviços de IA (Este site)](/pt/docs/mcp/)

O gateway alojado encaminha os pedidos. Para processar documentos, precisa de uma conta numa instalação própria do LaTeX Renderer com ligações a serviços de IA ativadas. O seu Renderer guarda os documentos, as tarefas e os resultados.

## Adicionar a aplicação {#アプリを追加する}

O administrador só precisa de ativar uma vez a retransmissão por HTTPS ou o agente.

### Adicionar a partir do diretório do Claude {#claude-のディレクトリから追加する}

1. Abra o [LaTeX Renderer no diretório do Claude](https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory) e adicione-o. Inclui uma skill que mostra ao Claude como o utilizar.
2. Ligue o conector incluído. Quando a página do gateway abrir, continue em [Escolher a ligação ao Renderer](#renderer-への接続方式を選ぶ).

### Registar manualmente {#手動で登録する}

Para o ChatGPT, ou se não puder usar o diretório do Claude, registe o URL do gateway público. Para HTTPS, introduza depois o endereço do seu servidor na página do gateway.

| Campo | ChatGPT | Claude |
| --- | --- | --- |
| Primeiro passo | Nas definições das aplicações na Web, ative o modo de programador e crie uma aplicação. | Na área de extensões, abra o menu para adicionar uma extensão e escolha um conector personalizado. |
| Nome | Qualquer nome que ainda não tenha usado | Qualquer nome |
| URL do servidor MCP | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Autenticação | OAuth | OAuth (deteção automática) |
| ID e segredo do cliente | Deixe ambos em branco | — |
| Cliente OAuth | — | `Claude's OAuth client (CIMD)` |
| Cabeçalhos adicionais | — | Nenhum |

A integração ainda não está no diretório do ChatGPT. Verifique o plano e as definições da área de trabalho.

## Escolher a ligação ao Renderer {#renderer-への接続方式を選ぶ}

Confira quem pede acesso e para onde o navegador regressa. Se os domínios coincidirem, o domínio só aparece uma vez. Não se baseie apenas em **Nome indicado pela aplicação (não verificado)**. Se não esperava o pedido ou o regresso a uma aplicação local, escolha **Cancelar**.

### HTTPS {#https}

Se o administrador configurou o acesso público por HTTPS na porta 443, introduza um nome como `latex.example.com` em **Endereço do seu LaTeX Renderer** ou cole o endereço da página do navegador. Escolha **Continuar**, inicie sessão no Renderer. Antes de autorizar, confirme a conta no canto superior direito.

### Agente {#エージェント}

Confirme que consegue abrir o Renderer, por exemplo através da rede local ou de uma VPN.

1. Num servidor privado, o administrador tem de registar e iniciar um agente que se liga ao gateway. Escolha **Obter um código de ligação**.
2. Inicie sessão no Renderer e abra **Ligações a serviços de IA** no menu da conta. Se a opção não aparecer, acrescente `/oauth/relay` ao fim do endereço do servidor e abra esse endereço. Introduza os oito algarismos em **Código de ligação** e escolha **Continuar**. Por predefinição, dispõe de cinco minutos para autorizar o acesso a partir da abertura da página de consentimento. O código expira no fim desse prazo.
3. Confira a aplicação e as permissões. Escolha **Autorizar acesso** e volte ao navegador inicial para selecionar **Verificar a aprovação**.

### Permissões {#権限}

As permissões predefinidas são `mcp:read` e `mcp:render`.

- **Ver documentos e resultados** (`mcp:read`) — A aplicação também pode consultar registos e definições e descarregar ficheiros.
- **Criar, editar e converter documentos** (`mcp:render`) — Também pode adicionar e remover ficheiros do documento.
- **Permitir parar conversões** (`mcp:cancel`) — Pode parar as conversões em espera e em curso.
- **Permitir eliminar projetos e resultados de conversão** (`mcp:delete`) — Também pode eliminar revisões, mudar o prazo de conservação dos resultados e escolher a versão final.
- **Permitir baixar e registrar fontes pessoais** (`mcp:fonts:prepare`) — O aplicativo só pode baixar e registrar suas próprias fontes pessoais. Se você não marcar esta opção, as ferramentas relacionadas não aparecerão na lista. A opção começa desmarcada. Esta versão só salva sua escolha. Não baixa nem registra fontes. [Alterações de permissões desde a v1.12.2 Stable](/pt/docs/updates/#permission-changes)

No Renderer, escolha separadamente se permite cancelar tarefas ou eliminar projetos guardados e resultados. Ambas as opções estão desativadas por predefinição. A eliminação exige acesso de leitura ou renderização, que pode conceder ao mesmo tempo. Volte a ligar para adicionar permissões. Só aparecem as ferramentas permitidas. Se a lista estiver desatualizada, atualize-a na aplicação.

Com versões anteriores do Renderer por HTTPS, o gateway só mostra a caixa de cancelamento desmarcada se a aplicação pedir essa permissão. A eliminação exige um pedido explícito e acesso prévio de leitura ou renderização.

Se lhe for pedido que escolha uma permissão, volte atrás e selecione uma. Ao ligar por código com um agente antigo, o Renderer só mostra a caixa de cancelamento se a aplicação o pedir. A caixa começa desmarcada. Não pode permitir a eliminação por esta via.

No gateway, verifique **Servidor**, **Conta** e **Permissões**. Se faltar o endereço ou o nome da conta, expanda a entrada para ver o identificador. Se estiver tudo correto, escolha **Permitir a ligação**.

**Primeira mensagem para verificar a ligação**

> Posso usar LuaLaTeX e TikZ neste servidor? Verifique antes de compilar qualquer coisa.

## Anexos e transferências {#添付とダウンロード}

O **ChatGPT** requer a importação por URL dos ficheiros. Com HTTPS, o Renderer obtém os anexos. Com o agente, é o gateway que os obtém.

Anexe um ZIP de TeX, 2 a 100 ficheiros avulsos ou um PDF para análise (máximo de 20 MiB). O PDF e o relatório ficam disponíveis durante uma hora após a aceitação.

[Recuperar o resultado da importação de um anexo](/pt/docs/mcp/#添付の取り込み結果を確認する) / [Analisar um PDF anexo no ChatGPT](/pt/docs/mcp/#chatgptに添付したpdfを検査する)

A transferência nativa no **Claude** exige publicação no diretório, aprovação do anfitrião e uma conta elegível. Um conector personalizado por si só não basta. Ative as transferências de ficheiros no Claude. Os envios nativos estão desativados por predefinição e exigem um perfil autorizado pelo gateway com `mcp:render`.

Quando disponível, o Claude aceita um ZIP, 1 a 10 ficheiros não vazios ou um PDF para análise por envio e permite obter até dez ficheiros por resposta.

Se não conseguir anexar ficheiros, envie um ZIP pela [aplicação Web do Renderer](/pt/docs/web/) ou [por partes](/pt/docs/mcp/#chunked-upload).

Por predefinição, o Renderer aceita 20 MiB por ZIP e 100 MiB no total após extrair até 500 ficheiros.

A configuração de exemplo permite 20 MiB no total por importação pelo agente e 200 MiB por transferência de resultados. Aplicam-se também os limites do cliente e do servidor. Abra as ligações protegidas ao PDF ou ZIP no navegador da autorização. Não as partilhe. Peça outra após a expiração (dez minutos por predefinição). Para ficheiros grandes, use a interface Web do Renderer.

## Gerir ligações {#接続を管理する}

Abra [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) no navegador da autorização. Quando expirar (no máximo 30 dias), volte a ligar a partir da aplicação.

- **Desligar** — Termina este acesso e mantém os documentos. Depois, remova o registo com **Esquecer a ligação**.
- **Alterar o método de conexão** — Confirme o outro método na mesma instalação e conta. Não pode aumentar as permissões nem prolongar o acesso.
- **Iniciar sessão novamente** — Se solicitado por HTTPS, autorize as mesmas permissões com a conta original e escolha **Confirmar o início de sessão**.

O gateway guarda dados de ligação, identificadores de conta, nomes de apresentação quando fornecidos pelo Renderer, autorizações e credenciais HTTPS cifradas. A chave privada do agente fica no servidor local. O gateway encaminha originais, anexos e resultados sem os guardar permanentemente. Consulte também a política do serviço de IA.

## Resolver problemas {#接続できないとき}

- Se, após iniciar sessão por HTTPS, a mesma página de confirmação abrir duas vezes em simultâneo, confirme a ligação apenas numa delas.
- **Não foi possível verificar a ligação ao Renderer** — Verifique o URL HTTPS público, a versão do Renderer e as definições de retransmissão e tente novamente.
- `agent_upgrade_required` / `renderer_upgrade_required` — Peça ao administrador que atualize o agente e o Renderer.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — A importação está desativada. Peça ao administrador que a ative. [Anexos do ChatGPT](/pt/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Verifique se a origem do ficheiro é permitida. [Anexos do ChatGPT](/pt/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Se uma ligação expirar, verifique se os ficheiros foram importados antes de voltar a anexá-los. [Recuperar o resultado da importação de um anexo](/pt/docs/mcp/#添付の取り込み結果を確認する)
- Se receber `gateway_busy`, aguarde `retryAfterSeconds` segundos. Se perder a resposta, confirme o resultado antes de repetir uma escrita.
- `SVG_NOT_RETRYABLE` — Só volte a gerar o SVG se o PDF tiver sido criado e o SVG tiver falhado.
- `RETENTION_CONFLICT` — Verifique o modo de armazenamento e as proteções em vigor. Só pode fixar resultados sem proteção no modo individual e remover proteções existentes. Altere o prazo apenas para resultados disponíveis, sem proteção e que já não estejam em uso.
- Para `invalid_client`, confira o endereço e registe novamente a aplicação.
- Se o código for inválido, recomece. Se aparecer **Offline**, peça a verificação do agente.
- Com **Em manutenção** ou `429`, aguarde. Após uma interrupção, verifique a tarefa antes de a reenviar.

## Administração do servidor {#管理者向けの操作}

- [Ligar o Renderer ao gateway público](/pt/docs/self-hosting/#ai-relay)
- [Anexos do ChatGPT](/pt/docs/self-hosting/#chatgpt-attachments)
- [Gerir o seu próprio gateway público](/pt/docs/self-hosting/#public-mcp-gateway)
