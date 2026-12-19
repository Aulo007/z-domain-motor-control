# Apresentação técnica e explicação do código

**Bancada motor–gerador com Arduino Uno (ATmega328P) e identificação nos domínios $s$ e $z$**

A bancada controla a velocidade de um conjunto motor–gerador acionado por inversor de frequência (`0–10 V`). Um Arduino Uno fecha a malha de velocidade a cada `20 ms` (`50 Hz`), enquanto o painel web no computador registra os ensaios, gerencia os modelos salvos em JSON e estima funções de transferência discretas $G(z)$ de 1ª, 2ª e 3ª ordem.

---

## 1. Como o sistema está dividido

1. **Controlador em tempo real no Arduino Uno (`16 MHz`, `2 KB` de RAM):** gera PWM em hardware a `2 kHz`, conta pulsos do encoder por interrupção externa, executa o ensaio automático de identificação (`D`), guarda o modelo na EEPROM com `CRC-16` e roda o controlador PI digital com período fixo de `20 ms`.
2. **Painel de operação e análise no navegador (`web/`, HTML/CSS/JS puro + Web Serial):** permite ajustar a RPM dentro da faixa ensaiada, manter uma biblioteca local de modelos em JSON, acompanhar os gráficos ao vivo e rodar o estimador numérico em `float64` (`identificacao_z.js`) para sistemas de **1, 2 ou 3 polos**, inclusive a partir de planilhas CSV com mais de **20.000 amostras**.

```mermaid
flowchart LR
  subgraph PC["Computador (Chrome / Edge · Web Serial 115200 baud)"]
    UI["Painel Web + Biblioteca JSON"]
    IDZ["Identificação Domínio Z (1 a 3 polos · float64)"]
  end

  subgraph UNO["Arduino Uno (ATmega328P · Grade de 20 ms)"]
    ISR["ISR INT0 (D2/D3) · Contagem atômica"]
    FILT["Filtro Digital IIR F(z)"]
    PI["Controlador PI C(z) + Anti-windup + Rampa"]
    PWM["Timer1 Modo 14 · D9 (OC1A) 2 kHz"]
    EE["EEPROM v2 (CRC-16)"]
  end

  subgraph BANCADA["Planta Física"]
    CONV["Conversor PWM → 0–10 V"]
    INV["Inversor de Frequência (AI: 0,5–1,5 V)"]
    MOT["Conjunto Motor–Gerador + Lâmpada"]
    ENC["Encoder Incremental 1000 PPR (NPN)"]
  end

  UI <-->|"Comandos D, T, +, -, R, S, ?, M / Telemetria CSV"| UNO
  UI --> IDZ
  EE <--> PI
  PWM -->|"0/5 V · 5% a 15%"| CONV
  CONV -->|"0,5 V a 1,5 V"| INV
  INV --> MOT
  MOT --> ENC
  ENC -->|"Canais A e B"| ISR
  ISR -->|"RPM medida"| FILT
  FILT --> PI
  PI -->|"Duty %"| PWM
```

> A malha fechada roda inteira no Uno. Se a aba do navegador fechar ou o cabo USB desconectar no meio de uma sessão, a placa mantém a regulação até o prazo `sessionUs` (`180 s`) e depois leva o PWM a `0%`.

---

## 2. Hardware: PWM a 2 kHz e leitura do encoder

### 2.1. Timer1 em 16 bits (`src/main.cpp`, linhas 57–70 e 427–432)
O `analogWrite()` padrão do Arduino trabalha a `490 Hz` com `8 bits` (`256` níveis), o que deixaria apenas `25` degraus úteis entre `5%` e `15%` de duty cycle. Para ganhar resolução fina sobre o conversor `0–10 V`, o `setup()` programa diretamente o **Timer1** no **Modo 14** (*Fast PWM com topo em `ICR1`*, prescaler `1`, `CS10 = 1`):

$$f_{\text{PWM}} = \frac{16\,\text{MHz}}{1 \times (7999 + 1)} = 2000\,\text{Hz}, \qquad \Delta\text{Duty} = \frac{100\%}{8000} = 0{,}0125\%\text{ por contagem}$$

Dentro da janela autorizada de `5%` a `15%` (`400` a `1200` ticks), o controlador passa a ter **800 níveis efetivos de comando**. Em `writeDuty()`, os extremos `0%` (`ticks == 0`) e `100%` (`ticks == 8000`) posicionam o bit `PORTB1` antes de desligar `COM1A1`, eliminando o pulso residual de 1 ciclo de clock típico do modo Fast PWM do AVR quando `OCR1A = 0`.

### 2.2. Ligação física dos pull-ups (`R1` e `R2` de `10 kΩ`), interrupção externa e leitura atômica (`src/main.cpp`, linhas 48–55, 433–434 e 453–463)

O encoder incremental `E38S6G5-1000B-G24N` entrega `1000` pulsos por volta com saídas **NPN de coletor aberto**: o transistor interno de cada canal apenas fecha o fio contra `0 V` quando conduz e deixa a linha aberta quando corta. Como o encoder é alimentado por **fonte CC externa** (fio vermelho `VCC`), os resistores de pull-up **não podem** ser ligados ao positivo dessa fonte externa — isso aplicaria tensão acima de `5 V` às portas digitais do ATmega328P.

![Ligação dos pull-ups do encoder E38S6G5-1000B-G24N (R1 e R2 de 10 kΩ)](web/img/ligacao-pullups-encoder.jpg)

Na montagem utilizada na bancada:
- **Alimentação isolada nos níveis altos:** o positivo da fonte externa vai somente ao `VCC` do encoder (fio vermelho), enquanto o `0 V` da fonte externa (fio preto) é unido ao `GND` do Uno para formar a referência comum.
- **Pull-ups `R1 = 10 kΩ` e `R2 = 10 kΩ` para `5V (POWER)` do Uno:** `R1` puxa o canal A (fio branco → `D2`) e `R2` puxa o canal B (fio verde → `D3`) para os `+5 V` regulados da própria placa, garantindo nível alto limpo de `5 V` e bordas rápidas mais imunes ao ruído eletromagnético do inversor do que o pull-up interno de `20–50 kΩ` do AVR. Por isso, em `src/main.cpp` (linha `433`), os pinos são configurados como `pinMode(2, INPUT); pinMode(3, INPUT);`.
- **Contagem por interrupção:** o canal A (`D2` / `INT0`) chama `edge()` em cada borda de subida, e o canal B (`D3` / `PD3`) é lido direto no registrador `PIND & _BV(PD3)` para separar pulsos diretos (`countForward`) de pulsos reversos (`countReverse`).
- **Cópia atômica (`snapshot()`):** como a CPU AVR é de `8 bits`, ler um contador `uint16_t` fora da interrupção leva duas instruções; `ATOMIC_BLOCK(ATOMIC_RESTORESTATE)` evita leitura corrompida caso chegue um pulso no meio da cópia.

Em cada intervalo medido $\Delta t_{\mu\text{s}}$ (`elapsed`), a velocidade instantânea é:

$$\text{RPM}[k] = \frac{60 \times 10^6}{\text{PPR}} \cdot \frac{\Delta N}{\Delta t_{\mu\text{s}}} = 60\,000 \cdot \frac{\Delta N}{\Delta t_{\mu\text{s}}}$$

Com $\text{PPR} = 1000$ e janela de `20 ms`, uma variação de `1` pulso na contagem equivale a **3,0 RPM**.

---

## 2.3. Mapa direto no código: onde os dados entram e onde cada função de transferência é calculada

### A. Caminho dos dados (do fio até os vetores de cálculo)

1. **Pulso elétrico → contadores `countForward` / `countReverse`** (`src/main.cpp`, linhas `48–51` e `433–434`):
   ```cpp
   void edge() {
     if (bool(PIND & _BV(PD3)) != cfg::invertEncoder) ++countForward;
     else ++countReverse;
   }
   ```
2. **Contadores → amostra de RPM a cada `20 ms`** (`src/main.cpp`, linhas `53–55` e `447–463`):
   No `loop()`, a cada `sampleUs = 20000UL`, `snapshot(a, b)` copia os contadores atomicamente, calcula `delta = forward - reverse` e obtém `rpm = (60000000.0f / cfg::pulsesPerRev) * delta / elapsed`.
3. **Amostras de `20 ms` → curva `trace.rpm[100]` de `200 bytes` no Uno** (`include/controller.h`, linhas `128–137`, e `include/model.h`, linhas `13–31`):
   Durante o ensaio `D`, `Controller::sample()` soma `blockSamples` amostras (`10 × 20 ms = 200 ms`) em `totalEdges` e `blockUs` e grava uma média inteira em `trace.rpm[index++]`. Ao preencher `100` blocos (`20 s`), chama `diagnostic(width)`.
4. **Uno → Navegador (Web Serial ou CSV externo de `20.000+` linhas)**:
   - `telemetry()` (`src/main.cpp`, linhas `416–424`) imprime `t_ms,fase,contagem,delta,rpm,pwm_pct,ref_rpm,perdidas` pela serial a `115200 baud`;
   - `ler()` (`web/serie.js`, linhas `117–131`) recebe os bytes pela API Web Serial e repassa a `parseLine()` (`web/monitor.js`, linhas `115–128`), que armazena cada amostra em `all[active].rows`;
   - `IdentificacaoZ.extrairDeSessao(rows)` (`web/identificacao_z.js`, linhas `731–760`) extrai `u[k] = pwm_pct` (coluna `5`) e `y[k] = rpm` (coluna `4`), ou `IdentificacaoZ.parseCSVExterno(texto)` (linhas `768–955`) lê diretamente planilhas CSV/logs salvos.

### B. Onde cada função de transferência é calculada

| Função calculada | Arquivo e função exata | Linhas | Como o código faz a conta |
| :--- | :--- | :--- | :--- |
| **$G(s) = \dfrac{K e^{-Ls}}{\tau s + 1}$** e ganhos **$K_p, K_i$** (no Uno) | `include/model.h` → `Model::fit()` (chamada em `include/controller.h`) | `model.h:89–165` (`controller.h:211`) | `Trace::tail()` (`17–27`) mede `low` (base 5%) e `high` (topo 15%); `gain = (high - low) / step` (`139`); `trace.crossing()` (`35–50`, `105–109` / `121–137`) interpola $t_{28}$ (`28,35%`) e $t_{63}$ (`63,21%`) para achar $\tau = 1{,}5(t_{63} - t_{28})$ e $L = \max(0, t_{63} - \tau)$ (com `median3` e reserva por área `stepArea()` no Modo 2); linhas `140–155` calculam `kp` e `ki` via SIMC / Skogestad. |
| **$G(z)$ (ZOH)** e **$C(z)$** do Uno | `include/model.h` → `Model::toDiscreteZ()` e `src/main.cpp` → `printModel()` | `model.h:169–174` e `main.cpp:156–166` | Calcula `a1 = -expf(-Ts / tau)`, `b1 = gain * (1 + a1)`, `nk = round(lag / Ts) + 1`, `q0 = kp + ki * Ts` e `q1 = -kp`, enviando a linha `# modelo_z` pela serial. |
| **$G(z)$ de 1ª, 2ª e 3ª ordem** (1 a 3 polos, no navegador) | `web/identificacao_z.js` → `identificar()` e `compararOrdens()` | `1215–1480` | Remove ponto de operação (`estimarPontoOperacao`, `1040`), gera semente ARX por mínimos quadrados (`estimarARX`, `511–547`, Gauss em `resolverLinear`, `93–134`), estabiliza polos (`426`), refina sem viés de ruído via Steiglitz-McBride + Output-Error Levenberg-Marquardt (`refinarOE`, `550–699`), extrai polos e $\zeta, \omega_n$ (`raizesPolinomio`, `185–257`) e seleciona a ordem pelo menor `BIC` (`1404`, `1433–1480`). |
| **Frações matemáticas na tela** | `web/equacoes.js` → `gs()`, `gzZOH()`, `gzPolinomios()`, `cz()`, `eqDiferencas()` | `102–235` | Constrói os elementos DOM `.m-frac` (numerador, barra horizontal e denominador), expoentes e subscritos exibidos em `modelos.js` e `painel_z.js`. |

---

## 2.4. Exemplo numérico resolvido passo a passo (para mostrar ao professor)

Tomando um ensaio típico da bancada com degrau de PWM de `5% → 15%` ($\Delta u = 10\%$), no qual a velocidade média sai de $y_{\text{baixo}} = 55{,}0\text{ RPM}$ para $y_{\text{alto}} = 85{,}0\text{ RPM}$ ($\Delta y = 30{,}0\text{ RPM}$) e cruza $28{,}35\%$ ($63{,}5\text{ RPM}$) em $t_{28} = 0{,}32\text{ s}$ e $63{,}21\%$ ($74{,}0\text{ RPM}$) em $t_{63} = 0{,}72\text{ s}$:

1. **Ganho estático $K$** (`include/model.h`, linha `139`):
   $$K = \frac{85{,}0 - 55{,}0}{15 - 5} = \frac{30{,}0}{10} = 3{,}00\text{ RPM/\%}$$
2. **Constante de tempo $\tau$ e atraso $L$** (`include/model.h`, linhas `108–109` e `125–126`):
   $$\tau = 1{,}5\,(0{,}72 - 0{,}32) = 0{,}60\text{ s}, \qquad L = 0{,}72 - 0{,}60 = 0{,}12\text{ s} \implies G(s) = \frac{3{,}00\,e^{-0{,}12s}}{0{,}60s + 1}$$
3. **Discretização ZOH para $T_s = 0{,}02\text{ s}$** (`include/model.h`, linhas `169–174`):
   $$a_1 = -e^{-0{,}02/0{,}60} = -0{,}967216, \qquad b_1 = 3{,}00\,(1 - 0{,}967216) = 0{,}098352, \qquad n_k = \operatorname{round}\!\left(\frac{0{,}12}{0{,}02}\right) + 1 = 7$$
   $$G(z) = \frac{0{,}09835\,z^{-7}}{1 - 0{,}9672\,z^{-1}} \iff \Delta y[k] = 0{,}967216\,\Delta y[k-1] + 0{,}098352\,\Delta u[k-7]$$
4. **Sintonia SIMC com filtro digital $\tau_f = 0{,}50\text{ s}$ (Modo 2)** (`include/model.h`, linhas `141–150`):
   $$\tau_{\text{eq}} = 0{,}60 + 0{,}5(0{,}50) = 0{,}85\text{ s}, \qquad L_{\text{eq}} = 0{,}12 + 0{,}5(0{,}50) = 0{,}37\text{ s}, \qquad \lambda = \max(1{,}20;\; 2\cdot 0{,}85;\; 3\cdot 0{,}37) = 1{,}70\text{ s}$$
   $$K_p = \frac{0{,}85}{3{,}00\,(1{,}70 + 0{,}37)} = 0{,}136876\text{ \%/RPM}, \qquad K_i = \frac{0{,}136876}{0{,}85} = 0{,}161031\text{ \%/(RPM}\cdot\text{s)}$$
5. **Controlador PI digital $C(z)$** (`src/main.cpp`, linhas `164–165`, e `include/model.h`, linhas `196–200`):
   $$q_0 = K_p + K_i T_s = 0{,}136876 + 0{,}161031(0{,}02) = 0{,}140097, \qquad q_1 = -K_p = -0{,}136876$$
   $$C(z) = \frac{0{,}14010 - 0{,}13688\,z^{-1}}{1 - z^{-1}}$$

No próprio painel web (`index.html`), abrir a gaveta **"Passo a passo do cálculo…"** (disponível tanto no cartão **Modelo da planta** quanto em **Identificação no Domínio Z**) exibe essas mesmas etapas substituídas automaticamente pelos números reais do ensaio aberto, além do botão **Baixar dados + curva (CSV)** para entregar a planilha com $t$, $u[k]$, $y_{\text{medido}}[k]$ e $\hat{y}_{G(z)}[k]$.

---

## 3. Por dentro do firmware (`include/` e `src/`)

### 3.1. `include/config.h` — Limites físicos e modos de operação
Reúne todos os parâmetros compilados e confere limites com `static_assert` (evitando estouro de `uint32_t` na duração máxima do ensaio D). A macro `MODO_OPERACAO` adapta o firmware à condição mecânica da transmissão:

| Parâmetro | `MODO_OPERACAO = 1` (engrenagem nova) | `MODO_OPERACAO = 2` (bypass · engrenagem gasta) |
| :--- | :--- | :--- |
| Pulsos reversos (`ignoreReverse`) | `false` — encerra a sessão com `Result::reverse` | `true` — soma em `rev_ign` para diagnóstico e ignora na malha |
| Etapas do ensaio `D` (`diagnosticStages`) | `7` patamares (`Base`, `100%`, `Base`, `50%`, `Base`, `100%`, `Base`) | `3` patamares (`Base 20 s` → `Degrau 20 s` → `Retorno 20 s`, `~60 s`) |
| Conferência prévia de base (`baseSamplesPerBin`) | `5` amostras/bloco (`10 s` em PWM fixo antes do PI) | `3` amostras/bloco (`6 s` em PWM fixo antes do PI) |
| Timeout sem pulsos (`noMotionUs`) | `1,0 s` | `2,0 s` (tolera escorregão pontual de dente sem falso erro de sensor) |
| Filtro digital na realimentação (`filterTauS`) | `0,0 s` (desligado) | `0,50 s` (filtro IIR passa-baixas antes do somador do PI) |
| Rampa máxima do PWM (`pwmSlewPctPerS`) | `0,0 %/s` (sem limite de rampa) | `15,0 %/s` (`0,30` ponto percentual por ciclo de `20 ms`) |
| `maxPct` / `maxRpm` | `15%` / `600 RPM` | `90%` / `1000 RPM` na regulação (ensaio `D` permanece em `5%–15%`) |
| Parada suave (`stopSlewPctPerS`) | `20,0 %/s` (`1º S` rampa, `2º S` corte) | `20,0 %/s` (`1º S` rampa, `2º S` corte imediato) |
| Constante mínima de malha fechada | `0,0 s` (SIMC clássico) | `1,2 s` com regra da metade de Skogestad |

**Sobre a faixa de `5%` a `15%` de PWM:** essa janela entrega `0,5 V` a `1,5 V` na entrada analógica do inversor, suficiente para tirar o motor da inércia e abrir cerca de `30 RPM` de excursão sem forçar impactos fortes nos dentes gastos. Em uma transmissão nova, ampliar `stepPct` melhora a relação sinal-ruído; se `basePct` ou `stepPct` forem alterados no código, o Uno recusa automaticamente modelos antigos da EEPROM para exigir nova identificação na nova faixa.

---

### 3.2. `include/model.h` — Curva `Trace`, ajuste de $G(s)$, discretização ZOH e PI

1. **Vetor `Trace` de 200 bytes (linhas 13–51):**
   Com `2.048 bytes` de RAM total no ATmega328P, cada fase do ensaio D resume a janela em `100` médias inteiras (`uint16_t rpm[100]`). Começando com `10` amostras de `20 ms` por bloco, os `100` pontos cobrem `20 s`. Quando uma planta lenta precisa de mais tempo para acomodar, `Trace::compact()` tira a média de cada par vizinho nos primeiros `50` blocos e `extendWindow()` dobra `blockSamples`, estendendo a janela para `40 s` (e `80 s` no Modo 1) com os mesmos `200 bytes`.
2. **Avaliação de regime (`Trace::tail()`):**
   Nos `20` blocos finais (`80..99`), calcula a média (`mean`), o desvio-padrão (`noise`) e a deriva entre as metades `80..89` e `90..99` (`drift`).
3. **Ajuste de $G(s)$ (`Model::fit()`, linhas 89–165):**
   Identifica o modelo contínuo de primeira ordem com atraso (FOPDT):
   $$G(s) = \frac{K e^{-L s}}{\tau s + 1}, \qquad K = \frac{y_{\text{alto}} - y_{\text{baixo}}}{\Delta u}$$
   Pelo método dos dois pontos de Smith, interpola os instantes $t_{28}$ e $t_{63}$ em que a subida atinge $28{,}35\%$ ($1 - e^{-1/3}$) e $63{,}21\%$ ($1 - e^{-1}$) da variação total:
   $$\tau = 1{,}5\,(t_{63} - t_{28}), \qquad L = \max(0,\; t_{63} - \tau)$$
   No Modo 2, `Trace::crossing()` passa uma **mediana de 3 blocos** (`median3`) antes de detectar o cruzamento, evitando que um salto ou queda isolada a `0 RPM` antecipe $t_{28}$ ou $t_{63}$ (em sinais monotônicos, a mediana preserva o ponto exato). Se o ruído ainda impedir os dois cruzamentos, o Modo 2 calcula $L + \tau$ pela área acima da curva normalizada (`Model::stepArea()`).
4. **Discretização ZOH no próprio Uno (`Model::toDiscreteZ()`, linhas 169–174):**
   Converte $G(s)$ para o domínio Z em $T_s = 0{,}02\text{ s}$ e publica os coeficientes em `# modelo_z`:
   $$G(z) = \frac{b_1 \, z^{-n_k}}{1 + a_1 \, z^{-1}}, \qquad a_1 = -e^{-T_s/\tau}, \quad b_1 = K(1 + a_1), \quad n_k = \operatorname{round}\!\left(\frac{L}{T_s}\right) + 1$$
5. **Equivalência entre `PiController::update()` e $C(z)$ (linhas 193–201):**
   A cada ciclo $T_s$, o código executa o PI na forma posicional com limite dinâmico na integral (*anti-windup* em `[lo, hi] = [5%, 15%]`):
   $$I[k] = \operatorname{clip}\!\big(I[k-1] + K_i T_s \, e[k],\; u_{\min} - K_p e[k],\; u_{\max} - K_p e[k]\big), \qquad u[k] = \operatorname{clip}\!\big(K_p e[k] + I[k],\; u_{\min},\; u_{\max}\big)$$
   Fora da saturação, subtrair $u[k] - u[k-1]$ resulta em $u[k] - u[k-1] = (K_p + K_i T_s)e[k] - K_p e[k-1]$, cuja transformada Z é exatamente o controlador discreto por Euler regressivo exibido no painel e em `# modelo_z`:
   $$C(z) = \frac{U(z)}{E(z)} = \frac{q_0 + q_1 z^{-1}}{1 - z^{-1}}, \qquad q_0 = K_p + K_i T_s, \quad q_1 = -K_p$$
   Na passagem da conferência de base (`PWM = 5%` fixo) para a malha fechada, `pi.track(duty, error, kp)` ajusta `integral = duty - kp * error`, evitando degrau no comando (*bumpless transfer*).

---

### 3.3. `include/controller.h` — Supervisão e rejeição de ruído no Modo 2

Em `Controller::sample()`, seis checagens rodam em toda amostra ativa: prazo da grade de `20 ms` (`±4 ms`), teto de `600 RPM`, pulso reverso (no Modo 1), falta de bordas por `noMotionUs`, tempo máximo do ensaio D e duração máxima da sessão (`180 s`). Qualquer falha corta o duty para `0%`.

#### Como o Modo 2 evita oscilação *bang-bang* (`5% ↔ 15%`) sem erro estacionário
Com dentes gastos na engrenagem, a leitura bruta cai brevemente a `0 RPM`. Sem filtragem, uma queda de `73 RPM` para `0 RPM` cria erro instantâneo de `+73 RPM` e joga o PWM para `15%`; na amostra seguinte a leitura volta e o PWM bate em `5%`. Três ajustes atuam juntos para estabilizar o comando:

1. **Filtro digital IIR passa-baixas na realimentação (`filterTauS = 0,50 s`, linhas 109–112):**
   $$\alpha = 1 - e^{-T_s / \tau_f} \approx 0{,}0392, \qquad y_f[k] = y_f[k-1] + \alpha\,(y[k] - y_f[k-1]), \qquad F(z) = \frac{\alpha}{1 - (1 - \alpha)z^{-1}}$$
   Como $F(1) = 1$, o filtro não altera o valor médio da RPM em regime, mas reduz o impacto de uma queda isolada de `20 ms` a menos de `4%`.
2. **Sintonia SIMC com regra da metade de Skogestad (`include/model.h`, linhas 140–151):**
   Incorpora a constante $\tau_f$ do filtro ao modelo equivalente antes de calcular os ganhos, preservando a margem de fase. Com $\tau_{\text{lento}} = \max(\tau, \tau_f)$ e $\tau_{\text{rápido}} = \min(\tau, \tau_f)$:
   $$\tau_{\text{eq}} = \tau_{\text{lento}} + 0{,}5\,\tau_{\text{rápido}}, \qquad L_{\text{eq}} = L + 0{,}5\,\tau_{\text{rápido}}$$
   $$\lambda = \max(1{,}2\,\text{s};\; 2\tau_{\text{eq}};\; 3L_{\text{eq}};\; 10T_s), \qquad K_p = \frac{\tau_{\text{eq}}}{K(\lambda + L_{\text{eq}})}, \qquad K_i = \frac{K_p}{\min(\tau_{\text{eq}},\; 4(\lambda + L_{\text{eq}}))}$$
3. **Limitador de rampa separado do integrador (`15 %/s`, linhas 116–122):**
   Restringe a variação do PWM a `0,30%` por amostra. Detalhe importante: o código não chama `pi.track()` quando essa rampa limita a saída. Como as falhas da engrenagem caem sempre para baixo (`0 RPM`), realimentar o corte de rampa no integrador retificaria os pulsos proporcionais e deixaria a velocidade média cerca de `4 RPM` abaixo da referência. Mantendo o anti-windup apenas nos batentes `[5%, 15%]`, o erro médio zera.

**Por que usar PI em vez de PID ($K_d = 0$)?** A `1000 PPR` e `20 ms`, o degrau mínimo de quantização de `1` pulso vale `3 RPM`, o que representa uma derivada aparente de $\frac{3\,\text{RPM}}{0{,}02\,\text{s}} = 150\,\text{RPM/s}$ (e mais de `3.500 RPM/s` numa falha de dente). Multiplicar isso por $K_d$ saturaria o atuador continuamente, sem ganho dinâmico relevante numa planta de motor + inversor dominada por um polo de 1ª ordem.

---

### 3.4. `src/main.cpp` — EEPROM com CRC-16 e serial não bloqueante

- **EEPROM formato v2 (`saveModelEEPROM` / `loadModelEEPROM`, linhas 190–256):** grava a assinatura `0xB0CB`, os parâmetros da planta e do PI junto com `basePct`, `stepPct` e `PPR`, seguidos de `CRC-16-CCITT` (`_crc_ccitt_update`). Quando o navegador abre a porta serial, o pulso em `DTR` reinicia o Uno e `restoreModel()` recarrega o modelo salvo sem precisar repetir o ensaio D.
- **Comunicação sem atrasar a grade de `20 ms` (`commands` e `telemetry`, linhas 402–424):** a serial lê apenas `1 byte` por passagem do `loop()`, e a telemetria CSV só escreve quando `Serial.availableForWrite() >= 60`. Se o buffer TX encher, incrementa a coluna `perdidas` em vez de bloquear `Serial.print()`.

---

## 4. Painel web e identificação no domínio Z (1, 2 e 3 polos)

### 4.1. Módulos da interface (`web/`)
- `monitor.js` e `serie.js`: gerenciam a conexão Web Serial a `115200 baud`, interpretam o CSV e as linhas `# cfg`, `# modelo`, `# modelo_z` e `# estado`, calculam a média móvel de `1 s` (`Média ± desvio` acima e `atual RPM` abaixo) e desenham o gráfico principal.
- `modelos.js` e `controle.js`: mantêm a biblioteca no `localStorage`, conferem a compatibilidade de qualquer JSON antes de montar o comando `M...`, permitem testar as sintonias *Conservadora*, *Padrão (SIMC)* e *Rápida* e sincronizam slider, botões `±1`/`±10`, favoritos e parada imediata (`Esc` → comando `S`).
- `equacoes.js`: formata frações empilhadas, expoentes e equações a diferenças diretamente em DOM/CSS (`STIX Two Math` / `Cambria Math`), funcionando 100% offline nos computadores do laboratório.

### 4.2. Estimador multi-ordem no domínio Z (`web/identificacao_z.js`)
Ajusta modelos discretos racionais de **1ª, 2ª ou 3ª ordem** ($n_a \in \{1, 2, 3\}$ polos, $n_b \in \{1, n_a\}$ zeros e atraso $n_k$ amostras) sobre os desvios $\Delta u[k] = u[k] - u_0$ e $\Delta y[k] = y[k] - y_0$:

$$G(z) = \frac{B(z^{-1})}{A(z^{-1})} z^{-(n_k - 1)} = \frac{b_1 z^{-1} + b_2 z^{-2} + \dots + b_{n_b} z^{-n_b}}{1 + a_1 z^{-1} + a_2 z^{-2} + \dots + a_{n_a} z^{-n_a}} z^{-(n_k - 1)}$$

No tempo discreto, a saída simulada obedece à equação a diferenças:

$$y[k] = -\sum_{i=1}^{n_a} a_i \, y[k - i] + \sum_{j=1}^{n_b} b_j \, u[k - n_k - j + 1] + c_0, \qquad c_0 = y_0\!\left(1 + \sum_{i=1}^{n_a} a_i\right) - u_0 \sum_{j=1}^{n_b} b_j$$

Etapas do cálculo:

1. **Leitura de CSV e decimação em blocos (`parseCSVExterno` e `decimarBlocos`):** aceita logs de 8 colunas do Uno ou planilhas `u,y` / `t,u,y` separadas por `,`, `;` ou `Tab` (inclusive com vírgula decimal PT-BR). Quando encontra mais de `5%` de quedas a `0 RPM` com comando ativo no modo `Automático`, agrupa amostras por média em blocos de `0,20 s`, reduzindo a variância sem alterar o ganho DC.
2. **Inicialização ARX e reflexão de polos (`estimarARX` e `estabilizarA`):** resolve o sistema linear $(\Phi^T \Phi + \lambda I)\theta = \Phi^T Y$ por eliminação de Gauss com pivoteamento parcial. Se alguma raiz $p_i$ de $A(z)$ tiver $|p_i| \ge 0{,}999$, reflete o polo para dentro do círculo unitário e recalcula $B(z)$.
3. **Refinamento Steiglitz-McBride e Output-Error via Levenberg-Marquardt (`refinarOE`):** o ARX puro assume ruído filtrado por $1/A(z^{-1})$, o que puxa os polos para valores errados quando o ruído de medição é forte. Por isso, o algoritmo pré-filtra os regressores por $1/A^{(m)}(z^{-1})$ (Steiglitz-McBride / variáveis instrumentais) e depois minimiza diretamente o erro de simulação livre $\sum (y[k] - \hat{y}_{\text{sim}}[k])^2$ por Levenberg-Marquardt.
4. **Polos exatos, amortecimento e frequência natural (`raizesPolinomio`):** extrai as raízes de $A(z)$ por fórmula fechada (1º grau, Bhaskara numericamente estável no 2º grau e Cardano + polimento de Newton-Raphson no 3º grau). Nos pares complexos $p = r e^{\pm j\theta}$, aplica $s = \frac{\ln p}{T_s} = \sigma \pm j\omega_d$ para informar $\omega_n = \sqrt{\sigma^2 + \omega_d^2}$ e $\zeta = -\sigma / \omega_n$.
5. **Escolha automática da ordem por BIC (`compararOrdens`):** compara 1, 2 e 3 polos pelo índice NRMSE (`FIT %`, mesmo critério do MATLAB) e pelo Critério de Informação Bayesiano:
   $$\text{FIT}(\%) = 100 \left(1 - \frac{\|y - \hat{y}\|_2}{\|y - \bar{y}\|_2}\right), \qquad \text{BIC} = N \ln(\text{MSE}) + (n_a + n_b)\ln(N)$$
   Escolhe o modelo estável e fisicamente coerente de menor BIC, preferindo a menor ordem sempre que uma ordem acima melhorar o `FIT` em menos de `0,5%`.

---

## 5. Resultados medidos na bancada e nos testes

- **Testes C++ do firmware (`tests/controller_test.cpp`):** aprovados com `-Wall -Wextra -Werror` nos Modos `1` e `2`, cobrindo identificação, comando direto `T<rpm>`, degrau de carga, parada suave `S` (2 estágios), importação `M...` e bloqueio de modelo incompatível na conferência de base. Binário final do Uno (`pio run -e uno`): `23.968 bytes` de Flash (`73,1%`) e `731 bytes` de SRAM (`35,7%`).
- **Efeito dos pull-ups de `10 kΩ`:** as leituras espúrias em `0 RPM` caíram de `65,59%` para `0,00%`, `perdidas = 0` e `rev_ign` recuou de `2712` para `91` (`-96,6%`, e `40` no dia seguinte).
- **Operação real com o motor (Modo 2):** Modelo A (`17/12/2026`, `K = 3,185 RPM/%`, `τ = 0,0681 s`, `L = 0,0142 s`) e Modelo B (`18/12/2026`, `K = 3,035 RPM/%`, `τ = 0,0792 s`, `L = 0,0165 s`). Em `18.000` amostras de regulação local, o erro médio ficou entre `0,006` e `0,034 RPM` (PWM pico-a-pico `1,03%–1,70%`, sem bang-bang). Na faixa estendida até `90%` PWM (`18/12/2026`), o sistema atingiu `243,3 ± 14,5 RPM` em `70,39%` PWM (`R² = 0,9991`, erro `< 1,0 RPM`, histerese `0,02%` PWM em `143 RPM`).

---

## 6. Roteiro rápido para a apresentação

1. **Subir o painel:** abrir `painel.bat` (carrega `http://127.0.0.1:8000/` sem cache). Pela barra superior é possível alternar entre **Painel**, **Apresentação** e **Guia de ligação**.
2. **Controle ao vivo no Uno:** clicar em **Conectar ao Uno**, mostrar o modelo recuperado da EEPROM com as frações de $G(s)$, $G(z)$ e $C(z)$ no cartão **Modelo da planta**, definir a rotação desejada e clicar em **Iniciar regulação**.
3. **Domínio Z com 1, 2 e 3 polos:** na seção **Identificação no Domínio Z · $G(z)$**, clicar em **Identificar G(z) da sessão** (ou importar um `.csv`/`.log` longo). Clicar nas linhas de **1ª**, **2ª** e **3ª ordem** da tabela para mostrar a atualização das equações, a sobreposição entre curva medida e simulada e o deslocamento dos polos (`×`) e zeros (`○`) dentro do círculo unitário $|z| = 1$. Para ilustrar sistemas subamortecidos de ordem superior, selecionar **2ª ordem** ou **3ª ordem** e clicar em **Demonstrar**.
