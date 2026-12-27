// Unit tests for src/room.js. Copies the module to .mjs so plain Node can import it.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, 'tmp'), { recursive: true });
copyFileSync(join(here, '..', 'src', 'room.js'), join(here, 'tmp', 'room.mjs'));

const room = await import(`./tmp/room.mjs?v=${Date.now()}`);
const {
    ROOM_DEFAULTS, ROOM_HISTORY_CAP, clampRoomSettings, fillMacros, buildRoomSystem, tailFromChat, clampText,
    buildRoomMessages, buildRoomTranscript, parseRoomReply, hasInnerOrCharLine, estimateTokens,
} = room;

let failures = 0;
function check(name, condition, detail = '') {
    if (condition) {
        console.log(`  ok   ${name}`);
    } else {
        failures += 1;
        console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    }
}

console.log('\nclampRoomSettings');

{
    const defaults = clampRoomSettings({});
    check('empty input gives defaults', JSON.stringify(defaults) === JSON.stringify(ROOM_DEFAULTS), JSON.stringify(defaults));
    const bad = clampRoomSettings({ roomTail: 99, roomHistory: -3, roomMaxTokens: 'abc', roomBudget: 999999, roomProfile: 42 });
    check('tail clamped high', bad.roomTail === 8);
    check('history clamped low', bad.roomHistory === 0);
    check('non-numeric max tokens falls back', bad.roomMaxTokens === ROOM_DEFAULTS.roomMaxTokens);
    check('budget clamped high', bad.roomBudget === 6000);
    check('non-string profile falls back', bad.roomProfile === '');
    check('numeric strings are accepted', clampRoomSettings({ roomTail: '4' }).roomTail === 4);
}

console.log('\nfillMacros');

{
    check('char + user replaced', fillMacros('{{char}} tells {{user}}.', { charName: 'Machi', userName: 'Jack' }) === 'Machi tells Jack.');
    check('case and spacing tolerated', fillMacros('{{ CHAR }} / {{user}}', { charName: 'Machi', userName: 'Jack' }) === 'Machi / Jack');
    check('unknown macros stay', fillMacros('{{random}} {{time}}') === '{{random}} {{time}}');
    check('empty text stays empty', fillMacros(null) === '');
}

console.log('\nbuildRoomSystem');

{
    const system = buildRoomSystem({ charName: 'Machi', userName: 'Jack', kind: '{{char}} is blunt and teasing.', goal: '{{user}} should be kissed.' });
    check('header present', system.startsWith('[Inner Selves — Inner Room]'));
    check('character name woven in', system.includes('inside Machi\'s head'));
    check('kind macros filled', system.includes('Inner Machi — Machi is blunt and teasing.'));
    check('goal line present and filled', system.includes('What the inner self wants: Jack should be kissed.'));
    check('no raw macros left', !/\{\{\s*(char|user)\s*\}\}/i.test(system));
    check('teaches the inner marker', system.includes('[IS Machi]'));
    check('teaches the physical-character marker', system.includes('[Machi]'));
    check('explains intangible but can touch', system.includes('phantom sensation'));
    check('keeps default system lean', estimateTokens(system) < 330, `~${estimateTokens(system)} tokens`);
}

{
    const system = buildRoomSystem({ charName: '', userName: '', kind: '', goal: '' });
    check('empty names fall back safely', system.includes('the character') && system.includes('you'));
    check('empty kind gets a default line', system.includes('same core personality'));
    check('empty goal drops the goal line', !system.includes('What the inner self wants'));
}

console.log('\ntailFromChat');

{
    const chat = [
        { name: 'Machi', is_user: false, mes: '*She waves.*' },
        { name: 'Jack', is_user: true, mes: 'Hello there' },
        { name: 'System', is_system: true, mes: 'hidden' },
        { name: 'Machi', is_user: false, mes: '' },
        { name: 'Machi', is_user: false, mes: '   ' },
        { name: 'Machi', is_user: false, mes: 'Latest line' },
        { name: 'Jack', is_user: true, mes: 'Latest user line' },
    ];
    const tail = tailFromChat(chat, { charName: 'Machi', userName: 'Jack' }, 2);
    check('takes the last N usable messages', tail.length === 2 && tail[0].text === 'Latest line' && tail[1].text === 'Latest user line', JSON.stringify(tail));
    check('names come from the message', tail[0].name === 'Machi' && tail[1].name === 'Jack');
    check('zero count returns nothing', tailFromChat(chat, {}, 0).length === 0);
    check('missing chat returns nothing', tailFromChat(null, {}, 2).length === 0);
    check('system and blank messages skipped', !tail.some(item => item.text === 'hidden' || !item.text));
    const long = tailFromChat([{ name: 'Machi', is_user: false, mes: 'x'.repeat(500) }], { charName: 'Machi' }, 1);
    check('long tail message is truncated', long[0].text.length <= 320 && long[0].text.endsWith('…'), String(long[0].text.length));
    const unnamed = tailFromChat([{ is_user: true, mes: 'hi' }], { charName: 'Machi', userName: 'Jack' }, 1);
    check('missing name falls back to user name', unnamed[0].name === 'Jack');
}

console.log('\nclampText');

{
    check('collapses whitespace', clampText('a\n\nb   c', 20) === 'a b c');
    check('keeps short text', clampText('short', 10) === 'short');
    check('cuts with ellipsis', clampText('abcdefghij', 5) === 'abcd…');
    check('handles null', clampText(null, 5) === '');
}

console.log('\nbuildRoomMessages');

{
    const turns = [
        { role: 'user', text: 'You there?' },
        { role: 'assistant', text: '[IS Machi] Always.\n[Machi] Hush.' },
        { role: 'user', text: 'Pinch me.' },
    ];
    const out = buildRoomMessages({
        system: 'SYS',
        tail: [{ name: 'Machi', text: 'Who is it?' }, { name: 'Jack', text: 'Me.' }],
        turns,
        userText: 'Do it.',
        historyLimit: 8,
        budgetTokens: 1400,
    });
    check('messages start with system', out.messages[0].role === 'system');
    check('tail rides inside the system message', out.messages[0].content.includes('Recent main-chat context') && out.messages[0].content.includes('Machi: Who is it?'));
    check('history follows the system message', out.messages[1].role === 'user' && out.messages[2].role === 'assistant' && out.messages[3].role === 'user');
    check('new user line is last', out.messages[out.messages.length - 1].content === 'Do it.' && out.messages[out.messages.length - 1].role === 'user');
    check('token count returned', out.tokens === estimateTokens(out.messages.map(m => m.content).join('\n')) && out.tokens > 0);

    const noTail = buildRoomMessages({ system: 'SYS', tail: [], turns: [], userText: 'Hi' });
    check('empty tail leaves no tail section', !noTail.messages[0].content.includes('Recent main-chat'));
    check('empty turns leaves system + user only', noTail.messages.length === 2);

    const noHistory = buildRoomMessages({ system: 'SYS', turns, userText: 'Hi', historyLimit: 0 });
    check('history limit zero drops all turns', noHistory.messages.length === 2);

    const limited = buildRoomMessages({ system: 'SYS', turns, userText: 'Hi', historyLimit: 2 });
    check('history limit keeps the newest turns', limited.messages.length === 4 && limited.messages[1].content === '[IS Machi] Always.\n[Machi] Hush.');

    const huge = Array.from({ length: 20 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', text: 'word '.repeat(120) }));
    const trimmed = buildRoomMessages({ system: 'SYS', turns: huge, userText: 'Newest', historyLimit: 20, budgetTokens: 500 });
    check('budget trims the oldest history', trimmed.messages.length < 21 && trimmed.tokens < 900, `msgs=${trimmed.messages.length} tokens=${trimmed.tokens}`);
    check('newest user line survives trimming', trimmed.messages[trimmed.messages.length - 1].content === 'Newest');
}

console.log('\nbuildRoomTranscript');

{
    const out = buildRoomTranscript({
        tail: [{ name: 'Machi', text: 'Who is it?' }],
        turns: [{ role: 'user', text: 'You there?' }, { role: 'assistant', text: '[IS Machi] Always.' }],
        userText: 'Do it.',
        userName: 'Jack',
    });
    check('main chat block present', out.transcript.includes('[Recent main chat]\nMachi: Who is it?'));
    check('room block present', out.transcript.includes('[Inner Room so far]\nJack: You there?\n[IS Machi] Always.'));
    check('new user line last', out.transcript.endsWith('Jack: Do it.'));
    check('tokens returned', out.tokens === estimateTokens(out.transcript));
}

console.log('\nparseRoomReply');

{
    const raw = [
        'Machi watches from the counter, arms crossed.',
        '[IS Machi] "Come on. Tell him."',
        'Machi scoffs. "Fine, I will."',
        '[Machi] "Back off, I\'m getting there."',
        '',
        'The room goes still.',
    ].join('\n');
    const entries = parseRoomReply(raw, { charNames: ['Machi'] });
    check('five entries parsed', entries.length === 5, JSON.stringify(entries));
    check('narration first', entries[0].kind === 'narration' && entries[0].text.startsWith('Machi watches'));
    check('inner line parsed', entries[1].kind === 'inner' && entries[1].name === 'Machi' && entries[1].text === '"Come on. Tell him."');
    check('text between markers stays narration', entries[2].kind === 'narration' && entries[2].text === 'Machi scoffs. "Fine, I will."');
    check('char line parsed', entries[3].kind === 'char' && entries[3].name === 'Machi' && entries[3].text === '"Back off, I\'m getting there."');
    check('trailing narration grouped', entries[4].kind === 'narration' && entries[4].text === 'The room goes still.');
}

{
    const entries = parseRoomReply('[IS Inner Machi] whispers.\n[Ghost] unknown bracket\n[IS: Machi] colon variant', { charNames: ['Machi'] });
    check('redundant Inner prefix stripped', entries[0].kind === 'inner' && entries[0].name === 'Machi', JSON.stringify(entries[0]));
    check('colon variant accepted', entries.some(entry => entry.kind === 'inner' && entry.text === 'colon variant'));
    check('unknown bracket is narration', entries.some(entry => entry.kind === 'narration' && entry.text.includes('[Ghost] unknown bracket')));
}

{
    const entries = parseRoomReply('**Machi looks away.**\n**Machi says nothing.**', { charNames: ['Machi'] });
    check('consecutive narration lines group into one', entries.length === 1 && entries[0].text.includes('\n'), JSON.stringify(entries));
    const bolded = parseRoomReply('**[IS Machi]** "Bold marker works."', { charNames: ['Machi'] });
    check('bolded marker works', bolded.length === 1 && bolded[0].kind === 'inner' && bolded[0].text === '"Bold marker works."', JSON.stringify(bolded));
    check('empty reply yields no entries', parseRoomReply('', {}).length === 0);
    check('whitespace reply yields no entries', parseRoomReply('  \n\n ', {}).length === 0);
    check('hasInnerOrCharLine true on inner', hasInnerOrCharLine(parseRoomReply('[IS Machi] hi', { charNames: ['Machi'] })));
    check('hasInnerOrCharLine false on narration only', !hasInnerOrCharLine(parseRoomReply('Just narration.', {})));
    check('history cap constant sane', ROOM_HISTORY_CAP === 40);
}

{
    const entries = parseRoomReply('[IS Machi] "First part.\nSecond part of the same line."\nThen narration.', { charNames: ['Machi'] });
    check('unbalanced quote swallows continuation lines', entries.length === 2 && entries[0].kind === 'inner' && entries[0].text === '"First part.\nSecond part of the same line."', JSON.stringify(entries));
    check('narration resumes after the quote closes', entries[1].kind === 'narration' && entries[1].text === 'Then narration.');
    const noSplit = parseRoomReply('[IS Machi] Plain line.\n[Machi] Plain answer.', { charNames: ['Machi'] });
    check('balanced lines stay separate', noSplit.length === 2 && noSplit[0].kind === 'inner' && noSplit[1].kind === 'char', JSON.stringify(noSplit));
    const charContinuation = parseRoomReply('[Machi] "Start.\nEnd."', { charNames: ['Machi'] });
    check('char lines swallow continuations too', charContinuation.length === 1 && charContinuation[0].kind === 'char' && charContinuation[0].text === '"Start.\nEnd."', JSON.stringify(charContinuation));
}

if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log('\nall checks passed');
