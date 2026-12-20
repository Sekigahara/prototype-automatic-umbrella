"""앱에서 쓰는 글자만 담은 Noto Sans KR 서브셋 폰트(WOFF)를 만듭니다.
문구를 바꾼 뒤 새 글자가 생기면 다시 실행하세요:  python3 tools/make_fonts.py
(필요: fontTools. 원본 폰트는 아래 순서로 찾습니다)
  1) Noto Sans CJK KR (.ttc, Linux: fonts-noto-cjk 패키지)
  2) Noto Sans KR 가변 폰트 NotoSansKR-VF.ttf (Windows 글꼴 폴더 등) → 굵기 400·700으로 잘라 씀.
     글자 모양은 1)과 같고, 줄 높이(hhea)는 1)과 같게 맞춰 화면 배치가 달라지지 않게 합니다.
두 폰트 모두 SIL Open Font License 1.1 입니다 (fonts/LICENSE-NotoSansCJK.txt)."""
import glob, os
from fontTools.ttLib import TTCollection, TTFont
from fontTools import subset

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
text = ''.join(open(p, encoding='utf-8').read() for p in glob.glob(ROOT + '/js/*.js') + [ROOT + '/index.html'])
chars = set(text) | set(chr(c) for c in range(0x20, 0x7f)) | set('°·→≥≤—…–‘’“”×±①②③▾▲▼✓')
chars = ''.join(sorted(c for c in chars if ord(c) >= 0x20))

TTC = {'Regular': '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', 'Bold': '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'}
VF = [p for p in ['C:/Windows/Fonts/NotoSansKR-VF.ttf', os.path.expanduser('~/AppData/Local/Microsoft/Windows/Fonts/NotoSansKR-VF.ttf'),
                  '/usr/share/fonts/truetype/noto/NotoSansKR-VF.ttf', os.path.expanduser('~/Library/Fonts/NotoSansKR-VF.ttf')] if os.path.exists(p)]


def source(weight):
    if os.path.exists(TTC[weight]):
        coll = TTCollection(TTC[weight])
        return next(f for f in coll.fonts if 'Noto Sans CJK KR' in f['name'].getDebugName(1))
    if not VF:
        raise SystemExit('Noto Sans CJK KR(.ttc) 또는 NotoSansKR-VF.ttf 를 찾지 못했습니다.')
    from fontTools.varLib import instancer
    font = instancer.instantiateVariableFont(TTFont(VF[0]), {'wght': 400 if weight == 'Regular' else 700})
    font['hhea'].ascent, font['hhea'].descent = 1160, -288   # Noto Sans CJK KR 과 같은 줄 높이
    return font


for weight in ('Regular', 'Bold'):
    font = source(weight)
    opts = subset.Options(); opts.flavor = 'woff'; opts.layout_features = ['*']; opts.name_IDs = ['*']; opts.notdef_outline = True
    s = subset.Subsetter(opts); s.populate(text=chars); s.subset(font)
    out = f'{ROOT}/fonts/NotoSansKR-{weight}-subset.woff'
    font.flavor = 'woff'; font.save(out)
    print(out, os.path.getsize(out) // 1024, 'KB', len(chars), 'chars')
