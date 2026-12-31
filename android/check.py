"""Check the packaged binary tables and bundled web assets without an Android runtime."""
from pathlib import Path
from check_branding import check_branding
from struct import unpack_from
from zipfile import ZipFile
import hashlib, zlib, sys

apk_path=Path(sys.argv[1] if len(sys.argv)>1 else 'output/Vave.apk')
with ZipFile(apk_path) as apk:
    assert apk.testzip() is None
    check_branding(apk)
    for item in Path('public').iterdir():
        assert apk.read('assets/'+item.name)==item.read_bytes()
    xml=apk.read('AndroidManifest.xml')
    dex=apk.read('classes.dex')
    adapter=apk.read('classes2.dex')
    assert b'Lapp/vave/BrowserTab;' in adapter and b'Lapp/vave/BrowserTab;' in dex
    assert b'com.android.chrome' in adapter
    assert b'Play in Vave' in adapter and b'ACTION_BUTTON_BUNDLE' in adapter
    for lib in ['vimeo-sdk','hls','dash','mpegts']:
        assert apk.getinfo('assets/'+lib+'.js').file_size > 1000
    assert adapter.startswith(b'dex\n')
    assert unpack_from('<I',adapter,8)[0]==zlib.adler32(adapter[12:])
    assert adapter[12:32]==hashlib.sha1(adapter[32:]).digest()
    for item in [b'Lapp/vave/NetflixControls;',b'handle',b'getActiveSessions',b'com.netflix.mediaclient',b'seekTo']:
        assert item in adapter
    assert b'getActiveNotifications' not in adapter and b'onNotificationPosted' not in adapter

def chunk(data, pos):
    kind, header, length=unpack_from('<HHI',data,pos)
    assert 8<=header<=length and length%4==0 and pos+length<=len(data)
    return kind, header, length

assert chunk(xml,0)==(3,8,len(xml))
i=8
stack=[]
elements=[]
attrs={}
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
        attrs[name]={pool[unpack_from('<I',xml,j+4)[0]]:unpack_from('<I',xml,j+16)[0]
                     for j in range(i+36,i+size,20)}
        assert size==36+unpack_from('<H',xml,i+28)[0]*20
    elif kind==0x103:
        assert stack.pop()==pool[unpack_from('<I',xml,i+20)[0]]
    i+=size
assert not stack and 'activity' in elements and 'app.vave.Main' in pool
assert attrs['uses-sdk']['targetSdkVersion']==36
assert attrs['application']['usesCleartextTraffic']==0
assert attrs['manifest']['versionCode']==12
assert pool[attrs['manifest']['versionName']]=='0.12'
assert pool[attrs['service']['name']]=='app.vave.NetflixControls'
assert pool[attrs['service']['permission']]=='android.permission.BIND_NOTIFICATION_LISTENER_SERVICE'
assert attrs['service']['exported']==0
assert attrs['activity']['launchMode']==2
assert pool[attrs['data']['scheme']]=='vave' and pool[attrs['data']['host']]=='browser'
assert 'android.intent.category.BROWSABLE' in pool and b'receiveAndroidRoom' in adapter
assert 'android.intent.action.SEND' in pool and 'text/plain' in pool
assert b'onNewIntent' in dex and b'receiveShare' in adapter
assert 'android.service.notification.default_filter_types' in pool
assert 'android.service.notification.disabled_filter_types' in pool
assert b'Lapp/vave/NetflixControls;' in dex and b'handle' in dex
assert pool[attrs['manifest']['package']]=='app.vave'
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
def string_at(pos):
    length=0
    shift=0
    while True:
        byte=dex[pos]
        pos+=1
        length|=(byte&127)<<shift
        if byte<128:break
        shift+=7
    assert dex[pos+length]==0
    return dex[pos:pos+length].decode('ascii')
strings=[string_at(pos) for pos, in rows(1,'<I',4)]
assert strings==sorted(set(strings))
assert 'loadDataWithBaseURL' in strings and 'https://app.vave/' in strings
types=[strings[s] for s, in rows(2,'<I',4)]
assert types==sorted(set(types))
for kind in (4,5):
    ids=[(c,n,t) for c,t,n in rows(kind,'<HHI',8)]
    assert ids==sorted(set(ids))
cls,_,parent,interfaces,_,_,data,_=rows(6,'<8I',32)[0]
assert types[cls]=='Lapp/vave/Main;' and types[parent]=='Landroid/app/Activity;'
assert dex[data:data+4]==bytes([0,4,1,4])
assert len(rows(6,'<8I',32))==2
cls,_,parent,_,_,_,data,_=rows(6,'<8I',32)[1]
assert types[cls]=='Lapp/vave/NetworkFilter;' and types[parent]=='Landroid/webkit/WebViewClient;'
assert dex[data:data+6]==bytes([0,1,1,1,5,18])
assert 'shouldInterceptRequest' in strings
assert {'android.intent.action.VIEW','startActivity','createChooser'} <= set(strings)
import re
netflix=re.compile(next(s for s in strings if s.startswith('https://www[.]netflix')))
assert netflix.fullmatch('https://www.netflix.com/watch/12345')
assert netflix.fullmatch('https://www.netflix.com/title/12345')
assert netflix.fullmatch('https://www.netflix.com/')
assert not netflix.fullmatch('https://www.netflix.com.evil.test/watch/12345')
assert not netflix.fullmatch('https://www.netflix.com/watch/12345?redirect=elsewhere')
matcher=re.compile(next(s for s in strings if s.startswith('(?i)')))
for domain in Path('public/ad-filter.js').read_text().split(chr(96))[1].split():
    assert matcher.fullmatch(domain) and matcher.fullmatch('cdn.'+domain.upper()+'.')
    assert not matcher.fullmatch('not'+domain) and not matcher.fullmatch(domain+'.example.org')
for host in ('www.youtube.com','i.ytimg.com','googlevideo.com','13.234.144.150'):
    assert not matcher.fullmatch(host)
print('Checked packaged assets, Android XML, DEX header, tables and activity.')

# Read the signing block independently of the JDK signer. Verify the certificate,
# signed payload and each of the three APK regions using OpenSSL and hashlib.
from struct import pack
from tempfile import TemporaryDirectory
from subprocess import run

def verify_v2(blob):
    end=len(blob)-22
    directory=unpack_from('<I',blob,end+16)[0]
    assert blob[directory-16:directory]==b'APK Sig Block 42'
    length=unpack_from('<Q',blob,directory-24)[0]
    start=directory-length-8
    assert start>0 and unpack_from('<Q',blob,start)[0]==length
    cursor=start+8
    v2=None
    while cursor<directory-24:
        size,kind=unpack_from('<QI',blob,cursor)
        assert size>=4
        if kind==0x7109871a:
            v2=blob[cursor+12:cursor+8+size]
        cursor+=8+size
    assert cursor==directory-24 and v2

    def fields(data):
        while data:
            n=unpack_from('<I',data)[0]
            assert n<=len(data)-4
            yield data[4:4+n]
            data=data[4+n:]

    signers,=fields(v2)
    signer,=fields(signers)
    signed,signatures,public=fields(signer)
    signature,=fields(signatures)
    digests,certificates,attributes,*extra=fields(signed)
    digest,=fields(digests)
    cert,=fields(certificates)
    assert digest[:4]==signature[:4]==pack('<I',0x0103)
    expected,=fields(digest[4:])
    sig,=fields(signature[4:])
    chunks=[]
    for part in (blob[:start],blob[directory:end],blob[end:end+16]+pack('<I',start)+blob[-2:]):
        while part:
            data,part=part[:2**20],part[2**20:]
            chunks.append(hashlib.sha256(pack('<BI',0xa5,len(data))+data).digest())
    assert expected==hashlib.sha256(pack('<BI',0x5a,len(chunks))+b''.join(chunks)).digest()
    with TemporaryDirectory() as tmp:
        pub=Path(tmp)/'pub.pem'
        signature_path=Path(tmp)/'sig.bin'
        signature_path.write_bytes(sig)
        run(['openssl','x509','-inform','DER','-pubkey','-noout','-out',str(pub)],input=cert,check=True)
        assert run(['openssl','pkey','-pubin','-in',str(pub),'-outform','DER'],capture_output=True,check=True).stdout==public
        run(['openssl','dgst','-sha256','-verify',str(pub),'-signature',str(signature_path)],input=signed,check=True)

verify_v2(apk_path.read_bytes())
print('Verified APK v2 signed payload and content digest.')
