/**
 * Motor: roda na aba do Instagram, coleta as listas e executa os lotes.
 *
 * Recebe comandos do painel por mensagem e publica tudo em chrome.storage:
 *   op                 operação atual ou última (mapeamento ou lote)
 *   log                registro técnico
 *   snapshot           último mapeamento completo
 *   historico:<conta>  diferenças entre mapeamentos
 *   acoes:<conta>      ações executadas
 */
(function () {
  "use strict";

  if (window.top !== window.self) return;
  if (globalThis.__motorSeguidores?.vivo()) return;
  globalThis.__motorSeguidores = { vivo: contextoVivo };

  const IG = globalThis.IGRequests;

  const POR_PAGINA = { followers: 100, following: 200 }; // seguidores vêm de 25 em 25 de todo jeito
  const MAX_PAGES = 2000;
  const MAX_LEITURAS = 5;
  const TOLERANCIA = 0.003;
  const MAX_LOG = 500;
  const MAX_ACOES = 2000;
  const MAX_HISTORICO = 200;

  const ROTULOS = {
    unfollow: "deixar de seguir",
    removeFollower: "remover seguidor",
    follow: "seguir",
  };

  // Lento de propósito, para não disparar bloqueio.
  const CONFIG_PADRAO = {
    verifyDelay: 900,
    minDelay: 4000,
    maxDelay: 11000,
    restEvery: 15,
    restFor: 90000,
  };

  let op = null; // operação em andamento nesta aba
  let cancelado = false;
  let acordar = null; // interrompe a pausa atual ao cancelar
  let log = [];
  let receitas = {}; // formatos aprendidos com o site (ver aprender.js)
  let semConsulta = false; // o Instagram recusou friendships/show neste lote

  chrome.runtime.onMessage.addListener((msg, _sender, responder) => {
    if (msg?.tipo === "ping") {
      responder({ conta: IG.readCookie("ds_user_id"), opId: op?.id ?? null });
    } else if (msg?.tipo === "cancelar") {
      cancelado = true;
      acordar?.();
      responder({ ok: Boolean(op) });
    } else if (msg?.tipo === "limparRegistro") {
      log = [];
      responder({ ok: true });
    } else if (msg?.tipo === "mapear" || msg?.tipo === "agir") {
      responder(iniciar(msg));
    }
  });

  /** Responde na hora se aceitou; o andamento segue por chrome.storage. */
  function iniciar(msg) {
    if (op) return { ok: false, motivo: "Já existe uma operação em andamento." };
    const conta = IG.readCookie("ds_user_id");
    if (!conta) return { ok: false, motivo: "Entre na sua conta do Instagram e tente de novo." };

    // As listas são de uma conta; agir logado em outra afetaria a conta errada.
    if (msg.tipo === "agir" && msg.conta !== conta) {
      return {
        ok: false,
        motivo: "O Instagram está logado em outra conta. Faça um novo mapeamento antes de agir.",
      };
    }
    if (msg.tipo === "agir" && (!ROTULOS[msg.acao] || !msg.alvos?.length)) {
      return { ok: false, motivo: "Nenhuma conta selecionada." };
    }

    cancelado = false;
    op = {
      id: msg.id,
      tipo: msg.tipo,
      conta,
      estado: "rodando",
      mensagem: "",
      inicio: Date.now(),
      fim: null,
    };
    if (msg.tipo === "agir") {
      op.acao = msg.acao;
      op.proximaEm = null;
      op.itens = msg.alvos.map((alvo) => ({ ...alvo, estado: "pendente", nota: null }));
    }
    void executar(msg);
    return { ok: true };
  }

  async function executar(msg) {
    try {
      log = (await ler("log")) ?? [];
      await publicar();
      if (msg.tipo === "mapear") await mapear();
      else await agir({ ...CONFIG_PADRAO, ...(msg.config || {}) }, msg.docIds || {});
    } catch (error) {
      registrar(IG.describeError(error), "erro");
      encerrar("erro", IG.describeError(error));
    }
    if (op.estado === "rodando") encerrar("concluida", op.mensagem);
    op.fim = Date.now();
    try {
      await publicar();
    } catch (_) {
      /* extensão recarregada no meio: não há mais onde publicar */
    }
    op = null;
  }

  function encerrar(estado, mensagem) {
    op.estado = estado;
    op.mensagem = mensagem;
  }

  /* ------------------------------------------------------------ mapear */

  async function mapear() {
    registrar("Mapeamento iniciado.");
    const conta = await IG.currentUserId();
    if (!conta) throw new Error("Não encontramos a conta logada nesta aba.");

    const salvo = await ler("snapshot");
    const anterior = salvo?.conta === conta ? salvo : null;

    const { pessoas: seguidores, faltam: faltamSeguidores } = await buscarLista(
      "followers",
      conta,
      "Lendo seguidores"
    );
    await pausa(aleatorio(1200, 2400));
    const { pessoas: seguindo, faltam: faltamSeguindo } = await buscarLista(
      "following",
      conta,
      "Lendo quem você segue",
      anterior?.seguindo
    );

    // Uma lista pela metade criaria falsos "não me segue de volta".
    if (cancelado) {
      registrar("Mapeamento cancelado; o anterior foi mantido.", "aviso");
      encerrar("cancelada", "Mapeamento cancelado. A lista anterior foi mantida.");
      return;
    }

    if (anterior && (await pareceIncompleto(anterior, seguidores, seguindo))) return;

    const agora = Date.now();
    await gravar({ snapshot: { conta, em: agora, seguidores, seguindo, faltamSeguidores, faltamSeguindo } });
    if (anterior) await registrarMudancas(conta, agora, anterior, seguidores, seguindo);

    const resumo = `${seguidores.length} seguidores e ${seguindo.length} seguindo.`;
    registrar(`Mapeamento completo: ${resumo}`, "ok");
    encerrar("concluida", `Mapeamento completo: ${resumo}`);
  }

  /**
   * O Instagram às vezes entrega a lista cortada. Uma queda brusca só é aceita
   * se o mapeamento seguinte confirmar o mesmo tamanho.
   */
  async function pareceIncompleto(anterior, seguidores, seguindo) {
    const caiu = (antes, depois) => antes - depois > Math.max(20, antes * 0.2);
    if (
      !caiu(anterior.seguidores.length, seguidores.length) &&
      !caiu(anterior.seguindo.length, seguindo.length)
    ) {
      await gravar({ suspeita: null });
      return false;
    }

    const suspeita = await ler("suspeita");
    const perto = (a, b) => Math.abs(a - b) <= Math.max(3, a * 0.02);
    if (
      suspeita?.conta === anterior.conta &&
      perto(suspeita.seguidores, seguidores.length) &&
      perto(suspeita.seguindo, seguindo.length)
    ) {
      await gravar({ suspeita: null });
      return false;
    }

    await gravar({
      suspeita: {
        conta: anterior.conta,
        seguidores: seguidores.length,
        seguindo: seguindo.length,
      },
    });
    const texto =
      `A lista veio bem menor que a anterior (${seguidores.length} seguidores e ${seguindo.length} seguindo, ` +
      `antes ${anterior.seguidores.length} e ${anterior.seguindo.length}). ` +
      "Mantive a anterior. Se a queda for real, mapeie de novo para confirmar.";
    registrar(texto, "aviso");
    encerrar("erro", texto);
    return true;
  }

  async function registrarMudancas(conta, em, anterior, seguidores, seguindo) {
    // Pelo ID, para que trocar de @ não pareça sair e entrar.
    const chave = (p) => p.id || p.username;
    const antes = new Set(anterior.seguidores.map(chave));
    const depois = new Set(seguidores.map(chave));
    const chaveHistorico = `historico:${conta}`;
    const historico = (await ler(chaveHistorico)) ?? [];
    historico.push({
      em,
      seguidores: seguidores.length,
      seguindo: seguindo.length,
      ganhos: seguidores.filter((p) => !antes.has(chave(p))),
      perdidos: anterior.seguidores.filter((p) => !depois.has(chave(p))),
    });
    await gravar({ [chaveHistorico]: historico.slice(-MAX_HISTORICO) });
  }

  /**
   * Em listas grandes o Instagram embaralha a ordem entre as páginas: repete
   * algumas pessoas e pula outras. Cada repetição recebida indica alguém pulado,
   * então a lista é relida, somando os resultados, até praticamente completar.
   *
   * `conhecidas` é a lista do mapeamento anterior. Se quem não apareceu cabe
   * exatamente no que falta, foram pulados, não removidos: entram sem reler.
   * Só serve para "seguindo"; em seguidores esconderia quem deixou de seguir.
   */
  async function buscarLista(tipo, conta, rotulo, conhecidas = []) {
    const pessoas = new Map();
    let esperado = 0;

    for (let leitura = 1; leitura <= MAX_LEITURAS && !cancelado; leitura += 1) {
      const antes = pessoas.size;
      const titulo = leitura === 1 ? rotulo : `${rotulo} (conferindo, leitura ${leitura})`;
      try {
        esperado = Math.max(esperado, await lerPaginas(tipo, conta, titulo, pessoas));
      } catch (error) {
        // A primeira leitura já é aproveitável; uma releitura recusada não a invalida.
        if (leitura === 1 || IG.isFatal(error)) throw error;
        registrar(`${rotulo}: releitura recusada → ${IG.describeError(error)}`, "aviso");
        break;
      }
      if (cancelado || pessoas.size >= esperado) break;

      registrar(
        `${rotulo}: leitura ${leitura} somou ${pessoas.size} de ${esperado}; o Instagram repetiu contas e pulou outras.`,
        "aviso"
      );

      const naoVistas = conhecidas.filter((p) => !pessoas.has(p.id || p.username));
      if (naoVistas.length && naoVistas.length <= esperado - pessoas.size) {
        for (const p of naoVistas) pessoas.set(p.id || p.username, p);
        registrar(`${rotulo}: ${naoVistas.length} recuperada(s) do mapeamento anterior.`, "ok");
      }
      // As últimas poucas quase nunca aparecem; insistir custa uma leitura inteira por conta.
      if (esperado - pessoas.size <= Math.ceil(esperado * TOLERANCIA)) break;
      if (leitura > 1 && pessoas.size === antes) break;
      await pausa(aleatorio(1500, 3000));
    }

    return { pessoas: [...pessoas.values()], faltam: Math.max(0, esperado - pessoas.size) };
  }

  /** Lê a lista do começo ao fim. Devolve quantas entradas vieram, com repetições. */
  async function lerPaginas(tipo, conta, rotulo, pessoas) {
    let recebidas = 0;
    let cursor = null;

    for (let pagina = 0; pagina < MAX_PAGES && !cancelado; pagina += 1) {
      const url = new URL(`/api/v1/friendships/${conta}/${tipo}/`, window.location.origin);
      url.searchParams.set("count", String(POR_PAGINA[tipo]));
      url.searchParams.set("search_surface", "follow_list_page");
      if (cursor) url.searchParams.set("max_id", cursor);

      const corpo = await IG.requestJson(url.toString());
      if (!Array.isArray(corpo?.users)) {
        throw new Error("O Instagram respondeu em um formato inesperado. A lista não foi alterada.");
      }

      for (const user of corpo.users) {
        if (!user?.username) continue;
        recebidas += 1;
        const id = user.pk ? String(user.pk) : null;
        pessoas.set(id || user.username, {
          id,
          username: user.username,
          nome: user.full_name || null,
          foto: user.profile_pic_url || null,
          privada: Boolean(user.is_private),
          verificada: Boolean(user.is_verified),
        });
      }

      op.mensagem = `${rotulo}: ${pessoas.size}`;
      await publicar();

      const proximo = corpo.next_max_id ? String(corpo.next_max_id) : null;
      if (!proximo || proximo === cursor) break;
      cursor = proximo;
      await pausa(aleatorio(700, 1700));
    }

    return recebidas;
  }

  /* -------------------------------------------------------------- agir */

  async function agir(cfg, docIds) {
    const { acao, itens } = op;
    for (const [nome, docId] of Object.entries(docIds)) {
      if (docId && IG.GRAPHQL_MUTATIONS[nome]) IG.GRAPHQL_MUTATIONS[nome].docId = docId;
    }

    registrar(`Iniciando "${ROTULOS[acao]}" em ${itens.length} conta(s).`);
    let falhasSilenciosas = 0;
    let incertasSeguidas = 0;
    receitas = (await ler("receitas")) ?? {};
    semConsulta = false;

    for (let i = 0; i < itens.length; i += 1) {
      if (cancelado || !contextoVivo()) break;

      const item = itens[i];
      const prefixo = `(${i + 1}/${itens.length}) @${item.username}`;
      item.estado = "rodando";
      op.proximaEm = null;
      await publicar();

      try {
        const resultado = await agirEm(acao, item, prefixo, cfg);
        item.estado = resultado.estado;
        item.nota = resultado.nota ?? null;
        falhasSilenciosas = resultado.ignorada ? falhasSilenciosas + 1 : 0;
        incertasSeguidas = resultado.estado === "incerto" ? incertasSeguidas + 1 : 0;
      } catch (error) {
        item.estado = "falhou";
        item.nota = IG.describeError(error);
        registrar(`${prefixo}: interrompido → ${item.nota}`, "erro");
        if (IG.isFatal(error)) {
          await anotarAcao(acao, item);
          encerrar("erro", `Lote parado: ${item.nota}`);
          return;
        }
      }
      await anotarAcao(acao, item);

      // Duas seguidas aceitas e ignoradas = bloqueio silencioso. Insistir piora.
      if (falhasSilenciosas >= 2) {
        const texto =
          "Lote parado: duas contas seguidas responderam ok sem mudar de estado. " +
          "É um bloqueio silencioso do Instagram. Espere algumas horas.";
        registrar(texto, "erro");
        encerrar("erro", texto);
        return;
      }

      // Sem consulta e sem confirmação na resposta, seguir adiante seria às cegas.
      if (incertasSeguidas >= 2) {
        const texto =
          "Lote parado: o Instagram não está confirmando as ações. " +
          "Espere algumas horas e faça um novo mapeamento antes de continuar.";
        registrar(texto, "erro");
        encerrar("erro", texto);
        return;
      }

      if (i < itens.length - 1 && !cancelado) {
        const descanso = (i + 1) % cfg.restEvery === 0;
        const ms = descanso ? cfg.restFor : aleatorio(cfg.minDelay, cfg.maxDelay);
        op.proximaEm = Date.now() + ms;
        if (descanso) registrar(`Pausa de ${Math.round(ms / 1000)}s para evitar bloqueio.`);
        await publicar();
        await pausa(ms);
      }
    }

    op.proximaEm = null;
    const conta = (estado) => itens.filter((item) => item.estado === estado).length;
    const partes = [`${conta("ok")} confirmada(s)`];
    if (conta("falhou")) partes.push(`${conta("falhou")} falha(s)`);
    if (conta("incerto")) partes.push(`${conta("incerto")} não verificada(s)`);
    if (conta("pendente")) {
      partes.push(`${conta("pendente")} não processada(s)`);
      encerrar("cancelada", `Lote interrompido: ${partes.join(", ")}.`);
    } else {
      encerrar("concluida", `Lote concluído: ${partes.join(", ")}.`);
    }
    registrar(op.mensagem, conta("falhou") ? "aviso" : "ok");
  }

  /**
   * Lê o estado, tenta cada variante da requisição e só considera feito quando
   * o estado real mudou.
   */
  async function agirEm(acao, item, prefixo, cfg) {
    const id = item.id || (await IG.resolveUserId(item.username));
    if (!id) throw new Error("não consegui resolver o ID da conta");
    item.id = id;

    if (!semConsulta) {
      try {
        const antes = await IG.friendshipState(id);
        registrar(`${prefixo}: antes → ${IG.describeState(antes)}`);
        if (IG.alreadyDone(acao, antes)) {
          registrar(`${prefixo}: já estava no estado desejado.`, "ok");
          await atualizarSnapshot(acao, item, antes);
          return { estado: "ok", nota: "já estava assim" };
        }
      } catch (error) {
        registrar(`${prefixo}: não consegui ler o estado antes (${IG.describeError(error)})`, "aviso");
        if (IG.isFatal(error)) throw error;
        semConsulta = true;
        registrar("Consulta recusada: neste lote, a confirmação virá da resposta de cada ação.", "aviso");
      }
    }

    const tentativas = tentativasPara(acao, id);
    let ultimoErro = null;
    let depois = null;

    for (const tentativa of tentativas) {
      let corpo;
      try {
        corpo = await IG.requestJson(tentativa.path, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            ...(tentativa.headers || {}),
          },
          body: tentativa.body,
        });
        // Rota recusada: vem a página do site com código 200, e nada foi feito.
        if (corpo.semJson) throw new Error("o Instagram devolveu uma página em vez de executar a ação");
        registrar(`${prefixo}: ${tentativa.label} → ${IG.brief(corpo)}`);
      } catch (error) {
        ultimoErro = error;
        registrar(`${prefixo}: ${tentativa.label} falhou → ${IG.describeError(error)}`, "aviso");
        if (IG.isFatal(error)) throw error;
        continue;
      }

      let conferido = semConsulta ? { estado: null, ok: false } : await conferir(acao, id, cfg);
      if (!conferido.estado) {
        semConsulta = true;
        const estado =
          estadoNaResposta(corpo, acao) ?? (await estadoPelaLista(acao, item, cfg, prefixo));
        conferido = { estado, ok: Boolean(estado) && IG.succeeded(acao, estado) };
      }
      depois = conferido.estado;
      if (conferido.ok) {
        const nota =
          acao === "follow" && !depois.following ? "solicitação enviada (conta privada)" : null;
        registrar(`${prefixo}: CONFIRMADO → ${descrever(depois)}`, "ok");
        await atualizarSnapshot(acao, item, depois);
        return { estado: "ok", nota };
      }
      // Foi aceita, mas nada diz se valeu: repetir por outra rota só gastaria chamadas.
      if (!depois) {
        registrar(`${prefixo}: NÃO VERIFICADO. A ação pode ter sido aplicada.`, "aviso");
        return { estado: "incerto", nota: "não foi possível confirmar" };
      }
      registrar(
        `${prefixo}: ${tentativa.label} não teve efeito (${descrever(depois)})`,
        "aviso"
      );
    }

    let nota = ultimoErro ? IG.describeError(ultimoErro) : "o Instagram aceitou, mas não aplicou";
    if (acao !== "unfollow" && !receitas[acao]) {
      nota += `. Faça "${ROTULOS[acao]}" uma vez à mão no site para a extensão aprender`;
    }
    registrar(`${prefixo}: FALHOU após ${tentativas.length} tentativa(s). ${nota}`, "erro");
    return { estado: "falhou", nota, ignorada: true };
  }

  /** Deixar de seguir já funciona: o aprendido entra só como reserva. Nas demais, vem primeiro. */
  function tentativasPara(acao, id) {
    const originais = IG.attemptsFor(acao, id);
    const aprendida = receitas[acao] ? montarReceita(receitas[acao], id) : null;
    const lista =
      acao === "unfollow"
        ? [originais[0], aprendida, ...originais.slice(1)]
        : [aprendida, formatoAtual(acao, id), ...originais];
    return lista.filter(Boolean);
  }

  /**
   * Formato que o site usa hoje nas rotas REST: tokens no corpo e X-ASBD-ID atual.
   * Referência: github.com/h3ct0rjs/follower-remover e davidarroyo1234/InstagramUnfollowers.
   */
  function formatoAtual(acao, id) {
    const { fbDtsg, lsd, rev, asbd } = IG.pageTokens();
    if (!fbDtsg) return null;
    const rota = acao === "follow" ? "create" : "remove_follower";
    return {
      label: `friendships/${rota} (formato atual)`,
      path: `/api/v1/friendships/${rota}/${id}/`,
      headers: { "X-ASBD-ID": asbd, "X-Instagram-AJAX": rev, "X-FB-LSD": lsd || "" },
      body: new URLSearchParams({
        container_module: acao === "follow" ? "profile" : "self_followers",
        nav_chain: "PolarisProfilePostsTabRoot:profilePage:1:via_cold_start",
        user_id: id,
        jazoest: IG.jazoest(fbDtsg),
        fb_dtsg: fbDtsg,
      }).toString(),
    };
  }

  function montarReceita(receita, id) {
    const preencher = (valor) => JSON.parse(JSON.stringify(valor).replaceAll("{ID}", id));

    if (receita.tipo === "graphql") {
      IG.GRAPHQL_MUTATIONS.aprendida = { docId: receita.docId, friendlyName: receita.nome };
      const base = IG.graphqlAttempt("aprendida", id);
      if (!base) return null;
      const corpo = new URLSearchParams(base.body);
      corpo.set("variables", JSON.stringify(preencher(receita.variaveis)));
      return { ...base, label: `site: ${receita.nome}`, path: receita.path, body: corpo.toString() };
    }

    const corpo = new URLSearchParams(preencher(receita.corpo));
    const { fbDtsg } = IG.pageTokens();
    if ((receita.dtsg || receita.jazoest) && !fbDtsg) return null;
    if (receita.dtsg) corpo.set("fb_dtsg", fbDtsg);
    if (receita.jazoest) corpo.set("jazoest", IG.jazoest(fbDtsg));
    return {
      label: `site: ${receita.path}`,
      path: receita.path.replace("{ID}", id),
      body: corpo.toString(),
    };
  }

  /** A mutação GraphQL (e algumas rotas REST) já devolve a relação resultante. */
  function estadoNaResposta(corpo, acao) {
    const status =
      corpo?.friendship_status ??
      Object.values(corpo?.data ?? {}).find((v) => v?.friendship_status)?.friendship_status;
    const campo = acao === "removeFollower" ? "followed_by" : "following";
    if (typeof status?.[campo] !== "boolean") return null;
    return {
      following: status.following,
      followedBy: status.followed_by,
      outgoingRequest: Boolean(status.outgoing_request),
      isPrivate: Boolean(status.is_private),
    };
  }

  /** Procura a pessoa na minha própria lista, a mesma rota que o mapeamento usa. */
  async function estadoPelaLista(acao, item, cfg, prefixo) {
    const tipo = acao === "removeFollower" ? "followers" : "following";
    const campo = acao === "removeFollower" ? "followedBy" : "following";
    const esperado = acao === "follow";
    let estado = null;
    for (const espera of [cfg.verifyDelay, 2500]) {
      await new Promise((resolve) => setTimeout(resolve, espera));
      try {
        const busca = new URLSearchParams({
          count: "50",
          search_surface: "follow_list_page",
          query: item.username,
        });
        const corpo = await IG.requestJson(`/api/v1/friendships/${op.conta}/${tipo}/?${busca}`);
        if (!Array.isArray(corpo?.users)) return null;
        const presente = corpo.users.some((u) => String(u?.pk) === item.id);
        // Se há mais páginas, não aparecer aqui não prova que saiu da lista.
        if (!presente && corpo.next_max_id) return null;
        // Ausente em "seguindo" também pode ser uma solicitação pendente.
        if (!presente && acao === "follow") estado = null;
        else estado = { [campo]: presente };
        if (presente === esperado) break;
      } catch (error) {
        registrar(`${prefixo}: busca na lista falhou → ${IG.describeError(error)}`, "aviso");
        if (IG.isFatal(error)) throw error;
        return null;
      }
    }
    return estado;
  }

  function descrever(estado) {
    const partes = [];
    if (estado.following != null) partes.push(estado.following ? "você segue" : "você não segue");
    if (estado.followedBy != null) partes.push(estado.followedBy ? "te segue" : "não te segue");
    if (estado.outgoingRequest) partes.push("solicitação pendente");
    return partes.join(" / ");
  }

  /** Confere duas vezes, a segunda com mais espera, para descartar atraso de propagação. */
  async function conferir(acao, id, cfg) {
    let estado = null;
    for (const espera of [cfg.verifyDelay, 2500]) {
      await new Promise((resolve) => setTimeout(resolve, espera));
      try {
        estado = await IG.friendshipState(id);
      } catch (_) {
        return { estado: null, ok: false };
      }
      if (IG.succeeded(acao, estado)) return { estado, ok: true };
    }
    return { estado, ok: false };
  }

  async function atualizarSnapshot(acao, item, estado) {
    const snapshot = await ler("snapshot");
    if (snapshot?.conta !== op.conta) return;
    const mesma = (p) => p.id === item.id || p.username === item.username;

    if (acao === "unfollow") snapshot.seguindo = snapshot.seguindo.filter((p) => !mesma(p));
    else if (acao === "removeFollower") {
      snapshot.seguidores = snapshot.seguidores.filter((p) => !mesma(p));
    } else if (estado.following && !snapshot.seguindo.some(mesma)) {
      const { estado: _estado, nota: _nota, ...pessoa } = item;
      snapshot.seguindo.push(pessoa);
    }
    await gravar({ snapshot });
  }

  async function anotarAcao(acao, item) {
    const chave = `acoes:${op.conta}`;
    const acoes = (await ler(chave)) ?? [];
    const { estado, nota, ...pessoa } = item;
    acoes.push({ em: Date.now(), acao, pessoa, estado, nota });
    await gravar({ [chave]: acoes.slice(-MAX_ACOES) });
  }

  /* ------------------------------------------------------------- apoio */

  function registrar(texto, tom = "") {
    log.push({ em: Date.now(), texto, tom });
    log = log.slice(-MAX_LOG);
    gravar({ log }).catch(() => {});
  }

  function publicar() {
    return gravar({ op });
  }

  async function ler(chave) {
    return (await chrome.storage.local.get(chave))[chave];
  }

  async function gravar(valores) {
    if (!contextoVivo()) throw new Error("A extensão foi recarregada durante a operação.");
    await chrome.storage.local.set(valores);
  }

  function contextoVivo() {
    try {
      return Boolean(chrome.runtime?.id);
    } catch (_) {
      return false;
    }
  }

  function pausa(ms) {
    if (cancelado) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      acordar = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  function aleatorio(min, max) {
    return Math.floor(min + Math.random() * (max - min));
  }
})();
