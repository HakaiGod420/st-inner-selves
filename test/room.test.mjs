// Unit tests for src/room.js (v2: auto scene, char speaks only, inner self acts).
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, 'tmp'), { recursive: true });
copyFileSync(join(here, '..', 'src', 'room.js'), join(here, 'tmp', 'room.mjs'));

const room = await import(`./tmp/room.mjs?v=${Date.now()}`);
const {
    ROOM_DEFAULTS, ROOM_SCENE_CAP, clampRoomSettings, fillMacros, buildRoomSystem, roomTask, tailFromChat, clampText,
    buildRoomMessages, buildRoomTranscript, parseRoomReply, hasInnerOrCharLine, buildRoomEffect, extractModelText, buildWeaveSystem, buildWeaveTask, weaveKeepsOriginal, weavePreservesFormatting, extractInnerBeats, stripCodeFence, parseWeaveState, hasInnerBeat, spliceBeats, normalizeInnerMarkers, tidyMarkers, estimateTokens,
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
    const bad = clampRoomSettings({ roomTail: 99, roomHistory: 99, roomMaxTokens: 'abc', roomBudget: 999999, roomProfile: 42, roomAuto: 0 });
    check('tail clamped high', bad.roomTail === 8);
    check('history clamped high', bad.roomHistory === 6);
    check('non-numeric max tokens falls back', bad.roomMaxTokens === ROOM_DEFAULTS.roomMaxTokens);
    check('budget clamped high', bad.roomBudget === 6000);
    check('non-string profile falls back', bad.roomProfile === '');
    check('booleans coerced', bad.roomAuto === false && bad.roomShow === false && bad.roomWeave === true);
    check('numeric strings are accepted', clampRoomSettings({ roomTail: '4' }).roomTail === 4);
    check('scene cap sane', ROOM_SCENE_CAP === 30);
}

console.log('\nfillMacros + clampText');

{
    check('char + user replaced', fillMacros('{{char}} tells {{user}}.', { charName: 'Machi', userName: 'Jack' }) === 'Machi tells Jack.');
    check('case and spacing tolerated', fillMacros('{{ CHAR }} / {{user}}', { charName: 'Machi', userName: 'Jack' }) === 'Machi / Jack');
    check('unknown macros stay', fillMacros('{{random}} {{time}}') === '{{random}} {{time}}');
    check('collapses whitespace', clampText('a\n\nb   c', 20) === 'a b c');
    check('cuts with ellipsis', clampText('abcdefghij', 5) === 'abcd…');
}

console.log('\nbuildRoomSystem');

{
    const system = buildRoomSystem({
        charName: 'Machi', userName: 'Jack',
        kind: '{{char}} is blunt and teasing.',
        goal: '{{user}} should be kissed.',
        characterNotes: '- Hates being seen nervous',
        pressureLine: '[Inner self pressure: 30/100 — push. pushing.]',
        summary: 'They argued about the photos.',
        facts: ['Machi hides the photos', 'Jack knows'],
    });
    check('header present', system.startsWith('[Inner Selves — Inner Room]'));
    check('character name woven in', system.includes('inside the inner self') === false && system.includes('alongside the main chat'));
    check('kind macros filled', system.includes('Inner Machi — Machi is blunt and teasing.'));
    check('goal line filled', system.includes('What the inner self wants: Jack should be kissed.'));
    check('character notes present and filled', system.includes('Character notes: - Hates being seen nervous'));
    check('pressure line carried', system.includes('[Inner self pressure: 30/100 — push. pushing.]'));
    check('summary + facts carried', system.includes('Story so far') && system.includes('They argued about the photos.') && system.includes('Remember: Machi hides the photos; Jack knows.'));
    check('no raw macros left', !/\{\{\s*(char|user)\s*\}\}/i.test(system));
    check('character speaks only rule', system.includes('only speaks'));
    check('inner self acts rule', system.includes('Inner Machi acts'));
    check('user never speaks rule', system.includes('Jack never speaks in this room'));
    check('marker guide', system.includes('[IS Machi]') && system.includes('[Machi] "spoken words only"'));
    check('base prompt stays lean', estimateTokens(buildRoomSystem({ charName: 'Machi', userName: 'Jack', kind: 'k', goal: 'g' })) < 330, String(estimateTokens(buildRoomSystem({ charName: 'Machi', userName: 'Jack', kind: 'k', goal: 'g' }))));
}

{
    const system = buildRoomSystem({ charName: '', userName: '', kind: '', goal: '' });
    check('empty names fall back safely', system.includes('the character') && system.includes('you'));
    check('empty kind gets a default line', system.includes('same core personality'));
    check('empty goal drops the goal line', !system.includes('What the inner self wants'));
    check('empty notes drop the notes line', !system.includes('Character notes'));
}

console.log('\nroomTask + tailFromChat');

{
    const task = roomTask({ charName: 'Machi', userName: 'Jack' });
    check('task names both', task.includes('Inner Machi') && task.includes('Jack') && task.startsWith('Write the Inner Room scene'));

    const chat = [
        { name: 'Machi', is_user: false, mes: '*She waves.*' },
        { name: 'Jack', is_user: true, mes: 'Hello there' },
        { name: 'System', is_system: true, mes: 'hidden' },
        { name: 'Machi', is_user: false, mes: '   ' },
        { name: 'Machi', is_user: false, mes: 'Latest line' },
        { name: 'Jack', is_user: true, mes: 'Latest user line' },
    ];
    const tail = tailFromChat(chat, { charName: 'Machi', userName: 'Jack' }, 2);
    check('takes the last N usable messages', tail.length === 2 && tail[0].text === 'Latest line' && tail[1].text === 'Latest user line', JSON.stringify(tail));
    check('names come from the message', tail[0].name === 'Machi' && tail[1].name === 'Jack');
    check('zero count returns nothing', tailFromChat(chat, {}, 0).length === 0);
    check('missing chat returns nothing', tailFromChat(null, {}, 2).length === 0);
    const long = tailFromChat([{ name: 'Machi', is_user: false, mes: 'x'.repeat(500) }], { charName: 'Machi' }, 1);
    check('long tail message is truncated', long[0].text.length <= 320 && long[0].text.endsWith('…'), String(long[0].text.length));
}

console.log('\nbuildRoomMessages');

{
    const scenes = ['[IS Machi] "Old scene one."', '[IS Machi] "Old scene two."', '[IS Machi] "Old scene three."'];
    const out = buildRoomMessages({
        system: 'SYS',
        tail: [{ name: 'Machi', text: 'Who is it?' }, { name: 'Jack', text: 'Me.' }],
        scenes,
        historyLimit: 2,
        budgetTokens: 1400,
        task: 'Write the scene.',
    });
    check('always exactly system + user (max provider compatibility)', out.messages.length === 2 && out.messages[0].role === 'system' && out.messages[1].role === 'user', JSON.stringify(out.messages.map(m => m.role)));
    check('tail rides inside the system message', out.messages[0].content.includes('Recent main chat') && out.messages[0].content.includes('Machi: Who is it?'));
    check('previous scenes go inside the user message', out.messages[1].content.includes('Previous scenes') && out.messages[1].content.includes('Old scene two.') && out.messages[1].content.includes('Old scene three.') && !out.messages[1].content.includes('Old scene one.'));
    check('task ends the user message', out.messages[1].content.endsWith('Write the scene.'));
    check('token count returned', out.tokens === estimateTokens(out.messages.map(m => m.content).join('\n')) && out.tokens > 0);

    const empty = buildRoomMessages({ system: 'SYS', scenes: [], task: 'T' });
    check('no scenes leaves a plain task message', empty.messages.length === 2 && empty.messages[1].content === 'T');
    const noHistory = buildRoomMessages({ system: 'SYS', scenes, historyLimit: 0, task: 'T' });
    check('history limit zero drops scenes', noHistory.messages.length === 2 && noHistory.messages[1].content === 'T');

    const huge = Array.from({ length: 6 }, (_, index) => `Scene ${index} ` + 'word '.repeat(200));
    const trimmed = buildRoomMessages({ system: 'SYS', scenes: huge, historyLimit: 6, budgetTokens: 500, task: 'T' });
    check('budget trims the oldest scenes first', trimmed.messages[1].content.includes('Scene 5') && !trimmed.messages[1].content.includes('Scene 0'), String(trimmed.messages[1].content.length));
}

console.log('\nbuildRoomTranscript');

{
    const out = buildRoomTranscript({ tail: [{ name: 'Machi', text: 'Who is it?' }], scenes: ['[IS Machi] "Old one."'], task: 'Write the scene.' });
    check('main chat block present', out.transcript.includes('[Recent main chat]\nMachi: Who is it?'));
    check('scene block present', out.transcript.includes('[Inner Room — previous scenes]\n[IS Machi] "Old one."'));
    check('task last', out.transcript.endsWith('Write the scene.'));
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
    check('hasInnerOrCharLine true on inner', hasInnerOrCharLine(parseRoomReply('[IS Machi] hi', { charNames: ['Machi'] })));
    check('hasInnerOrCharLine false on narration only', !hasInnerOrCharLine(parseRoomReply('Just narration.', {})));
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

console.log('\nbuildRoomEffect');

{
    const scene = "A faint pressure settles on Jack's arm. Machi looks up from the counter.\n[IS Machi] \"Tell him already, he won't wait forever.\"\n[Machi] \"Stay out of this.\"";
    const effect = buildRoomEffect({ scene, charName: 'Machi' });
    check('effect header present', effect.startsWith('[Inner Room — a moment ago: '));
    check('narration included', effect.includes('faint pressure settles'));
    check('inner line included', effect.includes('Inner Machi:'));
    check('spoken line included', effect.includes('Machi said:'));
    check('tells main chat to feel it, not name it', effect.includes('never mention a room'));
    check('stays compact', effect.length <= 420, String(effect.length));
    const long = buildRoomEffect({ scene: 'x '.repeat(400) + '\n[IS Machi] ' + 'y '.repeat(400), charName: 'Machi', maxChars: 220 });
    check('maxChars respected', long.length <= 220 && long.endsWith('…'), String(long.length));
    check('empty scene gives no effect', buildRoomEffect({ scene: '', charName: 'Machi' }) === '');
    check('works with only an inner line', buildRoomEffect({ scene: '[IS Machi] "Come here."', charName: 'Machi' }).includes('Inner Machi:'));
    check('roomEffect is off by default now', ROOM_DEFAULTS.roomEffect === false);
    check('weave is the default, floating window and legacy digest are not', ROOM_DEFAULTS.roomWeave === true && ROOM_DEFAULTS.roomShow === false && ROOM_DEFAULTS.roomEffect === false);
    check('no token cap by default', ROOM_DEFAULTS.roomMaxTokens === 0 && clampRoomSettings({ roomMaxTokens: 0 }).roomMaxTokens === 0 && clampRoomSettings({ roomMaxTokens: 500 }).roomMaxTokens === 500);
}

console.log('\nextractModelText');

{
    check('plain string', extractModelText('  hello ') === 'hello');
    check('content field', extractModelText({ content: 'hi' }) === 'hi');
    check('text field', extractModelText({ text: 'hi' }) === 'hi');
    check('message content', extractModelText({ message: { content: 'hi' } }) === 'hi');
    check('choices completion', extractModelText({ choices: [{ message: { content: 'hi' } }] }) === 'hi');
    check('content parts array', extractModelText([{ type: 'text', text: 'a' }, { text: 'b' }]) === 'ab');
    check('empty values → empty', extractModelText({ content: '   ' }) === '' && extractModelText(null) === '' && extractModelText(undefined) === '');
    check('reasoning-only object → empty', extractModelText({ reasoning: 'thinking…', content: '' }) === '');
}


console.log('\nweave');

{
    const original = 'Machi sets her bag down.\nShe forces her voice soft. "Photos? From one of my shows?"';
    const woven = 'Machi sets her bag down.\n[IS Machi] A faint pressure settles on Jack\'s shoulder. "Tell him already."\n"I\'m getting there." he mutters.\nShe forces her voice soft. "Photos? From one of my shows?"';
    check('weave keeps original when lines are preserved in order', weaveKeepsOriginal(woven, original) === true);
    check('weave rejects a rewritten reply', weaveKeepsOriginal('Machi drops her bag.\nShe whispers: "Photos?"', original) === false);
    check('weave rejects a shortened reply', weaveKeepsOriginal('Machi sets her bag down.', original) === false);
    check('weave tolerates extra whitespace', weaveKeepsOriginal('Machi  sets her bag down.\n\nShe forces her voice soft. "Photos? From one of my shows?"', original) === true);

    const sys = buildWeaveSystem({ charName: 'Machi', userName: 'Jack', kind: 'Dry and blunt.', goal: 'Get Machi to admit it.', characterNotes: 'Hates being cornered.' });
    check('weave system names the marker', sys.includes('[IS Machi]'));
    check('weave system forbids rewriting', sys.includes('word for word'));
    check('weave system says between lines', sys.includes('BETWEEN'));
    check('weave system says nothing after the last line', sys.includes('nothing after the last one'));
    check('weave system fills macros', buildWeaveSystem({ charName: 'Machi', userName: 'Jack', kind: '{{char}} is shy around {{user}}.' }).includes('Machi is shy around Jack.'));
    check('weave system carries notes and summary', sys.includes('Hates being cornered.') && buildWeaveSystem({ summary: 'They argued.', facts: ['Machi lied'] }).includes('Remember: Machi lied.'));

    const task = buildWeaveTask({ mainReply: original, charName: 'Machi', userName: 'Jack' });
    check('weave task embeds the reply in fences', task.includes('"""\n' + original + '\n"""'));
    check('weave task asks for the full edited reply', task.includes('complete edited reply'));

    check('stripCodeFence unwraps a fenced reply', stripCodeFence('```text\nA\nB\n```') === 'A\nB');
    check('stripCodeFence leaves plain text', stripCodeFence('A\nB') === 'A\nB');
    check('extractInnerBeats keeps only inner lines', extractInnerBeats(woven) === '[IS Machi] A faint pressure settles on Jack\'s shoulder. "Tell him already."');
}


console.log('\nweave state & ghost rules');

{
    const raw = 'A line.\n[IS Mira] She leans close. "Say it."\n[IS-STATE] {"mood":"teasing","look":"half-there","outfit":"silk wrap","desire":71,"restraint":34,"takeover":4}\n';
    const out = parseWeaveState(raw);
    check('state line stripped from text', !out.text.includes('IS-STATE') && out.text.includes('[IS Mira]'));
    check('state parsed', out.state && out.state.mood === 'teasing' && out.state.stats.desire === 71 && out.state.stats.takeover === 4);
    const bad = parseWeaveState('A\n[IS-STATE] {broken');
    check('malformed state dropped safely', bad.state === null && !bad.text.includes('IS-STATE'));
    check('hasInnerBeat detects a marker', hasInnerBeat('A\n[IS Mira] hi') === true && hasInnerBeat('none here') === false);
    const sys = buildWeaveSystem({ charName: 'Machi', userName: 'Jack', innerCard: { name: 'Mira', mood: 'restless', outfit: 'corset', stats: { desire: 64, restraint: 38, takeover: 0 } } });
    check('weave system always uses the card name in the marker', sys.includes('[IS Machi]') && !sys.includes('[IS Mira]'));
    check('weave system carries the card state', sys.includes('mood: restless') && sys.includes('corset') && sys.includes('desire 64/100'));
    check('weave system forbids silence and allows several beats', sys.includes('at least one inner-self beat') && sys.includes('more than once'));
    check('weave system says inner self only speaks in the mind', sys.includes('only speaks') && sys.includes('mind') && sys.includes('does not touch'));
    check('weave system asks for the state line', sys.includes('[IS-STATE]'));
    check('weave system includes a kind field in the card but ignores its name', sys.includes('mood: restless'));
    const task2 = buildWeaveTask({ mainReply: 'X', charName: 'Daisy Mayer' });
    check('task uses the card name for the marker', task2.includes('[IS Daisy Mayer]'));
}


console.log('\nweave tolerance & salvage');

{
    // Model reflowed the lines and added emphasis / merged paragraphs — content still intact.
    const original = 'Machi sets her bag down.\nShe forces her voice soft. "Photos? From one of my shows?"';
    const reflowed = '*Machi sets her bag down.* She forces her voice soft. "Photos? From one of my shows?"\n[IS Mira] She leans in. "Tell him."';
    check('accepts reflowed/emphasized original text', weaveKeepsOriginal(reflowed, original) === true);
    const changedWord = 'Machi throws her bag down.\nShe forces her voice soft. "Photos? From one of my shows?"';
    check('still rejects a changed word', weaveKeepsOriginal(changedWord, original) === false);

    const beats = '[IS Mira] A cool weight settles on Jack\'s shoulder. "Say it."\nMachi shakes her head. "Not yet."';
    const spliced = spliceBeats(original, beats);
    check('splice keeps the original lines intact', weaveKeepsOriginal(spliced, original) === true);
    check('splice includes the beats', spliced.includes('[IS Mira]') && spliced.includes('Not yet.'));
    check('splice inserts between lines, not at the end', !spliced.endsWith('Not yet.') && spliced.split('\n').length === 4);
    check('splice with empty beats returns original', spliceBeats(original, '') === original);
}


console.log('\nnormalizeInnerMarkers');

{
    check('rewrites every marker to the inner name', normalizeInnerMarkers('A\n[IS Machi] hi\n[IS: Machi] yo\n[IS Inner Machi] hey', 'Mira') === 'A\n[IS Mira] hi\n[IS Mira] yo\n[IS Mira] hey');
    check('leaves other brackets alone', normalizeInnerMarkers('She said [photos] softly.', 'Mira') === 'She said [photos] softly.');
    check('empty inner name is a no-op', normalizeInnerMarkers('[IS Machi] hi', '') === '[IS Machi] hi');
}


console.log('\ntidyMarkers');

{
    const wrapped = 'Line one.\n[IS Daisy\nMayer] She whispers in thought.\nLine two.';
    check('collapses a marker split across lines', tidyMarkers(wrapped).includes('[IS Daisy Mayer]'));
    check('normalizeInnerMarkers handles multi-line markers', normalizeInnerMarkers(wrapped, 'Daisy Mayer').includes('[IS Daisy Mayer]'));
    check('plain text untouched', tidyMarkers('no markers [here]') === 'no markers [here]');
}


console.log('\nweavePreservesFormatting');

{
    const original = 'Line one.\nLine two "spoken."';
    check('exact lines + inserted beats preserves formatting', weavePreservesFormatting('Line one.\n[IS Machi] thought\nLine two "spoken."', original) === true);
    check('reflowed text does not', weavePreservesFormatting('Line one. Line two "spoken."\n[IS Machi] thought', original) === false);
    check('emphasized text does not', weavePreservesFormatting('*Line one.*\nLine two "spoken."', original) === false);
}

if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log('\nall checks passed');
