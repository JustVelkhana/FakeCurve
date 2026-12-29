"""Generate golden PRNG streams from real Python (NumPy + stdlib random)."""
import json
import os
import random
import numpy as np

SEEDS = [0, 1, 7, 23, 42, 43, 47, 51, 57, 77, 102, 553, 2026, 2027]
N = 250

out = {"seeds": SEEDS, "length": N, "generators": {}}

for gen_name in [
    "mt19937_randn",
    "mt19937_rand",
    "pcg64_normal",
    "pcg64_random",
    "pyrandom_gauss",
    "pyrandom_random",
]:
    out["generators"][gen_name] = {}

for s in SEEDS:
    out["generators"]["mt19937_randn"][str(s)] = np.random.RandomState(s).randn(N).tolist()
    out["generators"]["mt19937_rand"][str(s)] = np.random.RandomState(s).rand(N).tolist()
    out["generators"]["pcg64_normal"][str(s)] = np.random.default_rng(s).standard_normal(N).tolist()
    out["generators"]["pcg64_random"][str(s)] = np.random.default_rng(s).random(N).tolist()

    r1 = random.Random(s)
    out["generators"]["pyrandom_gauss"][str(s)] = [r1.gauss(0.0, 1.0) for _ in range(N)]
    r2 = random.Random(s)
    out["generators"]["pyrandom_random"][str(s)] = [r2.random() for _ in range(N)]

os.makedirs("tests/fixtures", exist_ok=True)
with open("tests/fixtures/prng_golden.json", "w", encoding="utf-8") as f:
    json.dump(out, f)

# Also inspect NumPy PCG64 initial state for seed 0 & 42 for reference!
for s in [0, 1, 7, 42]:
    st = np.random.default_rng(s).bit_generator.state["state"]
    print(f"PCG64 seed={s}: state={hex(st['state'])}, inc={hex(st['inc'])}")
print("Wrote tests/fixtures/prng_golden.json successfully.")
