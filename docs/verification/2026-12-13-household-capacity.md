# Household capacity check, December 13, 2026

Baseline commit `6c5bf5d`. The updated server queues requests before synchronous session creation and batches eligibility reads. The two-child test case uses 4 eligibility statements instead of 92. The query-count tests cover 15 and 150 chores, with separate coverage for cooldowns and rotation.

## Method

The client used HTTP over loopback against one Uvicorn process pinned to two separate CPU cores on a Ryzen 5 6600H host. Each run created a disposable SQLite WAL database on local SSD. The fixture included 1,000 households with one parent and two children each, 15 chores per household and 100 ledger entries per child. Requests used real sessions and CSRF tokens. No live database or payment processor participated.

A dashboard visit concurrently requested children, pending submissions and balances, then requested both children's eligible chores concurrently. Latencies include all five HTTP calls. The mixed API test cycled through children, pending submissions, balances, one child's eligible chores and a synthetic bonus write. One mixed operation is a single HTTP request.

## Continuous demand

For each row, the listed number of clients started another operation immediately after completion for seven seconds, except the single-client sample which ran for five seconds. The rate includes time to finish in-flight work. All requests succeeded in both runs.

| Operation | Clients | Before per second | After per second | Before p95 | After p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Dashboard | 1 | 24.10 | 43.38 | 50 ms | 29 ms |
| Dashboard | 3 | 20.93 | 39.43 | 197 ms | 103 ms |
| Dashboard | 6 | 18.75 | 36.03 | 425 ms | 250 ms |
| Dashboard | 12 | 19.05 | 35.39 | 798 ms | 437 ms |
| Mixed API | 4 | 159.69 | 227.32 | 56 ms | 26 ms |
| Mixed API | 12 | 123.78 | 189.57 | 230 ms | 103 ms |
| Mixed API | 24 | 124.14 | 187.37 | 374 ms | 204 ms |

## Traffic with household history

These runs also seeded 60 prior completions and one pending submission per household. Each of three bursts opened 30 dashboards simultaneously using fresh HTTP connections. All 90 baseline visits hit the seven-second client timeout. All 90 updated visits succeeded. The bursts finished in 1.08, 1.22 and 1.11 seconds.

The mixed-visit scenarios added session and module loading to 15% of visits, and sign-in, approval, submission or bonus creation to another 20%, evenly split between those actions. Every visit included the dashboard. The client randomized start times using the same seed for both versions.

| Mixed visits per second | Visits in 15 seconds | Before p95 | After p95 |
| ---: | ---: | ---: | ---: |
| 4 | 60 | 407 ms | 150 ms |
| 8 | 120 | 891 ms | 160 ms |
| 12 | 180 | 356 ms | 170 ms |
| 16 | 240 | 869 ms | 243 ms |

All 600 mixed visits succeeded in both runs. The short windows make latency sensitive to how sign-ins and other requests cluster together.

## Staggered use

Each synthetic user made two mixed visits over a minute, one randomly timed in each 30-second window. The client used distinct households. For 150 users all 300 visits succeeded in both runs. The median fell from 46 to 26 ms and p95 fell from 163 to 132 ms. A subsequent simultaneous 30-dashboard burst went from 30 timeouts to 30 successes in 0.95 seconds.

At 300 users the updated server completed 600 of 600 visits with a median of 32 ms, p95 of 154 ms and p99 of 221 ms. The original run had no 300-user sample.

These short local tests measure the API. They exclude browser rendering, public network and TLS latency, shared VPS contention, media transfers, heavy imports and external payment calls. Staggered users are distinct from simultaneous requests. Use these measurements to compare this workload. Production capacity requires measurement on the target host.
