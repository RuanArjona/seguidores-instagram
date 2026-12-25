import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { ambiente, faixa, instagramFalso, pessoa } from "./instagram-falso.js";

const arquivo = (caminho) => fs.readFileSync(new URL(`../${caminho}`, import.meta.url), "utf8");
const ESPERADOS = JSON.parse(arquivo("testes/pedidos-esperados.json"));
const REQUISICOES = arquivo("extensao/conteudo/requisicoes.js");
const MOTOR = arquivo("extensao/conteudo/motor.js");
const copia = (valor) => (valor === undefined ? undefined : structuredClone(JSON.parse(JSON.stringify(valor))));

async function ate(condicao) {
  const limite = Date.now() + 5000;
  while (!condicao()) {
    if (Date.now() > limite) throw new Error("tempo esgotado");
    await new Promise((r) => setTimeout(r, 1));
  }
}

function motorNovo(mundo, dados = {}) {
  let ouvinte;
  const selos = [];
  const contexto = ambiente(mundo, {
    chrome: {
      runtime: {
        id: "x",
        sendMessage: async ({ faltam, problema }) => void selos.push(problema ? "!" : faltam), onMessage: { addListener: (fn) => (ouvinte = fn) },
      },
      storage: {
        local: {
          get: async (chave) => ({ [chave]: copia(dados[chave]) }),
          set: async (valores) => void Object.assign(dados, copia(valores)),
        },
      },
    },
  });
  vm.createContext(contexto);
  vm.runInContext(REQUISICOES, contexto);
  vm.runInContext(MOTOR, contexto);
  const enviar = (msg) => {
    let resposta;
    ouvinte(msg, null, (r) => (resposta = r));
    return resposta;
  };
  let seq = 0;
  const rodar = async (msg) => {
    const id = `op${(seq += 1)}`;
    const resposta = enviar({ ...msg, id });
    if (resposta.ok) {
      await ate(() => dados.op?.id === id && dados.op.fim);
      await ate(() => enviar({ tipo: "ping" }).opId === null);
    }
    return resposta;
  };
  return { dados, enviar, rodar, selos };
}

const alvo = (pk) => ({ id: String(pk), username: `u${pk}` });

// Pedidos gravados de uma versão conferida em conta real ("deixar de seguir" e
// "remover seguidor"). Se este teste falhar, o que chega ao Instagram mudou.
for (const [nome, chave, acao, regras] of [
  ["deixar de seguir", "unfollow", "unfollow", {}],
  ["deixar de seguir pelas rotas de reserva", "unfollowReserva", "unfollow", { graphqlIgnora: true }],
  ["seguir", "follow", "follow", {}],
  ["remover seguidor", "removeFollower", "removeFollower", {}],
]) {
  test(`pedidos enviados ao Instagram: ${nome}`, async () => {
    const mundo = instagramFalso({
      seguidores: faixa(10, 11),
      seguindo: acao === "follow" ? [] : faixa(10, 11),
      regras,
    });
    const { dados, rodar } = motorNovo(mundo);
    await rodar({ tipo: "agir", acao, alvos: [alvo(10)], conta: "1" });
    assert.equal(dados.op.itens[0].estado, "ok");
    assert.deepEqual(copia(mundo.pedidos), ESPERADOS[chave]);
  });
}

test("mapeia todas as páginas e registra quem saiu e quem entrou", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 140), seguindo: faixa(100, 160) });
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "mapear" });
  assert.equal(dados.snapshot.seguidores.length, 130);
  assert.equal(dados.snapshot.seguindo.length, 60);
  assert.equal(dados["historico:1"], undefined);

  mundo.seguidores = [...mundo.seguidores.slice(1), pessoa(900)];
  mundo.seguidores[0] = { ...mundo.seguidores[0], username: "trocou_de_nome" };
  await rodar({ tipo: "mapear" });
  const [registro] = dados["historico:1"];
  assert.deepEqual(registro.perdidos.map((p) => p.id), ["10"]);
  assert.deepEqual(registro.ganhos.map((p) => p.id), ["900"]);
});

test("mapeamento cancelado não substitui o anterior", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 200), seguindo: faixa(10, 200) });
  const { dados, enviar, rodar } = motorNovo(mundo);
  await rodar({ tipo: "mapear" });
  const antes = dados.snapshot;
  mundo.regras.antes = () => void enviar({ tipo: "cancelar" });
  await rodar({ tipo: "mapear" });
  assert.equal(dados.op.estado, "cancelada");
  assert.deepEqual(dados.snapshot, antes);
});

test("lista cortada só é aceita quando o mapeamento seguinte confirma", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 210), seguindo: faixa(10, 20) });
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "mapear" });
  mundo.seguidores = mundo.seguidores.slice(0, 60);
  await rodar({ tipo: "mapear" });
  assert.equal(dados.op.estado, "erro");
  assert.equal(dados.snapshot.seguidores.length, 200);
  await rodar({ tipo: "mapear" });
  assert.equal(dados.snapshot.seguidores.length, 60);
});

test("bloqueio para o lote, mantém o erro e deixa o resto pendente", async () => {
  const mundo = instagramFalso({
    seguindo: faixa(10, 14),
    regras: {
      antes: (_caminho, init) =>
        init.method === "POST" && { status: 400, corpo: { message: "feedback_required" } },
    },
  });
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10), alvo(11), alvo(12)] });
  assert.equal(dados.op.estado, "erro");
  assert.match(dados.op.mensagem, /bloqueou/);
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["falhou", "pendente", "pendente"]);
});

test("cancelar para entre uma conta e outra", async () => {
  const mundo = instagramFalso({ seguindo: faixa(10, 14) });
  const { dados, enviar, rodar } = motorNovo(mundo);
  mundo.regras.antes = (_c, init) => void (init.method === "POST" && enviar({ tipo: "cancelar" }));
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10), alvo(11)] });
  assert.equal(dados.op.estado, "cancelada");
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["ok", "pendente"]);
});

test("recusa agir quando o Instagram está em outra conta", async () => {
  const mundo = instagramFalso({ seguindo: faixa(10, 12) });
  const { rodar } = motorNovo(mundo);
  const resposta = await rodar({ tipo: "agir", acao: "unfollow", conta: "2", alvos: [alvo(10)] });
  assert.equal(resposta.ok, false);
  assert.equal(mundo.pedidos.length, 0);
});

const consultaRecusada = (caminho) =>
  caminho.includes("/friendships/show/") && {
    status: 400,
    corpo: { message: "Tente novamente mais tarde" },
  };
const caminhos = (mundo) => mundo.pedidos.map((p) => new URL(p.url).pathname);

test("consulta recusada: confirma pela resposta, sem chamadas extras", async () => {
  const mundo = instagramFalso({
    seguindo: faixa(10, 13),
    regras: {
      antes: (caminho) =>
        consultaRecusada(caminho) ||
        (caminho === "/api/graphql" && {
          corpo: {
            data: {
              xdt_destroy_friendship: {
                friendship_status: { following: false, outgoing_request: false, followed_by: false },
              },
            },
          },
        }),
    },
  });
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10), alvo(11), alvo(12)] });
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["ok", "ok", "ok"]);
  assert.deepEqual(caminhos(mundo), [
    "/api/v1/friendships/show/10/",
    "/api/graphql",
    "/api/graphql",
    "/api/graphql",
  ]);
});

test("consulta recusada e resposta sem confirmação: para após duas contas", async () => {
  const recusaTudo = (caminho, init) =>
    init.method === "GET" && { status: 400, corpo: { message: "Tente novamente mais tarde" } };
  const mundo = instagramFalso({ seguindo: faixa(10, 14), regras: { antes: recusaTudo } });
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10), alvo(11), alvo(12)] });
  assert.equal(dados.op.estado, "erro");
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["incerto", "incerto", "pendente"]);
});

/** Como o Instagram faz em listas grandes: páginas que repetem gente e pulam outras. */
function paginasInstaveis(mundo, puladosPorLeitura) {
  let leitura = -1;
  return (caminho, _init) => {
    if (!caminho.endsWith("/following/")) return null;
    const url = new URL(mundo().pedidos.at(-1).url);
    if (!url.searchParams.get("max_id")) leitura += 1;
    const de = Number(url.searchParams.get("max_id") || 0);
    const pulados = puladosPorLeitura[Math.min(leitura, puladosPorLeitura.length - 1)];
    const lista = mundo().seguindo.map((u) => (pulados.includes(u.pk) ? mundo().seguindo[0] : u));
    return {
      corpo: { users: lista.slice(de, de + 50), next_max_id: de + 50 < lista.length ? String(de + 50) : null },
    };
  };
}

test("relê a lista quando o Instagram pula contas", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 60), seguindo: faixa(10, 210) });
  mundo.regras.antes = paginasInstaveis(() => mundo, [["20", "21", "180"], ["30", "31"]]);
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "mapear" });
  assert.equal(dados.snapshot.seguindo.length, 200);
  assert.equal(dados.snapshot.faltamSeguindo, 0);
});

const leiturasDe = (mundo) =>
  mundo.pedidos.filter((p) => p.url.includes("/following/") && !p.url.includes("max_id")).length;

test("mapeamento seguinte completa os pulados com uma leitura só", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 60), seguindo: faixa(10, 210) });
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "mapear" });
  mundo.pedidos.length = 0;
  mundo.seguindo.push(pessoa(900)); // passou a seguir alguém fora da extensão
  mundo.regras.antes = paginasInstaveis(() => mundo, [["20", "21", "180", "190"]]);
  await rodar({ tipo: "mapear" });
  assert.equal(leiturasDe(mundo), 1);
  assert.equal(dados.snapshot.seguindo.length, 201);
  assert.equal(dados.snapshot.faltamSeguindo, 0);
});

test("quem deixei de seguir fora da extensão não volta pela lista anterior", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 60), seguindo: faixa(10, 210) });
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "mapear" });
  mundo.pedidos.length = 0;
  mundo.seguindo = mundo.seguindo.filter((u) => u.pk !== "50");
  mundo.regras.antes = paginasInstaveis(() => mundo, [["20", "21", "180"], ["30", "31"]]);
  await rodar({ tipo: "mapear" });
  assert.equal(leiturasDe(mundo), 2);
  assert.equal(dados.snapshot.seguindo.length, 199);
  assert.equal(dados.snapshot.seguindo.some((p) => p.id === "50"), false);
});

test("para de reler quando falta quase nada, e avisa quanto falta", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 60), seguindo: faixa(10, 1010) });
  mundo.regras.antes = paginasInstaveis(() => mundo, [["20", "21", "22", "23", "180"], ["20", "21"]]);
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "mapear" });
  assert.equal(leiturasDe(mundo), 2);
  assert.equal(dados.snapshot.faltamSeguindo, 2);
});

test("releitura recusada mantém a primeira leitura e avisa o que falta", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 60), seguindo: faixa(10, 210) });
  const paginas = paginasInstaveis(() => mundo, [["20", "180"]]);
  let inicios = 0;
  mundo.regras.antes = (caminho, init) => {
    const primeira = !new URL(mundo.pedidos.at(-1).url).searchParams.has("max_id");
    if (caminho.endsWith("/following/") && primeira) inicios += 1;
    if (inicios > 1) {
      return { status: 400, corpo: { message: "Tente novamente mais tarde" } };
    }
    return paginas(caminho, init);
  };
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "mapear" });
  assert.equal(dados.snapshot.seguindo.length, 198);
  assert.equal(dados.snapshot.faltamSeguindo, 2);
});

/** Como está hoje: consulta recusada e a rota REST de remover responde sem aplicar. */
const removerQuebrado = (caminho) =>
  consultaRecusada(caminho) || (caminho.includes("/remove_follower/") && { corpo: null });

test("remover usa o formato atual, com tokens, em uma chamada só", async () => {
  // Como o Instagram real: sem tokens ou com o X-ASBD-ID antigo, devolve HTML.
  const exigente = (caminho, init) =>
    caminho.includes("/friendships/") &&
    (init.headers["X-ASBD-ID"] !== "359341" || (init.method === "POST" && !/fb_dtsg=.+/.test(init.body))) && {
      corpo: null,
    };
  const mundo = instagramFalso({ seguidores: faixa(10, 14), regras: { antes: exigente } });
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "agir", acao: "removeFollower", conta: "1", alvos: [alvo(10), alvo(11)] });
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["ok", "ok"]);
  assert.equal(mundo.seguidores.length, 2);
  assert.equal(mundo.pedidos.filter((p) => p.metodo === "POST").length, 2);
});

test("remover sem efeito aparece como falha, com a orientação", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 14), regras: { antes: removerQuebrado } });
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "agir", acao: "removeFollower", conta: "1", alvos: [alvo(10)] });
  assert.equal(dados.op.itens[0].estado, "falhou");
  assert.match(dados.op.itens[0].nota, /à mão no site/);
});

test("remover com o formato aprendido funciona e é conferido na lista", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 14), regras: { antes: removerQuebrado } });
  const receita = {
    tipo: "graphql",
    path: "/api/graphql",
    nome: "usePolarisRemoveFollowerMutation",
    docId: "777",
    variaveis: { target_user_id: "{ID}" },
  };
  const { dados, rodar } = motorNovo(mundo, { receitas: { removeFollower: receita } });
  await rodar({ tipo: "agir", acao: "removeFollower", conta: "1", alvos: [alvo(10), alvo(11)] });
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["ok", "ok"]);
  assert.equal(mundo.seguidores.length, 2);
  const posts = mundo.pedidos.filter((p) => p.metodo === "POST");
  assert.equal(posts.length, 2);
  assert.equal(new URLSearchParams(posts[0].corpo).get("doc_id"), "777");
});

const HORA = 3600000;

test("a fila respeita os limites por hora e por dia e continua sozinha", async () => {
  const mundo = instagramFalso({ seguindo: faixa(10, 40) });
  const { dados, rodar } = motorNovo(mundo);
  const alvos = faixa(10, 40).map((p) => alvo(p.pk));
  const config = { porHora: 5, porDia: 12 };
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos, config });
  assert.match(dados.op.mensagem, /concluído: 30 confirmada/);
  const horas = dados["acoes:1"].map((a) => a.em);
  for (const [limite, janela] of [[5, HORA], [12, 24 * HORA]]) {
    for (let i = limite; i < horas.length; i += 1) assert.ok(horas[i] - horas[i - limite] >= janela);
  }
});

test("ações já feitas no dia contam no limite, e parar interrompe a espera", async () => {
  const mundo = instagramFalso({ seguindo: faixa(10, 14) });
  const agora = Date.now();
  const { dados, enviar, rodar } = motorNovo(mundo, {
    "acoes:1": [1, 2, 3].map((n) => ({ em: agora - n * 60000, acao: "unfollow", pessoa: alvo(n), estado: "ok" })).reverse(),
  });
  const fim = rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10)], config: { porHora: 3 } });
  await ate(() => dados.op?.espera === "hora");
  enviar({ tipo: "cancelar" });
  await fim;
  assert.equal(dados.op.estado, "cancelada");
  assert.equal(mundo.pedidos.length, 0);
});

test("quem foi protegido com a fila em andamento é pulado", async () => {
  const mundo = instagramFalso({ seguindo: faixa(10, 13) });
  const { dados, rodar } = motorNovo(mundo, { protegidos: { 11: alvo(11) } });
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10), alvo(11), alvo(12)] });
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["ok", "pulado", "ok"]);
  assert.deepEqual(mundo.seguindo.map((u) => u.pk), ["11"]);
});

/** Um perfil com solicitação pendente (20) e um que já aceitou (21), sem friendships/show. */
function mundoPendentes(respostaDestroy) {
  const mundo = instagramFalso({ seguindo: [pessoa(21)] });
  mundo.regras.antes = (caminho) => {
    const perfil = caminho.match(/^\/u(\d+)\/$/);
    if (perfil) return { corpo: `{"id":"999","username":"outro"}{"pk":"${perfil[1]}","username":"u${perfil[1]}"}` };
    if (caminho.includes("/destroy/")) return { corpo: respostaDestroy };
    return consultaRecusada(caminho);
  };
  return mundo;
}
const semId = (pk) => ({ id: null, username: `u${pk}` });
const posts = (mundo) => mundo.pedidos.filter((p) => p.metodo === "POST").map((p) => new URL(p.url).pathname);

test("cancela a solicitação pendente e nunca deixa de seguir quem já aceitou", async () => {
  const mundo = mundoPendentes({ friendship_status: { following: false, outgoing_request: false }, status: "ok" });
  const { dados, rodar } = motorNovo(mundo, { "pendentes:1": [semId(20), semId(21)] });
  await rodar({ tipo: "agir", acao: "cancelRequest", conta: "1", alvos: [semId(20), semId(21)] });
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["ok", "pulado"]);
  assert.deepEqual(posts(mundo), ["/api/v1/friendships/destroy/20/"]);
  assert.deepEqual(dados["pendentes:1"], []);
  assert.equal(dados["uso:1"].length, 1);
});

test("sem saber se a solicitação foi aceita, não envia nada", async () => {
  const mundo = mundoPendentes({ status: "ok" });
  const regras = mundo.regras.antes;
  mundo.regras.antes = (caminho) =>
    caminho.includes("/following/") ? { status: 400, corpo: {} } : regras(caminho);
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "agir", acao: "cancelRequest", conta: "1", alvos: [semId(20)] });
  assert.equal(dados.op.itens[0].estado, "incerto");
  assert.deepEqual(posts(mundo), []);
});

test("cancelamento sem confirmação aparece como não verificado", async () => {
  const mundo = mundoPendentes({ status: "ok" });
  const { dados, rodar } = motorNovo(mundo, { "pendentes:1": [semId(20)] });
  await rodar({ tipo: "agir", acao: "cancelRequest", conta: "1", alvos: [semId(20)] });
  assert.equal(dados.op.itens[0].estado, "incerto");
  assert.equal(dados["pendentes:1"].length, 1);
});

test("conta que já estava no estado desejado não gasta o limite", async () => {
  const mundo = instagramFalso({ seguindo: faixa(12, 13) });
  const { dados, rodar } = motorNovo(mundo);
  const config = { porHora: 1 };
  const alvos = [alvo(10), alvo(11), alvo(12)];
  const inicio = Date.now();
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos, config });
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["ok", "ok", "ok"]);
  assert.equal(dados["uso:1"].length, 1);
  assert.ok(dados.op.fim - inicio < HORA);
});

const bloqueia = (_caminho, init) =>
  init.method === "POST" && { status: 400, corpo: { message: "feedback_required" } };

test("depois de um bloqueio, o cuidadoso recusa por 48 horas e o livre segue", async () => {
  const mundo = instagramFalso({ seguindo: faixa(10, 14), regras: { antes: bloqueia } });
  const { dados, rodar } = motorNovo(mundo);
  const lote = (travar) =>
    rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10), alvo(11)], config: { travar } });
  await lote(true);
  assert.ok(dados["bloqueio:1"].em);
  mundo.regras.antes = null;
  mundo.pedidos.length = 0;

  await lote(true);
  assert.equal(dados.op.estado, "erro");
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["pendente", "pendente"]);
  assert.equal(mundo.pedidos.length, 0);

  await lote(false);
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["ok", "ok"]);
  dados["bloqueio:1"].em -= 49 * HORA;
  mundo.seguindo = faixa(10, 14);
  await lote(true);
  assert.equal(dados.op.estado, "concluida");
});

test("a fila grava só o essencial, mas as ações guardam a pessoa completa", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 11) });
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "mapear" });
  const completa = { ...alvo(10), nome: "Ana", foto: "https://x/f.jpg", privada: false, verificada: false };
  await rodar({ tipo: "agir", acao: "follow", conta: "1", alvos: [completa] });
  assert.deepEqual(Object.keys(dados.op.itens[0]).sort(), ["estado", "id", "nota", "username"]);
  assert.deepEqual(dados["acoes:1"][0].pessoa, completa);
  assert.deepEqual(dados.snapshot.seguindo, [completa]);
});

test("o ícone mostra quantas faltam e avisa quando a fila para por bloqueio", async () => {
  const mundo = instagramFalso({ seguindo: faixa(10, 14) });
  const { rodar, selos } = motorNovo(mundo);
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10), alvo(11)] });
  assert.deepEqual(selos, [2, 1, 0]);
  mundo.regras.antes = bloqueia;
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(12), alvo(13)] });
  assert.deepEqual(selos.slice(3), [2, "!"]);
});

test("reconhece o bloqueio do Instagram em qualquer formato e liga a trava", async () => {
  const titulo = { message: "feedback_required", spam: true, feedback_title: "Try Again Later", status: "fail" };
  const casos = [[400, titulo], [200, titulo], [200, { errors: [{ message: "feedback_required" }] }]];
  for (const [status, corpo] of casos) {
    for (const acao of ["unfollow", "removeFollower"]) {
      const antes = (_c, init) => init.method === "POST" && { status, corpo };
      const mundo = instagramFalso({ seguindo: faixa(10, 14), seguidores: faixa(10, 14), regras: { antes } });
      const { dados, rodar } = motorNovo(mundo);
      await rodar({ tipo: "agir", acao, conta: "1", alvos: [alvo(10), alvo(11)] });
      assert.ok(dados["bloqueio:1"], `${acao} ${status}`);
      assert.deepEqual(dados.op.itens.map((i) => i.estado), ["falhou", "pendente"]);
    }
  }
});

test("chegar ao limite escolhido só pausa a fila, sem ligar a trava", async () => {
  const { dados, rodar } = motorNovo(instagramFalso({ seguindo: faixa(10, 14) }));
  const config = { porHora: 1, travar: true };
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10), alvo(11)], config });
  assert.equal(dados.op.estado, "concluida");
  assert.equal(dados["bloqueio:1"], undefined);
});

test("duas falhas por erro param o lote com o motivo certo, sem falar em bloqueio", async () => {
  const antes = (_c, init) => init.method === "POST" && { status: 500, corpo: { message: "erro interno" } };
  const { dados, rodar } = motorNovo(instagramFalso({ seguindo: faixa(10, 14), regras: { antes } }));
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10), alvo(11), alvo(12)] });
  assert.equal(dados.op.estado, "erro");
  assert.match(dados.op.mensagem, /duas contas seguidas falharam.*HTTP 500/);
  assert.doesNotMatch(dados.op.mensagem, /bloqueio/);
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["falhou", "falhou", "pendente"]);
  assert.equal(dados["bloqueio:1"], undefined);
});

test("ações aceitas e não aplicadas indicam um possível bloqueio silencioso", async () => {
  const antes = (_c, init) => init.method === "POST" && { status: 200, corpo: { status: "ok" } };
  const { dados, rodar } = motorNovo(instagramFalso({ seguindo: faixa(10, 14), regras: { antes } }));
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10), alvo(11), alvo(12)] });
  assert.match(dados.op.mensagem, /silencioso.*48 horas/);
  assert.equal(dados.op.itens[2].estado, "pendente");
});

// O que o Instagram responde quando recusa a consulta, mas ainda aceita as ações.
const RECUSA = { message: "feedback_required", feedback_title: "Tente novamente mais tarde", spam: true, status: "fail" };

test("consulta recusada com feedback_required não é bloqueio: a ação segue", async () => {
  for (const status of [400, 200]) {
    for (const [acao, lista] of [["removeFollower", "seguidores"], ["unfollow", "seguindo"]]) {
      const mundo = instagramFalso({ seguindo: faixa(10, 14), seguidores: faixa(10, 14) });
      mundo.regras.antes = (caminho) => caminho.includes("/friendships/show/") && { status, corpo: RECUSA };
      const { dados, rodar } = motorNovo(mundo);
      await rodar({ tipo: "agir", acao, conta: "1", alvos: [alvo(10), alvo(11)], config: { travar: true } });
      assert.deepEqual(dados.op.itens.map((i) => i.estado), ["ok", "ok"], `${acao} ${status}`);
      assert.deepEqual(mundo[lista].map((u) => u.pk), ["12", "13"]);
      assert.equal(dados["bloqueio:1"], undefined);
    }
  }
});

test("bloqueio da própria ação continua parando, e o registro mostra a resposta", async () => {
  const mundo = instagramFalso({ seguidores: faixa(10, 14) });
  mundo.regras.antes = (caminho, init) =>
    (init.method === "POST" || caminho.includes("/friendships/show/")) && { status: 400, corpo: RECUSA };
  const { dados, rodar } = motorNovo(mundo);
  await rodar({ tipo: "agir", acao: "removeFollower", conta: "1", alvos: [alvo(10), alvo(11)] });
  assert.deepEqual(dados.op.itens.map((i) => i.estado), ["falhou", "pendente"]);
  assert.equal(dados["bloqueio:1"].acao, "removeFollower");
  assert.ok(dados.log.some((l) => l.texto.includes("HTTP 400 — Tente novamente mais tarde")));
});

test("bloqueio anotado pela versão antiga, sem a ação, não trava", async () => {
  const mundo = instagramFalso({ seguindo: faixa(10, 14) });
  const { dados, rodar } = motorNovo(mundo, { "bloqueio:1": { em: Date.now(), motivo: "x" } });
  await rodar({ tipo: "agir", acao: "unfollow", conta: "1", alvos: [alvo(10)], config: { travar: true } });
  assert.equal(dados.op.itens[0].estado, "ok");
});
