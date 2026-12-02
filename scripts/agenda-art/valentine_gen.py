#!/usr/bin/env python3
# Builds images/agenda-backgrounds/valentine.svg (1920x1080) and its light list (paste into VALENTINE_LIGHTS
# in admin/daily-agenda.html). Same six frames as the course art. Valentine's look: all of February.
#   python3 scripts/agenda-art/valentine_gen.py . /tmp/valentine-lights.json
import math, random, json, sys
random.seed(214)
REPO, OUT_JSON = sys.argv[1], sys.argv[2]
W, H = 1920, 1080
Z = {'objective': (0.0219, 0.1593, 0.1943, 0.3083), 'standards': (0.0219, 0.5269, 0.1943, 0.4287),
     'donow': (0.238, 0.1593, 0.5214, 0.1639), 'tasks': (0.238, 0.3833, 0.5214, 0.5722),
     'schedule': (0.7839, 0.1593, 0.1943, 0.5213), 'quote': (0.7839, 0.74, 0.1943, 0.216)}
box = {k: (l * W, t * H, w * W, h * H) for k, (l, t, w, h) in Z.items()}
o, lights = [], []

def heart_pts(cx, cy, s, n=120):
    # the classic heart curve, scaled by s, centered near (cx, cy), point at the bottom
    pts = []
    for i in range(n + 1):
        t = 2 * math.pi * i / n
        x = 16 * math.sin(t) ** 3
        y = 13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)
        pts.append((cx + s * x, cy - s * (y + 2.5)))
    return pts
def path_of(pts, close=True):
    return 'M' + ' L'.join(f'{x:.1f},{y:.1f}' for x, y in pts) + (' Z' if close else '')
def along(pts, step):
    out, carry = [], 0.0
    for (ax, ay), (bx, by) in zip(pts, pts[1:]):
        seg = math.hypot(bx - ax, by - ay); d = carry
        while d <= seg:
            t = d / seg if seg else 0; out.append((ax + (bx - ax) * t, ay + (by - ay) * t)); d += step
        carry = d - seg
    return out
def small_heart(cx, cy, size, fill, rot=0, extra=''):
    s = size / 32
    return f'<path d="{path_of(heart_pts(0, 0, s, 48))}" fill="{fill}" transform="translate({cx:.1f},{cy:.1f}) rotate({rot})" {extra}/>'

o.append(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" preserveAspectRatio="none">')
o.append('''<!-- Daily Agenda Valentine's background (admin/daily-agenda.html, data-season="valentine", all of February).
     The six frames match the slide's text zones. Behind Objective: a heart with Cupid's arrow; behind Standards:
     a big heart whose marquee bulbs blink in a separate layer (VALENTINE_LIGHTS in the page). -->
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#16061a"/><stop offset=".6" stop-color="#2a0b2b"/><stop offset="1" stop-color="#40123a"/>
  </linearGradient>
  <linearGradient id="red" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#ff6b9a"/><stop offset=".5" stop-color="#e0245e"/><stop offset="1" stop-color="#9e1240"/>
  </linearGradient>
  <linearGradient id="goldA" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#fff0b8"/><stop offset="1" stop-color="#d4a017"/>
  </linearGradient>
  <filter id="glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="5"/></filter>
  <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2"/></filter>
</defs>''')
o.append(f'<rect width="{W}" height="{H}" fill="url(#sky)"/>')
o.append('<g stroke="#ffb3cf" stroke-opacity=".035" stroke-width="1">' + ''.join(f'<line x1="{x}" y1="0" x2="{x}" y2="{H}"/>' for x in range(0, W, 40))
         + ''.join(f'<line x1="0" y1="{y}" x2="{W}" y2="{y}"/>' for y in range(0, H, 40)) + '</g>')
o.append('<g>' + ''.join(f'<circle cx="{random.uniform(0, W):.0f}" cy="{random.uniform(0, H):.0f}" r="{random.choice([0.8, 1.1, 1.4])}" fill="#ffe3ee" fill-opacity="{random.uniform(.2, .55):.2f}"/>' for _ in range(160)) + '</g>')
# a few soft hearts in the gaps and margins (static)
for (x, y, sz, c, r) in [(437, 120, 26, '#ff6b9a', -12), (1300, 130, 22, '#ffb3cf', 10), (1010, 126, 18, '#e0245e', -6),
                         (437, 560, 24, '#ffb3cf', 8), (1481, 360, 28, '#ff6b9a', -10), (1481, 900, 24, '#e0245e', 12),
                         (18, 540, 20, '#ff6b9a', 0), (1902, 560, 20, '#ffb3cf', 0)]:
    o.append(small_heart(x, y, sz, c, r, 'fill-opacity=".75"'))
    lights.append([x + sz * 0.45, y - sz * 0.35, '#ffffff'])   # a twinkle on each one

ox, oy, ow, oh = box['objective']; sx, sy, sw, sh = box['standards']
g = ['<g id="valentine-hearts">']
# Objective: a heart with Cupid's arrow through it
hc = (ox + ow / 2, oy + oh / 2 + 6)
g.append(f'<path d="{path_of(heart_pts(hc[0], hc[1], 7.2))}" fill="url(#red)" stroke="#6e0b2e" stroke-width="4"/>')
g.append(f'<path d="{path_of(heart_pts(hc[0] - 22, hc[1] - 30, 2.2))}" fill="#ffffff" fill-opacity=".18"/>')
ax0, ay0, ax1, ay1 = ox + 30, oy + oh - 40, ox + ow - 30, oy + 40     # arrow from bottom left to top right
g.append(f'<line x1="{ax0}" y1="{ay0}" x2="{ax1}" y2="{ay1}" stroke="url(#goldA)" stroke-width="7" stroke-linecap="round"/>')
ang = math.atan2(ay1 - ay0, ax1 - ax0)
def rot(px, py, a): return (px * math.cos(a) - py * math.sin(a), px * math.sin(a) + py * math.cos(a))
tip = [(0, 0), (-30, -13), (-24, 0), (-30, 13)]
g.append('<polygon points="' + ' '.join(f'{ax1 + rx:.1f},{ay1 + ry:.1f}' for rx, ry in (rot(px, py, ang) for px, py in tip)) + '" fill="#f2c94c" stroke="#8a6512" stroke-width="2"/>')
for k in range(3):   # feathers
    fx, fy = ax0 + (ax1 - ax0) * (0.02 + k * 0.045), ay0 + (ay1 - ay0) * (0.02 + k * 0.045)
    for side in (-1, 1):
        px, py = rot(-14, side * 16, ang)
        g.append(f'<line x1="{fx:.1f}" y1="{fy:.1f}" x2="{fx + px:.1f}" y2="{fy + py:.1f}" stroke="#ff8fb3" stroke-width="5" stroke-linecap="round"/>')
# Standards: a big heart with marquee bulbs around it
bc = (sx + sw / 2, sy + sh / 2 + 22)
bp = heart_pts(bc[0], bc[1], 10.2, 240)
g.append(f'<path d="{path_of(bp)}" fill="url(#red)" fill-opacity=".9" stroke="#6e0b2e" stroke-width="4"/>')
g.append(f'<path d="{path_of(heart_pts(bc[0] - 34, bc[1] - 44, 3))}" fill="#ffffff" fill-opacity=".16"/>')
for (x, y) in along(bp, 24)[:-1]:
    g.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3.4" fill="#4a0820"/>')
    lights.append([round(x, 1), round(y, 1), 'm'])
g.append('</g>')
g.append('<rect x="38" y="509" width="381" height="56" fill="#16061a" fill-opacity=".45"/>')   # keeps the Standards label easy to read
o.append('\n'.join(g))

# frames: dark glass with a rose-pink edge; the left two are more see-through so the hearts show
for k, (x, y, w, h) in box.items():
    X, Y, Wd, Hd = x - 4, y - 4, w + 8, h + 8
    op = '.66' if k in ('objective', 'standards') else '.84'
    o.append(f'<rect x="{X:.1f}" y="{Y:.1f}" width="{Wd:.1f}" height="{Hd:.1f}" rx="12" fill="#1a0718" fill-opacity="{op}"/>')
    o.append(f'<rect x="{X:.1f}" y="{Y:.1f}" width="{Wd:.1f}" height="{Hd:.1f}" rx="12" fill="none" stroke="#ff8fb3" stroke-opacity=".5" stroke-width="6" filter="url(#glow)"/>')
    o.append(f'<rect x="{X:.1f}" y="{Y:.1f}" width="{Wd:.1f}" height="{Hd:.1f}" rx="12" fill="none" stroke="#ffc2d6" stroke-width="2"/>')
for k in ('objective', 'tasks', 'schedule'):   # little hearts on the top-right corners (labels are at the top left)
    x, y, w, h = box[k]
    o.append(small_heart(x + w - 12, y - 6, 22, '#e0245e', 12) + small_heart(x + w - 34, y - 12, 13, '#ff8fb3', -10))

# heart garland across the very top, above the date / title / clock
cols = ['#e0245e', '#ff8fb3', '#fff0f5', '#ff6b9a']
swag, wire = 240, 'M0,4'
for i in range(0, W, swag):
    a, b = i, i + swag; wire += f' Q{(a + b) / 2},32 {b},4'
    for j in range(1, 7):
        t = j / 7; fx = a + (b - a) * t; fy = (1 - t) ** 2 * 4 + 2 * (1 - t) * t * 32 + t * t * 4
        o.append(f'<line x1="{fx:.1f}" y1="{fy:.1f}" x2="{fx:.1f}" y2="{fy + 8:.1f}" stroke="#ffc2d6" stroke-width="1"/>')
        o.append(small_heart(fx, fy + 16, 18, cols[(i // swag * 6 + j) % 4], random.uniform(-10, 10)))
o.append(f'<path d="{wire}" fill="none" stroke="#ffc2d6" stroke-width="1.6"/>')

# candy conversation hearts along the bottom, in front of the glass
sayings = ['BE KIND', 'CODE ON', 'U ROCK', 'HTML <3', 'SMILE', 'HI U', '<3 CSS', 'DREAM', 'YAY', 'BFF']
pastel = [('#ffd6e7', '#d6336c'), ('#fff3b0', '#c2410c'), ('#d3f9d8', '#2b8a3e'), ('#e5dbff', '#6741d9'), ('#d0ebff', '#1971c2'), ('#ffe8cc', '#e8590c')]
for n, cx in enumerate([80, 300, 560, 820, 1060, 1290, 1420, 1560, 1730, 1870]):
    bgc, txt = pastel[n % len(pastel)]
    cy = 1046 + random.uniform(-4, 4); r = random.uniform(-14, 14); sz = 64
    shadow = small_heart(2, 3, sz, '#000', 0, 'fill-opacity=".3"')
    candy = small_heart(0, 0, sz, bgc, 0, 'stroke="#00000022" stroke-width="1"')
    words = sayings[n].replace('<', '&lt;')
    o.append(f'<g transform="translate({cx},{cy:.1f}) rotate({r:.1f})">{shadow}{candy}'
             f'<text x="0" y="-2" text-anchor="middle" font-family="Arial Black, Arial, Helvetica, sans-serif" font-weight="900" font-size="11.5" fill="{txt}" letter-spacing=".5">{words}</text></g>')
o.append('</svg>')
open(f'{REPO}/images/agenda-backgrounds/valentine.svg', 'w').write('\n'.join(o))
json.dump(lights, open(OUT_JSON, 'w'))
print(len(lights), 'lights')
