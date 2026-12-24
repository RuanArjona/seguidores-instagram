import assert from "node:assert/strict";
import test from "node:test";
import { faixas } from "../extensao/app/js/marca.js";
import * as m from "../extensao/app/js/modelo.js";

const p = (id, extra) => ({ id: String(id), username: `u${id}`, nome: `Zé ${id}`, ...extra });

test("relaciona as duas listas", () => {
  const mapa = m.relacionar([p(1), p(2)], [p(2), p(3)]);
  assert.deepEqual(
    [...mapa.values()].map((x) => [x.id, x.sigo, x.meSegue]).sort(),
    [["1", false, true], ["2", true, true], ["3", true, false]]
  );
});

test("quem saiu e voltou não aparece como perdido", () => {
  const mapa = m.relacionar([p(1)], [p(2)]);
  const historico = [{ em: 1, perdidos: [p(1), p(2)], ganhos: [] }, { em: 2, perdidos: [], ganhos: [p(1)] }];
  assert.deepEqual(m.mudancas(historico, "perdidos", mapa).map((x) => [x.id, x.sigo]), [["2", true]]);
  assert.deepEqual(m.mudancas(historico, "ganhos", mapa).map((x) => x.id), ["1"]);
});

test("protegidos ficam fora de ações que removem", () => {
  const lista = [p(1, { sigo: true, meSegue: true }), p(2, { sigo: true, meSegue: true })];
  assert.deepEqual(m.elegiveis(lista, "unfollow", { 1: {} }).map((x) => x.id), ["2"]);
  assert.deepEqual(m.elegiveis(lista, "removeFollower", { 1: {} }).map((x) => x.id), ["2"]);
  assert.equal(m.elegiveis(lista, "follow", {}).length, 0);
});

test("busca ignora acentos e @", () => {
  assert.equal(m.filtrar([p(1)], { busca: "ze" }).length, 1);
  assert.equal(m.filtrar([p(1)], { busca: "@u1" }).length, 1);
});

test("lê os dois formatos do export e ignora outros arquivos", () => {
  const saida = m.lerExport([
    { nome: "followers_1.json", texto: JSON.stringify([{ title: "", string_list_data: [{ value: "Ana", href: "https://www.instagram.com/ana", timestamp: 1700000000 }] }]) },
    { nome: "following.json", texto: JSON.stringify({ relationships_following: [{ title: "bia", string_list_data: [{ href: "https://www.instagram.com/_u/bia", timestamp: 1700000000 }] }] }) },
    { nome: "pending_follow_requests.json", texto: JSON.stringify({ relationships_follow_requests_sent: [{ string_list_data: [{ value: "x" }] }] }) },
  ]);
  assert.deepEqual(saida.seguidores.map((x) => x.username), ["ana"]);
  assert.deepEqual(saida.seguindo.map((x) => x.username), ["bia"]);
  assert.deepEqual(saida.ignorados, ["pending_follow_requests.json"]);
  assert.throws(() => m.lerExport([{ nome: "following.json", texto: "[]" }]), /followers_1/);
});

test("CSV não deixa um nome virar fórmula", () => {
  assert.match(m.gerarCsv([p(1, { nome: '=HYPERLINK("x")' })]), /"'=HYPERLINK\(""x""\)"/);
});

test("filtros de grupos diferentes se somam e do mesmo grupo se substituem", () => {
  const lista = [
    p(1, { privada: true, verificada: false }),
    p(2, { privada: true, verificada: true }),
    p(3, { privada: false, verificada: false }),
  ];
  const ids = (ativos) => m.filtrar(lista, { ativos }).map((x) => x.id);
  let ativos = m.adicionarFiltro([], "privadas");
  assert.deepEqual(ids(ativos), ["1", "2"]);
  ativos = m.adicionarFiltro(ativos, "naoVerificadas");
  assert.deepEqual(ids(ativos), ["1"]);
  ativos = m.adicionarFiltro(ativos, "publicas");
  assert.deepEqual(ativos, ["naoVerificadas", "publicas"]);
  assert.deepEqual(ids(ativos), ["3"]);
});

test("reconhece a silhueta padrão pela repetição", () => {
  const com = (n) => ({ username: `u${n}`, foto: `https://x.fbcdn.net/v/${n}_${n}00_1_n.jpg?a=1` });
  const lista = [com(7), com(7), com(7), com(8), com(9), com(9), { username: "x", foto: null }];
  const padroes = m.imagensPadrao(lista);
  assert.deepEqual(
    lista.map((p) => m.marcarFoto(p, padroes).semFoto),
    [true, true, true, false, false, false, undefined]
  );
});

test("backup dos protegidos vai e volta, e recusa outros arquivos", () => {
  const protegidos = { 10: { id: "10", username: "ana", nome: "Ana", foto: "https://x" }, bia: { id: null, username: "bia", nome: null } };
  assert.deepEqual(m.lerBackup(m.gerarBackup(protegidos)), {
    10: { id: "10", username: "ana", nome: "Ana" },
    bia: { id: null, username: "bia", nome: null },
  });
  assert.throws(() => m.lerBackup("[]"), /não é um backup/);
  assert.throws(() => m.lerBackup("oi"), /não é um backup/);
});

test("lê as solicitações pendentes nos dois formatos", () => {
  const novo = [
    { timestamp: 5, label_values: [{ label: "Nome", value: "Ana" }, { label: "Nome de usuÃ¡rio", value: "ana.p" }] },
    { timestamp: 6, label_values: [{ label: "URL", href: "https://www.instagram.com/_u/Bia" }] },
    { timestamp: 7, label_values: [{ label: "Nome", value: "Caio" }] },
  ];
  assert.deepEqual(m.lerPendentes(JSON.stringify(novo)).map((p) => [p.username, p.desde]), [["ana.p", 5000], ["bia", 6000]]);
  const antigo = { relationships_follow_requests_sent: [{ title: "", string_list_data: [{ href: "https://www.instagram.com/ana", value: "ana", timestamp: 5 }] }] };
  assert.deepEqual(m.lerPendentes(JSON.stringify(antigo)).map((p) => p.username), ["ana"]);
  assert.throws(() => m.lerPendentes('{"relationships_following":[]}'), /não reconhecido/);
});

test("a previsão considera os limites e o que já foi feito", () => {
  const ritmo = m.ritmoDe(m.completarAjustes());
  const horas = (total, limites, usos) => m.previsao(total, { ...ritmo, ...limites }, usos, 1e12) / 3600000;
  assert.ok(horas(20, { porHora: 20, porDia: 60 }) < 0.2);
  assert.ok(Math.abs(horas(100, { porHora: 20, porDia: 60 }) - 25) < 1.5);
  assert.ok(horas(1, { porHora: 1, porDia: 0 }, [1e12 - 60000]) > 0.9);
  assert.equal(m.textoDuracao(25 * 3600000), "cerca de 25 horas");
  assert.equal(m.textoDuracao(72 * 3600000), "cerca de 3 dias");
});

test("as faixas do gráfico seguem a proporção e alinham quem está nas duas", () => {
  const { seguindo, seguidores } = faixas({ seguindo: 150, seguidores: 80, mutuos: 30 });
  assert.deepEqual(seguindo, { inicio: 0, largura: 75 });
  assert.deepEqual(seguidores, { inicio: 60, largura: 40 });
  assert.deepEqual(faixas({ seguindo: 0, seguidores: 0, mutuos: 0 }).seguidores, { inicio: 0, largura: 0 });
});

test("ajustes: começa no cuidadoso e preserva limites que a pessoa já tinha mudado", () => {
  assert.equal(m.completarAjustes().modo, "cuidadoso");
  assert.equal(m.completarAjustes({ porHora: 20, porDia: 60, tema: "escuro" }).modo, "cuidadoso");
  const antigo = m.completarAjustes({ porHora: 50, porDia: 0 });
  assert.equal(antigo.modo, "livre");
  assert.deepEqual([antigo.livre.porHora, antigo.livre.porDia], [50, 0]);
});

test("modo livre usa o que a pessoa definiu; o cuidadoso ignora", () => {
  const livre = m.limparRitmo({ porHora: "0", porDia: "500", de: "9", ate: "2", cada: "0", pausa: "-5" });
  assert.deepEqual(livre, { porHora: 0, porDia: 500, de: 2, ate: 9, cada: 0, pausa: 0 });
  assert.equal(m.limparRitmo({ ...livre, de: 0, ate: 0 }).de, 1);
  assert.deepEqual(m.ritmoDe({ modo: "livre", livre }), {
    porHora: 0, porDia: 500, minDelay: 2000, maxDelay: 9000, restEvery: 0, restFor: 0, travar: false,
  });
  assert.equal(m.ritmoDe({ modo: "cuidadoso", livre }).porHora, 20);
  assert.equal(m.ritmoDe({ modo: "cuidadoso", livre }).travar, true);
});

test("a previsão é rápida mesmo com 10 mil contas", () => {
  const inicio = performance.now();
  const ritmo = m.ritmoDe({ modo: "livre", livre: m.limparRitmo({ porHora: 100, porDia: 1000 }) });
  assert.ok(m.previsao(10000, ritmo, [], 1e12) > 8 * 24 * 3600000);
  assert.ok(performance.now() - inicio < 1500);
});

test("ordena nos dois sentidos e deixa quem não tem data no fim", () => {
  const lista = [p(1, { username: "bia", nome: "Érica", em: 2 }), p(2, { username: "ana", nome: "Zeca" }), p(3, { username: "caio", nome: "Davi", desde: 5 })];
  const ids = (ordem) => m.filtrar(lista, { ordem }).map((x) => x.id).join("");
  assert.deepEqual(
    ["original", "inversa", "usuario", "usuarioZa", "nome", "nomeZa", "recentes", "antigas"].map(ids),
    ["123", "321", "213", "312", "312", "213", "312", "132"]
  );
  assert.equal(lista[0].id, "1"); // a lista recebida não muda
});

test("cada lista oferece só os filtros e as ordens que servem a ela", () => {
  const grupos = (...args) => [...new Set(m.filtrosDe(...args).map((id) => m.FILTROS[id].grupo))];
  const perfil = ["Privacidade", "Verificação", "Foto de perfil"];
  assert.deepEqual(grupos("naoMeSeguem"), perfil);
  assert.deepEqual(grupos("feitas"), ["Ação", "Resultado", "Período", ...perfil]);
  assert.deepEqual(grupos("pendentes"), ["Período", ...perfil]);
  assert.deepEqual(grupos("seguindo"), ["Relação", "Proteção", ...perfil]);
  assert.deepEqual(grupos("seguindo", true), ["Período", "Relação"]);
  assert.equal(m.ordensDe("seguindo")[0], "original");
  assert.equal(m.ordensDe("feitas")[0], "recentes");
  assert.equal(m.ordensDe("protegidos")[0], "usuario");
});

test("filtra por período, proteção e resultado", () => {
  const dia = 86400000;
  const agora = 100 * dia;
  const lista = [
    p(1, { em: agora - dia / 2, acao: "unfollow", resultado: "ok" }),
    p(2, { em: agora - 5 * dia, acao: "follow", resultado: "falhou" }),
    p(3, { desde: agora - 40 * dia }),
    p(4),
  ];
  const ids = (...ativos) => m.filtrar(lista, { ativos, agora, protegidos: { 2: {} } }).map((x) => x.id).join("");
  assert.deepEqual([ids("dia"), ids("semana"), ids("mes"), ids("antigas")], ["1", "12", "12", "3"]);
  assert.deepEqual([ids("protegidas"), ids("naoProtegidas")], ["2", "134"]);
  assert.deepEqual([ids("falhas"), ids("semana", "acaoDeixar")], ["2", "1"]);
});

test("CSV das ações feitas leva o resultado e a data", () => {
  const csv = m.gerarCsvFeitas([p(1, { titulo: "Seguiu", nota: null, data: "24/12/2026, 18:00" })]);
  assert.match(csv, /"u1";"Zé 1";"Seguiu";"";"24\/12\/2026, 18:00";"https/);
});

test("explica na prática o que cada ritmo faz", () => {
  const explicar = (livre) => m.explicarRitmo(m.ritmoDe({ modo: "livre", livre: m.limparRitmo(livre) }));
  assert.match(explicar(m.CUIDADOSO), /^As primeiras 20 saem em cerca de \d minutos\. .*limite da hora/);
  assert.match(explicar({ ...m.CUIDADOSO, porHora: 0 }), /^As primeiras 60 .*limite do dia/);
  assert.match(explicar({ ...m.CUIDADOSO, porHora: 1000, porDia: 0 }), /abaixo do seu limite/);
  assert.match(explicar({ ...m.CUIDADOSO, porHora: 0, porDia: 0 }), /^Sem limites/);
  const tempo = (nome) => m.previsao(100, m.ritmoDe({ modo: "livre", livre: m.SUGESTOES[nome] }), [], 0);
  const tempos = Object.keys(m.SUGESTOES).map(tempo);
  assert.deepEqual(tempos, [...tempos].sort((a, b) => b - a)); // do mais lento ao mais rápido
});
