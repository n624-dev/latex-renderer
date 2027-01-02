---
slug: web
category: Aplicativo web
title: Converter documentos no navegador
description: Crie um PDF a partir de um arquivo TeX ou ZIP e consulte resultados atuais e anteriores.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "fa5a7470d981"
translatedFrom: "7088d0fc72bc"
---

## Converter arquivos em PDF {#ブラウザでpdfへ変換}

**Parada de emergência** — Novas solicitações, consultas e downloads são bloqueados. As transferências param. Os trabalhos em andamento voltam à fila até que um administrador retome o serviço. Mesmo com uma parada breve, as prévias, as verificações de PDF e os testes de documentos voltam à fila.

1. Abra o [aplicativo web](/app/) e entre pelo método indicado pelo administrador.
2. Selecione os arquivos ou arraste-os para a página.
   - Para um documento de arquivo único, selecione diretamente o `.tex`.
   - Se houver imagens, bibliografias ou vários arquivos `.tex` (por exemplo, com `\input`), selecione todos os arquivos juntos ou escolha a pasta em **Pasta do projeto**. Também é possível arrastá-los para a página ou usar um único `.zip`. Consulte os [arquivos aceitos e a estrutura do ZIP](/pt/docs/projects/).
   - Ao selecionar apenas arquivos `.tex`, escolha se cada um será convertido como documento independente ou todos juntos como um único documento. A conversão conjunta vem pré-selecionada quando `main.tex` está entre eles.
   - Arquivos ocultos e tipos não aceitos de uma pasta não são enviados. A página os lista antes da conversão.
3. Um `main.tex` no nível superior é o documento principal (o ponto de entrada). Se ele não existir e houver vários arquivos `.tex`, selecione o documento principal.
   - Antes do envio, o navegador verifica se faltam arquivos. Para cada arquivo ausente, mostra o arquivo e a linha que fazem referência a ele. Clique em **Adicionar arquivo** para colocá-lo no caminho esperado ou prossiga com a conversão. A verificação pode ignorar nomes criados com macros.
4. Clique em **Converter para PDF**. Ao terminar, a página de resultados exibe o PDF e as prévias das páginas.

Escolha uma pasta ou ZIP e selecione **Enviar sem converter** para salvar um Source temporário sem criar projeto ou tarefa. Filtre o histórico por estado.

As tarefas com estado desconhecido contam para o limite de três. Se houver documentos em espera, clique em **Reenviar** quando a ligação for restabelecida. O navegador retoma a verificação das tarefas aceites.

Se converter vários documentos separadamente no celular, abra **Mais ações** na linha da conversão que falhou e selecione **Escolher arquivos corrigidos**.

Para usar outro mecanismo além do LuaLaTeX, abra **Destino e opções de saída** e selecione **Motor**. O [ambiente de renderização](/app/environment/) mostra os mecanismos disponíveis e a verificação de PDF e SVG. O pLaTeX e o upLaTeX exigem a coleção de japonês no servidor.

**Verificar fontes** Abra o original enviado ou o menu de uma revisão salva. A verificação usa o mecanismo e as fontes selecionados. Nenhuma fonte é baixada ou substituída. Salve as alterações em uma nova revisão. **Texto de exemplo (opcional)** Use até 32 caracteres. Alguns, como emojis, contam como dois. O cadastro por si só não confirma o carregamento, a composição dos glifos ou a incorporação no PDF. Confira o log e o PDF.

**[Tipos de letra](/app/fonts/)** Veja o espaço usado. Selecione um nome para ver os estilos, a data de adição e a licença. Antes de partilhar, verifique as restrições de incorporação de cada estilo.

Na [gestão de tipos de letra](/admin/fonts/), expanda uma linha das atualizações automáticas para ver o histórico de um tipo de letra partilhado que adicionou. Os restantes históricos aparecem abaixo da lista. As fontes de usuários comuns não recebem atualizações semanais.

**Se a exclusão foi adiada** O servidor manteve a versão antiga. Antes de tentar novamente, verificará se é seguro excluí-la.

Escolha uma origem permitida. Pesquise pelo nome no Google Fonts e no Fontsource. No Fontsource, selecione um subconjunto. Será usada a versão mais recente em WOFF2. No GitHub Releases, digite `owner/repository` e escolha um arquivo. A versão estável mais recente vem selecionada. O envio de arquivos tem permissão separada.

Todos os estilos e famílias vinculadas são adicionados juntos. Escolha as fontes nas opções de conversão ou ao salvar uma revisão no editor. Requer LuaLaTeX ou XeLaTeX. Fontes variáveis exigem LuaLaTeX. Escolha até 16 grupos. O limite total para todos os estilos é de 64 arquivos e 64 MiB. Salve a revisão para usar as fontes na próxima prévia. Os trabalhos existentes mantêm esta versão. Desativá-la impede novas conversões. Não é possível excluir se um trabalho ou revisão a utiliza. Após a exclusão de um projeto, suas revisões não impedem mais a exclusão da fonte.

Antes de converter novamente, confira os nomes dos arquivos e as versões das fontes fixadas no resultado ou no menu do histórico. O PDF original permanece intacto. As versões atuais não substituem as que não podem ser verificadas. Os detalhes da conversão também mostram a família e o estilo da fonte quando disponíveis. Veja as fontes usadas no PDF nos detalhes da produção.

As fontes enviadas são privadas. Só administradores podem compartilhar as próprias fontes. Outros usuários podem ler o original pelo TeX. Compartilhe apenas se a redistribuição for permitida.

Confira os termos de cada arquivo antes de compartilhar. Uma proibição exibida não bloqueia a ação. Cabe ao administrador determinar se o compartilhamento é permitido.

## Editar no navegador {#ブラウザーで文書を編集する}

1. Abra o documento em [Projetos](/app/projects/) e clique em **Editar TeX**. Um projeto novo começa com um `main.tex` vazio e permite escolher um modelo.
2. As alterações são salvas automaticamente no rascunho. Use **Anexar arquivo** para adicionar imagens e bibliografias.
3. Com **Compilação automática** ativada, o PDF é atualizado quando você para de digitar. Clique em **Compilar** para atualizá-lo imediatamente.
4. Clique em **Salvar uma versão** para guardar a entrada no histórico. Escolha **Editar a partir desta revisão** para continuar de uma versão anterior. Se houver um rascunho, o editor pede confirmação antes de substituí-lo.

Use **⋯** no painel de código para adicionar ficheiros. O menu **⋯** junto ao botão de compilação permite guardar uma revisão e abrir as definições. No menu de visualização do PDF pode escolher o zoom e o formato PNG.

Se a compilação falhar, o rascunho e o último PDF gerado com sucesso são preservados. Clique em um erro com arquivo e número de linha para ir ao trecho correspondente. No celular, alterne entre **Código**, **PDF** e **Erros**. Se o PDF demorar para aparecer, use **PNG (visualização leve)**.

As prévias temporárias ficam apenas no editor. Para guardar o PDF para uso posterior, clique em **Salvar PDF**.

O editor usa UTF-8. Para arquivos Shift_JIS ou EUC-JP, abra-os em um editor de texto com a codificação original, confira a exibição e salve uma cópia em UTF-8. Anexe a cópia com o mesmo nome e confirme a substituição.

## Exportar fórmulas e diagramas TikZ como SVG {#数式や-tikz-を-svg-で取得する}

1. Antes da conversão, abra **Destino e opções de saída** e marque **Exportar também equações e TikZ como SVG**.
2. O PDF pode ser baixado assim que estiver pronto.
3. Se o resultado indicar **Sucesso parcial**, o PDF foi concluído, mas a extração de SVG falhou. Salve primeiro o PDF e, se necessário, clique em **Tentar novamente apenas SVG**.

Inicialmente só é gerada a prévia PNG da primeira página. As seguintes são geradas quando você as abre. O PDF final pode ser baixado enquanto as prévias estão sendo preparadas. Consulte [Obter PDF, PNG e SVG](/pt/docs/outputs/).

## Abrir documentos e resultados anteriores {#以前の文書や結果を開く}

As horas seguem o fuso horário do navegador. Se houver mudança de hora, compare o símbolo ① ou ② junto à hora com os valores abaixo do título.

- **[Histórico](/app/history/)** mostra o andamento e os arquivos gerados. É possível reabrir a mesma página de resultados depois de fechar o navegador.
- **[Projetos](/app/projects/)** lista documentos e revisões salvos. Para converter com uma entrada anterior, abra a revisão e selecione **Converter novamente**.
- Abra [Armazenamento](/app/storage/) no menu da conta. Os maiores resultados aparecem primeiro. Você também pode exibir primeiro os mais recentes ou os mais antigos antes de escolher quais excluir. Salve antes as entradas sem projeto.
- Em **[Ambiente de renderização](/app/environment/)**, pesquise os pacotes LaTeX e as fontes disponíveis no servidor. Se surgir um aviso sobre o inventário, os resultados vêm de uma lista não verificada. A pesquisa de pacotes também pode incluir nomes de distribuições e ficheiros auxiliares.

O histórico é atualizado automaticamente. PDF, prévia e log podem expirar separadamente. Conversões expiradas ficam no histórico até o registro expirar. As excluídas desaparecem. Em caso de falha, veja a mensagem original. Nas revisões salvas, o link do arquivo e da linha abre o editor.

Abra uma conversão no histórico. Os detalhes mostram a duração das etapas e identificam arquivos e fontes informados pelo documento. O JSON inclui todos os registros. Compare dois PDFs do mesmo projeto. Metadados, texto extraído e imagens das páginas são verificados separadamente. Itens não verificados não contam como iguais. Abra as páginas diferentes nas duas prévias.

Os nomes, a incorporação e os subconjuntos das fontes do PDF são comparados separadamente das versões registradas fixadas para cada tarefa. Nenhuma nova inspeção é iniciada. Registros ausentes ou incompletos são ignorados.

O proprietário pode ver o motivo e o prazo de retenção na conversão e no projeto. Selecione **Revisar alterações** antes de salvar. Compare o vencimento atual e o novo do resultado afetado. Se algum resultado expirar imediatamente, a quantidade será exibida.

Abra o projeto para novas conversões ou os detalhes de um único resultado sem proteção. Em **Retenção (horas)**, digite um número inteiro dentro do limite ou escolha **Herdar duração**. O resultado herda a duração do projeto. A página de armazenamento impede a exclusão das versões finais e dos resultados mantidos separadamente.

Quando o resultado expirar, você poderá repetir a conversão pelo histórico se a entrada original e a tarefa ainda estiverem disponíveis e você ainda tiver permissão para converter.

## Baixar uma fonte {#source-downloads}

**Armazenamento → Ficheiros de entrada** — Pesquise por parte do caminho, nome ou ID do projeto ou data de criação (fuso horário do dispositivo). Pode combinar filtros. A pesquisa inclui entradas associadas a projetos que pode descarregar separadamente.

Cada página indica quantas fontes ficaram fora da pesquisa por nome por falta de uma lista de ficheiros.

Entre com a conta proprietária da fonte. Abra os detalhes da fonte no resultado de um trabalho avulso ou acesse `/app/sources/<sourceId>/` com um ID conhecido. A página mostra a disponibilidade e permite baixar o ZIP original ou um arquivo individual enquanto a fonte estiver retida e apta para download.

Os detalhes da fonte mostram suas conversões dessa fonte, da mais recente à mais antiga. A fonte e os resultados têm prazos de validade separados. Escolha uma conversão pela data e pelo mecanismo para abri-la ou salvar o PDF, os arquivos SVG ou o ZIP com a fonte e os resultados, se disponíveis. Veja as conversões anteriores na próxima página.

**Baixar os arquivos de origem e os resultados em ZIP**, no resultado de um trabalho avulso, reúne o `source.zip` original e os resultados disponíveis em um único ZIP. O ZIP de origem de uma revisão salva pode ser baixado na página do projeto.

Nos projetos guardados, o ZIP inclui o `source.zip` da revisão usada na tarefa.

## Informações públicas e restritas {#公開される情報}

- **Páginas com acesso autenticado.** Entre no aplicativo web (`/app/`) para consultar seus documentos e resultados no histórico ou nas páginas de resultados. A administração (`/admin/`) é exclusiva de administradores e proprietários. Consulte [Segurança da conta e dos documentos](/pt/docs/security/).
- **Páginas públicas.** Se não conseguir entrar, consulte o [estado do serviço](/status/) ou a [solução de problemas](/pt/docs/troubleshooting/). A CLI está em [Downloads](/downloads/) e as especificações de integração, na [API pública](/pt/docs/api/).
