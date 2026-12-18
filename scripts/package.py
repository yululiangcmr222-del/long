"""Build the portable chat distribution after npm run build."""
from pathlib import Path
import os
import subprocess
import tempfile
import urllib.request
import urllib.error
import re
import threading
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

root = Path(__file__).resolve().parents[1]
out = root / 'dist' / 'Long.zip'
out.parent.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
    archive = Path(tmp) / out.name
    with ZipFile(archive, 'w', ZIP_DEFLATED) as z:
        for pattern in ('apps/server/src/**/*.ts',
                        'web-dist/**/*', '.env.example'):
            for file in root.glob(pattern):
                if file.is_file(): z.write(file, 'Long/' + file.relative_to(root).as_posix())
        z.writestr('Long/package.json', '{"type":"module"}\n')
        # Copy runtime workspace dependencies as packages with their built entrypoints.
        for pkg in (root / 'packages').iterdir():
            dest = f'Long/node_modules/@long/{pkg.name}/'
            z.write(pkg / 'package.json', dest + 'package.json')
            for file in (pkg / 'dist').rglob('*.js'):
                if file.is_file(): z.write(file, dest + file.relative_to(pkg).as_posix())
        # Include production dependencies (MCP/YAML).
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
        z.writestr('Long/Start.cmd', '@echo off\r\ncd /d "%~dp0" || exit /b 1\r\nnode apps/server/src/main.ts\r\nif errorlevel 1 pause\r\n')
        launcher = ZipInfo('Long/Start.command')
        launcher.create_system = 3
        launcher.external_attr = 0o100755 << 16
        z.writestr(launcher, '#!/bin/sh\ncd "$(dirname "$0")" || exit 1\nexec node apps/server/src/main.ts\n')
    # Exercise the actual portable entrypoint from outside the source tree.
    with tempfile.TemporaryDirectory() as check, ZipFile(archive) as z:
        z.extractall(check)
        package = Path(check) / 'Long'
        data = Path(check) / 'data'
        env = os.environ.copy()
        env.update({'HARNESS_DATA_DIR': str(data), 'HARNESS_MODE': 'demo', 'PORT': '0'})
        command = ['cmd.exe', '/d', '/c', 'Start.cmd'] if os.name == 'nt' else ['sh', 'Start.command']
        proc = subprocess.Popen(command, cwd=package, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf8', errors='replace')

        def stop():
            if proc.poll() is None:
                if os.name == 'nt':
                    subprocess.run(['taskkill', '/pid', str(proc.pid), '/t', '/f'], stdout=subprocess.DEVNULL)
                else:
                    proc.terminate()

        watchdog = threading.Timer(30, stop)
        watchdog.start()
        try:
            line = next((line.strip() for line in proc.stdout if line.startswith('Long listening on ')), '')
            if not re.fullmatch(r'Long listening on http://127[.]0[.]0[.]1:[1-9][0-9]*', line):
                raise RuntimeError('Portable server failed to start')
            url = line.split()[-1]
            client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with client.open(url + '/api/info', timeout=5) as response:
                if response.status != 200:
                    raise RuntimeError('Portable API unavailable')
            with client.open(url + '/', timeout=5) as response:
                asset = re.search(r'src="(/v2/assets/[^" ]+[.]js)"', response.read().decode('utf8'))
            if not asset:
                raise RuntimeError('Missing JavaScript entry')
            with client.open(url + asset[1], timeout=5) as response:
                if response.status != 200 or not response.read(1):
                    raise RuntimeError('Missing JavaScript asset')
            try:
                client.open(url + '/legacy/', timeout=5).close()
            except urllib.error.HTTPError as error:
                if error.code != 404: raise
            else:
                raise RuntimeError('Retired UI still available')
        finally:
            watchdog.cancel()
            stop()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill(); proc.wait()
                raise
            if os.name != 'nt' and proc.returncode != 0:
                raise RuntimeError(f'Server shutdown failed: {proc.returncode}')
    archive.replace(out)
print(out)
