import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

export function publicSampleValue(appRoot, target, request) {
  if (request !== '1') return '0';
  if (target !== 'static') throw new Error('public sample mode requires the static target');

  const publicDir = path.join(appRoot, 'public');
  const entry = (...parts) => lstatSync(path.join(publicDir, ...parts), { throwIfNoEntry: false });
  if (!entry()?.isDirectory() || entry('content') || entry('sections') ||
      !entry('sample-pack')?.isDirectory() || !entry('sample-pack', 'manifest.json')?.isFile()) {
    throw new Error('public sample mode requires public/sample-pack and no private content or Reader sections');
  }
  const manifest = JSON.parse(readFileSync(path.join(publicDir, 'sample-pack', 'manifest.json'), 'utf8'));
  if (typeof manifest.version !== 'string' || manifest.version.length === 0 ||
      !entry('sample-pack', `cardhash.${manifest.version}.json`)?.isFile()) {
    throw new Error('public sample mode requires the sample pack card hashes');
  }
  return '1';
}

export function nextSampleEnv(value) {
  return { POLKU_PUBLIC_SAMPLE: value, NEXT_PUBLIC_OMALANG_SAMPLE: value };
}
