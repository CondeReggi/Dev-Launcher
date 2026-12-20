# Regenera src/renderer/fonts/lucide-subset.woff2 (subset de Lucide con alias de emojis).
# Para sumar un icono: agregarlo a E (emoji -> nombre Lucide) o a `extra` (uso via CSS),
# correr esto y, si es un emoji, sumar su codigo al unicode-range de theme/tokens.css.
#   npm pack lucide-static   (descomprimir aparte)      pip install fonttools brotli
# uso: build_icons.py <lucide/font dir> <out.woff2> <names.json>
import sys,json
from fontTools.ttLib import TTFont
from fontTools import subset
d,out,names=sys.argv[1:4]
def shift(f,dy=-150):
    # el glifo de Lucide apoya en la linea base; se baja para centrarlo con el texto
    g=f['glyf']
    for n in f.getGlyphOrder():
        x=g[n]
        if x.isComposite(): continue
        if x.numberOfContours>0: x.coordinates.translate((0,dy)); x.recalcBounds(g)
    for t,a,b in (('hhea','ascent','descent'),('OS/2','sTypoAscender','sTypoDescender')):
        setattr(f[t],a,850); setattr(f[t],b,-150)
    f['hhea'].lineGap=0; f['OS/2'].sTypoLineGap=0; f['OS/2'].usWinAscent=850; f['OS/2'].usWinDescent=150
f=TTFont(d+'/lucide.woff2'); cps=json.load(open(d+'/codepoints.json'))
E={0x1F4C1:'folder',0x1F4C2:'folder-open',0x1F4F1:'smartphone',0x1F9FE:'receipt-text',0x1F4CA:'chart-column',0x1F4CB:'clipboard-list',0x1F4E7:'mail',0x25A6:'qr-code',0x1F50D:'search',0x1F4F7:'camera',0x1F39E:'film',0x1F3B5:'music',0x1F4B0:'wallet',0x1F4AA:'biceps-flexed',0x1F9F9:'brush-cleaning',0x1F527:'wrench',0x1F510:'lock-keyhole',0x1F465:'users',0x1F4B3:'credit-card',0x21A9:'undo-2',0x1F514:'bell',0x1F4E1:'radio-tower',0x1F4C4:'file-text',0x1F511:'key-round',0x1F4DD:'file-pen-line',0x2699:'settings',0x1F5C2:'layers',0x1F4BE:'save',0x21BA:'rotate-ccw',0x1F3F7:'tag',0x1F525:'flame',0x21BB:'rotate-cw',0x1F6E1:'shield',0x26A1:'zap',0x267E:'infinity',0x1F3CB:'dumbbell',0x1F4FA:'tv',0x2795:'plus',0x1F4DC:'scroll-text',0x1F5D3:'calendar-days',0x1F4C8:'trending-up',0x1F4C5:'calendar',0x23F1:'timer',0x2705:'circle-check-big',0x1F3B2:'dices',0x2715:'x',0x2716:'x',0x2717:'x',0x1F3C6:'trophy',0x1F938:'person-standing',0x1F9D8:'flower-2',0x23ED:'skip-forward',0x1F517:'link',0x2714:'check',0x2713:'check',0x27F3:'refresh-cw',0x2630:'menu',0x25A6:'qr-code',0x2197:'arrow-up-right',0x1F5D1:'trash-2',0x1F441:'eye',0x238B:'power',0x26A0:'triangle-alert',0x1F553:'clock',0x1F552:'clock',0x270E:'pencil',0x29C9:'copy',0x1F50A:'volume-2',0x1F507:'volume-x',0x1F576:'eye-off',0x23F8:'pause',0x23F3:'hourglass',0x1F6E0:'hammer',0x1F6AB:'ban',0x2315:'git-branch',0x25B6:'play',0x2606:'star',0x1F5A5:'monitor',0x2B07:'download',0x1F5BC:'image',0x1F3AC:'clapperboard',0x2601:'cloud',0x1F4BB:'laptop',0x1F464:'user'}
extra='''box server monitor layers fingerprint-pattern link-2 smartphone database webhook code code-xml cpu terminal square-terminal rocket folder folder-open git-branch copy check play square power circle-dot search triangle-alert chevron-right command hexagon blocks plug credit-card receipt-text chart-column mail qr-code scan-line scan-qr-code camera clapperboard audio-lines wallet chart-pie biceps-flexed hard-drive wrench lock-keyhole users undo-2 bell radio-tower braces key-round file-pen-line settings layers-2 clipboard-list info circle-x loader git-fork fuel globe file-code package network activity'''.split()
miss=[n for n in list(E.values())+extra if n not in cps]
if miss: print('FALTAN',miss); 
for _t in ('GSUB','GPOS','GDEF'):
    if _t in f: del f[_t]
cm={}
best=f.getBestCmap()
for e,n in E.items():
    if n in cps: cm[e]=best[cps[n]]
ex={n:cps[n] for n in extra if n in cps}
for n,c in ex.items(): cm[c]=best[c]
for t in f['cmap'].tables:
    t.cmap=dict(cm) if t.format==12 else {k:v for k,v in cm.items() if k<0x10000}
if not any(t.format==12 for t in f['cmap'].tables):
    from fontTools.ttLib.tables._c_m_a_p import CmapSubtable
    t=CmapSubtable.newSubtable(12); t.platformID=3;t.platEncID=10;t.language=0;t.format=12;t.reserved=0;t.length=0;t.nGroups=0;t.cmap=dict(cm); f['cmap'].tables.append(t)
o=subset.Options(); o.flavor='woff2'; o.layout_features=[]
s=subset.Subsetter(o); s.populate(unicodes=list(cm)); s.subset(f); shift(f); f.flavor='woff2'; f.save(out)
json.dump({k:'%x'%v for k,v in ex.items()},open(names,'w'))
print('range:',', '.join('U+%X'%c for c in sorted(cm) if c not in ex.values()))
print(json.dumps({k:'%x'%v for k,v in ex.items()}))
h=f['hhea'];print('upm',f['head'].unitsPerEm,h.ascent,h.descent)
