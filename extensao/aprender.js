/**
 * Reconhece, nas requisições que o próprio site faz, como seguir, deixar de
 * seguir e remover seguidor. Guarda só o formato: nunca tokens nem cookies.
 */

const SEGREDO = /dtsg|jazoest|lsd|csrf|token|^__|^av$/i;

function acaoPeloNome(nome) {
  if (!/mutation/i.test(nome)) return null;
  if (/unfollow/i.test(nome)) return "unfollow";
  if (/remove\w*follower|follower\w*remove/i.test(nome)) return "removeFollower";
  if (/follow(?!er|ing)/i.test(nome)) return "follow";
  return null;
}

/** Troca o ID da pessoa por um marcador. `null` se não houver exatamente um candidato. */
function marcarAlvo(variaveis, minhaConta) {
  const candidatos = [];
  const visitar = (valor, chave, pai) => {
    if (valor && typeof valor === "object") {
      for (const [k, v] of Object.entries(valor)) visitar(v, k, valor);
    } else if (/(^|_)(id|pk)$/i.test(chave) && /^\d{3,}$/.test(String(valor)) && String(valor) !== minhaConta) {
      candidatos.push([pai, chave]);
    }
  };
  const copia = structuredClone(variaveis);
  visitar(copia, "", null);
  const alvo = candidatos.length > 1 ? candidatos.filter(([, k]) => /target|user/i.test(k)) : candidatos;
  if (alvo.length !== 1) return null;
  const [[pai, chave]] = alvo;
  pai[chave] = "{ID}";
  return copia;
}

/** campos: corpo do POST como objeto simples. Devolve { acao, receita }, { desconhecida } ou null. */
export function reconhecer(url, campos, minhaConta) {
  const { pathname } = new URL(url);

  if (/graphql/.test(pathname)) {
    const nome = campos.fb_api_req_friendly_name ?? "";
    const acao = acaoPeloNome(nome);
    if (!acao) {
      return /mutation/i.test(nome) && /follow|friend/i.test(nome) ? { desconhecida: nome } : null;
    }
    let variaveis;
    try {
      variaveis = marcarAlvo(JSON.parse(campos.variables), minhaConta);
    } catch {
      variaveis = null;
    }
    if (!variaveis || !/^\d+$/.test(campos.doc_id ?? "")) return { desconhecida: nome };
    return { acao, receita: { tipo: "graphql", path: pathname, nome, docId: campos.doc_id, variaveis } };
  }

  const rota =
    pathname.match(/\/friendships\/(remove_follower|create|destroy)\/(\d+)\/?$/) ??
    pathname.match(/\/friendships\/(\d+)\/(remove_follower|follow|unfollow)\/?$/);
  if (!rota) return null;
  const [verbo, id] = /^\d+$/.test(rota[1]) ? [rota[2], rota[1]] : [rota[1], rota[2]];
  const acao = { remove_follower: "removeFollower", create: "follow", destroy: "unfollow" }[verbo] ?? verbo;
  const corpo = {};
  for (const [chave, valor] of Object.entries(campos)) {
    if (!SEGREDO.test(chave)) corpo[chave] = valor === id ? "{ID}" : valor;
  }
  return {
    acao,
    receita: {
      tipo: "rest",
      path: pathname.replace(id, "{ID}"),
      corpo,
      dtsg: "fb_dtsg" in campos,
      jazoest: "jazoest" in campos,
    },
  };
}

/** Corpo como o chrome.webRequest entrega: já separado ou em bytes. */
export function lerCorpo(requestBody) {
  if (requestBody?.formData) {
    return Object.fromEntries(Object.entries(requestBody.formData).map(([k, v]) => [k, String(v[0])]));
  }
  const bytes = requestBody?.raw?.[0]?.bytes;
  return bytes ? Object.fromEntries(new URLSearchParams(new TextDecoder().decode(bytes))) : {};
}
