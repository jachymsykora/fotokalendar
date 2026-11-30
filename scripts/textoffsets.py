"""Best (dx,dy) shift per text element between ours and the template."""
import sys
from PIL import Image
ours=Image.open(sys.argv[1]).convert("L"); tmpl=Image.open("kalendář.gif").convert("L")
def ink(im,box,white_text=False):
    c=im.crop(box); return c.point(lambda v: (v if white_text else 255-v))
def best(box,white=False):
    a=ink(tmpl,box,white).load(); w=box[2]-box[0]; h=box[3]-box[1]
    bestv=None
    for dy in range(-2,3):
        for dx in range(-2,3):
            b=ink(ours,(box[0]+dx,box[1]+dy,box[2]+dx,box[3]+dy),white).load()
            s=sum(abs(a[x,y]-b[x,y]) for y in range(h) for x in range(w))
            if bestv is None or s<bestv[0]: bestv=(s,dx,dy)
    s0=sum(abs(a[x,y]-ink(ours,box,white).load()[x,y]) for y in range(h) for x in range(w)) if False else None
    return bestv[1],bestv[2]
for bx,bw,name in ((8,565,"L"),(1291,563,"R")):
    print(name,"header L",best((bx+3,96+1,bx+250,96+37),True),"header R",best((bx+bw-250,96+1,bx+bw-3,96+37),True))
    for i,t in enumerate([41,134,228,321,415,508,602]):
        y=96+t
        print(f" day{i}", "dow",best((bx+3,y+2,bx+200,y+21)),"num",best((bx+3,y+24,bx+120,y+64)),"text",best((bx+3,y+67,bx+300,y+90)))
