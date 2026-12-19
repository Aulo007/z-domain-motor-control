# Controlador digital PI e identificação no domínio Z para bancada motor-gerador

> **English summary:** Bare-metal `C++11` digital speed controller (`ATmega328P`, `50 Hz`, `731 B` SRAM, `23.968 B` Flash) and zero-dependency Web Serial RCP panel for a motor-generator bench driven by a WEG VFD (`0–10 V`). Features `16-bit` `2 kHz` hardware PWM (`Timer1`), external `10 kΩ` pull-up conditioning for open-collector NPN `1000 PPR` encoder feedback, exact ZOH IIR filtering (`τ_f = 0.50 s`, `α = 0.039211`), Skogestad half-rule SIMC PI tuning with slew-rate decoupled from positional anti-windup, `CRC-16` EEPROM persistence, `-20 %/s` soft-stop ramping, and a `float64` browser identifier for **1–3 pole discrete `G(z)` models** (ARX + Steiglitz-McBride/IV + Output-Error Levenberg-Marquardt with BIC selection). Verified across `27,000` closed-loop samples (`0.00%` dropouts, `0.006–0.034 RPM` steady-state mean error, static linearity `R² = 0.9991` up to `243.3 RPM` at `70.39%` PWM, `0.02%` hysteresis). Full Portuguese technical documentation follows below.

---

Sistema embarcado de identificação experimental e controle digital de velocidade para um conjunto motor-gerador acionado por inversor de frequência WEG (`0–10 V`), executado em **Arduino Uno R3 (ATmega328P a 16 MHz)** com painel local via **Web Serial** (Chrome ou Edge).

O controlador opera em grade determinística de `20 ms` (`50 Hz`), lê um encoder incremental de `1000 PPR` com saídas NPN em coletor aberto (`R1 = R2 = 10 kΩ` em `5 V`), comanda PWM de `16 bits` a `2 kHz` no `Timer1` (`D9`), salva o modelo identificado na **EEPROM com CRC-16** e oferece identificação direta no domínio Z para **1, 2 ou 3 polos** sobre logs de mais de **20.000 amostras**.

> **Escopo:** projeto dedicado a esta bancada eletromecânica (escalas, proteções e limites físicos compilados em `include/config.h`). O núcleo matemático (FOPDT, discretização ZOH, PI discreto com filtro IIR, sintonia SIMC e estimador ARX/OE-LM) reaproveita-se em qualquer planta SISO semelhante.

- **Documentação técnica detalhada e mapa do código:** [`APRESENTACAO_PROJETO.md`](APRESENTACAO_PROJETO.md) (versão offline em [`web/apresentacao.html`](web/apresentacao.html))
- **Guia de cabeamento e conferência elétrica:** [`web/ligacoes.html`](web/ligacoes.html)

---

## Pré-requisitos

- **Hardware:** Arduino Uno R3, conversor PWM para `0–10 V` (entrada ajustada para `5 V`), inversor de frequência WEG, conjunto motor-gerador com carga resistiva e encoder óptico `E38S6G5-1000B-G24N` com resistores de pull-up externos `R1 = R2 = 10 kΩ` referenciados ao pino `5V` do Uno.
- **Computador:** Windows, Linux ou macOS com Python 3 (servidor HTTP local) e **Chrome** ou **Edge** desktop (suporte à API Web Serial).
- **Compilação do firmware:** PlatformIO CLI (`pio`) no `Path` (ou extensão PlatformIO no VS Code).

---

## Início rápido no Windows

1. Feche qualquer monitor serial aberto no VS Code ou PlatformIO para liberar a porta `COM`.
2. Grave o firmware no Arduino Uno:
   ```powershell
   .\painel.bat --upload
   ```
3. Abra o painel local em `http://127.0.0.1:8000/` (sem cache):
   ```powershell
   .\painel.bat
   ```
4. No Chrome ou Edge, clique em **Conectar ao Uno** e selecione a porta serial do Arduino.
5. Para identificar a planta pela primeira vez, clique em **Iniciar ensaio D** (no Modo 2, conclui em cerca de `60 s`, aprova o modelo e grava na EEPROM).
6. Para regular a rotação, escolha o valor no cartão **Velocidade** e clique em **Iniciar regulação**.
7. Para encerrar com segurança:
   - Pressione **PARAR** (`Esc`) uma vez para desacelerar em rampa suave (`-20 %/s`).
   - Pressione **PARAR** uma segunda vez para cortar o PWM imediatamente para `0%`.

**Verificação de sucesso:** a barra superior indica conexão ativa, o cartão **Modelo da planta** exibe as frações `G(s)`, `G(z)` e `C(z)` recuperadas da EEPROM, e a coluna `perdidas` permanece em `0`.

---

## Arquitetura do sistema

O fechamento da malha roda inteiro no ATmega328P. Se a aba do navegador fechar ou o computador atrasar, o Arduino mantém a regulação até completar `180 s` (`sessionUs`) e executa a rampa de parada suave até `0%`.

| Camada | Arquivo | Responsabilidade |
| --- | --- | --- |
| Configuração e limites | `include/config.h` | Seleciona `MODO_OPERACAO` (`1` ou `2`), `Ts = 20 ms`, `PPR = 1000`, `filterTauS = 0,50 s`, `pwmSlewPctPerS = 15 %/s`, `stopSlewPctPerS = 20 %/s` e `maxPct`. |
| Modelo e controlador | `include/model.h` | Estrutura `Trace` (`200 B`), ajuste FOPDT (Smith `28,35%/63,21%` com mediana e reserva por área), `toDiscreteZ()`, sintonia SIMC/Skogestad e `PiController` com anti-windup posicional. |
| Supervisão e malha | `include/controller.h` | Etapas do ensaio D, conferência de base, filtro digital IIR exato (`alpha = 1 - exp(-dt/tau_f)`), rampa de saída desacoplada de `pi.track()`, `Mode::stopping` e intertravamentos. |
| Hardware e EEPROM | `src/main.cpp` | `Timer1` Modo 14 (`2 kHz`, `12,97 bits`), interrupção `INT0` (`D2`/`D3`) com cópia atômica, EEPROM v2 (`0xB0CB`, `CRC-16-CCITT`) e serial não bloqueante (`115200 baud`). |
| Testes unitários | `tests/controller_test.cpp` | Testes C++11 no computador validando os mesmos cabeçalhos do firmware nos Modos `1` e `2`. |
| Interface Web Serial | `web/index.html`, `estilo.css`, `monitor.js`, `serie.js`, `modelos.js`, `controle.js` | Telemetria de `50 Hz`, média móvel de `1 s` sobre valor instantâneo, biblioteca JSON em `localStorage`, sintonia PI e controle de referência até `90%` de PWM no Modo 2. |
| Domínio Z (`float64`) | `web/identificacao_z.js`, `painel_z.js` | Estimação direta de `G(z)` de 1ª, 2ª e 3ª ordem (ARX + Steiglitz-McBride/IV + Output-Error Levenberg-Marquardt), seleção por BIC e mapa de polos e zeros. |
| Equações offline | `web/equacoes.js` | Renderiza frações algébricas empilhadas direto no DOM sem bibliotecas externas. |
| Scripts locais | `painel.bat`, `painel.ps1`, `painel.sh` | Servem `web/` com `Cache-Control: no-store` em `127.0.0.1:8000` e aceitam `--upload` / `-Upload`. |

---

## Modos de operação (`include/config.h`)

A macro `MODO_OPERACAO` adapta o firmware à condição mecânica da transmissão sem alterar o núcleo de controle.

| Parâmetro | `MODO_OPERACAO = 1` (engrenagem nova) | `MODO_OPERACAO = 2` (padrão atual · bypass) |
| --- | --- | --- |
| Pulsos reversos (`ignoreReverse`) | `false` — aborta com `Result::reverse` | `true` — contabiliza em `rev_ign` para diagnóstico |
| Ensaio D (`diagnosticStages`) | `7` patamares (`5%–15%` PWM, até `2` dobras de janela) | `3` patamares (`Base 20 s` → `Degrau 20 s` → `Retorno 20 s`, `~60 s`) |
| Faixa de regulação (`maxPct`) | `5%` a `15%` PWM (teto `600 RPM`) | `5%` a `90%` PWM (teto `1000 RPM`; ensaio D permanece em `5%–15%`) |
| Conferência de base | `10 s` em PWM fixo antes do PI | `6 s` em PWM fixo antes do PI |
| Filtro IIR (`filterTauS`) | `0,0 s` (desligado) | `0,50 s` (`alpha = 0,039211` em `20 ms`, ZOH exato) |
| Rampa de subida PI (`pwmSlewPctPerS`) | Desligada | `15,0 %/s` (`0,30%` por ciclo, desacoplada de `pi.track()`) |
| Parada suave (`stopSlewPctPerS`) | `20,0 %/s` (`1º S` rampa, `2º S` corte imediato) | `20,0 %/s` (`1º S` rampa, `2º S` corte imediato) |
| Constante mínima `lambda` | SIMC clássico | `1,2 s` com regra da metade de Skogestad |
| Limite sem pulsos (`noMotionUs`) | `1,0 s` | `2,0 s` |

Quando a engrenagem polimérica for substituída, altere `#define MODO_OPERACAO 1` em `include/config.h`, regrave o Uno e execute um novo ensaio D.

---

## Ligação elétrica fio a fio

A montagem direta utiliza quatro fios do encoder e dois fios do PWM entre o Uno e o conversor, além da alimentação e saída analógica `0–10 V` do conversor.

| Fio | Origem | Destino | Função e cuidado |
| --- | --- | --- | --- |
| 1 | Encoder **VCC** (vermelho) | `+` da fonte externa CC (`5–24 Vcc`) | Alimenta apenas o estágio óptico do encoder. Não ligue o positivo externo ao Uno. |
| 2 | Encoder **0 V** (preto) | `0 V` da fonte + **GND** do Uno | Referência equipotencial comum para os coletores abertos NPN. |
| 3 | Encoder **A** (branco) | Uno **D2** (`INT0`) + **`R1 = 10 kΩ`** ao `5V (POWER)` | Contagem de bordas de subida (`1000 PPR`, `3,0 RPM/contagem`). |
| 4 | Encoder **B** (verde) | Uno **D3** (`PD3`) + **`R2 = 10 kΩ`** ao `5V (POWER)` | Discriminação do sentido de rotação na ISR `edge()`. |
| 5 | Uno **D9** (`OC1A`) | Conversor **PWM+** | Portadora de `2 kHz` (`0/5 V`, jumper do módulo em `5 V`). |
| 6 | Uno **GND** | Conversor **PWM−** | Retorno do estágio LED do acoplador óptico. |
| 7 | Conversor **VOUT** | Inversor WEG **AI** | Referência analógica de velocidade (`0–10 V`). Deixe o borne `+10 V` do inversor livre. |
| 8 | Conversor **GND saída** | Inversor WEG comum analógico | Referencial de `VOUT`. |

Os pinos `D2` e `D3` são configurados em `INPUT` (`src/main.cpp`), pois os resistores externos `R1 = R2 = 10 kΩ` puxam as saídas NPN em coletor aberto diretamente para o barramento regulado de `5 V` do Uno:

![Ligação dos pull-ups R1 e R2 de 10 kΩ do encoder E38S6G5-1000B-G24N](web/img/ligacao-pullups-encoder.jpg)

---

## Formato JSON do modelo (exemplo real)

Abaixo está um recorte do modelo real `Modelo A` identificado na bancada em `17/12/2026 12:09` (Modo 2, pós-pull-ups `10 kΩ` e filtro IIR `0,50 s`):

```json
{
  "formato": "bancada-motor-uno/modelo",
  "versao": 2,
  "nome": "Ensaio D · 17/12/2026 12:09",
  "origem": "ensaio D",
  "planta": {
    "tipo": "primeira ordem com atraso (FOPDT)",
    "K_rpm_por_pct": 3.185,
    "tau_s": 0.0681,
    "L_s": 0.0142
  },
  "dominio_z": {
    "metodo": "ZOH",
    "Ts_s": 0.02,
    "na": 1,
    "nb": 1,
    "nk": 2,
    "a": [-0.745595],
    "b": [0.810281],
    "funcaoTransferenciaZ": "G(z) = 0.8103·z⁻² / (1 − 0.7456·z⁻¹)"
  },
  "faixa": { "rpm_min": 56.55, "rpm_max": 88.4, "pwm_min_pct": 5, "pwm_max_pct": 15 },
  "controlador": {
    "tipo": "PI",
    "sintonia": "Padrão do firmware (SIMC)",
    "Kp_pct_por_rpm": 0.1343293,
    "Ki_pct_por_rpm_s": 0.2515233,
    "Ti_s": 0.53406,
    "lambda_s": 1.2
  },
  "controlador_z": {
    "tipo": "PI_discreto",
    "Ts_s": 0.02,
    "q0": 0.1393598,
    "q1": -0.1343293,
    "funcaoTransferenciaCz": "C(z) = (0.13936 − 0.13433·z⁻¹) / (1 − z⁻¹)"
  },
  "qualidade": { "erro_rms_subida": 0.0507, "erro_rms_retorno": 0.0481 },
  "ensaio": {
    "base_pct": 5,
    "degrau_pct": 10,
    "pulsos_por_volta": 1000,
    "amostragem_ms": 20,
    "modo_operacao": 2
  }
}
```

Ao carregar um arquivo JSON ou restaurar a EEPROM, o firmware e o painel conferem `base_pct`, `degrau_pct`, `pulsos_por_volta`, consistência física (`|K·Δu − Δy| ≤ 0,25·Δy`), `Kp·K ≤ 5`, `Ti ≥ Ts` e a assinatura `CRC-16-CCITT`.

---

## Comandos seriais (`115200 baud`)

| Comando | Efeito no Arduino Uno |
| --- | --- |
| `D` | Inicia o ensaio D em repouso (apenas maiúscula). Ao aprovar, salva na EEPROM e zera o PWM. |
| `T200` | Define a referência em `200 RPM` (limitada à faixa autorizada). Em repouso, inicia a sessão; em desaceleração, retoma via `pi.track()`. |
| `+` / `-` | Soma ou subtrai `5 RPM` (`setpointStepRpm`). |
| `R` | Retorna à RPM inicial. |
| `S` | **1º envio:** entra em `Mode::stopping` (`-20 %/s`). **2º envio durante a rampa:** corta imediatamente para `0%`. Durante `D`, cancela e restaura a EEPROM anterior. |
| `?` | Em repouso, imprime `# cfg`, `# modelo`, `# modelo_z` e `# estado`. |
| `M<csv>` | Carrega um modelo compatível (`low,high,K,tau,L,kp,ki[,es,er[,base,step]]`) e grava na EEPROM. |

---

## Resultados verificados na bancada

- **Memória compilada (`pio run -e uno`):** `23.968 B` de Flash (`73,1%`) e `731 B` de SRAM estática (`35,7%`), deixando `1.317 B` livres para pilha.
- **Efeito dos pull-ups de `10 kΩ`:** amostras espúrias em `0 RPM` caíram de `65,59%` para `0,00%`, perdas seriais foram a `0` e os pulsos reversos (`rev_ign`) recuaram de `2712` para `91` (`-96,6%`, e `40` no dia seguinte).
- **Regulação local (`18.000` amostras, Modelo A):** erro médio estacionário entre `0,006` e `0,034 RPM` (sem chaveamento bang-bang, ondulação pico-a-pico de PWM entre `1,03%` e `1,70%`).
- **Faixa estendida até `90%` de PWM (Modelo B, `18/12/2026`):** linearidade estática `R² = 0,9991` (`K_ext = 2,847 RPM/%`) até `243,3 ± 14,5 RPM` em `70,39%` de PWM, erro estacionário abaixo de `1,0 RPM` e histerese de `0,02%` de PWM em `143 RPM` (`35,14%` subida vs. `35,16%` descida).

---

## Compilação e testes automatizados

Compile e envie o firmware via PlatformIO:

```sh
pio run -e uno
pio run -e uno -t upload
pio run -e uno -t size
```

Execute os testes unitários em C++11 para ambos os modos:

```sh
g++ -std=c++11 -O2 -Wall -Wextra -Werror -DMODO_OPERACAO=1 -Iinclude tests/controller_test.cpp -o controller_test && ./controller_test
g++ -std=c++11 -O2 -Wall -Wextra -Werror -DMODO_OPERACAO=2 -Iinclude tests/controller_test.cpp -o controller_test && ./controller_test
```

No Windows sem GCC instalado, substitua `g++` por `python -m ziglang c++`.

---

## Solução de problemas

| Sintoma | Causa provável | Correção |
| --- | --- | --- |
| `PermissionError: Acesso negado` ao gravar | Porta `COM` aberta no Chrome, Edge ou monitor serial | Clique em **Desconectar** no painel web e feche o monitor serial antes do upload. |
| `platformio.exe does not exist` no VS Code | Pasta `Scripts` do PlatformIO ausente no `Path` do usuário | Adicione `%USERPROFILE%\.platformio\penv\Scripts` ao `Path` e reinicie o VS Code. |
| Muitas quedas em `0 RPM` ou `rev_ign` alto | Saídas NPN em coletor aberto sem pull-up ou referência comum solta | Confira `R1 = R2 = 10 kΩ` ligados ao `5V (POWER)` do Uno e `0 V` da fonte unido ao `GND`. |
| `falha base diferente do modelo; repita D` | Modelo na EEPROM foi gravado com outra condição de carga ou antes dos pull-ups | Execute um novo ensaio `D` na configuração atual da bancada. |
| Navegador exibe interface antiga após atualização | Cache local | Abra o painel via `painel.bat` (envia `Cache-Control: no-store`) e recarregue com `Ctrl+Shift+R`. |

---

## Licença

Este projeto é distribuído sob a licença MIT. Consulte o arquivo [LICENSE](LICENSE) para mais detalhes.
