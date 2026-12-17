# Bancada Motor–Gerador · Arduino Uno · Identificação nos Domínios $s$ e $z$

Sistema embarcado de identificação experimental e controle digital de velocidade para bancada motor–gerador acionada por inversor de frequência (`0–10 V`), utilizando **Arduino Uno (ATmega328P a 16 MHz)** via PlatformIO e um **painel web local** em HTML/CSS/JS puro com comunicação **Web Serial**.

O ensaio **D** identifica a planta na própria placa, sintoniza o controlador PI digital e grava o modelo na **EEPROM com verificação CRC-16** (restaurado automaticamente a cada reinício). No computador, o painel gera e importa arquivos **JSON reutilizáveis**, permite comandar a velocidade diretamente em RPM dentro da faixa certificada e inclui uma ferramenta completa de **Identificação no Domínio Z** para modelos discretos $G(z)$ de **1ª, 2ª e 3ª ordem** (com suporte a planilhas CSV/logs de mais de **20.000 amostras**).

> **Início rápido no Windows:** grave o firmware uma vez com `painel.bat --upload` (ou *PlatformIO → Upload*), dê duplo clique em `painel.bat`, clique em **Conectar ao Uno** no Chrome ou Edge e opere pelo cartão **Velocidade**.

- **Apresentação técnica e explicação completa do código:** [`APRESENTACAO_PROJETO.md`](APRESENTACAO_PROJETO.md) (também acessível no navegador em [`web/apresentacao.html`](web/apresentacao.html))
- **Guia de cabeamento, comissionamento e diagnóstico:** [`web/ligacoes.html`](web/ligacoes.html)

---

## Estrutura do repositório

| Caminho | Função |
| --- | --- |
| `include/config.h` | Chave `MODO_OPERACAO` (`1` normal / `2` bypass com filtro anti-ruído), limites de PWM (`5%`–`15%`), PPR do encoder (`1000`), período de amostragem (`20 ms`) e critérios de validação. |
| `include/model.h` | Buffer compacto `Trace` (200 B), ajuste de $G(s)$ pelos cruzamentos de 28,35% e 63,21% (com reserva integral por área), discretização ZOH `toDiscreteZ()`, sintonia SIMC/Skogestad e controlador `PiController` com anti-windup. |
| `include/controller.h` | Máquina de estados do ensaio D e da regulação, conferência prévia de base, filtro digital IIR $F(z)$, limitador de rampa de PWM e supervisão de segurança. |
| `src/main.cpp` | PWM de 16 bits a 2 kHz no Timer1 (`D9`), leitura do encoder por interrupção `INT0` (`D2`/`D3`), armazenamento em EEPROM v2 com CRC-16 e protocolo serial não bloqueante. |
| `tests/controller_test.cpp` | Testes automatizados em C++11 executados no computador com o mesmo código do firmware (Modos 1 e 2). |
| `web/index.html` · `estilo.css` | Interface principal do painel de operação, biblioteca de modelos e estação do Domínio Z. |
| `web/monitor.js` · `serie.js` | Transporte Web Serial a 115200 baud, leitura/gravação de logs, estatística móvel de 1 s e gráfico temporal em Canvas. |
| `web/modelos.js` · `controle.js` | Biblioteca local (`localStorage`), importação/exportação JSON, sintonia do PI, ajuste de RPM e parada imediata (`Esc`). |
| `web/identificacao_z.js` · `painel_z.js` | Estimação de $G(z)$ com 1, 2 ou 3 polos (ARX + Steiglitz-McBride + Output-Error Levenberg-Marquardt), comparação por BIC, gráfico simulado e mapa de polos e zeros no plano Z. |
| `web/equacoes.js` | Renderização tipográfica offline das equações matemáticas com frações empilhadas. |
| `web/apresentacao.html` · `ligacoes.html` | Páginas offline de apresentação técnica do código e de ligação elétrica da bancada. |
| `painel.bat` · `painel.ps1` · `painel.sh` | Inicializadores do servidor HTTP local sem cache (`http://127.0.0.1:8000/`) com opção `--upload` / `-Upload`. |

---

## Ligação fio a fio

Na montagem direta, há **quatro fios do encoder e dois fios entre o Uno e a entrada PWM do conversor**. A alimentação do conversor e a saída analógica de `0–10 V` usam mais dois pares. Oriente-se sempre pela serigrafia impressa na placa e nos bornes, pois a posição física dos parafusos varia conforme a revisão de cada módulo.

### Os seis fios do encoder e do PWM

| Fio | Uma ponta | Outra ponta | Função e cuidados |
| --- | --- | --- | --- |
| 1 | Encoder **VCC** (vermelho na ficha) | **+ da fonte do encoder** (ou pino **5V** da barra POWER do Uno) | Alimentação (`5–24 Vcc` na etiqueta). Use o `5V` do Uno apenas se o encoder aceitar 5 V, o consumo couber no orçamento da placa e nenhuma fonte externa estiver ligada ao cabo. |
| 2 | Encoder **0 V** (preto na ficha) | **GND** do Uno na barra POWER | Retorno da alimentação e referência comum para leitura dos canais A e B. |
| 3 | Encoder **A** (branco na ficha) | **D2** do Uno (`2` na barra DIGITAL · `INT0`) | Canal de contagem: cada borda de subida gera uma interrupção. |
| 4 | Encoder **B** (verde na ficha) | **D3** do Uno (`~3` na barra DIGITAL · `PD3`) | Canal de sentido: lido a cada subida do canal A. |
| 5 | Uno **D9** (`~9` na barra DIGITAL · `OC1A`) | Borne **PWM** ou **PWM+** do conversor | Referência de velocidade em PWM `0/5 V` a `2 kHz`. Confirme o jumper de entrada para nível de `5 V` no conversor. |
| 6 | Outro **GND** do Uno na barra POWER | Borne **GND da entrada PWM** ou **PWM−** do conversor | Retorno do sinal de `D9`, levado em par junto com o fio 5. |

Os pinos **GND** da barra POWER são interligados internamente no Uno. As cores citadas seguem a ficha comercial do encoder **E38S6G5-1000B-G24N**; confirme cada condutor na unidade instalada, sobretudo onde existirem emendas. Caso a bancada utilize interface óptica isolada, separe os comuns de campo e de lógica conforme o esquema da bancada.

**Resistores de pull-up nos canais A e B:** o firmware configura `D2` e `D3` como `INPUT` simples e o encoder possui saídas NPN de coletor aberto. Na ligação direta sem pull-ups prévios na bancada, instale **um resistor entre `5V` do Uno e `D2` (A)** e **outro entre `5V` do Uno e `D3` (B)**. Mesmo que o encoder seja alimentado por fonte externa de `12 V` ou `24 V`, a tensão nos pinos do ATmega328P deve permanecer estritamente entre **`0 V` e `5 V`**.

### Os quatro fios de alimentação e saída do conversor

| Fio | Uma ponta | Outra ponta | O que conferir |
| --- | --- | --- | --- |
| 7 | **+ da fonte CC do conversor** | **VCC** de alimentação do conversor | Confirme a faixa de tensão da revisão instalada (`5–12 V` ou `12–30 V` conforme o modelo) e a posição do jumper de `5 V` do PWM. |
| 8 | **0 V da fonte CC do conversor** | **GND de alimentação** do conversor | Retorno da fonte do fio 7. |
| 9 | **VOUT** do conversor | Entrada analógica **AI** do inversor (`0–10 V`) | Não conecte ao borne `+10 V` do inversor (que é saída de fonte interna). Ligue na entrada `AI` configurada para referência de tensão. |
| 10 | **GND de saída** do conversor | **Comum analógico** associado à entrada `AI` do inversor | Referência da tensão `VOUT`. Meça `VOUT` sempre em relação a este borne. |

### USB e demais pinos do Uno

| Conector ou pinos | Uso na bancada |
| --- | --- |
| USB do computador → USB do Uno | Gravação pelo PlatformIO e telemetria/comandos a `115200 baud`. |
| `D0/RX` e `D1/TX` | Compartilhados com o conversor USB–serial da placa; mantenha-os livres. |
| `D4–D8`, `D10–D13` | Livres. O `Timer1` fica dedicado ao PWM de `D9` (afetando também o PWM nativo de `D10`). |
| `A0–A5`, `SDA/SCL`, `3.3V`, `VIN`, `AREF` | Sem ligação de processo neste projeto. |

**Conferência inicial antes de habilitar potência:** com o inversor inibido, gire o eixo manualmente e confirme cerca de **1.000 bordas de subida por volta** no canal A, níveis lógicos entre `0 V` e `5 V` e defasagem em quadratura entre A e B. Verifique também a polaridade e a escala de `VOUT` (`0% → 0 V`, `5% → 0,5 V`, `15% → 1,5 V`) antes de liberar o comando RUN do inversor. Referências externas: [pinagem oficial do Uno R3](https://docs.arduino.cc/resources/pinouts/A000073-full-pinout.pdf) · [ficha do encoder E38S6G5-1000B-G24N](https://www.4hobby.com.br/encoder-incremental-rotativo-1000pulsos-npn-5-24vdc-eixo-6mm) · [manual de referência do conversor PWM 0–10 V](https://makerhero.com/img/files/download/3PSC3-manual.pdf).

---

## Painel Web de Operação

| Script | Como usar |
| --- | --- |
| `painel.bat` | Duplo clique no Windows: sobe servidor local sem cache em `http://127.0.0.1:8000/` e abre o navegador. `painel.bat --upload` compila e grava o Uno antes de abrir. |
| `painel.ps1` | Equivalente em PowerShell (`.\painel.ps1 -Upload`, `-Porta 8080`), também integrado em *VS Code → Run Task → Painel web*. |
| `painel.sh` | Equivalente para Linux e macOS (`./painel.sh --upload`). |

Requisitos no computador: **Python 3** (apenas para servir a pasta `web/` em `localhost`) e **Google Chrome ou Microsoft Edge** de desktop (suporte à API Web Serial). Feche qualquer outro monitor serial antes de clicar em **Conectar ao Uno**.

### Recursos do painel

- **Velocidade:** exibe a média móvel de `1 s` acompanhada do desvio-padrão (`72,8 ± 8,5`) em destaque e a leitura instantânea abaixo (`atual 75 RPM`), referência, erro e duty PWM. Oferece controle deslizante travado na faixa do modelo, botões `−10`/`−1`/`+1`/`+10`, campo direto, atalhos (`Mín`, `25%`, `50%`, `75%`, `Máx`), **RPM favoritas por modelo**, barra de tempo restante da sessão e botão **PARAR** (atalho global na tecla `Esc`).
- **Modelo da planta:** renderiza com tipografia matemática as funções de transferência $G(s)$, a discretização ZOH $G(z)$ e o controlador digital $C(z)$ ativos na placa, além de faixa de RPM, $K$, $\tau$, $L$, polo discreto, $K_p$, $K_i$, constante do filtro digital $\tau_f$ e erros RMS do ensaio. Permite alternar a **Sintonia do PI** (*Conservadora*, *Padrão SIMC* ou *Rápida*) e regravar no Uno em um clique.
- **Biblioteca de modelos e JSON:** armazena automaticamente no navegador todo ensaio D aprovado, faz download opcional do `.json` na hora e valida compatibilidade de `basePct`, `stepPct` e `PPR` antes de enviar qualquer modelo salvo de volta à placa.
- **Identificação no Domínio Z · $G(z)$ (1ª, 2ª e 3ª ordem):** ajusta modelos discretos com 1, 2 ou 3 polos a partir da sessão atual, de arquivos CSV/logs externos com **20.000+ amostras** ou de sinais sintéticos de validação. Exibe tabela comparativa com recomendação automática por **BIC**, equações tipografadas de $G(z)$ em $z^{-1}$ e em $z$, equação a diferenças, PI digital $C(z)$, lista de polos ($|p|$, $\zeta$, $\omega_n$) e zeros, curva experimental sobreposta à simulação e mapa de polos e zeros com círculo unitário $|z| = 1$.
- **Eventos e registros:** histórico cronometrado das mensagens da placa, gravação contínua em disco, download de sessão e leitura/acompanhamento ao vivo de logs gerados pelo PlatformIO.

---

## Formato JSON do Modelo

Os arquivos exportados pelo ensaio D (versão 2) e pela estação do Domínio Z (versão 3) documentam os modelos contínuo e discreto de forma legível e intercambiável com MATLAB/Python:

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

### Travas de coerência ao carregar um modelo (no painel e no firmware)
1. O modelo precisa ter sido obtido com os mesmos `basePct`, `stepPct` e `pulsesPerRev` compilados em `include/config.h`.
2. O produto $K \times \text{degrau}$ deve explicar a largura da faixa de RPM ($\pm 25\%$), com `rpm_max < maxRpm`, $K_p K \le 5$ e $T_i \ge 20\text{ ms}$.
3. Antes de iniciar qualquer regulação PI, o Uno aplica a base de PWM fixo (`6 s` no Modo 2; `10 s` no Modo 1) e compara a RPM real com `rpm_min` do modelo. Se a carga inicial ou a relação de transmissão tiverem mudado além da banda tolerada, a partida em malha fechada é recusada com `# falha base diferente do modelo; repita D`.

---

## Compilação, Gravação e Configuração (`include/config.h`)

Com o PlatformIO instalado no VS Code (ou via CLI):

```sh
pio run -e uno
pio run -e uno -t upload
pio device monitor -b 115200
```

Principais parâmetros em `include/config.h`:

1. **`MODO_OPERACAO`:**
   - **`2` (padrão atual — bypass para engrenagem desgastada):** ignora pulsos reversos, executa o ensaio D em **3 patamares rápidos (~60 s)** com mediana de 3 blocos e reserva por área, faz conferência de base em **6 s**, tolera até `2 s` sem pulso (`noMotionUs`) e ativa no controle PI o **filtro digital IIR passa-baixas** (`filterTauS = 0,50 s`), a sintonia SIMC com **regra da metade de Skogestad** (`minClosedLoopLambdaS = 1,2 s`) e o **limitador de rampa de saída** (`pwmSlewPctPerS = 15 %/s`), eliminando oscilações *bang-bang* do PWM diante de falhas pontuais de dentes.
   - **`1` (engrenagem nova):** exige zero pulsos reversos, executa o ensaio D completo em **7 patamares** com validação estrita em degrau cheio e meio degrau, conferência de base de **10 s** e realimentação direta sem filtro adicional. Quando substituir a engrenagem, altere `MODO_OPERACAO` para `1`, regrave a placa e rode um novo ensaio `D`.
2. **`basePct`, `stepPct`, `maxPct` e `maxRpm`:** definem o envelope autorizado (`5%` de base + `10%` de degrau = `5%` a `15%`, equivalente a `0,5 V`–`1,5 V`, teto de `600 RPM`).
3. **`targetRpm` e `setpointStepRpm`:** referência padrão do comando `R` (`0` seleciona o ponto médio da faixa medida) e incremento dos comandos `+` e `-` (`5 RPM`).
4. **`sessionUs`:** duração máxima contínua de uma sessão de controle (`180 s`), ao fim da qual o PWM retorna a `0%`.

---

## Protocolo Serial (`115200 baud`)

Comandos enviados em linha única terminada por `LF`, `CR` ou `CRLF`:

| Comando | Ação no Arduino Uno |
| --- | --- |
| `D` | Inicia o ensaio de identificação em repouso (apenas letra maiúscula). Ao aprovar, salva na EEPROM e zera o PWM. |
| `T250` | Define referência direta (`250 RPM`), limitada à faixa medida. Se estiver em repouso com modelo válido, abre a sessão. |
| `+` / `-` | Incrementa ou decrementa a referência em `setpointStepRpm` (`+` em repouso parte na RPM inicial). |
| `R` | Retorna a referência para a RPM inicial configurada. |
| `S` | **PARAR**: corta o PWM para `0%` imediatamente. Durante `D`, cancela o ensaio e restaura o modelo anterior da EEPROM. |
| `?` | Em repouso, imprime `# cfg`, `# modelo`, `# modelo_z` e `# estado`. |
| `M<csv>` | Carrega um modelo externo em repouso (`low,high,K,tau,L,kp,ki[,es,er[,base,step]]`), valida e grava na EEPROM. |

Durante qualquer sessão ativa, o firmware transmite telemetria CSV a `50 Hz` (`t_ms,fase,contagem,delta,rpm,pwm_pct,ref_rpm,perdidas`, onde `fase` vale `0` parada, `2` base, `3` degrau, `4` retorno, `5` controle PI) e prefixa eventos e diagnósticos com `#`:

```text
# cfg fw=2 base=5.00 step=10.00 max=15.00 maxrpm=600.0 alvo=0.0 passo=5.00 sessao_s=180 ppr=1000 amostra_ms=20 etapas=3 tau_f=0.50 modo_op=2
# modelo origem=D low=150.00 high=450.00 K=30.00000 tau=0.8000 L=0.1000 kp=0.0296296 ki=0.0370370 es=0.0400 er=0.0600
# modelo_z Ts=0.0200 a1=-0.975310 b1=0.740703 nk=6 q0=0.0303703 q1=-0.0296296
# estado modo=0 modelo=1 alvo=0.0
```

---

## Verificação Automatizada no Computador

A suíte `tests/controller_test.cpp` compila diretamente `include/config.h`, `include/model.h` e `include/controller.h` em qualquer compilador C++11 padrão:

```sh
g++ -std=c++11 -O2 -Wall -Wextra -Werror -DMODO_OPERACAO=1 -Iinclude tests/controller_test.cpp -o controller_test && ./controller_test
g++ -std=c++11 -O2 -Wall -Wextra -Werror -DMODO_OPERACAO=2 -Iinclude tests/controller_test.cpp -o controller_test && ./controller_test
```

No Windows sem MinGW/GCC instalado, é possível usar o compilador C++ do Zig (`python -m ziglang c++` no lugar de `g++`). Para inspecionar o uso de Flash e RAM do binário AVR, execute `pio run -e uno -t size`.
