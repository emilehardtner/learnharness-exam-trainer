# Exam Trainer for LearnHarness

Practice exams under real exam conditions, inside [LearnHarness](https://github.com/amosblomqvist/learnharness).

Understanding a derivation is not the same as solving a task alone under time pressure.
Exam Trainer closes that gap: you write a full or mini exam without help, submit it,
and get graded task by task. The weak spots it finds flow back into Teaching, Probe
and Practice.

## Screenshots

The course material in the screenshots is German. Exam, results and mistakes show an
earlier version with German interface.

| Start page | Creating an exam |
| --- | --- |
| ![Start page](screenshots/home.png) | ![Creating an exam](screenshots/loading.png) |
| **Exam with drawing sheet** | **Results** |
| ![Exam with drawing sheet](screenshots/exam.png) | ![Results](screenshots/results.png) |
| **Mistakes & flashcards** | |
| ![Mistakes and flashcards](screenshots/mistakes.png) | |

## Features

- **Two modes**
  - **Real past exam:** open an original past exam PDF and write directly on its pages
    with pen or stylus. Cover pages can be skipped.
  - **Generated exam:** the model writes a new exam from your lecture notes and past
    exams, in the same style, level and notation, including technical figures (SVG).
- **Exam conditions:** optional time limit with countdown, pause button, free
  navigation between tasks, no feedback until you submit.
- **Many ways to answer:** handwriting on a drawing sheet (see
  [The drawing sheet](#the-drawing-sheet)), typed answers, multiple-choice checkboxes,
  and photos of solutions written on paper.
- **Grading without points:** every subtask is marked correct, wrong or unanswered.
  For mistakes you see exactly where it went wrong, why, and how to avoid it next time,
  plus a short summary and the model solutions.
- **Weak spots:** concepts you got wrong are tracked per subject and, if enabled,
  added as extra instructions to the Teaching, Probe and Practice agents. The original
  prompts stay unchanged. You can reset the list per subject.
- **Mistakes & flashcards:** all mistakes in one list, turnable into flashcards.
- **Markdown export (optional):** results and a weak spot summary are written into the
  subject folder, handy for notes apps.

Generated exams, grading and feedback are written in the language of your course material.

## Requirements

- LearnHarness 0.8.0 or newer, with Community plugins allowed.
- A model configured in the **Strong** slot (or chosen in the plugin settings).
  For grading handwriting, use a model with good image understanding.
- Creating and grading exams sends your material and answers to that model and uses
  its quota or costs money. A full exam with many handwritten pages is a large request.

## Folder setup

Exam Trainer reads your PDFs from one folder on your computer, with one subfolder per
subject.

1. Create a folder, for example `Exams`, anywhere you like.
2. Inside it, create one subfolder per subject. The subfolder's name is shown as the
   subject name.
3. Put the PDFs of that subject into its subfolder:
   - **Past exams:** any PDF, named however you like (e.g. `HS 2024.pdf`).
   - **Model solution of a past exam (optional):** same name as the exam plus
     `_solution`, `_Loesung` or `_Lösung` (e.g. `HS 2024_solution.pdf`).
   - **Lecture notes (optional):** a PDF whose name contains `notes`, `script`,
     `Skript`, `lecture` or `Vorlesung` (e.g. `Lecture notes.pdf`).
4. In LearnHarness, open **Settings → Community plugins → Exam Trainer** and choose the
   `Exams` folder (on macOS with **Choose folder …**, elsewhere type the path).

Example:

```text
Exams/
  Calculus/
    HS 2023.pdf
    HS 2023_solution.pdf
    HS 2024.pdf
    Lecture notes.pdf
  Mechanics/
    Exam 2022.pdf
    Script Mechanics.pdf
```

Here Calculus has two past exams (one with a solution) and lecture notes. PDFs may also
sit in sub-subfolders (up to two levels). If Markdown export is on, the plugin adds
`Results/`, `Flashcards/` and `Weak spots.md` to each subject folder; it ignores these
when looking for exams.

## Installation

### From the catalog

Once listed, find **Exam Trainer** in **Settings → Community plugins → Browse**,
install it and enable it.

### Manually

1. Download `exam-trainer-<version>.zip` from the
   [latest release](../../releases/latest).
2. Create the folder `<LearnHarness data>/plugins/exam-trainer/dist/` and unpack the
   ZIP **into `dist/`** so that `dist/manifest.json` exists. You can open the plugins
   folder with the folder button next to **Installed plugins** in
   **Settings → Community plugins**.
3. Refresh the plugin list, enable Exam Trainer and restart LearnHarness.

To update, replace only the contents of `dist/`. Your attempts and settings live in
the sibling `data/` folder and are kept.

## Using it

1. Open **Exam Trainer** from the sidebar.
2. Pick subject and mode.
   - **Solve a real past exam:** choose the exam and the page where the tasks start.
   - **Generate a new exam:** choose Mini or Full, an optional topic focus, the lecture
     notes (optionally a page range) and up to 3 past exams as templates. **+ Add**
     opens a searchable list grouped by the semester in the file name ("HS 2024",
     "FS25", "2023"). Under **More options**, **Notes for this subject** is saved per
     subject and used every time, e.g. "There is only one sample exam, use the
     exercise sheets as templates too".
3. Work through the tasks in any order and click **Submit** at the end. Grading runs in
   the background; you can leave the view meanwhile.
4. Review the results and model solutions, and turn mistakes into flashcards.

While an exam is being created or graded, a progress view shows what the model is doing
(reading and planning, then each task as it is written or checked) and the time left,
learned from your previous runs per subject.

## The drawing sheet

Every task has a drawing sheet for handwritten solutions. In a real past exam you write
directly on the exam page; in a generated exam the task is on the left and an endless
blank sheet on the right (**◂ Hide task** or `Mod+Shift+S` gives the sheet the full width).

**Tools** (toolbar above the sheet)

| Tool | What it does |
| --- | --- |
| Pen | Pressure-sensitive with a stylus (Apple Pencil via Sidecar, graphics tablets). Colour dots: auto (follows the sheet), red, blue, green, orange. |
| Eraser | Removes whole strokes. The eraser end of a stylus works too. |
| Hand | Moves the view. Also: right mouse button, or two fingers on a trackpad. |
| Move image | Drag an image to move it, drag a corner to resize it. |
| Insert image | Adds a picture from a file. Pasting (`Mod+V`) and drag and drop work as well. |
| Insert task figure | Puts the task's figure on the sheet to draw into it. Done automatically the first time you open a task with a figure. |
| Invert image | Swaps black and white of the selected (or last) image, handy on a dark sheet. |
| Dark / Light sheet | Switches the sheet's background. |
| − / 100 % / + | Zoom from 25 % to 400 %. Pinching and `Mod` + scroll zoom as well. |
| Undo, Clear | Undo the last step, or empty the sheet. |

Fingers on a touch screen never draw, so your hand can rest on the screen.
Need more space? **+ Extra sheet** adds another blank sheet. You can also type an answer
in **Typed answer** or add **photos** of a solution written on paper; all of it is graded
together.

**Shortcuts** (change them under **Settings → Keyboard**)

| Action | Default |
| --- | --- |
| Undo | `Mod+Z` |
| Pen / eraser | `Mod+Shift+E` |
| Hand tool | `Mod+Shift+A` |
| Hide / show task | `Mod+Shift+S` |

`Mod` is Cmd on macOS and Ctrl elsewhere.

## Mistakes and flashcards

**Mistakes & flashcards** (start page) lists every wrong task with its concept and how to
avoid it. **Make card …** adds one to the Flashcards plugin (experimental: uses an
internal interface that an app update may break). **Mistakes as flashcard file** on the
results page writes a file for Flashcards' **Generate from file…**. Saved Mistracker
entries appear in the list too.

## Building from source

```sh
npm ci
npm run build
```

The build writes the installable package to `dist/`. To package a release, zip the
**contents** of `dist/` (not the folder itself).

## Data and privacy

All attempts, drawings, photos and settings are stored locally in the plugin's data
folder. Nothing leaves your computer except the model requests you start by creating
or grading an exam, which go to the model provider configured in LearnHarness.

For troubleshooting, each generation and grading run writes a log to `data/logs/`
(timings, reply length, the model's raw answer and why a draft was rejected, plus the
first part of the prompt text). Only the last 30 runs are kept, and they never leave
your computer unless you share them yourself.

## License

AGPL-3.0-only. See [`LICENSE`](LICENSE) and [`THIRD-PARTY.md`](THIRD-PARTY.md).
