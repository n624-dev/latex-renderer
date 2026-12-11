// Build-time define from client/build-client.mjs.
declare const __latexRendererSetupBrowserScript: string | undefined;

function embeddedSetupJavaScript(): string {
  if (typeof __latexRendererSetupBrowserScript !== "string")
    throw new Error("Embedded setup browser script is missing");
  return __latexRendererSetupBrowserScript;
}

export const setupJavaScript = embeddedSetupJavaScript();
