// Unit tests for src/forge.js (build inner self from card).
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, 'tmp'), { recursive: true });
copyFileSync(join(here, '..', 'src', 'forge.js'), join(here, 'tmp', 'forge.mjs'));

const forge = await import(`./tmp/forge.mjs?v=${Date.now()}`);
const { cardFields, buildForgePrompt, parseForgeReply, parseForgeCard } = forge;

let failures = 0;
function check(name, condition, detail = '') {
    if (condition) {
        console.log(`  ok   ${name}`);
    } else {
        failures += 1;
        console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    }
}

const card = {
    name: 'Machi',
    description: 'D'.repeat(3000),
    personality: 'P'.repeat(900),
    scenario: 'S'.repeat(800),
    first_mes: 'F'.repeat(700),
    mes_example: 'E'.repeat(700),
};

console.log('\ncardFields');

{
    const fields = cardFields(card);
    check('name kept', fields.name === 'Machi');
    check('description limited', fields.description.length === 1800);
    check('personality limited', fields.personality.length === 600);
    check('scenario limited', fields.scenario.length === 500);
    check('first message limited', fields.firstMes.length === 400);
    check('examples limited', fields.examples.length === 400);
    const v2 = cardFields({ name: 'X', data: { description: 'from data', personality: 'p', scenario: 's', first_mes: 'f', mes_example: 'e' } });
    check('v2 data fallback', v2.description === 'from data');
    check('empty character safe', cardFields(null).name === '' && cardFields(undefined).description === '');
}

console.log('\nbuildForgePrompt');

{
    const { system, prompt } = buildForgePrompt({ character: card, userName: 'Jack' });
    check('system demands three labels', system.includes('KIND:') && system.includes('GOAL:') && system.includes('NOTES:'));
    check('system names the user', system.includes('Jack'));
    check('prompt includes card name', prompt.includes('Character: Machi'));
    check('prompt includes description', prompt.includes('Description:'));
    check('missing fields show placeholder', buildForgePrompt({ character: { name: 'Y' } }).prompt.includes('(none)'));
}

console.log('\nparseForgeReply');

{
    const raw = 'KIND:\nMachi\'s inner self is louder and far less patient than Machi is. She says the first thing that comes and never lets Machi hide.\nGOAL:\nGet Machi to admit she wants Jack and stop deflecting.\nNOTES:\n- Hates being caught off guard\n- Performs at late-night shows\n- Secretly soft\n';
    const parsed = parseForgeReply(raw);
    check('kind extracted', parsed.kind.startsWith('Machi\'s inner self is louder') && parsed.kind.endsWith('never lets Machi hide.'), parsed.kind);
    check('goal extracted', parsed.goal === 'Get Machi to admit she wants Jack and stop deflecting.', parsed.goal);
    check('notes extracted', parsed.notes.length === 3 && parsed.notes[0] === 'Hates being caught off guard', JSON.stringify(parsed.notes));
    const bullets = parseForgeReply('KIND: a\nGOAL: b\nNOTES:\n* one\n2. two');
    check('varied bullets accepted', bullets.notes.join('|') === 'one|two');
    const bare = parseForgeReply('Just some kind text.');
    check('bare text becomes kind', bare.kind === 'Just some kind text.' && bare.goal === '' && bare.notes.length === 0);
    check('empty input', parseForgeReply('  ').kind === '');
    const capped = parseForgeReply('KIND: k\nGOAL: g\nNOTES:\n' + Array.from({ length: 20 }, (_, i) => `- n${i}`).join('\n'));
    check('notes capped at 8', capped.notes.length === 8);
}


console.log('\nparseForgeCard');

{
    const raw = 'MOOD: restless\nLOOK: like Machi but half-there\nOUTFIT: a shimmering corset\nDESIRE: 64\nRESTRAINT: 38\nKIND: dry and sharp.\nGOAL: push Machi.\nNOTES:\n- one\n- two';
    const card = parseForgeCard(raw, { charName: 'Machi' });
    check('card name is the character card name', card.name === 'Machi');
    check('card mood/look/outfit parsed', card.mood === 'restless' && card.look.includes('half-there') && card.outfit.includes('corset'));
    check('card stats parsed and clamped', card.stats.desire === 64 && card.stats.restraint === 38 && card.stats.takeover === 0);
    const none = parseForgeCard('KIND: x', { charName: 'Machi' });
    check('name always mirrors the character', none.name === 'Machi' && none.stats.desire === 50);
    const wild = parseForgeCard('DESIRE: 400\nRESTRAINT: -5', { charName: 'Daisy' });
    check('stats clamped to 0..100', wild.stats.desire === 100 && wild.stats.restraint === 0 && wild.name === 'Daisy');
}

if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log('\nall checks passed');
