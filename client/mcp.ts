#!/usr/bin/env node
import { completeLauncherUpdate } from "@latex-renderer/setup-core";

void completeLauncherUpdate(__dirname).then(
  () => import("../apps/mcp-server/src/index.js"),
);
