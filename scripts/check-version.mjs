#!/usr/bin/env node
// Verifies package identity, strict MAJOR.MINOR.PATCH bounds (MSI-safe, no
// pre-release suffixes), 5-file version synchronization, and CHANGELOG parity.
// With `--tag <vX.Y.Z>`, also enforces tag match and non-empty release notes.
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const args = process.argv.slice(2);

let expectedTag = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--tag') {
    expectedTag = args[++i] ?? '';
  } else if (args[i].startsWith('--tag=')) {
    expectedTag = args[i].slice('--tag='.length);
  } else {
    console.error(`Unknown argument: ${args[i]}`);
    process.exit(1);
  }
}

const SEMVER_CORE = /^(\d+)\.(\d+)\.(\d+)$/;

function parseCoreSemver(version) {
  const m = SEMVER_CORE.exec(version);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
  };
}

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(root, relPath), 'utf8'));
}

function extractCargoPackageField(cargoToml, field) {
  const pkgStart = cargoToml.indexOf('[package]');
  if (pkgStart === -1) return null;
  const nextSection = cargoToml.indexOf('\n[', pkgStart + '[package]'.length);
  const pkgSection = cargoToml.slice(pkgStart, nextSection === -1 ? cargoToml.length : nextSection);
  const match = new RegExp(`^${field}\\s*=\\s*"([^"]+)"\\r?$`, 'm').exec(pkgSection);
  return match ? match[1] : null;
}

function extractCargoLockVersion(cargoLock, pkgName) {
  const re = new RegExp(`\\[\\[package\\]\\]\\r?\\nname = "${pkgName}"\\r?\\nversion = "([^"]+)"\\r?\\n`);
  const match = re.exec(cargoLock);
  return match ? match[1] : null;
}

function extractChangelogEntry(markdown, version) {
  const lines = markdown.split(/\r?\n/);
  const headingPrefix = `## [${version}] - `;
  const start = lines.findIndex((line) => line.startsWith(headingPrefix));
  if (start === -1) return null;

  const date = lines[start].slice(headingPrefix.length).trim();
  const bodyLines = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) break;
    bodyLines.push(lines[i]);
  }
  return { date, bodyLines };
}

function hasSubstantiveEntryContent(bodyLines) {
  return bodyLines.some((line) => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith('### ')) return false;
    if (/^-\s*$/.test(trimmed)) return false;
    return true;
  });
}

function main() {
  const errors = [];

  const pkg = readJson('package.json');
  const pkgLock = readJson('package-lock.json');
  const tauriConf = readJson('src-tauri/tauri.conf.json');
  const cargoToml = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  const cargoLock = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.lock'), 'utf8');
  const changelogEn = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  const changelogZh = fs.readFileSync(path.join(root, 'CHANGELOG-zh.md'), 'utf8');

  if (pkg.name !== 'skills-master') {
    errors.push(`package.json name must be "skills-master", got ${JSON.stringify(pkg.name)}`);
  }
  if (tauriConf.productName !== 'skills-master') {
    errors.push(`src-tauri/tauri.conf.json productName must be "skills-master", got ${JSON.stringify(tauriConf.productName)}`);
  }

  const version = String(pkg.version ?? '');
  const parsed = parseCoreSemver(version);
  if (!parsed) {
    errors.push(`package.json version "${version}" must be strict MAJOR.MINOR.PATCH (no pre-release suffixes)`);
  } else {
    if (parsed.major > 255 || parsed.minor > 255 || parsed.patch > 65535) {
      errors.push(`version "${version}" exceeds Windows MSI limits (max 255.255.65535)`);
    }
  }

  if (pkgLock.version !== version) {
    errors.push(`package-lock.json version "${pkgLock.version}" !== "${version}"`);
  }
  if (pkgLock.packages?.['']?.version !== version) {
    errors.push(`package-lock.json packages[""].version "${pkgLock.packages?.['']?.version}" !== "${version}"`);
  }
  if (tauriConf.version !== version) {
    errors.push(`src-tauri/tauri.conf.json version "${tauriConf.version}" !== "${version}"`);
  }

  const cargoName = extractCargoPackageField(cargoToml, 'name');
  const cargoVer = extractCargoPackageField(cargoToml, 'version');
  if (cargoName !== 'skills-master') {
    errors.push(`src-tauri/Cargo.toml package name must be "skills-master", got ${JSON.stringify(cargoName)}`);
  }
  if (cargoVer !== version) {
    errors.push(`src-tauri/Cargo.toml version "${cargoVer}" !== "${version}"`);
  }

  const cargoLockVer = extractCargoLockVersion(cargoLock, 'skills-master');
  if (cargoLockVer !== version) {
    errors.push(`src-tauri/Cargo.lock skills-master version "${cargoLockVer}" !== "${version}"`);
  }

  const enEntry = extractChangelogEntry(changelogEn, version);
  if (!enEntry) {
    errors.push(`CHANGELOG.md is missing entry "## [${version}] - YYYY-MM-DD"`);
  } else if (!/^\d{4}-\d{2}-\d{2}$/.test(enEntry.date)) {
    errors.push(`CHANGELOG.md entry for [${version}] has invalid date "${enEntry.date}"`);
  }

  const zhEntry = extractChangelogEntry(changelogZh, version);
  if (!zhEntry) {
    errors.push(`CHANGELOG-zh.md is missing entry "## [${version}] - YYYY-MM-DD"`);
  } else if (!/^\d{4}-\d{2}-\d{2}$/.test(zhEntry.date)) {
    errors.push(`CHANGELOG-zh.md entry for [${version}] has invalid date "${zhEntry.date}"`);
  }

  if (expectedTag !== null) {
    const tagMatch = /^v(\d+\.\d+\.\d+)$/.exec(expectedTag);
    if (!tagMatch) {
      errors.push(`Release tag "${expectedTag}" must match vMAJOR.MINOR.PATCH`);
    } else if (tagMatch[1] !== version) {
      errors.push(`Release tag "${expectedTag}" does not match package version "${version}"`);
    }
    if (enEntry && !hasSubstantiveEntryContent(enEntry.bodyLines)) {
      errors.push(`CHANGELOG.md entry for [${version}] has no substantive release notes`);
    }
    if (zhEntry && !hasSubstantiveEntryContent(zhEntry.bodyLines)) {
      errors.push(`CHANGELOG-zh.md entry for [${version}] has no substantive release notes`);
    }
  }

  if (errors.length > 0) {
    for (const err of errors) console.error(`ERROR: ${err}`);
    console.error(`\nVersion check failed: ${errors.length} problem(s).`);
    process.exit(1);
  }

  console.log(`Version check passed (skills-master v${version}${expectedTag ? `, tag ${expectedTag}` : ''}).`);
}

main();
