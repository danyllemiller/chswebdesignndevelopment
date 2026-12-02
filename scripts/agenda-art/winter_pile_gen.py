#!/usr/bin/env python3
# Splits the snow that piles up out of images/agenda-backgrounds/winter.svg into winter-pile.svg, which
# admin/daily-agenda.html reads and animates (snow piles up on the boxes, the tree and the ground, then
# clears and piles up again), plus the tree's permanent light dusting of snow.
#   python3 scripts/agenda-art/winter_pile_gen.py .
# One-time split: it expects winter.svg with the snow still baked in (as of commit 46d6ef7d:
#   git show 46d6ef7d:images/agenda-backgrounds/winter.svg > images/agenda-backgrounds/winter.svg).
import re, math, random, sys
random.seed(1225)
REPO = sys.argv[1]
src = f'{REPO}/images/agenda-backgrounds/winter.svg'
s = open(src).read()

def nums(d):
    v = [float(x) for x in re.findall(r'-?\d+(?:\.\d+)?', d)]
    return v[0::2], v[1::2]
def bbox_of(ds, pad=8):
    xs, ys = [], []
    for d in ds:
        a, b = nums(d); xs += a; ys += b
    return min(xs) - pad, min(ys) - pad, max(xs) - min(xs) + 2 * pad, max(ys) - min(ys) + 2 * pad

pieces = []   # (kind, name, (x, y, w, h), inner svg)

# 1. per box: cap shadow, cap, icicles (in that order in winter.svg)
shadow_re = re.compile(r'<path d="([^"]+)" fill="#9fb9da" fill-opacity="\.35" transform="translate\(0,3\)" filter="url\(#soft\)"/>\n')
cap_re = re.compile(r'<path d="([^"]+)" fill="url\(#cap\)"/>\n')
ice_re = re.compile(r'<path d="(M[^"]+Z)" fill="#e6f3ff" fill-opacity="\.9"/>\n')
names = ['objective', 'standards', 'donow', 'tasks', 'schedule', 'quote']
for name in names:
    m1 = shadow_re.search(s); m2 = cap_re.search(s, m1.end())
    ices = []
    pos = m2.end()
    while True:
        m3 = ice_re.match(s, pos)
        if not m3: break
        ices.append(m3.group(1)); pos = m3.end()
    cap_d, shadow_d = m2.group(1), m1.group(1)
    bx = bbox_of([cap_d], pad=8)
    pieces.append(('cap', name, bx, f'<path d="{shadow_d}" fill="#9fb9da" fill-opacity=".35" transform="translate(0,3)"/><path d="{cap_d}" fill="url(#capP)"/>'))
    ib = bbox_of(ices, pad=3)
    pieces.append(('icicles', name, ib, ''.join(f'<path d="{d}" fill="#e6f3ff" fill-opacity=".9"/>' for d in ices)))
    s = s[:m1.start()] + s[m1.end():m2.start()] + s[pos:]
assert 'fill="url(#cap)"' not in s and 'fill="#e6f3ff"' not in s

# 2. holly: moves to the top layer so the growing caps never cover it
for m in re.finditer(r'<g transform="translate\(([\d.]+),([\d.]+)\) scale\(-1,1\)">.*?</g>\n', s):
    x, y = float(m.group(1)), float(m.group(2))
    pieces.append(('static', 'holly', (x - 44, y - 34, 88, 48), m.group(0).strip()))
s = re.sub(r'<g transform="translate\([\d.]+,[\d.]+\) scale\(-1,1\)">.*?</g>\n', '', s)

# 3. the snow drift along the bottom
dm = re.findall(r'<path d="(M0,1080[^"]+)" fill="#9fb9da" fill-opacity="\.4" transform="translate\(0,-4\)" filter="url\(#soft\)"/>\n<path d="(M0,1080[^"]+)" fill="url\(#drift\)"/>\n', s)
assert len(dm) == 1
ds, dd = dm[0]
xs, ys = nums(dd)
pieces.append(('drift', 'ground', (0, min(ys) - 8, 1920, 1080 - min(ys) + 8),
               f'<path d="{ds}" fill="#9fb9da" fill-opacity=".4" transform="translate(0,-4)"/><path d="{dd}" fill="url(#driftP)"/>'))
s = re.sub(r'<path d="M0,1080[^"]+" fill="#9fb9da"[^>]+/>\n<path d="M0,1080[^"]+" fill="url\(#drift\)"/>\n', '', s)

# 4. snow on the tree: a light dusting that's always there, and a
#    thicker layer in winter-pile.svg that piles up and clears with everything else
cx = 42.048 + 373.056 / 2
tiers = [(250, 392, 70), (330, 522, 102), (452, 662, 130), (592, 812, 154), (742, 992, 174)]
def tier_snow(top, bot, hw, depth):
    n = max(4, int(hw / 22)); xs = [cx - hw + 2 * hw * i / n for i in range(n + 1)]
    d = f'M{xs[0]:.1f},{bot}'
    for a, b in zip(xs, xs[1:]):                      # along the scalloped branch tips
        d += f' Q{(a + b) / 2:.1f},{bot + 13:.1f} {b:.1f},{bot}'
    k = 10                                             # back along a lumpy top edge
    for i in range(k, -1, -1):
        t = i / k; x = cx - hw * 0.94 + 2 * hw * 0.94 * t
        y = bot - depth - random.uniform(0, depth * 0.6) + 4 * math.sin(i * 1.9)
        d += f' L{x:.1f},{y:.1f}'
    return d + ' Z'
# the light dusting is always there; it sits in front of the glass so it reads as white snow, not gray
dust = '<g fill="#ffffff" fill-opacity=".6">' + ''.join(f'<path d="{tier_snow(*t, 5)}"/>' for t in tiers) \
       + f'<path d="M{cx - 16:.1f},262 Q{cx:.1f},244 {cx + 16:.1f},262 Q{cx:.1f},256 {cx - 16:.1f},262 Z"/></g>'
pieces.append(('static', 'tree-dusting', (cx - 190, 230, 380, 790), dust))
thick = ''.join(f'<path d="{tier_snow(*t, 11)}"/>' for t in tiers)
pieces.append(('tree', 'tree', (cx - 190, 230, 380, 790), f'<g fill="#ffffff">{thick}</g>'))

open(src, 'w').write(s)

# 5. winter-pile.svg: one <g class="piece"> per animated part, with its box in 1920x1080 coordinates
out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" width="1920" height="1080">',
       '<!-- Data for admin/daily-agenda.html (setPile): the snow that piles up and clears on the winter slide.',
       '     Not shown as an image. Each piece is drawn by the page in its own small layer at data-x/y/w/h. -->',
       '<defs><linearGradient id="capP" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dbe9fb"/></linearGradient>',
       '<linearGradient id="driftP" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7fbff"/><stop offset="1" stop-color="#c7dbf3"/></linearGradient></defs>']
for kind, name, (x, y, w, h), inner in pieces:
    out.append(f'<g class="piece" data-kind="{kind}" data-name="{name}" data-x="{x:.1f}" data-y="{y:.1f}" data-w="{w:.1f}" data-h="{h:.1f}">{inner}</g>')
out.append('</svg>')
open(f'{REPO}/images/agenda-backgrounds/winter-pile.svg', 'w').write('\n'.join(out))
print(len(pieces), 'pieces;', 'winter.svg', len(s))
