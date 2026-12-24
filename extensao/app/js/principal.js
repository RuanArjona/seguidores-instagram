import * as ponte from "./ponte.js";
import {
  FILTROS,
  adicionarFiltro,
  chaveDe,
  duracao,
  elegiveis,
  filtrar,
  gerarCsv,
  lerExport,
  mudancas,
  relacionar,
} from "./modelo.js";

const $ = (id) => document.getElementById(id);
const numero = (n) => n.toLocaleString("pt-BR");
const dataHora = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const dataCurta = new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium" });

// Lento de propósito, para não disparar bloqueio.
const RITMO = { minDelay: 4000, maxDelay: 11000, restEvery: 15, restFor: 90000 };
const POR_VEZ = 60;

const ACOES = {
  unfollow: { rotulo: "Deixar de seguir", feito: "Deixou de seguir", classe: "perigo" },
  removeFollower: { rotulo: "Remover seguidor", feito: "Removeu o seguidor", classe: "perigo" },
  follow: { rotulo: "Seguir", feito: "Seguiu", classe: "principal" },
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
    acoes: ["follow", "removeFollower"],
  },
  seguindo: {
    grupo: "Relações",
    titulo: "Quem eu sigo",
    descricao: "Todas as contas que você segue.",
    acoes: ["unfollow"],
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
    acoes: ["follow", "removeFollower"],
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
  protegidos: {},
  ajustes: { limite: 40, tema: "auto", docIds: {} },
  op: null,
  log: [],
  conexao: { estado: "procurando" },
  pessoas: new Map(),
  listas: {},
  selecao: new Set(),
  visiveis: [],
  mostrados: POR_VEZ,
  ancora: null,
  filtros: { busca: "", ativos: [], ordem: "original" },
};

/* ------------------------------------------------------------ carga */



async function iniciar() {
  montarNav();
  ligarEventos();
  const dados = await ponte.ler(["snapshot", "protegidos", "ajustes", "op", "log"]);
  estado.snapshot = dados.snapshot ?? null;
  estado.protegidos = dados.protegidos ?? {};
  estado.ajustes = { ...estado.ajustes, ...dados.ajustes };
  estado.op = dados.op ?? null;
  estado.log = dados.log ?? [];
  await carregarConta();
  aplicarTema();
  ponte.aoMudar(receber);
  recalcular();
  await verificarConexao();
  setInterval(verificarConexao, 5000);
  setInterval(desenharOperacao, 1000);
}

/** Histórico e ações são guardados por conta. */
async function carregarConta() {
  const conta = estado.snapshot?.conta;
  const chaves = [`historico:${conta}`, `acoes:${conta}`];
  const dados = conta ? await ponte.ler(chaves) : {};
  estado.historico = dados[chaves[0]] ?? [];
  estado.feitas = dados[chaves[1]] ?? [];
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
    estado.ajustes = { ...estado.ajustes, ...mudou.ajustes.newValue };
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
    perdidos: mudancas(historico, "perdidos", pessoas),
    novos: mudancas(historico, "ganhos", pessoas),
    protegidos: Object.entries(estado.protegidos).map(
      ([chave, p]) => porChave.get(chave) ?? { ...p, sigo: false, meSegue: false }
    ),
    feitas: [...estado.feitas].reverse(),
  };
  desenhar();
}

const protegido = (p) => Boolean(estado.protegidos[chaveDe(p)]);
const rodando = () => estado.op?.estado === "rodando";
const podeAgir = () => Boolean(estado.snapshot) && !estado.importado && !rodando();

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
    botao.append(criar("span", "", tela.titulo), criar("span", "conta"));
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
      ? `${numero(acoesDoDia())} confirmada(s) nas últimas 24 horas.`
      : [tela.descricao, alertaIncompleto()].filter(Boolean).join(" ");
  $("atualizado").textContent = estado.importado
    ? "Vendo o export oficial"
    : estado.snapshot
      ? `Atualizado em ${dataHora.format(estado.snapshot.em)}`
      : "";

  desenharBalanco();
  desenharLista();
  desenharOperacao();
}

/** Quem falta em uma lista aparece na aba oposta como se não houvesse relação. */
function alertaIncompleto() {
  if (estado.importado) return "";
  const falta = {
    naoSigo: estado.snapshot?.faltamSeguindo,
    naoMeSeguem: estado.snapshot?.faltamSeguidores,
  }[estado.tela];
  if (!falta) return "";
  return `Atenção: o Instagram deixou de entregar cerca de ${numero(falta)} conta(s), e algumas podem estar aqui por engano. Confira o perfil antes de agir.`;
}

/** Uma barra só com as três relações possíveis, na proporção real. */
function desenharBalanco() {
  const { mutuos } = estado.listas;
  const todas = [...estado.pessoas.values()];
  const partes = [
    ["naoMeSeguem", "Só eu sigo", todas.filter((p) => p.sigo && !p.meSegue).length],
    ["mutuos", "Nos seguimos", mutuos.length],
    ["naoSigo", "Só me seguem", estado.listas.naoSigo.length],
  ];
  $("balanco").hidden = !todas.length;
  $("balanco").replaceChildren(
    ...partes.map(([tela, rotulo, total]) => {
      const botao = criar("button", `parte ${tela}`);
      botao.type = "button";
      botao.style.flexGrow = total;
      botao.addEventListener("click", () => abrirTela(tela));
      botao.append(criar("strong", "", numero(total)), criar("span", "", rotulo));
      return botao;
    })
  );
}

function desenharLista() {
  const foco = document.activeElement?.dataset?.foco;
  const feitas = estado.tela === "feitas";
  const base = estado.listas[estado.tela];
  estado.visiveis = feitas ? base : filtrar(base, estado.filtros);

  // A seleção só vale para o que está na lista atual.
  const presentes = new Set(feitas ? [] : base.map(chaveDe));
  for (const chave of estado.selecao) if (!presentes.has(chave)) estado.selecao.delete(chave);

  $("ferramentas").hidden = feitas || !base.length;
  const parte = estado.visiveis.slice(0, estado.mostrados);
  if (parte.length) $("lista").replaceChildren(...parte.map(feitas ? linhaFeita : linhaPessoa));
  else $("lista").replaceChildren(vazio(base.length));
  desenharSelecao();
  if (foco) document.querySelector(`[data-foco="${CSS.escape(foco)}"]`)?.focus();
}

function vazio(totalSemFiltro) {
  const caixa = criar("div", "vazio");
  if (totalSemFiltro) {
    caixa.append(criar("p", "", "Nenhuma conta corresponde à busca ou ao filtro."));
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
  detalhes.append(criar("span", "", textoRelacao(p)));
  if (p.em) detalhes.append(criar("span", "suave", `notado em ${dataCurta.format(p.em)}`));
  if (p.desde) detalhes.append(criar("span", "suave", `desde ${dataCurta.format(p.desde)}`));
  linha.append(detalhes);

  const acoes = criar("div", "linha-acoes");
  if (!estado.importado) {
    const guardado = protegido(p);
    const proteger = criar("button", "botao fantasma pequeno", guardado ? "Desproteger" : "Proteger");
    proteger.type = "button";
    proteger.dataset.foco = `pro-${chave}`;
    proteger.addEventListener("click", () => alternarProtecao(p));
    acoes.append(proteger);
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

function linhaFeita({ em, acao, pessoa, estado: resultado, nota }) {
  const linha = criar("article", "linha");
  const detalhes = criar("div", "detalhes");
  const texto = { ok: ACOES[acao].feito, falhou: "Falhou", incerto: "Não verificado" }[resultado];
  const titulo = resultado === "ok" ? texto : `${ACOES[acao].rotulo}: ${texto.toLowerCase()}`;
  detalhes.append(criar("span", `resultado ${resultado}`, titulo));
  if (nota) detalhes.append(criar("span", "suave", nota));
  linha.append(foto(pessoa), identidade(pessoa), detalhes, criar("time", "suave", dataHora.format(em)));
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
  const visivel = acoes.length > 0 && !estado.importado && estado.visiveis.length > 0;
  $("selecao").hidden = !visivel;
  if (!visivel) return;

  const lista = selecionadas();
  $("todos").checked = lista.length === estado.visiveis.length;
  $("todos").indeterminate = lista.length > 0 && lista.length < estado.visiveis.length;
  $("selecao-texto").textContent = lista.length
    ? `${numero(lista.length)} de ${numero(estado.visiveis.length)} selecionadas`
    : `Selecionar todas (${numero(estado.visiveis.length)})`;

  $("selecao-acoes").replaceChildren(
    ...acoes.map((acao) => {
      const total = elegiveis(lista, acao, estado.protegidos).length;
      const { rotulo, classe } = ACOES[acao];
      const botao = criar("button", `botao ${classe}`, total ? `${rotulo} (${numero(total)})` : rotulo);
      botao.type = "button";
      botao.disabled = !total || !podeAgir();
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

async function pedirAcao(acao, pessoas) {
  const todas = elegiveis(pessoas, acao, estado.protegidos);
  if (!todas.length || !podeAgir()) return;
  const { limite } = estado.ajustes;
  const lote = limite > 0 ? todas.slice(0, limite) : todas;
  const { rotulo, classe } = ACOES[acao];

  const quem = lote.length === 1 ? `@${lote[0].username}` : `${numero(lote.length)} contas`;
  const notas = [];
  if (lote.length > 1) {
    notas.push(
      `Leva ${duracao(lote.length, RITMO)}. Mantenha a aba do Instagram aberta; você pode parar quando quiser.`
    );
  }
  if (todas.length > lote.length) {
    notas.push(`As outras ${numero(todas.length - lote.length)} continuam selecionadas para o próximo lote.`);
  }
  if (acoesDoDia()) notas.push(`Você já fez ${numero(acoesDoDia())} ações nas últimas 24 horas.`);

  const efeito = {
    unfollow: "Para voltar a seguir uma conta privada, você vai precisar de aprovação.",
    removeFollower: "Elas deixam de te seguir e só voltam se quiserem.",
    follow: "Contas privadas recebem uma solicitação.",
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
    await ponte.comandar({ ...comando, config: RITMO, docIds: estado.ajustes.docIds });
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

let ultimaRodando = null;
function desenharOperacao() {
  const op = estado.op;
  const ativa = rodando();
  $("mapear").disabled = ativa;
  if (ultimaRodando !== ativa) {
    ultimaRodando = ativa;
    if (estado.listas[estado.tela]) desenharLista(); // liga ou desliga os botões de ação
  }

  $("operacao").hidden = !op || (!ativa && localStorage.opFechada === op.id);
  if ($("operacao").hidden) return;

  const itens = op.itens ?? [];
  const feitos = itens.filter((i) => i.estado !== "pendente" && i.estado !== "rodando").length;
  const restantes = itens.length - feitos;
  const atual = itens.find((i) => i.estado === "rodando");

  $("operacao").dataset.estado = op.estado;
  $("op-titulo").textContent =
    op.tipo === "mapear" ? "Mapeamento" : `${ACOES[op.acao].rotulo} — ${feitos} de ${itens.length}`;

  let detalhe = op.mensagem;
  if (ativa && op.tipo === "agir") {
    const espera = op.proximaEm ? Math.ceil((op.proximaEm - Date.now()) / 1000) : 0;
    if (espera > 0) detalhe = `Próxima em ${espera} s`;
    else detalhe = atual ? `@${atual.username}` : "Preparando…";
  }
  if ($("op-detalhe").textContent !== detalhe) $("op-detalhe").textContent = detalhe;

  $("op-barra").classList.toggle("indefinida", ativa && op.tipo === "mapear");
  $("op-barra").firstChild.style.width = itens.length ? `${(feitos / itens.length) * 100}%` : "";
  $("op-barra").hidden = op.tipo === "mapear" && !ativa;
  $("op-parar").hidden = !ativa;
  $("op-fechar").hidden = ativa;
  $("op-retomar").hidden = ativa || !restantes || Boolean(estado.importado);
  $("op-retomar").textContent = `Retomar ${restantes}`;
}

function retomar() {
  const { acao, conta, itens } = estado.op;
  // Quem foi protegido depois do início do lote sai da fila.
  const alvos = itens
    .filter((i) => i.estado === "pendente" || i.estado === "rodando")
    .filter((i) => acao === "follow" || !protegido(i))
    .map(({ estado: _estado, nota: _nota, ...pessoa }) => pessoa);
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
  montarFiltros();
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
    const url = URL.createObjectURL(new Blob([gerarCsv(estado.visiveis)], { type: "text/csv" }));
    const link = criar("a");
    link.href = url;
    link.download = `${estado.tela}-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });

  ligarAjustes();
  ligarLimpeza();
}

/** A caixa só adiciona: ao escolher, o filtro vira etiqueta e ela volta ao início. */
function montarFiltros() {
  const caixa = $("filtro");
  const inicio = criar("option", "", "Adicionar filtro");
  inicio.value = "";
  caixa.append(inicio);
  const grupos = new Map();
  for (const [id, { rotulo, grupo }] of Object.entries(FILTROS)) {
    if (!grupos.has(grupo)) {
      const el = criar("optgroup");
      el.label = grupo;
      grupos.set(grupo, el);
      caixa.append(el);
    }
    const opcao = criar("option", "", rotulo);
    opcao.value = id;
    grupos.get(grupo).append(opcao);
  }
  caixa.addEventListener("change", () => {
    if (caixa.value) definirFiltros(adicionarFiltro(estado.filtros.ativos, caixa.value));
    caixa.value = "";
  });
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

function ligarAjustes() {
  const dialogo = $("ajustes");
  $("abrir-ajustes").addEventListener("click", () => {
    const { limite, tema, docIds } = estado.ajustes;
    void mostrarReceitas();
    $("a-limite").value = limite;
    $("a-tema").value = tema;
    $("a-doc-unfollow").value = docIds.unfollow ?? "";
    $("a-doc-follow").value = docIds.follow ?? "";
    dialogo.returnValue = "nao";
    dialogo.showModal();
  });
  dialogo.addEventListener("close", () => {
    if (dialogo.returnValue !== "salvar") return;
    void ponte.gravar({
      ajustes: {
        limite: Math.max(0, Math.floor(Number($("a-limite").value) || 0)),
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
  Object.assign(estado.filtros, { busca: "", ativos: [], ordem: "original" });
  $("busca").value = "";
  desenharEtiquetas();
  $("ordem").value = "original";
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
