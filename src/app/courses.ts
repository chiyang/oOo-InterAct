import {get, onValue, ref, set, runTransaction, type Database, type Unsubscribe} from 'firebase/database';
import {databaseRoot} from './config';

export interface Course {
  name: string;
  instructions?: string;
}

export type Courses = Record<string, Course>;
export const newCourseChoice = 'new';
export const courseNameMaxLength = 100;
const path = databaseRoot + '/courses';

export function watchCourses(db: Database, receive: (courses: Courses) => void, error: (reason: Error) => void): Unsubscribe {
  return onValue(ref(db, path), snapshot => receive(snapshot.val() ?? {}), error);
}

export async function findCourse(db: Database, id: string): Promise<Course | null> {
  return (await get(ref(db, path + '/' + id))).val();
}

export async function saveCourse(db: Database, name: string): Promise<string> {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > courseNameMaxLength) throw new Error('請輸入 1 至 100 個字元的課程名稱。');
  const key = new TextEncoder().encode(trimmed.normalize('NFKC').toLowerCase());
  const hash = await crypto.subtle.digest('SHA-256', key);
  const id = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const course = ref(db, path + '/' + id);
  await runTransaction(course, current => current ? undefined : {name: trimmed}, {applyLocally: false});
  return id;
}

export function setCourseInstructions(db: Database,id: string, text: string) {
  return set(ref(db,path+'/'+id+'/instructions'),text.trim() || null);
}
