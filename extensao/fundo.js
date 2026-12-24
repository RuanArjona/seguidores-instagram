import { lerCorpo, reconhecer } from "./aprender.js";

// Clicar no ícone abre o painel, ou volta para ele se já estiver aberto.
chrome.action.onClicked.addListener(async () => {
  const [aberto] = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
  if (aberto) {
    await chrome.tabs.update(aberto.tabId, { active: true });
    await chrome.windows.update(aberto.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL("app/index.html") });
});

// Aprende com o site: quando a pessoa segue, deixa de seguir ou remove alguém à
// mão, guarda o formato da requisição para os lotes usarem o mesmo.
chrome.webRequest.onBeforeRequest.addListener(
  (pedido) => {
    if (pedido.method === "POST") void aprender(pedido.url, lerCorpo(pedido.requestBody));
  },
  {
    urls: [
      "https://www.instagram.com/api/graphql*",
      "https://www.instagram.com/graphql/*",
      "https://www.instagram.com/api/v1/*friendships/*",
    ],
  },
  ["requestBody"]
);

async function aprender(url, campos) {
  const { op, snapshot, receitas = {}, log = [] } = await chrome.storage.local.get([
    "op",
    "snapshot",
    "receitas",
    "log",
  ]);
  if (op?.estado === "rodando") return; // são as requisições da própria extensão
  const achado = reconhecer(url, campos, snapshot?.conta);
  if (!achado) return;
  const texto = achado.acao
    ? `Aprendi com o site como ${{ unfollow: "deixar de seguir", follow: "seguir", removeFollower: "remover seguidor" }[achado.acao]}: ${achado.receita.nome ?? achado.receita.path}`
    : `O site usou uma ação que não reconheci: ${achado.desconhecida}`;
  await chrome.storage.local.set({
    log: [...log, { em: Date.now(), texto, tom: achado.acao ? "ok" : "aviso" }],
    ...(achado.acao && {
      receitas: { ...receitas, [achado.acao]: { ...achado.receita, em: Date.now() } },
    }),
  });
}
