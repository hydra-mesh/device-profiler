/** Summarize independent trials, using nearest ranks and sample standard deviation. */
export function summarize(values) {
  const count = values.length;
  if (!count) return { count };
  const sorted = [...values].sort((a, b) => a - b);
  const rank = q => sorted[Math.ceil(q * count) - 1];
  const median = (rank(0.5) + sorted[Math.floor(count / 2)]) / 2;
  // Summing identical decimal rates can move their mean by one ULP and fabricate variance.
  const mean = sorted[0] === sorted[count - 1] ? sorted[0] : values.reduce((a, b) => a + b, 0) / count;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / (count - 1);
  const sd = count > 1 ? Math.sqrt(variance) : null;
  return { count, median, mean, sd, cv: sd !== null && mean > 0 ? sd / mean : null,
    p05: rank(0.05), p95: rank(0.95), p99: rank(0.99) };
}

/** Pearson correlation on complete pairs only. Constant series have no correlation. */
export function correlation(pairs) {
  const count = pairs.length;
  const x = summarize(pairs.map(pair => pair[0]));
  const y = summarize(pairs.map(pair => pair[1]));
  const sum = pairs.reduce((s, [a, b]) => s + (a - x.mean) * (b - y.mean), 0);
  if (!x.sd || !y.sd) return { count, r: null };
  const r = sum / ((count - 1) * x.sd * y.sd);
  // Rounding at perfect correlation can push the quotient just outside [-1, 1].
  return { count, r: Math.max(-1, Math.min(1, r)) };
}
