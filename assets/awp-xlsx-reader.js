/* Minimal local XLSX validation for AWP. No third-party scripts or network requests. */
(() => {
  'use strict';
  const MAX_XML = 20 * 1024 * 1024;
  const MAX_TOTAL = 60 * 1024 * 1024;
  const fail = msg => { throw new Error(msg); };
  const decode = bytes => new TextDecoder('utf-8', {fatal:true}).decode(bytes);
  const elements = (node,name) => Array.from(node.getElementsByTagNameNS('*',name));
  const first = (node,name) => node.getElementsByTagNameNS('*',name)[0];
  const xml = bytes => {
    const source=decode(bytes);
    if(/<!DOCTYPE|<!ENTITY/i.test(source)) fail('XML non consentito nel file Excel.');
    const doc=new DOMParser().parseFromString(source,'application/xml');
    if(doc.getElementsByTagName('parsererror').length || doc.documentElement.localName==='parsererror') fail('File Excel danneggiato: XML non valido.');
    return doc;
  };
  function archive(bytes) {
    const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const u16=i=>v.getUint16(i,true), u32=i=>v.getUint32(i,true);
    let end=-1;
    for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--) {
      if(u32(i)===0x06054b50 && i+22+u16(i+20)===bytes.length){end=i;break;}
    }
    if(end<0||u16(end+4)!==0||u16(end+6)!==0||u16(end+8)!==u16(end+10)) fail('Archivio Excel ZIP non valido.');
    const count=u16(end+10), length=u32(end+12), offset=u32(end+16);
    if(count<1||count>4096||offset+length>end) fail('Archivio Excel ZIP non supportato.');
    const entries=new Map();let at=offset;
    for(let n=0;n<count;n++){
      if(at+46>offset+length||u32(at)!==0x02014b50) fail('Directory ZIP danneggiata.');
      const flags=u16(at+8),method=u16(at+10), compressed=u32(at+20), size=u32(at+24), len=u16(at+28), extra=u16(at+30), comment=u16(at+32), local=u32(at+42);
      const next=at+46+len+extra+comment;
      if(next>offset+length) fail('Directory ZIP incompleta.');
      const name=decode(bytes.subarray(at+46,at+46+len));
      if(entries.has(name)) fail('Archivio Excel con elementi duplicati.');
      entries.set(name,{flags,method,compressed,size,local});at=next;
    }
    let used=0;
    async function read(name) {
      const item=entries.get(name);
      if(!item) fail('File Excel incompleto: '+name);
      const {flags,method,compressed,size,local}=item;
      if((flags&1)||size>MAX_XML||used+size>MAX_TOTAL||local+30>offset||u32(local)!==0x04034b50) fail('File Excel protetto, troppo grande o danneggiato.');
      const begin=local+30+u16(local+26)+u16(local+28), finish=begin+compressed;
      if(finish>offset) fail('Dati ZIP incompleti.');
      used+=size;
      const input=bytes.subarray(begin,finish);
      if(method===0){
        if(input.length!==size) fail('Dati ZIP non validi.');
        return input;
      }
      if(method!==8) fail('Compressione Excel non supportata.');
      let stream;
      try {stream=new Blob([input]).stream().pipeThrough(new DecompressionStream('deflate-raw'));}
      catch(_) {fail('Questo browser non supporta la lettura Excel locale. Usa Chrome o Safari aggiornato.');}
      const reader=stream.getReader(), out=new Uint8Array(size);
      let cursor=0;
      try{
        while(true){
          const {value,done}=await reader.read();
          if(done)break;
          if(cursor+value.length>size){await reader.cancel();fail('Dimensioni dei dati Excel non valide.');}
          out.set(value,cursor);cursor+=value.length;
        }
      }finally{reader.releaseLock();}
      if(cursor!==size) fail('Dati Excel incompleti.');
      return out;
    }
    return {entries,read};
  }
  function textOf(node){return elements(node,'t').map(t=>t.textContent).join('');}
  function cellValue(cell,strings){
    const type=cell.getAttribute('t'), value=first(cell,'v')?.textContent??'';
    if(type==='s'){
      const index=Number(value);
      return value!==''&&Number.isSafeInteger(index)&&index>=0 ? (strings[index]??'') : '';
    }
    return type==='inlineStr'?textOf(cell):value;
  }
  function isId(header){
    const key=String(header).toUpperCase().replace(/[^A-Z0-9]/g,'');
    return key==='CODEID'||/COD(?:ICE)?ID|SERIALE|MATRICOLA|AWP/.test(key);
  }
  async function inspect(bytes) {
    const zip=archive(bytes);
    const types=xml(await zip.read('[Content_Types].xml'));
    const workbook=xml(await zip.read('xl/workbook.xml'));
    if(types.documentElement.localName!=='Types'||workbook.documentElement.localName!=='workbook'||!elements(workbook,'sheet').length) fail('Il file non è un documento Excel XLSX.');
    let strings=[];
    if(zip.entries.has('xl/sharedStrings.xml')){
      const shared=xml(await zip.read('xl/sharedStrings.xml'));
      strings=elements(shared,'si').map(textOf);
    }
    const names=Array.from(zip.entries.keys()).filter(n=>/^xl\/worksheets\/[^/]+\.xml$/i.test(n));
    if(names.length===0||names.length>100) fail('Nessun foglio Excel valido o troppi fogli.');
    let best=null;
    for(const name of names){
      const sheet=xml(await zip.read(name));
      if(sheet.documentElement.localName!=='worksheet')continue;
      const rows=elements(sheet,'row').filter(row=>elements(row,'c').some(c=>cellValue(c,strings).trim()!==''));
      const headers=rows.length?elements(rows[0],'c').map(c=>cellValue(c,strings)):[];
      const result={rows:Math.max(0,rows.length-1),valid:headers.some(isId)};
      if(!best||result.rows>best.rows)best=result;
    }
    if(!best||!best.rows||!best.valid) fail('Il file non sembra un sinottico AWP: manca una colonna identificativa delle macchine o non ci sono righe.');
    return {rows:best.rows};
  }
  async function readRows(bytes) {
    const zip=archive(bytes); let strings=[];
    if(zip.entries.has('xl/sharedStrings.xml')) strings=elements(xml(await zip.read('xl/sharedStrings.xml')),'si').map(textOf);
    let best=[];
    const names=Array.from(zip.entries.keys()).filter(n=>/^xl\/worksheets\/[^/]+\.xml$/i.test(n));
    if(names.length>100) fail('Troppi fogli Excel.');
    function column(c,i){const m=(c.getAttribute('r')||'').match(/^([A-Z]+)/i);if(!m)return i;let n=0;for(const ch of m[1].toUpperCase())n=n*26+ch.charCodeAt(0)-64;return n-1}
    function cells(row){const out=new Map();elements(row,'c').forEach((c,i)=>{const v=cellValue(c,strings),type=c.getAttribute('t');out.set(column(c,i),v===''?null:(!type||type==='n')&&Number.isFinite(Number(v))?Number(v):v)});return out}
    for(const name of names){const sheet=xml(await zip.read(name));if(sheet.documentElement.localName!=='worksheet')continue;const rows=elements(sheet,'row').map(cells);const index=rows.slice(0,20).findIndex(r=>[...r.values()].some(v=>String(v??'').toUpperCase().replace(/[^A-Z0-9]/g,'')==='CODEID'));if(index<0)continue;const head=rows[index],out=[];for(const row of rows.slice(index+1)){const obj=Object.create(null);for(const [i,h] of head){if(h!=null&&String(h).trim())obj[String(h).trim()]=row.get(i)??null}if(Object.values(obj).some(v=>v!=null))out.push(obj)}if(out.length>best.length)best=out}
    if(!best.length)fail('Nessuna tabella CODEID nel sinottico.');
    return best;
  }
  window.AWPXlsxReader=Object.freeze({readRows});
})();

