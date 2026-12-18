"use strict";
// Identificação de sistemas no Domínio Z — G(z) de 1ª, 2ª e 3ª ordem.
// JavaScript puro ES2020 (float64), sem dependências externas.
// Expõe window.IdentificacaoZ.
(() => {
  const MAX_POLE_STAB = 0.999;
  const MAX_POLE_ACCEPT = 0.9995;

  // ---------------------------------------------------------------------------
  // Utilitários numéricos e formatação
  // ---------------------------------------------------------------------------
  const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

  function arred(v, d = 6) {
    return Number.isFinite(v) ? Number(v.toPrecision(d)) : null;
  }

  function media(arr, ini = 0, fim = arr.length) {
    let s = 0;
    const n = fim - ini;
    if (n <= 0) return 0;
    for (let i = ini; i < fim; ++i) s += arr[i];
    return s / n;
  }

  function mediana(vals) {
    if (!vals.length) return 0;
    const a = vals.slice().sort((x, y) => x - y);
    const m = a.length >> 1;
    return a.length & 1 ? a[m] : 0.5 * (a[m - 1] + a[m]);
  }

  function mediana5(y) {
    const n = y.length;
    const out = new Array(n);
    const buf = new Array(5);
    for (let i = 0; i < n; ++i) {
      for (let k = -2; k <= 2; ++k) {
        const j = i + k < 0 ? 0 : i + k >= n ? n - 1 : i + k;
        buf[k + 2] = y[j];
      }
      // Ordenação rápida de 5 elementos (insertion sort)
      for (let a = 1; a < 5; ++a) {
        const v = buf[a];
        let b = a - 1;
        while (b >= 0 && buf[b] > v) {
          buf[b + 1] = buf[b];
          --b;
        }
        buf[b + 1] = v;
      }
      out[i] = buf[2];
    }
    return out;
  }

  function supNeg(k) {
    const map = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };
    return "⁻" + String(k).split("").map(c => map[c] || c).join("");
  }

  function supPos(k) {
    if (k <= 1) return "";
    const map = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };
    return String(k).split("").map(c => map[c] || c).join("");
  }

  function fmtCoef(v, dig = 4) {
    if (!Number.isFinite(v)) return "0";
    const av = Math.abs(v);
    if (av === 0) return "0";
    if (av >= 1e-3 && av < 1e5) return String(Number(av.toPrecision(dig)));
    return av.toExponential(Math.max(1, dig - 1));
  }

  function formatarPolinomio(termos) {
    let s = "";
    for (let i = 0; i < termos.length; ++i) {
      const { coef, varStr } = termos[i];
      if (!Number.isFinite(coef) || Math.abs(coef) < 1e-12) continue;
      const neg = coef < 0;
      const magStr = fmtCoef(coef, 4);
      const corpo = varStr ? (magStr === "1" ? varStr : magStr + "·" + varStr) : magStr;
      if (!s) s = (neg ? "−" : "") + corpo;
      else s += (neg ? " − " : " + ") + corpo;
    }
    return s || "0";
  }

  // ---------------------------------------------------------------------------
  // Álgebra linear: Eliminação de Gauss com pivoteamento parcial
  // ---------------------------------------------------------------------------
  function resolverLinear(M, rhs, reg = 1e-10) {
    const n = rhs.length;
    const A = new Array(n);
    const b = new Array(n);
    for (let i = 0; i < n; ++i) {
      A[i] = M[i].slice();
      A[i][i] += reg;
      b[i] = rhs[i];
    }
    for (let col = 0; col < n; ++col) {
      let piv = col;
      let maxV = Math.abs(A[col][col]);
      for (let r = col + 1; r < n; ++r) {
        const v = Math.abs(A[r][col]);
        if (v > maxV) {
          maxV = v;
          piv = r;
        }
      }
      if (!Number.isFinite(maxV) || maxV < 1e-15) return null;
      if (piv !== col) {
        const tmp = A[col]; A[col] = A[piv]; A[piv] = tmp;
        const tb = b[col]; b[col] = b[piv]; b[piv] = tb;
      }
      const diag = A[col][col];
      for (let r = col + 1; r < n; ++r) {
        const f = A[r][col] / diag;
        if (f === 0) continue;
        A[r][col] = 0;
        for (let c = col + 1; c < n; ++c) A[r][c] -= f * A[col][c];
        b[r] -= f * b[col];
      }
    }
    const x = new Array(n);
    for (let i = n - 1; i >= 0; --i) {
      let s = b[i];
      for (let c = i + 1; c < n; ++c) s -= A[i][c] * x[c];
      x[i] = s / A[i][i];
      if (!Number.isFinite(x[i])) return null;
    }
    return x;
  }

  // ---------------------------------------------------------------------------
  // Raízes exatas de polinômio (grau 1, 2 e 3) + parâmetros contínuos (ζ, ωn)
  // coeffs = [c0, c1, ..., cn] representa c0·z^n + c1·z^(n-1) + ... + cn = 0
  // ---------------------------------------------------------------------------
  function anotarRaiz(re, im, Ts) {
    const imClean = Math.abs(im) < 1e-10 ? 0 : im;
    const reClean = Math.abs(re) < 1e-12 ? 0 : re;
    const mag = Math.hypot(reClean, imClean);
    let zeta = null;
    let wn = null;
    if (imClean !== 0 && mag > 1e-12 && Ts > 0) {
      const sigma = Math.log(mag) / Ts;
      const omega = Math.atan2(Math.abs(imClean), reClean) / Ts;
      wn = Math.hypot(sigma, omega);
      zeta = wn > 0 ? -sigma / wn : null;
    }
    return { re: reClean, im: imClean, mag, zeta, wn };
  }

  function raizesQuadratica(a, b, c) {
    // a z^2 + b z + c = 0 (com a == 1 normalizado)
    const p = b / a;
    const q = c / a;
    const disc = p * p - 4 * q;
    if (disc >= 0) {
      const sd = Math.sqrt(disc);
      const t = -0.5 * (p + (p >= 0 ? sd : -sd));
      const r1 = t;
      const r2 = Math.abs(t) > 1e-15 ? q / t : -p - t;
      return [{ re: r1, im: 0 }, { re: r2, im: 0 }];
    }
    const re = -0.5 * p;
    const im = 0.5 * Math.sqrt(-disc);
    return [{ re, im }, { re, im: -im }];
  }

  function polirRaizRealCubica(a, b, c, r0) {
    let r = r0;
    for (let it = 0; it < 12; ++it) {
      const f = ((r + a) * r + b) * r + c;
      const df = (3 * r + 2 * a) * r + b;
      if (Math.abs(df) < 1e-15) break;
      const step = f / df;
      r -= step;
      if (Math.abs(step) < 1e-14) break;
    }
    return r;
  }

  function raizesPolinomio(coeffs, Ts = 0.02) {
    if (!Array.isArray(coeffs) || coeffs.length < 2) return [];
    let maxAbs = 0;
    for (let i = 0; i < coeffs.length; ++i) {
      const av = Math.abs(coeffs[i]);
      if (av > maxAbs) maxAbs = av;
    }
    if (maxAbs < 1e-15) return [];
    // Remove coeficientes líderes efetivamente nulos
    let ini = 0;
    while (ini < coeffs.length - 1 && Math.abs(coeffs[ini]) <= 1e-12 * maxAbs) ++ini;
    const c = coeffs.slice(ini);
    const deg = c.length - 1;
    if (deg <= 0) return [];

    let raw = [];
    if (deg === 1) {
      raw = [{ re: -c[1] / c[0], im: 0 }];
    } else if (deg === 2) {
      raw = raizesQuadratica(c[0], c[1], c[2]);
    } else if (deg === 3) {
      const a = c[1] / c[0];
      const b = c[2] / c[0];
      const d = c[3] / c[0];
      const p = b - (a * a) / 3;
      const q = (2 * a * a * a) / 27 - (a * b) / 3 + d;
      const disc = (q * q) / 4 + (p * p * p) / 27;
      let r1;
      if (disc > 1e-15) {
        const sd = Math.sqrt(disc);
        const u = Math.cbrt(-0.5 * q + sd);
        const v = Math.cbrt(-0.5 * q - sd);
        r1 = u + v - a / 3;
      } else {
        const m = 2 * Math.sqrt(Math.max(0, -p / 3));
        if (m < 1e-14) {
          r1 = -a / 3;
        } else {
          const arg = clamp((3 * q) / (p * m), -1, 1);
          const phi = Math.acos(arg) / 3;
          // Escolhe a raiz real mais bem condicionada (maior |f'(r)|) para deflação precisa
          const cands = [
            m * Math.cos(phi) - a / 3,
            m * Math.cos(phi - (2 * Math.PI) / 3) - a / 3,
            m * Math.cos(phi - (4 * Math.PI) / 3) - a / 3
          ];
          r1 = cands[0];
          let bestDf = -1;
          for (let i = 0; i < 3; ++i) {
            const df = Math.abs((3 * cands[i] + 2 * a) * cands[i] + b);
            if (df > bestDf) {
              bestDf = df;
              r1 = cands[i];
            }
          }
        }
      }
      r1 = polirRaizRealCubica(a, b, d, r1);
      // Deflação: z^3 + a z^2 + b z + d = (z - r1)(z^2 + a1 z + b1)
      const a1 = a + r1;
      const b1 = b + r1 * a1;
      const q2 = raizesQuadratica(1, a1, b1);
      raw = [{ re: r1, im: 0 }, q2[0], q2[1]];
    } else {
      // Fallback geral (Durand-Kerner) se grau > 3
      const norm = c.map(v => v / c[0]);
      const roots = [];
      for (let i = 0; i < deg; ++i) {
        const ang = (2 * Math.PI * i) / deg + 0.123;
        roots.push({ re: 0.7 * Math.cos(ang), im: 0.7 * Math.sin(ang) });
      }
      for (let it = 0; it < 60; ++it) {
        for (let i = 0; i < deg; ++i) {
          let pr = 1, pi = 0;
          for (let k = 1; k <= deg; ++k) {
            const nr = pr * roots[i].re - pi * roots[i].im + norm[k];
            const ni = pr * roots[i].im + pi * roots[i].re;
            pr = nr; pi = ni;
          }
          let dr = 1, di = 0;
          for (let j = 0; j < deg; ++j) {
            if (j === i) continue;
            const xr = roots[i].re - roots[j].re;
            const xi = roots[i].im - roots[j].im;
            const nr = dr * xr - di * xi;
            const ni = dr * xi + di * xr;
            dr = nr; di = ni;
          }
          const den = dr * dr + di * di;
          if (den > 1e-24) {
            roots[i].re -= (pr * dr + pi * di) / den;
            roots[i].im -= (pi * dr - pr * di) / den;
          }
        }
      }
      raw = roots;
    }

    const out = raw.map(r => anotarRaiz(r.re, r.im, Ts));
    out.sort((x, y) => (y.mag - x.mag) || (y.im - x.im));
    return out;
  }

  function maxMagPolos(a) {
    const polos = raizesPolinomio([1, ...a], 0.02);
    let m = 0;
    for (let i = 0; i < polos.length; ++i) if (polos[i].mag > m) m = polos[i].mag;
    return m;
  }

  // Reconstrói polinômio mônico real a partir das raízes complexas
  function polinomioDeRaizes(raizes) {
    let poly = [{ re: 1, im: 0 }];
    for (let i = 0; i < raizes.length; ++i) {
      const r = raizes[i];
      const next = new Array(poly.length + 1);
      for (let k = 0; k < next.length; ++k) next[k] = { re: 0, im: 0 };
      for (let k = 0; k < poly.length; ++k) {
        next[k].re += poly[k].re;
        next[k].im += poly[k].im;
        next[k + 1].re -= poly[k].re * r.re - poly[k].im * r.im;
        next[k + 1].im -= poly[k].re * r.im + poly[k].im * r.re;
      }
      poly = next;
    }
    return poly.slice(1).map(c => c.re);
  }

  function polosValidos(a, maxMag = MAX_POLE_ACCEPT) {
    const polos = raizesPolinomio([1, ...a], 0.02);
    const na = a.length;
    for (let i = 0; i < polos.length; ++i) {
      const p = polos[i];
      if (!Number.isFinite(p.mag) || p.mag >= maxMag) return false;
      // Polos reais negativos fortes (ex.: z = -0.999) são artefatos de oscilação em Nyquist,
      // impossíveis em plantas contínuas ZOH de 1ª ordem (p = e^{-Ts/tau} > 0) ou bem amostradas.
      if (p.im === 0) {
        if (na === 1 && p.re < 0) return false;
        if (na >= 2 && p.re < -0.3) return false;
      }
    }
    return true;
  }

  function estabilizarA(a, maxMag = MAX_POLE_STAB) {
    const polos = raizesPolinomio([1, ...a], 0.02);
    const na = a.length;
    let alterou = false;
    const novos = polos.map(p => {
      if (p.im === 0 && ((na === 1 && p.re < 0) || (na >= 2 && p.re < -0.3))) {
        alterou = true;
        return { re: na === 1 ? Math.min(0.85, Math.abs(p.re) * 0.5) : 0.2, im: 0 };
      }
      if (p.mag >= maxMag) {
        alterou = true;
        // Reflexão p -> 1/p* (mantém ângulo e coloca |p| <= 0.995 < 1)
        const novoMag = Math.min(1 / p.mag, 0.995);
        const escala = novoMag / p.mag;
        return { re: p.re * escala, im: p.im * escala };
      }
      return { re: p.re, im: p.im };
    });
    if (!alterou) return { a: a.slice(), estabilizou: false };
    return { a: polinomioDeRaizes(novos), estabilizou: true };
  }

  // ---------------------------------------------------------------------------
  // Simulação em malha aberta e filtragem IIR por 1/A(z) (desenroladas para na=1..3)
  // ---------------------------------------------------------------------------
  function simularModelo(a, b, nk, du) {
    const n = du.length;
    const na = a.length;
    const nb = b.length;
    const y = new Float64Array(n);
    if (na === 1 && nb === 1) {
      const a0 = a[0], b0 = b[0];
      let y1 = 0;
      for (let k = 0; k < n; ++k) {
        const idx = k - nk;
        const val = -a0 * y1 + (idx >= 0 ? b0 * du[idx] : 0);
        if (!Number.isFinite(val) || Math.abs(val) > 1e12) return null;
        y[k] = val;
        y1 = val;
      }
      return y;
    }
    if (na === 2) {
      const a0 = a[0], a1 = a[1];
      const b0 = b[0], b1 = nb > 1 ? b[1] : 0;
      let y1 = 0, y2 = 0;
      for (let k = 0; k < n; ++k) {
        let val = -a0 * y1 - a1 * y2;
        const i0 = k - nk;
        if (i0 >= 0) val += b0 * du[i0];
        if (nb > 1 && i0 >= 1) val += b1 * du[i0 - 1];
        if (!Number.isFinite(val) || Math.abs(val) > 1e12) return null;
        y[k] = val;
        y2 = y1;
        y1 = val;
      }
      return y;
    }
    if (na === 3) {
      const a0 = a[0], a1 = a[1], a2 = a[2];
      const b0 = b[0], b1 = nb > 1 ? b[1] : 0, b2 = nb > 2 ? b[2] : 0;
      let y1 = 0, y2 = 0, y3 = 0;
      for (let k = 0; k < n; ++k) {
        let val = -a0 * y1 - a1 * y2 - a2 * y3;
        const i0 = k - nk;
        if (i0 >= 0) val += b0 * du[i0];
        if (nb > 1 && i0 >= 1) val += b1 * du[i0 - 1];
        if (nb > 2 && i0 >= 2) val += b2 * du[i0 - 2];
        if (!Number.isFinite(val) || Math.abs(val) > 1e12) return null;
        y[k] = val;
        y3 = y2;
        y2 = y1;
        y1 = val;
      }
      return y;
    }
    for (let k = 0; k < n; ++k) {
      let val = 0;
      for (let i = 0; i < na; ++i) {
        const idx = k - i - 1;
        if (idx >= 0) val -= a[i] * y[idx];
      }
      for (let j = 0; j < nb; ++j) {
        const idx = k - nk - j;
        if (idx >= 0) val += b[j] * du[idx];
      }
      if (!Number.isFinite(val) || Math.abs(val) > 1e12) return null;
      y[k] = val;
    }
    return y;
  }

  function filtrarInvA(a, x) {
    const n = x.length;
    const na = a.length;
    const out = new Float64Array(n);
    if (na === 1) {
      const a0 = a[0];
      let o1 = 0;
      for (let k = 0; k < n; ++k) {
        const val = x[k] - a0 * o1;
        if (!Number.isFinite(val) || Math.abs(val) > 1e12) return null;
        out[k] = val;
        o1 = val;
      }
      return out;
    }
    if (na === 2) {
      const a0 = a[0], a1 = a[1];
      let o1 = 0, o2 = 0;
      for (let k = 0; k < n; ++k) {
        const val = x[k] - a0 * o1 - a1 * o2;
        if (!Number.isFinite(val) || Math.abs(val) > 1e12) return null;
        out[k] = val;
        o2 = o1;
        o1 = val;
      }
      return out;
    }
    if (na === 3) {
      const a0 = a[0], a1 = a[1], a2 = a[2];
      let o1 = 0, o2 = 0, o3 = 0;
      for (let k = 0; k < n; ++k) {
        const val = x[k] - a0 * o1 - a1 * o2 - a2 * o3;
        if (!Number.isFinite(val) || Math.abs(val) > 1e12) return null;
        out[k] = val;
        o3 = o2;
        o2 = o1;
        o1 = val;
      }
      return out;
    }
    for (let k = 0; k < n; ++k) {
      let val = x[k];
      for (let i = 0; i < na; ++i) {
        const idx = k - i - 1;
        if (idx >= 0) val -= a[i] * out[idx];
      }
      if (!Number.isFinite(val) || Math.abs(val) > 1e12) return null;
      out[k] = val;
    }
    return out;
  }

  function calcularSSE(dy, ySim) {
    if (!ySim) return Infinity;
    let s = 0;
    for (let k = 0; k < dy.length; ++k) {
      const e = dy[k] - ySim[k];
      s += e * e;
    }
    return Number.isFinite(s) ? s : Infinity;
  }

  // Dado A(z) fixo e estável, resolve B(z) ótimo por mínimos quadrados exatos na saída
  function resolverBOtimo(a, nb, nk, du, dy) {
    const uf = filtrarInvA(a, du);
    if (!uf) return null;
    const n = du.length;
    const kIni = Math.max(a.length, nk + nb - 1);
    const Hflat = new Float64Array(nb * nb);
    const g = new Float64Array(nb);
    const phi = new Float64Array(nb);
    for (let k = kIni; k < n; ++k) {
      for (let j = 0; j < nb; ++j) phi[j] = uf[k - nk - j];
      const yk = dy[k];
      for (let r = 0; r < nb; ++r) {
        const pr = phi[r];
        g[r] += pr * yk;
        const off = r * nb;
        for (let c = r; c < nb; ++c) Hflat[off + c] += pr * phi[c];
      }
    }
    const H = Array.from({ length: nb }, (_, r) => {
      const row = new Array(nb);
      for (let c = 0; c < nb; ++c) row[c] = c >= r ? Hflat[r * nb + c] : Hflat[c * nb + r];
      return row;
    });
    return resolverLinear(H, Array.from(g), 1e-10);
  }

  // Estágio 1: ARX por Mínimos Quadrados
  function estimarARX(du, dy, na, nb, nk) {
    const n = du.length;
    const p = na + nb;
    const kIni = Math.max(na, nk + nb - 1);
    if (n - kIni <= p + 2) return null;
    const Hflat = new Float64Array(p * p);
    const g = new Float64Array(p);
    const phi = new Float64Array(p);
    for (let k = kIni; k < n; ++k) {
      for (let i = 0; i < na; ++i) phi[i] = -dy[k - i - 1];
      for (let j = 0; j < nb; ++j) phi[na + j] = du[k - nk - j];
      const yk = dy[k];
      for (let r = 0; r < p; ++r) {
        const pr = phi[r];
        g[r] += pr * yk;
        const off = r * p;
        for (let c = r; c < p; ++c) Hflat[off + c] += pr * phi[c];
      }
    }
    const H = Array.from({ length: p }, (_, r) => {
      const row = new Array(p);
      for (let c = 0; c < p; ++c) row[c] = c >= r ? Hflat[r * p + c] : Hflat[c * p + r];
      return row;
    });
    const theta = resolverLinear(H, Array.from(g), 1e-10);
    if (!theta) return null;
    let a = theta.slice(0, na);
    let b = theta.slice(na);
    const stab = estabilizarA(a, MAX_POLE_STAB);
    if (stab.estabilizou) {
      a = stab.a;
      const bOpt = resolverBOtimo(a, nb, nk, du, dy);
      if (bOpt) b = bOpt;
    }
    const ySim = simularModelo(a, b, nk, du);
    return { a, b, sse: calcularSSE(dy, ySim), ySim };
  }

  // Estágio 2: Refinamento Steiglitz-McBride + Variáveis Instrumentais + Output-Error (LM)
  function refinarOE(du, dy, na, nb, nk, init, maxIter = 15) {
    if (!init || !init.ySim) return null;
    const n = du.length;
    const p = na + nb;
    const kIni = Math.max(na, nk + nb - 1);

    let bestA = init.a.slice();
    let bestB = init.b.slice();
    let bestY = init.ySim;
    let bestSSE = init.sse;

    const Hflat = new Float64Array(p * p);
    const g = new Float64Array(p);
    const phi = new Float64Array(p);
    const zeta = new Float64Array(p);

    // 2a) Até 5 iterações de Steiglitz-McBride com Variáveis Instrumentais (salto não-viesado)
    let curA = bestA.slice();
    let curB = bestB.slice();
    let curY = bestY;
    const smIters = Math.min(5, maxIter);
    for (let it = 0; it < smIters; ++it) {
      const uf = filtrarInvA(curA, du);
      const yf = filtrarInvA(curA, dy);
      const yhf = filtrarInvA(curA, curY);
      if (!uf || !yf || !yhf) break;

      Hflat.fill(0);
      g.fill(0);
      for (let k = kIni; k < n; ++k) {
        for (let i = 0; i < na; ++i) {
          phi[i] = -yf[k - i - 1];
          zeta[i] = -yhf[k - i - 1];
        }
        for (let j = 0; j < nb; ++j) {
          const uval = uf[k - nk - j];
          phi[na + j] = uval;
          zeta[na + j] = uval;
        }
        const yfk = yf[k];
        for (let r = 0; r < p; ++r) {
          const zr = zeta[r];
          g[r] += zr * yfk;
          const off = r * p;
          for (let c = 0; c < p; ++c) Hflat[off + c] += zr * phi[c];
        }
      }
      const H = Array.from({ length: p }, (_, r) => Array.from(Hflat.subarray(r * p, (r + 1) * p)));
      const theta = resolverLinear(H, Array.from(g), 1e-10);
      if (!theta) break;
      let aNew = theta.slice(0, na);
      let bNew = theta.slice(na);
      if (!polosValidos(aNew, MAX_POLE_ACCEPT)) {
        const st = estabilizarA(aNew, MAX_POLE_STAB);
        aNew = st.a;
        const bOpt = resolverBOtimo(aNew, nb, nk, du, dy);
        if (bOpt) bNew = bOpt;
      }
      const yNew = simularModelo(aNew, bNew, nk, du);
      const sseNew = calcularSSE(dy, yNew);
      if (!Number.isFinite(sseNew)) break;
      const melhorou = sseNew < bestSSE;
      if (melhorou && polosValidos(aNew, MAX_POLE_ACCEPT)) {
        bestA = aNew;
        bestB = bNew;
        bestY = yNew;
        bestSSE = sseNew;
      }
      const relMud = Math.abs(sseNew - calcularSSE(dy, curY)) / Math.max(1e-12, bestSSE);
      curA = aNew;
      curB = bNew;
      curY = yNew;
      if (relMud < 1e-7) break;
    }

    // 2b) Refinamento Output-Error por Levenberg-Marquardt (gradiente exato via 1/A(z))
    curA = bestA.slice();
    curB = bestB.slice();
    curY = bestY;
    let curSSE = bestSSE;
    let mu = 1e-3;
    const lmIters = Math.max(1, maxIter - 3);

    for (let it = 0; it < lmIters; ++it) {
      const uf = filtrarInvA(curA, du);
      const yhf = filtrarInvA(curA, curY);
      if (!uf || !yhf) break;

      Hflat.fill(0);
      g.fill(0);
      for (let k = kIni; k < n; ++k) {
        for (let i = 0; i < na; ++i) phi[i] = -yhf[k - i - 1];
        for (let j = 0; j < nb; ++j) phi[na + j] = uf[k - nk - j];
        const e = dy[k] - curY[k];
        for (let r = 0; r < p; ++r) {
          const jr = phi[r];
          g[r] += jr * e;
          const off = r * p;
          for (let c = r; c < p; ++c) Hflat[off + c] += jr * phi[c];
        }
      }
      const JtJ = Array.from({ length: p }, (_, r) => {
        const row = new Array(p);
        for (let c = 0; c < p; ++c) row[c] = c >= r ? Hflat[r * p + c] : Hflat[c * p + r];
        return row;
      });
      const Jte = Array.from(g);

      let aceito = false;
      for (let tries = 0; tries < 6; ++tries) {
        const H = JtJ.map((r, i) => {
          const copy = r.slice();
          copy[i] += mu * Math.max(1e-6, copy[i]);
          return copy;
        });
        const delta = resolverLinear(H, Jte, 1e-12);
        if (!delta) {
          mu *= 10;
          continue;
        }
        const aCand = curA.map((v, i) => v + delta[i]);
        const bCand = curB.map((v, j) => v + delta[na + j]);
        if (polosValidos(aCand, MAX_POLE_ACCEPT)) {
          const yCand = simularModelo(aCand, bCand, nk, du);
          const sseCand = calcularSSE(dy, yCand);
          if (sseCand < curSSE) {
            const relImp = (curSSE - sseCand) / Math.max(1e-12, curSSE);
            curA = aCand;
            curB = bCand;
            curY = yCand;
            curSSE = sseCand;
            if (curSSE < bestSSE) {
              bestA = curA.slice();
              bestB = curB.slice();
              bestY = curY;
              bestSSE = curSSE;
            }
            mu = Math.max(1e-7, mu * 0.3);
            aceito = true;
            if (relImp < 1e-8) it = lmIters; // convergiu
            break;
          }
        }
        mu = Math.min(1e7, mu * 6);
      }
      if (!aceito) break;
    }

    return { a: bestA, b: bestB, ySim: bestY, sse: bestSSE };
  }

  // Semente auxiliar estável (útil quando ruído muito alto desvia o ARX inicial)
  function sementeEstavel(du, dy, na, nb, nk) {
    const polosSeed = na === 1 ? [0.85] : na === 2 ? [0.88, 0.72] : [0.92, 0.80, 0.65];
    const a = polinomioDeRaizes(polosSeed.map(re => ({ re, im: 0 })));
    const b = resolverBOtimo(a, nb, nk, du, dy);
    if (!b) return null;
    const ySim = simularModelo(a, b, nk, du);
    return { a, b, sse: calcularSSE(dy, ySim), ySim };
  }

  function estimarParaNk(du, dy, na, nb, nk, modoRapido = false, tentarSemente = false) {
    const arx = estimarARX(du, dy, na, nb, nk);
    if (modoRapido) return arx;
    const maxIt = du.length > 6000 ? 10 : 15;
    let best = arx ? refinarOE(du, dy, na, nb, nk, arx, maxIt) : null;
    if (!best || tentarSemente) {
      let sst = 0;
      for (let i = 0; i < dy.length; ++i) sst += dy[i] * dy[i];
      if (!best || (sst > 0 && best.sse / sst > 0.15)) {
        const seed = sementeEstavel(du, dy, na, nb, nk);
        const refSeed = seed ? refinarOE(du, dy, na, nb, nk, seed, Math.min(10, maxIt)) : null;
        if (refSeed && (!best || refSeed.sse < best.sse)) best = refSeed;
      }
    }
    if (best && arx) {
      best.arxA = arx.a;
      best.arxB = arx.b;
      best.arxSse = arx.sse;
    }
    return best;
  }

  // ---------------------------------------------------------------------------
  // API 1: extrairDeSessao(rows)
  // ---------------------------------------------------------------------------
  function extrairDeSessao(rows) {
    if (!Array.isArray(rows) || !rows.length) {
      return { t: [], u: [], y: [], Ts: 0.02 };
    }
    const validas = [];
    for (let i = 0; i < rows.length; ++i) {
      const r = rows[i];
      if (Array.isArray(r) && r.length >= 6 && Number.isFinite(r[0]) && Number.isFinite(r[4]) && Number.isFinite(r[5])) {
        validas.push(r);
      }
    }
    if (!validas.length) return { t: [], u: [], y: [], Ts: 0.02 };
    const ativas = validas.length > 1 ? validas.filter(r => r[1] !== 0) : validas;
    const usar = ativas.length ? ativas : validas;

    const n = usar.length;
    const t = new Array(n);
    const u = new Array(n);
    const y = new Array(n);
    const dts = [];
    for (let i = 0; i < n; ++i) {
      t[i] = usar[i][0] / 1000;
      y[i] = usar[i][4];
      u[i] = usar[i][5];
      if (i > 0) {
        const dt = t[i] - t[i - 1];
        if (dt > 1e-6 && dt < 60) dts.push(dt);
      }
    }
    const Ts = dts.length ? Math.round(mediana(dts) * 1e6) / 1e6 : 0.02;
    return { t, u, y, Ts: Ts > 0 ? Ts : 0.02 };
  }

  // ---------------------------------------------------------------------------
  // API 2: parseCSVExterno(texto, tsPadrao = 0.02)
  // ---------------------------------------------------------------------------
  function parseNumero(tok, virgulaDecimal) {
    if (!tok) return NaN;
    let s = tok.trim();
    if (!s) return NaN;
    if (virgulaDecimal && s.indexOf(",") >= 0) s = s.replace(",", ".");
    return Number(s);
  }

  function parseCSVExterno(texto, tsPadrao = 0.02) {
    if (typeof texto !== "string" || !texto.trim()) {
      throw new Error("Arquivo vazio.");
    }
    const tsDef = Number.isFinite(Number(tsPadrao)) && Number(tsPadrao) > 0 ? Number(tsPadrao) : 0.02;
    const linhas = texto.split(/\r?\n/);

    // Identifica primeira linha relevante (cabeçalho ou dados)
    let primeiraLinha = "";
    let idxPrimeira = -1;
    let segundaLinha = "";
    for (let i = 0; i < linhas.length; ++i) {
      const l = linhas[i].trim();
      if (!l || l[0] === "#" || l.startsWith("//")) continue;
      if (idxPrimeira < 0) {
        primeiraLinha = l;
        idxPrimeira = i;
      } else {
        segundaLinha = l;
        break;
      }
    }
    if (idxPrimeira < 0) throw new Error("Nenhuma linha de dados encontrada no arquivo.");

    // Detecta formato Uno (8 colunas: t_ms,fase,contagem,delta,rpm,pwm_pct,ref_rpm,perdidas)
    const primLow = primeiraLinha.toLowerCase();
    const isUnoHeader = primLow.startsWith("t_ms,fase,") || primLow.includes(",pwm_pct,");
    const sampleLine = segundaLinha || primeiraLinha;
    const commaCountSample = (sampleLine.match(/,/g) || []).length;
    const semiCountSample = (sampleLine.match(/;/g) || []).length;
    const tabCountSample = (sampleLine.match(/\t/g) || []).length;

    let isUno = isUnoHeader;
    if (!isUno && commaCountSample === 7 && semiCountSample === 0 && tabCountSample === 0) {
      const p = sampleLine.split(",");
      if (p.length === 8 && p.every(tok => Number.isFinite(Number(tok.trim())))) {
        const fase = Number(p[1].trim());
        if (Number.isInteger(fase) && fase >= 0 && fase <= 5) isUno = true;
      }
    }

    if (isUno) {
      const sessoes = [];
      let atual = [];
      let prevT = -1;
      for (let i = 0; i < linhas.length; ++i) {
        const l = linhas[i].trim();
        if (!l || l[0] === "#") continue;
        if (l.startsWith("t_ms,")) {
          if (atual.length) {
            sessoes.push(atual);
            atual = [];
            prevT = -1;
          }
          continue;
        }
        const parts = l.split(",");
        if (parts.length !== 8) continue;
        const tMs = Number(parts[0]);
        const fase = Number(parts[1]);
        const rpm = Number(parts[4]);
        const pwm = Number(parts[5]);
        if (!Number.isFinite(tMs) || !Number.isFinite(fase) || !Number.isFinite(rpm) || !Number.isFinite(pwm)) continue;
        if (atual.length && tMs < prevT) {
          sessoes.push(atual);
          atual = [];
        }
        prevT = tMs;
        atual.push([tMs, fase, Number(parts[2]) || 0, Number(parts[3]) || 0, rpm, pwm, Number(parts[6]) || 0, Number(parts[7]) || 0]);
      }
      if (atual.length) sessoes.push(atual);
      if (!sessoes.length) throw new Error("Log do Uno sem amostras válidas.");

      // Escolhe a sessão mais longa com variação de PWM (ou a mais longa no geral)
      let melhorIdx = 0;
      let melhorScore = -1;
      for (let s = 0; s < sessoes.length; ++s) {
        const rows = sessoes[s];
        let uMin = Infinity, uMax = -Infinity;
        for (let k = 0; k < rows.length; ++k) {
          if (rows[k][1] === 0) continue;
          const u = rows[k][5];
          if (u < uMin) uMin = u;
          if (u > uMax) uMax = u;
        }
        const temDegrau = (uMax - uMin) > 1e-6 ? 1e9 : 0;
        const score = temDegrau + rows.length;
        if (score > melhorScore) {
          melhorScore = score;
          melhorIdx = s;
        }
      }
      const ext = extrairDeSessao(sessoes[melhorIdx]);
      if (ext.u.length < 6) throw new Error("Sessão do Uno com menos de 6 amostras válidas.");
      const formato = sessoes.length > 1
        ? `log Uno (sessão ${melhorIdx + 1} de ${sessoes.length}, 8 colunas)`
        : "log Uno (8 colunas)";
      return { t: ext.t, u: ext.u, y: ext.y, Ts: ext.Ts, nLinhas: ext.u.length, formato };
    }

    // Formato genérico CSV/TSV (2 colunas: u,y ou 3 colunas: t,u,y)
    let sep = ",";
    let virgulaDecimal = false;
    if (tabCountSample > 0) {
      sep = "\t";
      virgulaDecimal = true;
    } else if (semiCountSample > 0) {
      sep = ";";
      virgulaDecimal = true;
    } else if (commaCountSample > 0) {
      sep = ",";
      virgulaDecimal = false;
    } else {
      sep = null; // espaços múltiplos
      virgulaDecimal = sampleLine.indexOf(",") >= 0 && sampleLine.indexOf(".") < 0;
    }

    const splitLinha = l => (sep ? l.split(sep) : l.split(/\s+/));
    const primToks = splitLinha(primeiraLinha);
    const temCabecalho = primToks.some(tok => !Number.isFinite(parseNumero(tok, virgulaDecimal)));

    let colT = -1, colU = 0, colY = 1;
    let tempoEmMs = false;
    const ncols = temCabecalho && segundaLinha ? splitLinha(segundaLinha).length : primToks.length;

    if (temCabecalho) {
      const names = primToks.map(s => s.trim().toLowerCase());
      const findIdx = re => names.findIndex(h => re.test(h));
      const it = findIdx(/^(t|t_s|t_ms|tempo|tempo_s|tempo_ms|time|time_s|time_ms|segundos|seg)(\b|[\s_(])/);
      const iu = findIdx(/^(u|pwm|pwm_pct|duty|entrada|input|comando|degrau|step)(\b|[\s_(])/);
      const iy = findIdx(/^(y|rpm|vel|velocidade|saida|saída|output|medida|leitura)(\b|[\s_(])/);
      if (iu >= 0 && iy >= 0) {
        colU = iu;
        colY = iy;
        colT = it;
      } else if (ncols >= 3) {
        colT = 0; colU = 1; colY = 2;
      } else {
        colT = -1; colU = 0; colY = 1;
      }
      if (colT >= 0 && /(ms|\(ms\)|mili)/.test(names[colT] || "")) tempoEmMs = true;
    } else if (ncols >= 3) {
      colT = 0; colU = 1; colY = 2;
    } else if (ncols === 2) {
      colT = -1; colU = 0; colY = 1;
    } else {
      throw new Error("Formato não reconhecido: esperado 2 colunas (u, y), 3 colunas (t, u, y) ou log do Uno (8 colunas).");
    }

    const startLine = temCabecalho ? idxPrimeira + 1 : idxPrimeira;
    const t = [];
    const u = [];
    const y = [];
    const maxCol = Math.max(colT, colU, colY);

    for (let i = startLine; i < linhas.length; ++i) {
      const l = linhas[i].trim();
      if (!l || l[0] === "#" || l.startsWith("//")) continue;
      const parts = splitLinha(l);
      if (parts.length <= maxCol) continue;
      const vu = parseNumero(parts[colU], virgulaDecimal);
      const vy = parseNumero(parts[colY], virgulaDecimal);
      if (!Number.isFinite(vu) || !Number.isFinite(vy)) continue;
      if (colT >= 0) {
        const vt = parseNumero(parts[colT], virgulaDecimal);
        if (!Number.isFinite(vt)) continue;
        t.push(tempoEmMs ? vt / 1000 : vt);
      }
      u.push(vu);
      y.push(vy);
    }

    if (u.length < 6) {
      throw new Error("Planilha sem dados numéricos suficientes (mínimo 6 linhas válidas).");
    }

    let Ts = tsDef;
    if (colT >= 0) {
      const dts = [];
      const passoAmostra = Math.max(1, Math.floor(t.length / 2000));
      for (let i = 1; i < t.length; i += passoAmostra) {
        const dt = t[i] - t[i - 1];
        if (dt > 1e-9 && dt < 3600) dts.push(dt);
      }
      if (dts.length) Ts = Math.round(mediana(dts) * 1e6) / 1e6;
      if (!(Ts > 0)) Ts = tsDef;
    } else {
      for (let i = 0; i < u.length; ++i) t.push(i * Ts);
    }

    const sepNome = sep === "\t" ? "TSV" : sep === ";" ? "CSV (;)" : sep === "," ? "CSV (,)" : "texto";
    const formato = `${sepNome} ${colT >= 0 ? "3 colunas (t, u, y)" : "2 colunas (u, y)"}`;
    return { t, u, y, Ts, nLinhas: u.length, formato };
  }

  // ---------------------------------------------------------------------------
  // Pré-processamento: remoção de zeros espúrios e decimação por média de blocos
  // ---------------------------------------------------------------------------
  function removerZerosEspurios(u, y) {
    const n = y.length;
    const out = y.slice();
    let seenPos = false;
    let substituidos = 0;
    let i = 0;
    while (i < n) {
      if (y[i] > 1e-9) {
        seenPos = true;
        ++i;
        continue;
      }
      if (seenPos && u[i] > 0 && Math.abs(y[i]) <= 1e-9) {
        const ini = i;
        while (i < n && u[i] > 0 && Math.abs(y[i]) <= 1e-9) ++i;
        const fim = i; // exclusivo
        const runLen = fim - ini;
        if (runLen <= 120) {
          // Procura último positivo antes e primeiro positivo depois
          const prevIdx = ini - 1;
          const nextIdx = fim < n && y[fim] > 1e-9 ? fim : -1;
          // Se a amostra imediatamente adjacente for borda parcial (<65% da anterior), usa a anterior
          const yPrev = prevIdx >= 1 && y[prevIdx - 1] > 1e-9 && y[prevIdx] < 0.65 * y[prevIdx - 1]
            ? y[prevIdx - 1] : y[prevIdx];
          const yNext = nextIdx >= 0
            ? (nextIdx + 1 < n && y[nextIdx + 1] > 1e-9 && y[nextIdx] < 0.65 * y[nextIdx + 1] ? y[nextIdx + 1] : y[nextIdx])
            : yPrev;
          for (let k = ini; k < fim; ++k) {
            const frac = (k - ini + 1) / (runLen + 1);
            out[k] = yPrev + frac * (yNext - yPrev);
            ++substituidos;
          }
        }
      } else {
        ++i;
      }
    }
    return { out, substituidos };
  }

  function decimarBlocos(tArr, uArr, yRawArr, yFiltArr, M) {
    const nBlocos = Math.floor(uArr.length / M);
    const tOut = new Array(nBlocos);
    const uOut = new Array(nBlocos);
    const yExpOut = new Array(nBlocos);
    const yFiltOut = new Array(nBlocos);
    const invM = 1 / M;
    for (let b = 0; b < nBlocos; ++b) {
      const base = b * M;
      let su = 0, sye = 0, syf = 0;
      for (let k = 0; k < M; ++k) {
        const idx = base + k;
        su += uArr[idx];
        sye += yRawArr[idx];
        syf += yFiltArr[idx];
      }
      tOut[b] = 0.5 * (tArr[base] + tArr[base + M - 1]);
      uOut[b] = su * invM;
      yExpOut[b] = sye * invM;
      yFiltOut[b] = syf * invM;
    }
    return { t: tOut, u: uOut, yExp: yExpOut, yFilt: yFiltOut };
  }

  // ---------------------------------------------------------------------------
  // Ponto de operação, FOPDT equivalente e PI discreto SIMC
  // ---------------------------------------------------------------------------
  function estimarPontoOperacao(u, y) {
    const n = u.length;
    let uMin = Infinity, uMax = -Infinity;
    for (let i = 0; i < n; ++i) {
      if (u[i] < uMin) uMin = u[i];
      if (u[i] > uMax) uMax = u[i];
    }
    const tol = Math.max(1e-6, 0.02 * (uMax - uMin));
    const uInit = u[0];
    let L0 = 1;
    while (L0 < n && Math.abs(u[L0] - uInit) <= tol) ++L0;

    let u0, y0;
    if (L0 >= 6) {
      // Descarta os primeiros 20% do patamar inicial (eventual partida do repouso)
      const ini = Math.floor(L0 * 0.2);
      u0 = media(u, ini, L0);
      y0 = media(y, ini, L0);
    } else if (L0 >= 2) {
      u0 = media(u, 0, L0);
      y0 = media(y, 0, L0);
    } else {
      u0 = u[0];
      y0 = y[0];
    }
    return { u0, y0, uMin, uMax };
  }

  function extrairFOPDT(a, b, nk, Ts, ganhoDC, polos, uMin, uMax, y0) {
    const uSpan = uMax - uMin;
    const low = y0;
    const high = y0 + ganhoDC * uSpan;
    if (!Number.isFinite(ganhoDC) || Math.abs(ganhoDC) < 1e-12) {
      return { K: ganhoDC, tau: 0, L: 0, low, high, span: high - low };
    }

    // Caso exato de 1ª ordem com polo real positivo: inversão ZOH exata
    if (a.length === 1 && b.length === 1 && polos.length === 1 && polos[0].im === 0 && polos[0].re > 1e-6 && polos[0].re < 0.9999) {
      const tau = Math.max(0.02, -Ts / Math.log(polos[0].re));
      const L = Math.max(0, (nk - 1) * Ts);
      return { K: ganhoDC, tau, L, low, high, span: high - low };
    }

    // Simula resposta ao degrau unitário de G(z)
    let maxMag = 0;
    for (let i = 0; i < polos.length; ++i) if (polos[i].mag > maxMag) maxMag = polos[i].mag;
    const tauDom = maxMag > 0.05 && maxMag < 0.999 ? -Ts / Math.log(maxMag) : Ts * 5;
    const nStep = clamp(Math.ceil((12 * tauDom) / Ts) + nk + 20, 120, 4000);
    const uStep = new Float64Array(nStep);
    uStep.fill(1);
    const s = simularModelo(a, b, nk, uStep);

    let tau = Math.max(Ts, tauDom);
    let L = Math.max(0, (nk - 1) * Ts);

    if (s) {
      const invK = 1 / ganhoDC;
      let t28 = -1, t63 = -1;
      let prev = 0;
      let maxAbsNorm = 0;
      for (let k = 1; k < nStep; ++k) {
        const cur = s[k] * invK;
        if (Math.abs(cur) > maxAbsNorm) maxAbsNorm = Math.abs(cur);
        const tPrev = (k - 1) * Ts;
        if (t28 < 0 && prev < 0.283469 && cur >= 0.283469) {
          t28 = tPrev + ((0.283469 - prev) / (cur - prev)) * Ts;
        }
        if (t63 < 0 && prev < 0.632121 && cur >= 0.632121) {
          t63 = tPrev + ((0.632121 - prev) / (cur - prev)) * Ts;
        }
        prev = cur;
      }
      const tauCross = t28 > 0 && t63 > t28 + 1e-6 ? 1.5 * (t63 - t28) : -1;
      // Só aceita cruzamento se não for resposta diferenciadora extrema (overshoot > 300%) nem sub-amostra
      if (tauCross >= 0.25 * Ts && maxAbsNorm < 3.0) {
        tau = tauCross;
        L = Math.max(0, t63 - tau);
      } else {
        // Fallback pelo método da área do degrau / polo dominante
        let area = 0;
        for (let k = 0; k < nStep; ++k) area += clamp(1 - s[k] * invK, -0.5, 1.5) * Ts;
        area = clamp(area, Math.max(0.05, 0.5 * Ts), 30);
        L = clamp(Math.max((nk - 1) * Ts, 0.15 * area), 0, 0.5 * area);
        tau = Math.max(0.02, 0.25 * Ts, area - L);
      }
    }
    return { K: ganhoDC, tau: Math.max(0.02, tau), L, low, high, span: high - low };
  }

  function calcularPIZ(fopdt, tauFiltro = 0, tsControle = 0.02) {
    const dt = Number.isFinite(tsControle) && tsControle > 0 ? tsControle : 0.02;
    const tauF = Number.isFinite(tauFiltro) && tauFiltro > 0 ? tauFiltro : 0;
    const K = fopdt.K;
    const tau = fopdt.tau;
    const L = Math.max(0, fopdt.L || 0);
    if (!(K > 0) || !(tau > 0) || !Number.isFinite(K) || !Number.isFinite(tau)) {
      return { kp: null, ki: null, Ti: null, lambda: null, Ts: dt, tauFiltro: tauF, q0: null, q1: null, cz: "—", valido: false };
    }
    let lambda, kp, Ti;
    if (tauF > 0) {
      // Regra da metade de Skogestad (idêntica ao firmware Modo 2 / modelos.js)
      const tFast = Math.min(tau, tauF);
      const tSlow = Math.max(tau, tauF);
      const tauEq = tSlow + 0.5 * tFast;
      const lagEq = L + 0.5 * tFast;
      lambda = Math.max(1.2, 2.0 * tauEq, 3.0 * lagEq, 10.0 * dt);
      kp = tauEq / (K * (lambda + lagEq));
      Ti = Math.min(tauEq, 4.0 * (lambda + lagEq));
    } else {
      lambda = Math.max(tau, 3.0 * L, 10.0 * dt);
      kp = tau / (K * (lambda + L));
      Ti = Math.min(tau, 4.0 * (lambda + L));
    }
    const ki = kp / Ti;
    const q0 = kp + ki * dt;
    const q1 = -kp;
    const cz = `C(z) = (${fmtCoef(q0, 5)} − ${fmtCoef(Math.abs(q1), 5)}·z⁻¹) / (1 − z⁻¹)`;
    return { kp, ki, Ti, lambda, Ts: dt, tauFiltro: tauF, q0, q1, cz, valido: Number.isFinite(ki) && ki > 0 };
  }

  // ---------------------------------------------------------------------------
  // Formatações simbólicas: G(z) em z⁻¹, G(z) em z e equação a diferenças
  // ---------------------------------------------------------------------------
  function formatarEquacoes(a, b, nk, u0, y0) {
    const na = a.length;
    const nb = b.length;
    const d = nk - 1;

    // 1) Potências negativas (z⁻¹)
    const numInvTermos = [];
    for (let j = 0; j < nb; ++j) numInvTermos.push({ coef: b[j], varStr: "z" + supNeg(j + 1) });
    const denInvTermos = [{ coef: 1, varStr: "" }];
    for (let i = 0; i < na; ++i) denInvTermos.push({ coef: a[i], varStr: "z" + supNeg(i + 1) });
    const numInv = formatarPolinomio(numInvTermos);
    const denInv = formatarPolinomio(denInvTermos);
    const atrasoStr = d > 0 ? " · z" + supNeg(d) : "";
    const gzInv = `G(z) = (${numInv}) / (${denInv})${atrasoStr}`;

    // 2) Potências positivas (z)
    const numPosTermos = [];
    for (let j = 0; j < nb; ++j) {
      const exp = na - 1 - j;
      numPosTermos.push({ coef: b[j], varStr: exp > 0 ? "z" + supPos(exp) : "" });
    }
    const denPosTermos = [{ coef: 1, varStr: "z" + supPos(na) }];
    for (let i = 0; i < na; ++i) {
      const exp = na - 1 - i;
      denPosTermos.push({ coef: a[i], varStr: exp > 0 ? "z" + supPos(exp) : "" });
    }
    const numPos = formatarPolinomio(numPosTermos);
    const denPos = formatarPolinomio(denPosTermos);
    const gzPos = `G(z) = (${numPos}) / (${denPos})${atrasoStr}`;

    // 3) Equação a diferenças no domínio do tempo discreto
    const diffTermos = [];
    for (let i = 0; i < na; ++i) {
      diffTermos.push({ coef: -a[i], varStr: `y[k−${i + 1}]` });
    }
    for (let j = 0; j < nb; ++j) {
      diffTermos.push({ coef: b[j], varStr: `u[k−${nk + j}]` });
    }
    const sumA = a.reduce((s, v) => s + v, 0);
    const sumB = b.reduce((s, v) => s + v, 0);
    const constTerm = y0 * (1 + sumA) - u0 * sumB;
    if (Math.abs(constTerm) > 1e-4) {
      diffTermos.push({ coef: constTerm, varStr: "" });
    }
    const eqDiff = "y[k] = " + formatarPolinomio(diffTermos);

    return { gzInv, gzPos, eqDiff };
  }

  // ---------------------------------------------------------------------------
  // API 3: identificar(u, y, opts)
  // ---------------------------------------------------------------------------
  function identificar(uIn, yIn, opts = {}) {
    if (!Array.isArray(uIn) || !Array.isArray(yIn) || uIn.length !== yIn.length || uIn.length < 6) {
      throw new Error("Vetores u e y inválidos ou curtos demais (mínimo 6 amostras).");
    }
    const nBruto = uIn.length;
    const na = clamp(Math.round(Number(opts.na) || 1), 1, 3);
    const nbRaw = opts.nb == null || opts.nb === "" || opts.nb === "auto" || opts.nb === "igual" ? na : Number(opts.nb);
    const nb = clamp(Math.round(nbRaw) || na, 1, na);
    const nkOpt = opts.nk == null || opts.nk === "" || opts.nk === "auto" ? "auto" : Math.max(1, Math.round(Number(opts.nk)));
    const TsOrig = Number.isFinite(Number(opts.Ts)) && Number(opts.Ts) > 0 ? Number(opts.Ts) : 0.02;
    const preFiltro = opts.preFiltro || "auto";
    const tauFiltro = Number.isFinite(Number(opts.tauFiltro)) && Number(opts.tauFiltro) > 0 ? Number(opts.tauFiltro) : 0;
    const tsControle = Number.isFinite(Number(opts.tsControle)) && Number(opts.tsControle) > 0 ? Number(opts.tsControle) : 0.02;

    // Verifica excitação em u e mede taxa de quedas espúrias a 0 RPM (após partida)
    let uMinRaw = Infinity, uMaxRaw = -Infinity;
    let seenPos = false, nActive = 0, nDropZeros = 0;
    for (let i = 0; i < nBruto; ++i) {
      const ui = uIn[i], yi = yIn[i];
      if (ui < uMinRaw) uMinRaw = ui;
      if (ui > uMaxRaw) uMaxRaw = ui;
      if (yi > 1e-9) seenPos = true;
      if (ui > 0) {
        ++nActive;
        if (seenPos && Math.abs(yi) <= 1e-9) ++nDropZeros;
      }
    }
    if (uMaxRaw - uMinRaw < 1e-9) {
      throw new Error("A entrada u é constante — é necessário um degrau ou variação de PWM para identificar G(z).");
    }
    const fracZeros = nActive > 0 ? nDropZeros / nActive : 0;

    // Vetor de tempo base
    const tBruto = Array.isArray(opts.t) && opts.t.length === nBruto
      ? opts.t.slice()
      : Array.from({ length: nBruto }, (_, i) => i * TsOrig);

    // Pré-filtro
    const avisos = [];
    let yPre = yIn.slice();
    if (preFiltro === "mediana5") {
      yPre = mediana5(yIn);
    } else if (preFiltro === "sem_zeros") {
      const mAntes = media(yIn);
      const { out, substituidos } = removerZerosEspurios(uIn, yIn);
      yPre = out;
      if (substituidos > 0) {
        const mDepois = media(yPre);
        avisos.push(
          `Pré-filtro 'sem_zeros' substituiu ${substituidos} quedas a 0 RPM (média subiu de ${mAntes.toFixed(1)} para ${mDepois.toFixed(1)} — atenção: ganho/faixa acima da média bruta medida pelo Uno).`
        );
      }
    }

    // Decimação por média de blocos (preserva ganho DC!)
    let tsAlvoNum = null;
    if (typeof opts.tsAlvo === "number" && Number.isFinite(opts.tsAlvo) && opts.tsAlvo > 0) {
      tsAlvoNum = opts.tsAlvo;
    } else if (typeof opts.tsAlvo === "string" && opts.tsAlvo !== "nativo" && opts.tsAlvo !== "auto" && opts.tsAlvo !== "") {
      const parsed = Number(opts.tsAlvo);
      if (Number.isFinite(parsed) && parsed > 0) tsAlvoNum = parsed;
    }

    let tsEff = TsOrig;
    if (tsAlvoNum != null) {
      tsEff = Math.max(TsOrig, tsAlvoNum);
    } else if (preFiltro === "auto" && fracZeros > 0.05) {
      tsEff = Math.max(TsOrig, 0.20);
      avisos.push(
        `Detectados ${(fracZeros * 100).toFixed(1)}% de quedas a 0 RPM com comando ativo: aplicada decimação por média em blocos (Ts = ${tsEff.toFixed(2)} s) preservando o ganho DC.`
      );
    }

    let t = tBruto;
    let u = uIn.slice();
    let yExp = yIn.slice();
    let yFilt = yPre;
    let Ts = TsOrig;

    if (tsEff > TsOrig * 1.25) {
      let M = Math.max(1, Math.round(tsEff / TsOrig));
      const minBlocos = Math.max(20, na + nb + 10);
      if (Math.floor(nBruto / M) < minBlocos) {
        M = Math.max(1, Math.floor(nBruto / minBlocos));
      }
      if (M > 1) {
        const dec = decimarBlocos(tBruto, uIn, yIn, yPre, M);
        t = dec.t;
        u = dec.u;
        yExp = dec.yExp;
        yFilt = dec.yFilt;
        Ts = Math.round(TsOrig * M * 1e6) / 1e6;
      }
    }

    const N = u.length;
    if (N < na + nb + 4) {
      throw new Error(`Amostras insuficientes após decimação (${N}) para ordem na=${na}, nb=${nb}.`);
    }

    // Remoção do ponto de operação (u0, y0)
    const { u0, y0, uMin, uMax } = estimarPontoOperacao(u, yFilt);
    const du = new Float64Array(N);
    const dy = new Float64Array(N);
    for (let i = 0; i < N; ++i) {
      du[i] = u[i] - u0;
      dy[i] = yFilt[i] - y0;
    }

    // Busca de atraso nk (ou nk fixo)
    let melhorNk = 1;
    let melhorEst = null;

    if (nkOpt === "auto") {
      const nkMax = Math.min(12, Math.max(1, Math.floor(N / 10)));
      if (N > 600) {
        // Pré-seleção rápida via ARX em todos os nk, depois refinamento OE completo nos melhores + nk=1
        const cands = [];
        for (let nk = 1; nk <= nkMax; ++nk) {
          const r = estimarParaNk(du, dy, na, nb, nk, true, false);
          if (r) cands.push({ nk, sse: r.sse });
        }
        cands.sort((x, y) => x.sse - y.sse);
        const setNk = new Set([1]);
        const nTop = N > 5000 ? 2 : 3;
        for (let i = 0; i < Math.min(nTop, cands.length); ++i) setNk.add(cands[i].nk);
        for (const nk of setNk) {
          const est = estimarParaNk(du, dy, na, nb, nk, false, false);
          if (est && (!melhorEst || est.sse < melhorEst.sse * 0.9999)) {
            melhorEst = est;
            melhorNk = nk;
          }
        }
      } else {
        for (let nk = 1; nk <= nkMax; ++nk) {
          const est = estimarParaNk(du, dy, na, nb, nk, false, false);
          if (est && (!melhorEst || est.sse < melhorEst.sse * 0.9999)) {
            melhorEst = est;
            melhorNk = nk;
          }
        }
      }
      // Uma tentativa extra de semente estável suave apenas no melhor nk (se erro ainda alto)
      const estSeed = estimarParaNk(du, dy, na, nb, melhorNk, false, true);
      if (estSeed && (!melhorEst || estSeed.sse < melhorEst.sse * 0.9999)) {
        melhorEst = estSeed;
      }
    } else {
      melhorNk = Math.min(nkOpt, Math.max(1, N - na - nb - 2));
      melhorEst = estimarParaNk(du, dy, na, nb, melhorNk, false, true);
    }

    if (!melhorEst || !melhorEst.ySim) {
      throw new Error(`Não foi possível ajustar modelo estável de ${na}ª ordem aos dados.`);
    }

    const a = melhorEst.a;
    const b = melhorEst.b;
    const nk = melhorNk;
    const dySim = melhorEst.ySim;
    const ySim = new Array(N);
    for (let i = 0; i < N; ++i) ySim[i] = y0 + dySim[i];

    // Polos, zeros e estabilidade
    const polos = raizesPolinomio([1, ...a], Ts);
    const zeros = nb > 1 ? raizesPolinomio(b, Ts) : [];
    const estavel = polos.every(p => p.mag < 1.0);

    // Ganho DC
    const denDC = 1 + a.reduce((s, v) => s + v, 0);
    const numDC = b.reduce((s, v) => s + v, 0);
    const ganhoDC = Math.abs(denDC) > 1e-12 ? numDC / denDC : NaN;

    // Métricas padrão MATLAB (comparando ySim com yFilt)
    const yMean = media(yFilt);
    let sse = 0, sst = 0;
    for (let i = 0; i < N; ++i) {
      const e = yFilt[i] - ySim[i];
      sse += e * e;
      const d = yFilt[i] - yMean;
      sst += d * d;
    }
    const mse = sse / N;
    const rmse = Math.sqrt(mse);
    const fitPct = sst > 1e-12 ? 100 * (1 - Math.sqrt(sse / sst)) : (sse < 1e-12 ? 100 : 0);
    const r2 = sst > 1e-12 ? 1 - sse / sst : 1;
    const kParams = na + nb;
    const logMse = Math.log(Math.max(mse, 1e-18));
    const aic = N * logMse + 2 * kParams;
    const bic = N * logMse + kParams * Math.log(N);

    const { gzInv, gzPos, eqDiff } = formatarEquacoes(a, b, nk, u0, y0);
    const fopdt = extrairFOPDT(a, b, nk, Ts, ganhoDC, polos, uMin, uMax, y0);
    const piZ = calcularPIZ(fopdt, tauFiltro, tsControle);

    if (!estavel) avisos.push("Atenção: o modelo identificado ficou no limite de estabilidade.");
    if (Number.isFinite(ganhoDC) && ganhoDC <= 0) {
      avisos.push("Atenção: ganho DC não positivo — verifique excitação e degradação durante o ensaio.");
    }

    return {
      na, nb, nk, Ts,
      u0, y0, uMin, uMax,
      a, b,
      arxA: melhorEst.arxA || null,
      arxB: melhorEst.arxB || null,
      arxSse: Number.isFinite(melhorEst.arxSse) ? melhorEst.arxSse : null,
      numDC, denDC, sse, sst, mse,
      polos, zeros, estavel, ganhoDC,
      fitPct, rmse, r2, aic, bic,
      yExp, yFilt, ySim, u, t,
      eqDiff, gzInv, gzPos,
      fopdt, piZ,
      nAmostrasBrutas: nBruto,
      nAmostrasUsadas: N,
      aviso: avisos.join(" ")
    };
  }

  // ---------------------------------------------------------------------------
  // API 4: compararOrdens(u, y, opts)
  // ---------------------------------------------------------------------------
  function compararOrdens(u, y, opts = {}) {
    const o = opts || {};
    const nbFixo = o.nb === 1 || o.nb === "1";
    const modelos = [1, 2, 3].map(na => {
      const subOpts = { ...o, na, nb: nbFixo ? 1 : na };
      return identificar(u, y, subOpts);
    });

    // Estima sinal empírico do ganho DC a partir dos dados para não escolher diferenciador espúrio
    const uM = media(u), yM = media(y);
    let covUY = 0, varU = 0;
    for (let i = 0; i < u.length; ++i) {
      const du = u[i] - uM;
      covUY += du * (y[i] - yM);
      varU += du * du;
    }
    const ganhoEmp = varU > 1e-12 ? covUY / varU : 0;

    const estaveis = [0, 1, 2].filter(i => modelos[i].estavel && Number.isFinite(modelos[i].bic));
    // Se a correlação empírica entrada-saída é positiva, prioriza modelos com ganho DC fisicamente positivo
    const coerentes = ganhoEmp > 1e-3
      ? estaveis.filter(i => Number.isFinite(modelos[i].ganhoDC) && modelos[i].ganhoDC >= 0.25 * ganhoEmp)
      : estaveis;
    const candidatos = coerentes.length ? coerentes : estaveis;

    let melhorIndice = 0;
    if (candidatos.length) {
      melhorIndice = candidatos[0];
      for (let k = 1; k < candidatos.length; ++k) {
        const idx = candidatos[k];
        if (modelos[idx].bic < modelos[melhorIndice].bic) melhorIndice = idx;
      }
      // Regra de parcimônia: prefere ordem menor se a diferença de FIT% for < 0.5%
      for (let k = 0; k < candidatos.length; ++k) {
        const idx = candidatos[k];
        if (idx < melhorIndice && (modelos[melhorIndice].fitPct - modelos[idx].fitPct) < 0.5) {
          melhorIndice = idx;
          break;
        }
      }
    } else {
      for (let i = 1; i < 3; ++i) {
        if (modelos[i].rmse < modelos[melhorIndice].rmse) melhorIndice = i;
      }
    }

    return { modelos, melhorIndice, melhor: modelos[melhorIndice] };
  }

  // ---------------------------------------------------------------------------
  // API 5: gerarSintetico(ordem, Ts = 0.02)
  // ---------------------------------------------------------------------------
  function criarRng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function gaussRng(rng) {
    const u1 = Math.max(1e-12, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  // Exponencial de matriz 4x4 por série de Taylor (discretização ZOH exata para 3ª ordem)
  function expm4(M) {
    const I = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
    const mul = (A, B) => {
      const C = [[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]];
      for (let i = 0; i < 4; ++i)
        for (let k = 0; k < 4; ++k) {
          const aik = A[i][k];
          if (aik === 0) continue;
          for (let j = 0; j < 4; ++j) C[i][j] += aik * B[k][j];
        }
      return C;
    };
    let res = I.map(r => r.slice());
    let term = I.map(r => r.slice());
    for (let k = 1; k <= 16; ++k) {
      term = mul(term, M);
      for (let i = 0; i < 4; ++i)
        for (let j = 0; j < 4; ++j) {
          term[i][j] /= k;
          res[i][j] += term[i][j];
        }
    }
    return res;
  }

  function gerarSintetico(ordem, Ts = 0.02) {
    const ord = clamp(Math.round(Number(ordem) || 1), 1, 3);
    const dt = Number.isFinite(Number(Ts)) && Number(Ts) > 0 ? Number(Ts) : 0.02;
    const N = 800;
    const rng = criarRng(1007 * ord + 42);

    // Excitação rica (patamar inicial estável + degrau duplo + sequência PRBS multinível)
    // Faixa 5..15% PWM compatível com a bancada Uno
    const u0 = 5.0;
    const y0 = 40.0;
    const K = 2.5;
    const t = new Array(N);
    const u = new Array(N);
    const niveis = [5, 10, 15, 8, 15, 5, 12, 15, 7, 14, 5, 11];
    for (let k = 0; k < N; ++k) {
      t[k] = Number((k * dt).toFixed(6));
      if (k < 60) u[k] = 5;
      else if (k < 210) u[k] = 15;
      else if (k < 340) u[k] = 8;
      else if (k < 460) u[k] = 15;
      else {
        const bloco = Math.floor((k - 460) / 30);
        u[k] = niveis[bloco % niveis.length];
      }
    }
    const du = new Float64Array(N);
    for (let k = 0; k < N; ++k) du[k] = u[k] - u0;

    let nome, descricao, dyClean, polosReais, sigmaRuido;

    if (ord === 1) {
      const tau = 0.45;
      const p1 = Math.exp(-dt / tau);
      const a = [-p1];
      const b = [K * (1 - p1)];
      dyClean = simularModelo(a, b, 1, du);
      polosReais = [anotarRaiz(p1, 0, dt)];
      sigmaRuido = 0.12;
      nome = "Demo 1ª ordem (polo real)";
      descricao = `Planta de 1ª ordem ZOH: K=${K} RPM/%, τ=${tau} s (p=${p1.toFixed(4)} em Ts=${dt} s).`;
    } else if (ord === 2) {
      const zeta = 0.35;
      const wn = 4.0;
      const sigma = zeta * wn;
      const wd = wn * Math.sqrt(1 - zeta * zeta);
      const r = Math.exp(-sigma * dt);
      const th = wd * dt;
      const a = [-2 * r * Math.cos(th), r * r];
      const b1 = K * (1 - r * (Math.cos(th) + (sigma / wd) * Math.sin(th)));
      const b2 = K * (r * r + r * ((sigma / wd) * Math.sin(th) - Math.cos(th)));
      const b = [b1, b2];
      dyClean = simularModelo(a, b, 1, du);
      polosReais = [
        anotarRaiz(r * Math.cos(th), r * Math.sin(th), dt),
        anotarRaiz(r * Math.cos(th), -r * Math.sin(th), dt)
      ];
      sigmaRuido = 0.12;
      nome = "Demo 2ª ordem (subamortecida)";
      descricao = `Planta de 2ª ordem ZOH: K=${K} RPM/%, ζ=${zeta}, ωn=${wn} rad/s (Ts=${dt} s).`;
    } else {
      // 3ª ordem: polo real p1 = 0.92 (em Ts=0.02 -> s1 = ln(0.92)/0.02) + par complexo ζ=0.30, ωn=6 rad/s
      const s1 = Math.log(0.92) / 0.02; // -4.1691 rad/s
      const p1 = Math.exp(s1 * dt);
      const zeta = 0.30;
      const wn = 6.0;
      const sigma = zeta * wn;
      const wd = wn * Math.sqrt(1 - zeta * zeta);
      const r = Math.exp(-sigma * dt);
      const th = wd * dt;

      // Cascata contínua em espaço de estados:
      // dx1/dt = (-s1)*(-x1) + (-s1)*u  => x1' = s1*x1 - s1*u  (ganho DC = 1)
      // dx2/dt = x3
      // dx3/dt = -wn^2*x2 - 2*sigma*x3 + K*wn^2*x1  (saída y = x2, ganho DC = K)
      const M = [
        [s1 * dt, 0, 0, -s1 * dt],
        [0, 0, dt, 0],
        [K * wn * wn * dt, -wn * wn * dt, -2 * sigma * dt, 0],
        [0, 0, 0, 0]
      ];
      const E = expm4(M);
      dyClean = new Float64Array(N);
      let x1 = 0, x2 = 0, x3 = 0;
      for (let k = 0; k < N; ++k) {
        dyClean[k] = x2;
        const uk = du[k];
        const nx1 = E[0][0] * x1 + E[0][1] * x2 + E[0][2] * x3 + E[0][3] * uk;
        const nx2 = E[1][0] * x1 + E[1][1] * x2 + E[1][2] * x3 + E[1][3] * uk;
        const nx3 = E[2][0] * x1 + E[2][1] * x2 + E[2][2] * x3 + E[2][3] * uk;
        x1 = nx1; x2 = nx2; x3 = nx3;
      }
      polosReais = [
        anotarRaiz(r * Math.cos(th), r * Math.sin(th), dt),
        anotarRaiz(r * Math.cos(th), -r * Math.sin(th), dt),
        anotarRaiz(p1, 0, dt)
      ];
      polosReais.sort((x, y) => (y.mag - x.mag) || (y.im - x.im));
      sigmaRuido = 0.08;
      nome = "Demo 3ª ordem (real + par complexo)";
      descricao = `Planta de 3ª ordem ZOH: K=${K} RPM/%, p1=${p1.toFixed(4)} + par complexo ζ=${zeta}, ωn=${wn} rad/s (Ts=${dt} s).`;
    }

    const y = new Array(N);
    for (let k = 0; k < N; ++k) {
      y[k] = Number((y0 + dyClean[k] + sigmaRuido * gaussRng(rng)).toFixed(4));
    }
    return { nome, descricao, Ts: dt, t, u, y, polosReais };
  }

  // ---------------------------------------------------------------------------
  // API 6: paraJSONDominioZ(res, meta) — formato v3 compatível com modelos.js
  // ---------------------------------------------------------------------------
  function paraJSONDominioZ(res, meta = {}) {
    if (!res || !res.fopdt) throw new Error("Resultado de identificação inválido.");
    const m = meta || {};
    const f = res.fopdt;
    const pi = res.piZ || {};
    const basePct = m.base ?? (Number.isFinite(res.u0) ? arred(res.u0, 5) : null);
    const spanRpm = f.high - f.low;
    const stepCalc = Number.isFinite(f.K) && Math.abs(f.K) > 1e-9 ? spanRpm / f.K : null;
    const stepPct = m.step ?? (Number.isFinite(stepCalc) && stepCalc > 0 ? arred(stepCalc, 5) : null);
    const relRms = Math.abs(spanRpm) > 1e-6 ? res.rmse / Math.abs(spanRpm) : null;
    const atrasoFt = f.L > 0 ? `·e^(−${fmtCoef(f.L, 4)}s)` : "";
    const ftStr = `G(s) = ${fmtCoef(f.K, 4)}${atrasoFt} / (${fmtCoef(f.tau, 4)}s + 1)`;

    return {
      formato: "bancada-motor-uno/modelo",
      versao: 3,
      nome: m.nome || `Modelo Z (${res.na}ª ordem)`,
      descricao: m.descricao || `Identificação no domínio Z: na=${res.na}, nb=${res.nb}, nk=${res.nk}, Ts=${res.Ts} s, FIT=${res.fitPct.toFixed(1)}%.`,
      criadoEm: m.criadoEm || new Date().toISOString(),
      origem: m.origem || "identificação domínio Z",
      dominio_z: {
        ordem_polos_na: res.na,
        ordem_zeros_nb: res.nb,
        atraso_amostras_nk: res.nk,
        Ts_s: arred(res.Ts, 7),
        u0: arred(res.u0, 6),
        y0: arred(res.y0, 6),
        a: res.a.map(v => arred(v, 7)),
        b: res.b.map(v => arred(v, 7)),
        polos: res.polos.map(p => ({
          re: arred(p.re, 6),
          im: arred(p.im, 6),
          mag: arred(p.mag, 6),
          zeta: p.zeta == null ? null : arred(p.zeta, 5),
          wn_rad_s: p.wn == null ? null : arred(p.wn, 5)
        })),
        zeros: res.zeros.map(z => ({
          re: arred(z.re, 6),
          im: arred(z.im, 6),
          mag: arred(z.mag, 6)
        })),
        estavel: res.estavel,
        ganho_dc: arred(res.ganhoDC, 7),
        G_z_inv: res.gzInv,
        G_z: res.gzPos,
        equacao_diferencas: res.eqDiff,
        fit_pct: arred(res.fitPct, 5),
        rmse: arred(res.rmse, 5),
        r2: arred(res.r2, 5),
        aic: arred(res.aic, 6),
        bic: arred(res.bic, 6),
        amostras_brutas: res.nAmostrasBrutas,
        amostras_usadas: res.nAmostrasUsadas
      },
      controlador_z: {
        tipo: "PI discreto",
        Ts_s: arred(pi.Ts, 6),
        tau_filtro_s: arred(pi.tauFiltro, 5),
        q0: arred(pi.q0, 7),
        q1: arred(pi.q1, 7),
        C_z: pi.cz || "—"
      },
      planta: {
        tipo: `primeira ordem equivalente (de G(z) ${res.na}ª ordem)`,
        funcaoTransferencia: ftStr,
        K_rpm_por_pct: arred(f.K, 7),
        tau_s: arred(f.tau, 7),
        L_s: arred(f.L, 7),
        entrada: "duty do PWM em pontos percentuais",
        saida: "RPM do eixo do encoder"
      },
      faixa: {
        rpm_min: arred(f.low, 7),
        rpm_max: arred(f.high, 7),
        pwm_min_pct: basePct,
        pwm_max_pct: basePct != null && stepPct != null ? arred(basePct + stepPct, 5) : null
      },
      controlador: {
        tipo: "PI",
        sintonia: pi.tauFiltro > 0 ? "SIMC com filtro digital (Skogestad)" : "Padrão do firmware (SIMC)",
        Kp_pct_por_rpm: arred(pi.kp, 7),
        Ki_pct_por_rpm_s: arred(pi.ki, 7),
        Ti_s: arred(pi.Ti, 5),
        lambda_s: arred(pi.lambda, 5)
      },
      qualidade: {
        erro_rms_subida: arred(relRms, 4),
        erro_rms_retorno: null,
        fit_pct_dominio_z: arred(res.fitPct, 4),
        rmse_dominio_z: arred(res.rmse, 4),
        r2: arred(res.r2, 4),
        bic: arred(res.bic, 6),
        nota: "Modelo identificado no domínio Z; equivalente FOPDT exportado para compatibilidade direta com o Uno."
      },
      ensaio: {
        base_pct: basePct,
        degrau_pct: stepPct,
        pulsos_por_volta: m.ppr ?? null,
        amostragem_ms: m.amostraMs ?? Math.round((pi.Ts || 0.02) * 1000),
        rpm_maxima: m.maxRpm ?? null,
        modo_operacao: m.modoOp ?? null
      },
      operacao: { rpm_favoritas: [] },
      uso: "Painel da bancada → Importar JSON → Enviar ao Uno (ou usar os coeficientes de dominio_z no MATLAB/Python)."
    };
  }

  const api = {
    extrairDeSessao,
    parseCSVExterno,
    identificar,
    compararOrdens,
    gerarSintetico,
    paraJSONDominioZ,
    raizesPolinomio,
    simularModelo
  };

  const root = typeof window !== "undefined" ? window : globalThis;
  root.IdentificacaoZ = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
