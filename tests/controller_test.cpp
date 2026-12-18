// Testes deterministas no PC. Os valores deste arquivo sao exclusivos da simulacao.
// Os testes usam assert: nunca compile este arquivo com NDEBUG (alguns compiladores
// definem NDEBUG em -O2 e os testes virariam nada).
#undef NDEBUG
#include "controller.h"
#include <cassert>
#include <cmath>
#include <cstdio>
#include <deque>

using namespace bench;
const Limits demo{20, 10, 40, 400, 0};
struct Sim {
  Controller ctrl;
  uint32_t now = 0;
  float speed = 0, rest = 0, load = 0, tau = 0.7f;
  std::deque<float> history = std::deque<float>(6, 0);
  explicit Sim(Limits limits = demo) : ctrl(limits) {}
  Result tick() {
    history.push_back(ctrl.duty);
    float target = fmaxf(0, 10 * history.front() - load);
    history.pop_front();
    float previous = speed;
    speed += (target - speed) * (1.0f - std::exp(-0.02f / tau));
    rest += (previous + speed) * 0.5f / 3.0f;
    uint16_t edges = static_cast<uint16_t>(rest);
    rest -= edges;
    now += cfg::sampleUs;
    return ctrl.sample(now, cfg::sampleUs, edges, 0, edges * 3.0f);
  }
  void seconds(unsigned seconds) {
    for (unsigned i = 0; i < seconds * 50; ++i) assert(tick() == Result::ok);
  }
};

void originalSuite();
static void directTargetAndStopSuite();
void damagedGearSuite();

int main() {
#if MODO_OPERACAO == 1
  // Suite original, escrita para os criterios padrao de bancada (janelas de 20 s).
  originalSuite();
#else
  damagedGearSuite();
#endif
  directTargetAndStopSuite();
  std::printf("OK (MODO_OPERACAO=%d): referencia direta, parada, coerencia de modelo%s\n",
              MODO_OPERACAO, MODO_OPERACAO == 1 ? ", identificacao, carga, reset, limites e falhas"
                                                : ", engrenagem danificada (ruido + quedas a 0 RPM)");
}

void originalSuite() {
  Controller fresh(demo);
  assert(fresh.command('+', 0) == Result::needModel && fresh.duty == 0);
  assert(fresh.command('-', 0) == Result::needModel && fresh.duty == 0);
  for (char removed : {'L','A','M','X'})
    assert(fresh.command(removed, 0) == Result::invalid && fresh.duty == 0);

  Sim failing;
  failing.ctrl.command('D', 0); failing.seconds(40); failing.load = 50;
  Result last = Result::ok;
  while (last == Result::ok) last = failing.tick();
  assert(last == Result::validation && failing.ctrl.duty == 0 && !failing.ctrl.certified);

  Sim fixed;
  fixed.ctrl.command('D', 0);
  for (uint32_t i = 1; i <= 2000; ++i) last = fixed.ctrl.sample(i * cfg::sampleUs, cfg::sampleUs, 50, 0, 150);
  assert(last == Result::rise && fixed.ctrl.duty == 0);

  Sim only({20,10,40,400,240});
  only.ctrl.command('D', 0);
  const float expected[] = {20,30,20,25,20,30,20};
  for (uint8_t stage = 1; stage <= 7; ++stage) {
    assert(only.ctrl.stage == stage && only.ctrl.duty == expected[stage - 1]);
    do { last = only.tick(); } while (last == Result::ok && only.ctrl.stage == stage);
  }
  assert(last == Result::finished && only.ctrl.certified && only.ctrl.duty == 0);
  assert(only.now == 140000000UL && only.ctrl.worstValidation < 0.04f);
  const Model learned = only.ctrl.model;
  assert(only.ctrl.command('-', only.now) == Result::ok && only.ctrl.duty == 0);
  only.ctrl.command('+', only.now); only.seconds(11);
  assert(only.ctrl.mode == Mode::control && only.ctrl.certified);
  const float initial = only.ctrl.target;
  assert(initial == 240);
  only.ctrl.command('+', only.now);
  assert(only.ctrl.target == initial + cfg::setpointStepRpm);
  only.seconds(10);
  assert(std::fabs(only.speed - only.ctrl.target) < 2);
  only.ctrl.command('-', only.now); only.seconds(10);
  assert(only.ctrl.target == initial && std::fabs(only.speed - initial) < 2);
  only.load = 22; only.seconds(20);
  assert(only.ctrl.mode == Mode::control && only.ctrl.target == initial);
  assert(std::fabs(only.speed - initial) < 2 && only.ctrl.duty > 25);
  assert(only.ctrl.model.kp == learned.kp && only.ctrl.model.ki == learned.ki);
  assert(only.ctrl.command('D', only.now) == Result::busy);
  for (int i=0; i<100; ++i) only.ctrl.command('+', only.now);
  assert(only.ctrl.target == learned.high);
  for (int i=0; i<100; ++i) only.ctrl.command('-', only.now);
  assert(only.ctrl.target == learned.low);
  only.seconds(3);
  const float dutyBeforeReset = only.ctrl.duty;
  only.ctrl.command('R', only.now);
  assert(only.ctrl.certified && only.ctrl.target == 240 && only.ctrl.mode == Mode::control);
  assert(only.ctrl.duty == dutyBeforeReset && dutyBeforeReset > 0);
  only.seconds(10);
  assert(std::fabs(only.speed - 240) < 2 && only.ctrl.model.kp == learned.kp);
  std::printf("R sob carga: alvo %.1f RPM, medicao simulada %.2f RPM, PWM %.2f%%\n",
              only.ctrl.target, only.speed, only.ctrl.duty);
  do { last = only.tick(); } while (last == Result::ok);
  assert(last == Result::finished && only.ctrl.certified);
  only.load = 40;
  only.ctrl.command('+', only.now);
  do { last = only.tick(); } while (last == Result::ok);
  assert(last == Result::baseChanged && !only.ctrl.certified && only.ctrl.duty == 0);

  Sim slow;
  slow.tau = 7.0f;
  slow.ctrl.command('D', 0);
  do { last = slow.tick(); } while (last == Result::ok);
  assert(last == Result::finished && slow.ctrl.certified && slow.now > 140000000UL);
  assert(std::fabs(slow.ctrl.model.tau - slow.tau) < 0.7f);
  std::printf("D lento: %.1f s, tau %.3f s, pior RMS %.3f\n", slow.now / 1e6,
              slow.ctrl.model.tau, slow.ctrl.worstValidation);

  Sim nonlinear;
  nonlinear.ctrl.command('D', 0);
  nonlinear.seconds(60); // erro apenas no patamar de meia amplitude
  nonlinear.load = 20;
  do { last = nonlinear.tick(); } while (last == Result::ok);
  assert(last == Result::validation && nonlinear.ctrl.stage == 4 && !nonlinear.ctrl.certified);

  Sim changedDynamics;
  changedDynamics.ctrl.command('D', 0); changedDynamics.seconds(100);
  changedDynamics.tau = 3.0f;  // mesma RPM final, transitorio mudou na repeticao
  do { last = changedDynamics.tick(); } while (last == Result::ok);
  assert(last == Result::validation && changedDynamics.ctrl.stage == 6);

  Controller drifting(demo);
  drifting.command('D', 0);
  for (uint32_t i = 1; i <= 4000; ++i) {
    // Rampa longa desde o inicio. Os ultimos blocos nunca estabilizam.
    uint16_t edges = 10 + i / 50;
    last = drifting.sample(i * cfg::sampleUs, cfg::sampleUs, edges, 0, edges * 3.0f);
  }
  assert(last == Result::unstable && drifting.duty == 0 && !drifting.certified);

  Sim underLoad;
  underLoad.load = 20;
  underLoad.ctrl.command('D', 0);
  do { last = underLoad.tick(); } while (last == Result::ok);
  assert(underLoad.ctrl.certified && std::fabs(underLoad.ctrl.model.low - 180) < 1);

  Sim cancelled;
  cancelled.ctrl.command('D', 0); cancelled.seconds(62); assert(cancelled.ctrl.command('+', cancelled.now) == Result::busy);
  const float dutyDuringD = cancelled.ctrl.duty;
  assert(cancelled.ctrl.command('R', cancelled.now) == Result::busy);
  assert(cancelled.ctrl.duty == dutyDuringD && cancelled.ctrl.stage == 4);

  Controller guards(demo);
  guards.command('D', 0);
  assert(guards.sample(20000, 20000, 200, 0, 600) == Result::overspeed && guards.duty == 0);
  guards.command('D', 0);
  assert(guards.sample(20000, 20000, 1, 1, 0) == Result::reverse && guards.duty == 0);
  guards.command('D', 0);
  assert(guards.sample(30000, 30000, 4, 0, 8) == Result::timing && guards.duty == 0);
  guards.command('D', 0);
  for (uint32_t i = 1; i <= 50; ++i) last = guards.sample(i * cfg::sampleUs,cfg::sampleUs,0,0,0);
  assert(last == Result::sensor && guards.duty == 0);

  Controller disabled({0,0,0,0,0});
  assert(disabled.command('D', 0) == Result::parameters);
  Sim wrap;
  wrap.now = UINT32_MAX - 1000000UL;
  wrap.ctrl.command('D', wrap.now);
  do { last = wrap.tick(); } while (last == Result::ok);
  assert(last == Result::finished && wrap.ctrl.certified);
  wrap.ctrl.command('+', wrap.now);
  do { last = wrap.tick(); } while (last == Result::ok);
  assert(last == Result::finished && wrap.ctrl.certified && wrap.ctrl.duty == 0);
  Sim badTarget({20,10,40,400,350});
  badTarget.ctrl.command('D', 0);
  do { last = badTarget.tick(); } while (last == Result::ok);
  assert(badTarget.ctrl.command('+', badTarget.now) == Result::target && badTarget.ctrl.duty == 0);
}

// Comandos T (referencia direta) e S (parada) e validacao de modelos externos.
// Independe do modo: os tempos saem de config.h.
static void directTargetAndStopSuite() {
  Result last = Result::ok;
  Sim direct;
  assert(direct.ctrl.setTarget(250, 0) == Result::needModel && direct.ctrl.duty == 0);
  direct.ctrl.command('D', 0);
  do { last = direct.tick(); } while (last == Result::ok);
  assert(last == Result::finished && direct.ctrl.certified && direct.ctrl.duty == 0);
  const Model dm = direct.ctrl.model;
  std::printf("D simulado: K %.2f RPM/%%, tau %.3f s, L %.3f s, faixa %.1f-%.1f RPM\n",
              dm.gain, dm.tau, dm.lag, dm.low, dm.high);

  // Em repouso, T abre a sessao ja na referencia pedida (com conferencia de base).
  const float wanted = (dm.low + dm.high) / 2 + 3;
  assert(direct.ctrl.setTarget(wanted, direct.now) == Result::ok);
  assert(direct.ctrl.mode == Mode::base && direct.ctrl.target == wanted && direct.ctrl.duty > 0);
  direct.seconds(11);
  assert(direct.ctrl.mode == Mode::control);
  direct.seconds(10);
  assert(std::fabs(direct.speed - wanted) < 2);

  // Na regulacao, T muda a referencia sem perder ganhos nem integral.
  const float other = dm.low + 0.25f * (dm.high - dm.low);
  assert(direct.ctrl.setTarget(other, direct.now) == Result::ok && direct.ctrl.target == other);
  direct.seconds(10);
  assert(std::fabs(direct.speed - other) < 2 && direct.ctrl.model.kp == dm.kp);

  // Acima do limite: corta em maxTargetRpm() (igual a dm.high no Modo 1; estendido ate maxDuty no Modo 2).
  assert(direct.ctrl.setTarget(1e6f, direct.now) == Result::ok &&
         std::fabs(direct.ctrl.target - direct.ctrl.maxTargetRpm()) < 1e-4f);
  if (MODO_OPERACAO == 1) assert(direct.ctrl.target == dm.high);
  else assert(direct.ctrl.target > dm.high && direct.ctrl.target < demo.maxSpeed);
  assert(direct.ctrl.setTarget(-5, direct.now) == Result::ok && direct.ctrl.target == dm.low);
  assert(direct.ctrl.setTarget(NAN, direct.now) == Result::invalid && direct.ctrl.target == dm.low);

  // S na regulacao: zera na hora e mantem o modelo.
  assert(direct.ctrl.abort() == Result::stopped);
  assert(direct.ctrl.duty == 0 && direct.ctrl.mode == Mode::idle && direct.ctrl.certified);
  assert(direct.ctrl.abort() == Result::ok && direct.ctrl.duty == 0);
  direct.seconds(2);  // em repouso nada acontece

  // S durante D: zera, cancela o ensaio e nao certifica nada.
  direct.ctrl.command('D', direct.now);
  direct.seconds(25);
  assert(direct.ctrl.identifying() && direct.ctrl.setTarget(200, direct.now) == Result::busy);
  assert(direct.ctrl.abort() == Result::stopped && direct.ctrl.duty == 0);
  assert(!direct.ctrl.certified && !direct.ctrl.identifying());
  assert(direct.ctrl.setTarget(200, direct.now) == Result::needModel && direct.ctrl.duty == 0);

  // Modelo vindo de arquivo/EEPROM: coerencia com a configuracao.
  assert(dm.plausible(demo.step, demo.maxSpeed));
  Model bad = dm; bad.gain *= 2; assert(!bad.plausible(demo.step, demo.maxSpeed));
  bad = dm; bad.kp = 10 / dm.gain; assert(!bad.plausible(demo.step, demo.maxSpeed));
  bad = dm; bad.lag = -1; assert(!bad.plausible(demo.step, demo.maxSpeed));
  bad = dm; bad.ki = dm.kp * 1000; assert(!bad.plausible(demo.step, demo.maxSpeed));
  bad = dm; bad.tau = NAN; assert(!bad.plausible(demo.step, demo.maxSpeed));
  assert(!dm.plausible(demo.step, dm.high));      // acima do limite de RPM
  assert(!dm.plausible(2 * demo.step, demo.maxSpeed));  // outra amplitude de degrau

  // Modelo carregado (como o comando M faz) regula igual ao identificado.
  Sim loaded;
  loaded.ctrl.model = dm;
  loaded.ctrl.certified = true;
  assert(loaded.ctrl.setTarget(wanted, 0) == Result::ok);
  loaded.seconds(25);
  assert(loaded.ctrl.mode == Mode::control && std::fabs(loaded.speed - wanted) < 2);

  // Modelo de outra planta: a conferencia de base recusa antes de fechar o PI.
  Sim mismatch;
  mismatch.load = 60;
  mismatch.ctrl.model = dm;
  mismatch.ctrl.certified = true;
  mismatch.ctrl.setTarget(wanted, 0);
  do { last = mismatch.tick(); } while (last == Result::ok);
  assert(last == Result::baseChanged && mismatch.ctrl.duty == 0 && !mismatch.ctrl.certified);
}

// Regressao do modo 2 (engrenagem danificada): sinal com ruido pesado e quedas
// periodicas a 0 RPM a cada volta + pico de rebote. Deve fechar D em 3 etapas (~60 s),
// gerar modelo plausivel, entrar em controle PI em ~6 s e ainda rejeitar falhas reais.
void damagedGearSuite() {
  assert(cfg::diagnosticStages == 3);
  assert(cfg::baseSamplesPerBin == 3);
  uint32_t rng = 0x12345678UL;
  auto nextF = [&rng]() {
    rng = rng * 1664525UL + 1013904223UL;
    return float((rng >> 8) & 0xFFFFUL) / 65536.0f;
  };
  for (int trial = 0; trial < 10; ++trial) {
    const Limits realLim{5, 10, 15, 600, 0};
    Controller c(realLim);
    std::deque<float> hist(6, 0);
    float speed = 0, rest = 0, phase = 0.1f * trial;
    int dropLeft = 0, reboundLeft = 0;
    uint32_t now = 0;
    auto tick = [&]() {
      hist.push_back(c.duty);
      float target = 7.0f * hist.front();
      hist.pop_front();
      float prev = speed;
      speed += (target - speed) * (1.0f - std::exp(-0.02f / 0.8f));
      phase += (speed / 60.0f) * 0.02f;
      if (phase >= 1.0f) { phase -= 1.0f; dropLeft = 1 + int(nextF() * 4.0f); }
      float noise = (nextF() + nextF() - 1.0f) * 24.0f;
      float meas;
      if (dropLeft > 0) { --dropLeft; meas = 0; if (dropLeft == 0) reboundLeft = 1; }
      else if (reboundLeft > 0) { --reboundLeft; meas = fmaxf(0.0f, speed + 30.0f + noise); }
      else meas = fmaxf(0.0f, (prev + speed) * 0.5f + noise);
      rest += meas / 3.0f;
      uint16_t edges = static_cast<uint16_t>(fmaxf(0.0f, rest));
      rest -= edges;
      now += cfg::sampleUs;
      return c.sample(now, cfg::sampleUs, edges, 0, edges * 3.0f);
    };
    assert(c.command('D', 0) == Result::ok);
    Result r = Result::ok;
    while (r == Result::ok) r = tick();
    assert(r == Result::finished && c.certified && c.duty == 0);
    assert(c.stage == 3 && now == 60000000UL);
    assert(c.model.plausible(realLim.step, realLim.maxSpeed));
    // Entra em regulacao PI em ~6 s sem falso baseChanged
    const float ref = 0.5f * (c.model.low + c.model.high);
    const uint32_t baseStart = now;
    assert(c.setTarget(ref, now) == Result::ok);
    int guard = 0;
    while (r == Result::finished || (r == Result::ok && c.mode != Mode::control && guard++ < 1500))
      r = tick();
    assert(r == Result::ok && c.mode == Mode::control);
    assert(now - baseStart == 6000000UL);
    // Mantem controle PI com PWM sempre dentro de [base, base+step]
    for (int k = 0; k < 250; ++k) {
      assert(tick() == Result::ok);
      assert(c.duty >= realLim.base && c.duty <= realLim.base + realLim.step);
    }
  }

  // Fallback pelo metodo da area quando cruzamentos falham (mediana nao atinge 63%)
  // ou ficam fora da faixa (rampa muito lenta).
  {
    Trace noisy{};
    for (uint8_t i = 0; i < bins; ++i) noisy.rpm[i] = (i >= 80 && i % 3 == 0) ? 100 : 40;
    Model fm{};
    float tr = 0;
    assert(fm.fit(noisy, {36.0f, 14.0f, 5.0f}, {60.0f, 15.0f, 8.0f}, 10.0f, 0.2f, 0.02f, tr));
    assert(fm.fitFail == 0 && fm.plausible(10.0f, 600.0f));
    assert(fm.tau >= 0.30f && fm.lag >= 0.0f);
  }
  {
    Trace slow{};
    for (uint8_t i = 0; i < bins; ++i) slow.rpm[i] = static_cast<uint16_t>(36 + (24 * i) / 99);
    Model sm{};
    float tr = 0;
    assert(sm.fit(slow, {36.0f, 2.0f, 1.0f}, {60.0f, 2.0f, 1.0f}, 10.0f, 0.2f, 0.02f, tr));
    assert(sm.fitFail == 0 && sm.plausible(10.0f, 600.0f));
    assert(sm.tau >= 0.30f && sm.lag >= 0.0f);
  }

  // Controle PI sob quedas periodicas severas de 120 ms (6 amostras) a 0 RPM a cada 320 ms
  // (16 amostras), reproduzindo a bancada real: sem bang-bang 5%<->15%, acompanhando a referencia
  // na media e com discretizacao ZOH valida.
  {
    const Limits realLim{5, 10, 15, 600, 0};
    Controller c(realLim);
    std::deque<float> hist(5, 0);
    float speed = 0, rest = 0;
    uint32_t now = 0, stepCount = 0;
    auto tickDrop = [&]() {
      hist.push_back(c.duty);
      const float engagedTarget = hist.front() > 0 ? (43.0f + 3.0f * hist.front()) : 0.0f;
      hist.pop_front();
      const float prev = speed;
      speed += (engagedTarget - speed) * (1.0f - std::exp(-0.02f / 0.08f));
      const bool dropout = (stepCount % 16) < 6;  // 120 ms a 0 RPM a cada 320 ms
      ++stepCount;
      const float meas = dropout ? 0.0f : (prev + speed) * 0.5f;
      rest += meas / 3.0f;
      const uint16_t edges = static_cast<uint16_t>(fmaxf(0.0f, rest));
      rest -= edges;
      now += cfg::sampleUs;
      return c.sample(now, cfg::sampleUs, edges, 0, edges * 3.0f);
    };
    assert(c.command('D', 0) == Result::ok);
    Result r = Result::ok;
    while (r == Result::ok) r = tickDrop();
    assert(r == Result::finished && c.certified && c.stage == 3 && now == 60000000UL);
    assert(c.model.plausible(realLim.step, realLim.maxSpeed));

    float a1 = 0, b1 = 0;
    uint16_t nk = 0;
    c.model.toDiscreteZ(cfg::sampleUs * 1e-6f, a1, b1, nk);
    assert(std::fabs(a1) < 1.0f && nk >= 1);
    assert(std::fabs(b1 / (1.0f + a1) - c.model.gain) < 1e-3f * c.model.gain);

    const float ref = 0.5f * (c.model.low + c.model.high);
    assert(c.setTarget(ref, now) == Result::ok);
    r = Result::ok;
    int guard = 0;
    while (r == Result::ok && c.mode != Mode::control && guard++ < 1000) r = tickDrop();
    assert(r == Result::ok && c.mode == Mode::control);
    // 10 s de acomodacao
    for (int k = 0; k < 500; ++k) assert(tickDrop() == Result::ok);
    // 15 s em regime permanente (750 amostras, ~47 ciclos de queda)
    float minDuty = 100.0f, maxDuty = 0.0f, sumRpm = 0.0f;
    for (int k = 0; k < 750; ++k) {
      const float prevDuty = c.duty;
      assert(tickDrop() == Result::ok);
      assert(c.duty >= realLim.base && c.duty <= realLim.base + realLim.step);
      assert(std::fabs(c.duty - prevDuty) <= cfg::pwmSlewPctPerS * 0.02f + 1e-4f);
      minDuty = fminf(minDuty, c.duty);
      maxDuty = fmaxf(maxDuty, c.duty);
      const bool dropout = ((stepCount - 1) % 16) < 6;
      sumRpm += dropout ? 0.0f : speed;
    }
    const float ppDuty = maxDuty - minDuty;
    const float meanRpm = sumRpm / 750.0f;
    std::printf("PI anti-bang-bang (quedas 120ms/320ms): ref %.2f RPM, media %.2f RPM, filt %.2f, PWM %.2f..%.2f%% (pp %.2f%%), kp=%.4f ki=%.4f a1=%.4f b1=%.4f nk=%u\n",
                ref, meanRpm, c.filteredRpm, minDuty, maxDuty, ppDuty, c.model.kp, c.model.ki, a1, b1, unsigned(nk));
    std::fflush(stdout);
    assert(ppDuty < 2.5f);
    assert(std::fabs(meanRpm - ref) < 3.0f);
  }

  // Faixa estendida ate 90% PWM no Modo 2 + parada suave em rampa (softStop):
  // o ensaio D permanece em 5%..15%, mas apos certificar permite regular ate 90% PWM
  // e parar suavemente a 20%/s (ou cortar na hora com um 2o softStop).
  {
    const Limits extLim{cfg::basePct, cfg::stepPct, cfg::maxPct, cfg::maxRpm, 0};
    assert(extLim.maxDuty == 90.0f);
    Controller c(extLim);
    std::deque<float> hist(5, 0);
    float speed = 0, rest = 0;
    uint32_t now = 0;
    auto tickExt = [&]() {
      hist.push_back(c.duty);
      const float target = hist.front() > 0 ? (40.0f + 3.0f * hist.front()) : 0.0f;
      hist.pop_front();
      const float prev = speed;
      speed += (target - speed) * (1.0f - std::exp(-0.02f / 0.5f));
      rest += ((prev + speed) * 0.5f) / 3.0f;
      const uint16_t edges = static_cast<uint16_t>(fmaxf(0.0f, rest));
      rest -= edges;
      now += cfg::sampleUs;
      return c.sample(now, cfg::sampleUs, edges, 0, edges * 3.0f);
    };
    assert(c.command('D', 0) == Result::ok);
    Result r = Result::ok;
    while (r == Result::ok) {
      assert(c.duty <= extLim.base + extLim.step + 1e-4f);  // D nunca passa de 15%
      r = tickExt();
    }
    assert(r == Result::finished && c.certified);
    assert(c.maxControlDuty() == 90.0f && c.maxTargetRpm() > 300.0f);

    // Pede 280 RPM (~80% PWM, muito acima dos ~85 RPM medidos a 15% PWM no ensaio D)
    assert(c.setTarget(280.0f, now) == Result::ok && std::fabs(c.target - 280.0f) < 1e-3f);
    r = Result::ok;
    int guard = 0;
    while (r == Result::ok && c.mode != Mode::control && guard++ < 1000) r = tickExt();
    assert(r == Result::ok && c.mode == Mode::control);
    for (int k = 0; k < 700; ++k) {
      assert(tickExt() == Result::ok);
      assert(c.duty >= extLim.base && c.duty <= 90.0f);
    }
    assert(c.duty > 75.0f && c.duty < 85.0f && std::fabs(speed - 280.0f) < 2.5f);

    // Se pedir o teto de RPM, o PWM satura exatamente em 90% com anti-windup ativo
    assert(c.setTarget(999.0f, now) == Result::ok);
    for (int k = 0; k < 400; ++k) assert(tickExt() == Result::ok);
    assert(std::fabs(c.duty - 90.0f) < 0.05f);

    // 1o softStop(): entra em Mode::stopping e desce o PWM gradualmente ate 0% sem perder o modelo
    assert(c.softStop() == Result::ok && c.mode == Mode::stopping && c.duty > 89.0f);
    unsigned rampTicks = 0;
    float prevD = c.duty;
    while ((r = tickExt()) == Result::ok) {
      assert(c.mode == Mode::stopping && c.duty < prevD && c.duty > 0.0f);
      prevD = c.duty;
      ++rampTicks;
    }
    // 90% a 20%/s (0,4%/amostra) leva ~225 amostras (~4,5 s)
    assert(r == Result::stopped && c.mode == Mode::idle && c.duty == 0.0f && c.certified);
    assert(rampTicks >= 220 && rampTicks <= 230);

    // 2o softStop() durante a rampa corta imediatamente para 0%
    assert(c.setTarget(160.0f, now) == Result::ok);
    while (c.mode != Mode::control) assert(tickExt() == Result::ok);
    for (int k = 0; k < 200; ++k) assert(tickExt() == Result::ok);
    assert(c.duty > 30.0f);
    assert(c.softStop() == Result::ok && c.mode == Mode::stopping);
    assert(tickExt() == Result::ok && c.duty > 20.0f);
    assert(c.softStop() == Result::stopped && c.mode == Mode::idle && c.duty == 0.0f && c.certified);
  }

  // Mesmo no modo 2, um motor travado/sem resposta no degrau continua reprovado.
  Controller flat({5, 10, 15, 600, 0});
  flat.command('D', 0);
  Result rf = Result::ok;
  for (uint32_t i = 1; i <= 10000 && rf == Result::ok; ++i)
    rf = flat.sample(i * cfg::sampleUs, cfg::sampleUs, 20, 0, 60);
  assert(rf == Result::rise && flat.duty == 0 && !flat.certified && flat.model.fitFail == 1);

  // Protecoes fisicas reais continuam ativas no modo 2 (noMotionUs = 2 s).
  Controller guards({5, 10, 15, 600, 0});
  guards.command('D', 0);
  assert(guards.sample(20000, 20000, 210, 0, 630) == Result::overspeed && guards.duty == 0);
  guards.command('D', 0);
  assert(guards.sample(30000, 30000, 4, 0, 8) == Result::timing && guards.duty == 0);
  guards.command('D', 0);
  Result rs = Result::ok;
  const uint32_t noMotionTicks = cfg::noMotionUs / cfg::sampleUs;
  for (uint32_t i = 1; i < noMotionTicks; ++i)
    assert(guards.sample(i * cfg::sampleUs, cfg::sampleUs, 0, 0, 0) == Result::ok);
  rs = guards.sample(noMotionTicks * cfg::sampleUs, cfg::sampleUs, 0, 0, 0);
  assert(rs == Result::sensor && guards.duty == 0);
}
