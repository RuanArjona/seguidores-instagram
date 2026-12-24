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

/** Filtros do mesmo grupo se excluem; de grupos diferentes, se somam. */
export const FILTROS = {
  publicas: { rotulo: "Pública", grupo: "Privacidade", testar: (p) => p.privada === false },
  privadas: { rotulo: "Privada", grupo: "Privacidade", testar: (p) => p.privada === true },
  verificadas: { rotulo: "Verificada", grupo: "Verificação", testar: (p) => p.verificada === true },
  naoVerificadas: {
    rotulo: "Não verificada",
    grupo: "Verificação",
    testar: (p) => p.verificada === false,
  },
};

export function adicionarFiltro(ativos, novo) {
  return [...ativos.filter((id) => FILTROS[id].grupo !== FILTROS[novo].grupo), novo];
}

export function filtrar(lista, { busca = "", ativos = [], ordem = "usuario" }) {
  const termo = normalizar(busca.trim().replace(/^@/, ""));
  const saida = lista.filter((p) => {
    if (termo && !normalizar(p.username).includes(termo) && !normalizar(p.nome).includes(termo)) {
      return false;
    }
    return ativos.every((id) => FILTROS[id].testar(p));
  });
  if (ordem === "usuario") saida.sort((a, b) => a.username.localeCompare(b.username));
  if (ordem === "nome") {
    saida.sort((a, b) => (a.nome || a.username).localeCompare(b.nome || b.username, "pt-BR"));
  }
  return saida;
}

const normalizar = (texto) =>
  String(texto ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Só entra no lote quem a ação realmente afeta. Protegidos nunca são removidos. */
export function elegiveis(lista, acao, protegidos) {
  return lista.filter((p) => {
    if (acao === "follow") return !p.sigo;
    if (protegidos[chaveDe(p)]) return false;
    return acao === "unfollow" ? p.sigo : p.meSegue;
  });
}

export function duracao(total, ritmo) {
  const pausas = Math.max(0, total - 1);
  const descansos = Math.floor(pausas / ritmo.restEvery);
  const ms =
    (pausas - descansos) * ((ritmo.minDelay + ritmo.maxDelay) / 2) +
    descansos * ritmo.restFor +
    total * 2000;
  const minutos = Math.round(ms / 60000);
  if (minutos < 1) return "menos de 1 minuto";
  if (minutos === 1) return "cerca de 1 minuto";
  if (minutos < 60) return `cerca de ${minutos} minutos`;
  return `cerca de ${(minutos / 60).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} h`;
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

export function gerarCsv(lista) {
  const campo = (valor) => {
    let texto = String(valor ?? "");
    if (/^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`; // o Excel executaria como fórmula
    return `"${texto.replace(/"/g, '""')}"`;
  };
  const sim = (valor) => (valor ? "sim" : "não");
  const linhas = [["usuario", "nome", "sigo", "me_segue", "link"]];
  for (const p of lista) {
    linhas.push([
      p.username,
      p.nome,
      sim(p.sigo),
      sim(p.meSegue),
      `https://www.instagram.com/${p.username}/`,
    ]);
  }
  return `\uFEFF${linhas.map((linha) => linha.map(campo).join(";")).join("\r\n")}`;
}
