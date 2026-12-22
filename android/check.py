"""Check the packaged binary tables and bundled web assets without an Android runtime."""
from pathlib import Path
from struct import unpack_from
from zipfile import ZipFile
import hashlib, zlib

with ZipFile('output/Vave.apk') as apk:
    assert apk.testzip() is None
    for item in Path('public').iterdir():
        assert apk.read('assets/'+item.name)==item.read_bytes()
    xml=apk.read('AndroidManifest.xml')
    dex=apk.read('classes.dex')

def chunk(data, pos):
    kind, header, length=unpack_from('<HHI',data,pos)
    assert 8<=header<=length and length%4==0 and pos+length<=len(data)
    return kind, header, length

assert chunk(xml,0)==(3,8,len(xml))
i=8
stack=[]
elements=[]
while i<len(xml):
    kind,header,size=chunk(xml,i)
    if kind==1:
        count,_,_,start,_=unpack_from('<5I',xml,i+8)
        pool=[]
        for offset in unpack_from('<%dI'%count,xml,i+header):
            p=i+start+offset
            n=unpack_from('<H',xml,p)[0]
            pool.append(xml[p+2:p+2+2*n].decode('utf-16le'))
    elif kind==0x102:
        name=pool[unpack_from('<I',xml,i+20)[0]]
        elements.append(name)
        stack.append(name)
        assert size==36+unpack_from('<H',xml,i+28)[0]*20
    elif kind==0x103:
        assert stack.pop()==pool[unpack_from('<I',xml,i+20)[0]]
    i+=size
assert not stack and 'activity' in elements and 'app.vave.Main' in pool
assert dex[:8]==b'dex\n035\0'
assert unpack_from('<I',dex,8)[0]==zlib.adler32(dex[12:])
assert dex[12:32]==hashlib.sha1(dex[32:]).digest()
def words(pos,n):return unpack_from('<%dI'%n,dex,pos)
length,header,endian,_,_,table=words(32,6)
assert (length,header,endian)==(len(dex),112,0x12345678)
sections=[words(table+4+12*i,3) for i in range(words(table,1)[0])]
assert list(sorted(sections,key=lambda s:s[2]))==sections
for i in range(1,7):assert words(48+8*i,2)==sections[i][1:]
def rows(kind,fmt,stride):
    _,count,pos=next(s for s in sections if s[0]==kind)
    return [unpack_from(fmt,dex,pos+stride*i) for i in range(count)]
strings=[dex[pos+1:dex.index(0,pos+1)].decode() for pos, in rows(1,'<I',4)]
assert strings==sorted(set(strings))
types=[strings[s] for s, in rows(2,'<I',4)]
assert types==sorted(set(types))
for kind in (4,5):
    ids=[(c,n,t) for c,t,n in rows(kind,'<HHI',8)]
    assert ids==sorted(set(ids))
cls,_,parent,interfaces,_,_,data,_=rows(6,'<8I',32)[0]
assert types[cls]=='Lapp/vave/Main;' and types[parent]=='Landroid/app/Activity;'
assert dex[data:data+4]==bytes([0,4,1,3])
print('Checked packaged assets, Android XML, DEX header, tables and activity.')
