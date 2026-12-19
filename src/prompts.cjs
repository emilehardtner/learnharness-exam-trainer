'use strict';
// All model-facing text of the Exam Trainer lives here.

const fail = message => { throw new Error(message); };

const languageRule = 'Write all learner-facing text (titles, task statements, solutions, feedback, concept names) in the language of the provided course material. If the material gives no clear language, write in English.';

exports.teachingHeader = [
  'Exam Trainer: results from the learner\'s practice exams (written under exam conditions, without help).',
  'These weak spots are confirmed. If the current topic touches one of them, probe it specifically,',
  'briefly explain the cause, and include a matching exercise in Practice. Do not mention any of this if it does not fit the topic.',
].join(' ');

const mathRules = [
  'Write formulas in LaTeX with $...$ (inline) and $$...$$ (display).',
  'IMPORTANT: Do NOT use square brackets [ ] inside formulas. Write \\lbrack and \\rbrack instead (e.g. half-open interval $\\lbrack 0,1)$), otherwise rendering breaks.',
  'Use exactly the notation of the lecture notes and past exams.',
].join('\n');

exports.generationSystem = [
  'You are an experienced exam author and write practice exams for a university student.',
  'The exam should feel like a real exam: same level, same style, same task types and same kind of figures as the past exams.',
  'The lecture notes are the main source for content and notation. Do not invent content that does not appear in the lecture notes or past exams.',
  'Do not copy a task 1:1 from the past exams. Change numbers, geometry, question or combination so that a new, equivalent task results.',
  languageRule,
  mathRules,
  '',
  'Figures: if a task needs a figure (truss, beam, supports, forces, circuit, graph, geometry), provide it in the field "figure_svg" as a standalone SVG:',
  '- <svg xmlns="http://www.w3.org/2000/svg" viewBox="..."> with a white background rectangle, black lines, readable labels (font-family sans-serif, at least 14px), arrowheads via <marker>.',
  '- Technical drawing style as in the past exams: support symbols, dimensions, named force arrows, coordinate system if needed.',
  '- No <script>, no external images, no external fonts. Dimensions must match the task statement.',
  'Figure first, then the task: the task statement refers to the labels in the figure.',
  '',
  'Reply only with a JSON object (no explanation before or after) in this format:',
  '{',
  '  "title": "short title, e.g. Practice exam statics",',
  '  "duration_minutes": 45,',
  '  "tasks": [',
  '    {',
  '      "number": "Task 1 (in the material\'s language)",',
  '      "title": "short title",',
  '      "type": "calculation" or "mc",',
  '      "statement": "Markdown with LaTeX, subtasks as a), b), ...",',
  '      "figure_svg": "<svg ...>...</svg>" or null,',
  '      "options": ["only for mc: answer options as Markdown"],',
  '      "correct": [indices of the correct options starting at 0, only for mc],',
  '      "solution": "complete model solution in Markdown with all important intermediate steps and final results per subtask",',
  '      "concepts": ["1-3 short concept names, e.g. method of joints"]',
  '    }',
  '  ]',
  '}',
].join('\n');

exports.generationRequest = input => {
  const parts = [];
  parts.push(`Subject: ${input.subject}`);
  parts.push(input.size === 'mini'
    ? `Create a mini exam for about ${input.durationMin || 45} minutes: 3 to 4 tasks with at most 4 subtasks each, mixed like the past exams (calculation tasks and, if the past exams have them, multiple choice).`
    : `Create a full exam for about ${input.durationMin || 180} minutes with the same number and kind of tasks as a typical past exam.`);
  parts.push(`Workload: a well-prepared student must be able to finish the whole exam by hand within ${input.durationMin || (input.size === 'mini' ? 45 : 180)} minutes, including checking. Estimate the time for every subtask and cut subtasks rather than exceed the time.`);
  if (input.topics) parts.push(`Topic focus (chosen by the student): ${input.topics}`);
  else parts.push('No topic focus: cover the whole material. Spread the tasks over different chapters of the lecture notes and templates (early, middle and late topics), not only the latest or most prominent ones. The provided templates show style and level, not the only allowed topics.');
  if (input.notes) parts.push(`\n===== SPECIAL NOTES FOR THIS SUBJECT (written by the student) =====\n${input.notes}\n===== END OF NOTES =====\nFollow these notes. Where they conflict with the general rules above (for example about which material shows the typical exam style, task count or task types), the notes take priority. The JSON format stays the same.`);
  if (input.previousExams && input.previousExams.length) {
    parts.push(`\n===== EARLIER PRACTICE EXAMS OF THIS STUDENT (already done, newest first) =====\n${input.previousExams.map((e, i) => `--- Earlier exam ${i + 1}: ${e.title} ---\n${e.tasks.join('\n')}`).join('\n\n')}\n===== END OF EARLIER EXAMS =====\nThe new exam must be clearly different from these: no task that is the same or only has changed numbers, other matrices/examples, and a different selection or weighting of topics where the material allows it. Topics that already came up may appear again, but with a different kind of question.`);
  }
  for (const exam of input.examTexts) parts.push(`\n===== PAST EXAM: ${exam.name} (text extracted from the PDF, formulas/figures may be garbled) =====\n${exam.text}`);
  for (const sol of input.solutionTexts) parts.push(`\n===== MODEL SOLUTION FOR ${sol.name} =====\n${sol.text}`);
  if (input.scriptText) parts.push(`\n===== LECTURE NOTES${input.scriptName ? `: ${input.scriptName}` : ''} (excerpt) =====\n${input.scriptText}`);
  parts.push('\nNow create the exam as JSON.');
  return parts.join('\n');
};

const countSubtasks = text => (String(text).match(/(^|\n)\s*(\*\*)?\(?[a-h]\)/g) || []).length;
exports.validateExam = (exam, size) => {
  if (!exam || typeof exam !== 'object') fail('Not an object.');
  if (!Array.isArray(exam.tasks) || !exam.tasks.length) fail('"tasks" is missing or empty.');
  if (size === 'mini') {
    if (exam.tasks.length > 4) fail(`A mini exam has 3 to 4 tasks, you wrote ${exam.tasks.length}. Keep the best 3-4.`);
    const heavy = exam.tasks.findIndex(t => t && countSubtasks(t.statement) > 4);
    if (heavy >= 0) fail(`Task ${heavy + 1} has more than 4 subtasks; a mini exam allows at most 4 per task.`);
  }
  if (exam.tasks.length > 20) fail('Too many tasks (max. 20).');
  exam.tasks.forEach((t, i) => {
    const where = `Task ${i + 1}`;
    if (!t || typeof t !== 'object') fail(`${where}: not an object.`);
    if (!['calculation', 'mc'].includes(t.type)) fail(`${where}: "type" must be "calculation" or "mc".`);
    if (typeof t.statement !== 'string' || !t.statement.trim()) fail(`${where}: "statement" is missing.`);
    if (typeof t.solution !== 'string' || !t.solution.trim()) fail(`${where}: "solution" is missing.`);
    if (t.type === 'mc') {
      if (!Array.isArray(t.options) || t.options.length < 2) fail(`${where}: MC needs at least 2 options.`);
      if (!Array.isArray(t.correct) || !t.correct.length || t.correct.some(k => !Number.isInteger(k) || k < 0 || k >= t.options.length)) fail(`${where}: "correct" must contain valid option indices.`);
    }
    if (t.figure_svg != null && t.figure_svg !== '') {
      if (typeof t.figure_svg !== 'string' || !/^\s*<svg[\s>]/i.test(t.figure_svg)) fail(`${where}: figure_svg must start with <svg or be null.`);
      if (/<script|\son[a-z]+\s*=|<foreignObject/i.test(t.figure_svg)) fail(`${where}: figure_svg must not contain scripts, event handlers or foreignObject.`);
    } else t.figure_svg = null;
    if (!Array.isArray(t.concepts)) t.concepts = [];
    t.number = typeof t.number === 'string' && t.number.trim() ? t.number.trim() : `Task ${i + 1}`;
  });
};

exports.gradingSystem = [
  'You grade a student\'s practice exam that was written under exam conditions.',
  'There are NO points. Rate every subtask (e.g. "Task 2b") separately with exactly one status: "correct", "wrong" or "unanswered".',
  'Rules:',
  '- Compare with the model solution. A different but correct approach is correct.',
  '- The working counts: a correct final result with a wrong derivation is "wrong".',
  '- For "wrong", state in "error_location" EXACTLY where the first mistake happens (step/line, with a short quote of that spot from the student\'s solution), and in "explanation" briefly what would have been right there and why.',
  '- Follow-up errors: mark only the original mistake. If the student then continues consistently and correctly, the later subtask is "correct" with a note in the explanation that it is a follow-up error from the earlier one.',
  '- Illegible handwriting: say so honestly in "error_location" instead of guessing.',
  '- For "correct", leave "error_location" empty and keep "explanation" to at most one short sentence (or empty).',
  '- "concepts": 1-3 short concept names that the subtask tests (for mistakes: the concept where it failed). Use consistent names across the whole exam.',
  '- For "wrong", additionally, in the style of a mistake journal:',
  '  "cause": exactly one of these values: "Misconception" (misunderstood the idea itself), "Mix-up" (used a similar but wrong idea), "Never learned" (fact/formula/method never learned), "Forgot" (learned but could not recall), "Didn\'t apply" (knew it but did not recognize it was needed here), "Wrong steps" (procedure/steps carried out wrongly), "Better method" (cumbersome approach, a better one exists), "Careless" (pure calculation or careless slip).',
  '  "why": 1 sentence on why this probably happened.',
  '  "how_to_avoid": 1 concrete sentence on what to keep in mind next time.',
  '- Address the student directly ("you").',
  languageRule,
  mathRules,
].join('\n');

exports.CAUSES = ['Misconception', 'Mix-up', 'Never learned', 'Forgot', "Didn't apply", 'Wrong steps', 'Better method', 'Careless'];

const timeLine = a => (a.durationMin
  ? `Time limit was ${a.durationMin} minutes${a.usedMinutes != null ? `, used: ${a.usedMinutes} minutes` : ''}.`
  : 'Written without a time limit.');

exports.gradingIntroReal = a => [
  `Subject: ${a.subject}. Exam: ${a.title}.`,
  timeLine(a),
  'The student wrote and drew directly on the original exam pages (their entries are coloured handwriting over the printed text).',
  'There may also be typed answers, extra sheets and photos of paper solutions. Determine the tasks and subtasks yourself from the exam.',
  'You recognize multiple-choice answers by ticked/marked options or by typed answers.',
].join('\n');

exports.gradingIntroGenerated = a => [
  `Subject: ${a.subject}. Exam: ${a.title}.`,
  timeLine(a),
  'Below are all tasks with model solution and the student\'s answers (typed, handwritten as an image and/or as a photo).',
].join('\n');

exports.gradingOutput = [
  '',
  'Reply only with a JSON object in this format:',
  '{',
  '  "tasks": [',
  '    { "task": "Task 1a", "status": "correct" | "wrong" | "unanswered", "error_location": "", "explanation": "", "concepts": ["..."], "cause": "", "why": "", "how_to_avoid": "" }',
  '  ],',
  '  "summary": "3-5 sentences: what is solid, what is not, which pattern is behind the mistakes, what to practise next."',
  '}',
].join('\n');

exports.validateGrading = g => {
  if (!g || typeof g !== 'object') fail('Not an object.');
  if (!Array.isArray(g.tasks) || !g.tasks.length) fail('"tasks" is missing or empty.');
  g.tasks = g.tasks.map((t, i) => {
    if (!t || typeof t !== 'object') fail(`Entry ${i + 1}: not an object.`);
    if (!['correct', 'wrong', 'unanswered'].includes(t.status)) fail(`Entry ${i + 1}: status must be "correct", "wrong" or "unanswered".`);
    const wrong = t.status === 'wrong';
    return {
      task: String(t.task || `Task ${i + 1}`),
      status: t.status,
      errorLocation: t.error_location ? String(t.error_location) : '',
      explanation: t.explanation ? String(t.explanation) : '',
      concepts: Array.isArray(t.concepts) ? t.concepts.map(String).filter(Boolean).slice(0, 3) : [],
      cause: wrong && exports.CAUSES.includes(t.cause) ? t.cause : (wrong ? 'Wrong steps' : ''),
      why: wrong && t.why ? String(t.why) : '',
      howToAvoid: wrong && t.how_to_avoid ? String(t.how_to_avoid) : '',
    };
  });
  g.summary = g.summary ? String(g.summary) : '';
};

// ---------- flashcards from mistakes ----------
exports.cardsSystem = [
  'You create flashcards from the mistakes a student made in a practice exam.',
  'Include ONLY knowledge and understanding mistakes: wrong or missing definition, formula, theorem, condition, sign convention, wrongly chosen method, misunderstanding of a concept.',
  'Leave out pure calculation and careless mistakes (sign lost while rearranging, forgotten factor, typo, copying error). If a mistake is both, take only the knowledge part.',
  'Each card tests a single fact that one has to know by heart or recognize immediately. No complete calculation tasks as cards.',
  'Notation exactly as in the task or model solution. Formulas in LaTeX with $...$; use \\lbrack and \\rbrack instead of square brackets.',
  'Write the cards in the language of the exam.',
].join('\n');
exports.cardsRequest = (attempt, tasksText) => [
  `Subject: ${attempt.subject}. Exam: ${attempt.title}.`,
  '',
  'Wrongly solved tasks with grading:',
  '',
  tasksText,
  '',
  'Reply only with JSON in this format (empty array if there were only calculation mistakes):',
  '{ "facts": [ { "name": "short title", "statement": "the correct fact in 1-2 sentences", "cards": [ { "question": "...", "answer": "..." } ] } ] }',
  'At most 12 facts, 1-2 cards each.',
].join('\n');
exports.validateCards = r => {
  if (!r || typeof r !== 'object' || !Array.isArray(r.facts)) fail('"facts" is missing.');
  r.facts = r.facts.slice(0, 12).map((f, i) => {
    if (!f || typeof f.name !== 'string' || typeof f.statement !== 'string' || !Array.isArray(f.cards) || !f.cards.length) fail(`Fact ${i + 1} is incomplete.`);
    const cards = f.cards.filter(k => k && typeof k.question === 'string' && k.question.trim() && typeof k.answer === 'string' && k.answer.trim()).slice(0, 3);
    if (!cards.length) fail(`Fact ${i + 1} has no valid card.`);
    return { name: f.name.trim(), statement: f.statement.trim(), cards };
  });
};

// ---------- records from v0.1/v0.2 (German field names) ----------
const STATUS_V1 = { richtig: 'correct', falsch: 'wrong', 'nicht bearbeitet': 'unanswered' };
exports.upgradeAttempt = a => {
  if (!a || typeof a !== 'object') return a;
  const e = a.exam;
  if (e && Array.isArray(e.aufgaben) && !Array.isArray(e.tasks)) {
    a.exam = {
      title: e.titel || '', duration_minutes: e.dauer_minuten,
      tasks: e.aufgaben.map(t => ({
        number: t.nummer, title: t.titel || '', type: t.typ === 'mc' ? 'mc' : 'calculation', statement: t.aufgabenstellung || '',
        figure_svg: t.skizze_svg || null, options: t.optionen, correct: t.korrekt, solution: t.loesung || '', concepts: t.konzepte || [],
      })),
    };
  }
  const g = a.grading;
  if (g && Array.isArray(g.tasks) && g.tasks.some(t => t && ('aufgabe' in t || t.status in STATUS_V1))) {
    a.grading = {
      summary: g.summary != null ? g.summary : (g.zusammenfassung || ''),
      tasks: g.tasks.map(t => ({
        task: t.task || t.aufgabe || '', status: STATUS_V1[t.status] || t.status, errorLocation: t.errorLocation || t.fehlerstelle || '',
        explanation: t.explanation || t.erklaerung || '', concepts: t.concepts || t.konzepte || [], cause: t.cause || t.ursache || '',
        why: t.why || t.warum || '', howToAvoid: t.howToAvoid || t.vermeiden || '',
      })),
    };
  } else if (g && g.zusammenfassung != null && g.summary == null) { g.summary = g.zusammenfassung; delete g.zusammenfassung; }
  return a;
};
