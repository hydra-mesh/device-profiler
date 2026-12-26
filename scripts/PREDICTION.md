# Does JavaScript throughput predict other work?

After building, run `taskset -c 4 npm run test:prediction` on Linux with Node 24
and the three Playwright engines installed. Choose one allowed CPU. The script
pins by inheritance and checks the available parallelism. Keep
`reports/prediction.json` for raw rows, browser versions, bundle SHA-256 and
evaluation. A second run overwrites it.

Each browser starts fresh for training and again for testing. Discard three
warmups per session. Each of ten blocks contains five competing CPU demands
in rotated order, with a different starting offset for testing. A Node worker
spins for 0, 25, 50, 75 or 100% of each 40 ms period. The OS schedules the
worker and browser on the same logical CPU. The worker reports cumulative
thread CPU time once per period, so individual shares have boundary error.
The report averages the shares by demand. A continuously runnable competitor
can still leave half the CPU to the browser.

After each quick profile with storage and GPU disabled, rotate the order of
three independent tasks. Check eight 96 × 96 matrix products by checksum,
24 Web Crypto SHA-256 digests of a fixed 1 MiB buffer against Node, and four
gzip streams by decompressing and hashing each output outside the timed span.
The buffer repeats 251 byte values and is highly compressible. Browser API
overhead is part of the task. Matrix rates count products/s, other rates MiB/s.

Fit each browser and workload separately, using the median measured JS rate
from each profile, including flagged measurements. Exclude unavailable rates
from all three models equally. The baseline always predicts the training
median task throughput. Proportional prediction multiplies the JS rate by
the median training ratio of task throughput to JS rate. The linear model
uses least squares with an intercept and clips negative predictions to zero.
Use the training mean for a constant predictor. Score only the second session.
Error is the sum of absolute prediction errors divided by the sum of observed
throughputs (WAPE). Lower is better. A passing script checks task correctness
and coverage, without assuming that prediction must succeed.

## Local results

Debian 13 VM, EPYC 9V74, Node 24.22.3, Chromium 161.0.8219.4, Firefox
162.0.1 and Playwright WebKit 27.2. Other tests ran on different logical
CPUs on the same VM. The CPU quota, caches and host scheduling were shared.
No GPU tasks, hardware comparisons, shipping Safari or production jobs.

Median JS throughput in millions of elements/s by competing demand, test
session only. Each cell has 8–10 measured profiles. At 100% demand the worker
consumed 39–45% of the CPU. Short measurements and the scheduler can obscure
even the direction of a single step.

| Engine | 0% | 25% | 50% | 75% | 100% | Measured / 50 | Without warnings |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium | 1134 | 1291 | 1070 | 816 | 533 | 50 | 27 |
| Firefox | 557 | 524 | 504 | 374 | 278 | 47 | 32 |
| WebKit | 1180 | 996 | 655 | 382 | 699 | 45 | 26 |

All 300 workload triples passed verification. JS was available for 143
training and 142 test profiles. The other 15 reported timer-resolution.
The table reports test WAPE in percent, averaging the nine rows equally.

| Browser | Task | Historical median | Proportional | Linear |
| --- | --- | ---: | ---: | ---: |
| Chromium | Matrix | 44.5 | 52.1 | 50.8 |
| Chromium | SHA-256 | 38.4 | 43.6 | 38.1 |
| Chromium | gzip | 30.1 | 54.1 | 33.9 |
| Firefox | Matrix | 34.9 | 29.7 | 32.5 |
| Firefox | SHA-256 | 37.4 | 38.2 | 33.6 |
| Firefox | gzip | 40.1 | 36.1 | 36.9 |
| WebKit | Matrix | 28.0 | 48.6 | 27.0 |
| WebKit | SHA-256 | 31.6 | 54.1 | 29.1 |
| WebKit | gzip | 36.8 | 59.3 | 33.0 |
| Mean | | 35.8 | 46.2 | 35.0 |

As a sensitivity check, resample ten five-demand blocks with replacement
independently per browser and phase, refitting on each draw. Over 2,000 draws,
the central 95% of linear minus baseline errors ranged from −3.4 to +1.9
percentage points. Proportional minus baseline ranged from +5.2 to +18.5.
These ranges describe sampling variation within this experiment only.

Among 33 overlapping pairs within test blocks where one JS score was 1.8–2.2
times the other, median throughput ratios were 1.09 for matrix, 1.57 for
SHA-256 and 1.18 for gzip. The pairs share observations. There is little
support here for doubling an allocation based on this score alone. Measure
the intended task on representative devices before choosing a scheduling rule.
