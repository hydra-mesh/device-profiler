/** Independent fixed-size JS matrix proxy. Check the sum via column sums times row sums. */
export function matrix() {
  const n = 96;
  const a = Float64Array.from({ length: n * n }, (_, i) => i % 17);
  const b = Float64Array.from({ length: n * n }, (_, i) => i % 19);
  const c = new Float64Array(n * n);
  let expected = 0;
  for (let k = 0; k < n; k++) {
    let col = 0, row = 0;
    for (let i = 0; i < n; i++) { col += a[i * n + k]; row += b[k * n + i]; }
    expected += col * row;
  }
  const start = performance.now();
  let checksum = 0;
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        let v = 0;
        for (let k = 0; k < n; k++) v += a[i * n + k] * b[k * n + j];
        c[i * n + j] = v;
      }
    }
    checksum += c.reduce((sum, value) => sum + value, 0);
  }
  const ms = performance.now() - start;
  if (checksum !== expected * 8) throw Error('Matrix checksum');
  return ms > 0 ? 8000 / ms : null;
}
