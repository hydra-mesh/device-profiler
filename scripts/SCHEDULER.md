# Adaptive batch scheduling prototype

The experiment lives in the checkout, outside the published package. Use one
scheduler per task type and a stable worker order. A unit should represent
roughly equal work across rows. The caller owns dispatch, cancellation, retries
and deciding when to remove an offline worker.

```js
import { Scheduler } from './scripts/scheduler.mjs';

const scheduler = new Scheduler([800, 400, null]);
const first = scheduler.allocate(90); // [40, 20, 30]
scheduler.observe(0, first[0], 200);  // worker index, completed units, elapsed ms
scheduler.observe(1, first[1], 50);
scheduler.observe(2, first[2], 150);
const next = scheduler.allocate(100); // [25, 50, 25]
```

Initialize with the median JS elements/s from each profile. Missing or invalid
scores use the median of the usable scores. If none are available, split evenly.
Allocate integer units by largest remainder with stable ties. After the first
round, distribute at least one unit per worker when the batch permits it.
The first valid response replaces the score with task-specific units/ms.
Once learning starts, use the median observed rate for unknown workers to
avoid mixing unlike units. Further updates weight the latest observation 70%
and the prior estimate 30%. This is a fixed heuristic. Invalid observations
are ignored. A missing response does not retire a worker. For small batches
some workers can remain unobserved, and a slow worker can hold up the barrier.

## Run locally

Use Node 24, Linux with taskset and at least three allowed logical CPUs,
`npm ci`, and `npx playwright install --with-deps chromium firefox webkit`.
Run `npm run test:unit` for deterministic allocation and feedback checks.
Run `npm run test:scheduler` for the live comparison on CPUs 0,1,2.
To select different CPUs or a different number of blocks use, for example,

```sh
node scripts/scheduler-live.mjs 6 2,3,4
node scripts/scheduler-summary.mjs
```

Use multiples of six to balance policy order. A run overwrites
`reports/scheduler-live.json` and `reports/scheduler-summary.json`.
Each engine has its own persistent dedicated worker. All three execute
concurrently. Each block starts with fresh public profiles, shared by every
policy and both conditions. Workloads receive two warmup rounds. All policies
process the same IDs in eight successive batches, waiting for all workers
after each batch. The first adaptive batch matches the fixed profile split.

- **P** uses only the profile scores throughout.
- **A** starts with P and updates from observed dispatch-to-result time.
- **E** divides the work equally across the three engines.

Rotate through all six policy orders. Alternate the order of the two conditions.
In the load-change condition, a competing dedicated worker starts on one browser
after four batches and stops at the end of that policy. Rotate the target browser
by block. The ordinary condition has no deliberate competition.

Each batch contains 96 products of 96 × 96 matrices, 120 SHA-256 digests of
1 MiB inputs, or 48 gzip round trips of 256 KiB followed by hashing. Compare
every returned result with an independent checksum or Node digest. Measure the
whole batch from allocation through validation and learning in Node. Include
the cold first allocation. Exclude shared profiling, warmups and load setup.
Waiting is the fraction of total parallel slot time between each response and
the last response, using dispatch-to-result wall times. It excludes validation
and learning. It cannot measure physical CPU utilization.

## Replay against historical measurements

After the [prediction experiment](PREDICTION.md), run
`npm run test:scheduler-replay`. This reads `reports/prediction.json` and
writes `reports/scheduler-replay.json`. Align the three engines by test index
and requested contention. Simulate 120 units per round for 50 rounds per
task, with linear throughput, no network cost and a common completion barrier.
These are serially recorded traces used as virtual devices. The live gzip
round trip includes decompression and verification, while replay uses the
earlier compression-only timing. Compare policies within each experiment.

On the original prediction traces, simulated total seconds were

| Task | Profile | Adaptive | Equal | Historical task median |
| --- | ---: | ---: | ---: | ---: |
| matrix | 16.57 | 15.16 | 14.57 | 14.36 |
| hash | 8.30 | 8.09 | 7.82 | 7.68 |
| gzip | 69.26 | 33.06 | 59.52 | 32.29 |

Historical per-task medians from the training session won on each of these
traces. Equal splitting also beat adaptation on matrix and hash. Short-lived
slowdowns can make the latest rate misleading. In one matrix round Firefox
dropped from 444 to 96 products/s after receiving 58 units. Adaptive completion
took 602 ms against 270 ms for the profile split. Keep task history when it
exists and evaluate any changes on fresh workloads.

## Initial live run

On one shared Debian 13 VM (AMD EPYC 9V74, Node 24.22.3), Chromium 161,
Firefox 162 and Playwright WebKit 27.2 ran on logical CPUs 0, 1 and 2.
Each row sums six paired comparisons of eight batches. Times in seconds
include the first adaptive batch. Wins count comparisons against P.

| Task | Extra load after batch 4 | P | A | E | A wins |
| --- | --- | ---: | ---: | ---: | ---: |
| matrix | no | 3.75 | 3.07 | 4.14 | 6/6 |
| matrix | yes | 4.89 | 3.65 | 5.29 | 6/6 |
| hash | no | 4.57 | 3.95 | 4.57 | 4/6 |
| hash | yes | 5.75 | 4.33 | 5.37 | 5/6 |
| gzip | no | 10.19 | 6.62 | 9.62 | 6/6 |
| gzip | yes | 11.90 | 8.73 | 9.31 | 5/6 |

The adaptive split won 32 of 36 pairs in this run. Re-run with rotated
CPU assignments and inspect the paired ratios as well as total elapsed time.
The initial run stopped load workers at policy completion. The script also
caps their lifetime at 90 seconds as a safeguard. Timing depends on browser
scheduling and other VM activity. The experiment covers homogeneous work at
a barrier, without remote network transfers, device churn or physical GPUs.
