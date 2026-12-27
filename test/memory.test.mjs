// Unit tests for src/memory.js (rolling chat memory).
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, 'tmp'), { recursive: true });
copyFileSync(join(here, '..', 'src', 'memory.js'), join(here, 'tmp', 'memory.mjs'));

const mem = await import(`./tmp/memory.mjs?v=${Date.now()}`);
const {
    MEMORY_DEFAULTS, clampMemorySettings, needsSummary, summaryLine, buildSummaryRequest, parseSummaryReply, buildMemoryInjection,
} = mem;

let failures = 0;
function check(name, condition, detail = '') {
    if (condition) {
        console.log(`  ok   ${name}`);
    } else {
        failures += 1;
        console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    }
}

console.log('\nclampMemorySettings');

{
    const defaults = clampMemorySettings({});
    check('empty input gives defaults', JSON.stringify(defaults) === JSON.stringify(MEMORY_DEFAULTS), JSON.stringify(defaults));
    const bad = clampMemorySettings({ memoryEvery: 1, memoryKeepRecent: 99, memoryMaxTokens: 'x', memoryInject: 0 });
    check('every clamped low', bad.memoryEvery === 2);
    check('keepRecent clamped high', bad.memoryKeepRecent === 40);
    check('non-numeric tokens fall back', bad.memoryMaxTokens === MEMORY_DEFAULTS.memoryMaxTokens);
    check('inject coerced', bad.memoryInject === false);
    check('strings accepted', clampMemorySettings({ memoryEvery: '12' }).memoryEvery === 12);
}

console.log('\nneedsSummary');

{
    check('too few messages → null', needsSummary({ total: 10, upto: 0, keepRecent: 6, every: 8 }) === null);
    check('enough pending → range', JSON.stringify(needsSummary({ total: 14, upto: 0, keepRecent: 6, every: 8 })) === '{"from":0,"to":8}');
    check('keeps recent verbatim', needsSummary({ total: 20, upto: 0, keepRecent: 6, every: 8 }).to === 14);
    check('incremental pass starts at upto', JSON.stringify(needsSummary({ total: 30, upto: 14, keepRecent: 6, every: 8 })) === '{"from":14,"to":24}');
    check('nothing pending → null', needsSummary({ total: 30, upto: 24, keepRecent: 6, every: 8 }) === null);
    check('never summarizes recent window', needsSummary({ total: 6, upto: 0, keepRecent: 6, every: 2 }) === null);
    check('negative upto treated as zero', needsSummary({ total: 14, upto: -5, keepRecent: 6, every: 8 }).from === 0);
}

console.log('\nsummaryLine');

{
    check('name + text', summaryLine({ name: 'Machi', mes: ' Hello  there ' }, {}) === 'Machi: Hello there');
    check('user fallback name', summaryLine({ is_user: true, mes: 'hi' }, { userName: 'Jack' }) === 'Jack: hi');
    check('char fallback name', summaryLine({ is_user: false, mes: 'hi' }, { charName: 'Machi' }) === 'Machi: hi');
    check('long text cut', summaryLine({ name: 'A', mes: 'x'.repeat(50) }, { maxChars: 10 }).split(': ')[1].length <= 10);
}

console.log('\nbuildSummaryRequest');

{
    const { system, prompt } = buildSummaryRequest({ prevSummary: 'Old summary.', prevFacts: ['Fact one'], lines: ['Machi: hi', 'Jack: hello'], maxTokens: 200, charName: 'Machi', userName: 'Jack' });
    check('system asks for labels', system.includes('SUMMARY:') && system.includes('FACTS:'));
    check('system mentions both names', system.includes('Machi') && system.includes('Jack'));
    check('system forbids invention', system.toLowerCase().includes('never invent'));
    check('word target derives from tokens', system.includes('150 words'), system.match(/at most \d+ words/)?.[0]);
    check('prompt carries previous summary', prompt.includes('Old summary.'));
    check('prompt carries previous facts', prompt.includes('- Fact one'));
    check('prompt carries new lines', prompt.includes('Machi: hi\nJack: hello'));
    const first = buildSummaryRequest({ lines: ['A: x'] });
    check('first pass placeholder', first.prompt.includes('(none yet — this is the first pass)'));
}

console.log('\nparseSummaryReply');

{
    const raw = 'SUMMARY:\nMachi admitted she is jealous. Jack calmed her down and they agreed to talk tomorrow.\nFACTS:\n- Machi is jealous of the photos\n- They agreed to talk tomorrow\n- Jack knows about the show\n';
    const parsed = parseSummaryReply(raw);
    check('summary extracted', parsed.summary === 'Machi admitted she is jealous. Jack calmed her down and they agreed to talk tomorrow.', parsed.summary);
    check('facts extracted', parsed.facts.length === 3 && parsed.facts[0] === 'Machi is jealous of the photos', JSON.stringify(parsed.facts));
    const bullets = parseSummaryReply('SUMMARY:\nShort.\nFACTS:\n* one\n2. two\n• three');
    check('varied bullets accepted', bullets.facts.join('|') === 'one|two|three', JSON.stringify(bullets.facts));
    const none = parseSummaryReply('SUMMARY:\nJust text.\nFACTS:\nnone');
    check('"none" facts ignored', none.facts.length === 0);
    const bare = parseSummaryReply('Plain summary without labels.');
    check('bare text becomes summary', bare.summary === 'Plain summary without labels.' && bare.facts.length === 0);
    check('empty input', parseSummaryReply('   ').summary === '');
    const many = parseSummaryReply('SUMMARY: x\nFACTS:\n' + Array.from({ length: 20 }, (_, i) => `- f${i}`).join('\n'));
    check('facts capped at max', many.facts.length === 12, String(many.facts.length));
    const noSummary = parseSummaryReply('FACTS:\n- only fact');
    check('facts without summary still parse', noSummary.facts.length === 1 && noSummary.summary === '');
}

console.log('\nbuildMemoryInjection');

{
    check('empty → empty', buildMemoryInjection({ summary: '', facts: [] }) === '');
    const block = buildMemoryInjection({ summary: 'They met at the show.', facts: ['Machi is jealous', 'Tomorrow they talk'] });
    check('header present', block.startsWith('[Story memory — earlier chat, summarized]'));
    check('summary present', block.includes('They met at the show.'));
    check('facts joined', block.includes('Remember: Machi is jealous; Tomorrow they talk.'));
    const long = buildMemoryInjection({ summary: 'x'.repeat(4000), facts: [], maxChars: 200 });
    check('maxChars respected', long.length === 200 && long.endsWith('…'), String(long.length));
    const factsOnly = buildMemoryInjection({ summary: '', facts: ['one'] });
    check('facts-only block works', factsOnly.startsWith('[Story memory') && factsOnly.includes('Remember: one.'));
}

if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log('\nall checks passed');
