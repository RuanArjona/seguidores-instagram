// Conversa com a aba do Instagram e com o armazenamento da extensão.

const SITE = "https://www.instagram.com/";
const SCRIPTS = ["conteudo/requisicoes.js", "conteudo/motor.js"];

export const ler = (chaves) => chrome.storage.local.get(chaves);
export const gravar = (valores) => chrome.storage.local.set(valores);

const CHAVES = {
  listas: ["snapshot", "suspeita", "op"],
  registro: ["log"],
  mudancas: ["historico:"],
  feitas: ["acoes:"],
  protegidos: ["protegidos"],
  pendentes: ["pendentes:"],
};

/** Apaga as partes pedidas. Chaves terminadas em ":" valem para todas as contas. */
export async function limpar(partes) {
  const alvos = partes.flatMap((parte) => CHAVES[parte]);
  const guardadas = Object.keys(await chrome.storage.local.get(null));
  await chrome.storage.local.remove(
    guardadas.filter((chave) => alvos.some((a) => (a.endsWith(":") ? chave.startsWith(a) : chave === a)))
  );
}

/** Durante uma operação o registro também está na memória da aba do Instagram. */
export async function limparRegistro() {
  const aba = await conexao();
  if (aba.opId) await chrome.tabs.sendMessage(aba.tabId, { tipo: "limparRegistro" });
  await limpar(["registro"]);
}

export function aoMudar(ouvinte) {
  chrome.storage.onChanged.addListener((mudancas, area) => {
    if (area === "local") ouvinte(mudancas);
  });
}

async function ping(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { tipo: "ping" });
  } catch {
    return null;
  }
}

/** Abas do Instagram com o motor ativo. Injeta nas que já estavam abertas antes da instalação. */
async function abas() {
  const encontradas = await chrome.tabs.query({ url: `${SITE}*` });
  const respostas = await Promise.all(
    encontradas.map(async (tab) => {
      let pong = await ping(tab.id);
      if (!pong && tab.status === "complete" && !tab.discarded) {
        try {
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: SCRIPTS });
          pong = await ping(tab.id);
        } catch {
          return null;
        }
      }
      return pong && { tabId: tab.id, ...pong };
    })
  );
  return respostas.filter(Boolean);
}

/** A aba que está executando algo tem prioridade; depois, uma que esteja logada. */
export async function conexao() {
  const lista = await abas();
  const aba = lista.find((a) => a.opId) ?? lista.find((a) => a.conta) ?? lista[0] ?? null;
  if (!aba) return { estado: "sem-aba" };
  return { estado: aba.conta ? "conectada" : "sem-login", ...aba };
}

export async function abrirInstagram({ emPrimeiroPlano = true } = {}) {
  const [existente] = await chrome.tabs.query({ url: `${SITE}*` });
  if (!existente) return chrome.tabs.create({ url: SITE, active: emPrimeiroPlano });
  if (existente.discarded) await chrome.tabs.reload(existente.id);
  if (emPrimeiroPlano) {
    await chrome.tabs.update(existente.id, { active: true });
    await chrome.windows.update(existente.windowId, { focused: true });
  }
  return existente;
}

/** Garante uma aba pronta, abrindo o Instagram em segundo plano se preciso. */
async function garantirAba() {
  let atual = await conexao();
  if (atual.estado !== "sem-aba") return atual;
  await abrirInstagram({ emPrimeiroPlano: false });
  const limite = Date.now() + 30000;
  while (atual.estado === "sem-aba" && Date.now() < limite) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    atual = await conexao();
  }
  return atual;
}

/** Envia um comando a uma única aba. Lança erro com texto pronto para a tela. */
export async function comandar(comando) {
  const aba = await garantirAba();
  if (aba.estado === "sem-aba") throw new Error("O Instagram não carregou. Abra-o em uma aba e tente de novo.");
  if (aba.estado === "sem-login") throw new Error("Entre na sua conta do Instagram e tente de novo.");
  if (aba.opId) throw new Error("Já existe uma operação em andamento.");

  // O navegador não pode descarregar a aba para economizar memória no meio do lote.
  await chrome.tabs.update(aba.tabId, { autoDiscardable: false }).catch(() => {});
  const resposta = await chrome.tabs.sendMessage(aba.tabId, { ...comando, id: crypto.randomUUID() });
  if (!resposta?.ok) throw new Error(resposta?.motivo || "A aba do Instagram não respondeu.");
}

/** Tira o número ou o "!" do ícone da extensão. */
export const limparSelo = () => void chrome.action.setBadgeText({ text: "" });

export async function cancelar() {
  const aba = await conexao();
  if (aba.opId) await chrome.tabs.sendMessage(aba.tabId, { tipo: "cancelar" });
}

/** Foto do CDN, que recusa ser usada direto em <img> fora do site do Instagram. */
export async function baixarFoto(url) {
  const resposta = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
  if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
  return URL.createObjectURL(await resposta.blob());
}
