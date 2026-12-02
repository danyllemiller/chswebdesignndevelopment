#!/usr/bin/env python3
# Builds images/agenda-backgrounds/newyear.svg (1920x1080) and the marquee/sparkle light list for
# admin/daily-agenda.html (paste the JSON into NEWYEAR_LIGHTS). Same six frames as the course art and
# winter.svg. Next year: change the digits in `digits` (e.g. '2','0','2','8') and the dates in SEASON_THEMES.
#   python3 scripts/agenda-art/newyear_gen.py . /tmp/newyear-lights.json
import math, random, json, sys
random.seed(2027)
REPO, OUT_JSON = sys.argv[1], sys.argv[2]
W, H = 1920, 1080
Z = {'objective': (0.0219, 0.1593, 0.1943, 0.3083), 'standards': (0.0219, 0.5269, 0.1943, 0.4287),
     'donow': (0.238, 0.1593, 0.5214, 0.1639), 'tasks': (0.238, 0.3833, 0.5214, 0.5722),
     'schedule': (0.7839, 0.1593, 0.1943, 0.5213), 'quote': (0.7839, 0.74, 0.1943, 0.216)}
box = {k: (l * W, t * H, w * W, h * H) for k, (l, t, w, h) in Z.items()}
o, lights = [], []   # lights: [x, y, kind] kind: 'm' marquee bulb, or a sparkle color

o.append(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" preserveAspectRatio="none">')
o.append('''<!-- Daily Agenda New Year background (admin/daily-agenda.html, data-season="newyear", 12/26-1/31).
     The six frames match the slide's text zones; the gold 2027 sits behind Objective (20) and Standards (27).
     Its marquee bulbs and the firework sparkles blink in a separate layer (NEWYEAR_LIGHTS in the page). -->
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#0a0820"/><stop offset=".6" stop-color="#160f38"/><stop offset="1" stop-color="#241552"/>
  </linearGradient>
  <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#fff8dc"/><stop offset=".45" stop-color="#ffd966"/><stop offset="1" stop-color="#e0a92a"/>
  </linearGradient>
  <filter id="glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="5"/></filter>
  <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2"/></filter>
</defs>''')
o.append(f'<rect width="{W}" height="{H}" fill="url(#sky)"/>')
o.append('<g stroke="#c9b8ff" stroke-opacity=".04" stroke-width="1">' + ''.join(f'<line x1="{x}" y1="0" x2="{x}" y2="{H}"/>' for x in range(0, W, 40))
         + ''.join(f'<line x1="0" y1="{y}" x2="{W}" y2="{y}"/>' for y in range(0, H, 40)) + '</g>')
# stars
o.append('<g>' + ''.join(f'<circle cx="{random.uniform(0, W):.0f}" cy="{random.uniform(0, H):.0f}" r="{random.choice([0.8, 1.1, 1.4, 1.8])}" fill="#ffffff" fill-opacity="{random.uniform(.25, .7):.2f}"/>' for _ in range(220)) + '</g>')

# fireworks: drawn behind the frames, so they show in the gaps and the band above the boxes
def burst(cx, cy, r, color, rays=16):
    g = [f'<g opacity=".85">', f'<circle cx="{cx}" cy="{cy}" r="{r * 0.5:.0f}" fill="{color}" fill-opacity=".12" filter="url(#soft)"/>']
    for i in range(rays):
        a = 2 * math.pi * i / rays + random.uniform(-.05, .05)
        r0, r1 = r * 0.22, r * random.uniform(.8, 1)
        x0, y0, x1, y1 = cx + r0 * math.cos(a), cy + r0 * math.sin(a), cx + r1 * math.cos(a), cy + r1 * math.sin(a)
        g.append(f'<line x1="{x0:.1f}" y1="{y0:.1f}" x2="{x1:.1f}" y2="{y1:.1f}" stroke="{color}" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="3 5"/>')
        lights.append([round(x1, 1), round(y1, 1), color])   # a sparkle at each ray's tip
    return ''.join(g) + '</g>'
for (cx, cy, r, c) in [(437, 120, 30, '#ff4fa3'), (1300, 128, 26, '#ffd34d'), (1481, 360, 34, '#4dd9ff'),
                       (437, 560, 26, '#ffd34d'), (1481, 905, 28, '#ff4fa3'), (1010, 128, 22, '#a78bfa'), (18, 540, 22, '#4dd9ff'), (1902, 560, 22, '#ffd34d')]:
    o.append(burst(cx, cy, r, c))

# the big 2027: "20" behind Objective, "27" behind Standards. Digits are drawn as thick strokes so the
# marquee bulbs can sit exactly on their center lines (no fonts: SVG background images can't load them).
def arc_pts(cx, cy, rx, ry, a0, a1, n):
    return [(cx + rx * math.cos(math.radians(a0 + (a1 - a0) * i / n)), cy + ry * math.sin(math.radians(a0 + (a1 - a0) * i / n))) for i in range(n + 1)]
def digit(ch, x0, y0, w, h):
    if ch == '0':
        return arc_pts(x0 + w / 2, y0 + h / 2, w / 2, h / 2, -90, 270, 72)
    if ch == '2':
        top = arc_pts(x0 + w / 2, y0 + h * 0.28, w * 0.46, h * 0.28, 190, 385, 40)
        return top + [(x0 + w * 0.04, y0 + h), (x0 + w, y0 + h)]
    if ch == '7':
        return [(x0, y0), (x0 + w, y0), (x0 + w * 0.32, y0 + h)]
def path_of(pts):
    return 'M' + ' L'.join(f'{x:.1f},{y:.1f}' for x, y in pts)
def along(pts, step):
    out, carry = [], 0.0
    for (ax, ay), (bx, by) in zip(pts, pts[1:]):
        seg = math.hypot(bx - ax, by - ay); d = carry
        while d <= seg:
            t = d / seg if seg else 0; out.append((ax + (bx - ax) * t, ay + (by - ay) * t)); d += step
        carry = d - seg
    return out
ox, oy, ow, oh = box['objective']; sx, sy, sw, sh = box['standards']
digits = [('2', ox + 40, oy + 52, 128, 228), ('0', ox + 205, oy + 52, 128, 228),
          ('2', sx + 40, sy + 112, 128, 236), ('7', sx + 205, sy + 112, 128, 236)]
g = ['<g id="year-2027">']
for ch, x0, y0, w, h in digits:
    pts = digit(ch, x0, y0, w, h); d = path_of(pts) + (' Z' if ch == '0' else '')
    g.append(f'<path d="{d}" fill="none" stroke="#8a6512" stroke-width="44" stroke-linecap="round" stroke-linejoin="round"/>')
    g.append(f'<path d="{d}" fill="none" stroke="url(#gold)" stroke-width="36" stroke-linecap="round" stroke-linejoin="round"/>')
    g.append(f'<path d="{d}" fill="none" stroke="#fff6d6" stroke-opacity=".35" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>')
    for (x, y) in along(pts, 26):
        g.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3.4" fill="#5a3f06"/>')
        lights.append([round(x, 1), round(y, 1), 'm'])
g.append('</g>')
g.append(f'<rect x="38" y="509" width="381" height="56" fill="#0a0820" fill-opacity=".45"/>')   # keeps the Standards label easy to read
o.append('\n'.join(g))

# frames: dark glass with a champagne-gold edge; the left two are more see-through so 2027 shows
for k, (x, y, w, h) in box.items():
    X, Y, Wd, Hd = x - 4, y - 4, w + 8, h + 8
    op = '.66' if k in ('objective', 'standards') else '.84'
    o.append(f'<rect x="{X:.1f}" y="{Y:.1f}" width="{Wd:.1f}" height="{Hd:.1f}" rx="12" fill="#0b0824" fill-opacity="{op}"/>')
    o.append(f'<rect x="{X:.1f}" y="{Y:.1f}" width="{Wd:.1f}" height="{Hd:.1f}" rx="12" fill="none" stroke="#f2c94c" stroke-opacity=".5" stroke-width="6" filter="url(#glow)"/>')
    o.append(f'<rect x="{X:.1f}" y="{Y:.1f}" width="{Wd:.1f}" height="{Hd:.1f}" rx="12" fill="none" stroke="#f6dc8c" stroke-width="2"/>')
# four-point sparkle stars on the top-right corners (the labels sit at the top left)
def sparkle(cx, cy, r, c='#fff3c4'):
    return (f'<path d="M{cx},{cy - r} Q{cx + r * .18},{cy - r * .18} {cx + r},{cy} Q{cx + r * .18},{cy + r * .18} {cx},{cy + r} '
            f'Q{cx - r * .18},{cy + r * .18} {cx - r},{cy} Q{cx - r * .18},{cy - r * .18} {cx},{cy - r} Z" fill="{c}"/>')
for k in ('objective', 'tasks', 'schedule'):
    x, y, w, h = box[k]
    o.append(sparkle(x + w - 10, y - 6, 13) + sparkle(x + w - 30, y - 14, 7, '#f2c94c'))

# party bunting across the very top, above the date / title / clock
flags_cols = ['#f2c94c', '#d9d9e8', '#c2185b', '#7c4dff']
swag, wire = 240, 'M0,4'
for i in range(0, W, swag):
    a, b = i, i + swag; wire += f' Q{(a + b) / 2},32 {b},4'
    for j in range(1, 8):
        t = j / 8; fx = a + (b - a) * t; fy = (1 - t) ** 2 * 4 + 2 * (1 - t) * t * 32 + t * t * 4
        c = flags_cols[(i // swag * 7 + j) % 4]
        o.append(f'<path d="M{fx - 11:.1f},{fy:.1f} L{fx + 11:.1f},{fy:.1f} L{fx:.1f},{fy + 22:.1f} Z" fill="{c}" fill-opacity=".9"/>')
o.append(f'<path d="{wire}" fill="none" stroke="#f2c94c" stroke-width="2"/>')

# city skyline along the bottom, with lit windows; it rises only in the gaps and at the edges
gaps = [(418, 457), (1458, 1505)]
x, bld = 0, []
while x < W:
    w = random.randint(34, 80)
    mid = x + w / 2
    if any(g0 <= mid <= g1 for g0, g1 in gaps): h = random.randint(62, 86)     # in a gap between boxes
    elif mid < 30 or mid > W - 30: h = random.randint(50, 78)                  # at the slide's edges
    else: h = random.randint(24, 40)                                           # under a box: stays below it
    bld.append((x, w, h)); x += w + random.randint(0, 3)
sk = []
for (x, w, h) in bld:
    top = H - h
    sk.append(f'<rect x="{x}" y="{top}" width="{w}" height="{h}" fill="#07051a"/>')
    for wy in range(top + 6, H - 6, 11):
        for wx in range(x + 5, x + w - 6, 10):
            if random.random() < 0.38:
                sk.append(f'<rect x="{wx}" y="{wy}" width="4" height="5" fill="#ffd77a" fill-opacity="{random.uniform(.45, .95):.2f}"/>')
o.append('<g id="skyline">' + ''.join(sk) + '</g>')
o.append('</svg>')

open(f'{REPO}/images/agenda-backgrounds/newyear.svg', 'w').write('\n'.join(o))
json.dump(lights, open(OUT_JSON, 'w'))
print(len(lights), 'lights')
