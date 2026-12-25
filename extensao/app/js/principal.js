import { faixas, glifo } from "./marca.js";
import * as ponte from "./ponte.js";
import {
  FILTROS,
  ORDENS,
  SUGESTOES,
  TRAVA,
  adicionarFiltro,
  chaveDe,
  completarAjustes,
  elegiveis,
  explicarRitmo,
  filtrar,
  filtrosDe,
  gerarBackup,
  gerarCsv,
  gerarCsvFeitas,
  imagensPadrao,
  lerBackup,
  lerExport,
  lerPendentes,
  limparRitmo,
  marcarFoto,
  mudancas,
  ordensDe,
  previsao,
  relacionar,
  ritmoDe,
  textoDuracao,
} from "./modelo.js";

const $ = (id) => document.getElementById(id);
const numero = (n) => n.toLocaleString("pt-BR");
const dataHora = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const soHora = new Intl.DateTimeFormat("pt-BR", { timeStyle: "short" });
const soData = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" });
const plural = (n, um, varios) => `${numero(n)} ${n === 1 ? um : varios}`;
const dataCurta = new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium" });

const POR_VEZ = 60;

const ACOES = {
  unfollow: { rotulo: "Deixar de seguir", feito: "Deixou de seguir", classe: "perigo" },
  removeFollower: { rotulo: "Remover seguidor", feito: "Removeu o seguidor", classe: "perigo" },
  follow: { rotulo: "Seguir", feito: "Seguiu", classe: "principal" },
  cancelRequest: { rotulo: "Cancelar solicitação", feito: "Cancelou a solicitação", classe: "perigo" },
};

const TELAS = {
  naoMeSeguem: {
    grupo: "Relações",
    titulo: "Não me seguem de volta",
    descricao: "Você segue, mas essas contas não te seguem. As protegidas ficam fora desta lista.",
    acoes: ["unfollow"],
  },
  naoSigo: {
    grupo: "Relações",
    titulo: "Eu não sigo de volta",
    descricao: "Essas contas te seguem, e você não segue.",
    acoes: ["follow", "removeFollower"],
  },
  mutuos: {
    grupo: "Relações",
    titulo: "Nos seguimos",
    descricao: "Vocês se seguem.",
    acoes: ["unfollow", "removeFollower"],
  },
  seguidores: {
    grupo: "Relações",
    titulo: "Quem me segue",
    descricao: "Todos os seus seguidores.",
    acoes: ["follow", "unfollow", "removeFollower"],
  },
  seguindo: {
    grupo: "Relações",
    titulo: "Quem eu sigo",
    descricao: "Todas as contas que você segue.",
    acoes: ["unfollow", "removeFollower"],
  },
  perdidos: {
    grupo: "Mudanças",
    titulo: "Deixaram de me seguir",
    descricao:
      "Quem sumiu da sua lista entre um mapeamento e outro. Contas desativadas também aparecem aqui.",
    acoes: ["unfollow"],
  },
  novos: {
    grupo: "Mudanças",
    titulo: "Novos seguidores",
    descricao: "Quem passou a te seguir entre um mapeamento e outro.",
    acoes: ["follow", "unfollow", "removeFollower"],
  },
  pendentes: {
    grupo: "Controle",
    titulo: "Solicitações pendentes",
    descricao:
      "Contas privadas que ainda não aceitaram você. As solicitações feitas pela extensão entram sozinhas; as outras vêm do export oficial.",
    acoes: ["cancelRequest"],
  },
  protegidos: {
    grupo: "Controle",
    titulo: "Protegidos",
    descricao: "Contas que nunca entram em um lote de deixar de seguir ou remover.",
    acoes: [],
  },
  feitas: { grupo: "Controle", titulo: "Ações feitas", descricao: "", acoes: [] },
};

const estado = {
  tela: "naoMeSeguem",
  snapshot: null,
  importado: null,
  historico: [],
  feitas: [],
  usos: [],
  pendentes: [],
  protegidos: {},
  bloqueio: null,
  ajustes: completarAjustes(),
  op: null,
  log: [],
  conexao: { estado: "procurando" },
  pessoas: new Map(),
  listas: {},
  selecao: new Set(),
  visiveis: [],
  mostrados: POR_VEZ,
  ancora: null,
  filtros: { busca: "", ativos: [], ordem: null }, // null: a ordem padrão de cada lista
};

/* ------------------------------------------------------------ carga */

async function iniciar() {
  montarNav();
  ligarEventos();
  const dados = await ponte.ler(["snapshot", "protegidos", "ajustes", "op", "log"]);
  estado.snapshot = dados.snapshot ?? null;
  estado.protegidos = dados.protegidos ?? {};
  estado.ajustes = completarAjustes(dados.ajustes);
  estado.op = dados.op ?? null;
  estado.log = dados.log ?? [];
  await carregarConta();
  aplicarTema();
  ponte.aoMudar(receber);
  recalcular();
  if (!rodando()) ponte.limparSelo();
  await verificarConexao();
  setInterval(verificarConexao, 5000);
  setInterval(desenharOperacao, 1000);
}

/** Histórico e ações são guardados por conta. */
async function carregarConta() {
  const conta = estado.snapshot?.conta;
  const chaves = [`historico:${conta}`, `acoes:${conta}`, `uso:${conta}`, `pendentes:${conta}`, `bloqueio:${conta}`];
  const dados = conta ? await ponte.ler(chaves) : {};
  estado.historico = dados[chaves[0]] ?? [];
  estado.feitas = dados[chaves[1]] ?? [];
  estado.usos = dados[chaves[2]] ?? estado.feitas.map((f) => f.em);
  estado.pendentes = dados[chaves[3]] ?? [];
  estado.bloqueio = dados[chaves[4]] ?? null;
}

async function receber(mudou) {
  if (mudou.op) {
    estado.op = mudou.op.newValue ?? null;
    desenharOperacao();
  }
  if (mudou.log) {
    estado.log = mudou.log.newValue ?? [];
    if ($("registro").open) desenharRegistro();
  }
  if (mudou.protegidos) estado.protegidos = mudou.protegidos.newValue ?? {};
  if (mudou.ajustes) {
    estado.ajustes = completarAjustes(mudou.ajustes.newValue);
    aplicarTema();
  }

  const conta = mudou.snapshot?.newValue?.conta ?? estado.snapshot?.conta;
  if (mudou.snapshot) {
    const trocouConta = conta !== estado.snapshot?.conta;
    estado.snapshot = mudou.snapshot.newValue ?? null;
    if (trocouConta) {
      estado.selecao.clear();
      await carregarConta();
    }
  }
  if (mudou[`historico:${conta}`]) estado.historico = mudou[`historico:${conta}`].newValue ?? [];
  if (mudou[`acoes:${conta}`]) estado.feitas = mudou[`acoes:${conta}`].newValue ?? [];
  if (mudou[`uso:${conta}`]) estado.usos = mudou[`uso:${conta}`].newValue ?? [];
  if (mudou[`bloqueio:${conta}`]) estado.bloqueio = mudou[`bloqueio:${conta}`].newValue ?? null;
  if (mudou[`pendentes:${conta}`]) estado.pendentes = mudou[`pendentes:${conta}`].newValue ?? [];

  if (Object.keys(mudou).some((chave) => chave !== "op" && chave !== "log")) recalcular();
}

let ausencias = 0;
async function verificarConexao() {
  estado.conexao = await ponte.conexao();
  // A aba foi fechada ou recarregada no meio: a operação não vai terminar sozinha.
  const op = estado.op;
  if (op?.estado === "rodando" && estado.conexao.opId !== op.id) {
    ausencias += 1;
    if (ausencias >= 2) {
      ausencias = 0;
      const mensagem = "A aba do Instagram foi fechada ou recarregada no meio da operação.";
      ponte.limparSelo();
      await ponte.gravar({ op: { ...op, estado: "interrompida", mensagem, fim: Date.now() } });
    }
  } else {
    ausencias = 0;
  }
  desenharConexao();
}

function recalcular() {
  const fonte = estado.importado ?? estado.snapshot;
  const pessoas = relacionar(fonte?.seguidores ?? [], fonte?.seguindo ?? []);
  const padroes = imagensPadrao(pessoas.values());
  for (const [chave, p] of pessoas) pessoas.set(chave, marcarFoto(p, padroes));
  const comFoto = (lista) => lista.map((p) => marcarFoto(p, padroes));
  const todas = [...pessoas.values()];
  const historico = estado.importado ? [] : estado.historico;
  const porChave = new Map(todas.map((p) => [chaveDe(p), p]));

  estado.pessoas = pessoas;
  estado.listas = {
    naoMeSeguem: todas.filter((p) => p.sigo && !p.meSegue && !protegido(p)),
    naoSigo: todas.filter((p) => p.meSegue && !p.sigo),
    mutuos: todas.filter((p) => p.sigo && p.meSegue),
    seguidores: todas.filter((p) => p.meSegue),
    seguindo: todas.filter((p) => p.sigo),
    perdidos: comFoto(mudancas(historico, "perdidos", pessoas)),
    novos: comFoto(mudancas(historico, "ganhos", pessoas)),
    // Quem já aparece em "seguindo" aceitou a solicitação.
    pendentes: comFoto(
      estado.pendentes
        .map((p) => ({ ...p, sigo: false, meSegue: false, ...pessoas.get(p.username) }))
        .filter((p) => !p.sigo)
    ),
    protegidos: comFoto(
      Object.entries(estado.protegidos).map(
        ([chave, p]) => porChave.get(chave) ?? { ...p, sigo: false, meSegue: false }
      )
    ),
    feitas: comFoto(
      estado.feitas
        .map(({ em, acao, pessoa, estado: resultado, nota }) => ({ ...pessoa, em, acao, resultado, nota }))
        .reverse()
    ),
  };
  desenhar();
}

const protegido = (p) => Boolean(estado.protegidos[chaveDe(p)]);
const rodando = () => estado.op?.estado === "rodando";
/** Até quando vale o bloqueio recente, ou 0. Só trava as ações no modo cuidadoso. */
const bloqueadoAte = () => {
  const ate = estado.bloqueio?.acao ? estado.bloqueio.em + TRAVA : 0;
  return ate > Date.now() ? ate : 0;
};
const travado = () => estado.ajustes.modo !== "livre" && bloqueadoAte() > 0;
const podeAgir = () => Boolean(estado.snapshot) && !estado.importado && !rodando() && !travado();

/* ---------------------------------------------------------- desenho */

function criar(tag, classe, texto) {
  const el = document.createElement(tag);
  if (classe) el.className = classe;
  if (texto != null) el.textContent = texto;
  return el;
}

function montarNav() {
  let grupo = null;
  for (const [id, tela] of Object.entries(TELAS)) {
    if (tela.grupo !== grupo) {
      grupo = tela.grupo;
      $("nav").append(criar("h2", "", grupo));
    }
    const botao = criar("button", "nav-item");
    botao.type = "button";
    botao.dataset.tela = id;
    botao.append(glifo(id), criar("span", "nav-texto", tela.titulo), criar("span", "conta"));
    $("nav").append(botao);
  }
}

function desenhar() {
  const tela = TELAS[estado.tela];
  for (const botao of document.querySelectorAll("[data-tela]")) {
    const ativa = botao.dataset.tela === estado.tela;
    if (ativa) botao.setAttribute("aria-current", "true");
    else botao.removeAttribute("aria-current");
    const total = estado.listas[botao.dataset.tela].length;
    botao.lastChild.textContent = numero(total);
  }

  $("titulo").textContent = tela.titulo;
  $("descricao").textContent =
    estado.tela === "feitas"
      ? `O que a extensão fez por você. ${plural(acoesDoDia(), "confirmada", "confirmadas")} nas últimas 24 horas.`
      : [tela.descricao, alertaIncompleto()].filter(Boolean).join(" ");
  $("atualizado").textContent = estado.importado
    ? "Vendo o export oficial"
    : estado.snapshot
      ? `Atualizado em ${dataHora.format(estado.snapshot.em)}`
      : "";

  $("extras-pendentes").hidden = estado.tela !== "pendentes" || !estado.snapshot;
  $("extras-protegidos").hidden = estado.tela !== "protegidos";
  $("p-exportar").disabled = !Object.keys(estado.protegidos).length;

  $("modo-atual").textContent = estado.ajustes.modo === "livre" ? "Livre" : "Cuidadoso";

  prepararFerramentas();
  desenharTrava();
  desenharBalanco();
  desenharLista();
  desenharOperacao();
}

function desenharTrava() {
  const ate = bloqueadoAte();
  $("trava").hidden = !ate;
  if (!ate) return;
  const quando = dataHora.format(estado.bloqueio.em);
  $("trava-texto").textContent = travado()
    ? `O Instagram bloqueou ações em ${quando}. Para proteger a conta, elas voltam em ${dataHora.format(ate)}.`
    : `O Instagram bloqueou ações em ${quando}. Insistir agora aumenta o risco de punição na conta.`;
}

/** Quem falta em uma lista aparece na aba oposta como se não houvesse relação. */
function alertaIncompleto() {
  if (estado.importado) return "";
  const falta = {
    naoSigo: estado.snapshot?.faltamSeguindo,
    naoMeSeguem: estado.snapshot?.faltamSeguidores,
  }[estado.tela];
  if (!falta) return "";
  return `Atenção: o Instagram deixou de entregar cerca de ${plural(falta, "conta", "contas")}, e pode haver contas aqui por engano. Confira o perfil antes de agir.`;
}

/** As três relações possíveis: legenda clicável e duas faixas na proporção real. */
function desenharBalanco() {
  const { mutuos, seguindo, seguidores, naoSigo } = estado.listas;
  const totais = { mutuos: mutuos.length, seguindo: seguindo.length, seguidores: seguidores.length };
  // A lista "Não me seguem" esconde os protegidos; aqui entram todos.
  const partes = [
    ["naoMeSeguem", "Só eu sigo", totais.seguindo - totais.mutuos],
    ["mutuos", "Nos seguimos", totais.mutuos],
    ["naoSigo", "Só me seguem", naoSigo.length],
  ];
  $("legenda").hidden = !estado.pessoas.size;
  $("legenda").replaceChildren(
    ...partes.map(([tela, rotulo, total]) => {
      const botao = criar("button", `parte ${tela}`);
      botao.type = "button";
      if (tela === estado.tela) botao.setAttribute("aria-current", "true");
      botao.addEventListener("click", () => abrirTela(tela));
      botao.append(criar("strong", "", numero(total)), criar("span", "", rotulo));
      return botao;
    })
  );
  desenharFaixas(totais);
}

const ACESAS = {
  naoMeSeguem: ["naoMeSeguem"],
  naoSigo: ["naoSigo"],
  mutuos: ["mutuos"],
  seguindo: ["naoMeSeguem", "mutuos"],
  seguidores: ["mutuos", "naoSigo"],
};

function desenharFaixas(totais) {
  const { seguindo, seguidores, mutuos } = totais;
  const posicoes = faixas(totais);
  const acesas = ACESAS[estado.tela];
  const linhas = [
    ["seguindo", "Eu sigo", seguindo, [["naoMeSeguem", seguindo - mutuos], ["mutuos", mutuos]]],
    ["seguidores", "Me seguem", seguidores, [["mutuos", mutuos], ["naoSigo", seguidores - mutuos]]],
  ];
  $("grafico").replaceChildren(
    ...linhas.map(([lado, rotulo, total, trechos]) => {
      const caixa = criar("div", `faixa ${lado}`);
      const titulo = criar("div", "faixa-titulo");
      titulo.append(glifo(lado), criar("span", "", rotulo));
      if (estado.pessoas.size) titulo.append(criar("strong", "", numero(total)));
      const barra = criar("div", estado.pessoas.size ? "faixa-barra" : "faixa-barra vazia");
      if (estado.pessoas.size) {
        barra.style.marginLeft = `${posicoes[lado].inicio}%`;
        barra.style.width = `${posicoes[lado].largura}%`;
      }
      for (const [tela, n] of trechos) {
        if (!n) continue;
        const trecho = criar("span", `trecho ${tela}${acesas && !acesas.includes(tela) ? " recuado" : ""}`);
        trecho.style.flexGrow = n;
        trecho.addEventListener("click", () => abrirTela(tela)); // pelo teclado, use a legenda
        barra.append(trecho);
      }
      caixa.append(titulo, barra);
      return caixa;
    })
  );
}

function desenharLista() {
  const foco = document.activeElement?.dataset?.foco;
  const feitas = estado.tela === "feitas";
  const base = estado.listas[estado.tela];
  estado.visiveis = filtrar(base, { ...estado.filtros, ordem: ordemAtual(), protegidos: estado.protegidos });

  // A seleção só vale para o que está na lista atual.
  const presentes = new Set(feitas ? [] : base.map(chaveDe));
  for (const chave of estado.selecao) if (!presentes.has(chave)) estado.selecao.delete(chave);

  $("ferramentas").hidden = !base.length;
  const parte = estado.visiveis.slice(0, estado.mostrados);
  if (parte.length) $("lista").replaceChildren(...parte.map(feitas ? linhaFeita : linhaPessoa));
  else $("lista").replaceChildren(vazio(base.length));
  desenharSelecao();
  if (foco) document.querySelector(`[data-foco="${CSS.escape(foco)}"]`)?.focus();
}

function vazio(totalSemFiltro) {
  const caixa = criar("div", "vazio");
  if (totalSemFiltro) {
    caixa.append(criar("p", "", "Nada corresponde à busca ou aos filtros."));
    const limpar = criar("button", "botao", "Limpar filtros");
    limpar.type = "button";
    limpar.addEventListener("click", () => {
      $("busca").value = "";
      estado.filtros.busca = "";
      definirFiltros([]);
    });
    caixa.append(limpar);
    return caixa;
  }
  if (estado.tela === "protegidos") {
    caixa.append(criar("p", "", "Use “Proteger” em qualquer conta que você não quer perder em um lote."));
  } else if (estado.tela === "pendentes" && estado.snapshot) {
    caixa.append(
      criar(
        "p",
        "",
        "O Instagram não mostra esta lista no site. Baixe o export oficial em JSON e importe o arquivo pending_follow_requests.json."
      )
    );
  } else if (estado.tela === "feitas") {
    caixa.append(criar("p", "", "O que você fizer por aqui fica registrado nesta tela."));
  } else if (!estado.snapshot && !estado.importado) {
    caixa.append(
      criar("h3", "", "Comece mapeando a sua conta"),
      criar("p", "", "Esteja com o Instagram logado neste navegador e clique em “Mapear agora”.")
    );
  } else if (TELAS[estado.tela].grupo === "Mudanças") {
    caixa.append(
      criar(
        "p",
        "",
        estado.historico.length
          ? "Nenhuma mudança desde o primeiro mapeamento."
          : "As mudanças aparecem a partir do segundo mapeamento."
      )
    );
  } else {
    caixa.append(criar("p", "", "Nenhuma conta nesta lista."));
  }
  return caixa;
}

function linhaPessoa(p, indice) {
  const chave = chaveDe(p);
  const linha = criar("article", "linha");
  const tela = TELAS[estado.tela];

  if (tela.acoes.length && !estado.importado) {
    const caixa = criar("input");
    caixa.type = "checkbox";
    caixa.checked = estado.selecao.has(chave);
    caixa.dataset.foco = `sel-${chave}`;
    caixa.setAttribute("aria-label", `Selecionar @${p.username}`);
    caixa.addEventListener("click", (evento) => marcar(indice, caixa.checked, evento.shiftKey));
    linha.append(caixa);
  }

  linha.append(foto(p), identidade(p));

  const detalhes = criar("div", "detalhes");
  const pendente = estado.tela === "pendentes";
  const relacao = criar("span", "relacao");
  relacao.append(
    glifo(pendente ? "pendentes" : tipoRelacao(p)),
    criar("span", "", pendente ? "Aguardando resposta" : textoRelacao(p))
  );
  detalhes.append(relacao);
  if (p.em) detalhes.append(criar("span", "suave", `notado em ${soData.format(p.em)}`));
  if (p.desde) detalhes.append(criar("span", "suave", `desde ${soData.format(p.desde)}`));
  linha.append(detalhes);

  const acoes = criar("div", "linha-acoes");
  if (!estado.importado) {
    if (estado.tela !== "pendentes") {
      const texto = protegido(p) ? "Desproteger" : "Proteger";
      const proteger = criar("button", "botao fantasma pequeno", texto);
      proteger.type = "button";
      proteger.dataset.foco = `pro-${chave}`;
      proteger.addEventListener("click", () => alternarProtecao(p));
      acoes.append(proteger);
    }
    for (const acao of tela.acoes) {
      if (!elegiveis([p], acao, estado.protegidos).length) continue;
      const { rotulo, classe } = ACOES[acao];
      const botao = criar("button", `botao pequeno ${classe}`, rotulo);
      botao.type = "button";
      botao.disabled = !podeAgir();
      botao.dataset.foco = `${acao}-${chave}`;
      botao.addEventListener("click", () => pedirAcao(acao, [p]));
      acoes.append(botao);
    }
  }
  linha.append(acoes);
  return linha;
}

const tituloFeita = ({ acao, resultado }) => {
  const { rotulo, feito } = ACOES[acao];
  const texto = { falhou: "falhou", incerto: "sem confirmação", pulado: "pulado" }[resultado];
  return texto ? `${rotulo}: ${texto}` : feito;
};

function linhaFeita(p) {
  const linha = criar("article", "linha feita");
  const detalhes = criar("div", "detalhes");
  const situacao = criar("span", `relacao ${p.resultado}`);
  situacao.append(glifo(p.resultado), criar("span", "", tituloFeita(p)));
  detalhes.append(situacao);
  if (p.nota) detalhes.append(criar("span", "suave", p.nota));
  linha.append(foto(p), identidade(p), detalhes, criar("time", "suave", dataHora.format(p.em)));
  return linha;
}

function identidade(p) {
  const caixa = criar("div", "identidade");
  const link = criar("a", "", `@${p.username}`);
  link.href = `https://www.instagram.com/${encodeURIComponent(p.username)}/`;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const extras = [p.nome, p.verificada && "verificada", p.privada && "privada"].filter(Boolean);
  caixa.append(link, criar("span", "suave", extras.join(" · ")));
  return caixa;
}

function tipoRelacao(p) {
  if (p.sigo && p.meSegue) return "mutuos";
  if (p.sigo) return "naoMeSeguem";
  return p.meSegue ? "naoSigo" : "nenhuma";
}

function textoRelacao(p) {
  if (p.sigo && p.meSegue) return "Vocês se seguem";
  if (p.sigo) return "Só você segue";
  if (p.meSegue) return "Só te segue";
  return "Sem relação";
}

const fotos = new Map();
const observadorFotos = new IntersectionObserver((entradas) => {
  for (const { isIntersecting, target } of entradas) {
    if (!isIntersecting) continue;
    observadorFotos.unobserve(target);
    const url = target.dataset.url;
    if (!fotos.has(url)) fotos.set(url, ponte.baixarFoto(url));
    // Links de foto expiram; sem ela ficam as iniciais.
    fotos.get(url).then((local) => mostrarFoto(target, local), () => {});
  }
});

function mostrarFoto(caixa, local) {
  const img = criar("img");
  img.alt = "";
  img.src = local;
  caixa.replaceChildren(img);
}

function foto(p) {
  const caixa = criar("div", "foto", (p.nome || p.username).slice(0, 1).toUpperCase());
  caixa.setAttribute("aria-hidden", "true");
  if (p.foto) {
    caixa.dataset.url = p.foto;
    observadorFotos.observe(caixa);
  }
  return caixa;
}

/* ---------------------------------------------------------- seleção */

function marcar(indice, ligado, intervalo) {
  const inicio = intervalo && estado.ancora != null ? Math.min(estado.ancora, indice) : indice;
  const fim = intervalo && estado.ancora != null ? Math.max(estado.ancora, indice) : indice;
  for (const p of estado.visiveis.slice(inicio, fim + 1)) {
    if (ligado) estado.selecao.add(chaveDe(p));
    else estado.selecao.delete(chaveDe(p));
  }
  estado.ancora = indice;
  if (inicio === fim) desenharSelecao();
  else desenharLista();
}

const selecionadas = () => estado.visiveis.filter((p) => estado.selecao.has(chaveDe(p)));

function desenharSelecao() {
  const { acoes } = TELAS[estado.tela];
  const total = estado.visiveis.length;
  $("selecao").hidden = !total;
  if (!total) return;

  // Sem ações em lote, a mesma barra só informa quantas linhas há.
  const selecionavel = acoes.length > 0 && !estado.importado;
  $("todos").hidden = !selecionavel;
  if (!selecionavel) {
    const geral = estado.listas[estado.tela].length;
    const nomes = estado.tela === "feitas" ? ["ação", "ações"] : ["conta", "contas"];
    $("selecao").classList.remove("ativa");
    $("selecao-texto").textContent =
      total < geral ? `${numero(total)} de ${plural(geral, ...nomes)}` : plural(total, ...nomes);
    $("selecao-acoes").replaceChildren();
    return;
  }

  const lista = selecionadas();
  $("selecao").classList.toggle("ativa", lista.length > 0);
  $("todos").checked = lista.length === estado.visiveis.length;
  $("todos").indeterminate = lista.length > 0 && lista.length < estado.visiveis.length;
  $("selecao-texto").textContent = lista.length
    ? `${numero(lista.length)} de ${numero(estado.visiveis.length)} selecionadas`
    : `Selecionar todas (${numero(estado.visiveis.length)})`;

  $("selecao-acoes").replaceChildren(
    ...acoes.map((acao) => {
      const aptas = elegiveis(lista, acao, estado.protegidos).length;
      const { rotulo, classe } = ACOES[acao];
      const botao = criar("button", `botao ${classe}`, aptas ? `${rotulo} (${numero(aptas)})` : rotulo);
      botao.type = "button";
      botao.disabled = !aptas || !podeAgir();
      botao.addEventListener("click", () => pedirAcao(acao, selecionadas()));
      return botao;
    })
  );
}

async function alternarProtecao(p) {
  const protegidos = { ...estado.protegidos };
  const chave = chaveDe(p);
  if (protegidos[chave]) delete protegidos[chave];
  else {
    const { id, username, nome, foto: url, privada, verificada } = p;
    protegidos[chave] = { id, username, nome, foto: url, privada, verificada };
  }
  await ponte.gravar({ protegidos });
}

/* ------------------------------------------------------------ ações */

function acoesDoDia() {
  const ontem = Date.now() - 86400000;
  return estado.feitas.filter((f) => f.estado === "ok" && f.em > ontem).length;
}

/** Contas que ficaram para trás em uma fila interrompida e ainda visível no rodapé. */
function restantesNaFila() {
  const { op } = estado;
  if (op?.tipo !== "agir" || rodando() || localStorage.opFechada === op.id) return 0;
  return op.itens.filter((i) => i.estado === "pendente" || i.estado === "rodando").length;
}

function textoLimites({ porHora, porDia }) {
  const partes = [porHora && `${numero(porHora)} por hora`, porDia && `${numero(porDia)} por dia`];
  return partes.filter(Boolean).join(" e ");
}

async function pedirAcao(acao, pessoas) {
  const lote = elegiveis(pessoas, acao, estado.protegidos);
  if (!lote.length || !podeAgir()) return;
  const { rotulo, classe } = ACOES[acao];

  const quem = lote.length === 1 ? `@${lote[0].username}` : `${numero(lote.length)} contas`;
  const notas = [];
  const ritmo = ritmoDe(estado.ajustes);
  const ms = previsao(lote.length, ritmo, estado.usos);
  const regra = textoLimites(ritmo);
  if (lote.length > 1 || ms > 60000) {
    notas.push(`Leva ${textoDuracao(ms)}${regra ? `, respeitando ${regra}` : ""}.`);
    notas.push(
      ms > 3600000
        ? "Deixe o computador ligado, com o navegador e a aba do Instagram abertos. Você pode parar e retomar quando quiser."
        : "Mantenha a aba do Instagram aberta. Você pode parar quando quiser."
    );
  }
  const recentes = estado.usos.filter((em) => em > Date.now() - 86400000).length;
  if (recentes) notas.push(`Ações nas últimas 24 horas: ${numero(recentes)}.`);
  if (estado.ajustes.modo === "livre") {
    notas.push(`Modo livre${regra ? "" : ", sem limite por hora ou por dia"}: o risco de bloqueio é maior.`);
  }
  if (bloqueadoAte()) notas.push("O Instagram bloqueou ações nesta conta há menos de 48 horas.");
  if (restantesNaFila()) {
    notas.push(`A fila interrompida, com ${plural(restantesNaFila(), "conta", "contas")}, será descartada.`);
  }

  const efeito = {
    unfollow: "Para voltar a seguir uma conta privada, você vai precisar de aprovação.",
    removeFollower: "Elas deixam de te seguir e só voltam se quiserem.",
    follow: "Contas privadas recebem uma solicitação.",
    cancelRequest: "Quem já tiver aceitado é pulado, e você continua seguindo a conta.",
  }[acao];

  if (!(await confirmar({ titulo: `${rotulo}: ${quem}?`, texto: efeito, nota: notas.join(" "), rotulo, classe }))) {
    return;
  }

  const alvos = lote.map(({ id, username, nome, foto: url, privada, verificada }) => ({
    id, username, nome, foto: url, privada, verificada,
  }));
  if (await enviar({ tipo: "agir", acao, alvos, conta: estado.snapshot.conta })) {
    for (const p of lote) estado.selecao.delete(chaveDe(p));
    desenharLista();
  }
}

async function enviar(comando) {
  fecharAviso();
  try {
    await ponte.comandar({ ...comando, config: ritmoDe(estado.ajustes), docIds: estado.ajustes.docIds });
    return true;
  } catch (error) {
    avisar(error.message, "Abrir Instagram", () => ponte.abrirInstagram());
    return false;
  }
}

function confirmar({ titulo, texto, nota = "", rotulo, classe }) {
  const dialogo = $("confirmar");
  $("c-titulo").textContent = titulo;
  $("c-texto").textContent = texto;
  $("c-nota").textContent = nota;
  $("c-sim").textContent = rotulo;
  $("c-sim").className = `botao ${classe}`;
  dialogo.returnValue = "nao";
  dialogo.showModal();
  return new Promise((resolve) => {
    dialogo.addEventListener("close", () => resolve(dialogo.returnValue === "sim"), { once: true });
  });
}

/* --------------------------------------------------------- operação */

let ultimaSituacao = null;
function desenharOperacao() {
  const op = estado.op;
  const ativa = rodando();
  $("mapear").disabled = ativa;
  // Muda ao começar ou terminar um lote e quando a trava vence: liga ou desliga os botões.
  const situacao = `${ativa}|${bloqueadoAte()}|${travado()}`;
  if (ultimaSituacao !== situacao) {
    ultimaSituacao = situacao;
    desenharTrava();
    if (estado.listas[estado.tela]) desenharLista();
  }

  $("operacao").hidden = !op || (!ativa && localStorage.opFechada === op.id);
  if ($("operacao").hidden) return;

  const itens = op.itens ?? [];
  const feitos = itens.filter((i) => i.estado !== "pendente" && i.estado !== "rodando").length;
  const restantes = itens.length - feitos;
  const atual = itens.find((i) => i.estado === "rodando");

  $("operacao").dataset.estado = op.estado;
  $("op-titulo").textContent =
    op.tipo === "mapear" ? (op.estado === "concluida" ? "Mapeamento completo" : "Mapeamento") : `${ACOES[op.acao].rotulo} — ${numero(feitos)} de ${numero(itens.length)}`;

  let detalhe = op.mensagem.replace(/^(Mapeamento completo|Lote (concluído|interrompido|parado)): /, "").replace(" (feedback_required)", "");
  detalhe = detalhe.charAt(0).toUpperCase() + detalhe.slice(1);
  if (ativa && op.tipo === "agir") {
    const espera = op.proximaEm ? Math.ceil((op.proximaEm - Date.now()) / 1000) : 0;
    if (op.espera && espera > 0) {
      const formato = op.proximaEm - Date.now() < 12 * 3600000 ? soHora : dataHora;
      detalhe = `Limite por ${op.espera} atingido. Continua às ${formato.format(op.proximaEm)}`;
    } else if (espera > 0) detalhe = `Próxima em ${espera} s`;
    else detalhe = atual ? `@${atual.username}` : "Preparando…";
  }
  if ($("op-detalhe").textContent !== detalhe) $("op-detalhe").textContent = detalhe;

  $("op-barra").classList.toggle("indefinida", ativa && op.tipo === "mapear");
  $("op-barra").firstChild.style.width = itens.length ? `${(feitos / itens.length) * 100}%` : "";
  $("op-barra").hidden = op.tipo === "mapear" && !ativa;
  $("op-parar").hidden = !ativa;
  $("op-fechar").hidden = ativa;
  $("op-retomar").hidden = ativa || !restantes || Boolean(estado.importado);
  $("op-retomar").disabled = travado();
  $("op-retomar").textContent = `Retomar ${numero(restantes)}`;
}

function retomar() {
  const { acao, conta, itens } = estado.op;
  const conhecidas = new Map([...estado.pendentes, ...estado.pessoas.values()].map((p) => [p.username, p]));
  // Quem foi protegido depois do início do lote sai da fila.
  const alvos = itens
    .filter((i) => i.estado === "pendente" || i.estado === "rodando")
    .filter((i) => acao === "follow" || acao === "cancelRequest" || !protegido(i))
    .map(({ id, username }) => {
      const { nome, foto: url, privada, verificada } = conhecidas.get(username) ?? {};
      return { id, username, nome, foto: url, privada, verificada };
    });
  return enviar({ tipo: "agir", acao, alvos, conta });
}

function desenharConexao() {
  const textos = {
    conectada: "Instagram conectado",
    "sem-login": "Entre no Instagram",
    "sem-aba": "Abrir o Instagram",
    procurando: "Procurando o Instagram…",
  };
  $("conexao").dataset.estado = estado.conexao.estado;
  $("conexao-texto").textContent = textos[estado.conexao.estado];
}

function desenharRegistro() {
  $("r-texto").textContent =
    estado.log.map((l) => `${dataHora.format(l.em)}  ${l.texto}`).join("\n") || "Sem eventos ainda.";
}

function avisar(texto, rotulo, acao) {
  $("aviso-texto").textContent = texto;
  $("aviso-acao").hidden = !rotulo;
  $("aviso-acao").textContent = rotulo ?? "";
  $("aviso-acao").onclick = acao ?? null;
  $("aviso").hidden = false;
}

function fecharAviso() {
  $("aviso").hidden = true;
}

/* ---------------------------------------------------------- eventos */

function abrirTela(id) {
  estado.tela = id;
  estado.selecao.clear();
  estado.ancora = null;
  estado.mostrados = POR_VEZ;
  desenhar();
  window.scrollTo(0, 0);
}

function ligarEventos() {
  $("nav").addEventListener("click", (evento) => {
    const botao = evento.target.closest("[data-tela]");
    if (botao) abrirTela(botao.dataset.tela);
  });

  const filtro = (campo) => (evento) => {
    estado.filtros[campo] = evento.target.value;
    estado.mostrados = POR_VEZ;
    estado.ancora = null;
    desenharLista();
  };
  $("busca").addEventListener("input", filtro("busca"));
  $("filtro").addEventListener("change", ({ target }) => {
    if (target.value) definirFiltros(adicionarFiltro(estado.filtros.ativos, target.value));
    target.value = "";
  });
  $("ordem").addEventListener("change", filtro("ordem"));

  $("todos").addEventListener("change", (evento) => {
    estado.selecao.clear();
    if (evento.target.checked) for (const p of estado.visiveis) estado.selecao.add(chaveDe(p));
    desenharLista();
  });

  new IntersectionObserver(
    ([entrada]) => {
      if (!entrada.isIntersecting || estado.mostrados >= estado.visiveis.length) return;
      estado.mostrados += POR_VEZ;
      desenharLista();
    },
    { rootMargin: "600px" }
  ).observe($("sentinela"));

  $("mapear").addEventListener("click", async () => {
    const restam = restantesNaFila();
    if (
      restam &&
      !(await confirmar({
        titulo: "Descartar a fila interrompida?",
        texto: `${restam === 1 ? "Ainda resta" : "Ainda restam"} ${plural(restam, "conta", "contas")} nela. Para continuar de onde parou, cancele e clique em Retomar.`,
        rotulo: "Descartar e mapear",
        classe: "principal",
      }))
    ) {
      return;
    }
    $("mapear").disabled = true;
    estado.importado = null;
    recalcular();
    await enviar({ tipo: "mapear" });
    $("mapear").disabled = rodando();
  });
  $("conexao").addEventListener("click", () => ponte.abrirInstagram());
  $("aviso-fechar").addEventListener("click", fecharAviso);

  $("op-parar").addEventListener("click", () => {
    $("op-detalhe").textContent = "Parando…";
    void ponte.cancelar();
  });
  $("op-retomar").addEventListener("click", retomar);
  $("op-fechar").addEventListener("click", () => {
    localStorage.opFechada = estado.op.id;
    desenharOperacao();
  });
  $("op-registro").addEventListener("click", () => {
    desenharRegistro();
    $("registro").showModal();
  });
  $("r-copiar").addEventListener("click", async () => {
    await navigator.clipboard.writeText($("r-texto").textContent);
    $("r-copiar").textContent = "Copiado";
    setTimeout(() => ($("r-copiar").textContent = "Copiar"), 1500);
  });

  $("exportar").addEventListener("click", () => {
    const texto =
      estado.tela === "feitas"
        ? gerarCsvFeitas(
            estado.visiveis.map((p) => ({ ...p, titulo: tituloFeita(p), data: dataHora.format(p.em) }))
          )
        : gerarCsv(estado.visiveis);
    baixar(texto, "text/csv", `${estado.tela}-${hoje()}.csv`);
  });
  ligarArquivos();

  ligarAjustes();
  ligarLimpeza();
}

const hoje = () => new Date().toISOString().slice(0, 10);

function baixar(texto, tipo, nome) {
  const url = URL.createObjectURL(new Blob([texto], { type: tipo }));
  const link = criar("a");
  link.href = url;
  link.download = nome;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Backup dos protegidos e importação das solicitações pendentes. */
function ligarArquivos() {
  $("p-exportar").addEventListener("click", () =>
    baixar(gerarBackup(estado.protegidos), "application/json", `protegidos-${hoje()}.json`)
  );
  aoEscolher("p-importar", "p-arquivo", async (texto) => {
    const novos = lerBackup(texto);
    const total = Object.keys(novos).filter((chave) => !estado.protegidos[chave]).length;
    await ponte.gravar({ protegidos: { ...novos, ...estado.protegidos } });
    avisar(total ? `${plural(total, "conta protegida", "contas protegidas")} a mais.` : "Todas as contas do backup já estavam protegidas.");
  });
  aoEscolher("s-importar", "s-arquivo", async (texto) => {
    const lidas = lerPendentes(texto);
    const conhecidas = new Set(estado.pendentes.map((p) => p.username.toLowerCase()));
    const novas = lidas.filter((p) => !conhecidas.has(p.username));
    await ponte.gravar({
      [`pendentes:${estado.snapshot.conta}`]: [...estado.pendentes, ...novas],
    });
    avisar(`${plural(novas.length, "solicitação importada", "solicitações importadas")}. Quem você já segue não aparece na lista.`);
  });
}

function aoEscolher(botao, campo, tratar) {
  $(botao).addEventListener("click", () => $(campo).click());
  $(campo).addEventListener("change", async (evento) => {
    const [arquivo] = evento.target.files;
    if (!arquivo) return;
    const texto = await arquivo.text();
    evento.target.value = "";
    try {
      await tratar(texto);
    } catch (error) {
      avisar(error.message);
    }
  });
}

/** A ordem escolhida vale em todas as listas que a oferecem; nas outras, a padrão. */
function ordemAtual() {
  const ordens = ordensDe(estado.tela, Boolean(estado.importado));
  return ordens.includes(estado.filtros.ordem) ? estado.filtros.ordem : ordens[0];
}

let ferramentasDe = null;

/**
 * Oferece os filtros e as ordens da lista aberta. Só refaz ao trocar de lista:
 * durante uma fila a tela se redesenha a cada conta, e isso fecharia o menu.
 */
function prepararFerramentas() {
  const importado = Boolean(estado.importado);
  const atual = `${estado.tela}|${importado}`;
  if (atual === ferramentasDe) return;
  ferramentasDe = atual;

  const ids = filtrosDe(estado.tela, importado);
  // A caixa só adiciona: ao escolher, o filtro vira etiqueta e ela volta ao início.
  const inicio = criar("option", "", "Adicionar filtro");
  inicio.value = "";
  const grupos = new Map();
  for (const id of ids) {
    const { rotulo, grupo } = FILTROS[id];
    if (!grupos.has(grupo)) {
      const el = criar("optgroup");
      el.label = grupo;
      grupos.set(grupo, el);
    }
    const opcao = criar("option", "", rotulo);
    opcao.value = id;
    grupos.get(grupo).append(opcao);
  }
  $("filtro").replaceChildren(inicio, ...grupos.values());
  $("filtro").hidden = !ids.length;
  estado.filtros.ativos = estado.filtros.ativos.filter((id) => ids.includes(id));
  desenharEtiquetas();

  $("ordem").replaceChildren(
    ...ordensDe(estado.tela, importado).map((id) => {
      const opcao = criar("option", "", ORDENS[id]);
      opcao.value = id;
      return opcao;
    })
  );
  $("ordem").value = ordemAtual();
}

function definirFiltros(ativos) {
  estado.filtros.ativos = ativos;
  estado.mostrados = POR_VEZ;
  estado.ancora = null;
  desenharEtiquetas();
  desenharLista();
}

const ICONE_REMOVER =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.75"/><path d="m5.75 5.75 4.5 4.5m0-4.5-4.5 4.5"/></svg>';

function desenharEtiquetas() {
  const { ativos } = estado.filtros;
  for (const opcao of $("filtro").querySelectorAll("optgroup option")) {
    opcao.disabled = ativos.includes(opcao.value);
  }
  $("etiquetas").hidden = !ativos.length;

  const limpar = criar("button", "limpar-filtros", "Limpar filtros");
  limpar.type = "button";
  limpar.addEventListener("click", () => {
    definirFiltros([]);
    $("filtro").focus();
  });
  const etiquetas = ativos.map((id) => {
    const etiqueta = criar("button", "etiqueta", FILTROS[id].rotulo);
    etiqueta.type = "button";
    etiqueta.setAttribute("aria-label", `Remover filtro ${FILTROS[id].rotulo}`);
    etiqueta.insertAdjacentHTML("beforeend", ICONE_REMOVER);
    etiqueta.addEventListener("click", () => {
      definirFiltros(ativos.filter((outro) => outro !== id));
      $("filtro").focus();
    });
    return etiqueta;
  });
  $("etiquetas").replaceChildren(limpar, ...etiquetas);
}

const camposRitmo = () => [...document.querySelectorAll("[data-ritmo]")];

function preencherRitmo(ritmo) {
  for (const campo of camposRitmo()) campo.value = ritmo[campo.dataset.ritmo];
  desenharRitmo();
}

const lerRitmo = () => Object.fromEntries(camposRitmo().map((c) => [c.dataset.ritmo, c.value]));

/** Mostra o efeito do que está nos campos, antes de salvar. */
function desenharRitmo() {
  const modo = $("ajustes").querySelector('[name="modo"]:checked').value;
  const livre = limparRitmo(lerRitmo());
  for (const botao of $("sugestoes").children) {
    const valores = SUGESTOES[botao.textContent];
    botao.setAttribute("aria-pressed", Object.keys(valores).every((campo) => valores[campo] === livre[campo]));
  }
  const ritmo = ritmoDe({ modo, livre });
  $("quanto-tempos").replaceChildren(
    ...[20, 100, 500].map((total) => {
      const caixa = criar("span");
      const duracao = textoDuracao(previsao(total, ritmo)).replace("cerca de ", "");
      caixa.append(criar("small", "", `${total} contas`), criar("b", "", duracao));
      return caixa;
    })
  );
  $("quanto-texto").textContent = explicarRitmo(ritmo);
}

function ligarAjustes() {
  $("a-cancelar").addEventListener("click", () => $("ajustes").close("nao"));
  $("sugestoes").append(
    ...Object.entries(SUGESTOES).map(([nome, ritmo]) => {
      const botao = criar("button", "botao pequeno", nome);
      botao.type = "button";
      botao.addEventListener("click", () => preencherRitmo(ritmo));
      return botao;
    })
  );
  $("ajustes").querySelector(".modos").addEventListener("input", desenharRitmo);
  $("trava-ajustes").addEventListener("click", () => $("abrir-ajustes").click());
  const dialogo = $("ajustes");
  $("abrir-ajustes").addEventListener("click", () => {
    const { modo, livre, tema, docIds } = estado.ajustes;
    void mostrarReceitas();
    dialogo.querySelector(`[name="modo"][value="${modo}"]`).checked = true;
    preencherRitmo(livre);
    $("a-tema").value = tema;
    $("a-doc-unfollow").value = docIds.unfollow ?? "";
    $("a-doc-follow").value = docIds.follow ?? "";
    dialogo.returnValue = "nao";
    dialogo.showModal();
    dialogo.querySelector('[name="modo"]:checked').focus();
  });
  dialogo.addEventListener("close", () => {
    if (dialogo.returnValue !== "salvar") return;
    void ponte.gravar({
      ajustes: {
        modo: dialogo.querySelector('[name="modo"]:checked').value,
        livre: limparRitmo(lerRitmo()),
        tema: $("a-tema").value,
        docIds: {
          unfollow: $("a-doc-unfollow").value.trim(),
          follow: $("a-doc-follow").value.trim(),
        },
      },
    });
  });

  $("a-importar").addEventListener("click", () => $("a-arquivos").click());
  $("a-arquivos").addEventListener("change", async (evento) => {
    const arquivos = await Promise.all(
      [...evento.target.files].map(async (f) => ({ nome: f.name, texto: await f.text() }))
    );
    evento.target.value = "";
    dialogo.close("nao");
    try {
      estado.importado = lerExport(arquivos);
      avisar("Você está vendo o export oficial, só para consulta.", "Voltar para a sessão", () => {
        estado.importado = null;
        fecharAviso();
        recalcular();
      });
      recalcular();
      abrirTela("naoMeSeguem");
    } catch (error) {
      avisar(error.message);
    }
  });
}

async function mostrarReceitas() {
  const { receitas = {} } = await ponte.ler("receitas");
  $("a-receitas").textContent = Object.entries(ACOES)
    .filter(([acao]) => acao !== "cancelRequest") // usa o mesmo pedido de deixar de seguir
    .map(([acao, { rotulo }]) => {
      const receita = receitas[acao];
      return `${rotulo.toLowerCase()} (${receita ? dataCurta.format(receita.em) : "ainda não"})`;
    })
    .join(", ");
}

function ligarLimpeza() {
  const dialogo = $("limpar");
  const caixas = [...dialogo.querySelectorAll("input")];
  const marcadas = () => caixas.filter((c) => c.checked).map((c) => c.value);
  const atualizar = () => {
    $("l-so").disabled = !marcadas().length;
    $("l-mapear").disabled = !marcadas().length;
  };
  dialogo.addEventListener("change", atualizar);

  $("abrir-limpar").addEventListener("click", () => {
    if (rodando()) return avisar("Pare a operação em andamento antes de limpar os dados.");
    for (const caixa of caixas) caixa.checked = ["listas", "registro"].includes(caixa.value);
    atualizar();
    dialogo.returnValue = "nao";
    dialogo.showModal();
  });

  dialogo.addEventListener("close", async () => {
    const escolha = dialogo.returnValue;
    if (escolha !== "limpar" && escolha !== "mapear") return;
    if (rodando()) return avisar("Pare a operação em andamento antes de limpar os dados.");
    // Sem login o mapeamento falharia, e as listas já teriam sido apagadas.
    if (escolha === "mapear" && (await ponte.conexao()).estado === "sem-login") {
      return avisar("Entre na sua conta do Instagram antes. Nada foi apagado.", "Abrir Instagram", () =>
        ponte.abrirInstagram()
      );
    }
    await ponte.limpar(marcadas());
    limparTela();
    if (escolha === "mapear") await enviar({ tipo: "mapear" });
    else avisar("Dados apagados.");
  });

  $("r-limpar").addEventListener("click", () => ponte.limparRegistro());
}

/** Volta a tela ao estado inicial: seleção, busca, filtros e fotos em memória. */
function limparTela() {
  estado.importado = null;
  estado.selecao.clear();
  Object.assign(estado.filtros, { busca: "", ativos: [], ordem: null });
  $("busca").value = "";
  desenharEtiquetas();
  ferramentasDe = null;
  for (const pedido of fotos.values()) pedido.then(URL.revokeObjectURL, () => {});
  fotos.clear();
  fecharAviso();
  recalcular();
  window.scrollTo(0, 0);
}

function aplicarTema() {
  localStorage.tema = estado.ajustes.tema;
  document.documentElement.dataset.tema = estado.ajustes.tema;
}

await iniciar();
