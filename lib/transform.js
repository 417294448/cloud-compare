function normalizeProduct(p) {
  return {
    name: p.name,
    link: p.link,
    description: p.description || '',
    descriptionCn: (p['description-cn'] && String(p['description-cn']).trim())
      ? p['description-cn']
      : (p.description || ''),
  };
}

function normalizeProducts(list) {
  return (list || []).map(normalizeProduct);
}

const VENDORS = ['aws', 'azure', 'gcp', 'alibaba'];

function groupToRow(g) {
  const products = {};
  VENDORS.forEach((vendor) => {
    products[vendor] = normalizeProducts(g.products && g.products[vendor]);
  });
  return {
    id: g.id,
    category: g.category,
    categoryCn: g['category-cn'] || g.category,
    name: g.name,
    nameCn: (g['name-cn'] && String(g['name-cn']).trim()) ? g['name-cn'] : g.name,
    confidence: g.confidence,
    categories: [g.category],
    products,
  };
}

function buildRows(data) {
  const rows = data.groups.map(groupToRow);
  const byId = {};
  rows.forEach((row) => { byId[row.id] = row; });
  const unmapped = data.unmapped || {};
  Object.keys(unmapped).forEach((category) => {
    VENDORS.forEach((vendor) => {
      const bucket = unmapped[category][vendor];
      if (!bucket) return;
      (bucket.trulyUnmapped || []).forEach((g) => {
        // 同一产品挂在多个分类下时只保留一行：首个分类作为主分类，其余记入 categories
        const existing = byId[g.id];
        if (existing) {
          if (existing.categories.indexOf(g.category) === -1) existing.categories.push(g.category);
          return;
        }
        const row = groupToRow(g);
        byId[row.id] = row;
        rows.push(row);
      });
    });
  });
  return rows;
}

// aliases 结构：{ <vendor>: { <产品官方名>: [别名, ...] } }；返回找不到对应产品的条目，便于发现改名/拼写错误
function applyAliases(rows, aliases) {
  const used = {};
  rows.forEach((row) => {
    VENDORS.forEach((vendor) => {
      const table = (aliases && aliases[vendor]) || {};
      row.products[vendor].forEach((p) => {
        p.aliases = table[p.name] ? table[p.name].slice() : [];
        if (table[p.name]) used[vendor + ': ' + p.name] = true;
      });
    });
  });
  const unknown = [];
  VENDORS.forEach((vendor) => {
    Object.keys((aliases && aliases[vendor]) || {}).forEach((name) => {
      if (!used[vendor + ': ' + name]) unknown.push(vendor + ': ' + name);
    });
  });
  return unknown;
}

function buildCategories(data) {
  const labelsCn = data['categoryLabels-cn'] || {};
  return data.allCategories.map((name) => ({
    name,
    nameCn: labelsCn[name] || name,
  }));
}

module.exports = { normalizeProduct, normalizeProducts, groupToRow, buildRows, applyAliases, buildCategories };
