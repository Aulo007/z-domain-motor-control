"use strict";
// Painel de Identificação no Domínio Z: G(z) de 1ª, 2ª e 3ª ordem,
// tabela comparativa (BIC), equações, gráfico experimental vs simulado,
// mapa de polos e zeros no plano Z, exportação JSON v3 e envio de PI ao Uno.
(() => {
  const B = window.Bancada;
  const el = id => document.getElementById(id);
  const fmt = (v, d = 2) => Number.isFinite(v) ? v.toLocaleString("pt-BR", { maximumFractionDigits: d }) : "—";

  // Fonte de dados atualmente carregada na seção Domínio Z.
  // { nome, descricao, origem, t, u, y, Ts, nLinhas, polosReais }
  let dadosAtuais = null;
  let comparacao = null;   // { modelos: [...], melhorIndice }
  let indiceSel = 0;       // índice em comparacao.modelos atualmente exibido

  function slug(t) {
    return (t || "modelo-z").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 40) || "modelo-z";
  }

  function modeloSelecionado() {
    if (!comparacao || !comparacao.modelos.length) return null;
    return comparacao.modelos[indiceSel] || comparacao.modelos[0];
  }

  function formatarComplexo(p, dig = 4) {
    if (typeof p === "number") return fmt(p, dig);
    const re = Number(p.re) || 0;
    const im = Number(p.im) || 0;
    if (Math.abs(im) < 1e-6) return fmt(re, dig);
    return fmt(re, dig) + (im >= 0 ? " + " : " − ") + fmt(Math.abs(im), dig) + "j";
  }

  function formatarPiCz(piZ) {
    if (!piZ) return "—";
    if (typeof piZ.cz === "string" && piZ.cz) return piZ.cz;
    if (typeof piZ.formula === "string" && piZ.formula) return piZ.formula;
    if (Number.isFinite(piZ.q0) && Number.isFinite(piZ.q1)) {
      const f = v => (+v.toPrecision(5)).toString();
      const sinal = piZ.q1 < 0 ? "− " : "+ ";
      return "C(z) = (" + f(piZ.q0) + " " + sinal + f(Math.abs(piZ.q1)) + "·z⁻¹) / (1 − z⁻¹)";
    }
    return "—";
  }

  function lerOpcoes(tsNativo) {
    const ordemSel = el("zOrdem").value;
    const nbSel = el("zNb").value;
    const tsSel = el("zTs").value;
    const preFiltro = el("zPreFiltro").value;
    const nkModo = el("zNkModo").value;
    const nkVal = Math.max(1, Math.min(50, Math.round(Number(el("zNk").value) || 1)));
    const cfg = B.placa.cfg;
    const dtNat = tsNativo || 0.02;
    const opts = {
      nk: nkModo === "manual" ? nkVal : "auto",
      Ts: dtNat,
      tsAlvo: tsSel === "auto" ? "auto" : tsSel === "nativo" ? dtNat : Number(tsSel),
      preFiltro,
      tauFiltro: cfg?.tau_f ?? 0,
      tsControle: (cfg?.amostra_ms || 20) / 1000
    };
    if (dadosAtuais?.t?.length === dadosAtuais?.u?.length) opts.t = dadosAtuais.t;
    if (nbSel === "1") opts.nb = 1;
    if (ordemSel !== "auto") {
      opts.na = Number(ordemSel);
      if (nbSel !== "1") opts.nb = opts.na;
    }
    return { ordemSel, opts };
  }

  function setStatus(texto, tagTexto, tagClasse) {
    el("zStatus").textContent = texto;
    if (tagTexto !== undefined) {
      const tag = el("zFonteTag");
      tag.textContent = tagTexto;
      tag.className = "tag" + (tagClasse ? " " + tagClasse : "");
    }
  }

  function atualizarBotaoEnviar() {
    const btn = el("zBtnEnviarPi");
    const res = modeloSelecionado();
    const conectado = B.conexao.pronto && B.placa.modo === 0 && B.placa.fw >= 2;
    const temPi = Boolean(res && res.estavel && res.fopdt && res.piZ && res.piZ.valido !== false && Number.isFinite(res.piZ.kp) && Number.isFinite(res.piZ.ki));
    btn.disabled = !temPi || !conectado;
    if (!res) btn.title = "Identifique um modelo G(z) primeiro.";
    else if (!res.estavel) btn.title = "Modelo instável: escolha uma ordem estável antes de enviar ao Uno.";
    else if (!conectado) btn.title = "Conecte o Uno e deixe-o em repouso para enviar o PI.";
    else btn.title = "Envia o modelo equivalente e o PI digital C(z) para a EEPROM do Uno (comando M).";
  }

  function executarIdentificacao() {
    const Z = window.IdentificacaoZ;
    if (!Z) { setStatus("Módulo identificacao_z.js não carregado.", "Erro", "alerta"); return; }
    if (!dadosAtuais || !dadosAtuais.u?.length || !dadosAtuais.y?.length) return;

    try {
      const t0 = performance.now();
      const { ordemSel, opts } = lerOpcoes(dadosAtuais.Ts);
      if (ordemSel === "auto") {
        const comp = Z.compararOrdens(dadosAtuais.u, dadosAtuais.y, opts);
        const modelos = (comp?.modelos || []).filter(Boolean);
        if (!modelos.length) throw new Error("não foi possível ajustar nenhuma ordem com estes dados");
        comparacao = { modelos, melhorIndice: Number.isInteger(comp.melhorIndice) ? comp.melhorIndice : 0 };
        indiceSel = comparacao.melhorIndice;
      } else {
        const r = Z.identificar(dadosAtuais.u, dadosAtuais.y, opts);
        if (!r) throw new Error("falha ao identificar o modelo selecionado");
        comparacao = { modelos: [r], melhorIndice: 0 };
        indiceSel = 0;
      }
      const ms = Math.round(performance.now() - t0);
      const sel = modeloSelecionado();
      setStatus(
        dadosAtuais.nome + " · " + fmt(sel.nAmostrasBrutas ?? dadosAtuais.u.length, 0) +
        " amostras brutas → " + fmt(sel.nAmostrasUsadas ?? sel.ySim?.length, 0) +
        " usadas (Ts = " + fmt(sel.Ts, 3) + " s) · concluído em " + ms + " ms.",
        sel.estavel ? (sel.na + "ª ordem · FIT " + fmt(sel.fitPct, 1) + "%") : (sel.na + "ª ordem · instável"),
        sel.estavel ? "ok" : "alerta"
      );
      el("zResultado").hidden = false;
      el("zBtnExportar").disabled = false;
      el("zBtnBaixarCsv").disabled = false;
      renderizarResultados();
    } catch (err) {
      console.error(err);
      comparacao = null;
      el("zResultado").hidden = true;
      el("zBtnExportar").disabled = true;
      el("zBtnBaixarCsv").disabled = true;
      el("zAviso").hidden = true;
      setStatus("Não foi possível identificar G(z): " + (err?.message || err), "Falha", "alerta");
      atualizarBotaoEnviar();
    }
  }

  function renderizarTabela() {
    const tbody = el("zTabelaCorpo");
    tbody.replaceChildren();
    if (!comparacao) return;
    comparacao.modelos.forEach((m, idx) => {
      const tr = document.createElement("tr");
      tr.tabIndex = 0;
      tr.setAttribute("aria-selected", idx === indiceSel ? "true" : "false");
      if (idx === indiceSel) tr.className = "selecionada";
      const selecionar = () => { indiceSel = idx; renderizarResultados(); };
      tr.onclick = selecionar;
      tr.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selecionar(); } };

      const tdOrdem = document.createElement("td");
      tdOrdem.textContent = m.na + "ª ordem (na=" + m.na + ", nb=" + m.nb + ", nk=" + m.nk + ")";
      if (comparacao.modelos.length > 1 && idx === comparacao.melhorIndice) {
        const b = document.createElement("span");
        b.className = "z-badge-bic";
        b.textContent = "Recomendada (BIC)";
        tdOrdem.append(b);
      }

      const tdPolos = document.createElement("td");
      tdPolos.className = "mono";
      tdPolos.textContent = (m.polos || []).map(p => formatarComplexo(p, 3)).join(", ") || "—";

      const tdK = document.createElement("td");
      tdK.className = "mono";
      tdK.textContent = fmt(m.ganhoDC, 3);

      const tdFit = document.createElement("td");
      tdFit.className = "mono";
      tdFit.textContent = fmt(m.fitPct, 2) + "%";

      const tdRmse = document.createElement("td");
      tdRmse.className = "mono";
      tdRmse.textContent = fmt(m.rmse, 3);

      const tdBic = document.createElement("td");
      tdBic.className = "mono";
      tdBic.textContent = fmt(m.bic, 1);

      const tdEst = document.createElement("td");
      const tag = document.createElement("span");
      tag.className = "tag " + (m.estavel ? "ok" : "alerta");
      tag.textContent = m.estavel ? "Sim (|p|<1)" : "Instável";
      tdEst.append(tag);

      tr.append(tdOrdem, tdPolos, tdK, tdFit, tdRmse, tdBic, tdEst);
      tbody.append(tr);
    });
  }

  function renderizarDetalhes(m) {
    const avisoEl = el("zAviso");
    if (m.aviso) { avisoEl.textContent = "⚠ " + m.aviso; avisoEl.hidden = false; }
    else avisoEl.hidden = true;

    const Eq = window.Equacoes;
    const setEq = (id, nodo, fallback) => {
      const box = el(id);
      box.replaceChildren();
      if (Eq && nodo) { box.classList.add("ft-eq"); box.append(nodo); }
      else { box.classList.remove("ft-eq"); box.textContent = fallback || "—"; }
    };
    setEq("zGzInv", Eq ? Eq.gzPolinomios(m.a, m.b, m.nk, "inv", m.gzInv) : null, m.gzInv);
    setEq("zGzPos", Eq ? Eq.gzPolinomios(m.a, m.b, m.nk, "pos", m.gzPos) : null, m.gzPos);
    setEq("zEqDiff", Eq ? Eq.eqDiferencas(m.a, m.b, m.nk, m.u0, m.y0, m.eqDiff) : null, m.eqDiff);
    const czPlano = formatarPiCz(m.piZ) + (m.piZ?.Ts ? "   [Ts = " + fmt(m.piZ.Ts, 3) + " s]" : "");
    const nodoCz = Eq && m.piZ && Number.isFinite(m.piZ.q0) && Number.isFinite(m.piZ.q1)
      ? Eq.cz(m.piZ.q0, m.piZ.q1, m.piZ.Ts, czPlano, fmt)
      : null;
    setEq("zPiCz", nodoCz, czPlano);

    const ulP = el("zPolosLista");
    ulP.replaceChildren();
    for (const [i, p] of (m.polos || []).entries()) {
      const li = document.createElement("li");
      const mag = Number.isFinite(p.mag) ? p.mag : Math.hypot(p.re || 0, p.im || 0);
      if (mag >= 1) li.className = "instavel";
      if (Eq) {
        li.classList.add("m-raiz");
        li.append(Eq.raizLista("p", i + 1, p, fmt));
      } else {
        let txt = "p" + (i + 1) + " = " + formatarComplexo(p, 4) + "  (|p|=" + fmt(mag, 4) + ")";
        if (Math.abs(p.im || 0) > 1e-5 && Number.isFinite(p.zeta) && Number.isFinite(p.wn)) {
          txt += " · ζ=" + fmt(p.zeta, 3) + ", ωn=" + fmt(p.wn, 2) + " rad/s";
        }
        li.textContent = txt;
      }
      ulP.append(li);
    }
    if (!ulP.children.length) { const li = document.createElement("li"); li.textContent = "Nenhum polo"; ulP.append(li); }

    const ulZ = el("zZerosLista");
    ulZ.replaceChildren();
    for (const [i, z] of (m.zeros || []).entries()) {
      const li = document.createElement("li");
      if (Eq) {
        li.classList.add("m-raiz");
        li.append(Eq.raizLista("z", i + 1, z, fmt));
      } else {
        const mag = typeof z === "number" ? Math.abs(z) : (Number.isFinite(z.mag) ? z.mag : Math.hypot(z.re || 0, z.im || 0));
        li.textContent = "z" + (i + 1) + " = " + formatarComplexo(z, 4) + "  (|z|=" + fmt(mag, 4) + ")";
      }
      ulZ.append(li);
    }
    if (!ulZ.children.length) { const li = document.createElement("li"); li.textContent = "Sem zeros finitos (nb = 1)"; ulZ.append(li); }

    const dl = el("zMetricasDl");
    dl.replaceChildren();
    const linha = (k, v) => {
      const dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = k; dd.textContent = v; dl.append(dt, dd);
    };
    linha("FIT / R²", fmt(m.fitPct, 2) + "%  /  " + fmt(m.r2, 4));
    linha("RMSE / AIC / BIC", fmt(m.rmse, 3) + "  /  " + fmt(m.aic, 1) + "  /  " + fmt(m.bic, 1));
    linha("Ganho DC · Ts · nk", fmt(m.ganhoDC, 4) + "  ·  " + fmt(m.Ts, 3) + " s  ·  nk=" + m.nk);
    if (m.fopdt) {
      const K = m.fopdt.K ?? m.fopdt.gain;
      const L = m.fopdt.L ?? m.fopdt.lag;
      linha("FOPDT equiv. (K, τ, L)", fmt(K, 3) + ",  " + fmt(m.fopdt.tau, 3) + " s,  " + fmt(L, 3) + " s");
    }
    if (m.piZ) {
      linha("PI (Kp, Ki)", fmt(m.piZ.kp, 5) + "  /  " + fmt(m.piZ.ki, 5));
      if (Number.isFinite(m.piZ.q0) && Number.isFinite(m.piZ.q1)) {
        linha("Coeficientes C(z)", "q0=" + fmt(m.piZ.q0, 5) + " · q1=" + fmt(m.piZ.q1, 5));
      }
    }
    renderizarPassoAPassoZ(m);
  }

  function addPassoZ(ol, titulo, refCodigo, texto, conta) {
    const li = document.createElement("li");
    const cab = document.createElement("div");
    cab.className = "passo-cab";
    const st = document.createElement("strong");
    st.textContent = titulo;
    const ref = document.createElement("span");
    ref.className = "passo-ref";
    ref.textContent = refCodigo;
    cab.append(st, ref);
    const p = document.createElement("span");
    p.textContent = texto;
    li.append(cab, p);
    if (conta) {
      const c = document.createElement("code");
      c.className = "passo-conta";
      c.textContent = conta;
      li.append(c);
    }
    ol.append(li);
  }

  function renderizarPassoAPassoZ(m) {
    const ol = el("zPassoLista");
    if (!ol || !m) return;
    ol.replaceChildren();
    const nBruto = m.nAmostrasBrutas ?? m.yExp?.length ?? 0;
    const N = m.nAmostrasUsadas ?? m.ySim?.length ?? 0;
    const origemRef = dadosAtuais?.origem === "csv"
      ? "web/identificacao_z.js · parseCSVExterno:768 e estimarPontoOperacao:1040"
      : "src/main.cpp:416 → monitor.js:115 → identificacao_z.js:731 e 1040";
    const vecFmt = (arr, d = 5) => "[" + (arr || []).map(v => fmt(v, d)).join("; ") + "]";

    addPassoZ(
      ol,
      "1. Coleta dos dados (u[k], y[k]) e remoção do ponto de operação",
      origemRef,
      "Extrai " + fmt(nBruto, 0) + " amostras brutas → " + fmt(N, 0) + " amostras com Ts = " + fmt(m.Ts, 3) + " s e subtrai o patamar inicial (u0, y0) para identificar variações:",
      "u0 = " + fmt(m.u0, 3) + " %   |   y0 = " + fmt(m.y0, 3) + " RPM\n" +
      "Δu[k] = u[k] − " + fmt(m.u0, 3) + "   |   Δy[k] = y[k] − " + fmt(m.y0, 3)
    );

    const regTerms = [];
    for (let i = 1; i <= m.na; i++) regTerms.push("−Δy[k−" + i + "]");
    for (let j = 0; j < m.nb; j++) regTerms.push("Δu[k−" + (m.nk + j) + "]");
    const arxConta = "φ[k] = [" + regTerms.join(", ") + "]ᵀ   →   sistema linear (" + (m.na + m.nb) + "×" + (m.na + m.nb) + "): (ΦᵀΦ + λI)·θ = ΦᵀY\n" +
      (m.arxA ? ("Semente ARX: a_ARX = " + vecFmt(m.arxA, 5) + " | b_ARX = " + vecFmt(m.arxB, 5) +
        (Number.isFinite(m.arxSse) ? "  (SSE_ARX = " + fmt(m.arxSse, 2) + ")" : ""))
        : ("a = " + vecFmt(m.a, 5) + " | b = " + vecFmt(m.b, 5)));
    addPassoZ(
      ol,
      "2. Mínimos Quadrados Lineares ARX (semente inicial + estabilização)",
      "web/identificacao_z.js · estimarARX:511–547 · resolverLinear:93–134",
      "Monta a matriz de regressores Φ sobre as " + fmt(N, 0) + " amostras e resolve por eliminação de Gauss com pivoteamento parcial:",
      arxConta
    );

    addPassoZ(
      ol,
      "3. Refinamento não linear Output-Error (Steiglitz-McBride + Levenberg-Marquardt)",
      "web/identificacao_z.js · filtrarInvA:421 · refinarOE:550–699 · simularModelo:355",
      "Pré-filtra entrada e saída por 1/A(z⁻¹) e otimiza os coeficientes minimizando o erro de simulação livre ∑(y[k] − ŷ[k])² (elimina o viés de ruído do ARX):",
      "a_final = " + vecFmt(m.a, 6) + "   |   b_final = " + vecFmt(m.b, 6) + "   |   atraso nk = " + m.nk + "\n" +
      "SSE_final = " + fmt(m.sse, 3) + "   |   MSE = SSE / N = " + fmt(m.mse, 5) + "   |   RMSE = √MSE = " + fmt(m.rmse, 4) + " RPM"
    );

    const metodoRaiz = m.na === 1 ? "1º grau direta (p1 = −a1)"
      : m.na === 2 ? "2º grau (Bhaskara numericamente estável)"
      : "3º grau (fórmula de Cardano + polimento de Newton-Raphson)";
    const linhasPolos = (m.polos || []).map((p, idx) => {
      const sRe = p.mag > 1e-12 ? Math.log(p.mag) / m.Ts : 0;
      const sIm = Math.atan2(p.im || 0, p.re || 0) / m.Ts;
      let sStr = "s" + (idx + 1) + " = ln(p" + (idx + 1) + ")/Ts = " + fmt(sRe, 3) + (Math.abs(sIm) > 1e-4 ? (sIm >= 0 ? " + " : " − ") + fmt(Math.abs(sIm), 3) + "j" : "") + " rad/s";
      if (Math.abs(p.im || 0) > 1e-5 && Number.isFinite(p.zeta)) sStr += " (ζ=" + fmt(p.zeta, 3) + ", ωn=" + fmt(p.wn, 2) + ")";
      else if (sRe < -1e-6) sStr += " (τ=" + fmt(-1 / sRe, 3) + " s)";
      return "p" + (idx + 1) + " = " + formatarComplexo(p, 5) + " (|p|=" + fmt(p.mag, 4) + ")  →  " + sStr;
    }).join("\n");
    addPassoZ(
      ol,
      "4. Raízes do denominador A(z) = 0 (polos) e equivalente contínuo",
      "web/identificacao_z.js · raizesPolinomio:185–257 · anotarRaiz:140–153",
      "Resolve z^" + m.na + " + a1·z^" + (m.na - 1) + " + … = 0 por " + metodoRaiz + " e mapeia ao plano S via s = ln(z)/Ts:",
      linhasPolos || "—"
    );

    const numDC = Number.isFinite(m.numDC) ? m.numDC : (m.b || []).reduce((s, v) => s + v, 0);
    const denDC = Number.isFinite(m.denDC) ? m.denDC : 1 + (m.a || []).reduce((s, v) => s + v, 0);
    addPassoZ(
      ol,
      "5. Ganho estático DC, índice FIT (%) e critério BIC de escolha da ordem",
      "web/identificacao_z.js · linhas 1384–1405 e compararOrdens:1433–1480",
      "Avalia G(z) em z = 1 (regime permanente) e penaliza parâmetros extras (k = na + nb = " + (m.na + m.nb) + ") pelo BIC:",
      "Ganho DC = G(1) = (∑ b_j) / (1 + ∑ a_i) = (" + fmt(numDC, 6) + ") / (" + fmt(denDC, 6) + ") = " + fmt(m.ganhoDC, 4) + " RPM/%\n" +
      "FIT (%)  = 100 · (1 − √(SSE / SST)) = 100 · (1 − √(" + fmt(m.sse, 2) + " / " + fmt(m.sst, 2) + ")) = " + fmt(m.fitPct, 2) + "%\n" +
      "BIC      = N·ln(MSE) + k·ln(N) = " + fmt(N, 0) + "·ln(" + fmt(m.mse, 5) + ") + " + (m.na + m.nb) + "·ln(" + fmt(N, 0) + ") = " + fmt(m.bic, 1)
    );

    if (m.piZ && Number.isFinite(m.piZ.kp)) {
      addPassoZ(
        ol,
        "6. Sintonia do controlador PI digital C(z) a partir do modelo identificado",
        "web/identificacao_z.js · extrairFOPDT:1068–1127 · calcularPIZ:1129–1158",
        "Extrai (K=" + fmt(m.fopdt?.K, 3) + ", τ=" + fmt(m.fopdt?.tau, 3) + " s, L=" + fmt(m.fopdt?.L, 3) + " s) da resposta ao degrau de G(z) e discretiza o PI para Ts_ctrl = " + fmt(m.piZ.Ts, 3) + " s:",
        "λ = " + fmt(m.piZ.lambda, 3) + " s  →  Kp = " + fmt(m.piZ.kp, 6) + "  |  Ki = " + fmt(m.piZ.ki, 6) + " (Ti = " + fmt(m.piZ.Ti, 3) + " s)\n" +
        "q0 = Kp + Ki·Ts = " + fmt(m.piZ.q0, 6) + "   |   q1 = −Kp = " + fmt(m.piZ.q1, 6)
      );
    }
  }

  function niceStep(span) {
    const raw = Math.max(1e-9, span) / 4;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const m = raw / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
  }

  // Canvas 1: Curva experimental vs Modelo G(z) simulado
  function desenharCurvaZ(m) {
    const c = el("zCanvasCurva");
    if (!c || !m) return;
    const rect = c.getBoundingClientRect();
    const w = rect.width || 560, h = rect.height || 270;
    const scale = Math.min(window.devicePixelRatio || 1, 3);
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    const ctx = c.getContext("2d");
    ctx.scale(scale, scale);
    ctx.clearRect(0, 0, w, h);

    const yExp = m.yExp || m.yFilt || [];
    const yFilt = m.yFilt || yExp;
    const ySim = m.ySim || [];
    const tArr = m.t || ySim.map((_, i) => i * (m.Ts || 0.02));
    const n = Math.min(yExp.length, ySim.length, tArr.length);
    if (n < 2) return;

    let filtDiferente = false;
    if (yFilt.length === yExp.length) {
      for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 200))) {
        if (Math.abs(yFilt[i] - yExp[i]) > 1e-6) { filtDiferente = true; break; }
      }
    }

    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i++) {
      if (Number.isFinite(yExp[i])) { if (yExp[i] < lo) lo = yExp[i]; if (yExp[i] > hi) hi = yExp[i]; }
      if (Number.isFinite(ySim[i])) { if (ySim[i] < lo) lo = ySim[i]; if (ySim[i] > hi) hi = ySim[i]; }
    }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
    const step = niceStep(hi - lo);
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;
    if (hi <= lo) hi = lo + step;

    const t0 = tArr[0], t1 = tArr[n - 1], tSpan = Math.max(1e-6, t1 - t0);
    const x0 = 56, right = w - 16, y0 = 16, base = h - 30;
    const x = t => x0 + (right - x0) * (t - t0) / tSpan;
    const y = v => base - (base - y0) * (v - lo) / (hi - lo);

    ctx.strokeStyle = "#e2e9e3"; ctx.fillStyle = "#53655b"; ctx.font = "11px sans-serif"; ctx.lineWidth = 1;
    ctx.textAlign = "right";
    for (let v = lo; v <= hi + 1e-9; v += step) {
      ctx.beginPath(); ctx.moveTo(x0, y(v)); ctx.lineTo(right, y(v)); ctx.stroke();
      ctx.fillText(fmt(v, Math.abs(step) < 1 ? 2 : 0), x0 - 7, y(v) + 3);
    }
    ctx.textAlign = "center";
    for (let j = 0; j <= 4; j++) {
      const tj = t0 + tSpan * j / 4;
      ctx.fillText(fmt(tj, tSpan < 10 ? 2 : 1) + " s", x(tj), base + 18);
    }

    const stride = Math.max(1, Math.floor(n / Math.max(1, (right - x0) * 2)));
    function traco(arr, cor, largura) {
      ctx.beginPath(); ctx.strokeStyle = cor; ctx.lineWidth = largura;
      let started = false;
      for (let i = 0; i < n; i += stride) {
        if (stride > 1) {
          let mn = arr[i], mx = arr[i];
          for (let j = i + 1; j < Math.min(n, i + stride); j++) {
            if (arr[j] < mn) mn = arr[j];
            if (arr[j] > mx) mx = arr[j];
          }
          const px = x(tArr[i]);
          if (!started) { ctx.moveTo(px, y(mn)); started = true; } else ctx.lineTo(px, y(mn));
          ctx.lineTo(px, y(mx));
        } else {
          const px = x(tArr[i]), py = y(arr[i]);
          if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    }

    if (filtDiferente) {
      traco(yExp, "rgba(110,132,123,0.45)", 1.1);
      traco(yFilt, "#08745c", 1.7);
    } else {
      traco(yExp, "#08745c", 1.7);
    }
    traco(ySim, "#c0560f", 2.2);

    // Selo discreto de FIT no canto superior direito
    const selo = "FIT " + fmt(m.fitPct, 1) + "% · RMSE " + fmt(m.rmse, 2);
    ctx.font = "600 11.5px sans-serif";
    const tw = ctx.measureText(selo).width + 14;
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.strokeStyle = "#dce3dc";
    ctx.lineWidth = 1;
    ctx.fillRect(right - tw - 4, y0 + 2, tw, 20);
    ctx.strokeRect(right - tw - 4, y0 + 2, tw, 20);
    ctx.fillStyle = "#183a30";
    ctx.textAlign = "right";
    ctx.fillText(selo, right - 11, y0 + 16);
  }

  // Canvas 2: Mapa de Polos e Zeros no Plano Z (círculo unitário |z| = 1)
  function desenharPlanoZ(m) {
    const c = el("zCanvasPlanoZ");
    if (!c || !m) return;
    const rect = c.getBoundingClientRect();
    const w = rect.width || 380, h = rect.height || 270;
    const scale = Math.min(window.devicePixelRatio || 1, 3);
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    const ctx = c.getContext("2d");
    ctx.scale(scale, scale);
    ctx.clearRect(0, 0, w, h);

    const polos = (m.polos || []).map(p => ({
      re: Number(p.re) || 0,
      im: Number(p.im) || 0,
      mag: Number.isFinite(p.mag) ? p.mag : Math.hypot(p.re || 0, p.im || 0)
    }));
    const zeros = (m.zeros || []).map(z => typeof z === "number"
      ? { re: z, im: 0, mag: Math.abs(z) }
      : { re: Number(z.re) || 0, im: Number(z.im) || 0, mag: Number.isFinite(z.mag) ? z.mag : Math.hypot(z.re || 0, z.im || 0) }
    );

    const maxPolo = polos.reduce((a, p) => Math.max(a, p.mag), 0);
    const maxZeroVis = zeros.reduce((a, z) => z.mag <= 2.2 ? Math.max(a, z.mag) : a, 0);
    const R = Math.max(1.25, Math.min(2.4, Math.max(maxPolo, maxZeroVis) * 1.18));

    const pad = 28;
    const raioPx = Math.min(w - 2 * pad, h - 2 * pad) / 2;
    const cx = w / 2, cy = h / 2;
    const px = re => cx + (re / R) * raioPx;
    const py = im => cy - (im / R) * raioPx;
    const rUnit = raioPx / R;

    // Região de estabilidade |z| < 1
    ctx.beginPath();
    ctx.arc(cx, cy, rUnit, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(8, 107, 85, 0.055)";
    ctx.fill();

    // Eixos Re e Im
    ctx.strokeStyle = "#cfd9d2"; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - raioPx, cy); ctx.lineTo(cx + raioPx, cy);
    ctx.moveTo(cx, cy - raioPx); ctx.lineTo(cx, cy + raioPx);
    ctx.stroke();

    // Círculo unitário |z| = 1
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = "#3f6356"; ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, rUnit, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Rótulos dos eixos e marcas do círculo unitário
    ctx.fillStyle = "#53655b"; ctx.font = "11px sans-serif";
    ctx.textAlign = "left"; ctx.fillText("Re(z)", cx + raioPx - 28, cy - 6);
    ctx.textAlign = "left"; ctx.fillText("Im(z)", cx + 6, cy - raioPx + 10);
    ctx.textAlign = "center";
    ctx.fillText("+1", px(1) + 10, cy + 13);
    ctx.fillText("−1", px(-1) - 10, cy + 13);
    ctx.fillText("+j", cx + 12, py(1) + 4);
    ctx.fillText("−j", cx + 12, py(-1) + 4);

    // Zeros (círculos azuis ○)
    let zerosFora = 0;
    for (const z of zeros) {
      if (z.mag > R) { zerosFora++; continue; }
      const zx = px(z.re), zy = py(z.im);
      ctx.beginPath();
      ctx.arc(zx, zy, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.strokeStyle = "#0b5cab"; ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Polos (× verde se |p| < 1, vermelho se |p| >= 1)
    for (const p of polos) {
      const clampMag = Math.min(p.mag, R);
      const scaleP = p.mag > R ? clampMag / p.mag : 1;
      const sx = px(p.re * scaleP), sy = py(p.im * scaleP);
      const est = p.mag < 1;
      const s = 6;
      ctx.strokeStyle = est ? "#0d6440" : "#b3261e";
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(sx - s, sy - s); ctx.lineTo(sx + s, sy + s);
      ctx.moveTo(sx - s, sy + s); ctx.lineTo(sx + s, sy - s);
      ctx.stroke();
    }

    if (zerosFora > 0) {
      ctx.fillStyle = "#53655b"; ctx.font = "11px sans-serif"; ctx.textAlign = "left";
      ctx.fillText(zerosFora + " zero(s) fora de |z| ≤ " + fmt(R, 1), 10, h - 8);
    }
  }

  function renderizarResultados() {
    const m = modeloSelecionado();
    if (!m) return;
    renderizarTabela();
    renderizarDetalhes(m);
    atualizarBotaoEnviar();
    // Atualiza tag de resumo no cabeçalho da seção
    const tag = el("zFonteTag");
    tag.textContent = m.na + "ª ordem · FIT " + fmt(m.fitPct, 1) + "%" + (m.estavel ? "" : " · instável");
    tag.className = "tag " + (m.estavel ? "ok" : "alerta");
    requestAnimationFrame(() => {
      desenharCurvaZ(m);
      desenharPlanoZ(m);
    });
  }

  function montarMetaExport(m) {
    const cfg = B.placa.cfg;
    return {
      nome: (dadosAtuais?.nome || "Modelo Z") + " (" + m.na + "ª ordem)",
      descricao: dadosAtuais?.descricao || ("Identificação G(z) · FIT " + fmt(m.fitPct, 1) + "% · Ts=" + fmt(m.Ts, 3) + " s"),
      origem: "identificação G(z)",
      base: cfg?.base ?? null,
      step: cfg?.step ?? null,
      ppr: cfg?.ppr ?? null,
      amostraMs: cfg?.amostra_ms ?? Math.round((m.piZ?.Ts || 0.02) * 1000),
      maxRpm: cfg?.maxrpm ?? null,
      modoOp: cfg?.modo_op ?? null
    };
  }

  function exportarJsonZ() {
    const m = modeloSelecionado();
    const Z = window.IdentificacaoZ;
    if (!m || !Z) return;
    const doc = Z.paraJSONDominioZ(m, montarMetaExport(m));
    const blob = new Blob([JSON.stringify(doc, null, 2) + "\n"], { type: "application/json" });
    const a = document.createElement("a");
    const carimbo = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    a.href = URL.createObjectURL(blob);
    a.download = "modelo-z-ordem" + m.na + "-" + slug(dadosAtuais?.nome) + "-" + carimbo + ".json";
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    B.notice("Modelo G(z) exportado como " + a.download + ".");
  }

  async function enviarPiAoUno() {
    const m = modeloSelecionado();
    const Z = window.IdentificacaoZ;
    if (!m || !Z || !B.modelos) return;
    const doc = Z.paraJSONDominioZ(m, montarMetaExport(m));
    const norm = B.modelos.deJSON(doc);
    if (B.placa.cfg) {
      if (norm.base == null) norm.base = B.placa.cfg.base;
      if (norm.step == null) norm.step = B.placa.cfg.step;
      if (norm.ppr == null) norm.ppr = B.placa.cfg.ppr;
      if (norm.maxRpm == null) norm.maxRpm = B.placa.cfg.maxrpm;
    }
    const probs = B.modelos.problemas(norm, B.placa.cfg);
    if (probs.length) {
      B.notice("PI de G(z) recusado pela conferência de segurança: " + probs.join("; ") + ".");
      el("zAviso").textContent = "⚠ Não enviado ao Uno: " + probs.join("; ") + ".";
      el("zAviso").hidden = false;
      return;
    }
    if (await B.modelos.enviarAoUno(norm)) {
      B.modelos.adicionar(norm);
    }
  }

  // Botão 1: Identificar a partir da sessão ativa do monitor (ao vivo ou log aberto)
  el("zBtnSessao").onclick = () => {
    const Z = window.IdentificacaoZ;
    const sess = window.monitorBancada?.sessaoAtiva?.();
    if (!Z) { setStatus("Módulo identificacao_z.js não carregado.", "Erro", "alerta"); return; }
    if (!sess || !sess.rows || sess.rows.length < 15) {
      setStatus("Nenhuma sessão com amostras suficientes. Conecte o Uno, abra um registro ou use Demonstrar.", "Sem dados", "aviso");
      return;
    }
    const ext = Z.extrairDeSessao(sess.rows);
    if (!ext || !ext.u?.length || ext.u.length < 15) {
      setStatus("A sessão ativa não tem amostras válidas (fase ≠ 0) suficientes para identificação.", "Sem dados", "aviso");
      return;
    }
    dadosAtuais = {
      nome: "Sessão ativa",
      descricao: "Dados extraídos da sessão ativa do painel",
      origem: "sessao",
      t: ext.t, u: ext.u, y: ext.y, Ts: ext.Ts,
      nLinhas: ext.u.length
    };
    executarIdentificacao();
  };

  // Botão 2: Carregar planilha / CSV externo (suporta 20.000+ linhas)
  el("zBtnCsv").onclick = () => el("zFileCsv").click();
  el("zFileCsv").onchange = async ev => {
    const Z = window.IdentificacaoZ;
    const arq = ev.target.files[0];
    ev.target.value = "";
    if (!arq || !Z) return;
    try {
      setStatus("Lendo " + arq.name + "…", "Lendo…", "aviso");
      const texto = await arq.text();
      const parsed = Z.parseCSVExterno(texto, 0.02);
      if (!parsed || !parsed.u?.length || parsed.u.length < 15) {
        throw new Error("poucas amostras numéricas reconhecidas (" + (parsed?.u?.length || 0) + ")");
      }
      dadosAtuais = {
        nome: arq.name,
        descricao: "Arquivo " + arq.name + " (" + parsed.formato + ", " + fmt(parsed.nLinhas ?? parsed.u.length, 0) + " linhas)",
        origem: "csv",
        t: parsed.t, u: parsed.u, y: parsed.y, Ts: parsed.Ts,
        nLinhas: parsed.nLinhas ?? parsed.u.length
      };
      executarIdentificacao();
    } catch (err) {
      setStatus("Erro ao ler " + arq.name + ": " + (err?.message || err), "Erro CSV", "alerta");
    }
  };

  // Botão 3: Demonstrar (1ª, 2ª ou 3ª ordem sintética)
  el("zBtnDemo").onclick = () => {
    const Z = window.IdentificacaoZ;
    if (!Z) { setStatus("Módulo identificacao_z.js não carregado.", "Erro", "alerta"); return; }
    const ordem = Number(el("zDemoOrdem").value) || 2;
    const sint = Z.gerarSintetico(ordem, 0.02);
    dadosAtuais = {
      nome: sint.nome || ("Demonstração " + ordem + "ª ordem"),
      descricao: sint.descricao || "Sinal sintético de validação no Domínio Z",
      origem: "demo",
      t: sint.t, u: sint.u, y: sint.y, Ts: sint.Ts || 0.02,
      nLinhas: sint.u.length,
      polosReais: sint.polosReais || null
    };
    executarIdentificacao();
  };

  function baixarCsvZ() {
    const m = modeloSelecionado();
    if (!m || !m.ySim?.length) return;
    const n = m.ySim.length;
    const tArr = m.t || [];
    const uArr = m.u || [];
    const yExp = m.yExp || [];
    const yFilt = m.yFilt || yExp;
    const linhas = ["k,tempo_s,u_pwm_pct,y_experimental_rpm,y_filtrado_rpm,y_modelo_gz_rpm,erro_rpm"];
    for (let k = 0; k < n; k++) {
      const tk = Number.isFinite(tArr[k]) ? tArr[k].toFixed(4) : (k * (m.Ts || 0.02)).toFixed(4);
      const uk = Number.isFinite(uArr[k]) ? uArr[k].toFixed(4) : "";
      const yek = Number.isFinite(yExp[k]) ? yExp[k].toFixed(4) : "";
      const yfk = Number.isFinite(yFilt[k]) ? yFilt[k].toFixed(4) : "";
      const ysk = Number.isFinite(m.ySim[k]) ? m.ySim[k].toFixed(4) : "";
      const err = Number.isFinite(yFilt[k]) && Number.isFinite(m.ySim[k]) ? (yFilt[k] - m.ySim[k]).toFixed(4) : "";
      linhas.push([k, tk, uk, yek, yfk, ysk, err].join(","));
    }
    const blob = new Blob([linhas.join("\n") + "\n"], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    const carimbo = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    a.href = URL.createObjectURL(blob);
    a.download = "dados-curva-z-ordem" + m.na + "-" + slug(dadosAtuais?.nome) + "-" + carimbo + ".csv";
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    B.notice("Planilha com dados e curva G(z) baixada como " + a.download + ".");
  }

  el("zBtnExportar").onclick = exportarJsonZ;
  el("zBtnBaixarCsv").onclick = baixarCsvZ;
  el("zBtnEnviarPi").onclick = enviarPiAoUno;

  // Mudanças de parâmetros re-executam a identificação automaticamente se houver dados carregados
  el("zNkModo").onchange = () => {
    el("zNk").hidden = el("zNkModo").value !== "manual";
    if (dadosAtuais) executarIdentificacao();
  };
  for (const id of ["zOrdem", "zNb", "zTs", "zPreFiltro", "zNk"]) {
    el(id).onchange = () => { if (dadosAtuais) executarIdentificacao(); };
  }

  for (const ev of ["conexao", "estado", "cfg"]) B.on(ev, atualizarBotaoEnviar);
  window.addEventListener("resize", () => {
    const m = modeloSelecionado();
    if (m && !el("zResultado").hidden) { desenharCurvaZ(m); desenharPlanoZ(m); }
  });

  // Exposto para verificação/inspeção
  window.painelZ = {
    estado: () => ({ dadosAtuais, comparacao, selecionado: modeloSelecionado() }),
    reidentificar: executarIdentificacao
  };
})();
