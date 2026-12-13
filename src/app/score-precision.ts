export const scoreSteps = [1, 0.5, 0.1, 0.01] as const;
export type ScoreStep = typeof scoreSteps[number];

export function precisionLabel(step: ScoreStep = 1) {
  return step === 1 ? '整數' : step === 0.5 ? '每 0.5 分' : step === 0.1 ? '小數點一位' : '小數點兩位';
}

export function scoreInstruction(maximum: number, step: ScoreStep = 1) {
  return 'score 為 0 到 ' + maximum + ' 的' + (step === 1 ? '整數' : '數值，以 ' + step + ' 分為單位') + '。';
}

// Check the round trip instead of taking a floating-point remainder (e.g. 0.29 * 100).
export function validScore(score: unknown, maximum: number, step: ScoreStep = 1): score is number {
  if (typeof score !== 'number' || score < 0 || score > maximum || !scoreSteps.includes(step)) return false;
  const scale = 1 / step;
  return Math.round(score * scale) / scale === score;
}
