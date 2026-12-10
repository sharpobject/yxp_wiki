import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {assertResultMetadata, loadCodec, verifyRecordingResults} from './verify-recording-results.mjs';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const codec = loadCodec(source);
const shared = Object.fromEntries(codec.CATALOG_KINDS.map(key => [key, {}]));
const ranked = () => ({id: 'r-test', targetUid: 'u', targetUsername: 'User', targetCharacterId: 1,
  startingRating: 9000, career: 1, rounds: 18, capturedThrough: '2026-12-10T00:00:00Z',
  linCareer: 'Elixirist', gameMode: 3, practice: false, placementStart: 2, placementEnd: 3,
  ratingChange: 0, ratingKind: 'dao', seasonMechanic: 10});

function fixture(t, rows = [ranked()]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recording-result-gate-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const data = path.join(root, 'assets/recordings/data');
  fs.mkdirSync(data, {recursive: true});
  fs.copyFileSync(path.join(source, 'assets/recordings/recording-codec.js'), path.join(root, 'assets/recordings/recording-codec.js'));
  const write = (name, value) => fs.writeFileSync(path.join(data, name), name.endsWith('.gz')
    ? gzipSync(JSON.stringify(value)) : JSON.stringify(value));
  write('catalog.compact.json.gz', codec.packCatalog(shared, rows));
  write('catalog-season-10.json.gz', codec.packCatalog(shared, rows));
  write('catalog-index-season-10.json.gz', codec.packBrowserCatalog(shared, rows));
  write('catalog-seasons.json', {defaultSeason: '10', seasons: [{id: '10', file: 'catalog-season-10.json.gz', count: rows.length}]});
  write('catalog-index.json', {format: 2, defaultSeason: '10', seasons: [{id: '10', file: 'catalog-index-season-10.json.gz', count: rows.length}]});
  write('catalog-recordings.json.gz', Object.fromEntries(rows.map(row => [row.id, '10'])));
  return {root, data, write};
}

test('explicit zero rating changes and tied placements publish through both codec formats', t => {
  const f = fixture(t);
  const proof = verifyRecordingResults(f.root, ['recordings']);
  assert.equal(proof.ok, true);
  assert.equal(proof.rankedRows, 1);
  assert.equal(proof.checkedCatalogs, 3);
});

test('all missing and malformed ranked result fields fail closed', () => {
  for (const field of ['placementStart', 'placementEnd', 'startingRating', 'ratingChange', 'ratingKind']) {
    for (const missing of [undefined, null, '', false, NaN, Infinity]) {
      assert.throws(() => assertResultMetadata({...ranked(), [field]: missing}), /missing or invalid/,
        `${field}=${String(missing)} must fail`);
    }
  }
  for (const patch of [{placementStart: 0}, {placementEnd: 9}, {placementStart: 4, placementEnd: 3},
    {placementStart: 2.5}, {startingRating: -1}, {ratingChange: '0'}, {ratingKind: 'unknown'},
    {practice: true}, {gameMode: 0}, {gameMode: 999}]) {
    assert.throws(() => assertResultMetadata({...ranked(), ...patch}));
  }
});

test('practice and Cup are unrated but still require placements; hidden teams remain hidden', t => {
  const rows = [
    {...ranked(), id: 'practice', gameMode: 2, practice: true, startingRating: null, ratingChange: null, ratingKind: ''},
    {...ranked(), id: 'cup', gameMode: 6, startingRating: null, ratingChange: null, ratingKind: ''},
    {...ranked(), id: 'team', gameMode: 150, placementStart: null, placementEnd: null, ratingChange: null},
  ];
  const f = fixture(t, rows);
  const proof = verifyRecordingResults(f.root, ['recordings']);
  assert.equal(proof.unratedRows, 2);
  assert.equal(proof.hiddenTeamRows, 1);
  assert.throws(() => assertResultMetadata({...rows[0], placementStart: null}), /placement/);
  assert.throws(() => assertResultMetadata({...rows[0], ratingChange: 0}), /unrated recording/);
  assert.throws(() => assertResultMetadata({...rows[1], ratingKind: 'rank'}), /unrated recording/);
});

test('missing result data in canonical, full season, or browser season blocks publishing', t => {
  for (const file of ['catalog.compact.json.gz', 'catalog-season-10.json.gz', 'catalog-index-season-10.json.gz']) {
    const f = fixture(t);
    const rows = [{...ranked(), ratingChange: null}];
    f.write(file, file.includes('-index-') ? codec.packBrowserCatalog(shared, rows) : codec.packCatalog(shared, rows));
    assert.throws(() => verifyRecordingResults(f.root, ['recordings']), /rating change/);
  }
});

test('complete but stale result metadata in a browser season also blocks publishing', t => {
  const f = fixture(t);
  f.write('catalog-index-season-10.json.gz', codec.packBrowserCatalog(shared, [{...ranked(), ratingChange: 40}]));
  assert.throws(() => verifyRecordingResults(f.root, ['recordings']), /differs from canonical/);
});

test('missing season files and omitted routing entries block publishing', t => {
  const a = fixture(t);
  fs.unlinkSync(path.join(a.data, 'catalog-index-season-10.json.gz'));
  assert.throws(() => verifyRecordingResults(a.root, ['recordings']), /ENOENT/);
  const b = fixture(t);
  b.write('catalog-recordings.json.gz', {});
  assert.throws(() => verifyRecordingResults(b.root, ['recordings']), /routing differs/);
  const c = fixture(t);
  c.write('catalog-index.json', {seasons: []});
  assert.throws(() => verifyRecordingResults(c.root, ['recordings']), /incomplete catalog coverage/);
});

test('unreferenced catalog files cannot carry unchecked records', t => {
  const f = fixture(t);
  f.write('catalog-season-9.json.gz', codec.packCatalog(shared, [ranked()]));
  assert.throws(() => verifyRecordingResults(f.root, ['recordings']), /unverified catalog file/);
});

test('actual Pages builder rejects missing metadata before creating artifact or proof', t => {
  const f = fixture(t, [{...ranked(), ratingChange: null}]);
  const git = args => {
    const result = spawnSync('git', ['-C', f.root, ...args], {encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(['init', '-q']);
  git(['add', '.']);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture']);
  const output = f.root + '-output', report = f.root + '-proof.json';
  t.after(() => {fs.rmSync(output, {recursive: true, force: true}); fs.rmSync(report, {force: true});});
  const run = spawnSync('python3', [path.join(source, '.github/scripts/build-pages.py'),
    '--source', f.root, '--commit', git(['rev-parse', 'HEAD']), '--output', output, '--report', report], {encoding: 'utf8'});
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /missing or invalid rating change/);
  assert.equal(fs.existsSync(output), false);
  assert.equal(fs.existsSync(report), false);
});
