# Starting a document

Choose a starting point only when the task calls for a new document. For revisions, start with the user's exact saved Source and the existing document settings.

| Example                              | Files and prerequisites                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| A short Japanese mathematics handout | [japanese-math.tex](../assets/japanese-math.tex), LuaLaTeX with the Japanese collection and amsmath      |
| A Japanese report with a table       | [japanese-report.tex](../assets/japanese-report.tex), LuaLaTeX with the Japanese collection and booktabs |
| A TikZ figure                        | [tikz-figure.tex](../assets/tikz-figure.tex), LuaLaTeX with TikZ                                         |

Use the asset as a starting entrypoint such as `main.tex`. With MCP, call `get_authoring_guide` with the filename stem as `topic` (for example, `japanese-math`) and use the returned `body` as the TeX. The bundled Skill has the same files under `assets/`.

Paper and body size are options of `\documentclass` in the first line. Change them there and keep the rest of the document independent of them. The maintainers compile these files with Japanese support on each new TeX base image before publishing it. This does not check your paper size, content or renderer.

Choose paper size, packages, fonts, and content from the user's requirements. Check the environment before starting. For a different engine, select a compatible starting point, such as the engine-specific template in the Web editor where available. Check line lengths, page breaks, and tables at the actual paper size.
