"""Bereitet die Screenshots aus website/tools/shots.mjs für die Produktseite auf.

    python website/tools/images.py <Screenshot-Ordner> website/src/assets/img

Erzeugt shot-chat-1200/2400.webp (1440x900 CSS-Pixel), shot-{voice,admin,status}-1100/2200.webp (1100x688),
m-*-400/800.webp (Smartphone) und das Vorschaubild og-matrix-messenger.jpg (1200x630) für soziale Netzwerke.
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

src = Path(sys.argv[1])
out = Path(sys.argv[2])
root = Path(__file__).resolve().parents[2]
out.mkdir(parents=True, exist_ok=True)

BG = (18, 20, 25)
ACCENT = (107, 138, 255)


def webp(im: Image.Image, path: Path, width: int, quality: int) -> None:
    h = round(im.height * width / im.width)
    im.resize((width, h), Image.LANCZOS).save(path, 'WEBP', quality=quality, method=6)
    print(f'  {path.name}  {width}x{h}  {path.stat().st_size // 1024} KB')


chat = Image.open(src / 'chat.png').convert('RGB')
webp(chat, out / 'shot-chat-2400.webp', 2400, 80)
webp(chat, out / 'shot-chat-1200.webp', 1200, 86)

for name in ('voice', 'admin', 'status'):
    im = Image.open(src / f'{name}.png').convert('RGB')
    webp(im, out / f'shot-{name}-2200.webp', 2200, 80)
    webp(im, out / f'shot-{name}-1100.webp', 1100, 86)

for name in ('m-chat', 'm-list'):
    m = Image.open(src / f'{name}.png').convert('RGB')
    webp(m, out / f'{name}-800.webp', 800, 82)
    webp(m, out / f'{name}-400.webp', 400, 86)

# ---------- Symbole ----------
icon = Image.open(root / 'frontend' / 'public' / 'icon-512.png').convert('RGBA')
icon.resize((64, 64), Image.LANCZOS).save(out.parent.parent / 'favicon.png', optimize=True)
icon.resize((180, 180), Image.LANCZOS).save(out.parent.parent / 'apple-touch-icon.png', optimize=True)

# ---------- Vorschaubild für soziale Netzwerke ----------
W, H = 1200, 630
og = Image.new('RGB', (W, H), BG)
glow = Image.new('RGB', (W, H), BG)
g = ImageDraw.Draw(glow)
g.ellipse((620, -360, 1500, 400), fill=(42, 58, 128))
g.ellipse((-360, 320, 420, 920), fill=(22, 70, 58))
og = Image.blend(og, glow.filter(ImageFilter.GaussianBlur(170)), 0.9)

# Screenshot rechts, angeschnitten, mit Rahmen und Schatten
shot = Image.open(src / 'chat.png').convert('RGB')
shot = shot.crop((round(shot.width * 252 / 1440), 0, round(shot.width * 1200 / 1440), shot.height))  # ohne Seitenleiste
sw = 640
shot = shot.resize((sw, round(shot.height * sw / shot.width)), Image.LANCZOS)
x0, y0 = 650, 84
shadow = Image.new('L', (W, H), 0)
ImageDraw.Draw(shadow).rounded_rectangle((x0 + 10, y0 + 26, x0 + sw + 40, y0 + shot.height + 40), 22, fill=170)
og.paste((6, 7, 10), (0, 0), shadow.filter(ImageFilter.GaussianBlur(28)))
mask = Image.new('L', shot.size, 0)
ImageDraw.Draw(mask).rounded_rectangle((0, 0, shot.width - 1, shot.height - 1), 16, fill=255)
og.paste(shot, (x0, y0), mask)
ImageDraw.Draw(og).rounded_rectangle((x0, y0, x0 + sw - 1, y0 + shot.height - 1), 16, outline=(58, 63, 79), width=2)

# Text links auf einer abgedunkelten Fläche, damit er über dem Bild lesbar bleibt
fade = Image.new('L', (W, H), 0)
fd = ImageDraw.Draw(fade)
for x in range(0, 660):
    fd.line((x, 0, x, H), fill=255 if x < 620 else int(255 * (660 - x) / 40))
og.paste(BG, (0, 0), fade)

d = ImageDraw.Draw(og)
fonts = Path('C:/Windows/Fonts')
bold = ImageFont.truetype(str(fonts / 'segoeuib.ttf'), 52)
semi = ImageFont.truetype(str(fonts / 'seguisb.ttf'), 34)
reg = ImageFont.truetype(str(fonts / 'segoeui.ttf'), 25)
small = ImageFont.truetype(str(fonts / 'seguisb.ttf'), 21)

logo = icon.resize((76, 76), Image.LANCZOS)
og.paste(logo, (64, 62), logo)
d.text((154, 70), 'Matrix Messenger', font=semi, fill=(255, 255, 255))
d.text((155, 112), 'TEAM-CHAT FÜR DEN EIGENEN SERVER', font=ImageFont.truetype(str(fonts / 'seguisb.ttf'), 15), fill=(118, 125, 143))

d.text((64, 196), 'Ihr Team-Chat.', font=bold, fill=(255, 255, 255))
d.text((64, 258), 'Auf Ihrem Server.', font=bold, fill=ACCENT)
lines = ['Gruppen, Direktnachrichten, Sprachkanäle –', 'kostenlos und unter Ihrer Kontrolle.']
for i, line in enumerate(lines):
    d.text((66, 356 + i * 36), line, font=reg, fill=(200, 205, 218))

chips = ['Matrix', 'Active Directory', 'Docker']
x = 66
for c in chips:
    tw = d.textlength(c, font=small)
    d.rounded_rectangle((x, 458, x + tw + 30, 496), 19, outline=(79, 110, 247), width=2, fill=(26, 31, 52))
    d.text((x + 15, 463), c, font=small, fill=(214, 222, 255))
    x += tw + 42

d.text((66, 554), 'mm.pliete.it', font=small, fill=(69, 192, 138))
d.text((66 + d.textlength('mm.pliete.it', font=small) + 14, 554), '·  kostenlos von Pliete.IT', font=small, fill=(118, 125, 143))

og.save(out / 'og-matrix-messenger.jpg', 'JPEG', quality=88, optimize=True, progressive=True)
print(f'  og-matrix-messenger.jpg  {W}x{H}  {(out / "og-matrix-messenger.jpg").stat().st_size // 1024} KB')
