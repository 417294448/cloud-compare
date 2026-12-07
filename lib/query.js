function localize(en, cn) {
  return (cn && String(cn).trim()) ? cn : en;
}

function rowMatchesVendors(row, vendors) {
  if (!vendors || !vendors.length) return true;
  return vendors.every(function (vendor) {
    return row.products[vendor] && row.products[vendor].length > 0;
  });
}

function tokenizeQuery(query) {
  var q = String(query == null ? '' : query).trim().toLowerCase();
  return q ? q.split(/\s+/) : [];
}

// 短的纯字母数字词（如 s3 / ec2 / oss）只在词首匹配，避免 oss 命中 across、process 之类
var SHORT_TERM_RE = /^[a-z0-9]{1,3}$/;
var WORD_CHAR_RE = /[a-z0-9]/;

function termRanges(lowerText, term) {
  var ranges = [];
  var wordStartOnly = SHORT_TERM_RE.test(term);
  var from = 0;
  var idx;
  while ((idx = lowerText.indexOf(term, from)) !== -1) {
    if (!wordStartOnly || idx === 0 || !WORD_CHAR_RE.test(lowerText.charAt(idx - 1))) {
      ranges.push([idx, idx + term.length]);
    }
    from = idx + 1;
  }
  return ranges;
}

function findMatchRanges(text, terms) {
  if (!text || !terms || !terms.length) return [];
  var lower = String(text).toLowerCase();
  var ranges = [];
  terms.forEach(function (term) {
    ranges = ranges.concat(termRanges(lower, term));
  });
  ranges.sort(function (a, b) { return a[0] - b[0]; });
  var merged = [];
  ranges.forEach(function (r) {
    var last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) {
      last[1] = Math.max(last[1], r[1]);
    } else {
      merged.push([r[0], r[1]]);
    }
  });
  return merged;
}

function rowMatchesQuery(row, query) {
  var terms = tokenizeQuery(query);
  if (!terms.length) return true;
  var haystacks = [row.name, row.nameCn, row.category, row.categoryCn];
  ['aws', 'azure', 'gcp', 'alibaba'].forEach(function (vendor) {
    (row.products[vendor] || []).forEach(function (p) {
      haystacks.push(p.name, p.description, p.descriptionCn);
      haystacks = haystacks.concat(p.aliases || []);
    });
  });
  var lowered = haystacks.filter(Boolean).map(function (text) { return String(text).toLowerCase(); });
  // 多个词按 AND 处理，各词可以分别命中不同字段
  return terms.every(function (term) {
    return lowered.some(function (text) { return termRanges(text, term).length > 0; });
  });
}

function rowInCategory(row, category) {
  return (row.categories || [row.category]).indexOf(category) !== -1;
}

function filterRows(rows, filters) {
  filters = filters || {};
  var category = filters.category;
  var vendors = filters.vendors;
  var query = filters.query;
  return rows.filter(function (row) {
    if (filters.hideUnmapped && row.confidence === 'none') return false;
    if (category && category !== 'all' && !rowInCategory(row, category)) return false;
    if (!rowMatchesVendors(row, vendors)) return false;
    if (!rowMatchesQuery(row, query)) return false;
    return true;
  });
}

var CONFIDENCE_RANK = { high: 0, medium: 1, low: 2, none: 3 };

function sortRows(rows) {
  return rows.slice().sort(function (a, b) {
    var rankDiff = CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence];
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name);
  });
}

function groupByCategory(rows, categories, activeCategory) {
  var sorted = sortRows(rows);
  var byCategory = {};
  // 选中了具体分类时，多分类的行归到该分类下，而不是它的主分类
  var useActive = activeCategory && activeCategory !== 'all';
  sorted.forEach(function (row) {
    var key = useActive ? activeCategory : row.category;
    if (!byCategory[key]) byCategory[key] = [];
    byCategory[key].push(row);
  });
  return categories
    .filter(function (cat) { return byCategory[cat.name]; })
    .map(function (cat) { return { category: cat, rows: byCategory[cat.name] }; });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    localize: localize,
    rowMatchesVendors: rowMatchesVendors,
    rowMatchesQuery: rowMatchesQuery,
    tokenizeQuery: tokenizeQuery,
    findMatchRanges: findMatchRanges,
    rowInCategory: rowInCategory,
    filterRows: filterRows,
    sortRows: sortRows,
    groupByCategory: groupByCategory,
    CONFIDENCE_RANK: CONFIDENCE_RANK,
  };
}
