"use strict";
// Modelos da planta: formato JSON, biblioteca local (localStorage), validação,
// sintonia do PI e cartão "Modelo da planta" do painel.
(() => {
  const B = window.Bancada;
  const el = id => document.getElementById(id);
  const FORMATO = "bancada-motor-uno/modelo";
  const CHAVE_BIBLIOTECA = "bancada.biblioteca.v2";
  const CHAVE_AUTO = "bancada.autoBaixar";
  const num = (v, d = 3) => Number.isFinite(v) ? v.toLocaleString("pt-BR", { maximumFractionDigits: d }) : "—";
  const arred = (v, d) => Number.isFinite(v) ? Number(v.toPrecision(d)) : null;

  // ---------------------------------------------------------------------------
  // Sintonia SIMC. "padrao" é exatamente a regra do firmware (model.h).
  // Quando o firmware ativa filtro digital na realimentação (tau_f > 0, Modo 2),
  // aplica a regra da metade de Skogestad (tauEq, lagEq) para evitar bang-bang.
  // ---------------------------------------------------------------------------
  const SINTONIAS = {
    conservadora: { nome: "Conservadora", dica: "λ = máx(2τ, 3L). Resposta lenta, pouco esforço, robusta a ruído e folgas." },
    padrao: { nome: "Padrão do firmware (SIMC)", dica: "λ = máx(τ, 3L). A mesma regra usada pelo Uno ao aprovar o ensaio D." },
    rapida: { nome: "Rápida", dica: "λ = máx(τ/2, 1,5L). Recupera a RPM mais depressa; mais sensível a ruído do encoder e à engrenagem." }
  };
  const SINTONIAS_FILTRO = {
    conservadora: "Com filtro digital (τf): λ = máx(2,2 s; 3τ_eq; 3L_eq). Muito suave, sem bater nos batentes de PWM.",
    padrao: "Com filtro digital (τf): λ = máx(1,2 s; 2τ_eq; 3L_eq). Mesma regra SIMC + Skogestad do Uno no Modo 2.",
    rapida: "Com filtro digital (τf): λ = máx(0,6 s; 1,2τ_eq; 2L_eq). Resposta mais viva mantendo amortecimento do filtro."
  };
  function sintonia(p, tipo, dt = 0.02, tauFOpt) {
    const { K, tau, L } = p;
    const tauF = Number.isFinite(tauFOpt) ? tauFOpt : (B.placa.cfg?.tau_f || 0);
    if (tauF > 0) {
      const tFast = Math.min(tau, tauF);
      const tSlow = Math.max(tau, tauF);
      const tauEq = tSlow + 0.5 * tFast;
      const lagEq = L + 0.5 * tFast;
      let lambda;
      if (tipo === "conservadora") lambda = Math.max(2.2, 3 * tauEq, 3 * lagEq, 10 * dt);
      else if (tipo === "rapida") lambda = Math.max(0.6, 1.2 * tauEq, 2 * lagEq, 10 * dt);
      else lambda = Math.max(1.2, 2 * tauEq, 3 * lagEq, 10 * dt);
      const kp = tauEq / (K * (lambda + lagEq));
      const Ti = Math.min(tauEq, 4 * (lambda + lagEq));
      return { kp, ki: kp / Ti, Ti, lambda, tauEq, lagEq, tauF };
    }
    let lambda;
    if (tipo === "conservadora") lambda = Math.max(2 * tau, 3 * L, 10 * dt);
    else if (tipo === "rapida") lambda = Math.max(0.5 * tau, 1.5 * L, 10 * dt);
    else lambda = Math.max(tau, 3 * L, 10 * dt);
    const kp = tau / (K * (lambda + L));
    const Ti = Math.min(tau, 4 * (lambda + L));
    return { kp, ki: kp / Ti, Ti, lambda };
  }
  function qualSintonia(m, dt) {
    for (const tipo of Object.keys(SINTONIAS)) {
      const s = sintonia(m, tipo, dt);
      if (Math.abs(s.kp - m.kp) <= 0.01 * s.kp && Math.abs(s.ki - m.ki) <= 0.01 * s.ki) return tipo;
    }
    return "personalizada";
  }

  // ---------------------------------------------------------------------------
  // Modelo normalizado (interno):
  //   { low, high, K, tau, L, kp, ki, es, er, base, step, ppr, amostraMs, maxRpm,
  //     modoOp, nome, descricao, criadoEm, origem, favoritos[] }
  // ---------------------------------------------------------------------------
  function daPlaca(m, cfg) {
    return {
      low: m.low, high: m.high, K: m.K, tau: m.tau, L: m.L, kp: m.kp, ki: m.ki,
      es: m.es, er: m.er,
      base: cfg ? cfg.base : null, step: cfg ? cfg.step : null, ppr: cfg ? cfg.ppr : null,
      amostraMs: cfg ? cfg.amostra_ms : 20, maxRpm: cfg ? cfg.maxrpm : null, modoOp: cfg ? cfg.modo_op : null,
      nome: "", descricao: "", criadoEm: new Date().toISOString(),
      origem: m.origem === "D" ? "ensaio D" : m.origem === "arquivo" ? "arquivo JSON" : "EEPROM da placa",
      favoritos: []
    };
  }

  function funcaoTransferencia(m) {
    const f = v => (+v.toPrecision(4)).toString();
    const atraso = m.L > 0 ? "·e^(−" + f(m.L) + "s)" : "";
    return "G(s) = " + f(m.K) + atraso + " / (" + f(m.tau) + "s + 1)";
  }

  function sup(n) {
    const mapa = { "-": "⁻", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };
    return String(n).replace(/./g, c => mapa[c] || c);
  }

  // Discretização ZOH de G(s) e PI digital backward-Euler C(z).
  // Quando o Uno envia "# modelo_z", usa exatamente os coeficientes da placa.
  function discretoZ(m, cfg, placaZ) {
    if (placaZ && ["Ts", "a1", "b1", "nk", "q0", "q1"].every(k => Number.isFinite(placaZ[k]))) {
      return { Ts: placaZ.Ts, a1: placaZ.a1, b1: placaZ.b1, nk: Math.round(placaZ.nk), q0: placaZ.q0, q1: placaZ.q1, origem: "placa" };
    }
    const Ts = (cfg?.amostra_ms || m.amostraMs || 20) / 1000;
    const a1 = -Math.exp(-Ts / Math.max(1e-6, m.tau));
    const b1 = m.K * (1 + a1);
    const nk = Math.round(Math.max(0, m.L) / Ts) + 1;
    const q0 = m.kp + m.ki * Ts;
    const q1 = -m.kp;
    return { Ts, a1, b1, nk, q0, q1, origem: "ZOH" };
  }

  function funcaoTransferenciaZ(z) {
    const f = v => (+v.toPrecision(4)).toString();
    const numStr = f(z.b1) + "·z" + sup(-z.nk);
    const denStr = "1 " + (z.a1 < 0 ? "− " : "+ ") + f(Math.abs(z.a1)) + "·z⁻¹";
    return "G(z) = " + numStr + " / (" + denStr + ")";
  }

  function funcaoControladorZ(z) {
    const f = v => (+v.toPrecision(5)).toString();
    const sinal = z.q1 < 0 ? "− " : "+ ";
    return "C(z) = (" + f(z.q0) + " " + sinal + f(Math.abs(z.q1)) + "·z⁻¹) / (1 − z⁻¹)";
  }

  function paraJSON(m) {
    const dt = (m.amostraMs || 20) / 1000;
    const tipo = qualSintonia(m, dt);
    const s = sintonia(m, tipo === "personalizada" ? "padrao" : tipo, dt);
    const placaZ = B.placa.modelo && mesmaPlanta(m, B.placa.modelo) && mesmosGanhos(m, B.placa.modelo) ? B.placa.modeloZ : null;
    const z = discretoZ(m, B.placa.cfg, placaZ);
    return {
      formato: FORMATO,
      versao: 2,
      nome: m.nome || "",
      descricao: m.descricao || "",
      criadoEm: m.criadoEm || new Date().toISOString(),
      origem: m.origem || "",
      planta: {
        tipo: "primeira ordem com atraso (FOPDT)",
        funcaoTransferencia: funcaoTransferencia(m),
        K_rpm_por_pct: arred(m.K, 7),
        tau_s: arred(m.tau, 7),
        L_s: arred(m.L, 7),
        entrada: "duty do PWM em pontos percentuais",
        saida: "RPM do eixo do encoder"
      },
      dominio_z: m.dominioZ || {
        metodo: "ZOH",
        Ts_s: arred(z.Ts, 6),
        na: 1,
        nb: 1,
        nk: z.nk,
        a: [arred(z.a1, 7)],
        b: [arred(z.b1, 7)],
        polos: [{ re: arred(-z.a1, 7), im: 0, mag: arred(Math.abs(z.a1), 7) }],
        zeros: [],
        funcaoTransferenciaZ: funcaoTransferenciaZ(z)
      },
      faixa: {
        rpm_min: arred(m.low, 7),
        rpm_max: arred(m.high, 7),
        pwm_min_pct: m.base,
        pwm_max_pct: m.base != null && m.step != null ? m.base + m.step : null
      },
      controlador: {
        tipo: "PI",
        sintonia: tipo === "personalizada" ? "personalizada" : SINTONIAS[tipo].nome,
        Kp_pct_por_rpm: arred(m.kp, 7),
        Ki_pct_por_rpm_s: arred(m.ki, 7),
        Ti_s: arred(m.kp / m.ki, 5),
        lambda_s: tipo === "personalizada" ? null : arred(s.lambda, 5)
      },
      controlador_z: m.controladorZ || {
        tipo: "PI_discreto",
        Ts_s: arred(z.Ts, 6),
        q0: arred(z.q0, 7),
        q1: arred(z.q1, 7),
        funcaoTransferenciaCz: funcaoControladorZ(z)
      },
      qualidade: {
        erro_rms_subida: arred(m.es, 4),
        erro_rms_retorno: arred(m.er, 4),
        nota: "Erros relativos à amplitude do degrau (0,10 = 10%)."
      },
      ensaio: {
        base_pct: m.base,
        degrau_pct: m.step,
        pulsos_por_volta: m.ppr,
        amostragem_ms: m.amostraMs,
        rpm_maxima: m.maxRpm,
        modo_operacao: m.modoOp
      },
      operacao: { rpm_favoritas: (m.favoritos || []).slice() },
      uso: "Painel da bancada → Importar JSON → Enviar ao Uno. Vale apenas para a mesma base/degrau de PWM, carga e transmissão do ensaio."
    };
  }

  // Aceita o formato 2/3 (aninhado, com ou sem dominio_z) e o formato 1 (plano, do painel antigo).
  function deJSON(doc) {
    if (!doc || typeof doc !== "object") throw new Error("o arquivo não contém um objeto JSON");
    let m;
    if (doc.planta && doc.faixa && doc.controlador) {
      const stepFallback = doc.faixa.pwm_max_pct != null && doc.faixa.pwm_min_pct != null ? doc.faixa.pwm_max_pct - doc.faixa.pwm_min_pct : null;
      m = {
        low: doc.faixa.rpm_min, high: doc.faixa.rpm_max,
        K: doc.planta.K_rpm_por_pct, tau: doc.planta.tau_s, L: doc.planta.L_s,
        kp: doc.controlador.Kp_pct_por_rpm, ki: doc.controlador.Ki_pct_por_rpm_s,
        es: doc.qualidade?.erro_rms_subida, er: doc.qualidade?.erro_rms_retorno,
        base: doc.ensaio?.base_pct ?? doc.faixa.pwm_min_pct, step: doc.ensaio?.degrau_pct ?? stepFallback,
        ppr: doc.ensaio?.pulsos_por_volta, amostraMs: doc.ensaio?.amostragem_ms ?? 20,
        maxRpm: doc.ensaio?.rpm_maxima, modoOp: doc.ensaio?.modo_operacao,
        nome: doc.nome || "", descricao: doc.descricao || "", criadoEm: doc.criadoEm,
        origem: doc.origem || "arquivo JSON",
        dominioZ: doc.dominio_z || null,
        controladorZ: doc.controlador_z || null,
        favoritos: Array.isArray(doc.operacao?.rpm_favoritas) ? doc.operacao.rpm_favoritas : []
      };
    } else if ("gain" in doc && "low" in doc) {
      m = {
        low: doc.low, high: doc.high, K: doc.gain, tau: doc.tau, L: doc.lag, kp: doc.kp, ki: doc.ki,
        es: doc.erroSubida, er: doc.erroRetorno, base: null, step: null, ppr: null, amostraMs: 20,
        nome: "", descricao: "Importado do formato antigo", criadoEm: doc.data, origem: "arquivo JSON (formato 1)",
        favoritos: []
      };
    } else {
      throw new Error("formato desconhecido (esperado " + FORMATO + ")");
    }
    for (const k of ["low", "high", "K", "tau", "L", "kp", "ki", "es", "er", "base", "step", "ppr", "amostraMs", "maxRpm", "modoOp"]) {
      m[k] = m[k] == null || m[k] === "" ? null : Number(m[k]);
    }
    m.favoritos = m.favoritos.map(Number).filter(Number.isFinite);
    return m;
  }

  // Mesmas regras de Model::plausible() no firmware, mais a compatibilidade com a placa.
  function problemas(m, cfg) {
    const p = [];
    const obrig = ["low", "high", "K", "tau", "L", "kp", "ki"];
    if (obrig.some(k => !Number.isFinite(m[k]))) return ["faltam valores obrigatórios (" + obrig.join(", ") + ")"];
    const span = m.high - m.low;
    if (!(m.low > 0) || !(span > 0)) p.push("faixa de RPM inválida");
    if (!(m.K > 0) || !(m.tau > 0) || !(m.L >= 0)) p.push("K e τ precisam ser positivos e L ≥ 0");
    if (!(m.kp > 0) || !(m.ki > 0)) p.push("Kp e Ki precisam ser positivos");
    if (m.kp * m.K > 5) p.push("Kp exagerado (Kp·K > 5)");
    const dt = (cfg?.amostra_ms || m.amostraMs || 20) / 1000;
    if (m.ki * dt > m.kp) p.push("Ki exagerado (Ti menor que um período de amostragem)");
    if (cfg) {
      if (m.base != null && Math.abs(m.base - cfg.base) > 1e-3) p.push("identificado com base " + num(m.base) + "% (a placa usa " + num(cfg.base) + "%)");
      if (m.step != null && Math.abs(m.step - cfg.step) > 1e-3) p.push("identificado com degrau " + num(m.step) + "% (a placa usa " + num(cfg.step) + "%)");
      if (m.ppr != null && m.ppr !== cfg.ppr) p.push("encoder de " + m.ppr + " pulsos/volta (a placa usa " + cfg.ppr + ")");
      if (Math.abs(m.K * cfg.step - span) > 0.25 * span) p.push("K × degrau não explica a faixa de RPM com o degrau desta placa");
      if (!(m.high < cfg.maxrpm)) p.push("RPM máxima do modelo acima do limite da placa (" + num(cfg.maxrpm) + ")");
    }
    return p;
  }

  function linhaM(m, ganhos) {
    const g = ganhos || m;
    const f = v => Number.isFinite(v) ? (+v.toPrecision(7)).toString() : "0";
    const campos = [m.low, m.high, m.K, m.tau, m.L, g.kp, g.ki, m.es ?? 0, m.er ?? 0];
    const cfg = B.placa.cfg;
    // base/step da placa: o firmware confere de novo e recusa se forem diferentes.
    campos.push(m.base ?? cfg?.base, m.step ?? cfg?.step);
    return "M" + campos.map(f).join(",");
  }

  const chave = m => [m.low, m.high, m.K, m.tau, m.L].map(v => Number(v).toPrecision(4)).join("|");
  const mesmaPlanta = (a, b) => a && b && chave(a) === chave(b);
  const mesmosGanhos = (a, b) => a && b && Math.abs(a.kp - b.kp) <= 1e-4 * Math.abs(b.kp) && Math.abs(a.ki - b.ki) <= 1e-4 * Math.abs(b.ki);

  // ---------------------------------------------------------------------------
  // Biblioteca local
  // ---------------------------------------------------------------------------
  function lerBiblioteca() {
    try { const v = JSON.parse(localStorage.getItem(CHAVE_BIBLIOTECA) || "[]"); return Array.isArray(v) ? v : []; }
    catch { return []; }
  }
  function gravarBiblioteca(lista) {
    try { localStorage.setItem(CHAVE_BIBLIOTECA, JSON.stringify(lista)); }
    catch { B.notice("Não foi possível gravar a biblioteca no navegador (armazenamento cheio ou bloqueado)."); }
  }
  let biblioteca = lerBiblioteca().map(m => ({ ...m, favoritos: Array.isArray(m.favoritos) ? m.favoritos : [] }));
  const novoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  function nomePadrao(m) {
    const d = new Date(m.criadoEm || Date.now());
    return (m.origem === "ensaio D" ? "Ensaio D" : "Modelo") + " · " + d.toLocaleDateString("pt-BR") + " " + d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  }
  function adicionar(m) {
    const achado = biblioteca.find(x => mesmaPlanta(x, m) && mesmosGanhos(x, m));
    if (achado) return achado;
    const novo = { ...m, id: novoId(), nome: m.nome || nomePadrao(m) };
    biblioteca.unshift(novo);
    gravarBiblioteca(biblioteca);
    return novo;
  }
  function atualizar(id, mudanca) {
    const i = biblioteca.findIndex(x => x.id === id);
    if (i < 0) return null;
    biblioteca[i] = { ...biblioteca[i], ...mudanca };
    gravarBiblioteca(biblioteca);
    return biblioteca[i];
  }
  function remover(id) {
    biblioteca = biblioteca.filter(x => x.id !== id);
    gravarBiblioteca(biblioteca);
  }
  // Entrada da biblioteca correspondente ao modelo que está na placa.
  function daBiblioteca(m) {
    if (!m) return null;
    return biblioteca.find(x => mesmaPlanta(x, m) && mesmosGanhos(x, m)) || biblioteca.find(x => mesmaPlanta(x, m)) || null;
  }

  function slug(t) {
    return (t || "modelo").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 40) || "modelo";
  }
  function baixar(m) {
    const doc = paraJSON(m);
    const blob = new Blob([JSON.stringify(doc, null, 2) + "\n"], { type: "application/json" });
    const a = document.createElement("a");
    const data = new Date(m.criadoEm || Date.now());
    const carimbo = isNaN(data) ? "" : "-" + data.toISOString().slice(0, 16).replace(/[:T]/g, "-");
    a.href = URL.createObjectURL(blob);
    a.download = "modelo-" + slug(m.nome) + carimbo + ".json";
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return a.download;
  }

  // ---------------------------------------------------------------------------
  // Cartão "Modelo da planta"
  // ---------------------------------------------------------------------------
  let selecionado = null;      // modelo exibido (normalizado)
  let entradaAtual = null;     // entrada da biblioteca correspondente, se houver

  function modeloAtual() {
    const pm = B.placa.modelo;
    if (pm) {
      const base = daPlaca(pm, B.placa.cfg);
      const e = daBiblioteca(base);
      if (e) return { m: { ...base, nome: e.nome, descricao: e.descricao, criadoEm: e.criadoEm, favoritos: e.favoritos, origem: base.origem }, e };
      return { m: base, e: null };
    }
    return { m: null, e: null };
  }

  function linhaDl(dl, rotulo, valor, dica) {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = rotulo; dd.textContent = valor;
    if (dica) dt.title = dica;
    dl.append(dt, dd);
  }

  function renderModelo() {
    const { m, e } = modeloAtual();
    selecionado = m; entradaAtual = e;
    const temModelo = Boolean(m);
    el("modeloVazio").hidden = temModelo;
    el("modeloInfo").hidden = !temModelo;
    el("exportarModelo").disabled = !temModelo;
    el("salvarBiblioteca").disabled = !temModelo || Boolean(e && mesmosGanhos(e, m));
    el("salvarBiblioteca").textContent = e && !mesmosGanhos(e, m) ? "Salvar nova sintonia" : e ? "Na biblioteca ✓" : "Salvar na biblioteca";
    const tag = el("modeloOrigem");
    if (!B.conexao.ativo) {
      if (temModelo) {
        tag.textContent = (B.demo ? "demonstração · " : "do registro · ") + m.origem;
        tag.className = "tag aviso";
      } else {
        tag.textContent = "placa desconectada"; tag.className = "tag";
        el("modeloVazio").textContent = "Conecte o Uno para ler o modelo gravado na placa. A biblioteca abaixo funciona mesmo desconectada.";
      }
    } else if (!temModelo) {
      tag.textContent = "sem modelo"; tag.className = "tag alerta";
      el("modeloVazio").textContent = B.placa.cfg
        ? "A placa não tem modelo válido. Rode o ensaio D ou envie um modelo da biblioteca."
        : "Aguardando a placa responder…";
    } else {
      tag.textContent = "na placa · " + m.origem; tag.className = "tag ok";
    }
    if (temModelo) {
      el("modeloNome").textContent = !e ? "Modelo sem nome (salve na biblioteca para reutilizar)"
        : mesmosGanhos(e, m) ? e.nome : e.nome + " — com outra sintonia do PI";
      const Eq = window.Equacoes;
      const ftPlano = funcaoTransferencia(m);
      const ftEl = el("modeloFT");
      ftEl.replaceChildren();
      if (Eq) { ftEl.classList.add("ft-eq"); ftEl.append(Eq.gs(m.K, m.tau, m.L, ftPlano)); }
      else ftEl.textContent = ftPlano;
      const z = discretoZ(m, B.placa.cfg, B.placa.modeloZ);
      const ftz = el("modeloFTZ");
      if (ftz) {
        ftz.replaceChildren();
        const gzPlano = funcaoTransferenciaZ(z) + "   [Ts = " + num(z.Ts, 3) + " s]";
        const czPlano = funcaoControladorZ(z);
        if (Eq) {
          ftz.classList.add("ft-eq");
          ftz.append(Eq.gzZOH(z, gzPlano, num), Eq.cz(z.q0, z.q1, null, czPlano, num));
        } else {
          const l1 = document.createElement("span");
          l1.textContent = gzPlano;
          const l2 = document.createElement("span");
          l2.textContent = czPlano;
          ftz.append(l1, l2);
        }
      }
      const dl = el("modeloDl"); dl.replaceChildren();
      const dt = (B.placa.cfg?.amostra_ms || 20) / 1000;
      const tipo = qualSintonia(m, dt);
      const cfgP = B.placa.cfg;
      const pwmTeto = cfgP && cfgP.modo_op === 2 && Number.isFinite(cfgP.max) ? Math.max(cfgP.base + cfgP.step, cfgP.max) : (cfgP ? cfgP.base + cfgP.step : null);
      const tetoEst = cfgP && cfgP.modo_op === 2 && pwmTeto > cfgP.base + cfgP.step + 1e-3 && m.K > 0
        ? Math.min((cfgP.maxrpm || 1000) - 1, m.high + 1.60 * m.K * (pwmTeto - (cfgP.base + cfgP.step)))
        : null;
      linhaDl(
        dl,
        "Faixa de regulação",
        num(m.low, 1) + " – " + num(m.high, 1) + " RPM" + (tetoEst && tetoEst > m.high + 0.5 ? " (até ~" + num(Math.floor(tetoEst), 0) + " RPM)" : ""),
        tetoEst ? "Medida em 5–15% no ensaio D e estendida até " + num(pwmTeto, 0) + "% de PWM no Modo 2." : "Faixa medida no ensaio D. O Uno nunca aceita referência fora dela."
      );
      linhaDl(dl, "Ganho K", num(m.K, 4) + " RPM/%", "Quanto a RPM muda para cada ponto percentual de PWM.");
      linhaDl(dl, "Constante de tempo τ", num(m.tau, 3) + " s", "Tempo para chegar a 63% da variação final, depois do atraso.");
      linhaDl(dl, "Atraso L", num(m.L, 3) + " s", "Tempo morto entre o comando e o início da resposta.");
      linhaDl(dl, "Polo discreto z (ZOH)", num(-z.a1, 4) + " · nk = " + z.nk, "Polo discreto p = e^(−Ts/τ) dentro do círculo unitário |z| < 1.");
      linhaDl(dl, "Kp / Ki", num(m.kp, 5) + " / " + num(m.ki, 5), "Kp [%/RPM] · Ki [%/(RPM·s)] · Ti = " + num(m.kp / m.ki, 3) + " s · q0 = " + num(z.q0, 5) + ", q1 = " + num(z.q1, 5));
      linhaDl(dl, "Sintonia", tipo === "personalizada" ? "personalizada" : SINTONIAS[tipo].nome);
      if (B.placa.cfg?.tau_f > 0) linhaDl(dl, "Filtro digital do PI", "τf = " + num(B.placa.cfg.tau_f, 2) + " s", "Filtro IIR passa-baixas F(z) na realimentação (Modo 2) para evitar oscilação de PWM.");
      linhaDl(dl, "Erro na subida / retorno", (Number.isFinite(m.es) ? num(m.es * 100, 1) + "%" : "—") + " / " + (Number.isFinite(m.er) ? num(m.er * 100, 1) + "%" : "—"), "Erro RMS relativo à amplitude do degrau no ensaio D.");
      if (B.placa.cfg) {
        const c = B.placa.cfg;
        const txtPwm = c.modo_op === 2 && c.max > c.base + c.step + 1e-3
          ? "ensaio " + num(c.base, 0) + "–" + num(c.base + c.step, 0) + "% · controle até " + num(c.max, 0) + "%"
          : num(c.base, 2) + " – " + num(c.base + c.step, 2) + " %";
        linhaDl(dl, "PWM usado", txtPwm);
      }
      renderPassoModelo(m, z, B.placa.cfg);
      atualizarSintonia();
    }
    el("modeloPassoBox").hidden = !temModelo;
    el("sintoniaBox").hidden = !temModelo;
    renderBiblioteca();
  }

  function addPasso(ol, titulo, refCodigo, texto, conta) {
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

  function renderPassoModelo(m, z, cfg) {
    const ol = el("modeloPassoLista");
    if (!ol) return;
    ol.replaceChildren();
    const base = cfg?.base ?? m.base ?? 5;
    const step = cfg?.step ?? m.step ?? ((m.high - m.low) / Math.max(1e-6, m.K));
    const span = m.high - m.low;
    const y28 = m.low + 0.283469 * span;
    const y63 = m.low + 0.632121 * span;
    const t63Est = m.L + m.tau;
    const t28Est = t63Est - m.tau / 1.5;
    const tauF = cfg?.tau_f ?? 0;

    addPasso(
      ol,
      "1. Médias de regime e ganho estático K",
      "include/model.h · linhas 17–27 e 139",
      "Trace::tail() calcula a média dos 20 blocos finais do patamar base (" + num(base, 1) + "%) e do degrau (" + num(base + step, 1) + "%):",
      "Δy = y_alto − y_baixo = " + num(m.high, 2) + " − " + num(m.low, 2) + " = " + num(span, 2) + " RPM\n" +
      "K  = Δy / Δu = " + num(span, 2) + " / " + num(step, 2) + " = " + num(m.K, 5) + " RPM/%"
    );
    addPasso(
      ol,
      "2. Constante de tempo τ e atraso L na subida",
      "include/model.h · linhas 35–50 e 105–137",
      "Trace::crossing() interpola a passagem por 28,35% (" + num(y28, 1) + " RPM) e 63,21% (" + num(y63, 1) + " RPM) do degrau (com mediana de 3 blocos e reserva por área no Modo 2):",
      "t_28 ≈ " + num(Math.max(0, t28Est), 3) + " s   |   t_63 ≈ " + num(t63Est, 3) + " s\n" +
      "τ = 1,5 · (t_63 − t_28) = " + num(m.tau, 4) + " s   |   L = máx(0; t_63 − τ) = " + num(m.L, 4) + " s"
    );
    addPasso(
      ol,
      "3. Conversão exata de G(s) para G(z) por ZOH",
      "include/model.h · linhas 169–174",
      "Model::toDiscreteZ() discretiza a planta contínua para o período Ts = " + num(z.Ts, 3) + " s:",
      "a1 = −exp(−Ts / τ) = −exp(−" + num(z.Ts, 3) + " / " + num(m.tau, 4) + ") = " + num(z.a1, 6) + "  (polo z = " + num(-z.a1, 6) + ")\n" +
      "b1 = K · (1 + a1) = " + num(m.K, 4) + " · (1 " + (z.a1 < 0 ? "− " : "+ ") + num(Math.abs(z.a1), 6) + ") = " + num(z.b1, 6) + "\n" +
      "nk = round(L / Ts) + 1 = round(" + num(m.L, 4) + " / " + num(z.Ts, 3) + ") + 1 = " + z.nk + " amostras"
    );
    if (tauF > 0) {
      const tFast = Math.min(m.tau, tauF), tSlow = Math.max(m.tau, tauF);
      const tauEq = tSlow + 0.5 * tFast, lagEq = m.L + 0.5 * tFast;
      const lam = Math.max(1.2, 2 * tauEq, 3 * lagEq, 10 * z.Ts);
      addPasso(
        ol,
        "4. Sintonia SIMC com regra da metade de Skogestad (Modo 2)",
        "include/model.h · linhas 140–151",
        "Inclui o filtro digital IIR F(z) (τf = " + num(tauF, 2) + " s) no modelo equivalente antes de calcular os ganhos:",
        "τ_eq = " + num(tSlow, 3) + " + 0,5·" + num(tFast, 3) + " = " + num(tauEq, 4) + " s   |   L_eq = " + num(m.L, 3) + " + 0,5·" + num(tFast, 3) + " = " + num(lagEq, 4) + " s\n" +
        "λ_padrao = máx(1,2; 2·τ_eq; 3·L_eq) = " + num(lam, 3) + " s  →  na placa: Kp = " + num(m.kp, 6) + ", Ki = " + num(m.ki, 6)
      );
    } else {
      const lam = Math.max(m.tau, 3 * m.L, 10 * z.Ts);
      addPasso(
        ol,
        "4. Sintonia SIMC dos ganhos Kp e Ki (Modo 1)",
        "include/model.h · linhas 152–155",
        "Calcula os ganhos proporcionais e integrais a partir de K, τ e L:",
        "λ = máx(τ; 3L; 10·Ts) = " + num(lam, 3) + " s\n" +
        "Kp = τ / [K·(λ + L)] = " + num(m.kp, 6) + "   |   Ki = Kp / mín(τ; 4(λ + L)) = " + num(m.ki, 6)
      );
    }
    const tetoCtrl = cfg && cfg.modo_op === 2 && Number.isFinite(cfg.max) ? Math.max(base + step, cfg.max) : (base + step);
    addPasso(
      ol,
      "5. Controlador PI digital C(z) executado a cada 20 ms",
      "src/main.cpp:164–165 · include/model.h:196–200",
      "Equivalência direta entre PiController::update() e a função discreta por Euler regressivo:",
      "q0 = Kp + Ki·Ts = " + num(m.kp, 6) + " + " + num(m.ki, 6) + "·" + num(z.Ts, 3) + " = " + num(z.q0, 6) + "\n" +
      "q1 = −Kp = " + num(z.q1, 6) + "   →   Δu[k] = q0·e[k] + q1·e[k−1]  (saturado em [" + num(base, 0) + "%, " + num(tetoCtrl, 0) + "%])"
    );
  }

  function atualizarSintonia() {
    if (!selecionado) return;
    const tipo = document.querySelector("input[name=sintonia]:checked")?.value || "padrao";
    const dt = (B.placa.cfg?.amostra_ms || 20) / 1000;
    const s = sintonia(selecionado, tipo, dt);
    const Eq = window.Equacoes;
    const dicaEl = el("sintoniaDica");
    const prevEl = el("sintoniaPrevia");
    if (Eq) {
      dicaEl.replaceChildren(Eq.sintoniaDica(tipo, s.tauF > 0));
      prevEl.replaceChildren(Eq.sintoniaPrevia(s, num));
      prevEl.className = "m-previa";
    } else {
      dicaEl.textContent = s.tauF > 0 ? SINTONIAS_FILTRO[tipo] : SINTONIAS[tipo].dica;
      prevEl.textContent = "Kp = " + num(s.kp, 6) + " · Ki = " + num(s.ki, 6) + " · Ti = " + num(s.Ti, 3) + " s · λ = " + num(s.lambda, 3) + " s" + (s.tauF > 0 ? " (τf = " + num(s.tauF, 2) + " s)" : "");
    }
    const igual = mesmosGanhos(s, selecionado);
    el("aplicarSintonia").disabled = igual || !B.conexao.pronto || B.placa.modo !== 0;
    el("aplicarSintonia").textContent = igual ? "Sintonia já está na placa" : "Enviar ao Uno com esta sintonia";
  }

  function renderBiblioteca() {
    const ul = el("biblioteca");
    ul.replaceChildren();
    el("bibliotecaVazia").hidden = biblioteca.length > 0;
    const cfg = B.placa.cfg;
    const podeEnviar = B.conexao.pronto && B.placa.modo === 0 && B.placa.fw >= 2;
    for (const m of biblioteca) {
      const li = document.createElement("li");
      const naPlaca = selecionado && mesmaPlanta(m, selecionado) && mesmosGanhos(m, selecionado);
      if (naPlaca) li.className = "na-placa";
      const topo = document.createElement("div"); topo.className = "bib-topo";
      const nome = document.createElement("strong"); nome.textContent = m.nome;
      topo.append(nome);
      if (naPlaca) { const t = document.createElement("span"); t.className = "tag ok"; t.textContent = "na placa"; topo.append(t); }
      const resumo = document.createElement("small");
      const d = new Date(m.criadoEm);
      resumo.textContent = funcaoTransferencia(m) + " · " + num(m.low, 0) + "–" + num(m.high, 0) + " RPM" + (isNaN(d) ? "" : " · " + d.toLocaleDateString("pt-BR"));
      li.append(topo, resumo);
      if (m.descricao) { const p = document.createElement("small"); p.className = "desc"; p.textContent = m.descricao; li.append(p); }
      const probs = problemas(m, cfg);
      if (probs.length) { const p = document.createElement("small"); p.className = "erro"; p.textContent = "⚠ " + probs.join("; "); li.append(p); }
      const acoes = document.createElement("div"); acoes.className = "bib-acoes";
      const botao = (texto, fn, titulo, desabilitado) => {
        const b = document.createElement("button"); b.textContent = texto; b.onclick = fn;
        if (titulo) b.title = titulo; b.disabled = Boolean(desabilitado); acoes.append(b); return b;
      };
      botao("Enviar ao Uno", () => enviarAoUno(m), podeEnviar ? "Grava este modelo na placa (comando M)" : "Conecte o Uno e deixe-o em repouso", !podeEnviar || probs.length > 0 || naPlaca);
      botao("Exportar JSON", () => B.notice("Modelo salvo como " + baixar(m) + "."));
      botao("Renomear", async () => {
        const r = await editarNome("Renomear modelo", m.nome, m.descricao || "");
        if (!r) return;
        atualizar(m.id, { nome: r.nome || m.nome, descricao: r.descricao }); renderModelo(); B.emit("biblioteca");
      });
      botao("Excluir", () => { if (confirm("Excluir \"" + m.nome + "\" da biblioteca deste navegador?")) { remover(m.id); renderModelo(); B.emit("biblioteca"); } });
      li.append(acoes);
      ul.append(li);
    }
  }

  async function enviarAoUno(m, ganhos) {
    const probs = problemas(m, B.placa.cfg);
    if (probs.length) { B.notice("Modelo recusado: " + probs.join("; ") + "."); return false; }
    if (!B.conexao.pronto) { B.notice("Conecte o Uno antes de enviar o modelo."); return false; }
    if (B.placa.modo !== 0) { B.notice("Pare o motor (PARAR) antes de trocar o modelo."); return false; }
    const ok = await B.serial.enviar(linhaM(m, ganhos));
    if (ok) B.notice("Modelo enviado ao Uno. A placa confere os valores e responde nos eventos.");
    return ok;
  }

  // Janela com nome e descrição (no lugar de prompt(), que não mostra os dois campos juntos).
  function editarNome(titulo, nome, descricao) {
    const dlg = el("dlgModelo");
    if (!dlg || !dlg.showModal) {
      const n = prompt(titulo, nome); if (n === null) return Promise.resolve(null);
      return Promise.resolve({ nome: n.trim(), descricao });
    }
    el("dlgTitulo").textContent = titulo;
    el("dlgNome").value = nome || "";
    el("dlgDesc").value = descricao || "";
    dlg.returnValue = "";
    dlg.showModal();
    el("dlgNome").focus(); el("dlgNome").select();
    return new Promise(resolve => {
      dlg.addEventListener("close", () => {
        resolve(dlg.returnValue === "ok" ? { nome: el("dlgNome").value.trim(), descricao: el("dlgDesc").value.trim() } : null);
      }, { once: true });
    });
  }

  async function salvarAtual(pedirNome) {
    if (!selecionado) return null;
    let nome = selecionado.nome, descricao = selecionado.descricao || "";
    if (pedirNome) {
      const r = await editarNome("Salvar modelo na biblioteca", nome || nomePadrao(selecionado), descricao);
      if (!r) return null;
      nome = r.nome || nomePadrao(selecionado);
      descricao = r.descricao;
    }
    const e = adicionar({ ...selecionado, nome, descricao });
    renderModelo(); B.emit("biblioteca");
    return e;
  }

  // Novo modelo aprovado pelo ensaio D nesta conexão: vai para a biblioteca e,
  // se marcado, baixa o JSON na hora.
  B.on("modelo-novo", () => {
    const { m } = modeloAtual();
    if (!m) return;
    const e = adicionar(m);
    renderModelo(); B.emit("biblioteca");
    let msg = "Ensaio D aprovado. Modelo salvo na biblioteca como \"" + e.nome + "\".";
    if (el("autoBaixar").checked) msg += " JSON baixado como " + baixar(e) + ".";
    B.notice(msg + " Use Renomear para anotar a condição do ensaio.");
  });
  for (const ev of ["modelo", "cfg", "estado", "conexao"]) B.on(ev, renderModelo);

  // Botões do cartão
  el("salvarBiblioteca").onclick = () => salvarAtual(true);
  el("exportarModelo").onclick = () => { if (selecionado) B.notice("Modelo salvo como " + baixar(entradaAtual ? { ...selecionado, ...entradaAtual, kp: selecionado.kp, ki: selecionado.ki } : selecionado) + "."); };
  el("importarModelo").onclick = () => el("fileModelo").click();
  el("fileModelo").onchange = async ev => {
    const arquivos = [...ev.target.files]; ev.target.value = "";
    for (const f of arquivos) {
      try {
        const m = deJSON(JSON.parse(await f.text()));
        const probs = problemas(m, null);
        if (probs.length) { B.notice(f.name + ": " + probs.join("; ") + "."); continue; }
        if (!m.nome) m.nome = f.name.replace(/\.json$/i, "");
        const e = adicionar(m);
        const compat = problemas(e, B.placa.cfg);
        B.notice("\"" + e.nome + "\" importado para a biblioteca." + (compat.length ? " Atenção: " + compat.join("; ") + "." : B.conexao.pronto ? " Clique em Enviar ao Uno para usá-lo." : ""));
      } catch (err) {
        B.notice(f.name + ": arquivo de modelo inválido (" + err.message + ").");
      }
    }
    renderModelo(); B.emit("biblioteca");
  };
  for (const r of document.querySelectorAll("input[name=sintonia]")) r.onchange = atualizarSintonia;
  el("aplicarSintonia").onclick = async () => {
    if (!selecionado) return;
    const tipo = document.querySelector("input[name=sintonia]:checked")?.value || "padrao";
    const s = sintonia(selecionado, tipo, (B.placa.cfg?.amostra_ms || 20) / 1000);
    if (tipo === "rapida" && !confirm("A sintonia rápida reage mais forte ao ruído do encoder e às folgas da engrenagem. Enviar mesmo assim?")) return;
    if (await enviarAoUno(selecionado, s)) {
      // A nova sintonia vira uma entrada própria na biblioteca quando a placa confirmar.
      B.once("modelo", () => { const { m } = modeloAtual(); if (m) { adicionar({ ...m, nome: (entradaAtual?.nome || nomePadrao(m)).replace(/ · sintonia .*/, "") + " · sintonia " + SINTONIAS[tipo].nome.toLowerCase() }); renderModelo(); } });
    }
  };
  try { el("autoBaixar").checked = localStorage.getItem(CHAVE_AUTO) !== "0"; } catch {}
  el("autoBaixar").onchange = e => { try { localStorage.setItem(CHAVE_AUTO, e.target.checked ? "1" : "0"); } catch {} };

  // API usada pelo controle de velocidade (favoritos por modelo) e pelo painel Domínio Z.
  B.modelos = {
    atual: () => modeloAtual(),
    favoritos: () => modeloAtual().e?.favoritos || [],
    alternarFavorito(rpm) {
      let { e } = modeloAtual();
      if (!e) { if (!selecionado) return false; e = adicionar({ ...selecionado }); }
      if (!e) return false;
      const r = Math.round(rpm);
      const fav = e.favoritos.includes(r) ? e.favoritos.filter(x => x !== r) : [...e.favoritos, r].sort((a, b) => a - b).slice(-8);
      atualizar(e.id, { favoritos: fav });
      renderBiblioteca();
      return fav.includes(r);
    },
    enviarAoUno: (m, ganhos) => enviarAoUno(m, ganhos),
    adicionar: m => { const e = adicionar(m); renderModelo(); B.emit("biblioteca"); return e; },
    problemas: (m, cfg) => problemas(m, cfg === undefined ? B.placa.cfg : cfg),
    deJSON,
    // Exposto para testes no console.
    _interno: { paraJSON, deJSON, problemas, linhaM, sintonia, funcaoTransferencia, discretoZ, funcaoTransferenciaZ, funcaoControladorZ }
  };
  renderModelo();
})();
