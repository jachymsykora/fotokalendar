import sys
from PIL import Image
def dark(p): return sum(p[:3])<450
def rows(im,x0,x1,y0,y1,f=dark):
    rs=[y for y in range(y0,y1) if any(f(im.getpixel((x,y))) for x in range(x0,x1))]
    g=[];s=None;prev=None
    for y in rs:
        if s is None: s=y
        elif y!=prev+1: g.append((s,prev)); s=y
        prev=y
    if s is not None: g.append((s,prev))
    return g
def cols(im,x0,x1,y0,y1,f=dark):
    c=[x for x in range(x0,x1) if any(f(im.getpixel((x,y))) for y in range(y0,y1))]
    return (c[0],c[-1]) if c else None
def lines(im):
    W,H=im.size
    hr=[y for y in range(H) if sum(dark(im.getpixel((x,y))) for x in range(W))>W*0.9]
    vr=[x for x in range(W) if sum(dark(im.getpixel((x,y))) for y in range(H))>H*0.9]
    return hr,vr
im=Image.open(sys.argv[1]).convert("RGB")
if len(sys.argv)>2:
    x0,y0,x1,y1=map(int,sys.argv[2].split(',')); im=im.crop((x0,y0,x1,y1))
W,H=im.size; print("size",W,H)
hr,vr=lines(im); print("hlines",hr); print("vlines",vr)
# first day box
b0=[y for y in hr if y>30][0]; b1=[y for y in hr if y>b0+5][0]
print("box",b0,b1)
for g in rows(im,3,W-3,b0+2,b1-1): print(g, cols(im,3,W-3,g[0],g[1]+1))
white=lambda p: sum(p[:3])>600
print("header white rows", rows(im,4,W-4,1,b0-3,white), "cols", cols(im,4,W-4,2,b0-4,white))
