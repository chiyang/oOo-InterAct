import type {ActivityKind, Question} from './activity-content';
import type {QuestionReply} from './activity-session';
import {answerProblem, answerText, decodeFields, referenceText} from './question-formats';

export interface AssessmentOptions {
  classFeedback?: boolean;
  individualFeedback?: boolean;
  scoring?: boolean;
  directScore?: boolean;
}

export function assessmentCapabilities(kind: ActivityKind, hasReason: boolean, autoGraded: boolean) {
  const individual = ['short', 'essay', 'fill', 'numeric', 'picture', 'matching', 'classify', 'annotate', 'drawing', 'code', 'qa'];
  const byReason = ['poll', 'quiz', 'binary', 'allocation'];
  const byKey = ['matrix', 'order', 'hotspot'];
  return {
    classFeedback: kind !== 'checkin',
    individualFeedback: individual.includes(kind) || (hasReason && byReason.includes(kind)) ||
      (autoGraded && byKey.includes(kind)) || (kind === 'multi' && (autoGraded || hasReason)),
    scoring: !autoGraded && ['short', 'essay', 'fill', 'annotate', 'drawing', 'code', 'qa'].includes(kind)
  };
}

export function feedbackCapabilities(q: Question) {
  return assessmentCapabilities(q.kind, !!q.reason, !!q.correct);
}

export interface FeedbackChoices {
  classFeedback: boolean;
  individualFeedback: boolean;
  instructions: string;
}

export function withFeedbackChoices(source: Question, choices: FeedbackChoices): Question {
  if (choices.instructions.length > 4000) throw new Error('題目指示最多 4,000 字。');
  const ai = assessmentOptions(source, {
    ...source.ai, classFeedback: choices.classFeedback, individualFeedback: choices.individualFeedback
  });
  if (!ai) throw new Error('請選擇此題支援的點評方式。');
  return {...source, ai, notes:{...source.notes, instructions:choices.instructions.trim()}};
}

export function assessmentOptions(question: Question, requested: AssessmentOptions = {}): AssessmentOptions | undefined {
  const allowed = assessmentCapabilities(question.kind, !!question.reason, !!question.correct);
  const options: AssessmentOptions = {};
  if (allowed.classFeedback && requested.classFeedback) options.classFeedback = true;
  if (allowed.individualFeedback && requested.individualFeedback) options.individualFeedback = true;
  if (allowed.scoring && question.manualPoints && (requested.scoring || requested.directScore)) {
    options.scoring = true;
    if (requested.directScore === true) options.directScore = true;
  }
  return Object.keys(options).length ? options : undefined;
}

export function teachingInstructions(question: Question) {
  const notes = question.notes;
  return [
    {label: '課程 Instructions', text: notes?.courseInstructions},
    {label: '題庫 Instructions', text: notes?.categoryInstructions},
    {label: '題目 Instructions', text: notes?.instructions},
    {label: '學習目標', text: notes?.objective},
    {label: '參考答案或預期輸出', text: notes?.reference && referenceText(question,notes.reference)},
    {label: '答案解析', text: notes?.explanation},
    {label: '評分規準', text: notes?.rubric},
    {label: '常見迷思', text: notes?.misconceptions}
  ].filter(field => field.text?.trim());
}

// Use the same teacher-only materials for classroom and individual prompts.
export function assessmentMaterial(question: Question) {
  const images: {label: string; data: string; ink?: string[]; background?: string}[] = [
    ...(question.image ? [{label: question.kind === 'drawing' ? '繪圖底圖' : '題目圖片', data: question.image}] : []),
    ...Object.entries(question.optionImages ?? {}).map(([id, data]) => ({label: '選項 ' + id.toUpperCase(), data})),
    ...(question.spec?.media ?? []).map((data, i) => ({label: '選項 ' + (i + 1), data}))
  ];
  return {
    instructions: teachingInstructions(question),
    prompt: question.prompt,
    material: question.material,
    format: question.kind,
    choices: question.options ? Object.entries(question.options).map(([id, text]) => id.toUpperCase() + '. ' + text)
      : question.spec?.items?.map((text, index) => (index + 1) + '. ' + text),
    columns: question.spec?.columns ?? question.spec?.labels,
    anchors: question.spec?.anchors,
    language: question.spec?.language,
    starter: question.spec?.starter,
    images
  };
}

export function individualAssessment(question: Question, reply: QuestionReply) {
  const options = assessmentOptions(question, question.ai);
  if (!options?.individualFeedback && !options?.scoring) return null;
  const fields = decodeFields(reply.value);
  if (!reply.value.trim() || (question.spec && answerProblem(question, fields))) return null;
  const drawing = question.kind === 'drawing';
  const material = assessmentMaterial(question);
  if (drawing) material.images.push({label:'學員繪圖', data:fields[0], ink:fields, background:question.image});
  return {
    ...material,
    feedback: !!options.individualFeedback,
    scoreStep: question.scoreStep,
    maximum: options.scoring ? question.manualPoints : undefined,
    direct: !!options.directScore,
    answer: drawing ? undefined : answerText(question, reply.value),
    reason: reply.reason, other: reply.other, confidence: reply.confidence, confidenceScale: question.confidence
  };
}
