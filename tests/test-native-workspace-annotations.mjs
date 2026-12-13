import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAnnotationDelivery } from '../plugins/burette-agent/ui/native-workspace-annotations.mjs';

const batch = {
  text: 'Frame 1', context: { content: [{ type: 'text', text: 'CLDN' }] },
  image: { mimeType: 'image/png', data: 'eA==' },
};

test('a second frame cannot replace the pending screenshot, and can retry', async () => {
  const calls = [];
  const sent = Promise.withResolvers();
  const delivery = createAnnotationDelivery({
    getHostCapabilities: () => ({ message: { text: {} }, updateModelContext: { text: {}, image: {} } }),
    updateModelContext: async context => calls.push(context.content),
    sendMessage: async message => { calls.push(message.content); await sent.promise; },
  }, () => false);
  const first = delivery.send(batch);
  await assert.rejects(delivery.send({ ...batch, text: 'Frame 2' }), /Another annotation/);
  sent.resolve();
  await first;
  assert.deepEqual(calls, [[...batch.context.content, { type: 'image', ...batch.image }], [{ type: 'text', text: batch.text }]]);
  await delivery.send({ ...batch, text: 'Frame 2' });
  assert.equal(calls[3][0].text, 'Frame 2');
});

test('a rejected attachment never degrades to an unmarked text message', async () => {
  const sent = [];
  const app = {
    getHostCapabilities: () => ({ message: { text: {} }, updateModelContext: { text: {}, image: {} } }),
    updateModelContext: async () => { throw new Error('Image rejected'); },
    sendMessage: async value => sent.push(value),
  };
  const delivery = createAnnotationDelivery(app, () => false);
  await assert.rejects(delivery.send(batch), { name: 'AnnotationImageUploadError' });
  app.getHostCapabilities = () => ({ message: {} });
  await assert.rejects(delivery.send(batch), /cannot receive/);
  app.getHostCapabilities = () => ({ message: { text: {} }, updateModelContext: { text: {} } });
  await assert.rejects(delivery.send(batch), /cannot receive/);
  assert.deepEqual(sent, []);
  app.getHostCapabilities = () => ({ message: { image: {} } });
  await delivery.send(batch);
  assert.deepEqual(sent[0].content[1], { type: 'image', ...batch.image });
});

test('a context image failure allows one explicit text delivery and never resends an ambiguous post', async () => {
  for (const reject of [true, false]) {
    const posts = [];
    const delivery = createAnnotationDelivery({
      getHostCapabilities: () => ({ message: { text: {} }, updateModelContext: { text: {}, image: {} } }),
      updateModelContext: async ({ content }) => {
        if (!content.some(item => item.type === 'image')) return {};
        if (reject) throw new Error('Connection lost');
        return { isError: true };
      },
      sendMessage: async message => { posts.push(message); },
    }, () => false);
    await assert.rejects(delivery.send(batch), { name: 'AnnotationImageUploadError' });
    assert.equal(posts.length, 0);
    await delivery.send({ ...batch, image: null });
    assert.deepEqual(posts, [{ role: 'user', content: [{ type: 'text', text: batch.text }] }]);
  }
  let attempts = 0;
  const delivery = createAnnotationDelivery({
    getHostCapabilities: () => ({ message: { text: {}, image: {} } }),
    sendMessage: async () => { attempts++; throw new Error('Connection lost'); },
  }, () => false);
  await assert.rejects(delivery.send(batch), { name: 'Error', message: 'Connection lost' });
  assert.equal(attempts, 1);
});
