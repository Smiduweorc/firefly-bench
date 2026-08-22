# Firefly-Bench

Benchmark harness for [Firefly](https://github.com/Smiduweorc/Firefly)
(`firefly-limiter`): what a wrapped call costs, what it allocates, what it holds
open while nothing is happening, what the policies actually do when the
dependency is down, and what the same work costs through other libraries. The
`Benchmark` workflow runs all of it on a stock GitHub runner and publishes the
tables to the Actions log and the job summary.

## What this is, and what it is not

**It is a regression guard, not a competitive claim.** The budgets in
[`budgets.json`](budgets.json) are ceilings chosen here, by the same hands that
wrote the library, measured on hardware that belongs to the same person. A line
reading `ok 10.00 µs <= 22.00 µs` says one thing: nobody has pushed that number
past a line drawn in this repository. It is not evidence that 10.00 µs is fast,
and passing every budget is not an argument that anybody should use this
package.

**One benchmark here can support a comparative sentence, and it is
`comparison`.** It puts the same job through cockatiel, opossum, p-retry,
p-timeout and p-limit, on the same host, in the same process, and gates none of
it: another library getting faster is not a regression in this one. It is also
where Firefly loses, which is most of it: cockatiel is cheaper on four of the
five jobs, at 0.37x on a deadline, 0.42x on a bulkhead, 0.52x on the whole
stack and 0.75x on a breaker, and Firefly is ahead only on retry. Those rows
are in the table rather than in a footnote.

**The numbers are not portable.** Every timing figure belongs to the machine
that produced it. The workflow exists so that there is at least one host
everybody can see, on hardware nobody tuned.

## The six benchmarks

| Benchmark | The question it answers | Gated on |
| --- | --- | --- |
| `overhead` | What does a call cost with a policy around it, against the same call with nothing around it? | nanoseconds per call over the bare action, for a stack, a `Dependency`, a `Dependency` with every policy at once, and an HTTP transport |
| `allocation` | What does one call leave for the collector, and what does it leave behind for good? | bytes per call, bytes per attempt that was never made, heap growth over a million calls |
| `idle` | With the calls finished, what is still on the event loop? | timers and handles held |
| `startup` | What does a process pay to import it, before it has called anything? | import time, time to the first call, modules loaded, source bytes, runtime dependencies |
| `behaviour` | Under load and under failure, do the policies do what they say? | eleven metrics across nine scenarios |
| `comparison` | What does the same job cost through somebody else's library? | **nothing** |

The cost benchmarks call an action that is an already resolved promise, so
everything above the baseline is the policy and not the work.

## The one number worth arguing about

Every policy that does not arm a deadline costs between 150 and 260 nanoseconds
a call, or about a microsecond for a breaker counting a window of results. A
deadline costs about 10.5 µs, forty times the top of that band, and a
`Dependency` has one, so the deadline is most of what a wrapped call costs.
**For a network call that is noise. For an in-process hot path it is not**, and
the asymmetry is the thing to notice before adopting any of this.

`overhead` prints the breakdown rather than leaving it to be inferred. Two of
Node's own primitives account for nearly all of it, and the published build
measured here uses both:

- **`AbortSignal.any`**, for a signal that aborts when the caller does *or* when
  the policy gives up: about 3.4 µs, and the composite is registered with a
  `FinalizationRegistry`, so what it holds comes back on a turn of the event
  loop rather than from the collector. Forwarding the same link by hand is about
  470 ns and leaves nothing.
- **`controller.abort()` with no reason**, which builds a `DOMException` and
  captures a stack trace: about 3.9 µs, against about 720 ns for
  `abort(reason)`. An internal timer cancelled on every call pays this in full.

Between them they are about 6 µs of the 10.5. Both are measured in the `What a
deadline is made of` table, so the claim is re-runnable rather than asserted,
and the cheap equivalents are measured beside them.

## The behaviour scenarios

| Scenario | What happens | What is checked |
| --- | --- | --- |
| Thundering herd | 5,000 clients fail at the same moment and retry four times each | no more than 10% of the retries land in the same 100 ms |
| Circuit breaker | 5,000 calls over a minute to a dependency refusing everything | at least 98% of them never leave the process |
| Retry budget | 10,000 failing calls with three attempts each, against a budget of 0.2 | the dependency sees at most 1.25x its usual load |
| Coalescing | 1,000 callers ask for the same key while one request is in flight | one request, and every caller answered |
| Bulkhead | 400 callers arrive at once against 20 slots | the dependency never sees more than 20, and nobody waits past the queue timeout |
| Hedging | a dependency that answers in 20 ms except for 2% of calls, which take 800 ms | p99 at most half of the unhedged p99, for at most 5% more traffic |
| Deadlines | 1,000 calls to something that will not answer for ten seconds | every call abandoned within 50 ms of its deadline, and the work cancelled with it |
| Rate limit | 1,000 calls at once against a bucket of 100 refilling at 50/s | at most 150 requests in the first second, then the configured rate |
| Fallback | 1,000 calls to a dependency refusing everything, each with a substitute | no caller sees an error |

These are the benchmarks whose numbers mean something on any host: they run on
a virtual clock against a simulated upstream with every random draw seeded, so
a 30 second reset window and a five minute backoff schedule cost nothing but
promise scheduling, and the answers are exact rather than timing-dependent. The
whole suite answers in about three seconds.

## What was checked about the method

A harness that measures itself is worth as much as its method, so:

- **Allocation is measured one subject per process.** Measured in sequence, the
  same object read 115 B first and 788 B last: what grows is the harness, not
  the policy. Each figure now comes from a child that measures one thing. See
  [`lib/alloc-probe.ts`](lib/alloc-probe.ts).
- **Timing is not order-dependent**, which was checked rather than assumed:
  swapping the order of two libraries moved their medians by under 4%, so the
  cost tables and the comparison are measured in one process.
- **Timed batches yield to the event loop between samples.** A batch of calls is
  nothing but microtasks, and anything reclaimed through a `FinalizationRegistry`
  needs a turn of the loop; without the yield the next sample measures
  collection, and a long run exhausts the heap.
- **Cold starts get a process each**, because a module graph loads once and
  anything measuring import cost in-process is measuring a cache.

## Running it locally

```sh
npm ci
npm run bench             # all six, about two minutes
npm run bench:comparison  # or one at a time
```

The harness is TypeScript, run as it is: `node bench/overhead.ts`, no build
step and no loader between the measurement and the thing being measured. That
needs Node 22.18 or newer, which is what `engines` asks for; `.nvmrc` pins the
major.

It measures whatever `firefly-limiter` is installed. The lockfile pins the
harness's own tooling; the workflow installs the published version (or the one a
run was asked for) on top, so a release nobody re-locked still gets benchmarked.
To measure a working copy instead: `npm install --no-save ../firefly`.

| Env | Default | What it changes |
| --- | --- | --- |
| `ONLY` | all six | which benchmarks `npm run bench` runs |
| `ITERATIONS` | 20,000 | calls per timed sample |
| `SAMPLES` | 7, or 5 in `allocation` | samples per subject |
| `THROUGHPUT_CALLS` | 100,000 | calls per concurrent throughput sample |
| `ALLOC_ITERATIONS` | 20,000 | calls per allocation sample |
| `RETAINED_ROUNDS` / `RETAINED_CALLS` | 4 / 200,000 | rounds and calls per round in the retention probe |
| `STARTUP_SAMPLES` | 10 | cold processes per startup mode |
| `SCENARIO` | all nine | run one behaviour scenario by name |
| `BUDGETS` | `budgets.json` | the ceilings the job fails on |

Each benchmark writes `results/<name>.json` alongside its tables: the same
facts, sections and gates, for anything that wants to plot them. The workflow
uploads that directory as an artifact; locally it is ignored by git.

## About the budgets

They are ceilings, not targets, and they are deliberately loose: a benchmark
that goes red because a shared runner was busy teaches people to ignore it. They
are set from a measured median with room for hardware slower than whatever set
them, and they exist to catch something getting several times worse, not to
certify a number.

Changing one is a pull request with the measurement in it. Tightening one after
an improvement is the same. A budget nobody can meet is worse than no budget,
and a budget that has never failed has never been tested.
