# Starting a document

Choose a starting point only when the task calls for a new document. For revisions, start with the user's exact saved Source and the existing document settings.

| Example                              | Topic             | Prerequisites                                  |
| ------------------------------------ | ----------------- | ---------------------------------------------- |
| A short Japanese mathematics handout | `japanese-math`   | LuaLaTeX, the Japanese collection and amsmath  |
| A Japanese report with a table       | `japanese-report` | LuaLaTeX, the Japanese collection and booktabs |
| A TikZ figure                        | `tikz-figure`     | LuaLaTeX with TikZ                             |

Call `get_authoring_guide` with the chosen `topic` from the table and use the returned `body` as the TeX entrypoint.

Paper and body size are options of `\documentclass` in the first line. Change them there and keep the rest of the document independent of them. The maintainers compile these files with Japanese support on each new TeX base image before publishing it. This does not check your paper size, content or renderer.

Choose paper size, packages, fonts, and content from the user's requirements. Check the environment before starting. For a different engine, select a compatible starting point, such as the engine-specific template in the Web editor where available. Check line lengths, page breaks, and tables at the actual paper size.
