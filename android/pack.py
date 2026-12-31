"""Android debug packager. Emits binary XML and Dalvik 035 for one activity."""
from struct import pack_into
from branding import ICON, THEME, h, u, pad, xml, write_resources
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import hashlib, zlib, re, sys

def leb(n): return bytes([n]) if n<128 else bytes([128|(n&127)])+leb(n>>7)
def manifest():
    ids={'theme':0x1010000,'label':0x1010001,'name':0x1010003,'exported':0x1010010,
         'configChanges':0x101001f,'windowSoftInputMode':0x101022b,'minSdkVersion':0x101020c,
         'versionCode':0x101021b,'versionName':0x101021c,'targetSdkVersion':0x1010270,
         'allowBackup':0x1010280,'hardwareAccelerated':0x10102d3,'usesCleartextTraffic':0x10104ec}
    ids.update(scheme=0x01010027,host=0x01010028,launchMode=0x0101001d,mimeType=0x01010026,permission=0x01010006,value=0x01010024,icon=0x01010002,roundIcon=0x0101052c)
    return xml(ids,manifest_root)

def manifest_root(tag):
    launcher=tag('intent-filter',{},tag('action',{'name':'android.intent.action.MAIN'})+
                 tag('category',{'name':'android.intent.category.LAUNCHER'}))
    share=tag('intent-filter',{'label':'Watch in Vave'},tag('action',{'name':'android.intent.action.SEND'})+
              tag('category',{'name':'android.intent.category.DEFAULT'})+tag('data',{'mimeType':'text/plain'}))
    handoff=tag('intent-filter',{},tag('action',{'name':'android.intent.action.VIEW'})+
                tag('category',{'name':'android.intent.category.DEFAULT'})+
                tag('category',{'name':'android.intent.category.BROWSABLE'})+
                tag('data',{'scheme':'vave','host':'browser'}))
    activity=tag('activity',{'name':'app.vave.Main','exported':(18,0xffffffff),
        'launchMode':(16,2),'configChanges':(17,0x4a0),'windowSoftInputMode':(17,0x10)},launcher+share+handoff)
    service=tag('service',{'name':'app.vave.NetflixControls','exported':(18,0),
        'label':'Vave playback controls','permission':'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE'},
        tag('intent-filter',{},tag('action',{'name':'android.service.notification.NotificationListenerService'}))+
        tag('meta-data',{'name':'android.service.notification.default_filter_types','value':''})+
        tag('meta-data',{'name':'android.service.notification.disabled_filter_types','value':'conversations|alerting|ongoing|silent'}))
    app=tag('application',{'label':'Vave','icon':(1,ICON),'roundIcon':(1,ICON),'theme':(1,THEME),'allowBackup':(18,0),
        'hardwareAccelerated':(18,0xffffffff),'usesCleartextTraffic':(18,0)},activity+service)
    root=tag('manifest',{'package':'app.vave','versionCode':(16,30),'versionName':'3.0'},
        tag('uses-sdk',{'minSdkVersion':(16,26),'targetSdkVersion':(16,36)})+
        tag('uses-permission',{'name':'android.permission.INTERNET'})+
        tag('uses-permission',{'name':'android.permission.ACCESS_NETWORK_STATE'})+
        tag('uses-permission',{'name':'android.permission.RECORD_AUDIO'})+
        tag('uses-permission',{'name':'android.permission.MODIFY_AUDIO_SETTINGS'})+app)
    return root

Main='Lapp/vave/Main;'
Activity='Landroid/app/Activity;'
Context='Landroid/content/Context;'
View='Landroid/view/View;'
Group='Landroid/view/ViewGroup;'
Frame='Landroid/widget/FrameLayout;'
Layout='Landroid/view/ViewGroup$LayoutParams;'
Web='Landroid/webkit/WebView;'
Settings='Landroid/webkit/WebSettings;'
Client='Landroid/webkit/WebViewClient;'
Filter='Lapp/vave/NetworkFilter;'
Request='Landroid/webkit/WebResourceRequest;'
Response='Landroid/webkit/WebResourceResponse;'
Uri='Landroid/net/Uri;'
Intent='Landroid/content/Intent;'
Pattern='Ljava/util/regex/Pattern;'
Matcher='Ljava/util/regex/Matcher;'
domains=Path('public/ad-filter.js').read_text().split(chr(96))[1].split()
assert domains and all(re.fullmatch('[a-z0-9.-]+',d) for d in domains)
domain_pattern=r'(?i)(?:.*\.)?(?:'+'|'.join(map(re.escape,domains))+r')\.?'
Callback='Landroid/webkit/ValueCallback;'
Runnable='Ljava/lang/Runnable;'
Obj='Ljava/lang/Object;'
Str='Ljava/lang/String;'
Bundle='Landroid/os/Bundle;'
interfaces=(Callback,Runnable)
fields={'page':Web,'shell':Web,'layout':Layout,'reply':'I'}
strings=set()
types={Main,Activity,*interfaces,*fields.values()}
methods=set()
def method(cls,name,result,*args):
    if isinstance(methods,set): methods.add((cls,name,(result,args)))
    return cls,name,(result,args)
ctor=method(Main,'<init>','V')
create=method(Main,'onCreate','V',Bundle)
incoming=method(Main,'onNewIntent','V',Intent)
run=method(Main,'run','V')
receive=method(Main,'onReceiveValue','V',Obj)
filter_ctor=method(Filter,'<init>','V')
intercept=method(Filter,'shouldInterceptRequest',Response,Web,Request)
code={}
labels={}
fix=[]
def emit(*args): ins.extend(args)
def index(group,item):
    if isinstance(group,set):
        group.add(item)
        return 0
    return group.index(item)
def const(r,n): emit(0x13+r*256,n)
def literal(r,s): emit(0x1a+r*256,index(strings,s))
def new(r,t): emit(0x22+r*256,index(types,t))
def call(cls,name,result,args,regs,op=0x6e):
    ident=method(cls,name,result,*args)
    reg=sum(r<<(4*i) for i,r in enumerate(regs))
    emit(op+len(regs)*4096+(reg>>16)*256,index(methods,ident),reg)
def init(cls,args,*regs): call(cls,'<init>','V',args,regs,0x70)
def result(r,obj=True): emit((0xc if obj else 0xa)+256*r)
def field(r,k,put=False):
    op=(0x59 if put else 0x52)+(0 if k=='reply' else 2)
    emit(op+r*256+10*4096,1+sorted(fields).index(k))
def label(s): labels[s]=len(ins)
def jump(s,op=0x29): fix.append((len(ins),s));emit(op,0)
def zero(r,s): jump(s,0x38+r*256)
def schedule():
    field(1,'shell')
    emit(0x16+256*4,120) # const-wide/16
    call(View,'postDelayed','Z',[Runnable,'J'],[1,10,4,5])
    emit(0xe)
def evaluate(view,script,cb):
    call(Web,'evaluateJavascript','V',[Str,Callback],[view,script,cb])
def finish(key,inputs):
    for pos,s in fix: ins[pos+1]=labels[s]-pos
    code[key]=h(10+inputs,inputs,6,0)+u(0,len(ins))+h(*ins)
    ins.clear();fix.clear();labels.clear()
ins=[]
def assemble():
    init(Activity,[],10);emit(0xe);finish(ctor,1)
    call(Activity,'onCreate','V',[Bundle],[10,11],0x6f)
    new(0,Frame);init(Frame,[Context],0,10)
    const(3,1)
    call(View,'setFitsSystemWindows','V',['Z'],[0,3])
    for key,r in [('shell',1),('page',2)]:
        new(r,Web);init(Web,[Context],r,10);field(r,key,True)
        const(3,-1)
        emit(0x14+3*256,0x0a11,0xff0b)
        call(View,'setBackgroundColor','V',['I'],[r,3])
        call(Web,'getSettings',Settings,[],[r]);result(4)
        const(3,1)
        for name in ['setJavaScriptEnabled','setDomStorageEnabled']:
            call(Settings,name,'V',['Z'],[4,3])
        const(3,0)
        call(Settings,'setMediaPlaybackRequiresUserGesture','V',['Z'],[4,3])
        call(Settings,'setAllowContentAccess','V',['Z'],[4,3])
        call(Settings,'setAllowFileAccess','V',['Z'],[4,3])
        new(5,Client);init(Client,[],5)
        call(Web,'setWebViewClient','V',[Client],[r,5])
        if key=='shell':
            call('Lapp/vave/VoicePermissions;','configure','V',[Activity,Web],[10,1],0x71)
            call(Group,'addView','V',[View],[0,1])
        else:
            literal(3,domain_pattern)
            call('Lapp/vave/PageBrowser;','configure','V',[Activity,Web,Str],[10,r,3],0x71)
            new(6,Layout);const(7,-1);const(8,0)
            init(Layout,['I','I'],6,7,8)
            call(Group,'addView','V',[View,Layout],[0,2,6])
            call(View,'getLayoutParams',Layout,[],[2]);result(6);field(6,'layout',True)
    call(Activity,'setContentView','V',[View],[10,0])
    literal(3,'file:///android_asset/index.html')
    call(Web,'loadUrl','V',[Str],[1,3])
    schedule();finish(create,2)

    call(Activity,'onNewIntent','V',[Intent],[10,11],0x6f)
    call(Activity,'setIntent','V',[Intent],[10,11])
    field(1,'shell')
    call('Lapp/vave/BrowserTab;','receiveShare','V',[Activity,Web],[10,1],0x71)
    emit(0xe);finish(incoming,2)

    field(1,'shell')
    literal(2,'window.hostPoll ? encodeURIComponent(window.hostPoll()) : ""')
    evaluate(1,2,10)
    emit(0xe);finish(run,1)

    # A single outstanding callback distinguishes app commands from untrusted page data.
    field(0,'reply');zero(0,'shell')
    const(0,0);field(0,'reply',True)
    zero(11,'end')
    emit(0x1f+11*256,index(types,Str))
    literal(1,'window.hostReply(')
    call(Str,'concat',Str,[Str],[1,11]);result(1)
    literal(2,')')
    call(Str,'concat',Str,[Str],[1,2]);result(1)
    field(2,'shell');evaluate(2,1,0)
    jump('end')
    label('shell')
    zero(11,'end')
    emit(0x1f+11*256,index(types,Str))
    call(Str,'length','I',[],[11]);result(1,False)
    const(2,4);jump('end',0x34+1*256+2*4096)
    emit(0xd8+1*256,0xff01) # length - 1
    const(2,2)
    call(Str,'substring',Str,['I','I'],[11,2,1]);result(3)
    call('Landroid/net/Uri;','decode',Str,[Str],[3],0x71);result(3)
    const(2,1)
    call(Str,'charAt','C',['I'],[11,2]);result(4,False)
    field(5,'page')
    for command in 'UJTHYBFNMICS':
        const(6,ord(command));jump(command,0x32+4*256+6*4096)
    jump('end')
    label('S')
    field(6,'shell')
    call('Lapp/vave/PageBrowser;','sendMedia','V',[Web],[6],0x71)
    jump('end')
    label('C')
    field(6,'shell')
    call('Lapp/vave/BrowserTab;','open','V',[Activity,Web,Str],[10,6,3],0x71)
    jump('end')
    label('I')
    field(6,'shell')
    call('Lapp/vave/BrowserTab;','receiveShare','V',[Activity,Web],[10,6],0x71)
    jump('end')
    label('M')
    field(6,'shell')
    call('Lapp/vave/NetflixControls;','handle','V',[Web,Str],[6,3],0x71)
    jump('end')
    label('N')
    # Launch only canonical Netflix links outside both WebViews. A chooser
    # lets Android select the installed app or a browser and keeps Vave open.
    literal(6,r'https://www[.]netflix[.]com/(?:(?:watch|title)/[1-9][0-9]{0,11})?')
    call(Str,'matches','Z',[Str],[3,6]);result(7,False)
    zero(7,'end')
    call(Uri,'parse',Uri,[Str],[3],0x71);result(6)
    new(7,Intent)
    literal(8,'android.intent.action.VIEW')
    init(Intent,[Str,Uri],7,8,6)
    literal(8,'Open Netflix')
    call(Intent,'createChooser',Intent,[Intent,'Ljava/lang/CharSequence;'],[7,8],0x71);result(7)
    call(Activity,'startActivity','V',[Intent],[10,7])
    jump('end')
    label('F')
    literal(6,'1')
    call(Str,'equals','Z',[Obj],[3,6]);result(7,False)
    call('Lapp/vave/PageBrowser;','setFilter','V',[Web,'Z'],[5,7],0x71);jump('end')
    label('U')
    call('Lapp/vave/PageBrowser;','clearMedia','V',[],[] ,0x71)
    call(Web,'loadUrl','V',[Str],[5,3]);jump('end')
    label('B')
    call(Web,'goBack','V',[],[5]);jump('end')
    label('Y')
    # Keep the official YouTube player independent of the browser filter.
    call('Lapp/vave/PageBrowser;','clearMedia','V',[],[] ,0x71)
    new(6,Client);init(Client,[],6)
    call(Web,'setWebViewClient','V',[Client],[5,6])
    # Give YouTube the app package identity per the embedded player requirements.
    field(4,'page')
    literal(5,'https://app.vave/')
    emit(0x3607) # move-object v6, v3 (bundled player HTML)
    literal(7,'text/html');literal(8,'UTF-8');const(9,0)
    load=method(Web,'loadDataWithBaseURL','V',Str,Str,Str,Str,Str)
    emit(0x0674,index(methods,load),4) # invoke-virtual/range {v4 .. v9}
    jump('end')
    label('J')
    field(2,'reply',True)
    evaluate(5,3,10)
    emit(0xe)
    label('T')
    call('Ljava/lang/Float;','parseFloat','F',[Str],[3],0x71);result(6,False)
    call(View,'setTranslationY','V',['F'],[5,6]);jump('end')
    label('H')
    call('Ljava/lang/Integer;','parseInt','I',[Str],[3],0x71);result(6,False)
    field(7,'layout')
    emit(0x59+6*256+7*4096,0) # ViewGroup.LayoutParams.height
    call(View,'setLayoutParams','V',[Layout],[5,7])
    label('end')
    schedule();finish(receive,2)

    # The website client has its own immutable host matcher. Android invokes
    # shouldInterceptRequest on a worker thread, so never touch UI state here.
    init(Client,[],10)
    literal(0,domain_pattern)
    call(Pattern,'compile',Pattern,[Str],[0],0x71);result(1)
    emit(0x5b+1*256+10*4096,5) # iput-object NetworkFilter.hosts
    emit(0xe);finish(filter_ctor,1)

    call(Request,'getUrl',Uri,[],[12],0x72);result(0)
    call(Uri,'getHost',Str,[],[0]);result(1)
    zero(1,'pass')
    emit(0x54+2*256+10*4096,5) # iget-object NetworkFilter.hosts
    call(Pattern,'matcher',Matcher,['Ljava/lang/CharSequence;'],[2,1]);result(3)
    call(Matcher,'matches','Z',[],[3]);result(4,False)
    zero(4,'pass')
    new(0,Response)
    literal(1,'text/plain');literal(2,'UTF-8');const(3,0)
    init(Response,[Str,Str,'Ljava/io/InputStream;'],0,1,2,3)
    emit(0x11) # return-object
    label('pass')
    const(0,0);emit(0x11)
    finish(intercept,3)

def shorty(proto): return ''.join(t[0] for t in (proto[0],*proto[1]))
def dex():
    global strings,types,methods
    assemble()
    protos=set()
    for cls,name,proto in methods:
        types.update([cls,proto[0],*proto[1]])
        strings.update([name,shorty(proto)])
        protos.add(proto)
    strings=sorted(strings|types|set(fields)|{'height','hosts'})
    types=sorted(types)
    protos=sorted(protos)
    methods=sorted(methods)
    assemble()
    S,T,P,M=strings.index,types.index,protos.index,methods.index
    file=bytearray(112)
    sections=[(0,1,0)]
    def add(kind,count,data):
        sections.append((kind,count,len(file)))
        file.extend(data)
    add(1,len(strings),bytes(4*len(strings)))
    add(2,len(types),b''.join(u(S(t)) for t in types))
    add(3,len(protos),bytes(12*len(protos)))
    add(4,6,h(T(Layout),T('I'))+u(S('height'))+b''.join(h(T(Main),T(fields[k]))+u(S(k)) for k in sorted(fields))+h(T(Filter),T(Pattern))+u(S('hosts')))
    add(5,len(methods),b''.join(h(T(c),P(p))+u(S(n)) for c,n,p in methods))
    add(6,2,bytes(64))
    data_off=len(file)
    lists=sorted({args for _,args in protos if args}|{interfaces})
    offsets={():0}
    sections.append((0x1001,len(lists),len(file)))
    for args in lists:
        offsets[args]=len(file)
        file.extend(pad(u(len(args))+h(*map(T,args))))
    for i,p in enumerate(protos):
        pos=sections[3][2]+i*12
        file[pos:pos+12]=u(S(shorty(p)),T(p[0]),offsets[p[1]])
    sections.append((0x2002,len(strings),len(file)))
    for i,s in enumerate(strings):
        pack_into('<I',file,112+i*4,len(file))
        file.extend(leb(len(s))+s.encode('ascii')+b'\0')
    file.extend(bytes(-len(file)%4))
    sections.append((0x2001,len(code),len(file)))
    functions={}
    for key in sorted(code):
        functions[key]=len(file)
        file.extend(pad(code[key]))
    class_data=leb(0)+leb(4)+leb(1)+leb(4)
    for i in range(4):class_data+=leb(1)+leb(2)
    for group in [[ctor],sorted([create,incoming,run,receive])]:
        prev=0
        for key in group:
            class_data+=leb(M(key)-prev)+leb(0x10001 if key==ctor else 1)+leb(functions[key])
            prev=M(key)
    pos=sections[6][2]
    file[pos:pos+32]=u(T(Main),1,T(Activity),offsets[interfaces],0xffffffff,0,len(file),0)
    # One private final field (field ID 5), constructor and public override.
    filter_data=leb(0)+leb(1)+leb(1)+leb(1)+leb(5)+leb(0x12)
    for key,flags in [(filter_ctor,0x10001),(intercept,1)]:
        filter_data+=leb(M(key))+leb(flags)+leb(functions[key])
    file[pos+32:pos+64]=u(T(Filter),1,T(Client),0,0xffffffff,0,len(file)+len(class_data),0)
    add(0x2000,2,pad(class_data+filter_data))
    map_off=len(file)
    sections.append((0x1000,1,map_off))
    file.extend(u(len(sections))+b''.join(u(*section) for section in sections))
    file[:8]=b'dex\n035\0'
    file[32:112]=u(len(file),112,0x12345678,0,0,map_off)+b''.join(u(n,o) for _,n,o in sections[1:7])+u(len(file)-data_off,data_off)
    file[12:32]=hashlib.sha1(file[32:]).digest()
    file[8:12]=u(zlib.adler32(file[12:]))
    return file

if __name__=='__main__':
    with ZipFile(sys.argv[1],'w',ZIP_DEFLATED) as apk:
        write_resources(apk)
        apk.writestr('AndroidManifest.xml',manifest())
        apk.writestr('classes.dex',dex())
        apk.write(sys.argv[2],'classes2.dex')
        for name, path in {
            'vimeo-sdk.js':'@vimeo/player/dist/player.min.js',
            'hls.js':'hls.js/dist/hls.min.js',
            'dash.js':'dashjs/dist/modern/umd/dash.mediaplayer.min.js',
            'mpegts.js':'mpegts.js/dist/mpegts.js',
        }.items(): apk.write(Path('node_modules') / path,'assets/'+name)
        for asset in Path('public').iterdir():
            if asset.is_file():apk.write(asset,'assets/'+asset.name)
