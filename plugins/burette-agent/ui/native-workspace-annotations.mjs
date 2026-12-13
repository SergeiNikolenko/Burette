class AnnotationImageUploadError extends Error {
  constructor(cause) {
    super('The chat could not attach this screenshot. Your comments are saved.', { cause });
    this.name = 'AnnotationImageUploadError';
  }
}

function draftContext(batches) {
  if (!batches.length) return { content: [] };
  const groups = batches.map(batch => batch.context.structuredContent.burette.annotations);
  const count = groups.reduce((sum, group) => sum + group.items.length, 0);
  const title = batches.length === 1 ? batches[0].context.presentation.composerLabel : `Burette · ${count} annotations`;
  const text = batches.map(batch => batch.text).join('\n\n');
  const context = {
    content: [{ type: 'text', text, _meta: { 'openai/title': title } }],
    structuredContent: { burette: groups.length === 1 ? { annotations: groups[0] } : { annotationGroups: groups } },
    presentation: { composerAttachmentLayout: 'card', composerLabel: title },
  };
  if (new TextEncoder().encode(JSON.stringify(context)).length > 256 * 1024) {
    throw new Error('The annotation draft is full. Remove it before adding more. Your comments are saved.');
  }
  for (const { image, context: source } of batches) {
    if (image) context.content.push({ type: 'image', data: image.data, mimeType: image.mimeType, _meta: { 'openai/title': source.presentation.composerLabel } });
  }
  return context;
}

export function createAnnotationDelivery(app, isClosed) {
  let pending = false;
  let batches = [];
  return {
    get ownsContext() { return pending || batches.length > 0; },
    get count() { return batches.reduce((sum, batch) => sum + batch.context.structuredContent.burette.annotations.items.length, 0); },
    async update(batch, previousContext) {
      if (pending) throw new Error('The draft is being updated. Try again shortly.');
      pending = true;
      try {
        await previousContext;
        if (isClosed()) throw new Error('The workspace is closed.');
        const support = app.getHostCapabilities()?.updateModelContext;
        if (!support) throw new Error('This chat cannot attach annotations. Your comments are saved.');
        if (batch?.image && !support.image) throw new AnnotationImageUploadError();
        const next = batch ? [...batches, batch] : [];
        if (next.filter(item => item.image).length > 8) throw new AnnotationImageUploadError();
        const payload = draftContext(next);
        try {
          const result = await app.updateModelContext(payload);
          if (result?.isError) throw new Error('The chat could not update the draft. Your comments are saved.');
        } catch (error) {
          if (batch?.image) throw new AnnotationImageUploadError(error);
          throw error;
        }
        batches = next;
      } finally {
        pending = false;
      }
    },
  };
}
