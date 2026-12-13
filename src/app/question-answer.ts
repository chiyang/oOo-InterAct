import {optionKeys, optionLabel, questionType, type Question, type QuestionType} from './activity-content';
import {keyText, referenceText, validRegions, type TeachingNotes} from './question-formats';

// The editor keeps one answer. Only an automatic key belongs in the grading fields.
export function answerChoices(kind:QuestionType, options:string[]) {
  if (kind==='binary') return [{id:'1',label:'正確'},{id:'2',label:'錯誤'}];
  if (kind!=='single') return [];
  return options.map((option,i)=>({id:optionKeys[i],label:optionKeys[i].toUpperCase()+'. '+option.trim()}));
}

export function matchChoice(kind:QuestionType, options:string[], text:string) {
  const choices=answerChoices(kind,options);
  const value=text.trim();
  const exact=choices.find(c=>c.label===value) ?? choices.find(c=>c.id===value.toLowerCase());
  if (exact) return exact.id;
  const matches=choices.filter((_,i)=>options[i]?.trim()===value);
  return matches.length===1 ? matches[0].id : undefined;
}

export function editAnswer(q?: Question) {
  const {reference='',...notes} = q?.notes ?? {};
  if (!q) return {key:'',notes};
  if (q.correct) {
    // Older questions could have a second, independently private answer. Keep distinct
    // prose in teacher notes when editing, never merge it into the published key.
    const same = [q.correct,keyText(q,q.correct),optionLabel(q,q.correct)].includes(reference.trim()) ||
      referenceText(q,reference)===keyText(q,q.correct);
    if (reference.trim() && !same && reference!==notes.explanation) {
      notes.explanation=[notes.explanation,reference].filter(Boolean).join('\n\n');
    }
    return {key:q.correct,notes};
  }
  if (!reference) return {key:'',notes};
  const kind=questionType(q.kind);
  if (kind==='single' || kind==='binary') {
    const key=matchChoice(kind,Object.values(q.options ?? {}),reference);
    return key ? {key,notes} : {key:'',custom:reference,notes};
  }
  if (q.kind==='hotspot' && !validRegions(reference,q.spec?.limit ?? 1)) return {key:'',custom:reference,notes};
  return {key:reference,notes};
}

export function answerFields(kind:QuestionType, auto:boolean, key:string, options:string[],
  notes:TeachingNotes, share:boolean, custom?:string):Pick<Question,'correct'|'notes'|'shareReference'> {
  if ((notes.explanation?.length ?? 0)>4000) throw new Error('請將進階設定中的答案解析縮短至 4,000 字以內。');
  if (kind==='checkin') return {notes};
  if (auto) {
    if (!key.trim()) throw new Error(kind==='single' || kind==='binary' ? '請選擇標準答案。' : '請先設定標準答案。');
    return {correct:key,notes};
  }
  const reference=custom ?? answerChoices(kind,options).find(c=>c.id===key)?.label ?? key;
  if (!reference.trim()) return {notes};
  if (reference.length>4000) throw new Error('參考答案請控制在 4,000 字以內。');
  return {notes:{...notes,reference},...(share ? {shareReference:true} : {})};
}
