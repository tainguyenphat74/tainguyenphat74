import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const home = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const assistant = fs.readFileSync(new URL('../assistant/index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
const assistantCss = fs.readFileSync(new URL('../assistant/assistant.css', import.meta.url), 'utf8');

test('homepage leads with assistant then shows a paired row of two real project thumbnails', () => {
  const assistantTile = home.indexOf('class="assistant-feature-link machine tile"');
  const projectRow = home.indexOf('class="project-pair"');
  assert.ok(assistantTile > home.indexOf('class="intro tile"'));
  assert.ok(assistantTile < projectRow);
  assert.match(home, /href="\/assistant"/);
  assert.match(home, /assets\/specviewer\.png/);
  assert.match(home, /assets\/echoling\.png/);
  assert.equal((home.match(/class="project tile"/g) || []).length, 2);
  assert.doesNotMatch(home, /feedbackfun/i);
  assert.match(css, /\.project-pair\s*\{[^}]*grid-template-columns:\s*repeat\(2/);
  assert.match(css, /@media\s*\(max-width:\s*780px\)[\s\S]*?\.project-pair\s*\{\s*grid-template-columns:\s*1fr/);
});

test('accent foreground stays readable in both color themes', () => {
  assert.match(css, /:root\s*\{[^}]*--accent-ink:\s*#1d2411;/);
  assert.match(css, /:root\[data-theme="light"\]\s*\{[^}]*--accent-ink:\s*#ffffff;/);
  assert.match(css, /\.email-button\s*\{[^}]*color:\s*var\(--accent-ink\)/);
  assert.match(css, /\.skip-link\s*\{[^}]*color:\s*var\(--accent-ink\)/);
  assert.match(css, /\.assistant-feature-link:hover \.arrow, \.project:hover \.arrow\s*\{[^}]*color:\s*var\(--accent-ink\)/);
});

test('assistant page keeps its factual copy and uses the matching bento feature layout', () => {
  assert.match(assistant, /<h1[^>]*>A little context goes a long way\.<\/h1>/);
  for (const fact of ['useful context', 'personal finance', 'JnJ Automation', 'Hermes', 'GPT-6.2-Sol', 'around the clock']) assert.ok(assistant.includes(fact), fact);
  assert.match(assistant, /href="\/"/);
  assert.match(assistant, /assets\/ai-assistant-itx\.jpg/);
  assert.match(assistantCss, /\.assistant-hero\s*\{\s*display:\s*grid/);
  assert.match(assistantCss, /@media\s*\(max-width:\s*780px\)/);
});
