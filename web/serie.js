"use strict";
// Modo ao vivo: conversa com o Uno pela Web Serial, entrega as linhas ao monitor
// e oferece Bancada.serial.enviar(linha) aos outros módulos.
(() => {
  const B = window.Bancada;
  const el = id => document.getElementById(id);
  const BAUD = 115200;
  // Abrir a porta derruba o DTR e reinicia o Uno; o bootloader ignora bytes nesse intervalo.
  const ESPERA_REINICIO_MS = 2200;
  let porta = null, escritor = null, leitor = null, prontoEm = 0, leitura = null;
  let encerrando = false, manual = false;
  let logWriter = null, logNome = "", logBuffer = "";
  let filaEscrita = Promise.resolve();

  const monitor = () => window.monitorBancada;
  const nota = texto => B.notice(texto);

  function estado(texto, tipo) {
    const pill = el("estado");
    pill.textContent = texto;
    pill.className = "pill " + (tipo || "");
    const aberto = B.conexao.ativo;
    el("conectar").hidden = aberto;
    el("desconectar").hidden = !aberto;
    el("open").disabled = aberto; el("follow").disabled = aberto;
    el("gravarRegistro").disabled = !aberto || Boolean(logWriter);
    el("baixarRegistro").disabled = !logBuffer;
  }
  function setConexao(ativo, pronto) {
    B.conexao.ativo = ativo; B.conexao.pronto = pronto;
    B.emit("conexao");
  }

  function nomeRegistro() {
    return "bancada-" + new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19) + ".log";
  }
  // Grava, a partir de agora, tudo o que chegar pela serial num arquivo escolhido.
  async function gravarRegistro() {
    if (!window.showSaveFilePicker) { nota("Este navegador não grava arquivos ao vivo. Use Baixar registro ao final."); return; }
    try {
      const h = await window.showSaveFilePicker({
        suggestedName: nomeRegistro(),
        types: [{ description: "Registro (log/CSV)", accept: { "text/plain": [".log", ".csv", ".txt"] } }]
      });
      logWriter = await h.createWritable();
      logNome = h.name;
      await logWriter.write(logBuffer);  // inclui o que já chegou nesta conexão
      nota("Gravando o registro em " + logNome + ". O arquivo é fechado ao desconectar.");
    } catch (e) { if (e.name !== "AbortError") nota("Não foi possível gravar: " + e.message); logWriter = null; }
    estado(el("estado").textContent, el("estado").className.replace("pill", "").trim());
  }
  function baixarRegistro() {
    if (!logBuffer) return;
    const blob = new Blob([logBuffer], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = nomeRegistro();
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    nota("Registro baixado como " + a.download + ".");
  }

  async function usar(escolhida) {
    estado("Abrindo a porta…", "");
    try {
      await escolhida.open({ baudRate: BAUD, dataBits: 8, stopBits: 1, parity: "none", flowControl: "none", bufferSize: 8192 });
    } catch (e) {
      estado("A porta não abriu", "ruim");
      nota("A porta do Uno não abriu. Feche o monitor do PlatformIO, o monitor serial do VS Code e qualquer outro programa que esteja com a serial, depois clique em Conectar ao Uno.");
      return false;
    }
    porta = escolhida;
    escritor = porta.writable.getWriter();
    encerrando = false; logBuffer = "";
    prontoEm = Date.now() + ESPERA_REINICIO_MS;
    nota("");
    B.resetPlaca();
    monitor().start("Ao vivo · Uno · USB " + BAUD + " baud");
    setConexao(true, false);
    estado("Conectado · aguardando o Uno reiniciar", "");
    setTimeout(async () => {
      if (!B.conexao.ativo || porta !== escolhida) return;
      setConexao(true, true);
      estado("Conectado · pronto", "ok");
      await enviar("?");  // sincroniza configuração, modelo e estado
      setTimeout(() => {
        if (B.conexao.ativo && !B.placa.fw) {
          el("avisoFw").hidden = false;
          nota("A placa não respondeu ao comando ?. Regrave o firmware desta pasta (painel.bat --upload ou PlatformIO Upload).");
        }
      }, 1500);
    }, ESPERA_REINICIO_MS);
    leitura = ler();
    return true;
  }

  async function conectar() {
    if (!("serial" in navigator)) {
      estado("Sem Web Serial", "ruim");
      nota("Este navegador não expõe a porta serial. Use Chrome ou Edge no computador, abrindo o painel por http://127.0.0.1:8000 (painel.bat). Abrir registro continua funcionando.");
      return;
    }
    manual = false;
    let escolhida;
    try { escolhida = await navigator.serial.requestPort(); }
    catch (e) { if (e.name !== "NotFoundError") nota("Seleção de porta falhou: " + e.message); return; }
    await usar(escolhida);
  }

  // Depois da primeira autorização, o navegador lembra a porta: reconecta sozinho.
  async function autoConectar(candidatas) {
    if (manual || B.conexao.ativo) return;
    const conhecidas = candidatas || (await navigator.serial.getPorts?.()) || [];
    for (const candidata of conhecidas) { if (await usar(candidata)) return; }
  }

  async function ler() {
    const decodificador = new TextDecoder();
    try { leitor = porta.readable.getReader(); }
    catch (e) { nota("Não foi possível ler a porta: " + e.message); fechar(false); return; }
    try {
      for (;;) {
        const { value, done } = await leitor.read();
        if (done) break;
        if (!value) continue;
        const texto = decodificador.decode(value, { stream: true });
        logBuffer += texto;
        if (logWriter) { try { await logWriter.write(texto); } catch {} }
        monitor().feed(texto, false);
        monitor().draw();
      }
    } catch (e) {
      if (!encerrando) nota("Leitura interrompida: " + e.message + ". Verifique o cabo USB.");
    } finally {
      try { leitor.releaseLock(); } catch {}
      leitor = null;
      if (!encerrando) fechar(false);  // sem await: fechar() espera esta leitura terminar
    }
  }

  // Envia uma linha. As escritas entram numa fila para nunca se misturarem.
  function enviar(linha) {
    const tarefa = filaEscrita.then(async () => {
      if (!porta || !escritor) return false;
      const espera = prontoEm - Date.now();
      if (espera > 0) await new Promise(r => setTimeout(r, espera));
      try {
        await escritor.write(new TextEncoder().encode(linha + "\n"));
        return true;
      } catch (e) {
        nota("Comando não enviado: " + e.message);
        return false;
      }
    });
    filaEscrita = tarefa.catch(() => false);
    return tarefa;
  }

  async function fechar(pedidoDoUsuario) {
    if (!B.conexao.ativo && !porta) return;
    encerrando = true; manual = pedidoDoUsuario;
    setConexao(false, false);
    try { if (leitor) await leitor.cancel(); } catch {}
    try { if (leitura) await leitura; } catch {}
    leitura = null;
    try { if (escritor) { escritor.releaseLock(); } } catch {}
    try { if (porta) await porta.close(); } catch {}
    porta = null; escritor = null; leitor = null;
    if (logWriter) {
      try { await logWriter.close(); nota("Registro gravado em " + logNome + "."); } catch {}
      logWriter = null;
    }
    B.placa.modo = null;
    B.emit("estado");
    estado("Desconectado", "");
  }

  B.serial = { enviar, fechar };

  el("conectar").onclick = conectar;
  el("desconectar").onclick = () => fechar(true);
  el("gravarRegistro").onclick = gravarRegistro;
  el("baixarRegistro").onclick = baixarRegistro;
  B.on("render", () => { el("baixarRegistro").disabled = !logBuffer; });

  if (!("serial" in navigator)) {
    estado("Sem Web Serial", "ruim");
    el("conectar").disabled = true;
    el("conectar").title = "Use Chrome ou Edge em http://127.0.0.1:8000";
    return;
  }
  estado("Desconectado", "");
  autoConectar();
  navigator.serial.addEventListener("connect", e => { if (!B.conexao.ativo && !manual) autoConectar([e.target]); });
  navigator.serial.addEventListener("disconnect", e => {
    if (e.target === porta && !encerrando) {
      nota("O Uno foi desconectado. Reencaixe o cabo USB para religar a leitura.");
      fechar(false);
    }
  });
})();
