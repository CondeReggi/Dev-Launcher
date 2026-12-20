"""Texturas del tema Wild West (src/renderer/theme/western/*.webp).

Son procedurales y repiten sin costura: el ruido sale de filtrar en frecuencia (FFT),
que es periodico por construccion. Cambiar SEED o los colores y volver a correr:
    pip install numpy pillow
    python scripts/theme/build_textures.py src/renderer/theme/western
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image

SEED = 1880
rng = np.random.default_rng(SEED)


def noise(h, w, fy, fx, power=2.0):
    """Ruido periodico en [0,1]. fy/fx: ciclos por tile donde cae la energia."""
    y = np.fft.fftfreq(h)[:, None] * h / fy
    x = np.fft.fftfreq(w)[None, :] * w / fx
    amp = 1 / (1 + (y * y + x * x)) ** power
    n = np.fft.ifft2(np.fft.fft2(rng.standard_normal((h, w))) * amp).real
    n = (n - n.mean()) / n.std()
    return np.clip(n * .22 + .5, 0, 1)


def ramp(v, stops):
    v = np.clip(v, 0, 1)
    xs = np.linspace(0, 1, len(stops))
    cols = np.array([[int(s[i:i + 2], 16) for i in (1, 3, 5)] for s in stops], float)
    return np.stack([np.interp(v, xs, cols[:, c]) for c in range(3)], -1)


def wood(length, across, planks, stops, nails, contrast=1.0):
    """Tablones con la veta a lo largo del eje 0."""
    pw = across // planks
    out = np.zeros((length, pw * planks, 3))
    for p in range(planks):
        warp = noise(length, across, 2.2, 3.0)[:, :pw]
        fine = noise(length, across, 4, across / 5, 1.1)[:, :pw]
        fiber = noise(length, across, 9, across / 2.2, .9)[:, :pw]
        x = np.linspace(0, 1, pw)[None, :]
        rings = .5 + .5 * np.sin((x * 3.2 + warp * 5.5 + rng.random()) * 2 * np.pi)
        v = .5 + contrast * ((rings - .5) * .30 + (fine - .5) * .75 + (fiber - .5) * .45) + rng.uniform(-.1, .1)
        # nudo ocasional
        if rng.random() < .7:
            cy, cx = rng.uniform(.2, .8) * length, rng.uniform(.3, .7) * pw
            yy, xx = np.mgrid[0:length, 0:pw]
            d = np.hypot((yy - cy) / 2.1, xx - cx)
            r = rng.uniform(7, 11)
            v += (np.sin(d / 2.2) * .13 - .30) * np.exp(-(d / r) ** 2)
        # canto del tablon: sombra a un lado, filo de luz al otro
        e = np.minimum(np.arange(pw), np.arange(pw)[::-1])[None, :]
        v = v - .22 * np.exp(-e / 3.0)
        rgb = ramp(v, stops)
        rgb[:, 0] = rgb[:, 0] * .25
        rgb[:, 1] = rgb[:, 1] * .55
        rgb[:, 2] = rgb[:, 2] * 1.18
        if nails:
            for cy in (14, length // 2 + 14):
                for cx in (12, pw - 12):
                    yy, xx = np.mgrid[0:length, 0:pw]
                    d = np.hypot(yy - cy, xx - cx)
                    a = np.clip(3.6 - d, 0, 1)[..., None]
                    hi = np.clip(1.5 - np.hypot(yy - cy + 1, xx - cx + 1), 0, 1)[..., None]
                    halo = np.clip(1 - d / 8, 0, 1)[..., None] * .45
                    rgb = rgb * (1 - halo)
                    rgb = rgb * (1 - a) + np.array([44, 38, 34]) * a + hi * 70
        out[:, p * pw:(p + 1) * pw] = rgb
    return out


def paper(n):
    blotch = noise(n, n, 3, 3, 1.4)
    mid = noise(n, n, 14, 14, 1.2)
    fiber = noise(n, n, 60, 160, .8)
    v = .52 + (blotch - .5) * .55 + (mid - .5) * .28 + (fiber - .5) * .22
    rgb = ramp(v, ['#CBA26C', '#DDBB88', '#E8C99B', '#F0D8B0'])
    specks = noise(n, n, 120, 120, .5)
    return rgb * (1 - np.clip(specks - .93, 0, 1) * 4)[..., None]


def save(arr, path, q):
    Image.fromarray(np.clip(arr, 0, 255).astype('uint8')).save(path, quality=q, method=6)
    print(path, path.stat().st_size // 1024, 'KB')


out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
# Pared del fondo: tablones verticales, bien oscuros (va texto encima)
save(wood(640, 640, 5, ['#150B07', '#20120B', '#2B1A11', '#3A2417'], True, .8), out / 'wall.webp', 78)
# Tabla de paneles, botones y marcos: veta horizontal
save(wood(512, 240, 2, ['#2C180E', '#3E2415', '#4D2D1A', '#613A22'], False, .75).transpose(1, 0, 2), out / 'board.webp', 78)
save(paper(384), out / 'paper.webp', 80)
