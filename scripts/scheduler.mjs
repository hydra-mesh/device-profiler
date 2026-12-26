/** Only finite positive scores and observations carry scheduling information. */
function usable(value) {
  return Number.isFinite(value) && value > 0;
}

/** Express each decimal score on a shared integer scale so remainder ties are exact. */
function integerWeights(weights) {
  const decimals = Array.from(weights, value => {
    if (!usable(value)) return null;
    const [digits, exponent] = value.toExponential().split('e');
    const significant = digits.replace('.', '');
    return { coefficient: BigInt(significant), power: Number(exponent) - significant.length + 1 };
  });
  const base = decimals.reduce((min, d) => d ? Math.min(min, d.power) : min, Infinity);
  // Doubling the scale also preserves the midpoint of two median candidates.
  const scaled = decimals.map(d => d && 2n * d.coefficient * 10n ** BigInt(d.power - base));
  const known = scaled.filter(Boolean).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const mid = Math.floor(known.length / 2);
  const fallback = !known.length ? 1n : known.length % 2 ? known[mid] : (known[mid - 1] + known[mid]) / 2n;
  return scaled.map(value => value ?? fallback);
}

/** Split whole units by largest remainder, breaking ties in worker index order. */
export function allocate(total, weights) {
  if (!Number.isSafeInteger(total) || total < 0) throw new RangeError('Expected a nonnegative safe integer total');
  if (!Array.isArray(weights)) throw new TypeError('Expected an array of worker scores');
  if (total && !weights.length) throw new RangeError('Work requires at least one worker');
  const scores = integerWeights(weights);
  const sum = scores.reduce((a, b) => a + b, 0n);
  const numerators = scores.map(score => score * BigInt(total));
  const shares = numerators.map(value => Number(value / sum));
  const remaining = total - shares.reduce((a, b) => a + b, 0);
  const order = numerators.map((value, index) => ({ index, fraction: value % sum }));
  order.sort((a, b) => a.fraction === b.fraction ? a.index - b.index : a.fraction > b.fraction ? -1 : 1);
  for (let i = 0; i < remaining; i++) shares[order[i].index]++;
  return shares;
}

/** Learn throughput for one task type while retaining a stable worker index per device. */
export class Scheduler {
  #scores;
  #rates;
  #started = false;

  /** Snapshot the initial scores so subsequent caller edits cannot change the prior. */
  constructor(scores) {
    if (!Array.isArray(scores)) throw new TypeError('Expected an array of worker scores');
    if (!scores.length) throw new RangeError('Expected at least one worker');
    this.#scores = [...scores];
    this.#rates = Array(scores.length).fill(null);
  }

  /** Use scores until rates arrive, then compare only rates in the same units. */
  allocate(total) {
    const shares = allocate(total, this.#rates.some(usable) ? this.#rates : this.#scores);
    if (this.#started && total >= shares.length) {
      // Preserve proportional shares unless a worker would be starved of new evidence.
      for (let i = 0; i < shares.length; i++) {
        if (shares[i]) continue;
        const donor = shares.reduce((best, n, j) => n > shares[best] ? j : best, 0);
        shares[donor]--;
        shares[i]++;
      }
    }
    this.#started = true;
    return shares;
  }

  /** Accept completed units per millisecond, giving the latest usable batch 70% weight. */
  observe(index, units, elapsedMs) {
    if (!Number.isInteger(index) || index < 0 || index >= this.#rates.length) return;
    if (!usable(units) || !usable(elapsedMs)) return;
    const rate = units / elapsedMs;
    if (!usable(rate)) return;
    const prior = this.#rates[index];
    this.#rates[index] = prior === null ? rate : prior + 0.7 * (rate - prior);
  }
}
