"""Copy the regular files under usr/bin, usr/lib and usr/libexec of a .deb into one flat directory.

Usage: python -I undeb.py <file.deb> <out-dir>
Only basenames are written, so nothing in the archive can choose where a file lands.
"""
import io
import os
import sys
import tarfile

deb, out = sys.argv[1], sys.argv[2]
data = open(deb, 'rb').read()
if data[:8] != b'!<arch>\n':
    sys.exit(f'{deb}: not an ar archive')

os.makedirs(out, exist_ok=True)
pos = 8
while pos < len(data):
    name = data[pos:pos + 16].decode().strip().rstrip('/')
    size = int(data[pos + 48:pos + 58].decode().strip())
    body = data[pos + 60:pos + 60 + size]
    pos += 60 + size + (size & 1)
    if not name.startswith('data.tar'):
        continue
    with tarfile.open(fileobj=io.BytesIO(body)) as tar:
        for member in tar.getmembers():
            if not member.isfile() or not any(f'/usr/{d}/' in member.name for d in ('bin', 'lib', 'libexec')):
                continue
            if '/pkgconfig/' in member.name:
                continue
            src = tar.extractfile(member)
            assert src is not None
            target = os.path.join(out, os.path.basename(member.name))
            with open(target, 'wb') as f:
                f.write(src.read())
            print(f'{os.path.basename(member.name)} {member.size}')
