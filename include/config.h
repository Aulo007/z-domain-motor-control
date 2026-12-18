#pragma once
#include <stdint.h>

// ---------------------------------------------------------------------------
// MODO DE OPERACAO (um unico lugar para trocar)
//   1 = normal (engrenagem nova): qualquer pulso reverso do encoder encerra a sessao
//       com falha de sentido e o ensaio D usa os criterios padrao de bancada.
//   2 = diagnostico / bypass (engrenagem danificada): os pulsos reversos sao ignorados,
//       o ensaio D usa identificacao rapida em 3 patamares (~60 s) tolerante a ruido
//       forte com quedas periodicas a 0 RPM, a conferencia de base dura 6 s, e o PI usa
//       filtro digital IIR + rampa suave de PWM. As demais protecoes continuam ativas
//       (sobrevelocidade, 2 s sem pulso, prazos, faixa de PWM).
// Depois de trocar a engrenagem, mude para 1, regrave e repita o ensaio D.
// (Tambem pode ser definido na compilacao: -DMODO_OPERACAO=1.)
// ---------------------------------------------------------------------------
#ifndef MODO_OPERACAO
#define MODO_OPERACAO 2
#endif
static_assert(MODO_OPERACAO == 1 || MODO_OPERACAO == 2, "MODO_OPERACAO deve ser 1 ou 2");

namespace cfg {
constexpr uint8_t operationMode = MODO_OPERACAO;
constexpr bool ignoreReverse = operationMode == 2;

// Preencha com os limites reais autorizados antes de comandar o inversor.
// O ensaio D trabalha sempre entre base e base+step (5% a 15% = 0,5 V a 1,5 V).
// No Modo 1 o PI fica restrito a [base, base+step]; no Modo 2 o PI pode subir
// ate maxPct (90% = 9,0 V) com rampa suave, e o comando PARAR desacelera em rampa.
// ATENCAO: o modelo (arquivo JSON / EEPROM) continua vinculado a esta base e este step.
constexpr float basePct = 5;       // patamar de partida, 0,5 V no conversor
constexpr float stepPct = 10;      // incremento do ensaio D (5% -> 15%)
constexpr float targetRpm = 0;     // RPM inicial e destino de R. Zero usa o meio da faixa medida.
constexpr float setpointStepRpm = 5.0f;  // incremento dos comandos + e -
static_assert(setpointStepRpm > 0, "Passo em RPM deve ser positivo");
constexpr uint16_t pulsesPerRev = 1000; // x1 no canal A
constexpr bool invertEncoder = false;
constexpr uint32_t sampleUs = 20000UL;
constexpr float stopSlewPctPerS = 20.0f; // parada suave (20%/s): 1o S desacelera em rampa, 2o S corta na hora

#if MODO_OPERACAO == 1
// Padrao de bancada (engrenagem nova): 7 patamares, janelas de 20 s que podem dobrar
// duas vezes (40 s e 80 s), conferencia de base de 10 s e PI restrito a faixa ensaiada.
constexpr float maxPct = 15;                 // teto igual a base + step no Modo 1
constexpr float maxRpm = 600;                // guarda de sobrevelocidade no Modo 1
constexpr uint8_t diagnosticStages = 7;
constexpr uint8_t baseSamplesPerBin = 5;     // conferencia de base antes do controle (10 s)
constexpr uint8_t diagnosticSamples = 10;
constexpr uint8_t diagnosticDoublings = 2;
constexpr float settlingMinRpm = 1.0f;       // piso minimo de deriva em regime
constexpr float settlingBaseFrac = 0.01f;    // etapa 1: ate 1% da media
constexpr float settlingStepFrac = 0.025f;   // etapas 2..7: ate 2,5% da variacao
constexpr float settlingNoiseFactor = 0.0f;  // modo normal nao compensa ruido estacionario
constexpr float fitNoiseFactor = 4.0f;       // span da subida deve ser maior que fator * ruido
constexpr float fitTauMinWidths = 2.0f;      // tau minimo, em larguras de bloco
constexpr float fitLagMinWidths = 1.0f;      // lag minimo antes de zerar: -1 * largura
constexpr float fitDriftMax = 0.10f;         // deriva relativa maxima do patamar
constexpr float fitRiseMax = 0.12f;          // erro RMS relativo maximo na subida
constexpr float fitTransientMax = 0.20f;     // erro relativo maximo no trecho inicial
constexpr float validationRmsMax = 0.15f;        // erro RMS relativo maximo da previsao
constexpr float validationTransientMax = 0.20f;  // erro relativo maximo no trecho inicial
constexpr float validationMeanMax = 0.10f;       // erro do patamar final vs previsto, relativo ao degrau
constexpr float validationNoiseFactor = 4.0f;    // reprova se ruido * fator >= amplitude do degrau
constexpr float baseMeanMax = 0.10f;         // conferencia de base: erro de media relativo ao span
constexpr float baseDriftMax = 0.10f;        // conferencia de base: deriva maxima relativa ao span
constexpr float baseNoiseMax = 0.10f;        // conferencia de base: ruido maximo relativo ao span
constexpr float filterTauS = 0.0f;           // modo normal: realimentacao direta sem filtro
constexpr float pwmSlewPctPerS = 0.0f;       // modo normal: sem limite de rampa no PI
constexpr float minClosedLoopLambdaS = 0.0f; // modo normal: sintonia SIMC padrao
constexpr uint32_t noMotionUs = 1000000UL;   // 1 s sem pulsos encerra a sessao
#else
// Engrenagem danificada (bypass): identificacao rapida em 3 patamares entre 5% e 15%
// (Base 20 s -> Degrau/Ajuste 20 s -> Retorno 20 s = ~60 s total), conferencia de base
// de 6 s e regulacao PI liberada ate maxPct (90% de PWM = 9,0 V) com rampa suave.
constexpr float maxPct = 90;                 // teto de PWM na regulacao do Modo 2
constexpr float maxRpm = 1000;               // teto de seguranca compativel com 90% PWM + picos de dente
constexpr uint8_t diagnosticStages = 3;
constexpr uint8_t baseSamplesPerBin = 3;     // conferencia de base antes do controle (6 s)
constexpr uint8_t diagnosticSamples = 10;
constexpr uint8_t diagnosticDoublings = 1;
constexpr float settlingMinRpm = 6.0f;       // referencia para diagnostico em # D diag
constexpr float settlingBaseFrac = 0.15f;    // etapa 1: ate 15% da media
constexpr float settlingStepFrac = 0.15f;    // etapas 2..3: ate 15% da faixa (high - low)
constexpr float settlingNoiseFactor = 1.4f;
constexpr float fitNoiseFactor = 1.2f;
constexpr float fitTauMinWidths = 0.25f;     // aceita plantas rapidas antes do fallback por area
constexpr float fitLagMinWidths = 2.5f;      // tolera leve jitter na passagem a 28% antes de zerar lag
constexpr float fitDriftMax = 0.25f;
constexpr float fitRiseMax = 0.35f;
constexpr float fitTransientMax = 0.55f;
constexpr float validationRmsMax = 0.45f;
constexpr float validationTransientMax = 0.65f;
constexpr float validationMeanMax = 0.35f;
constexpr float validationNoiseFactor = 1.2f;
constexpr float baseMeanMax = 0.50f;         // conferencia de base antes do PI: tolera jitter da engrenagem
constexpr float baseDriftMax = 0.25f;
constexpr float baseNoiseMax = 0.60f;
constexpr float filterTauS = 0.50f;          // filtro digital IIR F(z)=alpha/(1-(1-alpha)z^-1) na realimentacao do PI
constexpr float pwmSlewPctPerS = 15.0f;      // rampa maxima do PI (0,3%/amostra): evita tranco 5%->15%
constexpr float minClosedLoopLambdaS = 1.2f; // malha fechada suave: nao persegue dente quebrado
constexpr uint32_t noMotionUs = 2000000UL;   // 2 s no modo 2: tolera escorregao pontual mantendo protecao real
#endif

static_assert(basePct > 0 && stepPct > 0 && basePct + stepPct <= maxPct && maxPct <= 100.0f,
              "faixa de PWM invalida");
static_assert(diagnosticStages >= 3 && diagnosticStages <= 7, "etapas D invalidas");
static_assert(diagnosticSamples > 0 && diagnosticDoublings <= 3 &&
              (uint16_t(diagnosticSamples) << diagnosticDoublings) <= 250, "janela D invalida");
constexpr uint32_t diagnosticMaxUs =
    uint32_t(diagnosticStages) * 100 * sampleUs * (uint32_t(diagnosticSamples) << diagnosticDoublings) + 5000000UL;
static_assert(diagnosticMaxUs < 0x80000000UL, "duracao D excessiva");
static_assert(filterTauS >= 0.0f && pwmSlewPctPerS >= 0.0f && stopSlewPctPerS >= 0.0f &&
              minClosedLoopLambdaS >= 0.0f,
              "parametros de filtro/rampa invalidos");
static_assert(noMotionUs >= 1000000UL && noMotionUs <= 5000000UL, "noMotionUs invalido");
constexpr uint32_t sessionUs = 180000000UL; // duracao maxima de uma sessao de regulacao
static_assert(baseSamplesPerBin >= 1 && baseSamplesPerBin <= 50, "1..50 amostras por bloco");
static_assert(pulsesPerRev > 0, "PPR deve ser positivo");
}
