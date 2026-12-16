import assert from 'node:assert/strict';
import { resolveSourceInput } from '../packages/feed/src/index.ts';
import { userAgentFor } from '../packages/core/src/index.ts';
import { splitPublisher } from '../packages/feed/src/adapters/search.ts';
const cases: [string, string, string][] = [
  ['https://www.theverge.com/rss/index.xml', 'rss', 'theverge.com'],
  ['theverge.com/rss/index.xml',             'rss', 'theverge.com'],
  ['https://t.me/durov',                     'telegram', 'durov'],
  ['https://t.me/s/durov',                   'telegram', 'durov'],
  ['@durov',                                 'telegram', 'durov'],
  ['durov',                                  'telegram', 'durov'],
  ['/bilibili/popular/all',                  'rsshub', '/bilibili/popular/all'],
  ['bilibili/popular/all',                   'rsshub', '/bilibili/popular/all'],
  ['随便写点什么中文',                          'null', ''],
  ['https://rsshub.app/zhihu/daily',         'rss', 'rsshub.app'],
  ['https://www.reddit.com/r/worldnews',     'reddit', 'worldnews'],
  ['https://github.com/nodejs/node',         'github', 'nodejs/node']
];
let bad = 0;
for (const [input, kind, url] of cases) {
  const r = resolveSourceInput(input);
  const ok = kind === 'null' ? r === null
    : r?.kind === kind && (url === '' || r?.url === url || r?.domain === url);
  if (!ok) bad++;
  console.log(`  ${ok?'✅':'❌'} ${input.padEnd(40)} → ${r?.kind ?? 'null'} ${String(r?.url ?? '').slice(0,30)}`);
}
console.log('\n--- 显式指定类型 ---');
for (const [input, hint] of [['bilibili/popular/all','rsshub'],['worldnews','reddit'],['front_page','hackernews']] as const) {
  const r = resolveSourceInput(input, hint as never);
  if (r?.kind !== hint) bad++;
  console.log(`  ${r?.kind === hint ? '✅' : '❌'} ${input.padEnd(24)} 指定 ${hint} → ${r?.kind} "${r?.url}"  名字「${r?.suggestedName}」`);
}

// Google News: credited to the outlet; Google's own address and a summary that only repeats the headline are dropped.
const story = { url: 'https://news.google.com/x', publishedAt: '2026-12-16T00:00:00Z', sourceId: 's', sourceName: 'Google News', domain: 'news.google.com', author: 'news-webmaster@google.com' };
const repeated = splitPublisher({ ...story, title: 'Oil prices rise - Reuters', snippet: 'Oil prices rise  Reuters' });
assert.deepEqual([repeated.title, repeated.sourceName, repeated.snippet, repeated.author], ['Oil prices rise', 'Reuters', undefined, undefined]);
assert.equal(splitPublisher({ ...story, title: 'Oil prices rise - Reuters', snippet: 'Brent gained 2%.' }).snippet, 'Brent gained 2%.');

// The Guardian refuses a program posing as a browser; it gets our own name. A lookalike host does not.
assert.match(userAgentFor('https://www.theguardian.com/world/rss'), /^personal-newsroom\//);
assert.match(userAgentFor('https://nottheguardian.com/'), /^Mozilla/);

process.exitCode = bad ? 1 : 0;
console.log(bad ? `\n${bad} 个不符预期` : '\n自动识别全部正确');
