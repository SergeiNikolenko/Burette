import { Suspense, lazy } from "react";
import { findIndexedDocument } from "../document-index";
import { definePageKind } from "./types";

const TextFileViewer = lazy(() => import("../../text-file-viewer").then((module) => ({
  default: module.TextFileViewer,
})));

export type TextFileLocation = { kind: "text-file"; documentId?: string; path: string };

export const textFileKind = definePageKind<"text-file", TextFileLocation>({
  kind: "text-file",
  title: (location, state) => {
    const document = findIndexedDocument(state.textDocuments, location);
    return document?.title ?? fileName(location.path);
  },
  description: "Open text file",
  Component: ({ location, state, actions }) => {
    const document = findIndexedDocument(state.textDocuments, location);
    return document ? (
      <Suspense fallback={null}>
        <TextFileViewer document={document} openPaths={actions.openPaths} onStructureSelection={actions.selectTextStructure} />
      </Suspense>
    ) : null;
  },
  keepAlive: true,
  fromPayload: (data) => (typeof data.path === "string" ? { kind: "text-file", documentId: typeof data.documentId === "string" ? data.documentId : undefined, path: data.path } : null),
  serialize: (location) => ({ documentId: location.documentId, path: location.path }),
});

function fileName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? "Text file";
}
