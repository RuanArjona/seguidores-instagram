// Regras puras: comparação das listas, filtros, leitura do export e CSV.

const USUARIO = /^[a-z0-9._]+$/i;

export const chaveDe = (pessoa) => pessoa.id || pessoa.username;

/** Junta as duas listas em um mapa com a relação de cada pessoa. */
export function relacionar(seguidores, seguindo) {
  const pessoas = new Map();
  // Por @ dentro de um mesmo mapeamento: o export oficial não traz IDs.
  for (const p of seguindo) pessoas.set(p.username, { ...p, sigo: true, meSegue: false });
  for (const p of seguidores) {
    const atual = pessoas.get(p.username);
    if (atual) atual.meSegue = true;
    else pessoas.set(p.username, { ...p, sigo: false, meSegue: true });
  }
  return pessoas;
}

/** Quem saiu ou entrou, do mais recente para o mais antigo, uma vez cada. */
export function mudancas(historico, campo, pessoas) {
  const porId = new Map([...pessoas.values()].map((p) => [chaveDe(p), p]));
  const vistos = new Map();
  for (const registro of [...historico].reverse()) {
    for (const p of registro[campo]) {
      const chave = chaveDe(p);
      if (vistos.has(chave)) continue;
      const atual = porId.get(chave);
      const meSegue = Boolean(atual?.meSegue);
      // Quem saiu e voltou não é mais "deixou de seguir", e vice-versa.
      if (campo === "perdidos" ? meSegue : !meSegue) continue;
      vistos.set(chave, { ...p, ...atual, sigo: Boolean(atual?.sigo), meSegue, em: registro.em });
    }
  }
  return [...vistos.values()];
}

const DIA = 86400000;
const DATADAS = ["perdidos", "novos", "pendentes", "feitas"];
const quando = (p) => p.em ?? p.desde ?? null;
const ha = (dias) => (p, { agora }) => quando(p) != null && quando(p) > agora - dias * DIA;

/**
 * Filtros do mesmo grupo se excluem; de grupos diferentes, se somam.
 * `telas` limita o filtro às listas em que ele separa alguma coisa.
 */
export const FILTROS = {
  acaoDeixar: { rotulo: "Deixar de seguir", grupo: "Ação", telas: ["feitas"], testar: (p) => p.acao === "unfollow" },
  acaoRemover: { rotulo: "Remover seguidor", grupo: "Ação", telas: ["feitas"], testar: (p) => p.acao === "removeFollower" },
  acaoSeguir: { rotulo: "Seguir", grupo: "Ação", telas: ["feitas"], testar: (p) => p.acao === "follow" },
  acaoCancelar: { rotulo: "Cancelar solicitação", grupo: "Ação", telas: ["feitas"], testar: (p) => p.acao === "cancelRequest" },
  confirmadas: { rotulo: "Confirmada", grupo: "Resultado", telas: ["feitas"], testar: (p) => p.resultado === "ok" },
  falhas: { rotulo: "Falhou", grupo: "Resultado", telas: ["feitas"], testar: (p) => p.resultado === "falhou" },
  incertas: { rotulo: "Sem confirmação", grupo: "Resultado", telas: ["feitas"], testar: (p) => p.resultado === "incerto" },
  puladas: { rotulo: "Pulada", grupo: "Resultado", telas: ["feitas"], testar: (p) => p.resultado === "pulado" },
  dia: { rotulo: "Últimas 24 horas", grupo: "Período", telas: DATADAS, testar: ha(1) },
  semana: { rotulo: "Últimos 7 dias", grupo: "Período", telas: DATADAS, testar: ha(7) },
  mes: { rotulo: "Últimos 30 dias", grupo: "Período", telas: DATADAS, testar: ha(30) },
  antigas: {
    rotulo: "Há mais de 30 dias",
    grupo: "Período",
    telas: DATADAS,
    testar: (p, contexto) => quando(p) != null && !ha(30)(p, contexto),
  },
  soEu: {
    rotulo: "Só você segue",
    grupo: "Relação",
    telas: ["seguindo", "perdidos", "protegidos"],
    testar: (p) => p.sigo && !p.meSegue,
  },
  soEla: {
    rotulo: "Só te segue",
    grupo: "Relação",
    telas: ["seguidores", "novos", "protegidos"],
    testar: (p) => !p.sigo && p.meSegue,
  },
  mutua: {
    rotulo: "Vocês se seguem",
    grupo: "Relação",
    telas: ["seguidores", "seguindo", "novos", "protegidos"],
    testar: (p) => p.sigo && p.meSegue,
  },
  nenhuma: {
    rotulo: "Sem relação",
    grupo: "Relação",
    telas: ["perdidos", "protegidos"],
    testar: (p) => !p.sigo && !p.meSegue,
  },
  protegidas: {
    rotulo: "Protegida",
    grupo: "Proteção",
    telas: ["mutuos", "naoSigo", "seguidores", "seguindo", "perdidos", "novos"],
    testar: (p, { protegidos }) => Boolean(protegidos[chaveDe(p)]),
  },
  naoProtegidas: {
    rotulo: "Não protegida",
    grupo: "Proteção",
    telas: ["mutuos", "naoSigo", "seguidores", "seguindo", "perdidos", "novos"],
    testar: (p, { protegidos }) => !protegidos[chaveDe(p)],
  },
  publicas: { rotulo: "Pública", grupo: "Privacidade", testar: (p) => p.privada === false },
  privadas: { rotulo: "Privada", grupo: "Privacidade", testar: (p) => p.privada === true },
  verificadas: { rotulo: "Verificada", grupo: "Verificação", testar: (p) => p.verificada === true },
  naoVerificadas: {
    rotulo: "Não verificada",
    grupo: "Verificação",
    testar: (p) => p.verificada === false,
  },
  semFoto: { rotulo: "Sem foto", grupo: "Foto de perfil", testar: (p) => p.semFoto === true },
  comFoto: { rotulo: "Com foto", grupo: "Foto de perfil", testar: (p) => p.semFoto === false },
};

const RELACOES = ["naoMeSeguem", "naoSigo", "mutuos", "seguidores", "seguindo"];

/** O export oficial traz datas, mas não privacidade, selo, foto nem ID. */
export function filtrosDe(tela, importado = false) {
  return Object.keys(FILTROS).filter((id) => {
    const { grupo, telas } = FILTROS[id];
    if (!importado || !RELACOES.includes(tela)) return !telas || telas.includes(tela);
    return grupo === "Período" || (grupo === "Relação" && telas.includes(tela));
  });
}

export const ORDENS = {
  original: "Ordem do Instagram",
  inversa: "Ordem inversa",
  recentes: "Mais recentes",
  antigas: "Mais antigas",
  usuario: "@ de A a Z",
  usuarioZa: "@ de Z a A",
  nome: "Nome de A a Z",
  nomeZa: "Nome de Z a A",
};

/** As ordens de cada lista. A primeira é a padrão. */
export function ordensDe(tela, importado = false) {
  const relacao = RELACOES.includes(tela);
  const datada = DATADAS.includes(tela) || (relacao && importado);
  return [
    ...(datada ? ["recentes", "antigas"] : relacao ? ["original", "inversa"] : []),
    "usuario",
    "usuarioZa",
    "nome",
    "nomeZa",
  ];
}

// Nomes de arquivo da silhueta cinza do Instagram, a mesma para todas as contas sem foto.
const PADROES_CONHECIDOS = [
  "44884218_345707102882519",
  "464760996_1254146839119862",
  "573323465_1219825463302212",
];
const imagemDe = (p) => String(p.foto ?? "").match(/\/(\d+_\d+)_[^/?]*\.\w+(?:\?|$)/)?.[1] ?? null;

/**
 * A silhueta padrão é um arquivo comum, que o Instagram troca de tempos em
 * tempos. Uma mesma imagem em três contas ou mais só pode ser ela.
 */
export function imagensPadrao(pessoas) {
  const vezes = new Map();
  for (const p of pessoas) {
    const imagem = imagemDe(p);
    if (imagem) vezes.set(imagem, (vezes.get(imagem) ?? 0) + 1);
  }
  return new Set([...PADROES_CONHECIDOS, ...[...vezes].filter(([, n]) => n >= 3).map(([i]) => i)]);
}

/** Sem o link da foto (export oficial, por exemplo), não dá para saber. */
export const marcarFoto = (p, padroes) =>
  p.foto ? { ...p, semFoto: padroes.has(imagemDe(p)) } : p;

export function adicionarFiltro(ativos, novo) {
  return [...ativos.filter((id) => FILTROS[id].grupo !== FILTROS[novo].grupo), novo];
}

export function filtrar(lista, { busca = "", ativos = [], ordem = "usuario", protegidos = {}, agora = Date.now() }) {
  const termo = normalizar(busca.trim().replace(/^@/, ""));
  const saida = lista.filter((p) => {
    if (termo && !normalizar(p.username).includes(termo) && !normalizar(p.nome).includes(termo)) {
      return false;
    }
    return ativos.every((id) => FILTROS[id].testar(p, { protegidos, agora }));
  });
  return ordenar(saida, ordem);
}

const alfabeto = new Intl.Collator("pt-BR");
const porUsuario = (a, b) => alfabeto.compare(a.username, b.username);
const porNome = (a, b) => alfabeto.compare(a.nome || a.username, b.nome || b.username);
/** Quem não tem data fica no fim, nos dois sentidos. */
const porData = (sentido) => (a, b) => {
  const [x, y] = [quando(a), quando(b)];
  if (x == null || y == null) return (x == null) - (y == null);
  return (x - y) * sentido;
};

function ordenar(lista, ordem) {
  const comparar = {
    usuario: porUsuario,
    usuarioZa: (a, b) => porUsuario(b, a),
    nome: porNome,
    nomeZa: (a, b) => porNome(b, a),
    recentes: porData(-1),
    antigas: porData(1),
  }[ordem];
  if (ordem === "inversa") return lista.reverse();
  return comparar ? lista.sort(comparar) : lista;
}

const normalizar = (texto) =>
  String(texto ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Só entra no lote quem a ação realmente afeta. Protegidos nunca são removidos. */
export function elegiveis(lista, acao, protegidos) {
  return lista.filter((p) => {
    if (acao === "follow" || acao === "cancelRequest") return !p.sigo;
    if (protegidos[chaveDe(p)]) return false;
    return acao === "unfollow" ? p.sigo : p.meSegue;
  });
}

const HORA = 3600000;
export const TRAVA = 48 * HORA;

/** Ritmo do modo cuidadoso. É também o ponto de partida do modo livre. */
export const CUIDADOSO = { porHora: 20, porDia: 60, de: 4, ate: 11, cada: 15, pausa: 90 };

/** Pontos de partida do modo livre, do mais lento ao mais rápido. */
export const SUGESTOES = {
  Cuidadoso: CUIDADOSO,
  Leve: { porHora: 30, porDia: 100, de: 8, ate: 20, cada: 10, pausa: 120 },
  Médio: { porHora: 40, porDia: 150, de: 6, ate: 15, cada: 15, pausa: 120 },
  Rápido: { porHora: 60, porDia: 300, de: 4, ate: 11, cada: 20, pausa: 90 },
};

/** Completa os ajustes salvos, inclusive os de versões sem os dois modos. */
export function completarAjustes(salvos = {}) {
  const { porHora, porDia, modo, livre, tema = "auto", docIds = {} } = salvos;
  // Quem já tinha mudado os limites continua com eles.
  const mudou = (porHora ?? 20) !== 20 || (porDia ?? 60) !== 60;
  return {
    modo: modo ?? (mudou ? "livre" : "cuidadoso"),
    livre: limparRitmo({ ...CUIDADOSO, ...(mudou && { porHora, porDia }), ...livre }),
    tema,
    docIds,
  };
}

/** Só números inteiros que façam sentido. Menos de 1 s entre contas não é aceito. */
export function limparRitmo(ritmo) {
  const inteiro = (campo, minimo = 0) =>
    Math.max(minimo, Math.floor(Number(ritmo[campo] ?? CUIDADOSO[campo]) || 0));
  const [a, b] = [inteiro("de", 1), inteiro("ate", 1)];
  return {
    porHora: inteiro("porHora"),
    porDia: inteiro("porDia"),
    de: Math.min(a, b),
    ate: Math.max(a, b),
    cada: inteiro("cada"),
    pausa: inteiro("pausa"),
  };
}

/** Traduz os ajustes para o que o motor entende. */
export function ritmoDe({ modo, livre }) {
  const { porHora, porDia, de, ate, cada, pausa } = modo === "livre" ? livre : CUIDADOSO;
  return {
    porHora,
    porDia,
    minDelay: de * 1000,
    maxDelay: ate * 1000,
    restEvery: cada,
    restFor: pausa * 1000,
    travar: modo !== "livre",
  };
}

/** Quando a próxima ação cabe nos limites. A mesma regra do motor. */
export function liberadoEm(usos, { porHora, porDia }, agora) {
  let livre = agora;
  for (const [limite, janela] of [[porHora, HORA], [porDia, 24 * HORA]]) {
    const recentes = usos.filter((em) => em > agora - janela);
    if (limite && recentes.length >= limite) {
      livre = Math.max(livre, recentes[recentes.length - limite] + janela);
    }
  }
  return livre;
}

/** Simula a fila e devolve quanto ela leva, em ms. */
export function previsao(total, ritmo, usos = [], agora = Date.now()) {
  // Só as últimas ações, até o maior limite, influenciam a próxima.
  const maior = Math.max(ritmo.porHora, ritmo.porDia);
  const feitos = maior ? usos.slice(-maior) : [];
  let t = agora;
  for (let i = 1; i <= total; i += 1) {
    t = liberadoEm(feitos, ritmo, t) + 2000;
    if (feitos.push(t) > maior) feitos.shift();
    const descansa = ritmo.restEvery && i % ritmo.restEvery === 0;
    if (i < total) t += descansa ? ritmo.restFor : (ritmo.minDelay + ritmo.maxDelay) / 2;
  }
  return t - agora;
}

/** Conta em uma frase o que acontece na prática com um ritmo. */
export function explicarRitmo(ritmo) {
  const { porHora, porDia } = ritmo;
  const semLimites = { ...ritmo, porHora: 0, porDia: 0 };
  const media = Math.round((100 * HORA) / previsao(100, semLimites, [], 0));
  const peloDia = porDia && (!porHora || porDia <= porHora);
  const limite = peloDia ? porDia : porHora;
  if (!limite) return `Sem limites, saem cerca de ${media} por hora, sem parar.`;

  const ms = previsao(limite, semLimites, [], 0);
  if (ms >= (peloDia ? 24 : 1) * HORA) {
    return `As esperas já seguram o ritmo em cerca de ${media} por hora, abaixo do seu limite.`;
  }
  const inicio = limite === 1 ? "A primeira sai" : `As primeiras ${limite} saem`;
  return `${inicio} em ${textoDuracao(ms)}. Depois, a fila espera abrir vaga no limite ${peloDia ? "do dia" : "da hora"} e continua sozinha.`;
}

export function textoDuracao(ms) {
  const minutos = Math.round(ms / 60000);
  if (minutos < 1) return "menos de 1 minuto";
  if (minutos === 1) return "cerca de 1 minuto";
  if (minutos < 60) return `cerca de ${minutos} minutos`;
  const horas = Math.round(minutos / 60);
  if (horas < 36) return `cerca de ${horas} ${horas === 1 ? "hora" : "horas"}`;
  return `cerca de ${Math.round(horas / 24)} dias`;
}

/* ---------------------------------------------------------- backup */

const TIPO_BACKUP = "seguidores-protegidos";

export function gerarBackup(protegidos, em = Date.now()) {
  const contas = Object.values(protegidos).map(({ id, username, nome }) => ({ id, username, nome }));
  return JSON.stringify({ tipo: TIPO_BACKUP, versao: 1, em: new Date(em).toISOString(), contas }, null, 2);
}

/** Devolve as contas no formato guardado pela extensão. */
export function lerBackup(texto) {
  const invalido = new Error("Este arquivo não é um backup de contas protegidas desta extensão.");
  let dados;
  try {
    dados = JSON.parse(texto);
  } catch {
    throw invalido;
  }
  if (dados?.tipo !== TIPO_BACKUP || !Array.isArray(dados.contas)) throw invalido;
  const protegidos = {};
  for (const c of dados.contas) {
    if (typeof c?.username !== "string" || !USUARIO.test(c.username)) continue;
    const id = /^\d+$/.test(c.id ?? "") ? String(c.id) : null;
    const pessoa = { id, username: c.username, nome: typeof c.nome === "string" ? c.nome : null };
    protegidos[chaveDe(pessoa)] = pessoa;
  }
  return protegidos;
}

/* ---------------------------------------------------- export oficial */

function usuarioDoLink(link) {
  const achado = String(link ?? "").match(/instagram\.com\/(?:_u\/)?([^/?#]+)/i);
  return achado ? achado[1] : null;
}

function lerEntradas(lista) {
  const pessoas = new Map();
  for (const entrada of Array.isArray(lista) ? lista : []) {
    for (const dado of entrada?.string_list_data ?? []) {
      // Formatos: @ em `value` (antigo), ou em `title` e no link /_u/ (novo).
      const username = [dado?.value, usuarioDoLink(dado?.href), entrada.title].find(
        (texto) => texto && USUARIO.test(texto)
      );
      if (!username) continue;
      const chave = username.toLowerCase();
      pessoas.set(chave, {
        id: null,
        username: chave,
        nome: null,
        foto: null,
        desde: dado.timestamp ? dado.timestamp * 1000 : null,
      });
    }
  }
  return [...pessoas.values()];
}

/** arquivos: [{ nome, texto }]. Arquivos do pacote que não são listas são ignorados. */
export function lerExport(arquivos) {
  const saida = { seguidores: [], seguindo: [], ignorados: [] };
  let achouSeguidores = false;
  let achouSeguindo = false;
  for (const { nome, texto } of arquivos) {
    let json;
    try {
      json = JSON.parse(texto);
    } catch {
      saida.ignorados.push(nome);
      continue;
    }
    if (json?.relationships_following || /^following(_\d+)?\.json$/i.test(nome)) {
      saida.seguindo.push(...lerEntradas(json.relationships_following ?? json));
      achouSeguindo = true;
    } else if (json?.relationships_followers || /^followers(_\d+)?\.json$/i.test(nome)) {
      saida.seguidores.push(...lerEntradas(json.relationships_followers ?? json));
      achouSeguidores = true;
    } else {
      saida.ignorados.push(nome);
    }
  }
  // Com uma lista só, todo mundo pareceria "não segue de volta".
  if (!achouSeguidores || !achouSeguindo) {
    throw new Error(
      `Faltou o arquivo ${achouSeguidores ? "following.json" : achouSeguindo ? "followers_1.json" : "followers_1.json e o following.json"}. Selecione os dois juntos.`
    );
  }
  if (!saida.seguidores.length && !saida.seguindo.length) {
    throw new Error("Nenhum perfil encontrado. Confirme que o export foi baixado em formato JSON.");
  }
  return saida;
}

// O export grava acentos quebrados: "usuário" chega com dois caracteres no lugar do "á".
const ROTULO_USUARIO = /^(?:username|nome de usu.{1,2}rio|(?:nombre de )?usuario)$/i;

/** Lê pending_follow_requests.json, nos dois formatos que o Instagram já usou. */
export function lerPendentes(texto) {
  let json;
  try {
    json = JSON.parse(texto);
  } catch {
    json = null;
  }
  const antigo = json?.relationships_follow_requests_sent;
  const novo = Array.isArray(json) && json.some((e) => Array.isArray(e?.label_values));
  if (!antigo && !novo) {
    throw new Error("Arquivo não reconhecido. Selecione o pending_follow_requests.json do export oficial.");
  }
  if (antigo) return lerEntradas(antigo);

  const pessoas = new Map();
  for (const { label_values: campos, timestamp } of json) {
    if (!Array.isArray(campos)) continue;
    const username = [
      campos.find((c) => ROTULO_USUARIO.test(String(c?.label ?? "").trim()))?.value,
      ...campos.flatMap((c) => [usuarioDoLink(c?.href), usuarioDoLink(c?.value)]),
    ].find((texto) => texto && USUARIO.test(texto));
    if (!username) continue;
    const chave = username.toLowerCase();
    pessoas.set(chave, {
      id: null,
      username: chave,
      nome: null,
      foto: null,
      desde: timestamp ? timestamp * 1000 : null,
    });
  }
  return [...pessoas.values()];
}

function montarCsv(linhas) {
  const campo = (valor) => {
    let texto = String(valor ?? "");
    if (/^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`; // o Excel executaria como fórmula
    return `"${texto.replace(/"/g, '""')}"`;
  };
  return `\uFEFF${linhas.map((linha) => linha.map(campo).join(";")).join("\r\n")}`;
}

const linkDe = (p) => `https://www.instagram.com/${p.username}/`;

/** feitas: ações já com os textos de `titulo` e `data` prontos. */
export function gerarCsvFeitas(feitas) {
  return montarCsv([
    ["usuario", "nome", "acao", "observacao", "data", "link"],
    ...feitas.map((f) => [f.username, f.nome, f.titulo, f.nota, f.data, linkDe(f)]),
  ]);
}

export function gerarCsv(lista) {
  const sim = (valor) => (valor ? "sim" : "não");
  const linhas = [["usuario", "nome", "sigo", "me_segue", "link"]];
  for (const p of lista) {
    linhas.push([
      p.username,
      p.nome,
      sim(p.sigo),
      sim(p.meSegue),
      linkDe(p),
    ]);
  }
  return montarCsv(linhas);
}
