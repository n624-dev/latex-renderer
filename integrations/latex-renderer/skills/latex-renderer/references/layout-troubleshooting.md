# Troubleshooting layout

Use this guide when a document compiles but a page looks wrong. Compare the page image with the TeX, change one cause at a time, and check similar places after the fix. The [typesetting guide](latex-rules.md) has further examples for wide text, tables, equations, floats and the Japanese body face.

Each example is a failing fragment, its correction and what to check. To compile one with LuaLaTeX, put lines that load packages or set a length before `\begin{document}` of this wrapper and the rest in its body.

```latex
\documentclass{article}
\setlength{\textwidth}{180pt}
\setlength{\textheight}{160pt}
\begin{document}
% Paste one body fragment here.
\end{document}
```

## Wide gaps around inline mathematics

Evidence: a page crop shows gaps around `D` or `f(x,y)`. There is usually no warning. Look for typed spaces, `\quad`, `\hspace` and `\hfill` first, then boxes and table columns, then the stretch of a justified line.

**Before.**

```latex
\usepackage{luatexja}
領域\quad $D$\quad 上の関数\hspace{1em}$f(x,y)$\hspace{1em}を考えます。
```

**After.** LuaTeX-ja sets the normal space between Japanese text and a formula.

```latex
\usepackage{luatexja}
領域$D$上の関数$f(x,y)$を考えます。
```

Check that the normal narrow space remains. Do not remove it everywhere or add negative space.

## Large blank area before a block

Evidence: the block after the blank area starts the next page. Look for a forced break, a `minipage` or other box, a large `\Needspace`, a long equation, or a float.

**Before.** The box cannot be divided.

```latex
\noindent Prepare the samples in the order given here and record the time of each step in the table.

\noindent Keep the room at a constant temperature and note the reading of the thermometer before the first step.

\noindent\begin{minipage}{\linewidth}
\begin{enumerate}
  \item Clean the container.
  \item Weigh the sample.
  \item Add the water.
  \item Stir the mixture.
  \item Wait ten minutes.
  \item Read the scale.
\end{enumerate}
\end{minipage}
```

**After.** The list can continue on the next page.

```latex
\noindent Prepare the samples in the order given here and record the time of each step in the table.

\noindent Keep the room at a constant temperature and note the reading of the thermometer before the first step.

\begin{enumerate}
  \item Clean the container.
  \item Weigh the sample.
  \item Add the water.
  \item Stir the mixture.
  \item Wait ten minutes.
  \item Read the scale.
\end{enumerate}
```

Check the pages that follow too. Keep blank space that has a purpose, such as an answer area or the end of a chapter. Do not start by enlarging the paper or shrinking the text.

## Headings without a clear hierarchy

Evidence: headings look like body text, or are far larger than it. A heading made from bold text can also stay alone at the foot of a page.

**Before.**

```latex
{\Huge\textbf{Results}}\par
{\Huge\textbf{Length}}\par
The length is 12.0 mm.
```

**After.** The class sets size, weight, spacing and the break after a heading.

```latex
\section*{Results}
\subsection*{Length}
The length is 12.0 mm.
```

Check headings, formulas, body text and notes side by side. Change the class's heading settings in one place if the user wants another look.

## Numbers that point to nothing

Evidence: a reference such as ③ remains after its item was removed, or the log reports an undefined reference.

**Before.**

```latex
\begin{equation}
  A = ab
\end{equation}
The area follows from (3).
```

**After.** Let the label supply the number.

```latex
\usepackage{amsmath}
\begin{equation}\label{eq:area}
  A = ab
\end{equation}
The area follows from \eqref{eq:area}.
```

Check that every number has a target and that excluded items have not returned.

## Labels that touch a figure

Evidence: a label lies on a line or outside the picture. A successful compile does not show this.

**Before.**

```latex
\usepackage{tikz}
\begin{tikzpicture}
  \draw (0,0) rectangle (3,2);
  \node at (3,1) {height};
  \node at (1.5,0) {width};
\end{tikzpicture}
```

**After.** Anchor each label on the outside of its edge.

```latex
\usepackage{tikz}
\begin{tikzpicture}
  \draw (0,0) rectangle (3,2);
  \node[right] at (3,1) {height};
  \node[below] at (1.5,0) {width};
\end{tikzpicture}
```

Check every label, unit and value against the source.

## Uneven circuit diagram

Evidence: wires do not meet, or components differ in size and notation.

**Before.** Loose lines leave a gap at the source.

```latex
\usepackage{circuitikz}
\begin{circuitikz}
  \draw (0,0) to[battery1, l=$E$] (0,1.6);
  \draw (0,2) to[R, l=$R_1$] (3,2);
  \draw (3,2) to[R, l=10] (3,0) -- (0,0);
\end{circuitikz}
```

**After.** One closed path uses the same grid and notation throughout.

```latex
\usepackage{circuitikz}
\begin{circuitikz}
  \draw (0,0) to[battery1, l=$E$] (0,2)
    to[R, l=$R_1$] (3,2)
    to[R, l=$R_2$] (3,0) -- (0,0);
\end{circuitikz}
```

Check the connections, polarity and values against the original circuit.

## A font setting that has no effect

Evidence: the Job succeeds, but the text looks the same with and without the setting. Current `fontspec` versions do not warn when a font lacks a requested feature.

**Before.**

```latex
\usepackage{fontspec}
\setmainfont{Latin Modern Roman}[Contextuals=Swash]
Sample text
```

**After.** Remove the setting, as here, or choose an available font that has the feature.

```latex
\usepackage{fontspec}
\setmainfont{Latin Modern Roman}
Sample text
```

Compare the rendered text with the version without the setting. Check that the text and mathematics use the intended fonts. A clean log does not prove that a font setting works.
