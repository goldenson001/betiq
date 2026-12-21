# Extended historical benchmark

Pinned CC0 OpenFootball snapshot: https://github.com/openfootball/football.json/tree/254520874b77d916d77ce64888e7889963b4efc6

Same fixed prior-date-only method and rho −0.05 as the 2024/25 experiment. No parameter tuning, odds, ROI or AI claims. League availability differs, and each season has its own warmup. A model outperforming the baseline in one market does not establish profitable betting.

| Season | Leagues | Evaluated | 1X2 model/baseline | DNB model/baseline | BTTS model/baseline | HT/FT model/baseline |
|---|---:|---:|---:|---:|---:|---:|
| 2023/24 | 8 | 1951 | 50.33 / 42.49% | 68.77 / 58.12% | 54.84 / 53.87% | 31.64 / 25.78% |
| 2024/25 | 9 | 1777 | 47.38 / 42.15% | 64.43 / 57.40% | 55.32 / 54.81% | 28.87 / 26.86% |
| 2025/26 | 12 | 1910 | 49.16 / 43.25% | 66.24 / 58.62% | 54.82 / 55.76% | 31.43 / 28.59% |

Reproduce using the JSON files listed in each report’s source metadata: `DC_RHO=-0.05 bun run scripts/archive-benchmark.ts --start=2023-07-01 --end=2024-07-01 path/to/2023-24/*.json` (use only listed files). The new reports cover 5,638 evaluated fixtures combined with the original report. Baselines for several goal and joint markets beat the model; no automatic production changes.
