// Um Instagram de mentira, em memória, que registra cada requisição recebida.

const HTML =
  '["DTSGInitialData",[],{"token":"tok:123:abc"}] ["LSD",[],{"token":"lsdX"}] ' +
  '"fbid_v2":"17841400000000001" "__spin_r":1099999999 "rollout_hash":"abcdef"';

export function instagramFalso({ seguidores = [], seguindo = [], regras = {} } = {}) {
  const mundo = { seguidores: [...seguidores], seguindo: [...seguindo], pedidos: [], regras };
  const tirar = (lista, id) => (mundo[lista] = mundo[lista].filter((u) => u.pk !== id));

  mundo.fetch = async (alvo, init) => {
    const url = new URL(alvo, "https://www.instagram.com");
    const caminho = url.pathname;
    mundo.pedidos.push({
      metodo: init.method,
      url: url.href,
      headers: { ...init.headers },
      credentials: init.credentials,
      corpo: init.body?.replace(/__spin_t=\d+/, "__spin_t=T"),
    });
    const especial = await regras.antes?.(caminho, init, mundo);
    if (especial) return resposta(especial.status ?? 200, especial.corpo);

    let m;
    if ((m = caminho.match(/friendships\/show\/(\d+)/))) {
      return resposta(200, {
        following: mundo.seguindo.some((u) => u.pk === m[1]),
        followed_by: mundo.seguidores.some((u) => u.pk === m[1]),
      });
    }
    if (caminho === "/api/graphql") {
      const { target_user_id } = JSON.parse(new URLSearchParams(init.body).get("variables"));
      const nome = new URLSearchParams(init.body).get("fb_api_req_friendly_name");
      if (/RemoveFollower/.test(nome)) tirar("seguidores", target_user_id);
      else if (!regras.graphqlIgnora) tirar("seguindo", target_user_id);
      return resposta(200, { data: {} });
    }
    if ((m = caminho.match(/remove_follower\/(\d+)/))) tirar("seguidores", m[1]);
    else if ((m = caminho.match(/web\/friendships\/(\d+)\/unfollow/))) tirar("seguindo", m[1]);
    else if ((m = caminho.match(/web\/friendships\/(\d+)\/follow/))) {
      mundo.seguindo.push({ pk: m[1], username: `u${m[1]}` });
    } else if ((m = caminho.match(/friendships\/\d+\/(followers|following)/))) {
      const busca = url.searchParams.get("query") ?? "";
      const lista = (m[1] === "followers" ? mundo.seguidores : mundo.seguindo).filter((u) =>
        u.username.includes(busca)
      );
      const de = Number(url.searchParams.get("max_id") || 0);
      const fim = de + 50;
      return resposta(200, {
        users: lista.slice(de, fim),
        next_max_id: fim < lista.length ? String(fim) : null,
      });
    }
    return resposta(200, { status: "ok" }); // destroy/create: ok sem efeito, como no site
  };
  return mundo;
}

function resposta(status, corpo) {
  return { ok: status < 400, status, json: async () => corpo, text: async () => String(corpo) };
}

export function ambiente(mundo, extras) {
  const janela = {
    location: new URL("https://www.instagram.com/"),
    addEventListener() {},
    postMessage() {},
  };
  janela.top = janela.self = janela;
  // O tempo passa instantaneamente, mas o relógio do motor avança o que ele esperou.
  let avanco = 0;
  class Relogio extends Date {
    constructor(...args) {
      super(...(args.length ? args : [Date.now() + avanco]));
    }
    static now() {
      return Date.now() + avanco;
    }
  }
  return {
    Date: Relogio,
    window: janela,
    document: {
      cookie: "ds_user_id=1; csrftoken=csrf",
      documentElement: { innerHTML: HTML },
    },
    sessionStorage: { getItem: () => null },
    fetch: mundo.fetch,
    setTimeout: (fn, ms = 0) =>
      setImmediate(() => {
        avanco += ms;
        fn();
      }),
    clearTimeout: clearImmediate,
    console,
    URL,
    URLSearchParams,
    ...extras,
  };
}

export const pessoa = (pk) => ({ pk: String(pk), username: `u${pk}`, full_name: `Pessoa ${pk}` });
export const faixa = (de, ate) => Array.from({ length: ate - de }, (_, i) => pessoa(de + i));
