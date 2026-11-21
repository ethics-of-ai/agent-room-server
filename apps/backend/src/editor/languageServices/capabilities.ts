import { languageServiceFeatures } from "./featureTable";

/** Fixed client capabilities. Descriptors may not widen the request surface. */
export const languageServiceClientCapabilities = {
  general: { positionEncodings: ["utf-16"] },
  workspace: { configuration: true, workspaceFolders: true },
  window: { workDoneProgress: true },
  textDocument: {
    publishDiagnostics: { relatedInformation: false, versionSupport: true },
    ...Object.assign({}, ...Object.values(languageServiceFeatures).map((feature) => feature.capability))
  }
} as const;
