class AnnotationImageUploadError extends Error {
  constructor(cause) {
    super('This chat cannot receive the screenshot. Your notes are saved.', { cause });
    this.name = 'AnnotationImageUploadError';
  }
}

export function createAnnotationDelivery(app, isClosed) {
  let pending = false;
  return {
    get pending() { return pending; },
    async send({ text, context, image }, previousContext) {
      if (pending) throw new Error('Another annotation is being sent. Your notes are saved. Try again shortly.');
      pending = true;
      try {
        await previousContext;
        if (isClosed()) throw new Error('The workspace is closed.');
        const capabilities = app.getHostCapabilities();
        if (!capabilities?.message) throw new Error('This chat does not accept messages from the workspace.');
        const picture = image ? [{ type: 'image', data: image.data, mimeType: image.mimeType }] : [];
        const attachToContext = image && !capabilities.message.image;
        if (attachToContext && !capabilities.updateModelContext?.image) {
          throw new AnnotationImageUploadError();
        }
        if (capabilities.updateModelContext) {
          const payload = attachToContext ? { ...context, content: [...context.content, ...picture] } : context;
          try {
            const update = await app.updateModelContext(payload);
            if (update?.isError) throw new Error('The chat rejected the annotation context. Your notes are saved.');
          } catch (error) {
            if (attachToContext) throw new AnnotationImageUploadError(error);
            throw error;
          }
        }
        if (isClosed()) throw new Error('The workspace is closed.');
        const content = [{ type: 'text', text }, ...(attachToContext ? [] : picture)];
        const result = await app.sendMessage({ role: 'user', content });
        if (result?.isError) throw new Error('The chat rejected the annotations.');
      } finally {
        pending = false;
      }
    },
  };
}
