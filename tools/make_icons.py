"""PC Remote 아이콘 생성: 데스크톱(ico/png/트레이)과 안드로이드 런처 아이콘."""
import math, os, sys
import cairocffi as cairo
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def rounded(ctx, x, y, w, h, r):
    ctx.new_sub_path()
    ctx.arc(x + w - r, y + r, r, -math.pi / 2, 0)
    ctx.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
    ctx.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
    ctx.arc(x + r, y + r, r, math.pi, 3 * math.pi / 2)
    ctx.close_path()

def glyph(ctx, cx, cy, s):
    """흰색 모니터 + 커서 화살표. s = 글리프 기준 크기"""
    w, h = s * 0.92, s * 0.62
    x, y = cx - w / 2, cy - h / 2 - s * 0.08
    lw = max(1.0, s * 0.075)
    ctx.set_source_rgb(1, 1, 1)
    ctx.set_line_width(lw)
    rounded(ctx, x, y, w, h, s * 0.08)
    ctx.stroke()
    # 받침
    ctx.rectangle(cx - s * 0.05, y + h, s * 0.10, s * 0.12)
    ctx.fill()
    rounded(ctx, cx - s * 0.24, y + h + s * 0.11, s * 0.48, s * 0.075, s * 0.03)
    ctx.fill()
    # 커서 화살표(모니터 안)
    ax, ay, a = cx - s * 0.10, y + h * 0.20, s * 0.40
    ctx.move_to(ax, ay)
    ctx.line_to(ax, ay + a)
    ctx.line_to(ax + a * 0.27, ay + a * 0.76)
    ctx.line_to(ax + a * 0.45, ay + a * 1.05)
    ctx.line_to(ax + a * 0.58, ay + a * 0.98)
    ctx.line_to(ax + a * 0.41, ay + a * 0.70)
    ctx.line_to(ax + a * 0.74, ay + a * 0.70)
    ctx.close_path()
    ctx.fill()

def background(ctx, size, radius_ratio=0.22):
    g = cairo.LinearGradient(0, 0, 0, size)
    g.add_color_stop_rgb(0, 0x3b / 255, 0x82 / 255, 0xf6 / 255)
    g.add_color_stop_rgb(1, 0x1d / 255, 0x4e / 255, 0xd8 / 255)
    rounded(ctx, 0, 0, size, size, size * radius_ratio)
    ctx.set_source(g)
    ctx.fill()

def render(size, kind='app', active=False):
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    ctx = cairo.Context(surf)
    if kind == 'app':
        background(ctx, size)
        glyph(ctx, size / 2, size / 2, size * 0.62)
    elif kind == 'round':
        g = cairo.LinearGradient(0, 0, 0, size)
        g.add_color_stop_rgb(0, 0x3b / 255, 0x82 / 255, 0xf6 / 255)
        g.add_color_stop_rgb(1, 0x1d / 255, 0x4e / 255, 0xd8 / 255)
        ctx.arc(size / 2, size / 2, size / 2, 0, 2 * math.pi)
        ctx.set_source(g)
        ctx.fill()
        glyph(ctx, size / 2, size / 2, size * 0.56)
    elif kind == 'foreground':  # 안드로이드 적응형 아이콘 전경(108dp 중 가운데 66dp가 안전 영역)
        glyph(ctx, size / 2, size / 2, size * 0.42)
    if active:
        r = size * 0.22
        cx, cy = size - r, size - r
        ctx.arc(cx, cy, r, 0, 2 * math.pi)
        ctx.set_source_rgb(0x11 / 255, 0x13 / 255, 0x18 / 255)
        ctx.fill()
        ctx.arc(cx, cy, r * 0.70, 0, 2 * math.pi)
        ctx.set_source_rgb(0x22 / 255, 0xc5 / 255, 0x5e / 255)
        ctx.fill()
    surf.flush()
    # cairo(BGRA, premultiplied) → PIL RGBA
    img = Image.frombuffer('RGBA', (size, size), bytes(surf.get_data()), 'raw', 'BGRa', 0, 1)
    return img.copy()

def desktop():
    out = os.path.join(ROOT, 'apps/agent/resources')
    os.makedirs(out, exist_ok=True)
    render(256).save(os.path.join(out, 'icon.png'))
    render(512).save(os.path.join(out, 'icon-512.png'))
    sizes = [16, 24, 32, 48, 64, 128, 256]
    imgs = [render(s) for s in sizes]
    imgs[-1].save(os.path.join(out, 'icon.ico'), sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
    for active in (False, True):
        name = 'tray-active' if active else 'tray'
        render(16, active=active).save(os.path.join(out, f'{name}.png'))
        render(32, active=active).save(os.path.join(out, f'{name}@2x.png'))

def android(res_dir):
    dens = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}
    for d, k in dens.items():
        folder = os.path.join(res_dir, f'mipmap-{d}')
        os.makedirs(folder, exist_ok=True)
        render(round(48 * k)).save(os.path.join(folder, 'ic_launcher.png'))
        render(round(48 * k), 'round').save(os.path.join(folder, 'ic_launcher_round.png'))
        render(round(108 * k), 'foreground').save(os.path.join(folder, 'ic_launcher_foreground.png'))

if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == 'android':
        android(sys.argv[2])
    else:
        desktop()
        print('desktop icons ok')
