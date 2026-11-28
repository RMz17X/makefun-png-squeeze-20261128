# makefun-png-squeeze-20261128

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/RMz17X/makefun-png-squeeze-20261128/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/RMz17X/makefun-png-squeeze-20261128/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG compressor (Node 22, standard library only) that rewrites each 1280×720 RGBA screenshot as the smallest valid PNG it can. One `main.ts`, no dependencies, deterministic: two runs write byte-identical files.

How it wins bytes:

- **Colour-type reduction.** ≤256 distinct colours → palette (colour type 3) with tRNS; all-grey → grey (type 0) or grey+alpha (type 4); opaque colour → RGB (type 2); only true RGBA stays type 6.
- **Luminance-ordered palette.** Palette entries are ordered by luminance, not by frequency — neighbouring colours get neighbouring indices, so Sub and Paeth residuals stay small. A frequency order is a trap on photo-like images: two adjacent grey levels can land 200 indices apart and the filters explode (on the practice grey set: 187 KB → 113 KB from this alone).
- **Filter search by real deflate size.** Four whole-image filterings are nominated — per-row minimum-sum, per-row minimum-entropy, all-None, all-Paeth — and each is deflated for real at zlib level 9 (memLevel 9) under both the filtered and default strategies. The smallest wins; the heuristics only nominate. Entropy beats minimum-sum on noisy rows, where minimum-sum rewards filters that make many small residuals but spread the bytes.
- **Everything a pure function of the input.** No clock, no environment, no randomness.

Practice set (the kit's own scorer): **693,624** — house baseline fixed-paeth 1.0.0 scores 420,399 on the same set. All 8 instances answered, 13.1 s for the whole set (budget 60 s).

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=n83vnd8x&utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
