import assert from "node:assert/strict";
import test from "node:test";
import { lerCorpo, reconhecer } from "../extensao/aprender.js";

const G = "https://www.instagram.com/api/graphql";
const campos = (nome, variaveis) => ({
  fb_dtsg: "SEGREDO",
  lsd: "SEGREDO",
  fb_api_req_friendly_name: nome,
  doc_id: "123",
  variables: JSON.stringify(variaveis),
});

test("reconhece mutações e não guarda tokens", () => {
  const { acao, receita } = reconhecer(
    G,
    campos("usePolarisRemoveFollowerMutation", { target_user_id: "555", viewer_id: "1000", nav: "x" }),
    "1000"
  );
  assert.equal(acao, "removeFollower");
  assert.deepEqual(receita.variaveis, { target_user_id: "{ID}", viewer_id: "1000", nav: "x" });
  assert.doesNotMatch(JSON.stringify(receita), /SEGREDO/);
  assert.equal(reconhecer(G, campos("usePolarisFollowMutation", { target_user_id: "555" })).acao, "follow");
  assert.equal(reconhecer(G, campos("usePolarisUnfollowMutation", { input: { user_id: "555" } })).acao, "unfollow");
});

test("ignora consultas e aponta mutações desconhecidas", () => {
  assert.equal(reconhecer(G, campos("PolarisFollowersListQuery", { id: "555" })), null);
  assert.equal(reconhecer(G, campos("PolarisLikeMutation", { id: "555" })), null);
  assert.deepEqual(reconhecer(G, campos("PolarisFriendRemovalMutation", { id: "555" })), {
    desconhecida: "PolarisFriendRemovalMutation",
  });
});

test("reconhece rota REST e marca os tokens necessários", () => {
  const url = "https://www.instagram.com/api/v1/web/friendships/555/remove_follower/";
  const { acao, receita } = reconhecer(url, { user_id: "555", jazoest: "SEGREDO" });
  assert.equal(acao, "removeFollower");
  assert.equal(receita.path, "/api/v1/web/friendships/{ID}/remove_follower/");
  assert.deepEqual(receita.corpo, { user_id: "{ID}" });
  assert.deepEqual([receita.dtsg, receita.jazoest], [false, true]);
});

test("lê o corpo nos dois formatos do navegador", () => {
  assert.deepEqual(lerCorpo({ formData: { a: ["1"] } }), { a: "1" });
  assert.deepEqual(lerCorpo({ raw: [{ bytes: new TextEncoder().encode("a=1&b=2") }] }), { a: "1", b: "2" });
  assert.deepEqual(lerCorpo(undefined), {});
});
