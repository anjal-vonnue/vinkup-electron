# Checkpoint Markdown guide

How to write the `.md` paper for a checkpoint. This covers every question type, the metadata the
parser understands, starter files, runtimes, and the checks that run when you upload a paper.

The same rules apply whether you paste the Markdown into the **Question paper** box or upload a
`.md` / `.markdown` file. The backend parses the paper and returns the preview you see in the form,
so the preview and the saved questions always come from the same code.

- [1. How the paper is used](#1-how-the-paper-is-used)
- [2. Paper structure](#2-paper-structure)
- [3. Question headings](#3-question-headings)
- [4. Metadata](#4-metadata)
- [5. Question types](#5-question-types)
- [6. Marks](#6-marks)
- [7. Multiple-choice questions](#7-multiple-choice-questions)
- [8. Practical tasks: runtimes and files](#8-practical-tasks-runtimes-and-files)
- [9. Validation warnings and checklist](#9-validation-warnings-and-checklist)
- [10. Complete examples](#10-complete-examples)

## 1. How the paper is used

1. Create a checkpoint and choose **MCQ** mode. (The separate **Practical** mode builds one workspace
   question from the form fields instead of parsing a Markdown paper.)
2. Paste or upload the Markdown in **Question paper**.
3. The server parses it and shows a live preview: the suggested title, instructions, each question's
   type, marks and options, and any warnings.
4. Fix every warning, then save.

The paper is the source of truth for the questions. Checkpoint-level settings — duration, total
marks, passing marks, attempts, schedule, assignments and result visibility — are set in the form,
not in the Markdown. The preview reports the **total question marks**; use that when you set the
checkpoint's total and passing marks.

This guide describes the Markdown paper used in **MCQ** mode. That paper can still contain
practical questions, so all seven types below work in the same file. The separate **Practical**
mode is a single workspace question configured in the form, not a Markdown paper.

The parser reads a paper in this order:

- the optional title (`# Title`),
- the instructions (everything before the first question),
- each question, its metadata and its prompt.

## 2. Paper structure

```markdown
# JavaScript checkpoint

Read every question carefully. You have 30 minutes.

## Question 1: What does const do?

Type: multiple_choice
Marks: 2
Choices: Block-scoped and cannot be reassigned | Function-scoped | Global
Correct: A

Which statement best describes a const declaration?
```

- The **title** is optional. The first non-empty line is used as the suggested title only when it is
  a level-1 heading (`# Title`) and does not look like a question (`# Question 1`). The title line
  is removed from the instructions.
- The **instructions** are everything before the first question heading. They are rendered as
  Markdown, so bold, lists, links, tables and inline code all work. Use them for the time limit,
  rules and what happens on submit.
- Each **question** starts at a heading of level 2–4 and runs until the next question heading.
- A question's prompt is the Markdown between its metadata and the next question. It is rendered
  above the answer control.

## 3. Question headings

A question heading is 2, 3 or 4 `#` characters, the word `Question` or `Q`, a number, an optional
separator, and an optional title:

```markdown
## Question 1: Build the query

## Q2 - Pick the clause

### Question 3) Explain the plan

#### Q4. Name the status code
```

- Accepted separators after the number: `.` `:` `)` `-` `–` `—`, or nothing.
- `# Question 1` (one `#`) is **not** a question. Neither is a heading with 5+ `#`.
- The number is used for duplicate detection only. Questions appear in document order, and the
  first question is question 1 on screen even if the heading says `Question 7`. Keep the numbers
  sequential and unique anyway.
- A heading with no title becomes `Question N`, where `N` is the question's position.
- A duplicate number produces the warning `Question number N appears more than once.`
- Marks can be written in the heading as `(5 marks)` or `[5 marks]`; the text is removed from the
  title. See [Marks](#6-marks).

## 4. Metadata

Metadata is a set of `key: value` pairs immediately under the question heading. Blank lines are
allowed. Parsing stops at the first line that is not metadata, so put metadata before the prompt.

There are three equivalent styles.

**Plain lines** — one key per line, `:` or `=`:

```markdown
Type: multiple_choice
Marks: 2
Choices: A | B | C
Correct: B
```

**A single bracketed line** — pairs separated by `,` or `;`:

```markdown
[type=mcq, marks=2, choices=A | B | C, correct=B]
```

**A single HTML comment** — hidden when the Markdown is rendered:

```markdown
<!-- type: mcq, marks: 2, choices: A | B | C, correct: B -->
```

Rules that apply to all styles:

- Keys are case-insensitive; values are trimmed. `Type` and `Runtime` values are also matched
  case-insensitively.
- If the same key appears twice, the last value wins.
- In the bracketed and HTML-comment styles, pairs are split on **both commas and semicolons**.
  Because of that, use `|` between choices there. A comma or semicolon inside `choices` would start
  a new pair.
- Only the keys below are supported. In plain style, an unrecognised `key: value` line ends the
  metadata block and becomes part of the prompt.

| Key        | Aliases                       | Used for                                      |
| ---------- | ----------------------------- | --------------------------------------------- |
| `type`     | —                             | Question type (see the table below)           |
| `marks`    | `mark`, `points`, `point`     | Marks for the question                        |
| `language` | `lang`                        | Code editor language (for `CODE` / `SQL`)     |
| `choices`  | `choice`, `option`, `options` | Multiple-choice options                       |
| `correct`  | `answer`                      | The correct multiple-choice option            |
| `runtime`  | `environment`, `env`          | Practical runtime: `node`, `browser`, `sql`   |
| `run`      | `run-command`, `command`      | Practical Run command, for example `npm test` |
| `setup`    | `setup-sql`, `sql-setup`      | Practical setup SQL (one-line form)           |

Metadata values can contain spaces, punctuation and backticks. In plain style the whole rest of the
line is the value, so `Choices: A | B | C` is safe.

## 5. Question types

Set `Type` explicitly, or let the parser infer it. Values are case-insensitive and accept these
aliases:

| Type              | Aliases                                                              | Trainee answers with                              |
| ----------------- | -------------------------------------------------------------------- | ------------------------------------------------- |
| `TEXT`            | `text`, `short`, `string`                                            | A short text box                                  |
| `LONG_TEXT`       | `long`, `long_text`, `longtext`, `essay`                             | A tall text box                                   |
| `CODE`            | `code`, `programming`, `program`                                     | Code editor                                       |
| `SQL`             | `sql`, `query`                                                       | SQL editor                                        |
| `MULTIPLE_CHOICE` | `mcq`, `multiple_choice`, `multiplechoice`, `choice`                 | One radio button per option                       |
| `FILE`            | `file`, `upload`, `file_upload`                                      | One file upload, up to 2 MB                       |
| `PRACTICAL`       | `practical`, `workspace`, `terminal`, `task`, `build`, `coding_task` | A full workspace with files, terminal and preview |

When `Type` is missing or unrecognised, the parser infers it:

1. `Choices` present → `MULTIPLE_CHOICE`.
2. `Language` is `sql`, `postgresql` or `psql` → `SQL`.
3. Any other `Language` → `CODE`.
4. Otherwise → `TEXT`.

So `Language: sql` alone is enough for a SQL question, and any question with `Choices` becomes
multiple choice even without `Type`.

`Language` controls the editor's syntax highlighting. If you leave it out, `SQL` questions default
to `sql` and `CODE` questions default to `javascript`. Use values the editor understands, such as
`javascript`, `typescript`, `python`, `html`, `css`, `json`, `sql` or `bash`.

`FILE` questions need no extra metadata. The trainee attaches one file (up to 2 MB) and can replace
it until they submit.

## 6. Marks

- Set marks with `Marks:` (or `Points:`).
- If marks are missing, the question is worth **1** mark.
- A non-numeric or non-positive value falls back to 1 and adds a warning.
- A heading can override the metadata: `## Question 3: Build it (5 marks)` or
  `## Question 3: Build it [5 marks]`. The mark text is removed from the title.
- If both the heading and metadata set marks and they differ, the heading wins and a warning is
  added. Set marks in one place to avoid the warning.
- `totalQuestionMarks` in the preview is the sum of every question's final marks.

## 7. Multiple-choice questions

```markdown
## Question 2: Which clause sorts the result?

Type: mcq
Marks: 2
Choices: WHERE | ORDER BY | GROUP BY | HAVING
Correct: B

Which SQL clause sorts the rows returned by a query?
```

**Choices.** Separate options with `|`, `;` or `,`. The parser picks the first separator it finds,
in that order, so `A | B; C, D` is split on `|` only. Empty options are dropped. Each option is
shown with a letter (`A`, `B`, `C`, …) and a radio button.

**Correct.** `Correct:` (or `Answer:`) accepts:

- a letter: `A`–`Z`, case-insensitive, selecting that position;
- a 1-based number: `1` is the first option;
- the exact option label, case-insensitive, for example `Correct: ORDER BY`;
- anything else is stored trimmed as the answer text.

If the value cannot be resolved to one of the options, the question still parses, but the stored
answer will not match a selection. Check the preview's **Correct** value.

Always provide both `Choices` and `Correct`. If every question in the paper is multiple choice with
a valid correct option, the attempt is **auto-graded on submit**. If any question is another type or
is missing `Correct`, the attempt goes to a manager for manual grading.

## 8. Practical tasks: runtimes and files

A `PRACTICAL` question opens the same workspace used by daily tasks. The prompt is shown next to the
workspace, and fenced blocks can seed the workspace with starter files and setup SQL. These
questions live inside an MCQ-mode paper; the separate Practical mode is configured in the form.

````markdown
## Question 1: Implement the greeting

Type: practical
Marks: 10
Runtime: node
Run: npm test

Open `index.js` and implement `greet(name)`.

```javascript file=index.js
function greet(name) {
  // TODO
}
```

```json file=package.json
{ "name": "checkpoint-greeting", "scripts": { "test": "node test.js" } }
```
````

### Runtimes

| Runtime   | Aliases                                                  | Workspace                                         |
| --------- | -------------------------------------------------------- | ------------------------------------------------- |
| `node`    | `node`, `nodejs`, `javascript`, `js`, `typescript`, `ts` | Node.js terminal, runs the Run command            |
| `browser` | `browser`, `web`, `html`, `css`                          | HTML/CSS/JS preview pane                          |
| `sql`     | `sql`, `postgres`, `postgresql`, `psql`                  | PostgreSQL terminal; runs setup SQL on first open |

- If `Runtime` is missing, the question uses `sql` when `Setup-sql:` metadata is present, otherwise
  `node`. A fenced `setup` block alone does not change the default, so set `Runtime: sql` explicitly
  when you use one.
- An unknown runtime warns and falls back to `node`.

### Run command

`Run:` is the command the **Run** button types into the workspace terminal, for example `npm test`,
`node index.js` or `python main.py`. It is optional. Shell variables are not expanded by Run; type
the command yourself in the terminal if you need expansion (for example
`psql "$DATABASE_URL"`).

### Setup SQL

Use a fenced block tagged `setup`, `setup-sql` or `sql-setup`:

````markdown
```sql setup
create table customers (
  id serial primary key,
  name text not null
);
```
````

The block is removed from the prompt and loaded into the workspace database the first time the
workspace opens. If several setup blocks exist, the last one wins. The one-line metadata form also
works: `Setup-sql: create table customers (id serial primary key);`.

### Starter files

Tag a fenced block with `file=`, `path=` or `filename=` to turn it into a starter file:

````markdown
```javascript file=index.js
console.log('start here');
```

```css file=styles.css
body {
  margin: 0;
}
```
````

- The block is removed from the prompt and written into the trainee's workspace.
- The fence's language (`javascript`, `css`, `json`, `sql`, …) is only for syntax highlighting.
- Quote a path that contains spaces: `file="my notes.md"`.
- If the same path appears twice, the last block wins and a warning is added.
- A block without `file=` / `path=` / `filename=` stays in the prompt as a normal code sample.
- For non-practical questions, `file=` has no effect and every fence stays in the prompt.

**Path rules.** A starter-file path must:

- be relative — no leading `/`;
- contain no backslash (`\`) and no NUL character;
- have no empty, `.` or `..` segment (`src//app.js`, `./..`, `../secret` are rejected);
- be at most 200 characters long.

A leading `./` is stripped, so `./index.js` becomes `index.js`. If a path is invalid, the block is
kept in the prompt and a warning names it.

### Fences in general

- Fences may use three or more backticks or tildes; the closing fence must use the same character
  and be at least as long.
- An unclosed fence is ignored and left in the prompt.
- In practical questions, `file=` and `setup` fences are extracted in document order.
- In every other question type, fenced blocks are just Markdown code samples.

## 9. Validation warnings and checklist

The preview never rejects a paper; it returns warnings and the best interpretation it can. Warnings
you may see:

| Warning                                                                               | Meaning                                         |
| ------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `No questions were found...`                                                          | No `##`–`####` question heading was recognised. |
| `Question number N appears more than once.`                                           | Two headings use the same number.               |
| `Question N: "X" is not a valid mark value; using 1.`                                 | `Marks` was not a positive number.              |
| `Question N: marks in the heading (X) replace marks in the metadata (Y).`             | Both places set marks and they differ.          |
| `Question N: unknown runtime "X"; using node.`                                        | `Runtime` is not one of the supported values.   |
| `Question N: "X" is not a valid starter file path; the block was kept in the prompt.` | A `file=` path breaks the path rules.           |
| `Question N: starter file "path" appears more than once; the last block wins.`        | Duplicate starter-file path.                    |

Before saving, check:

- [ ] The paper has a `# Title` (optional) and clear instructions before the first question.
- [ ] Every question starts with `##`, `###` or `####` and `Question N` / `QN`.
- [ ] Question numbers are unique.
- [ ] Every question has a sensible `Type` and `Marks` (or marks in the heading).
- [ ] Every multiple-choice question has `Choices` and `Correct`, and the preview shows the option
      you intended.
- [ ] Every practical question has `Runtime`, and `Run` if the trainee should run something.
- [ ] Starter-file paths are relative and unique, and setup SQL is in a `setup` fence.
- [ ] The preview shows **0 warnings**.
- [ ] The preview's total question marks match the checkpoint's total marks.

## 10. Complete examples

- [`sample-mcq-checkpoint.md`](./sample-mcq-checkpoint.md) — a complete MCQ paper using all three
  metadata styles, all three choice separators, and all three `Correct` formats.
- [`sample-practical-checkpoint.md`](./sample-practical-checkpoint.md) — a complete practical paper
  with Node, browser and SQL workspaces, starter files and setup SQL.

### Quick reference

````markdown
# Paper title

Instructions for trainees.

## Question 1: Plain metadata

Type: multiple_choice
Marks: 2
Choices: A | B | C
Correct: A

Prompt text.

## Question 2: Bracketed metadata

[type=code, marks=5, language=typescript]

Prompt text.

## Question 3: HTML comment metadata

<!-- type=sql, marks=5, language=postgresql -->

Prompt text.

## Question 4: Practical (4 marks)

Type: practical
Runtime: node
Run: npm test

Prompt text.

```javascript file=index.js
// starter code
```
````
