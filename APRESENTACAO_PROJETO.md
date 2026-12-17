# Apresentação do Projeto e Explicação Completa do Código

**Bancada Motor–Gerador com Arduino Uno (ATmega328P) e Estação Web de Identificação nos Domínios $s$ e $z$**

Este documento descreve a arquitetura elétrica, o funcionamento linha a linha do firmware embarcado e dos módulos web, a formulação matemática da identificação contínua e discreta (1ª, 2ª e 3ª ordem) e as estratégias de filtragem digital adotadas para controlar o motor mesmo sob ruído severo de transmissão mecânica.

---

## 1. Visão Geral da Arquitetura

O sistema divide o trabalho em duas camadas independentes:

1. **Controlador de tempo real no Arduino Uno (`16 MHz`, `2 KB` de RAM):** executa a geração de PWM em hardware a `2 kHz`, a contagem de pulsos do encoder por interrupção externa, a supervisão de segurança, o ensaio automático de identificação (`D`), a persistência do modelo em EEPROM com `CRC-16` e o controle PI digital com período fixo de `20 ms` (`50 Hz`).
2. **Estação de operação e análise no navegador (`web/`, HTML/CSS/JS puro + Web Serial):** oferece controle direto da RPM na faixa certificada, biblioteca local e exportação JSON de modelos, gráficos em tempo real e um motor numérico em ponto flutuante de 64 bits (`identificacao_z.js`) capaz de estimar funções de transferência discretas $G(z)$ de **1, 2 ou 3 polos** a partir da sessão ativa ou de planilhas CSV com mais de **20.000 amostras**.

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

> **Independência da malha:** o controle não roda no navegador. Se o cabo USB ou a aba do navegador forem fechados durante uma sessão, o Uno mantém a regulação até cumprir o prazo de segurança `sessionUs` (`180 s`) e então leva o PWM a `0%`.

---

## 2. Hardware, Temporizadores e Aquisição de Velocidade

### 2.1. Geração de PWM de alta resolução (`Timer1` em `src/main.cpp`)
O `analogWrite()` padrão do Arduino opera a `490 Hz` com apenas `8 bits` (`256` níveis), o que deixaria apenas `25` degraus úteis dentro da janela autorizada de `5%` a `15%` de duty cycle. Para eliminar essa quantização no comando do conversor `0–10 V`, o `setup()` configura diretamente o **Timer1** no **Modo 14** (*Fast PWM com topo em `ICR1`*, sem prescaler, `CS10 = 1`):

$$f_{\text{PWM}} = \frac{16\,\text{MHz}}{1 \times (7999 + 1)} = 2000\,\text{Hz}, \qquad \Delta\text{Duty} = \frac{100\%}{8000} = 0{,}0125\%\text{ por contagem}$$

Na faixa de operação de `5%` a `15%` (`400` a `1200` ticks), o controlador dispõe de **800 níveis efetivos de comando**. Em `writeDuty()`, os extremos `0%` (`ticks == 0`) e `100%` (`ticks == 8000`) preparam o latch `PORTB1` antes de desconectar `COM1A1`, evitando o pulso estreito residual típico do modo Fast PWM do AVR em `OCR1A = 0`.

### 2.2. Leitura do encoder por interrupção e cópia atômica
O encoder `E38S6G5-1000B-G24N` fornece `1000` pulsos por volta com saídas NPN de coletor aberto:
- **Canal A (`D2` / `INT0`):** dispara a rotina `edge()` a cada borda de subida.
- **Canal B (`D3` / `PD3`):** lido diretamente pelo registrador de porta `PIND & _BV(PD3)` em poucos ciclos de clock para distinguir rotação direta (`countForward`) de rotação reversa (`countReverse`).
- **Seção crítica (`snapshot()`):** como o ATmega328P é uma CPU de `8 bits`, ler variáveis `uint16_t` de `16 bits` fora da ISR exige `ATOMIC_BLOCK(ATOMIC_RESTORESTATE)` para impedir que uma interrupção altere o byte alto no meio da leitura.

A conversão para velocidade em cada janela decorrida $\Delta t$ (`elapsed`, em microssegundos) é exata:

$$\text{RPM}[k] = \frac{60 \times 10^6}{\text{PPR}} \cdot \frac{\Delta N}{\Delta t_{\mu\text{s}}} = 60\,000 \cdot \frac{\Delta N}{\Delta t_{\mu\text{s}}}$$

Para $\text{PPR} = 1000$ e $\Delta t = 20\,000\,\mu\text{s}$, um único pulso equivale a **3,0 RPM** (quantização natural da janela de `20 ms`).

---

## 3. Explicação Detalhada do Firmware (`include/` e `src/`)

### 3.1. `include/config.h` — Parâmetros de engenharia e modos de operação
Centraliza toda a configuração compilada e valida invariantes em tempo de compilação via `static_assert` (evitando estouro de `uint32_t` na duração máxima do ensaio D e limites incoerentes de janelas). Define a chave `MODO_OPERACAO`:

| Parâmetro / Comportamento | `MODO_OPERACAO = 1` (Normal · engrenagem íntegra) | `MODO_OPERACAO = 2` (Bypass · engrenagem danificada) |
| :--- | :--- | :--- |
| Pulsos reversos (`ignoreReverse`) | `false` — qualquer pulso reverso aborta com `Result::reverse` | `true` — pulsos reversos são somados em `rev_ign` e ignorados pela malha |
| Etapas do ensaio `D` (`diagnosticStages`) | `7` patamares (`Base`, `100%`, `Base`, `50%`, `Base`, `100%`, `Base`) | `3` patamares (`Base 20 s` → `Degrau 20 s` → `Retorno 20 s`, total `~60 s`) |
| Conferência prévia de base (`baseSamplesPerBin`) | `5` amostras/bloco (`10 s` em PWM fixo antes de fechar o PI) | `3` amostras/bloco (`6 s` em PWM fixo antes de fechar o PI) |
| Tempo máximo sem pulsos (`noMotionUs`) | `1,0 s` | `2,0 s` (tolera falha momentânea de dente sem desligar por falso erro de sensor) |
| Filtro digital na realimentação (`filterTauS`) | `0,0 s` (desligado) | `0,50 s` (filtro IIR passa-baixas no domínio Z antes do somador do PI) |
| Taxa máxima de variação do PWM (`pwmSlewPctPerS`) | `0,0 %/s` (sem rampa adicional) | `15,0 %/s` (`0,30` ponto percentual por amostra de `20 ms`) |
| Constante de malha fechada mínima (`minClosedLoopLambdaS`) | `0,0 s` (SIMC padrão) | `1,2 s` + regra da metade de Skogestad |

**Por que trabalhar entre `5%` e `15%` de PWM?** Nessa faixa (`0,5 V` a `1,5 V` na entrada analógica do inversor), o motor parte acima da zona morta e excursiona com segurança mecânica mesmo com a engrenagem desgastada. Subir além de `15%` aumenta a relação sinal-ruído em bancadas íntegras, mas com dentes danificados eleva a energia cinética e os impactos mecânicos; caso os limites `basePct` ou `stepPct` sejam alterados no futuro, o firmware invalida automaticamente os modelos anteriores da EEPROM para obrigar nova calibração na nova região linear.

---

### 3.2. `include/model.h` — Memória enxuta (`Trace`), ajuste de $G(s)$, discretização $G(z)$ e controlador PI

1. **Buffer compacto `Trace` (200 bytes de RAM):**
   Em vez de guardar milhares de `float` (inviável nos `2048 bytes` do Uno), cada etapa do ensaio D divide a janela temporal em `100` blocos (`uint16_t rpm[100]`). Com `diagnosticSamples = 10` amostras de `20 ms` por bloco, os `100` blocos cobrem `20 s`. Se a planta ainda não acomodou, `Controller::extendWindow()` chama `Trace::compact()`, que tira a média de cada par adjacente `(rpm[2*i] + rpm[2*i+1] + 1) / 2` nos primeiros `50` índices e dobra `blockSamples`, estendendo a janela para `40 s` (e `80 s` no Modo 1) **sem alocar um único byte adicional**.
2. **Estatística de regime (`Trace::tail()`):**
   Nos `20` blocos finais da janela (`80..99`), calcula:
   - `mean`: média estacionária do patamar;
   - `noise`: desvio-padrão amostral nos `20` blocos finais;
   - `drift`: diferença absoluta entre a média da primeira metade (`80..89`) e da segunda metade (`90..99`), usada para testar acomodação.
3. **Identificação FOPDT (`Model::fit()`):**
   Ajusta o modelo contínuo de primeira ordem com tempo morto:
   $$G(s) = \frac{K e^{-L s}}{\tau s + 1}$$
   - Ganho estático: $K = \dfrac{y_{\text{alto}} - y_{\text{baixo}}}{\Delta u}$ (em $\text{RPM}/\%$).
   - Método dos dois pontos de Smith: encontra por interpolação linear os tempos $t_{28}$ e $t_{63}$ em que a curva cruza $28{,}3469\%$ ($1 - e^{-1/3}$) e $63{,}2121\%$ ($1 - e^{-1}$) do degrau:
     $$\tau = 1{,}5\,(t_{63} - t_{28}), \qquad L = \max(0,\; t_{63} - \tau)$$
   - **Proteção contra dentes quebrados no Modo 2:** em `Trace::crossing()`, cada bloco passa por uma **mediana de 3 pontos** (`median3(left, now, right)`), impedindo que um salto espúrio dispare o cruzamento antes da hora (em curvas monotônicas limpas, a mediana de 3 pontos preserva o valor exato). Se o ruído extremo ainda inviabilizar os dois cruzamentos, o Modo 2 recorre ao **método integral da área** (`Model::stepArea()`), em que $\int_0^\infty \left(1 - \frac{y(t)-y_0}{\Delta y}\right) dt = L + \tau$.
4. **Discretização ZOH exata (`Model::toDiscreteZ()`):**
   Converte $G(s)$ para o domínio Z com período $T_s = 0{,}02\text{ s}$:
   $$G(z) = \frac{b_1 \, z^{-n_k}}{1 + a_1 \, z^{-1}}, \qquad a_1 = -e^{-T_s/\tau}, \quad b_1 = K(1 + a_1), \quad n_k = \operatorname{round}\!\left(\frac{L}{T_s}\right) + 1$$
5. **Validação física (`Model::plausible()`):**
   Qualquer modelo vindo da EEPROM ou do comando `M` (arquivo JSON) só é aceito se todos os valores forem finitos e positivos, $|K \cdot \Delta u - (y_{\text{alto}} - y_{\text{baixo}})| \le 0{,}25\,\Delta y$, $K_p K \le 5$ e $T_i = K_p / K_i \ge T_s$.
6. **PI posicional com anti-windup e *bumpless transfer* (`PiController`):**
   - Ao sair da conferência de base (`PWM = 5%` fixo) para o modo `control`, `pi.track(duty, error, kp)` inicializa `integral = duty - kp * error`, garantindo continuidade exata no comando (`0%` de salto na transição).
   - A cada ciclo de `20 ms`, `pi.update()` limita a parcela integral dinamicamente a `[lo - proportional, hi - proportional]`, evitando *windup* quando o atuador encosta em `5%` ou `15%`.

---

### 3.3. `include/controller.h` — Máquina de estados, segurança e rejeição de ruído no Modo 2

A função `Controller::sample()` executa primeiro seis verificações invariantes em **todos** os modos ativos:
1. **Grade de tempo (`Result::timing`):** aborta se $\Delta t \notin [16\,\text{ms},\; 24\,\text{ms}]$.
2. **Sobrevelocidade (`Result::overspeed`):** aborta se $|\text{RPM}| > 600\,\text{RPM}$.
3. **Sentido reverso (`Result::reverse`):** ativo no Modo 1; ignorado no Modo 2.
4. **Perda de sinal do encoder (`Result::sensor`):** aborta se o motor receber PWM sem produzir bordas por `1 s` (Modo 1) ou `2 s` (Modo 2).
5. **Prazo máximo do ensaio D (`Result::expired`):** impede identificação infinita.
6. **Prazo de sessão (`Result::finished`):** encerra a regulação após `180 s`.

#### Como o Modo 2 elimina a oscilação *bang-bang* (`5% ↔ 15%`) sem criar erro estacionário
Com a engrenagem danificada, a leitura bruta apresenta quedas breves a `0 RPM`. Sem tratamento, uma queda de `73 RPM` para `0 RPM` gera um erro instantâneo de `+73 RPM`, empurrando o PWM ao teto; `20 ms` depois, o pico seguinte empurra o PWM ao piso (`bang-bang` a ~3 Hz). O Modo 2 resolve isso com três mecanismos coordenados em `controller.h` e `model.h`:

1. **Filtro digital IIR passa-baixas no domínio Z (`filterTauS = 0,50 s`):**
   $$\alpha = 1 - e^{-T_s / \tau_f} \approx 0{,}0392, \qquad y_f[k] = y_f[k-1] + \alpha\,(y[k] - y_f[k-1])$$
   cuja função de transferência discreta tem ganho estático unitário ($F(1) = 1$):
   $$F(z) = \frac{\alpha}{1 - (1 - \alpha)z^{-1}}$$
   Uma queda isolada de `20 ms` a `0 RPM` altera $y_f[k]$ em menos de `4%`, preservando a média real da rotação.
2. **Sintonia SIMC acoplada à regra da metade de Skogestad (`model.h`):**
   Como o filtro $F(z)$ está em série na malha fechada, sua constante de tempo $\tau_f$ precisa entrar no projeto do controlador para não reduzir a margem de fase. Ordenando $\tau_{\text{lento}} = \max(\tau, \tau_f)$ e $\tau_{\text{rápido}} = \min(\tau, \tau_f)$:
   $$\tau_{\text{eq}} = \tau_{\text{lento}} + 0{,}5\,\tau_{\text{rápido}}, \qquad L_{\text{eq}} = L + 0{,}5\,\tau_{\text{rápido}}$$
   $$\lambda = \max(1{,}2\,\text{s};\; 2\tau_{\text{eq}};\; 3L_{\text{eq}};\; 10T_s), \qquad K_p = \frac{\tau_{\text{eq}}}{K(\lambda + L_{\text{eq}})}, \qquad K_i = \frac{K_p}{\min(\tau_{\text{eq}},\; 4(\lambda + L_{\text{eq}}))}$$
3. **Limitador de rampa (*slew-rate*) desacoplado do integrador (`15 %/s`):**
   Limita a variação máxima de saída a `0,30%` por amostra (`maxStep = pwmSlewPctPerS * dt`). Crucialmente, o firmware **não** chama `pi.track()` quando o limitador de rampa atua: como as quedas a `0 RPM` são assimétricas (sempre para baixo), rastrear a rampa retificaria os pulsos proporcionais e deslocaria a média estacionária em cerca de `-4 RPM`. Deixando o anti-windup restrito aos limites físicos `[5%, 15%]` dentro de `pi.update()`, o erro médio converge exatamente para zero.

---

### 3.4. `src/main.cpp` — EEPROM com CRC-16 e protocolo serial não bloqueante

- **Persistência segura (`saveModelEEPROM` / `loadModelEEPROM`):** grava a assinatura `0xB0CB`, a estrutura `Stored` (parâmetros da planta, ganhos PI, erros de ensaio e os valores `basePct`, `stepPct` e `PPR` vigentes) e o `CRC-16-CCITT` calculado byte a byte. Ao conectar o painel web, o sinal `DTR` reinicia o Uno e `restoreModel()` recupera o modelo da EEPROM sem exigir novo ensaio D.
- **Leitura e escrita serial sem travar a malha:** `commands()` processa **1 byte por passagem do `loop()`**, e `telemetry()` verifica `Serial.availableForWrite() >= 60` antes de imprimir a linha CSV `t_ms,fase,contagem,delta,rpm,pwm_pct,ref_rpm,perdidas`. Se o buffer TX da UART encher, incrementa `dropped` em vez de bloquear `Serial.print()` e perder o prazo de `20 ms`.

---

## 4. Explicação dos Módulos Web e Identificação no Domínio Z (1ª, 2ª e 3ª Ordem)

### 4.1. Organização de `web/`
- **`monitor.js` e `serie.js`:** gerenciam a porta Web Serial (`115200 baud`), interpretam tanto a telemetria CSV quanto os cabeçalhos `# cfg`, `# modelo`, `# modelo_z` e `# estado`, mantêm a janela deslizante de `1 s` (exibindo `Média ± desvio` em destaque e `atual RPM` abaixo) e desenham o gráfico multicanal em Canvas de alta densidade (`devicePixelRatio`).
- **`modelos.js` e `controle.js`:** mantêm a biblioteca local (`localStorage`), validam compatibilidade do JSON com o `config.h` da placa antes de montar o comando `M...`, permitem alternar entre sintonias *Conservadora*, *Padrão (SIMC)* e *Rápida* e sincronizam slider, botões `±1`/`±10`, atalhos percentuais, favoritos e parada de emergência (`Esc` → comando `S`).
- **`equacoes.js`:** motor tipográfico leve e 100% offline que constrói árvores DOM matemáticas com barra de fração real (`.m-frac`), variáveis em itálico serifado (`STIX Two Math` / `Cambria Math`), expoentes nativos e separadores invisíveis (`.m-sr`) para preservar a cópia em texto puro.

### 4.2. Algoritmo de Identificação no Domínio Z (`web/identificacao_z.js`)
Projetado para atender à identificação discreta de sistemas de **1ª, 2ª ou 3ª ordem** ($n_a \in \{1, 2, 3\}$ polos, $n_b \in \{1, n_a\}$ zeros e atraso $n_k$ amostras), operando sobre dados ao vivo ou planilhas externas de mais de `20.000` linhas:

$$G(z) = \frac{B(z^{-1})}{A(z^{-1})} z^{-(n_k - 1)} = \frac{b_1 z^{-1} + b_2 z^{-2} + \dots + b_{n_b} z^{-n_b}}{1 + a_1 z^{-1} + a_2 z^{-2} + \dots + a_{n_a} z^{-n_a}} z^{-(n_k - 1)}$$

Equivalente no tempo discreto à equação a diferenças com ponto de operação $(u_0, y_0)$:

$$y[k] = -\sum_{i=1}^{n_a} a_i \, y[k - i] + \sum_{j=1}^{n_b} b_j \, u[k - n_k - j + 1] + c_0, \qquad c_0 = y_0\!\left(1 + \sum_{i=1}^{n_a} a_i\right) - u_0 \sum_{j=1}^{n_b} b_j$$

O pipeline numérico executa cinco estágios:

1. **Leitura universal e decimação conservativa (`parseCSVExterno` e `decimarBlocos`):**
   Detecta automaticamente separadores (`,`, `;`, `\t`), decimais no padrão brasileiro (`72,8`) e formato de 8 colunas do Uno ou planilhas `u,y` / `t,u,y`. Quando detecta mais de `5%` de quedas espúrias a `0 RPM` com PWM ativo (modo `Automático`), aplica **decimação por média em blocos** ($T_s = 0{,}20\text{ s}$), que reduz o ruído preservando exatamente o ganho estático DC da planta.
2. **Estimativa inicial ARX e reflexão de polos (`estimarARX` e `estabilizarA`):**
   Monta as equações normais $(\Phi^T \Phi + \lambda I)\theta = \Phi^T Y$ e resolve por eliminação de Gauss com pivoteamento parcial. Se qualquer raiz $p_i$ de $A(z)$ tiver $|p_i| \ge 0{,}999$, reflete o polo para dentro do círculo unitário ($p_i \leftarrow 0{,}999 \, p_i / |p_i|$), reconstrói $A(z)$ e recalcula o numerador $B(z)$ ótimo por mínimos quadrados com $A(z)$ fixo.
3. **Refinamento Steiglitz-McBride e Output-Error por Levenberg-Marquardt (`refinarOE`):**
   - *Por que não parar no ARX?* O modelo ARX assume estrutura $A(z^{-1})y[k] = B(z^{-1})u[k-n_k] + e[k]$, o que acopla o denominador $A(z^{-1})$ ao espectro do ruído. Sob ruído branco de medição (como o jitter do encoder), o ARX desloca sistematicamente os polos estimados.
   - O algoritmo aplica iterações de **Steiglitz-McBride / Variáveis Instrumentais** pré-filtrando entrada e saída por $1/A^{(m)}(z^{-1})$, seguidas de otimização não linear **Output-Error (Levenberg-Marquardt)** sobre o erro de simulação pura $e_{\text{OE}}[k] = y[k] - \hat{y}_{\text{sim}}[k]$, cujas sensibilidades analíticas são $\frac{\partial \hat{y}[k]}{\partial a_i} = -\frac{1}{A(z^{-1})}\hat{y}[k-i]$ e $\frac{\partial \hat{y}[k]}{\partial b_j} = \frac{1}{A(z^{-1})}u[k-n_k-j+1]$.
4. **Cálculo fechado de polos e mapeamento contínuo (`raizesPolinomio`):**
   Calcula todas as raízes de $z^{n_a} + a_1 z^{n_a-1} + \dots + a_{n_a} = 0$ sem bibliotecas externas:
   - Grau 1: $p_1 = -a_1$;
   - Grau 2: fórmula quadrática numericamente estável (evita cancelamento catastrófico somando raízes de mesmo sinal);
   - Grau 3: método algébrico/trigonométrico de Cardano (3 raízes reais via $\cos(\theta/3)$ quando $\Delta \le 0$, ou 1 raiz real + par complexo conjugado quando $\Delta > 0$) seguido de polimento por Newton-Raphson e deflação quadrática.
   - Para pares complexos conjugados $p = r e^{\pm j\theta}$, mapeia ao plano $s$ por $s = \frac{\ln p}{T_s} = \sigma \pm j\omega_d$, extraindo a frequência natural $\omega_n = \sqrt{\sigma^2 + \omega_d^2}$ e o fator de amortecimento $\zeta = -\sigma / \omega_n$.
5. **Comparação multi-ordem por FIT (%) e BIC (`compararOrdens`):**
   Avalia simultaneamente modelos de 1, 2 e 3 polos segundo a métrica NRMSE do MATLAB e o Critério de Informação Bayesiano:
   $$\text{FIT}(\%) = 100 \left(1 - \frac{\|y - \hat{y}\|_2}{\|y - \bar{y}\|_2}\right), \qquad \text{BIC} = N \ln(\text{MSE}) + (n_a + n_b)\ln(N)$$
   Seleciona o modelo estável e fisicamente coerente de menor BIC, aplicando parcimônia (prefere ordem menor quando o ganho de FIT de uma ordem superior é inferior a `0,5%`).

---

## 5. Resultados de Validação (Simulação e Bancada Real)

1. **Testes automatizados do firmware (`tests/controller_test.cpp`):**
   - Aprovados com zero avisos (`-Wall -Wextra -Werror`) tanto em `MODO_OPERACAO=1` quanto em `MODO_OPERACAO=2`, cobrindo identificação, rastreamento de referência `T<rpm>`, rejeição de perturbação de carga, comando `S` (PARAR), validação de modelos JSON (`M...`) e recusa de modelo incompatível na conferência de base.
2. **Recuperação de ordem no Domínio Z (`identificacao_z.js`):**
   - Sinal de 1ª ordem ($\tau = 0{,}45\text{ s}$): seleciona **1 polo** pelo BIC (`FIT = 98,5%`).
   - Sinal de 2ª ordem subamortecido ($\zeta = 0{,}35,\; \omega_n = 4{,}0\text{ rad/s}$): seleciona **2 polos** complexos conjugados (`FIT = 98,9%`).
   - Sinal de 3ª ordem ($p_1 = 0{,}92$ + par complexo $\zeta = 0{,}30,\; \omega_n = 6{,}0\text{ rad/s}$): seleciona **3 polos** (`FIT = 99,2%`).
   - Planilha CSV de `22.000` amostras em formato PT-BR: processada e ajustada nas 3 ordens em `~240 ms`.
3. **Ensaio experimental na bancada física (Modo 2, com engrenagem desgastada):**
   - Ensaio `D` concluído em `~60 s` (`5% → 15% → 5%` de PWM, excursão de `~55 RPM` a `~85 RPM`).
   - Em regulação de velocidade para referência de **`73 RPM`**, o controlador manteve média de **`72,8 ± 8,5 RPM`** (**erro médio de `+0,2 RPM`**) com comando PWM suave centrado em **`10,32%`**, sem bater nos limites de saturação.

---

## 6. Roteiro Rápido para Demonstração ao Professor

1. **Abrir o painel:** executar `painel.bat` na raiz do projeto (abre `http://127.0.0.1:8000/` sem cache).
2. **Mostrar o controle na bancada:** clicar em **Conectar ao Uno** → observar o modelo restaurado automaticamente da EEPROM (com $G(s)$, $G(z)$ e $C(z)$ formatados no cartão **Modelo da planta**) → escolher uma RPM na faixa e clicar em **Iniciar regulação**.
3. **Demonstrar a identificação no Domínio Z (1, 2 e 3 polos):**
   - Na seção **Identificação no Domínio Z · $G(z)$**, clicar em **Identificar G(z) da sessão** (ou carregar um arquivo `.log`/`.csv` de `20k+` pontos).
   - Clicar nas linhas da tabela comparativa (**1ª ordem**, **2ª ordem**, **3ª ordem**) para exibir a mudança nas frações de $G(z)$, na equação a diferenças, na sobreposição da curva simulada e nas posições dos polos (`×`) e zeros (`○`) dentro do círculo unitário $|z| = 1$.
   - Usar o seletor **1ª / 2ª / 3ª ordem → Demonstrar** para ilustrar como o critério BIC reconhece automaticamente quando os dados vêm de um sistema subamortecido de 2ª ou 3ª ordem.
