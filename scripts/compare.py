"""Compare a generated spread with the template pixel by pixel.

Usage: python scripts/compare.py out/A/check-2026-w07.png [kalendář.gif] [out/A/diff.png]

Prints how many pixels differ (per region) and writes a diff image:
faded template in the background, red = ink only in the template, blue = ink only in ours.
"""
import sys
from PIL import Image, ImageChops

ours_path = sys.argv[1]
tmpl_path = sys.argv[2] if len(sys.argv) > 2 else "kalendář.gif"
diff_path = sys.argv[3] if len(sys.argv) > 3 else ours_path.rsplit(".", 1)[0] + "-diff.png"

ours = Image.open(ours_path).convert("L")
tmpl = Image.open(tmpl_path).convert("L")
assert ours.size == tmpl.size, f"size differs: {ours.size} vs {tmpl.size}"
W, H = tmpl.size

REGIONS = {"left week": (8, 92, 576, 794), "photo frame": (576, 88, 1286, 798), "right week": (1286, 92, 1858, 794)}
TH = 96  # grey-level difference counted as "different"

diff = ImageChops.difference(ours, tmpl)
dp = diff.load(); op = ours.load(); tp = tmpl.load()
total = sum(1 for y in range(H) for x in range(W) if dp[x, y] > TH)
print(f"pixels differing by >{TH} grey levels: {total} of {W*H} ({100*total/(W*H):.3f} %)")
for name, (x0, y0, x1, y1) in REGIONS.items():
    n = sum(1 for y in range(y0, y1) for x in range(x0, x1) if dp[x, y] > TH)
    print(f"  {name:12s}: {n}")

vis = Image.new("RGB", (W, H))
vp = vis.load()
for y in range(H):
    for x in range(W):
        t = tp[x, y]
        if dp[x, y] > TH:
            vp[x, y] = (230, 0, 0) if t < op[x, y] else (0, 90, 255)
        else:
            g = 255 - (255 - t) // 4
            vp[x, y] = (g, g, g)
vis.save(diff_path)
print("diff image:", diff_path)
