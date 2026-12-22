"""Android icon and launch resources for the SDK-free test APK.

The IDs below are android.R attributes from AOSP public-final.xml.
The table uses full entries and 32-bit offsets (ResourceTypes.h).
"""
from pathlib import Path
from struct import pack, unpack
from zipfile import ZIP_STORED


def u(*values):
    return pack('<' + 'I'*len(values), *values)


def h(*values):
    return pack('<' + 'H'*len(values), *(v & 65535 for v in values))


def pad(data):
    return data + bytes(-len(data) % 4)


def chunk(kind, header, body):
    return h(kind, 8+len(header)) + u(8+len(header)+len(body)) + header + body


def pool(strings):
    data = bytearray()
    offsets = []
    for text in strings:
        offsets.append(len(data))
        encoded = text.encode('utf-16le')
        data.extend(h(len(encoded)//2) + encoded + h(0))
    return chunk(1, u(len(strings), 0, 0, 28+len(offsets)*4, 0), u(*offsets)+pad(data))


def xml(ids, build):
    """Compile an element tree using the framework's resource IDs."""
    strings = list(ids)
    def idx(s):
        if s not in strings:
            strings.append(s)
        return strings.index(s)
    none = 0xffffffff
    prefix = idx('android')
    ns = idx('http://schemas.android.com/apk/res/android')
    header = u(1, none)

    def tag(name, attrs, children=b''):
        name = u(none, idx(name))
        data = b''
        for key in sorted(attrs, key=lambda a: ids.get(a, 0)):
            val = attrs[key]
            typ, v = (3, idx(val)) if isinstance(val, str) else val
            data += u(ns if key in ids else none, idx(key), v if typ==3 else none, 8+(typ<<24), v)
        return chunk(0x102, header, name+h(20,20,len(attrs),0,0,0)+data)+children+chunk(0x103, header, name)

    root = build(tag)
    return chunk(3,b'',pool(strings)+chunk(0x180,b'',u(*ids.values()))+
                 chunk(0x100,header,u(prefix,ns))+root+chunk(0x101,header,u(prefix,ns)))


ICON = 0x7f030000
THEME = 0x7f040000
ICON_BG = 0x7f010000
WINDOW_BG = 0x7f010001
WAVE = 0x7f020000
LAUNCH = 0x7f020001
LAVENDER = 0xffbaa1ff
DARK = 0xff0b0a11
DRAWABLE = 0x01010199
REF, STRING, FLOAT, DIMENSION, ARGB = 1, 3, 4, 5, 28


def waveform():
    # The PWA mark uses five rounded bars. Map its 36-unit design to the
    # central 72 units of a 108dp adaptive icon so masks do not clip it.
    paths = []
    for x, height in zip([32,43,54,65,76], [14.8,30.8,44.8,30.8,16.8]):
        y = 54-height/2+3.4
        paths.append(f'M{x-3.4:g},{y:g}a3.4,3.4 0 0,1 6.8,0v{height-6.8:g}a3.4,3.4 0 0,1 -6.8,0Z')
    size = (DIMENSION, (108 << 8) | 1)  # 108dp
    viewport = (FLOAT,unpack('<I',pack('<f',108))[0])
    ids = dict(width=0x01010159,height=0x01010155,viewportWidth=0x01010402,
               viewportHeight=0x01010403,fillColor=0x01010404,pathData=0x01010405)
    return xml(ids,lambda tag:tag('vector',dict(width=size,height=size,viewportWidth=viewport,
        viewportHeight=viewport),tag('path',dict(fillColor=(ARGB,LAVENDER),pathData=''.join(paths)))))


def adaptive(themed):
    def build(tag):
        layers = tag('background',dict(drawable=(REF,ICON_BG)))
        layers += tag('foreground',dict(drawable=(REF,WAVE)))
        if themed:
            layers += tag('monochrome',dict(drawable=(REF,WAVE)))
        return tag('adaptive-icon',{},layers)
    return xml(dict(drawable=DRAWABLE),build)


def launch_background():
    return xml(dict(drawable=DRAWABLE,gravity=0x010100af),
               lambda tag:tag('layer-list',{},tag('item',dict(drawable=(REF,WINDOW_BG)))+
                   tag('item',dict(drawable=(REF,WAVE),gravity=(17,0x11)))))


def resources(files):
    names = ['color','drawable','mipmap','style']
    keys = ['icon_bg','window_bg','wave','launch','ic_launcher','VaveTheme']
    def value(kind, data):
        return u(8+(kind<<24),data)
    def simple(key, kind, data):
        return h(8,0)+u(keys.index(key))+value(kind,data)
    def asset(key,path):
        return simple(key,STRING,list(files).index(path))
    def theme(modern):
        items = {
            0x01010054: value(REF, WINDOW_BG if modern else LAUNCH), # windowBackground
            0x01010435: value(ARGB, LAVENDER), # colorAccent
            0x01010451: value(ARGB, DARK), # statusBarColor
            0x01010452: value(ARGB, DARK), # navigationBarColor
        }
        if modern:
            items[0x0101062c] = value(REF,WINDOW_BG) # windowSplashScreenBackground
            items[0x0101062d] = value(REF,ICON) # windowSplashScreenAnimatedIcon
        parent = 0x0103022e  # Theme.Material.NoActionBar
        return h(16,1)+u(keys.index('VaveTheme'),parent,len(items))+b''.join(
            u(attr)+val for attr,val in sorted(items.items()))

    def group(name, variants):
        tid = names.index(name)+1
        count = len(variants[0][2])
        flags = (0x400 if len(variants)>1 else 0) | (0x100 if name=='mipmap' else 0)
        result = chunk(0x202,u(tid,count),u(*([flags]*count)))
        for sdk, density, entries in variants:
            assert len(entries)==count
            # ResTable_config: density at byte 14, sdkVersion at byte 24.
            config = u(64)+bytes(10)+h(density)+bytes(8)+h(sdk)+bytes(38)
            data = bytearray()
            offsets = []
            for entry in entries:
                offsets.append(len(data))
                data.extend(entry)
            header = u(tid,count,20+len(config)+count*4)+config
            result += chunk(0x201,header,u(*offsets)+data)
        return result

    blocks = group('color',[(0,0,[simple('icon_bg',ARGB,0xff171122),simple('window_bg',ARGB,DARK)])])
    blocks += group('drawable',[(0,0,[asset('wave','res/drawable/wave.xml'),
                                     asset('launch','res/drawable/launch.xml')])])
    blocks += group('mipmap',[
        (0,640,[asset('ic_launcher','res/mipmap-xxxhdpi/ic_launcher.png')]),
        (26,0xfffe,[asset('ic_launcher','res/mipmap-anydpi-v26/ic_launcher.xml')]),
        (33,0xfffe,[asset('ic_launcher','res/mipmap-anydpi-v33/ic_launcher.xml')]),
    ])
    blocks += group('style',[(0,0,[theme(False)]),(31,0,[theme(True)])])
    types = pool(names)
    package = u(0x7f)+'app.vave'.encode('utf-16le').ljust(256,b'\0')+u(
        288,len(names),288+len(types),len(keys),0)
    return chunk(2,u(1),pool(files)+chunk(0x200,package,types+pool(keys)+blocks))


def write_resources(apk):
    files = {
        'res/drawable/wave.xml': waveform(),
        'res/drawable/launch.xml': launch_background(),
        'res/mipmap-xxxhdpi/ic_launcher.png': Path('public/icon-192.png').read_bytes(),
        'res/mipmap-anydpi-v26/ic_launcher.xml': adaptive(False),
        'res/mipmap-anydpi-v33/ic_launcher.xml': adaptive(True),
    }
    # First ZIP entry, so its 30-byte header + 14-byte name align the data.
    apk.writestr('resources.arsc',resources(files),compress_type=ZIP_STORED)
    for name, data in files.items():
        apk.writestr(name,data)
