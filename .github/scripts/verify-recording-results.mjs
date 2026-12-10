// Final publication boundary: use the exact codec shipped to readers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';

const RESULT_FIELDS = ['gameMode', 'practice', 'placementStart', 'placementEnd',
  'startingRating', 'ratingChange', 'ratingKind'];
const require = createRequire(import.meta.url);
export const loadCodec = root => require(path.join(path.resolve(root), 'assets/recordings/recording-codec.js'));

export function assertResultMetadata(row, context = row?.id ?? 'recording') {
  assert(row && typeof row.id === 'string' && row.id, `${context}: missing recording ID`);
  const mode = Number(row.gameMode);
  // Team recordings are retained historically but excluded by visibleRecording.
  if (mode === 150) return;
  assert([2, 3, 6].includes(mode), `${context}: unsupported visible game mode`);
  assert(Number.isInteger(row.placementStart) && Number.isInteger(row.placementEnd)
    && row.placementStart >= 1 && row.placementStart <= row.placementEnd
    && row.placementEnd <= 8, `${context}: missing or invalid placement`);
  if (mode === 3) {
    assert(!row.practice, `${context}: ranked recording marked as practice`);
    assert(Number.isFinite(row.startingRating) && row.startingRating >= 0,
      `${context}: missing or invalid starting rating`);
    assert(Number.isFinite(row.ratingChange), `${context}: missing or invalid rating change`);
    assert(['dao', 'rank'].includes(row.ratingKind), `${context}: missing or invalid rating kind`);
  } else {
    assert(row.ratingChange == null && (row.ratingKind == null || row.ratingKind === ''),
      `${context}: unrated recording contains a rating change or rating kind`);
  }
  // Practice and Cup games are explicitly unrated; null is not changed to zero.
}

function readJson(filename) {
  const data = fs.readFileSync(filename);
  return JSON.parse(filename.endsWith('.gz') ? gunzipSync(data) : data);
}

function result(row) {
  return Object.fromEntries(RESULT_FIELDS.map(key => [key, row[key]]));
}

export function verifyRecordingResults(root, collections, codec = loadCodec(root)) {
  assert(Array.isArray(collections) && collections.length && new Set(collections).size === collections.length,
    'Expected a nonempty, unique collection list');
  const proof = {ok: true, collections: [], canonicalRows: 0, visibleRows: 0, hiddenTeamRows: 0,
    rankedRows: 0, unratedRows: 0, checkedCatalogs: 0};
  for (const collection of collections) {
    assert(/^recordings(?:_[a-z0-9]+)?$/.test(collection), 'Unsafe recording collection name');
    const data = path.join(root, 'assets', collection, 'data');
    const unpack = name => {
      assert(path.basename(name) === name, `${collection}: unsafe catalog path`);
      const rows = codec.unpackCatalog(readJson(path.join(data, name))).catalog;
      assert(Array.isArray(rows), `${collection}/${name}: invalid catalog`);
      const ids = new Set();
      for (const row of rows) {
        assertResultMetadata(row, `${collection}/${name}/${row?.id}`);
        assert(!ids.has(row.id), `${collection}/${name}: duplicate recording ${row.id}`);
        ids.add(row.id);
      }
      proof.checkedCatalogs++;
      return rows;
    };
    const canonical = unpack('catalog.compact.json.gz');
    const byId = new Map(canonical.map(row => [row.id, row]));
    const routing = readJson(path.join(data, 'catalog-recordings.json.gz'));
    assert.deepEqual(Object.keys(routing).sort(), [...byId.keys()].sort(), `${collection}: recording routing differs`);
    const checkedFiles = new Set(['catalog.compact.json.gz']);
    const manifests = [];
    for (const manifestName of ['catalog-seasons.json', 'catalog-index.json']) {
      const manifest = readJson(path.join(data, manifestName));
      assert(Array.isArray(manifest.seasons), `${collection}/${manifestName}: missing seasons`);
      const seasonIds = new Set(), seen = new Set();
      for (const season of manifest.seasons) {
        assert(typeof season.id === 'string' && /^(?:[0-9]+(?:-preseason)?|unknown)$/.test(season.id)
          && !seasonIds.has(season.id), `${collection}/${manifestName}: invalid or duplicate season`);
        seasonIds.add(season.id);
        const prefix = manifestName === 'catalog-index.json' ? 'catalog-index-season-' : 'catalog-season-';
        assert.equal(season.file, `${prefix}${season.id}.json.gz`, `${collection}: unexpected season filename`);
        const rows = unpack(season.file);
        checkedFiles.add(season.file);
        assert.equal(rows.length, season.count, `${collection}/${season.file}: count differs`);
        for (const row of rows) {
          assert(!seen.has(row.id), `${collection}/${manifestName}: duplicate recording across seasons`);
          seen.add(row.id);
          assert(byId.has(row.id), `${collection}/${season.file}: recording absent from canonical catalog`);
          assert.equal(routing[row.id], season.id, `${collection}/${row.id}: recording season differs`);
          assert.deepEqual(result(row), result(byId.get(row.id)),
            `${collection}/${season.file}/${row.id}: result metadata differs from canonical catalog`);
        }
      }
      assert.deepEqual([...seen].sort(), [...byId.keys()].sort(), `${collection}/${manifestName}: incomplete catalog coverage`);
      if (canonical.length) assert(seasonIds.has(manifest.defaultSeason), `${collection}/${manifestName}: missing default season`);
      manifests.push([...seasonIds].sort());
    }
    assert.deepEqual(manifests[0], manifests[1], `${collection}: season manifests differ`);
    const storedCatalogs = fs.readdirSync(data).filter(name => /^catalog(?:\.compact|-season-.*|-index-season-.*)\.json\.gz$/.test(name));
    assert.deepEqual(storedCatalogs.sort(), [...checkedFiles].sort(), `${collection}: unverified catalog file`);
    const visible = canonical.filter(row => Number(row.gameMode) !== 150);
    const ranked = visible.filter(row => Number(row.gameMode) === 3).length;
    proof.collections.push({name: collection, rows: canonical.length, visible: visible.length, ranked});
    proof.canonicalRows += canonical.length;
    proof.visibleRows += visible.length;
    proof.hiddenTeamRows += canonical.length - visible.length;
    proof.rankedRows += ranked;
    proof.unratedRows += visible.length - ranked;
  }
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, ...collections] = process.argv.slice(2);
  assert(root, 'usage: verify-recording-results.mjs WIKI_ROOT COLLECTION...');
  console.log(JSON.stringify(verifyRecordingResults(path.resolve(root), collections)));
}
