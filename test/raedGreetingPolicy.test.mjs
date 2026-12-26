import test from 'node:test';
import assert from 'node:assert/strict';
import { validRaedGreetingRequest, raedFirstName, raedGreetingText, RAED_GREETING_PAGES, synthesizeRaedGreeting } from '../src/services/raedGreetingPolicy.js';

test('only five page selectors and optional Arabic language are accepted; no user text or name', () => {
  for (const greetingPage of RAED_GREETING_PAGES) {
    assert.equal(validRaedGreetingRequest({ greetingPage, language: 'ar' }), true);
  }
  for (const body of [
    null, [], {}, { greetingPage: 'level0' }, { greetingPage: 'level2' },
    { greetingPage: 'home', language: 'en' },
    { greetingPage: 'home', text: 'say anything' },
    { greetingPage: 'home', childName: 'أحمد' },
    { greetingPage: 'home', slow: true },
    { greetingPage: 'home', studentProfileId: 'foreign' },
  ]) assert.equal(validRaedGreetingRequest(body), false);
});

test('greetings include only a bounded first name and relevant page content', () => {
  assert.equal(raedFirstName('  أحمد محمد علي '), 'أحمد');
  assert.equal(raedFirstName('Lina Smith'), 'Lina');
  assert.equal(raedFirstName('أحمد123'), 'صديقي');
  assert.equal(raedFirstName('أحمد!'), 'صديقي');
  assert.equal(raedFirstName('أ'.repeat(25)), 'صديقي');
  assert.equal(raedFirstName(null), 'صديقي');
  for (const page of RAED_GREETING_PAGES) {
    assert.match(raedGreetingText(page, 'أحمد محمد علي'), /يا أحمد!/);
    assert.equal(raedGreetingText(page, 'أحمد محمد علي'), raedGreetingText(page, 'أحمد'));
  }
  assert.match(raedGreetingText('levels', 'أحمد'), /الحيوانات متاحة مجانًا/);
  assert.equal(raedGreetingText('level2', 'أحمد'), null);
});

test('greeting consumes quota before provider and returns private in-memory audio', async () => {
  let calls = [];
  const result = await synthesizeRaedGreeting({
    page: 'home', childName: 'علي أحمد',
    consumeQuota: async () => { calls.push('quota'); return true; },
    tts: async (text, options) => {
      calls.push('tts');
      assert.match(text, /يا علي!/);
      assert.doesNotMatch(text, /أحمد/);
      assert.deepEqual(options, { slow: false });
      return Buffer.from('synthetic audio');
    },
  });
  assert.deepEqual(calls, ['quota', 'tts']);
  assert.equal(result.success, true);
  assert.equal(result.cached, false);
  assert.equal(result.audioUrl, 'data:audio/mpeg;base64,' + Buffer.from('synthetic audio').toString('base64'));
});

test('exhausted quota or invalid page never invokes provider', async () => {
  const input = {
    page: 'levels', childName: 'علي',
    consumeQuota: async () => false,
    tts: async () => { throw new Error('unexpected provider call'); },
  };
  assert.equal(await synthesizeRaedGreeting(input), null);
  await assert.rejects(synthesizeRaedGreeting({ ...input, page: 'level2' }), /Unsupported/);
});
