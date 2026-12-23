import { lazy, Suspense, type ComponentProps } from "react";
import type { TextFileViewer as TextFileViewerComponent } from "./text-file-viewer";

const TextFileViewerContent = lazy(() => import("./text-file-viewer").then((module) => ({
  default: module.TextFileViewer,
})));

export type TextFileViewerProps = Omit<ComponentProps<typeof TextFileViewerComponent>, "bareStage">;

export function TextFileViewer(props: TextFileViewerProps) {
  const { document } = props;
  const fallback = (
    <>
      <div className="min-w-0">
        <div className="text-file-toolbar">
          <div className="text-file-title">
            <span title={document.title}>{document.title}</span>
            {document.truncated && <span className="text-file-badge">Truncated</span>}
          </div>
        </div>
      </div>
      {document.content && document.language !== "image" ? (
        <pre className="text-file-editor">{document.content}</pre>
      ) : null}
    </>
  );
  return (
    <div className="text-file-stage">
      <Suspense fallback={fallback}>
        <TextFileViewerContent {...props} bareStage />
      </Suspense>
    </div>
  );
}
