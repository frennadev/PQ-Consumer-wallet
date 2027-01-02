import sys, os
from PIL import Image, ImageDraw, ImageFont, ImageFilter
RAW, OUT = sys.argv[1], sys.argv[2]
F = "/Users/admin/Projects/PQ-Consumer-wallet/packages/mobile/assets/fonts/"
W, H = 1080, 1920
SHOTS = [
 ("01-home",    "Two keys sign every spend",     "A classic key and a post-quantum key"),
 ("02-swap",    "Swap in a few taps",            "The fee is shown before you sign"),
 ("03-receive", "One wallet, three networks",    "Solana, EVM chains and Starknet"),
 ("04-explore", "Open Solana apps in the wallet","Sites not on our list get a warning"),
 ("05-vault",   "Lost a key? Change it",         "New key, same address"),
 ("06-unlock",  "Your keys stay on your phone",  "Locked with your password"),
]
head = ImageFont.truetype(F+"MonaWide.ttf", 76)
sub  = ImageFont.truetype(F+"ManropeMedium.ttf", 40)

def wrap(d, text, font, width):
    words = text.split()
    if d.textlength(text, font=font) <= width: return [text]
    best = None
    for i in range(1, len(words)):
        a, b = " ".join(words[:i]), " ".join(words[i:])
        m = max(d.textlength(a, font=font), d.textlength(b, font=font))
        if m <= width and (best is None or m < best[0]): best = (m, [a, b])
    return best[1]

def background():
    bg = Image.new("RGB", (W, H), (11, 12, 14))
    glow = Image.new("L", (W, H), 0)
    ImageDraw.Draw(glow).ellipse((W*0.15, H*0.38, W*1.25, H*1.05), fill=120)
    glow = glow.filter(ImageFilter.GaussianBlur(220))
    violet = Image.new("RGB", (W, H), (70, 52, 130))
    return Image.composite(violet, bg, glow)

for name, h, s in SHOTS:
    src = os.path.join(RAW, name+".png")
    if not os.path.exists(src): continue
    im = background(); d = ImageDraw.Draw(im)
    y = 120
    for line in wrap(d, h, head, W-140):
        d.text((W/2, y), line, font=head, fill=(244, 245, 247), anchor="mt"); y += 92
    y += 18
    d.text((W/2, y), s, font=sub, fill=(150, 154, 166), anchor="mt"); y += 40
    # phone
    top = max(y + 80, 470)
    sw = 740; shot = Image.open(src).convert("RGB")
    sh = round(shot.height * sw / shot.width)
    shot = shot.resize((sw, sh), Image.LANCZOS)
    bez, r = 16, 64
    x0 = (W - sw)//2 - bez; y0 = top
    fw, fh = sw + 2*bez, sh + 2*bez
    shadow = Image.new("L", (W, H), 0)
    ImageDraw.Draw(shadow).rounded_rectangle((x0, y0+30, x0+fw, y0+fh+30), r, fill=170)
    im.paste((0, 0, 0), (0, 0), shadow.filter(ImageFilter.GaussianBlur(40)))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((x0, y0, x0+fw, y0+fh), r, fill=(24, 26, 31), outline=(62, 64, 74), width=3)
    mask = Image.new("L", (sw, sh), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, sw, sh), r-bez, fill=255)
    im.paste(shot, (x0+bez, y0+bez), mask)
    im.save(os.path.join(OUT, name+".png"), optimize=True)
    print(name, im.size, "phone bottom", y0+fh)
