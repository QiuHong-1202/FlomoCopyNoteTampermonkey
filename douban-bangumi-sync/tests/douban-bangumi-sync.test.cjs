const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeTitle,
  diceSimilarity,
  scoreItems,
  pairCollections,
  chooseSearchCandidate,
  convertRating,
  parseDoubanUserId,
  parseBangumiProfile,
  doubanCollectionUrl,
  bangumiCollectionUrl,
  summarizePlan,
  paginateRows,
  metadataDiffers,
  deduplicatePlanRows,
  makePreviewFingerprint,
  parseMatchCacheKey,
  createMatchCacheExport,
  parseMatchCacheExport,
  mergeMatchCaches,
  makeCollectionScope,
  snapshotScopeKey,
  collectionPageSignature,
  createCollectionSnapshot,
  normalizeCollectionSnapshot,
  snapshotCoversScope,
  createCollectionSnapshotExport,
  parseCollectionSnapshotExport,
  mergeCollectionSnapshotStores,
  requestUrlForLog,
  buildDoubanGameParams,
} = require('../douban-bangumi-sync.user.js');

function bruteForcePairCollections(leftItems, rightItems, threshold = 0.88) {
  const candidates = [];
  const leftRanks = leftItems.map(() => ({ best: -1, second: -1 }));
  const rightRanks = rightItems.map(() => ({ best: -1, second: -1 }));
  const updateRank = (rank, score) => {
    if (score > rank.best) {
      rank.second = rank.best;
      rank.best = score;
    } else if (score > rank.second) {
      rank.second = score;
    }
  };
  leftItems.forEach((left, leftIndex) => {
    rightItems.forEach((right, rightIndex) => {
      const score = scoreItems(left, right);
      updateRank(leftRanks[leftIndex], score);
      updateRank(rightRanks[rightIndex], score);
      if (score >= threshold) candidates.push({ leftIndex, rightIndex, score });
    });
  });
  const safeCandidates = candidates
    .filter((candidate) => {
      const requiredGap = candidate.score >= 0.98 ? 0.04 : 0.06;
      const leftRank = leftRanks[candidate.leftIndex];
      const rightRank = rightRanks[candidate.rightIndex];
      const leftGap = leftRank.second < 0 ? 1 : candidate.score - leftRank.second;
      const rightGap = rightRank.second < 0 ? 1 : candidate.score - rightRank.second;
      return (
        candidate.score === leftRank.best
        && candidate.score === rightRank.best
        && leftGap >= requiredGap
        && rightGap >= requiredGap
      );
    })
    .sort((a, b) => b.score - a.score);
  const leftUsed = new Set();
  const rightUsed = new Set();
  const pairs = [];
  safeCandidates.forEach((candidate) => {
    if (leftUsed.has(candidate.leftIndex) || rightUsed.has(candidate.rightIndex)) return;
    leftUsed.add(candidate.leftIndex);
    rightUsed.add(candidate.rightIndex);
    pairs.push({
      left: leftItems[candidate.leftIndex],
      right: rightItems[candidate.rightIndex],
      score: candidate.score,
    });
  });
  return {
    pairs,
    leftUnmatched: leftItems.filter((_, index) => !leftUsed.has(index)),
    rightUnmatched: rightItems.filter((_, index) => !rightUsed.has(index)),
  };
}

function pairingSignature(result) {
  return {
    pairs: result.pairs
      .map((pair) => `${pair.left.id}>${pair.right.id}@${pair.score}`)
      .sort(),
    leftUnmatched: result.leftUnmatched.map((item) => item.id).sort(),
    rightUnmatched: result.rightUnmatched.map((item) => item.id).sort(),
  };
}

test('normalizes punctuation and width without dropping meaningful numbers', () => {
  assert.equal(normalizeTitle('Ｆｌｉｐ・Ｆｌａｐｐｅｒｓ！'), 'flipflappers');
  assert.equal(normalizeTitle('金牌得主 第2期'), '金牌得主2');
  assert.equal(normalizeTitle('Bang Dream! 2nd Season'), 'bangdream2ndseason');
});

test('scores exact aliases above fuzzy alternatives', () => {
  const douban = {
    title: '笨拙之极的上野',
    aliases: ['笨拙之极的上野', '上野さんは不器用'],
    year: '2019',
  };
  const exactBangumi = {
    title: '上野さんは不器用',
    aliases: ['上野さんは不器用', '笨拙之极的上野'],
    year: '2019',
  };
  const unrelated = {
    title: '上野树里之行',
    aliases: ['上野树里之行'],
    year: '2019',
  };

  assert.equal(scoreItems(douban, exactBangumi), 1);
  assert.ok(scoreItems(douban, unrelated) < 0.86);
  assert.ok(diceSimilarity('尖帽子的魔法工坊', '尖帽子的魔法工房') > 0.8);
});

test('pairs each collection item at most once', () => {
  const left = [
    { id: 'd1', title: '烟火', aliases: ['烟火'], year: '2021' },
    { id: 'd2', title: '三伏', aliases: ['三伏'], year: '2023' },
  ];
  const right = [
    { id: 'b1', title: '烟火', aliases: ['烟火'], year: '2021' },
    { id: 'b2', title: '三伏', aliases: ['三伏'], year: '2023' },
  ];
  const result = pairCollections(left, right);

  assert.equal(result.pairs.length, 2);
  assert.equal(new Set(result.pairs.map((pair) => pair.right.id)).size, 2);
  assert.equal(result.leftUnmatched.length, 0);
  assert.equal(result.rightUnmatched.length, 0);
});

test('does not auto-pair ambiguous duplicate titles in existing collections', () => {
  const left = [{ id: 'd1', title: 'Emma', aliases: ['Emma'], year: '2005' }];
  const right = [
    { id: 'b1', title: 'Emma', aliases: ['Emma'], year: '2005' },
    { id: 'b2', title: 'Emma', aliases: ['Emma'], year: '2005' },
  ];
  const result = pairCollections(left, right);

  assert.equal(result.pairs.length, 0);
  assert.equal(result.leftUnmatched.length, 1);
  assert.equal(result.rightUnmatched.length, 2);
});

test('indexed collection pairing matches a brute-force reference', () => {
  const left = [
    { id: 'd1', title: '尖帽子的魔法工坊', aliases: ['とんがり帽子のアトリエ'], year: '2025' },
    { id: 'd2', title: '魔法使之夜', aliases: ['魔法使いの夜'], year: '2012' },
    { id: 'd3', title: 'Emma', aliases: ['Emma'], year: '2005' },
    { id: 'd4', title: '完全无关作品', aliases: [], year: '2020' },
  ];
  const right = [
    { id: 'b1', title: '尖帽子的魔法工房', aliases: ['とんがり帽子のアトリエ'], year: '2025' },
    { id: 'b2', title: '魔法使いの夜', aliases: ['Mahoutsukai no Yoru'], year: '2012' },
    { id: 'b3', title: 'Emma', aliases: ['Emma'], year: '2005' },
    { id: 'b4', title: 'Emma', aliases: ['Emma'], year: '2005' },
    { id: 'b5', title: '另一部作品', aliases: [], year: '2020' },
  ];

  assert.deepEqual(
    pairingSignature(pairCollections(left, right)),
    pairingSignature(bruteForcePairCollections(left, right)),
  );
});

test('collection pairing keeps full-scan semantics for unusually low thresholds', () => {
  const left = [{ id: 'd1', title: 'Alpha', year: '2020' }];
  const right = [{ id: 'b1', title: 'Zulu', year: '2020' }];

  assert.deepEqual(
    pairingSignature(pairCollections(left, right, 0.02)),
    pairingSignature(bruteForcePairCollections(left, right, 0.02)),
  );
});

test('only auto-accepts a strong and unambiguous search result', () => {
  const source = { title: '魔法使之夜', aliases: ['魔法使之夜', '魔法使いの夜'], year: '2012' };
  const exact = { id: '1', title: '魔法使いの夜', aliases: ['魔法使いの夜'], year: '2012' };
  const other = { id: '2', title: '魔法使之夜 后日谈', aliases: ['魔法使之夜 后日谈'], year: '2013' };
  const result = chooseSearchCandidate(source, [other, exact]);

  assert.equal(result.candidate.id, '1');
  assert.equal(result.score, 1);
  assert.equal(result.autoAccept, true);
});

test('leaves ambiguous exact-title candidates for manual review', () => {
  const source = { title: 'Emma', aliases: ['Emma'], year: '2005' };
  const candidates = [
    { id: '1', title: 'Emma', aliases: ['Emma'], year: '2005' },
    { id: '2', title: 'Emma', aliases: ['Emma'], year: '2005' },
  ];

  assert.equal(chooseSearchCandidate(source, candidates).autoAccept, false);
});

test('does not pair exact titles with conflicting years or unsafe short names', () => {
  const yearMismatch = scoreItems(
    { title: '烟火', aliases: ['烟火'], year: '2021' },
    { title: '烟火', aliases: ['烟火'], year: '2017' },
  );
  const shortWithoutYear = scoreItems(
    { title: '烟火', aliases: ['烟火'] },
    { title: '烟火', aliases: ['烟火'] },
  );

  assert.ok(yearMismatch < 0.88);
  assert.ok(shortWithoutYear < 0.88);
});

test('converts ratings between five-star and ten-point scales', () => {
  assert.equal(convertRating(4, 'douban', 'bangumi'), 8);
  assert.equal(convertRating(7, 'bangumi', 'douban'), 4);
  assert.equal(convertRating(0, 'douban', 'bangumi'), 0);
});

test('parses profile URLs and preserves the selected Bangumi host', () => {
  assert.equal(
    parseDoubanUserId('https://www.douban.com/people/example-user/?from=nav'),
    'example-user',
  );
  assert.deepEqual(
    parseBangumiProfile('https://bgm.tv/user/example'),
    { userId: 'example', host: 'bgm.tv' },
  );
  assert.deepEqual(
    parseBangumiProfile('588517'),
    { userId: '588517', host: 'bangumi.tv' },
  );
});

test('builds collection URLs for standard and game media', () => {
  assert.equal(
    doubanCollectionUrl('user', 'anime', 'collect', 15),
    'https://movie.douban.com/people/user/collect?start=15&sort=time&rating=all&filter=all&mode=grid',
  );
  assert.equal(
    doubanCollectionUrl('user', 'game', 'wish', 0),
    'https://www.douban.com/people/user/games?action=wish',
  );
  assert.equal(
    bangumiCollectionUrl('user', 'book', 'do', 2, 'chii.in'),
    'https://chii.in/book/list/user/do?page=2',
  );
});

test('detects metadata differences after rating conversion', () => {
  const source = {
    site: 'douban',
    rating: 4,
    tags: '动画 喜剧',
    comment: '很有趣',
  };
  const sameTarget = {
    site: 'bangumi',
    rating: 8,
    tags: '动画 喜剧',
    comment: '很有趣',
  };
  const changedTarget = { ...sameTarget, rating: 7 };

  assert.equal(metadataDiffers(source, sameTarget), false);
  assert.equal(metadataDiffers(source, changedTarget), true);
});

test('summarizes preview rows and selected operations', () => {
  const result = summarizePlan([
    { action: 'add', selected: true },
    { action: 'add', selected: false },
    { action: 'conflict', selected: false },
    { action: 'noop', selected: false },
  ]);

  assert.deepEqual(result, {
    total: 4,
    add: 2,
    update: 0,
    conflict: 1,
    review: 0,
    unmatched: 0,
    noop: 1,
    selected: 1,
  });
});

test('paginates preview rows and clamps page boundaries', () => {
  const rows = Array.from({ length: 123 }, (_, index) => ({ id: index + 1 }));
  const middle = paginateRows(rows, 2, 50);
  const overflow = paginateRows(rows, 99, 50);

  assert.equal(middle.page, 2);
  assert.equal(middle.totalPages, 3);
  assert.equal(middle.totalItems, 123);
  assert.deepEqual(middle.rows.map((row) => row.id), Array.from({ length: 50 }, (_, index) => index + 51));
  assert.equal(overflow.page, 3);
  assert.deepEqual(overflow.rows.map((row) => row.id), Array.from({ length: 23 }, (_, index) => index + 101));
});

test('deduplicates mirror rows in a two-way plan', () => {
  const douban = { site: 'douban', id: 'd1', title: '同一条目' };
  const bangumi = { site: 'bangumi', id: 'b1', title: '同一条目' };
  const result = deduplicatePlanRows([
    { id: 'one', source: douban, target: bangumi, confidence: 0.92 },
    { id: 'two', source: bangumi, target: douban, confidence: 1 },
  ]);

  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'two');
});

test('preview fingerprint is stable across status ordering but tracks material settings', () => {
  const base = {
    doubanProfile: 'https://www.douban.com/people/example/',
    bangumiProfile: 'https://bgm.tv/user/example',
    direction: 'two-way',
    media: 'anime',
    statuses: ['collect', 'wish'],
    overwriteMetadata: false,
  };

  assert.equal(
    makePreviewFingerprint(base),
    makePreviewFingerprint({ ...base, statuses: ['wish', 'collect'] }),
  );
  assert.notEqual(
    makePreviewFingerprint(base),
    makePreviewFingerprint({ ...base, media: 'book' }),
  );
  assert.notEqual(
    makePreviewFingerprint(base),
    makePreviewFingerprint({ ...base, previewMode: 'snapshot' }),
  );
});

test('exports a sanitized matching cache and imports it round-trip', () => {
  const key = '1:douban:10001:bangumi:anime';
  const payload = createMatchCacheExport({
    [key]: {
      source: {
        site: 'douban',
        id: '10001',
        media: 'anime',
        title: '未来日记',
        originalTitle: '未来日記',
        year: '2011',
        comment: '不应导出的短评',
      },
      match: {
        candidate: {
          site: 'bangumi',
          id: '8322',
          media: 'anime',
          title: '未来日记',
          originalTitle: '未来日記',
          aliases: ['未来日记', '未来日記'],
          year: '2011',
          url: 'javascript:alert(1)',
          rawInfo: '不需要导出的搜索原文',
        },
        score: 1,
        gap: 0.3,
        autoAccept: true,
      },
      savedAt: 1000,
    },
  }, '2026-07-30T00:00:00.000Z');

  assert.equal(payload.schema, 'douban-bangumi-match-cache');
  assert.equal(payload.entries.length, 1);
  assert.equal(payload.entries[0].source.comment, undefined);
  assert.equal(payload.entries[0].match.candidate.rawInfo, undefined);
  assert.equal(payload.entries[0].match.candidate.url, 'https://bangumi.tv/subject/8322');

  const parsed = parseMatchCacheExport(payload);
  assert.equal(parsed.valid, 1);
  assert.equal(parsed.invalid, 0);
  assert.equal(parsed.cache[key].match.candidate.id, '8322');
  assert.deepEqual(parseMatchCacheKey(key), {
    version: 1,
    sourceSite: 'douban',
    sourceId: '10001',
    targetSite: 'bangumi',
    media: 'anime',
  });
});

test('merges matching caches without overwriting a newer local entry', () => {
  const sharedKey = '1:douban:10001:bangumi:anime';
  const newKey = '1:bangumi:8322:douban:anime';
  const entry = (sourceSite, sourceId, targetSite, targetId, savedAt) => ({
    source: { site: sourceSite, id: sourceId, media: 'anime', title: '测试条目' },
    targetSite,
    match: {
      candidate: {
        site: targetSite,
        id: targetId,
        media: 'anime',
        title: '目标条目',
      },
      score: 1,
      gap: 1,
      autoAccept: true,
    },
    savedAt,
  });
  const result = mergeMatchCaches(
    { [sharedKey]: entry('douban', '10001', 'bangumi', '8322', 2000) },
    {
      [sharedKey]: entry('douban', '10001', 'bangumi', '9999', 1000),
      [newKey]: entry('bangumi', '8322', 'douban', '10001', 3000),
    },
  );

  assert.deepEqual(result.stats, { added: 1, updated: 0, skipped: 1 });
  assert.equal(result.cache[sharedKey].match.candidate.id, '8322');
  assert.equal(result.cache[newKey].match.candidate.id, '10001');
});

test('rejects an unrelated cache file and reports malformed entries', () => {
  assert.throws(
    () => parseMatchCacheExport({ schema: 'other', version: 1, entries: [] }),
    /不是豆瓣/,
  );
  const parsed = parseMatchCacheExport({
    schema: 'douban-bangumi-match-cache',
    version: 1,
    entries: [
      {
        key: '1:douban:not-a-number:bangumi:anime',
        match: null,
        savedAt: 1000,
      },
      {
        key: '1:douban:10001:bangumi:anime',
        source: { title: '未来日记' },
        targetSite: 'bangumi',
        match: null,
        savedAt: 1000,
      },
    ],
  });

  assert.equal(parsed.valid, 1);
  assert.equal(parsed.invalid, 1);
});

test('creates versioned collection snapshots and reuses covering status scopes', () => {
  const fullScope = makeCollectionScope({
    site: 'douban',
    userId: 'example',
    media: 'anime',
    statuses: ['collect', 'wish'],
  });
  const wishScope = makeCollectionScope({
    site: 'douban',
    userId: 'example',
    media: 'anime',
    statuses: ['wish'],
  });
  const items = [
    {
      site: 'douban',
      id: '10001',
      media: 'anime',
      status: 'wish',
      title: '未来日记',
      aliases: ['未来日记', '未来日記'],
      year: '2011',
    },
    {
      site: 'douban',
      id: '10002',
      media: 'anime',
      status: 'collect',
      title: '笨拙之极的上野',
      aliases: ['笨拙之极的上野'],
      year: '2019',
    },
  ];
  const verification = {
    wish: {
      pageCount: 1,
      firstPageItemCount: 1,
      firstPageSignature: collectionPageSignature([items[0]], 1),
    },
    collect: {
      pageCount: 1,
      firstPageItemCount: 1,
      firstPageSignature: collectionPageSignature([items[1]], 1),
    },
  };
  const snapshot = createCollectionSnapshot(fullScope, items, verification, 1000);

  assert.equal(snapshot.itemCount, 2);
  assert.equal(snapshotCoversScope(snapshot, wishScope), true);
  assert.equal(snapshotCoversScope(snapshot, {
    ...wishScope,
    statuses: ['wish', 'do'],
  }), false);
  assert.equal(
    snapshotScopeKey(fullScope),
    snapshotScopeKey({ ...fullScope, statuses: ['wish', 'collect'] }),
  );
  assert.ok(normalizeCollectionSnapshot(snapshot, snapshotScopeKey(fullScope)));
  assert.equal(normalizeCollectionSnapshot({ ...snapshot, parserVersion: 999 }), null);
  assert.notEqual(
    collectionPageSignature([items[0]], 1),
    collectionPageSignature([{ ...items[0], rating: 5 }], 1),
  );
});

test('exports and imports collection snapshots without an external hash', () => {
  const scope = makeCollectionScope({
    site: 'bangumi',
    userId: 'example',
    host: 'bangumi.tv',
    media: 'anime',
    statuses: ['collect'],
  });
  const item = {
    site: 'bangumi',
    id: '8322',
    media: 'anime',
    status: 'collect',
    title: '未来日记',
    aliases: ['未来日记', '未来日記'],
    year: '2011',
    rating: 8,
    tags: '动画',
    comment: '测试短评',
  };
  const verification = {
    collect: {
      pageCount: 1,
      firstPageItemCount: 1,
      firstPageSignature: collectionPageSignature([item], 1),
    },
  };
  const snapshot = createCollectionSnapshot(scope, [item], verification, 1000);
  const key = snapshotScopeKey(scope);
  const payload = createCollectionSnapshotExport(
    { [key]: snapshot },
    '2026-07-30T00:00:00.000Z',
  );

  assert.equal(payload.schema, 'douban-bangumi-collection-snapshots');
  assert.equal(payload.snapshots.length, 1);
  assert.equal(payload.snapshots[0].contentHash, undefined);
  assert.equal(JSON.stringify(payload).includes('contentHash'), false);

  payload.snapshots[0].contentHash = 'ignored-on-import';
  const parsed = parseCollectionSnapshotExport(payload);
  assert.equal(parsed.valid, 1);
  assert.equal(parsed.invalid, 0);
  assert.match(parsed.store[key].contentHash, /^[0-9a-f]{8}$/);
  assert.equal(parsed.store[key].items[0].comment, '测试短评');
});

test('merges collection snapshots with newer files taking precedence', () => {
  const scope = makeCollectionScope({
    site: 'douban',
    userId: 'example',
    media: 'anime',
    statuses: ['wish'],
  });
  const makeSnapshot = (rating, savedAt) => {
    const item = {
      site: 'douban',
      id: '10001',
      media: 'anime',
      status: 'wish',
      title: '未来日记',
      aliases: ['未来日记'],
      rating,
    };
    return createCollectionSnapshot(scope, [item], {
      wish: {
        pageCount: 1,
        firstPageItemCount: 1,
        firstPageSignature: collectionPageSignature([item], 1),
      },
    }, savedAt);
  };
  const key = snapshotScopeKey(scope);
  const older = makeSnapshot(3, 1000);
  const newer = makeSnapshot(5, 2000);

  const updated = mergeCollectionSnapshotStores({ [key]: older }, { [key]: newer });
  assert.deepEqual(updated.stats, { added: 0, updated: 1, skipped: 0 });
  assert.equal(updated.store[key].items[0].rating, 5);

  const skipped = mergeCollectionSnapshotStores({ [key]: newer }, { [key]: older });
  assert.deepEqual(skipped.stats, { added: 0, updated: 0, skipped: 1 });
  assert.equal(skipped.store[key].items[0].rating, 5);
});

test('request logging strips queries that may contain titles or anti-forgery tokens', () => {
  assert.equal(
    requestUrlForLog('https://bangumi.tv/subject/1/interest/update?gh=secret'),
    'https://bangumi.tv/subject/1/interest/update',
  );
  assert.equal(
    requestUrlForLog('https://www.douban.com/search?q=private-title&cat=1002'),
    'https://www.douban.com/search',
  );
});

test('builds a Douban game payload from Bangumi metadata and preserves platforms', () => {
  const params = buildDoubanGameParams(
    { selected_platforms: ['1', '7'] },
    {
      source: {
        site: 'bangumi',
        status: 'collect',
        rating: 7,
        tags: '视觉小说 悬疑',
        comment: '值得重玩',
      },
      existing: null,
    },
    false,
    'csrf-token',
  );

  assert.equal(params.get('ck'), 'csrf-token');
  assert.equal(params.get('interest'), 'collect');
  assert.equal(params.get('rating'), '4');
  assert.equal(params.get('tags'), '视觉小说 悬疑');
  assert.equal(params.get('comment'), '值得重玩');
  assert.equal(params.get('platforms'), '1,7');
  assert.equal(params.get('share-shuo'), '0');
});

test('preserves existing Douban game metadata when overwrite is disabled', () => {
  const params = buildDoubanGameParams(
    {
      rating: 5,
      selected_tags: '旧标签',
      comment: '旧短评',
      selected_platforms: ['3'],
    },
    {
      source: {
        site: 'bangumi',
        status: 'do',
        rating: 6,
        tags: '新标签',
        comment: '新短评',
      },
      existing: { id: '1' },
    },
    false,
    'csrf-token',
  );

  assert.equal(params.get('interest'), 'do');
  assert.equal(params.get('rating'), '5');
  assert.equal(params.get('tags'), '旧标签');
  assert.equal(params.get('comment'), '旧短评');
  assert.equal(params.get('platforms'), '3');
});
