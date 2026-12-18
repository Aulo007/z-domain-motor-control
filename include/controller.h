#pragma once
#include "config.h"
#include "model.h"

namespace bench {
enum class Mode : uint8_t { idle = 0, base = 2, up, back, control, stopping };
enum class Result : uint8_t {
  ok, finished, parameters, timing, overspeed, reverse, sensor, range, rise, back, target, unstable, validation, expired, baseChanged, needModel, busy, invalid, stopped
};
struct Limits {
  float base, step, maxDuty, maxSpeed, target;
  bool valid() const {
    return base > 0 && step >= 0.1f && base + step <= maxDuty &&
           maxDuty <= 100 && maxSpeed > 0 && maxSpeed <= 30000 && target >= 0 && target < maxSpeed;
  }
};

class Controller {
public:
  explicit Controller(Limits limits) : lim(limits) {}
  Mode mode = Mode::idle;
  Model model{};
  float duty = 0, target = 0, filteredRpm = 0;
  uint8_t stage = 0;  // etapas de D, 1..cfg::diagnosticStages
  float worstValidation = 0, worstTransient = 0;
  Trace::Tail lastTail{};
  float lastBand = 0;
  float baseMean() const { return baseline.mean; }
  uint8_t windowSamples() const { return blockSamples; }
  bool certified = false;  // D aprovado, na RAM, ate invalidacao ou reset

  // No Modo 1 o PI fica estritamente em [base, base+step]. No Modo 2 o ensaio D
  // continua em [base, base+step], mas a regulacao pode ir ate lim.maxDuty (ex.: 90%).
  float maxControlDuty() const {
    return cfg::operationMode == 2 ? fmaxf(lim.base + lim.step, lim.maxDuty) : (lim.base + lim.step);
  }
  float maxTargetRpm() const {
    if (cfg::operationMode != 2) return model.high;
    const float extraDuty = fmaxf(0.0f, maxControlDuty() - (lim.base + lim.step));
    if (extraDuty <= 0.0f || !(model.gain > 0.0f)) return model.high;
    const float extrap = model.high + 1.60f * model.gain * extraDuty;
    const float ceiling = lim.maxSpeed > 1.0f ? (lim.maxSpeed - 1.0f) : lim.maxSpeed;
    return fmaxf(model.high, fminf(ceiling, extrap));
  }

  Result command(char key, uint32_t now) {
    if (key == 'D') {
      if (mode != Mode::idle) return Result::busy;
      if (!lim.valid()) return Result::parameters;
      certified = false;
      stage = 1;
      baseline = {};
      worstValidation = worstTransient = 0;
      enterBase(now, cfg::diagnosticSamples);
      return Result::ok;
    }
    if (key != '+' && key != '-' && key != 'R') return Result::invalid;
    if ((mode != Mode::idle && stage != 0) || mode == Mode::stopping) return Result::busy;
    if (!certified) return Result::needModel;
    if (mode == Mode::idle) {
      if (key != '+') return Result::ok;
      float initial = initialRpm();
      if (initial < model.low || initial > maxTargetRpm() || initial >= lim.maxSpeed)
        return Result::target;
      target = initial;
      stage = 0;
      enterBase(now, cfg::baseSamplesPerBin);
    } else if (key == 'R') {
      target = initialRpm();
    } else {
      const float change = key == '+' ? cfg::setpointStepRpm : -cfg::setpointStepRpm;
      target = clip(target + change, model.low, maxTargetRpm());
    }
    return Result::ok;
  }

  // Referencia direta em RPM (comando T). Em repouso, com modelo valido, abre uma
  // sessao de regulacao ja nessa referencia. Limitada a [model.low, maxTargetRpm()].
  Result setTarget(float rpm, uint32_t now) {
    if (mode != Mode::idle && stage != 0) return Result::busy;
    if (!certified) return Result::needModel;
    if (!isfinite(rpm)) return Result::invalid;
    const float wanted = clip(rpm, model.low, maxTargetRpm());
    if (mode == Mode::idle) {
      if (wanted >= lim.maxSpeed) return Result::target;
      target = wanted;
      stage = 0;
      enterBase(now, cfg::baseSamplesPerBin);
    } else if (mode == Mode::stopping) {
      // Se o operador pedir nova RPM durante a desaceleracao suave, retoma sem tranco.
      target = wanted;
      pi.track(duty, target - filteredRpm, model.kp);
      mode = Mode::control;
    } else {
      target = wanted;
    }
    return Result::ok;
  }

  // Parada suave em rampa (1o comando S). Um 2o S durante a rampa chama abort() (corte imediato).
  Result softStop() {
    if (mode == Mode::idle) return Result::ok;
    if (mode == Mode::stopping || duty <= 0.0f || cfg::stopSlewPctPerS <= 0.0f) return abort();
    if (stage != 0) {
      stage = 0;
      certified = false;
    }
    mode = Mode::stopping;
    target = 0;
    stopOutcome = Result::stopped;
    return Result::ok;
  }

  // Parada imediata (corte instantaneo para 0% PWM).
  Result abort() {
    if (mode == Mode::idle) return Result::ok;
    const bool duringD = stage != 0;
    stop();
    stage = 0;
    if (duringD) certified = false;
    return Result::stopped;
  }
  bool identifying() const { return mode != Mode::idle && stage != 0; }
  uint32_t elapsedUs(uint32_t now) const { return mode == Mode::idle ? 0 : now - started; }
  const Limits &limits() const { return lim; }

  Result sample(uint32_t now, uint32_t elapsed, uint16_t forward, uint16_t reverse, float rpm) {
    if (mode == Mode::idle) return Result::ok;
    // O agendador mantem a grade de tempo absoluta. Interromper se perdeu um prazo.
    if (elapsed > cfg::sampleUs + 4000UL || elapsed < cfg::sampleUs - 4000UL) return end(Result::timing);
    if (!isfinite(rpm) || fabsf(rpm) > lim.maxSpeed) return end(Result::overspeed);

    if (mode == Mode::stopping) {
      const float dt = elapsed * 1e-6f;
      if (cfg::filterTauS > 0) {
        const float alpha = 1.0f - expf(-dt / cfg::filterTauS);
        filteredRpm += alpha * (rpm - filteredRpm);
      } else {
        filteredRpm = rpm;
      }
      const float drop = cfg::stopSlewPctPerS * dt;
      if (duty <= drop) {
        const Result out = stopOutcome;
        stop();
        return out;
      }
      duty -= drop;
      target = 0;
      return Result::ok;
    }

    if (reverse > 0) return end(Result::reverse);
    if (forward) lastEdge = now;
    if (now - lastEdge >= cfg::noMotionUs) return end(Result::sensor);
    if (stage && now - started >= cfg::diagnosticMaxUs) return end(Result::expired);
    if (!stage && now - started >= cfg::sessionUs) {
      if (duty > 0.0f && cfg::stopSlewPctPerS > 0.0f) {
        mode = Mode::stopping;
        target = 0;
        stopOutcome = Result::finished;
        return Result::ok;
      }
      return end(Result::finished);
    }

    if (mode == Mode::control) {
      const float dt = elapsed * 1e-6f;
      if (cfg::filterTauS > 0) {
        const float alpha = 1.0f - expf(-dt / cfg::filterTauS);
        filteredRpm += alpha * (rpm - filteredRpm);
      } else {
        filteredRpm = rpm;
      }
      const float nextDuty = pi.update(target - filteredRpm, dt, model, lim.base, maxControlDuty());
      if (cfg::pwmSlewPctPerS > 0) {
        // Limitador de rampa na saida: o anti-windup de posicao [base, base+step] permanece
        // dentro de pi.update(); chamar pi.track() no corte de rampa retificaria o pulso
        // proporcional das quedas a 0 RPM, introduzindo erro estacionario no integrador.
        const float maxStep = cfg::pwmSlewPctPerS * dt;
        duty = clip(nextDuty, duty - maxStep, duty + maxStep);
      } else {
        duty = nextDuty;
      }
      return Result::ok;
    }

    totalEdges += forward;
    blockUs += elapsed;
    if (++samples < blockSamples) return Result::ok;
    float average = (60000000.0f / cfg::pulsesPerRev) * totalEdges / blockUs;
    trace.rpm[index++] = static_cast<uint16_t>(average + 0.5f);
    samples = 0; totalEdges = 0; blockUs = 0;
    if (index < bins) return Result::ok;
    index = 0;
    float width = cfg::sampleUs * 1e-6f * blockSamples;
    if (stage) return diagnostic(width);

    auto tail = trace.tail();
    const float span = model.high - model.low;
    const float meanBand = cfg::baseMeanMax * span;
    lastTail = tail;
    lastBand = meanBand;
    bool baseBad;
    if (cfg::operationMode == 2) {
      baseBad = tail.mean <= 0 || fabsf(tail.mean - model.low) > meanBand;
    } else {
      const float driftBand = cfg::baseDriftMax * span;
      const float noiseBand = cfg::baseNoiseMax * span;
      baseBad = fabsf(tail.mean - model.low) > meanBand ||
                tail.drift > driftBand || tail.noise > noiseBand;
    }
    if (baseBad) {
      const bool canWait = bins * width < model.lag + 6 * model.tau ||
                           (cfg::operationMode == 2 && blockSamples < cfg::diagnosticSamples);
      if (canWait && extendWindow()) return Result::ok;
      return end(Result::baseChanged);
    }
    filteredRpm = cfg::filterTauS > 0 ? tail.mean : rpm;
    pi.track(duty, target - filteredRpm, model.kp);
    mode = Mode::control;
    return Result::ok;
  }
private:
  Limits lim;
  Trace trace{};
  Trace::Tail baseline{};
  PiController pi{};
  uint32_t started = 0, lastEdge = 0;
  uint32_t totalEdges = 0, blockUs = 0;
  uint8_t samples = 0, index = 0, blockSamples = cfg::baseSamplesPerBin;
  Result stopOutcome = Result::stopped;

  float initialRpm() const {
    return lim.target == 0 ? (model.low + model.high) * 0.5f : lim.target;
  }

  bool extendWindow() {
    if (blockSamples >= (uint16_t(cfg::diagnosticSamples) << cfg::diagnosticDoublings))
      return false;
    trace.compact();
    index = bins / 2;
    blockSamples *= 2;
    return true;
  }

  // Fracao do incremento autorizado em cada patamar do modo D.
  float fraction(uint8_t n) const {
    if (n == 2 || n == 6) return 1;
    return n == 4 ? 0.5f : 0;
  }
  Result diagnostic(float width) {
    auto tail = trace.tail();
    const float refScale = stage == 1 ? tail.mean
                                      : (stage == 2 || cfg::operationMode == 1
                                             ? fabsf(tail.mean - baseline.mean)
                                             : fabsf(model.high - model.low));
    const float frac = stage == 1 ? cfg::settlingBaseFrac : cfg::settlingStepFrac;
    const float settlingBand = fmaxf(cfg::settlingMinRpm,
                                     fmaxf(frac * refScale, cfg::settlingNoiseFactor * tail.noise));
    lastTail = tail;
    lastBand = settlingBand;
    if (cfg::operationMode == 1 && tail.drift > settlingBand) {
      if (extendWindow()) return Result::ok;
      return end(Result::unstable);
    }
    if (stage == 1) {
      baseline = tail;
      if (baseline.mean <= 0 || baseline.mean >= lim.maxSpeed) return end(Result::range);
    } else if (stage == 2) {
      float transientError;
      if (!model.fit(trace, baseline, tail, lim.step, width, cfg::sampleUs * 1e-6f,
                     transientError)) {
        // Uma resposta lenta pode ainda precisar de tempo para acomodar.
        // Um degrau indistinguivel ou inverso nao autoriza aumentar o PWM.
        if ((cfg::operationMode == 2 || tail.mean > baseline.mean + 4) && extendWindow())
          return Result::ok;
        return end(Result::rise);
      }
      if (cfg::operationMode == 1 && transientError > cfg::fitTransientMax) {
        model.fitFail = 6;
        return end(Result::rise);
      }
      if (cfg::operationMode == 2 && !model.plausible(lim.step, lim.maxSpeed)) {
        model.fitFail = 5;
        return end(Result::rise);
      }
    } else {
      if (cfg::operationMode == 1 && model.lag + 4 * model.tau > bins * width && extendWindow())
        return Result::ok;
      const float span = model.high - model.low;
      float from = model.low + fraction(stage - 1) * span;
      float to = model.low + fraction(stage) * span;
      float change = fabsf(to - from);
      auto e = model.prediction(trace, width, from, to);
      worstValidation = fmaxf(worstValidation, e.rms);
      worstTransient = fmaxf(worstTransient, e.transient);
      if (stage == 3) model.returnError = e.rms;
      if (cfg::operationMode == 1 &&
          (tail.noise * cfg::validationNoiseFactor >= change ||
           fabsf(tail.mean - to) > cfg::validationMeanMax * change ||
           e.rms > cfg::validationRmsMax || e.transient > cfg::validationTransientMax))
        return end(Result::validation);
    }
    if (stage == cfg::diagnosticStages) {
      certified = true;
      return end(Result::finished);
    }
    ++stage;
    blockSamples = cfg::diagnosticSamples;
    mode = fraction(stage) > 0 ? Mode::up : Mode::back;
    duty = lim.base + fraction(stage) * lim.step;
    return Result::ok;
  }
  void enterBase(uint32_t now, uint8_t window) {
    started = lastEdge = now;
    mode = Mode::base;
    duty = lim.base;
    blockSamples = window;
    index = samples = 0;
    totalEdges = blockUs = 0;
  }
  void stop() {
    mode = Mode::idle;
    duty = target = filteredRpm = 0;
  }
  Result end(Result r) {
    if (r != Result::finished) certified = false;
    stop(); return r;
  }
};
}
