/**
 * Pedidos ao Instagram.
 *
 * Deixar de seguir e remover seguidor foram conferidos em conta real.
 * O Instagram pode ignorar um pedido diferente sem acusar erro, então confira em
 * uma conta de verdade antes de mudar qualquer detalhe.
 */
(function () {
  "use strict";

  // Identifica o site do Instagram, não uma pessoa: é igual para todo mundo.
  const IG_APP_ID = "936619743392459";

  /**
   * O site abandonou a rota REST para follow/unfollow: hoje usa /api/graphql.
   * doc_id é o identificador da query persistida e MUDA a cada release do
   * Instagram. Se parar de funcionar, capture de novo no DevTools (Network →
   * api/graphql → payload → doc_id) e troque aqui.
   */
  const GRAPHQL_MUTATIONS = {
    unfollow: {
      docId: "27789106940691111",
      friendlyName: "usePolarisUnfollowMutation",
      root: "xdt_destroy_friendship",
    },
    follow: {
      docId: "", // não capturado ainda; enquanto vazio, cai direto no REST
      friendlyName: "usePolarisFollowMutation",
      root: "xdt_create_friendship",
    },
  };

  /** Lê a relação real com a conta. É a única fonte de verdade sobre o resultado. */
  async function friendshipState(id) {
    // Esta rota só responde com o X-ASBD-ID atual.
    const body = await requestJson(`/api/v1/friendships/show/${id}/`, {
      headers: { "X-ASBD-ID": pageTokens().asbd },
    });
    return {
      following: Boolean(body?.following),
      followedBy: Boolean(body?.followed_by),
      outgoingRequest: Boolean(body?.outgoing_request),
      isPrivate: Boolean(body?.is_private),
    };
  }

  function describeState(state) {
    const partes = [
      state.following ? "você segue" : "você não segue",
      state.followedBy ? "te segue" : "não te segue",
    ];
    if (state.outgoingRequest) partes.push("solicitação pendente");
    if (state.isPrivate) partes.push("privada");
    return partes.join(" / ");
  }

  function alreadyDone(action, state) {
    if (action === "unfollow") return state.following === false && !state.outgoingRequest;
    if (action === "follow") return state.following === true || state.outgoingRequest === true;
    return state.followedBy === false;
  }

  function succeeded(action, state) {
    if (action === "unfollow") return state.following === false && !state.outgoingRequest;
    if (action === "follow") return state.following === true || state.outgoingRequest === true;
    return state.followedBy === false;
  }

  /**
   * Variantes de requisição por ação, em ordem de tentativa.
   * O caminho friendships/destroy é o que o próprio site usa — quando ele
   * responde ok sem efeito, o suspeito é o formato do corpo, não a rota.
   */
  function attemptsFor(action, id) {
    if (action === "removeFollower") {
      return [
        {
          label: "friendships/remove_follower",
          path: `/api/v1/friendships/remove_follower/${id}/`,
          body: actionBody(id, "profile"),
        },
      ];
    }

    if (action === "unfollow") {
      return [
        graphqlAttempt("unfollow", id),
        {
          label: "friendships/destroy + container_module=profile",
          path: `/api/v1/friendships/destroy/${id}/`,
          body: actionBody(id, "profile"),
        },
        {
          label: "web/friendships/unfollow",
          path: `/api/v1/web/friendships/${id}/unfollow/`,
          body: "",
        },
      ].filter(Boolean);
    }

    return [
      graphqlAttempt("follow", id),
      {
        label: "friendships/create + container_module=profile",
        path: `/api/v1/friendships/create/${id}/`,
        body: actionBody(id, "profile"),
      },
      {
        label: "web/friendships/follow",
        path: `/api/v1/web/friendships/${id}/follow/`,
        body: "",
      },
    ].filter(Boolean);
  }

  function actionBody(id, containerModule) {
    return `user_id=${id}&container_module=${containerModule}&nav_chain=&radio_type=wifi-none`;
  }

  function brief(body) {
    try {
      return JSON.stringify(body).slice(0, 180);
    } catch (_) {
      return "(sem corpo)";
    }
  }

  async function currentUserId() {
    const cookie = readCookie("ds_user_id");
    if (cookie) return cookie;

    const response = await fetch("/api/v1/accounts/current_user/?edit=true", requestInit());
    if (response.status === 401 || response.status === 403) throw new Error("SESSAO");
    if (!response.ok) return null;
    const data = await response.json();
    return data?.user?.pk ? String(data.user.pk) : null;
  }

  async function resolveUserId(username) {
    const body = await requestJson(
      `/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`
    );
    const user = body?.data?.user || body?.user || null;
    return user?.id ? String(user.id) : null;
  }

  async function requestJson(path, options = {}) {
    const response = await fetch(path, requestInit(options));

    let body = null;
    try {
      body = await response.json();
    } catch (_) {
      /* resposta sem corpo JSON */
    }

    // O bloqueio pode vir com outro título e até com código 200. Só vale para ações: o
    // Instagram responde o mesmo ao recusar uma consulta, e ainda assim aceita agir.
    if (bloqueado(body)) {
      const titulo = body?.feedback_title || "feedback_required";
      if (options.method === "POST") throw httpError("BLOQUEIO", response.status, titulo);
      throw httpError(`HTTP ${response.status} — ${titulo}`, response.status, titulo);
    }

    // O GraphQL devolve 200 mesmo quando recusa a mutação.
    if (response.ok && Array.isArray(body?.errors) && body.errors.length) {
      throw httpError(
        `GraphQL recusou: ${body.errors[0]?.message || "erro sem mensagem"}`,
        200,
        body.errors[0]?.message || null
      );
    }

    // Rota desativada: o Instagram devolve a página do site com código 200.
    if (response.ok) return body ?? { semJson: response.redirected ? "redirecionada" : true };

    const detail =
      body?.feedback_title || body?.message || body?.error_title || body?.status || null;

    // 403 aqui quase nunca é sessão inválida: é o endpoint recusando o formato
    // do POST. Marcar como fatal impedia o fallback e abortava o lote inteiro.
    if (response.status === 429) throw httpError("LIMITE", 429, detail);
    if (response.status === 401) throw httpError("SESSAO", 401, detail);

    throw httpError(
      `HTTP ${response.status}${detail ? ` — ${detail}` : ""}`,
      response.status,
      detail
    );
  }

  function bloqueado(body) {
    const erros = Array.isArray(body?.errors) ? body.errors.map((e) => e?.message) : [];
    return (
      body?.feedback_required === true ||
      [body?.message, body?.feedback_title, ...erros].some((t) => String(t ?? "").includes("feedback_required"))
    );
  }

  function httpError(message, status, detail) {
    const error = new Error(message);
    error.status = status;
    error.detail = detail || null;
    return error;
  }

  function requestInit(options = {}) {
    return {
      method: options.method || "GET",
      credentials: "include",
      body: options.body,
      headers: {
        "X-Requested-With": "XMLHttpRequest",
        "X-CSRFToken": readCookie("csrftoken") || "",
        "X-IG-App-ID": IG_APP_ID,
        "X-ASBD-ID": "129477",
        "X-IG-WWW-Claim": sessionStorage.getItem("www-claim-v2") || "0",
        "X-Instagram-AJAX": rolloutHash(),
        Accept: "*/*",
        ...(options.headers || {}),
      },
    };
  }

  function describeError(error) {
    const message = error?.message || String(error);
    if (message === "LIMITE") {
      return "o Instagram limitou as requisições. Espere pelo menos 48 horas antes de tentar de novo.";
    }
    if (message === "SESSAO") {
      return "sessão inválida. Recarregue a aba do Instagram e faça login.";
    }
    if (message === "BLOQUEIO") {
      return "o Instagram bloqueou temporariamente este tipo de ação na sua conta (feedback_required). Espere pelo menos 48 horas.";
    }
    return message;
  }

  function isFatal(error) {
    const message = error?.message;
    return message === "LIMITE" || message === "SESSAO" || message === "BLOQUEIO";
  }

  let tokenCache = null;

  /** Tokens que o app web injeta na página. Sem eles o GraphQL recusa a mutação. */
  function pageTokens() {
    if (tokenCache) return tokenCache;
    let html = "";
    try {
      html = document.documentElement.innerHTML;
    } catch (_) {
      html = "";
    }
    const pick = (regex) => (html.match(regex) || [])[1] || null;

    const fbDtsg =
      pick(/"DTSGInitialData",\[\],\{"token":"([^"]+)"/) ||
      pick(/name="fb_dtsg"\s+value="([^"]+)"/) ||
      pick(/"dtsg":\{"token":"([^"]+)"/);

    const lsd = pick(/"LSD",\[\],\{"token":"([^"]+)"/) || pick(/"lsd":"([^"]+)"/);
    const av = pick(/"fbid_v2":"?(\d{10,})"?/) || pick(/"actorID":"(\d+)"/);
    const rev = pick(/"__spin_r":(\d+)/) || pick(/"client_revision":(\d+)/) || pick(/"rev":(\d{6,})/);
    const asbd = pick(/"__asbd_id":"?(\d+)"?/) || pick(/x-asbd-id["':\s]+(\d+)/);

    // Os valores fixos são versões do site. O que é da sessão vem da página e não é salvo.
    tokenCache = {
      fbDtsg,
      lsd,
      av: av || readCookie("ds_user_id"),
      rev: rev || "1045381650",
      asbd: asbd || "359341",
    };
    return tokenCache;
  }

  /** jazoest = "2" seguido da soma dos char codes do fb_dtsg. */
  function jazoest(token) {
    let soma = 0;
    for (let i = 0; i < token.length; i += 1) soma += token.charCodeAt(i);
    return `2${soma}`;
  }

  function graphqlAttempt(action, id) {
    const mutacao = GRAPHQL_MUTATIONS[action];
    if (!mutacao?.docId) return null;

    const tokens = pageTokens();
    if (!tokens.fbDtsg) return null;

    const params = new URLSearchParams({
      av: tokens.av || "",
      __d: "www",
      __user: "0",
      __a: "1",
      __req: "1",
      dpr: "1",
      __ccg: "EXCELLENT",
      __rev: tokens.rev,
      __comet_req: "7",
      fb_dtsg: tokens.fbDtsg,
      jazoest: jazoest(tokens.fbDtsg),
      lsd: tokens.lsd || "",
      __spin_r: tokens.rev,
      __spin_b: "trunk",
      __spin_t: String(Math.floor(Date.now() / 1000)),
      fb_api_caller_class: "RelayModern",
      fb_api_req_friendly_name: mutacao.friendlyName,
      server_timestamps: "true",
      variables: JSON.stringify({
        target_user_id: String(id),
        container_module: "profile",
        nav_chain: "",
      }),
      doc_id: mutacao.docId,
    });

    return {
      label: `graphql ${mutacao.friendlyName}`,
      path: "/api/graphql",
      body: params.toString(),
      headers: {
        "X-FB-Friendly-Name": mutacao.friendlyName,
        "X-FB-LSD": tokens.lsd || "",
        "X-ASBD-ID": tokens.asbd,
      },
    };
  }

  let rolloutCache = null;

  /** O site envia o hash do rollout aqui; "1" é um valor inventado. */
  function rolloutHash() {
    if (rolloutCache) return rolloutCache;
    try {
      const direto = window._sharedData?.rollout_hash;
      if (direto) return (rolloutCache = String(direto));
      const achado = document.documentElement.innerHTML.match(/"rollout_hash":"([^"]+)"/);
      if (achado) return (rolloutCache = achado[1]);
    } catch (_) {
      /* segue com o padrão */
    }
    return (rolloutCache = "1");
  }

  function readCookie(name) {
    const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : null;
  }

  globalThis.IGRequests = {
    GRAPHQL_MUTATIONS,
    friendshipState,
    describeState,
    alreadyDone,
    succeeded,
    attemptsFor,
    brief,
    currentUserId,
    resolveUserId,
    requestJson,
    describeError,
    isFatal,
    readCookie,
    graphqlAttempt,
    pageTokens,
    jazoest,
  };
})();
