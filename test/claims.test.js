import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCli } from '../src/cli.js';
import { bindLabel, extractNumberTokens, loadClaimsManifest, verifyClaims } from '../src/claims.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN_PATH = path.join(ROOT_DIR, 'bin', 'launchops.js');
const EXAMPLE = path.join(ROOT_DIR, 'examples', 'claims', 'manifest.json');

async function invokeCli(argv, extra = {}) {
  const out = [];
  const err = [];
  const code = await runCli(argv, {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    ...extra,
  });
  return { code, stdout: out.join('\n'), stderr: err.join('\n') };
}

function example() {
  return JSON.parse(fs.readFileSync(EXAMPLE, 'utf8'));
}

/** Small manifest: simulated, seeded and measured claims, each shown once in a README artifact. */
function base() {
  return {
    schemaVersion: 1,
    evidence: [{ id: 'EV-1' }, { id: 'EV-2' }],
    claims: [
      { id: 'C-1', number: '94%', evidenceId: 'EV-1', classification: 'simulated' },
      { id: 'C-2', number: '97%', evidenceId: 'EV-2', classification: 'seeded' },
      { id: 'C-M', number: '1,284', evidenceId: 'EV-2', classification: 'measured' },
    ],
    artifacts: [
      {
        id: 'A-1',
        file: 'README.md',
        kind: 'document',
        occurrences: [
          { claimId: 'C-1', location: { line: 3 }, excerpt: 'Simulated detection rate: 94%.' },
          { claimId: 'C-2', location: { line: 4 }, excerpt: 'Seeded recall 97%' },
          { claimId: 'C-M', location: { line: 5 }, excerpt: '1,284 test cases pass' },
        ],
      },
    ],
  };
}

function codes(report, severity) {
  return report.findings.filter((f) => !severity || f.severity === severity).map((f) => f.code);
}

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchops-claims-'));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  let result;
  try {
    result = fn(dir);
  } catch (err) {
    cleanup();
    throw err;
  }
  if (result && typeof result.then === 'function') {
    return result.finally(cleanup);
  }
  cleanup();
  return result;
}

test('bundled example fails on exactly one unlabeled derivative, named by file and location', () => {
  const report = verifyClaims(example(), { manifestPath: EXAMPLE });
  assert.equal(report.status, 'fail');
  assert.equal(report.readOnly, true);
  assert.deepEqual(report.summary, {
    claims: 4,
    evidence: 4,
    artifacts: 4,
    unavailableArtifacts: 0,
    occurrences: 10,
    ok: 9,
    flagged: 1,
    unverified: 0,
    errors: 1,
    warnings: 0,
  });
  assert.equal(report.findings.length, 1);
  const [finding] = report.findings;
  assert.equal(finding.code, 'missing_label');
  assert.equal(finding.file, 'social-card.png');
  assert.equal(finding.location, 'overlay "headline"');
  assert.equal(finding.claimId, 'C-DETECT');
  assert.match(finding.message, /social-card\.png overlay "headline"/);

  const measured = report.artifacts.flatMap((a) => a.occurrences).filter((o) => o.claimId === 'C-CASES');
  assert.equal(measured.length, 2);
  assert.ok(measured.every((o) => o.status === 'ok'));
  assert.deepEqual(
    report.claims.map((c) => [c.id, c.number, c.classification]),
    [
      ['C-DETECT', '94%', 'simulated'],
      ['C-RECALL', '97%', 'seeded'],
      ['C-COST', '$1,250', 'fixture-estimate'],
      ['C-CASES', '1,284', 'measured'],
    ],
  );
});

test('labeling the flagged overlay makes the bundled example pass', () => {
  const manifest = example();
  const card = manifest.artifacts.find((a) => a.id === 'A-SOCIAL-CARD');
  card.occurrences[0].excerpt = 'Simulated detection 94%';
  const report = verifyClaims(manifest);
  assert.equal(report.status, 'pass');
  assert.equal(report.summary.flagged, 0);
});

test('CLI claims on the bundled example: JSON output, exit 1, no database touched', async () => {
  await withTmp(async (dir) => {
    const dbDir = path.join(dir, 'should-not-exist');
    const env = { LAUNCHOPS_DB: path.join(dbDir, 'launchops.db') };
    const result = await invokeCli(['claims', '--manifest', EXAMPLE, '--json'], { env });
    assert.equal(result.code, 1);
    assert.equal(result.stderr, '');
    const json = JSON.parse(result.stdout);
    assert.equal(json.command, 'claims');
    assert.equal(json.status, 'fail');
    assert.equal(json.manifest, EXAMPLE);
    assert.equal(fs.existsSync(dbDir), false);
    assert.deepEqual(fs.readdirSync(dir), []);

    const human = await invokeCli(['claims', '--manifest', EXAMPLE], { env });
    assert.equal(human.code, 1);
    assert.match(human.stdout, /Claim verification: FAIL \(1 errors, 0 warnings\)/);
    assert.match(human.stdout, /ERROR missing_label: social-card\.png overlay "headline"/);
    assert.match(human.stdout, /demo\.gif \[gif\] available, derived from A-DEMO-VIDEO/);
    assert.equal(fs.existsSync(dbDir), false);
  });
});

test('CLI claims exits 0 on pass and supports --manifest=FILE', async () => {
  await withTmp(async (dir) => {
    const file = path.join(dir, 'm.json');
    fs.writeFileSync(file, JSON.stringify(base()));
    const result = await invokeCli([`claims`, `--manifest=${file}`, '--json']);
    assert.equal(result.code, 0);
    assert.equal(JSON.parse(result.stdout).status, 'pass');
  });
});

test('subprocess launcher runs claims and exits 1 for the failing example', () => {
  let status = 0;
  let stdout = '';
  try {
    execFileSync(process.execPath, [BIN_PATH, 'claims', '--manifest', EXAMPLE, '--json'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    status = err.status;
    stdout = err.stdout;
  }
  assert.equal(status, 1);
  assert.equal(JSON.parse(stdout).findings[0].code, 'missing_label');
});

test('help text lists the claims command', async () => {
  const result = await invokeCli(['--help']);
  assert.match(result.stdout, /claims --manifest <file> \[--json\]/);
});

test('CLI argument and file errors never open a database', async () => {
  await withTmp(async (dir) => {
    const env = { LAUNCHOPS_DB: path.join(dir, 'nodb', 'x.db') };
    const missingFlag = await invokeCli(['claims'], { env });
    assert.equal(missingFlag.code, 1);
    assert.match(missingFlag.stderr, /claims requires --manifest/);

    const missingValue = await invokeCli(['claims', '--manifest'], { env });
    assert.equal(missingValue.code, 1);
    assert.match(missingValue.stderr, /Missing value for --manifest/);

    const dbFlag = await invokeCli(['claims', '--manifest', EXAMPLE, '--db', path.join(dir, 'a.db')], { env });
    assert.equal(dbFlag.code, 1);
    assert.match(dbFlag.stderr, /--db is not accepted/);

    const extra = await invokeCli(['claims', 'extra', '--manifest', EXAMPLE], { env });
    assert.equal(extra.code, 1);
    assert.match(extra.stderr, /no positional arguments/);

    const nofile = await invokeCli(['claims', '--manifest', path.join(dir, 'nope.json')], { env });
    assert.equal(nofile.code, 1);
    assert.match(nofile.stderr, /Cannot read manifest/);

    const asDir = await invokeCli(['claims', '--manifest', dir], { env });
    assert.equal(asDir.code, 1);
    assert.match(asDir.stderr, /not a regular file/);

    const badJson = path.join(dir, 'bad.json');
    fs.writeFileSync(badJson, '{ not json');
    const badJsonResult = await invokeCli(['claims', '--manifest', badJson], { env });
    assert.equal(badJsonResult.code, 1);
    assert.match(badJsonResult.stderr, /not valid JSON/);

    const wrongVersion = path.join(dir, 'v.json');
    fs.writeFileSync(wrongVersion, JSON.stringify({ ...base(), schemaVersion: 2 }));
    const wrongVersionResult = await invokeCli(['claims', '--manifest', wrongVersion], { env });
    assert.equal(wrongVersionResult.code, 1);
    assert.match(wrongVersionResult.stderr, /Unsupported manifest schemaVersion 2/);

    const huge = path.join(dir, 'huge.json');
    fs.writeFileSync(huge, ' '.repeat(256 * 1024 + 1));
    const hugeResult = await invokeCli(['claims', '--manifest', huge], { env });
    assert.equal(hugeResult.code, 1);
    assert.match(hugeResult.stderr, /over the 262144 byte limit/);

    assert.equal(fs.existsSync(path.join(dir, 'nodb')), false);
  });
});

test('loadClaimsManifest tolerates a UTF-8 BOM', () => {
  withTmp((dir) => {
    const file = path.join(dir, 'bom.json');
    fs.writeFileSync(file, `﻿${JSON.stringify(base())}`);
    assert.equal(loadClaimsManifest(file).schemaVersion, 1);
  });
});

test('bounds: too many entries or non-array sections are fatal', () => {
  const tooMany = base();
  tooMany.claims = Array.from({ length: 201 }, (_, i) => ({
    id: `C-${i}`,
    number: '1%',
    evidenceId: 'EV-1',
    classification: 'measured',
  }));
  assert.throws(() => verifyClaims(tooMany), /"claims" has 201 entries/);

  const notArray = base();
  notArray.artifacts = {};
  assert.throws(() => verifyClaims(notArray), /"artifacts" must be an array/);

  const manyOcc = base();
  manyOcc.artifacts[0].occurrences = Array.from({ length: 201 }, () => ({}));
  assert.throws(() => verifyClaims(manyOcc), /over the limit of 200/);
});

test('numbers compare exactly, not by substring', () => {
  assert.deepEqual(extractNumberTokens('Simulated 94%, 194%, 94.5%, $1,250.00 and 1,2504.'), [
    '94%',
    '194%',
    '94.5%',
    '$1,250.00',
  ]);
  for (const excerpt of ['Simulated rate 194%', 'Simulated rate 94.5%', 'Simulated rate 94', 'Simulated rate 94 %']) {
    const m = base();
    m.artifacts[0].occurrences[0].excerpt = excerpt;
    const report = verifyClaims(m);
    assert.deepEqual(codes(report, 'error'), ['number_mismatch'], excerpt);
  }
  const money = base();
  money.claims[0] = { id: 'C-1', number: '$1,250', evidenceId: 'EV-1', classification: 'fixture-estimate' };
  money.artifacts[0].occurrences[0].excerpt = 'Fixture estimate: $1,250.00 saved';
  assert.deepEqual(codes(verifyClaims(money), 'error'), ['number_mismatch']);
  money.artifacts[0].occurrences[0].excerpt = 'Fixture estimate: $1,250 saved.';
  assert.equal(verifyClaims(money).status, 'pass');
});

test('an occurrence pointing at the wrong claim is a mismatch, not a match', () => {
  const m = base();
  m.artifacts[0].occurrences[0] = { claimId: 'C-1', location: { line: 3 }, excerpt: 'Seeded recall 97%' };
  const report = verifyClaims(m);
  assert.deepEqual(codes(report, 'error'), ['number_mismatch', 'undeclared_number']);
  assert.match(report.findings[0].message, /numbers found: 97%/);
  assert.equal(report.artifacts[0].occurrences[0].status, 'flagged');
});

test('catalog numbers shown but not declared at that location are flagged', () => {
  const m = base();
  m.artifacts[0].occurrences[0].excerpt = 'Simulated detection 94% and seeded recall 97%.';
  const report = verifyClaims(m);
  assert.deepEqual(codes(report, 'error'), ['undeclared_number']);
  assert.match(report.findings[0].message, /"97%"/);

  m.artifacts[0].occurrences.push({
    claimId: 'C-2',
    location: { line: 3 },
    excerpt: 'Simulated detection 94% and seeded recall 97%.',
  });
  assert.equal(verifyClaims(m).status, 'pass');
});

test('a distant qualifier or label on another line does not rescue an unlabeled figure', () => {
  const m = base();
  m.artifacts[0].occurrences.push(
    { claimId: 'C-1', location: { line: 6 }, excerpt: 'Detection reaches 94% in the demo.' },
    { claimId: 'C-1', location: { line: 40 }, excerpt: '94%' },
  );
  const report = verifyClaims(m);
  assert.deepEqual(
    report.findings.map((f) => [f.code, f.location]),
    [
      ['missing_label', 'line 6'],
      ['missing_label', 'line 40'],
    ],
  );
  assert.deepEqual(
    report.artifacts[0].occurrences.map((o) => o.status),
    ['ok', 'ok', 'ok', 'flagged', 'flagged'],
  );
});

test('label binds to its own figure: two same-line claims where only one is labeled', () => {
  const excerpt = 'Simulated 94% cache hits, 97% savings';
  const m = base();
  m.artifacts[0].occurrences = [
    { claimId: 'C-1', location: { line: 3 }, excerpt },
    { claimId: 'C-2', location: { line: 3 }, excerpt },
  ];
  const report = verifyClaims(m);
  assert.deepEqual(
    report.findings.filter((f) => f.severity === 'error').map((f) => [f.code, f.claimId, f.location]),
    [['missing_label', 'C-2', 'line 3']],
  );
  assert.deepEqual(
    report.artifacts[0].occurrences.map((o) => [o.claimId, o.status]),
    [
      ['C-1', 'ok'],
      ['C-2', 'flagged'],
    ],
  );

  assert.equal(bindLabel('Simulated 94% cache hits 97% savings', '97%'), 'unlabeled');
  assert.equal(bindLabel('Simulated results: 94% and 97%', '97%'), 'unlabeled');
  assert.equal(bindLabel('Simulated results: 94% and 97%', '94%'), 'labeled');
  assert.equal(bindLabel('94% simulated 97%', '97%'), 'unlabeled');
  assert.equal(bindLabel('Simulated 94% and seeded 97%', '97%'), 'labeled');
  assert.equal(bindLabel('Simulated 94% and seeded 97%', '94%'), 'labeled');
});

test('label forms: prefix, parenthesized suffix, fixture estimate spellings', () => {
  for (const [text, number] of [
    ['Simulated detection rate: 94%', '94%'],
    ['Seeded recall of 97% across fixture runs', '97%'],
    ['Fixture estimate: $1,250 saved', '$1,250'],
    ['Fixture-estimate $1,250 saved', '$1,250'],
    ['Detection 94% (simulated)', '94%'],
    ['97% seeded recall', '97%'],
  ]) {
    assert.equal(bindLabel(text, number), 'labeled', text);
  }
  for (const [text, number] of [
    ['94% detection', '94%'],
    ['Simulated, then 94%', '94%'],
    ['Unseeded recall 97%', '97%'],
    ['Simulated one two three four five 94%', '94%'],
    ['94% one two three four simulated', '94%'],
    ['Simulated and 94%', '94%'],
  ]) {
    assert.equal(bindLabel(text, number), 'unlabeled', text);
  }
});

test('every exact occurrence of the figure must be labeled', () => {
  assert.equal(bindLabel('Simulated 94% now, 94% later', '94%'), 'unlabeled');
  assert.equal(bindLabel('Simulated 94% now, simulated 94% later', '94%'), 'labeled');
});

test('negated labels are flagged separately', () => {
  for (const excerpt of [
    'Not simulated 94%',
    'Non-simulated 94%',
    'Detection 94% (not simulated)',
    '94% never seeded',
    'Simulated, without simulated 94%',
  ]) {
    const m = base();
    m.artifacts[0].occurrences[0].excerpt = excerpt;
    const report = verifyClaims(m);
    assert.deepEqual(codes(report, 'error'), ['negated_label'], excerpt);
  }
});

test('negation with intervening words cannot satisfy the label', () => {
  for (const excerpt of [
    'Not a simulated result: 94%',
    'Never a seeded result: 94%',
    'No longer simulated 94%',
    '94% is not a simulated result',
    '94% no longer seeded',
  ]) {
    const m = base();
    m.artifacts[0].occurrences[0].excerpt = excerpt;
    assert.deepEqual(codes(verifyClaims(m), 'error'), ['negated_label'], excerpt);
  }
  assert.equal(bindLabel('Not a fixture estimate: $1,250', '$1,250', 'fixture-estimate'), 'negated');
  assert.equal(bindLabel('Not simulated but seeded 94%', '94%', 'simulated'), 'labeled');
});

test('accepted precise labels for simulated, seeded and fixture-estimate claims', () => {
  for (const classification of ['simulated', 'seeded']) {
    for (const text of [
      'Simulated 94%',
      'Seeded 94%',
      'A simulated result: 94%',
      'Seeded recall of 94%',
      '94% simulated',
      '94% (seeded)',
      'Detection 94% (simulated)',
    ]) {
      assert.equal(bindLabel(text, '94%', classification), 'labeled', `${classification}: ${text}`);
    }
    assert.equal(bindLabel('Fixture estimate: 94%', '94%', classification), 'unlabeled');
  }
  for (const text of [
    'Fixture estimate: $1,250',
    'Fixture-estimate $1,250 saved',
    'Fixture estimates of $1,250',
    '$1,250 (fixture estimate)',
    '$1,250 fixture estimate',
  ]) {
    assert.equal(bindLabel(text, '$1,250', 'fixture-estimate'), 'labeled', text);
  }
});

test('a fixture-estimate claim rejects simulated or seeded labels', () => {
  for (const text of ['Seeded $1,250', 'Simulated $1,250 saved', '$1,250 (seeded)']) {
    assert.equal(bindLabel(text, '$1,250', 'fixture-estimate'), 'unlabeled', text);
  }
  const m = base();
  m.claims.push({ id: 'C-F', number: '$1,250', evidenceId: 'EV-1', classification: 'fixture-estimate' });
  m.artifacts[0].occurrences.push({ claimId: 'C-F', location: { line: 9 }, excerpt: 'Seeded $1,250 saved' });
  const report = verifyClaims(m);
  assert.deepEqual(codes(report, 'error'), ['missing_label']);
  assert.match(report.findings[0].message, /has no fixture estimate label/);
  m.artifacts[0].occurrences[3].excerpt = 'Fixture estimate: $1,250 saved';
  assert.equal(verifyClaims(m).status, 'pass');
});

test('pinned sources and a corrected old hash flag only explicit matching references', () => {
  const OLD = 'a'.repeat(64);
  const NEW = 'B'.repeat(64);
  const m = base();
  m.sources = [
    { id: 'S-OLD', sha256: OLD },
    { id: 'S-NEW', sha256: NEW },
  ];
  m.correction = { oldSha256: OLD };
  m.claims[0].sourceId = 'S-OLD'; // C-1 simulated, depends on corrected hash
  m.claims[2].sourceId = 'S-NEW'; // C-M measured, unrelated pinned source
  // C-2 has no sourceId: unknown lineage
  m.artifacts[0].occurrences[1].sourceId = 'S-OLD'; // one explicit occurrence of C-2
  const report = verifyClaims(m);

  assert.equal(report.status, 'incomplete');
  assert.deepEqual(
    report.findings.map((f) => [f.code, f.claimId, f.location]),
    [
      ['needs_refreshed_evidence', 'C-1', undefined],
      ['needs_refreshed_evidence', 'C-2', 'line 4'],
    ],
  );
  const byId = Object.fromEntries(report.claims.map((c) => [c.id, c]));
  assert.equal(byId['C-1'].evidenceState, 'needs_refreshed_evidence');
  assert.equal(byId['C-2'].lineage, 'unverified');
  assert.equal(byId['C-M'].evidenceState, undefined);
  assert.equal(byId['C-M'].sourceSha256, NEW.toLowerCase());
  const occ = report.artifacts[0].occurrences;
  assert.deepEqual(
    occ.map((o) => o.status),
    ['ok', 'unverified', 'ok'],
  );
  assert.equal(occ[1].evidenceState, 'needs_refreshed_evidence');
  assert.equal(report.lineage.needsRefreshedEvidence, 2);
  assert.deepEqual(report.lineage.unverifiedLineageClaims, ['C-2']);

  // Without a correction, linkage alone changes nothing about qualification.
  delete m.correction;
  assert.equal(verifyClaims(m).status, 'pass');

  // Unknown or malformed sources are errors.
  m.claims[0].sourceId = 'S-NONE';
  m.sources.push({ id: 'S-BAD', sha256: 'xyz' }, { id: 'S-NEW', sha256: OLD });
  assert.deepEqual(codes(verifyClaims(m), 'error'), ['malformed_source', 'duplicate_source', 'unknown_source']);
});

test('measured claims need no label and unrelated measured claims stay acceptable', () => {
  const m = base();
  m.artifacts[0].occurrences = [
    { claimId: 'C-1', location: { line: 3 }, excerpt: '94% detection' },
    { claimId: 'C-M', location: { line: 4 }, excerpt: '1,284 test cases pass' },
  ];
  const report = verifyClaims(m);
  assert.deepEqual(
    report.findings.filter((f) => f.severity === 'error').map((f) => [f.code, f.claimId]),
    [['missing_label', 'C-1']],
  );
  assert.deepEqual(
    report.artifacts[0].occurrences.map((o) => [o.claimId, o.status]),
    [
      ['C-1', 'flagged'],
      ['C-M', 'ok'],
    ],
  );
});

test('unavailable artifacts are preserved, unverified, and make the run incomplete', async () => {
  const m = base();
  m.artifacts.push({
    id: 'A-GONE',
    file: 'launch.mp4',
    kind: 'video',
    available: false,
    unavailableReason: 'render pending',
    occurrences: [{ claimId: 'C-1', location: { captionInterval: '00:01-00:02' }, excerpt: '94% unlabeled here' }],
  });
  const report = verifyClaims(m);
  assert.equal(report.status, 'incomplete');
  assert.deepEqual(codes(report), ['artifact_unavailable']);
  const gone = report.artifacts.find((a) => a.id === 'A-GONE');
  assert.equal(gone.status, 'unavailable');
  assert.equal(gone.unavailableReason, 'render pending');
  assert.equal(gone.occurrences.length, 1);
  assert.equal(gone.occurrences[0].status, 'unverified');
  assert.equal(gone.occurrences[0].excerpt, '94% unlabeled here');
  assert.equal(report.summary.unavailableArtifacts, 1);
  assert.equal(report.summary.unverified, 1);

  await withTmp(async (dir) => {
    const file = path.join(dir, 'm.json');
    fs.writeFileSync(file, JSON.stringify(m));
    const result = await invokeCli(['claims', '--manifest', file]);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /INCOMPLETE/);
    assert.match(result.stdout, /launch\.mp4 \[video\] unavailable/);
  });
});

test('unknown classifications are preserved verbatim and left unverified', () => {
  const m = base();
  m.claims[0].classification = 'Projected';
  m.artifacts[0].occurrences[0].excerpt = 'Detection 94%';
  const report = verifyClaims(m);
  assert.equal(report.status, 'incomplete');
  assert.deepEqual(codes(report), ['unknown_classification']);
  assert.equal(report.claims[0].classification, 'Projected');
  assert.equal(report.artifacts[0].occurrences[0].status, 'unverified');
  assert.equal(report.summary.unverified, 1);
});

test('malformed and duplicate evidence', () => {
  const m = base();
  m.evidence = [{ id: 'EV-1' }, { id: 'EV-1' }, { nope: true }, 'text', { id: 'bad id!' }, { id: 'EV-2' }];
  m.claims[0].evidenceId = 'EV-404';
  const report = verifyClaims(m);
  assert.deepEqual(codes(report, 'error'), [
    'duplicate_evidence',
    'malformed_evidence',
    'malformed_evidence',
    'malformed_evidence',
    'missing_evidence',
  ]);
  assert.equal(report.summary.evidence, 2);
  const dup = report.findings.find((f) => f.code === 'duplicate_evidence');
  assert.equal(dup.evidenceId, 'EV-1');
  assert.equal(report.status, 'fail');
});

test('duplicate and malformed claims, artifacts, and derivative sources', () => {
  const m = base();
  m.claims.push({ id: 'C-1', number: '1%', evidenceId: 'EV-1', classification: 'measured' });
  m.claims.push({ id: 'C-X', number: 'ninety-four', evidenceId: 'EV-1', classification: 'measured' });
  m.claims.push({ id: 'C-Y', number: '94', evidenceId: 'EV-1', classification: '' });
  m.claims.push(null);
  m.artifacts.push({ id: 'A-1', file: 'dup.png', kind: 'image', occurrences: [] });
  m.artifacts.push({ id: 'A-2', kind: 'image' });
  m.artifacts.push({ id: 'A-3', file: 'x.gif', kind: 'gif', derivativeOf: 'A-NONE', occurrences: [] });
  const report = verifyClaims(m);
  assert.deepEqual(codes(report, 'error'), [
    'duplicate_claim',
    'invalid_number_literal',
    'malformed_claim',
    'malformed_claim',
    'duplicate_artifact',
    'malformed_artifact',
    'unknown_derivative_source',
  ]);
  assert.equal(report.summary.claims, 3);
  assert.equal(report.summary.artifacts, 2);
});

test('malformed occurrences: locations, excerpts, unknown claims', () => {
  const m = base();
  m.artifacts[0].occurrences = [
    { claimId: 'C-1', location: { line: 0 }, excerpt: 'Simulated 94%' },
    { claimId: 'C-1', location: { line: 1, overlay: 'x' }, excerpt: 'Simulated 94%' },
    { claimId: 'C-1', location: { captionInterval: '00:08-00:04' }, excerpt: 'Simulated 94%' },
    { claimId: 'C-1', location: { captionInterval: '8-9' }, excerpt: 'Simulated 94%' },
    { claimId: 'C-1', location: { crop: '' }, excerpt: 'Simulated 94%' },
    { claimId: 'C-1', location: 'line 3', excerpt: 'Simulated 94%' },
    { claimId: 'C-1', location: { line: 5 }, excerpt: 'Simulated\n94%' },
    { claimId: 'C-1', location: { line: 6 }, excerpt: '' },
    { claimId: 'C-NOPE', location: { line: 7 }, excerpt: 'Simulated 94%' },
    'string',
    { claimId: 'C-1', location: { captionInterval: '00:04.5-01:02:03.250' }, excerpt: 'Simulated 94%' },
  ];
  const report = verifyClaims(m);
  assert.deepEqual(codes(report, 'error'), [
    'malformed_location',
    'malformed_location',
    'malformed_location',
    'malformed_location',
    'malformed_location',
    'malformed_location',
    'malformed_excerpt',
    'malformed_excerpt',
    'unknown_claim',
    'malformed_occurrence',
  ]);
  assert.equal(report.artifacts[0].occurrences.length, 1);
  assert.equal(report.artifacts[0].occurrences[0].locationLabel, 'caption 00:04.5-01:02:03.250');
});

test('claims with no declared occurrence are reported as unobserved', () => {
  const m = base();
  m.artifacts[0].occurrences = m.artifacts[0].occurrences.slice(0, 1);
  const report = verifyClaims(m);
  assert.equal(report.status, 'incomplete');
  assert.deepEqual(
    report.findings.map((f) => [f.code, f.claimId]),
    [
      ['claim_unobserved', 'C-2'],
      ['claim_unobserved', 'C-M'],
    ],
  );
});

test('em dash free: example and docs contain no U+2014', () => {
  for (const rel of ['examples/claims/manifest.json', 'examples/claims/README.md', 'src/claims.js', 'README.md']) {
    assert.equal(fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8').includes(String.fromCharCode(0x2014)), false, rel);
  }
});
