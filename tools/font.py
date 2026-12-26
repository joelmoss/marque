# Bakes Overpass into app/outlines.blood: outlines, widths and kerning for the weights the desktop
# game uses. Run from the repository root:
#   uvx --from 'fonttools[woff]' --with uharfbuzz python tools/font.py
#
# All numbers are little-endian 16-bit. First come units per em, ascent, descent, the glyph count,
# the weight count, and each glyph's character. Then for each weight: the weight; for each glyph its
# width, its curve count and six numbers per quadratic curve; then a count of kerned pairs and, for
# each, left glyph * 256 + right glyph and the adjustment.
import base64, io, struct
import uharfbuzz as hb
from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

WEIGHTS = [400, 600, 700, 800, 900]
CHARS = [chr(c) for c in range(32, 127)] + ['£', '’']


class Curves(BasePen):
    """Collects every edge as a quadratic. A straight one bends at its middle."""
    def __init__(self, glyphs):
        super().__init__(glyphs)
        self.out = []
    def _moveTo(self, p): self.start = p
    def _lineTo(self, p):
        a = self._getCurrentPoint()
        if a != p: self.out.append((*a, (a[0] + p[0]) / 2, (a[1] + p[1]) / 2, *p))
    def _qCurveToOne(self, c, p): self.out.append((*self._getCurrentPoint(), *c, *p))
    def _curveToOne(self, *_): raise ValueError('Overpass should only have quadratic curves')
    def _closePath(self): self._lineTo(self.start)


def width(font, text):
    b = hb.Buffer()
    b.add_str(text)
    b.guess_segment_properties()
    # Figures all take the same room, so money does not jitter as it changes.
    hb.shape(font, b, {'tnum': True, 'liga': False})
    return [i.codepoint for i in b.glyph_infos], sum(p.x_advance for p in b.glyph_positions)


out = []
for weight in WEIGHTS:
    f = instantiateVariableFont(TTFont('web/overpass.woff2'), {'wght': weight})
    f.flavor = None
    data = io.BytesIO()
    f.save(data)
    shaper = hb.Font(hb.Face(data.getvalue()))
    if not out:
        out += [f['head'].unitsPerEm, f['hhea'].ascent, f['hhea'].descent, len(CHARS), len(WEIGHTS), *map(ord, CHARS)]
    out.append(weight)
    glyphs, order, alone = f.getGlyphSet(), f.getGlyphOrder(), []
    for c in CHARS:
        ids, w = width(shaper, c)
        assert len(ids) == 1, c
        pen = Curves(glyphs)
        glyphs[order[ids[0]]].draw(pen)
        alone.append(w)
        out += [w, len(pen.out), *(round(v) for curve in pen.out for v in curve)]
    pairs = []
    for i, a in enumerate(CHARS):
        for j, b in enumerate(CHARS):
            k = width(shaper, a + b)[1] - alone[i] - alone[j]
            if k: pairs += [i * 256 + j, k]
    out += [len(pairs) // 2, *pairs]

raw = b''.join(struct.pack('<H', v & 0xffff) for v in out)
with open('app/outlines.blood', 'w') as f:
    f.write('/// Overpass, baked by `tools/font.py`, which describes the layout. SIL Open Font License 1.1.\n')
    f.write('namespace marque.app\n\n')
    f.write(f'pub const OUTLINES: str = "{base64.b64encode(raw).decode()}"\n')
print(len(raw), 'bytes')
