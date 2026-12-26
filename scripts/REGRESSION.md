# Comparing profiler revisions

Use a full Git checkout with the listed commits, Node 24, `npm ci`, Chromium
(`npx playwright install --with-deps chromium` on Linux), and Git and tar on PATH.
Run the following on an otherwise idle Linux host where CPU 2 is available.

```sh
taskset -c 2 node scripts/regression.mjs 100 b9a518a 2c6d0f1 98e2b55 ab8de2e
```

Omit `taskset -c 2` to run without affinity. Only supply trusted refs.
The script builds each Git archive separately with the local dependencies
and requires byte-identical lockfiles. It leaves the checkout build alone.
Keep `reports/regression.json` before rerunning. It contains full commit IDs,
bundle sizes, raw ordered observations, summaries and paired latency differences
(current revision minus preceding revision in the same round).

Each revision gets three warmups and 100 measured profiles by default.
The first revision in each round rotates to reduce bias from ordering and drift.
One Chromium page loads the modules separately, with WebGPU disabled. All runs
use quick mode, 4 MiB cap and 12 s deadline. Checks cover CPU (16 KiB),
memory (2 MiB), OPFS (256 KiB with cleanup), unavailable GPU and consistency
of the reported medians. A missing rate must have reason `timer-resolution`.
Incomplete means one or two valid samples. Summary statistics exclude warmups
and missing rates. Inspect per-metric counts, median, sample SD, CV, p05, p95
and p99. A successful exit confirms the invariants, without setting a speed
threshold for other hosts.

The inputs and kernels are fixed. The number of internal rounds is adaptive.
Benchmark v2 repeats a qualifying warmup before accepting the batch size, so
compare the cost of a complete call and sample quality across versions.
Keep rates from different benchmark versions separate.

## Local results

Debian 13 VM, AMD EPYC 9V74, Node 24.22.3, Playwright 1.66.1, Chromium
161.0.8219.4. The command above took 122 seconds for browser measurements.
Other tests ran on separate cores on the same VM, so shared CPU quota, caches
and storage can affect timing. No GPU work ran.

| Revision | Benchmark | Bundle bytes | Median ms | p95 ms | Median paired change ms | JS missing | JS incomplete | JS rate CV |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| b9a518a | 1 | 14570 | 229.1 | 349.1 | — | 1 | 70 | 38.5% |
| 2c6d0f1 | 1 | 15902 | 234.1 | 449.2 | +2.0 | 2 | 77 | 40.5% |
| 98e2b55 | 2 | 16011 | 287.1 | 484.6 | +57.1 | 0 | 0 | 24.6% |
| ab8de2e | 2 | 16505 | 301.3 | 541.5 | +8.8 | 0 | 0 | 27.2% |

All 400 measured calls completed with OPFS cleanup. The v2 calibration
change cost time in 87 of 100 pairs while increasing full JS series from
21 to 100 out of 100. Every non-JS rate had three samples except one
incomplete SIMD series at ab8de2e.

The final revision had a higher p95. It was slower in 58 of 100 pairs,
with paired p05 to p95 changes from −111 to +228 ms. No worker kernel
or storage workload changed between those v2 builds. Visibility listeners
were added and the monitor and GPU paths changed, though neither monitoring
nor GPU execution ran here. The data cannot isolate a cause for the tail
increase. Repeat on a dedicated host before inferring a regression.
