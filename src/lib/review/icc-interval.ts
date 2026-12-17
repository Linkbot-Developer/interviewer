/** The analytic 95% interval for ICC(A,1) from ANOVA mean squares (McGraw & Wong 1996, case 2A). */

function logGamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const k of c) ser += k / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

function betaContinuedFraction(x: number, a: number, b: number): number {
  const tiny = 1e-30;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  return h;
}

/** Regularised incomplete beta I_x(a, b). */
function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betaContinuedFraction(x, a, b)) / a : 1 - (front * betaContinuedFraction(1 - x, b, a)) / b;
}

const fCdf = (f: number, d1: number, d2: number) => incompleteBeta((d1 * f) / (d1 * f + d2), d1 / 2, d2 / 2);

/** The value of the F distribution whose CDF is p, by bisection. */
function fQuantile(p: number, d1: number, d2: number): number {
  let lo = 0;
  let hi = 1;
  while (fCdf(hi, d1, d2) < p && hi < 1e12) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (fCdf(mid, d1, d2) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** ICC(A,1) and its 95% interval from the ANOVA mean squares of n targets and k raters. */
export function iccInterval(ms: { n: number; k: number; msr: number; msc: number; mse: number }): { estimate: number; low: number; high: number } | null {
  const { n, k, msr, msc, mse } = ms;
  if (n < 3 || !(mse > 0)) return null;
  const r = (msr - mse) / (msr + (k - 1) * mse + (k * (msc - mse)) / n);
  if (!Number.isFinite(r) || r >= 1) return null;
  const a = (k * r) / (n * (1 - r));
  const b = 1 + (k * r * (n - 1)) / (n * (1 - r));
  const v = (a * msc + b * mse) ** 2 / ((a * msc) ** 2 / (k - 1) + (b * mse) ** 2 / ((n - 1) * (k - 1)));
  if (!Number.isFinite(v) || v <= 0) return null;
  const fl = fQuantile(0.975, n - 1, v);
  const fu = fQuantile(0.975, v, n - 1);
  const low = (n * (msr - fl * mse)) / (fl * (k * msc + (k * n - k - n) * mse) + n * msr);
  const high = (n * (fu * msr - mse)) / (k * msc + (k * n - k - n) * mse + n * fu * msr);
  return { estimate: r, low, high };
}
