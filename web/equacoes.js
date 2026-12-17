"use strict";
// Tipografia matemática offline (sem dependências externas):
// renderiza funções de transferência G(s), G(z) e C(z) com barra de fração real,
// variáveis em itálico matemático, expoentes/subscritos nativos e texto copiável.
(() => {
  function tag(nome, cls, texto) {
    const n = document.createElement(nome);
    if (cls) n.className = cls;
    if (texto !== undefined && texto !== null) n.textContent = String(texto);
    return n;
  }

  const txt = s => document.createTextNode(String(s));
  const sr = s => tag("span", "m-sr", s);
  const op = s => tag("span", "m-op", s);
  const dot = () => tag("span", "m-dot", "·");

  function vSub(simbolo, subscrito) {
    const frag = document.createDocumentFragment();
    frag.append(tag("var", null, simbolo));
    if (subscrito !== undefined && subscrito !== null && subscrito !== "") {
      frag.append(tag("sub", null, subscrito));
    }
    return frag;
  }

  function fmtMag(v, dig = 4) {
    if (!Number.isFinite(v)) return { mantissa: "0", exp: null };
    const av = Math.abs(v);
    if (av === 0) return { mantissa: "0", exp: null };
    if (av >= 1e-3 && av < 1e5) return { mantissa: String(Number(av.toPrecision(dig))), exp: null };
    const [m, e] = av.toExponential(Math.max(1, dig - 1)).split("e");
    return { mantissa: String(Number(m)), exp: Number(e) };
  }

  function nodoMag(v, dig = 4) {
    const { mantissa, exp } = fmtMag(v, dig);
    const frag = document.createDocumentFragment();
    frag.append(tag("span", "m-num-lit", mantissa));
    if (exp !== null) {
      frag.append(op(" × "), tag("span", "m-num-lit", "10"), sr("^("));
      frag.append(tag("sup", null, (exp < 0 ? "−" : "") + Math.abs(exp)), sr(")"));
    }
    return { frag, ehUm: exp === null && mantissa === "1" };
  }

  function zPot(expoente) {
    const frag = document.createDocumentFragment();
    if (expoente === 0) return frag;
    frag.append(tag("var", null, "z"));
    if (expoente === 1) return frag;
    const str = expoente < 0 ? "−" + Math.abs(expoente) : String(expoente);
    frag.append(sr("^("), tag("sup", null, str), sr(")"));
    return frag;
  }

  function frac(numNode, denNode) {
    const box = tag("span", "m-frac");
    const num = tag("span", "m-num");
    const den = tag("span", "m-den");
    num.append(numNode);
    den.append(denNode);
    box.append(sr("("), num, sr(") / ("), den, sr(")"));
    return box;
  }

  function polinomio(termos, dig = 4) {
    const frag = document.createDocumentFragment();
    let primeiro = true;
    for (const t of termos) {
      if (!t || !Number.isFinite(t.coef) || Math.abs(t.coef) < 1e-12) continue;
      const neg = t.coef < 0;
      const temVar = typeof t.criarVar === "function";
      const { frag: magFrag, ehUm } = nodoMag(t.coef, t.dig || dig);
      const termo = tag("span", "m-termo");
      if (primeiro) {
        if (neg) termo.append(txt("−"));
        primeiro = false;
      } else {
        termo.append(op(neg ? " − " : " + "));
      }
      if (temVar) {
        if (!ehUm) termo.append(magFrag, dot());
        termo.append(t.criarVar());
      } else {
        termo.append(magFrag);
      }
      frag.append(termo);
    }
    if (primeiro) frag.append(tag("span", "m-num-lit", "0"));
    return frag;
  }

  function lhsFunc(fn, arg) {
    const s = tag("span", "m-lhs");
    s.append(tag("var", null, fn), txt("("), tag("var", null, arg), txt(")"), op(" = "));
    return s;
  }

  function metaTs(Ts, fmtPt) {
    const m = tag("span", "m-meta");
    const val = typeof fmtPt === "function" ? fmtPt(Ts, 3) : Number(Ts).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
    m.append(sr("   ["), vSub("T", "s"), txt(" = " + val + " s"), sr("]"));
    return m;
  }

  function gs(K, tau, L, textoPlano) {
    const eq = tag("span", "m-eq");
    if (textoPlano) eq.title = textoPlano;
    const numFrag = document.createDocumentFragment();
    numFrag.append(nodoMag(K, 4).frag);
    if (Number.isFinite(L) && L > 0) {
      const supNode = tag("sup");
      supNode.append(txt("−"), nodoMag(L, 4).frag, tag("var", null, "s"));
      numFrag.append(dot(), tag("var", null, "e"), sr("^("), supNode, sr(")"));
    }
    const denFrag = document.createDocumentFragment();
    const { frag: tauFrag, ehUm } = nodoMag(tau, 4);
    if (!ehUm) denFrag.append(tauFrag);
    denFrag.append(tag("var", null, "s"), op(" + "), tag("span", "m-num-lit", "1"));
    eq.append(lhsFunc("G", "s"), frac(numFrag, denFrag));
    return eq;
  }

  function gzZOH(z, textoPlano, fmtPt) {
    const linha = tag("span", "m-linha-meta");
    const eq = tag("span", "m-eq");
    if (textoPlano) eq.title = textoPlano;
    const numFrag = polinomio([{ coef: z.b1, dig: 4, criarVar: () => zPot(-z.nk) }]);
    const denFrag = polinomio([
      { coef: 1, dig: 4 },
      { coef: z.a1, dig: 4, criarVar: () => zPot(-1) }
    ]);
    eq.append(lhsFunc("G", "z"), frac(numFrag, denFrag));
    linha.append(eq);
    if (Number.isFinite(z.Ts)) linha.append(metaTs(z.Ts, fmtPt));
    return linha;
  }

  function cz(q0, q1, Ts, textoPlano, fmtPt) {
    const eq = tag("span", "m-eq");
    if (textoPlano) eq.title = textoPlano;
    const numFrag = polinomio([
      { coef: q0, dig: 5 },
      { coef: q1, dig: 5, criarVar: () => zPot(-1) }
    ]);
    const denFrag = polinomio([
      { coef: 1, dig: 5 },
      { coef: -1, dig: 5, criarVar: () => zPot(-1) }
    ]);
    eq.append(lhsFunc("C", "z"), frac(numFrag, denFrag));
    if (!Number.isFinite(Ts)) return eq;
    const linha = tag("span", "m-linha-meta");
    linha.append(eq, metaTs(Ts, fmtPt));
    return linha;
  }

  function gzPolinomios(a, b, nk, modo, textoPlano) {
    if (!Array.isArray(a) || !Array.isArray(b) || !a.length || !b.length) {
      return tag("span", "m-eq", textoPlano || "—");
    }
    const na = a.length, nb = b.length, d = Math.max(0, (nk || 1) - 1);
    const eq = tag("span", "m-eq");
    if (textoPlano) eq.title = textoPlano;

    let numTermos = [], denTermos = [];
    if (modo === "pos") {
      for (let j = 0; j < nb; ++j) {
        const exp = na - 1 - j;
        numTermos.push({ coef: b[j], criarVar: exp > 0 ? () => zPot(exp) : null });
      }
      denTermos.push({ coef: 1, criarVar: () => zPot(na) });
      for (let i = 0; i < na; ++i) {
        const exp = na - 1 - i;
        denTermos.push({ coef: a[i], criarVar: exp > 0 ? () => zPot(exp) : null });
      }
    } else {
      for (let j = 0; j < nb; ++j) {
        numTermos.push({ coef: b[j], criarVar: () => zPot(-(j + 1)) });
      }
      denTermos.push({ coef: 1 });
      for (let i = 0; i < na; ++i) {
        denTermos.push({ coef: a[i], criarVar: () => zPot(-(i + 1)) });
      }
    }

    eq.append(lhsFunc("G", "z"), frac(polinomio(numTermos, 4), polinomio(denTermos, 4)));
    if (d > 0) {
      const atr = tag("span", "m-atraso");
      atr.append(op(" · "), zPot(-d));
      eq.append(atr);
    }
    return eq;
  }

  function sinalAtrasado(simbolo, atraso) {
    const s = tag("span", "m-sig");
    s.append(tag("var", null, simbolo), txt("["), tag("var", null, "k"), txt("−" + atraso + "]"));
    return s;
  }

  function eqDiferencas(a, b, nk, u0, y0, textoPlano) {
    if (!Array.isArray(a) || !Array.isArray(b) || !a.length || !b.length) {
      return tag("span", "m-eq", textoPlano || "—");
    }
    const eq = tag("span", "m-eq m-wrap");
    if (textoPlano) eq.title = textoPlano;
    const lhs = tag("span", "m-lhs");
    lhs.append(tag("var", null, "y"), txt("["), tag("var", null, "k"), txt("]"), op(" = "));

    const termos = [];
    for (let i = 0; i < a.length; ++i) {
      const idx = i + 1;
      termos.push({ coef: -a[i], criarVar: () => sinalAtrasado("y", idx) });
    }
    for (let j = 0; j < b.length; ++j) {
      const idx = (nk || 1) + j;
      termos.push({ coef: b[j], criarVar: () => sinalAtrasado("u", idx) });
    }
    const sumA = a.reduce((s, v) => s + v, 0);
    const sumB = b.reduce((s, v) => s + v, 0);
    const c0 = (Number(y0) || 0) * (1 + sumA) - (Number(u0) || 0) * sumB;
    if (Math.abs(c0) > 1e-4) termos.push({ coef: c0 });

    eq.append(lhs, polinomio(termos, 4));
    return eq;
  }

  function sintoniaDica(tipo, comFiltro) {
    const frag = document.createDocumentFragment();
    if (comFiltro) {
      frag.append(txt("Com filtro digital ("), vSub("τ", "f"), txt("): "), tag("var", null, "λ"), txt(" = máx("));
      if (tipo === "conservadora") {
        frag.append(txt("2,2 s; 3"), vSub("τ", "eq"), txt("; 3"), vSub("L", "eq"), txt("). Muito suave, sem bater nos limites de PWM."));
      } else if (tipo === "rapida") {
        frag.append(txt("0,6 s; 1,2"), vSub("τ", "eq"), txt("; 2"), vSub("L", "eq"), txt("). Resposta mais viva mantendo o amortecimento do filtro."));
      } else {
        frag.append(txt("1,2 s; 2"), vSub("τ", "eq"), txt("; 3"), vSub("L", "eq"), txt("). Mesma regra SIMC + Skogestad do Uno no Modo 2."));
      }
      return frag;
    }
    frag.append(tag("var", null, "λ"), txt(" = máx("));
    if (tipo === "conservadora") {
      frag.append(txt("2"), tag("var", null, "τ"), txt(", 3"), tag("var", null, "L"), txt("). Resposta lenta, pouco esforço, robusta a ruído e folgas."));
    } else if (tipo === "rapida") {
      frag.append(txt("0,5"), tag("var", null, "τ"), txt(", 1,5"), tag("var", null, "L"), txt("). Recupera a RPM mais depressa; mais sensível ao ruído do encoder e à engrenagem."));
    } else {
      frag.append(tag("var", null, "τ"), txt(", 3"), tag("var", null, "L"), txt("). A mesma regra usada pelo Uno ao aprovar o ensaio D."));
    }
    return frag;
  }

  function sintoniaPrevia(s, fmt) {
    const frag = document.createDocumentFragment();
    const par = (simb, sub, val, unid) => {
      const sp = tag("span", "m-par");
      sp.append(vSub(simb, sub), txt(" = " + val + (unid ? " " + unid : "")));
      return sp;
    };
    frag.append(
      par("K", "p", fmt(s.kp, 6)),
      txt(" · "),
      par("K", "i", fmt(s.ki, 6)),
      txt(" · "),
      par("T", "i", fmt(s.Ti, 3), "s"),
      txt(" · "),
      par("λ", null, fmt(s.lambda, 3), "s")
    );
    if (s.tauF > 0) {
      frag.append(txt(" ("), vSub("τ", "f"), txt(" = " + fmt(s.tauF, 2) + " s)"));
    }
    return frag;
  }

  function raizLista(simbolo, indice, r, fmt) {
    const frag = document.createDocumentFragment();
    const re = typeof r === "number" ? r : (Number(r.re) || 0);
    const im = typeof r === "number" ? 0 : (Number(r.im) || 0);
    const mag = typeof r === "number" ? Math.abs(r) : (Number.isFinite(r.mag) ? r.mag : Math.hypot(re, im));
    frag.append(vSub(simbolo, String(indice)), txt(" = " + fmt(re, 4)));
    if (Math.abs(im) >= 1e-6) {
      frag.append(txt((im >= 0 ? " + " : " − ") + fmt(Math.abs(im), 4)), tag("var", null, "j"));
    }
    frag.append(txt("  (|"), tag("var", null, simbolo), txt("| = " + fmt(mag, 4) + ")"));
    if (simbolo === "p" && Math.abs(im) > 1e-5 && Number.isFinite(r.zeta) && Number.isFinite(r.wn)) {
      frag.append(txt(" · "), tag("var", null, "ζ"), txt(" = " + fmt(r.zeta, 3) + ", "), vSub("ω", "n"), txt(" = " + fmt(r.wn, 2) + " rad/s"));
    }
    return frag;
  }

  window.Equacoes = {
    gs,
    gzZOH,
    cz,
    gzPolinomios,
    eqDiferencas,
    sintoniaDica,
    sintoniaPrevia,
    raizLista
  };
})();
