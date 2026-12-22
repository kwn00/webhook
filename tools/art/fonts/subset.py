"""
Rebuilds the font files next to this script: the glyphs the sign atlas uses, cut from
OFL-licensed @fontsource packages. Only needed when a sign gets a new word in it.

    npm pack @fontsource/<package>        for each package below, unpacked to <dir>/<package>/package
    pip install fonttools brotli
    python tools/art/fonts/subset.py <dir>

The subsets carry their own family names (OFL condition 3 on reserved font names).
"""
import re
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
FONTS = {  # file: (package, subset, weight)
    "heavy": ("black-han-sans", "korean", 400),
    "sign": ("do-hyeon", "korean", 400),
    "round": ("jua", "korean", 400),
    "text": ("noto-sans-kr", "korean", 900),
    "light": ("noto-sans-kr", "korean", 300),
    "orbit": ("orbitron", "latin", 900),
    "tall": ("bebas-neue", "latin", 400),
    "lines": ("monoton", "latin", 400),
}


def main(src: Path) -> None:
    from fontTools.subset import Options, Subsetter
    from fontTools.ttLib import TTFont

    source = "".join((HERE.parent / "textures" / f).read_text() for f in ("atlas.py", "rooms.py"))
    chars = "".join(sorted(set(re.findall(r"[가-힣₩]", source)))) + "".join(map(chr, range(0x20, 0x7F))) + "·"
    for name, (package, subset, weight) in FONTS.items():
        folder = src / package / "package"
        font = TTFont(folder / "files" / f"{package}-{subset}-{weight}-normal.woff2")
        font.flavor = None
        opt = Options()
        opt.hinting = False
        opt.layout_features = []
        opt.name_IDs = [0, 1, 2, 3, 4, 6, 13, 14]
        opt.notdef_outline = True
        sub = Subsetter(opt)
        sub.populate(text=chars)
        sub.subset(font)
        family = f"Webhook Signs {name.title()}"
        for rec in font["name"].names:
            if rec.nameID in (1, 3, 4):
                rec.string = family
            elif rec.nameID == 6:
                rec.string = family.replace(" ", "")
        font.save(HERE / f"{name}.ttf")
        shutil.copy(folder / "LICENSE", HERE / f"OFL-{package}.txt")
        print(name, (HERE / f"{name}.ttf").stat().st_size)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
