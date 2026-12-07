const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRows, buildCategories, groupToRow, normalizeProducts, applyAliases } = require('./transform');

function makeFixture() {
  return {
    allCategories: ['Compute', 'Storage'],
    'categoryLabels-cn': { Compute: '计算服务' },
    groups: [
      {
        id: 'compute-vm',
        category: 'Compute',
        'category-cn': '计算服务',
        name: 'Virtual Machine',
        'name-cn': '虚拟机',
        confidence: 'high',
        notes: 'Flagship VM product.',
        'notes-cn': '旗舰虚拟机产品。',
        products: {
          aws: [{ name: 'EC2', link: 'https://aws.example/ec2', description: 'Run VMs', 'description-cn': '运行虚拟机' }],
          azure: [{ name: 'Virtual Machines', link: 'https://azure.example/vm', description: 'Provision VMs', 'description-cn': null }],
          gcp: [],
        },
      },
    ],
    unmapped: {
      Storage: {
        aws: {
          trulyUnmapped: [
            {
              id: 'unmapped-aws-glacier',
              category: 'Storage',
              'category-cn': '存储',
              name: 'Glacier',
              'name-cn': '',
              confidence: 'none',
              notes: 'No confirmed counterpart yet.',
              'notes-cn': '',
              products: {
                aws: [{ name: 'S3 Glacier', link: 'https://aws.example/glacier', description: 'Cold storage', 'description-cn': null }],
                azure: [],
                gcp: [],
              },
            },
          ],
          mappedUnderOtherCategory: ['Some Other Product'],
        },
        azure: { trulyUnmapped: [], mappedUnderOtherCategory: [] },
        gcp: { trulyUnmapped: [], mappedUnderOtherCategory: [] },
      },
    },
  };
}

test('buildCategories pairs english categories with cn labels, falling back to english name', () => {
  const categories = buildCategories(makeFixture());
  assert.deepEqual(categories, [
    { name: 'Compute', nameCn: '计算服务' },
    { name: 'Storage', nameCn: 'Storage' },
  ]);
});

test('normalizeProducts falls back to english description when description-cn is missing', () => {
  const products = normalizeProducts([
    { name: 'X', link: 'https://x', description: 'English desc', 'description-cn': null },
  ]);
  assert.equal(products[0].descriptionCn, 'English desc');
});

test('groupToRow falls back to english name when name-cn is empty', () => {
  const row = groupToRow({
    id: 'x', category: 'Storage', 'category-cn': '存储', name: 'Glacier', 'name-cn': '',
    confidence: 'none',
    products: { aws: [], azure: [], gcp: [] },
  });
  assert.equal(row.nameCn, 'Glacier');
});

test('buildRows combines curated groups with unmapped.trulyUnmapped entries, ignoring mappedUnderOtherCategory', () => {
  const rows = buildRows(makeFixture());
  assert.equal(rows.length, 2);
  const ids = rows.map((r) => r.id);
  assert.deepEqual(ids, ['compute-vm', 'unmapped-aws-glacier']);
  const unmappedRow = rows[1];
  assert.equal(unmappedRow.confidence, 'none');
  assert.equal(unmappedRow.products.aws.length, 1);
  assert.equal(unmappedRow.products.azure.length, 0);
});

test('buildRows merges a product listed under several categories into one row, keeping the first as primary', () => {
  const fixture = makeFixture();
  const glacier = fixture.unmapped.Storage.aws.trulyUnmapped[0];
  fixture.unmapped.Archive = {
    aws: { trulyUnmapped: [Object.assign({}, glacier, { category: 'Archive', 'category-cn': '归档' })], mappedUnderOtherCategory: [] },
  };
  const rows = buildRows(fixture);
  assert.equal(rows.length, 2);
  const merged = rows.find((r) => r.id === 'unmapped-aws-glacier');
  assert.equal(merged.category, 'Storage');
  assert.deepEqual(merged.categories, ['Storage', 'Archive']);
});

test('applyAliases attaches aliases by vendor + product name and reports names it could not find', () => {
  const rows = buildRows(makeFixture());
  const unknown = applyAliases(rows, {
    aws: { EC2: ['Elastic Compute Cloud'], 'No Such Product': ['NSP'] },
    azure: { 'Virtual Machines': ['VM'] },
  });
  assert.deepEqual(rows[0].products.aws[0].aliases, ['Elastic Compute Cloud']);
  assert.deepEqual(rows[0].products.azure[0].aliases, ['VM']);
  assert.deepEqual(rows[1].products.aws[0].aliases, []);
  assert.deepEqual(unknown, ['aws: No Such Product']);
});

test('buildRows gives every row a categories array containing its primary category', () => {
  const rows = buildRows(makeFixture());
  assert.deepEqual(rows[0].categories, ['Compute']);
});
