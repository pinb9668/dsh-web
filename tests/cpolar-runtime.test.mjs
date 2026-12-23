import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CPOLAR_VERSION,
  cpolarDownloadUrl,
  defaultCpolarInstallDir,
  ensureCpolarBinary,
  resolveCpolarBinary,
} from '../lib/cpolar-runtime.js';

async function main() {
  assert.equal(
    cpolarDownloadUrl('win32', 'x64'),
    `https://www.cpolar.com/static/downloads/releases/${CPOLAR_VERSION}/cpolar-stable-windows-amd64-setup.zip`,
  );
  assert.match(cpolarDownloadUrl('darwin', 'arm64'), /cpolar-stable-darwin-arm64\.zip$/);
  assert.match(cpolarDownloadUrl('darwin', 'x64'), /cpolar-stable-darwin-amd64\.zip$/);
  assert.throws(() => cpolarDownloadUrl('plan9', 'mips'), /not supported/);

  const dir = mkdtempSync(join(tmpdir(), 'dsh-cpolar-runtime-test-'));
  try {
    assert.equal(
      defaultCpolarInstallDir({ platform: 'win32', env: { DSH_PROFILE_DIR: dir } }),
      join(dir, 'dsh-tunnel', 'cpolar', CPOLAR_VERSION),
    );
    assert.equal(resolveCpolarBinary({ platform: 'win32', cpolarPath: 'C:/custom/cpolar.exe' }).source, 'configured');
    assert.equal(resolveCpolarBinary({
      platform: 'win32', installDir: join(dir, 'none'), bundledPath: null, env: { PATH: '' },
    }), null);

    // Simulate the macOS archive: official zip contains a single executable.
    const macDir = join(dir, 'mac');
    let macDownloads = 0;
    let macRuns = 0;
    const macRunner = async (command, args) => {
      macRuns += 1;
      if (command === '/usr/bin/ditto') {
        const extractDir = args[args.length - 1];
        mkdirSync(extractDir, { recursive: true });
        writeFileSync(join(extractDir, 'cpolar'), '#!/bin/sh\necho mac-client\n');
        return;
      }
      if (command === '/usr/bin/xattr') return;
      throw new Error(`unexpected macOS command: ${command}`);
    };
    const macOptions = {
      platform: 'darwin',
      arch: 'arm64',
      installDir: macDir,
      bundledPath: null,
      env: { PATH: '' },
      download: async (_url, destination) => {
        macDownloads += 1;
        await new Promise(resolve => setTimeout(resolve, 20));
        writeFileSync(destination, 'fake-zip');
      },
      runCommand: macRunner,
    };
    const [macA, macB] = await Promise.all([
      ensureCpolarBinary(macOptions),
      ensureCpolarBinary(macOptions),
    ]);
    assert.equal(macA, macB);
    assert.equal(macDownloads, 1, 'concurrent ensure calls share one download');
    assert.equal(macRuns, 2, 'ditto + best-effort xattr');
    assert.equal(readFileSync(macA, 'utf8'), '#!/bin/sh\necho mac-client\n');
    assert.equal(resolveCpolarBinary(macOptions).source, 'managed');

    // Simulate the Windows archive: zip -> MSI -> administrative extraction.
    const winDir = join(dir, 'win');
    const winRunner = async (command, args) => {
      if (command === 'tar' || command.endsWith('tar.exe')) {
        const extractDir = args[args.indexOf('-C') + 1];
        writeFileSync(join(extractDir, 'cpolar_amd64.msi'), 'fake-msi');
        return;
      }
      if (command === 'msiexec.exe') {
        const rawTarget = args.find(arg => arg.startsWith('TARGETDIR=')).slice('TARGETDIR='.length);
        const target = rawTarget.replace(/^"|"$/g, '');
        mkdirSync(join(target, 'cpolar'), { recursive: true });
        writeFileSync(join(target, 'cpolar', 'cpolar.exe'), 'fake-windows-exe');
        return;
      }
      throw new Error(`unexpected Windows command: ${command}`);
    };
    const winPath = await ensureCpolarBinary({
      platform: 'win32',
      arch: 'x64',
      installDir: winDir,
      bundledPath: null,
      env: { PATH: '' },
      download: async (_url, destination) => writeFileSync(destination, 'fake-zip'),
      runCommand: winRunner,
    });
    assert.equal(winPath, join(winDir, 'cpolar.exe'));
    assert.equal(readFileSync(winPath, 'utf8'), 'fake-windows-exe');
    assert.equal(existsSync(winPath), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log('ALL CPOLAR RUNTIME TESTS PASSED');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
