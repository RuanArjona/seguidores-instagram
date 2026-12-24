import assert from "node:assert/strict";
import test from "node:test";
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
