import {cleanQuestion, type Question} from '../src/app/activity-content';
import type {Format,FormatSpec} from '../src/app/question-formats';

const img = 'https://drive.google.com/file/d/fixture-image-1234/view';
const ink = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvZxAAAAABJRU5ErkJggg==';
const items = ['甲','乙','丙'];
const columns = ['第一','第二','第三'];
const cases: [Format, Partial<FormatSpec>, string[], string?][] = [
  ['multi',{items,min:1,max:2,partial:true},['1,3'],'1,3'],
  ['binary',{},['2'],'2'],
  ['picture',{items,media:[img,img,img]},['3'],'3'],
  ['short',{},['ＤＮＡ'],'DNA|核酸'],
  ['essay',{},['說明研究設計的限制。']],
  ['fill',{},['甲','丙'],'甲|乙\n丙'],
  ['numeric',{unit:'mg',tolerance:5,relative:true},['1.05e2'],'100'],
  ['cloud',{},['代謝','細胞']],
  ['scale',{items},['2']],
  ['matrix',{items,columns,multiple:true},['1,2','2','3'],'1,2\n2\n3'],
  ['allocation',{items},['25','25','50']],
  ['order',{items},['3','1','2'],'3,1,2'],
  ['matching',{items,columns},['3','2','1'],'3\n2\n1'],
  ['classify',{items,columns},['2','2','1'],'2\n2\n1'],
  ['hotspot',{limit:2},['25,30','75,60'],'10,10 40,40\n50,50 100,50 75,100'],
  ['annotate',{anchors:['10,10','70,40']},['甲','乙'],'甲\n乙'],
  ['drawing',{},[ink]],
  ['code',{language:'R',starter:'x <- ___'},['x <- 3']],
  ['author',{},['single','題目','2','解析','甲','乙']]
];
export const specimens = cases.map(([kind,spec,answer,correct],i) => {
  const input:Question = {kind, seconds:0, prompt:kind === 'fill' ? '___ 及 ___' : kind, spec:{version:1,...spec},
    notes:{instructions:'教學機密'}, ...(correct ? {correct,points:10} : {manualPoints:5}),
    ...(['annotate','hotspot'].includes(kind) ? {image:img} : {})};
  return {id:(100+i).toString(16).padStart(32,'0'),question: cleanQuestion(input), value:JSON.stringify(answer)};
});
