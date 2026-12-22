"""Package the extension with the same list used in the PWA and APK."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

here = Path(__file__).resolve().parent
out = here.parent/'output'
out.mkdir(exist_ok=True)
with ZipFile(out/'Vave-Web-Filter.zip','w',ZIP_DEFLATED) as archive:
    for item in [here/'manifest.json', here/'control.js', here/'background.js', here.parent/'public/ad-filter.js']:
        archive.write(item,item.name)
