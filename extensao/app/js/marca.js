// A marca: um S feito de duas setas. A de cima vai (eu sigo), a de baixo volta
// (me seguem). Os ícones de relação e o gráfico usam o mesmo par.

const SVG = "http://www.w3.org/2000/svg";

const IDA = "M4 4.5h17m-3-3 3 3-3 3";
const VOLTA = "M22 11.5H5m3-3-3 3 3 3";
const SO_IDA = "M4 8h18m-4.5-4.5L22 8l-4.5 4.5";
const SO_VOLTA = "M22 8H4m4.5-4.5L4 8l4.5 4.5";

/** Traços de cada ícone: [caminho, classes]. */
const DESENHOS = {
  naoMeSeguem: [[IDA, "eu"], [VOLTA, ""]],
  naoSigo: [[IDA, ""], [VOLTA, "eles"]],
  mutuos: [[IDA, "nos"], [VOLTA, "nos"]],
  seguidores: [[SO_VOLTA, "eles"]],
  seguindo: [[SO_IDA, "eu"]],
  perdidos: [["M22 8H4m4.5-4.5L4 8l4.5 4.5", ""], ["m13 3.5 6 9", "perda"]],
  novos: [["M13 8H3m4-4L3 8l4 4M20 4.5v7M16.5 8h7", "eles"]],
  pendentes: [["M4 8h2m3 0h2m3 0h2", "eu"], ["m17.5 3.5 4.5 4.5-4.5 4.5", "eu"]],
  protegidos: [["M13 1.5 18.5 3.5v4c0 3.4-2.2 5.8-5.5 7-3.3-1.2-5.5-3.6-5.5-7v-4Z", "neutro"]],
  feitas: [["m7 8.5 4 4 8-9", "neutro"]],
  ok: [["m7 8.5 4 4 8-9", "certo"]],
  falhou: [["m9 4 8 8m0-8-8 8", "perda"]],
  incerto: [["M13 2.5v6.5m0 4.2v.1", "duvida"]],
  pulado: [["M7 8h12", "neutro"]],
  nenhuma: [[IDA, ""], [VOLTA, ""]],
};

/** Ícone de uma relação ou tela. Seta apagada: aquele lado não segue. */
export function glifo(tipo) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 26 16");
  svg.setAttribute("class", "glifo");
  svg.setAttribute("aria-hidden", "true");
  for (const [d, classe] of DESENHOS[tipo]) {
    const traco = document.createElementNS(SVG, "path");
    traco.setAttribute("d", d);
    traco.setAttribute("class", `traco ${classe}`);
    svg.append(traco);
  }
  return svg;
}

/**
 * Duas faixas na mesma escala: em cima quem eu sigo, embaixo quem me segue.
 * O trecho em comum fica alinhado nas duas. Valores em % da largura.
 */
export function faixas({ seguindo, seguidores, mutuos }) {
  const total = seguindo + seguidores - mutuos;
  const parte = (n) => (total ? (n / total) * 100 : 0);
  return {
    seguindo: { inicio: 0, largura: parte(seguindo) },
    seguidores: { inicio: parte(seguindo - mutuos), largura: parte(seguidores) },
  };
}
