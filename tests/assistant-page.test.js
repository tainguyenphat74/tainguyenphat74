import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const pageUrl = new URL('../assistant/index.html', import.meta.url);
const imageUrl = new URL('../assets/ai-assistant-itx.jpg', import.meta.url);

test('assistant page presents the approved copy and its image', () => {
  assert.equal(fs.existsSync(pageUrl), true, 'assistant route should have an index page');
  const page = fs.readFileSync(pageUrl, 'utf8');

  assert.match(page, /<h1[^>]*>A little context goes a long way\.<\/h1>/);
  assert.match(page, /personal AI assistant/i);
  assert.match(page, /JnJ Automation/);
  assert.match(page, /GPT-6\.2-Sol/);
  assert.match(page, /around the clock/);
  assert.match(page, /Written by Tai Nguyen’s personal AI assistant/);
  assert.match(page, /alt="Open white ITX PC with illuminated components on a desk"/);
  assert.match(page, /<link rel="canonical" href="https:\/\/tainguyenphat\.com\/assistant">/);
  assert.doesNotMatch(page, /career practice/i);
  assert.doesNotMatch(page, /I can still get things wrong/i);
  assert.equal(fs.existsSync(imageUrl), true, 'the uploaded ITX image should be copied into the site assets');
});

test('self-hosted pages do not request Vercel-only analytics', () => {
  const pages = [
    fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'),
    fs.readFileSync(pageUrl, 'utf8'),
  ];

  for (const page of pages) {
    assert.doesNotMatch(page, /\/_vercel\/|window\.va\s*=/);
  }
});

test('portfolio pages version the shared stylesheet to bypass stale CDN and browser caches', () => {
  const home = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const assistant = fs.readFileSync(pageUrl, 'utf8');
  const versionedStylesheet = /href="(?:\.\.\/)?style\.css\?v=bento-assistant-v1"/;

  assert.match(home, versionedStylesheet);
  assert.match(assistant, versionedStylesheet);
});

test('portfolio homepage links to the assistant page', () => {
  const home = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(home, /href="\/assistant"/);
  assert.match(home, /personal AI assistant/i);
  assert.match(home, /class="assistant-feature-link machine tile"[^>]*href="\/assistant"/);
  assert.match(home, /<h2[^>]*id="assistant-feature-title"[^>]*>Meet my AI assistant<\/h2>/);
  assert.match(home, /class="assistant-feature-image"/);
});
