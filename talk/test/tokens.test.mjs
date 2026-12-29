import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shownDeck } from '../src/editor/show.ts';
import { classesOf, headRegion, openTag, tokenize } from '../src/editor/tokens.ts';
import { assertLinear } from './helpers/growth.mjs';

const joined = (html) => tokenize(html).map((t) => html.slice(t.start, t.end)).join('');

test('the tokens cover the file without a gap, with LF and with CRLF', () => {
  const html = '<!doctype html>\n<html>\n<body class="a  b">\n<p id=x data-y>a &lt; b < c <br/>d</p>\n<!-- note --><!-->\n<script>if (a < b) { s = "</div>" }</script>\n</body>\n</html>\n';
  assert.equal(joined(html), html);
  const crlf = html.replace(/\n/g, '\r\n');
  assert.equal(joined(crlf), crlf);
  assert.deepEqual(
    tokenize(html).map((t) => t.type),
    ['other', 'text', 'start', 'text', 'start', 'text', 'start', 'text', 'start', 'text', 'end', 'text', 'comment', 'comment', 'text', 'start', 'text', 'end', 'text', 'end', 'text', 'end', 'text'],
  );
});

test('a start tag gives its name in lowercase, its attributes, and its classes', () => {
  const [tag] = tokenize('<DIV Class="sec  wide" data-cx=0.5 hidden title=\'a > b\'>');
  assert.equal(tag.type, 'start');
  assert.equal(tag.name, 'div');
  assert.deepEqual(
    tag.attrs.map((a) => [a.name, a.value]),
    [['class', 'sec  wide'], ['data-cx', '0.5'], ['hidden', null], ['title', 'a > b']],
  );
  assert.deepEqual(classesOf(tag), ['sec', 'wide']);
  assert.equal(tokenize('<br/>')[0].selfClosing, true);
});

test('the text of a script runs to its end tag, and a character reference in it is not decoded', () => {
  const html = '<script type="application/octet-stream">AAA</scripts>&amp;</script><p>&amp;</p>';
  const tokens = tokenize(html);
  assert.equal(tokens[1].type, 'text');
  assert.equal(tokens[1].raw, true);
  assert.equal(html.slice(tokens[1].start, tokens[1].end), 'AAA</scripts>&amp;');
  assert.equal(tokens[2].type, 'end');
  assert.equal(tokens[4].raw, false);
});

test('a < that does not open markup is text', () => {
  const tokens = tokenize('<p>a < b and <3</p>');
  assert.deepEqual(tokens.map((t) => t.type), ['start', 'text', 'end']);
});

test('an attribute value is decoded as the parser reads it, without the DOM', async () => {
  const { decodeAttr } = await import('../src/editor/tokens.ts');
  assert.equal(decodeAttr('a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#x27; &nbsp;'), 'a & b <c> "d" \'e\'  ');
  assert.equal(decodeAttr('a&amp b'), 'a& b');
  assert.equal(decodeAttr('?x=1&ampy=2'), '?x=1&ampy=2');
  assert.equal(decodeAttr('&unknown; &#0; &#x110000;'), '&unknown; � �');
});

test('the show of the app asks for the images and videos of the slide after the first only once they are shown', () => {
  const html = '<html><head></head><body><div class="reveal"><div class="slides"><section><img src="a.png"></section><section><section><img src="b.png"><video src="c.mp4" poster="c.png"></video></section></section></div></div></body></html>';
  const shown = shownDeck(html, 'abcdef012345', 'v1', null);
  assert.match(shown, /<img src="a\.png">/);
  assert.match(shown, /<img data-defer-src="b\.png">/);
  assert.match(shown, /<video src="c\.mp4" data-defer-poster="c\.png" preload="none" data-defer-preload>/);
});

test('the head is found with its content, also when a value in its tag contains a tag', () => {
  const html = '<!doctype html>\n<HTML>\n<header>no</header><head data-x="<b">\n<title>x</title></HEAD>\n<body></body></head>';
  const tag = '<head data-x="<b">';
  const { start, end } = openTag(html, 'head');
  assert.equal(html.slice(start, end), tag);
  const region = headRegion(html);
  assert.equal(region.content, '\n<title>x</title>');
  assert.equal(html.slice(region.start, region.end), `${tag}${region.content}</HEAD>`);
  assert.deepEqual(openTag(html, '!doctype'), { start: 0, end: 15 });
  assert.equal(openTag('<header>', 'head'), null);
  assert.equal(headRegion('</head><head>'), null);
});

test('the time to find the head grows linearly with a deck of tags that are not closed', () => {
  assertLinear((text) => assert.equal(openTag(text, 'head'), null), '<head ');
  assertLinear((text) => assert.equal(headRegion(text), null), '<head ');
  assertLinear((text) => assert.equal(headRegion(text), null), '<head>');
});
