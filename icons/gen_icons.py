"""生成 PWA 图标（无外部依赖，仅 PIL）"""
from PIL import Image, ImageDraw, ImageFilter

PINK = (251, 114, 153)
PINK_D = (238, 78, 126)
WHITE = (255, 255, 255)


def gradient(size, c1, c2):
    """左上->右下 的线性渐变"""
    small = Image.new("RGB", (64, 64))
    px = small.load()
    for y in range(64):
        for x in range(64):
            t = (x + y) / 126.0
            px[x, y] = tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))
    return small.resize((size, size), Image.BICUBIC)


def make(size, maskable=False, out="icon.png"):
    S = size * 2  # 超采样
    img = gradient(S, (255, 143, 176), (232, 74, 128)).convert("RGBA")

    # 左上角柔光
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse(
        (-S * 0.25, -S * 0.35, S * 0.75, S * 0.55), fill=(255, 255, 255, 46)
    )
    img = Image.alpha_composite(img, glow.filter(ImageFilter.GaussianBlur(S * 0.09)))

    # 2x2 网格
    block = S * (0.40 if maskable else 0.50)
    gap = block * 0.138
    cell = (block - gap) / 2
    x0 = (S - block) / 2
    y0 = (S - block) / 2
    radius = cell * 0.26

    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for i in range(2):
        for j in range(2):
            cx = x0 + i * (cell + gap)
            cy = y0 + j * (cell + gap)
            alpha = 255 if (i, j) != (1, 1) else 165
            d.rounded_rectangle(
                [cx, cy, cx + cell, cy + cell],
                radius=radius,
                fill=(255, 255, 255, alpha),
            )
    img = Image.alpha_composite(img, layer)

    if not maskable:
        # 圆角矩形裁剪
        mask = Image.new("L", (S, S), 0)
        ImageDraw.Draw(mask).rounded_rectangle(
            [0, 0, S - 1, S - 1], radius=S * 0.225, fill=255
        )
        img.putalpha(mask)

    img = img.resize((size, size), Image.LANCZOS)
    img.save(out, "PNG", optimize=True)
    print("wrote", out, img.size)


if __name__ == "__main__":
    make(512, False, "icons/icon-512.png")
    make(192, False, "icons/icon-192.png")
    make(512, True, "icons/icon-maskable-512.png")
