---
slug: server-setup
category: Hospedagem própria
title: Assistente de configuração do servidor
description: Configure autenticação, HTTPS e limites de execução em um servidor preparado usando um navegador ou terminal.
navOrder: 64
updated: "2026-12-22"
since: "v1.4.0"
---

## Escolher o procedimento {#どの手順を使うか}

Para uma nova instalação, [prepare o servidor](/pt/docs/self-hosting/#準備するもの) e abra o assistente em um **navegador**. Em instalações existentes, o mesmo assistente permite alterar o login e os limites de execução.

- Execute `sudo /usr/bin/n624-latex server setup --plan` no servidor para verificar os pacotes necessários e o espaço livre. Resolva as pendências indicadas e repita a verificação.
- Para alterar uma instalação existente com HTTPS dedicado ou HTTPS na LAN (Akebi), acrescente `--ingress` ao comando de inicialização.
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

## Revisar uma alteração interrompida {#中断した変更を確認する}

- Se perder a conexão depois de começar a aplicar as alterações, primeiro confira o resultado da mesma operação.
- Se o processo do assistente tiver terminado, reinicie-o para o mesmo destino e selecione **Recover** na web ou **`RECOVER`** no terminal. Caso um proprietário já tenha sido registrado, o assistente reutilizará o registro e continuará até a confirmação. Esse procedimento recupera a configuração e não restaura um backup anterior do banco.
- Os arquivos de recuperação podem conter segredos TLS ou OIDC. Evite editá-los manualmente. Ao pedir ajuda, informe apenas o código de erro exibido e a etapa.

## Abrir no terminal {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Abra uma categoria e selecione as configurações que deseja alterar. Pressione Enter para manter um valor. Volte ao menu para revisar as alterações. Configure o HTTPS automático na LAN na categoria de rede e HTTPS.

### Configuração não interativa {#non-interactive-server-settings}

Use estes comandos para a primeira instalação com HTTPS próprio ou Cloudflare e para alterar autenticação, publicação, limites e inatividade. Consulte o esquema e confira as mudanças e seus efeitos. Guarde o ID retornado em `approval` e repita a mesma alteração.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --set runtime.maxQueueLength=70
sudo n624-latex server config apply --approval "$approval" --set runtime.maxQueueLength=70
```

A saída é JSON. Os códigos de saída são 0 para sucesso, 2 para entrada ou aprovação inválida, 3 para autenticação ou permissões, 4 para falha e 5 quando é necessária recuperação. Após uma interrupção, consulte `server config status` e use `server config recover` se necessário. Prepare o proprietário com `server auth prepare-owner` antes de mudar de método. Forneça segredos pela entrada padrão ou por arquivos privados. [Primeira instalação, entradas privadas e referência JSON](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Retenção de resultados e fontes {#render-retention-controls}

Em [Sistema na administração](/admin/system/), confira os valores atuais e visualize o impacto das mudanças. Também é possível usar `n624-latex admin system config preview <key> [value]`. Configure separadamente a retenção dos resultados avulsos, dos resultados de projetos e das fontes avulsas. Cada novo trabalho registra esses valores na admissão. As prévias de rascunhos também registram as configurações de retenção no momento da aceitação. A prévia de alterações na administração informa que nenhum item existente será alterado, incluindo as prévias de rascunhos e o histórico de trabalhos. Na limpeza de registros antigos sem valor registrado, vale o padrão do host. Consulte a [retenção dos resultados e a proteção dos downloads](/pt/docs/api/#render-retention).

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
