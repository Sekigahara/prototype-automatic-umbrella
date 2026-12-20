"""index.html + css + js + 폰트를 한 파일로 묶습니다 → dist/weather-simulator.html
더블클릭만으로 실행되는 한 파일짜리 시뮬레이터입니다 (인터넷 불필요).
소스(js/, css/)를 고친 뒤 다시 실행하세요:  python3 tools/build_standalone.py"""
import base64, os, re
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
rd = lambda p: open(os.path.join(ROOT, p), encoding='utf-8').read()
html = rd('index.html')
def font_css():
    css = rd('css/fonts.css')
    def rep(m):
        b = base64.b64encode(open(os.path.join(ROOT, 'css', m.group(1)), 'rb').read()).decode()
        return f"url('data:font/woff;base64,{b}')"
    return re.sub(r"url\('([^']+\.woff)'\)", rep, css)
html = html.replace('<link rel="stylesheet" href="css/fonts.css">', '<style>\n' + font_css() + '\n</style>')
html = html.replace('<link rel="stylesheet" href="css/style.css">', '<style>\n' + rd('css/style.css') + '\n</style>')
html = re.sub(r'<script src="(js/[^"]+)"></script>', lambda m: '<script>\n' + rd(m.group(1)).replace('</script', '<\\/script') + '\n</script>', html)
os.makedirs(os.path.join(ROOT, 'dist'), exist_ok=True)
out = os.path.join(ROOT, 'dist', 'weather-simulator.html')
open(out, 'w', encoding='utf-8', newline='\n').write(html)
print(out, os.path.getsize(out) // 1024, 'KB')
