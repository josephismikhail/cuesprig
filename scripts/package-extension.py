"""Package the Windows installer payload, or an extension-only build."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--browser-only', action='store_true', help='Skip the Windows session helper and native messaging permission.')
args = parser.parse_args()

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / 'dist' / 'cuesprig'
manifest = json.loads((BUILD / 'manifest.json').read_text(encoding='utf-8'))
version = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
if manifest['version'] != version:
    raise SystemExit('Extension and package versions differ.')

variant = 'browser' if args.browser_only else 'chrome'
archive = BUILD.parent / f'cuesprig-{variant}-{version}.zip'
# Whitelist the source directories so stale build files cannot enter a release.
files = [(source.relative_to(ROOT / 'extension'), source)
         for source in (ROOT / 'extension').rglob('*') if source.is_file()]
files += [(Path('app') / source.relative_to(ROOT / 'public'), source)
          for source in (ROOT / 'public').rglob('*') if source.is_file()]
with tempfile.TemporaryDirectory(dir=BUILD.parent) as scratch:
    temporary_zip = Path(scratch) / archive.name
    if not args.browser_only:
        controls = BUILD / 'native' / 'controls.js'
        if not controls.is_file() or controls.is_symlink():
            raise SystemExit('Run npm run build to generate native/controls.js.')
        helper = Path(scratch) / 'cuesprig-host.exe'
        subprocess.run(
            ['go', 'build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w', '-o', str(helper), '.'],
            cwd=ROOT / 'native', check=True,
            env={**os.environ, 'GOOS': 'windows', 'GOARCH': 'amd64', 'CGO_ENABLED': '0', 'GOWORK': 'off'},
        )
        manifest['permissions'] = ['storage', 'nativeMessaging']

    with ZipFile(temporary_zip, 'w', compression=ZIP_DEFLATED) as output:
        for relative, source in sorted(files):
            built = BUILD / relative
            if not built.is_file() or source.is_symlink() or built.is_symlink():
                raise SystemExit(f'Unexpected build input: {relative}')
            if relative == Path('manifest.json'):
                output.writestr('manifest.json', json.dumps(manifest, indent=2) + '\n')
            elif not args.browser_only and relative == Path('app/session-config.js'):
                output.writestr('app/session-config.js', 'export const requiresHelper = true;\n')
            else:
                output.write(built, relative.as_posix())
        if not args.browser_only:
            output.write(helper, 'native/cuesprig-host.exe')
            output.write(controls, 'native/controls.js')

    with ZipFile(temporary_zip) as output:
        if output.testzip() is not None or 'manifest.json' not in output.namelist():
            raise SystemExit('Extension ZIP verification failed.')
    temporary_zip.replace(archive)

with archive.open('rb') as stream:
    checksum = hashlib.file_digest(stream, 'sha256').hexdigest()
archive.with_suffix('.zip.sha256').write_text(f'{checksum}  {archive.name}\n', encoding='ascii')
print(archive.relative_to(ROOT))

if not args.browser_only:
    # The same verified payload works offline, without a GitHub release or
    # development tools. Keep the inner ZIP intact for the installer's check.
    setup = BUILD.parent / f'cuesprig-setup-{version}.zip'
    with ZipFile(setup, 'w', compression=ZIP_DEFLATED) as output:
        output.write(ROOT / 'install.ps1', 'install.ps1')
        output.write(archive, archive.name)
        output.write(archive.with_suffix('.zip.sha256'), archive.name + '.sha256')
        output.writestr('Install Cuesprig.cmd',
                        '@echo off\r\n'
                        'powershell.exe -NoProfile -STA -File "%~dp0install.ps1" '
                        f'-ArchivePath "%~dp0{archive.name}"\r\n'
                        'if errorlevel 1 pause\r\n')
    print(setup.relative_to(ROOT))
