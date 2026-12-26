"""Original geometric test glyphs under the repository's Apache-2.0 license.

Optional regeneration with FontTools 4.57.0. CI uses the small checked-in
files directly. The feature substitutions deliberately change advance widths.
"""
from pathlib import Path

from fontTools.colorLib.builder import buildCOLR, buildCPAL
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTCollection
from fontTools.ttLib.tables.TupleVariation import TupleVariation

root = Path(__file__).parent
glyphs = [".notdef", "space", "A", "f", "i", "fi", "A.alt"]


def build(family, cff=False):
    fb = FontBuilder(1000, isTTF=not cff)
    fb.setupGlyphOrder(glyphs)
    fb.setupCharacterMap({32: "space", 65: "A", 102: "f", 105: "i"})
    metrics = {}
    outlines = {}
    for i, name in enumerate(glyphs):
        width = 800 if name in ("fi", "A.alt") else 500
        metrics[name] = (width, 0)
        pen = T2CharStringPen(width, None) if cff else TTGlyphPen(None)
        if name != "space":
            pen.moveTo((0, 0))
            pen.lineTo((width - 100, 0))
            pen.lineTo((200, 400 + 50 * i))
            pen.closePath()
        outlines[name] = pen.getCharString() if cff else pen.glyph()
    ps = family + "-Regular"
    if cff:
        fb.setupCFF(ps, {"FamilyName": family, "FullName": family}, outlines, {})
    else:
        fb.setupGlyf(outlines)
    fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=800, descent=-200)
    fb.setupNameTable(dict(familyName=family, styleName="Regular", psName=ps,
                           fullName=family, version="Version 1.0", uniqueFontIdentifier=ps))
    fb.setupOS2(fsType=0, sTypoAscender=800, sTypoDescender=-200,
                usWinAscent=800, usWinDescent=200)
    fb.setupPost()
    fb.font.recalcTimestamp = False
    fb.font["head"].created = fb.font["head"].modified = 3800000000
    return fb


otf = build("ProofFeatures", True)
addOpenTypeFeaturesFromString(otf.font, """
    feature liga { sub f i by fi; } liga;
    feature ss01 { sub A by A.alt; } ss01;
""")
otf.save(root / "Features.otf")

for extension, cff in [("ttc", False), ("otc", True)]:
    collection = TTCollection()
    collection.fonts = [build("Proof" + extension.upper() + face, cff).font
                        for face in ("First", "Second")]
    collection.save(root / ("Pair." + extension))

variable = build("ProofAxis")
variable.setupFvar([("wght", 400, 400, 900, "Weight")], [])
# Three outline points, then the four phantom points including advance.
variable.setupGvar({"A": [TupleVariation({"wght": (0, 1, 1)},
    [(0, 0), (200, 0), (100, 0), (0, 0), (200, 0), (0, 0), (0, 0)])]})
variable.save(root / "Axis.ttf")

colour = build("ProofColour")
colour.font["CPAL"] = buildCPAL([[(1, 0, 0, 1), (0, 0, 1, 1)]])
colour.font["COLR"] = buildCOLR({"A": [("A.alt", 0), ("f", 1)]})
colour.save(root / "Colour.ttf")
