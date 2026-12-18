#include <Arduino.h>
#include <EEPROM.h>
#include <stdlib.h>
#include <util/atomic.h>
#include <util/crc16.h>
#include "controller.h"

// O modo de operacao (1 normal / 2 bypass da engrenagem danificada) fica em config.h.

// Versao do protocolo serial. O painel web le este numero na linha "# cfg".
constexpr uint8_t FIRMWARE_VERSION = 2;

#if !defined(__AVR_ATmega328P__) || F_CPU != 16000000UL
#error "Alvo esperado: Uno classico com ATmega328P a 16 MHz."
#endif

// ---------------------------------------------------------------------------
// Protocolo (uma linha por comando, terminada em LF, CR ou CRLF):
//   D            identificacao em 7 (modo 1) ou 3 (modo 2) patamares (so em repouso)
//   T<rpm>       vai direto para a referencia em RPM (ex.: T250). Em repouso, com
//                modelo valido, abre a sessao de regulacao ja nessa referencia.
//   + / -        soma / subtrai setpointStepRpm da referencia
//   R            volta a referencia inicial (targetRpm ou meio da faixa)
//   S            PARAR: zera o PWM na hora. Durante D, cancela o ensaio.
//   ?            imprime configuracao, modelo e estado
//   M<v1,...>    carrega um modelo salvo (arquivo JSON do painel), so em repouso:
//                low,high,K,tau,L,kp,ki[,erro_subida,erro_retorno[,base,step]]
// ---------------------------------------------------------------------------

using bench::Mode;
using bench::Result;
namespace {
enum class Origin : uint8_t { none = 0, test = 1, eeprom = 2, file = 3 };

bench::Controller controller({cfg::basePct, cfg::stepPct, cfg::maxPct, cfg::maxRpm, cfg::targetRpm});
volatile uint16_t countForward = 0, countReverse = 0;
uint16_t oldForward, oldReverse;
uint32_t lastSample, deadline, started;
int32_t position;
uint32_t dropped;
uint32_t stageReverse;
Origin origin = Origin::none;

char lineBuf[128];
uint8_t lineLen = 0;
bool lineOverflow = false;

void edge() {
  if (bool(PIND & _BV(PD3)) != cfg::invertEncoder) ++countForward;
  else ++countReverse;
}

void snapshot(uint16_t &a, uint16_t &b) {
  ATOMIC_BLOCK(ATOMIC_RESTORESTATE) { a = countForward; b = countReverse; }
}

void writeDuty(float value) {
  static uint16_t last = 0xffff;
  const uint16_t ticks = static_cast<uint16_t>(bench::clip(value, 0, 100) * 80.0f + 0.5f);
  if (last == ticks) return;
  last = ticks;
  if (ticks == 0 || ticks == 8000) {
    // Prepara o latch de saida antes de desconectar OC1A.
    if (ticks) PORTB |= _BV(PB1); else PORTB &= ~_BV(PB1);
    TCCR1A &= ~_BV(COM1A1);
  } else {
    OCR1A = ticks - 1;
    TCCR1A |= _BV(COM1A1);
  }
}

// Durante uma sessao ativa, uma mensagem que nao cabe no buffer TX bloquearia o
// loop e estouraria a grade de 20 ms. Nesses casos a mensagem e descartada.
bool room(uint8_t bytes) {
  return controller.mode == Mode::idle || Serial.availableForWrite() >= bytes;
}

// Falhas que indicam risco (sensor, sentido, sobrevelocidade, agenda). Depois delas
// o modelo nao e restaurado automaticamente: o operador decide (reconectar ou M).
bool hazard(Result r) {
  return r == Result::overspeed || r == Result::reverse || r == Result::sensor ||
         r == Result::timing;
}

void report(Result r, uint16_t forward = 0, uint16_t reverse = 0) {
  switch (r) {
    case Result::ok: return;
    case Result::invalid: Serial.println(F("# comando invalido")); break;
    case Result::busy: Serial.println(F("# recusado: ensaio D em curso (S cancela)")); break;
    case Result::needModel: Serial.println(F("# sem modelo: rode D ou carregue um JSON (M)")); break;
    case Result::finished:
      if (controller.stage) Serial.println(F("# fim identificacao aprovada"));
      else Serial.println(F("# fim prazo da sessao de regulacao"));
      break;
    case Result::stopped: Serial.println(F("# parado pelo operador")); break;
    case Result::unstable: Serial.println(F("# falha patamar instavel no tempo disponivel")); break;
    case Result::validation: Serial.println(F("# falha previsao independente do modelo")); break;
    case Result::expired: Serial.println(F("# falha tempo maximo de identificacao")); break;
    case Result::baseChanged: Serial.println(F("# falha base diferente do modelo; repita D")); break;
    case Result::parameters: Serial.println(F("# configure limites e pontos em config.h")); break;
    case Result::timing: Serial.println(F("# falha prazo de amostragem")); break;
    case Result::overspeed: Serial.println(F("# falha limite RPM")); break;
    case Result::reverse:
      Serial.print(F("# falha sentido/ruido: pulsos no ultimo intervalo, direto="));
      Serial.print(forward);
      Serial.print(F(", reverso="));
      Serial.println(reverse);
      break;
    case Result::sensor: Serial.println(F("# falha sem pulsos com comando")); break;
    case Result::range: Serial.println(F("# falha base invalida")); break;
    case Result::rise: Serial.println(F("# falha subida sem modelo aceitavel")); break;
    case Result::back: Serial.println(F("# falha modelo reprovado no retorno")); break;
    case Result::target: Serial.println(F("# falha alvo fora da faixa medida")); break;
  }
}

const __FlashStringHelper *originName() {
  switch (origin) {
    case Origin::test: return F("D");
    case Origin::eeprom: return F("EEPROM");
    case Origin::file: return F("arquivo");
    default: return F("nenhuma");
  }
}

void printConfig() {
  Serial.print(F("# cfg fw=")); Serial.print(FIRMWARE_VERSION);
  Serial.print(F(" base=")); Serial.print(cfg::basePct, 2);
  Serial.print(F(" step=")); Serial.print(cfg::stepPct, 2);
  Serial.print(F(" max=")); Serial.print(cfg::maxPct, 2);
  Serial.print(F(" maxrpm=")); Serial.print(cfg::maxRpm, 1);
  Serial.print(F(" alvo=")); Serial.print(cfg::targetRpm, 1);
  Serial.print(F(" passo=")); Serial.print(cfg::setpointStepRpm, 2);
  Serial.print(F(" sessao_s=")); Serial.print(cfg::sessionUs / 1000000UL);
  Serial.print(F(" ppr=")); Serial.print(cfg::pulsesPerRev);
  Serial.print(F(" amostra_ms=")); Serial.print(cfg::sampleUs / 1000UL);
  Serial.print(F(" etapas=")); Serial.print(cfg::diagnosticStages);
  Serial.print(F(" tau_f=")); Serial.print(cfg::filterTauS, 2);
  Serial.print(F(" modo_op=")); Serial.println(cfg::operationMode);
}

// Linha unica, chave=valor, lida pelo painel para montar o arquivo JSON.
void printModel() {
  if (!controller.certified) { Serial.println(F("# modelo nenhum")); return; }
  const auto &m = controller.model;
  Serial.print(F("# modelo origem=")); Serial.print(originName());
  Serial.print(F(" low=")); Serial.print(m.low, 2);
  Serial.print(F(" high=")); Serial.print(m.high, 2);
  Serial.print(F(" K=")); Serial.print(m.gain, 5);
  Serial.print(F(" tau=")); Serial.print(m.tau, 4);
  Serial.print(F(" L=")); Serial.print(m.lag, 4);
  Serial.print(F(" kp=")); Serial.print(m.kp, 7);
  Serial.print(F(" ki=")); Serial.print(m.ki, 7);
  Serial.print(F(" es=")); Serial.print(m.riseError, 4);
  Serial.print(F(" er=")); Serial.println(m.returnError, 4);
  const float Ts = cfg::sampleUs * 1e-6f;
  float a1, b1;
  uint16_t nk;
  m.toDiscreteZ(Ts, a1, b1, nk);
  Serial.print(F("# modelo_z Ts=")); Serial.print(Ts, 4);
  Serial.print(F(" a1=")); Serial.print(a1, 6);
  Serial.print(F(" b1=")); Serial.print(b1, 6);
  Serial.print(F(" nk=")); Serial.print(nk);
  Serial.print(F(" q0=")); Serial.print(m.kp + m.ki * Ts, 7);
  Serial.print(F(" q1=")); Serial.println(-m.kp, 7);
}

void printState() {
  Serial.print(F("# estado modo=")); Serial.print(unsigned(controller.mode));
  Serial.print(F(" modelo=")); Serial.print(controller.certified ? 1 : 0);
  Serial.print(F(" alvo=")); Serial.println(controller.target, 1);
}

// Formato legado, mantido para os registros antigos continuarem legiveis.
void legacyModelReport() {
  const auto &m = controller.model;
  Serial.print(F("# K,tau,L,Kp,Ki,erro_subida,erro_retorno="));
  Serial.print(m.gain, 5); Serial.print(','); Serial.print(m.tau, 4); Serial.print(',');
  Serial.print(m.lag, 4); Serial.print(','); Serial.print(m.kp, 6); Serial.print(',');
  Serial.print(m.ki, 6); Serial.print(','); Serial.print(m.riseError, 3); Serial.print(',');
  Serial.println(m.returnError, 3);
  Serial.print(F("# faixa_rpm=")); Serial.print(m.low, 1); Serial.print(','); Serial.println(m.high, 1);
}

// ---------------------------------------------------------------------------
// EEPROM. Formato 2: magic, registro com a configuracao do ensaio e CRC-16.
// Abrir a porta serial derruba o DTR e reinicia o Uno; o modelo volta sozinho.
// Um modelo gravado com outro basePct/stepPct/PPR nao e carregado.
// ---------------------------------------------------------------------------
constexpr int EE_BASE = 0;
constexpr uint16_t EE_MAGIC_V1 = 0xB0CA, EE_MAGIC_V2 = 0xB0CB;
struct Stored {
  uint8_t origin, reserved;
  float low, high, gain, tau, lag, kp, ki, rise, back, base, step, ppr;
};

uint16_t crc(const Stored &s) {
  const uint8_t *p = reinterpret_cast<const uint8_t *>(&s);
  uint16_t c = 0xFFFF;
  for (uint8_t i = 0; i < sizeof(Stored); ++i) c = _crc_ccitt_update(c, p[i]);
  return c;
}

void saveModelEEPROM(const bench::Model &m, Origin o) {
  Stored s{static_cast<uint8_t>(o), 0, m.low, m.high, m.gain, m.tau, m.lag, m.kp, m.ki,
           m.riseError, m.returnError, cfg::basePct, cfg::stepPct, float(cfg::pulsesPerRev)};
  EEPROM.put(EE_BASE, EE_MAGIC_V2);
  EEPROM.put(EE_BASE + 2, s);
  EEPROM.put(EE_BASE + 2 + int(sizeof(Stored)), crc(s));
}

enum class Loaded : uint8_t { none, ok, migrated, otherConfig, corrupt };

Loaded loadModelEEPROM(bench::Model &m, Origin &o) {
  uint16_t magic;
  EEPROM.get(EE_BASE, magic);
  if (magic == EE_MAGIC_V2) {
    Stored s;
    uint16_t saved;
    EEPROM.get(EE_BASE + 2, s);
    EEPROM.get(EE_BASE + 2 + int(sizeof(Stored)), saved);
    if (saved != crc(s)) return Loaded::corrupt;
    if (fabsf(s.base - cfg::basePct) > 1e-3f || fabsf(s.step - cfg::stepPct) > 1e-3f ||
        s.ppr != float(cfg::pulsesPerRev))
      return Loaded::otherConfig;
    bench::Model n{};
    n.low = s.low; n.high = s.high; n.gain = s.gain; n.tau = s.tau; n.lag = s.lag;
    n.kp = s.kp; n.ki = s.ki; n.riseError = s.rise; n.returnError = s.back;
    if (!n.plausible(cfg::stepPct, cfg::maxRpm)) return Loaded::corrupt;
    m = n;
    o = static_cast<Origin>(s.origin);
    return Loaded::ok;
  }
  if (magic == EE_MAGIC_V1) {
    // Formato 1 (firmware anterior): 9 floats e soma simples dos bytes.
    float v[9];
    uint16_t saved = 0, sum = 0;
    for (uint8_t i = 0; i < 9; ++i) {
      EEPROM.get(EE_BASE + 2 + 4 * i, v[i]);
      const uint8_t *p = reinterpret_cast<const uint8_t *>(&v[i]);
      for (uint8_t b = 0; b < 4; ++b) sum += p[b];
    }
    EEPROM.get(EE_BASE + 38, saved);
    if (sum != saved) return Loaded::corrupt;
    bench::Model n{};
    n.low = v[0]; n.high = v[1]; n.gain = v[2]; n.tau = v[3]; n.lag = v[4];
    n.kp = v[5]; n.ki = v[6]; n.riseError = v[7]; n.returnError = v[8];
    // O formato 1 nao guardava base/step: so aceita se K x step explica a faixa.
    if (!n.plausible(cfg::stepPct, cfg::maxRpm)) return Loaded::otherConfig;
    m = n;
    o = Origin::eeprom;
    saveModelEEPROM(m, o);
    return Loaded::migrated;
  }
  return Loaded::none;
}

// Restaura o modelo da EEPROM. Mensagens curtas: so e chamada em repouso.
bool restoreModel(bool verbose) {
  bench::Model m{};
  Origin o = Origin::none;
  const Loaded r = loadModelEEPROM(m, o);
  if (r == Loaded::ok || r == Loaded::migrated) {
    controller.model = m;
    controller.certified = true;
    origin = o == Origin::none ? Origin::eeprom : o;
    if (r == Loaded::migrated) Serial.println(F("# modelo antigo da EEPROM convertido para o formato 2"));
    else if (verbose) Serial.println(F("# modelo restaurado da EEPROM; D desnecessario"));
    return true;
  }
  if (r == Loaded::otherConfig)
    Serial.println(F("# modelo da EEPROM e de outra base/step/PPR; rode D ou carregue um JSON compativel"));
  else if (r == Loaded::corrupt)
    Serial.println(F("# modelo da EEPROM invalido; rode D"));
  return false;
}

// ---------------------------------------------------------------------------
// Comandos
// ---------------------------------------------------------------------------

void reportStage() {
  Serial.print(F("# D etapa=")); Serial.print(unsigned(controller.stage));
  Serial.print('/'); Serial.print(unsigned(cfg::diagnosticStages));
  Serial.print(F(" janela_s="));
  Serial.println(uint32_t(controller.windowSamples()) * cfg::sampleUs * bench::bins / 1000000UL);
}

// Chamado depois de qualquer comando que possa tirar o controlador do repouso.
void afterCommand(Result r, bool wasIdle, bool identification, uint32_t now) {
  if (r != Result::ok) { report(r); return; }
  writeDuty(controller.duty);
  if (!wasIdle || controller.mode == Mode::idle) return;
  snapshot(oldForward, oldReverse);
  position = 0; dropped = 0; stageReverse = 0;
  lastSample = started = now; deadline = now + cfg::sampleUs;
  Serial.println(F("t_ms,fase,contagem,delta,rpm,pwm_pct,ref_rpm,perdidas"));
  if (identification) {
    origin = Origin::none;
    reportStage();
  }
}

void keyCommand(char c) {
  const bool wasIdle = controller.mode == Mode::idle;
  const uint32_t now = micros();
  afterCommand(controller.command(c, now), wasIdle, c == 'D', now);
}

void targetCommand(const char *text) {
  char *end = nullptr;
  const float rpm = static_cast<float>(strtod(text, &end));
  if (end == text || !isfinite(rpm)) { Serial.println(F("# uso: T<rpm>, por exemplo T250")); return; }
  const bool wasIdle = controller.mode == Mode::idle;
  const uint32_t now = micros();
  const Result r = controller.setTarget(rpm, now);
  afterCommand(r, wasIdle, false, now);
  if (r == Result::ok && fabsf(controller.target - rpm) > 0.05f && room(48)) {
    Serial.print(F("# alvo limitado a ")); Serial.print(controller.target, 1);
    Serial.println(F(" (faixa medida)"));
  }
}

void stopCommand() {
  if (controller.mode == Mode::idle) {
    writeDuty(0);
    printState();
    return;
  }
  if (controller.mode == Mode::stopping) {
    controller.abort();
    writeDuty(0);
    Serial.println(F("# parado pelo operador (corte imediato)"));
    printState();
    return;
  }
  const bool duringD = controller.identifying();
  const Result r = controller.softStop();
  writeDuty(controller.duty);
  if (duringD) {
    Serial.println(F("# D cancelado; nenhum modelo novo"));
    if (restoreModel(false)) { Serial.println(F("# modelo anterior restaurado da EEPROM")); printModel(); }
  }
  if (controller.mode == Mode::stopping) {
    if (room(24)) Serial.println(F("# desacelerando..."));
    if (room(38)) printState();
    const uint32_t t = micros();
    lastSample = t;
    deadline = t + cfg::sampleUs;
  } else {
    report(r);
    printState();
  }
}

void statusCommand() {
  if (controller.mode != Mode::idle) {
    if (room(40)) printState();
    return;
  }
  printConfig();
  printModel();
  printState();
}

// M low,high,K,tau,L,kp,ki[,erro_subida,erro_retorno[,base,step]]
void modelCommand(const char *text) {
  if (controller.mode != Mode::idle) {
    if (room(48)) Serial.println(F("# M recusado: envie S e repita em repouso"));
    return;
  }
  float v[11];
  uint8_t n = 0;
  const char *p = text;
  while (n < 11) {
    while (*p == ' ' || *p == ',' || *p == ';' || *p == '=') ++p;
    if (!*p) break;
    char *end = nullptr;
    v[n] = static_cast<float>(strtod(p, &end));
    if (end == p) { Serial.println(F("# modelo invalido: numero ilegivel")); return; }
    ++n;
    p = end;
  }
  if (n < 7) { Serial.println(F("# modelo invalido: faltam campos (7 obrigatorios)")); return; }
  if (n >= 11 && (fabsf(v[9] - cfg::basePct) > 1e-3f || fabsf(v[10] - cfg::stepPct) > 1e-3f)) {
    Serial.println(F("# modelo recusado: identificado com outra base/step de PWM"));
    return;
  }
  bench::Model m{};
  m.low = v[0]; m.high = v[1]; m.gain = v[2]; m.tau = v[3]; m.lag = v[4]; m.kp = v[5]; m.ki = v[6];
  m.riseError = n >= 8 && isfinite(v[7]) ? v[7] : 0;
  m.returnError = n >= 9 && isfinite(v[8]) ? v[8] : 0;
  if (!m.plausible(cfg::stepPct, cfg::maxRpm)) {
    Serial.println(F("# modelo recusado: valores incoerentes com esta configuracao"));
    return;
  }
  controller.model = m;
  controller.certified = true;
  origin = Origin::file;
  saveModelEEPROM(m, origin);
  Serial.println(F("# modelo carregado do arquivo e gravado na EEPROM"));
  printModel();
  printState();
}

void dispatch(char *s) {
  while (*s == ' ' || *s == '\t') ++s;
  uint8_t n = strlen(s);
  while (n && (s[n - 1] == ' ' || s[n - 1] == '\t')) s[--n] = 0;
  if (!n) return;
  // D movimenta o eixo por minutos: so a letra maiuscula, de proposito.
  const char key = s[0] == 'd' ? 'd' : static_cast<char>(toupper(s[0]));
  const char *rest = s + 1;
  if (n == 1 && (key == 'D' || key == '+' || key == '-' || key == 'R')) { keyCommand(key); return; }
  if (key == 'S' && n == 1) { stopCommand(); return; }
  if (key == '?' && n == 1) { statusCommand(); return; }
  if (key == 'T') { targetCommand(rest); return; }
  if (key == 'M') { modelCommand(rest); return; }
  if (room(40)) Serial.println(F("# comando desconhecido (D T + - R S ? M)"));
}

void commands() {
  // Um byte por passagem para que o monitor nunca monopolize o controle.
  if (!Serial.available()) return;
  const char c = Serial.read();
  if (c == '\r' || c == '\n') {
    if (lineLen && !lineOverflow) { lineBuf[lineLen] = 0; dispatch(lineBuf); }
    else if (lineOverflow && room(40)) Serial.println(F("# linha longa demais, ignorada"));
    lineLen = 0; lineOverflow = false;
    return;
  }
  if (lineLen < sizeof(lineBuf) - 1) lineBuf[lineLen++] = c;
  else lineOverflow = true;
}

void telemetry(Mode phase, uint32_t now, int32_t delta, float rpm) {
  // Cabe uma linha completa no buffer TX do core AVR. Na falta de espaco, conta a perda.
  if (Serial.availableForWrite() < 60) { ++dropped; return; }
  Serial.print((now - started) / 1000); Serial.print(',');
  Serial.print(static_cast<unsigned>(phase)); Serial.print(',');
  Serial.print(position); Serial.print(','); Serial.print(delta); Serial.print(',');
  Serial.print(rpm, 1); Serial.print(','); Serial.print(controller.duty, 2); Serial.print(',');
  Serial.print(controller.target, 1); Serial.print(','); Serial.println(dropped);
}
}  // namespace

void setup() {
  pinMode(9, OUTPUT);
  digitalWrite(9, LOW);
  TCCR1B = 0; TCCR1A = _BV(WGM11); TCNT1 = 0; ICR1 = 7999; OCR1A = 0;
  TCCR1B = _BV(WGM13) | _BV(WGM12) | _BV(CS10);
  writeDuty(0);
  pinMode(2, INPUT); pinMode(3, INPUT);
  attachInterrupt(digitalPinToInterrupt(2), edge, RISING);
  Serial.begin(115200);
  Serial.println(F("# bancada motor-gerador | D identificar | T<rpm> ir para RPM | + - passo | R inicial | S parar | ? estado"));
  Serial.println(F("# painel: rode painel.bat (Windows) ou painel.sh e abra http://127.0.0.1:8000/"));
  printConfig();
  restoreModel(true);
  printModel();
  printState();
}

void loop() {
  commands();
  if (controller.mode == Mode::idle) return;
  uint32_t now = micros();
  if (static_cast<int32_t>(now - deadline) < 0) return;
  uint32_t elapsed = now - lastSample;
  lastSample = now;
  deadline += cfg::sampleUs;
  if (static_cast<int32_t>(now - deadline) >= 0) deadline = now + cfg::sampleUs;
  uint16_t a, b;
  snapshot(a, b);
  uint16_t forward = a - oldForward, reverse = b - oldReverse;
  oldForward = a; oldReverse = b;
  if (cfg::ignoreReverse) {
    stageReverse += reverse;
    reverse = 0;  // engrenagem danificada: ignora o recuo do eixo
  }
  int32_t delta = static_cast<int32_t>(forward) - reverse;
  position += delta;
  float rpm = (60000000.0f / cfg::pulsesPerRev) * delta / elapsed;
  const uint8_t previousStage = controller.stage, previousWindow = controller.windowSamples();
  Result r = controller.sample(now, elapsed, forward, reverse, rpm);
  writeDuty(controller.duty);
  telemetry(controller.mode, now, delta, rpm);
  if (r == Result::ok) {
    if (controller.stage && (previousStage != controller.stage || previousWindow != controller.windowSamples())) {
      if (previousStage != controller.stage) stageReverse = 0;
      reportStage();
    }
    return;
  }

  // Daqui em diante a sessao terminou: o controlador esta em repouso e PWM = 0.
  if (controller.stage) {
    Serial.print(F("# D ultima_etapa=")); Serial.print(unsigned(controller.stage));
    if (controller.certified || r == Result::validation) {
      Serial.print(F(" pior_RMS_validacao=")); Serial.print(controller.worstValidation, 3);
      Serial.print(F(" pior_RMS_transitorio=")); Serial.print(controller.worstTransient, 3);
    }
    Serial.println();
    if (r == Result::unstable || r == Result::rise || r == Result::validation) {
      Serial.print(F("# D diag base=")); Serial.print(controller.baseMean(), 1);
      Serial.print(F(" media=")); Serial.print(controller.lastTail.mean, 1);
      Serial.print(F(" ruido=")); Serial.print(controller.lastTail.noise, 1);
      Serial.print(F(" deriva=")); Serial.print(controller.lastTail.drift, 1);
      Serial.print(F(" banda=")); Serial.print(controller.lastBand, 1);
      Serial.print(F(" rev_ign=")); Serial.print(stageReverse);
      if (r == Result::rise) {
        Serial.print(F(" motivo=")); Serial.print(unsigned(controller.model.fitFail));
      }
      Serial.println();
    }
  } else if (r == Result::baseChanged) {
    Serial.print(F("# base diag media=")); Serial.print(controller.lastTail.mean, 1);
    Serial.print(F(" esperada=")); Serial.print(controller.model.low, 1);
    Serial.print(F(" ruido=")); Serial.print(controller.lastTail.noise, 1);
    Serial.print(F(" deriva=")); Serial.print(controller.lastTail.drift, 1);
    Serial.print(F(" rev_ign=")); Serial.println(stageReverse);
  }
  const bool approved = controller.stage == cfg::diagnosticStages && controller.certified && r == Result::finished;
  if (approved) {
    if (cfg::ignoreReverse) {
      Serial.print(F("# D rev_ign=")); Serial.println(stageReverse);
    }
    origin = Origin::test;
    saveModelEEPROM(controller.model, origin);
    legacyModelReport();
    printModel();
  }
  report(r, forward, reverse);
  if (controller.stage && !approved && !hazard(r) && restoreModel(false)) {
    Serial.println(F("# D reprovado; modelo anterior restaurado da EEPROM"));
    printModel();
  } else if (!controller.certified) {
    Serial.println(F("# sem modelo valido: rode D, carregue um JSON ou reinicie a placa"));
  }
  printState();
}
