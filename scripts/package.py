"""Build the portable chat distribution after npm run build."""
from pathlib import Path
import os
import subprocess
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

root = Path(__file__).resolve().parents[1]
out = root / 'dist' / 'Long.zip'
out.parent.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
    archive = Path(tmp) / out.name
    with ZipFile(archive, 'w', ZIP_DEFLATED) as z:
        for pattern in ('examples/*.ts', 'examples/web/*.js', 'examples/web/*.html',
                        'examples/web/*.svg', 'examples/web/*.css', 'examples/web/icons/**/*.svg',
                        'examples/web/icons/**/LICENSE', 'examples/web/icons/PI-WEB-LICENSE', '.env.example'):
            for file in root.glob(pattern):
                z.write(file, 'Long/' + file.relative_to(root).as_posix())
        z.writestr('Long/package.json', '{"type":"module"}\n')
        for pkg in (root / 'packages').iterdir():
            dest = f'Long/node_modules/@long/{pkg.name}/'
            z.write(pkg / 'package.json', dest + 'package.json')
            for file in (pkg / 'dist').rglob('*.js'):
                z.write(file, dest + file.relative_to(pkg).as_posix())
        # Include production dependencies (MCP/YAML); workspace packages were copied above.
        npm = 'npm.cmd' if os.name == 'nt' else 'npm'
        dependencies = subprocess.check_output([npm, 'ls', '--omit=dev', '--all', '--parseable'], cwd=root, text=True)
        copied = set()
        for line in dependencies.splitlines():
            package = Path(line)
            if (not package.is_relative_to(root / 'node_modules')
                    or package.is_relative_to(root / 'node_modules' / '@long')
                    or package.is_symlink()):
                continue
            for file in package.rglob('*'):
                if file.is_file():
                    name = 'Long/' + file.relative_to(root).as_posix()
                    if name not in copied:
                        copied.add(name)
                        z.write(file, name)
        z.writestr('Long/Start.cmd', '@echo off\r\ncd /d "%~dp0" || exit /b 1\r\nnode examples/chat-server.ts\r\nif errorlevel 1 pause\r\n')
        launcher = ZipInfo('Long/Start.command')
        launcher.create_system = 3
        launcher.external_attr = 0o100755 << 16
        z.writestr(launcher, '#!/bin/sh\ncd "$(dirname "$0")" || exit 1\nexec node examples/chat-server.ts\n')
    # Verify module resolution from the extracted package, not the source tree.
    with tempfile.TemporaryDirectory() as check, ZipFile(archive) as z:
        z.extractall(check)
        subprocess.run(['node', '--input-type=module', '-e', "await import('./examples/chat-server.ts')"],
                       cwd=Path(check) / 'Long', check=True)
    archive.replace(out)
print(out)
