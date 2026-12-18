"use strict";
// Núcleo do painel: estado compartilhado (Bancada), leitura das linhas do Uno,
// sessões de telemetria, gráfico e eventos. Também lê registros salvos (.log/.csv).
const $ = id => document.getElementById(id);
const header = "t_ms,fase,contagem,delta,rpm,pwm_pct,ref_rpm,perdidas";
const legacyModelPrefix = "# K,tau,L,Kp,Ki,erro_subida,erro_retorno=";
const phases = ["Parada", "Leitura", "Conferência de base", "Degrau", "Retorno", "Controle PI", "Desacelerando"];
const diagnosticStages = ["", "Base inicial", "Ajuste do modelo", "Primeiro retorno", "Meio degrau", "Retorno do meio degrau", "Repetição do degrau", "Retorno final"];
const fmt = (value, digits = 1) => Number.isFinite(value) ? value.toLocaleString("pt-BR", { maximumFractionDigits: digits }) : "—";
const noData = "Nenhuma linha de telemetria reconhecida. Confira o formato do firmware.";

// ---------------------------------------------------------------------------
// Estado compartilhado e barramento de eventos entre os módulos do painel.
// ---------------------------------------------------------------------------
window.Bancada = (() => {
  const ouvintes = {};
  const B = {
    // O que a placa informou: configuração (# cfg), modelo (# modelo), modo (# estado / telemetria).
    placa: { cfg: null, fw: 0, modelo: null, modeloZ: null, modo: null, alvo: null },
    conexao: { ativo: false, pronto: false },
    live: false,
    on(ev, fn) { (ouvintes[ev] ||= []).push(fn); },
    once(ev, fn) { const w = d => { B.off(ev, w); fn(d); }; B.on(ev, w); },
    off(ev, fn) { ouvintes[ev] = (ouvintes[ev] || []).filter(f => f !== fn); },
    emit(ev, dado) { for (const fn of (ouvintes[ev] || []).slice()) { try { fn(dado); } catch (e) { console.error(e); } } },
    notice(texto) { $("notice").textContent = texto; },
    serial: { enviar: async () => false },
    resetPlaca() { B.placa = { cfg: null, fw: 0, modelo: null, modeloZ: null, modo: null, alvo: null }; B.emit("cfg"); B.emit("modelo"); B.emit("estado"); }
  };
  return B;
})();

const all = [];
let active = -1, generation = 0, timer, fragment = "", preamble = [], lastWasRange = false, drawPending = false;

// "# chave=valor chave=valor" -> objeto. Números viram Number.
function keyValues(line) {
  const out = {};
  for (const [, k, v] of line.matchAll(/(\w+)=(\S+)/g)) out[k] = v !== "" && Number.isFinite(Number(v)) ? Number(v) : v;
  return out;
}

function newSession() {
  const select = $("sessions");
  const followLatest = active === all.length - 1;
  all.push({ rows: [], events: preamble, model: null, faixa: null, diagnostic: null });
  preamble = [];
  if (all.length === 1) select.replaceChildren();
  select.add(new Option("Sessão " + all.length, String(all.length - 1)));
  select.disabled = false;
  if (followLatest) { active = all.length - 1; select.value = String(active); }
}

function parseEvent(line, s) {
  const B = window.Bancada;
  // Linha de serviço do modelo discreto G(z)/C(z): não altera lastWasRange nem polui eventos.
  if (line.startsWith("# modelo_z ")) {
    const kv = keyValues(line);
    if (["Ts", "a1", "b1", "nk", "q0", "q1"].every(k => Number.isFinite(kv[k]))) {
      B.placa.modeloZ = kv;
      B.emit("modelo");
    }
    return;
  }
  const events = s ? s.events : preamble;
  const text = line.slice(1).trim();
  const range = line.match(/^# faixa_rpm=(-?[\d.]+),(-?[\d.]+)$/);
  const wasRange = lastWasRange;
  lastWasRange = Boolean(range);

  const stage = line.match(/^# D etapa=([1-7])\/([1-7]) janela_s=(\d+)$/);
  if (stage && s) s.diagnostic = { stage: Number(stage[1]), total: Number(stage[2]), window: Number(stage[3]), since: s.rows.length ? s.rows[s.rows.length - 1][0] : 0 };

  if (line.startsWith("# cfg ")) {
    B.placa.cfg = keyValues(line);
    B.placa.fw = Number(B.placa.cfg.fw) || 0;
    B.emit("cfg");
    return;  // linhas de serviço não poluem a lista de eventos
  }
  if (line.startsWith("# estado ")) {
    const kv = keyValues(line);
    B.placa.modo = kv.modo;
    B.placa.alvo = kv.alvo;
    if (kv.modelo === 0 && (B.placa.modelo || B.placa.modeloZ)) { B.placa.modelo = null; B.placa.modeloZ = null; B.emit("modelo"); }
    B.emit("estado");
    return;
  }
  if (line === "# modelo nenhum") { B.placa.modelo = null; B.placa.modeloZ = null; B.emit("modelo"); return; }
  if (line.startsWith("# modelo origem=")) {
    const kv = keyValues(line);
    const ok = ["low", "high", "K", "tau", "L", "kp", "ki"].every(k => Number.isFinite(kv[k]));
    if (ok) {
      B.placa.modelo = kv;
      B.placa.modeloZ = null;
      if (s) s.model = [kv.K, kv.tau, kv.L, kv.kp, kv.ki, kv.es, kv.er];
      if (s) s.faixa = [kv.low, kv.high];
      B.emit("modelo");
      // Logo depois do relatório legado (faixa_rpm) = ensaio D recém-aprovado.
      if (kv.origem === "D" && wasRange && B.live) B.emit("modelo-novo");
    }
    return;
  }
  // Formato legado (registros antigos e relatório do D).
  if (line.startsWith(legacyModelPrefix) && s) {
    const fields = line.slice(legacyModelPrefix.length).split(",");
    const values = fields.map(Number);
    if (fields.length === 7 && fields.every(x => x.trim()) && values.every(Number.isFinite)) s.model = values;
  }
  if (range && s) s.faixa = [Number(range[1]), Number(range[2])];
  events.push({ t: s && s.rows.length ? s.rows[s.rows.length - 1][0] : null, text });
  if (events.length > 120) events.shift();
  B.emit("evento", text);
}

function parseLine(raw) {
  const line = raw.trim();
  if (!line) return;
  if (line === header) { newSession(); return; }
  const s = all[all.length - 1];
  if (line.startsWith("#")) { parseEvent(line, s); return; }
  const fields = line.split(",");
  if (fields.length !== 8 || fields.some(x => !x.trim())) return;
  const v = fields.map(Number);
  if (!v.every(Number.isFinite) || !Number.isInteger(v[1]) || !phases[v[1]] || v[0] < 0) return;
  if (!s || (s.rows.length && v[0] < s.rows[s.rows.length - 1][0])) newSession();
  all[all.length - 1].rows.push(v);
  window.Bancada.placa.modo = v[1];
}

function ingest(text, complete) {
  const lines = (fragment + text).split(/\r?\n/);
  fragment = lines.pop();
  lines.forEach(parseLine);
  if (complete && fragment) { parseLine(fragment); fragment = ""; }
}

function reset(label) {
  clearTimeout(timer); generation++; all.length = 0;
  active = -1; fragment = ""; preamble = []; lastWasRange = false;
  $("sessions").replaceChildren(new Option("Sem registro")); $("sessions").disabled = true;
  $("source").textContent = label; $("notice").textContent = ""; render();
  return generation;
}

// ---------------------------------------------------------------------------
// Gráfico: RPM medida (verde), referência (laranja tracejado), PWM (cinza, eixo direito)
// e a faixa de regulação do modelo (faixa sombreada).
// ---------------------------------------------------------------------------
function niceStep(span) {
  const raw = span / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}
function chart(allRows) {
  const c = $("chart"), rect = c.getBoundingClientRect();
  if (!rect.width) return;
  const scale = Math.min(window.devicePixelRatio || 1, 3);
  c.width = Math.round(rect.width * scale); c.height = Math.round(rect.height * scale);
  const ctx = c.getContext("2d"); ctx.scale(scale, scale);
  const showPwm = $("mostrarPwm").checked;
  const x0 = 56, right = rect.width - (showPwm ? 52 : 18), y0 = 14, base = rect.height - 28;
  const windowS = Number($("janela").value) || 0;
  const tEnd = allRows.length ? allRows[allRows.length - 1][0] / 1000 : 10;
  const tStart = windowS && tEnd > windowS ? tEnd - windowS : 0;
  let first = 0;
  if (tStart > 0) { while (first < allRows.length && allRows[first][0] / 1000 < tStart) first++; }
  const rows = allRows.slice(first);
  const span = Math.max(1, tEnd - tStart);
  const model = window.Bancada.placa.modelo;

  let lo = Infinity, hi = -Infinity, pwmHi = 1;
  for (const v of rows) {
    lo = Math.min(lo, v[4]); hi = Math.max(hi, v[4]);
    if (v[1] === 5 || v[1] === 2) { lo = Math.min(lo, v[6]); hi = Math.max(hi, v[6]); }
    pwmHi = Math.max(pwmHi, v[5]);
  }
  if (model && rows.some(v => v[1] === 5 || v[1] === 2)) { lo = Math.min(lo, model.low); hi = Math.max(hi, model.high); }
  if (!Number.isFinite(lo)) { lo = 0; hi = 100; }
  if (hi - lo < 10) { const mid = (hi + lo) / 2; lo = mid - 5; hi = mid + 5; }
  const step = niceStep(hi - lo);
  lo = Math.max(0, Math.floor(lo / step) * step); hi = Math.ceil(hi / step) * step;
  if (hi <= lo) hi = lo + step;
  const pwmStep = niceStep(pwmHi); pwmHi = Math.ceil(pwmHi * 1.1 / pwmStep) * pwmStep;

  const x = t => x0 + (right - x0) * (t - tStart) / span;
  const y = v => base - (base - y0) * (v - lo) / (hi - lo);
  const yp = v => base - (base - y0) * v / pwmHi;

  if (model && rows.some(v => v[1] === 5 || v[1] === 2)) {
    ctx.fillStyle = "rgba(8,107,85,.06)";
    ctx.fillRect(x0, y(model.high), right - x0, y(model.low) - y(model.high));
  }
  ctx.strokeStyle = "#e0e7df"; ctx.fillStyle = "#53655b"; ctx.font = "11px sans-serif"; ctx.lineWidth = 1;
  ctx.textAlign = "right";
  for (let v = lo; v <= hi + 1e-9; v += step) {
    ctx.beginPath(); ctx.moveTo(x0, y(v)); ctx.lineTo(right, y(v)); ctx.stroke();
    ctx.fillText(fmt(v, 0), x0 - 8, y(v) + 3);
  }
  ctx.save(); ctx.translate(12, (y0 + base) / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = "center"; ctx.fillText("RPM", 0, 0); ctx.restore();
  if (showPwm) {
    ctx.textAlign = "left"; ctx.fillStyle = "#7a827d";
    for (let v = 0; v <= pwmHi + 1e-9; v += pwmStep) ctx.fillText(fmt(v, 1) + "%", right + 6, yp(v) + 3);
  }
  ctx.textAlign = "center"; ctx.fillStyle = "#53655b";
  for (let j = 0; j <= 4; j++) { const t = tStart + span * j / 4; ctx.fillText(fmt(t, t < 10 ? 1 : 0) + " s", x(t), base + 18); }

  // Redução de pontos: no máximo ~2 por pixel, preservando mínimos e máximos da RPM.
  const stride = Math.max(1, Math.floor(rows.length / Math.max(1, (right - x0) * 2)));
  function series(index, color, opts) {
    ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = opts.width || 2;
    ctx.setLineDash(opts.dash || []);
    const yy = opts.pwm ? yp : y;
    let prev = null;
    const point = (v, val) => {
      const px = x(v[0] / 1000), py = yy(val);
      if (prev && v[0] - prev[0] <= 250 + 20 * stride) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
      prev = v;
    };
    for (let i = 0; i < rows.length; i += stride) {
      const v = rows[i];
      if (opts.onlyControl && v[1] !== 5) { prev = null; continue; }
      if (stride > 1 && !opts.onlyControl) {
        let mn = v, mx = v;
        for (let j = i + 1; j < Math.min(rows.length, i + stride); j++) {
          if (rows[j][index] < mn[index]) mn = rows[j];
          if (rows[j][index] > mx[index]) mx = rows[j];
        }
        point(v, mn[index]); point(v, mx[index]);
      } else point(v, v[index]);
    }
    ctx.stroke();
  }
  if (showPwm) series(5, "#9aa39d", { width: 1.2, pwm: true });
  series(4, "#08745c", {});
  series(6, "#c0560f", { dash: [7, 4], width: 2.6, onlyControl: true });
}

// ---------------------------------------------------------------------------
function terminalEvent(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const t = events[i].text;
    if (/^(fim|parado|falha |D cancelado|D reprovado)/.test(t)) return t;
  }
  return null;
}

function stats(rows, ms) {
  const last = rows[rows.length - 1];
  if (!last) return null;
  const from = last[0] - ms, vals = [];
  for (let i = rows.length - 1; i >= 0 && rows[i][0] >= from; i--) vals.push(rows[i]);
  if (vals.length < 3) return null;
  const mean = vals.reduce((a, v) => a + v[4], 0) / vals.length;
  const sd = Math.sqrt(vals.reduce((a, v) => a + (v[4] - mean) ** 2, 0) / vals.length);
  return { mean, sd, n: vals.length };
}

function render() {
  const B = window.Bancada;
  const s = all[active], rows = s ? s.rows : [], last = rows[rows.length - 1];
  const events = s ? s.events : preamble;
  const terminal = terminalEvent(events);
  const running = last && !terminal && last[1] !== 0;
  const st = stats(rows, 1000);
  const speedEl = $("speed");
  if (st) {
    speedEl.textContent = "";
    speedEl.append(fmt(st.mean));
    const dp = document.createElement("span");
    dp.className = "dp";
    dp.textContent = " ± " + fmt(st.sd);
    speedEl.append(dp);
    $("speedAux").textContent = "atual " + fmt(last[4]) + " RPM";
  } else if (last) {
    speedEl.textContent = fmt(last[4]);
    $("speedAux").textContent = "atual · calculando média…";
  } else {
    speedEl.textContent = "—";
    $("speedAux").textContent = "atual — RPM";
  }
  const inControl = running && last[1] === 5;
  $("target").textContent = inControl || (running && last[1] === 2 && !s?.diagnostic) ? fmt(last[6]) : "—";
  const err = inControl && st ? last[6] - st.mean : null;
  $("erro").textContent = err === null ? "—" : (err > 0 ? "+" : "") + fmt(err);
  $("erro").className = err === null ? "" : Math.abs(err) <= Math.max(2, 0.02 * last[6]) ? "bom" : "ruim";
  $("duty").textContent = running ? fmt(last[5], 2) : last ? "0" : "—";
  $("time").textContent = last ? fmt(last[0] / 1000, 1) : "—";

  const diagnostic = s?.diagnostic;
  let phase = last ? phases[last[1]] : "Aguardando dados";
  if (terminal) phase = terminal.charAt(0).toUpperCase() + terminal.slice(1);
  else if (diagnostic && running) phase = "Ensaio D · etapa " + diagnostic.stage + "/" + (diagnostic.total || 7) + " · " + diagnosticStages[diagnostic.stage] + " · janela de " + diagnostic.window + " s";
  else if (running && last[1] === 2) phase = "Conferindo a base com PWM fixo antes de fechar o PI";
  $("phase").textContent = phase;

  $("empty").hidden = Boolean(last); chart(rows);
  $("quality").textContent = last ? fmt(rows.length, 0) + " amostras · " + fmt(last[7], 0) + " linhas omitidas pelo firmware" : "Nenhuma amostra recebida.";
  $("events").replaceChildren(...events.slice(-12).reverse().map(ev => {
    const li = document.createElement("li");
    if (ev.t !== null) { const t = document.createElement("time"); t.textContent = fmt(ev.t / 1000, 1) + " s"; li.append(t); }
    li.append(document.createTextNode(ev.text));
    if (/^falha|recusad|invalid|sem modelo/.test(ev.text)) li.className = "ruim";
    else if (/aprovad|carregado|restaurado/.test(ev.text)) li.className = "bom";
    return li;
  }));
  B.emit("render", { session: s, last, running, terminal });
}

function scheduleDraw() {
  if (drawPending) return;
  drawPending = true;
  requestAnimationFrame(() => { drawPending = false; render(); });
}

$("sessions").onchange = e => { active = Number(e.target.value); render(); };
$("janela").onchange = render;
$("mostrarPwm").onchange = render;
$("open").onclick = () => $("file").click();
$("file").onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  window.Bancada.live = false; window.Bancada.demo = false; window.Bancada.resetPlaca();
  const id = reset("Registro · " + file.name); e.target.value = "";
  try {
    const content = await file.text(); if (id !== generation) return;
    ingest(content, true); render();
    if (!all.some(s => s.rows.length)) $("notice").textContent = noData;
  } catch { if (id === generation) $("notice").textContent = "Falha ao ler o arquivo selecionado."; }
};
$("follow").onclick = async () => {
  if (!window.showOpenFilePicker) {
    $("notice").textContent = "Para acompanhar ao vivo, use Chrome ou Edge no computador. Abrir registro funciona com um arquivo já gravado."; return;
  }
  let handle;
  try { [handle] = await window.showOpenFilePicker(); }
  catch (e) { if (e.name !== "AbortError") $("notice").textContent = "O navegador bloqueou o seletor. Use localhost conforme o guia ou abra um registro salvo."; return; }
  window.Bancada.live = false;
  const id = reset("Acompanhando arquivo · " + handle.name);
  let offset = 0, attempts = 0;
  async function poll() {
    if (id !== generation) return;
    try {
      const file = await handle.getFile();
      if (file.size < offset) { $("notice").textContent = "Arquivo truncado. Selecione-o novamente para iniciar outra leitura."; return; }
      const part = await file.slice(offset).text();
      if (id !== generation) return;
      offset = file.size; attempts = 0;
      if (part) { ingest(part, false); render(); }
      $("notice").textContent = all.some(s => s.rows.length) ? "" : "Aguardando linhas de amostra no arquivo selecionado.";
    } catch (e) {
      if (id !== generation) return;
      if (++attempts >= 5 || e.name === "NotAllowedError") { $("notice").textContent = "Leitura do arquivo interrompida. Selecione o log novamente."; return; }
    }
    timer = setTimeout(poll, 750);
  }
  poll();
};
$("demo").onclick = () => {
  window.Bancada.live = false;
  window.Bancada.demo = true;
  window.Bancada.resetPlaca();
  reset("Demonstração · dados ilustrativos gerados no navegador");
  ingest(
    "# cfg fw=2 base=5.00 step=10.00 max=90.00 maxrpm=1000.0 alvo=0.0 passo=5.00 sessao_s=180 ppr=1000 amostra_ms=20 etapas=3 tau_f=0.50 modo_op=2\n" +
    "# modelo origem=D low=150.00 high=350.00 K=20.00000 tau=0.6500 L=0.0800 kp=0.0258528 ki=0.0287253 es=0.0320 er=0.0410\n" +
    "# modelo_z Ts=0.0200 a1=-0.969699 b1=0.606027 nk=5 q0=0.0264273 q1=-0.0258528\n" +
    "# estado modo=5 modelo=1 alvo=250.0\n",
    true
  );
  newSession();
  for (let i = 0; i <= 1500; i++) {
    const t = i / 50, after = Math.max(0, t - 10);
    const rpm = 250 - 42 * (1 - Math.exp(-t / 0.33)) * Math.exp(-t / 1.4) -
      (t > 10 ? 27 * (1 - Math.exp(-after / 0.25)) * Math.exp(-after / 1.6) : 0) + 1.5 * Math.sin(i * 1.7);
    all[0].rows.push([i * 20, 5, 0, 0, rpm, 10 + (t > 10 ? 2 * (1 - Math.exp(-after)) : 0), 250, 0]);
  }
  all[0].events.push({ t: 10000, text: "Exemplo ilustrativo de aplicação de carga em 10 s." }); render();
};
window.addEventListener("resize", () => chart(all[active]?.rows || []));
render();

// Ponte para o modo ao vivo (serie.js) e o controle (controle.js).
window.monitorBancada = {
  start: label => { window.Bancada.live = true; window.Bancada.demo = false; return reset(label); },
  feed: (text, complete) => ingest(text, complete),
  draw: scheduleDraw,
  notice: text => { $("notice").textContent = text; },
  // Sessão ativa completa para módulos de análise (ex.: painel_z.js).
  sessaoAtiva: () => {
    const s = all[active];
    return s ? { rows: s.rows, events: s.events, model: s.model, faixa: s.faixa } : null;
  },
  // Última amostra da sessão ativa e tempo decorrido da sessão.
  snapshot: () => {
    const s = all[active], rows = s ? s.rows : [], last = rows[rows.length - 1];
    if (!last) return null;
    const st = stats(rows, 1000);
    return { fase: last[1], ref: last[6], rpm: last[4], duty: last[5], t: last[0], media: st ? st.mean : last[4], terminal: terminalEvent(s.events) };
  }
};
