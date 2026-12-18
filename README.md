# Bancada motor–gerador · Arduino Uno · Identificação nos domínios $s$ e $z$

Identificação experimental e controle digital de velocidade para bancada motor–gerador acionada por inversor de frequência (`0–10 V`), com firmware em C++ para **Arduino Uno (ATmega328P a 16 MHz)** no PlatformIO e painel web local via **Web Serial**.

O ensaio **D** identifica a planta na placa, calcula o PI digital e grava o modelo na **EEPROM com CRC-16** (recarregado a cada reinício). No navegador, o painel exporta e importa o modelo em **JSON**, comanda a velocidade diretamente em RPM dentro da faixa medida e estima funções de transferência discretas $G(z)$ de **1ª, 2ª e 3ª ordem** a partir da sessão ativa ou de planilhas CSV com mais de **20.000 amostras**.

> **Início rápido no Windows:** grave o firmware uma vez com `painel.bat --upload` (ou *PlatformIO → Upload*), dê duplo clique em `painel.bat`, clique em **Conectar ao Uno** no Chrome ou Edge e use o cartão **Velocidade**.

- **Apresentação técnica e explicação do código:** [`APRESENTACAO_PROJETO.md`](APRESENTACAO_PROJETO.md) (versão navegável offline em [`web/apresentacao.html`](web/apresentacao.html))
- **Guia de cabeamento e diagnóstico de bancada:** [`web/ligacoes.html`](web/ligacoes.html)

---

## Arquivos do projeto

| Caminho | Função |
| --- | --- |
| `include/config.h` | Seleciona `MODO_OPERACAO` (`1` engrenagem nova / `2` bypass com filtro anti-ruído), limites de PWM (`5%`–`15%`), PPR (`1000`), período (`20 ms`) e bandas de aprovação. |
| `include/model.h` | Vetor `Trace` (200 B), ajuste de $G(s)$ pelos cruzamentos de 28,35% e 63,21% (ou pela área), discretização ZOH `toDiscreteZ()`, sintonia SIMC/Skogestad e `PiController` com anti-windup. |
| `include/controller.h` | Fases do ensaio D e da regulação, conferência prévia de base, filtro IIR $F(z)$, rampa máxima de PWM e checagens de segurança. |
| `src/main.cpp` | PWM de 16 bits a 2 kHz no Timer1 (`D9`), contagem do encoder por interrupção `INT0` (`D2`/`D3`), EEPROM v2 com CRC-16 e serial não bloqueante. |
| `tests/controller_test.cpp` | Testes automatizados em C++11 no computador usando os mesmos cabeçalhos do firmware (Modos 1 e 2). |
| `web/index.html` · `estilo.css` | Tela principal de operação, biblioteca de modelos e seção de identificação no domínio Z. |
| `web/monitor.js` · `serie.js` | Comunicação Web Serial a 115200 baud, leitura e gravação de logs, média móvel de 1 s e gráfico principal em Canvas. |
| `web/modelos.js` · `controle.js` | Biblioteca no `localStorage`, JSON v2/v3, sintonia do PI, controle de RPM e botão PARAR (`Esc`). |
| `web/identificacao_z.js` · `painel_z.js` | Estimação de $G(z)$ com 1, 2 ou 3 polos (ARX + Steiglitz-McBride + Output-Error Levenberg-Marquardt), comparação por BIC, simulação e mapa de polos e zeros no plano Z. |
| `web/equacoes.js` | Tipografia matemática offline com frações empilhadas para $G(s)$, $G(z)$, $C(z)$ e equações a diferenças. |
| `web/apresentacao.html` · `ligacoes.html` | Páginas offline para apresentação do código e conferência da fiação elétrica. |
| `painel.bat` · `painel.ps1` · `painel.sh` | Iniciam o servidor HTTP local sem cache (`http://127.0.0.1:8000/`) e aceitam `--upload` / `-Upload`. |

---

## Ligação fio a fio

Na montagem direta são **quatro fios do encoder e dois fios entre o Uno e a entrada PWM do conversor**, além dos dois pares de alimentação e saída `0–10 V` do conversor. Siga sempre os nomes impressos na placa e nos bornes, pois a ordem dos parafusos muda entre fabricantes.

### Os seis fios do encoder e do PWM

| Fio | Uma ponta | Outra ponta | Função e cuidados |
| --- | --- | --- | --- |
| 1 | Encoder **VCC** (vermelho na ficha) | **+ da fonte do encoder** (ou pino **5V** da barra POWER do Uno) | Alimentação (`5–24 Vcc` na etiqueta). Use o `5V` do Uno somente se o modelo aceitar 5 V, o consumo couber na porta e não houver outra fonte conectada ao cabo. |
| 2 | Encoder **0 V** (preto na ficha) | **GND** do Uno na barra POWER | Retorno da alimentação e referência para os canais A e B. |
| 3 | Encoder **A** (branco na ficha) | **D2** do Uno (`2` na barra DIGITAL · `INT0`) | Contagem de velocidade (uma interrupção por borda de subida). |
| 4 | Encoder **B** (verde na ficha) | **D3** do Uno (`~3` na barra DIGITAL · `PD3`) | Sentido de giro, lido a cada subida do canal A. |
| 5 | Uno **D9** (`~9` na barra DIGITAL · `OC1A`) | Borne **PWM** ou **PWM+** do conversor | Comando PWM `0/5 V` a `2 kHz`. Confirme o jumper para entrada de `5 V` no módulo. |
| 6 | Outro **GND** do Uno na barra POWER | Borne **GND da entrada PWM** ou **PWM−** do conversor | Retorno do sinal de `D9`, passado junto com o fio 5. |

Os dois pinos **GND** da barra POWER são unidos na placa do Uno. As cores acima vêm do catálogo do encoder **E38S6G5-1000B-G24N**; confira cada fio na bancada, principalmente após emendas. Se houver acoplador óptico isolado, respeite a separação entre terra de campo e GND lógico.

**Pull-ups nos canais A e B (`R1 = 10 kΩ` e `R2 = 10 kΩ`):** o código configura `D2` e `D3` como `INPUT` (`src/main.cpp`, linha `433`) e o encoder tem saídas NPN de coletor aberto alimentadas por fonte externa. Na montagem da bancada, o positivo da fonte externa vai **somente** ao `VCC` vermelho do encoder, o `0 V` preto une o retorno da fonte ao `GND` do Uno, e dois resistores de **`10 kΩ`** (`R1` e `R2`) puxam `D2` (A) e `D3` (B) para o pino **`5V (POWER)`** do próprio Uno, mantendo o sinal lógico estritamente entre **`0 V` e `5 V`**:

![Ligação dos pull-ups R1 e R2 de 10 kΩ do encoder E38S6G5-1000B-G24N](web/img/ligacao-pullups-encoder.jpg)

### Os quatro fios de alimentação e saída do conversor

| Fio | Uma ponta | Outra ponta | O que conferir |
| --- | --- | --- | --- |
| 7 | **+ da fonte CC do conversor** | **VCC** de alimentação do conversor | Tensão aceita pela placa instalada (`5–12 V` ou `12–30 V`, conforme a revisão) e seleção de PWM em `5 V`. |
| 8 | **0 V da fonte CC do conversor** | **GND de alimentação** do conversor | Retorno do fio 7. |
| 9 | **VOUT** do conversor | Entrada analógica **AI** do inversor (`0–10 V`) | Ligue na entrada `AI` configurada para tensão. O borne `+10 V` do inversor é saída de referência interna, não entrada. |
| 10 | **GND de saída** do conversor | **Comum analógico** da entrada `AI` do inversor | Referência de `VOUT`; meça a tensão de saída sempre contra este borne. |

### USB e demais pinos do Uno

| Conector ou pinos | Uso na bancada |
| --- | --- |
| USB do computador → USB do Uno | Upload de firmware e comunicação serial a `115200 baud`. |
| `D0/RX` e `D1/TX` | Usados pela ponte USB–serial; deixe os conectores livres. |
| `D4–D8`, `D10–D13` | Sem ligação. O `Timer1` gera o PWM de `D9` (recurso compartilhado com o PWM de `D10`). |
| `A0–A5`, `SDA/SCL`, `3.3V`, `VIN`, `AREF` | Sem uso neste projeto. |

**Antes de liberar o inversor:** com o acionamento inibido, gire o eixo à mão e verifique cerca de **1.000 subidas por volta** no canal A, níveis entre `0 V` e `5 V` e defasagem entre A e B. Meça também `VOUT` (`0% → 0 V`, `5% → 0,5 V`, `15% → 1,5 V`) antes de habilitar o RUN. Documentos de apoio: [pinagem do Uno R3](https://docs.arduino.cc/resources/pinouts/A000073-full-pinout.pdf) · [ficha do encoder E38S6G5-1000B-G24N](https://www.4hobby.com.br/encoder-incremental-rotativo-1000pulsos-npn-5-24vdc-eixo-6mm) · [manual da família do conversor PWM 0–10 V](https://makerhero.com/img/files/download/3PSC3-manual.pdf).

---

## Painel web no computador

| Script | Uso |
| --- | --- |
| `painel.bat` | Duplo clique no Windows: serve `web/` em `http://127.0.0.1:8000/` sem cache e abre o navegador. `painel.bat --upload` grava o Uno antes. |
| `painel.ps1` | Versão em PowerShell (`.\painel.ps1 -Upload`, `-Porta 8080`), disponível também em *VS Code → Run Task → Painel web*. |
| `painel.sh` | Versão para Linux e macOS (`./painel.sh --upload`). |

Requer **Python 3** (para o servidor HTTP local) e **Chrome ou Edge** no desktop (Web Serial). Feche o monitor serial do VS Code ou do PlatformIO antes de conectar pelo navegador.

### O que o painel faz

- **Velocidade:** mostra a média de `1 s` com desvio-padrão (`72,8 ± 8,5`) em cima e a medida instantânea (`atual 75 RPM`) embaixo, além de referência, erro e PWM. Traz slider limitado à faixa do modelo, botões `−10`/`−1`/`+1`/`+10`, atalhos percentuais, **RPM favoritas por modelo**, tempo restante da sessão e botão **PARAR** (tecla `Esc`).
- **Modelo da planta:** exibe as funções $G(s)$, $G(z)$ (ZOH) e $C(z)$ ativas na placa com frações matemáticas, faixa de RPM, $K$, $\tau$, $L$, polo discreto, $K_p$, $K_i$, filtro $\tau_f$ e erros RMS. Em **Sintonia do PI**, permite trocar entre *Conservadora*, *Padrão (SIMC)* e *Rápida* e gravar no Uno.
- **Biblioteca e arquivos JSON:** guarda no navegador os modelos aprovados, baixa o `.json` automaticamente ao fim do ensaio D e impede o envio de modelos gravados com outra base, degrau ou PPR.
- **Identificação no Domínio Z · $G(z)$ (1ª, 2ª e 3ª ordem):** ajusta modelos discretos de 1, 2 ou 3 polos sobre a sessão atual, planilhas CSV/logs de **20.000+ amostras** ou demonstrações sintéticas. Compara as três ordens por **FIT (%)**, **RMSE** e **BIC**, mostra $G(z)$ em $z^{-1}$ e em $z$, equação a diferenças, $C(z)$, polos ($|p|$, $\zeta$, $\omega_n$) e zeros, plota a curva simulada sobre a experimental e desenha o círculo unitário $|z| = 1$.

---

## Arquivo JSON do modelo

```json
{
  "formato": "bancada-motor-uno/modelo",
  "versao": 2,
  "nome": "Lâmpada apagada",
  "descricao": "carga fixa, inversor rampa 0,5 s",
  "criadoEm": "2026-12-17T15:10:00.000Z",
  "origem": "ensaio D",
  "planta": {
    "tipo": "primeira ordem com atraso (FOPDT)",
    "funcaoTransferencia": "G(s) = 30·e^(−0.1s) / (0.8s + 1)",
    "K_rpm_por_pct": 30,
    "tau_s": 0.8,
    "L_s": 0.1,
    "entrada": "duty do PWM em pontos percentuais",
    "saida": "RPM do eixo do encoder"
  },
  "dominio_z": {
    "metodo": "ZOH",
    "Ts_s": 0.02,
    "na": 1,
    "nb": 1,
    "nk": 6,
    "a": [-0.9753099],
    "b": [0.7407027],
    "polos": [{ "re": 0.9753099, "im": 0, "mag": 0.9753099 }],
    "zeros": [],
    "funcaoTransferenciaZ": "G(z) = 0.7407·z⁻⁶ / (1 − 0.9753·z⁻¹)"
  },
  "faixa": { "rpm_min": 150, "rpm_max": 450, "pwm_min_pct": 5, "pwm_max_pct": 15 },
  "controlador": {
    "tipo": "PI",
    "sintonia": "Padrão do firmware (SIMC)",
    "Kp_pct_por_rpm": 0.0296296,
    "Ki_pct_por_rpm_s": 0.037037,
    "Ti_s": 0.8,
    "lambda_s": 0.8
  },
  "controlador_z": {
    "tipo": "PI_discreto",
    "Ts_s": 0.02,
    "q0": 0.0303703,
    "q1": -0.0296296,
    "funcaoTransferenciaCz": "C(z) = (0.03037 − 0.02963·z⁻¹) / (1 − z⁻¹)"
  },
  "qualidade": { "erro_rms_subida": 0.04, "erro_rms_retorno": 0.06 },
  "ensaio": {
    "base_pct": 5,
    "degrau_pct": 10,
    "pulsos_por_volta": 1000,
    "amostragem_ms": 20,
    "rpm_maxima": 600,
    "modo_operacao": 2
  },
  "operacao": { "rpm_favoritas": [200, 300] }
}
```

Verificações feitas tanto pelo painel quanto pelo Uno ao carregar um modelo:
- `base_pct`, `degrau_pct` e `pulsos_por_volta` precisam bater com `include/config.h`;
- $K \times \text{degrau}$ deve explicar a faixa medida ($\pm 25\%$), com `rpm_max < maxRpm`, $K_p K \le 5$ e $T_i \ge 20\text{ ms}$;
- toda partida aplica primeiro a base em PWM fixo (`6 s` no Modo 2; `10 s` no Modo 1) e confere se a RPM real bate com `rpm_min` antes de entregar o comando ao PI.

---

## Compilação e configuração (`include/config.h`)

```sh
pio run -e uno
pio run -e uno -t upload
pio device monitor -b 115200
```

Parâmetros principais em `include/config.h`:

1. **`MODO_OPERACAO`:**
   - **`2` (padrão atual — bypass para engrenagem danificada):** ignora pulsos reversos, faz o ensaio D em **3 patamares (~60 s)** com mediana de 3 blocos e reserva por área, reduz a conferência de base para **6 s**, tolera `2 s` sem pulso (`noMotionUs`) e liga no PI o **filtro digital IIR** (`filterTauS = 0,50 s`), a sintonia SIMC com **regra da metade de Skogestad** (`minClosedLoopLambdaS = 1,2 s`) e a **rampa máxima de saída** (`pwmSlewPctPerS = 15 %/s`).
   - **`1` (engrenagem nova):** aborta em qualquer pulso reverso, roda o ensaio D completo em **7 patamares**, confere a base por **10 s** e usa realimentação direta sem filtro adicional. Ao trocar a engrenagem, mude para `1`, regrave e rode `D`.
2. **`basePct`, `stepPct`, `maxPct` e `maxRpm`:** limites da bancada (`5%` de base e `10%` de degrau → `5%` a `15%`, ou `0,5 V` a `1,5 V`, teto de `600 RPM`).
3. **`targetRpm`, `setpointStepRpm` e `sessionUs`:** alvo de `R` (`0` usa o meio da faixa), passo de `+`/`-` (`5 RPM`) e tempo máximo de cada sessão (`180 s`).

---

## Comandos seriais (`115200 baud`)

| Comando | Efeito no Uno |
| --- | --- |
| `D` | Inicia a identificação em repouso (somente maiúscula). Ao aprovar, grava na EEPROM e zera o PWM. |
| `T250` | Ajusta a referência para `250 RPM` (limitada à faixa do modelo). Em repouso, inicia a sessão. |
| `+` / `-` | Soma ou subtrai `setpointStepRpm` (`+` em repouso inicia na RPM padrão). |
| `R` | Volta para a RPM inicial. |
| `S` | **PARAR**: zera o PWM na hora. Durante `D`, cancela o ensaio e restaura o modelo anterior da EEPROM. |
| `?` | Em repouso, imprime `# cfg`, `# modelo`, `# modelo_z` e `# estado`. |
| `M<csv>` | Carrega um modelo em repouso (`low,high,K,tau,L,kp,ki[,es,er[,base,step]]`), valida e salva na EEPROM. |

Saída de serviço lida pelo painel:

```text
# cfg fw=2 base=5.00 step=10.00 max=15.00 maxrpm=600.0 alvo=0.0 passo=5.00 sessao_s=180 ppr=1000 amostra_ms=20 etapas=3 tau_f=0.50 modo_op=2
# modelo origem=D low=150.00 high=450.00 K=30.00000 tau=0.8000 L=0.1000 kp=0.0296296 ki=0.0370370 es=0.0400 er=0.0600
# modelo_z Ts=0.0200 a1=-0.975310 b1=0.740703 nk=6 q0=0.0303703 q1=-0.0296296
# estado modo=0 modelo=1 alvo=0.0
```

---

## Testes no computador

```sh
g++ -std=c++11 -O2 -Wall -Wextra -Werror -DMODO_OPERACAO=1 -Iinclude tests/controller_test.cpp -o controller_test && ./controller_test
g++ -std=c++11 -O2 -Wall -Wextra -Werror -DMODO_OPERACAO=2 -Iinclude tests/controller_test.cpp -o controller_test && ./controller_test
```

No Windows sem GCC, substitua `g++` por `python -m ziglang c++`. Para conferir Flash e RAM do firmware compilado, rode `pio run -e uno -t size`.
