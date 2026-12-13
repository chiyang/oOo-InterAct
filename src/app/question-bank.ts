import {equalTo, get, onValue, orderByChild, query, ref, set, update, type Database} from 'firebase/database';
import {
  bankPath, cleanName, cleanQuestion, maxSetQuestions, newActivityId, type BankQuestion, type Question, type QuestionBank, type QuestionSet
} from './activity-content';

export function watchBank(db: Database, receive: (bank: QuestionBank) => void, error: (reason: Error) => void) {
  return onValue(ref(db, bankPath), snapshot => receive(snapshot.val() ?? {}), error);
}

export function watchQuestionSets(db: Database, receive: (sets: Record<string, QuestionSet>) => void, error: (reason: Error) => void) {
  return onValue(ref(db, bankPath + '/sets'), snapshot => receive(snapshot.val() ?? {}), error);
}

export async function saveCategory(db: Database, name: string, id = newActivityId(), instructions = ''): Promise<string> {
  await set(ref(db, bankPath + '/categories/' + id), {name: cleanName(name), ...(instructions.trim() ? {instructions:instructions.trim()} : {})});
  return id;
}

export async function saveBankQuestion(db: Database, question: BankQuestion, id = newActivityId()): Promise<void> {
  await set(ref(db, bankPath + '/questions/' + id), {...cleanQuestion(question), categoryId: question.categoryId});
}

export async function moveBankQuestion(db: Database, id: string, categoryId: string) {
  await set(ref(db, bankPath + '/questions/' + id + '/categoryId'), categoryId);
}

export async function deleteBankQuestion(db: Database, id: string, expected: QuestionBank) {
  const bank: QuestionBank = (await get(ref(db, bankPath))).val() ?? {};
  const related = (value: QuestionBank) => Object.entries(value.sets ?? {}).filter(([, set]) => set.questionIds.includes(id));
  if (!bank.questions?.[id] || comparable(bank.questions[id]) !== comparable(expected.questions![id]) ||
    JSON.stringify(related(bank)) !== JSON.stringify(related(expected))) {
    throw new Error('題目或題組已變更，請重新確認。');
  }
  const changes: Record<string, unknown> = {['questions/' + id]: null};
  for (const [key, set] of related(bank)) {
    const remaining = set.questionIds.filter(key => key !== id);
    changes['sets/' + key] = remaining.length ? {...set, questionIds: remaining} : null;
  }
  await update(ref(db, bankPath), changes);
}

export async function bankCategories(db: Database) {
  const categories: QuestionBank['categories'] = (await get(ref(db, bankPath + '/categories'))).val();
  return Object.entries(categories ?? {}).map(([id, {name}]) => ({id, name}))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-TW'));
}

// A new course and category will supply their own instructions when this question is used again.
function reusableQuestion(source: Question) {
  const {courseInstructions, categoryInstructions, ...notes} = source.notes ?? {};
  return cleanQuestion({...source, notes});
}

// Firebase may return the same fields in a different order. The order of array items is significant.
function comparable(question: Question) {
  return JSON.stringify(question, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

export async function addRoomQuestionToBank(db: Database, source: Question, target: {id: string} | {name: string}) {
  const question = reusableQuestion(source);
  const id = newActivityId();
  if (!('id' in target)) {
    const categoryId = newActivityId();
    await update(ref(db, bankPath), {
      ['categories/' + categoryId]: {name: cleanName(target.name)},
      ['questions/' + id]: {...question, categoryId}
    });
  } else {
    const category = query(ref(db, bankPath + '/questions'), orderByChild('categoryId'), equalTo(target.id));
    const questions: QuestionBank['questions'] = (await get(category)).val();
    const content = comparable(question);
    for (const stored of Object.values(questions ?? {})) {
      if (stored.kind !== question.kind || stored.prompt !== question.prompt) continue;
      const {categoryId, ...existing} = stored;
      if (comparable(existing) === content) return false;
    }
    await saveBankQuestion(db, {...question, categoryId: target.id}, id);
  }
  return true;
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

// Store reusable question content only. An optional set references these same IDs in submission order.
export async function collectQuestions(db:Database, sources:Question[], category:{id:string}|{name:string},
  group?:{id:string}|{name:string}) {
  if (!sources.length) throw new Error('還沒有可收錄的題目。');
  const bank:QuestionBank = (await get(ref(db,bankPath))).val() ?? {};
  const changes:Record<string,unknown> = {};
  const categoryId = 'id' in category ? category.id : newActivityId();
  if ('name' in category) changes['categories/'+categoryId] = {name:cleanName(category.name)};
  else if (!bank.categories?.[categoryId]) throw new Error('請重新選擇題庫分類。');
  const index = new Map<string,string>();
  for (const [id,{categoryId:parent,...question}] of Object.entries(bank.questions ?? {})) {
    if (parent===categoryId) index.set(comparable(question),id);
  }
  const selected = new Set<string>();
  let added = 0;
  for (const source of sources) {
    const question = reusableQuestion(source), key = comparable(question);
    let id = index.get(key);
    if (!id) {
      id = newActivityId();
      index.set(key,id);
      changes['questions/'+id] = {...question,categoryId};
      added++;
    }
    selected.add(id);
  }
  let groups = 0;
  if (group && 'id' in group) {
    const current = bank.sets?.[group.id];
    if (!current) throw new Error('請重新選擇題組。');
    const questionIds = [...new Set([...current.questionIds,...selected])];
    if (questionIds.length > maxSetQuestions) throw new Error('此題組會超過 60 題，請改為新增題組。');
    if (questionIds.length > current.questionIds.length) changes['sets/'+group.id+'/questionIds'] = questionIds;
    groups = 1;
  } else if (group) {
    const name = cleanName(group.name), ids = [...selected];
    for (let i=0; i<ids.length; i+=maxSetQuestions) {
      groups++;
      changes['sets/'+newActivityId()] = {
        name:ids.length>maxSetQuestions ? name.slice(0,88)+' ('+groups+')' : name,
        questionIds:ids.slice(i,i+maxSetQuestions)
      };
    }
  }
  if (Object.keys(changes).length) await update(ref(db,bankPath),changes);
  return {added,groups,count:selected.size};
}
