import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAnnotationDelivery } from '../plugins/burette-agent/ui/native-workspace-annotations.mjs';

function batch(document, comments, image = null) {
  const text = [document, ...comments].join('\n');
  return { text, image, context: {
    content: [{ type: 'text', text }],
    structuredContent: { burette: { annotations: { document, items: comments.map(comment => ({ comment })) } } },
    presentation: { composerLabel: `Burette · ${comments.length} annotations · ${document}` },
  } };
}

const image = { mimeType: 'image/png', data: 'eA==' };
const first = batch('Frame 1', ['Check A', 'Check B'], image);
const second = batch('Frame 2', ['Check C']);
function host() {
  const updates = [];
  const messages = [];
  const app = {
    getHostCapabilities: () => ({ message: { image: {} }, updateModelContext: { text: {}, image: {} } }),
    updateModelContext: async context => { updates.push(context); },
    sendMessage: async message => { messages.push(message); },
  };
  return { updates, messages, app, draft: createAnnotationDelivery(app, () => false) };
}

test('multiple comments and frames accumulate in one draft, never a chat message', async () => {
  const { draft, updates, messages } = host();
  const previous = Promise.withResolvers();
  const attaching = draft.update(first, previous.promise);
  assert.ok(draft.ownsContext);
  await assert.rejects(draft.update(second), /being updated/);
  assert.equal(updates.length, 0);
  previous.resolve();
  await attaching;
  assert.equal(draft.count, 2);
  assert.ok(draft.ownsContext);
  assert.equal(updates[0].content[0]._meta['openai/title'], first.context.presentation.composerLabel);
  await draft.update(second);
  assert.equal(draft.count, 3);
  assert.equal(updates[1].content[0].text, first.text + '\n\n' + second.text);
  assert.equal(updates[1].content[1].data, image.data);
  assert.equal(updates[1].structuredContent.burette.annotationGroups[1].document, 'Frame 2');
  await draft.update(null);
  assert.deepEqual(updates[2], { content: [] });
  assert.equal(draft.count, 0);
  assert.equal(draft.ownsContext, false);
  assert.deepEqual(messages, []);
});

test('unsupported draft host never falls back to a message', async () => {
  const { draft, app, messages, updates } = host();
  app.getHostCapabilities = () => ({ message: { image: {} } });
  await assert.rejects(draft.update(first), /cannot attach/);
  assert.equal(draft.ownsContext, false);
  assert.deepEqual([messages, updates], [[], []]);
});

test('a rejected image can be retried as text without losing or duplicating comments', async () => {
  for (const failure of ['throw', 'isError', 'unsupported']) {
    const { draft, app, messages, updates } = host();
    await draft.update(second);
    const update = app.updateModelContext;
    if (failure === 'unsupported') app.getHostCapabilities = () => ({ updateModelContext: { text: {} } });
    app.updateModelContext = async context => {
      if (context.content.length < 2) return update(context);
      if (failure === 'throw') throw new Error('Offline');
      return { isError: true };
    };
    await assert.rejects(draft.update(first), { name: 'AnnotationImageUploadError' });
    assert.equal(draft.count, 1);
    await draft.update({ ...first, image: null });
    assert.equal(updates[1].content[0].text, second.text + '\n\n' + first.text);
    assert.deepEqual(messages, []);
  }
});

test('failed removal keeps the existing draft protected', async () => {
  const { draft, app } = host();
  await draft.update(second);
  app.updateModelContext = async () => ({ isError: true });
  await assert.rejects(draft.update(null), /could not update/);
  assert.equal(draft.count, 1);
  assert.ok(draft.ownsContext);
});
