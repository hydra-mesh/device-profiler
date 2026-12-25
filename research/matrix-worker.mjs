import { jsMatmul } from 'candidate-matmul';

const n = 96;
const a = Float64Array.from({ length: n * n }, (_, index) => (index % 17) / 17);
const b = Float64Array.from({ length: n * n }, (_, index) => (index % 19) / 19);
await jsMatmul.run(n, a, b);
globalThis.onmessage = async () => {
  const sums = [];
  for (let index = 0; index < 6; index++) sums.push((await jsMatmul.run(n, a, b)).sample);
  if (!sums.every(value => Number.isFinite(value) && value === sums[0] && value > 0)) {
    throw new Error('Matrix output validation failed');
  }
  globalThis.postMessage(sums[0]);
};
globalThis.postMessage('ready');
