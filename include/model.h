#pragma once
#include <math.h>
#include <stdint.h>
#include "config.h"

namespace bench {
inline float clip(float x, float lo, float hi) { return fminf(hi, fmaxf(lo, x)); }
inline float median3(float a, float b, float c) {
  return fmaxf(fminf(a, b), fminf(fmaxf(a, b), c));
}

// Uma unica curva de 200 bytes e reutilizada nas tres fases.
constexpr uint8_t bins = 100;
struct Trace {
  uint16_t rpm[bins];
  struct Tail { float mean, noise, drift; };
  Tail tail() const {
    float first = 0, second = 0, variance = 0;
    for (uint8_t i = 80; i < 90; ++i) first += rpm[i];
    for (uint8_t i = 90; i < bins; ++i) second += rpm[i];
    float mean = (first + second) / 20;
    for (uint8_t i = 80; i < bins; ++i) {
      float error = rpm[i] - mean;
      variance += error * error;
    }
    return {mean, sqrtf(variance / 20), fabsf(first - second) / 10};
  }
  void compact() {
    for (uint8_t i = 0; i < bins / 2; ++i)
      rpm[i] = (uint32_t(rpm[2*i]) + rpm[2*i+1] + 1) / 2;
  }
  // Tempo no centro do bloco. No modo 2 (engrenagem danificada), aplica mediana de
  // 3 blocos para que um pico ou queda isolada a 0 RPM nao dispare a passagem antes
  // da hora (em sinais monotonicos a mediana preserva exatamente o valor original).
  float crossing(float level, float baseline, float binSec) const {
    float prev = baseline, prevTime = 0;
    for (uint8_t i = 0; i + 1 < bins; ++i) {
      float now = rpm[i];
      if (cfg::operationMode == 2) {
        const float left = i == 0 ? baseline : float(rpm[i - 1]);
        now = median3(left, now, float(rpm[i + 1]));
      }
      float t = (i + 0.5f) * binSec;
      if (prev < level && now >= level)   
        return prevTime + (level - prev) * (t - prevTime) / (now - prev);
      prev = now;
      prevTime = t;
    }
    return -1;
  }
};

struct Model {
  float low, high, gain, tau, lag, kp, ki, riseError, returnError;
  uint8_t fitFail = 0;

  static float stepArea(const Trace &trace, float lo, float hi, float width) {
    const float span = hi - lo;
    if (span <= 0) return 0;
    float sum = 0;
    for (uint8_t i = 0; i < bins; ++i) sum += hi - float(trace.rpm[i]);
    return (sum / span) * width;
  }

  struct Errors { float rms, transient; };
  Errors prediction(const Trace &trace, float width, float from, float to) const {
    const float inverseSpan = 1.0f / fabsf(to - from);
    const float decay = expf(-width / tau);
    float remaining = 1, sum = 0, early = 0;
    uint8_t earlyCount = 0;
    bool started = false;
    for (uint8_t i = 0; i < bins; ++i) {
      float t = (i + 0.5f) * width;
      if (t > lag) {
        remaining = started ? remaining * decay : expf(-(t - lag) / tau);
        started = true;
      }
      float expected = to + (from - to) * remaining;
      float measured = trace.rpm[i];
      if (cfg::operationMode == 2 && i > 0 && i + 1 < bins)
        measured = (float(trace.rpm[i - 1]) + trace.rpm[i] + trace.rpm[i + 1]) * (1.0f / 3.0f);
      float e = (measured - expected) * inverseSpan;
      sum += e * e;
      if (t <= lag + 3 * tau || i == 0) { early += e * e; ++earlyCount; }
    }
    return {sqrtf(sum / bins), earlyCount ? sqrtf(early / earlyCount) : 1.0f};
  }

  bool fit(const Trace &trace, Trace::Tail base, Trace::Tail top, float step,
           float width, float dt, float &transientError) {
    fitFail = 0;
    low = base.mean;
    high = top.mean;
    float span = high - low;
    if (cfg::operationMode == 1) {
      if (low <= 0 || step <= 0 ||
          span <= cfg::fitNoiseFactor * fmaxf(1, fmaxf(top.noise, base.noise))) {
        fitFail = 1;
        return false;
      }
      if (fmaxf(base.drift, top.drift) > cfg::fitDriftMax * span) {
        fitFail = 2;
        return false;
      }
      float a = trace.crossing(low + 0.283469f * span, low, width);
      float b = trace.crossing(low + 0.632121f * span, low, width);
      if (a <= 0 || b <= a) { fitFail = 3; return false; }
      tau = 1.5f * (b - a);
      lag = b - tau;
      if (tau < cfg::fitTauMinWidths * width || lag < -cfg::fitLagMinWidths * width ||
          lag + 4 * tau > bins * width) {
        fitFail = 4;
        return false;
      }
      lag = fmaxf(0, lag);
    } else {
      if (low <= 0 || step <= 0 || span <= 3.0f) {
        fitFail = 1;
        return false;
      }
      float a = trace.crossing(low + 0.283469f * span, low, width);
      float b = trace.crossing(low + 0.632121f * span, low, width);
      bool ok = a > 0 && b > a;
      if (ok) {
        tau = 1.5f * (b - a);
        lag = b - tau;
        ok = tau >= fmaxf(cfg::fitTauMinWidths * width, 2.0f * dt) &&
             lag >= -cfg::fitLagMinWidths * width &&
             lag + 4 * tau <= bins * width;
      }
      if (ok) {
        lag = fmaxf(0, lag);
      } else {
        float area = clip(stepArea(trace, low, high, width), 0.35f, 10.0f);
        lag = clip(0.15f * area, 0.0f, 1.5f);
        tau = clip(area - lag, 0.30f, 8.0f);
      }
    }
    gain = span / step;
    if (cfg::operationMode == 2 && cfg::filterTauS > 0) {
      // Regra da metade de Skogestad: inclui a constante de tempo do filtro digital IIR.
      const float tFast = fminf(tau, cfg::filterTauS);
      const float tSlow = fmaxf(tau, cfg::filterTauS);
      const float tauEq = tSlow + 0.5f * tFast;
      const float lagEq = lag + 0.5f * tFast;
      const float lambda =
          fmaxf(cfg::minClosedLoopLambdaS,
                fmaxf(2.0f * tauEq, fmaxf(3.0f * lagEq, 10.0f * dt)));
      kp = tauEq / (gain * (lambda + lagEq));
      ki = kp / fminf(tauEq, 4.0f * (lambda + lagEq));
    } else {
      float lambda = fmaxf(tau, fmaxf(3 * lag, 10 * dt));
      kp = tau / (gain * (lambda + lag));
      ki = kp / fminf(tau, 4 * (lambda + lag));
    }
    const auto errors = prediction(trace, width, low, high);
    riseError = errors.rms;
    transientError = errors.transient;
    if (cfg::operationMode == 2) return isfinite(ki) && ki > 0;
    if (!isfinite(ki) || ki <= 0 || riseError > cfg::fitRiseMax) {
      fitFail = 5;
      return false;
    }
    return true;
  }

  // Discretizacao ZOH exata de G(s) = K * exp(-L*s) / (tau*s + 1) em Ts:
  // G(z) = b1 * z^(-nk) / (1 + a1 * z^-1), com a1 = -exp(-Ts/tau) e b1 = K*(1 + a1).
  void toDiscreteZ(float Ts, float &a1, float &b1, uint16_t &nk) const {
    a1 = (tau > 0 && Ts > 0) ? -expf(-Ts / tau) : 0.0f;
    b1 = gain * (1.0f + a1);
    const float d = (lag > 0 && Ts > 0) ? (lag / Ts) : 0.0f;
    nk = static_cast<uint16_t>(d + 0.5f) + 1;
  }

  // Coerencia minima de um modelo que nao veio do ensaio D desta sessao (EEPROM ou
  // comando M / arquivo JSON). O ensaio D sempre produz gain == (high - low) / step;
  // um arquivo de outra configuracao de PWM ou editado a mao nao passa daqui.
  // Kp*K <= 5 e Ti >= um periodo de amostragem barram ganhos absurdos. A conferencia de base, feita a
  // cada inicio de regulacao, ainda compara a RPM real com model.low.
  bool plausible(float step, float maxSpeed) const {
    const float span = high - low;
    return isfinite(low) && isfinite(high) && isfinite(gain) && isfinite(tau) &&
           isfinite(lag) && isfinite(kp) && isfinite(ki) && step > 0 && low > 0 &&
           span > 0 && high < maxSpeed && gain > 0 && tau > 0 && lag >= 0 && kp > 0 &&
           ki > 0 && fabsf(gain * step - span) <= 0.25f * span && kp * gain <= 5.0f &&
           ki * (cfg::sampleUs * 1e-6f) <= kp;
  }

};

// O estado segue a saida aplicada. Permite uma transferencia sem salto na entrada em PI.
struct PiController {
  float integral;
  void track(float applied, float error, float kp) { integral = applied - kp * error; }
  float update(float error, float dt, const Model &m, float lo, float hi) {
    float proportional = m.kp * error;
    integral = clip(integral + m.ki * error * dt, lo - proportional, hi - proportional);
    return clip(proportional + integral, lo, hi);
  }
};
}
