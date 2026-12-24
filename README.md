# Seguidores

Seguidores é uma extensão de navegador que ajuda você a entender e organizar a sua rede no Instagram. Ela mostra quem não te segue de volta, quem deixou de te seguir e quem começou a seguir. A partir dessas listas, você pode deixar de seguir, remover seguidores ou seguir contas, uma a uma ou em lote.

A extensão usa a sessão em que você já está conectado no navegador. Ela não pede a sua senha, não depende de servidor próprio e não envia os seus dados a terceiros.

![Painel da extensão com a lista de contas que não seguem de volta](docs/painel-claro.png)

> [!WARNING]
> Este é um projeto independente, sem vínculo com o Instagram ou com a Meta. A automação de ações pode contrariar os termos de uso da plataforma e resultar em bloqueios temporários ou restrições na conta. Use com moderação e por sua conta e risco.

## Recursos

- **Comparação de listas:** veja quem não te segue de volta, quem você não segue de volta e quem segue você e é seguido por você.
- **Histórico de mudanças:** descubra quem deixou de te seguir e quem passou a te seguir entre um mapeamento e outro.
- **Ações em lote:** acompanhe o progresso em tempo real, interrompa quando quiser e retome de onde parou.
- **Conferência do resultado:** cada ação só é marcada como confirmada quando a mudança realmente aconteceu.
- **Contas protegidas:** escolha as contas que nunca devem entrar em um lote de remoção.
- **Busca e filtros:** procure por nome ou usuário e combine filtros de contas públicas, privadas, verificadas e não verificadas.
- **Exportação:** salve qualquer lista em um arquivo CSV.
- **Temas claro e escuro:** a aparência acompanha o sistema ou a sua preferência.

![Lote em andamento no tema escuro](docs/lote-escuro.png)

*As imagens mostram contas fictícias.*

## Instalação

A extensão funciona no Google Chrome, no Microsoft Edge, no Brave e em outros navegadores baseados no Chromium, a partir da versão 116.

1. Nesta página, clique em **Code** e depois em **Download ZIP**.
2. Extraia o arquivo em uma pasta permanente, pois o navegador carrega a extensão a partir dela.
3. Abra `chrome://extensions` no navegador. No Edge, use `edge://extensions`. No Brave, use `brave://extensions`.
4. Ative o **Modo do desenvolvedor**.
5. Clique em **Carregar sem compactação** e selecione a pasta `extensao`.

Para atualizar, substitua os arquivos pela nova versão, clique no botão de recarregar no cartão da extensão e atualize a aba do Instagram. Antes disso, verifique se não há nenhum lote em andamento.

## Como usar

1. Entre na sua conta do Instagram pelo navegador.
2. Clique no ícone da extensão para abrir o painel.
3. Clique em **Mapear agora** e aguarde a leitura das suas listas.
4. Use o botão **Proteger** nas contas que você deseja manter, mesmo que elas não te sigam.
5. Selecione as contas desejadas e escolha a ação.

Durante um lote, mantenha a aba do Instagram aberta. O painel pode ser fechado sem interromper a execução.

Nos mapeamentos seguintes, prefira o botão **Mapear agora**, que aproveita a lista anterior e faz menos consultas. A opção **Limpar dados** é indicada apenas quando você quer apagar as informações salvas e começar do zero.

## Ritmo recomendado

O Instagram não informa quantas ações são permitidas por hora ou por dia. Por precaução, a extensão espera de 4 a 11 segundos entre uma conta e outra e faz uma pausa de 90 segundos a cada 15 contas.

Mesmo com essas pausas, comece com poucas contas por dia e aumente a quantidade aos poucos. Vários lotes pequenos, com pelo menos uma hora de intervalo, são mais seguros do que um único lote grande. Se o Instagram bloquear uma ação, espere pelo menos 48 horas antes de tentar novamente.

Cada lote processa até 40 contas por padrão. Você pode alterar esse limite em **Ajustes**.

## Privacidade

As listas, o histórico e os ajustes ficam salvos apenas no seu navegador. A extensão se comunica somente com o Instagram e com os servidores que hospedam as fotos dos perfis. Para apagar as informações salvas, use a opção **Limpar dados** no menu lateral.

Os arquivos CSV contêm nomes e perfis de outras pessoas, por isso tenha cuidado ao compartilhá-los.

A extensão solicita as seguintes permissões:

| Permissão | Finalidade |
|---|---|
| `storage` e `unlimitedStorage` | Salvar as listas, o histórico e os ajustes no navegador |
| `scripting` | Ativar a extensão nas abas do Instagram que já estavam abertas |
| `webRequest` | Reconhecer mudanças no formato das ações do Instagram |
| Acesso ao Instagram e aos servidores de fotos | Ler as listas, executar as ações e exibir as fotos |

## Solução de problemas

### O painel não encontra a minha conta

Verifique se você está conectado ao Instagram no mesmo navegador e atualize a aba do site.

### O lote foi interrompido

Isso acontece quando a aba do Instagram é fechada ou atualizada durante a execução. Abra o Instagram novamente e clique em **Retomar** no painel.

### Uma ação aparece como não verificada

O Instagram aceitou o pedido, mas não foi possível confirmar o resultado. Abra o perfil da conta para conferir ou faça um novo mapeamento.

### O total de contas é diferente do exibido no meu perfil

Uma diferença de poucas contas é comum e pode ser causada por perfis desativados. Se a diferença for grande, faça um novo mapeamento.

### Uma ação parou de funcionar

O Instagram altera o funcionamento interno do site com frequência. Quando isso acontecer, faça a mesma ação uma vez manualmente no site, com a extensão instalada. Ela reconhece o novo formato e passa a usá-lo nos próximos lotes.

## Limitações

- As mudanças de seguidores só aparecem a partir do segundo mapeamento.
- A lista de quem deixou de te seguir também pode incluir contas desativadas.
- As ações não podem ser desfeitas em lote.
- Ao seguir uma conta privada, você envia uma solicitação que depende de aprovação.

## Desenvolvimento

O projeto usa HTML, CSS e JavaScript, sem dependências externas e sem etapa de compilação. Para testar uma alteração, edite os arquivos da pasta `extensao` e recarregue a extensão no navegador.

```
extensao/
├── app/             Painel da extensão
├── conteudo/        Leitura das listas e execução das ações
├── icones/          Ícones
├── aprender.js      Reconhecimento de novos formatos de ação
├── fundo.js         Abertura do painel e observação das ações
└── manifest.json    Configuração da extensão
testes/              Testes automatizados
```

Os testes usam um Instagram simulado e não acessam a sua conta. Para executá-los, instale o Node.js 20 ou superior e rode o comando abaixo na pasta do projeto:

```bash
npm test
```

## Agradecimentos

Os projetos [follower-remover](https://github.com/h3ct0rjs/follower-remover), [InstagramUnfollowers](https://github.com/davidarroyo1234/InstagramUnfollowers) e [cobanov/instagram](https://github.com/cobanov/instagram) ajudaram a compreender o funcionamento atual do Instagram na web.

## Licença

Este projeto é distribuído sob a licença MIT. Consulte o arquivo [LICENSE](LICENSE) para ler o texto completo.
