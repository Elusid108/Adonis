import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildTranscriptHtml, escapeHtml } from '../js/transcript.js';

const PIC_A = 'data:image/png;base64,AAAA';
const PIC_B = 'data:image/jpeg;base64,BBBB';

test('transcript holds every message and photo in order', () => {
    const html = buildTranscriptHtml({
        name: 'Arlo',
        portrait: PIC_A,
        exportedAt: 'today',
        messages: [
            { role: 'system', text: 'Chat cleared.' },
            { role: 'model', text: 'first line' },
            { role: 'user', text: 'second line', image: PIC_B },
            { role: 'model', text: '', image: PIC_A },
            { role: 'model', text: '' }
        ]
    });
    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.ok(html.includes('<title>Chat with Arlo</title>'));
    assert.ok(html.includes('3 messages') && html.includes('exported today'));
    assert.ok(html.indexOf('Chat cleared.') < html.indexOf('first line'));
    assert.ok(html.indexOf('first line') < html.indexOf('second line'));
    assert.equal(html.split(`src="${PIC_B}"`).length - 1, 1, 'photo you sent');
    assert.equal(html.split(`src="${PIC_A}"`).length - 1, 2, 'portrait and photo he sent');
    assert.equal(html.split('class="row ').length - 1, 3, 'empty bubbles are skipped');
    assert.equal(html.split('class="row user"').length - 1, 1);
});

test('transcript escapes text and refuses non-inline image sources', () => {
    const html = buildTranscriptHtml({
        name: '<b>Max</b>',
        messages: [
            { role: 'user', text: '<script>alert(1)</script> & "quotes"' },
            { role: 'model', text: 'x', image: 'https://example.com/a.png' },
            { role: 'model', text: 'y', image: 'data:image/png;base64,AA" onerror="alert(1)' }
        ]
    });
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;'));
    assert.ok(html.includes('Chat with &lt;b&gt;Max&lt;/b&gt;'));
    assert.ok(!html.includes('example.com') && !html.includes('onerror'));
    assert.equal(escapeHtml(null), '');
    assert.ok(buildTranscriptHtml({ messages: [] }).includes('0 messages'));
});
