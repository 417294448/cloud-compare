const test = require('node:test');
const assert = require('node:assert/strict');
const {
  localize, rowMatchesVendors, rowMatchesQuery, filterRows, sortRows, groupByCategory,
  tokenizeQuery, findMatchRanges,
} = require('./query');

function row(overrides) {
  return Object.assign({
    id: 'r1', category: 'Compute', categoryCn: '计算服务',
    name: 'Virtual Machine', nameCn: '虚拟机', confidence: 'high',
    notes: '', notesCn: '',
    products: {
      aws: [{ name: 'EC2', link: 'x', description: 'Run VMs', descriptionCn: '运行虚拟机' }],
      azure: [], gcp: [],
    },
  }, overrides);
}

test('localize prefers the chinese string, falling back to english when blank', () => {
  assert.equal(localize('English', '中文'), '中文');
  assert.equal(localize('English', ''), 'English');
  assert.equal(localize('English', null), 'English');
});

test('rowMatchesVendors requires every selected vendor to have at least one product (AND semantics)', () => {
  const r = row();
  assert.equal(rowMatchesVendors(r, []), true);
  assert.equal(rowMatchesVendors(r, ['aws']), true);
  assert.equal(rowMatchesVendors(r, ['azure']), false);
  assert.equal(rowMatchesVendors(r, ['aws', 'azure']), false);
});

test('rowMatchesQuery matches english or chinese fields case-insensitively', () => {
  const r = row();
  assert.equal(rowMatchesQuery(r, 'ec2'), true);
  assert.equal(rowMatchesQuery(r, '虚拟机'), true);
  assert.equal(rowMatchesQuery(r, 'nonexistent'), false);
  assert.equal(rowMatchesQuery(r, ''), true);
});

test('rowMatchesQuery searches product aliases', () => {
  const r = row({
    products: {
      aws: [{ name: 'Amazon Elastic Kubernetes Service', link: 'x', description: 'Managed Kubernetes', descriptionCn: '托管 Kubernetes', aliases: ['EKS'] }],
      azure: [], gcp: [],
    },
  });
  assert.equal(rowMatchesQuery(r, 'eks'), true);
});

test('rowMatchesQuery requires every whitespace-separated term to match somewhere in the row', () => {
  const r = row();
  assert.equal(rowMatchesQuery(r, 'run vms'), true);
  assert.equal(rowMatchesQuery(r, 'virtual ec2'), true);
  assert.equal(rowMatchesQuery(r, 'run blob'), false);
});

test('rowMatchesQuery matches short latin terms only at word starts', () => {
  const across = row({ products: { aws: [{ name: 'Global', link: 'x', description: 'Replicate across regions', descriptionCn: '' }], azure: [], gcp: [] } });
  const oss = row({ products: { alibaba: [{ name: 'Object Storage Service', link: 'x', description: 'Store data', descriptionCn: '', aliases: ['OSS'] }], aws: [], azure: [], gcp: [] } });
  assert.equal(rowMatchesQuery(across, 'oss'), false);
  assert.equal(rowMatchesQuery(oss, 'oss'), true);
  assert.equal(rowMatchesQuery(row(), 'ec'), true);
  assert.equal(rowMatchesQuery(row(), 'c2'), false);
});

test('tokenizeQuery lowercases and splits on whitespace', () => {
  assert.deepEqual(tokenizeQuery('  Object   STORAGE '), ['object', 'storage']);
  assert.deepEqual(tokenizeQuery(''), []);
  assert.deepEqual(tokenizeQuery(null), []);
});

test('findMatchRanges returns merged [start, end) ranges using the same matching rules as search', () => {
  assert.deepEqual(findMatchRanges('Amazon EC2 and ec2', ['ec2']), [[7, 10], [15, 18]]);
  assert.deepEqual(findMatchRanges('Kubernetes Engine', ['kube', 'kubernetes']), [[0, 10]]);
  assert.deepEqual(findMatchRanges('Replicate across regions', ['oss']), []);
  assert.deepEqual(findMatchRanges('对象存储服务', ['存储']), [[2, 4]]);
  assert.deepEqual(findMatchRanges('anything', []), []);
});

test('filterRows combines category, vendor and query filters', () => {
  const rows = [
    row({ id: 'a', category: 'Compute' }),
    row({
      id: 'b',
      category: 'Storage',
      products: { aws: [], azure: [{ name: 'Blob', link: 'x', description: 'Object storage', descriptionCn: '对象存储' }], gcp: [] },
    }),
  ];
  assert.deepEqual(filterRows(rows, { category: 'Storage' }).map((r) => r.id), ['b']);
  assert.deepEqual(filterRows(rows, { vendors: ['azure'] }).map((r) => r.id), ['b']);
  assert.deepEqual(filterRows(rows, { query: 'blob' }).map((r) => r.id), ['b']);
});

test('sortRows orders by confidence rank (high before none) then alphabetically', () => {
  const rows = [
    row({ id: 'z', name: 'Zeta', confidence: 'none' }),
    row({ id: 'a', name: 'Alpha', confidence: 'high' }),
    row({ id: 'm', name: 'Mid', confidence: 'medium' }),
  ];
  assert.deepEqual(sortRows(rows).map((r) => r.id), ['a', 'm', 'z']);
});

test('groupByCategory groups sorted rows and preserves the canonical category order', () => {
  const rows = [
    row({ id: 'a', category: 'Storage', name: 'Alpha', confidence: 'high' }),
    row({ id: 'b', category: 'Compute', name: 'Beta', confidence: 'high' }),
  ];
  const categories = [{ name: 'Compute', nameCn: '计算服务' }, { name: 'Storage', nameCn: '存储' }];
  const grouped = groupByCategory(rows, categories);
  assert.deepEqual(grouped.map((g) => g.category.name), ['Compute', 'Storage']);
  assert.equal(grouped[0].rows[0].id, 'b');
});

test('filterRows drops unmapped single-vendor rows when hideUnmapped is set', () => {
  const rows = [row({ id: 'a', confidence: 'high' }), row({ id: 'b', confidence: 'low' }), row({ id: 'c', confidence: 'none' })];
  assert.deepEqual(filterRows(rows, { hideUnmapped: true }).map((r) => r.id), ['a', 'b']);
  assert.deepEqual(filterRows(rows, {}).map((r) => r.id), ['a', 'b', 'c']);
});

test('filterRows matches a category filter against any of the row categories', () => {
  const rows = [row({ id: 'a', category: 'Analytics', categories: ['Analytics', 'Database'] })];
  assert.deepEqual(filterRows(rows, { category: 'Database' }).map((r) => r.id), ['a']);
  assert.deepEqual(filterRows(rows, { category: 'Storage' }).map((r) => r.id), []);
});

test('groupByCategory files rows under the active category when one is selected', () => {
  const rows = [row({ id: 'a', category: 'Analytics', categories: ['Analytics', 'Database'] })];
  const categories = [{ name: 'Analytics', nameCn: '分析' }, { name: 'Database', nameCn: '数据库' }];
  assert.deepEqual(groupByCategory(rows, categories).map((g) => g.category.name), ['Analytics']);
  assert.deepEqual(groupByCategory(rows, categories, 'Database').map((g) => g.category.name), ['Database']);
  assert.deepEqual(groupByCategory(rows, categories, 'all').map((g) => g.category.name), ['Analytics']);
});
