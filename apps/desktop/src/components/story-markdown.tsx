import { useMemo } from "react";
import { marked, Renderer } from "marked";
import DOMPurify from "dompurify";
import type { StructureStory } from "../lib/structure-story";

export function StoryMarkdown({ text, images }: { text: string; images?: StructureStory["images"] }) {
  const html = useMemo(() => {
    const renderer = new Renderer();
    renderer.html = () => "";
    renderer.image = (token) => {
      const image = images?.find(item => item.path === token.href);
      if (image) return Renderer.prototype.image.call(renderer, { ...token, href: image.src });
      return token.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    };
    renderer.table = token => `<div class="story-table">${Renderer.prototype.table.call(renderer, token)}</div>`;
    return DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, renderer }), {
      USE_PROFILES: { html: true },
    });
  }, [text, images]);
  return <div className="structure-story-markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}
