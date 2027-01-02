require('../assets/awp-diagnostics.js');const D=globalThis.AWPDiag,A=require('node:assert/strict');
const base=Date.UTC(2026,11,28,8),H=3600000;
function make(day,di,doo,extra={}){return {'CODEID':'A','DESCR. STATO':'Attiva','DENOMIN. SEDE':'BAR','DATA ULTIMA LETTURA VAL.':new Date(base+day*24*H).toISOString().slice(0,19),'CNTTOTIN':di*100,'CNTTOTOT':doo*100,...extra}}
function snapshots(rows){return rows.map((r,i)=>D.snapshot(Array.isArray(r)?r:[r],'Sinottico-2026-12-'+(28+i)+'-0830.xlsx'))}
let s=snapshots([make(0,100,100),make(1,120,600),make(2,120,600)]);A.equal(D.analyze(s)[0].kind,'refill');A.equal(D.analyze(s)[0].net,480);A.equal(D.analyze(s)[0].hours,24);
A.equal(D.analyze(snapshots([make(0,100,100),make(1,220,170),make(2,220,170)]))[0].kind,'fault');
A.equal(D.analyze(snapshots([make(0,100,100),make(1,220,170),make(1,220,170)]))[0].kind,'ok');
A.equal(D.analyze(snapshots([make(0,100,100),make(1,220,170),make(2,10,5)]))[0].kind,'unknown');
A.equal(D.analyze(snapshots([make(0,100,100),make(1,120,600),make(2,120,600,{'M.S. / FERIE':'Ferie'})]))[0].kind,'excluded');
A.equal(D.analyze(snapshots([make(0,100,100),make(0,100,100),make(0,100,100)]),{staleHours:24})[0].kind,'offline');
A.equal(D.analyze(snapshots([make(0,100,100),make(1,120,600),make(2,120,600,{'CNTTOTIN':null})]))[0].kind,'unknown');
A.equal(D.analyze(snapshots([make(0,100,100),make(1,120,600),make(2,120,600,{'DENOMIN. SEDE':'ALTRO'})]))[0].kind,'unknown');
A.equal(D.archive(['Sinottico-2026-12-30-0800.xlsx','Sinottico-2026-12-29-0800.xlsx','Sinottico-2026-12-30-0800.xlsx']).length,2);
console.log('9 diagnostic scenarios passed');
