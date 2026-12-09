# Uso: npm run icons:subset  (ou: python scripts/icons/subset-icons.py [raiz] [fonte.woff2] [saida.woff2])
# Gera a fonte de ícones enxuta: instância estática (FILL 0, GRAD 0, opsz 24, wght 400)
# só com os ícones citados em src/index.html, src/renderer/*.js e src/style.css.
# Entrada padrão: node_modules/material-symbols/material-symbols-outlined.woff2 (fonte completa).
# Saída padrão: src/assets/fonts/material-symbols-outlined.woff2 + material-symbols-icons.txt.
# Requer fontTools (pip install fonttools). Sem o módulo brotli, usa o shim em pyshim/ (zlib do Node).
import re, sys, glob, os

HERE = os.path.dirname(os.path.abspath(__file__))
try:
    import brotli  # noqa: F401
except ImportError:
    sys.path.insert(0, os.path.join(HERE, 'pyshim'))

from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

args = sys.argv[1:]
root = os.path.abspath(args[0]) if len(args) > 0 else os.path.abspath(os.path.join(HERE, '..', '..'))
src = args[1] if len(args) > 1 else os.path.join(root, 'node_modules', 'material-symbols', 'material-symbols-outlined.woff2')
out = args[2] if len(args) > 2 else os.path.join(root, 'src', 'assets', 'fonts', 'material-symbols-outlined.woff2')
icons_txt = os.path.join(os.path.dirname(out), 'material-symbols-icons.txt')

text = ''
for p in [os.path.join(root, 'src', 'index.html'), os.path.join(root, 'src', 'style.css')] + sorted(glob.glob(os.path.join(root, 'src', 'renderer', '*.js'))):
    with open(p, encoding='utf-8') as fh:
        text += fh.read()
tokens = set(re.findall(r'[a-z][a-z0-9_]*', text))
f = TTFont(src)
# nome da ligadura (inclui apelidos) -> glifo, lido da tabela GSUB
rev = {g: chr(c) for c, g in f.getBestCmap().items()}
lig = {}
for lk in f['GSUB'].table.LookupList.Lookup:
    for st in lk.SubTable:
        st = getattr(st, 'ExtSubTable', st)
        for first, ligs in getattr(st, 'ligatures', {}).items():
            for l in ligs:
                try:
                    name = ''.join(rev[g] for g in [first] + list(l.Component))
                except KeyError:
                    continue
                lig.setdefault(name, l.LigGlyph)
icons = sorted(set(lig[t] for t in tokens if t in lig))
print('ligaduras na fonte:', len(lig))
f = instancer.instantiateVariableFont(f, {'FILL': 0, 'GRAD': 0, 'opsz': 24, 'wght': 400})
opts = subset.Options()
opts.layout_closure = False
opts.layout_features = ['rlig', 'rclt', 'liga']
opts.flavor = 'woff2'
opts.name_IDs = ['*']
opts.notdef_outline = True
opts.glyph_names = True
sub = subset.Subsetter(opts)
chars = 'abcdefghijklmnopqrstuvwxyz0123456789_'
sub.populate(glyphs=icons, text=chars)
sub.subset(f)
f.flavor = 'woff2'
f.save(out)
print(len(icons), 'icons;', os.path.getsize(out), 'bytes ->', out)
with open(icons_txt, 'w', encoding='utf-8', newline='\n') as fh:
    fh.write('\n'.join(sorted(t for t in tokens if t in lig)) + '\n')
