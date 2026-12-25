/**
 * Motor: roda na aba do Instagram, coleta as listas e executa os lotes.
 *
 * Recebe comandos do painel por mensagem e publica tudo em chrome.storage:
 *   op                 operação atual ou última (mapeamento ou lote)
 *   log                registro técnico
 *   snapshot           último mapeamento completo
 *   historico:<conta>  diferenças entre mapeamentos
 *   acoes:<conta>      ações executadas
 *   uso:<conta>        horários das ações das últimas 24 horas, para os limites
 *   pendentes:<conta>  solicitações para seguir ainda não aceitas
 *   bloqueio:<conta>   quando o Instagram bloqueou um lote pela última vez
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
    cancelRequest: "cancelar solicitação",
  };
  const HORA = 3600000;
  const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

  // Lento de propósito, para não disparar bloqueio.
  const CONFIG_PADRAO = {
    verifyDelay: 900,
    minDelay: 4000,
    maxDelay: 11000,
    restEvery: 15,
    restFor: 90000,
    porHora: 0, // 0 = sem limite
    porDia: 0,
    travar: false, // depois de um bloqueio, recusa lotes por 48 horas
  };

  let op = null; // operação em andamento nesta aba
  let cancelado = false;
  let acordar = null; // interrompe a pausa atual ao cancelar
  let log = [];
  let alvos = new Map(); // dados completos das contas do lote, pelo @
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
      op.espera = null; // "hora" ou "dia" enquanto aguarda o limite
      // `op` é regravado a cada passo: em filas de milhares, só o essencial vai nele.
      alvos = new Map(msg.alvos.map((alvo) => [alvo.username, alvo]));
      op.itens = msg.alvos.map(({ id, username }) => ({ id, username, estado: "pendente", nota: null }));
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
    if (op.tipo === "agir") avisarIcone({ faltam: 0, problema: op.estado === "erro" });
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
        registrar(`${rotulo}: ${plural(naoVistas.length, "conta recuperada", "contas recuperadas")} do mapeamento anterior.`, "ok");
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

    if (cfg.travar) {
      const bloqueio = await ler(`bloqueio:${op.conta}`);
      // Sem a ação, foi anotado pela 2.0.0, que confundia consulta recusada com bloqueio.
      const libera = bloqueio?.acao ? bloqueio.em + 48 * HORA : 0;
      if (libera > Date.now()) {
        const texto = `O Instagram bloqueou ações nesta conta. No modo cuidadoso, elas voltam em ${new Date(libera).toLocaleString("pt-BR")}.`;
        registrar(texto, "aviso");
        encerrar("erro", texto);
        return;
      }
    }

    registrar(`Iniciando "${ROTULOS[acao]}" em ${plural(itens.length, "conta", "contas")}.`);
    let falhasSilenciosas = 0;
    let errosSeguidos = 0;
    let incertasSeguidas = 0;
    receitas = (await ler("receitas")) ?? {};
    semConsulta = false;
    // Grava já: depois disso só conta no limite o que de fato foi pedido ao Instagram.
    await gravar({ [`uso:${op.conta}`]: await lerUsos() });

    for (let i = 0; i < itens.length; i += 1) {
      if (cancelado || !contextoVivo()) break;

      await esperarVez(cfg);
      if (cancelado || !contextoVivo()) break;
      // A fila pode durar horas: a pessoa pode ter trocado de conta nesse tempo.
      if (IG.readCookie("ds_user_id") !== op.conta) {
        const texto = "Fila parada: o Instagram não está mais logado na conta em que ela começou.";
        registrar(texto, "erro");
        encerrar("erro", texto);
        return;
      }

      const item = itens[i];
      const prefixo = `(${i + 1}/${itens.length}) @${item.username}`;
      if ((acao === "unfollow" || acao === "removeFollower") && (await estaProtegida(item))) {
        item.estado = "pulado";
        item.nota = "protegida depois do início";
        registrar(`${prefixo}: pulada, está protegida.`);
        continue;
      }
      item.estado = "rodando";
      op.proximaEm = null;
      await publicar();
      avisarIcone({ faltam: itens.length - i });

      let contou = true;
      try {
        const resultado = await agirEm(acao, item, prefixo, cfg);
        item.estado = resultado.estado;
        item.nota = resultado.nota ?? null;
        contou = !resultado.semAcao;
        falhasSilenciosas = resultado.ignorada ? falhasSilenciosas + 1 : 0;
        errosSeguidos = resultado.erro ? errosSeguidos + 1 : 0;
        incertasSeguidas = resultado.estado === "incerto" ? incertasSeguidas + 1 : 0;
      } catch (error) {
        item.estado = "falhou";
        item.nota = IG.describeError(error);
        registrar(`${prefixo}: interrompido → ${item.nota}`, "erro");
        if (IG.isFatal(error)) {
          await anotarAcao(acao, item);
          if (error.message !== "SESSAO") {
            registrar(`${prefixo}: resposta do Instagram → HTTP ${error.status} — ${error.detail ?? ""}`, "erro");
            await gravar({ [`bloqueio:${op.conta}`]: { em: Date.now(), acao, motivo: item.nota } });
          }
          encerrar("erro", `Lote parado: ${item.nota}`);
          return;
        }
      }
      await anotarAcao(acao, item, contou);

      // Duas seguidas aceitas e ignoradas = bloqueio silencioso. Insistir piora.
      if (falhasSilenciosas >= 2) {
        const texto =
          "Lote parado: duas contas seguidas responderam ok sem mudar de estado. " +
          "Pode ser um bloqueio silencioso do Instagram. Espere pelo menos 48 horas.";
        registrar(texto, "erro");
        encerrar("erro", texto);
        return;
      }

      // Pedido recusado por outro motivo: em geral, o site mudou o formato da ação.
      if (errosSeguidos >= 2) {
        const texto = `Lote parado: duas contas seguidas falharam. Último erro: ${item.nota}.`;
        registrar(texto, "erro");
        encerrar("erro", texto);
        return;
      }

      // Sem consulta e sem confirmação na resposta, seguir adiante seria às cegas.
      if (incertasSeguidas >= 2) {
        const texto =
          "Lote parado: o Instagram não está confirmando as ações. " +
          "Faça um novo mapeamento para conferir o resultado antes de continuar.";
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
    const partes = [plural(conta("ok"), "confirmada", "confirmadas")];
    if (conta("falhou")) partes.push(plural(conta("falhou"), "falha", "falhas"));
    if (conta("incerto")) partes.push(`${conta("incerto")} sem confirmação`);
    if (conta("pulado")) partes.push(plural(conta("pulado"), "pulada", "puladas"));
    if (conta("pendente")) {
      partes.push(plural(conta("pendente"), "não processada", "não processadas"));
      encerrar("cancelada", `Lote interrompido: ${partes.join(", ")}.`);
    } else {
      encerrar("concluida", `Lote concluído: ${partes.join(", ")}.`);
    }
    registrar(op.mensagem, conta("falhou") ? "aviso" : "ok");
  }

  /** Quando a próxima ação cabe nos limites. A mesma conta do painel, em modelo.js. */
  function liberadoEm(usos, cfg, agora) {
    let livre = { em: agora, motivo: null };
    for (const [motivo, limite, janela] of [
      ["hora", cfg.porHora, HORA],
      ["dia", cfg.porDia, 24 * HORA],
    ]) {
      const recentes = usos.filter((em) => em > agora - janela);
      if (!limite || recentes.length < limite) continue;
      const em = recentes[recentes.length - limite] + janela;
      if (em > livre.em) livre = { em, motivo };
    }
    return livre;
  }

  async function esperarVez(cfg) {
    while (!cancelado && contextoVivo()) {
      const { em, motivo } = liberadoEm(await lerUsos(), cfg, Date.now());
      if (!motivo) break;
      if (op.proximaEm !== em || op.espera !== motivo) {
        op.proximaEm = em;
        op.espera = motivo;
        const limite = motivo === "hora" ? `${cfg.porHora} por hora` : `${cfg.porDia} por dia`;
        registrar(`Limite de ${limite} atingido. Continua às ${new Date(em).toLocaleString("pt-BR")}.`);
        await publicar();
      }
      // Em pedaços: se o computador dormir, um timer longo atrasaria junto.
      await pausa(Math.min(em - Date.now(), 30000));
    }
    op.espera = null;
  }

  async function lerUsos() {
    const usos = await ler(`uso:${op.conta}`);
    if (usos) return usos;
    const acoes = (await ler(`acoes:${op.conta}`)) ?? [];
    return acoes.map((a) => a.em).filter((em) => em > Date.now() - 24 * HORA);
  }

  async function estaProtegida(item) {
    const protegidos = (await ler("protegidos")) ?? {};
    return Boolean(protegidos[item.id || item.username]);
  }

  /**
   * Lê o estado, tenta cada variante da requisição e só considera feito quando
   * o estado real mudou.
   */
  async function agirEm(acao, item, prefixo, cfg) {
    const cancelar = acao === "cancelRequest";
    const id =
      item.id ||
      (cancelar ? await idPeloPerfil(item.username) : await IG.resolveUserId(item.username));
    if (!id) throw new Error("não consegui resolver o ID da conta");
    item.id = id;
    const regra = cancelar ? "unfollow" : acao; // o Instagram usa o mesmo pedido para os dois

    if (!semConsulta) {
      try {
        const antes = await IG.friendshipState(id);
        registrar(`${prefixo}: antes → ${IG.describeState(antes)}`);
        if (cancelar && antes.following) return await jaAceita(item, prefixo);
        if (IG.alreadyDone(regra, antes)) {
          registrar(`${prefixo}: já estava no estado desejado.`, "ok");
          await atualizarSnapshot(acao, item, antes);
          return { estado: "ok", nota: "já estava assim", semAcao: true };
        }
      } catch (error) {
        registrar(`${prefixo}: não consegui ler o estado antes (${IG.describeError(error)})`, "aviso");
        if (IG.isFatal(error)) throw error;
        semConsulta = true;
        registrar("Consulta recusada: neste lote, a confirmação virá da resposta de cada ação.", "aviso");
      }
    }

    // Cancelar uma solicitação já aceita seria deixar de seguir a pessoa.
    if (cancelar && semConsulta) {
      const atual = await estadoPelaLista(acao, item, cfg, prefixo);
      if (atual?.following) return await jaAceita(item, prefixo);
      if (!atual) {
        registrar(`${prefixo}: não deu para saber se já foi aceita; nada foi enviado.`, "aviso");
        return { estado: "incerto", nota: "não deu para saber se já foi aceita; nada foi enviado", semAcao: true };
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

      let conferido = semConsulta ? { estado: null, ok: false } : await conferir(regra, id, cfg);
      if (!conferido.estado) {
        semConsulta = true;
        const estado =
          estadoNaResposta(corpo, acao) ??
          (cancelar ? null : await estadoPelaLista(acao, item, cfg, prefixo));
        conferido = { estado, ok: Boolean(estado) && IG.succeeded(regra, estado) };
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

    // `depois` só existe se algum pedido foi aceito; sem ele, todos deram erro.
    let nota = depois ? "o Instagram aceitou, mas não aplicou" : IG.describeError(ultimoErro);
    if ((acao === "follow" || acao === "removeFollower") && !receitas[acao]) {
      nota += `. Faça "${ROTULOS[acao]}" uma vez à mão no site para a extensão aprender`;
    }
    registrar(`${prefixo}: FALHOU após ${plural(tentativas.length, "tentativa", "tentativas")}. ${nota}`, "erro");
    return { estado: "falhou", nota, ignorada: Boolean(depois), erro: !depois };
  }

  async function jaAceita(item, prefixo) {
    registrar(`${prefixo}: a solicitação já foi aceita. Nada foi feito.`, "ok");
    await tirarPendente(item);
    return { estado: "pulado", nota: "já foi aceita, você segue a conta", semAcao: true };
  }

  /** O export oficial não traz o ID, e a rota de busca por @ foi desativada: lê a página do perfil. */
  async function idPeloPerfil(username) {
    if (!/^[a-z0-9._]+$/i.test(username)) return null;
    const resposta = await fetch(`/${username}/`, { credentials: "include", headers: { Accept: "text/html" } });
    const caminho = resposta.url ? new URL(resposta.url).pathname : "";
    if (caminho.startsWith("/accounts/login") || resposta.status === 401) throw new Error("SESSAO");
    if (resposta.status === 429 || caminho === "/") throw new Error("LIMITE");
    if (resposta.status === 404) throw new Error("perfil não encontrado");
    if (!resposta.ok) throw new Error(`HTTP ${resposta.status} ao abrir o perfil`);
    const html = await resposta.text();
    // Só vale o ID colado ao @: a página traz também IDs de outras pessoas.
    const nome = username.replaceAll(".", "\\.");
    const achado =
      html.match(new RegExp(`"(?:pk|pk_id|id)":"(\\d+)","username":"${nome}"`, "i")) ||
      html.match(new RegExp(`"username":"${nome}","(?:pk|pk_id|id)":"(\\d+)"`, "i"));
    if (!achado) throw new Error("não encontrei o ID na página do perfil");
    return achado[1];
  }

  /** Deixar de seguir já funciona: o aprendido entra só como reserva. Nas demais, vem primeiro. */
  function tentativasPara(acao, id) {
    if (acao === "cancelRequest") {
      return [formatoAtual(acao, id), IG.graphqlAttempt("unfollow", id)].filter(Boolean);
    }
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
   */
  function formatoAtual(acao, id) {
    const { fbDtsg, lsd, rev, asbd } = IG.pageTokens();
    if (!fbDtsg) return null;
    const rota = { follow: "create", cancelRequest: "destroy" }[acao] ?? "remove_follower";
    return {
      label: `friendships/${rota} (formato atual)`,
      path: `/api/v1/friendships/${rota}/${id}/`,
      headers: { "X-ASBD-ID": asbd, "X-Instagram-AJAX": rev, "X-FB-LSD": lsd || "" },
      body: new URLSearchParams({
        container_module: acao === "removeFollower" ? "self_followers" : "profile",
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
    if (acao === "cancelRequest" && typeof status.outgoing_request !== "boolean") return null;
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
    if (acao === "cancelRequest") return tirarPendente(item);
    if (acao === "follow" && !estado.following) return anotarPendente(item);
    const snapshot = await ler("snapshot");
    if (snapshot?.conta !== op.conta) return;
    const mesma = (p) => p.id === item.id || p.username === item.username;

    if (acao === "unfollow") snapshot.seguindo = snapshot.seguindo.filter((p) => !mesma(p));
    else if (acao === "removeFollower") {
      snapshot.seguidores = snapshot.seguidores.filter((p) => !mesma(p));
    } else if (estado.following && !snapshot.seguindo.some(mesma)) {
      snapshot.seguindo.push(pessoaDe(item));
    }
    await gravar({ snapshot });
  }

  const pessoaDe = ({ id, username }) => ({ ...alvos.get(username), id, username });

  async function anotarPendente(item) {
    const chave = `pendentes:${op.conta}`;
    const outros = ((await ler(chave)) ?? []).filter((p) => p.username !== item.username);
    await gravar({ [chave]: [{ ...pessoaDe(item), desde: Date.now() }, ...outros] });
  }

  async function tirarPendente(item) {
    const chave = `pendentes:${op.conta}`;
    const lista = (await ler(chave)) ?? [];
    await gravar({ [chave]: lista.filter((p) => p.username !== item.username) });
  }

  async function anotarAcao(acao, item, contou = true) {
    if (contou) {
      const recentes = (await lerUsos()).filter((em) => em > Date.now() - 24 * HORA);
      await gravar({ [`uso:${op.conta}`]: [...recentes, Date.now()] });
    }
    const chave = `acoes:${op.conta}`;
    const acoes = (await ler(chave)) ?? [];
    const { estado, nota } = item;
    acoes.push({ em: Date.now(), acao, pessoa: pessoaDe(item), estado, nota });
    await gravar({ [chave]: acoes.slice(-MAX_ACOES) });
  }

  /* ------------------------------------------------------------- apoio */

  function registrar(texto, tom = "") {
    log.push({ em: Date.now(), texto, tom });
    log = log.slice(-MAX_LOG);
    gravar({ log }).catch(() => {});
  }

  function avisarIcone(dados) {
    try {
      chrome.runtime.sendMessage({ tipo: "selo", ...dados }).catch(() => {});
    } catch (_) {
      /* extensão recarregada no meio */
    }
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
