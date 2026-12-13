import type {Question} from './activity-content';

export const proposalKinds = {
  single:'單選題', multi:'多選題', binary:'是非題', short:'簡答題', essay:'申論題', numeric:'數值題'
};
export type ProposalKind = keyof typeof proposalKinds;

// Only these ordered text fields may cross from a reply into a teacher's question.
export function proposalProblem(fields:string[]) {
  const [kind,prompt,key,explanation,...items] = fields;
  if (fields.length < 4 || !Object.hasOwn(proposalKinds,kind)) return '請選擇題型。';
  if (!prompt.trim() || prompt.length > 1000) return '請填寫題目，最多 1,000 字。';
  if (key.length > 1000 || explanation.length > 2000) return '答案或解析過長。';
  if (kind === 'single' || kind === 'multi') {
    if (items.length < 2 || items.length > 8 || items.some(v=>!v.trim() || v.length > 180) ||
        new Set(items.map(v=>v.trim())).size !== items.length) return '請填寫 2 至 8 個不重複的選項。';
  } else if (items.length) return '請確認題型。';
  if (!key.trim()) return '';
  if (['single','multi','binary'].includes(kind)) {
    const ids = key.split(',');
    const max = kind === 'binary' ? 2 : items.length;
    if ((kind !== 'multi' && ids.length !== 1) || new Set(ids).size !== ids.length ||
        ids.some(id=>!/^[1-8]$/.test(id) || +id > max)) return '請確認正解選項。';
  }
  if (kind === 'numeric' && (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(key.trim()) ||
      Math.abs(Number(key)) > 1e300)) return '請輸入有效的數字。';
  if (kind === 'short' && (key.length > 300 || /[\r\n]/.test(key) || key.split('|').some(v=>!v.trim()))) return '請確認簡答題答案。';
  return '';
}

export function proposalQuestion(fields:string[]):Question {
  const problem = proposalProblem(fields);
  if (problem) throw new Error(problem);
  const [type,prompt,key,explanation,...items] = fields.map(v=>v.trim());
  const kind = type as ProposalKind;
  const id = (i:number)=>String.fromCharCode(97+i);
  const base = {prompt,seconds:0,notes:{
    ...(explanation ? {explanation} : {}),
    ...(kind==='essay' && key ? {reference:key} : {})
  }};
  if (kind==='single') {
    const options = Object.fromEntries(items.map((text,i)=>[id(i),text]));
    return {...base,options,kind:key?'quiz':'poll',...(key ? {correct:id(+key-1),points:1} : {})};
  }
  return {...base,kind,spec:{version:1,...(kind==='multi' ? {items,multiScoring:'proportional' as const} : {})},
    ...(key && kind!=='essay' ? {correct:key,points:1} : {})};
}

export function proposalText(fields:string[]) {
  const [kind,prompt,key,explanation,...items] = fields;
  const answer = kind==='binary' && key ? (key==='1' ? '正確' : '錯誤') : key;
  return [proposalKinds[kind as ProposalKind]+' · '+prompt,...items.map((v,i)=>(i+1)+'. '+v),
    answer && '答案　'+answer,explanation && '解析　'+explanation].filter(Boolean).join('\n');
}
