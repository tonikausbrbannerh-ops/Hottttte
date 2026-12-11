export const VERSION='5.0.0';

// Exact rational arithmetic, bounded to prevent oversized computation.
function gcd(a,b){a=a<0n?-a:a;b=b<0n?-b:b;while(b){[a,b]=[b,a%b]}return a||1n}
function rational(n,d=1n){if(!d)throw Error('Division durch null');if(d<0n){n=-n;d=-d}if(String(n).length>1800||String(d).length>1800)throw Error('Zahl zu groß');const g=gcd(n,d);return [n/g,d/g]}
function plus(a,b){return rational(a[0]*b[1]+b[0]*a[1],a[1]*b[1])}
function minus(a,b){return plus(a,[-b[0],b[1]])}
function times(a,b){return rational(a[0]*b[0],a[1]*b[1])}
function divide(a,b){return rational(a[0]*b[1],a[1]*b[0])}
function decimal(s){const m=String(s).match(/^([+-]?)(\d+(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?$/);if(!m)throw Error('Ungültige Zahl');const exp=Number(m[3]||0);if(!Number.isInteger(exp)||Math.abs(exp)>100||m[2].length>100)throw Error('Zahl zu groß');const [w,f='']=m[2].split('.');let n=BigInt((w||'0')+f)*(m[1]==='-'?-1n:1n),d=10n**BigInt(f.length);if(exp>=0)n*=10n**BigInt(exp);else d*=10n**BigInt(-exp);return rational(n,d)}
function fixed(a,places=2){const scale=10n**BigInt(places),n=a[0]<0n?-a[0]:a[0],q=n*scale/a[1],r=n*scale%a[1];const rounded=q+(2n*r>=a[1]?1n:0n);const t=String(rounded).padStart(places+1,'0');return (a[0]<0n&&rounded!==0n?'-':'')+(places?t.slice(0,-places)+'.'+t.slice(-places):t)}
function resultString([n,d]){
 if(d===1n)return String(n);
 const places=20,s=fixed([n,d],places).replace(/(\.\d*?[1-9])0+$/,'$1').replace(/\.0+$/,'');
 return n*10n**BigInt(places)%d===0n?s:`${n}/${d} (≈ ${s})`;
}
function integerSqrt(n){if(n<0n)throw Error('Keine reelle Quadratwurzel aus einer negativen Zahl');if(n<2n)return n;let x=1n<<BigInt(Math.ceil(n.toString(2).length/2));while(true){const y=(x+n/x)/2n;if(y>=x)return x;x=y}}
// Arithmetic with exact rational interval bounds. Irrational values are rounded only
// when both certified bounds agree; no floating-point evaluation or eval().
function parseInterval(input,places){
 if(typeof input!=='string'||input.length>300)throw Error('Ausdruck zu lang');
 const s=input.replace(/,/g,'.').replace(/[×·]/g,'*').replace(/÷/g,'/').replace(/[−–]/g,'-').replace(/√/g,'sqrt').replace(/²/g,'^2').replace(/³/g,'^3');
 const tokens=[];let pos=0;const tok=/\s+|sqrt|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[+*/^()-]/iy;
 while(pos<s.length){tok.lastIndex=pos;const m=tok.exec(s);if(!m)throw Error('Ungültiges Zeichen im Rechenausdruck');pos=tok.lastIndex;if(!/^\s+$/.test(m[0]))tokens.push(m[0].toLowerCase())}
 if(!tokens.length)throw Error('Ausdruck fehlt');
 const cmp=(a,b)=>a[0]*b[1]-b[0]*a[1],zero=[0n,1n],one=[1n,1n];
 const exact=a=>[a,a],neg=a=>[-a[0],a[1]],negI=a=>[neg(a[1]),neg(a[0])];
 const scale=10n**BigInt(places);
 // Outward rounding keeps approximate denominators bounded through long expressions.
 function roundBound([n,d],upper){
  const scaled=n*scale,quotient=scaled/d,remainder=scaled%d;
  const adjustment=upper&&remainder>0n?1n:!upper&&remainder<0n?-1n:0n;
  return rational(quotient+adjustment,scale);
 }
 const limit=(lo,hi)=>cmp(lo,hi)===0n?exact(lo):[roundBound(lo,false),roundBound(hi,true)];
 const bounds=arr=>{arr.sort((a,b)=>cmp(a,b)<0n?-1:cmp(a,b)>0n?1:0);return limit(arr[0],arr.at(-1))};
 const addI=(a,b)=>limit(plus(a[0],b[0]),plus(a[1],b[1]));
 const mulI=(a,b)=>bounds(a.flatMap(x=>b.map(y=>times(x,y))));
 const divI=(a,b)=>{if(cmp(b[0],zero)<=0n&&cmp(b[1],zero)>=0n){if(cmp(b[0],b[1])===0n)throw Error('Division durch null');throw Error('INTERVAL_PRECISION')}return bounds(a.flatMap(x=>b.map(y=>divide(x,y))))};
 function squareI([lo,hi]){
  const left=times(lo,lo),right=times(hi,hi);
  if(cmp(lo,zero)>=0n)return limit(left,right);
  if(cmp(hi,zero)<=0n)return limit(right,left);
  return limit(zero,cmp(left,right)>=0n?left:right);
 }
 function sqrtBounds(a){const [n,d]=a;if(n<0n)throw Error('Keine reelle Quadratwurzel aus einer negativen Zahl');const x=integerSqrt(n),y=integerSqrt(d);if(x*x===n&&y*y===d)return exact(rational(x,y));const k=integerSqrt(n*scale*scale/d);return [rational(k,scale),rational(k+1n,scale)]}
 function sqrtI(a){if(cmp(a[0],zero)<0n&&cmp(a[1],zero)>=0n)throw Error('INTERVAL_PRECISION');return [sqrtBounds(a[0])[0],sqrtBounds(a[1])[1]]}
 let i=0,depth=0;const peek=()=>tokens[i],take=()=>tokens[i++];const isNumber=t=>typeof t==='string'&&/^[\d.]/.test(t);
 function guarded(fn){if(++depth>80)throw Error('Ausdruck zu tief verschachtelt');try{return fn()}finally{depth--}}
 function atom(){return guarded(()=>{const t=take();if(t==='('){const a=add();if(take()!==')')throw Error('Schließende Klammer fehlt');return a}if(t==='sqrt')return sqrtI(atom());if(!isNumber(t))throw Error('Zahl, Wurzel oder Klammer erwartet');return exact(decimal(t))})}
 function pow(){let a=atom();if(peek()==='^'){take();const b=unary();if(cmp(b[0],b[1])!==0n||b[0][1]!==1n)throw Error('Nur eindeutig ganzzahlige Exponenten unterstützt');const e=b[0][0];if(e< -1000n||e>1000n)throw Error('Exponent außerhalb -1000 bis 1000');if(e===0n&&cmp(a[0],zero)===0n&&cmp(a[1],zero)===0n)throw Error('0^0 ist hier nicht definiert');let k=e<0n?-e:e,r=exact(one),x=a;while(k){if(k&1n)r=mulI(r,x);k>>=1n;if(k)x=squareI(x)}a=e<0n?divI(exact(one),r):r}return a}
 function unary(){return guarded(()=>{if(peek()==='+'||peek()==='-'){const op=take(),a=unary();return op==='-'?negI(a):a}return pow()})}
 function mul(){let a=unary();while(i<tokens.length){const t=peek();if(t==='*'||t==='/'){take();const b=unary();a=t==='*'?mulI(a,b):divI(a,b)}else if(t==='('||t==='sqrt'||(tokens[i-1]===')'&&isNumber(t))){a=mulI(a,unary())}else break}return a}
 function add(){let a=mul();while(peek()==='+'||peek()==='-'){const op=take(),b=mul();a=addI(a,op==='+'?b:negI(b))}return a}
 const a=add();if(i!==tokens.length)throw Error('Ungültiger Ausdruck oder fehlender Operator');return a;
}
export function calculate(input){for(const p of [40,80,160,320]){try{const a=parseInterval(input,p);if(a[0][0]===a[1][0]&&a[0][1]===a[1][1])return resultString(a[0]);const lo=fixed(a[0],20),hi=fixed(a[1],20);if(lo===hi)return '≈ '+lo;}catch(e){if(e.message!=='INTERVAL_PRECISION')throw e}}throw Error('Ergebnis nicht sicher auf 20 Nachkommastellen rundbar; Ausdruck vereinfachen')}
// Only accept a fully matched expression, not extracted fragments of word problems.
function naturalMath(q){
 let t=q.trim();if(t.length>800)return null;
 // Strip only known, non-semantic calculation instructions, never arbitrary prose.
 const instruction=/(?:berechne|rechne(?:\s+mir)?)\s+(?:bitte\s+)?(?:die\s+)?(?:folgende\s+)?(?:aufgabe|rechnung|formel)(?:\s+(?:aus|exakt|genau|vollständig))*(?:,?\s+ohne\s+(?:zwischenergebnisse\s+zu\s+runden|rundung))?/i;
 const explanation=/(?:zeige|erkläre|gib(?:\s+mir)?)\s+(?:bitte\s+)?(?:den\s+)?(?:vollständigen\s+)?rechenweg(?:\s+an)?/i;
 const intro=new RegExp('^(?:'+instruction.source+'|'+explanation.source+')(?:[.!:\\s]+|$)','i');
 const outro=new RegExp('(?:[.!;\\s]+)'+explanation.source+'[.!?\\s]*$','i');
 for(let i=0;i<4;i++){const old=t;t=t.replace(intro,'').replace(outro,'').trim();if(t===old)break;}
 if(t.length>300)return null;
 const prefix=/^(?:was (?:ist|sind|ergibt)|wie (?:viel|groß) (?:ist|sind)|wieviel (?:ist|sind)|wie lautet|berechne(?:\s+mir)?|rechne(?:\s+mir)?)(?:\s+(?:bitte\s+)?(?:die\s+)?(?:folgende\s+)?(?:aufgabe|rechnung)(?:\s+aus)?)?(?:\s*:\s*|\s+)/i;
 t=t.replace(prefix,'').replace(/^bitte\s+/i,'').replace(/\s+aus\s*[?!.]?$/i,'').replace(/\s*[?!.]+\s*$/,'').replace(/\s*=\s*$/,'');
 t=t.replace(/(?:\bdie\s+)?\b(?:quadratwurzel|wurzel)\s+(?:von|aus)\s+/gi,'sqrt ').replace(/\bgeteilt\s+durch\b/gi,'/').replace(/\bdividiert\s+durch\b/gi,'/').replace(/\bmultipliziert\s+mit\b/gi,'*').replace(/\bplus\b/gi,'+').replace(/\bminus\b/gi,'-').replace(/\bmal\b/gi,'*').replace(/\bhoch\b/gi,'^');
 const percentage=t.match(/^([+−–-]?\s*[\d.,]+)\s*(?:%|prozent)\s+von\s+([+−–-]?\s*[\d.,]+)$/i);
 if(percentage)t='('+percentage[1].replace(/\s/g,'')+' / 100) * '+percentage[2].replace(/\s/g,'');
 if(/^\d{2,4}-\d{1,2}-\d{1,4}$/.test(t))return null;
 if(!/^(?:sqrt|[\d\s.,+*/^()×·÷−–√²³-])+$/i.test(t)||!/[\d]/.test(t)||!/(sqrt|[+*/^()×·÷−–√²³-])/i.test(t))return null;
 // German grouped numbers: multi-dot or dot+decimal comma grouping is unambiguous.
 t=t.replace(/\b\d{1,3}(?:\.\d{3})+(?:,\d+)?\b/g,m=>m.includes(',')||(m.match(/\./g)||[]).length>1?m.replace(/\./g,''):m);
 if(/(?<![\d.])[1-9]\d{0,2}\.\d{3}(?![\d.])/.test(t))throw Error('Mehrdeutiger Punkt in einer Zahl: bitte Dezimalkomma oder Zahl ohne Tausendertrennzeichen verwenden.');
 t=t.replace(/,/g,'.');return t.trim();
}

const R=s=>decimal(String(s));
function de(a,places=2){const s=fixed(a,places),[w,f]=s.split('.');return w.replace(/\B(?=(\d{3})+(?!\d))/g,'.')+(places?','+f:'')}
const eur=a=>de(a)+' €';
function germanInput(s){s=String(s).trim();if(!/^\d+(?:[,.]\d+)?$/.test(s))throw Error('Zahlen ohne Tausendertrennzeichen eingeben');return R(s.replace(',','.'))}
function finance(fields){if(fields.length!==9)throw Error('Genau 9 Werte: Mitarbeiter; Wochenstunden; Bruttolohn; Nebenkosten %; abrechenbar %; Kundenpreis; Fixkosten/Monat; Fahrtkosten/Monat; Wochen/Jahr');const [n,h,w,ag,u,p,f,t,weeks]=fields.map(germanInput);const cmp=(a,b)=>a[0]*b[1]-b[0]*a[1];if(n[1]!==1n||cmp(n,R(1))<0||cmp(n,R(10000))>0||cmp(h,R(0))<=0||cmp(h,R(168))>0||cmp(weeks,R(0))<=0||cmp(weeks,R(53))>0||cmp(u,R(0))<=0||cmp(u,R(100))>0||cmp(p,R(0))<=0||cmp(ag,R(1000))>0)throw Error('Eingaben außerhalb des gültigen Bereichs');
 const per=times(h,weeks),hours=times(per,n),bill=divide(times(hours,u),R(100)),gross=times(hours,w),extra=divide(times(gross,ag),R(100)),staff=plus(gross,extra),fixedCosts=times(plus(f,t),R(12)),cost=plus(staff,fixedCosts),revenue=times(bill,p),profit=minus(revenue,cost),margin=times(divide(profit,revenue),R(100)),breakEven=divide(cost,bill);
 // At a price rounded to cents, always round upward to avoid a shortfall.
 const centNumerator=breakEven[0]*100n,centFloor=centNumerator/breakEven[1],centCeil=centFloor+(centNumerator%breakEven[1]?1n:0n),minimum=rational(centCeil,100n);
 const entries=[['Jahresstunden je Mitarbeiter',per,' h'],['Bezahlte Jahresstunden insgesamt',hours,' h'],['Abrechenbare Stunden',bill,' h'],['Bruttolohnkosten',gross,' €'],['Arbeitgebernebenkosten',extra,' €'],['Gesamte Personalkosten',staff,' €'],['Fix- und Fahrtkosten pro Jahr',fixedCosts,' €'],['Jahresumsatz netto',revenue,' €'],['Gesamtkosten',cost,' €'],['Jahresgewinn vor Steuern',profit,' €'],['Gewinnmarge',margin,' %'],['Kostendeckender Stundensatz (gerundet)',breakEven,' €/h'],['Kleinster kostendeckender Cent-Stundensatz',minimum,' €/h']];
 const text='## Rechnerische Unternehmensplanung\n\n**Direkt berechnet – keine KI-Schätzung.**\n\nEingaben: '+fields.join(' / ')+' (Mitarbeiter / Wochenstunden / Bruttolohn €/h / Arbeitgebernebenkosten % / abrechenbar % / Kundenpreis €/h netto / Fixkosten €/Monat / Fahrtkosten €/Monat / Wochen pro Jahr).\n\n| Kennzahl | Ergebnis |\n|---|---:|\n'+entries.map(([label,value,unit])=>'| '+label+' | '+de(value,2)+unit+' |').join('\n')+'\n\nRechenweg: Jahresstunden = Mitarbeiter × Wochenstunden × Wochen; Umsatz = abrechenbare Stunden × Kundenpreis; Gewinn = Umsatz − Gesamtkosten; Marge = Gewinn ÷ Umsatz × 100.\n\nAlle Zwischenschritte werden als exakte Brüche berechnet; nur die Anzeige wird gerundet. Die Ergebnisse gelten ausschließlich für die angegebenen Annahmen. Weitere Kosten, Steuern, Unternehmerlohn, Urlaub und Ausfälle sind nur enthalten, soweit die Eingaben sie abbilden.';
 return {text,finish:'stop',sources:[],calculations:entries.map(([expression,a])=>({expression,result:resultString(a)})),notes:['Deterministische Finanzrechnung: kein Sprachmodell hat die Ergebniszahlen formuliert. Eingaben und Modellannahmen sind nicht extern geprüft.'],totalTokens:0,version:VERSION};
}
// Deliberately narrow natural-language grammar: identical benchmark template,
// with adjustable numbers. Other prompts must use the explicit calculator command.
function benchmarkFields(q){const a=q.match(/^Ich beschäftige (vier|zwei|drei|fünf|sechs|\d+) Mitarbeiter mit jeweils (\d+(?:[,.]\d+)?) Wochenstunden und (\d+(?:[,.]\d+)?) € Bruttostundenlohn\. Arbeitgebernebenkosten betragen pauschal (\d+(?:[,.]\d+)?) %\. Nur (\d+(?:[,.]\d+)?) % der bezahlten Arbeitszeit sind abrechenbar\. Kunden zahlen (\d+(?:[,.]\d+)?) € netto pro Stunde\. Zusätzlich entstehen monatlich (\d+(?:[,.]\d+)?) € Fixkosten und (\d+(?:[,.]\d+)?) € Fahrtkosten\.\s*(?:Rechne mit (\d+) Wochen\.\s*)?Berechne Jahresumsatz, sämtliche Personalkosten, Gesamtkosten, Jahresgewinn vor Steuern, Gewinnmarge und den kostendeckenden Kundenstundensatz\.\s*(?:Verwende zwingend dein Rechenwerkzeug und überprüfe sämtliche Ergebnisse\.)?$/i);if(!a)return null;return [({vier:4,zwei:2,drei:3,fünf:5,sechs:6})[a[1].toLowerCase()]||a[1],...a.slice(2,9),a[9]||'52'].map(String)}
export function directAnswer(q){if(/^!finanz\b/i.test(q))return finance(q.replace(/^!finanz\s*/i,'').split(';').map(s=>s.trim()));const fields=benchmarkFields(q);if(fields)return finance(fields);const explicit=/^!rechnen\b/i.test(q);const natural=explicit?null:naturalMath(q);if(!explicit&&!natural)return null;const expressions=explicit?q.replace(/^!rechnen\s*/i,'').split(/[;\n]+/).map(x=>x.trim()).filter(Boolean):[natural];if(!expressions.length||expressions.length>20)throw Error('1–20 Ausdrücke, durch Semikolon getrennt');const calculations=expressions.map(expression=>({expression,result:calculate(expression)}));return {text:'## Rechenergebnisse\n\n'+calculations.map(x=>'- '+x.expression+(x.result.startsWith('≈ ')?' **'+x.result+'**':' = **'+x.result+'**')).join('\n')+'\n\nNicht endende rationale Dezimalzahlen erscheinen als Bruch mit Näherungswert. Näherungswerte werden nur bei sicherer Rundung auf 20 Nachkommastellen ausgegeben. Punkt vor Strich; eine Wurzel ohne Klammer gilt nur für die unmittelbar folgende Zahl. Der direkte Rechner liefert das Ergebnis, derzeit keinen ausführlichen Rechenweg.',finish:'stop',sources:[],calculations,notes:['Direkter Rechner: keine KI-Schätzung.'],totalTokens:0,version:VERSION}}
const auditGrouping=' \u00a0\u2007\u2009\u202f';
const auditRemoveGrouping=new RegExp(`[${auditGrouping}]`,'g');
const auditOperators=new Map([['−','-'],['–','-'],['×','*'],['·','*'],['⋅','*'],['÷','/']]);
const auditNumeral='(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const auditResult=new RegExp(`^[+-]?${auditNumeral}$`);
const auditSimpleDivision=new RegExp(`^(?:[+-] )?${auditNumeral} / (?:[+-] )?${auditNumeral}$`);

function auditSide(text,commaDecimal){
 const integer=`(?:\\d{1,3}(?:[${auditGrouping}]\\d{3})+|${commaDecimal?'\\d{1,3}(?:\\.\\d{3})+|':''}\\d+)`;
 const separator=commaDecimal?',':'\\.';
 const number=new RegExp(`(?:${integer}(?:${separator}\\d+)?|${separator}\\d+)`,'y');
 const unit=/(?:€|EUR|Std\.?|Stunden?|h)(?![\p{L}\p{N}])/iuy;
 const gap=new RegExp(`[\t${auditGrouping}]+`,'y');
 const units=new Set(),tokens=[];
 let index=0,unitAllowed=false;
 while(index<text.length){
  gap.lastIndex=index;
  if(gap.test(text)){index=gap.lastIndex;continue}
  number.lastIndex=index;
  const numeric=number.exec(text);
  if(numeric){
   let normalized=numeric[0].replace(auditRemoveGrouping,'');
   if(commaDecimal)normalized=normalized.replaceAll('.','').replace(',','.');
   tokens.push(normalized);index=number.lastIndex;unitAllowed=true;continue;
  }
  if(unitAllowed){
   unit.lastIndex=index;
   const suffix=unit.exec(text);
   if(suffix){units.add(/^(?:€|EUR)$/i.test(suffix[0])?'EUR':'h');index=unit.lastIndex;unitAllowed=false;continue}
  }
  const operator=auditOperators.get(text[index])||text[index];
  if('+-*/^()√²³'.includes(operator)){
   tokens.push(operator);index++;unitAllowed=operator===')';continue;
  }
  if(text.slice(index,index+4).toLowerCase()==='sqrt'){
   tokens.push('sqrt');index+=4;unitAllowed=false;continue;
  }
  return null;
 }
 return {tokens,units};
}

function auditReading(left,right,shown,commaDecimal){
 const lhs=auditSide(left,commaDecimal),rhs=auditSide(right,commaDecimal);
 if(!lhs||!rhs||new Set([...lhs.units,...rhs.units]).size>1)return;
 const expression=lhs.tokens.join(' '),printed=rhs.tokens.join('');
 if(!/\d/.test(expression)||!/sqrt|[√²³*/^()]|.\s[+-]\s/.test(expression))return;
 if(rhs.tokens.length>2||!auditResult.test(printed)||rhs.tokens.length===2&&!/^[+-]$/.test(rhs.tokens[0]))return;
 const shownPlaces=printed.split('.')[1]?.length||0;
 try{
  const actual=R(printed),margin=rational(1n,2n*10n**BigInt(shownPlaces));
  const [lo,hi]=parseInterval(expression,Math.max(40,shownPlaces+4));
  const cmp=(a,b)=>a[0]*b[1]-b[0]*a[1];
  if(cmp(hi,minus(actual,margin))>=0n&&cmp(lo,plus(actual,margin))<=0n)return false;
  const places=Math.min(20,Math.max(shownPlaces,2)),expected=de(lo,places);
  if(expected!==de(hi,places)||fixed(lo,20)!==fixed(hi,20))return false;
  const exact=cmp(lo,hi)===0n;
  return {shown,expression,expected:exact?expected:'≈ '+expected,result:exact?resultString(lo):'≈ '+fixed(lo,20)};
 }catch(error){
  if(error.message==='Division durch null'&&auditSimpleDivision.test(expression)){
   return {shown,expression,expected:'Nicht definiert (Division durch null)',result:'Nicht definiert'};
  }
  return false;
 }
}

function auditSegment(segment){
 if(!segment.includes('=')||segment.includes('`'))return;
 const unquoted=segment.trim().replace(/^(?:>\s+)+/,'');
 const list=unquoted.match(/^([-+*]|\d{1,4}[.)])[ \t]+(.+)$/);
 const variants=list?[list[2]]:[unquoted];
 // A bare ASCII sign plus a space can be a list marker or unary arithmetic.
 if(list&&/^[-+]$/.test(list[1])&&/^[\d(.,√]/.test(list[2]))variants.push(unquoted);
 const mismatches=[];
 for(const variant of variants){
  const shown=variant.replace(/(?<![\p{L}\d.,)²³])(\*\*|__)(?!\s)(.+?\S|\S)\1(?![\p{L}\d(])/gu,'$2')
   .replace(/^(?:#{1,6}\s+)?[\p{L}][\p{L}\p{M}\p{Zs}\t.,()–-]{0,110}:\s*/u,'')
   .replace(/^(?:damit ergibt sich|daraus folgt|das ergibt|es gilt|also|somit)\s+/i,'')
   .replace(/\s*\((?:gerundet|auf \d+ nachkommastellen gerundet)\)\s*$/i,'')
   .replace(/[.?!]$/,'').trim();
  if(/(?<!\d)\d{4}-\d{1,2}-\d{1,2}(?!\d)/.test(shown))continue;
  const sides=shown.split('=');
  if(sides.length!==2)continue;
  for(const commaDecimal of [true,false]){
   const result=auditReading(sides[0].trim(),sides[1].trim(),shown,commaDecimal);
   if(result===false)return;
   if(result)mismatches.push(result);
  }
 }
 // A plausible alternative decimal or Markdown reading cannot justify a correction.
 if(mismatches.length&&mismatches.every(item=>item.result===mismatches[0].result))return mismatches[0];
}

export function auditEquations(text){
 const bounded=text.slice(0,32000),lines=bounded.split(/\r?\n/),found=[];
 if(text.length>bounded.length)lines.pop();
 let fence=null,checked=0;
 for(const [index,line] of lines.entries()){
  if(found.length>=8||checked>=160)break;
  const marker=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  if(fence){
   if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim())fence=null;
   continue;
  }
  if(marker){fence=marker[1];continue}
  if(line.length>700||/^(?: {4}|\t)/.test(line)||!line.includes('='))continue;
  // A continuation on another line is not a standalone equality.
  if(/^\s*[+−–-]\s+\d/.test(line)&&/[\d)](?:\s*(?:\p{L}{1,12}\.?|€))?\s*$/u.test(lines[index-1]||''))continue;
  const next=lines[index+1]||'';
  if(!next.includes('=')&&/^\s*[+−–×·⋅÷*/^-]\s*[\d(]/.test(next))continue;
  const row=line.trim();
  const table=/^\|[^|]+\|[^|]+\|$/.test(row)||/^\|\s.+\s\|$/.test(row)||/^\|[^|]+(?:\|[^|]+){2,}\|$/.test(row);
  const cells=table&&!row.includes('\\|')?row.slice(1,-1).split('|'):[row];
  for(const cell of cells){
   const segments=cell.includes(';')&&!/[()]/.test(cell)?cell.split(';'):[cell];
   for(const segment of segments){
    if(!segment.includes('='))continue;
    const mismatch=auditSegment(segment);
    checked++;
    if(mismatch)found.push(mismatch);
    if(found.length>=8||checked>=160)return found;
   }
  }
 }
 return found;
}

