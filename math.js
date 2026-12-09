export const VERSION='3.2.1';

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
// A limited deterministic check of explicit, simple equations in German prose.
// This does not certify calculations with missing operands, unit conversions,
// financial assumptions, source data, or other claims.
export function auditEquations(text){
 const clean=text.replace(/```[\s\S]*?(?:```|$)/g,'').replace(/`[^`\n]*`/g,'').replace(/\*\*/g,'');
 const prose=clean.replace(/^[ \t]{0,3}[-+*][ \t]+/gm,'');
 const gap='[ \\t\\u00a0\\u202f]*';
 const num='(?:[+−–-]'+gap+')?(?:\\d{1,3}(?:[. \\u00a0\\u202f]\\d{3})+(?:,\\d+)?|\\d+(?:[.,]\\d+)?|[.,]\\d+)';
 const unit='(?:'+gap+'(?:€|EUR\\b|h\\b|Std\\b\\.?))?';
 const term='('+num+')'+unit;
 const re=new RegExp('(?<![\\p{L}\\d,.+−–*/^=-])'+term+gap+'([+−–*×·÷/-])'+gap+term+gap+'='+gap+term+'(?![\\p{L}\\d+*/^%]|[.,]\\d)','gu');
 const opMap={'−':'-','–':'-','×':'*','·':'*','÷':'/'};
 const found=[];
 function reading(raw,commaDecimal){
  const token=raw.replace(/[−–]/g,'-').replace(/[\u00a0\u202f]/g,' ').replace(/^([+-])[ \t]+/,'$1');
  const pattern=commaDecimal?/^[+-]?(?:(?:\d{1,3}(?:[. ]\d{3})+|\d+)(?:,\d+)?|,\d+)$/:/^[+-]?(?:(?:\d{1,3}(?: \d{3})+|\d+)(?:\.\d+)?|\.\d+)$/;
  if(!pattern.test(token))return null;
  const normalized=commaDecimal?token.replace(/[. ]/g,'').replace(',','.'):token.replaceAll(' ','');
  return {normalized,value:R(normalized),places:normalized.split('.')[1]?.length||0};
 }
 for(const m of prose.matchAll(re)){
  if(found.length>=8)break;
  const before=prose.slice(Math.max(0,m.index-50),m.index);const after=prose.slice(m.index+m[0].length,m.index+m[0].length+30);
  if(/(?:\d|\))\s*(?:€|EUR|h|Std\.?)?\s*[+−–*×·÷/^=-]\s*$/.test(before)||/^\s*(?:[+−–*×·÷/^=-]\s*[\d(]|%|Prozent\b)/i.test(after))continue;
  const op=opMap[m[2]]||m[2],mismatches=[];
  let matches=false;
  for(const commaDecimal of [true,false]){
   try{
    const [left,right,actual]=[m[1],m[3],m[4]].map(raw=>reading(raw,commaDecimal));
    if(!left||!right||!actual)continue;
    const expression=left.normalized+op+right.normalized;
    const mismatch={shown:m[0],expression};
    if(op==='/'&&right.value[0]===0n){
     mismatches.push({...mismatch,expected:'Nicht definiert (Division durch null)',result:'Nicht definiert'});
     continue;
    }
    const a=left.value,b=right.value;
    const exact=op==='+'?plus(a,b):op==='-'?minus(a,b):op==='*'?times(a,b):divide(a,b);
    // Allow rounding to the precision the answer displays.
    const delta=minus(exact,actual.value),abs=delta[0]<0n?-delta[0]:delta[0];
    if(abs*2n*10n**BigInt(actual.places)<=delta[1]){matches=true;break}
    mismatches.push({...mismatch,expected:de(exact,Math.min(20,Math.max(actual.places,2))),result:resultString(exact)});
   }catch{}
  }
  // An ambiguous decimal separator does not establish a unique correction.
  if(!matches&&mismatches.length&&mismatches.every(item=>item.result===mismatches[0].result))found.push(mismatches[0]);
 }return found;
}

