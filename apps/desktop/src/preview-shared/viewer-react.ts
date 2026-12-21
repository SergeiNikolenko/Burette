import * as React from "react";
import * as ReactJSXRuntime from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";

export interface BuretteViewerReactRuntime {
  react: typeof React;
  jsxRuntime: typeof ReactJSXRuntime;
  reactDom: typeof ReactDOM;
  reactDomClient: typeof ReactDOMClient;
}

declare global {
  // Shared across standalone preview UI IIFE bundles (sequence-panel, native-viewer-menus, grid-ui).
  var __BuretteViewerReact: BuretteViewerReactRuntime | undefined;
}

globalThis.__BuretteViewerReact = {
  react: React,
  jsxRuntime: ReactJSXRuntime,
  reactDom: ReactDOM,
  reactDomClient: ReactDOMClient,
};
