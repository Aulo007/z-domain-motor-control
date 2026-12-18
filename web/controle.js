"use strict";
// Controle de velocidade: controle deslizante limitado à faixa do modelo, ajuste fino,
// atalhos de RPM, favoritos, prazo da sessão, PARAR e acompanhamento do ensaio D.
(() => {
  const B = window.Bancada;
  const el = id => document.getElementById(id);
  const num = (v, d = 1) => Number.isFinite(v) ? v.toLocaleString("pt-BR", { maximumFractionDigits: d }) : "—";
  let alvo = null, arrastando = false, envioPendente = null, confirmouPartida = false;
  let ultimo = { last: null, running: false, session: null, terminal: null };
  let chaveModelo = "", refAnterior = null;

  function limites() {
    const m = B.placa.modelo;
    if (!m) return null;
    const cfg = B.placa.cfg;
    let teto = m.high;
    let estendida = false;
    if (cfg && cfg.modo_op === 2 && Number.isFinite(cfg.max) && Number.isFinite(cfg.base) &&
        Number.isFinite(cfg.step) && cfg.max > cfg.base + cfg.step + 1e-3 && Number.isFinite(m.K) && m.K > 0) {
      const extraDuty = cfg.max - (cfg.base + cfg.step);
      const tetoSeg = Number.isFinite(cfg.maxrpm) && cfg.maxrpm > 1 ? cfg.maxrpm - 1 : Infinity;
      teto = Math.max(m.high, Math.min(tetoSeg, m.high + 1.60 * m.K * extraDuty));
      estendida = teto > m.high + 0.5;
    }
    const lo = Math.ceil(m.low), hi = Math.floor(teto);
    const medidoHi = Math.max(lo, Math.floor(m.high));
    return hi > lo
      ? { lo, hi, medidoHi, estendida, maxPwm: cfg?.max ?? null }
      : { lo: m.low, hi: teto, medidoHi: m.high, estendida, maxPwm: cfg?.max ?? null };
  }
  const clamp = v => { const l = limites(); return l ? Math.min(l.hi, Math.max(l.lo, v)) : v; };

  // Situação atual, a partir da telemetria e das linhas "# estado".
  function situacao() {
    if (!B.conexao.ativo) return "desconectado";
    if (!B.conexao.pronto) return "iniciando";
    const { last, running, session } = ultimo;
    const modo = B.placa.modo;
    if (running && session?.diagnostic) return "ensaioD";
    if (modo === 3 || modo === 4) return "ensaioD";
    if ((running && last && last[1] === 6) || modo === 6) return "parando";
    if (running && last && last[1] === 5) return "regulando";
    if (running && last && last[1] === 2) return "base";
    if (modo === 5) return "regulando";
    if (modo === 2) return "base";
    if (B.placa.fw && B.placa.fw < 2) return "firmwareAntigo";
    if (!B.placa.modelo) return "semModelo";
    return "repouso";
  }

  function definirAlvo(v) {
    if (!Number.isFinite(v)) return;
    alvo = Math.round(clamp(v));
    el("sliderRpm").value = String(alvo);
    if (document.activeElement !== el("rpmDesejada")) el("rpmDesejada").value = String(alvo);
    atualizarTela();
  }

  async function enviarAlvo() {
    clearTimeout(envioPendente); envioPendente = null;
    if (alvo === null) return;
    await B.serial.enviar("T" + alvo);
  }
  // Ajustes rápidos (cliques seguidos em +1) viram um único comando.
  function agendarEnvio(ms = 220) {
    clearTimeout(envioPendente);
    envioPendente = setTimeout(enviarAlvo, ms);
  }
  // Na regulação (ou conferência de base), aplica na hora; em repouso só posiciona.
  function aplicarSeRegulando(imediato) {
    const s = situacao();
    if (s === "regulando" || s === "base") imediato ? enviarAlvo() : agendarEnvio();
  }

  async function iniciarOuAplicar() {
    const s = situacao();
    if (alvo === null) return;
    if (s === "repouso") {
      if (!confirmouPartida && !confirm("O motor vai partir e o PI vai regular em " + alvo + " RPM.\n\nÁrea livre, proteções conferidas e parada física ao alcance?")) return;
      confirmouPartida = true;
      await enviarAlvo();
    } else if (s === "regulando" || s === "base" || s === "parando") {
      await enviarAlvo();
    }
  }

  function parar() {
    clearTimeout(envioPendente); envioPendente = null;
    if (!B.conexao.ativo) return;
    B.serial.enviar("S");
  }

  function renderPresets() {
    const box = el("presets");
    box.replaceChildren();
    const l = limites();
    if (!l) return;
    const fav = B.modelos ? B.modelos.favoritos() : [];
    const itens = (l.estendida
      ? [
          ["Mín", l.lo],
          ["Topo D", l.medidoHi],
          ["50%", (l.lo + l.hi) / 2],
          ["75%", l.lo + 0.75 * (l.hi - l.lo)],
          ["Máx (" + num(l.maxPwm, 0) + "% PWM)", l.hi]
        ]
      : [
          ["Mín", l.lo], ["25%", l.lo + 0.25 * (l.hi - l.lo)], ["50%", (l.lo + l.hi) / 2],
          ["75%", l.lo + 0.75 * (l.hi - l.lo)], ["Máx", l.hi]
        ]
    ).map(([r, v]) => [r, Math.round(v), false]);
    for (const f of fav) if (f >= l.lo && f <= l.hi) itens.push(["★ " + f, f, true]);
    for (const [rotulo, v, favorito] of itens) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip" + (favorito ? " fav" : "");
      b.dataset.rpm = String(v);
      b.textContent = favorito ? rotulo : rotulo + " · " + v;
      b.title = favorito ? "RPM favorita deste modelo" : v + " RPM";
      b.onclick = () => { definirAlvo(v); aplicarSeRegulando(true); };
      box.append(b);
    }
  }

  function atualizarTela() {
    const s = situacao();
    const l = limites();
    const { last, session } = ultimo;
    const cfg = B.placa.cfg;
    const ativo = s === "repouso" || s === "regulando" || s === "base" || s === "parando";

    // Faixa e controle deslizante
    const slider = el("sliderRpm");
    if (l) {
      slider.min = String(l.lo); slider.max = String(l.hi); slider.step = "1";
      el("faixaMin").textContent = num(l.lo, 0) + " RPM";
      el("faixaMax").textContent = num(l.hi, 0) + " RPM";
      const centro = el("faixaCentro");
      if (centro) {
        centro.textContent = l.estendida
          ? "ensaio D até " + num(l.medidoHi, 0) + " RPM · liberada até " + num(l.maxPwm, 0) + "% PWM"
          : "faixa medida no ensaio D";
      }
      const chave = l.lo + "|" + l.hi + "|" + l.medidoHi;
      if (chave !== chaveModelo || alvo === null) {
        chaveModelo = chave;
        const meioMedido = (l.lo + (l.medidoHi || l.hi)) / 2;
        const inicial = cfg && cfg.alvo > 0 && cfg.alvo >= l.lo && cfg.alvo <= l.hi ? cfg.alvo : meioMedido;
        alvo = Math.round(inicial);
        slider.value = String(alvo); el("rpmDesejada").value = String(alvo);
        renderPresets();
      }
    } else {
      el("faixaMin").textContent = "—"; el("faixaMax").textContent = "—";
      const centro = el("faixaCentro");
      if (centro) centro.textContent = "faixa medida no ensaio D";
    }
    const pct = l && alvo !== null ? (alvo - l.lo) / (l.hi - l.lo || 1) * 100 : 0;
    slider.style.setProperty("--p", pct + "%");
    for (const x of [slider, el("rpmDesejada"), ...document.querySelectorAll(".ajuste button, #presets button")]) x.disabled = !ativo || !l;
    for (const c of document.querySelectorAll("#presets .chip")) c.classList.toggle("ativo", Number(c.dataset.rpm) === alvo);
    el("btnFavorito").disabled = !l || alvo === null;
    const fav = B.modelos ? B.modelos.favoritos() : [];
    el("btnFavorito").textContent = alvo !== null && fav.includes(alvo) ? "★ Favorita" : "☆ Favoritar";

    // Botão principal
    const btn = el("btnIniciar");
    const ref = last && (last[1] === 5 || last[1] === 2) ? last[6] : null;
    if (s === "repouso") { btn.textContent = "▶ Iniciar regulação em " + num(alvo, 0) + " RPM"; btn.disabled = alvo === null; }
    else if (s === "parando") { btn.textContent = "▶ Retomar em " + num(alvo, 0) + " RPM"; btn.disabled = alvo === null || !B.placa.modelo; }
    else if (s === "base") { btn.textContent = "Conferindo a base… alvo " + num(alvo, 0) + " RPM"; btn.disabled = ref !== null && Math.abs(ref - alvo) < 0.05; }
    else if (s === "regulando") { btn.textContent = ref !== null && Math.abs(ref - alvo) < 0.05 ? "Regulando em " + num(ref, 0) + " RPM" : "Aplicar " + num(alvo, 0) + " RPM"; btn.disabled = ref !== null && Math.abs(ref - alvo) < 0.05; }
    else { btn.textContent = "▶ Iniciar regulação"; btn.disabled = true; }
    el("btnInicial").disabled = s !== "regulando";
    const btnParar = el("btnParar");
    btnParar.disabled = !B.conexao.ativo;
    const rotuloParar = s === "parando" ? "■ CORTAR AGORA " : "■ PARAR ";
    if (btnParar.dataset.rotulo !== rotuloParar) {
      btnParar.dataset.rotulo = rotuloParar;
      const sm = document.createElement("small");
      sm.textContent = "Esc";
      btnParar.replaceChildren(document.createTextNode(rotuloParar), sm);
    }
    btnParar.title = s === "parando"
      ? "Zera o PWM imediatamente (2º clique / Esc)"
      : "Desacelera o PWM suavemente até zero (2º Esc corta na hora)";

    // Etiqueta e mensagem
    const tags = {
      desconectado: ["Desconectado", ""], iniciando: ["Iniciando…", ""], semModelo: ["Sem modelo", "alerta"],
      firmwareAntigo: ["Firmware antigo", "alerta"], repouso: ["Em repouso", ""], base: ["Conferindo base", "aviso"],
      regulando: ["Regulando", "ok"], parando: ["Desacelerando…", "aviso"], ensaioD: ["Ensaio D", "aviso"]
    };
    el("faseTag").textContent = tags[s][0]; el("faseTag").className = "tag " + tags[s][1];
    const baseSeg = cfg?.modo_op === 2 ? 6 : 10;
    const msgs = {
      desconectado: "Conecte o Uno para comandar a velocidade.",
      iniciando: "Aguardando o Uno reiniciar…",
      semModelo: "Sem modelo na placa: rode o ensaio D ou envie um modelo da biblioteca. A velocidade só pode ser regulada dentro da faixa medida.",
      firmwareAntigo: "O firmware gravado é antigo. Regrave o firmware desta pasta para usar o controle direto de RPM.",
      repouso: "Escolha a RPM e clique em Iniciar. A placa confere a base por ~" + baseSeg + " s com PWM fixo e então fecha o PI.",
      base: "Conferência de base: PWM fixo enquanto a placa compara a RPM com o modelo. Depois o PI assume.",
      regulando: el("aplicarAuto").checked ? "Arraste o controle: a nova referência é aplicada ao soltar." : "Ajuste o valor e clique em Aplicar.",
      parando: "Desacelerando o PWM em rampa suave até zero. Clique em CORTAR AGORA (ou Esc) para zerar imediatamente.",
      ensaioD: "Ensaio D em curso. Os comandos de velocidade voltam quando ele terminar. PARAR cancela o ensaio."
    };
    el("controleMsg").textContent = msgs[s];

    // Prazo da sessão
    const sessaoS = cfg?.sessao_s || 180;
    const emSessao = (s === "regulando" || s === "base") && last;
    const restante = emSessao ? Math.max(0, sessaoS - last[0] / 1000) : sessaoS;
    el("sessaoBarra").style.width = (emSessao ? restante / sessaoS * 100 : 0) + "%";
    el("sessaoBarra").className = emSessao && restante < 20 ? "fim" : "";
    const mmss = t => Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
    el("sessaoTexto").textContent = emSessao
      ? "Sessão termina em " + mmss(restante) + " · depois o PWM volta a zero (clique Iniciar para outra sessão)"
      : "Cada sessão de regulação dura até " + mmss(sessaoS) + " (sessao_s no config.h).";

    // Ensaio D
    const emD = s === "ensaioD";
    const totalEtapas = (emD && session?.diagnostic?.total) || cfg?.etapas || session?.diagnostic?.total || 7;
    const etapa = emD && session?.diagnostic ? session.diagnostic.stage : 0;
    const descPat = el("dDescPatamares");
    if (descPat) {
      descPat.textContent = totalEtapas === 3
        ? "três patamares de PWM (~1 minuto no Modo 2)"
        : cfg?.etapas === 7 || session?.diagnostic?.total === 7
          ? "sete patamares de PWM"
          : "patamares de PWM";
    }
    el("etapas").style.columns = totalEtapas <= 3 ? "1" : "";
    for (const [i, li] of [...el("etapas").children].entries()) {
      li.hidden = i >= totalEtapas;
      li.className = etapa === 0 ? "" : i + 1 < etapa ? "feito" : i + 1 === etapa ? "atual" : "";
    }
    el("cmdD").disabled = !(B.conexao.pronto && B.placa.modo === 0);
    el("cmdD").textContent = emD ? "Ensaio em curso…" : "Iniciar ensaio D";
    if (emD && session?.diagnostic && last) {
      const noEstagio = (last[0] - (session.diagnostic.since || 0)) / 1000;
      el("dInfo").textContent = "Etapa " + etapa + "/" + totalEtapas + " · PWM " + num(last[5], 2) + "% · janela de " + session.diagnostic.window + " s · " + num(noEstagio, 0) + " s nesta etapa · " + num(last[0] / 1000, 0) + " s no total";
    } else if (ultimo.terminal && session?.diagnostic) {
      el("dInfo").textContent = "Último ensaio: " + ultimo.terminal;
    } else {
      el("dInfo").textContent = "";
    }
  }

  // Eventos da interface
  const slider = el("sliderRpm");
  slider.addEventListener("pointerdown", () => { arrastando = true; });
  slider.addEventListener("input", () => {
    alvo = Number(slider.value);
    el("rpmDesejada").value = String(alvo);
    atualizarTela();
  });
  slider.addEventListener("change", () => {
    arrastando = false;
    alvo = Number(slider.value);
    if (el("aplicarAuto").checked) aplicarSeRegulando(true);
    atualizarTela();
  });
  window.addEventListener("pointerup", () => { arrastando = false; });
  const entrada = el("rpmDesejada");
  entrada.addEventListener("change", () => {
    const v = Number(String(entrada.value).replace(",", "."));
    if (!Number.isFinite(v) || entrada.value === "") { entrada.value = alvo ?? ""; return; }
    const l = limites();
    if (l && (v < l.lo || v > l.hi)) {
      B.notice("A referência fica limitada a " + l.lo + "–" + l.hi + " RPM" + (l.estendida ? " (teto de " + num(l.maxPwm, 0) + "% PWM no Modo 2)." : " (faixa medida)."));
    }
    definirAlvo(v);
    entrada.value = String(alvo);
  });
  entrada.addEventListener("keydown", e => { if (e.key === "Enter") { entrada.dispatchEvent(new Event("change")); aplicarSeRegulando(true); } });
  for (const b of document.querySelectorAll(".ajuste button[data-delta]")) {
    b.onclick = () => { definirAlvo((alvo ?? 0) + Number(b.dataset.delta)); aplicarSeRegulando(false); };
  }
  el("btnIniciar").onclick = iniciarOuAplicar;
  el("btnInicial").onclick = () => B.serial.enviar("R");
  el("btnParar").onclick = parar;
  el("btnFavorito").onclick = () => {
    if (alvo === null || !B.modelos) return;
    const ficou = B.modelos.alternarFavorito(alvo);
    B.notice(ficou ? alvo + " RPM adicionada aos favoritos deste modelo." : alvo + " RPM removida dos favoritos.");
    renderPresets(); atualizarTela();
  };
  el("aplicarAuto").onchange = atualizarTela;
  el("cmdD").onclick = () => {
    const modoRapido = B.placa.cfg?.etapas === 3;
    const resumo = modoRapido
      ? "O ensaio D movimenta o eixo em três patamares de PWM (~1 minuto)."
      : "O ensaio D movimenta o eixo em sete patamares de PWM e pode levar de 2 a 10 minutos.";
    if (!confirm(resumo + "\n\nMantenha a carga (lâmpada) fixa durante todo o ensaio. Área livre e acionamento conferidos?")) return;
    B.serial.enviar("D");
  };
  // Esc = PARAR, em qualquer lugar da página.
  document.addEventListener("keydown", e => { if (e.key === "Escape" && B.conexao.ativo) { e.preventDefault(); parar(); B.notice("PARAR enviado (tecla Esc)."); } });

  B.on("render", d => {
    ultimo = d;
    // Acompanha a referencia real da placa (R, corte na faixa) quando ela muda,
    // exceto durante a edicao pelo operador.
    const ref = d.last && d.running && d.last[1] === 5 ? d.last[6] : null;
    if (ref !== null && ref !== refAnterior && !arrastando && !envioPendente && document.activeElement !== el("rpmDesejada")) {
      definirAlvo(ref);
    }
    refAnterior = ref;
    atualizarTela();
  });
  // Modo de operacao gravado no firmware (MODO_OPERACAO no config.h).
  function mostrarModo() {
    const m = B.conexao.ativo ? B.placa.cfg?.modo_op : null;
    const tag = el("modoOp");
    tag.hidden = !m;
    if (m === 2) { tag.textContent = "Modo 2 · bypass (PWM até " + num(B.placa.cfg?.max ?? 90, 0) + "%)"; tag.className = "pill aviso"; tag.title = "Pulsos reversos ignorados, ensaio D rápido em 3 patamares (5–15% PWM, ~1 min), base em 6 s, regulação até " + num(B.placa.cfg?.max ?? 90, 0) + "% de PWM e parada suave em rampa."; }
    else if (m === 1) { tag.textContent = "Modo 1 · normal"; tag.className = "pill ok"; tag.title = "Critérios padrão de bancada; pulso reverso encerra a sessão."; }
  }
  B.on("cfg", mostrarModo); B.on("conexao", mostrarModo);
  for (const ev of ["modelo", "cfg", "estado", "conexao"]) B.on(ev, () => { if (ev === "modelo") { chaveModelo = ""; renderPresets(); } atualizarTela(); });
  B.on("biblioteca", () => { renderPresets(); atualizarTela(); });
  atualizarTela();
})();
