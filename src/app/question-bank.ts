import {onValue, ref, set, type Database} from 'firebase/database';
import {
  bankPath, cleanName, cleanQuestion, maxSetQuestions, newActivityId, type BankQuestion, type QuestionBank, type QuestionSet
} from './activity-content';

export function watchBank(db: Database, receive: (bank: QuestionBank) => void, error: (reason: Error) => void) {
  return onValue(ref(db, bankPath), snapshot => receive(snapshot.val() ?? {}), error);
}

export function watchQuestionSets(db: Database, receive: (sets: Record<string, QuestionSet>) => void, error: (reason: Error) => void) {
  return onValue(ref(db, bankPath + '/sets'), snapshot => receive(snapshot.val() ?? {}), error);
}

export async function saveCategory(db: Database, name: string, id = newActivityId()): Promise<string> {
  await set(ref(db, bankPath + '/categories/' + id), {name: cleanName(name)});
  return id;
}

export async function saveBankQuestion(db: Database, question: BankQuestion, id = newActivityId()): Promise<void> {
  await set(ref(db, bankPath + '/questions/' + id), {...cleanQuestion(question), categoryId: question.categoryId});
}

export async function saveQuestionSet(db: Database, set: QuestionSet, id = newActivityId()): Promise<string> {
  const questionIds = [...new Set(set.questionIds)];
  if (!questionIds.length || questionIds.length > maxSetQuestions) throw new Error('題組請選擇 1 至 60 題。');
  await setValue(db, id, {name: cleanName(set.name), questionIds});
  return id;
}

async function setValue(db: Database, id: string, value: QuestionSet | null): Promise<void> {
  await set(ref(db, bankPath + '/sets/' + id), value);
}

export function deleteQuestionSet(db: Database, id: string): Promise<void> {
  return setValue(db, id, null);
}
