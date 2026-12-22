"""Resolve the launcher's resource references directly from the signed package."""
from pathlib import Path
from struct import unpack_from
from zipfile import ZIP_STORED


def read(data, pos):
    return unpack_from('<I',data,pos)[0]


def chunks(data, offset):
    while offset < len(data):
        kind, header, size = unpack_from('<HHI',data,offset)
        assert size >= header >= 8 and size%4 == 0 and offset+size <= len(data)
        yield kind, header, data[offset:offset+size]
        offset += size


def strings(data):
    base = read(data,20)
    result = []
    for i in range(read(data,8)):
        start = base + read(data,28+4*i)
        count = unpack_from('<H',data,start)[0]
        result.append(data[start+2:start+2+2*count].decode('utf-16le'))
    return result


def elements(data):
    result = []
    for kind, header, block in chunks(data,8):
        if kind == 1:
            names = strings(block)
        if kind == 0x180:
            ids = unpack_from('<%dI'%((len(block)-header)//4),block,header)
        if kind == 0x102:
            attrs = {}
            for i in range(36,len(block),20):
                name = read(block,i+4)
                if name >= len(ids):
                    continue
                val = read(block,i+16)
                attrs[ids[name]] = names[val] if block[i+15]==3 else val
            result.append((names[read(block,20)],attrs))
    return result


def check_branding(apk):
    entry = apk.getinfo('resources.arsc')
    assert entry.compress_type == ZIP_STORED
    apk.fp.seek(entry.header_offset+26)
    name_len, extra_len = unpack_from('<HH', apk.fp.read(4))
    assert (entry.header_offset+30+name_len+extra_len)%4 == 0
    data = apk.read(entry)
    assert unpack_from('<HHII',data)==(2,12,len(data),1)
    (kind,_,paths),(package,size,table) = chunks(data,12)
    assert kind==1 and package==0x200 and size==288 and read(table,8)==127
    assert table[12:268].decode('utf-16le').strip('\0')=='app.vave'
    files = strings(paths)
    values = {}
    for kind, header, block in chunks(table,size):
        if kind!=0x201:
            continue
        tid, count, base = unpack_from('<III',block,8)
        sdk = unpack_from('<H',block,44)[0]
        for index in range(count):
            pos = base+read(block,header+4*index)
            key = (0x7f000000 | tid<<16 | index,sdk)
            if block[pos+2]&1:
                assert read(block,pos+8)==0x0103022e
                values[key]={read(block,j):read(block,j+8)
                             for j in range(pos+16,pos+16+12*read(block,pos+12),12)}
            else:
                val = read(block,pos+12)
                values[key] = files[val] if block[pos+11]==3 else val
    app = dict(elements(apk.read('AndroidManifest.xml')))['application']
    launcher = app[0x01010002]
    theme = app[0x01010000]
    assert app[0x0101052c] == launcher
    assert apk.read(values[launcher,0]) == Path('public/icon-192.png').read_bytes()
    for sdk in (26,33):
        icon = dict(elements(apk.read(values[launcher,sdk])))
        assert 'adaptive-icon' in icon
        background = icon['background'][0x01010199]
        assert values[background,0] == 0xff171122
        wave = icon['foreground'][0x01010199]
        if sdk == 33:
            assert icon['monochrome'][0x01010199] == wave
        vector = dict(elements(apk.read(values[wave,0])))
        assert vector['path'][0x01010404] == 0xffbaa1ff
        path = vector['path'][0x01010405]
        assert path.count('M') == 5
    launch = values[theme,0][0x01010054]
    layers = elements(apk.read(values[launch,0]))
    assert layers[2][1][0x01010199]==wave and layers[2][1][0x010100af]==17
    assert values[layers[1][1][0x01010199],0]==0xff0b0a11
    assert values[theme,31][0x0101062d] == launcher
    assert values[values[theme,31][0x0101062c],0]==0xff0b0a11
    print('Verified launcher, round and themed icons, startup resources and ZIP alignment.')
    return path
