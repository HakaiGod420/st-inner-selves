// Unit tests for src/inner.js. Copies the module to .mjs so plain Node can import it.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, 'tmp'), { recursive: true });
copyFileSync(join(here, '..', 'src', 'inner.js'), join(here, 'tmp', 'inner.mjs'));

const inner = await import(`./tmp/inner.mjs?v=${Date.now()}`);
const {
    DEFAULT_KIND, DEFAULT_GOAL, DEFAULT_RULES, DEFAULT_FORMAT, DEFAULT_COLOR, DEFAULT_LABEL,
    buildInjection, clampPressure, tierFor, pressureLine, estimateTokens, escapeHtml, safeColor,
    colorFor, hasInnerMarker, renderInnerMarkers,
} = inner;

let failures = 0;
function check(name, condition, detail = '') {
    if (condition) {
        console.log(`  ok   ${name}`);
    } else {
        failures += 1;
        console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    }
}

console.log('\nbuildInjection');

{
    const text = buildInjection({ kind: DEFAULT_KIND, goal: DEFAULT_GOAL, rules: DEFAULT_RULES, format: DEFAULT_FORMAT, pressure: 0, pressureOn: true });
    check('starts with the section header', text.startsWith('[Inner Selves]'), text.slice(0, 40));
    check('has all four sections', ['Who they are:', 'What they want:', 'How it works:', 'How to write it:'].every(label => text.includes(label)));
    check('keeps user/char macros for SillyTavern', text.includes('{{user}}') && text.includes('{{char}}'));
    check('no pressure line at zero', !text.includes('Inner self pressure'));
    check('default set stays lean', estimateTokens(text) < 500, `~${estimateTokens(text)} tokens`);
    check('format teaches the marker, not a long span', text.includes('[IS {{char}}]') && !text.includes('<span'));
}

{
    const text = buildInjection({ kind: 'kind only', goal: '', rules: '   ', format: '', pressure: 0, pressureOn: true });
    check('blank blocks are skipped', text === '[Inner Selves]\nWho they are: kind only', JSON.stringify(text));
}

{
    check('everything empty and no pressure injects nothing', buildInjection({ kind: '', goal: '', rules: '', format: '', pressure: 0, pressureOn: true }) === '');
    check('everything empty but pressure on still injects pressure', buildInjection({ kind: '', goal: '', rules: '', format: '', pressure: 30, pressureOn: true }).includes('pressure: 30/100'));
    check('pressure off hides the pressure line', !buildInjection({ kind: 'k', goal: '', rules: '', format: '', pressure: 80, pressureOn: false }).includes('pressure'));
}

console.log('\npressure tiers');

{
    check('clamp low', clampPressure(-5) === 0);
    check('clamp high', clampPressure(999) === 100);
    check('clamp garbage', clampPressure('abc') === 0);
    check('clamp rounds', clampPressure(24.6) === 25);
    check('0 is tease', tierFor(0).id === 'tease');
    check('24 is tease', tierFor(24).id === 'tease');
    check('25 is push', tierFor(25).id === 'push');
    check('50 is plot', tierFor(50).id === 'plot');
    check('75 is reach', tierFor(75).id === 'reach');
    check('100 is control', tierFor(100).id === 'control');
    check('no line at zero', pressureLine(0) === '');
    const line = pressureLine(72);
    check('line carries value, tier id and note', line.startsWith('[Inner self pressure: 72/100 — plot.') && line.endsWith(']'), line);
    check('note mentions {{user}} where relevant', pressureLine(60).includes('{{user}}'));
}

console.log('\nmarker detection');

{
    check('plain text', !hasInnerMarker('Machi sighs and looks away.'));
    check('marker on its own line', hasInnerMarker('She sighs.\n[IS Machi] Fuck, he has the photos.'));
    check('marker with colon', hasInnerMarker('[IS: Machi] text'));
    check('lowercase is not a marker', !hasInnerMarker('[is machi] text'));
    check('empty text', !hasInnerMarker(''));
    check('non-string', !hasInnerMarker(null));
}

console.log('\nrenderInnerMarkers');

{
    const src = 'Machi sets the bag down.\n[IS Machi] "Fuck, he\'s got the photos. Just admit it already."\n"Photos? From one of my events?"';
    const out = renderInnerMarkers(src, { color: '#d66bff', label: 'Inner {name}', primaryName: 'Machi', autoColors: true });
    const expected = '<span style="color:#d66bff"><i><b>Inner Machi:</b> "Fuck, he\'s got the photos. Just admit it already."</i></span>';
    check('marker becomes the colored italic span', out.includes(expected), out);
    check('surrounding prose is untouched', out.startsWith('Machi sets the bag down.\n<span') && out.endsWith('\n"Photos? From one of my events?"'));
    check('no raw marker left', !out.includes('[IS '));
}

{
    const out = renderInnerMarkers('She said [IS Machi] mid-sentence.', { primaryName: 'Machi' });
    check('mid-line bracket text is left alone', out === 'She said [IS Machi] mid-sentence.', out);
}

{
    const src = 'First.\n[IS Machi] one\nSecond.\n[IS Mr. Darcy] two';
    const out = renderInnerMarkers(src, { color: '#d66bff', label: 'Inner {name}', primaryName: 'Machi', autoColors: true });
    check('multiple markers all render', (out.match(/<i><b>Inner /g) || []).length === 2, out);
    check('other name is escaped and labeled', out.includes('<b>Inner Mr. Darcy:</b> two'), out);
    const other = out.match(/color:(#[0-9a-fA-F]{6})"><i><b>Inner Mr\. Darcy/);
    check('another character gets a palette color', Boolean(other) && other[1].toLowerCase() !== '#d66bff', String(other));
}

{
    const out = renderInnerMarkers('[IS Machi] x\n[IS Other] y', { color: '#d66bff', primaryName: 'Machi', autoColors: false });
    check('autoColors off uses the base color for everyone', (out.match(/color:#d66bff/g) || []).length === 2, out);
}

{
    const out = renderInnerMarkers('[IS Machi] *She glares* "Text *here*"', { primaryName: 'Machi' });
    check('markdown emphasis in the line is left for the markdown pass', out.includes('<i><b>Inner Machi:</b> *She glares* "Text *here*"</i></span>'), out);
}

{
    const out = renderInnerMarkers('[IS Inner Machi] text', { primaryName: 'Inner Machi' });
    check('redundant Inner prefix is dropped from the label', out.includes('<b>Inner Machi:</b>') && !out.includes('Inner Inner'), out);
}

{
    const out = renderInnerMarkers('**[IS Machi]** bolded marker', { primaryName: 'Machi' });
    check('bolded marker still renders', out.includes('<i><b>Inner Machi:</b> bolded marker</i></span>'), out);
}

{
    const out = renderInnerMarkers('[IS <img src=x onerror=alert(1)>] hi', { primaryName: 'Machi' });
    check('name is HTML-escaped in the label', out.includes('&lt;img') && !out.includes('<img'), out);
}

{
    const out = renderInnerMarkers('[IS {name}] hi', { label: 'Voice of {name}', primaryName: 'Machi' });
    check('custom label template applies', out.includes('<b>Voice of {name}:</b>'), out);
}

{
    check('no marker returns the same string', renderInnerMarkers('just prose', {}) === 'just prose');
    const label = renderInnerMarkers('[IS Machi] hi', { label: '<b>x</b>' });
    check('label HTML is escaped', label.includes('&lt;b&gt;x&lt;/b&gt;'), label);
}

console.log('\nhelpers');

{
    check('escapeHtml', escapeHtml('<a href="x">&\'') === '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
    check('safeColor keeps hex', safeColor('#ab12cd') === '#ab12cd');
    check('safeColor rejects url colors', safeColor('red; background:url(x)') === DEFAULT_COLOR);
    check('safeColor accepts shorthand', safeColor('#abc') === '#abc');
    check('colorFor primary uses base', colorFor('Machi', 'Machi', '#d66bff', true) === '#d66bff');
    check('colorFor is stable for a name', colorFor('Alice', 'Machi', '#d66bff', true) === colorFor('Alice', 'Machi', '#d66bff', true));
    check('colorFor is case-insensitive on the primary name', colorFor('inner machi', 'Machi', '#d66bff', true) === '#d66bff');
    check('colorFor empty primary falls back to base', colorFor('Alice', '', '#d66bff', true) === '#d66bff');
    check('default label', DEFAULT_LABEL === 'Inner {name}');
}

if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log('\nall checks passed');
